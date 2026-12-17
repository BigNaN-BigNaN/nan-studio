import type { WorkspaceId } from '../kernel/brand.js';

export type DiffSide =
  | { readonly kind: 'commit'; readonly sha: string }
  | { readonly kind: 'tree'; readonly sha: string }
  | { readonly kind: 'worktree'; readonly cwd: string };

export interface DiffQuery {
  readonly workspaceId: WorkspaceId;
  readonly left: DiffSide;
  readonly right: DiffSide;
  readonly pathspec?: readonly string[];
}

export interface DiffSummaryFile {
  readonly path: string;
  readonly status: 'added' | 'modified' | 'deleted' | 'renamed' | 'copied' | 'unknown';
  readonly oldPath?: string;
  readonly insertions: number;
  readonly deletions: number;
  readonly binary: boolean;
}

export interface DiffSummaryResult {
  readonly relPath: string;
  readonly leftLabel: string;
  readonly rightLabel: string;
  readonly files: readonly DiffSummaryFile[];
}

export interface DiffFileResult {
  readonly relPath: string;
  readonly path: string;
  readonly patch: string;
  readonly byteSize: number;
}
