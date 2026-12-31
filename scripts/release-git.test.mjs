import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { currentRelease, saveApproval } from './release-approval.ts';

const TSX = import.meta.resolve('tsx');

/** A throwaway repository holding copies of the scripts, which act on their parent directory. */
function fixture(t) {
  const base = mkdtempSync(join(tmpdir(), 'nan-release-git-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const repo = join(base, 'repo');
  const remote = join(base, 'remote.git');
  mkdirSync(join(repo, 'scripts'), { recursive: true });
  const git = (...args) => {
    const res = spawnSync('git', args, { cwd: repo, encoding: 'utf8' });
    assert.equal(res.status, 0, `git ${args.join(' ')}: ${res.stderr}`);
    return res.stdout.trim();
  };
  const run = (script, ...args) => {
    const res = spawnSync(process.execPath, ['--import', TSX, join(repo, 'scripts', script), ...args], {
      cwd: repo,
      encoding: 'utf8',
    });
    return { code: res.status, out: `${res.stdout}${res.stderr}` };
  };
  for (const f of ['release-publish.ts', 'release-approval.ts', 'git-safe-commit.ts'])
    copyFileSync(new URL(f, import.meta.url), join(repo, 'scripts', f));
  const setVersion = (version) =>
    writeFileSync(join(repo, 'package.json'), JSON.stringify({ name: 'x', type: 'module', version }));
  setVersion('1.0.0');
  spawnSync('git', ['init', '--bare', '-b', 'main', remote]);
  git('init', '-b', 'main');
  git('config', 'user.email', 't@example.com');
  git('config', 'user.name', 't');
  git('remote', 'add', 'origin', pathToFileURL(remote).href);
  git('add', '-A');
  git('commit', '-m', 'init');
  return { repo, git, run, setVersion };
}

test('publishing needs an approved preflight of the exact commit and version', (t) => {
  const { repo, git, run, setVersion } = fixture(t);
  assert.match(run('release-publish.ts').out, /没有找到完整预检记录/);

  setVersion('1.0.1');
  saveApproval(repo, currentRelease(repo));
  assert.match(run('release-publish.ts', '--expect-sha', '0000000').out, /不一致/);

  setVersion('1.0.2');
  assert.match(run('release-publish.ts').out, /请重新预检并审批/);

  setVersion('1.0.1');
  git('commit', '--allow-empty', '-m', 'slipped in after approval');
  assert.match(run('release-publish.ts').out, /请重新预检并审批/);
  assert.equal(git('tag', '-l'), '');

  saveApproval(repo, currentRelease(repo));
  const done = run('release-publish.ts', '--expect-sha', git('rev-parse', 'HEAD'));
  assert.equal(done.code, 0, done.out);
  assert.match(git('ls-remote', '--tags', 'origin'), /refs\/tags\/v1\.0\.1/);
});

test('git:commit refuses forbidden files that were staged beforehand', (t) => {
  const { repo, git, run } = fixture(t);
  writeFileSync(join(repo, 'secret.local.json'), 'x');
  writeFileSync(join(repo, 'ok.txt'), 'x');
  git('add', '-f', 'secret.local.json');
  const before = git('rev-parse', 'HEAD');
  const res = run('git-safe-commit.ts', '-m', 'test: x', 'ok.txt');
  assert.notEqual(res.code, 0);
  assert.match(res.out, /secret\.local\.json/);
  assert.equal(git('rev-parse', 'HEAD'), before);
});
