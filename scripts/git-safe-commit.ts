import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

interface CommitOptions {
  readonly message?: string;
  readonly files: readonly string[];
  readonly all: boolean;
  readonly push: boolean;
  readonly dryRun: boolean;
  readonly allowDetached: boolean;
  readonly json: boolean;
}

const ROOT = resolve(import.meta.dirname, '..');

const FORBIDDEN_PATTERNS: readonly RegExp[] = [
  /(^|\/)\.env($|\.)/i,
  /(^|\/)\.ns\/synced-assets(\/|$)/i,
  /(^|\/)\.ns\/attachments(\/|$)/i,
  /(^|\/)\.ns\/ux-shots(\/|$)/i,
  /(^|\/)\.ns\/assets\/mcp\/.*\.local\.json$/i,
  /(^|\/)\.nan-studio\/runtime(\/|$)/i,
  /(^|\/)\.switchboard(\/|$)/i,
  /(^|\/)dist(\/|$)/i,
  /(^|\/)dist-types(\/|$)/i,
  /(^|\/)node_modules(\/|$)/i,
  /(^|\/)coverage(\/|$)/i,
  /(^|\/)playwright-report(\/|$)/i,
  /(^|\/)test-results(\/|$)/i,
  /\.local\.json$/i,
  /\.tgz$/i,
  /\.log$/i,
];

function resolveGitBinary(): string {
  const probe = spawnSync('git', ['--version'], { encoding: 'utf8', shell: false });
  if (probe.status === 0) return 'git';

  if (process.platform === 'win32') {
    const localAppData = process.env['LOCALAPPDATA'];
    if (localAppData) {
      const ugitBase = join(localAppData, 'UGit');
      if (existsSync(ugitBase)) {
        const dirs = readdirSync(ugitBase)
          .filter((d) => d.startsWith('app-'))
          .sort();
        for (let i = dirs.length - 1; i >= 0; i--) {
          const candidate = join(ugitBase, dirs[i]!, 'resources', 'app', 'git', 'cmd', 'git.exe');
          if (existsSync(candidate)) return candidate;
        }
      }
    }
  }
  throw new Error('未在 PATH 或本机 UGit 目录找到 git 可执行文件。');
}

function runGit(
  gitBin: string,
  args: readonly string[],
): { readonly code: number; readonly stdout: string; readonly stderr: string } {
  const res = spawnSync(gitBin, args, {
    cwd: ROOT,
    encoding: 'utf8',
    shell: false,
  });
  return {
    code: res.status ?? 1,
    // Leading spaces are part of the porcelain status columns.
    stdout: (res.stdout ?? '').trimEnd(),
    stderr: (res.stderr ?? '').trim(),
  };
}

function parseArgs(argv: readonly string[]): CommitOptions {
  let message: string | undefined;
  const files: string[] = [];
  let all = false;
  let push = false;
  let dryRun = false;
  let allowDetached = false;
  let json = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === '--help' || arg === '-h') {
      console.log(
        [
          '用法: pnpm git:commit [选项] [文件路径...]',
          '  -m, --message <信息>   提交信息（省略时仅做 dry-run 核对，不执行 commit）',
          '  --files <a,b>          指定待提交文件（逗号分隔）',
          '  --all                  纳入全部非禁提变更文件',
          '  --push                 提交完成后执行普通 git push（严禁 --force）',
          '  --dry-run              仅检查状态与禁提拦截清单，不执行写入',
          '  --allow-detached       允许在 detached HEAD 上提交',
          '  --json                 输出 JSON 报告',
        ].join('\n'),
      );
      process.exit(0);
    }
    if ((arg === '-m' || arg === '--message') && argv[i + 1]) {
      message = argv[++i]!;
    } else if (arg === '--files' && argv[i + 1]) {
      for (const f of argv[++i]!.split(',')) {
        const trimmed = f.trim();
        if (trimmed) files.push(trimmed);
      }
    } else if (arg === '--all') {
      all = true;
    } else if (arg === '--push') {
      push = true;
    } else if (arg === '--dry-run') {
      dryRun = true;
    } else if (arg === '--allow-detached') {
      allowDetached = true;
    } else if (arg === '--json') {
      json = true;
    } else if (!arg.startsWith('-')) {
      files.push(arg);
    }
  }

  return {
    ...(message ? { message } : {}),
    files,
    all,
    push,
    dryRun: dryRun || !message,
    allowDetached,
    json,
  };
}

function normalizeRelPath(p: string): string {
  return p.replace(/\\/g, '/').replace(/^\.\//, '');
}

function isForbiddenPath(relPath: string): boolean {
  const norm = normalizeRelPath(relPath);
  return FORBIDDEN_PATTERNS.some((re) => re.test(norm));
}

function parsePorcelainPaths(stdout: string): string[] {
  if (!stdout) return [];
  const out: string[] = [];
  for (const rawLine of stdout.split(/\r?\n/)) {
    if (rawLine.length < 4) continue;
    let body = rawLine.slice(3).trim();
    const renameIdx = body.indexOf(' -> ');
    if (renameIdx >= 0) {
      body = body.slice(renameIdx + 4).trim();
    }
    if (body.startsWith('"') && body.endsWith('"')) {
      body = body.slice(1, -1);
    }
    if (body) out.push(normalizeRelPath(body));
  }
  return [...new Set(out)];
}

function main(): void {
  const opts = parseArgs(process.argv.slice(2));
  const gitBin = resolveGitBinary();

  const branchRes = runGit(gitBin, ['branch', '--show-current']);
  const branch = branchRes.stdout;
  if (!branch && !opts.allowDetached) {
    throw new Error('当前处于 detached HEAD 状态，已中止提交（如需强制允许请传 --allow-detached）。');
  }

  const statusRes = runGit(gitBin, ['-c', 'core.quotepath=off', 'status', '--porcelain=v1', '-uall']);
  if (statusRes.code !== 0) {
    throw new Error(`git status 执行失败: ${statusRes.stderr}`);
  }
  const changedFiles = parsePorcelainPaths(statusRes.stdout);

  const requestedFiles =
    opts.files.length > 0 ? opts.files.map(normalizeRelPath) : opts.all || opts.dryRun ? changedFiles : [];

  const blocked = requestedFiles.filter(isForbiddenPath);
  const allowed = requestedFiles.filter((f) => !isForbiddenPath(f));

  if (opts.files.length > 0 && blocked.length > 0) {
    throw new Error(`显式指定的文件命中禁提规则，已拦截: ${blocked.join(', ')}`);
  }

  const aheadRes = runGit(gitBin, ['rev-list', '--count', '@{u}..HEAD']);
  const aheadCount = aheadRes.code === 0 ? Number(aheadRes.stdout) || 0 : 0;

  if (opts.dryRun) {
    const report = {
      ok: true,
      mode: 'dry-run',
      branch: branch || '(detached)',
      aheadCount,
      allowedFiles: allowed,
      blockedFiles: blocked,
    };
    if (opts.json) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      console.log(`分支: ${report.branch}（未推送提交: ${report.aheadCount}）`);
      console.log(`可提交文件 (${allowed.length}):`);
      for (const f of allowed) console.log(`  + ${f}`);
      if (blocked.length > 0) {
        console.log(`已拦截禁提文件 (${blocked.length}):`);
        for (const f of blocked) console.log(`  ! ${f}`);
      }
      console.log('提示: 传入 -m "<提交信息>" 并配合 --all 或指定文件路径即可执行真实提交。');
    }
    return;
  }

  if (allowed.length === 0 && !opts.push) {
    throw new Error('没有可提交的变更文件（如需纳入全部合法变更，请同时传入 --all 或显式列出文件）。');
  }

  let commitSha: string | null = null;
  if (allowed.length > 0) {
    // git commit takes the whole index, including files staged before this script ran.
    // Staged deletions are fine: they only stop tracking the file.
    const stagedRes = runGit(gitBin, [
      'diff',
      '--cached',
      '--name-only',
      '--no-renames',
      '--diff-filter=d',
      '-z',
    ]);
    if (stagedRes.code !== 0) {
      throw new Error(`无法检查暂存区: ${stagedRes.stderr}`);
    }
    const stagedBlocked = stagedRes.stdout.split('\0').filter((f) => f && isForbiddenPath(f));
    if (stagedBlocked.length > 0) {
      throw new Error(
        `暂存区已有禁提文件，未提交: ${stagedBlocked.join(', ')}。请先执行 git restore --staged -- <文件>。`,
      );
    }
    const addRes = runGit(gitBin, ['add', '--', ...allowed]);
    if (addRes.code !== 0) {
      throw new Error(`git add 失败: ${addRes.stderr}`);
    }
    const commitRes = runGit(gitBin, ['commit', '-m', opts.message!]);
    if (commitRes.code !== 0) {
      throw new Error(`git commit 失败: ${commitRes.stderr || commitRes.stdout}`);
    }
    commitSha = runGit(gitBin, ['rev-parse', '--short', 'HEAD']).stdout;
  }

  let pushed = false;
  if (opts.push) {
    const pushRes = runGit(gitBin, ['push']);
    if (pushRes.code !== 0) {
      throw new Error(`git push 失败: ${pushRes.stderr || pushRes.stdout}`);
    }
    pushed = true;
  }

  const result = {
    ok: true,
    mode: 'commit',
    branch: branch || '(detached)',
    commitSha,
    committedFiles: allowed.length,
    blockedSkipped: blocked,
    pushed,
  };
  if (opts.json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    console.log(
      `提交完成: 分支=${result.branch} sha=${result.commitSha ?? '无新提交'} 文件数=${result.committedFiles} pushed=${result.pushed}`,
    );
    if (blocked.length > 0) {
      console.log(`已跳过禁提文件 (${blocked.length}): ${blocked.join(', ')}`);
    }
  }
}

try {
  main();
} catch (err: unknown) {
  console.error(`git:commit 失败: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
}
