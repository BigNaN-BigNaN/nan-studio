import type { AssistMode } from '../config/types.js';
import { asLockBucketId, type LockBucketId, type WorkspaceId } from '../kernel/brand.js';
import { makeError, type StudioError } from '../kernel/error.js';
import { err, ok, type Result } from '../kernel/result.js';

export type IsolationStrategy = 'direct' | 'serial' | 'worktree' | 'shadow';
export type CanvasIsolation = 'shared' | 'parallel' | 'direct';
export type DirtyCarryMode = 'move' | 'copy' | 'none';
export type LandingMode = 'merge_local' | 'push_branch' | 'keep_branch';
export type LandingStyle = 'merge' | 'squash' | 'no_ff' | 'ff_only';

export interface ResourceLockRule {
  readonly id: string;
  readonly label?: string;
  readonly scope?: 'global' | 'workspace';
  readonly capacity?: number;
  readonly enabled?: boolean;
  readonly description?: string;
  readonly patterns?: readonly string[];
}

/**
 * Legacy export kept empty: product core no longer hardcodes project-private locks (WS-R02).
 */
export const BUILTIN_RESOURCE_LOCK_RULES: readonly ResourceLockRule[] = [];

export interface ResolvedResourceLockSpec {
  readonly id: string;
  readonly bucket: LockBucketId;
  readonly enabled?: false;
  readonly scope: 'global' | 'workspace';
  readonly capacity: number;
}

/**
 * Determine whether resource lock scheduling is enabled for a workspace.
 * Falls back to checking if the workspace defines any enabled private lock or global lock ref.
 */
export function isWorkspaceResourceLocksEnabled(ws?: WorkspaceConfig): boolean {
  if (!ws) return false;
  if (ws.resourceLocksEnabled !== undefined) return ws.resourceLocksEnabled;
  return Boolean(
    ws.resourceLocks?.some((r) => r.enabled !== false) || (ws.globalLockRefs && ws.globalLockRefs.length > 0),
  );
}

/**
 * Build the effective lock list visible to a workspace:
 * - workspace-private locks from `ws.resourceLocks` (strictly `scope: 'workspace'`)
 * - referenced channel global locks from `ws.globalLockRefs` looked up in `opts.globalLocks`
 *   (strictly `scope: 'global'`, capacity owned by the channel global definition)
 */
export function getEffectiveWorkspaceResourceLocks(
  ws?: WorkspaceConfig,
  opts?: {
    readonly includeDisabled?: boolean;
    readonly globalLocks?: readonly ResourceLockRule[];
  },
): readonly ResourceLockRule[] {
  const globalById = new Map<string, ResourceLockRule>();
  for (const g of opts?.globalLocks ?? []) {
    const cleanId = g.id.trim();
    if (!cleanId) continue;
    globalById.set(cleanId, {
      ...g,
      id: cleanId,
      scope: 'global',
      capacity: Math.max(1, Math.floor(g.capacity ?? 1)),
    });
  }

  const out: ResourceLockRule[] = [];
  const seenPrivate = new Set<string>();
  for (const rule of ws?.resourceLocks ?? []) {
    const cleanId = rule.id.trim();
    if (!cleanId || seenPrivate.has(cleanId)) continue;
    seenPrivate.add(cleanId);
    out.push({
      ...rule,
      id: cleanId,
      scope: 'workspace',
      capacity: Math.max(1, Math.floor(rule.capacity ?? 1)),
    });
  }

  const seenGlobal = new Set<string>();
  for (const rawRef of ws?.globalLockRefs ?? []) {
    const cleanId = rawRef.trim();
    if (!cleanId || seenGlobal.has(cleanId)) continue;
    seenGlobal.add(cleanId);
    const gDef = globalById.get(cleanId);
    if (!gDef) continue;
    out.push(gDef);
  }

  if (!ws && (opts?.globalLocks?.length ?? 0) > 0) {
    for (const g of globalById.values()) {
      if (!seenGlobal.has(g.id)) {
        out.push(g);
      }
    }
  }

  return opts?.includeDisabled ? out : out.filter((r) => r.enabled !== false);
}

/**
 * Validate workspace lock definitions and global lock references against channel global locks (WS-R04).
 */
export function validateWorkspaceLocksConfig(
  ws: WorkspaceConfig,
  globalLocks: readonly ResourceLockRule[] = [],
): readonly string[] {
  const errors: string[] = [];
  const globalIds = new Set(globalLocks.map((g) => g.id.trim()).filter(Boolean));
  for (const rule of ws.resourceLocks ?? []) {
    const cleanId = rule.id.trim();
    if (!cleanId) {
      errors.push(`工作区「${ws.id}」存在空的私有锁标识`);
      continue;
    }
    if (rule.scope === 'global') {
      errors.push(
        `工作区「${ws.id}」禁止在本地定义或覆盖全局锁「${cleanId}」，请在通道全局设置中管理全局锁并通过引用挂载`,
      );
    }
  }
  for (const rawRef of ws.globalLockRefs ?? []) {
    const cleanId = rawRef.trim();
    if (!cleanId) continue;
    if (!globalIds.has(cleanId)) {
      errors.push(`工作区「${ws.id}」引用了不存在的全局锁「${cleanId}」`);
    }
  }
  return errors;
}

/**
 * Strictly resolve a raw lock identifier (`global:<id>`, `workspace:<id>`, or `<id>`)
 * into its canonical bucket, scope, and capacity without cross-layer silent override (WS-R04).
 */
export function resolveResourceLockSpecStrict(
  rawLockId: string,
  ws?: WorkspaceConfig,
  globalLocks: readonly ResourceLockRule[] = [],
): Result<ResolvedResourceLockSpec, StudioError> {
  const trimmed = rawLockId.trim();
  if (!trimmed) {
    return err(makeError('CONFIG_INVALID', '资源锁标识不能为空'));
  }

  const hasGlobalPrefix = trimmed.startsWith('global:');
  const hasWorkspacePrefix = trimmed.startsWith('workspace:');
  const cleanId = hasGlobalPrefix
    ? trimmed.slice('global:'.length).trim()
    : hasWorkspacePrefix
      ? trimmed.slice('workspace:'.length).trim()
      : trimmed;
  if (!cleanId) {
    return err(makeError('CONFIG_INVALID', `资源锁标识格式非法：${trimmed}`));
  }

  const globalDef = globalLocks.find((g) => g.id.trim() === cleanId);
  const globalRefSet = new Set((ws?.globalLockRefs ?? []).map((r) => r.trim()).filter(Boolean));
  const privateRule = ws?.resourceLocks?.find((r) => r.id.trim() === cleanId && r.scope !== 'global');

  if (hasGlobalPrefix) {
    if (!globalDef || (ws && !globalRefSet.has(cleanId))) {
      return err(makeError('CONFIG_INVALID', `全局资源锁「${cleanId}」未在当前通道全局设置中定义`));
    }
    const capacity = Math.max(1, Math.floor(globalDef.capacity ?? 1));
    return ok({
      id: cleanId,
      bucket: asLockBucketId(`res:global:${cleanId}`),
      scope: 'global',
      ...(globalDef.enabled === false ? { enabled: false as const } : {}),
      capacity,
    });
  }

  if (hasWorkspacePrefix) {
    if (!ws) {
      return err(makeError('CONFIG_INVALID', `解析工作区私有锁「${cleanId}」缺少工作区上下文`));
    }
    const capacity = Math.max(1, Math.floor(privateRule?.capacity ?? 1));
    return ok({
      id: cleanId,
      bucket: asLockBucketId(`res:${ws.id}:${cleanId}`),
      scope: 'workspace',
      ...(privateRule?.enabled === false ? { enabled: false as const } : {}),
      capacity,
    });
  }

  // Unqualified id: detect same-name ambiguity between workspace private lock and global lock ref
  const matchesGlobal = Boolean(globalDef && (!ws || globalRefSet.has(cleanId)));
  if (privateRule && matchesGlobal) {
    return err(
      makeError(
        'CONFIG_INVALID',
        `资源锁「${cleanId}」同时存在于工作区私有锁与全局锁引用中，请显式使用 global:${cleanId} 或 workspace:${cleanId} 区分`,
      ),
    );
  }

  if (matchesGlobal && globalDef) {
    return ok({
      id: cleanId,
      bucket: asLockBucketId(`res:global:${cleanId}`),
      scope: 'global',
      ...(globalDef.enabled === false ? { enabled: false as const } : {}),
      capacity: Math.max(1, Math.floor(globalDef.capacity ?? 1)),
    });
  }

  // If the workspace explicitly references this global lock ID but global definition is missing
  if (ws && globalRefSet.has(cleanId) && !globalDef) {
    return err(
      makeError('CONFIG_INVALID', `工作区「${ws.id}」引用的全局锁「${cleanId}」未在通道全局设置中定义`),
    );
  }

  const scope: 'global' | 'workspace' = ws ? 'workspace' : 'global';
  const capacity = Math.max(1, Math.floor(privateRule?.capacity ?? 1));
  const bucket = asLockBucketId(scope === 'global' ? `res:global:${cleanId}` : `res:${ws!.id}:${cleanId}`);
  return ok({
    id: cleanId,
    bucket,
    scope,
    capacity,
    ...(privateRule?.enabled === false ? { enabled: false as const } : {}),
  });
}

/**
 * Resolve a raw lock identifier (e.g. `global:gpu`, `workspace:db-migrate`, or `db-migrate`)
 * into its canonical lock bucket, scope, and capacity.
 */
export function resolveResourceLockSpec(
  rawLockId: string,
  ws?: WorkspaceConfig,
  globalLocks: readonly ResourceLockRule[] = [],
): ResolvedResourceLockSpec {
  const strict = resolveResourceLockSpecStrict(rawLockId, ws, globalLocks);
  if (strict.ok) return strict.value;
  const trimmed = rawLockId.trim();
  const hasGlobalPrefix = trimmed.startsWith('global:');
  const hasWorkspacePrefix = trimmed.startsWith('workspace:');
  const cleanId = hasGlobalPrefix
    ? trimmed.slice('global:'.length).trim()
    : hasWorkspacePrefix
      ? trimmed.slice('workspace:'.length).trim()
      : trimmed;
  const globalDef = globalLocks.find((g) => g.id.trim() === cleanId);
  const privateRule = ws?.resourceLocks?.find((r) => r.id.trim() === cleanId);
  const scope: 'global' | 'workspace' =
    hasGlobalPrefix || (!hasWorkspacePrefix && !ws) ? 'global' : 'workspace';
  const capacity = Math.max(
    1,
    Math.floor((scope === 'global' ? globalDef?.capacity : privateRule?.capacity) ?? 1),
  );
  const bucket = asLockBucketId(
    scope === 'global' ? `res:global:${cleanId}` : `res:${ws?.id ?? 'global'}:${cleanId}`,
  );
  return { id: cleanId, bucket, scope, capacity };
}

/**
 * Format a default worktree branch name using the workspace's configured branchPrefix (GIT-M06).
 */
export function formatWorkspaceBranchName(ws: WorkspaceConfig | undefined, suffix: string): string {
  const cleanSuffix = suffix.trim().replace(/^\/+/, '');
  const rawPrefix = ws?.worktree?.branchPrefix?.trim() ?? '';
  if (!rawPrefix) return `plan/${cleanSuffix}`;
  if (rawPrefix.endsWith('/') || rawPrefix.endsWith('-')) {
    return `${rawPrefix}${cleanSuffix}`;
  }
  return `${rawPrefix}/${cleanSuffix}`;
}

export interface WorkspaceWorktreeConfig {
  readonly baseDir?: string;
  readonly branchPrefix?: string;
  readonly defaultBaseBranch?: string;
  readonly copyPaths?: readonly string[];
  readonly initCommand?: string;
  readonly maxSlots?: number;
  /** @deprecated Ignored. Branch creation requires a clean baseline. */
  readonly carry?: DirtyCarryMode;
}

export interface WorkspaceLandingConfig {
  readonly mode?: LandingMode;
  readonly style?: LandingStyle;
  readonly verifyCommand?: string;
  readonly autoResolveConflict?: boolean;
  readonly deleteBranchAfterMerge?: boolean;
}

export interface WorkspaceMultiRepoConfig {
  readonly autoDiscover?: boolean;
  readonly subRepos?: readonly string[];
  readonly worktreeSubRepos?: readonly string[];
}

export interface WorkspaceCanvasConfig {
  readonly maxConcurrentWorks?: number;
  readonly maxRelayRounds?: number;
  readonly manualDrag?: boolean;
  readonly topologyEditAssist?: AssistMode;
}

export interface WorkspaceConfig {
  readonly id: WorkspaceId;
  readonly title: string;
  readonly alias?: string;
  readonly rootPath: string;
  readonly configMode?: 'repo' | 'external';
  readonly isolation: IsolationStrategy;
  readonly worktree?: WorkspaceWorktreeConfig;
  readonly landing?: WorkspaceLandingConfig;
  readonly resourceLocksEnabled?: boolean;
  readonly resourceLocks?: readonly ResourceLockRule[];
  readonly globalLockRefs?: readonly string[];
  readonly multiRepo?: WorkspaceMultiRepoConfig;
  readonly canvas?: WorkspaceCanvasConfig;
}

export interface WorkspaceRepoInfo {
  readonly relPath: string;
  readonly kind: 'git' | 'submodule';
  readonly branch?: string;
}

export interface WorkspaceTopology {
  readonly workspaceId: WorkspaceId;
  readonly kind: 'single_git' | 'root_with_subrepos' | 'multi_repo' | 'non_git';
  readonly repos: readonly WorkspaceRepoInfo[];
  readonly probedAtMs: number;
}

export interface OrphanWorktree {
  readonly path: string;
  readonly workspaceId?: WorkspaceId;
  readonly branch?: string;
  readonly dirty: boolean;
  readonly reason: string;
}

export interface WorkspaceBranchInfo {
  readonly name: string;
  readonly commit: string;
  readonly current: boolean;
  readonly remote: boolean;
}

export interface WorkspaceBranchesResult {
  readonly workspaceId: WorkspaceId;
  readonly current: string | null;
  readonly defaultBranch: string | null;
  readonly branches: readonly WorkspaceBranchInfo[];
}

export interface WorkspaceBrowseEntry {
  readonly name: string;
  readonly path: string;
  readonly isGit: boolean;
  readonly hasNsDir: boolean;
}

export interface WorkspaceBrowseQuickLink {
  readonly label: string;
  readonly path: string;
  readonly kind: 'shortcut' | 'drive';
}

export interface WorkspaceBrowseResult {
  readonly currentPath: string;
  readonly parentPath?: string;
  readonly quickLinks: readonly WorkspaceBrowseQuickLink[];
  readonly entries: readonly WorkspaceBrowseEntry[];
}

export interface WorkspaceInspectResult {
  readonly exists: boolean;
  readonly isDirectory: boolean;
  readonly resolvedPath: string;
  readonly suggestedId: string;
  readonly suggestedTitle: string;
  readonly topology: WorkspaceTopology;
  readonly recommendedIsolation: IsolationStrategy;
  readonly isolationWarning?: string;
  readonly hasNsDir: boolean;
}

export interface RegisterWorkspaceInput {
  readonly id?: string;
  readonly title?: string;
  readonly alias?: string;
  readonly rootPath: string;
  readonly isolation?: IsolationStrategy;
  readonly configMode?: 'external' | 'repo';
  readonly setCurrent?: boolean;
  readonly landing?: Pick<WorkspaceLandingConfig, 'mode' | 'style' | 'verifyCommand'>;
  readonly canvas?: WorkspaceCanvasConfig;
}

export interface RegisterWorkspaceResult {
  readonly workspace: WorkspaceConfig;
  readonly topology: WorkspaceTopology;
  readonly created: boolean;
  readonly warning?: string;
  readonly etag: string;
  readonly activeWorkspaceId?: WorkspaceId;
  readonly nsDirPath: string;
  readonly nsInitialized: boolean;
}
