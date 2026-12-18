import type { AssistMode } from '../config/types.js';
import type { WorkExecutionSettings } from '../config/work-types.js';
import type { ArtifactTransferRef } from '../federation/types.js';
import type { Attachment } from '../kernel/blob.js';
import type {
  AgentId,
  CaseEdgeId,
  CaseId,
  CaseNodeId,
  FederatedNodeId,
  RunId,
  WorkId,
  WorkspaceId,
} from '../kernel/brand.js';
import type { EventEnvelope } from '../kernel/envelope.js';
import type { WorkStatus } from '../work/state.js';
import type { CanvasIsolation } from '../workspace/config.js';
import type {
  AssistantPlan,
  CaseBrief,
  CaseEdge,
  CaseNode,
  CaseNodeExecutionMode,
  CaseNodeMergeStatus,
  CaseNodeProposal,
  IsolationLatch,
  LandPreflightReport,
  PendingFlowDraft,
  TimelineEntry,
} from './state.js';

export type CaseEvent =
  | {
      readonly type: 'case.created';
      readonly payload: {
        readonly caseId: CaseId;
        readonly scope:
          | { readonly kind: 'workspace'; readonly workspaceId: WorkspaceId }
          | { readonly kind: 'global' };
        readonly brief: CaseBrief;
        readonly rootNodeId: CaseNodeId;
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
      readonly type: 'case.branch_added';
      readonly payload: {
        readonly node: CaseNode;
        readonly edge: CaseEdge;
        readonly by: 'human' | 'assistant';
      };
    }
  | {
      readonly type: 'case.branch_patched';
      readonly payload: {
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
        readonly newParentEdgeId?: CaseEdgeId;
        readonly targetBranch?: string;
        readonly landingStyle?: 'merge' | 'squash' | 'ff_only';
        readonly releaseAfter?: boolean;
      };
    }
  | {
      readonly type: 'case.branch_confirmed';
      readonly payload: {
        readonly caseNodeId: CaseNodeId;
        readonly workId?: WorkId;
        readonly runId?: RunId;
      };
    }
  | {
      readonly type: 'case.branch_removed';
      readonly payload: {
        readonly caseNodeId: CaseNodeId;
        readonly archived: boolean;
        readonly cancelledWorkId?: WorkId;
        readonly nodeId?: FederatedNodeId;
        readonly cascadeRemovedIds?: readonly CaseNodeId[];
      };
    }
  | {
      readonly type: 'case.branch_forked';
      readonly payload: {
        readonly originalNodeId: CaseNodeId;
        readonly markSuperseded: boolean;
        readonly cancelledWorkId?: WorkId;
        readonly originalNodeRemoteId?: FederatedNodeId;
        readonly prunedDraftIds?: readonly CaseNodeId[];
        readonly newNode: CaseNode;
        readonly newEdge: CaseEdge;
        readonly by: 'human' | 'assistant';
      };
    }
  | {
      readonly type: 'case.proposal_recorded';
      readonly payload: {
        readonly caseNodeId: CaseNodeId;
        readonly proposal: CaseNodeProposal;
      };
    }
  | {
      readonly type: 'case.proposal_resolved';
      readonly payload: {
        readonly caseNodeId: CaseNodeId;
        readonly action: 'accept' | 'dismiss';
      };
    }
  | {
      readonly type: 'case.join_added';
      readonly payload: {
        readonly node: CaseNode;
        readonly edges: readonly CaseEdge[];
        readonly by: 'human' | 'assistant';
      };
    }
  | {
      readonly type: 'case.join_patched';
      readonly payload: {
        readonly caseNodeId: CaseNodeId;
        readonly dependsOn?: readonly CaseNodeId[];
        readonly newEdges?: readonly CaseEdge[];
        readonly integrateNodeId?: FederatedNodeId;
        readonly integrateWorkspaceId?: WorkspaceId;
        readonly title?: string;
      };
    }
  | {
      readonly type: 'case.join_removed';
      readonly payload: {
        readonly caseNodeId: CaseNodeId;
      };
    }
  | {
      readonly type: 'case.join_completed';
      readonly payload: {
        readonly caseNodeId: CaseNodeId;
        readonly deliverySummary: string;
        readonly artifactRefs?: readonly ArtifactTransferRef[];
      };
    }
  | {
      readonly type: 'case.node_ready';
      readonly payload: {
        readonly caseNodeId: CaseNodeId;
      };
    }
  | {
      readonly type: 'case.land_ready';
      readonly payload: {
        readonly caseNodeId: CaseNodeId;
      };
    }
  | {
      readonly type: 'case.land_preflight_requested';
      readonly payload: {
        readonly caseNodeId: CaseNodeId;
      };
    }
  | {
      readonly type: 'case.land_preflight_updated';
      readonly payload: {
        readonly caseNodeId: CaseNodeId;
        readonly report: LandPreflightReport;
      };
    }
  | {
      readonly type: 'case.land_approved';
      readonly payload: {
        readonly caseNodeId: CaseNodeId;
        readonly style: 'merge' | 'squash' | 'ff_only';
        readonly targetBranch?: string;
        readonly releaseAfter: boolean;
      };
    }
  | {
      readonly type: 'case.land_completed';
      readonly payload: {
        readonly caseNodeId: CaseNodeId;
        readonly targetBranch: string;
        readonly sourceBranch?: string;
        readonly landedCommit?: string;
        readonly note?: string;
      };
    }
  | {
      readonly type: 'case.land_failed';
      readonly payload: {
        readonly caseNodeId: CaseNodeId;
        readonly errorCode: string;
        readonly errorMessage: string;
        readonly conflictFiles?: readonly string[];
        readonly preflight?: LandPreflightReport;
      };
    }
  | {
      readonly type: 'case.node_synced';
      readonly payload: {
        readonly caseNodeId: CaseNodeId;
        readonly workId?: WorkId;
        readonly workStatus?: WorkStatus;
        readonly stepProgress?: string;
        readonly deliverySummary?: string;
        readonly artifactRefs?: readonly ArtifactTransferRef[];
        readonly mergeStatus?: CaseNodeMergeStatus;
        readonly mergedAtMs?: number;
        readonly mergeConflictFiles?: readonly string[];
      };
    }
  | {
      readonly type: 'case.wait_fed';
      readonly payload: {
        readonly caseNodeId: CaseNodeId;
        readonly waitId: string;
        readonly note: string;
        readonly attachments?: readonly Attachment[];
      };
    }
  | {
      readonly type: 'case.wake_fired';
      readonly payload: {
        readonly waitId: string;
        readonly late: boolean;
      };
    }
  | {
      readonly type: 'case.isolation_set';
      readonly payload: {
        readonly from: CanvasIsolation;
        readonly to: CanvasIsolation;
        readonly latch: IsolationLatch;
        readonly by: 'human' | 'assistant';
      };
    }
  | {
      readonly type: 'case.assist_set';
      readonly payload: {
        readonly branchAssist?: AssistMode;
        readonly joinAssist?: AssistMode;
        readonly topologyEditAssist?: AssistMode;
      };
    }
  | {
      readonly type: 'case.settings_set';
      readonly payload: {
        readonly workTypeId?: string;
        readonly settings: WorkExecutionSettings;
        readonly changedKeys: readonly string[];
        readonly by: 'human' | 'assistant';
      };
    }
  | {
      readonly type: 'case.timeline_appended';
      readonly payload: {
        readonly entry: TimelineEntry;
      };
    }
  | {
      readonly type: 'case.plan_proposed';
      readonly payload: {
        readonly plan: AssistantPlan;
      };
    }
  | {
      readonly type: 'case.flow_draft_proposed';
      readonly payload: {
        readonly draft: PendingFlowDraft;
      };
    }
  | {
      readonly type: 'case.flow_draft_resolved';
      readonly payload: {
        readonly draftId: string;
        readonly action: 'accept' | 'dismiss';
      };
    }
  | {
      readonly type: 'case.handoff_claimed';
      readonly payload: {
        readonly runId: RunId;
        readonly draftWorkId?: WorkId;
        readonly caseNodeId: CaseNodeId;
        readonly edgeId: CaseEdgeId;
        readonly title: string;
        readonly nodeId?: FederatedNodeId;
        readonly workspaceId?: WorkspaceId;
      };
    }
  | {
      readonly type: 'case.paused';
      readonly payload: { readonly reason?: string };
    }
  | {
      readonly type: 'case.resumed';
      readonly payload: Record<string, never>;
    }
  | {
      readonly type: 'case.closed';
      readonly payload: { readonly status: 'done' | 'cancelled'; readonly reason?: string };
    }
  | {
      readonly type: 'case.meta_updated';
      readonly payload: {
        readonly title?: string;
        readonly pinned?: boolean;
        readonly pinnedAtMs?: number | null;
        readonly tags?: readonly string[];
      };
    };

export type CaseEventEnvelope = EventEnvelope<CaseEvent['type'], CaseEvent['payload']>;
