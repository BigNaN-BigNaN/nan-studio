import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { assertApproved, clearApproval } from './release-approval.js';

interface PublishOptions {
  readonly branch: string;
  readonly remote: string;
  readonly expectSha: string | undefined;
  readonly guardOnly: boolean;
  readonly dryRun: boolean;
  readonly json: boolean;
}

const ROOT = resolve(import.meta.dirname, '..');
const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const ALLOWED_RELEASE_FILES = new Set(['package.json']);

function parseArgs(argv: readonly string[]): PublishOptions {
  let branch = 'main';
  let remote = 'origin';
  let expectSha: string | undefined;
  let guardOnly = false;
  let dryRun = false;
  let json = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === '--help' || arg === '-h') {
      console.log(
        [
          '用法: pnpm release:publish [选项]',
          '  --guard            仅执行发版前置守卫（分支 / 敏感目录 / 工作区清洁度），不提交不推送',
          '  --branch <name>    要求当前处于指定分支（默认 main）',
          '  --remote <name>    推送目标远程名（默认 origin）',
          '  --expect-sha <sha> 要求当前提交等于审批时看到的提交号',
          '  --dry-run          执行全部校验并打印将执行的命令，但不写入提交/标签/推送',
          '  --json             输出 JSON 报告',
        ].join('\n'),
      );
      process.exit(0);
    }
    if (arg === '--guard') guardOnly = true;
    else if (arg === '--dry-run') dryRun = true;
    else if (arg === '--json') json = true;
    else if (arg === '--branch' && argv[i + 1]) branch = argv[++i]!;
    else if (arg === '--remote' && argv[i + 1]) remote = argv[++i]!;
    else if (arg === '--expect-sha') {
      expectSha = argv[++i];
      if (!/^[0-9a-f]{7,40}$/.test(expectSha ?? '')) throw new Error('--expect-sha 需要 7 至 40 位提交号');
    }
  }

  return { branch, remote, expectSha, guardOnly, dryRun, json };
}

function runGit(
  args: readonly string[],
  inherit = false,
  trimLeading = true,
): { readonly code: number; readonly stdout: string; readonly stderr: string } {
  const res = spawnSync('git', [...args], {
    cwd: ROOT,
    encoding: 'utf8',
    stdio: inherit ? 'inherit' : 'pipe',
    shell: false,
  });
  const rawOut = res.stdout ?? '';
  return {
    code: res.status ?? 1,
    stdout: trimLeading ? rawOut.trim() : rawOut.trimEnd(),
    stderr: (res.stderr ?? '').trim(),
  };
}

function parseDirtyFiles(porcelain: string): readonly string[] {
  if (!porcelain) return [];
  return porcelain
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => {
      const raw = line.slice(3).trim();
      const arrowIdx = raw.lastIndexOf(' -> ');
      return (arrowIdx >= 0 ? raw.slice(arrowIdx + 4) : raw).replace(/^"|"$/g, '');
    });
}

function main(): void {
  const opts = parseArgs(process.argv.slice(2));

  const currentBranch = runGit(['branch', '--show-current']).stdout || '(detached)';
  if (currentBranch !== opts.branch) {
    throw new Error(
      `当前分支为 "${currentBranch}"（工作区: ${ROOT}），发版必须在 "${opts.branch}" 主分支工作区执行；请先将改动合入 ${opts.branch}（如通过 Land 节点）并以 target_direct 模式运行。`,
    );
  }

  const leakedFiles = runGit(['ls-files', 'docs_old', 'docs/generated', 'temp']).stdout;
  if (leakedFiles) {
    throw new Error(`检测到私有/临时目录被 git 跟踪，已阻断发版:\n${leakedFiles}`);
  }

  const statusRes = runGit(['status', '--porcelain=v1'], false, false);
  if (statusRes.code !== 0) {
    throw new Error(`git status 执行失败: ${statusRes.stderr || statusRes.stdout}`);
  }
  const dirtyFiles = parseDirtyFiles(statusRes.stdout);
  const unexpectedDirty = dirtyFiles.filter((f) => !ALLOWED_RELEASE_FILES.has(f));
  if (unexpectedDirty.length > 0) {
    throw new Error(
      `工作区存在非发版相关的未提交改动（仅允许干净或仅改 package.json），已阻断发版:\n${unexpectedDirty.join('\n')}`,
    );
  }

  const rootPkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as {
    name?: string;
    version?: string;
  };
  const version = rootPkg.version?.trim() ?? '';
  if (!SEMVER_RE.test(version)) {
    throw new Error(`根目录 package.json 的 version 非法: "${version}"`);
  }
  const tag = `v${version}`;

  if (opts.guardOnly) {
    const headSha = runGit(['rev-parse', '--short', 'HEAD']).stdout || 'unknown';
    const report = {
      ok: true,
      mode: 'guard',
      branch: currentBranch,
      headSha,
      version,
      dirtyFiles,
    };
    if (opts.json) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      console.log('=== NaN-Studio 发版前置守卫通过 ===');
      console.log(`工作区: ${ROOT}`);
      console.log(`分支与提交: ${currentBranch} @ ${headSha}`);
      console.log(
        `当前版本: ${version} | 未提交项: ${dirtyFiles.length === 0 ? '无' : dirtyFiles.join(', ')}`,
      );
    }
    return;
  }

  assertApproved(ROOT, opts.expectSha);

  const localTag = runGit(['tag', '-l', tag]).stdout;
  if (localTag === tag) {
    throw new Error(`本地已存在标签 ${tag}，严禁覆写已有版本标签。`);
  }

  const remoteTagRes = runGit(['ls-remote', '--tags', opts.remote, `refs/tags/${tag}`]);
  if (remoteTagRes.code !== 0) {
    throw new Error(`检查远程标签失败 (${opts.remote}): ${remoteTagRes.stderr || remoteTagRes.stdout}`);
  }
  if (remoteTagRes.stdout) {
    throw new Error(`远程 ${opts.remote} 已存在标签 ${tag}，严禁覆写已有版本标签。`);
  }

  const needsCommit = dirtyFiles.includes('package.json');
  const pushArgs = ['push', '--atomic', opts.remote, 'refs/heads/' + opts.branch, 'refs/tags/' + tag];
  const plannedActions = [
    ...(needsCommit ? [`git add -- package.json`, `git commit -m "chore(release): ${tag}"`] : []),
    `git tag ${tag}`,
    ['git', ...pushArgs].join(' '),
  ];

  if (opts.dryRun) {
    const headSha = runGit(['rev-parse', '--short', 'HEAD']).stdout || 'unknown';
    const report = {
      ok: true,
      mode: 'dry-run',
      branch: currentBranch,
      headSha,
      version,
      tag,
      needsCommit,
      plannedActions,
    };
    if (opts.json) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      console.log('=== NaN-Studio 发版推送演练 (--dry-run) 通过 ===');
      console.log(`分支: ${currentBranch} @ ${headSha} | 目标标签: ${tag}`);
      console.log(`计划执行:\n- ${plannedActions.join('\n- ')}`);
    }
    return;
  }

  if (needsCommit) {
    const addRes = runGit(['add', '--', 'package.json']);
    if (addRes.code !== 0) {
      throw new Error(`git add package.json 失败: ${addRes.stderr || addRes.stdout}`);
    }
    const commitRes = runGit(['commit', '-m', `chore(release): ${tag}`], !opts.json);
    if (commitRes.code !== 0) {
      throw new Error(`git commit 失败: ${commitRes.stderr || commitRes.stdout}`);
    }
  }

  const tagRes = runGit(['tag', tag]);
  if (tagRes.code !== 0) {
    throw new Error(`git tag ${tag} 失败: ${tagRes.stderr || tagRes.stdout}`);
  }

  const pushRes = runGit(pushArgs, !opts.json);
  if (pushRes.code !== 0) {
    throw new Error(`推送 ${opts.branch} 和 ${tag} 失败: ${pushRes.stderr || pushRes.stdout}`);
  }
  clearApproval(ROOT);

  const finalSha = runGit(['rev-parse', '--short', 'HEAD']).stdout || 'unknown';
  const report = {
    ok: true,
    mode: 'publish',
    branch: currentBranch,
    commitSha: finalSha,
    version,
    tag,
    committed: needsCommit,
    workflowUrl: 'https://github.com/BigNaN-BigNaN/nan-studio/actions/workflows/release.yml',
  };

  if (opts.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log('=== NaN-Studio 发版打标与推送完成 ===');
    console.log(`提交与标签: ${finalSha} / ${tag} (${needsCommit ? '已新建发布提交' : '复用当前提交'})`);
    console.log(`GitHub Actions: ${report.workflowUrl}`);
    console.log('生效后验证:');
    console.log('  - npm view nan-studio dist-tags --json --registry=https://registry.npmjs.org/');
    console.log('  - 核对 latest 与 preview 的实际值，缺少标签时不要重复发布。');
  }
}

try {
  main();
} catch (err: unknown) {
  console.error(`release:publish 失败: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
}
