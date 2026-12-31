import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { currentRelease, saveApproval } from './release-approval.js';

interface PreflightOptions {
  readonly skipCheck: boolean;
  readonly skipBuild: boolean;
  readonly skipSmoke: boolean;
  readonly requireClean: boolean;
  readonly requireBranch: string | null;
  readonly json: boolean;
}

const ROOT = resolve(import.meta.dirname, '..');

function parseArgs(argv: readonly string[]): PreflightOptions {
  let skipCheck = false;
  let skipBuild = false;
  let skipSmoke = false;
  let requireClean = false;
  let requireBranch: string | null = null;
  let json = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === '--help' || arg === '-h') {
      console.log(
        [
          '用法: pnpm release:preflight [选项]',
          '  --skip-check            跳过 pnpm check',
          '  --skip-build            跳过 pnpm build:release',
          '  --skip-smoke            跳过 npm pack 临时全局安装冒烟',
          '  --require-clean         要求工作区 git status 完全干净，否则退出码非 0',
          '  --require-branch <name> 要求当前处于指定分支（例如 main），否则退出码非 0',
          '  --json                  输出 JSON 报告',
        ].join('\n'),
      );
      process.exit(0);
    }
    if (arg === '--skip-check') skipCheck = true;
    else if (arg === '--skip-build') skipBuild = true;
    else if (arg === '--skip-smoke') skipSmoke = true;
    else if (arg === '--require-clean') requireClean = true;
    else if (arg === '--require-branch' && argv[i + 1]) requireBranch = argv[++i]!;
    else if (arg === '--json') json = true;
  }

  return { skipCheck, skipBuild, skipSmoke, requireClean, requireBranch, json };
}

function runCommand(
  cmd: string,
  args: readonly string[],
  inherit: boolean,
  cwd = ROOT,
  env: NodeJS.ProcessEnv = process.env,
): { readonly code: number; readonly stdout: string; readonly stderr: string } {
  const useCmdShim = process.platform === 'win32' && (cmd === 'pnpm' || cmd === 'npm');
  const actualCmd = useCmdShim ? (process.env['ComSpec'] ?? 'cmd.exe') : cmd;
  const actualArgs = useCmdShim ? ['/d', '/s', '/c', cmd, ...args] : [...args];
  const res = spawnSync(actualCmd, actualArgs, {
    cwd,
    env,
    encoding: 'utf8',
    stdio: inherit ? 'inherit' : 'pipe',
    shell: false,
  });
  return {
    code: res.status ?? 1,
    stdout: (res.stdout ?? '').trim(),
    stderr: (res.stderr ?? '').trim(),
  };
}

function findEntryArtifact(distDir: string, baseName: string): string | null {
  for (const ext of ['.mjs', '.js']) {
    const p = join(distDir, `${baseName}${ext}`);
    if (existsSync(p) && statSync(p).size > 0) return `dist/${baseName}${ext}`;
  }
  return null;
}

function runPackSmoke(
  releaseDir: string,
  expectedVersion: string,
): {
  readonly packedTgz: string;
  readonly cliVersion: string;
} {
  const tmpRoot = mkdtempSync(join(tmpdir(), 'nan-release-smoke-'));
  try {
    const packDir = join(tmpRoot, 'pack');
    const prefixDir = join(tmpRoot, 'prefix');
    mkdirSync(packDir, { recursive: true });
    mkdirSync(prefixDir, { recursive: true });
    const packRes = runCommand('npm', ['pack', '--pack-destination', packDir], false, releaseDir);
    if (packRes.code !== 0) {
      throw new Error(`npm pack 失败: ${packRes.stderr || packRes.stdout}`);
    }
    const tgzName = readdirSync(packDir).find((f) => f.endsWith('.tgz'));
    if (!tgzName) {
      throw new Error(`npm pack 未生成 .tgz 文件 (stdout=${packRes.stdout.slice(0, 200)})`);
    }
    const tgzPath = join(packDir, tgzName);
    const installRes = runCommand('npm', ['install', '-g', '--prefix', prefixDir, tgzPath], false, tmpRoot, {
      ...process.env,
      npm_config_loglevel: 'error',
    });
    if (installRes.code !== 0) {
      throw new Error(`临时全局安装失败: ${installRes.stderr || installRes.stdout}`);
    }
    const binPath = process.platform === 'win32' ? join(prefixDir, 'nan.cmd') : join(prefixDir, 'bin', 'nan');
    if (!existsSync(binPath)) {
      throw new Error(`安装后未找到可执行文件: ${binPath}`);
    }
    const verCmd = process.platform === 'win32' ? (process.env['ComSpec'] ?? 'cmd.exe') : binPath;
    const verArgs =
      process.platform === 'win32' ? ['/d', '/s', '/c', binPath, 'version', '--json'] : ['version', '--json'];
    const verRes = spawnSync(verCmd, verArgs, {
      cwd: tmpRoot,
      encoding: 'utf8',
      stdio: 'pipe',
      shell: false,
      env: { ...process.env, HOME: tmpRoot, USERPROFILE: tmpRoot, NAN_STUDIO_CHANNEL: 'prod' },
    });
    if (verRes.status !== 0) {
      throw new Error(`nan version --json 执行失败: ${verRes.stderr || verRes.stdout}`);
    }
    const parsed = JSON.parse(verRes.stdout) as { ok?: boolean; data?: { version?: string } };
    if (!parsed.ok || parsed.data?.version !== expectedVersion) {
      throw new Error(
        `nan version 校验失败: 期望 ${expectedVersion}，实际输出 ${verRes.stdout.slice(0, 200)}`,
      );
    }
    return { packedTgz: tgzName, cliVersion: parsed.data.version };
  } finally {
    rmSync(tmpRoot, { recursive: true, force: true });
  }
}

function main(): void {
  const opts = parseArgs(process.argv.slice(2));
  const rootPkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as {
    name?: string;
    version?: string;
  };

  const checked = currentRelease(ROOT);
  const branch = runCommand('git', ['branch', '--show-current'], false).stdout || '(detached)';
  const headSha = runCommand('git', ['rev-parse', '--short', 'HEAD'], false).stdout || 'unknown';
  const statusOut = runCommand('git', ['status', '--porcelain=v1'], false).stdout;
  const dirtyCount = statusOut ? statusOut.split(/\r?\n/).filter(Boolean).length : 0;

  if (opts.requireBranch && branch !== opts.requireBranch) {
    throw new Error(`当前分支为 "${branch}"，与 --require-branch ${opts.requireBranch} 不一致，已阻断预检。`);
  }

  if (opts.requireClean && dirtyCount > 0) {
    throw new Error(`工作区存在 ${dirtyCount} 项未提交变更，已按 --require-clean 阻断预检。`);
  }

  let checkPassed = !opts.skipCheck ? false : null;
  if (!opts.skipCheck) {
    const res = runCommand('pnpm', ['check'], !opts.json);
    if (res.code !== 0) {
      throw new Error('pnpm check 门禁未通过，发布预检中止。');
    }
    checkPassed = true;
  }

  let buildPassed = !opts.skipBuild ? false : null;
  if (!opts.skipBuild) {
    const res = runCommand('pnpm', ['build:release'], !opts.json);
    if (res.code !== 0) {
      throw new Error('pnpm build:release 构建失败，发布预检中止。');
    }
    buildPassed = true;
  }

  const distDir = join(ROOT, 'dist');
  const releaseDir = join(ROOT, 'dist-release');
  const releasePkgPath = join(releaseDir, 'package.json');
  if (!existsSync(releasePkgPath)) {
    throw new Error('dist-release/package.json 缺失，请先运行 pnpm build:release');
  }
  const releasePkg = JSON.parse(readFileSync(releasePkgPath, 'utf8')) as {
    name?: string;
    version?: string;
    private?: boolean;
    bin?: Record<string, string>;
  };
  if (releasePkg.private === true) {
    throw new Error('dist-release/package.json 不可为 private: true');
  }
  if (!releasePkg.name || !releasePkg.version || !releasePkg.bin?.['nan']) {
    throw new Error('dist-release/package.json 缺少 name / version / bin.nan');
  }

  if (releasePkg.name !== 'nan-studio' || releasePkg.version !== rootPkg.version) {
    throw new Error('发行包名称或版本与本次发布目标不一致，请重新构建。');
  }

  const webIndex = join(distDir, 'web', 'index.html');
  const artifacts = {
    webIndex: existsSync(webIndex) ? 'dist/web/index.html' : null,
    cli: findEntryArtifact(distDir, 'cli'),
    sys: findEntryArtifact(distDir, 'sys'),
    server: findEntryArtifact(distDir, 'server'),
    releasePackageJson: 'dist-release/package.json',
  };
  const missingArtifacts = Object.entries(artifacts)
    .filter(([, val]) => val === null)
    .map(([key]) => key);

  if (!opts.skipBuild && missingArtifacts.length > 0) {
    throw new Error(`dist/ 缺少必需构建产物: ${missingArtifacts.join(', ')}`);
  }

  let smokeResult: { readonly packedTgz: string; readonly cliVersion: string } | null = null;
  if (!opts.skipSmoke) {
    smokeResult = runPackSmoke(releaseDir, releasePkg.version);
  }

  // Only a complete run may be published, and only the exact commit and version that it tested.
  const complete = !opts.skipCheck && !opts.skipBuild && !opts.skipSmoke;
  if (complete) {
    const now = currentRelease(ROOT);
    if (now.headSha !== checked.headSha || now.packageJsonSha256 !== checked.packageJsonSha256) {
      throw new Error('预检期间提交或 package.json 发生变化，请重新运行预检。');
    }
    saveApproval(ROOT, checked);
  }

  const report = {
    ok: missingArtifacts.length === 0,
    commitSha: checked.headSha,
    packageName: releasePkg.name,
    version: releasePkg.version ?? rootPkg.version ?? '0.0.0',
    branch,
    headSha,
    dirtyCount,
    checkPassed,
    buildPassed,
    smokePassed: opts.skipSmoke ? null : Boolean(smokeResult),
    smokeResult,
    artifacts,
    missingArtifacts,
  };

  if (opts.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log('=== NaN-Studio 发布预检通过 ===');
    console.log(`包与版本: ${report.packageName}@${report.version}`);
    console.log(`Git 状态: 分支=${report.branch} HEAD=${report.headSha} 未提交项=${report.dirtyCount}`);
    console.log(
      `门禁校验: pnpm check=${String(report.checkPassed)} / build:release=${String(report.buildPassed)} / smoke=${String(report.smokePassed)}`,
    );
    if (complete) {
      console.log(
        `待审批: 提交 ${checked.headSha}，版本 ${report.version}。之后有任何变化都需要重新预检和审批。`,
      );
    }
    console.log(`构建产物: ${JSON.stringify(report.artifacts)}`);
    if (smokeResult) {
      console.log(`冒烟产物: ${smokeResult.packedTgz} -> nan version=${smokeResult.cliVersion}`);
    }
  }
}

try {
  main();
} catch (err: unknown) {
  console.error(`release:preflight 失败: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
}
