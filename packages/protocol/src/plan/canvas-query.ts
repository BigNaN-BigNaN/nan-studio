import type { CanvasGroupId, LeaseId, NodeId, PlanId, PlanNodeId, RunId, WorkId } from '../kernel/brand.js';
import type { StudioError } from '../kernel/error.js';
import type { AttemptRecord, NodeState, WorkStatus } from '../work/state.js';
import type { CanvasMaterialNode, PlanCanvasSidecarState } from './canvas-sidecar.js';
import type { JoinDependencyDetail, JoinProgress, PlanEdge, PlanNode, PlanState } from './state.js';

export type CanvasMaterialDisplay = Omit<CanvasMaterialNode, 'snapshot' | 'source'> & {
  readonly kind: CanvasMaterialNode['source']['kind'];
  readonly hasWebPage?: true | undefined;
};
export type CanvasDisplayState = Omit<PlanCanvasSidecarState, 'materials'> & {
  readonly materials: readonly CanvasMaterialDisplay[];
};
export interface CanvasDisplaySnapshot {
  readonly state: CanvasDisplayState;
  readonly revision: number;
}
export interface CanvasDisplayWrite extends CanvasDisplaySnapshot {
  readonly removeMaterialIds: readonly string[];
  readonly upsertMaterials: readonly CanvasMaterialNode[];
}
export interface CanvasViewScope {
  readonly collapsedGroups: readonly {
    readonly groupId: CanvasGroupId;
    readonly memberIds: readonly PlanNodeId[];
  }[];
  readonly showArchived: boolean;
}
export type CanvasAttentionKind = 'approval' | 'conflict' | 'failed' | 'input' | 'resource-lock';
export interface CanvasNodeIndexEntry
  extends Pick<
    PlanNode,
    | 'id'
    | 'title'
    | 'kind'
    | 'status'
    | 'draft'
    | 'latestCompletedReply'
    | 'relay'
    | 'relayOwner'
    | 'deliverySummary'
    | 'wishPreview'
    | 'wishCard'
    | 'initialImages'
    | 'artifactRefs'
    | 'previousDeliveries'
  > {
  /** Display-only topology. Never distribute agent prompts or transcripts with the index. */
  readonly brokenReferences?: number;
  readonly templateGraph?: import('./workflow.js').PlanWorkflowGraph;
  readonly outputSlots?: readonly import('../flow/source.js').DeliverySlot[];
  readonly waitAttachments?: PlanNode['initialImages'];
  readonly workTiming?: import('../kernel/timing.js').ActiveTimingState;
  readonly workId?: WorkId;
  readonly runId?: RunId;
  readonly leaseId?: LeaseId;
  readonly detailVersion: string;
  readonly attention?: CanvasAttentionKind;
}
export interface CanvasGroupSummary {
  readonly groupId: CanvasGroupId;
  readonly total: number;
  readonly completed: number;
  readonly attention?: {
    readonly kind: CanvasAttentionKind;
    readonly count: number;
    readonly firstNodeId: PlanNodeId;
  };
}
export type CanvasEndpoint =
  | { readonly kind: 'node'; readonly id: PlanNodeId }
  | { readonly kind: 'group'; readonly id: CanvasGroupId }
  | { readonly kind: 'material'; readonly id: string };
interface CanvasEdgeProjection {
  readonly from: CanvasEndpoint;
  readonly to: CanvasEndpoint;
  readonly family: 'topology' | 'reference';
  readonly count: number;
  readonly pattern: 'flowing' | 'dashed' | 'solid' | 'reference';
}
export function canvasEdgePattern(
  kind: string | undefined,
  target:
    | (Pick<PlanNode, 'status' | 'draft'> & { readonly mergeStatus?: PlanNode['mergeStatus'] })
    | undefined,
): CanvasEdgeProjection['pattern'] {
  if (!kind) return 'reference';
  if (target?.status === 'running' || target?.mergeStatus === 'resolving') return 'flowing';
  if (
    kind === 'wait_blocks' ||
    target?.draft ||
    target?.status === 'draft' ||
    target?.status === 'pending' ||
    target?.status === 'waiting'
  )
    return 'dashed';
  return 'solid';
}
// Derived waits are render-only and must never enter the editable plan edge list.
export type CanvasProjectedEdge = CanvasEdgeProjection &
  (
    | { readonly edgeId: PlanEdge['id']; readonly edgeKind: PlanEdge['kind'] }
    | { readonly edgeId?: never; readonly edgeKind?: 'wait_blocks' | 'join' }
  );
export interface CanvasJoinSummary {
  readonly progress: JoinProgress;
  readonly firstBlocker?: JoinDependencyDetail;
}
export interface CanvasReadVersion {
  readonly planId: PlanId;
  readonly planSeq: number;
  readonly displayRevision: number;
}
export interface PlanCanvasSummary {
  readonly plan: Pick<
    PlanState,
    | 'id'
    | 'status'
    | 'scope'
    | 'recoveries'
    | 'repairs'
    | 'canvasIsolation'
    | 'workTypeId'
    | 'defaultWorkspaceId'
    | 'defaultNodeId'
    | 'createdAtMs'
    | 'updatedAtMs'
  > & { readonly title: string };
  readonly nodeIndex: readonly CanvasNodeIndexEntry[];
  readonly cards: readonly (CanvasNodeIndexEntry & {
    /** Cache tag for the node's own details, independent of the work stream. */
    readonly nodeRevision?: number;
    readonly mergeStatus?: PlanNode['mergeStatus'];
    readonly failureSummary?: string;
    readonly workStatus?: WorkStatus;
    readonly stepProgress?: string;
    readonly pendingProposal: boolean;
    readonly join?: CanvasJoinSummary;
  })[];
  readonly groups: readonly CanvasGroupSummary[];
  readonly edges: readonly CanvasProjectedEdge[];
  readonly version: CanvasReadVersion;
}
export type CanvasDetailTarget =
  | { readonly kind: 'card' | 'body' | 'stages'; readonly nodeId: PlanNodeId; readonly detailVersion: string }
  | {
      readonly kind: 'history';
      readonly nodeId: PlanNodeId;
      readonly stageId: NodeId;
      readonly detailVersion: string;
    }
  | { readonly kind: 'material-body'; readonly materialId: string };
export interface CanvasDetailQuery {
  readonly scope: CanvasViewScope;
  readonly targets: readonly CanvasDetailTarget[];
  readonly version: CanvasReadVersion;
}
export type CanvasDetailValue =
  | {
      readonly kind: 'card';
      readonly agentRefs?: readonly string[];
      readonly currentStages: readonly string[];
      readonly executionMode?: string;
      readonly branchName?: string;
      readonly baseBranch?: string;
      readonly targetBranch?: string;
    }
  | {
      readonly kind: 'body';
      readonly goal?: string;
      readonly deliverySummary?: string;
      readonly mergeErrorSummary?: string;
    }
  | {
      readonly kind: 'stages';
      readonly stages: readonly {
        readonly id: NodeId;
        readonly name: string;
        readonly status: NodeState['status'];
        readonly attempt: number;
        readonly historyCount: number;
      }[];
    }
  | { readonly kind: 'history'; readonly stageId: NodeId; readonly history: readonly AttemptRecord[] }
  | { readonly kind: 'material-body'; readonly material: CanvasMaterialNode };
export type CanvasDetailResult =
  | {
      readonly kind: 'loaded';
      readonly target: CanvasDetailTarget;
      readonly value: CanvasDetailValue;
      readonly version: string;
    }
  | { readonly kind: 'failed'; readonly target: CanvasDetailTarget; readonly error: StudioError };
