import type { CaseId, WorkId, WorkspaceId } from '../kernel/brand.js';
import type { WorkStatus } from './state.js';

export interface WorkSummary {
  readonly id: WorkId;
  readonly title: string;
  readonly status: WorkStatus;
  readonly workspaceId?: WorkspaceId;
  readonly caseId?: CaseId;
  readonly flowProfile?: 'linear' | 'lite' | 'blueprint';
  readonly pinned?: boolean;
  readonly pinnedAtMs?: number;
  readonly tags?: readonly string[];
  readonly activeNodeNames: readonly string[];
  readonly lastSeq: number;
  readonly updatedAtMs: number;
}

export interface WorkSummaryChange {
  readonly kind: 'snapshot' | 'upsert' | 'remove';
  readonly items: readonly WorkSummary[];
}
