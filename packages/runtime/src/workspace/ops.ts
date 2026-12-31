import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, parse, resolve } from 'node:path';
import type { LandingCommitContext, WorkspaceOps } from '@nan-studio/engine';
import type {
  BranchCommit,
  DiffFileResult,
  DiffQuery,
  DiffSummaryResult,
  IsolationStrategy,
  LandingStyle,
  LandPreflightReport,
  LeaseId,
  LeaseMount,
  LeaseOwner,
  OrphanWorktree,
  RepoMount,
  Result,
  StudioError,
  WorkId,
  WorkspaceBranchesResult,
  WorkspaceConfig,
  WorkspaceId,
  WorkspaceInspectResult,
  WorkspaceRepoInfo,
  WorkspaceTopology,
} from '@nan-studio/protocol';
import { asWorkspaceId, err, makeError, ok } from '@nan-studio/protocol';
import { git, proc, env as sysEnv, fs as sysFs } from '@nan-studio/sys-ops';
import { canonicalPath } from '../channels/home.js';
import type { ConfigSnapshot } from '../config/loader.js';

const TOPOLOGY_TTL_MS = 60_000;
const MAX_LANDING_ITEMS = 15;
const MAX_LANDING_COMMITS = 20;
const MAX_LANDING_FILES = 20;

const NOISE_COMMIT_PATTERNS = [
  /^Merge\s+(?:branch|remote-tracking branch|pull request|tag)\b/i,
  /^nan(?:\([^)]*\))?:/i,
  /^wip\([^)]*\):/i,
];

function isNoiseCommitSubject(subject: string): boolean {
  return NOISE_COMMIT_PATTERNS.some((re) => re.test(subject));
}

async function classifyMergeFailure(repo: string, failure: Awaited<ReturnType<typeof git.merge>>) {
  // The index also records binary and modify/delete conflicts, which have no text markers.
  const scan = await git.conflicts({ repo });
  const files = scan.data?.unmerged ?? [];
  if (files.length) {
    return {
      ok: false as const,
      kind: 'conflict' as const,
      conflictFiles: files,
      error: makeError('LANDING_CONFLICT', failure.message ?? '工作树中存在未合并文件'),
    };
  }
  const dirty = scan.ok && failure.status === 'dirty';
  return {
    ok: false as const,
    kind: 'blocked' as const,
    error: makeError(
      'GIT_FAILED',
      dirty
        ? '源分支有未提交的改动会被覆盖，请先在该工作树中提交或妥善保存改动，再拉取更新。\n' +
            (failure.message ?? '')
        : '工作树合并受阻。' + (failure.message ?? scan.message ?? '请检查分支状态'),
      { dirty },
    ),
  };
}

function truncateList(
  lines: readonly string[],
  limit: number,
  overflowLabel: (rest: number) => string,
): string[] {
  if (lines.length <= limit) return [...lines];
  return [...lines.slice(0, limit), overflowLabel(lines.length - limit)];
}

const NS_README_CONTENT = `# .ns 工作区配置目录（NaN-Studio）

本目录存放当前工作区层的智能体与资产配置：

- \`agents/\`：工作区覆写的智能体定义（Markdown + YAML frontmatter）
- \`assets/prompts/\`：工作区提示词资产
- \`assets/rules/\`：工作区规则资产（执行时同步给外部 CLI）
- \`assets/skills/\`：工作区技能资产
- \`assets/mcp/\`：工作区 MCP 清单（JSON，注意不要提交含明文密钥的环境变量）
- \`flows/\`：工作区流程定义（JSON / .canvas.json）

## Git 提交建议

- **建议纳入版本控制**：\`README.md\`、\`agents/\`、\`assets/prompts/\`、\`assets/rules/\`、\`assets/skills/\`、\`flows/\`
- **建议写入 \`.gitignore\`**：
  - \`.ns/synced-assets/\`（运行时自动同步的临时产物）
  - \`.ns/attachments/\`（对话图片临时落盘目录）
  - \`.ns/assets/mcp/*.local.json\` 或包含个人 API Key / 令牌的本机覆盖文件
`;

export function ensureWorkspaceNsDir(rootPath: string): {
  readonly nsDirPath: string;
  readonly initialized: boolean;
} {
  const resolvedRoot = resolve(rootPath);
  const nsDirPath = join(resolvedRoot, '.ns');
  const alreadyExisted = existsSync(nsDirPath);

  const subdirs = [
    nsDirPath,
    join(nsDirPath, 'agents'),
    join(nsDirPath, 'assets'),
    join(nsDirPath, 'assets', 'prompts'),
    join(nsDirPath, 'assets', 'rules'),
    join(nsDirPath, 'assets', 'skills'),
    join(nsDirPath, 'assets', 'mcp'),
    join(nsDirPath, 'flows'),
    join(nsDirPath, 'prompt-trees'),
  ];
  for (const dir of subdirs) {
    mkdirSync(dir, { recursive: true });
  }
  const readmePath = join(nsDirPath, 'README.md');
  if (!existsSync(readmePath)) {
    writeFileSync(readmePath, NS_README_CONTENT, 'utf8');
  }

  return {
    nsDirPath,
    initialized: !alreadyExisted,
  };
}

class RepoMutex {
  private readonly queues = new Map<string, Promise<unknown>>();

  async run<T>(repoPath: string, fn: () => Promise<T>): Promise<T> {
    const key = canonicalPath(repoPath);
    const prev = this.queues.get(key) ?? Promise.resolve();
    const next = prev.then(fn, fn);
    this.queues.set(
      key,
      next.catch(() => {}),
    );
    return next;
  }
}

export class DefaultWorkspaceOps implements WorkspaceOps {
  private readonly mutex = new RepoMutex();
  private readonly topologyCache = new Map<WorkspaceId, WorkspaceTopology>();
  private readonly activeMounts = new Map<LeaseId, LeaseMount>();

  constructor(private readonly getSnapshot: () => ConfigSnapshot) {}

  private getWs(workspaceId: WorkspaceId): WorkspaceConfig | undefined {
    return this.getSnapshot().workspacesById.get(workspaceId);
  }

  async repositoryKeys(id: WorkspaceId, paths: readonly string[]) {
    const ws = this.getWs(id);
    if (!ws) return [id];
    const dirs = await Promise.all(
      paths.map(async (path) => {
        const repo = resolve(ws.rootPath, path);
        const dir = await git.gitDir({ repo });
        return resolve(repo, dir.data?.commonDir ?? '.git');
      }),
    );
    return [...new Set(dirs)].sort();
  }
  private resolveWorktreeBase(ws: WorkspaceConfig): string {
    if (ws.worktree?.baseDir) return resolve(ws.worktree.baseDir);
    const slug =
      ws.title
        .toLowerCase()
        .replace(/[^a-z0-9_-]+/g, '-')
        .slice(0, 24) || ws.id;
    return join(dirname(ws.rootPath), '.nan-worktrees', slug);
  }

  private makeDefaultBranchName(owner: LeaseOwner): string {
    const rawId = owner.kind === 'work' ? owner.workId : owner.kind === 'run' ? owner.runId : owner.planId;
    const prefixRegex = new RegExp(`^${owner.kind}[_-]?`, 'i');
    const stripped = rawId.replace(prefixRegex, '');
    const slug = (stripped || rawId).replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'branch';
    return `${owner.kind}/${slug}`;
  }

  private async computeRepoMetrics(
    mainRepo: string,
    worktreePath: string,
    branchName: string,
    targetBranch: string,
  ): Promise<{ readonly ahead: number; readonly behind: number; readonly dirty: boolean } | null> {
    if (!existsSync(worktreePath)) return null;
    const [countRes, stRes] = await Promise.all([
      git.revListCount({ repo: mainRepo, leftRef: targetBranch, rightRef: branchName }),
      git.status({ repo: worktreePath }),
    ]);
    const ahead = countRes.ok && countRes.data ? countRes.data.ahead : 0;
    const behind = countRes.ok && countRes.data ? countRes.data.behind : 0;
    const dirty = Boolean(stRes.ok && stRes.data?.dirty);
    return { ahead, behind, dirty };
  }

  async listBranches(workspaceId: WorkspaceId): Promise<Result<WorkspaceBranchesResult, StudioError>> {
    const ws = this.getWs(workspaceId);
    if (!ws) return err(makeError('WORKSPACE_NOT_FOUND', `Workspace "${workspaceId}" not found`));
    const res = await git.branches({ repo: ws.rootPath, includeRemote: false });
    if (!res.ok || !res.data) {
      return err(makeError('GIT_FAILED', res.message ?? 'Failed to list branches'));
    }
    const defaultBranch = ws.worktree?.defaultBaseBranch ?? res.data.current ?? 'main';
    return ok({
      workspaceId,
      current: res.data.current,
      defaultBranch,
      branches: res.data.branches,
    });
  }

  async updateTargetBranch(opts: {
    readonly leaseId: LeaseId;
    readonly workspaceId: WorkspaceId;
    readonly targetBranch: string;
  }): Promise<void> {
    const mount = this.activeMounts.get(opts.leaseId);
    if (!mount) return;
    const ws = this.getWs(opts.workspaceId);
    const updatedRepos: RepoMount[] = [];
    for (const r of mount.repos) {
      const mainRepo = ws ? (r.relPath === '.' ? ws.rootPath : join(ws.rootPath, r.relPath)) : r.worktreePath;
      const metrics = await this.computeRepoMetrics(mainRepo, r.worktreePath, r.branch, opts.targetBranch);
      updatedRepos.push({
        ...r,
        baseBranch: opts.targetBranch,
        targetBranch: opts.targetBranch,
        ...(metrics ?? {}),
      });
    }
    this.activeMounts.set(opts.leaseId, { ...mount, repos: updatedRepos });
  }

  async getBranchMetrics(opts: {
    readonly leaseId: LeaseId;
    readonly workspaceId: WorkspaceId;
    readonly branchName?: string;
    readonly targetBranch?: string;
    readonly worktreePath?: string;
  }): Promise<{ readonly ahead: number; readonly behind: number; readonly dirty: boolean } | null> {
    const ws = this.getWs(opts.workspaceId);
    if (!ws) return null;
    const mount = this.activeMounts.get(opts.leaseId);
    const repo0 = mount?.repos[0];
    const relPath = repo0?.relPath ?? '.';
    const mainRepo = relPath === '.' ? ws.rootPath : join(ws.rootPath, relPath);
    const worktreePath = opts.worktreePath ?? repo0?.worktreePath ?? mount?.effectiveCwd;
    const branchName = opts.branchName ?? repo0?.branch;
    const targetBranch =
      opts.targetBranch ??
      repo0?.targetBranch ??
      repo0?.baseBranch ??
      ws.worktree?.defaultBaseBranch ??
      'main';
    if (!worktreePath || !branchName || !targetBranch) return null;
    return this.computeRepoMetrics(mainRepo, worktreePath, branchName, targetBranch);
  }

  async resolveBranchDiffBase(opts: {
    readonly workspaceId: WorkspaceId;
    readonly worktreeCwd: string;
    readonly targetBranch?: string;
    readonly fallbackCommit: string;
    readonly relPath?: string;
  }): Promise<string> {
    const ws = this.getWs(opts.workspaceId);
    if (!ws || !opts.targetBranch) return opts.fallbackCommit;
    const repo = !opts.relPath || opts.relPath === '.' ? ws.rootPath : join(ws.rootPath, opts.relPath);
    const headRes = await git.headCommit({ repo: opts.worktreeCwd });
    const headSha = headRes.ok && headRes.data ? headRes.data.commit : undefined;
    if (!headSha) return opts.fallbackCommit;
    const mbRes = await git.mergeBase({ repo, refA: opts.targetBranch, refB: headSha });
    if (mbRes.ok && mbRes.data?.commit) {
      return mbRes.data.commit;
    }
    return opts.fallbackCommit;
  }

  private async runWithIndexLockGuard(
    repoPath: string,
    op: () => Promise<{
      readonly ok: boolean;
      readonly status: string;
      readonly data?: unknown;
      readonly message?: string;
    }>,
  ): Promise<Awaited<ReturnType<typeof op>>> {
    let res = await op();
    if (!res.ok && res.status === 'locked') {
      const lockPath =
        (res.data as { readonly lockPath?: string } | undefined)?.lockPath ??
        join(repoPath, '.git', 'index.lock');
      if (existsSync(lockPath)) {
        const st = statSync(lockPath);
        if (Date.now() - st.mtimeMs > 10 * 60 * 1000) {
          rmSync(lockPath, { force: true });
          res = await op();
        }
      }
    }
    return res;
  }

  async inspectDirectory(rawPath: string): Promise<WorkspaceInspectResult> {
    const resolvedPath = resolve(rawPath.trim());
    const baseName = basename(resolvedPath) || 'workspace';
    const suggestedSlug =
      baseName
        .toLowerCase()
        .replace(/[^a-z0-9_-]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 32) || 'workspace';

    if (!existsSync(resolvedPath)) {
      return {
        exists: false,
        isDirectory: false,
        resolvedPath,
        suggestedId: suggestedSlug,
        suggestedTitle: baseName,
        topology: {
          workspaceId: asWorkspaceId(suggestedSlug),
          kind: 'non_git',
          repos: [],
          probedAtMs: Date.now(),
        },
        recommendedIsolation: 'serial',
        isolationWarning: `路径不存在：${resolvedPath}`,
        hasNsDir: false,
      };
    }

    const st = statSync(resolvedPath);
    if (!st.isDirectory()) {
      return {
        exists: true,
        isDirectory: false,
        resolvedPath,
        suggestedId: suggestedSlug,
        suggestedTitle: baseName,
        topology: {
          workspaceId: asWorkspaceId(suggestedSlug),
          kind: 'non_git',
          repos: [],
          probedAtMs: Date.now(),
        },
        recommendedIsolation: 'serial',
        isolationWarning: `所选路径不是目录：${resolvedPath}`,
        hasNsDir: false,
      };
    }

    const hasNsDir = existsSync(join(resolvedPath, '.ns'));

    const rootRepo = await git.isRepo({ repo: resolvedPath });
    const scanRes = await sysFs.scanRepos({ root: resolvedPath, maxDepth: 8 });
    const scanned = scanRes.ok && scanRes.data ? scanRes.data.repos : [];
    let kind: WorkspaceTopology['kind'] = 'non_git';
    const repos: WorkspaceRepoInfo[] = [];

    if (rootRepo.ok && rootRepo.data?.isRepo) {
      const subRepos = scanned.filter((r) => r.relPath !== '.');
      kind = subRepos.length > 0 ? 'root_with_subrepos' : 'single_git';
      const br = await git.currentBranch({ repo: resolvedPath });
      repos.push({
        relPath: '.',
        kind: 'git',
        ...(br.ok && br.data?.branch ? { branch: br.data.branch } : {}),
      });
      for (const s of subRepos) {
        const sbr = await git.currentBranch({ repo: join(resolvedPath, s.relPath) });
        repos.push({
          relPath: s.relPath,
          kind: s.kind === 'submodule' ? 'submodule' : 'git',
          ...(sbr.ok && sbr.data?.branch ? { branch: sbr.data.branch } : {}),
        });
      }
    } else if (scanned.length > 0) {
      kind = 'multi_repo';
      for (const s of scanned) {
        const sbr = await git.currentBranch({ repo: join(resolvedPath, s.relPath) });
        repos.push({
          relPath: s.relPath,
          kind: s.kind === 'submodule' ? 'submodule' : 'git',
          ...(sbr.ok && sbr.data?.branch ? { branch: sbr.data.branch } : {}),
        });
      }
    }

    const recommendedIsolation: IsolationStrategy =
      kind === 'single_git' || kind === 'root_with_subrepos' ? 'worktree' : 'serial';
    const isolationWarning =
      kind === 'non_git'
        ? '该目录不是 Git 仓库（non_git），不支持 worktree 隔离，将使用 serial 串行模式运行。'
        : undefined;

    return {
      exists: true,
      isDirectory: true,
      resolvedPath,
      suggestedId: suggestedSlug,
      suggestedTitle: baseName,
      topology: {
        workspaceId: asWorkspaceId(suggestedSlug),
        kind,
        repos,
        probedAtMs: Date.now(),
      },
      recommendedIsolation,
      ...(isolationWarning ? { isolationWarning } : {}),
      hasNsDir,
    };
  }

  async probeTopology(workspaceId: WorkspaceId): Promise<Result<WorkspaceTopology, StudioError>> {
    const cached = this.topologyCache.get(workspaceId);
    if (cached && Date.now() - cached.probedAtMs < TOPOLOGY_TTL_MS) {
      return ok(cached);
    }
    const ws = this.getWs(workspaceId);
    if (!ws) {
      return err(makeError('WORKSPACE_NOT_FOUND', `Workspace "${workspaceId}" not found`));
    }
    if (!existsSync(ws.rootPath)) {
      return err(makeError('WORKSPACE_INVALID', `Root path "${ws.rootPath}" does not exist`));
    }

    const rootRepo = await git.isRepo({ repo: ws.rootPath });
    const scanRes = await sysFs.scanRepos({ root: ws.rootPath, maxDepth: 8 });
    const scanned = scanRes.ok && scanRes.data ? scanRes.data.repos : [];

    let kind: WorkspaceTopology['kind'] = 'non_git';
    const repos: WorkspaceRepoInfo[] = [];

    if (rootRepo.ok && rootRepo.data?.isRepo) {
      const subRepos = scanned.filter((r) => r.relPath !== '.');
      kind = subRepos.length > 0 ? 'root_with_subrepos' : 'single_git';
      const br = await git.currentBranch({ repo: ws.rootPath });
      repos.push({
        relPath: '.',
        kind: 'git',
        ...(br.ok && br.data?.branch ? { branch: br.data.branch } : {}),
      });
      for (const s of subRepos) {
        const sbr = await git.currentBranch({ repo: join(ws.rootPath, s.relPath) });
        repos.push({
          relPath: s.relPath,
          kind: s.kind === 'submodule' ? 'submodule' : 'git',
          ...(sbr.ok && sbr.data?.branch ? { branch: sbr.data.branch } : {}),
        });
      }
    } else if (scanned.length > 0) {
      kind = 'multi_repo';
      for (const s of scanned) {
        const sbr = await git.currentBranch({ repo: join(ws.rootPath, s.relPath) });
        repos.push({
          relPath: s.relPath,
          kind: s.kind === 'submodule' ? 'submodule' : 'git',
          ...(sbr.ok && sbr.data?.branch ? { branch: sbr.data.branch } : {}),
        });
      }
    }

    const topo: WorkspaceTopology = {
      workspaceId,
      kind,
      repos,
      probedAtMs: Date.now(),
    };
    this.topologyCache.set(workspaceId, topo);
    return ok(topo);
  }

  async mount(opts: {
    readonly leaseId: LeaseId;
    readonly owner: LeaseOwner;
    readonly workspaceId: WorkspaceId;
    readonly strategy: 'worktree' | 'shadow';
    readonly branchName?: string;
    readonly targetBranch?: string;
    readonly parentBranch?: string;
  }): Promise<Result<LeaseMount, StudioError>> {
    const ws = this.getWs(opts.workspaceId);
    if (!ws) return err(makeError('WORKSPACE_NOT_FOUND', `Workspace "${opts.workspaceId}" not found`));

    const topoRes = await this.probeTopology(opts.workspaceId);
    if (!topoRes.ok) return topoRes;
    const topo = topoRes.value;

    const baseDir = this.resolveWorktreeBase(ws);
    mkdirSync(baseDir, { recursive: true });
    const defaultBranch = this.makeDefaultBranchName(opts.owner);
    const requestedBranch = opts.branchName?.trim() || defaultBranch;

    const createdWorktrees: { repoPath: string; wtPath: string; newBranch?: string }[] = [];
    const rollback = async () => {
      for (let i = createdWorktrees.length - 1; i >= 0; i--) {
        const item = createdWorktrees[i]!;
        const removed = await git.worktreeRemove({ repo: item.repoPath, path: item.wtPath, force: true });
        if (removed.ok && item.newBranch)
          await git.branchDelete({ repo: item.repoPath, branch: item.newBranch, force: true });
      }
    };

    if (opts.strategy === 'worktree') {
      const targetRepo = topo.repos[0];
      if (!targetRepo) {
        return err(makeError('WORKTREE_CREATE_FAILED', 'Workspace is not a git repository'));
      }
      const repoPath = targetRepo.relPath === '.' ? ws.rootPath : join(ws.rootPath, targetRepo.relPath);
      const wtPath = join(baseDir, opts.leaseId);
      const branch = requestedBranch;
      const targetBranch =
        opts.parentBranch ??
        opts.targetBranch ??
        ws.worktree?.defaultBaseBranch ??
        targetRepo.branch ??
        'main';

      return this.mutex.run(repoPath, async () => {
        const blocker = await this.checkBaseline(repoPath, targetBranch);
        if (blocker) return err(blocker);

        const addRes = await this.runWithIndexLockGuard(repoPath, () =>
          git.worktreeAdd({
            repo: repoPath,
            path: wtPath,
            branch,
            baseRef: targetBranch,
          }),
        );
        if (!addRes.ok || !addRes.data) {
          const code = addRes.status === 'locked' ? 'GIT_INDEX_LOCKED' : 'WORKTREE_CREATE_FAILED';
          return err(makeError(code, addRes.message ?? 'Failed to add worktree'));
        }
        const addData = addRes.data as { headCommit: string; reused: boolean };
        createdWorktrees.push({ repoPath, wtPath, ...(addData.reused ? {} : { newBranch: branch }) });

        if (ws.worktree?.copyPaths && ws.worktree.copyPaths.length > 0) {
          await sysFs.copyPaths({ src: repoPath, dst: wtPath, relPaths: ws.worktree.copyPaths });
        }

        if (ws.worktree?.initCommand) {
          const initRes = await proc.shellExec({ command: ws.worktree.initCommand, cwd: wtPath });
          if (!initRes.ok) {
            await rollback();
            return err(makeError('WORKTREE_INIT_FAILED', initRes.message ?? 'initCommand failed'));
          }
        }

        const metrics = await this.computeRepoMetrics(repoPath, wtPath, branch, targetBranch);
        const mount: LeaseMount = {
          effectiveCwd: wtPath,
          repos: [
            {
              relPath: targetRepo.relPath,
              worktreePath: wtPath,
              branch,
              baseCommit: addData.headCommit,
              baseBranch: targetBranch,
              targetBranch,
              ...(addData.reused ? { branchReused: true } : {}),
              ...(opts.parentBranch ? { parentBranch: opts.parentBranch } : {}),
              ...(metrics ?? { ahead: 0, behind: 0, dirty: false }),
            },
          ],
          carried: false,
        };
        this.activeMounts.set(opts.leaseId, mount);
        return ok(mount);
      });
    }

    // Shadow strategy
    const symProbe = await sysEnv.probeSymlink({ dir: baseDir });
    if (!symProbe.ok || !symProbe.data?.fileSymlink) {
      return err(
        makeError(
          'SHADOW_SYMLINK_UNSUPPORTED',
          'File symlink is unsupported (enable Windows Developer Mode)',
        ),
      );
    }

    const shadowRoot = join(baseDir, `shadow-${opts.leaseId}`);
    const wtSubRelPaths = ws.multiRepo?.worktreeSubRepos ?? topo.repos.map((r) => r.relPath);
    const repoMounts: RepoMount[] = [];
    const shadowTargets: { relPath: string; worktreePath: string }[] = [];

    const targets = wtSubRelPaths.map((rel) => {
      const repoPath = rel === '.' ? ws.rootPath : join(ws.rootPath, rel);
      const wtPath = join(baseDir, `${opts.leaseId}-${rel.replace(/[/\\]/g, '_')}`);
      const branch = rel === '.' ? requestedBranch : `${requestedBranch}/${rel}`;
      const repoInfo = topo.repos.find((r) => r.relPath === rel);
      const targetBranch =
        opts.parentBranch ??
        opts.targetBranch ??
        ws.worktree?.defaultBaseBranch ??
        repoInfo?.branch ??
        'main';
      return { rel, repoPath, wtPath, branch, targetBranch };
    });
    // Check every shadow repository before creating the first branch.
    for (const { repoPath, targetBranch } of targets) {
      const blocker = await this.checkBaseline(repoPath, targetBranch);
      if (blocker) return err(blocker);
    }
    for (const { rel, repoPath, wtPath, branch, targetBranch } of targets) {
      const addRes = await this.mutex.run(repoPath, () =>
        git.worktreeAdd({ repo: repoPath, path: wtPath, branch, baseRef: targetBranch }),
      );
      if (!addRes.ok || !addRes.data) {
        await rollback();
        return err(
          makeError('WORKTREE_CREATE_FAILED', addRes.message ?? 'Failed adding shadow subrepo worktree'),
        );
      }
      createdWorktrees.push({ repoPath, wtPath, ...(addRes.data.reused ? {} : { newBranch: branch }) });
      shadowTargets.push({ relPath: rel, worktreePath: wtPath });
      const metrics = await this.computeRepoMetrics(repoPath, wtPath, branch, targetBranch);
      repoMounts.push({
        relPath: rel,
        worktreePath: wtPath,
        branch,
        baseCommit: addRes.data.headCommit,
        baseBranch: targetBranch,
        targetBranch,
        ...(addRes.data.reused ? { branchReused: true } : {}),
        ...(opts.parentBranch ? { parentBranch: opts.parentBranch } : {}),
        ...(metrics ?? { ahead: 0, behind: 0, dirty: false }),
      });
    }

    const shRes = await sysFs.shadowCreate({
      shadowRoot,
      sourceRoot: ws.rootPath,
      worktreeSubRepos: shadowTargets,
      worktreeRoot: baseDir,
    });
    if (!shRes.ok) {
      await rollback();
      return err(makeError('SHADOW_SYMLINK_UNSUPPORTED', shRes.message ?? 'shadowCreate failed'));
    }

    const mount: LeaseMount = {
      effectiveCwd: shadowRoot,
      repos: repoMounts,
    };
    this.activeMounts.set(opts.leaseId, mount);
    return ok(mount);
  }

  private async checkBaseline(repo: string, branch: string): Promise<StudioError | undefined> {
    const list = await git.worktreeList({ repo });
    const unavailable = (path: string) =>
      makeError(
        'WORKTREE_CREATE_FAILED',
        `无法检查基线分支「${branch}」的工作目录（${path}）。请确认目录可访问后重试。`,
      );
    if (!list.ok || !list.data) return unavailable(repo);
    // A branch without a checkout has only committed state.
    for (const wt of list.data.worktrees) {
      if (wt.branch !== branch.replace(/^refs\/heads\//, '')) continue;
      const status = await git.status({ repo: wt.path, includeUntracked: true });
      if (!status.ok || !status.data) return unavailable(wt.path);
      const { dirty, mergeInProgress, staged, modified, unmerged, untracked } = status.data;
      if (!dirty && !mergeInProgress) continue;
      const paths = [...new Set([...unmerged, ...staged, ...modified, ...untracked])];
      const preview = paths.length
        ? `（${paths.slice(0, 3).join('、')}${paths.length > 3 ? ' 等' : ''}）`
        : '';
      const reason = mergeInProgress ? '有未完成的合并' : '有未提交的改动';
      return makeError(
        'WORKTREE_BASE_DIRTY',
        `基线分支「${branch}」${reason}${preview}。请在 ${wt.path} 手动处理，确认工作目录干净后重试。未创建新分支。`,
      );
    }
    return undefined;
  }

  async sync(opts: {
    readonly leaseId: LeaseId;
    readonly workspaceId: WorkspaceId;
    readonly targetBranch?: string;
    readonly mount?: LeaseMount;
    readonly commit?: BranchCommit;
    readonly continueSync?: boolean;
  }) {
    // After a restart the reconstructed mount may reflect a manual checkout.
    // For a commit always check the branch recorded by the owning lease.
    const verifySource = opts.commit || opts.continueSync;
    let mount = (verifySource && opts.mount) || this.activeMounts.get(opts.leaseId);
    if (!mount && opts.mount) {
      mount = opts.mount;
      this.activeMounts.set(opts.leaseId, mount);
    }
    const ws = this.getWs(opts.workspaceId);
    if (!mount || !ws) {
      return { ok: false as const, error: makeError('LEASE_NOT_FOUND', 'Mount not found') };
    }
    const source = mount;
    const repos = source.repos.map((r) => ({
      r,
      mainRepo: r.relPath === '.' ? ws.rootPath : join(ws.rootPath, r.relPath),
      target: opts.targetBranch ?? r.targetBranch ?? r.baseBranch ?? ws.worktree?.defaultBaseBranch ?? 'main',
    }));
    const commits: string[] = [];
    const blocked = (message: string) => ({
      ok: false as const,
      error: makeError(
        'GIT_FAILED',
        commits.length ? `已保留本地提交 ${commits.join('、')}。${message}` : message,
      ),
    });
    const execute = async () => {
      const merging = new Set<string>();
      if (verifySource) {
        // Check all repositories before staging any files. In particular, never
        // let snapshotCommit's add -A mark a real conflict as resolved.
        for (const { r, mainRepo, target } of repos) {
          const [list, status] = await Promise.all([
            git.worktreeList({ repo: mainRepo }),
            git.status({ repo: r.worktreePath, includeUntracked: true }),
          ]);
          const path = canonicalPath(r.worktreePath);
          if (
            !list.ok ||
            !status.ok ||
            !status.data ||
            status.data.branch !== r.branch ||
            r.branch === target ||
            path === canonicalPath(mainRepo) ||
            !list.data?.worktrees.some((w) => w.branch === r.branch && canonicalPath(w.path) === path)
          ) {
            return blocked(`无法核实工作树或当前分支已变化，已停止操作。请检查「${r.branch}」。`);
          }
          if (opts.commit && (status.data.mergeInProgress || status.data.unmerged.length))
            return blocked(`「${r.branch}」存在未完成的合并，请先处理冲突。`);
          if (status.data.mergeInProgress) merging.add(r.worktreePath);
        }
      }
      if (opts.commit) {
        for (const { r } of repos) {
          const result = await git.snapshotCommit({
            repo: r.worktreePath,
            message: opts.commit.commitMessage || `保存 ${r.branch} 的工作区改动`,
          });
          if (!result.ok || !result.data)
            return blocked(`「${r.branch}」提交失败，已停止操作。${result.message ?? ''}`);
          if (result.data.committed && result.data.commit) commits.push(result.data.commit);
        }
      }
      const nextRepos: RepoMount[] = [];
      for (const { r, mainRepo, target } of repos) {
        if (!opts.commit || opts.commit.pull) {
          const result = merging.has(r.worktreePath)
            ? await git.mergeContinue({ repo: r.worktreePath })
            : await git.merge({ repo: r.worktreePath, branch: target });
          if (!result.ok) {
            const failure = await classifyMergeFailure(r.worktreePath, result);
            if (!commits.length) return failure;
            return {
              ...failure,
              error: {
                ...failure.error,
                message: `已保留本地提交 ${commits.join('、')}。${failure.error.message}`,
              },
            };
          }
        }
        const metrics = await this.computeRepoMetrics(mainRepo, r.worktreePath, r.branch, target);
        nextRepos.push({
          ...r,
          ...(!opts.commit || opts.commit.pull ? { baseBranch: target } : {}),
          targetBranch: target,
          ...(metrics ?? {}),
        });
      }
      const nextMount: LeaseMount = { ...source, repos: nextRepos };
      this.activeMounts.set(opts.leaseId, nextMount);
      return {
        ok: true as const,
        mount: nextMount,
        ...(opts.commit ? { commit: { commits, pulled: opts.commit.pull } } : {}),
      };
    };
    // Keep the commit and optional pull together, including shadow worktrees.
    const paths = [...new Set(repos.map(({ r }) => canonicalPath(r.worktreePath)))].sort();
    const locked = (i: number): ReturnType<typeof execute> => {
      const path = paths[i];
      return path ? this.mutex.run(path, () => locked(i + 1)) : execute();
    };
    return locked(0);
  }

  private async buildLandingCommitMessage(opts: {
    readonly mainRepo: string;
    readonly branch: string;
    readonly targetBranch: string;
    readonly wsTitle: string;
    readonly commitMessage?: string;
    readonly commitContext?: LandingCommitContext;
  }): Promise<string> {
    const explicit = opts.commitMessage?.trim();
    if (explicit) return explicit;

    const [logRes, diffRes] = await Promise.all([
      git.logRange({ repo: opts.mainRepo, baseRef: opts.targetBranch, headRef: opts.branch }),
      git.diffSummary({ repo: opts.mainRepo, left: opts.targetBranch, right: opts.branch }),
    ]);

    const cleanCommits = (logRes.ok && logRes.data ? logRes.data.subjects : [])
      .map((s) => s.trim())
      .filter((s) => s.length > 0 && !isNoiseCommitSubject(s));

    const contextTitle = opts.commitContext?.title?.replace(/[\r\n]+/g, ' ').trim() || undefined;
    const contextItems = (opts.commitContext?.items ?? [])
      .map((s) => s.replace(/[\r\n]+/g, ' ').trim())
      .filter((s) => s.length > 0);

    let title: string;
    if (contextTitle) {
      title = contextTitle;
    } else if (cleanCommits.length === 1) {
      title = cleanCommits[0]!;
    } else if (contextItems.length === 1) {
      title = contextItems[0]!;
    } else if (cleanCommits.length > 1) {
      title = `${cleanCommits[0]!} (+${cleanCommits.length - 1} commits)`;
    } else {
      title = `${opts.wsTitle}: update from ${opts.branch}`;
    }

    const sections: string[] = [];

    const filteredItems = contextItems.filter((item) => item !== title);
    if (filteredItems.length > 0) {
      const itemLines = truncateList(
        filteredItems.map((item) => `- ${item}`),
        MAX_LANDING_ITEMS,
        (rest) => `- ... (+${rest} more)`,
      );
      sections.push(['Sub-works:', ...itemLines].join('\n'));
    }

    const filteredCommits = cleanCommits.filter((c) => c !== title);
    if (filteredCommits.length > 0) {
      const commitLines = truncateList(
        filteredCommits.map((c) => `- ${c}`),
        MAX_LANDING_COMMITS,
        (rest) => `- ... (+${rest} more)`,
      );
      sections.push(['Commits:', ...commitLines].join('\n'));
    }

    const files = diffRes.ok && diffRes.data ? diffRes.data.files : [];
    if (files.length > 0) {
      const fileLines = truncateList(
        files.map((f) =>
          f.binary ? `- ${f.path} (binary)` : `- ${f.path} (+${f.insertions}/-${f.deletions})`,
        ),
        MAX_LANDING_FILES,
        (rest) => `- ... and ${rest} more files`,
      );
      sections.push([`Files (${files.length}):`, ...fileLines].join('\n'));
    }

    return sections.length > 0 ? [title, ...sections].join('\n\n') : title;
  }

  async land(opts: {
    readonly leaseId: LeaseId;
    readonly workspaceId: WorkspaceId;
    readonly style: LandingStyle;
    readonly targetBranch?: string;
    readonly mount?: LeaseMount;
    readonly commitMessage?: string;
    readonly commitContext?: LandingCommitContext;
    readonly onRepoDone?: (relPath: string) => void;
  }) {
    let mount = this.activeMounts.get(opts.leaseId);
    if (!mount && opts.mount) {
      mount = opts.mount;
      this.activeMounts.set(opts.leaseId, mount);
    }
    const ws = this.getWs(opts.workspaceId);
    if (!mount || !ws) {
      return {
        ok: false as const,
        kind: 'blocked' as const,
        error: makeError('LEASE_NOT_FOUND', 'Mount not found'),
      };
    }

    const landingMode = ws.landing?.mode ?? 'merge_local';
    for (const r of mount.repos) {
      const mainRepo = r.relPath === '.' ? ws.rootPath : join(ws.rootPath, r.relPath);
      // 4. Resolve target branch
      const mainBrRes = await git.currentBranch({ repo: mainRepo });
      const targetBranch =
        opts.targetBranch ??
        r.targetBranch ??
        r.baseBranch ??
        ws.worktree?.defaultBaseBranch ??
        mainBrRes.data?.branch;
      if (!targetBranch) {
        return {
          ok: false as const,
          kind: 'blocked' as const,
          error: makeError('LANDING_BLOCKED_DIRTY', 'Cannot resolve target branch'),
        };
      }
      const gitDirRes = await git.gitDir({ repo: mainRepo });
      const lockFile = join(
        gitDirRes.data?.commonDir ?? join(mainRepo, '.git'),
        `nan-landing-${createHash('sha256').update(targetBranch).digest('hex')}.lock`,
      );

      const deadline = Date.now() + 30_000;
      while (existsSync(lockFile) && Date.now() < deadline) {
        let lockRaw: string;
        try {
          lockRaw = readFileSync(lockFile, 'utf8');
        } catch (cause) {
          if (!existsSync(lockFile)) continue;
          throw cause;
        }
        const oldPid = Number(lockRaw.trim());
        if (!Number.isInteger(oldPid) || oldPid <= 0) {
          await new Promise<void>((resolve) => setTimeout(resolve, 50));
          continue;
        }
        const alive =
          Number.isInteger(oldPid) && oldPid > 0 ? (await proc.isAlive({ pid: oldPid })).data?.alive : false;
        if (!alive) {
          rmSync(lockFile, { force: true });
        } else {
          await new Promise<void>((resolve) => setTimeout(resolve, 50));
        }
      }

      mkdirSync(dirname(lockFile), { recursive: true });
      try {
        writeFileSync(lockFile, String(process.pid), { flag: 'wx' });
      } catch (cause) {
        return {
          ok: false as const,
          kind: 'blocked' as const,
          error: makeError('LANDING_LOCK_TIMEOUT', String(cause)),
        };
      }

      try {
        const res = await this.mutex.run(r.worktreePath, async () => {
          // snapshotCommit's add -A would mark every conflict as resolved.
          const scan = await git.conflicts({ repo: r.worktreePath });
          if (!scan.ok || !scan.data) {
            return {
              ok: false as const,
              kind: 'blocked' as const,
              error: makeError('GIT_FAILED', '无法检查源分支冲突，已停止合入。' + (scan.message ?? '')),
            };
          }
          if (scan.data.unresolved.length) {
            return {
              ok: false as const,
              kind: 'conflict' as const,
              conflictFiles: scan.data.unresolved,
              error: makeError(
                'LANDING_CONFLICT',
                `以下文件的冲突尚未解决：${scan.data.unresolved.join('、')}。处理后请用 git add 或 git rm 标记，再继续合入。`,
              ),
            };
          }

          // 1. Snapshot worktree if dirty
          const snapshotTitle = opts.commitContext?.title?.trim() || ws.title;
          const snapshot = await git.snapshotCommit({
            repo: r.worktreePath,
            message: `wip(${r.branch}): ${snapshotTitle}`.slice(0, 120),
          });
          if (!snapshot.ok) {
            return {
              ok: false as const,
              kind: 'blocked' as const,
              error: makeError('GIT_FAILED', '未能保存源分支改动，已停止合入。' + (snapshot.message ?? '')),
            };
          }

          if (landingMode === 'keep_branch') {
            return { ok: true as const };
          }

          const targetHeadBefore = (await git.branches({ repo: mainRepo })).data?.branches.find(
            (b) => b.name === targetBranch,
          )?.commit;

          // 5. Merge target branch into worktree to detect conflicts safely inside worktree
          const wtMerge = await git.merge({ repo: r.worktreePath, branch: targetBranch });
          if (!wtMerge.ok) return classifyMergeFailure(r.worktreePath, wtMerge);

          // 6. verifyCommand
          if (ws.landing?.verifyCommand) {
            const vRes = await proc.shellExec({ command: ws.landing.verifyCommand, cwd: r.worktreePath });
            if (!vRes.ok || vRes.data?.exitCode !== 0) {
              const tail = (vRes.data?.stderr || vRes.data?.stdout || vRes.message || '').slice(-2000);
              return {
                ok: false as const,
                kind: 'blocked' as const,
                error: makeError('LANDING_VERIFY_FAILED', `verifyCommand failed: ${tail}`),
              };
            }
          }

          // 7. Apply to target
          if (landingMode === 'push_branch') {
            const pRes = await git.push({ repo: r.worktreePath, branch: r.branch, setUpstream: true });
            if (!pRes.ok) {
              return {
                ok: false as const,
                kind: 'blocked' as const,
                error: makeError('GIT_FAILED', pRes.message ?? 'git push failed'),
              };
            }
            return { ok: true as const };
          }

          const mergeMessage =
            opts.style === 'ff_only'
              ? ''
              : await this.buildLandingCommitMessage({
                  mainRepo,
                  branch: r.branch,
                  targetBranch,
                  wsTitle: ws.title,
                  ...(opts.commitMessage !== undefined ? { commitMessage: opts.commitMessage } : {}),
                  ...(opts.commitContext !== undefined ? { commitContext: opts.commitContext } : {}),
                });
          const wtListRes = await git.worktreeList({ repo: mainRepo });
          if (!wtListRes.ok || !wtListRes.data)
            return {
              ok: false as const,
              kind: 'blocked' as const,
              error: makeError('GIT_FAILED', '无法核对目标分支工作树'),
            };
          const checkedOutTargetWt = wtListRes.data?.worktrees.find(
            (w) => !w.prunable && w.branch === targetBranch,
          );

          if (checkedOutTargetWt) {
            if (!targetHeadBefore) {
              return {
                ok: false as const,
                kind: 'blocked' as const,
                error: makeError('LANDING_TARGET_MOVED', '校验期间目标分支已变化，请重新合入'),
              };
            }

            const applyRes =
              opts.style === 'ff_only'
                ? await git.ffInto({
                    repo: checkedOutTargetWt.path,
                    sourceBranch: r.branch,
                    expectedTargetCommit: targetHeadBefore,
                    targetBranch,
                  })
                : opts.style === 'squash'
                  ? await git.squashInto({
                      repo: checkedOutTargetWt.path,
                      sourceBranch: r.branch,
                      expectedTargetCommit: targetHeadBefore,
                      targetBranch,
                      message: mergeMessage,
                    })
                  : await git.noFfInto({
                      repo: checkedOutTargetWt.path,
                      sourceBranch: r.branch,
                      expectedTargetCommit: targetHeadBefore,
                      targetBranch,
                      message: mergeMessage,
                    });
            if (!applyRes.ok) {
              return {
                ok: false as const,
                kind: 'blocked' as const,
                error:
                  applyRes.status === 'blocked'
                    ? makeError('LANDING_TARGET_MOVED', '校验期间目标分支已变化，请重新合入')
                    : applyRes.status === 'dirty'
                      ? makeError('LANDING_BLOCKED_DIRTY', '目标工作区存在未提交修改，无法合入')
                      : makeError('GIT_FAILED', applyRes.message ?? '合入失败'),
              };
            }
            return { ok: true as const };
          }

          // Target branch is not checked out in any worktree -> atomic CAS update-ref
          const casRes = await git.commitTreeUpdateRef({
            repo: mainRepo,
            ref: `refs/heads/${targetBranch}`,
            expectedOldCommit: targetHeadBefore ?? '',
            sourceRef: r.branch,
            message: mergeMessage,
            style: opts.style === 'merge' ? 'no_ff' : opts.style,
          });
          if (!casRes.ok) {
            const code = casRes.status === 'blocked' ? 'LANDING_TARGET_MOVED' : 'GIT_FAILED';
            return {
              ok: false as const,
              kind: 'blocked' as const,
              error: makeError(code, casRes.message ?? 'Target branch moved'),
            };
          }
          return { ok: true as const };
        });

        if (!res.ok) return res;
        opts.onRepoDone?.(r.relPath);
      } finally {
        rmSync(lockFile, { force: true });
      }
    }

    return { ok: true as const, ...(landingMode === 'merge_local' ? {} : { keepBranch: true }) };
  }

  async abortLanding(opts: { readonly leaseId: LeaseId; readonly workspaceId: WorkspaceId }): Promise<void> {
    const mount = this.activeMounts.get(opts.leaseId);
    if (!mount) return;
    for (const r of mount.repos) {
      await git.mergeAbort({ repo: r.worktreePath });
    }
  }

  async release(opts: {
    readonly leaseId: LeaseId;
    readonly workspaceId: WorkspaceId;
    readonly dirty: 'snapshot' | 'discard';
    readonly deleteBranch?: boolean;
    readonly mount?: LeaseMount;
  }): Promise<void> {
    let mount = this.activeMounts.get(opts.leaseId) ?? opts.mount;
    if (!mount) {
      const verified = await this.verify({ leaseId: opts.leaseId, workspaceId: opts.workspaceId });
      if (verified.intact && verified.mount) {
        mount = verified.mount;
      }
    }
    const ws = this.getWs(opts.workspaceId);
    if (!ws) throw new Error('工作区不可用，无法释放分支');
    if (!mount) return;
    const baseDir = this.resolveWorktreeBase(ws);

    const shouldDeleteBranch = opts.deleteBranch ?? opts.dirty !== 'snapshot';
    const repos = mount.repos.map((r) => ({
      r,
      mainRepo: r.relPath === '.' ? ws.rootPath : join(ws.rootPath, r.relPath),
      deleteBranch: shouldDeleteBranch && Boolean(r.branch) && !r.branchReused,
    }));
    const check = async ({ r, mainRepo, deleteBranch }: (typeof repos)[number]) => {
      const list = await git.worktreeList({ repo: mainRepo });
      if (!list.ok || !list.data) throw new Error('无法核对工作目录，请检查工作区后重试');
      const current = list.data.worktrees.find(
        (entry) => canonicalPath(entry.path) === canonicalPath(r.worktreePath),
      );
      if (current?.locked) throw new Error('工作目录已锁定，请检查占用情况后重试');
      if ((current || existsSync(r.worktreePath)) && current?.branch !== r.branch)
        throw new Error('工作目录的分支已改变，已停止清理');
      const protectedBranches = [
        r.targetBranch,
        r.baseBranch,
        r.parentBranch,
        list.data.worktrees[0]?.branch,
      ];
      if (deleteBranch && protectedBranches.includes(r.branch))
        throw new Error('不能删除目标分支、基础分支或主仓库当前分支');
    };

    // Verify and save every repository before the first removal.
    for (const item of repos) {
      await this.mutex.run(item.mainRepo, async () => {
        await check(item);
        if (opts.dirty !== 'snapshot' || !existsSync(item.r.worktreePath)) return;
        const saved = await git.snapshotCommit({
          repo: item.r.worktreePath,
          message: `nan snapshot before release (${opts.leaseId})`,
        });
        if (!saved.ok)
          throw new Error(
            `「${item.r.branch}」的未提交改动保存失败，已保留工作目录。${saved.message ?? ''}`.trim(),
          );
      });
    }

    if (mount.effectiveCwd !== mount.repos[0]?.worktreePath) {
      const removed = await sysFs.shadowRemove({ shadowPath: mount.effectiveCwd, worktreeRoot: baseDir });
      if (!removed.ok && removed.status !== 'not_found')
        throw new Error(removed.message ?? '临时目录清理失败');
    }

    for (const item of repos) {
      const { r, mainRepo } = item;
      await this.mutex.run(mainRepo, async () => {
        await check(item);
        const removed = await git.worktreeRemove({ repo: mainRepo, path: r.worktreePath, force: true });
        if ((!removed.ok && removed.status !== 'not_found') || existsSync(r.worktreePath))
          throw new Error(removed.message ?? '工作目录清理失败');
        if (item.deleteBranch) {
          const deleted = await git.branchDelete({ repo: mainRepo, branch: r.branch, force: true });
          if (!deleted.ok) throw new Error(deleted.message ?? '工作分支删除失败');
        }
      });
    }
    this.activeMounts.delete(opts.leaseId);
  }

  /** An offline drive or an unregistered workspace does not prove a worktree is gone. */
  private missingResult(ws: WorkspaceConfig | undefined, path: string) {
    if (ws && existsSync(ws.rootPath) && existsSync(parse(resolve(path)).root)) return { intact: false };
    return { intact: false, unconfirmed: `暂时无法访问工作目录 ${path}，已保留分支记录` };
  }

  async verify(opts: {
    readonly leaseId: LeaseId;
    readonly workspaceId: WorkspaceId;
    readonly mount?: LeaseMount;
  }): Promise<{ readonly intact: boolean; readonly mount?: LeaseMount; readonly unconfirmed?: string }> {
    const ws = this.getWs(opts.workspaceId);
    const mount = this.activeMounts.get(opts.leaseId) ?? opts.mount;
    if (!mount) {
      if (!ws) return { intact: false, unconfirmed: `工作区「${opts.workspaceId}」未登记，已保留分支记录` };
      const wtPath = join(this.resolveWorktreeBase(ws), opts.leaseId);
      if (!existsSync(wtPath)) return this.missingResult(ws, wtPath);
      const st = await git.status({ repo: wtPath });
      if (!st.ok) return { intact: false, unconfirmed: st.message ?? `无法读取工作目录 ${wtPath}` };
      const reconstructed: LeaseMount = {
        effectiveCwd: wtPath,
        repos: [
          {
            relPath: '.',
            worktreePath: wtPath,
            branch: st.data?.branch ?? `nan/${opts.leaseId}`,
            baseCommit: st.data?.head ?? '',
          },
        ],
      };
      this.activeMounts.set(opts.leaseId, reconstructed);
      return { intact: true, mount: reconstructed };
    }
    if (!existsSync(mount.effectiveCwd)) return this.missingResult(ws, mount.effectiveCwd);
    for (const repo of mount.repos) {
      if (!existsSync(repo.worktreePath)) return this.missingResult(ws, repo.worktreePath);
      const current = await git.currentBranch({ repo: repo.worktreePath });
      if (!current.ok)
        return { intact: false, unconfirmed: current.message ?? `无法读取工作目录 ${repo.worktreePath}` };
      if (current.data?.branch !== repo.branch)
        return { intact: false, unconfirmed: `工作目录 ${repo.worktreePath} 的分支已改变，已保留分支记录` };
    }
    this.activeMounts.set(opts.leaseId, mount);
    return { intact: true, mount };
  }

  async mergeChildren(opts: {
    readonly workId: WorkId;
    readonly childLeaseIds: readonly LeaseId[];
  }): Promise<Result<void, StudioError>> {
    for (const cid of opts.childLeaseIds) {
      const childMount = this.activeMounts.get(cid);
      if (!childMount) continue;
      for (const r of childMount.repos) {
        const mRes = await git.merge({ repo: r.worktreePath, branch: r.branch });
        if (!mRes.ok) {
          return err(makeError('MERGE_CHILDREN_CONFLICT', mRes.message ?? 'Parallel child merge conflict'));
        }
      }
    }
    return ok(undefined);
  }

  async diffSummary(query: DiffQuery, relPath = '.'): Promise<Result<DiffSummaryResult, StudioError>> {
    const ws = this.getWs(query.workspaceId);
    if (!ws) return err(makeError('WORKSPACE_NOT_FOUND', `Workspace "${query.workspaceId}" not found`));
    const repo = relPath === '.' ? ws.rootPath : join(ws.rootPath, relPath);
    const res = await git.diffSummary({
      repo,
      left: query.left,
      right: query.right,
      ...(query.pathspec ? { pathspec: query.pathspec } : {}),
      ...(query.right.kind === 'worktree' ? { includeUntracked: true } : {}),
    });
    if (!res.ok || !res.data) {
      return err(makeError('GIT_FAILED', res.message ?? 'diffSummary failed'));
    }
    return ok({
      relPath,
      leftLabel: query.left.kind === 'worktree' ? 'worktree' : query.left.sha,
      rightLabel: query.right.kind === 'worktree' ? 'worktree' : query.right.sha,
      files: res.data.files,
    });
  }

  async diffFile(
    query: DiffQuery,
    path: string,
    relPath = '.',
  ): Promise<Result<DiffFileResult, StudioError>> {
    const ws = this.getWs(query.workspaceId);
    if (!ws) return err(makeError('WORKSPACE_NOT_FOUND', `Workspace "${query.workspaceId}" not found`));
    const repo = relPath === '.' ? ws.rootPath : join(ws.rootPath, relPath);
    const res = await git.diffFile({
      repo,
      path,
      left: query.left,
      right: query.right,
      maxBytes: 1024 * 1024,
    });
    if (!res.ok || !res.data) {
      const code = res.status === 'blocked' ? 'DIFF_TOO_LARGE' : 'GIT_FAILED';
      return err(makeError(code, res.message ?? 'diffFile failed'));
    }
    return ok({
      relPath,
      path: res.data.path,
      patch: res.data.patch,
      byteSize: res.data.byteSize,
    });
  }

  async scanOrphans(workspaceId?: WorkspaceId): Promise<readonly OrphanWorktree[]> {
    const workspaces = workspaceId
      ? [this.getWs(workspaceId)].filter((w): w is WorkspaceConfig => Boolean(w))
      : this.getSnapshot().workspaces;
    const activePaths = new Set<string>();
    for (const m of this.activeMounts.values()) {
      activePaths.add(canonicalPath(m.effectiveCwd));
      for (const r of m.repos) activePaths.add(canonicalPath(r.worktreePath));
    }

    const orphans: OrphanWorktree[] = [];
    for (const ws of workspaces) {
      const baseDir = this.resolveWorktreeBase(ws);
      if (!existsSync(baseDir)) continue;
      const dirsRes = await sysFs.listWorktreeDirs({ baseDir });
      for (const d of dirsRes.data?.dirs ?? []) {
        if (activePaths.has(canonicalPath(d.path))) continue;
        const st = await git.status({ repo: d.path });
        orphans.push({
          path: d.path,
          workspaceId: ws.id,
          ...(d.branch ? { branch: d.branch } : {}),
          dirty: Boolean(st.data?.dirty),
          reason: 'Not associated with any active Lease',
        });
      }
    }
    return orphans;
  }

  async gcOrphan(targetPath: string, mode: 'snapshot' | 'force'): Promise<Result<void, StudioError>> {
    // Never trust the caller's path: rescan and only accept a current orphan.
    const target = canonicalPath(targetPath);
    const orphan = (await this.scanOrphans()).find((o) => canonicalPath(o.path) === target);
    if (!orphan)
      return err(makeError('INVALID_COMMAND_PAYLOAD', '该目录不是当前可清理的孤儿工作树，请刷新列表后重试'));
    const list = await git.worktreeList({ repo: orphan.path });
    const main = list.data?.worktrees[0];
    const entry = list.data?.worktrees.find((w) => canonicalPath(w.path) === target);
    if (!list.ok || !main || !entry || canonicalPath(main.path) === target)
      return err(makeError('GIT_FAILED', `无法确认 ${orphan.path} 的主仓库，已保留该目录，请手动检查`));
    if (entry.locked) return err(makeError('GIT_FAILED', '工作目录已锁定，请检查占用情况后重试'));
    if (mode === 'snapshot') {
      const conflicts = await git.conflicts({ repo: orphan.path });
      if (!conflicts.ok || conflicts.data?.unresolved.length)
        return err(makeError('GIT_FAILED', '工作目录有未解决的冲突，已保留该目录'));
      if (entry.detached && orphan.dirty)
        return err(makeError('GIT_FAILED', '工作目录不在任何分支上，快照无法保留，请先手动建分支'));
      const saved = await git.snapshotCommit({ repo: orphan.path, message: 'nan orphan gc snapshot' });
      if (!saved.ok)
        return err(makeError('GIT_FAILED', `未提交改动保存失败，已保留该目录。${saved.message ?? ''}`));
    }
    const removed = await git.worktreeRemove({ repo: main.path, path: orphan.path, force: true });
    if (!removed.ok) return err(makeError('GIT_FAILED', removed.message ?? '工作目录清理失败'));
    return ok(undefined);
  }

  async preflightLand(opts: {
    readonly workspaceId: WorkspaceId;
    readonly leaseId?: LeaseId;
    readonly branchName?: string;
    readonly targetBranch?: string;
    readonly worktreePath?: string;
  }): Promise<LandPreflightReport> {
    const checkedAtMs = Date.now();
    const ws = this.getWs(opts.workspaceId);
    if (!ws) {
      return {
        checkedAtMs,
        ...(opts.branchName ? { sourceBranch: opts.branchName } : {}),
        targetBranch: opts.targetBranch ?? 'main',
        ready: false,
        ahead: 0,
        behind: 0,
        targetDirty: false,
        blockerCode: 'WORKSPACE_NOT_FOUND',
        blockerMessage: `工作区 "${opts.workspaceId}" 不存在`,
      };
    }

    const mount = opts.leaseId ? this.activeMounts.get(opts.leaseId) : undefined;
    const repo0 = mount?.repos[0];
    const mainRepo = ws.rootPath;
    const mainBrRes = await git.currentBranch({ repo: mainRepo });
    const targetBranch =
      opts.targetBranch ??
      repo0?.targetBranch ??
      repo0?.baseBranch ??
      ws.worktree?.defaultBaseBranch ??
      mainBrRes.data?.branch ??
      'main';
    const branchName = opts.branchName ?? repo0?.branch;
    const worktreePath = opts.worktreePath ?? repo0?.worktreePath ?? mount?.effectiveCwd;

    const wtListRes = await git.worktreeList({ repo: mainRepo });
    const checkedOutTargetWt = wtListRes.data?.worktrees.find(
      (w) => !w.prunable && w.branch === targetBranch,
    );
    const targetCheckRepo =
      checkedOutTargetWt?.path ?? (mainBrRes.data?.branch === targetBranch ? mainRepo : undefined);

    let targetDirty = false;
    let targetMergeInProgress = false;
    let targetDirtyFiles: string[] = [];
    if (targetCheckRepo && existsSync(targetCheckRepo)) {
      const targetSt = await git.status({ repo: targetCheckRepo });
      if (targetSt.ok && targetSt.data) {
        targetDirty = targetSt.data.dirty;
        targetMergeInProgress = targetSt.data.mergeInProgress;
        targetDirtyFiles = Array.from(
          new Set([
            ...targetSt.data.unmerged,
            ...targetSt.data.staged,
            ...targetSt.data.modified,
            ...targetSt.data.untracked,
          ]),
        ).slice(0, 50);
      }
    }

    let ahead = 0;
    let behind = 0;
    if (branchName && branchName !== targetBranch) {
      const countRes = await git.revListCount({
        repo: mainRepo,
        leftRef: targetBranch,
        rightRef: branchName,
      });
      if (countRes.ok && countRes.data) {
        ahead = countRes.data.ahead;
        behind = countRes.data.behind;
      }
    }

    let wtDirty = false;
    let wtMergeInProgress = false;
    let wtUnmerged: readonly string[] = [];
    if (worktreePath && existsSync(worktreePath)) {
      const wtSt = await git.status({ repo: worktreePath });
      if (wtSt.ok && wtSt.data) {
        wtDirty = wtSt.data.dirty;
        wtMergeInProgress = wtSt.data.mergeInProgress;
        wtUnmerged = wtSt.data.unmerged;
      }
    }

    if (wtMergeInProgress || wtUnmerged.length > 0) {
      return {
        checkedAtMs,
        ...(branchName ? { sourceBranch: branchName } : {}),
        targetBranch,
        ready: false,
        ahead,
        behind,
        targetDirty,
        ...(targetDirtyFiles.length > 0 ? { targetDirtyFiles } : {}),
        ...(targetMergeInProgress ? { targetMergeInProgress } : {}),
        conflictFiles: wtUnmerged,
        blockerCode: 'LANDING_CONFLICT',
        blockerMessage: '规划分支工作区尚有未解决的合并冲突',
        hint: '请先在规划分支中解决冲突文件并提交，然后再重新体检。',
      };
    }

    if (targetMergeInProgress) {
      return {
        checkedAtMs,
        ...(branchName ? { sourceBranch: branchName } : {}),
        targetBranch,
        ready: false,
        ahead,
        behind,
        targetDirty: true,
        ...(targetDirtyFiles.length > 0 ? { targetDirtyFiles } : {}),
        targetMergeInProgress: true,
        blockerCode: 'LANDING_BLOCKED_DIRTY',
        blockerMessage: `目标分支 "${targetBranch}" 所在主工作区正处于未完成的合并状态`,
        hint: '请先在主仓库完成或中止正在进行的合并（如 git merge --abort）。',
      };
    }

    if (targetDirty) {
      return {
        checkedAtMs,
        ...(branchName ? { sourceBranch: branchName } : {}),
        targetBranch,
        ready: false,
        ahead,
        behind,
        targetDirty: true,
        ...(targetDirtyFiles.length > 0 ? { targetDirtyFiles } : {}),
        blockerCode: 'LANDING_BLOCKED_DIRTY',
        blockerMessage: `目标分支 "${targetBranch}" 所在工作目录存在 ${targetDirtyFiles.length || '若干'} 个未提交或未跟踪改动`,
        hint: '请先在目标分支所在工作目录提交或搁置改动（例如：git stash push -u -m "wip"），再点击「重新体检」。',
      };
    }

    const alreadyLanded = !branchName || branchName === targetBranch || (ahead === 0 && !wtDirty);
    return {
      checkedAtMs,
      ...(branchName ? { sourceBranch: branchName } : {}),
      targetBranch,
      ready: true,
      alreadyLanded,
      ahead,
      behind,
      targetDirty: false,
    };
  }
}
