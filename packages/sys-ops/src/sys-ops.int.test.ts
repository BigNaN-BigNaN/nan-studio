import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { runCli } from './cli.js';
import * as env from './env.js';
import { SysOpUsageError } from './envelope.js';
import * as fsOps from './fs.js';
import * as git from './git.js';
import * as proc from './proc.js';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), `nan-sysops-${prefix}-`));
  tempDirs.push(dir);
  return dir;
}

async function initTempGitRepo(name = 'repo'): Promise<{
  readonly root: string;
  readonly repo: string;
}> {
  const root = makeTempDir(name);
  const repo = join(root, 'main');
  mkdirSync(repo, { recursive: true });

  const initRes = await proc.shellExec({
    cwd: repo,
    command:
      'git init -b main && git config user.name "Test User" && git config user.email "test@example.com"',
    shell: process.platform === 'win32' ? 'powershell' : 'auto',
  });
  expect(initRes.ok).toBe(true);

  writeFileSync(join(repo, 'README.md'), '# hello\n', 'utf8');
  const commitRes = await git.snapshotCommit({ repo, message: 'initial commit' });
  expect(commitRes.ok).toBe(true);
  expect(commitRes.data?.committed).toBe(true);
  return { root, repo };
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('sys-ops integration tests (AC-S1..S10)', () => {
  it('AC-S1: TS functions and nan-sys CLI produce deep-equivalent envelopes across input modes', async () => {
    const { root, repo } = await initTempGitRepo('ac-s1');

    const tsStatus = await git.status({ repo });
    expect(tsStatus.ok).toBe(true);

    // Invoke via runCli with --json (kebab-case command)
    let stdout = '';
    const exitJson = await runCli(['git', 'status', '--json', JSON.stringify({ repo })], {
      writeStdout: (c) => {
        stdout += c;
      },
      writeStderr: () => undefined,
      readStdin: async () => '',
    });
    expect(exitJson).toBe(0);
    const cliStatus = JSON.parse(stdout.trim()) as typeof tsStatus;
    expect({ ...cliStatus, durationMs: 0 }).toEqual({ ...tsStatus, durationMs: 0 });

    // --file with UTF-8 BOM + camelCase command
    const payloadFile = join(root, 'payload.json');
    writeFileSync(payloadFile, `\uFEFF${JSON.stringify({ repo })}`, 'utf8');
    let fileOut = '';
    const exitFile = await runCli(['git', 'headCommit', '--file', payloadFile], {
      writeStdout: (c) => {
        fileOut += c;
      },
      writeStderr: () => undefined,
      readStdin: async () => '',
    });
    expect(exitFile).toBe(0);
    const tsHead = await git.headCommit({ repo });
    const cliHead = JSON.parse(fileOut.trim()) as typeof tsHead;
    expect({ ...cliHead, durationMs: 0 }).toEqual({ ...tsHead, durationMs: 0 });

    // --stdin with kebab-case current-branch
    let stdinOut = '';
    const exitStdin = await runCli(['git', 'current-branch', '--stdin'], {
      writeStdout: (c) => {
        stdinOut += c;
      },
      writeStderr: () => undefined,
      readStdin: async () => `\uFEFF${JSON.stringify({ repo })}`,
    });
    expect(exitStdin).toBe(0);
    const tsBranch = await git.currentBranch({ repo });
    const cliBranch = JSON.parse(stdinOut.trim()) as typeof tsBranch;
    expect({ ...cliBranch, durationMs: 0 }).toEqual({ ...tsBranch, durationMs: 0 });
  });

  it('AC-S2: git.* never throws on non-existent, non-git, or locked dirs; throws SysOpUsageError only on bad args', async () => {
    const missingDir = join(tmpdir(), 'nan-sysops-definitely-does-not-exist-xyz');
    const nonGitDir = makeTempDir('nongit');

    const missingChecks = await Promise.all([
      git.status({ repo: missingDir }),
      git.branches({ repo: missingDir }),
      git.headCommit({ repo: missingDir }),
      git.currentBranch({ repo: missingDir }),
      git.isRepo({ repo: missingDir }),
      git.gitDir({ repo: missingDir }),
      git.untrackedFiles({ repo: missingDir }),
      git.conflicts({ repo: missingDir }),
      git.snapshotCommit({ repo: missingDir, message: 'msg' }),
      git.diffSummary({ repo: missingDir }),
      git.diffFile({ repo: missingDir, path: 'a.txt' }),
    ]);
    for (const res of missingChecks) {
      expect(res.ok).toBe(false);
      expect(res.status).toBe('not_found');
    }

    const isRepoNonGit = await git.isRepo({ repo: nonGitDir });
    expect(isRepoNonGit.ok).toBe(true);
    expect(isRepoNonGit.data?.isRepo).toBe(false);

    const nonGitStatus = await git.status({ repo: nonGitDir });
    expect(nonGitStatus.ok).toBe(false);
    expect(nonGitStatus.status).toBe('not_found');

    await expect(git.status({ repo: '' })).rejects.toThrow(SysOpUsageError);
    await expect(git.snapshotCommit({ repo: nonGitDir, message: '   ' })).rejects.toThrow(SysOpUsageError);
  });

  it('AC-S3: CLI exit codes 0, 1, 2, 3 and --stream NDJSON with final envelope on last line', async () => {
    const { repo } = await initTempGitRepo('ac-s3');

    // Exit 0
    let out0 = '';
    const code0 = await runCli(['git', 'is-repo', '--json', JSON.stringify({ repo })], {
      writeStdout: (c) => {
        out0 += c;
      },
      writeStderr: () => undefined,
      readStdin: async () => '',
    });
    expect(code0).toBe(0);
    expect(JSON.parse(out0.trim()).ok).toBe(true);

    // Exit 1 (business failure)
    let out1 = '';
    const code1 = await runCli(
      ['git', 'status', '--json', JSON.stringify({ repo: join(repo, 'missing-subdir') })],
      {
        writeStdout: (c) => {
          out1 += c;
        },
        writeStderr: () => undefined,
        readStdin: async () => '',
      },
    );
    expect(code1).toBe(1);
    expect(JSON.parse(out1.trim()).status).toBe('not_found');

    // Exit 2 (usage error: invalid JSON, array root, unknown cmd)
    let out2 = '';
    const code2 = await runCli(['git', 'status', '--json', '[1,2,3]'], {
      writeStdout: (c) => {
        out2 += c;
      },
      writeStderr: () => undefined,
      readStdin: async () => '',
    });
    expect(code2).toBe(2);
    expect(JSON.parse(out2.trim()).ok).toBe(false);

    // Exit 3 (unexpected internal error)
    let out3 = '';
    const code3 = await runCli(
      ['git', 'status', '--json', JSON.stringify({ repo })],
      {
        writeStdout: (c) => {
          out3 += c;
        },
        writeStderr: () => undefined,
        readStdin: async () => '',
      },
      async () => {
        throw new Error('boom internal');
      },
    );
    expect(code3).toBe(3);
    expect(JSON.parse(out3.trim()).message).toContain('boom internal');

    // --stream NDJSON output with envelope on last line
    let streamOut = '';
    const streamCode = await runCli(
      [
        'proc',
        'shell-exec',
        '--stream',
        '--json',
        JSON.stringify({
          command: "node -e \"console.log('line1'); console.error('err1')\"",
        }),
      ],
      {
        writeStdout: (c) => {
          streamOut += c;
        },
        writeStderr: () => undefined,
        readStdin: async () => '',
      },
    );
    expect(streamCode).toBe(0);
    const lines = streamOut.trim().split(/\r?\n/);
    expect(lines.length).toBeGreaterThanOrEqual(2);
    const lastLine = JSON.parse(lines[lines.length - 1]!) as { ok: boolean; status: string };
    expect(lastLine.ok).toBe(true);
    expect(lastLine.status).toBe('ok');
    const streamEvents = lines
      .slice(0, -1)
      .map((l) => JSON.parse(l) as { type: string; stream: string; data: string });
    expect(streamEvents.some((e) => e.type === 'output' && e.data.includes('line1'))).toBe(true);
  });

  it('AC-S4 & AC-S5: spawnManaged + grandchild killTree and isAlive PID reuse detection', async () => {
    const dir = makeTempDir('proc-tree');
    const pidFile = join(dir, 'grandchild.pid');

    const childScript = [
      'const { spawn } = require("node:child_process");',
      'const fs = require("node:fs");',
      `const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { stdio: "ignore", windowsHide: true });`,
      `fs.writeFileSync(${JSON.stringify(pidFile)}, String(child.pid), "utf8");`,
      'setTimeout(() => {}, 60000);',
    ].join(' ');

    const spawned = await proc.spawnManaged({
      command: process.execPath,
      args: ['-e', childScript],
      cwd: dir,
    });
    expect(spawned.ok).toBe(true);
    const parentPid = spawned.data!.pid;
    const startedAt = spawned.data!.startedAt;

    // Wait up to 3s for grandchild PID file
    let grandchildPid: number | undefined;
    for (let i = 0; i < 60; i++) {
      if (existsSync(pidFile)) {
        const raw = readFileSync(pidFile, 'utf8').trim();
        if (/^\d+$/.test(raw)) {
          grandchildPid = Number(raw);
          break;
        }
      }
      await new Promise((r) => setTimeout(r, 50));
    }
    expect(grandchildPid).toBeDefined();

    // AC-S5: real startedAt -> alive: true; mismatched startedAt -> alive: false (pid_reused)
    const aliveReal = await proc.isAlive({ pid: parentPid, startedAt });
    expect(aliveReal.ok).toBe(true);
    expect(aliveReal.data?.alive).toBe(true);

    const aliveFake = await proc.isAlive({ pid: parentPid, startedAt: startedAt - 60_000 });
    expect(aliveFake.ok).toBe(true);
    expect(aliveFake.data?.alive).toBe(false);
    expect(aliveFake.data?.reason).toBe('pid_reused');

    // AC-S4: killTree terminates both parent and grandchild
    const killed = await proc.killTree({ pid: parentPid, graceMs: 1000 });
    expect(killed.ok).toBe(true);

    // Poll briefly for OS process cleanup
    let parentAlive = true;
    let grandchildAlive = true;
    for (let i = 0; i < 30; i++) {
      const pCheck = await proc.isAlive({ pid: parentPid });
      const gCheck = await proc.isAlive({ pid: grandchildPid! });
      parentAlive = pCheck.data?.alive ?? false;
      grandchildAlive = gCheck.data?.alive ?? false;
      if (!parentAlive && !grandchildAlive) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    expect(parentAlive).toBe(false);
    expect(grandchildAlive).toBe(false);
  });

  it('[WORK-R02] does not spawn a command cancelled during cwd validation', async () => {
    const cwd = makeTempDir('abort-before-launch');
    const controller = new AbortController();
    const pending = proc.shellExec({
      cwd,
      command: "node -e \"require('fs').writeFileSync('started', 'yes')\"",
      signal: controller.signal,
    });
    controller.abort();
    expect(await pending).toMatchObject({ ok: false, status: 'aborted' });
    expect(existsSync(join(cwd, 'started'))).toBe(false);
  });

  it('AC-S6: PS 5.1 short-circuit rewriting, Chinese decoding (UTF-8 & GB18030), and idle/hard timeouts', async () => {
    // Rewriter unit checks: preserves quotes & parens, rewrites top-level && / ||
    const untouched = proc.rewritePs51Command('Write-Output "a && b" ; (echo "c || d")');
    expect(untouched).toBe('Write-Output "a && b" ; (echo "c || d")');

    const rewritten = proc.rewritePs51Command('cmdA && cmdB || cmdC');
    expect(rewritten).toContain('if ($_nan_ok)');
    expect(rewritten).toContain('if (-not $_nan_ok)');

    const shellOpt = process.platform === 'win32' ? ('powershell' as const) : ('auto' as const);

    // a (exit 0) && b || c -> runs b, skips c, exits 0
    const resSuccess = await proc.shellExec({
      command:
        'node -e "process.exit(0)" && node -e "console.log(\'ran_b\')" || node -e "console.log(\'ran_c\')"',
      shell: shellOpt,
    });
    expect(resSuccess.ok).toBe(true);
    expect(resSuccess.data?.stdout).toContain('ran_b');
    expect(resSuccess.data?.stdout).not.toContain('ran_c');

    // a (exit 1) && b || c -> skips b, runs c, exits 0
    const resFallback = await proc.shellExec({
      command:
        'node -e "process.exit(1)" && node -e "console.log(\'ran_b\')" || node -e "console.log(\'ran_c\')"',
      shell: shellOpt,
    });
    expect(resFallback.ok).toBe(true);
    expect(resFallback.data?.stdout).not.toContain('ran_b');
    expect(resFallback.data?.stdout).toContain('ran_c');

    // a (exit 3) && b -> skips b, propagates exit code 3
    const resExitCode = await proc.shellExec({
      command: 'node -e "process.exit(3)" && node -e "console.log(\'ran_b\')"',
      shell: shellOpt,
    });
    expect(resExitCode.ok).toBe(false);
    expect(resExitCode.data?.exitCode).toBe(3);

    // Chinese UTF-8 output
    const resCn = await proc.shellExec({
      command: 'node -e "console.log(\'你好世界\')"',
      shell: shellOpt,
    });
    expect(resCn.ok).toBe(true);
    expect(resCn.data?.stdout).toContain('你好世界');

    // GB18030 fallback decoding on Windows when replacement char would appear in UTF-8
    if (process.platform === 'win32') {
      // GB18030 bytes for "中文" (0xD6 0xD0 0xCE 0xC4)
      const gbBuf = Buffer.from([0xd6, 0xd0, 0xce, 0xc4]);
      expect(proc.decodeShellBuffer(gbBuf)).toBe('中文');
    }

    // Idle timeout: emits output once, then goes quiet -> triggers idle timeout
    const idleRes = await proc.shellExec({
      command: 'node -e "console.log(\'tick\'); setTimeout(() => {}, 10000)"',
      idleTimeoutMs: 400,
      timeoutMs: 10_000,
      shell: shellOpt,
    });
    expect(idleRes.ok).toBe(false);
    expect(idleRes.status).toBe('timeout');
    expect(idleRes.data?.timeoutKind).toBe('idle');

    // Hard timeout
    const hardRes = await proc.shellExec({
      command: 'node -e "setInterval(() => console.log(\'alive\'), 100)"',
      idleTimeoutMs: 5000,
      timeoutMs: 500,
      shell: shellOpt,
    });
    expect(hardRes.ok).toBe(false);
    expect(hardRes.status).toBe('timeout');
    expect(hardRes.data?.timeoutKind).toBe('hard');
  });

  it('AC-S7: shadowCreate refuses copy fallback on file symlink EPERM and rolls back cleanly', async () => {
    const root = makeTempDir('ac-s7');
    const sourceRoot = join(root, 'source');
    const worktreeRoot = join(root, 'worktrees');
    const shadowRoot = join(worktreeRoot, 'shadow-1');

    mkdirSync(join(sourceRoot, 'sub'), { recursive: true });
    mkdirSync(worktreeRoot, { recursive: true });
    writeFileSync(join(sourceRoot, 'root.txt'), 'hello', 'utf8');
    writeFileSync(join(sourceRoot, 'sub', 'nested.txt'), 'world', 'utf8');

    const res = await fsOps.shadowCreate({
      shadowRoot,
      sourceRoot,
      worktreeRoot,
      symlinkImpl: async (target, linkPath, type) => {
        if (type === 'file') {
          const err = new Error('operation not permitted, symlink') as NodeJS.ErrnoException;
          err.code = 'EPERM';
          throw err;
        }
        await import('node:fs/promises').then((fsp) => fsp.symlink(target, linkPath, type));
      },
    });

    expect(res.ok).toBe(false);
    expect(res.status).toBe('permission_denied');
    expect(res.message?.toLowerCase()).toContain('developer mode');
    expect(existsSync(shadowRoot)).toBe(false);
  });

  it('AC-S8: shadowCreate + shadowRemove keeps source intact, blocks on real file, enforces worktreeRoot', async () => {
    const root = makeTempDir('ac-s8');
    const sourceRoot = join(root, 'source');
    const worktreeRoot = join(root, 'worktrees');
    const shadowRoot = join(worktreeRoot, 'shadow-ws');
    const subWt = join(root, 'sub-wt');

    mkdirSync(join(sourceRoot, 'packages', 'app'), { recursive: true });
    mkdirSync(join(sourceRoot, 'docs'), { recursive: true });
    mkdirSync(worktreeRoot, { recursive: true });
    mkdirSync(subWt, { recursive: true });
    writeFileSync(join(sourceRoot, 'top.txt'), 'top-content', 'utf8');
    writeFileSync(join(sourceRoot, 'docs', 'guide.md'), 'guide', 'utf8');
    writeFileSync(join(subWt, 'wt.txt'), 'worktree-content', 'utf8');

    const probe = await env.probeSymlink({ dir: root });
    expect(probe.ok).toBe(true);
    if (!probe.data?.fileSymlink) {
      // Host OS disallows unprivileged file symlinks (e.g., Windows without Developer Mode); skip positive mount
      return;
    }

    const created = await fsOps.shadowCreate({
      shadowRoot,
      sourceRoot,
      worktreeRoot,
      worktreeSubRepos: [{ relPath: 'packages/app', worktreePath: subWt }],
    });
    expect(created.ok).toBe(true);
    expect(lstatSync(join(shadowRoot, 'top.txt')).isSymbolicLink()).toBe(true);
    expect(lstatSync(join(shadowRoot, 'docs')).isSymbolicLink()).toBe(true);
    expect(lstatSync(join(shadowRoot, 'packages')).isDirectory()).toBe(true);
    expect(lstatSync(join(shadowRoot, 'packages', 'app')).isSymbolicLink()).toBe(true);
    expect(readFileSync(join(shadowRoot, 'packages', 'app', 'wt.txt'), 'utf8')).toBe('worktree-content');

    // Out-of-bounds worktreeRoot -> permission_denied
    const outsideRemove = await fsOps.shadowRemove({
      shadowPath: shadowRoot,
      worktreeRoot: join(root, 'other-dir'),
    });
    expect(outsideRemove.ok).toBe(false);
    expect(outsideRemove.status).toBe('permission_denied');
    expect(existsSync(shadowRoot)).toBe(true);

    // Inject unexpected real file -> blocked, does not delete it
    const intruder = join(shadowRoot, 'packages', 'unexpected.txt');
    writeFileSync(intruder, 'keep-me', 'utf8');
    const blockedRemove = await fsOps.shadowRemove({ shadowPath: shadowRoot, worktreeRoot });
    expect(blockedRemove.ok).toBe(false);
    expect(blockedRemove.status).toBe('blocked');
    expect(existsSync(intruder)).toBe(true);

    // Remove real file, then shadowRemove succeeds cleanly and source files remain intact
    rmSync(intruder);
    const cleanRemove = await fsOps.shadowRemove({ shadowPath: shadowRoot, worktreeRoot });
    expect(cleanRemove.ok).toBe(true);
    expect(existsSync(shadowRoot)).toBe(false);
    expect(readFileSync(join(sourceRoot, 'top.txt'), 'utf8')).toBe('top-content');
    expect(readFileSync(join(sourceRoot, 'docs', 'guide.md'), 'utf8')).toBe('guide');
    expect(readFileSync(join(subWt, 'wt.txt'), 'utf8')).toBe('worktree-content');
  });

  it('AC-S9: snapshotCommit falls back to NaN Studio identity when git user config is missing', async () => {
    const root = makeTempDir('ac-s9');
    const repo = join(root, 'repo');
    const emptyGitConfig = join(root, 'empty.gitconfig');
    mkdirSync(repo, { recursive: true });
    writeFileSync(emptyGitConfig, '', 'utf8');

    const prevGlobal = process.env['GIT_CONFIG_GLOBAL'];
    const prevSystem = process.env['GIT_CONFIG_SYSTEM'];
    const prevNosystem = process.env['GIT_CONFIG_NOSYSTEM'];

    try {
      process.env['GIT_CONFIG_GLOBAL'] = emptyGitConfig;
      process.env['GIT_CONFIG_SYSTEM'] = emptyGitConfig;
      process.env['GIT_CONFIG_NOSYSTEM'] = '1';

      const initRes = await proc.shellExec({ cwd: repo, command: 'git init -b main' });
      expect(initRes.ok).toBe(true);

      writeFileSync(join(repo, 'file.txt'), 'hello identity fallback', 'utf8');
      const snap = await git.snapshotCommit({ repo, message: 'snap without identity' });
      expect(snap.ok).toBe(true);
      expect(snap.data?.committed).toBe(true);
      expect(snap.data?.fallbackIdentity).toBe(true);

      // No-op snapshot returns committed: false
      const noop = await git.snapshotCommit({ repo, message: 'nothing changed' });
      expect(noop.ok).toBe(true);
      expect(noop.data?.committed).toBe(false);
    } finally {
      if (prevGlobal === undefined) delete process.env['GIT_CONFIG_GLOBAL'];
      else process.env['GIT_CONFIG_GLOBAL'] = prevGlobal;
      if (prevSystem === undefined) delete process.env['GIT_CONFIG_SYSTEM'];
      else process.env['GIT_CONFIG_SYSTEM'] = prevSystem;
      if (prevNosystem === undefined) delete process.env['GIT_CONFIG_NOSYSTEM'];
      else process.env['GIT_CONFIG_NOSYSTEM'] = prevNosystem;
    }
  });

  it('AC-S10: index.lock causes status=locked with data.lockPath and never deletes index.lock', async () => {
    const { repo } = await initTempGitRepo('ac-s10');
    const lockPath = join(repo, '.git', 'index.lock');
    writeFileSync(lockPath, 'locked-by-test', 'utf8');
    writeFileSync(join(repo, 'new.txt'), 'change', 'utf8');

    const snap = await git.snapshotCommit({ repo, message: 'should fail locked' });
    expect(snap.ok).toBe(false);
    expect(snap.status).toBe('locked');
    const actualLockPath = (snap.data as unknown as { lockPath: string }).lockPath;
    const sameLock = await fsOps.samePath({ a: actualLockPath, b: lockPath });
    expect(sameLock.data?.same).toBe(true);
    expect(existsSync(lockPath)).toBe(true);
  });

  it('git worktree, landing, CAS update-ref, stash, conflicts, diffSummary & diffFile', async () => {
    const { root, repo } = await initTempGitRepo('git-ops');

    // Worktree add, list, commit, listWorktreeDirs, remove
    const wtBase = join(root, 'wts');
    mkdirSync(wtBase, { recursive: true });
    const wtPath = join(wtBase, 'wt-feat');
    const wtAdd = await git.worktreeAdd({ repo, path: wtPath, branch: 'feat/x' });
    expect(wtAdd.ok).toBe(true);
    expect(wtAdd.data?.reused).toBe(false);

    const listedWtDirs = await fsOps.listWorktreeDirs({ baseDir: wtBase });
    expect(listedWtDirs.ok).toBe(true);
    expect(listedWtDirs.data?.dirs.length).toBe(1);
    expect(listedWtDirs.data?.dirs[0]?.isWorktree).toBe(true);
    expect(listedWtDirs.data?.dirs[0]?.branch).toBe('feat/x');

    const wtList = await git.worktreeList({ repo });
    expect(wtList.ok).toBe(true);
    expect(wtList.data?.worktrees.length).toBe(2);

    writeFileSync(join(wtPath, 'feature.txt'), 'line1\nline2\n', 'utf8');
    const wtCommit = await git.snapshotCommit({ repo: wtPath, message: 'feat commit' });
    expect(wtCommit.ok).toBe(true);

    // CAS commitTreeUpdateRef on another branch while main is checked out
    const baseHead = (await git.headCommit({ repo })).data!.commit;
    await proc.shellExec({ cwd: repo, command: 'git branch target-branch' });

    const casOk = await git.commitTreeUpdateRef({
      repo,
      ref: 'refs/heads/target-branch',
      sourceRef: 'feat/x',
      expectedOldCommit: baseHead,
      message: 'cas squash',
      style: 'squash',
    });
    expect(casOk.ok).toBe(true);

    const casStale = await git.commitTreeUpdateRef({
      repo,
      ref: 'refs/heads/target-branch',
      sourceRef: 'feat/x',
      expectedOldCommit: baseHead,
      message: 'cas stale',
    });
    expect(casStale.ok).toBe(false);
    expect(casStale.status).toBe('blocked');

    // diffSummary & diffFile (including maxBytes hard cap)
    const sum = await git.diffSummary({ repo, left: baseHead, right: 'feat/x' });
    expect(sum.ok).toBe(true);
    expect(sum.data?.files.find((f) => f.path === 'feature.txt')?.insertions).toBe(2);

    const filePatch = await git.diffFile({ repo, left: baseHead, right: 'feat/x', path: 'feature.txt' });
    expect(filePatch.ok).toBe(true);
    expect(filePatch.data?.patch).toContain('+line1');

    const cappedPatch = await git.diffFile({
      repo,
      left: baseHead,
      right: 'feat/x',
      path: 'feature.txt',
      maxBytes: 10,
    });
    expect(cappedPatch.ok).toBe(false);
    expect(cappedPatch.status).toBe('blocked');

    // diffBinary + applyPatch on dirty working tree
    writeFileSync(join(repo, 'README.md'), '# patch test\n', 'utf8');
    const patchRes = await git.diffBinary({ repo });
    expect(patchRes.ok).toBe(true);
    expect(patchRes.data?.patch).toContain('patch test');
    await proc.shellExec({ cwd: repo, command: 'git checkout -- README.md' });
    const applied = await git.applyPatch({ repo, patch: patchRes.data!.patch });
    expect(applied.ok).toBe(true);
    expect(readFileSync(join(repo, 'README.md'), 'utf8')).toContain('patch test');
    await proc.shellExec({ cwd: repo, command: 'git checkout -- README.md' });

    // Remove worktree & reuse existing branch
    const wtRem = await git.worktreeRemove({ repo, path: wtPath });
    expect(wtRem.ok).toBe(true);
    const wtReuse = await git.worktreeAdd({ repo, path: wtPath, branch: 'feat/x' });
    expect(wtReuse.ok).toBe(true);
    expect(wtReuse.data?.reused).toBe(true);
    await git.worktreeRemove({ repo, path: wtPath, force: true });

    // Stash push + drop by marker
    writeFileSync(join(repo, 'untracked.txt'), 'u', 'utf8');
    const sp = await git.stashPush({ repo, message: 'nan:carry:123', includeUntracked: true });
    expect(sp.ok).toBe(true);
    expect(sp.data?.stashed).toBe(true);
    expect(existsSync(join(repo, 'untracked.txt'))).toBe(false);
    const sd = await git.stashDropByMarker({ repo, marker: 'nan:carry:123' });
    expect(sd.ok).toBe(true);
    expect(sd.data?.dropped).toBe(1);

    // Conflict + 3-marker check + mergeAbort
    await proc.shellExec({ cwd: repo, command: 'git checkout -b branch-a' });
    writeFileSync(join(repo, 'README.md'), 'from-a\n', 'utf8');
    await git.snapshotCommit({ repo, message: 'a edit' });
    await proc.shellExec({ cwd: repo, command: 'git checkout main' });
    writeFileSync(join(repo, 'README.md'), 'from-main\n', 'utf8');
    await git.snapshotCommit({ repo, message: 'main edit' });

    const merged = await git.merge({ repo, branch: 'branch-a' });
    expect(merged.ok).toBe(false);
    expect(merged.status).toBe('conflict');

    const conf1 = await git.conflicts({ repo });
    expect(conf1.ok).toBe(true);
    expect(conf1.data?.unresolved).toContain('README.md');

    // Remove markers -> resolved
    writeFileSync(join(repo, 'README.md'), 'resolved content\n', 'utf8');
    const conf2 = await git.conflicts({ repo });
    expect(conf2.data?.unresolved).toEqual([]);
    expect(conf2.data?.resolved).toContain('README.md');

    const aborted = await git.mergeAbort({ repo });
    expect(aborted.ok).toBe(true);

    // revListCount, mergeBase, branchDelete, and untracked diffFile
    const counts = await git.revListCount({ repo, leftRef: 'main', rightRef: 'branch-a' });
    expect(counts.ok).toBe(true);
    expect(counts.data?.behind).toBeGreaterThanOrEqual(1);
    expect(counts.data?.ahead).toBeGreaterThanOrEqual(1);

    const mb = await git.mergeBase({ repo, refA: 'main', refB: 'branch-a' });
    expect(mb.ok).toBe(true);
    expect(mb.data?.commit).toBeTruthy();

    const delOk = await git.branchDelete({ repo, branch: 'branch-a', force: true });
    expect(delOk.ok).toBe(true);
    expect(delOk.data?.deleted).toBe(true);

    const delMissing = await git.branchDelete({ repo, branch: 'branch-a', force: true });
    expect(delMissing.ok).toBe(true);
    expect(delMissing.data?.deleted).toBe(false);

    const delCheckedOut = await git.branchDelete({ repo, branch: 'main', force: true });
    expect(delCheckedOut.ok).toBe(false);
    expect(delCheckedOut.status).toBe('blocked');

    writeFileSync(join(repo, 'brand-new.txt'), 'lineA\nlineB\n', 'utf8');
    const untrackedSum = await git.diffSummary({ repo, left: 'HEAD', includeUntracked: true });
    expect(untrackedSum.ok).toBe(true);
    expect(untrackedSum.data?.files.some((f) => f.path === 'brand-new.txt')).toBe(true);

    const untrackedPatch = await git.diffFile({ repo, left: 'HEAD', path: 'brand-new.txt' });
    expect(untrackedPatch.ok).toBe(true);
    expect(untrackedPatch.data?.patch).toContain('new file mode 100644');
    expect(untrackedPatch.data?.patch).toContain('+lineA');
    expect(untrackedPatch.data?.patch).toContain('+lineB');

    // logRange filters out merge commits and returns real commit subjects
    await proc.shellExec({ cwd: repo, command: 'git checkout -b log-feat' });
    writeFileSync(join(repo, 'log1.txt'), '1\n', 'utf8');
    await git.snapshotCommit({ repo, message: 'feat: first range commit' });
    await proc.shellExec({ cwd: repo, command: 'git checkout main' });
    writeFileSync(join(repo, 'main-extra.txt'), 'm\n', 'utf8');
    await git.snapshotCommit({ repo, message: 'chore: main advance' });
    await proc.shellExec({ cwd: repo, command: 'git checkout log-feat' });
    const mergeMain = await git.merge({ repo, branch: 'main', message: "Merge branch 'main' into log-feat" });
    expect(mergeMain.ok).toBe(true);
    writeFileSync(join(repo, 'log2.txt'), '2\n', 'utf8');
    await git.snapshotCommit({ repo, message: 'fix: second range commit' });

    const rangeRes = await git.logRange({ repo, baseRef: 'main', headRef: 'log-feat' });
    expect(rangeRes.ok).toBe(true);
    expect(rangeRes.data?.subjects).toEqual(['fix: second range commit', 'feat: first range commit']);

    const emptyRangeRes = await git.logRange({ repo, baseRef: 'main', headRef: 'main' });
    expect(emptyRangeRes.ok).toBe(true);
    expect(emptyRangeRes.data?.subjects).toEqual([]);
    await proc.shellExec({ cwd: repo, command: 'git checkout main' });

    // mergeContinue must ignore an inherited GIT_EDITOR (e.g. GIT_EDITOR=false)
    await proc.shellExec({ cwd: repo, command: 'git checkout -b merge-cont-feat' });
    writeFileSync(join(repo, 'cont.txt'), 'feat\n', 'utf8');
    await git.snapshotCommit({ repo, message: 'feat: cont' });
    await proc.shellExec({ cwd: repo, command: 'git checkout main' });
    writeFileSync(join(repo, 'cont.txt'), 'main\n', 'utf8');
    await git.snapshotCommit({ repo, message: 'main: cont' });
    await proc.shellExec({ cwd: repo, command: 'git checkout merge-cont-feat' });
    const conflictMerge = await git.merge({ repo, branch: 'main' });
    expect(conflictMerge.ok).toBe(false);
    expect(conflictMerge.status).toBe('conflict');
    writeFileSync(join(repo, 'cont.txt'), 'resolved\n', 'utf8');
    await proc.shellExec({ cwd: repo, command: 'git add cont.txt' });
    const prevGitEditor = process.env['GIT_EDITOR'];
    process.env['GIT_EDITOR'] = 'false';
    try {
      const continued = await git.mergeContinue({ repo });
      expect(continued.ok, continued.message).toBe(true);
      expect(continued.data?.merged).toBe(true);
      expect(continued.data?.commit).toBeTruthy();
    } finally {
      if (prevGitEditor === undefined) delete process.env['GIT_EDITOR'];
      else process.env['GIT_EDITOR'] = prevGitEditor;
    }
    await proc.shellExec({ cwd: repo, command: 'git checkout main' });
  });

  it('env & fs helpers: probeBinary, scanRepos, copyPaths, resolveSafePath, samePath, dirSize, listWorktreeDirs', async () => {
    const nodeProbe = await env.probeBinary({ name: 'node' });
    expect(nodeProbe.ok).toBe(true);
    expect(nodeProbe.data?.version).toContain('v');

    const root = makeTempDir('fs-helpers');
    const subA = join(root, 'sub-a');
    const hiddenAi = join(root, '.ai');
    const skipped = join(root, 'node_modules', 'ignored-repo');
    mkdirSync(join(root, '.git'), { recursive: true });
    mkdirSync(join(subA, '.git'), { recursive: true });
    mkdirSync(join(hiddenAi, '.git'), { recursive: true });
    mkdirSync(join(skipped, '.git'), { recursive: true });
    writeFileSync(join(root, '.git', 'HEAD'), 'ref: refs/heads/main\n', 'utf8');
    writeFileSync(join(subA, '.git', 'HEAD'), 'ref: refs/heads/dev\n', 'utf8');
    writeFileSync(join(hiddenAi, '.git', 'HEAD'), 'ref: refs/heads/ai\n', 'utf8');

    const scan = await fsOps.scanRepos({ root });
    expect(scan.ok).toBe(true);
    const rels = scan.data!.repos.map((r) => r.relPath);
    expect(rels).toContain('.');
    expect(rels).toContain('sub-a');
    expect(rels).toContain('.ai');
    expect(rels).not.toContain('node_modules/ignored-repo');

    const safeBad = await fsOps.resolveSafePath({ root, rel: '../escape' });
    expect(safeBad.ok).toBe(false);
    expect(safeBad.status).toBe('permission_denied');

    const safeAbs = await fsOps.resolveSafePath({ root, rel: resolve(root, 'sub-a') });
    expect(safeAbs.ok).toBe(false);
    expect(safeAbs.status).toBe('permission_denied');

    const same = await fsOps.samePath({ a: root, b: join(root, 'sub-a', '..') });
    expect(same.ok).toBe(true);
    expect(same.data?.same).toBe(true);

    // dirSize does not follow directory symlinks/junctions
    const externalDir = makeTempDir('ext-size');
    writeFileSync(join(externalDir, 'big.bin'), Buffer.alloc(4096, 1));
    const linkInSub = join(subA, 'ext-link');
    symlinkSync(externalDir, linkInSub, process.platform === 'win32' ? 'junction' : 'dir');
    const sz = await fsOps.dirSize({ path: subA });
    expect(sz.ok).toBe(true);
    expect(sz.data?.bytes).toBeLessThan(4096);

    // copyPaths copies missing and skips existing
    const srcCopy = makeTempDir('copy-src');
    const dstCopy = makeTempDir('copy-dst');
    writeFileSync(join(srcCopy, 'a.txt'), 'from-src', 'utf8');
    writeFileSync(join(srcCopy, 'b.txt'), 'from-src-b', 'utf8');
    writeFileSync(join(dstCopy, 'b.txt'), 'existing-b', 'utf8');
    const copied = await fsOps.copyPaths({ src: srcCopy, dst: dstCopy, relPaths: ['a.txt', 'b.txt'] });
    expect(copied.ok).toBe(true);
    expect(copied.data?.copied).toEqual(['a.txt']);
    expect(copied.data?.skipped).toEqual(['b.txt']);
    expect(readFileSync(join(dstCopy, 'b.txt'), 'utf8')).toBe('existing-b');
  });
});
