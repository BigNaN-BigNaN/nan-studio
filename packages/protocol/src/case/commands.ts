import type { AssistMode } from '../config/types.js';
import type { WorkExecutionSettings } from '../config/work-types.js';
import type { Attachment } from '../kernel/blob.js';
import type {
  AgentId,
  CaseId,
  CaseNodeId,
  FederatedNodeId,
  RunId,
  WorkId,
  WorkspaceId,
} from '../kernel/brand.js';
import type { CanvasIsolation } from '../workspace/config.js';
import type { CaseNodeExecutionMode } from './state.js';

export type CaseCommand =
  | {
      readonly type: 'case.create';
      readonly caseId?: CaseId;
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
      readonly type: 'case.branch_add';
      readonly caseId: CaseId;
      readonly parentNodeId?: CaseNodeId;
      readonly kind: 'work' | 'run' | 'wait' | 'land';
      readonly title: string;
      readonly goal?: string;
      readonly draft?: boolean;
      readonly agentId?: AgentId;
      readonly flowId?: string;
      readonly executionMode?: CaseNodeExecutionMode;
      readonly includeGate?: boolean;
      readonly nodeId?: FederatedNodeId;
      readonly workspaceId?: WorkspaceId;
      readonly waitReason?: string;
      readonly wakeAtMs?: number;
      readonly blocks?: readonly CaseNodeId[];
      readonly targetBranch?: string;
      readonly landingStyle?: 'merge' | 'squash' | 'ff_only';
      readonly releaseAfter?: boolean;
      readonly by?: 'human' | 'assistant';
    }
  | {
      readonly type: 'case.branch_patch';
      readonly caseId: CaseId;
      readonly caseNodeId: CaseNodeId;
      readonly title?: string;
      readonly goal?: string;
      readonly agentId?: AgentId;
      readonly flowId?: string;
      readonly executionMode?: CaseNodeExecutionMode;
      readonly includeGate?: boolean;
      readonly nodeId?: FederatedNodeId;
      readonly workspaceId?: WorkspaceId;
      readonly folded?: boolean;
      readonly blocks?: readonly CaseNodeId[];
      readonly parentNodeId?: CaseNodeId;
      readonly targetBranch?: string;
      readonly landingStyle?: 'merge' | 'squash' | 'ff_only';
      readonly releaseAfter?: boolean;
    }
  | {
      readonly type: 'case.branch_confirm';
      readonly caseId: CaseId;
      readonly caseNodeIds?: readonly CaseNodeId[];
    }
  | {
      readonly type: 'case.branch_remove';
      readonly caseId: CaseId;
      readonly caseNodeId: CaseNodeId;
      readonly archiveOnly?: boolean;
      readonly detachFromJoins?: boolean;
      readonly by?: 'human' | 'assistant';
    }
  | {
      readonly type: 'case.branch_fork_alternative';
      readonly caseId: CaseId;
      readonly targetNodeId: CaseNodeId;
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
      readonly type: 'case.proposal_resolve';
      readonly caseId: CaseId;
      readonly caseNodeId: CaseNodeId;
      readonly action: 'accept' | 'dismiss';
    }
  | {
      readonly type: 'case.flow_draft_resolve';
      readonly caseId: CaseId;
      readonly draftId: string;
      readonly action: 'accept' | 'dismiss';
    }
  | {
      readonly type: 'case.join_add';
      readonly caseId: CaseId;
      readonly title: string;
      readonly goal?: string;
      readonly dependsOn: readonly CaseNodeId[];
      readonly draft?: boolean;
      readonly integrateNodeId?: FederatedNodeId;
      readonly integrateWorkspaceId?: WorkspaceId;
      readonly by?: 'human' | 'assistant';
    }
  | {
      readonly type: 'case.join_patch';
      readonly caseId: CaseId;
      readonly caseNodeId: CaseNodeId;
      readonly dependsOn?: readonly CaseNodeId[];
      readonly integrateNodeId?: FederatedNodeId;
      readonly integrateWorkspaceId?: WorkspaceId;
      readonly title?: string;
    }
  | {
      readonly type: 'case.join_remove';
      readonly caseId: CaseId;
      readonly caseNodeId: CaseNodeId;
      readonly by?: 'human' | 'assistant';
    }
  | {
      readonly type: 'case.wait_feed';
      readonly caseId: CaseId;
      readonly caseNodeId: CaseNodeId;
      readonly note: string;
      readonly attachments?: readonly Attachment[];
    }
  | {
      readonly type: 'case.land_preflight';
      readonly caseId: CaseId;
      readonly caseNodeId: CaseNodeId;
    }
  | {
      readonly type: 'case.land_approve';
      readonly caseId: CaseId;
      readonly caseNodeId: CaseNodeId;
      readonly style?: 'merge' | 'squash' | 'ff_only';
      readonly targetBranch?: string;
      readonly releaseAfter?: boolean;
    }
  | {
      readonly type: 'case.land_confirm_manual';
      readonly caseId: CaseId;
      readonly caseNodeId: CaseNodeId;
      readonly note?: string;
    }
  | {
      readonly type: 'case.set_isolation';
      readonly caseId: CaseId;
      readonly isolation: CanvasIsolation;
      readonly confirmDiscard?: boolean;
      readonly workspaceSupportsWorktree?: boolean;
      readonly hasDirtyOrLanding?: 'clean' | 'dirty_unlanded' | 'landing_or_conflict';
    }
  | {
      readonly type: 'case.set_assist';
      readonly caseId: CaseId;
      readonly branchAssist?: AssistMode;
      readonly joinAssist?: AssistMode;
      readonly topologyEditAssist?: AssistMode;
    }
  | {
      readonly type: 'case.set_settings';
      readonly caseId: CaseId;
      readonly workTypeId?: string;
      readonly settings: Partial<WorkExecutionSettings>;
      readonly by?: 'human' | 'assistant';
      readonly confirmDiscard?: boolean;
      readonly workspaceSupportsWorktree?: boolean;
      readonly hasDirtyOrLanding?: 'clean' | 'dirty_unlanded' | 'landing_or_conflict';
    }
  | {
      readonly type: 'case.ask_next';
      readonly caseId: CaseId;
      readonly prompt?: string;
    }
  | {
      readonly type: 'case.claim_handoff';
      readonly caseId?: CaseId;
      readonly runId: RunId;
      readonly draftWorkId?: WorkId;
      readonly workspaceId?: WorkspaceId;
      readonly title?: string;
      readonly goal?: string;
      readonly nodeId?: FederatedNodeId;
    }
  | {
      readonly type: 'case.pause';
      readonly caseId: CaseId;
      readonly reason?: string;
    }
  | {
      readonly type: 'case.resume';
      readonly caseId: CaseId;
    }
  | {
      readonly type: 'case.close';
      readonly caseId: CaseId;
      readonly status?: 'done' | 'cancelled';
      readonly reason?: string;
    }
  | {
      readonly type: 'case.update_meta';
      readonly caseId: CaseId;
      readonly title?: string;
      readonly pinned?: boolean;
      readonly tags?: readonly string[];
    }
  | {
      readonly type: 'assistant.chat';
      readonly caseId: CaseId;
      readonly text: string;
      readonly anchorNodeId?: CaseNodeId;
      readonly images?: readonly Attachment[];
    };
