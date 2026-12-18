import type { AssistMode } from '../config/types.js';
import type { WorkspaceId } from '../kernel/brand.js';

export type IsolationStrategy = 'direct' | 'serial' | 'worktree' | 'shadow';
export type CanvasIsolation = 'shared' | 'parallel' | 'direct';
export type DirtyCarryMode = 'move' | 'copy' | 'none';
export type LandingMode = 'merge_local' | 'push_branch' | 'keep_branch';
export type LandingStyle = 'merge' | 'squash' | 'no_ff' | 'ff_only';

export interface ResourceLockRule {
  readonly id: string;
  readonly capacity?: number;
  readonly patterns?: readonly string[];
}

export interface WorkspaceWorktreeConfig {
  readonly baseDir?: string;
  readonly branchPrefix?: string;
  readonly defaultBaseBranch?: string;
  readonly copyPaths?: readonly string[];
  readonly initCommand?: string;
  readonly maxSlots?: number;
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
  readonly resourceLocks?: readonly ResourceLockRule[];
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
