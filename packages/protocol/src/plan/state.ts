import type { AssistMode } from '../config/types.js';
import type { WorkExecutionSettings } from '../config/work-types.js';
import type { ArtifactTransferRef } from '../federation/types.js';
import type { PlanSource } from '../flow/source.js';
import type { Attachment } from '../kernel/blob.js';
import {
  type AgentId,
  asRunId,
  type FederatedNodeId,
  type LeaseId,
  type LockBucketId,
  type MaterialBatchId,
  type MaterialDraftId,
  type PlanEdgeId,
  type PlanId,
  type PlanNodeId,
  type RunId,
  type WorkId,
  type WorkspaceId,
} from '../kernel/brand.js';
import type { JsonValue } from '../kernel/json.js';
import type { ActiveTimingState } from '../kernel/timing.js';
import type { AggregatedTokenUsage } from '../run/state.js';
import type { WorkStatus } from '../work/state.js';
import type { CanvasIsolation } from '../workspace/config.js';

export type PlanStatus = 'active' | 'paused' | 'done' | 'cancelled';

export interface PlanBrief {
  readonly title: string;
  readonly goal: string;
  readonly constraints?: string;
  readonly revision: number;
}

export interface WaitArm {
  readonly waitId: string;
  readonly label: string;
  readonly reason: string;
  readonly wakeAtMs?: number;
  readonly status: 'armed' | 'fired' | 'fed' | 'cancelled';
  readonly fedNote?: string;
  readonly attachments?: readonly Attachment[];
}

export type PlanNodeStatus =
  | 'draft'
  | 'pending'
  | 'waiting'
  | 'running'
  | 'awaiting_approval'
  | 'completed'
  | 'failed'
  | 'cancelled'
  | 'archived'
  | 'superseded';

export function canEditPlanIncomingEdges(node: Pick<PlanNode, 'kind' | 'status'>): boolean {
  return (
    node.kind !== 'root' &&
    (node.status === 'draft' ||
      node.status === 'pending' ||
      node.status === 'failed' ||
      node.status === 'cancelled')
  );
}

export type PlanNodeProposal =
  | { readonly kind: 'remove'; readonly reason?: string; readonly proposedAtMs: number }
  | {
      readonly kind: 'patch';
      readonly referenceBatch?: string;
      readonly batchTargets?: readonly PlanNodeId[];
      readonly expectedRefs?: PlanNodeSourceRefs;
      readonly sourceRefs?: PlanNodeSourceRefs;
      readonly title?: string;
      readonly goal?: string;
      readonly agentId?: AgentId;
      readonly includeGate?: boolean;
      readonly reason?: string;
      readonly proposedAtMs: number;
    }
  | {
      readonly kind: 'fork_alternative';
      readonly title: string;
      readonly goal?: string;
      readonly cancelOriginal?: boolean;
      readonly reason?: string;
      readonly proposedAtMs: number;
    };

export type PlanNodeMergeStatus =
  'idle' | 'queued' | 'merging' | 'conflict' | 'resolving' | 'resolved' | 'merged';

export type PlanNodeKind =
  | 'root'
  | 'work'
  | 'run'
  | 'planner'
  | 'branch_fork'
  | 'branch_merge'
  | 'lock_acquire'
  | 'lock_release'
  | 'wait'
  | 'join'
  | 'land';

export interface PlanInputFile extends Attachment {
  readonly name: string;
  readonly source: PlanNodeId;
  readonly materialId?: string;
  readonly snapshotHash?: string;
  readonly round?: number;
}
export interface InputTurn {
  readonly source: PlanNodeId;
  readonly title: string;
  readonly round: number;
  readonly turnId?: import('../kernel/brand.js').TurnId;
  readonly message?: string;
  readonly reply?: string;
  readonly slots?: readonly string[];
}
export interface ReviewSources {
  readonly requirement?: string;
  readonly proposal?: string;
  readonly delivery?: string;
}
export interface PlanInputReceipt {
  readonly reviewSources?: ReviewSources;
  readonly turns?: readonly InputTurn[];
  readonly execution?: number;
  readonly files: readonly PlanInputFile[];
  readonly sources: readonly PlanNodeId[];
  readonly review: boolean;
}
export interface PlanNodeSourceRefs {
  readonly reviewSources?: ReviewSources;
  readonly explicit?: boolean;
  readonly slots?: Readonly<Record<string, readonly string[]>>;
  /** Captured by the host. A caller cannot supply arbitrary object references. */
  readonly pins?: readonly PlanInputFile[];
  readonly rounds?: Readonly<Record<string, number>>;
  readonly review?: boolean;
  readonly nodeIds: readonly PlanNodeId[];
  readonly materialIds: readonly string[];
}

export type PlanNodeExecutionMode = 'inherit' | 'target_direct';

export interface LandPreflightReport {
  readonly checkedAtMs: number;
  readonly sourceBranch?: string;
  readonly targetBranch: string;
  readonly ready: boolean;
  readonly alreadyLanded?: boolean;
  readonly ahead: number;
  readonly behind: number;
  readonly targetDirty: boolean;
  readonly targetDirtyFiles?: readonly string[];
  readonly targetMergeInProgress?: boolean;
  readonly conflictFiles?: readonly string[];
  readonly blockerCode?: string;
  readonly blockerMessage?: string;
  readonly hint?: string;
}

export interface CompletedReplyRef {
  readonly turnId: import('../kernel/brand.js').TurnId;
  readonly preview: string;
}

interface PlanNodeBase {
  readonly wishPreview?: {
    name: string;
    captain: string;
    resources: number;
    progress: number;
    limit: number;
    minutes: number;
    elapsedMs: number;
    since: number | null;
    deliveries: number;
    phase?: import('./wish.js').WishPhase;
    latest: string;
  };
  /** What a canvas card shows of a wish node. Prompts and transcripts stay out of the index. */
  readonly wishCard?: {
    readonly role: import('./wish-tree.js').WishTreeNode['role'];
    readonly state: string;
    readonly line: string;
    readonly needsUser?: boolean;
    readonly faded?: boolean;
    readonly remaining?: {
      readonly ms: number;
      readonly totalMs: number;
      readonly since: number | null;
      readonly turns: number;
      readonly totalTurns: number;
    };
  };
  /** Ownership and progress inside a wish tree. Such nodes are only linked by the platform. */
  readonly wishTree?: import('./wish-tree.js').WishTreeNode;
  /** Wishes created before trees existed. Kept for viewing only. */
  readonly wish?: import('./wish.js').WishDefinition;
  readonly frozenWish?: import('./wish.js').WishFrozen;
  readonly well?: import('./wish.js').WishState;
  readonly publishOutput?: boolean;
  readonly outputSlots?: readonly import('../flow/source.js').DeliverySlot[];
  readonly publishedStep?: string;
  readonly repeatOf?: PlanNodeId;
  readonly inputHistory?: readonly PlanInputReceipt[];
  readonly inputReceipt?: PlanInputReceipt;
  readonly referenceUndo?: {
    readonly id: string;
    readonly targets: readonly PlanNodeId[];
    readonly before: PlanNodeSourceRefs;
  };
  readonly latestCompletedReply?: CompletedReplyRef;
  readonly relay?: {
    readonly source: PlanNodeId;
    readonly settings: import('../flow/source.js').RelaySettings;
  };
  readonly relayOwner?: PlanNodeId;
  readonly plannerDraftOrigin?: { readonly anchorNodeId: PlanNodeId; readonly requestSeq: number };
  readonly id: PlanNodeId;
  readonly redrafted?: boolean;
  readonly failedLeaseId?: LeaseId;
  readonly failedAttempts?: readonly FailedAttempt[];
  readonly repairOf?: PlanNodeId;
  readonly repairId?: RepairId;
  readonly failedAtMs?: number;
  readonly kind: PlanNodeKind;
  readonly title: string;
  readonly goal?: string;
  readonly draft: boolean;
  readonly status: PlanNodeStatus;
  readonly nodeId?: FederatedNodeId;
  readonly workspaceId?: WorkspaceId;
  readonly agentId?: AgentId;
  readonly includeGate?: boolean;
  readonly deliverySummary?: string;
  readonly previousDeliveries?: readonly {
    readonly round: number;
    readonly turnId?: import('../kernel/brand.js').TurnId;
    readonly files: readonly ArtifactTransferRef[];
  }[];
  readonly artifactRefs?: readonly ArtifactTransferRef[];
  readonly mergeStatus?: PlanNodeMergeStatus;
  readonly mergedAtMs?: number;
  readonly mergeConflictFiles?: readonly string[];
  readonly mergeResolveRunId?: RunId;
  readonly mergeErrorSummary?: string;
  readonly supersededBy?: PlanNodeId;
  readonly forkedFrom?: PlanNodeId;
  readonly pendingProposal?: PlanNodeProposal;
  readonly sourceRefs?: PlanNodeSourceRefs;
  readonly initialImages?: readonly Attachment[];
  readonly requiredLocks?: readonly string[];
  readonly lockWaitBucket?: LockBucketId;
  readonly lockWaitOwnerKey?: string;
  readonly lockQueuePosition?: number;
  readonly lockHolderSummary?: string;
  readonly dispatchKey?: string;
}

export type SelectionIntent = 'reference' | 'join';

export interface SelectionDecision {
  readonly questionId: string;
  readonly intent: SelectionIntent;
}

export type PlannerProgress =
  | { readonly kind: 'planning' }
  | { readonly kind: 'correcting'; readonly attempt: 1 | 2 }
  | {
      readonly kind: 'clarifying';
      readonly question: AssistantDecisionQuestion;
    }
  | { readonly kind: 'succeeded' }
  | { readonly kind: 'failed'; readonly message: string };

export type JoinBlockReason = 'conflict' | 'failed' | 'cancelled' | 'merging' | 'waiting';

export type JoinProgress =
  | { readonly kind: 'empty' }
  | { readonly kind: 'invalid'; readonly message: string }
  | {
      readonly kind: 'blocked';
      readonly completed: number;
      readonly total: number;
      readonly reason: JoinBlockReason;
    }
  | {
      readonly kind: 'ready' | 'completed';
      readonly completed: number;
      readonly total: number;
    };

export interface JoinDependencyDetail {
  readonly id: PlanNodeId;
  readonly title: string;
  readonly kind: PlanNodeKind | 'missing';
  readonly status: PlanNodeStatus | 'missing';
  readonly mergeStatus?: PlanNodeMergeStatus;
  readonly ready: boolean;
  readonly blockReason?: JoinBlockReason;
  readonly invalidReason?: string;
  readonly statusLabel: string;
}

export interface PendingFlowDraft {
  readonly draftId: string;
  readonly flowId: string;
  readonly layer: 'workspace' | 'global';
  readonly flowJson: JsonValue;
  readonly proposedAtMs: number;
}

export type AssistantIntent = 'material' | 'task';

export interface MaterialDraft {
  readonly draftId: MaterialDraftId;
  readonly title: string;
  readonly text: string;
}

export interface PendingMaterialBatch {
  readonly batchId: MaterialBatchId;
  readonly scopeRunId: RunId;
  readonly anchorNodeId?: PlanNodeId;
  readonly sourceRefs: PlanNodeSourceRefs;
  readonly drafts: readonly MaterialDraft[];
  readonly createdAtMs: number;
}

export type PlanNode =
  | (PlanNodeBase & { readonly kind: 'root' })
  | (PlanNodeBase & {
      readonly kind: 'work';
      readonly workId?: WorkId;
      readonly flowId?: string;
      readonly flowInput?: Readonly<Record<string, import('../index.js').JsonValue>>;
      /** Resolved by the host from the effective layer. */
      readonly templateSnapshot?: import('../flow/source.js').FlowDocument;
      readonly inlineFlow?: import('../flow/source.js').FlowDocument;
      readonly executionMode?: PlanNodeExecutionMode;
      readonly folded: boolean;
      readonly workStatus?: WorkStatus;
      readonly workTimingActive?: boolean;
      readonly stepProgress?: string;
    })
  | (PlanNodeBase & {
      readonly kind: 'run';
      readonly runId?: RunId;
      readonly leaseId?: LeaseId;
      readonly turnCount?: number;
    })
  | (PlanNodeBase & {
      readonly kind: 'planner';
      readonly subPlan?: PlanProposal;
      readonly previewSubPlan?: boolean;
      readonly flowId?: string;
      readonly plannerProgress?: PlannerProgress;
      readonly plannerRoundId?: string;
      readonly resolvedSelectionIntent?: SelectionIntent;
      readonly pendingClarificationId?: string;
      readonly consumedClarificationIds?: readonly string[];
    })
  | (PlanNodeBase & {
      readonly kind: 'branch_fork';
      readonly leaseId?: LeaseId;
      readonly branchName?: string;
      readonly baseBranch?: string;
      readonly targetBranch?: string;
      readonly effectiveCwd?: string;
      readonly errorMessage?: string;
    })
  | (PlanNodeBase & {
      readonly kind: 'branch_merge';
      readonly parentOnly?: boolean;
      readonly targetBranch?: string;
      readonly sourceLeaseIds?: readonly LeaseId[];
      readonly mergedLeaseIds?: readonly LeaseId[];
      readonly landingStyle?: 'merge' | 'squash' | 'ff_only';
      readonly releaseAfter?: boolean;
      /** Historical snapshots only. */ readonly requiresApproval?: boolean;
      readonly preflight?: LandPreflightReport;
      readonly landedCommit?: string;
      readonly landedAtMs?: number;
      readonly mergeErrorMessage?: string;
    })
  | (PlanNodeBase & {
      readonly kind: 'lock_acquire';
      readonly lockIds: readonly string[];
      readonly acquiredBuckets?: readonly LockBucketId[];
      readonly waitingOwnerKey?: string;
      readonly waitingBucket?: LockBucketId;
      readonly queuePosition?: number;
      readonly holderSummary?: string;
      readonly released?: boolean;
      readonly pendingRelease?: boolean;
      readonly activeUserPaths?: readonly PlanNodeId[];
      readonly lockGeneration?: number;
      readonly revokedByForceRelease?: boolean;
      readonly errorMessage?: string;
    })
  | (PlanNodeBase & {
      readonly kind: 'lock_release';
      readonly lockIds?: readonly string[];
      readonly releasedBuckets?: readonly LockBucketId[];
      readonly errorMessage?: string;
    })
  | (PlanNodeBase & {
      readonly kind: 'wait';
      readonly waitArm: WaitArm;
      readonly blocks: readonly PlanNodeId[];
    })
  | (PlanNodeBase & {
      readonly kind: 'join';
      readonly dependsOn: readonly PlanNodeId[];
      readonly integrateNodeId?: FederatedNodeId;
      readonly integrateWorkspaceId?: WorkspaceId;
      readonly integrateWorkId?: WorkId;
    })
  | (PlanNodeBase & {
      readonly kind: 'land';
      readonly targetBranch?: string;
      readonly landingStyle?: 'merge' | 'squash' | 'ff_only';
      readonly releaseAfter?: boolean;
      readonly preflight?: LandPreflightReport;
      readonly landedCommit?: string;
      readonly landedAtMs?: number;
    });

export interface PlanEdge {
  readonly id: PlanEdgeId;
  readonly from: PlanNodeId;
  readonly to: PlanNodeId;
  readonly kind: 'branch' | 'wait' | 'join' | 'land' | 'input' | 'sys' | 'repair';
  readonly draft: boolean;
}

export interface AssistantSourceMaterialItem {
  readonly id: string;
  readonly title: string;
  readonly kind: string;
  readonly text: string;
}

export type TimelineEntry =
  | {
      readonly kind: 'note';
      readonly validationError?: string;
      readonly validationIssues?: readonly ProposalValidationIssue[];
      readonly rawResponse?: string;
      readonly at: number;
      readonly text: string;
      readonly by: 'human' | 'assistant';
      readonly planningContext?: Extract<
        import('./commands.js').PlanCommand,
        { type: 'assistant.chat' }
      >['planningContext'];
      readonly anchorNodeId?: PlanNodeId;
      readonly images?: readonly Attachment[];
      readonly questions?: readonly AssistantDecisionQuestion[];
      readonly selectionDecision?: SelectionDecision;
      readonly sourceRefs?: PlanNodeSourceRefs;
      readonly sourceMaterials?: readonly AssistantSourceMaterialItem[];
      readonly draftFlowOnly?: true;
      readonly intent?: AssistantIntent;
      readonly entry?: 'conversation' | 'selection';
      readonly decisionOptions?: readonly AssistantDecisionOption[];
      readonly decisionQuestions?: readonly AssistantDecisionQuestion[];
    }
  | {
      readonly kind: 'work_linked';
      readonly at: number;
      readonly workId: WorkId;
      readonly role: 'spawned' | 'handoff' | 'adopted';
    }
  | { readonly kind: 'wake'; readonly at: number; readonly waitId: string; readonly late?: boolean }
  | {
      readonly kind: 'decision';
      readonly at: number;
      readonly summary: string;
      readonly actions: readonly string[];
    }
  | {
      readonly kind: 'handoff_claimed';
      readonly at: number;
      readonly fromRunId: RunId;
      readonly draftWorkId?: WorkId;
    }
  | {
      readonly kind: 'isolation_changed';
      readonly at: number;
      readonly from: CanvasIsolation;
      readonly to: CanvasIsolation;
      readonly latch: IsolationLatch;
      readonly by: 'human' | 'assistant';
      readonly activeNodeIds: readonly PlanNodeId[];
    }
  | {
      readonly kind: 'settings_changed';
      readonly at: number;
      readonly workTypeId?: string;
      readonly changedKeys: readonly string[];
      readonly by: 'human' | 'assistant';
    };

export interface HandoffRef {
  readonly runId: RunId;
  readonly draftWorkId?: WorkId;
  readonly note?: string;
  readonly claimedAtMs: number;
}

export type IsolationLatch = 'green' | 'yellow' | 'red';

export interface AssistantDecisionOption {
  readonly label: string;
  readonly description?: string;
  readonly value?: string;
  readonly recommended?: boolean;
}

export interface AssistantDecisionQuestion {
  readonly id: string;
  readonly title: string;
  readonly detail?: string;
  readonly options: readonly AssistantDecisionOption[];
}

export type AssistantStep =
  | { readonly kind: 'reply'; readonly markdown: string }
  | {
      readonly kind: 'draft_agent';
      readonly layer: 'workspace' | 'global';
      readonly agentMarkdown: string;
      readonly id: AgentId;
    }
  | {
      readonly kind: 'draft_lite_flow';
      readonly layer: 'workspace' | 'global';
      readonly flowJson: JsonValue;
      readonly id: string;
    }
  | {
      readonly kind: 'draft_materials';
      readonly items: readonly {
        readonly title: string;
        readonly text: string;
      }[];
    }
  | {
      readonly kind: 'draft_assets_ref';
      readonly agentId: AgentId;
      readonly assets: {
        readonly rules?: readonly string[];
        readonly skills?: readonly string[];
        readonly mcp?: readonly string[];
      };
    }
  | { readonly kind: 'propose_config_write'; readonly paths: readonly string[] }
  | {
      readonly kind: 'spawn_work';
      readonly source: PlanSource;
      readonly title: string;
      readonly goal: string;
      readonly workspaceId: WorkspaceId;
      readonly nodeId?: FederatedNodeId;
      readonly agentId?: AgentId;
    }
  | { readonly kind: 'start_work'; readonly workId: WorkId }
  | { readonly kind: 'adopt_draft'; readonly workId: WorkId; readonly edits?: { readonly goal?: string } }
  | {
      readonly kind: 'arm_wait';
      readonly tempId?: string;
      readonly wait: WaitArm;
      readonly parentNodeId?: PlanNodeId;
    }
  | {
      readonly kind: 'propose_branch';
      readonly wish?: import('./wish.js').WishDefinition;
      readonly takeInputs?: boolean;
      readonly publishOutput?: boolean;
      readonly sourceRefs?: PlanNodeSourceRefs;
      readonly relayChain?: readonly import('../flow/source.js').RelaySettings[];
      readonly relayPrompt?: string;
      readonly flowRelay?: import('../flow/source.js').RelaySettings;
      readonly subPlan?: PlanProposal;
      readonly tempId?: string;
      readonly title: string;
      readonly goal: string;
      readonly nodeKind?: 'work' | 'run';
      readonly parentNodeId?: PlanNodeId;
      readonly agentId?: AgentId;
      readonly flowId?: string;
      readonly flowInput?: Readonly<Record<string, import('../index.js').JsonValue>>;
      /** Resolved by the host from the effective layer. */
      readonly templateSnapshot?: import('../flow/source.js').FlowDocument;
      readonly inlineFlow?: import('../flow/source.js').FlowDocument;
      readonly includeGate?: boolean;
      readonly nodeId?: FederatedNodeId;
      readonly workspaceId?: WorkspaceId;
    }
  | {
      readonly kind: 'propose_branch_fork';
      readonly tempId?: string;
      readonly title?: string;
      readonly branchName?: string;
      readonly parentNodeId?: PlanNodeId;
      readonly workspaceId?: WorkspaceId;
    }
  | {
      readonly kind: 'propose_branch_merge';
      readonly tempId?: string;
      readonly title?: string;
      readonly dependsOn: readonly PlanNodeId[];
      readonly targetBranch?: string;
      readonly landingStyle?: 'merge' | 'squash' | 'ff_only';
      readonly releaseAfter?: boolean;
    }
  | {
      readonly kind: 'propose_lock_acquire';
      readonly tempId?: string;
      readonly title: string;
      readonly lockIds: readonly string[];
      readonly parentNodeId?: PlanNodeId;
    }
  | {
      readonly kind: 'propose_lock_release';
      readonly tempId?: string;
      readonly title: string;
      readonly lockIds?: readonly string[];
      readonly parentNodeId?: PlanNodeId;
      readonly dependsOn?: readonly PlanNodeId[];
    }
  | {
      readonly kind: 'propose_join';
      readonly relayChain?: readonly import('../flow/source.js').RelaySettings[];
      readonly tempId?: string;
      readonly title: string;
      readonly dependsOn: readonly PlanNodeId[];
      readonly integrateNodeId?: FederatedNodeId;
    }
  | {
      readonly kind: 'propose_patch_node';
      readonly sourceRefs?: PlanNodeSourceRefs;
      readonly planNodeId: PlanNodeId;
      readonly title?: string;
      readonly goal?: string;
      readonly agentId?: AgentId;
      readonly includeGate?: boolean;
      readonly reason?: string;
    }
  | {
      readonly kind: 'propose_remove_node';
      readonly planNodeId: PlanNodeId;
      readonly reason?: string;
    }
  | {
      readonly kind: 'propose_fork_alternative';
      readonly planNodeId: PlanNodeId;
      readonly title: string;
      readonly goal?: string;
      readonly cancelOriginal?: boolean;
      readonly reason?: string;
    }
  | {
      readonly kind: 'suggest_land';
      readonly leaseId?: LeaseId;
      readonly planNodeId?: PlanNodeId;
      readonly reason?: string;
    }
  | {
      readonly kind: 'request_human';
      readonly prompt: string;
      readonly options?: readonly AssistantDecisionOption[];
      readonly questions?: readonly AssistantDecisionQuestion[];
    }
  | { readonly kind: 'close_plan'; readonly reason: string };

export type ProposalValidationCode =
  | 'DEPENDENCY_OUT_OF_SCOPE'
  | 'DEPENDENCY_INVALID'
  | 'DEPENDENCY_CYCLE'
  | 'TEMP_ID_INVALID'
  | 'SOURCE_RECREATED'
  | 'JOIN_INCOMPLETE'
  | 'INTENT_UNRESOLVED'
  | 'DECISION_STALE';

export interface ProposalValidationIssue {
  readonly stepIndex?: number;
  readonly field?: string;
  readonly code?: ProposalValidationCode;
  readonly reason: string;
}

export interface PlanProposal {
  readonly relayOutcome?: { readonly kind: 'no_followup'; readonly reason: string };
  readonly draftOnly?: boolean;
  readonly validationError?: string;
  readonly validationIssues?: readonly ProposalValidationIssue[];
  readonly rawResponse?: string;
  readonly firstFailureRawResponse?: string;
  readonly firstFailureError?: string;
  readonly retryCount?: number;
  readonly summary: string;
  readonly steps: readonly AssistantStep[];
}

export type AssistantRequestState =
  | {
      readonly status: 'running' | 'stopping';
      readonly requestSeq: number;
      readonly previousAnchorStatus?: PlanNodeStatus;
      readonly previousDeliverySummary?: string;
    }
  | {
      readonly status: 'aborted';
      readonly requestSeq: number;
    };

export type AttemptId = string & { readonly __attempt: unique symbol };
export type RepairId = string & { readonly __repair: unique symbol };
export interface FailedAttempt {
  readonly attemptId: AttemptId;
  readonly failedAtMs: number;
  readonly message: string;
  readonly dispatchKey?: string;
  readonly workId?: WorkId;
  readonly artifactRefs?: readonly ArtifactTransferRef[];
  readonly deliverySummary?: string;
  readonly runId?: RunId;
  readonly leaseId?: LeaseId;
  readonly conflictFiles?: readonly string[];
}
export type RecoveryId = string & { readonly __recovery: unique symbol };
export interface PlanRecovery {
  readonly chainNodeIds?: readonly PlanNodeId[];
  readonly confirmedRepairId?: RepairId;
  readonly id: RecoveryId;
  readonly target: { readonly kind: 'join' | 'node'; readonly nodeId: PlanNodeId };
  readonly failures: readonly { readonly nodeId: PlanNodeId; readonly attemptId: AttemptId }[];
  readonly successfulNodeIds: readonly PlanNodeId[];
  readonly attemptsUsed: number;
  readonly waitingNodeIds?: readonly PlanNodeId[];
  readonly policy: import('../config/work-types.js').RecoveryPolicy;
  readonly phase:
    | { readonly status: 'waiting_upstreams' | 'planning' | 'cancelled' | 'superseded' | 'succeeded' }
    | {
        readonly status: 'awaiting_confirmation' | 'waiting_lock' | 'running';
        readonly repairId: RepairId;
        readonly nodeIds: readonly PlanNodeId[];
      }
    | {
        readonly status: 'paused';
        readonly reason:
          | 'limit_reached'
          | 'planning_failed'
          | 'source_unavailable'
          | 'dismissed'
          | 'interrupted'
          | 'approval_required';
        readonly message?: string;
      };
}
export interface RepairProposal {
  readonly sourceByDraft?: Readonly<Record<PlanNodeId, PlanNodeId>>;
  readonly recoveryId?: RecoveryId;
  readonly failures?: PlanRecovery['failures'];
  readonly successfulNodeIds?: readonly PlanNodeId[];
  readonly id: RepairId;
  readonly failedNodeId: PlanNodeId;
  readonly failedAttemptId: AttemptId;
  readonly draftNodeIds: readonly PlanNodeId[];
  readonly reconnect: readonly {
    readonly originalEdgeId: PlanEdgeId;
    readonly downstreamNodeId: PlanNodeId;
    readonly repairTailNodeId: PlanNodeId;
  }[];
}
export interface CompletedNodeDeletePreview {
  readonly planId: PlanId;
  readonly planNodeId: PlanNodeId;
  readonly expectedSeq: number;
  readonly downstreamCount: number;
  readonly status: 'allowed' | 'active' | 'shared' | 'ineligible';
  readonly message: string;
}

export interface RedraftPreview {
  readonly planId: PlanId;
  readonly planNodeId: PlanNodeId;
  readonly seenSeq: number;
  readonly nodeIds: readonly PlanNodeId[];
  readonly edgeIds: readonly PlanEdgeId[];
  readonly junctionNodeIds: readonly PlanNodeId[];
  readonly requiresConfirmation: boolean;
}
export interface PlanState {
  readonly importedMode?: 'share' | 'feedback';
  readonly repairedAttempts?: Readonly<Record<PlanNodeId, AttemptId>>;
  readonly recoveries?: readonly PlanRecovery[];
  readonly repairs?: readonly RepairProposal[];
  readonly id: PlanId;
  readonly scope:
    | { readonly kind: 'workspace'; readonly workspaceId: WorkspaceId }
    | { readonly kind: 'global' };
  readonly brief: PlanBrief;
  readonly status: PlanStatus;
  readonly nodes: readonly PlanNode[];
  readonly edges: readonly PlanEdge[];
  readonly workTypeId: string;
  readonly settings: WorkExecutionSettings;
  readonly canvasIsolation: CanvasIsolation;
  readonly defaultNodeId?: FederatedNodeId;
  readonly defaultWorkspaceId?: WorkspaceId;
  readonly relayRounds?: number;
  readonly branchAssist: AssistMode;
  readonly joinAssist: AssistMode;
  readonly timeline: readonly TimelineEntry[];
  readonly workIds: readonly WorkId[];
  readonly waits: readonly WaitArm[];
  readonly pendingHandoffs: readonly HandoffRef[];
  readonly pendingFlowDrafts?: readonly PendingFlowDraft[];
  readonly plannerProgressByAnchor?: Readonly<Record<string, PlannerProgress>>;
  readonly pendingMaterialDrafts?: readonly PendingMaterialBatch[];
  readonly assistantRequests?: Readonly<Record<RunId, AssistantRequestState>>;
  readonly pinned?: boolean;
  readonly pinnedAtMs?: number;
  readonly tags?: readonly string[];
  readonly lastSeq: number;
  readonly createdAtMs: number;
  readonly updatedAtMs: number;
  readonly timing?: ActiveTimingState;
}

export type PlanAttentionNode =
  | {
      readonly kind: 'failed';
      readonly nodeId: PlanNodeId;
      readonly title: string;
      readonly reason: string;
      readonly workId?: WorkId;
      readonly runId?: RunId;
    }
  | {
      readonly kind: 'merge-blocked';
      readonly nodeId: PlanNodeId;
      readonly title: string;
      readonly reason: string;
      readonly leaseId?: LeaseId;
    };

export interface PlanCompletion {
  readonly completedWorks: number;
  readonly locks: readonly string[];
  readonly issues: readonly {
    readonly reason: string;
    readonly nodeId?: PlanNodeId;
    readonly attention: boolean;
    readonly branch?: boolean;
    readonly leaseId?: LeaseId;
    /** Older servers treated every issue as blocking. */
    readonly blocksCompletion?: boolean;
  }[];
}

export function planCompletionBlocker(report: PlanCompletion) {
  return report.issues.find((issue) => issue.blocksCompletion !== false);
}

export interface PlanSummary {
  readonly completion?: PlanCompletion;
  readonly importedMode?: 'share' | 'feedback';
  readonly attentionNodes?: readonly PlanAttentionNode[];
  /** Wish sessions stay hidden, so the plan reports what they are doing. */
  readonly activeWishes?: readonly {
    readonly nodeId: PlanNodeId;
    readonly title: string;
    readonly state: string;
  }[];
  readonly id: PlanId;
  readonly title: string;
  readonly status: PlanStatus;
  readonly workspaceId?: WorkspaceId;
  readonly workTypeId?: string;
  readonly canvasIsolation: CanvasIsolation;
  readonly nodeCount: number;
  readonly draftCount: number;
  readonly pendingAttentionCount?: number;
  readonly pinned?: boolean;
  readonly pinnedAtMs?: number;
  readonly tags?: readonly string[];
  readonly lastSeq: number;
  readonly updatedAtMs: number;
  readonly activeDurationMs?: number;
  readonly timing?: ActiveTimingState;
  readonly usage?: AggregatedTokenUsage;
}

/**
 * Derive the isolated assistant RunId for a specific node inside a Plan.
 * - Root node (or omitted anchorNodeId) maps to `assistant_<planId>`.
 * - Any non-root node maps to `assistant_<planId>_<nodeId>`, ensuring each node keeps
 *   its own continuous session while remaining strictly isolated from sibling nodes.
 */
export function makeAssistantNodeRunId(
  planId: PlanId,
  anchorNodeId?: PlanNodeId | null,
  rootNodeId?: PlanNodeId | null,
): RunId {
  if (!anchorNodeId || (rootNodeId && anchorNodeId === rootNodeId)) {
    return asRunId(`assistant_${planId}`);
  }
  return asRunId(`assistant_${planId}_${anchorNodeId}`);
}

export function previewPlanRedraft(
  state: PlanState,
  planNodeId: PlanNodeId,
  held: ReadonlySet<PlanNodeId> = new Set(),
): RedraftPreview {
  const pending = new Set(
    state.nodes
      .filter(
        (n) =>
          !held.has(n.id) &&
          !n.well &&
          n.kind !== 'root' &&
          !n.draft &&
          (!n.dispatchKey ||
            (n.kind === 'lock_acquire' &&
              n.status === 'waiting' &&
              !!n.waitingBucket &&
              !!n.waitingOwnerKey)) &&
          (n.status === 'pending' || n.status === 'waiting') &&
          !('workId' in n && n.workId) &&
          !('runId' in n && n.runId) &&
          !('leaseId' in n && n.leaseId) &&
          !n.lockWaitOwnerKey &&
          !(n.kind === 'lock_acquire' && n.acquiredBuckets?.length),
      )
      .map((n) => n.id),
  );
  const links = state.edges.filter((e) => e.kind !== 'input' && e.kind !== 'repair');
  const graph = links.map((e) => ({ from: e.from, to: e.to }));
  for (const n of state.nodes) {
    if (n.kind === 'join') for (const from of n.dependsOn) graph.push({ from, to: n.id });
    if (n.kind === 'wait') for (const to of n.blocks) graph.push({ from: n.id, to });
  }
  const reachable = new Set<PlanNodeId>();
  if (pending.has(planNodeId)) reachable.add(planNodeId);
  for (const from of reachable) for (const e of graph) if (e.from === from) reachable.add(e.to);
  const nodeIds = state.nodes.filter((n) => reachable.has(n.id) && pending.has(n.id)).map((n) => n.id);
  const junctionNodeIds = nodeIds.filter((id) => {
    const parents = new Set(graph.filter((e) => e.to === id).map((e) => e.from));
    return (
      state.nodes.some((n) => n.id === id && n.kind === 'join') ||
      [...parents].some((p) => !nodeIds.includes(p) && (id !== planNodeId || parents.size > 1))
    );
  });
  return {
    planId: state.id,
    planNodeId,
    seenSeq: state.lastSeq,
    nodeIds,
    edgeIds: links.filter((e) => nodeIds.includes(e.from) && nodeIds.includes(e.to)).map((e) => e.id),
    junctionNodeIds,
    requiresConfirmation: junctionNodeIds.length > 0,
  };
}
