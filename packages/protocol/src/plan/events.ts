import type { AssistMode } from '../config/types.js';
import type { WorkExecutionSettings } from '../config/work-types.js';
import type { ArtifactTransferRef } from '../federation/types.js';
import type { Attachment } from '../kernel/blob.js';
import type {
  AgentId,
  FederatedNodeId,
  LeaseId,
  LockBucketId,
  MaterialBatchId,
  PlanEdgeId,
  PlanId,
  PlanNodeId,
  RunId,
  WorkId,
  WorkspaceId,
} from '../kernel/brand.js';
import type { EventEnvelope } from '../kernel/envelope.js';
import type { WorkStatus } from '../work/state.js';
import type { CanvasIsolation } from '../workspace/config.js';
import type {
  IsolationLatch,
  LandPreflightReport,
  PendingFlowDraft,
  PendingMaterialBatch,
  PlanBrief,
  PlanEdge,
  PlanNode,
  PlanNodeExecutionMode,
  PlanNodeMergeStatus,
  PlanNodeProposal,
  PlanNodeStatus,
  PlannerProgress,
  PlanProposal,
  SelectionIntent,
  TimelineEntry,
} from './state.js';

export type PlanEvent =
  | {
      readonly type: 'plan.wish_tree_changed';
      readonly payload: {
        /** Complete nodes. Existing ones are replaced by ID. */
        readonly nodes: readonly PlanNode[];
        readonly edges?: readonly PlanEdge[];
        readonly removedNodeIds?: readonly PlanNodeId[];
      };
    }
  | { readonly type: 'plan.recovery_changed'; readonly payload: import('./state.js').PlanRecovery }
  | {
      readonly type: 'plan.repair_dismissed';
      readonly payload: { readonly repairId: import('./state.js').RepairId };
    }
  | { readonly type: 'plan.subgraph_redrafted'; readonly payload: import('./state.js').RedraftPreview }
  | {
      readonly type: 'plan.node_retry_requested';
      readonly payload: {
        readonly plannerPrompt?: string;
        readonly planNodeId: PlanNodeId;
        readonly attempt: import('./state.js').FailedAttempt;
      };
    }
  | { readonly type: 'plan.repair_proposed'; readonly payload: import('./state.js').RepairProposal }
  | { readonly type: 'plan.repair_confirmed'; readonly payload: import('./state.js').RepairProposal }
  | {
      readonly type: 'plan.created';
      readonly payload: {
        readonly imported?: {
          mode: 'share' | 'feedback';
          nodes: readonly PlanNode[];
          edges: readonly PlanEdge[];
        };
        readonly planId: PlanId;
        readonly scope:
          | { readonly kind: 'workspace'; readonly workspaceId: WorkspaceId }
          | { readonly kind: 'global' };
        readonly brief: PlanBrief;
        readonly rootNodeId?: PlanNodeId;
        readonly workTypeId?: string;
        readonly settings?: WorkExecutionSettings;
        readonly canvasIsolation: CanvasIsolation;
        readonly defaultNodeId?: FederatedNodeId;
        readonly defaultWorkspaceId?: WorkspaceId;
        readonly branchAssist: AssistMode;
        readonly joinAssist: AssistMode;
      };
    }
  | {
      readonly type: 'plan.branch_added';
      readonly payload: {
        readonly node: PlanNode;
        readonly edge?: PlanEdge;
        readonly edges?: readonly PlanEdge[];
        readonly by: 'human' | 'assistant';
      };
    }
  | {
      readonly type: 'plan.edge_added';
      readonly payload: {
        readonly edge: PlanEdge;
      };
    }
  | {
      readonly type: 'plan.edge_removed';
      readonly payload: {
        readonly edgeId: PlanEdgeId;
      };
    }
  | {
      readonly type: 'plan.branch_patched';
      readonly payload: {
        readonly wish?: import('./wish.js').WishDefinition;
        readonly images?: readonly Attachment[];
        readonly sourceRefs?: import('./state.js').PlanNodeSourceRefs;
        readonly referenceEdit?: { readonly id: string; readonly targets: readonly PlanNodeId[] } | null;
        readonly inputReceipt?: import('./state.js').PlanInputReceipt;
        readonly relayChange?: {
          readonly id: PlanNodeId;
          readonly edgeId: PlanEdgeId;
          readonly settings: import('../flow/source.js').RelaySettings | null;
        };
        readonly planNodeId: PlanNodeId;
        readonly title?: string;
        readonly goal?: string;
        readonly agentId?: AgentId;
        readonly flowId?: string;
        readonly flowInput?: Readonly<Record<string, import('../index.js').JsonValue>>;
        /** Resolved by the host from the effective layer. */
        readonly templateSnapshot?: import('../flow/source.js').FlowDocument;
        readonly inlineFlow?: import('../flow/source.js').FlowDocument;
        readonly executionMode?: PlanNodeExecutionMode;
        readonly includeGate?: boolean;
        readonly nodeId?: FederatedNodeId;
        readonly workspaceId?: WorkspaceId;
        readonly folded?: boolean;
        readonly blocks?: readonly PlanNodeId[];
        readonly parentNodeId?: PlanNodeId;
        readonly newParentEdgeId?: PlanEdgeId;
        readonly branchName?: string;
        readonly baseBranch?: string;
        readonly targetBranch?: string;
        readonly landingStyle?: 'merge' | 'squash' | 'ff_only';
        readonly releaseAfter?: boolean;
        readonly lockIds?: readonly string[];
      };
    }
  | {
      readonly type: 'plan.branch_confirmed';
      readonly payload: {
        readonly frozenWish?: import('./wish.js').WishFrozen;
        readonly planNodeId: PlanNodeId;
        readonly workId?: WorkId;
        readonly runId?: RunId;
        readonly dispatchKey?: string;
      };
    }
  | {
      readonly type: 'plan.branch_removed';
      readonly payload: {
        readonly planNodeId: PlanNodeId;
        readonly archived: boolean;
        readonly cancelledWorkId?: WorkId;
        readonly cancelledRunId?: RunId;
        readonly nodeId?: FederatedNodeId;
        readonly cascadeRemovedIds?: readonly PlanNodeId[];
      };
    }
  | {
      readonly type: 'plan.branch_forked';
      readonly payload: {
        readonly originalNodeId: PlanNodeId;
        readonly markSuperseded: boolean;
        readonly cancelledWorkId?: WorkId;
        readonly cancelledRunId?: RunId;
        readonly originalNodeRemoteId?: FederatedNodeId;
        readonly prunedDraftIds?: readonly PlanNodeId[];
        readonly newNode: PlanNode;
        readonly newEdge?: PlanEdge;
        readonly by: 'human' | 'assistant';
      };
    }
  | {
      readonly type: 'plan.proposal_recorded';
      readonly payload: {
        readonly planNodeId: PlanNodeId;
        readonly proposal: PlanNodeProposal;
      };
    }
  | {
      readonly type: 'plan.proposal_resolved';
      readonly payload: {
        readonly planNodeId: PlanNodeId;
        readonly action: 'accept' | 'dismiss';
      };
    }
  | {
      readonly type: 'plan.join_added';
      readonly payload: {
        readonly node: PlanNode;
        readonly edges: readonly PlanEdge[];
        readonly by: 'human' | 'assistant';
      };
    }
  | {
      readonly type: 'plan.join_patched';
      readonly payload: {
        readonly planNodeId: PlanNodeId;
        readonly dependsOn?: readonly PlanNodeId[];
        readonly newEdges?: readonly PlanEdge[];
        readonly integrateNodeId?: FederatedNodeId;
        readonly integrateWorkspaceId?: WorkspaceId;
        readonly title?: string;
      };
    }
  | {
      readonly type: 'plan.join_removed';
      readonly payload: {
        readonly planNodeId: PlanNodeId;
      };
    }
  | {
      readonly type: 'plan.join_completed';
      readonly payload: {
        readonly planNodeId: PlanNodeId;
        readonly deliverySummary: string;
        readonly artifactRefs?: readonly ArtifactTransferRef[];
      };
    }
  | {
      readonly type: 'plan.node_ready';
      readonly payload: {
        readonly planNodeId: PlanNodeId;
        readonly dispatchKey?: string;
      };
    }
  | {
      readonly type: 'plan.land_ready';
      readonly payload: {
        readonly planNodeId: PlanNodeId;
      };
    }
  | {
      readonly type: 'plan.land_preflight_requested';
      readonly payload: {
        readonly planNodeId: PlanNodeId;
        readonly targetBranch?: string;
      };
    }
  | {
      readonly type: 'plan.land_preflight_updated';
      readonly payload: {
        readonly planNodeId: PlanNodeId;
        readonly report: LandPreflightReport;
      };
    }
  | {
      readonly type: 'plan.land_approved';
      readonly payload: {
        readonly planNodeId: PlanNodeId;
        readonly style: 'merge' | 'squash' | 'ff_only';
        readonly targetBranch?: string;
        readonly releaseAfter: boolean;
      };
    }
  | {
      readonly type: 'plan.land_completed';
      readonly payload: {
        readonly planNodeId: PlanNodeId;
        readonly targetBranch: string;
        readonly sourceBranch?: string;
        readonly landedCommit?: string;
        readonly note?: string;
      };
    }
  | {
      readonly type: 'plan.land_failed';
      readonly payload: {
        readonly planNodeId: PlanNodeId;
        readonly errorCode: string;
        readonly failedLeaseId?: LeaseId;
        readonly errorMessage: string;
        readonly conflictFiles?: readonly string[];
        readonly preflight?: LandPreflightReport;
      };
    }
  | {
      readonly type: 'plan.node_synced';
      readonly payload: {
        readonly well?: import('./wish.js').WishState;
        readonly planNodeId: PlanNodeId;
        readonly workId?: WorkId;
        readonly workStatus?: WorkStatus;
        readonly workTimingActive?: boolean;
        readonly stepProgress?: string;
        readonly runId?: RunId;
        readonly turnCount?: number;
        readonly nodeStatus?: PlanNodeStatus;
        readonly leaseId?: LeaseId;
        readonly failedLeaseId?: LeaseId;
        readonly sourceLeaseIds?: readonly LeaseId[];
        readonly mergedLeaseIds?: readonly LeaseId[];
        readonly branchName?: string;
        readonly baseBranch?: string;
        readonly targetBranch?: string;
        readonly effectiveCwd?: string;
        readonly errorMessage?: string | null;
        readonly landedCommit?: string;
        readonly preflight?: LandPreflightReport;
        readonly latestCompletedReply?: import('./state.js').CompletedReplyRef | null;
        readonly deliverySummary?: string | null;
        readonly artifactRefs?: readonly ArtifactTransferRef[];
        readonly mergeStatus?: PlanNodeMergeStatus;
        readonly mergedAtMs?: number;
        readonly mergeConflictFiles?: readonly string[];
        readonly mergeResolveRunId?: RunId | null;
        readonly mergeErrorSummary?: string | null;
        readonly acquiredBuckets?: readonly LockBucketId[];
        readonly releasedBuckets?: readonly LockBucketId[];
        readonly waitingOwnerKey?: string | null;
        readonly waitingBucket?: LockBucketId | null;
        readonly queuePosition?: number | null;
        readonly holderSummary?: string | null;
        readonly released?: boolean;
        readonly pendingRelease?: boolean;
        readonly activeUserPaths?: readonly PlanNodeId[];
        readonly lockGeneration?: number;
        readonly revokedByForceRelease?: boolean;
        readonly lockWaitBucket?: LockBucketId | null;
        readonly lockWaitOwnerKey?: string | null;
        readonly lockQueuePosition?: number | null;
        readonly lockHolderSummary?: string | null;
        readonly plannerProgress?: PlannerProgress;
        readonly resolvedSelectionIntent?: SelectionIntent;
        readonly pendingClarificationId?: string | null;
        readonly consumedClarificationId?: string;
      };
    }
  | {
      readonly type: 'plan.planner_progress_changed';
      readonly payload: {
        readonly anchorNodeId?: PlanNodeId;
        readonly roundId?: string;
        readonly progress: PlannerProgress;
      };
    }
  | {
      readonly type: 'plan.wait_fed';
      readonly payload: {
        readonly planNodeId: PlanNodeId;
        readonly waitId: string;
        readonly note: string;
        readonly attachments?: readonly Attachment[];
      };
    }
  | {
      readonly type: 'plan.wake_fired';
      readonly payload: {
        readonly waitId: string;
        readonly late: boolean;
      };
    }
  | {
      readonly type: 'plan.isolation_set';
      readonly payload: {
        readonly from: CanvasIsolation;
        readonly to: CanvasIsolation;
        readonly latch: IsolationLatch;
        readonly by: 'human' | 'assistant';
      };
    }
  | {
      readonly type: 'plan.assist_set';
      readonly payload: {
        readonly branchAssist?: AssistMode;
        readonly joinAssist?: AssistMode;
        readonly topologyEditAssist?: AssistMode;
      };
    }
  | {
      readonly type: 'plan.settings_set';
      readonly payload: {
        readonly workTypeId?: string;
        readonly settings: WorkExecutionSettings;
        readonly changedKeys: readonly string[];
        readonly by: 'human' | 'assistant';
      };
    }
  | {
      readonly type: 'plan.timeline_appended';
      readonly payload: {
        readonly entry: TimelineEntry;
      };
    }
  | {
      readonly type: 'plan.proposal_proposed';
      readonly payload: {
        readonly proposal: PlanProposal;
      };
    }
  | {
      readonly type: 'plan.flow_draft_proposed';
      readonly payload: {
        readonly draft: PendingFlowDraft;
      };
    }
  | {
      readonly type: 'plan.flow_draft_resolved';
      readonly payload: {
        readonly draftId: string;
        readonly action: 'accept' | 'dismiss';
      };
    }
  | {
      readonly type: 'plan.material_draft_proposed';
      readonly payload: {
        readonly batch: PendingMaterialBatch;
      };
    }
  | {
      readonly type: 'plan.material_draft_resolved';
      readonly payload: {
        readonly batchId: MaterialBatchId;
        readonly scopeRunId: RunId;
        readonly result:
          | {
              readonly kind: 'confirmed';
              readonly materialIds: readonly string[];
            }
          | {
              readonly kind: 'dismissed';
            };
      };
    }
  | {
      readonly type: 'plan.handoff_claimed';
      readonly payload: {
        readonly runId: RunId;
        readonly draftWorkId?: WorkId;
        readonly planNodeId: PlanNodeId;
        readonly edgeId?: PlanEdgeId;
        readonly title: string;
        readonly nodeId?: FederatedNodeId;
        readonly workspaceId?: WorkspaceId;
      };
    }
  | {
      readonly type: 'plan.paused';
      readonly payload: { readonly reason?: string };
    }
  | {
      readonly type: 'plan.resumed';
      readonly payload: Record<string, never>;
    }
  | {
      readonly type: 'plan.closed';
      readonly payload: { readonly status: 'done' | 'cancelled'; readonly reason?: string };
    }
  | {
      readonly type: 'plan.meta_updated';
      readonly payload: {
        readonly title?: string;
        readonly pinned?: boolean;
        readonly pinnedAtMs?: number | null;
        readonly tags?: readonly string[];
      };
    }
  | {
      readonly type: 'plan.assistant_abort_requested';
      readonly payload: {
        readonly anchorNodeId?: PlanNodeId;
        readonly requestSeq: number;
        readonly reason?: string;
      };
    }
  | {
      readonly type: 'plan.assistant_aborted';
      readonly payload: {
        readonly anchorNodeId?: PlanNodeId;
        readonly requestSeq: number;
        readonly reason?: string;
      };
    }
  | {
      readonly type: 'plan.assistant_completed';
      readonly payload: {
        readonly anchorNodeId?: PlanNodeId;
        readonly requestSeq?: number;
      };
    }
  | {
      readonly type: 'plan.assistant_reset';
      readonly payload: {
        readonly anchorNodeId?: PlanNodeId;
      };
    };

export type PlanEventEnvelope = EventEnvelope<PlanEvent['type'], PlanEvent['payload']>;
