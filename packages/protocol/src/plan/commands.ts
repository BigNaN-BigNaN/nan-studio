import type { AssistMode } from '../config/types.js';
import type { WorkExecutionSettings } from '../config/work-types.js';
import type { Attachment } from '../kernel/blob.js';
import type {
  AgentId,
  FederatedNodeId,
  MaterialBatchId,
  MaterialDraftId,
  PlanId,
  PlanNodeId,
  RunId,
  TurnId,
  WorkId,
  WorkspaceId,
} from '../kernel/brand.js';
import type { CanvasIsolation } from '../workspace/config.js';
import type { CanvasRect } from './canvas-sidecar.js';
import type {
  AssistantIntent,
  AttemptId,
  PlanNodeExecutionMode,
  PlanNodeSourceRefs,
  RepairId,
  SelectionDecision,
} from './state.js';

export type ResolveMaterialDraftCommand = {
  readonly type: 'plan.material_draft_resolve';
  readonly planId: PlanId;
  readonly batchId: MaterialBatchId;
  readonly anchorNodeId?: PlanNodeId;
} & (
  | {
      readonly action: 'confirm';
      readonly expectedSidecarRevision: number;
      readonly items: readonly {
        readonly draftId: MaterialDraftId;
        readonly title: string;
        readonly rect: CanvasRect;
      }[];
    }
  | {
      readonly action: 'dismiss';
    }
);

export type PlannerInput =
  | {
      readonly kind: 'conversation';
      readonly sourceNodeId: PlanNodeId;
      readonly turnId: TurnId;
      readonly supplement?: string;
    }
  | { readonly kind: 'manual'; readonly supplement?: string };

export type PlanCommand =
  | {
      readonly type: 'plan.wish_start';
      readonly planId: PlanId;
      readonly text: string;
      readonly lead: import('./wish-tree.js').WishAgentChoice;
      readonly images?: readonly Attachment[];
      readonly materialIds?: readonly string[];
      readonly workspaceId?: WorkspaceId;
    }
  | {
      readonly type: 'plan.wish_act';
      readonly planId: PlanId;
      readonly planNodeId: PlanNodeId;
      /** Revision the user was looking at. */
      readonly rev: number;
      readonly act: import('./wish-tree.js').WishAct;
    }
  | {
      readonly type: 'plan.completed_node_delete';
      readonly planId: PlanId;
      readonly planNodeId: PlanNodeId;
      readonly expectedSeq: number;
      readonly by: 'human';
    }
  | {
      readonly type: 'plan.subgraph_redraft';
      readonly planId: PlanId;
      readonly planNodeId: PlanNodeId;
      readonly seenSeq: number;
      readonly confirmedNodeIds: readonly PlanNodeId[];
    }
  | {
      readonly type: 'plan.node_retry';
      readonly plannerPrompt?: string;
      readonly planId: PlanId;
      readonly planNodeId: PlanNodeId;
      readonly seenSeq: number;
    }
  | {
      readonly type: 'plan.recovery_reset' | 'plan.recovery_cancel' | 'plan.recovery_dismiss';
      readonly planId: PlanId;
      readonly recoveryId: import('./state.js').RecoveryId;
      readonly seenSeq: number;
    }
  | {
      readonly type: 'plan.repair_confirm';
      readonly planId: PlanId;
      readonly repairId: RepairId;
      readonly seenSeq: number;
    }
  | {
      readonly type: 'plan.create';
      readonly planId?: PlanId;
      readonly scope:
        | { readonly kind: 'workspace'; readonly workspaceId: WorkspaceId }
        | { readonly kind: 'global' };
      readonly title: string;
      readonly goal: string;
      readonly constraints?: string;
      readonly canvasIsolation?: CanvasIsolation;
      readonly workTypeId?: string;
      readonly settings?: Partial<WorkExecutionSettings>;
      readonly defaultNodeId?: FederatedNodeId;
      readonly defaultWorkspaceId?: WorkspaceId;
      readonly branchAssist?: AssistMode;
      readonly joinAssist?: AssistMode;
    }
  | {
      readonly type: 'plan.branch_add';
      readonly wish?: import('./wish.js').WishDefinition;
      readonly expectedSeq?: number;
      readonly repeatOf?: PlanNodeId;
      readonly subPlan?: import('./state.js').PlanProposal;
      readonly previewSubPlan?: boolean;
      readonly relayChain?: readonly import('../flow/source.js').RelaySettings[];
      readonly relay?: import('../flow/source.js').RelaySettings;
      readonly plannerInput?: PlannerInput;
      readonly planId: PlanId;
      readonly parentNodeId?: PlanNodeId;
      readonly parentNodeIds?: readonly PlanNodeId[];
      readonly detached?: boolean;
      readonly kind:
        | 'work'
        | 'run'
        | 'planner'
        | 'branch_fork'
        | 'branch_merge'
        | 'lock_acquire'
        | 'lock_release'
        | 'wait'
        | 'land';
      readonly title: string;
      readonly goal?: string;
      readonly draft?: boolean;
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
      readonly sourceRefs?: PlanNodeSourceRefs;
      readonly images?: readonly Attachment[];
      readonly branchName?: string;
      readonly baseBranch?: string;
      readonly lockIds?: readonly string[];
      readonly waitReason?: string;
      readonly wakeAtMs?: number;
      readonly blocks?: readonly PlanNodeId[];
      readonly targetBranch?: string;
      readonly landingStyle?: 'merge' | 'squash' | 'ff_only';
      readonly releaseAfter?: boolean;
      readonly by?: 'human' | 'assistant';
    }
  | {
      readonly type: 'plan.branch_patch';
      readonly wish?: import('./wish.js').WishDefinition;
      readonly images?: readonly Attachment[];
      readonly expectedSeq?: number;
      readonly undoReferences?: string;
      readonly sourceRefs?: PlanNodeSourceRefs;
      readonly flowRelay?: import('../flow/source.js').RelaySettings;
      readonly relayChain?: readonly import('../flow/source.js').RelaySettings[];
      readonly relay?: import('../flow/source.js').RelaySettings | null;
      readonly planId: PlanId;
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
      readonly branchName?: string;
      readonly baseBranch?: string;
      readonly targetBranch?: string;
      readonly landingStyle?: 'merge' | 'squash' | 'ff_only';
      readonly releaseAfter?: boolean;
      readonly lockIds?: readonly string[];
    }
  | {
      readonly type: 'plan.edge_add';
      readonly planId: PlanId;
      readonly fromNodeId: PlanNodeId;
      readonly toNodeId: PlanNodeId;
      readonly kind?: 'input' | 'branch' | 'sys';
    }
  | {
      readonly type: 'plan.edge_remove';
      readonly planId: PlanId;
      readonly edgeId: import('../kernel/brand.js').PlanEdgeId;
    }
  | {
      readonly type: 'plan.branch_confirm';
      readonly expectedSeq?: number;
      readonly planId: PlanId;
      readonly planNodeIds?: readonly PlanNodeId[];
    }
  | {
      readonly type: 'plan.branch_remove';
      readonly planId: PlanId;
      readonly planNodeId: PlanNodeId;
      /** Confirmed revision for planner or relay removal. Required to stop a relay awaiting clarification. */
      readonly expectedSeq?: number;
      readonly archiveOnly?: boolean;
      readonly detachFromJoins?: boolean;
      readonly by?: 'human' | 'assistant';
    }
  | {
      readonly type: 'plan.branch_fork_alternative';
      readonly planId: PlanId;
      readonly targetNodeId: PlanNodeId;
      readonly title?: string;
      readonly goal?: string;
      readonly kind?: 'work' | 'run' | 'wait';
      readonly agentId?: AgentId;
      readonly includeGate?: boolean;
      readonly cancelOriginal?: boolean;
      readonly draft?: boolean;
      readonly by?: 'human' | 'assistant';
    }
  | {
      readonly type: 'plan.proposal_resolve';
      readonly planId: PlanId;
      readonly planNodeId: PlanNodeId;
      readonly action: 'accept' | 'dismiss';
    }
  | {
      readonly type: 'plan.flow_draft_resolve';
      readonly planId: PlanId;
      readonly draftId: string;
      readonly action: 'accept' | 'dismiss';
    }
  | {
      readonly type: 'plan.join_add';
      readonly planId: PlanId;
      readonly title: string;
      readonly goal?: string;
      readonly dependsOn: readonly PlanNodeId[];
      readonly draft?: boolean;
      readonly integrateNodeId?: FederatedNodeId;
      readonly integrateWorkspaceId?: WorkspaceId;
      readonly by?: 'human' | 'assistant';
    }
  | {
      readonly type: 'plan.join_patch';
      readonly planId: PlanId;
      readonly planNodeId: PlanNodeId;
      readonly dependsOn?: readonly PlanNodeId[];
      readonly integrateNodeId?: FederatedNodeId;
      readonly integrateWorkspaceId?: WorkspaceId;
      readonly title?: string;
    }
  | {
      readonly type: 'plan.join_remove';
      readonly planId: PlanId;
      readonly planNodeId: PlanNodeId;
      readonly by?: 'human' | 'assistant';
    }
  | {
      readonly type: 'plan.wait_feed';
      readonly planId: PlanId;
      readonly planNodeId: PlanNodeId;
      readonly note: string;
      readonly attachments?: readonly Attachment[];
    }
  | {
      readonly type: 'plan.set_isolation';
      readonly planId: PlanId;
      readonly isolation: CanvasIsolation;
      readonly confirmDiscard?: boolean;
      readonly workspaceSupportsWorktree?: boolean;
      readonly hasDirtyOrLanding?: 'clean' | 'dirty_unlanded' | 'landing_or_conflict';
    }
  | {
      readonly type: 'plan.set_assist';
      readonly planId: PlanId;
      readonly branchAssist?: AssistMode;
      readonly joinAssist?: AssistMode;
      readonly topologyEditAssist?: AssistMode;
    }
  | {
      readonly type: 'plan.set_settings';
      readonly planId: PlanId;
      readonly workTypeId?: string;
      readonly settings: Partial<WorkExecutionSettings>;
      readonly by?: 'human' | 'assistant';
      readonly confirmDiscard?: boolean;
      readonly workspaceSupportsWorktree?: boolean;
      readonly hasDirtyOrLanding?: 'clean' | 'dirty_unlanded' | 'landing_or_conflict';
    }
  | {
      readonly type: 'plan.ask_next';
      readonly planId: PlanId;
      readonly prompt?: string;
    }
  | {
      readonly type: 'plan.claim_handoff';
      readonly planId?: PlanId;
      readonly runId: RunId;
      readonly draftWorkId?: WorkId;
      readonly workspaceId?: WorkspaceId;
      readonly title?: string;
      readonly goal?: string;
      readonly nodeId?: FederatedNodeId;
    }
  | {
      readonly type: 'plan.pause';
      readonly planId: PlanId;
      readonly reason?: string;
    }
  | {
      readonly type: 'plan.resume';
      readonly planId: PlanId;
    }
  | {
      readonly type: 'plan.close';
      readonly expectedSeq?: number;
      readonly planId: PlanId;
      readonly status?: 'done' | 'cancelled';
      readonly reason?: string;
    }
  | {
      readonly type: 'plan.update_meta';
      readonly planId: PlanId;
      readonly title?: string;
      readonly pinned?: boolean;
      readonly tags?: readonly string[];
    }
  | {
      readonly type: 'plan.lock_release_manual';
      readonly planId: PlanId;
      readonly planNodeId: PlanNodeId;
    }
  | {
      readonly type: 'assistant.chat';
      readonly planId: PlanId;
      readonly text: string;
      readonly anchorNodeId?: PlanNodeId;
      readonly planningContext?:
        | {
            readonly kind: 'failure_repair';
            readonly failedNodeId: PlanNodeId;
            readonly failedAttemptId: AttemptId;
            readonly recoveryId?: import('./state.js').RecoveryId;
          }
        | { readonly kind: 'normal' };
      readonly images?: readonly Attachment[];
      readonly selectionDecision?: SelectionDecision;
      readonly sourceRefs?: PlanNodeSourceRefs;
      readonly draftFlowOnly?: true;
      readonly intent?: AssistantIntent;
      readonly entry?: 'conversation' | 'selection';
    }
  | ResolveMaterialDraftCommand
  | {
      readonly type: 'assistant.abort';
      readonly planId: PlanId;
      readonly anchorNodeId?: PlanNodeId;
      readonly requestSeq: number;
      readonly reason?: string;
    }
  | {
      readonly type: 'assistant.reset';
      readonly planId: PlanId;
      readonly anchorNodeId?: PlanNodeId;
    };
