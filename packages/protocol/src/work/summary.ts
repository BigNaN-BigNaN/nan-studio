import type { PlanId, PlanNodeId, WorkId, WorkspaceId } from '../kernel/brand.js';
import type { ActiveTimingState } from '../kernel/timing.js';
import type { AggregatedTokenUsage } from '../run/state.js';
import type { WorkStatus } from './state.js';

export interface WorkSummary {
  readonly id: WorkId;
  readonly title: string;
  readonly status: WorkStatus;
  readonly workspaceId?: WorkspaceId;
  readonly planId?: PlanId;
  readonly planNodeId?: PlanNodeId;
  readonly failureReason?: string;
  readonly flowId?: string;
  readonly flowProfile?: 'linear' | 'canvas' | 'lite' | 'blueprint';
  readonly pinned?: boolean;
  readonly pinnedAtMs?: number;
  readonly tags?: readonly string[];
  readonly activeNodeNames: readonly string[];
  readonly lastSeq: number;
  readonly updatedAtMs: number;
  readonly activeDurationMs?: number;
  readonly timing?: ActiveTimingState;
  readonly usage?: AggregatedTokenUsage;
}

export interface WorkSummaryChange {
  readonly kind: 'snapshot' | 'upsert' | 'remove';
  readonly items: readonly WorkSummary[];
}
