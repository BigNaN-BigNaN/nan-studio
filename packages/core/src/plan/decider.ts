import type {
  AgentId,
  ArtifactTransferRef,
  AssistantDecisionQuestion,
  AssistantIntent,
  AssistantRequestState,
  AssistantSourceMaterialItem,
  Attachment,
  CanvasIsolation,
  CompletedReplyRef,
  EventEnvelope,
  FederatedNodeId,
  IsolationLatch,
  LandPreflightReport,
  LeaseId,
  LeaseSummary,
  LockBucketId,
  MaterialBatchId,
  PendingMaterialBatch,
  PlanCommand,
  PlanEdge,
  PlanEvent,
  PlanId,
  PlanNode,
  PlanNodeExecutionMode,
  PlanNodeId,
  PlanNodeMergeStatus,
  PlanNodeSourceRefs,
  PlanNodeStatus,
  PlannerProgress,
  PlanProposal,
  PlanSource,
  PlanState,
  ProposalValidationIssue,
  RelaySettings,
  Result,
  RunId,
  RunState,
  StudioError,
  TurnRecord,
  WorkExecutionSettings,
  WorkId,
  WorkStatus,
  WorkspaceId,
} from '@nan-studio/protocol';
import {
  type AttemptId,
  asAgentId,
  asMaterialBatchId,
  asMaterialDraftId,
  asWorkspaceId,
  canAuthorizeExternalJoinSource,
  canEditPlanIncomingEdges,
  DEFAULT_WORK_EXECUTION_SETTINGS,
  err,
  evolvePlan,
  initialPlanState,
  isPlanNodeSourceRefsValid,
  isRecoveryPolicy,
  isUpstreamPlanNodeReady,
  isValidJoinDependencyNode,
  legacySources,
  makeAssistantNodeRunId,
  makeError,
  makeStreamId,
  normalizeTaskTags,
  normalizeTaskTitle,
  ok,
  type PlanRecovery,
  planCompletionBlocker,
  previewPlanRedraft as projectRedraft,
  publishedSlotId,
  type RecoveryId,
  type RepairId,
  type RepairProposal,
  validRelay,
} from '@nan-studio/protocol';
import type { AggregateInput, DecideContext, Decider } from '../kernel/decider.js';
import { validImages } from '../kernel/valid-images.js';
import { completedNodeDeleteScope } from './completed-node-delete.js';
import { planCompletion } from './completion.js';
import { editableFields, incomingEdges, joinPayload, taskNode } from './graph.js';
import {
  resolveMaterialBatchSourceRefs,
  validateMaterialDraftProposalSteps,
  validateResolveMaterialDraftCommand,
} from './material-drafts.js';
import {
  type RepairProposalPolicy,
  validatePlanProposalIntegrity,
  validateRepairSteps,
} from './proposal-validation.js';
import { failedSource, recoveryUpdates, validSources } from './recovery.js';
import { wishError } from './wish.js';
import {
  actOnWish,
  startWishTree,
  stopWishes,
  type WishChange,
  wishBoundary,
  wishTreeRemoval,
} from './wish-tree.js';
export type PlanSignal =
  | {
      readonly type: 'wish.tree';
      readonly planNodeId: PlanNodeId;
      /** Revision the change was computed from. */
      readonly rev: number;
      readonly change: WishChange;
    }
  | {
      type: 'wish.sync';
      planNodeId: PlanNodeId;
      well: import('@nan-studio/protocol').WishState;
      leaseId?: LeaseId;
    }
  | { readonly type: 'recovery.check' }
  | {
      readonly type: 'recovery.result';
      readonly id: RecoveryId;
      readonly result: 'granted' | 'failed' | 'interrupted';
      readonly message?: string;
    }
  | {
      readonly type: 'work.linked_status';
      readonly planNodeId: PlanNodeId;
      readonly workId: WorkId;
      readonly workStatus: WorkStatus;
      readonly workTimingActive?: boolean;
      readonly stepProgress?: string;
      readonly deliverySummary?: string;
      readonly artifactRefs?: readonly ArtifactTransferRef[];
      readonly mergeStatus?: PlanNodeMergeStatus;
    }
  | {
      readonly type: 'work.merge_status';
      readonly planNodeId: PlanNodeId;
      readonly workId?: WorkId;
      readonly mergeStatus: PlanNodeMergeStatus;
      readonly mergedAtMs?: number;
      readonly mergeConflictFiles?: readonly string[];
      readonly mergeResolveRunId?: RunId | null;
      readonly mergeErrorSummary?: string | null;
      readonly targetBranch?: string;
    }
  | {
      readonly type: 'wake.fired';
      readonly waitId: string;
      readonly late?: boolean;
    }
  | {
      readonly type: 'planner.proposed';
      readonly templateExpansion?: boolean;
      readonly proposal: PlanProposal;
      readonly anchorNodeId?: PlanNodeId;
      readonly sourceRefs?: PlanNodeSourceRefs;
      readonly draftFlowOnly?: true;
      readonly intent?: AssistantIntent;
      readonly entry?: 'conversation' | 'selection';
      readonly requestSeq?: number;
    }
  | {
      readonly type: 'planner.aborted';
      readonly anchorNodeId?: PlanNodeId;
      readonly requestSeq: number;
      readonly reason?: string;
    }
  | {
      readonly type: 'material_draft.reconciled';
      readonly batchId: MaterialBatchId;
      readonly materialIds: readonly string[];
    }
  | {
      readonly type: 'planner.progress';
      readonly anchorNodeId?: PlanNodeId;
      readonly roundId?: string;
      readonly requestSeq?: number;
      readonly progress: PlannerProgress;
    }
  | {
      readonly type: 'land.preflight_result';
      readonly planNodeId: PlanNodeId;
      readonly report: LandPreflightReport;
    }
  | {
      readonly type: 'land.completed';
      readonly planNodeId: PlanNodeId;
      readonly targetBranch: string;
      readonly sourceBranch?: string;
      readonly landedCommit?: string;
      readonly note?: string;
    }
  | {
      readonly type: 'land.failed';
      readonly planNodeId: PlanNodeId;
      readonly failedLeaseId?: LeaseId;
      readonly errorCode: string;
      readonly errorMessage: string;
      readonly conflictFiles?: readonly string[];
      readonly preflight?: LandPreflightReport;
    }
  | {
      readonly type: 'run.linked_status';
      readonly artifactRefs?: readonly ArtifactTransferRef[];
      readonly latestCompletedReply?: CompletedReplyRef | null;
      readonly planNodeId: PlanNodeId;
      readonly runId: RunId;
      readonly nodeStatus: PlanNodeStatus;
      readonly deliverySummary?: string;
      readonly turnCount?: number;
      readonly leaseId?: LeaseId;
    }
  | {
      readonly type: 'branch_fork.synced';
      readonly planNodeId: PlanNodeId;
      readonly nodeStatus: PlanNodeStatus;
      readonly leaseId?: LeaseId;
      readonly branchName?: string;
      readonly baseBranch?: string;
      readonly targetBranch?: string;
      readonly effectiveCwd?: string;
      readonly errorMessage?: string | null;
    }
  | {
      readonly type: 'branch_merge.synced';
      readonly planNodeId: PlanNodeId;
      readonly nodeStatus: PlanNodeStatus;
      readonly mergeStatus?: PlanNodeMergeStatus;
      readonly targetBranch?: string;
      readonly sourceLeaseIds?: readonly LeaseId[];
      readonly failedLeaseId?: LeaseId;
      readonly mergedLeaseIds?: readonly LeaseId[];
      readonly mergeConflictFiles?: readonly string[];
      readonly mergeResolveRunId?: RunId | null;
      readonly mergeErrorMessage?: string | null;
      readonly deliverySummary?: string;
      readonly preflight?: LandPreflightReport;
      readonly landedCommit?: string;
      readonly mergedAtMs?: number;
    }
  | {
      readonly type: 'lock_acquire.synced';
      readonly dispatchKey?: string;
      readonly planNodeId: PlanNodeId;
      readonly nodeStatus: PlanNodeStatus;
      readonly acquiredBuckets?: readonly LockBucketId[];
      readonly waitingOwnerKey?: string | null;
      readonly waitingBucket?: LockBucketId | null;
      readonly queuePosition?: number | null;
      readonly holderSummary?: string | null;
      readonly released?: boolean;
      readonly pendingRelease?: boolean;
      readonly activeUserPaths?: readonly PlanNodeId[];
      readonly lockGeneration?: number;
      readonly revokedByForceRelease?: boolean;
      readonly errorMessage?: string | null;
    }
  | {
      readonly type: 'lock_release.synced';
      readonly planNodeId: PlanNodeId;
      readonly nodeStatus: PlanNodeStatus;
      readonly releasedBuckets?: readonly LockBucketId[];
      readonly errorMessage?: string | null;
    }
  | {
      readonly type: 'node.lock_wait';
      readonly planNodeId: PlanNodeId;
      readonly lockWaitBucket: LockBucketId | null;
      readonly lockWaitOwnerKey?: string | null;
      readonly lockQueuePosition?: number | null;
      readonly lockHolderSummary?: string | null;
    }
  | {
      readonly type: 'node.inputs_ready';
      readonly planNodeId: PlanNodeId;
      readonly receipt: NonNullable<PlanNode['inputReceipt']>;
    }
  | {
      readonly type: 'node.execution_failed';
      readonly planNodeId: PlanNodeId;
      readonly message: string;
      readonly failedLeaseId?: LeaseId;
      readonly conflictFiles?: readonly string[];
    }
  | { readonly type: 'host.recovered' };

function repairSites(state: PlanState, sources: readonly PlanNodeId[]) {
  const sites = new Map<string, PlanNodeId>();
  for (const id of sources) {
    const source = state.nodes.find((n) => n.id === id);
    if (!source) continue;
    const site =
      source.failedLeaseId ??
      ('leaseId' in source ? source.leaseId : undefined) ??
      source.workspaceId ??
      state.defaultWorkspaceId ??
      'shared';
    if (!sites.has(site)) sites.set(site, id);
  }
  return [...sites.values()];
}

function repairPolicy(
  state: PlanState,
  anchor: PlanNode | undefined,
  context: AssistantChatCommand['planningContext'],
): RepairProposalPolicy | undefined {
  if (
    !anchor ||
    !failedSource(anchor) ||
    context?.kind === 'normal' ||
    (!context && anchor.kind === 'planner')
  )
    return;
  const recoveryId = context?.recoveryId;
  const recovery = recoveryId ? state.recoveries?.find((r) => r.id === recoveryId) : undefined;
  const workspaceId = anchor.workspaceId ?? state.defaultWorkspaceId;
  return {
    anchorId: anchor.id,
    managed: !!recoveryId,
    siteCount: recovery
      ? repairSites(
          state,
          recovery.failures.map((f) => f.nodeId),
        ).length
      : 1,
    ...(workspaceId ? { workspaceId } : {}),
  };
}

type AssistantChatCommand = Extract<PlanCommand, { type: 'assistant.chat' }>;

// Only the mailbox preprocessor can supply recovered text. JSON commands cannot set a symbol.
export const resolvedPlannerReply = Symbol('resolvedPlannerReply');

export function selectLatestCompletedReply(
  turns: readonly Pick<TurnRecord, 'turnId' | 'status' | 'summary'>[],
): CompletedReplyRef | undefined {
  for (let i = turns.length - 1; i >= 0; i--) {
    const turn = turns[i];
    if (turn?.status === 'completed' && turn.turnId && turn.summary?.trim())
      return { turnId: turn.turnId, preview: turn.summary };
  }
  return undefined;
}

function wishEvent(state: PlanState, change: WishChange, ctx: DecideContext) {
  return makeEnv(state.id, state.lastSeq + 1, { type: 'plan.wish_tree_changed', payload: change }, ctx);
}

/** Generic canvas edits may neither link into a wish tree nor change its nodes. */
function wishCommandProblem(state: PlanState, cmd: PlanCommandInput): string {
  if (cmd.type === 'plan.wish_start' || cmd.type === 'plan.wish_act') return '';
  if (cmd.type === 'plan.branch_remove' || cmd.type === 'plan.completed_node_delete') return '';
  const c = cmd as unknown as Readonly<Record<string, unknown>>;
  const ids: unknown[] = [c['fromNodeId'], c['toNodeId'], c['parentNodeId'], c['targetNodeId']];
  if (cmd.type !== 'plan.wait_feed') ids.push(c['planNodeId']);
  for (const key of ['parentNodeIds', 'dependsOn', 'blocks', 'planNodeIds']) {
    const list = c[key];
    if (Array.isArray(list)) ids.push(...list);
  }
  const refs = c['sourceRefs'] as { nodeIds?: readonly PlanNodeId[] } | undefined;
  ids.push(...(refs?.nodeIds ?? []));
  if (cmd.type === 'plan.edge_remove') {
    const link = state.edges.find((e) => e.id === cmd.edgeId);
    ids.push(link?.from, link?.to);
  }
  return wishBoundary(state, ids as (PlanNodeId | undefined)[]);
}

type BranchAdd = Extract<PlanCommand, { type: 'plan.branch_add' }>;
type PlanClose = Extract<PlanCommand, { type: 'plan.close' }>;
export type PlanCommandInput =
  | (PlanClose & { readonly leases?: readonly LeaseSummary[]; readonly runs?: readonly RunState[] })
  | (Exclude<PlanCommand, AssistantChatCommand | BranchAdd | PlanClose> & {
      readonly heldLockNodeIds?: readonly PlanNodeId[];
      readonly busyNodeIds?: readonly PlanNodeId[];
      readonly workspaceDefaults?: Partial<WorkExecutionSettings>;
    })
  | (BranchAdd & { readonly [resolvedPlannerReply]?: string })
  | (AssistantChatCommand & { readonly sourceMaterials?: readonly AssistantSourceMaterialItem[] });

export type PlanInput = AggregateInput<PlanCommandInput, PlanSignal>;
// Both preview and confirmation use host-owned holder data. A partial acquisition already counts as execution.
export function redraftScope(
  state: PlanState,
  planNodeId: PlanNodeId,
  heldLockNodeIds: readonly PlanNodeId[] = [],
) {
  const held = new Set(heldLockNodeIds);
  return projectRedraft(state, planNodeId, held);
}

export function resolveAssistantChatSelection(state: PlanState, cmd: AssistantChatCommand) {
  const rootId = state.nodes.find((node) => node.kind === 'root')?.id;
  const scopeRunId = makeAssistantNodeRunId(state.id, cmd.anchorNodeId, rootId);
  let sourceRefs = cmd.sourceRefs;
  let entry = cmd.entry;
  if (cmd.intent === 'task' && (sourceRefs === undefined || entry === undefined)) {
    for (let i = state.timeline.length - 1; i >= 0; i -= 1) {
      const previous = state.timeline[i]!;
      if (
        previous.kind === 'decision' &&
        previous.actions.some((action) => action !== 'request_human' && action !== 'reply')
      )
        break;
      if (previous.kind !== 'note' || previous.by !== 'human') continue;
      if (makeAssistantNodeRunId(state.id, previous.anchorNodeId, rootId) !== scopeRunId) continue;
      if (previous.entry === 'selection') {
        entry ??= 'selection';
        sourceRefs ??= previous.sourceRefs;
        break;
      }
      if (previous.entry === 'conversation') break;
    }
  }
  return { sourceRefs, entry, scopeRunId };
}

export type PlanEffect =
  | {
      readonly kind: 'spawn_work';
      readonly planId: PlanId;
      readonly planNodeId: PlanNodeId;
      readonly title: string;
      readonly goal: string;
      readonly source: PlanSource;
      readonly flowId?: string;
      readonly inlineFlow?: import('@nan-studio/protocol').FlowDocument;
      readonly executionMode?: PlanNodeExecutionMode;
      readonly agentId?: string;
      readonly includeGate?: boolean;
      readonly workspaceId?: WorkspaceId;
      readonly nodeId?: FederatedNodeId;
      readonly canvasIsolation: CanvasIsolation;
      readonly dispatchKey?: string;
    }
  | {
      readonly kind: 'execute_land';
      readonly planId: PlanId;
      readonly planNodeId: PlanNodeId;
      readonly workspaceId?: WorkspaceId;
      readonly targetBranch?: string;
      readonly style: 'merge' | 'squash' | 'ff_only';
      readonly releaseAfter: boolean;
    }
  | {
      readonly kind: 'cancel_work';
      readonly workId: WorkId;
      readonly nodeId?: FederatedNodeId;
      readonly reason: string;
    }
  | {
      readonly kind: 'close_run';
      readonly runId: RunId;
      readonly reason: string;
    }
  | {
      readonly kind: 'schedule_wake';
      readonly planId: PlanId;
      readonly waitId: string;
      readonly atMs: number;
    }
  | {
      readonly kind: 'run_planner';
      readonly repairPolicy?: RepairProposalPolicy;
      readonly planId: PlanId;
      readonly prompt: string;
      readonly requestSeq?: number;
      readonly anchorNodeId?: PlanNodeId;
      readonly images?: readonly Attachment[];
      readonly sourceRefs?: PlanNodeSourceRefs;
      readonly sourceMaterials?: readonly AssistantSourceMaterialItem[];
      readonly draftFlowOnly?: true;
      readonly intent?: AssistantIntent;
      readonly entry?: 'conversation' | 'selection';
    }
  | {
      readonly kind: 'abort_assistant_planner';
      readonly planId: PlanId;
      readonly anchorNodeId?: PlanNodeId;
      readonly rootNodeId?: PlanNodeId;
      readonly requestSeq: number;
    }
  | {
      readonly kind: 'spawn_run';
      readonly planId: PlanId;
      readonly planNodeId: PlanNodeId;
      readonly title: string;
      readonly goal: string;
      readonly agentId?: AgentId;
      readonly workspaceId?: WorkspaceId;
      readonly images?: readonly Attachment[];
      readonly dispatchKey?: string;
    }
  | {
      readonly kind: 'execute_branch_fork';
      readonly planId: PlanId;
      readonly planNodeId: PlanNodeId;
      readonly workspaceId?: WorkspaceId;
      readonly branchName?: string;
      readonly baseBranch?: string;
      readonly dispatchKey?: string;
    }
  | {
      readonly kind: 'execute_branch_merge';
      readonly planId: PlanId;
      readonly planNodeId: PlanNodeId;
      readonly workspaceId?: WorkspaceId;
      readonly targetBranch?: string;
      readonly style: 'merge' | 'squash' | 'ff_only';
      readonly releaseAfter: boolean;

      readonly dispatchKey?: string;
    }
  | {
      readonly kind: 'execute_lock_acquire';
      readonly planId: PlanId;
      readonly planNodeId: PlanNodeId;
      readonly workspaceId?: WorkspaceId;
      readonly lockIds: readonly string[];
      readonly dispatchKey?: string;
    }
  | {
      readonly kind: 'execute_lock_release';
      readonly planId: PlanId;
      readonly planNodeId: PlanNodeId;
      readonly workspaceId?: WorkspaceId;
      readonly lockIds?: readonly string[];
      readonly dispatchKey?: string;
    }
  | {
      readonly kind: 'release_plan_locks';
      readonly planId: PlanId;
      readonly planNodeId?: PlanNodeId;
    }
  | {
      readonly kind: 'reset_assistant_session';
      readonly planId: PlanId;
      readonly anchorNodeId?: PlanNodeId;
      readonly rootNodeId?: PlanNodeId;
    };

function makeEnv<E extends PlanEvent>(
  planId: PlanId,
  seq: number,
  ev: E,
  ctx: DecideContext,
): EventEnvelope<E['type'], E['payload']> {
  return {
    streamId: makeStreamId('plan', planId),
    seq,
    eventId: ctx.newId('event'),
    occurredAtMs: ctx.nowMs,
    type: ev.type,
    payload: ev.payload,
  };
}

function buildAssistantAbortedEvents(
  state: PlanState,
  startSeq: number,
  anchorNodeId: PlanNodeId | undefined,
  requestSeq: number,
  reqState: AssistantRequestState,
  reason: string | undefined,
  ctx: DecideContext,
): EventEnvelope<PlanEvent['type'], PlanEvent['payload']>[] {
  const out: EventEnvelope<PlanEvent['type'], PlanEvent['payload']>[] = [];
  let seq = startSeq;
  out.push(
    makeEnv(
      state.id,
      seq++,
      {
        type: 'plan.assistant_aborted',
        payload: {
          ...(anchorNodeId !== undefined ? { anchorNodeId } : {}),
          requestSeq,
          ...(reason !== undefined ? { reason } : {}),
        },
      },
      ctx,
    ),
  );
  const anchorNode = anchorNodeId ? state.nodes.find((n) => n.id === anchorNodeId) : undefined;
  if (anchorNode?.kind === 'planner' && anchorNode.status === 'running') {
    const prevStatus =
      reqState.status === 'running' || reqState.status === 'stopping'
        ? reqState.previousAnchorStatus
        : undefined;
    const prevSummary =
      reqState.status === 'running' || reqState.status === 'stopping'
        ? reqState.previousDeliverySummary
        : undefined;
    out.push(
      makeEnv(
        state.id,
        seq++,
        {
          type: 'plan.node_synced',
          payload: {
            planNodeId: anchorNode.id,
            // A planner started on creation was already running when its note was recorded.
            // Restoring that status would leave a spinner without a request. Pending can auto-run.
            nodeStatus: prevStatus === 'running' ? 'cancelled' : (prevStatus ?? 'pending'),
            deliverySummary: prevSummary ?? null,
          },
        },
        ctx,
      ),
    );
  }
  return out;
}

export function evaluateIsolationLatch(
  state: PlanState,
  target: CanvasIsolation,
  opts?: {
    readonly workspaceSupportsWorktree?: boolean;
    readonly hasDirtyOrLanding?: 'clean' | 'dirty_unlanded' | 'landing_or_conflict';
    readonly confirmDiscard?: boolean;
  },
): { readonly latch: IsolationLatch; readonly allowed: boolean; readonly reason?: string } {
  if (opts?.workspaceSupportsWorktree === false && (target === 'shared' || target === 'parallel')) {
    return { latch: 'red', allowed: false, reason: 'Workspace does not support worktree isolation' };
  }
  if (opts?.hasDirtyOrLanding === 'landing_or_conflict') {
    return { latch: 'red', allowed: false, reason: 'Active lease is landing or in conflict' };
  }
  const activeParallelBranches = state.nodes.filter(
    (n) => n.kind === 'work' && !n.draft && (n.status === 'running' || n.status === 'completed'),
  ).length;
  if (
    opts?.hasDirtyOrLanding === 'dirty_unlanded' ||
    (state.canvasIsolation === 'parallel' && target === 'shared' && activeParallelBranches > 1)
  ) {
    if (opts?.confirmDiscard) {
      return { latch: 'yellow', allowed: true };
    }
    return {
      latch: 'yellow',
      allowed: false,
      reason: 'Unlanded or multiple parallel branches exist; confirm archive/discard before switching',
    };
  }
  return { latch: 'green', allowed: true };
}

function mergeWorkExecutionSettings(
  base: WorkExecutionSettings,
  patch?: Partial<WorkExecutionSettings>,
  overrides?: Partial<WorkExecutionSettings>,
): WorkExecutionSettings {
  const extraFacets =
    overrides?.extraFacets !== undefined
      ? overrides.extraFacets
      : patch?.extraFacets !== undefined
        ? patch.extraFacets
        : base.extraFacets;
  const topologyEditAssist =
    overrides?.topologyEditAssist ?? patch?.topologyEditAssist ?? base.topologyEditAssist ?? 'off';
  const manualDrag = overrides?.manualDrag ?? patch?.manualDrag ?? base.manualDrag ?? false;
  return {
    maxConcurrentWorks: patch?.maxConcurrentWorks ?? base.maxConcurrentWorks ?? 10,
    maxRelayRounds: patch?.maxRelayRounds ?? base.maxRelayRounds ?? 20,
    recovery:
      overrides?.recovery ?? patch?.recovery ?? base.recovery ?? DEFAULT_WORK_EXECUTION_SETTINGS.recovery!,
    isolation: overrides?.isolation ?? patch?.isolation ?? base.isolation,
    lockPolicy: overrides?.lockPolicy ?? patch?.lockPolicy ?? base.lockPolicy,
    requiredLocks: overrides?.requiredLocks ?? patch?.requiredLocks ?? base.requiredLocks,
    landingMode: overrides?.landingMode ?? patch?.landingMode ?? base.landingMode,
    gatePolicy: overrides?.gatePolicy ?? patch?.gatePolicy ?? base.gatePolicy,
    branchAssist: overrides?.branchAssist ?? patch?.branchAssist ?? base.branchAssist,
    joinAssist: overrides?.joinAssist ?? patch?.joinAssist ?? base.joinAssist,
    topologyEditAssist,
    manualDrag,
    autoConfirmDrafts: overrides?.autoConfirmDrafts ?? patch?.autoConfirmDrafts ?? base.autoConfirmDrafts,
    autoMergeToParentBranch:
      overrides?.autoMergeToParentBranch ??
      patch?.autoMergeToParentBranch ??
      base.autoMergeToParentBranch ??
      true,
    ...(extraFacets !== undefined ? { extraFacets } : {}),
  };
}

function collectChangedSettingsKeys(
  prev: WorkExecutionSettings,
  next: WorkExecutionSettings,
  prevWorkTypeId: string,
  nextWorkTypeId?: string,
): readonly string[] {
  const changed: string[] = [];
  if (nextWorkTypeId !== undefined && nextWorkTypeId !== prevWorkTypeId) changed.push('workTypeId');
  if (JSON.stringify(prev.recovery) !== JSON.stringify(next.recovery)) changed.push('recovery');
  if (prev.isolation !== next.isolation) changed.push('isolation');
  if (prev.lockPolicy !== next.lockPolicy) changed.push('lockPolicy');
  if (JSON.stringify(prev.requiredLocks) !== JSON.stringify(next.requiredLocks)) {
    changed.push('requiredLocks');
  }
  if (prev.landingMode !== next.landingMode) changed.push('landingMode');
  if (prev.gatePolicy !== next.gatePolicy) changed.push('gatePolicy');
  if (prev.maxConcurrentWorks !== next.maxConcurrentWorks) changed.push('maxConcurrentWorks');
  if (prev.maxRelayRounds !== next.maxRelayRounds) changed.push('maxRelayRounds');
  if (prev.branchAssist !== next.branchAssist) changed.push('branchAssist');
  if (prev.joinAssist !== next.joinAssist) changed.push('joinAssist');
  if ((prev.topologyEditAssist ?? 'off') !== (next.topologyEditAssist ?? 'off')) {
    changed.push('topologyEditAssist');
  }
  if (Boolean(prev.manualDrag) !== Boolean(next.manualDrag)) {
    changed.push('manualDrag');
  }
  if (prev.autoConfirmDrafts !== next.autoConfirmDrafts) changed.push('autoConfirmDrafts');
  if ((prev.autoMergeToParentBranch ?? true) !== (next.autoMergeToParentBranch ?? true)) {
    changed.push('autoMergeToParentBranch');
  }
  if (JSON.stringify(prev.extraFacets ?? {}) !== JSON.stringify(next.extraFacets ?? {})) {
    changed.push('extraFacets');
  }
  return changed;
}

function collectDraftDescendants(state: PlanState, rootNodeId: PlanNodeId): readonly PlanNodeId[] {
  const byId = new Map<PlanNodeId, PlanNode>(state.nodes.map((n) => [n.id, n]));
  const result: PlanNodeId[] = [];
  const visited = new Set<PlanNodeId>([rootNodeId]);
  const queue: PlanNodeId[] = [rootNodeId];

  while (queue.length > 0) {
    const cur = queue.shift()!;
    for (const edge of state.edges) {
      if (edge.from !== cur) continue;
      if (edge.kind !== 'branch' && edge.kind !== 'wait' && edge.kind !== 'land' && edge.kind !== 'sys')
        continue;
      if (visited.has(edge.to)) continue;
      const child = byId.get(edge.to);
      if (!child || child.kind === 'join' || !child.draft) continue;
      visited.add(child.id);
      result.push(child.id);
      queue.push(child.id);
    }
  }
  return result;
}

function hasCommittedBranchDescendants(state: PlanState, nodeId: PlanNodeId): boolean {
  const byId = new Map<PlanNodeId, PlanNode>(state.nodes.map((n) => [n.id, n]));
  return state.edges.some((edge) => {
    if (edge.from !== nodeId) return false;
    if (edge.kind !== 'branch' && edge.kind !== 'wait' && edge.kind !== 'land' && edge.kind !== 'sys')
      return false;
    const child = byId.get(edge.to);
    return Boolean(child && child.kind !== 'join' && !child.draft && child.status !== 'archived');
  });
}

function isAncestor(state: PlanState, maybeAncestorId: PlanNodeId, nodeId: PlanNodeId): boolean {
  if (maybeAncestorId === nodeId) return true;
  const visited = new Set<PlanNodeId>([nodeId]);
  const queue: PlanNodeId[] = [nodeId];
  while (queue.length > 0) {
    const cur = queue.shift()!;
    for (const edge of state.edges) {
      if (edge.from !== cur) continue;
      if (edge.to === maybeAncestorId) return true;
      if (!visited.has(edge.to)) {
        visited.add(edge.to);
        queue.push(edge.to);
      }
    }
  }
  return false;
}

function findParentNodeId(state: PlanState, nodeId: PlanNodeId): PlanNodeId | undefined {
  const incoming = state.edges.find(
    (e) =>
      e.to === nodeId && (e.kind === 'branch' || e.kind === 'wait' || e.kind === 'land' || e.kind === 'sys'),
  );
  if (incoming && state.nodes.some((n) => n.id === incoming.from)) {
    return incoming.from;
  }
  return undefined;
}

// A pending relay is not a draft. Only an unused terminal relay can disappear
// with its source, or be removed on its own if an older removal lost the source.
function isUnusedRelay(state: PlanState, node: PlanNode): boolean {
  return (
    node.kind === 'planner' &&
    !!node.relay &&
    node.status === 'pending' &&
    !node.dispatchKey &&
    !state.edges.some((e) => e.from === node.id || (e.to === node.id && e.from !== node.relay?.source)) &&
    !state.nodes.some(
      (n) =>
        n.relay?.source === node.id ||
        n.relayOwner === node.id ||
        (n.kind === 'join' && n.dependsOn.includes(node.id)) ||
        (n.kind === 'wait' && n.blocks.includes(node.id)),
    )
  );
}

function removeRelayEvent(state: PlanState, planNodeId: PlanNodeId, seq: number, ctx: DecideContext) {
  return makeEnv(
    state.id,
    seq,
    { type: 'plan.branch_removed', payload: { planNodeId, archived: false } },
    ctx,
  );
}

function buildDetachJoinEvents(
  state: PlanState,
  removedSet: ReadonlySet<PlanNodeId>,
  allowNonDraftDetach: boolean,
  ctx: DecideContext,
  startSeq: number,
  extraCascadeOut: PlanNodeId[],
): Result<readonly EventEnvelope<PlanEvent['type'], PlanEvent['payload']>[], StudioError> {
  const events: EventEnvelope<PlanEvent['type'], PlanEvent['payload']>[] = [];
  let seq = startSeq;
  const removedSources = new Set(removedSet);
  for (const n of state.nodes) {
    if (n.kind !== 'join') continue;
    const hit = n.dependsOn.some((dep) => removedSet.has(dep));
    if (!hit) continue;
    if (!n.draft && !allowNonDraftDetach) {
      const firstHit = n.dependsOn.find((dep) => removedSet.has(dep)) ?? n.id;
      return err(
        makeError(
          'PLAN_BRANCH_REFERENCED',
          `Branch "${firstHit}" is referenced by join "${n.id}"; patch or remove join first`,
        ),
      );
    }
    const remainingDeps = n.dependsOn.filter((dep) => !removedSet.has(dep));
    if (n.draft && remainingDeps.length === 0) {
      removedSources.add(n.id);
      events.push(
        makeEnv(state.id, seq++, { type: 'plan.join_removed', payload: { planNodeId: n.id } }, ctx),
      );
      for (const desc of collectDraftDescendants(state, n.id)) {
        removedSources.add(desc);
        extraCascadeOut.push(desc);
      }
    } else {
      const newEdges: PlanEdge[] = remainingDeps.map((dep) => ({
        id: ctx.newId('plan_edge'),
        from: dep,
        to: n.id,
        kind: 'join',
        draft: n.draft,
      }));
      events.push(
        makeEnv(
          state.id,
          seq++,
          {
            type: 'plan.join_patched',
            payload: { planNodeId: n.id, dependsOn: remainingDeps, newEdges },
          },
          ctx,
        ),
      );
    }
  }
  for (const node of state.nodes) {
    if (!node.relay || !removedSources.has(node.relay.source) || removedSources.has(node.id)) continue;
    if (!isUnusedRelay(state, node))
      return err(makeError('INVALID_STATE_TRANSITION', '来源仍有关联接力，请先处理接力及其下游再删除来源'));
    extraCascadeOut.push(node.id);
  }
  return ok(events);
}

function buildBranchRemoveEvents(
  state: PlanState,
  target: PlanNode,
  opts: { readonly archiveOnly?: boolean; readonly detachFromJoins?: boolean },
  ctx: DecideContext,
  startSeq: number,
): Result<readonly EventEnvelope<PlanEvent['type'], PlanEvent['payload']>[], StudioError> {
  if (target.kind === 'root') {
    return err(makeError('INVALID_STATE_TRANSITION', 'Cannot remove root node'));
  }

  if (target.draft) {
    const cascade = [...collectDraftDescendants(state, target.id)];
    const removedSet = new Set<PlanNodeId>([target.id, ...cascade]);
    const joinEventsRes = buildDetachJoinEvents(
      state,
      removedSet,
      Boolean(opts.detachFromJoins),
      ctx,
      startSeq,
      cascade,
    );
    if (!joinEventsRes.ok) return joinEventsRes;
    const seq = startSeq + joinEventsRes.value.length;
    return ok([
      ...joinEventsRes.value,
      makeEnv(
        state.id,
        seq,
        {
          type: 'plan.branch_removed',
          payload: {
            planNodeId: target.id,
            archived: false,
            ...(cascade.length > 0 ? { cascadeRemovedIds: cascade } : {}),
          },
        },
        ctx,
      ),
    ]);
  }

  const isRunningActive =
    target.kind === 'work' &&
    target.workId !== undefined &&
    target.status !== 'completed' &&
    target.status !== 'cancelled' &&
    target.status !== 'failed' &&
    target.status !== 'archived';
  const archived =
    !!target.well ||
    (opts.archiveOnly ?? (target.status === 'completed' || hasCommittedBranchDescendants(state, target.id)));
  const cascade = archived ? [] : [...collectDraftDescendants(state, target.id)];
  const removedSet = new Set<PlanNodeId>(archived ? [target.id] : [target.id, ...cascade]);

  if (!archived) {
    const joinEventsRes = buildDetachJoinEvents(
      state,
      removedSet,
      Boolean(opts.detachFromJoins),
      ctx,
      startSeq,
      cascade,
    );
    if (!joinEventsRes.ok) return joinEventsRes;
    const seq = startSeq + joinEventsRes.value.length;
    const cancelledWorkId = isRunningActive ? target.workId : undefined;
    const cancelledRunId = target.kind === 'run' && target.runId !== undefined ? target.runId : undefined;
    return ok([
      ...joinEventsRes.value,
      makeEnv(
        state.id,
        seq,
        {
          type: 'plan.branch_removed',
          payload: {
            planNodeId: target.id,
            archived: false,
            ...(cancelledWorkId !== undefined ? { cancelledWorkId } : {}),
            ...(cancelledRunId !== undefined ? { cancelledRunId } : {}),
            ...(target.nodeId !== undefined ? { nodeId: target.nodeId } : {}),
            ...(cascade.length > 0 ? { cascadeRemovedIds: cascade } : {}),
          },
        },
        ctx,
      ),
    ]);
  }

  // Latch: non-draft Join still blocks archive if requested without detachFromJoins?
  // Note: archiving preserves the node ID for audit/downstream, so only non-archived removal requires Join check.
  const cancelledWorkId = isRunningActive ? target.workId : undefined;
  const cancelledRunId =
    target.kind === 'run' &&
    target.runId !== undefined &&
    (target.status === 'running' || target.status === 'awaiting_approval')
      ? target.runId
      : undefined;
  return ok([
    makeEnv(
      state.id,
      startSeq,
      {
        type: 'plan.branch_removed',
        payload: {
          planNodeId: target.id,
          archived: true,
          ...(cancelledWorkId !== undefined ? { cancelledWorkId } : {}),
          ...(cancelledRunId !== undefined ? { cancelledRunId } : {}),
          ...(target.nodeId !== undefined ? { nodeId: target.nodeId } : {}),
        },
      },
      ctx,
    ),
  ]);
}

function buildForkAlternativeEvents(
  state: PlanState,
  target: PlanNode,
  opts: {
    readonly title?: string;
    readonly goal?: string;
    readonly kind?: 'work' | 'run' | 'wait';
    readonly agentId?: AgentId;
    readonly includeGate?: boolean;
    readonly cancelOriginal?: boolean;
    readonly draft?: boolean;
    readonly by: 'human' | 'assistant';
  },
  ctx: DecideContext,
  startSeq: number,
): Result<readonly EventEnvelope<PlanEvent['type'], PlanEvent['payload']>[], StudioError> {
  if (target.kind === 'root') {
    return err(makeError('INVALID_STATE_TRANSITION', 'Cannot fork alternative from root node'));
  }
  const parentId = findParentNodeId(state, target.id);
  const newKind: 'work' | 'run' | 'wait' =
    opts.kind ?? (target.kind === 'wait' ? 'wait' : target.kind === 'run' ? 'run' : 'work');
  const isDraft = opts.draft ?? true;
  const cnId = ctx.newId('plan_node');
  const newTitle = opts.title?.trim() || `${target.title} (备选)`;
  const newGoal = opts.goal ?? target.goal;
  const nodeId = target.nodeId ?? state.defaultNodeId;
  const workspaceId = target.workspaceId ?? state.defaultWorkspaceId;
  const agentId = opts.agentId ?? target.agentId;
  const includeGate =
    opts.includeGate !== undefined
      ? opts.includeGate
      : (target.includeGate ?? state.settings.gatePolicy === 'required');

  let newNode: PlanNode;
  if (newKind === 'wait') {
    newNode = {
      id: cnId,
      kind: 'wait',
      title: newTitle,
      ...(newGoal !== undefined ? { goal: newGoal } : {}),
      draft: isDraft,
      status: isDraft ? 'draft' : 'waiting',
      forkedFrom: target.id,
      ...(nodeId !== undefined ? { nodeId } : {}),
      ...(workspaceId !== undefined ? { workspaceId } : {}),
      waitArm: {
        waitId: `wait_${cnId}`,
        label: newTitle,
        reason: newGoal ?? 'External deliverable',
        status: 'armed',
      },
      blocks: [],
    };
  } else if (newKind === 'run') {
    newNode = {
      id: cnId,
      kind: 'run',
      title: newTitle,
      ...(newGoal !== undefined ? { goal: newGoal } : {}),
      draft: isDraft,
      status: isDraft ? 'draft' : 'pending',
      forkedFrom: target.id,
      ...(nodeId !== undefined ? { nodeId } : {}),
      ...(workspaceId !== undefined ? { workspaceId } : {}),
      ...(agentId !== undefined ? { agentId } : {}),
    };
  } else {
    newNode = {
      id: cnId,
      kind: 'work',
      title: newTitle,
      ...(newGoal !== undefined ? { goal: newGoal } : {}),
      draft: isDraft,
      status: isDraft ? 'draft' : 'pending',
      folded: true,
      forkedFrom: target.id,
      ...(nodeId !== undefined ? { nodeId } : {}),
      ...(workspaceId !== undefined ? { workspaceId } : {}),
      ...(agentId !== undefined ? { agentId } : {}),
      includeGate,
    };
  }

  const newEdge: PlanEdge | undefined = parentId
    ? {
        id: ctx.newId('plan_edge'),
        from: parentId,
        to: cnId,
        kind: newKind === 'wait' ? 'wait' : 'branch',
        draft: isDraft,
      }
    : undefined;

  const markSuperseded = opts.cancelOriginal ?? target.status !== 'completed';
  const prunedDrafts = markSuperseded ? [...collectDraftDescendants(state, target.id)] : [];
  const prunedSet = new Set<PlanNodeId>(prunedDrafts);
  const joinEventsRes =
    prunedDrafts.length > 0
      ? buildDetachJoinEvents(state, prunedSet, true, ctx, startSeq, prunedDrafts)
      : ok([] as readonly EventEnvelope<PlanEvent['type'], PlanEvent['payload']>[]);
  if (!joinEventsRes.ok) return joinEventsRes;

  const seq = startSeq + joinEventsRes.value.length;
  const cancelledWorkId =
    markSuperseded &&
    target.kind === 'work' &&
    target.workId !== undefined &&
    target.status !== 'completed' &&
    target.status !== 'cancelled' &&
    target.status !== 'failed' &&
    target.status !== 'archived'
      ? target.workId
      : undefined;
  const cancelledRunId =
    markSuperseded && target.kind === 'run' && !['completed', 'archived'].includes(target.status)
      ? target.runId
      : undefined;

  const forked = (node: PlanNode) =>
    makeEnv(
      state.id,
      seq,
      {
        type: 'plan.branch_forked',
        payload: {
          originalNodeId: target.id,
          markSuperseded,
          ...(cancelledRunId !== undefined ? { cancelledRunId } : {}),
          ...(cancelledWorkId !== undefined ? { cancelledWorkId } : {}),
          ...(target.nodeId !== undefined ? { originalNodeRemoteId: target.nodeId } : {}),
          ...(prunedDrafts.length > 0 ? { prunedDraftIds: prunedDrafts } : {}),
          newNode: node,
          ...(newEdge ? { newEdge } : {}),
          by: opts.by,
        },
      },
      ctx,
    );
  let event = forked(newNode);
  let after = state;
  for (const e of [...joinEventsRes.value, event]) after = evolvePlan(after, e);
  // This event starts the node itself. The key keeps the slot refill from starting it twice.
  if (
    after.status === 'active' &&
    newNode.kind === 'work' &&
    !newNode.draft &&
    !isBlockedByUnfedWait(after, newNode.id) &&
    areUpstreamParentsReady(after, newNode.id)
  )
    event = forked({ ...newNode, dispatchKey: ctx.newId('event') });
  return ok([...joinEventsRes.value, event]);
}

function areJoinDependenciesReady(state: PlanState, joinNode: Extract<PlanNode, { kind: 'join' }>): boolean {
  if (joinNode.dependsOn.length === 0) return false;
  return joinNode.dependsOn.every((depId) => {
    const dep = state.nodes.find((n) => n.id === depId);
    return dep !== undefined && isValidJoinDependencyNode(dep) && isUpstreamPlanNodeReady(dep);
  });
}

function isBlockedByUnfedWait(state: PlanState, nodeId: PlanNodeId): boolean {
  return state.nodes.some(
    (n) =>
      n.kind === 'wait' &&
      n.status !== 'completed' &&
      n.blocks.includes(nodeId) &&
      !state.nodes.some((t) => t.id === nodeId && t.repairOf === n.id),
  );
}

function areUpstreamParentsReady(state: PlanState, nodeId: PlanNodeId): boolean {
  const repairId = state.nodes.find((n) => n.id === nodeId)?.repairId;
  if (
    repairId &&
    state.recoveries?.some(
      (r) => r.confirmedRepairId === repairId && ['cancelled', 'paused'].includes(r.phase.status),
    )
  )
    return false;
  const incoming = state.edges.filter((e) => e.to === nodeId && e.kind !== 'join');
  for (const e of incoming) {
    const parent = state.nodes.find((n) => n.id === e.from);
    if (
      e.kind === 'repair' &&
      parent &&
      failedSource(parent) &&
      state.nodes.some((n) => n.id === nodeId && n.repairOf === parent.id)
    )
      continue;
    if (!parent) continue;

    if (
      parent.kind === 'planner' &&
      parent.status === 'waiting' &&
      state.nodes.some((n) => n.id === nodeId && n.relayOwner === parent.id)
    )
      continue;
    if (parent.draft || !isUpstreamPlanNodeReady(parent)) {
      return false;
    }
  }
  return true;
}

function areLandDependenciesReady(state: PlanState, landNode: Extract<PlanNode, { kind: 'land' }>): boolean {
  const incoming = state.edges.filter((e) => e.to === landNode.id);
  const checkAllNonDescendantWorks = () => {
    const works = state.nodes.filter(
      (n) =>
        n.kind === 'work' &&
        !n.draft &&
        n.status !== 'archived' &&
        n.status !== 'superseded' &&
        !isAncestor(state, n.id, landNode.id),
    );
    return works.every(
      (w) =>
        w.status === 'completed' &&
        w.mergeStatus !== 'queued' &&
        w.mergeStatus !== 'merging' &&
        w.mergeStatus !== 'conflict',
    );
  };
  if (incoming.length === 0) {
    return checkAllNonDescendantWorks();
  }
  for (const e of incoming) {
    const parent = state.nodes.find((n) => n.id === e.from);
    if (e.kind === 'repair' && parent && failedSource(parent) && landNode.repairOf === parent.id) continue;
    if (!parent) continue;
    if (parent.kind === 'root') {
      if (!checkAllNonDescendantWorks()) return false;
      continue;
    }
    if (parent.status !== 'completed') return false;
    if (
      parent.mergeStatus === 'queued' ||
      parent.mergeStatus === 'merging' ||
      parent.mergeStatus === 'conflict'
    ) {
      return false;
    }
  }
  return true;
}

function buildJoinAggregatedSummary(
  state: PlanState,
  joinNode: Extract<PlanNode, { kind: 'join' }>,
): { readonly deliverySummary: string; readonly artifactRefs: readonly ArtifactTransferRef[] } {
  const lines: string[] = [];
  const artifactRefs: ArtifactTransferRef[] = [];
  joinNode.dependsOn.forEach((depId, idx) => {
    const dep = state.nodes.find((n) => n.id === depId);
    const title = dep?.title ?? depId;
    const raw = (dep?.deliverySummary ?? '已完成').trim();
    const clipped = raw.length > 500 ? `${raw.slice(0, 500)}…` : raw || '已完成';
    lines.push(`${idx + 1}. 【${title}】：${clipped}`);
    if (dep?.artifactRefs) {
      artifactRefs.push(...dep.artifactRefs);
    }
  });
  return {
    deliverySummary: `已汇合上游 ${joinNode.dependsOn.length} 项任务：\n${lines.join('\n')}`,
    artifactRefs,
  };
}

function isUnblockedByCompletedIds(
  state: PlanState,
  nodeId: PlanNodeId,
  completedIds: ReadonlySet<PlanNodeId>,
): boolean {
  if (completedIds.has(nodeId)) return true;
  const pending = state.nodes.find((n) => n.id === nodeId);
  if (
    pending &&
    (pending.kind === 'work' || pending.kind === 'run') &&
    !pending.dispatchKey &&
    pending.status === 'pending'
  )
    return true;
  if (completedIds.size === 0) return false;
  if (state.edges.some((e) => e.to === nodeId && completedIds.has(e.from))) {
    return true;
  }
  return state.nodes.some((n) => n.kind === 'wait' && completedIds.has(n.id) && n.blocks.includes(nodeId));
}
function isUnexecuted(state: PlanState, id: PlanNodeId) {
  return state.nodes.some(
    (n) => n.id === id && (n.draft || n.status === 'pending' || n.status === 'waiting') && !n.dispatchKey,
  );
}
export function failedAttempt(state: PlanState, n: PlanNode) {
  return {
    attemptId: (n.dispatchKey ?? `${n.id}-${n.failedAttempts?.length ?? 0}`) as AttemptId,
    failedAtMs: n.failedAtMs ?? state.updatedAtMs,
    message:
      ('mergeErrorMessage' in n && n.mergeErrorMessage) ||
      ('errorMessage' in n && n.errorMessage) ||
      n.mergeErrorSummary ||
      ('preflight' in n && n.preflight?.blockerMessage) ||
      n.deliverySummary ||
      '执行失败',
    ...('workId' in n && n.workId ? { workId: n.workId } : {}),
    ...('runId' in n && n.runId ? { runId: n.runId } : {}),
    ...(n.failedLeaseId
      ? { leaseId: n.failedLeaseId }
      : 'leaseId' in n && n.leaseId
        ? { leaseId: n.leaseId }
        : {}),
    ...(n.artifactRefs ? { artifactRefs: n.artifactRefs } : {}),
    ...(n.deliverySummary ? { deliverySummary: n.deliverySummary } : {}),
    ...(n.dispatchKey ? { dispatchKey: n.dispatchKey } : {}),
    ...(n.mergeConflictFiles ? { conflictFiles: n.mergeConflictFiles } : {}),
  };
}

function countOccupiedSlots(state: PlanState) {
  return state.nodes.filter(
    (n) =>
      (n.kind === 'work' || n.kind === 'run') &&
      !n.draft &&
      (n.status === 'running' ||
        ((n.status === 'pending' || n.status === 'draft') && !!n.dispatchKey) ||
        n.status === 'awaiting_approval' ||
        n.status === 'waiting'),
  ).length;
}
function hasWorkSlot(state: PlanState) {
  return countOccupiedSlots(state) < (state.settings.maxConcurrentWorks ?? 10);
}
function validLimits(settings: Partial<WorkExecutionSettings>) {
  return [settings.maxConcurrentWorks, settings.maxRelayRounds].every(
    (x) => x === undefined || (Number.isSafeInteger(x) && x > 0),
  );
}

function buildReadyCascadeEvents(
  stateAfter: PlanState,
  ctx: DecideContext,
  startSeq: number,
  opts?: {
    readonly initialCompletedIds?: ReadonlySet<PlanNodeId>;
    readonly excludeWorkNodeIds?: ReadonlySet<PlanNodeId>;
  },
): readonly EventEnvelope<PlanEvent['type'], PlanEvent['payload']>[] {
  if (stateAfter.status !== 'active') return [];
  const events: EventEnvelope<PlanEvent['type'], PlanEvent['payload']>[] = [];
  const completedIds = new Set<PlanNodeId>(opts?.initialCompletedIds);
  const nodeIds = new Set(stateAfter.nodes.map((n) => n.id));
  let cur = stateAfter;
  let seq = startSeq;
  for (let iter = 0; iter < cur.nodes.length + 2; iter++) {
    let progressed = false;
    for (const relay of cur.nodes) {
      if (relay.kind !== 'planner' || relay.status !== 'waiting') continue;
      const children = cur.nodes.filter((n) => n.relayOwner === relay.id);
      if (!children.length || !children.every((n) => !n.draft && isUpstreamPlanNodeReady(n))) continue;
      const published = relay.subPlan ? children.filter((n) => n.publishOutput) : children;
      const done = makeEnv(
        cur.id,
        seq++,
        {
          type: 'plan.node_synced',
          payload: {
            planNodeId: relay.id,
            nodeStatus: 'completed',
            deliverySummary: [
              relay.deliverySummary,
              ...published
                .filter((n) => n.kind !== 'join' && n.deliverySummary)
                .map((n) => n.title + '：' + n.deliverySummary),
            ]
              .filter(Boolean)
              .join('\n'),
            artifactRefs: published.flatMap((n) =>
              n.kind === 'join'
                ? []
                : (n.artifactRefs ?? []).map((f) =>
                    n.publishedStep && f.deliverySlot
                      ? {
                          ...f,
                          deliverySlot: publishedSlotId(n.publishedStep, f.deliverySlot),
                          deliveryRound: (relay.failedAttempts?.length ?? 0) + 1,
                        }
                      : f,
                  ),
            ),
          },
        },
        ctx,
      );
      events.push(done);
      cur = evolvePlan(cur, done);
      completedIds.add(relay.id);
      progressed = true;
    }
    for (const n of cur.nodes) {
      if (
        n.relay &&
        (!nodeIds.has(n.relay.source) || (cur.relayRounds ?? 0) >= (cur.settings.maxRelayRounds ?? 20))
      )
        continue;
      if ((n.kind === 'work' || n.kind === 'run') && (n.dispatchKey || !hasWorkSlot(cur))) continue;
      if (
        n.kind === 'join' &&
        !n.draft &&
        (n.status === 'pending' || n.status === 'waiting') &&
        areJoinDependenciesReady(cur, n)
      ) {
        const agg = buildJoinAggregatedSummary(cur, n);
        const ev = makeEnv(
          cur.id,
          seq++,
          {
            type: 'plan.join_completed',
            payload: {
              planNodeId: n.id,
              deliverySummary: agg.deliverySummary,
              ...(agg.artifactRefs.length > 0 ? { artifactRefs: agg.artifactRefs } : {}),
            },
          },
          ctx,
        );
        events.push(ev);
        cur = evolvePlan(cur, ev);
        completedIds.add(n.id);
        progressed = true;
      } else if (
        n.kind === 'land' &&
        !n.draft &&
        n.status === 'pending' &&
        !isBlockedByUnfedWait(cur, n.id) &&
        areLandDependenciesReady(cur, n)
      ) {
        const ev = makeEnv(
          cur.id,
          seq++,
          { type: 'plan.node_ready', payload: { planNodeId: n.id, dispatchKey: ctx.newId('event') } },
          ctx,
        );
        events.push(ev);
        cur = evolvePlan(cur, ev);
        progressed = true;
      } else if (
        n.kind === 'branch_merge' &&
        !n.draft &&
        n.status === 'pending' &&
        !isBlockedByUnfedWait(cur, n.id) &&
        areUpstreamParentsReady(cur, n.id)
      ) {
        const ev = makeEnv(
          cur.id,
          seq++,
          { type: 'plan.node_ready', payload: { planNodeId: n.id, dispatchKey: ctx.newId('event') } },

          ctx,
        );
        events.push(ev);
        cur = evolvePlan(cur, ev);
        progressed = true;
      } else if (
        (n.kind === 'lock_acquire' || n.kind === 'lock_release') &&
        !n.draft &&
        n.status === 'pending' &&
        !opts?.excludeWorkNodeIds?.has(n.id) &&
        !isBlockedByUnfedWait(cur, n.id) &&
        areUpstreamParentsReady(cur, n.id) &&
        isUnblockedByCompletedIds(cur, n.id, completedIds)
      ) {
        const ev = makeEnv(
          cur.id,
          seq++,
          { type: 'plan.node_ready', payload: { planNodeId: n.id, dispatchKey: ctx.newId('event') } },
          ctx,
        );
        events.push(ev);
        cur = evolvePlan(cur, ev);
        progressed = true;
      } else if (
        n.kind === 'branch_fork' &&
        !n.draft &&
        n.status === 'pending' &&
        !n.leaseId &&
        !opts?.excludeWorkNodeIds?.has(n.id) &&
        !isBlockedByUnfedWait(cur, n.id) &&
        areUpstreamParentsReady(cur, n.id) &&
        isUnblockedByCompletedIds(cur, n.id, completedIds)
      ) {
        const ev = makeEnv(
          cur.id,
          seq++,
          { type: 'plan.node_ready', payload: { planNodeId: n.id, dispatchKey: ctx.newId('event') } },
          ctx,
        );
        events.push(ev);
        cur = evolvePlan(cur, ev);
        progressed = true;
      } else if (
        (n.kind === 'run' || (n.kind === 'planner' && Boolean(n.goal?.trim() || n.failedAttempts?.length))) &&
        !n.draft &&
        n.status === 'pending' &&
        (n.kind === 'planner' || !n.runId) &&
        !opts?.excludeWorkNodeIds?.has(n.id) &&
        !isBlockedByUnfedWait(cur, n.id) &&
        areUpstreamParentsReady(cur, n.id) &&
        isUnblockedByCompletedIds(cur, n.id, completedIds)
      ) {
        const ev = makeEnv(
          cur.id,
          seq++,
          { type: 'plan.node_ready', payload: { planNodeId: n.id, dispatchKey: ctx.newId('event') } },
          ctx,
        );
        events.push(ev);
        cur = evolvePlan(cur, ev);
        if (n.kind === 'planner') {
          const chat = makeEnv(
            cur.id,
            seq++,
            {
              type: 'plan.timeline_appended',
              payload: {
                entry: {
                  kind: 'note',
                  by: 'human',
                  at: ctx.nowMs,
                  text: n.goal?.trim() || n.title,
                  anchorNodeId: n.id,
                  intent: 'task',
                },
              },
            },
            ctx,
          );
          events.push(chat);
          cur = evolvePlan(cur, chat);
        }
        progressed = true;
      } else if (
        n.kind === 'work' &&
        !n.draft &&
        n.status === 'pending' &&
        !n.workId &&
        !opts?.excludeWorkNodeIds?.has(n.id) &&
        !isBlockedByUnfedWait(cur, n.id) &&
        areUpstreamParentsReady(cur, n.id) &&
        isUnblockedByCompletedIds(cur, n.id, completedIds)
      ) {
        const ev = makeEnv(
          cur.id,
          seq++,
          { type: 'plan.node_ready', payload: { planNodeId: n.id, dispatchKey: ctx.newId('event') } },
          ctx,
        );
        events.push(ev);
        cur = evolvePlan(cur, ev);
        progressed = true;
      }
    }
    if (!progressed) break;
  }
  return events;
}

function buildSpawnWorkEffectForNode(
  stateAfter: PlanState,
  node: Extract<PlanNode, { kind: 'work' }>,
): PlanEffect {
  const wsId = node.workspaceId ?? stateAfter.defaultWorkspaceId;
  const nodeId = node.nodeId ?? stateAfter.defaultNodeId;
  return {
    kind: 'spawn_work',
    planId: stateAfter.id,
    planNodeId: node.id,
    title: node.title,
    goal: node.goal ?? node.title,
    source: node.inlineFlow
      ? { kind: 'inline', profile: node.inlineFlow.profile }
      : node.flowId
        ? {
            kind: 'template',
            flowId: node.flowId,
            version: '1',
            profile: node.templateSnapshot?.profile ?? 'canvas',
          }
        : { kind: 'inline', profile: 'linear' },
    ...(node.inlineFlow ? { inlineFlow: node.inlineFlow } : {}),
    ...(node.flowId !== undefined ? { flowId: node.flowId } : {}),
    ...(node.executionMode !== undefined ? { executionMode: node.executionMode } : {}),
    agentId: node.agentId ?? asAgentId('developer'),
    ...(node.includeGate !== undefined ? { includeGate: node.includeGate } : {}),
    ...(wsId !== undefined ? { workspaceId: wsId } : {}),
    ...(nodeId !== undefined ? { nodeId } : {}),
    canvasIsolation: stateAfter.canvasIsolation,
    ...(node.dispatchKey !== undefined ? { dispatchKey: node.dispatchKey } : {}),
  };
}

function buildSpawnRunEffectForNode(
  stateAfter: PlanState,
  node: Extract<PlanNode, { kind: 'run' }>,
): PlanEffect {
  const wsId = node.workspaceId ?? stateAfter.defaultWorkspaceId;
  return {
    kind: 'spawn_run',
    planId: stateAfter.id,
    planNodeId: node.id,
    title: node.title,
    goal: node.goal ?? node.title,
    ...(node.agentId !== undefined ? { agentId: node.agentId } : {}),
    ...(wsId !== undefined ? { workspaceId: wsId } : {}),
    ...(node.initialImages && node.initialImages.length > 0 ? { images: node.initialImages } : {}),
    ...(node.dispatchKey !== undefined ? { dispatchKey: node.dispatchKey } : {}),
  };
}

function buildBranchForkEffectForNode(
  stateAfter: PlanState,
  node: Extract<PlanNode, { kind: 'branch_fork' }>,
): PlanEffect {
  const wsId = node.workspaceId ?? stateAfter.defaultWorkspaceId;
  return {
    kind: 'execute_branch_fork',
    planId: stateAfter.id,
    planNodeId: node.id,
    ...(wsId !== undefined ? { workspaceId: wsId } : {}),
    ...(node.branchName !== undefined ? { branchName: node.branchName } : {}),
    ...(node.baseBranch !== undefined ? { baseBranch: node.baseBranch } : {}),
    ...(node.dispatchKey !== undefined ? { dispatchKey: node.dispatchKey } : {}),
  };
}

function buildExecuteMergeEffectForNode(
  stateAfter: PlanState,
  node: Extract<PlanNode, { kind: 'branch_merge' }>,
): PlanEffect {
  const wsId = node.workspaceId ?? stateAfter.defaultWorkspaceId;
  const targetBranch = node.targetBranch;
  return {
    kind: 'execute_branch_merge',
    planId: stateAfter.id,
    planNodeId: node.id,
    ...(wsId !== undefined ? { workspaceId: wsId } : {}),
    ...(targetBranch !== undefined ? { targetBranch } : {}),
    style: node.landingStyle ?? 'squash',
    releaseAfter: node.releaseAfter ?? true,

    ...(node.dispatchKey !== undefined ? { dispatchKey: node.dispatchKey } : {}),
  };
}

function buildLockAcquireEffectForNode(
  stateAfter: PlanState,
  node: Extract<PlanNode, { kind: 'lock_acquire' }>,
): PlanEffect {
  const wsId = node.workspaceId ?? stateAfter.defaultWorkspaceId;
  return {
    kind: 'execute_lock_acquire',
    planId: stateAfter.id,
    planNodeId: node.id,
    ...(wsId !== undefined ? { workspaceId: wsId } : {}),
    lockIds: node.lockIds,
    ...(node.dispatchKey !== undefined ? { dispatchKey: node.dispatchKey } : {}),
  };
}

function buildLockReleaseEffectForNode(
  stateAfter: PlanState,
  node: Extract<PlanNode, { kind: 'lock_release' }>,
): PlanEffect {
  const wsId = node.workspaceId ?? stateAfter.defaultWorkspaceId;
  return {
    kind: 'execute_lock_release',
    planId: stateAfter.id,
    planNodeId: node.id,
    ...(wsId !== undefined ? { workspaceId: wsId } : {}),
    ...(node.lockIds !== undefined ? { lockIds: node.lockIds } : {}),
    ...(node.dispatchKey !== undefined ? { dispatchKey: node.dispatchKey } : {}),
  };
}

function editIncomingEdges(
  state: PlanState,
  target: PlanNode,
  change: EventEnvelope<PlanEvent['type'], PlanEvent['payload']>,
  ctx: DecideContext,
) {
  if (!canEditPlanIncomingEdges(target)) {
    return err(makeError('INVALID_STATE_TRANSITION', '目标节点当前状态不允许增删入线'));
  }
  if (target.status !== 'pending') return ok([change]);

  // Only new manual edits revoke confirmation. Replaying old edge events must preserve execution history.
  const redraft = makeEnv(
    state.id,
    change.seq + 1,
    {
      type: 'plan.subgraph_redrafted',
      payload: {
        planId: state.id,
        planNodeId: target.id,
        seenSeq: change.seq,
        nodeIds: [target.id],
        edgeIds: [],
        junctionNodeIds: [],
        requiresConfirmation: false,
      },
    },
    ctx,
  );
  return ok([change, redraft]);
}

function attachRelayChain(
  state: PlanState,
  initial: PlanNodeId,
  chain: readonly RelaySettings[],
  ctx: DecideContext,
): Result<readonly EventEnvelope<PlanEvent['type'], PlanEvent['payload']>[], StudioError> {
  const events = [];
  let cur = state;
  let source = initial;
  for (const relay of chain) {
    const attached = planDecider.decide(
      cur,
      {
        source: 'command',
        command: { type: 'plan.branch_patch', planId: cur.id, planNodeId: source, relay },
      },
      ctx,
    );
    if (!attached.ok) return attached;
    for (const event of attached.value) {
      events.push(event);
      cur = evolvePlan(cur, event);
    }
    const next = cur.nodes.find((n) => n.relay?.source === source);
    if (!next) return err(makeError('INVALID_STATE_TRANSITION', '无法创建接力'));
    source = next.id;
  }
  return ok(events);
}

const planRules: Decider<
  PlanState,
  PlanInput,
  EventEnvelope<PlanEvent['type'], PlanEvent['payload']>,
  PlanEffect
> = {
  initial: initialPlanState,

  decide(
    state,
    input,
    ctx,
  ): Result<readonly EventEnvelope<PlanEvent['type'], PlanEvent['payload']>[], StudioError> {
    if (input.source === 'command') {
      const original = input.command;
      const successor = (id: PlanNodeId) => {
        let tail = id;
        const seen = new Set<PlanNodeId>();
        while (!seen.has(tail)) {
          seen.add(tail);
          const next = state.nodes.find((n) => n.relay?.source === tail);
          if (!next) break;
          tail = next.id;
        }
        return tail;
      };
      const cmd =
        original.type === 'plan.edge_add'
          ? { ...original, fromNodeId: successor(original.fromNodeId) }
          : (original.type === 'plan.join_add' || original.type === 'plan.join_patch') && original.dependsOn
            ? { ...original, dependsOn: [...new Set(original.dependsOn.map(successor))] }
            : original;

      if (
        (cmd.type === 'plan.create' || cmd.type === 'plan.set_settings') &&
        cmd.settings?.recovery !== undefined &&
        !isRecoveryPolicy(cmd.settings.recovery)
      )
        return err(makeError('RECOVERY_POLICY_INVALID', '恢复策略、范围或次数无效'));
      const changed = (record: PlanRecovery) =>
        makeEnv(state.id, state.lastSeq + 1, { type: 'plan.recovery_changed', payload: record }, ctx);
      if (
        cmd.type === 'plan.recovery_reset' ||
        cmd.type === 'plan.recovery_cancel' ||
        cmd.type === 'plan.recovery_dismiss'
      ) {
        const rec = state.recoveries?.find((r) => r.id === cmd.recoveryId);
        if (
          !rec ||
          cmd.seenSeq !== state.lastSeq ||
          rec.phase.status === 'succeeded' ||
          rec.phase.status === 'superseded'
        )
          return err(makeError('INVALID_STATE_TRANSITION', '恢复记录已变化'));
        if (cmd.type === 'plan.recovery_dismiss' && rec.phase.status === 'running')
          return err(makeError('INVALID_STATE_TRANSITION', '执行期间请使用取消修复'));
        if (cmd.type === 'plan.recovery_reset') {
          if (rec.phase.status !== 'paused' && rec.phase.status !== 'cancelled')
            return err(makeError('RECOVERY_ALREADY_ACTIVE', '请先停止当前修复'));
          if (!validSources(state, rec, failedAttempt))
            return err(makeError('RECOVERY_SOURCE_STALE', '失败来源已改变，请重试当前失败节点'));
          const pending = state.repairs?.find((d) => d.recoveryId === rec.id);
          const reset = changed({ ...rec, attemptsUsed: 0, phase: { status: 'waiting_upstreams' } });
          if (!pending) return ok([reset]);
          return ok([
            reset,
            makeEnv(
              state.id,
              reset.seq + 1,
              { type: 'plan.repair_dismissed', payload: { repairId: pending.id } },
              ctx,
            ),
          ]);
        }

        const event = changed({
          ...rec,
          phase:
            cmd.type === 'plan.recovery_cancel'
              ? { status: 'cancelled' }
              : { status: 'paused', reason: 'dismissed' },
        });
        if ('repairId' in rec.phase && rec.phase.status !== 'running')
          return ok([
            event,
            makeEnv(
              state.id,
              event.seq + 1,
              { type: 'plan.repair_dismissed', payload: { repairId: rec.phase.repairId } },
              ctx,
            ),
          ]);
        return ok([event]);
      }
      if (cmd.type === 'plan.create') {
        if (state.lastSeq > 0) {
          return err(makeError('INVALID_STATE_TRANSITION', `Plan "${state.id}" already exists`));
        }
        if (cmd.settings && !validLimits(cmd.settings))
          return err(makeError('INVALID_COMMAND_PAYLOAD', '并发和接力次数必须为正整数'));
        const planId = cmd.planId ?? ctx.newId('plan');
        const workTypeId = cmd.workTypeId ?? 'code-feature';
        const settings = mergeWorkExecutionSettings(DEFAULT_WORK_EXECUTION_SETTINGS, cmd.settings, {
          ...(cmd.canvasIsolation !== undefined ? { isolation: cmd.canvasIsolation } : {}),
          ...(cmd.branchAssist !== undefined ? { branchAssist: cmd.branchAssist } : {}),
          ...(cmd.joinAssist !== undefined ? { joinAssist: cmd.joinAssist } : {}),
        });
        return ok([
          makeEnv(
            planId,
            1,
            {
              type: 'plan.created',
              payload: {
                planId,
                scope: cmd.scope,
                brief: {
                  title: cmd.title,
                  goal: cmd.goal,
                  ...(cmd.constraints !== undefined ? { constraints: cmd.constraints } : {}),
                  revision: 1,
                },
                workTypeId,
                settings,
                canvasIsolation: settings.isolation,
                ...(cmd.defaultNodeId !== undefined ? { defaultNodeId: cmd.defaultNodeId } : {}),
                ...(cmd.defaultWorkspaceId !== undefined
                  ? { defaultWorkspaceId: cmd.defaultWorkspaceId }
                  : cmd.scope.kind === 'workspace'
                    ? { defaultWorkspaceId: cmd.scope.workspaceId }
                    : {}),
                branchAssist: settings.branchAssist,
                joinAssist: settings.joinAssist,
              },
            },
            ctx,
          ),
        ]);
      }

      if (cmd.type === 'plan.claim_handoff' && state.lastSeq === 0) {
        const planId = cmd.planId ?? ctx.newId('plan');
        const handoffNodeId = ctx.newId('plan_node');
        const wsId = cmd.workspaceId;
        const created = planDecider.decide(
          state,
          {
            source: 'command',
            command: {
              type: 'plan.create',
              planId,
              scope: wsId ? { kind: 'workspace', workspaceId: wsId } : { kind: 'global' },
              title: cmd.title ?? 'Claimed Handoff Plan',
              goal: cmd.goal ?? 'Continue from chat handoff',
              ...(cmd.workspaceDefaults ? { settings: cmd.workspaceDefaults } : {}),
              ...(cmd.nodeId !== undefined ? { defaultNodeId: cmd.nodeId } : {}),
            },
          },
          ctx,
        );
        if (!created.ok) return created;
        const claimed = makeEnv(
          planId,
          2,
          {
            type: 'plan.handoff_claimed',
            payload: {
              runId: cmd.runId,
              ...(cmd.draftWorkId !== undefined ? { draftWorkId: cmd.draftWorkId } : {}),
              planNodeId: handoffNodeId,
              title: cmd.title ?? 'Handoff Branch',
              ...(cmd.nodeId !== undefined ? { nodeId: cmd.nodeId } : {}),
              ...(wsId !== undefined ? { workspaceId: wsId } : {}),
            },
          },
          ctx,
        );
        return ok([...created.value, claimed]);
      }

      if (state.lastSeq === 0) {
        return err(makeError('PLAN_NOT_FOUND', 'Plan not found'));
      }

      if (
        (cmd.type === 'plan.close' ||
          cmd.type === 'plan.branch_confirm' ||
          cmd.type === 'plan.branch_patch' ||
          cmd.type === 'plan.branch_add') &&
        cmd.expectedSeq !== undefined &&
        cmd.expectedSeq !== state.lastSeq
      )
        return err(makeError('STALE_VIEW', '规划状态已变化，请刷新后重新核对'));
      const wishProblem = wishCommandProblem(state, cmd);
      if (wishProblem) return err(makeError('INVALID_STATE_TRANSITION', wishProblem));
      if (cmd.type === 'plan.branch_remove' && state.nodes.find((n) => n.id === cmd.planNodeId)?.wishTree)
        return err(makeError('INVALID_STATE_TRANSITION', '请在愿望节点上确认删除整棵许愿树'));
      if (cmd.type === 'plan.completed_node_delete') {
        if (cmd.by !== 'human') return err(makeError('FORBIDDEN', '仅允许用户确认删除节点'));
        if (cmd.expectedSeq !== state.lastSeq)
          return err(makeError('STALE_VIEW', '规划状态已变化，请重新确认删除范围'));
        const removal = wishTreeRemoval(state, cmd.planNodeId);
        if (typeof removal === 'string') return err(makeError('INVALID_STATE_TRANSITION', removal));
        if (removal) return ok([wishEvent(state, removal, ctx)]);
        const { preview, cascadeRemovedIds } = completedNodeDeleteScope(
          state,
          cmd.planNodeId,
          cmd.busyNodeIds,
        );
        if (preview.status !== 'allowed')
          return err(makeError('INVALID_STATE_TRANSITION', preview.message, { reason: preview.status }));
        return ok([
          makeEnv(
            state.id,
            state.lastSeq + 1,
            {
              type: 'plan.branch_removed',
              payload: { planNodeId: cmd.planNodeId, archived: false, cascadeRemovedIds },
            },
            ctx,
          ),
        ]);
      }

      if (cmd.type === 'plan.update_meta') {
        let nextTitle: string | undefined;
        if (cmd.title !== undefined) {
          const norm = normalizeTaskTitle(cmd.title);
          if (norm === null) {
            return err(makeError('INVALID_COMMAND_PAYLOAD', 'Plan title cannot be empty'));
          }
          nextTitle = norm;
        }
        const nextTags = cmd.tags !== undefined ? normalizeTaskTags(cmd.tags) : undefined;
        const nextPinnedAt =
          cmd.pinned === true ? (state.pinnedAtMs ?? ctx.nowMs) : cmd.pinned === false ? null : undefined;
        return ok([
          makeEnv(
            state.id,
            state.lastSeq + 1,
            {
              type: 'plan.meta_updated',
              payload: {
                ...(nextTitle !== undefined ? { title: nextTitle } : {}),
                ...(cmd.pinned !== undefined ? { pinned: cmd.pinned } : {}),
                ...(nextPinnedAt !== undefined ? { pinnedAtMs: nextPinnedAt } : {}),
                ...(nextTags !== undefined ? { tags: nextTags } : {}),
              },
            },
            ctx,
          ),
        ]);
      }

      if (
        (state.status === 'done' &&
          !['plan.node_retry', 'plan.repair_confirm', 'assistant.chat'].includes(cmd.type)) ||
        state.status === 'cancelled'
      ) {
        return err(makeError('PLAN_ALREADY_TERMINAL', `Plan "${state.id}" is ${state.status}`));
      }
      switch (cmd.type) {
        case 'plan.subgraph_redraft': {
          const preview = redraftScope(state, cmd.planNodeId, cmd.heldLockNodeIds);
          if (!preview.nodeIds.length)
            return err(makeError('INVALID_STATE_TRANSITION', '节点已开始执行，无法转为草稿'));
          if (
            cmd.seenSeq !== state.lastSeq ||
            !Array.isArray(cmd.confirmedNodeIds) ||
            preview.nodeIds.length !== new Set(cmd.confirmedNodeIds).size ||
            preview.nodeIds.some((id) => !cmd.confirmedNodeIds.includes(id))
          )
            return err(makeError('STALE_VIEW', '规划状态已变化，请重新确认影响范围'));
          return ok([
            makeEnv(state.id, state.lastSeq + 1, { type: 'plan.subgraph_redrafted', payload: preview }, ctx),
          ]);
        }
        case 'plan.node_retry': {
          if (state.nodes.some((n) => n.id === cmd.planNodeId && n.wish))
            return err(makeError('INVALID_STATE_TRANSITION', '请在许愿详情中复制草稿'));
          if (
            state.recoveries?.some(
              (r) =>
                ['running', 'waiting_lock'].includes(r.phase.status) &&
                r.failures.some((f) => f.nodeId === cmd.planNodeId),
            )
          )
            return err(makeError('RECOVERY_ALREADY_ACTIVE', '请先取消当前修复'));
          const n = state.nodes.find((n) => n.id === cmd.planNodeId);
          if (
            cmd.seenSeq !== state.lastSeq ||
            !n ||
            !failedSource(n) ||
            n.kind === 'root' ||
            state.nodes.some((x) => x.repairOf === n.id && !x.draft)
          )
            return err(makeError('INVALID_STATE_TRANSITION', '节点已不处于可重试的失败状态'));
          if (
            cmd.plannerPrompt !== undefined &&
            (n.kind !== 'planner' || typeof cmd.plannerPrompt !== 'string' || !cmd.plannerPrompt.trim())
          )
            return err(makeError('INVALID_COMMAND_PAYLOAD', '请为规划任务填写重试指令'));
          const attempt = failedAttempt(state, n);
          const event = makeEnv(
            state.id,
            state.lastSeq + 1,
            {
              type: 'plan.node_retry_requested',
              payload: {
                planNodeId: n.id,
                attempt,
                ...(cmd.plannerPrompt ? { plannerPrompt: cmd.plannerPrompt.trim() } : {}),
              },
            },
            ctx,
          );
          const next = evolvePlan(state, event);
          return ok([
            event,
            ...buildReadyCascadeEvents(next, ctx, event.seq + 1, { initialCompletedIds: new Set([n.id]) }),
          ]);
        }
        case 'plan.repair_confirm': {
          const proposal = state.repairs?.find((r) => r.id === cmd.repairId);
          const rec = state.recoveries?.find((r) => r.id === proposal?.recoveryId);
          const sources =
            proposal?.failures?.map((f) => f.nodeId) ?? (proposal ? [proposal.failedNodeId] : []);
          const n = state.nodes.find((x) => x.id === proposal?.failedNodeId);
          if (
            !proposal ||
            cmd.seenSeq !== state.lastSeq ||
            !n ||
            !failedSource(n) ||
            (proposal.recoveryId && (!rec || !validSources(state, rec, failedAttempt))) ||
            failedAttempt(state, n).attemptId !== proposal.failedAttemptId ||
            (rec &&
              'nodeIds' in rec.phase &&
              (proposal.draftNodeIds.some(
                (id) => !('nodeIds' in rec.phase) || !rec.phase.nodeIds.includes(id),
              ) ||
                proposal.draftNodeIds.some(
                  (id, index) =>
                    state.edges.filter((e) => e.to === id).length !== 1 ||
                    !state.edges.some(
                      (e) =>
                        e.to === id && e.from === (proposal.draftNodeIds[index - 1] ?? proposal.failedNodeId),
                    ),
                ))) ||
            !proposal.draftNodeIds.every(
              (id) =>
                state.nodes.some((x) => x.id === id && x.draft && x.repairId === proposal.id) &&
                state.edges.some(
                  (e) =>
                    e.to === id &&
                    ((e.from === n.id && e.kind === 'repair') || proposal.draftNodeIds.includes(e.from)),
                ),
            ) ||
            state.edges.some(
              (e) =>
                sources.includes(e.from) &&
                e.kind !== 'repair' &&
                isUnexecuted(state, e.to) &&
                !proposal.reconnect.some((r) => r.originalEdgeId === e.id),
            ) ||
            proposal.reconnect.some(
              (link) =>
                !state.edges.some(
                  (e) =>
                    e.id === link.originalEdgeId &&
                    sources.includes(e.from) &&
                    e.to === link.downstreamNodeId,
                ) ||
                !isUnexecuted(state, link.downstreamNodeId) ||
                isAncestor(state, link.repairTailNodeId, link.downstreamNodeId),
            )
          )
            return err(
              makeError(
                rec ? 'RECOVERY_SOURCE_STALE' : 'INVALID_STATE_TRANSITION',
                '失败记录或下游依赖已变化，请重新规划',
              ),
            );
          if (rec && rec.phase.status === 'awaiting_confirmation')
            return ok([changed({ ...rec, phase: { ...rec.phase, status: 'waiting_lock' } })]);
          if (rec && rec.phase.status !== 'running')
            return err(makeError('RECOVERY_ALREADY_ACTIVE', '修复尚未取得执行权'));
          const ev = makeEnv(
            state.id,
            state.lastSeq + 1,
            { type: 'plan.repair_confirmed', payload: proposal },
            ctx,
          );
          const confirmed = planDecider.decide(
            evolvePlan(state, ev),
            {
              source: 'command',
              command: { type: 'plan.branch_confirm', planId: state.id, planNodeIds: proposal.draftNodeIds },
            },
            ctx,
          );
          return confirmed.ok ? ok([ev, ...confirmed.value]) : confirmed;
        }

        case 'plan.claim_handoff': {
          const planNodeId = ctx.newId('plan_node');
          const root = state.nodes.find((node) => node.kind === 'root');
          return ok([
            makeEnv(
              state.id,
              state.lastSeq + 1,
              {
                type: 'plan.handoff_claimed',
                payload: {
                  runId: cmd.runId,
                  ...(cmd.draftWorkId !== undefined ? { draftWorkId: cmd.draftWorkId } : {}),
                  planNodeId,
                  ...(root ? { edgeId: ctx.newId('plan_edge') } : {}),
                  title: cmd.title ?? 'Handoff Branch',
                  ...(cmd.nodeId !== undefined
                    ? { nodeId: cmd.nodeId }
                    : state.defaultNodeId !== undefined
                      ? { nodeId: state.defaultNodeId }
                      : {}),
                  ...(cmd.workspaceId !== undefined
                    ? { workspaceId: cmd.workspaceId }
                    : state.defaultWorkspaceId !== undefined
                      ? { workspaceId: state.defaultWorkspaceId }
                      : {}),
                },
              },
              ctx,
            ),
          ]);
        }

        case 'plan.wish_start':
        case 'plan.wish_act': {
          if (state.status !== 'active' || state.importedMode === 'feedback')
            return err(makeError('INVALID_STATE_TRANSITION', '规划没有在进行，请先恢复规划'));
          const change =
            cmd.type === 'plan.wish_start'
              ? startWishTree(state, cmd, ctx)
              : actOnWish(state, cmd.planNodeId, cmd.rev, cmd.act, ctx);
          if (typeof change === 'string') return err(makeError('INVALID_STATE_TRANSITION', change));
          return ok([wishEvent(state, change, ctx)]);
        }
        case 'plan.branch_add': {
          if (cmd.wish)
            return err(makeError('INVALID_COMMAND_PAYLOAD', '许愿不再预先配置团队，请在画布右键开始许愿'));
          let plannerPrompt =
            cmd.kind === 'planner' && typeof cmd.goal === 'string' ? cmd.goal.trim() : undefined;
          let plannerGoal = cmd.goal;
          if (!validImages(cmd.images))
            return err(makeError('INVALID_COMMAND_PAYLOAD', '请核对图片格式、数量和大小'));
          const inputInfo = cmd.plannerInput;
          if (inputInfo !== undefined) {
            if (
              cmd.kind !== 'planner' ||
              !inputInfo ||
              !['manual', 'conversation'].includes(inputInfo.kind) ||
              (inputInfo.supplement !== undefined && typeof inputInfo.supplement !== 'string')
            )
              return err(makeError('INVALID_COMMAND_PAYLOAD', '规划输入格式无效'));
            if (cmd.draft) return err(makeError('INVALID_COMMAND_PAYLOAD', '请确认规划输入'));
            const extra = inputInfo.supplement?.trim();
            if (inputInfo.kind === 'conversation') {
              const source = state.nodes.find((n) => n.id === inputInfo.sourceNodeId);
              if (!source) return err(makeError('PLAN_NODE_NOT_FOUND', '来源对话已不存在，请重新选择'));
              const body = cmd[resolvedPlannerReply];
              if (
                source.kind !== 'run' ||
                !source.latestCompletedReply ||
                source.latestCompletedReply.turnId !== inputInfo.turnId ||
                !body?.trim() ||
                cmd.parentNodeId !== source.id ||
                cmd.detached ||
                cmd.sourceRefs ||
                (cmd.parentNodeIds && (cmd.parentNodeIds.length !== 1 || cmd.parentNodeIds[0] !== source.id))
              )
                return err(makeError('INVALID_STATE_TRANSITION', '对话结论已变化，请重新确认引用'));
              plannerGoal = extra || '请按所选引用规划任务';
              plannerPrompt = plannerGoal;
            } else {
              plannerPrompt = extra || (cmd.images?.length ? '请根据所附图片规划任务' : '');
              if (!plannerPrompt)
                return err(makeError('INVALID_COMMAND_PAYLOAD', '请补充规划要求或上传图片'));
              plannerGoal = plannerPrompt;
            }
          }
          if (cmd.inlineFlow && (cmd.kind !== 'work' || cmd.flowId || cmd.draft === false))
            return err(makeError('INVALID_COMMAND_PAYLOAD', '临时流程只能单独绑定工作草稿'));
          const by = cmd.by ?? 'human';
          if (by === 'assistant' && state.branchAssist === 'off') {
            return err(makeError('FORBIDDEN', 'Assistant branchAssist is off'));
          }
          const root = state.nodes.find((n) => n.kind === 'root');
          const parentId = cmd.parentNodeId ?? root?.id;
          const parentIds: PlanNodeId[] = cmd.detached
            ? []
            : cmd.parentNodeIds && cmd.parentNodeIds.length > 0
              ? [...new Set(cmd.parentNodeIds)]
              : parentId !== undefined
                ? [parentId]
                : [];
          for (const pid of parentIds) {
            if (!state.nodes.some((n) => n.id === pid)) {
              return err(makeError('PLAN_NODE_NOT_FOUND', `Parent plan node "${pid}" not found`));
            }
          }
          for (const [idx, id] of parentIds.entries()) parentIds[idx] = successor(id);
          const isSystemOrPlanner =
            cmd.kind === 'planner' ||
            cmd.kind === 'branch_fork' ||
            cmd.kind === 'branch_merge' ||
            cmd.kind === 'lock_acquire' ||
            cmd.kind === 'lock_release';
          const isDraft =
            cmd.wish ||
            (by === 'assistant' && (cmd.kind === 'branch_merge' || cmd.kind === 'land')) ||
            cmd.inlineFlow
              ? true
              : cmd.draft !== undefined
                ? cmd.draft
                : by === 'assistant'
                  ? state.branchAssist !== 'auto'
                  : isSystemOrPlanner || cmd.kind === 'run'
                    ? false
                    : !state.settings.autoConfirmDrafts;
          const nodeId = cmd.nodeId ?? state.defaultNodeId;
          const workspaceId = cmd.workspaceId ?? state.defaultWorkspaceId;

          if (state.scope.kind === 'workspace' && workspaceId && workspaceId !== state.scope.workspaceId) {
            return err(makeError('FORBIDDEN', 'Workspace-scoped Plan cannot branch into another workspace'));
          }

          const cnId = ctx.newId('plan_node');
          const willSpawnImmediately =
            state.status === 'active' &&
            (!['work', 'run'].includes(cmd.kind) || hasWorkSlot(state)) &&
            !isDraft &&
            (cmd.kind === 'work' ||
              cmd.kind === 'planner' ||
              cmd.kind === 'run' ||
              cmd.kind === 'branch_fork' ||
              cmd.kind === 'lock_acquire' ||
              cmd.kind === 'lock_release') &&
            parentIds.every((pid) => {
              const pn = state.nodes.find((x) => x.id === pid);
              return pn !== undefined && isUpstreamPlanNodeReady(pn);
            });
          const dispatchFields = willSpawnImmediately ? { dispatchKey: ctx.newId('event') } : {};
          const repeatId = cmd.repeatOf;
          const original = repeatId ? state.nodes.find((n) => n.id === repeatId) : undefined;
          if (
            repeatId &&
            (!original ||
              original.status !== 'completed' ||
              original.kind !== cmd.kind ||
              !['work', 'run'].includes(cmd.kind) ||
              !isDraft)
          )
            return err(makeError('INVALID_STATE_TRANSITION', '只能从已完成的任务或单聊新建执行草稿'));
          const sourceRefFields =
            cmd.sourceRefs || ['work', 'run', 'planner'].includes(cmd.kind)
              ? {
                  ...(original ? { repeatOf: original.id } : {}),
                  sourceRefs: {
                    ...(cmd.sourceRefs ?? {
                      nodeIds: inputInfo?.kind === 'conversation' ? [inputInfo.sourceNodeId] : [],
                      materialIds: [],
                    }),
                    explicit: true,
                  },
                }
              : {};
          const imageFields = cmd.images && cmd.images.length > 0 ? { initialImages: cmd.images } : {};
          let node: PlanNode;
          if (cmd.kind === 'wait') {
            const waitId = `wait_${cnId}`;
            node = {
              id: cnId,
              kind: 'wait',
              title: cmd.title,
              ...(cmd.goal !== undefined ? { goal: cmd.goal } : {}),
              draft: isDraft,
              status: isDraft ? 'draft' : 'waiting',
              ...(nodeId !== undefined ? { nodeId } : {}),
              ...(workspaceId !== undefined ? { workspaceId } : {}),
              ...sourceRefFields,
              waitArm: {
                waitId,
                label: cmd.title,
                reason: cmd.waitReason ?? cmd.goal ?? 'External deliverable',
                ...(cmd.wakeAtMs !== undefined ? { wakeAtMs: cmd.wakeAtMs } : {}),
                status: 'armed',
              },
              blocks: cmd.blocks ?? [],
            };
          } else if (cmd.kind === 'planner') {
            node = {
              id: cnId,
              kind: 'planner',
              ...(cmd.subPlan
                ? {
                    subPlan: cmd.subPlan,
                    ...(cmd.previewSubPlan ? { previewSubPlan: true } : {}),
                    ...(cmd.flowId ? { flowId: cmd.flowId } : {}),
                  }
                : {}),
              title: cmd.title,
              ...(plannerGoal !== undefined ? { goal: plannerGoal } : {}),
              draft: isDraft,
              status: isDraft ? 'draft' : willSpawnImmediately && plannerPrompt ? 'running' : 'pending',
              ...(!isDraft && willSpawnImmediately && plannerPrompt
                ? { plannerProgress: { kind: 'planning' } as const }
                : {}),
              ...(nodeId !== undefined ? { nodeId } : {}),
              ...(workspaceId !== undefined ? { workspaceId } : {}),
              ...sourceRefFields,
              ...imageFields,
            };
          } else if (cmd.kind === 'branch_fork') {
            node = {
              id: cnId,
              kind: 'branch_fork',
              title: cmd.title,
              ...(cmd.goal !== undefined ? { goal: cmd.goal } : {}),
              draft: isDraft,
              status: isDraft ? 'draft' : 'pending',
              ...(nodeId !== undefined ? { nodeId } : {}),
              ...(workspaceId !== undefined ? { workspaceId } : {}),
              ...(cmd.branchName !== undefined ? { branchName: cmd.branchName } : {}),
              ...(cmd.baseBranch !== undefined ? { baseBranch: cmd.baseBranch } : {}),
              ...(cmd.targetBranch !== undefined
                ? { targetBranch: cmd.targetBranch }
                : cmd.baseBranch !== undefined
                  ? { targetBranch: cmd.baseBranch }
                  : {}),
              ...dispatchFields,
              ...sourceRefFields,
            };
          } else if (cmd.kind === 'branch_merge') {
            node = {
              id: cnId,
              kind: 'branch_merge',
              title: cmd.title,
              ...(cmd.goal !== undefined ? { goal: cmd.goal } : {}),
              draft: isDraft,
              status: isDraft ? 'draft' : 'pending',
              ...(nodeId !== undefined ? { nodeId } : {}),
              ...(workspaceId !== undefined ? { workspaceId } : {}),
              ...(cmd.targetBranch !== undefined ? { targetBranch: cmd.targetBranch } : {}),
              landingStyle: cmd.landingStyle ?? 'squash',
              releaseAfter: cmd.releaseAfter ?? true,

              ...sourceRefFields,
            };
          } else if (cmd.kind === 'lock_acquire') {
            node = {
              id: cnId,
              kind: 'lock_acquire',
              title: cmd.title,
              ...(cmd.goal !== undefined ? { goal: cmd.goal } : {}),
              draft: isDraft,
              status: isDraft ? 'draft' : 'pending',
              ...(nodeId !== undefined ? { nodeId } : {}),
              ...(workspaceId !== undefined ? { workspaceId } : {}),
              lockIds: cmd.lockIds ?? [],
              ...dispatchFields,
              ...sourceRefFields,
            };
          } else if (cmd.kind === 'lock_release') {
            node = {
              id: cnId,
              kind: 'lock_release',
              title: cmd.title,
              ...(cmd.goal !== undefined ? { goal: cmd.goal } : {}),
              draft: isDraft,
              status: isDraft ? 'draft' : 'pending',
              ...(nodeId !== undefined ? { nodeId } : {}),
              ...(workspaceId !== undefined ? { workspaceId } : {}),
              ...(cmd.lockIds !== undefined ? { lockIds: cmd.lockIds } : {}),
              ...dispatchFields,
              ...sourceRefFields,
            };
          } else if (cmd.kind === 'land') {
            node = {
              id: cnId,
              kind: 'land',
              title: cmd.title,
              ...(cmd.goal !== undefined ? { goal: cmd.goal } : {}),
              draft: isDraft,
              status: isDraft ? 'draft' : 'pending',
              ...(nodeId !== undefined ? { nodeId } : {}),
              ...(workspaceId !== undefined ? { workspaceId } : {}),
              ...(cmd.targetBranch !== undefined ? { targetBranch: cmd.targetBranch } : {}),
              landingStyle: cmd.landingStyle ?? 'squash',
              releaseAfter: cmd.releaseAfter ?? true,
              ...sourceRefFields,
            };
          } else {
            node = {
              ...taskNode(state, cnId, cmd.kind, isDraft, cmd),
              ...dispatchFields,
              ...sourceRefFields,
              ...imageFields,
            };
          }
          const edgeKind: PlanEdge['kind'] =
            cmd.kind === 'wait'
              ? 'wait'
              : cmd.kind === 'land'
                ? 'land'
                : cmd.kind === 'branch_fork' ||
                    cmd.kind === 'branch_merge' ||
                    cmd.kind === 'lock_acquire' ||
                    cmd.kind === 'lock_release'
                  ? 'sys'
                  : 'branch';
          const edges = incomingEdges(ctx, cnId, parentIds, edgeKind, isDraft);
          const addedEv = makeEnv(
            state.id,
            state.lastSeq + 1,
            {
              type: 'plan.branch_added',
              payload: {
                node,
                ...(edges.length === 1 ? { edge: edges[0] } : {}),
                ...(edges.length > 0 ? { edges } : {}),
                by,
              },
            },
            ctx,
          );
          const chain = cmd.relay ? [cmd.relay] : (cmd.relayChain ?? []);
          if (isDraft && !chain.length) return ok([addedEv]);
          const outEvents: EventEnvelope<PlanEvent['type'], PlanEvent['payload']>[] = [addedEv];
          let afterAdd = evolvePlan(state, addedEv);
          let nextSeq = addedEv.seq + 1;
          if (!isDraft && cmd.kind === 'planner' && willSpawnImmediately && plannerPrompt) {
            const chatEv = makeEnv(
              state.id,
              nextSeq++,
              {
                type: 'plan.timeline_appended',
                payload: {
                  entry: {
                    kind: 'note',
                    at: ctx.nowMs,
                    text: plannerPrompt,
                    by: 'human',
                    anchorNodeId: cnId,
                    ...(cmd.images && cmd.images.length > 0 ? { images: cmd.images } : {}),
                  },
                },
              },
              ctx,
            );
            outEvents.push(chatEv);
            afterAdd = evolvePlan(afterAdd, chatEv);
          }
          const excl = new Set<PlanNodeId>(
            cmd.kind === 'planner' ||
              cmd.kind === 'work' ||
              cmd.kind === 'run' ||
              cmd.kind === 'branch_fork' ||
              cmd.kind === 'lock_acquire' ||
              cmd.kind === 'lock_release'
              ? [cnId]
              : [],
          );
          const cascade = isDraft
            ? []
            : buildReadyCascadeEvents(afterAdd, ctx, nextSeq, {
                excludeWorkNodeIds: excl,
                initialCompletedIds: new Set([cnId]),
              });
          if (chain.length) {
            const after = cascade.reduce((s, e) => evolvePlan(s, e), afterAdd);
            const attach = attachRelayChain(after, cnId, chain, ctx);
            if (!attach.ok) return attach;
            return ok([...outEvents, ...cascade, ...attach.value]);
          }
          return ok([...outEvents, ...cascade]);
        }

        case 'plan.edge_add': {
          if (cmd.fromNodeId === cmd.toNodeId) {
            return err(makeError('INVALID_STATE_TRANSITION', 'Cannot connect a node to itself'));
          }
          const fromNode = state.nodes.find((n) => n.id === cmd.fromNodeId);
          const toNode = state.nodes.find((n) => n.id === cmd.toNodeId);
          if (!fromNode || !toNode) {
            return err(makeError('PLAN_NODE_NOT_FOUND', 'Source or target plan node not found'));
          }
          if (toNode.relay) return err(makeError('INVALID_STATE_TRANSITION', '接力由来源节点触发'));
          if (toNode.kind === 'root') {
            return err(makeError('INVALID_STATE_TRANSITION', 'Cannot connect incoming edge to root node'));
          }
          if (isAncestor(state, cmd.fromNodeId, cmd.toNodeId)) {
            return err(makeError('INVALID_STATE_TRANSITION', 'Edge would introduce a cycle'));
          }
          if (toNode.kind === 'join') {
            if (toNode.dependsOn.includes(fromNode.id)) return ok([]);
            return planDecider.decide(
              state,
              {
                source: 'command',
                command: {
                  type: 'plan.join_patch',
                  planId: state.id,
                  planNodeId: toNode.id,
                  dependsOn: [...toNode.dependsOn, fromNode.id],
                },
              },
              ctx,
            );
          }
          // The canvas submits input even when the same dependency was created as a branch.
          const duplicate = state.edges.some((e) => e.from === cmd.fromNodeId && e.to === cmd.toNodeId);
          if (duplicate) return ok([]);
          const edge: PlanEdge = {
            id: ctx.newId('plan_edge'),
            from: cmd.fromNodeId,
            to: cmd.toNodeId,
            kind: cmd.kind ?? 'input',
            draft: toNode.draft || toNode.status === 'pending',
          };
          const ev = makeEnv(
            state.id,
            state.lastSeq + 1,
            { type: 'plan.edge_added', payload: { edge } },
            ctx,
          );
          return editIncomingEdges(state, toNode, ev, ctx);
        }

        case 'plan.edge_remove': {
          const edge = state.edges.find((e) => e.id === cmd.edgeId);
          if (!edge) return ok([]);
          const target = state.nodes.find((n) => n.id === edge.to);
          if (!target) return err(makeError('PLAN_NODE_NOT_FOUND', '目标节点不存在'));
          if (target.relay) return err(makeError('INVALID_STATE_TRANSITION', '请通过关闭接力恢复原下游'));
          const removed = makeEnv(
            state.id,
            state.lastSeq + 1,
            { type: 'plan.edge_removed', payload: { edgeId: cmd.edgeId } },
            ctx,
          );
          return editIncomingEdges(state, target, removed, ctx);
        }

        case 'plan.branch_patch': {
          const wishTarget = state.nodes.find((n) => n.id === cmd.planNodeId);
          if (cmd.wish && (!wishTarget?.draft || !wishTarget.wish || wishError(cmd.wish)))
            return err(makeError('INVALID_STATE_TRANSITION', wishError(cmd.wish) || '只能编辑许愿草稿'));
          if (
            wishTarget?.wish &&
            !wishTarget.draft &&
            (cmd.goal !== undefined || cmd.agentId || cmd.images || cmd.workspaceId || cmd.sourceRefs)
          )
            return err(makeError('INVALID_STATE_TRANSITION', '许愿配置已锁定'));
          if (cmd.undoReferences !== undefined) {
            const undo = state.nodes.find((n) => n.id === cmd.planNodeId)?.referenceUndo;
            if (!undo || undo.id !== cmd.undoReferences)
              return err(makeError('INVALID_STATE_TRANSITION', '引用已变化，请刷新后核对'));
            const changes: EventEnvelope<PlanEvent['type'], PlanEvent['payload']>[] = [];
            for (const id of undo.targets) {
              const n = state.nodes.find((item) => item.id === id);
              if (
                !(n?.draft || (n?.relay && n.status === 'pending')) ||
                n.inputReceipt ||
                n.pendingProposal ||
                n.referenceUndo?.id !== undo.id ||
                n.referenceUndo.before.nodeIds.some((src) => !state.nodes.some((item) => item.id === src))
              )
                return err(makeError('INVALID_STATE_TRANSITION', '本批草稿或来源已变化，无法撤销'));
              changes.push(
                makeEnv(
                  state.id,
                  state.lastSeq + changes.length + 1,
                  {
                    type: 'plan.branch_patched',
                    payload: {
                      planNodeId: id,
                      sourceRefs: n.referenceUndo.before,
                      referenceEdit: null,
                    },
                  },
                  ctx,
                ),
              );
            }
            return ok(changes);
          }
          if (cmd.relay !== undefined) {
            const source = state.nodes.find((n) => n.id === cmd.planNodeId);
            const existing = state.nodes.find((n) => n.relay?.source === cmd.planNodeId);
            const settings = cmd.relay;
            if (
              !source ||
              !['run', 'work', 'join', 'planner'].includes(source.kind) ||
              (source.relay && source.status !== 'pending') ||
              source.status === 'completed' ||
              (existing && existing.status !== 'pending')
            )
              return err(makeError('INVALID_STATE_TRANSITION', '仅可调整尚未触发的接力'));
            if (settings === null && !existing) return ok([]);
            if (settings !== null && !validRelay(settings))
              return err(makeError('INVALID_COMMAND_PAYLOAD', '请填写接力指令或提示词资产'));
            if (state.edges.some((e) => e.from === (existing?.id ?? source.id) && !isUnexecuted(state, e.to)))
              return err(makeError('INVALID_STATE_TRANSITION', '下游已经启动'));
            return ok([
              makeEnv(
                state.id,
                state.lastSeq + 1,
                {
                  type: 'plan.branch_patched',
                  payload: {
                    planNodeId: source.id,
                    relayChange: {
                      id: existing?.id ?? ctx.newId('plan_node'),
                      edgeId:
                        (existing &&
                          state.edges.find((e) => e.from === source.id && e.to === existing.id)?.id) ??
                        ctx.newId('plan_edge'),
                      settings,
                    },
                  },
                },
                ctx,
              ),
            ]);
          }
          const target = state.nodes.find((n) => n.id === cmd.planNodeId);
          if (!target) return err(makeError('PLAN_NODE_NOT_FOUND', '节点不存在'));
          if (
            cmd.images !== undefined &&
            (!target.draft ||
              target.kind !== 'work' ||
              target.workId ||
              target.inputReceipt ||
              !validImages(cmd.images))
          )
            return err(
              makeError('INVALID_COMMAND_PAYLOAD', '仅未执行的工作草稿可以修改图片，请核对格式、数量和大小'),
            );
          const relayRefs =
            target.relay &&
            target.status === 'pending' &&
            !target.inputReceipt &&
            cmd.sourceRefs &&
            Object.keys(cmd).every((k) =>
              ['type', 'planId', 'planNodeId', 'expectedSeq', 'by', 'sourceRefs'].includes(k),
            );
          if (
            relayRefs &&
            cmd.sourceRefs?.nodeIds.some(
              (id) => !state.nodes.some((n) => n.id === id) || isAncestor(state, id, target.id),
            )
          )
            return err(makeError('INVALID_COMMAND_PAYLOAD', '接力不能引用自身、下游或已删除节点'));
          if (
            cmd.sourceRefs &&
            ((!target.draft && !relayRefs) || target.inputReceipt || target.kind === 'root')
          )
            return err(makeError('INVALID_STATE_TRANSITION', '只可修改未执行草稿的引用'));
          if (target.relay && !relayRefs)
            return err(makeError('INVALID_STATE_TRANSITION', '请通过编辑接力调整指令'));
          if (
            !target.draft &&
            (target.kind === 'branch_merge' || target.kind === 'land') &&
            (cmd.targetBranch !== undefined ||
              cmd.landingStyle !== undefined ||
              cmd.releaseAfter !== undefined)
          )
            return err(makeError('INVALID_STATE_TRANSITION', '请先转为草稿再更改合入配置'));
          if (
            (cmd.inlineFlow !== undefined ||
              (target.kind === 'work' && target.inlineFlow && cmd.flowId !== undefined)) &&
            (target.kind !== 'work' || !target.draft || target.workId || (cmd.inlineFlow && cmd.flowId))
          )
            return err(makeError('INVALID_STATE_TRANSITION', '只能在未启动的工作草稿中修改临时流程'));
          let newParentEdgeId: PlanEdge['id'] | undefined;
          if (cmd.parentNodeId !== undefined) {
            if (target.kind === 'root' || target.kind === 'join') {
              return err(
                makeError('INVALID_STATE_TRANSITION', `Cannot reparent node of kind "${target.kind}"`),
              );
            }
            if (cmd.parentNodeId === cmd.planNodeId || !state.nodes.some((n) => n.id === cmd.parentNodeId)) {
              return err(
                makeError('PLAN_NODE_NOT_FOUND', `Parent plan node "${cmd.parentNodeId}" not found`),
              );
            }
            if (isAncestor(state, cmd.parentNodeId, cmd.planNodeId)) {
              return err(makeError('INVALID_STATE_TRANSITION', 'Reparenting would introduce a cycle'));
            }
            if (findParentNodeId(state, target.id) !== cmd.parentNodeId) {
              newParentEdgeId = ctx.newId('plan_edge');
            }
          }
          let sanitizedBlocks: readonly PlanNodeId[] | undefined;
          if (cmd.blocks !== undefined) {
            if (target.kind !== 'wait') {
              return err(makeError('INVALID_STATE_TRANSITION', 'Only wait nodes can configure blocks'));
            }
            sanitizedBlocks = cmd.blocks.filter(
              (bId) => bId !== cmd.planNodeId && state.nodes.some((n) => n.id === bId),
            );
          }
          const patchedEv = makeEnv(
            state.id,
            state.lastSeq + 1,
            {
              type: 'plan.branch_patched',
              payload: {
                planNodeId: cmd.planNodeId,
                ...editableFields(cmd),
                ...(cmd.wish ? { wish: cmd.wish } : {}),
                ...(cmd.images !== undefined ? { images: cmd.images } : {}),
                ...(cmd.sourceRefs
                  ? {
                      sourceRefs: { ...cmd.sourceRefs, explicit: true },
                      referenceEdit: { id: 'manual-' + (state.lastSeq + 1), targets: [target.id] },
                    }
                  : {}),
                ...(cmd.inlineFlow ? { inlineFlow: cmd.inlineFlow } : {}),
                ...(cmd.templateSnapshot ? { templateSnapshot: cmd.templateSnapshot } : {}),
                ...(cmd.flowInput ? { flowInput: cmd.flowInput } : {}),
                ...(cmd.flowId !== undefined ? { flowId: cmd.flowId } : {}),
                ...(cmd.executionMode !== undefined ? { executionMode: cmd.executionMode } : {}),
                ...(cmd.nodeId !== undefined ? { nodeId: cmd.nodeId } : {}),
                ...(cmd.workspaceId !== undefined ? { workspaceId: cmd.workspaceId } : {}),
                ...(cmd.folded !== undefined ? { folded: cmd.folded } : {}),
                ...(sanitizedBlocks !== undefined ? { blocks: sanitizedBlocks } : {}),
                ...(cmd.parentNodeId !== undefined && newParentEdgeId !== undefined
                  ? { parentNodeId: cmd.parentNodeId, newParentEdgeId }
                  : {}),
                ...(cmd.branchName !== undefined ? { branchName: cmd.branchName } : {}),
                ...(cmd.baseBranch !== undefined ? { baseBranch: cmd.baseBranch } : {}),
                ...(cmd.targetBranch !== undefined ? { targetBranch: cmd.targetBranch } : {}),
                ...(cmd.landingStyle !== undefined ? { landingStyle: cmd.landingStyle } : {}),
                ...(cmd.releaseAfter !== undefined ? { releaseAfter: cmd.releaseAfter } : {}),
                ...(cmd.lockIds !== undefined ? { lockIds: cmd.lockIds } : {}),
              },
            },
            ctx,
          );
          const chain = cmd.relayChain ?? (cmd.flowRelay ? [cmd.flowRelay] : []);
          if (chain.length && (cmd.inlineFlow || cmd.flowId)) {
            const attach = attachRelayChain(evolvePlan(state, patchedEv), target.id, chain, ctx);
            if (!attach.ok) return attach;
            return ok([patchedEv, ...attach.value]);
          }
          if (newParentEdgeId !== undefined) return editIncomingEdges(state, target, patchedEv, ctx);
          return Object.keys(patchedEv.payload).length === 1 ? ok([]) : ok([patchedEv]);
        }

        case 'plan.branch_confirm': {
          if (cmd.planNodeIds?.length === 1) {
            const [id] = cmd.planNodeIds;
            const failed = state.nodes.find(
              (n) => n.id === id && n.kind === 'branch_fork' && n.status === 'failed',
            );
            if (failed)
              return planDecider.decide(
                state,
                {
                  source: 'command',
                  command: {
                    type: 'plan.node_retry',
                    planId: state.id,
                    planNodeId: failed.id,
                    seenSeq: state.lastSeq,
                  },
                },
                ctx,
              );
          }
          if (state.repairs?.some((r) => cmd.planNodeIds?.some((id) => r.draftNodeIds.includes(id))))
            return err(makeError('INVALID_STATE_TRANSITION', '请单独确认修复草稿'));
          const targets = state.nodes.filter(
            (n) =>
              n.draft &&
              !n.wishTree &&
              !state.repairs?.some((p) => p.draftNodeIds.includes(n.id)) &&
              n.kind !== 'root' &&
              (cmd.planNodeIds === undefined || cmd.planNodeIds.includes(n.id)),
          );
          // A reference may point to a future output, but it must never become a scheduling edge.
          const providers = new Map(state.nodes.map((n) => [n.id, n]));
          const waits = new Map<PlanNodeId, PlanNodeId[]>();
          for (const e of state.edges) {
            if (e.kind === 'input') continue;
            const ids = waits.get(e.to) ?? [];
            ids.push(e.from);
            waits.set(e.to, ids);
          }
          for (const n of targets) {
            if (n.wish)
              return err(makeError('INVALID_STATE_TRANSITION', '旧版许愿只能查看，请在画布右键重新许愿'));
            const roles = n.sourceRefs?.reviewSources;
            if (
              n.sourceRefs?.review &&
              (!roles?.requirement ||
                !roles.proposal ||
                roles.requirement === roles.proposal ||
                !roles.delivery ||
                !n.sourceRefs.materialIds.includes(roles.requirement) ||
                !n.sourceRefs.materialIds.includes(roles.proposal) ||
                !n.sourceRefs.nodeIds.some((id) => id === roles.delivery))
            )
              return err(
                makeError(
                  'INVALID_STATE_TRANSITION',
                  '请在「' + n.title + '」中分别引用原始需求、定稿与被测成果',
                ),
              );
            const pending = new Set(n.sourceRefs?.nodeIds);
            for (const id of pending) {
              const source = providers.get(id);
              if (!source || source.status === 'archived' || source.status === 'superseded')
                return err(
                  makeError('INVALID_STATE_TRANSITION', '「' + n.title + '」的引用来源已失效，请移除或换源'),
                );
              if (id === n.id)
                return err(
                  makeError(
                    'INVALID_STATE_TRANSITION',
                    '「' + n.title + '」与引用来源互相等待，请修改引用或流程',
                  ),
                );
              if (source.status === 'completed' || source.latestCompletedReply || source.inputReceipt)
                continue;
              for (const other of [...(source.sourceRefs?.nodeIds ?? []), ...(waits.get(id) ?? [])])
                pending.add(other);
            }
            const legacy = legacySources(n, state.nodes, state.edges);
            if (legacy.materialIds.length || legacy.nodeIds.length)
              return err(
                makeError('INVALID_STATE_TRANSITION', '请先在「' + n.title + '」详情中核对旧草稿引用'),
              );
            if (n.pendingProposal?.kind === 'patch' && n.pendingProposal.sourceRefs)
              return err(makeError('INVALID_STATE_TRANSITION', '请先处理待确认的引用变更'));
          }
          if (!targets.length) return ok([]);
          const events: EventEnvelope<PlanEvent['type'], PlanEvent['payload']>[] = [];
          let cur = state;
          let seq = state.lastSeq + 1;
          for (const t of targets) {
            const willSpawnNow =
              cur.status === 'active' &&
              (!['work', 'run'].includes(t.kind) || hasWorkSlot(cur)) &&
              ((t.kind === 'work' && !t.workId) ||
                (t.kind === 'run' && !t.runId) ||
                (t.kind === 'branch_fork' && !t.leaseId) ||
                t.kind === 'lock_acquire' ||
                t.kind === 'lock_release') &&
              !isBlockedByUnfedWait(cur, t.id) &&
              areUpstreamParentsReady(cur, t.id);
            const ev = makeEnv(
              state.id,
              seq++,
              {
                type: 'plan.branch_confirmed',
                payload: {
                  planNodeId: t.id,
                  ...(willSpawnNow ? { dispatchKey: ctx.newId('event') } : {}),
                },
              },
              ctx,
            );
            events.push(ev);
            cur = evolvePlan(cur, ev);
          }
          const spawningAtConfirm = new Set<PlanNodeId>();
          for (const t of targets) {
            const n = cur.nodes.find((x) => x.id === t.id);
            if (
              n &&
              ((n.kind === 'work' && !n.workId) ||
                (n.kind === 'run' && !n.runId) ||
                (n.kind === 'branch_fork' && !n.leaseId) ||
                n.kind === 'lock_acquire' ||
                n.kind === 'lock_release') &&
              !isBlockedByUnfedWait(cur, n.id) &&
              areUpstreamParentsReady(cur, n.id)
            ) {
              spawningAtConfirm.add(n.id);
            }
          }
          const initialCompletedIds = new Set(targets.map((n) => n.id));
          const cascade = buildReadyCascadeEvents(cur, ctx, seq, {
            initialCompletedIds,
            excludeWorkNodeIds: spawningAtConfirm,
          });
          return ok([...events, ...cascade]);
        }

        case 'plan.branch_remove': {
          const target = state.nodes.find((n) => n.id === cmd.planNodeId);
          if (target?.well && !['stopped', 'achieved', 'failed'].includes(target.well.phase))
            return err(makeError('INVALID_STATE_TRANSITION', '请先停止许愿'));
          if (cmd.expectedSeq !== undefined && cmd.expectedSeq !== state.lastSeq)
            return err(makeError('STALE_VIEW', '规划已变化，请重新确认要删除的任务'));
          if (target?.relay && cmd.by === 'assistant')
            return err(makeError('FORBIDDEN', '删除接力需要人工确认'));
          // An old pending-relay removal must never stop a relay that has since fired.
          const stopRelay =
            target?.kind === 'planner' &&
            !!target.relay &&
            target.status === 'awaiting_approval' &&
            (target.plannerProgress?.kind === 'clarifying' || !!target.pendingClarificationId) &&
            !target.pendingProposal &&
            cmd.by === 'human' &&
            cmd.expectedSeq !== undefined &&
            !cmd.archiveOnly;
          const unfinishedPlanner =
            target?.kind === 'planner' &&
            !target.draft &&
            (!target.relay || stopRelay) &&
            !target.subPlan &&
            ['pending', 'running', 'awaiting_approval', 'failed', 'cancelled'].includes(target.status);
          if (cmd.expectedSeq !== undefined && !unfinishedPlanner && !target?.relay)
            return err(makeError('INVALID_STATE_TRANSITION', '规划任务状态已变化，请重新确认'));
          if (unfinishedPlanner && !cmd.archiveOnly) {
            if (cmd.by === 'assistant') return err(makeError('FORBIDDEN', '删除规划任务需要人工确认'));
            if (
              state.edges.some(
                (e) =>
                  e.from === target.id ||
                  (stopRelay && e.to === target.id && e.from !== target.relay?.source),
              ) ||
              state.nodes.some(
                (n) =>
                  n.relay?.source === target.id ||
                  n.relayOwner === target.id ||
                  n.plannerDraftOrigin?.anchorNodeId === target.id ||
                  n.repairOf === target.id ||
                  n.sourceRefs?.nodeIds.includes(target.id) ||
                  (n.kind === 'join' && n.dependsOn.includes(target.id)) ||
                  (n.kind === 'wait' && n.blocks.includes(target.id)),
              )
            )
              return err(
                makeError(
                  'INVALID_STATE_TRANSITION',
                  stopRelay
                    ? '接力仍有关联节点，请先处理派生任务、下游依赖和引用，再删除接力'
                    : '该规划任务仍有关联节点，请先处理下游任务和引用',
                ),
              );
            const request = state.assistantRequests?.[makeAssistantNodeRunId(state.id, target.id)];
            const events: EventEnvelope<PlanEvent['type'], PlanEvent['payload']>[] = [];
            let seq = state.lastSeq + 1;
            if (request && request.status !== 'aborted') {
              events.push(
                makeEnv(
                  state.id,
                  seq++,
                  {
                    type: 'plan.assistant_abort_requested',
                    payload: { anchorNodeId: target.id, requestSeq: request.requestSeq },
                  },
                  ctx,
                ),
              );
            }
            events.push(
              makeEnv(
                state.id,
                seq,
                { type: 'plan.branch_removed', payload: { planNodeId: target.id, archived: false } },
                ctx,
              ),
            );
            return ok(events);
          }
          if (target?.relay) {
            if (target.status !== 'pending' || target.dispatchKey)
              return err(
                makeError('INVALID_STATE_TRANSITION', '仅可删除尚未触发或正在等待补充信息的接力，请重新确认'),
              );
            const sourceId = target.relay.source;
            if (!state.nodes.some((n) => n.id === sourceId)) {
              if (!isUnusedRelay(state, target))
                return err(
                  makeError('INVALID_STATE_TRANSITION', '接力来源已删除，请先调整下游依赖再删除接力'),
                );
              return ok([removeRelayEvent(state, target.id, state.lastSeq + 1, ctx)]);
            }
            if (state.nodes.some((n) => n.id !== target.id && n.relay?.source === sourceId))
              return err(makeError('INVALID_STATE_TRANSITION', '同一来源存在多个接力，无法安全恢复连线'));
            return planDecider.decide(
              state,
              {
                source: 'command',
                command: {
                  type: 'plan.branch_patch',
                  planId: state.id,
                  planNodeId: sourceId,
                  relay: null,
                },
              },
              ctx,
            );
          }
          const pendingRepair = state.repairs?.find((p) => p.draftNodeIds.includes(cmd.planNodeId));
          if (pendingRepair)
            return ok([
              makeEnv(
                state.id,
                state.lastSeq + 1,
                { type: 'plan.repair_dismissed', payload: { repairId: pendingRepair.id } },
                ctx,
              ),
            ]);
          const by = cmd.by ?? 'human';
          if (!target) {
            return err(makeError('PLAN_NODE_NOT_FOUND', `Plan node "${cmd.planNodeId}" not found`));
          }
          if (by === 'assistant') {
            const topologyEditAssist = state.settings.topologyEditAssist ?? 'off';
            if (topologyEditAssist !== 'auto' || !target.draft) {
              return err(
                makeError(
                  'FORBIDDEN',
                  'Assistant cannot remove plan branches directly; human confirmation is required',
                ),
              );
            }
          }
          return buildBranchRemoveEvents(
            state,
            target,
            {
              ...(cmd.archiveOnly !== undefined ? { archiveOnly: cmd.archiveOnly } : {}),
              ...(cmd.detachFromJoins !== undefined ? { detachFromJoins: cmd.detachFromJoins } : {}),
            },
            ctx,
            state.lastSeq + 1,
          );
        }

        case 'plan.branch_fork_alternative': {
          const by = cmd.by ?? 'human';
          if (by === 'assistant' && (state.settings.topologyEditAssist ?? 'off') === 'off') {
            return err(makeError('FORBIDDEN', 'Assistant topologyEditAssist is off'));
          }
          const target = state.nodes.find((n) => n.id === cmd.targetNodeId);
          if (!target) {
            return err(makeError('PLAN_NODE_NOT_FOUND', `Plan node "${cmd.targetNodeId}" not found`));
          }
          return buildForkAlternativeEvents(
            state,
            target,
            {
              ...(cmd.title !== undefined ? { title: cmd.title } : {}),
              ...(cmd.goal !== undefined ? { goal: cmd.goal } : {}),
              ...(cmd.kind !== undefined ? { kind: cmd.kind } : {}),
              ...(cmd.agentId !== undefined ? { agentId: cmd.agentId } : {}),
              ...(cmd.includeGate !== undefined ? { includeGate: cmd.includeGate } : {}),
              ...(cmd.cancelOriginal !== undefined ? { cancelOriginal: cmd.cancelOriginal } : {}),
              ...(cmd.draft !== undefined ? { draft: cmd.draft } : {}),
              by,
            },
            ctx,
            state.lastSeq + 1,
          );
        }

        case 'plan.flow_draft_resolve': {
          const existing = state.pendingFlowDrafts ?? [];
          const found = existing.find((d) => d.draftId === cmd.draftId);
          if (!found) {
            return err(makeError('INVALID_STATE_TRANSITION', `Flow draft "${cmd.draftId}" not found`));
          }
          return ok([
            makeEnv(
              state.id,
              state.lastSeq + 1,
              {
                type: 'plan.flow_draft_resolved',
                payload: { draftId: cmd.draftId, action: cmd.action },
              },
              ctx,
            ),
          ]);
        }

        case 'plan.material_draft_resolve': {
          const valRes = validateResolveMaterialDraftCommand(state, cmd);
          if (!valRes.ok) return valRes;
          const { batch, resolvedItems } = valRes.value;
          const result =
            cmd.action === 'dismiss'
              ? ({ kind: 'dismissed' } as const)
              : ({
                  kind: 'confirmed',
                  materialIds: resolvedItems.map((item) => item.materialId),
                } as const);
          return ok([
            makeEnv(
              state.id,
              state.lastSeq + 1,
              {
                type: 'plan.material_draft_resolved',
                payload: {
                  batchId: batch.batchId,
                  scopeRunId: batch.scopeRunId,
                  result,
                },
              },
              ctx,
            ),
          ]);
        }

        case 'plan.proposal_resolve': {
          const target = state.nodes.find((n) => n.id === cmd.planNodeId);
          if (!target) {
            return err(makeError('PLAN_NODE_NOT_FOUND', `Plan node "${cmd.planNodeId}" not found`));
          }
          const proposal = target.pendingProposal;
          if (!proposal) {
            return err(
              makeError('INVALID_STATE_TRANSITION', `Plan node "${cmd.planNodeId}" has no pending proposal`),
            );
          }
          if (proposal.kind === 'patch' && proposal.referenceBatch && proposal.batchTargets) {
            const batch: EventEnvelope<PlanEvent['type'], PlanEvent['payload']>[] = [];
            for (const id of proposal.batchTargets) {
              const n = state.nodes.find((n) => n.id === id),
                p = n?.pendingProposal;
              if (
                !n ||
                p?.kind !== 'patch' ||
                p.referenceBatch !== proposal.referenceBatch ||
                !p.sourceRefs
              ) {
                if (cmd.action === 'dismiss') continue;
                return err(makeError('INVALID_STATE_TRANSITION', '引用提案已变化，请取消后重新规划'));
              }
              if (
                cmd.action !== 'dismiss' &&
                (!n.draft ||
                  n.inputReceipt ||
                  JSON.stringify(n.sourceRefs) !== JSON.stringify(p.expectedRefs) ||
                  p.sourceRefs.nodeIds.some((x) => !state.nodes.some((m) => m.id === x)))
              )
                return err(makeError('INVALID_STATE_TRANSITION', '草稿或来源已变化，请重新核对引用'));
              batch.push(
                makeEnv(
                  state.id,
                  state.lastSeq + batch.length + 1,
                  { type: 'plan.proposal_resolved', payload: { planNodeId: id, action: cmd.action } },
                  ctx,
                ),
              );
              if (cmd.action !== 'dismiss')
                batch.push(
                  makeEnv(
                    state.id,
                    state.lastSeq + batch.length + 1,
                    {
                      type: 'plan.branch_patched',
                      payload: {
                        planNodeId: id,
                        sourceRefs: p.sourceRefs,
                        referenceEdit: { id: proposal.referenceBatch, targets: proposal.batchTargets },
                        ...editableFields(p),
                      },
                    },
                    ctx,
                  ),
                );
            }
            return ok(batch);
          }
          const resolveEv = makeEnv(
            state.id,
            state.lastSeq + 1,
            {
              type: 'plan.proposal_resolved',
              payload: { planNodeId: cmd.planNodeId, action: cmd.action },
            },
            ctx,
          );
          if (cmd.action === 'dismiss') {
            return ok([resolveEv]);
          }
          const afterResolve = evolvePlan(state, resolveEv);
          const resolvedTarget = afterResolve.nodes.find((n) => n.id === cmd.planNodeId) ?? target;
          if (proposal.kind === 'patch') {
            return ok([
              resolveEv,
              makeEnv(
                afterResolve.id,
                afterResolve.lastSeq + 1,
                {
                  type: 'plan.branch_patched',
                  payload: {
                    planNodeId: cmd.planNodeId,
                    ...editableFields(proposal),
                  },
                },
                ctx,
              ),
            ]);
          }
          if (proposal.kind === 'remove') {
            const rmRes = buildBranchRemoveEvents(
              afterResolve,
              resolvedTarget,
              { detachFromJoins: true },
              ctx,
              afterResolve.lastSeq + 1,
            );
            if (!rmRes.ok) return rmRes;
            return ok([resolveEv, ...rmRes.value]);
          }
          const forkRes = buildForkAlternativeEvents(
            afterResolve,
            resolvedTarget,
            {
              title: proposal.title,
              ...(proposal.goal !== undefined ? { goal: proposal.goal } : {}),
              ...(proposal.cancelOriginal !== undefined ? { cancelOriginal: proposal.cancelOriginal } : {}),
              draft: true,
              by: 'assistant',
            },
            ctx,
            afterResolve.lastSeq + 1,
          );
          if (!forkRes.ok) return forkRes;
          return ok([resolveEv, ...forkRes.value]);
        }

        case 'plan.join_add': {
          const by = cmd.by ?? 'human';
          if (by === 'assistant' && state.joinAssist === 'off') {
            return err(makeError('FORBIDDEN', 'Assistant joinAssist is off'));
          }
          for (const dep of cmd.dependsOn) {
            if (!state.nodes.some((n) => n.id === dep)) {
              return err(makeError('PLAN_NODE_NOT_FOUND', `Dependency "${dep}" not found`));
            }
          }
          const isDraft =
            cmd.draft !== undefined ? cmd.draft : by === 'assistant' && state.joinAssist !== 'auto';
          const jId = ctx.newId('plan_node');
          const addedEv = makeEnv(
            state.id,
            state.lastSeq + 1,
            { type: 'plan.join_added', payload: joinPayload(ctx, state, jId, isDraft, cmd, by) },
            ctx,
          );
          if (isDraft) return ok([addedEv]);
          const afterAdd = evolvePlan(state, addedEv);
          return ok([addedEv, ...buildReadyCascadeEvents(afterAdd, ctx, addedEv.seq + 1)]);
        }

        case 'plan.join_patch': {
          const target = state.nodes.find((n) => n.id === cmd.planNodeId);
          if (target?.kind !== 'join') {
            return err(makeError('PLAN_NODE_NOT_FOUND', `Join node "${cmd.planNodeId}" not found`));
          }
          if (cmd.dependsOn !== undefined) {
            for (const dep of cmd.dependsOn) {
              const depNode = state.nodes.find((n) => n.id === dep);
              if (!depNode || !isValidJoinDependencyNode(depNode)) {
                return err(makeError('INVALID_COMMAND_PAYLOAD', `Invalid join dependency "${dep}"`));
              }
              if (dep === cmd.planNodeId || isAncestor(state, dep, cmd.planNodeId)) {
                return err(makeError('INVALID_STATE_TRANSITION', 'Cycle detected in join dependencies'));
              }
            }
          }
          const deps = cmd.dependsOn && [...new Set(cmd.dependsOn)];
          const edited =
            deps &&
            (deps.length !== target.dependsOn.length || deps.some((dep) => !target.dependsOn.includes(dep)));
          const existing = new Map(
            state.edges.filter((e) => e.kind === 'join' && e.to === target.id).map((e) => [e.from, e]),
          );
          const newEdges =
            edited &&
            deps.map(
              (dep) =>
                existing.get(dep) ?? {
                  id: ctx.newId('plan_edge'),
                  from: dep,
                  to: cmd.planNodeId,
                  kind: 'join' as const,
                  draft: target.draft || target.status === 'pending',
                },
            );
          const patchedEv = makeEnv(
            state.id,
            state.lastSeq + 1,
            {
              type: 'plan.join_patched',
              payload: {
                planNodeId: cmd.planNodeId,
                ...(newEdges ? { dependsOn: deps, newEdges } : {}),
                ...(cmd.integrateNodeId !== undefined ? { integrateNodeId: cmd.integrateNodeId } : {}),
                ...(cmd.integrateWorkspaceId !== undefined
                  ? { integrateWorkspaceId: cmd.integrateWorkspaceId }
                  : {}),
                ...(cmd.title !== undefined ? { title: cmd.title } : {}),
              },
            },
            ctx,
          );
          if (edited) return editIncomingEdges(state, target, patchedEv, ctx);
          if (target.draft || cmd.dependsOn !== undefined) return ok([patchedEv]);
          const afterPatch = evolvePlan(state, patchedEv);
          return ok([patchedEv, ...buildReadyCascadeEvents(afterPatch, ctx, patchedEv.seq + 1)]);
        }

        case 'plan.join_remove': {
          const by = cmd.by ?? 'human';
          if (by === 'assistant') {
            return err(
              makeError(
                'FORBIDDEN',
                'Assistant cannot remove plan joins directly; human confirmation is required',
              ),
            );
          }
          const target = state.nodes.find((n) => n.id === cmd.planNodeId && n.kind === 'join');
          if (!target) {
            return err(makeError('PLAN_NODE_NOT_FOUND', `Join node "${cmd.planNodeId}" not found`));
          }
          const relays = state.nodes.filter((n) => n.relay?.source === target.id);
          if (relays.some((relay) => !isUnusedRelay(state, relay)))
            return err(
              makeError('INVALID_STATE_TRANSITION', '汇合仍有关联接力，请先处理接力及其下游再删除汇合'),
            );
          return ok([
            ...relays.map((n, i) => removeRelayEvent(state, n.id, state.lastSeq + i + 1, ctx)),
            makeEnv(
              state.id,
              state.lastSeq + relays.length + 1,
              { type: 'plan.join_removed', payload: { planNodeId: cmd.planNodeId } },
              ctx,
            ),
          ]);
        }

        case 'plan.wait_feed': {
          if (state.nodes.some((n) => n.id === cmd.planNodeId && n.kind === 'wait' && n.draft && n.redrafted))
            return err(makeError('INVALID_STATE_TRANSITION', '请先确认等待节点草稿'));
          const target = state.nodes.find((n) => n.id === cmd.planNodeId && n.kind === 'wait');
          if (target?.kind !== 'wait') {
            return err(makeError('PLAN_NODE_NOT_FOUND', `Wait node "${cmd.planNodeId}" not found`));
          }
          const events: EventEnvelope<PlanEvent['type'], PlanEvent['payload']>[] = [
            makeEnv(
              state.id,
              state.lastSeq + 1,
              {
                type: 'plan.wait_fed',
                payload: {
                  planNodeId: cmd.planNodeId,
                  waitId: target.waitArm.waitId,
                  note: cmd.note,
                  ...(cmd.attachments ? { attachments: cmd.attachments } : {}),
                },
              },
              ctx,
            ),
          ];
          let afterFeed = evolvePlan(state, events[0]!);
          let seq = events[0]!.seq + 1;
          const spawningOnConfirm = new Set<PlanNodeId>();
          for (const blockedId of target.blocks) {
            const bNode = afterFeed.nodes.find((n) => n.id === blockedId);
            if (!bNode?.draft || bNode.wish || isBlockedByUnfedWait(afterFeed, bNode.id)) continue;
            const confirmed = planDecider.decide(
              afterFeed,
              {
                source: 'command',
                command: { type: 'plan.branch_confirm', planId: state.id, planNodeIds: [bNode.id] },
              },
              ctx,
            );
            // A draft with broken references stays a draft, and confirming it by hand explains why.
            if (!confirmed.ok) continue;
            for (const ev of confirmed.value) {
              events.push(ev);
              afterFeed = evolvePlan(afterFeed, ev);
              if (ev.type === 'plan.branch_confirmed' && 'dispatchKey' in ev.payload)
                spawningOnConfirm.add(bNode.id);
            }
            seq = afterFeed.lastSeq + 1;
          }
          events.push(
            ...buildReadyCascadeEvents(afterFeed, ctx, seq, {
              initialCompletedIds: new Set([cmd.planNodeId]),
              excludeWorkNodeIds: spawningOnConfirm,
            }),
          );
          return ok(events);
        }

        case 'plan.set_isolation': {
          const evalRes = evaluateIsolationLatch(state, cmd.isolation, {
            ...(cmd.workspaceSupportsWorktree !== undefined
              ? { workspaceSupportsWorktree: cmd.workspaceSupportsWorktree }
              : {}),
            ...(cmd.hasDirtyOrLanding !== undefined ? { hasDirtyOrLanding: cmd.hasDirtyOrLanding } : {}),
            ...(cmd.confirmDiscard !== undefined ? { confirmDiscard: cmd.confirmDiscard } : {}),
          });
          if (!evalRes.allowed) {
            return err(
              makeError('ISOLATION_SWITCH_BLOCKED', evalRes.reason ?? 'Isolation switch blocked', {
                latch: evalRes.latch,
              }),
            );
          }
          return ok([
            makeEnv(
              state.id,
              state.lastSeq + 1,
              {
                type: 'plan.isolation_set',
                payload: {
                  from: state.canvasIsolation,
                  to: cmd.isolation,
                  latch: evalRes.latch,
                  by: 'human',
                },
              },
              ctx,
            ),
          ]);
        }

        case 'plan.set_assist': {
          return ok([
            makeEnv(
              state.id,
              state.lastSeq + 1,
              {
                type: 'plan.assist_set',
                payload: {
                  ...(cmd.branchAssist !== undefined ? { branchAssist: cmd.branchAssist } : {}),
                  ...(cmd.joinAssist !== undefined ? { joinAssist: cmd.joinAssist } : {}),
                  ...(cmd.topologyEditAssist !== undefined
                    ? { topologyEditAssist: cmd.topologyEditAssist }
                    : {}),
                },
              },
              ctx,
            ),
          ]);
        }

        case 'plan.set_settings': {
          const by = cmd.by ?? 'human';
          if (by === 'assistant') {
            return err(makeError('FORBIDDEN', 'Assistant cannot modify plan execution settings directly'));
          }
          if (!validLimits(cmd.settings))
            return err(makeError('INVALID_COMMAND_PAYLOAD', '并发和接力次数必须为正整数'));
          const nextSettings = mergeWorkExecutionSettings(state.settings, cmd.settings);
          const events: EventEnvelope<PlanEvent['type'], PlanEvent['payload']>[] = [];
          let seq = state.lastSeq + 1;
          if (nextSettings.isolation !== state.canvasIsolation) {
            const evalRes = evaluateIsolationLatch(state, nextSettings.isolation, {
              ...(cmd.workspaceSupportsWorktree !== undefined
                ? { workspaceSupportsWorktree: cmd.workspaceSupportsWorktree }
                : {}),
              ...(cmd.hasDirtyOrLanding !== undefined ? { hasDirtyOrLanding: cmd.hasDirtyOrLanding } : {}),
              ...(cmd.confirmDiscard !== undefined ? { confirmDiscard: cmd.confirmDiscard } : {}),
            });
            if (!evalRes.allowed) {
              return err(
                makeError('ISOLATION_SWITCH_BLOCKED', evalRes.reason ?? 'Isolation switch blocked', {
                  latch: evalRes.latch,
                }),
              );
            }
            events.push(
              makeEnv(
                state.id,
                seq++,
                {
                  type: 'plan.isolation_set',
                  payload: {
                    from: state.canvasIsolation,
                    to: nextSettings.isolation,
                    latch: evalRes.latch,
                    by: 'human',
                  },
                },
                ctx,
              ),
            );
          }
          const changedKeys = collectChangedSettingsKeys(
            state.settings,
            nextSettings,
            state.workTypeId,
            cmd.workTypeId,
          );
          events.push(
            makeEnv(
              state.id,
              seq++,
              {
                type: 'plan.settings_set',
                payload: {
                  ...(cmd.workTypeId !== undefined ? { workTypeId: cmd.workTypeId } : {}),
                  settings: nextSettings,
                  changedKeys,
                  by,
                },
              },
              ctx,
            ),
          );
          if (changedKeys.includes('maxConcurrentWorks') || changedKeys.includes('maxRelayRounds')) {
            const updated = events.reduce((s, e) => evolvePlan(s, e), state);
            events.push(
              ...buildReadyCascadeEvents(updated, ctx, seq, {
                initialCompletedIds: new Set(
                  updated.nodes
                    .filter(
                      (n) =>
                        n.status === 'pending' &&
                        !n.dispatchKey &&
                        (n.relay || n.kind === 'work' || n.kind === 'run'),
                    )
                    .map((n) => n.id),
                ),
              }),
            );
          }
          return ok(events);
        }

        case 'plan.ask_next': {
          return ok([
            makeEnv(
              state.id,
              state.lastSeq + 1,
              {
                type: 'plan.timeline_appended',
                payload: {
                  entry: {
                    kind: 'note',
                    at: ctx.nowMs,
                    text: cmd.prompt ?? 'Requested next step',
                    by: 'human',
                  },
                },
              },
              ctx,
            ),
          ]);
        }

        case 'assistant.chat': {
          if (cmd.planningContext?.kind === 'failure_repair' && cmd.planningContext.recoveryId) {
            const recovery = state.recoveries?.find(
              (r) =>
                r.id ===
                (cmd.planningContext?.kind === 'failure_repair' ? cmd.planningContext.recoveryId : undefined),
            );
            if (
              recovery?.phase.status !== 'planning' ||
              recovery.failures[0]?.nodeId !== cmd.anchorNodeId ||
              !validSources(state, recovery, failedAttempt)
            )
              return err(makeError('INVALID_STATE_TRANSITION', '本次修复已停止或失败记录已变化'));
          }
          const anchorNode = cmd.anchorNodeId
            ? state.nodes.find((n) => n.id === cmd.anchorNodeId)
            : undefined;
          if (cmd.anchorNodeId && !anchorNode) {
            return err(makeError('PLAN_NODE_NOT_FOUND', `Anchor plan node "${cmd.anchorNodeId}" not found`));
          }
          if (cmd.selectionDecision !== undefined) {
            if (anchorNode?.kind !== 'planner') {
              return err(makeError('DECISION_STALE', '澄清回答与当前规划任务节点不匹配'));
            }
            if (
              anchorNode.pendingClarificationId !== cmd.selectionDecision.questionId ||
              anchorNode.consumedClarificationIds?.includes(cmd.selectionDecision.questionId)
            ) {
              return err(makeError('DECISION_STALE', '澄清问题已过期或已处理，请勿重复提交'));
            }
          }
          if (cmd.sourceRefs !== undefined && !isPlanNodeSourceRefsValid(cmd.sourceRefs)) {
            return err(makeError('INVALID_COMMAND_PAYLOAD', 'sourceRefs 格式无效'));
          }
          const {
            sourceRefs: effectiveSourceRefs,
            entry: effectiveEntry,
            scopeRunId: targetScopeRunId,
          } = resolveAssistantChatSelection(state, cmd);
          if (state.assistantRequests?.[targetScopeRunId]?.status === 'stopping') {
            return err(makeError('INVALID_STATE_TRANSITION', '当前助理正在停止，请等待停止完成后再发送'));
          }
          const chatEv = makeEnv(
            state.id,
            state.lastSeq + 1,
            {
              type: 'plan.timeline_appended',
              payload: {
                entry: {
                  kind: 'note',
                  at: ctx.nowMs,
                  text: cmd.text,
                  by: 'human',
                  ...(cmd.anchorNodeId !== undefined ? { anchorNodeId: cmd.anchorNodeId } : {}),
                  ...(cmd.images && cmd.images.length > 0 ? { images: cmd.images } : {}),
                  ...(cmd.selectionDecision !== undefined
                    ? { selectionDecision: cmd.selectionDecision }
                    : {}),
                  ...(effectiveSourceRefs !== undefined ? { sourceRefs: effectiveSourceRefs } : {}),
                  ...(cmd.draftFlowOnly ? { draftFlowOnly: true as const } : {}),
                  ...(cmd.sourceMaterials?.length ? { sourceMaterials: cmd.sourceMaterials } : {}),
                  ...(cmd.intent !== undefined ? { intent: cmd.intent } : {}),
                  ...(effectiveEntry !== undefined ? { entry: effectiveEntry } : {}),
                  ...(cmd.planningContext ? { planningContext: cmd.planningContext } : {}),
                },
              },
            },
            ctx,
          );
          if (
            anchorNode?.kind === 'planner' &&
            cmd.planningContext?.kind !== 'failure_repair' &&
            (cmd.intent === 'task' ||
              cmd.selectionDecision !== undefined ||
              (cmd.intent !== 'material' && anchorNode.status !== 'completed'))
          ) {
            const syncEv = makeEnv(
              state.id,
              state.lastSeq + 2,
              {
                type: 'plan.node_synced',
                payload: {
                  planNodeId: anchorNode.id,
                  nodeStatus: 'running',
                  deliverySummary: null,
                  plannerProgress: { kind: 'planning' },
                  ...(cmd.selectionDecision !== undefined
                    ? {
                        resolvedSelectionIntent: cmd.selectionDecision.intent,
                        pendingClarificationId: null,
                        consumedClarificationId: cmd.selectionDecision.questionId,
                      }
                    : {}),
                },
              },
              ctx,
            );
            return ok([chatEv, syncEv]);
          }
          if (
            (anchorNode?.kind !== 'planner' || cmd.planningContext?.kind === 'failure_repair') &&
            cmd.intent !== 'material'
          ) {
            const progressEv = makeEnv(
              state.id,
              state.lastSeq + 2,
              {
                type: 'plan.planner_progress_changed',
                payload: {
                  ...(cmd.anchorNodeId !== undefined ? { anchorNodeId: cmd.anchorNodeId } : {}),
                  progress: { kind: 'planning' },
                },
              },
              ctx,
            );
            return ok([chatEv, progressEv]);
          }
          return ok([chatEv]);
        }

        case 'assistant.abort': {
          if (
            typeof cmd.requestSeq !== 'number' ||
            !Number.isInteger(cmd.requestSeq) ||
            cmd.requestSeq <= 0
          ) {
            return err(makeError('INVALID_COMMAND_PAYLOAD', 'requestSeq must be a positive integer'));
          }
          if (
            cmd.anchorNodeId !== undefined &&
            (typeof cmd.anchorNodeId !== 'string' || !cmd.anchorNodeId.trim())
          ) {
            return err(makeError('INVALID_COMMAND_PAYLOAD', 'anchorNodeId must be a non-empty string'));
          }
          const anchorNode = cmd.anchorNodeId
            ? state.nodes.find((n) => n.id === cmd.anchorNodeId)
            : undefined;
          if (cmd.anchorNodeId && !anchorNode) {
            return err(makeError('PLAN_NODE_NOT_FOUND', `Anchor plan node "${cmd.anchorNodeId}" not found`));
          }
          const rootNode = state.nodes.find((n) => n.kind === 'root');
          const scopeRunId = makeAssistantNodeRunId(state.id, cmd.anchorNodeId, rootNode?.id);
          const reqState = state.assistantRequests?.[scopeRunId];
          if (!reqState || reqState.requestSeq !== cmd.requestSeq) {
            return err(
              makeError('INVALID_STATE_TRANSITION', 'Assistant request is not active or requestSeq is stale'),
            );
          }
          if (reqState.status === 'stopping' || reqState.status === 'aborted') {
            return ok([]);
          }
          return ok([
            makeEnv(
              state.id,
              state.lastSeq + 1,
              {
                type: 'plan.assistant_abort_requested',
                payload: {
                  ...(cmd.anchorNodeId !== undefined ? { anchorNodeId: cmd.anchorNodeId } : {}),
                  requestSeq: cmd.requestSeq,
                  ...(cmd.reason !== undefined ? { reason: cmd.reason } : {}),
                },
              },
              ctx,
            ),
          ]);
        }

        case 'assistant.reset': {
          if (cmd.anchorNodeId && !state.nodes.some((n) => n.id === cmd.anchorNodeId)) {
            return err(makeError('PLAN_NODE_NOT_FOUND', `Anchor plan node "${cmd.anchorNodeId}" not found`));
          }
          return ok([
            makeEnv(
              state.id,
              state.lastSeq + 1,
              {
                type: 'plan.assistant_reset',
                payload: {
                  ...(cmd.anchorNodeId !== undefined ? { anchorNodeId: cmd.anchorNodeId } : {}),
                },
              },
              ctx,
            ),
          ]);
        }

        case 'plan.pause': {
          return ok([
            makeEnv(
              state.id,
              state.lastSeq + 1,
              { type: 'plan.paused', payload: { ...(cmd.reason ? { reason: cmd.reason } : {}) } },
              ctx,
            ),
          ]);
        }

        case 'plan.resume': {
          if (state.status !== 'paused') return ok([]);
          const resumed = makeEnv(state.id, state.lastSeq + 1, { type: 'plan.resumed', payload: {} }, ctx);
          const active = evolvePlan(state, resumed);
          return ok([
            resumed,
            ...buildReadyCascadeEvents(active, ctx, resumed.seq + 1, {
              initialCompletedIds: new Set(active.nodes.map((node) => node.id)),
              excludeWorkNodeIds: new Set(
                active.nodes.filter((node) => node.dispatchKey).map((node) => node.id),
              ),
            }),
          ]);
        }

        case 'plan.lock_release_manual': {
          const target = state.nodes.find((n) => n.id === cmd.planNodeId);
          if (target?.kind !== 'lock_acquire') {
            return err(makeError('PLAN_NODE_NOT_FOUND', `Lock acquire node "${cmd.planNodeId}" not found`));
          }
          const ev = makeEnv(
            state.id,
            state.lastSeq + 1,
            {
              type: 'plan.node_synced',
              payload: {
                planNodeId: target.id,
                nodeStatus: target.status === 'waiting' ? 'cancelled' : target.status,
                released: true,
                waitingBucket: null,
                queuePosition: null,
                holderSummary: null,
                errorMessage: null,
              },
            },
            ctx,
          );
          return ok([ev]);
        }

        case 'plan.close': {
          if (cmd.status !== 'cancelled') {
            const issue = planCompletionBlocker(planCompletion(state, cmd.leases, cmd.runs));
            if (issue) return err(makeError('INVALID_STATE_TRANSITION', '规划尚未完成 · ' + issue.reason));
          }
          const stops: EventEnvelope<PlanEvent['type'], PlanEvent['payload']>[] = [];
          if (cmd.status === 'cancelled') {
            const nodes = stopWishes(state, ctx);
            if (nodes.length) stops.push(wishEvent(state, { nodes }, ctx));
          }
          return ok([
            ...stops,
            makeEnv(
              state.id,
              state.lastSeq + stops.length + 1,
              {
                type: 'plan.closed',
                payload: { status: cmd.status ?? 'done', ...(cmd.reason ? { reason: cmd.reason } : {}) },
              },
              ctx,
            ),
          ]);
        }
      }
    }

    // Signals
    const sig = input.signal;
    if (!state.lastSeq) return ok([]);
    if ('planNodeId' in sig && state.nodes.some((n) => n.id === sig.planNodeId && n.draft)) return ok([]);
    const changed = (r: PlanRecovery, seq = state.lastSeq + 1) =>
      makeEnv(state.id, seq, { type: 'plan.recovery_changed', payload: r }, ctx);
    switch (sig.type) {
      case 'recovery.check':
        return ok(
          recoveryUpdates(state, failedAttempt, () => ctx.newId('event') as unknown as RecoveryId, false).map(
            (r, i) => changed(r, state.lastSeq + 1 + i),
          ),
        );
      case 'recovery.result': {
        const rec = state.recoveries?.find((r) => r.id === sig.id);
        if (
          !rec ||
          !['planning', 'waiting_lock', 'running', 'awaiting_confirmation'].includes(rec.phase.status)
        )
          return ok([]);
        if (sig.result === 'granted' && rec.phase.status !== 'waiting_lock') return ok([]);
        if (
          sig.result === 'granted' &&
          rec.phase.status === 'waiting_lock' &&
          state.settings.recovery?.mode !== 'manual' &&
          validSources(state, rec, failedAttempt) &&
          state.status === 'active'
        ) {
          const chain = [...(rec.chainNodeIds ?? [])];
          const index = chain.indexOf(rec.failures[0]!.nodeId);
          if (index >= 0) chain.splice(index, 1, ...rec.phase.nodeIds);
          else chain.push(...rec.phase.nodeIds);
          const start = changed({
            ...rec,
            confirmedRepairId: rec.phase.repairId,
            phase: { ...rec.phase, status: 'running', nodeIds: chain },
          });
          const confirmed = planDecider.decide(
            evolvePlan(state, start),
            {
              source: 'command',
              command: {
                type: 'plan.repair_confirm',
                planId: state.id,
                repairId: rec.phase.repairId,
                seenSeq: start.seq,
              },
            },
            ctx,
          );
          if (confirmed.ok) return ok([start, ...confirmed.value]);
        }
        return ok([
          changed({
            ...rec,
            phase: {
              status: 'paused',
              reason:
                sig.result === 'interrupted'
                  ? 'interrupted'
                  : sig.result === 'granted'
                    ? 'source_unavailable'
                    : 'planning_failed',
              ...(sig.message ? { message: sig.message } : {}),
            },
          }),
        ]);
      }
      case 'node.inputs_ready': {
        const target = state.nodes.find((n) => n.id === sig.planNodeId);
        if (!target || target.inputReceipt) return ok([]);
        return ok([
          makeEnv(
            state.id,
            state.lastSeq + 1,
            { type: 'plan.branch_patched', payload: { planNodeId: target.id, inputReceipt: sig.receipt } },
            ctx,
          ),
        ]);
      }
      case 'node.execution_failed': {
        const n = state.nodes.find((x) => x.id === sig.planNodeId);
        if (!n || n.draft || n.status === 'completed') return ok([]);
        return ok([
          makeEnv(
            state.id,
            state.lastSeq + 1,
            {
              type: 'plan.node_synced',
              payload: {
                planNodeId: n.id,
                nodeStatus: 'failed',
                deliverySummary: sig.message,
                ...(sig.failedLeaseId ? { failedLeaseId: sig.failedLeaseId } : {}),
                ...(sig.conflictFiles ? { mergeConflictFiles: sig.conflictFiles } : {}),
              },
            },
            ctx,
          ),
        ]);
      }

      case 'work.linked_status': {
        const node = state.nodes.find((n) => n.id === sig.planNodeId);
        if (!node || node.draft || node.failedAttempts?.some((t) => t.workId === sig.workId)) return ok([]);
        const events: EventEnvelope<PlanEvent['type'], PlanEvent['payload']>[] = [
          makeEnv(
            state.id,
            state.lastSeq + 1,
            {
              type: 'plan.node_synced',
              payload: {
                planNodeId: sig.planNodeId,
                workId: sig.workId,
                workStatus: sig.workStatus,
                ...(sig.workTimingActive !== undefined ? { workTimingActive: sig.workTimingActive } : {}),
                ...(sig.stepProgress !== undefined ? { stepProgress: sig.stepProgress } : {}),
                ...(sig.deliverySummary !== undefined ? { deliverySummary: sig.deliverySummary } : {}),
                ...(sig.artifactRefs !== undefined ? { artifactRefs: sig.artifactRefs } : {}),
                ...(sig.mergeStatus !== undefined ? { mergeStatus: sig.mergeStatus } : {}),
              },
            },
            ctx,
          ),
        ];
        const next = evolvePlan(state, events[0]!);
        const seq = events[0]!.seq + 1;
        const syncedNode = next.nodes.find((n) => n.id === sig.planNodeId);
        const initialCompletedIds =
          syncedNode && isUpstreamPlanNodeReady(syncedNode) ? new Set([sig.planNodeId]) : undefined;
        return ok([
          ...events,
          ...buildReadyCascadeEvents(next, ctx, seq, {
            ...(initialCompletedIds ? { initialCompletedIds } : {}),
          }),
        ]);
      }

      case 'work.merge_status': {
        const node = state.nodes.find((n) => n.id === sig.planNodeId);
        if (!node || node.failedAttempts?.some((t) => t.workId === sig.workId)) return ok([]);
        const events: EventEnvelope<PlanEvent['type'], PlanEvent['payload']>[] = [
          makeEnv(
            state.id,
            state.lastSeq + 1,
            {
              type: 'plan.node_synced',
              payload: {
                planNodeId: sig.planNodeId,
                ...(sig.workId !== undefined ? { workId: sig.workId } : {}),
                mergeStatus: sig.mergeStatus,
                ...(sig.mergedAtMs !== undefined ? { mergedAtMs: sig.mergedAtMs } : {}),
                ...(sig.mergeConflictFiles !== undefined
                  ? { mergeConflictFiles: sig.mergeConflictFiles }
                  : {}),
                ...(sig.mergeResolveRunId !== undefined ? { mergeResolveRunId: sig.mergeResolveRunId } : {}),
                ...(sig.mergeErrorSummary !== undefined ? { mergeErrorSummary: sig.mergeErrorSummary } : {}),
              },
            },
            ctx,
          ),
        ];
        if (sig.mergeStatus === 'merged' && node.mergeStatus !== 'merged') {
          events.push(
            makeEnv(
              state.id,
              state.lastSeq + 2,
              {
                type: 'plan.timeline_appended',
                payload: {
                  entry: {
                    kind: 'decision',
                    at: sig.mergedAtMs ?? ctx.nowMs,
                    summary: `子分支「${node.title}」已合入规划分支${sig.targetBranch ? ` ${sig.targetBranch}` : ''}`,
                    actions: ['auto_merge_to_parent'],
                  },
                },
              },
              ctx,
            ),
          );
        }
        let next = state;
        for (const ev of events) {
          next = evolvePlan(next, ev);
        }
        const seq = next.lastSeq + 1;
        const syncedNode = next.nodes.find((n) => n.id === sig.planNodeId);
        const initialCompletedIds =
          syncedNode && isUpstreamPlanNodeReady(syncedNode) ? new Set([sig.planNodeId]) : undefined;
        return ok([
          ...events,
          ...buildReadyCascadeEvents(next, ctx, seq, {
            ...(initialCompletedIds ? { initialCompletedIds } : {}),
          }),
        ]);
      }

      case 'wish.tree': {
        if (state.status === 'cancelled' || state.status === 'done') return ok([]);
        const owner = state.nodes.find((n) => n.id === sig.planNodeId)?.wishTree;
        const { nodes, removedNodeIds = [] } = sig.change;
        const foreign =
          nodes.some((n) => n.wishTree?.treeId !== owner?.treeId) ||
          state.nodes.some((n) => removedNodeIds.includes(n.id) && n.wishTree?.treeId !== owner?.treeId);
        if (!owner || owner.rev !== sig.rev || foreign) return err(makeError('STALE_VIEW', '许愿状态已变化'));
        return ok([wishEvent(state, sig.change, ctx)]);
      }

      case 'wish.sync': {
        if (state.status === 'cancelled' || state.status === 'done') return ok([]);
        const n = state.nodes.find((n) => n.id === sig.planNodeId),
          w = sig.well;
        if (
          !n?.wish ||
          n.kind !== 'run' ||
          (n.well?.rev ?? 0) + 1 !== w.rev ||
          n.status === 'archived' ||
          n.status === 'superseded'
        )
          return err(makeError('STALE_VIEW', '许愿状态已变化'));
        const completed = w.phase === 'achieved';
        const ev = makeEnv(
          state.id,
          state.lastSeq + 1,
          {
            type: 'plan.node_synced',
            payload: {
              planNodeId: n.id,
              well: w,
              nodeStatus: completed
                ? 'completed'
                : w.phase === 'failed'
                  ? 'failed'
                  : w.phase === 'stopped'
                    ? 'cancelled'
                    : w.since === null
                      ? 'waiting'
                      : 'running',
              ...(sig.leaseId ? { leaseId: sig.leaseId } : {}),
              ...(completed ? { artifactRefs: w.files, deliverySummary: w.summary } : {}),
            },
          },
          ctx,
        );
        return ok([
          ev,
          ...(completed || w.phase === 'failed'
            ? buildReadyCascadeEvents(evolvePlan(state, ev), ctx, ev.seq + 1, {
                ...(completed ? { initialCompletedIds: new Set([n.id]) } : {}),
              })
            : []),
        ]);
      }
      case 'run.linked_status': {
        const node = state.nodes.find((n) => n.id === sig.planNodeId);
        if (
          node?.kind !== 'run' ||
          node.wish ||
          node.draft ||
          node.failedAttempts?.some((t) => t.runId === sig.runId)
        )
          return ok([]);
        const ev = makeEnv(
          state.id,
          state.lastSeq + 1,
          {
            type: 'plan.node_synced',
            payload: {
              planNodeId: sig.planNodeId,
              runId: sig.runId,
              ...(sig.latestCompletedReply !== undefined
                ? { latestCompletedReply: sig.latestCompletedReply }
                : node.runId !== sig.runId
                  ? { latestCompletedReply: null }
                  : {}),
              nodeStatus: sig.nodeStatus,
              ...(sig.artifactRefs ? { artifactRefs: sig.artifactRefs } : {}),
              ...(sig.deliverySummary !== undefined ? { deliverySummary: sig.deliverySummary } : {}),
              ...(sig.turnCount !== undefined ? { turnCount: sig.turnCount } : {}),
              ...(sig.leaseId !== undefined ? { leaseId: sig.leaseId } : {}),
            },
          },
          ctx,
        );
        const next = evolvePlan(state, ev);
        const syncedNode = next.nodes.find((n) => n.id === sig.planNodeId);
        const initialCompletedIds =
          syncedNode && isUpstreamPlanNodeReady(syncedNode) ? new Set([sig.planNodeId]) : undefined;
        return ok([
          ev,
          ...buildReadyCascadeEvents(next, ctx, ev.seq + 1, {
            ...(initialCompletedIds ? { initialCompletedIds } : {}),
          }),
        ]);
      }

      case 'branch_fork.synced': {
        const node = state.nodes.find((n) => n.id === sig.planNodeId && n.kind === 'branch_fork');
        if (!node) return ok([]);
        const ev = makeEnv(
          state.id,
          state.lastSeq + 1,
          {
            type: 'plan.node_synced',
            payload: {
              planNodeId: sig.planNodeId,
              nodeStatus: sig.nodeStatus,
              ...(sig.leaseId !== undefined ? { leaseId: sig.leaseId } : {}),
              ...(sig.branchName !== undefined ? { branchName: sig.branchName } : {}),
              ...(sig.baseBranch !== undefined ? { baseBranch: sig.baseBranch } : {}),
              ...(sig.targetBranch !== undefined ? { targetBranch: sig.targetBranch } : {}),
              ...(sig.effectiveCwd !== undefined ? { effectiveCwd: sig.effectiveCwd } : {}),
              ...(sig.errorMessage !== undefined ? { errorMessage: sig.errorMessage } : {}),
            },
          },
          ctx,
        );
        const next = evolvePlan(state, ev);
        const syncedNode = next.nodes.find((n) => n.id === sig.planNodeId);
        const initialCompletedIds =
          syncedNode && isUpstreamPlanNodeReady(syncedNode) ? new Set([sig.planNodeId]) : undefined;
        return ok([
          ev,
          ...buildReadyCascadeEvents(next, ctx, ev.seq + 1, {
            ...(initialCompletedIds ? { initialCompletedIds } : {}),
          }),
        ]);
      }

      case 'branch_merge.synced': {
        const node = state.nodes.find(
          (n) => n.id === sig.planNodeId && (n.kind === 'branch_merge' || n.kind === 'land'),
        );
        if (!node || node.status === 'failed' || node.status === 'completed' || node.draft) return ok([]);
        if (
          sig.preflight &&
          sig.nodeStatus !== 'failed' &&
          node.kind === 'branch_merge' &&
          ((node.status === 'running' && (node.mergeStatus === 'queued' || node.mergeStatus === 'merging')) ||
            node.status === 'archived' ||
            (node.targetBranch && node.targetBranch !== sig.preflight.targetBranch))
        )
          return ok([]);
        const ev = makeEnv(
          state.id,
          state.lastSeq + 1,
          {
            type: 'plan.node_synced',
            payload: {
              planNodeId: sig.planNodeId,
              nodeStatus: sig.nodeStatus,
              ...(sig.mergeStatus !== undefined ? { mergeStatus: sig.mergeStatus } : {}),
              ...(sig.targetBranch !== undefined ? { targetBranch: sig.targetBranch } : {}),
              ...(sig.sourceLeaseIds !== undefined ? { sourceLeaseIds: sig.sourceLeaseIds } : {}),
              ...(sig.failedLeaseId ? { failedLeaseId: sig.failedLeaseId } : {}),
              ...(sig.mergedLeaseIds ? { mergedLeaseIds: sig.mergedLeaseIds } : {}),
              ...(sig.mergeConflictFiles !== undefined ? { mergeConflictFiles: sig.mergeConflictFiles } : {}),
              ...(sig.mergeResolveRunId !== undefined ? { mergeResolveRunId: sig.mergeResolveRunId } : {}),
              ...(sig.mergeErrorMessage !== undefined ? { errorMessage: sig.mergeErrorMessage } : {}),
              ...(sig.deliverySummary !== undefined ? { deliverySummary: sig.deliverySummary } : {}),
              ...(sig.preflight !== undefined ? { preflight: sig.preflight } : {}),
              ...(sig.landedCommit !== undefined ? { landedCommit: sig.landedCommit } : {}),
              ...(sig.mergedAtMs !== undefined ? { mergedAtMs: sig.mergedAtMs } : {}),
            },
          },
          ctx,
        );
        const next = evolvePlan(state, ev);
        const syncedNode = next.nodes.find((n) => n.id === sig.planNodeId);
        const initialCompletedIds =
          syncedNode && isUpstreamPlanNodeReady(syncedNode) ? new Set([sig.planNodeId]) : undefined;
        return ok([
          ev,
          ...buildReadyCascadeEvents(next, ctx, ev.seq + 1, {
            ...(initialCompletedIds ? { initialCompletedIds } : {}),
          }),
        ]);
      }

      case 'lock_acquire.synced': {
        const node = state.nodes.find((n) => n.id === sig.planNodeId && n.kind === 'lock_acquire');
        if (!node || node.draft || (sig.dispatchKey !== undefined && sig.dispatchKey !== node.dispatchKey))
          return ok([]);
        const ev = makeEnv(
          state.id,
          state.lastSeq + 1,
          {
            type: 'plan.node_synced',
            payload: {
              planNodeId: sig.planNodeId,
              nodeStatus: sig.nodeStatus,
              ...(sig.acquiredBuckets !== undefined ? { acquiredBuckets: sig.acquiredBuckets } : {}),
              ...(sig.waitingOwnerKey !== undefined ? { waitingOwnerKey: sig.waitingOwnerKey } : {}),
              ...(sig.waitingBucket !== undefined ? { waitingBucket: sig.waitingBucket } : {}),
              ...(sig.queuePosition !== undefined ? { queuePosition: sig.queuePosition } : {}),
              ...(sig.holderSummary !== undefined ? { holderSummary: sig.holderSummary } : {}),
              ...(sig.released !== undefined ? { released: sig.released } : {}),
              ...(sig.pendingRelease !== undefined ? { pendingRelease: sig.pendingRelease } : {}),
              ...(sig.activeUserPaths !== undefined ? { activeUserPaths: sig.activeUserPaths } : {}),
              ...(sig.lockGeneration !== undefined ? { lockGeneration: sig.lockGeneration } : {}),
              ...(sig.revokedByForceRelease !== undefined
                ? { revokedByForceRelease: sig.revokedByForceRelease }
                : {}),
              ...(sig.errorMessage !== undefined ? { errorMessage: sig.errorMessage } : {}),
            },
          },
          ctx,
        );
        const next = evolvePlan(state, ev);
        const syncedNode = next.nodes.find((n) => n.id === sig.planNodeId);
        const initialCompletedIds =
          syncedNode && isUpstreamPlanNodeReady(syncedNode) ? new Set([sig.planNodeId]) : undefined;
        return ok([
          ev,
          ...buildReadyCascadeEvents(next, ctx, ev.seq + 1, {
            ...(initialCompletedIds ? { initialCompletedIds } : {}),
          }),
        ]);
      }

      case 'lock_release.synced': {
        const node = state.nodes.find((n) => n.id === sig.planNodeId && n.kind === 'lock_release');
        if (!node) return ok([]);
        const ev = makeEnv(
          state.id,
          state.lastSeq + 1,
          {
            type: 'plan.node_synced',
            payload: {
              planNodeId: sig.planNodeId,
              nodeStatus: sig.nodeStatus,
              ...(sig.releasedBuckets !== undefined ? { releasedBuckets: sig.releasedBuckets } : {}),
              ...(sig.errorMessage !== undefined ? { errorMessage: sig.errorMessage } : {}),
            },
          },
          ctx,
        );
        const next = evolvePlan(state, ev);
        const syncedNode = next.nodes.find((n) => n.id === sig.planNodeId);
        const initialCompletedIds =
          syncedNode && isUpstreamPlanNodeReady(syncedNode) ? new Set([sig.planNodeId]) : undefined;
        return ok([
          ev,
          ...buildReadyCascadeEvents(next, ctx, ev.seq + 1, {
            ...(initialCompletedIds ? { initialCompletedIds } : {}),
          }),
        ]);
      }

      case 'node.lock_wait': {
        const node = state.nodes.find((n) => n.id === sig.planNodeId);
        if (!node) return ok([]);
        if (sig.lockWaitBucket === null && !node.lockWaitBucket) return ok([]);
        return ok([
          makeEnv(
            state.id,
            state.lastSeq + 1,
            {
              type: 'plan.node_synced',
              payload: {
                planNodeId: sig.planNodeId,
                lockWaitBucket: sig.lockWaitBucket,
                ...(sig.lockWaitOwnerKey !== undefined ? { lockWaitOwnerKey: sig.lockWaitOwnerKey } : {}),
                lockQueuePosition: sig.lockQueuePosition ?? null,
                lockHolderSummary: sig.lockHolderSummary ?? null,
              },
            },
            ctx,
          ),
        ]);
      }

      case 'land.preflight_result': {
        const node = state.nodes.find(
          (n) => n.id === sig.planNodeId && (n.kind === 'land' || n.kind === 'branch_merge'),
        );
        if (
          !node ||
          ((node.kind === 'land' || node.kind === 'branch_merge') &&
            node.targetBranch &&
            node.targetBranch !== sig.report.targetBranch)
        )
          return ok([]);
        return ok([
          makeEnv(
            state.id,
            state.lastSeq + 1,
            {
              type: 'plan.land_preflight_updated',
              payload: { planNodeId: sig.planNodeId, report: sig.report },
            },
            ctx,
          ),
        ]);
      }

      case 'land.completed': {
        const node = state.nodes.find(
          (n) => n.id === sig.planNodeId && (n.kind === 'land' || n.kind === 'branch_merge'),
        );
        if (node?.status !== 'running') return ok([]);
        const ev = makeEnv(
          state.id,
          state.lastSeq + 1,
          {
            type: 'plan.land_completed',
            payload: {
              planNodeId: sig.planNodeId,
              targetBranch: sig.targetBranch,
              ...(sig.sourceBranch !== undefined ? { sourceBranch: sig.sourceBranch } : {}),
              ...(sig.landedCommit !== undefined ? { landedCommit: sig.landedCommit } : {}),
              ...(sig.note !== undefined ? { note: sig.note } : {}),
            },
          },
          ctx,
        );
        const next = evolvePlan(state, ev);
        return ok([
          ev,
          ...buildReadyCascadeEvents(next, ctx, ev.seq + 1, {
            initialCompletedIds: new Set([sig.planNodeId]),
          }),
        ]);
      }

      case 'land.failed': {
        const node = state.nodes.find(
          (n) => n.id === sig.planNodeId && (n.kind === 'land' || n.kind === 'branch_merge'),
        );
        if (!node) return ok([]);
        return ok([
          makeEnv(
            state.id,
            state.lastSeq + 1,
            {
              type: 'plan.land_failed',
              payload: {
                planNodeId: sig.planNodeId,
                errorCode: sig.errorCode,
                ...(sig.failedLeaseId ? { failedLeaseId: sig.failedLeaseId } : {}),
                errorMessage: sig.errorMessage,
                ...(sig.conflictFiles !== undefined ? { conflictFiles: sig.conflictFiles } : {}),
                ...(sig.preflight !== undefined ? { preflight: sig.preflight } : {}),
              },
            },
            ctx,
          ),
        ]);
      }

      case 'wake.fired': {
        if (state.status === 'done' || state.status === 'cancelled') return ok([]);
        if (!state.waits.some((w) => w.waitId === sig.waitId && w.status === 'armed')) return ok([]);
        return ok([
          makeEnv(
            state.id,
            state.lastSeq + 1,
            { type: 'plan.wake_fired', payload: { waitId: sig.waitId, late: sig.late ?? false } },
            ctx,
          ),
        ]);
      }

      case 'planner.aborted': {
        const rootNode = state.nodes.find((n) => n.kind === 'root');
        const scopeRunId = makeAssistantNodeRunId(state.id, sig.anchorNodeId, rootNode?.id);
        const reqState = state.assistantRequests?.[scopeRunId];
        if (!reqState || reqState.requestSeq !== sig.requestSeq || reqState.status === 'aborted') {
          return ok([]);
        }
        return ok(
          buildAssistantAbortedEvents(
            state,
            state.lastSeq + 1,
            sig.anchorNodeId,
            sig.requestSeq,
            reqState,
            sig.reason,
            ctx,
          ),
        );
      }

      case 'planner.progress': {
        if (sig.anchorNodeId && !state.nodes.some((n) => n.id === sig.anchorNodeId)) {
          return ok([]);
        }
        if (sig.requestSeq !== undefined) {
          const rootId = state.nodes.find((n) => n.kind === 'root')?.id;
          const scopeRunId = makeAssistantNodeRunId(state.id, sig.anchorNodeId, rootId);
          const request = state.assistantRequests?.[scopeRunId];
          if (request?.status !== 'running' || request.requestSeq !== sig.requestSeq) return ok([]);
        }
        return ok([
          makeEnv(
            state.id,
            state.lastSeq + 1,
            {
              type: 'plan.planner_progress_changed',
              payload: {
                ...(sig.anchorNodeId !== undefined ? { anchorNodeId: sig.anchorNodeId } : {}),
                ...(sig.roundId !== undefined ? { roundId: sig.roundId } : {}),
                progress: sig.progress,
              },
            },
            ctx,
          ),
        ]);
      }

      case 'planner.proposed': {
        const rootNodeForReq = state.nodes.find((n) => n.kind === 'root');
        const scopeRunIdForReq = makeAssistantNodeRunId(state.id, sig.anchorNodeId, rootNodeForReq?.id);
        const activeReqState = state.assistantRequests?.[scopeRunIdForReq];
        if (sig.requestSeq !== undefined) {
          if (
            !activeReqState ||
            activeReqState.requestSeq !== sig.requestSeq ||
            activeReqState.status === 'aborted'
          ) {
            return ok([]);
          }
          if (activeReqState.status === 'stopping') {
            return ok(
              buildAssistantAbortedEvents(
                state,
                state.lastSeq + 1,
                sig.anchorNodeId,
                sig.requestSeq,
                activeReqState,
                undefined,
                ctx,
              ),
            );
          }
        } else if (activeReqState?.status === 'stopping' || activeReqState?.status === 'aborted') {
          return ok([]);
        }

        const anchorNode = sig.anchorNodeId ? state.nodes.find((n) => n.id === sig.anchorNodeId) : undefined;
        const hasMissingAnchor = sig.anchorNodeId !== undefined && !anchorNode;
        const latestHumanNote = [...state.timeline]
          .reverse()
          .find((e) => e.kind === 'note' && e.by === 'human' && e.anchorNodeId === sig.anchorNodeId);
        const repairContext = latestHumanNote?.kind === 'note' ? latestHumanNote.planningContext : undefined;
        const policy = repairPolicy(state, anchorNode, repairContext);
        const repairing = !!policy;
        const recoveryId = repairContext?.kind === 'failure_repair' ? repairContext.recoveryId : undefined;
        const activeRecovery = recoveryId ? state.recoveries?.find((r) => r.id === recoveryId) : undefined;

        const isPlannerAnchor = anchorNode?.kind === 'planner' && !repairing;
        const isAnchoredSubNode = Boolean(anchorNode && anchorNode.kind !== 'root');
        const anchorId = isAnchoredSubNode ? anchorNode!.id : undefined;
        const selectedSourceSet = new Set<string>(
          isPlannerAnchor ? (anchorNode?.sourceRefs?.nodeIds ?? []) : [],
        );

        const appendCompletedIfNeeded = (
          out: readonly EventEnvelope<PlanEvent['type'], PlanEvent['payload']>[],
        ): readonly EventEnvelope<PlanEvent['type'], PlanEvent['payload']>[] => {
          if (activeReqState?.status !== 'running') return out;
          const nextSeq = out.length > 0 ? out[out.length - 1]!.seq + 1 : state.lastSeq + 1;
          return [
            ...out,
            makeEnv(
              state.id,
              nextSeq,
              {
                type: 'plan.assistant_completed',
                payload: {
                  ...(sig.anchorNodeId !== undefined ? { anchorNodeId: sig.anchorNodeId } : {}),
                  requestSeq: activeReqState.requestSeq,
                },
              },
              ctx,
            ),
          ];
        };

        if (
          recoveryId &&
          (!repairing ||
            activeRecovery?.phase.status !== 'planning' ||
            !validSources(state, activeRecovery, failedAttempt))
        )
          return ok(appendCompletedIfNeeded([]));
        const buildFailureEvents = (
          errorText: string,
          issues: readonly ProposalValidationIssue[],
          noteText?: string,
        ): readonly EventEnvelope<PlanEvent['type'], PlanEvent['payload']>[] => {
          const out: EventEnvelope<PlanEvent['type'], PlanEvent['payload']>[] = [];
          let fSeq = state.lastSeq + 1;
          out.push(
            makeEnv(
              state.id,
              fSeq++,
              {
                type: 'plan.timeline_appended',
                payload: {
                  entry: {
                    kind: 'note',
                    at: ctx.nowMs,
                    text: noteText ?? `规划生成失败，未创建任何节点。${errorText}`,
                    by: 'assistant',
                    ...(sig.anchorNodeId ? { anchorNodeId: sig.anchorNodeId } : {}),
                    validationError: errorText,
                    ...(issues.length > 0 ? { validationIssues: issues } : {}),
                    ...(sig.proposal.rawResponse ? { rawResponse: sig.proposal.rawResponse } : {}),
                  },
                },
              },
              ctx,
            ),
          );
          if (
            isPlannerAnchor &&
            anchorNode &&
            sig.intent !== 'material' &&
            (sig.intent === 'task' || anchorNode.status !== 'completed')
          ) {
            out.push(
              makeEnv(
                state.id,
                fSeq++,
                {
                  type: 'plan.node_synced',
                  payload: {
                    planNodeId: anchorNode.id,
                    nodeStatus: 'failed',
                    deliverySummary: errorText,
                    plannerProgress: { kind: 'failed', message: errorText },
                  },
                },
                ctx,
              ),
            );
          } else if (!isPlannerAnchor) {
            out.push(
              makeEnv(
                state.id,
                fSeq++,
                {
                  type: 'plan.planner_progress_changed',
                  payload: {
                    ...(sig.anchorNodeId !== undefined ? { anchorNodeId: sig.anchorNodeId } : {}),
                    progress: { kind: 'failed', message: errorText },
                  },
                },
                ctx,
              ),
            );
          }
          return appendCompletedIfNeeded(out);
        };

        if (sig.proposal.validationError) {
          const replyStep = sig.proposal.steps.find((s) => s.kind === 'reply');
          const issues = sig.proposal.validationIssues ?? [{ reason: sig.proposal.validationError }];
          return ok(
            buildFailureEvents(
              sig.proposal.validationError,
              issues,
              replyStep?.kind === 'reply' ? replyStep.markdown : undefined,
            ),
          );
        }

        if (hasMissingAnchor) {
          return ok(
            buildFailureEvents('目标锚点节点不存在或已删除', [
              { field: 'anchorNodeId', code: 'DEPENDENCY_INVALID', reason: '目标锚点节点不存在或已删除' },
            ]),
          );
        }

        if (policy) {
          const issues = validateRepairSteps(sig.proposal.steps, policy);
          if (issues.length) return ok(buildFailureEvents(issues.map((i) => i.reason).join('；'), issues));
        }
        const conclusion = sig.proposal.relayOutcome;
        if (
          conclusion &&
          (!anchorNode?.relay ||
            conclusion.kind !== 'no_followup' ||
            !conclusion.reason?.trim() ||
            sig.proposal.steps.some((step) => step.kind !== 'reply'))
        ) {
          return ok(buildFailureEvents('接力结束结论无效或包含其他操作', []));
        }
        if (sig.proposal.steps.length === 0 && conclusion) {
          return planDecider.decide(
            state,
            {
              source: 'signal',
              signal: {
                ...sig,
                proposal: { ...sig.proposal, steps: [{ kind: 'reply', markdown: conclusion.reason }] },
              },
            },
            ctx,
          );
        }
        if (sig.proposal.steps.length === 0) {
          return ok(buildFailureEvents('步骤为空', [{ field: 'steps', reason: '步骤为空' }]));
        }

        const materialPreIssues = validateMaterialDraftProposalSteps(sig.proposal.steps, sig.intent);
        if (materialPreIssues.length > 0) {
          const msg = materialPreIssues
            .map((iss) =>
              iss.stepIndex !== undefined
                ? `第${iss.stepIndex + 1}步${iss.field ? `（${iss.field}）` : ''}：${iss.reason}`
                : iss.reason,
            )
            .join('；');
          return ok(buildFailureEvents(msg, materialPreIssues));
        }

        const rootNodeForCheck = state.nodes.find((n) => n.kind === 'root');
        if (
          repairContext?.kind === 'failure_repair' &&
          (!anchorNode ||
            !failedSource(anchorNode) ||
            failedAttempt(state, anchorNode).attemptId !== repairContext.failedAttemptId)
        )
          return ok(buildFailureEvents('失败记录已变化，请重新规划', []));
        // Only the engine may mark expansion of an already-bound fixed template.
        // Any subsequent model turn is checked against the original assist settings.
        const expanding = sig.templateExpansion && isPlannerAnchor && !!anchorNode?.subPlan;
        const branchAssist = expanding ? 'propose' : state.branchAssist;
        const joinAssist = expanding ? 'propose' : state.joinAssist;
        const integrityIssues = validatePlanProposalIntegrity({
          steps: sig.proposal.steps,
          nodes: state.nodes,
          edges: state.edges,
          scope: state.scope,
          branchAssist,
          joinAssist,
          topologyEditAssist: state.settings.topologyEditAssist ?? 'off',
          ...(sig.anchorNodeId !== undefined ? { anchorNodeId: sig.anchorNodeId } : {}),
          ...(rootNodeForCheck !== undefined ? { rootNodeId: rootNodeForCheck.id } : {}),
          ...(isPlannerAnchor && anchorNode?.sourceRefs?.nodeIds
            ? {
                selectedSourceNodeIds:
                  anchorNode.relay || anchorNode.subPlan ? [] : anchorNode.sourceRefs.nodeIds,
              }
            : {}),
          ...(isPlannerAnchor && anchorNode?.resolvedSelectionIntent
            ? { resolvedSelectionIntent: anchorNode.resolvedSelectionIntent }
            : {}),
          ...(isPlannerAnchor && anchorNode?.pendingClarificationId ? { hasPendingClarification: true } : {}),
          ...(latestHumanNote?.kind === 'note' ? { userPrompt: latestHumanNote.text } : {}),
        });
        if (integrityIssues.length > 0) {
          const formatted = integrityIssues
            .map((iss) =>
              iss.stepIndex !== undefined
                ? `第${iss.stepIndex + 1}步${iss.field ? `（${iss.field}）` : ''}：${iss.reason}`
                : iss.reason,
            )
            .join('；');
          return ok(buildFailureEvents(formatted, integrityIssues));
        }

        const hasTaskExecutionStep = sig.proposal.steps.some(
          (s) => s.kind !== 'reply' && s.kind !== 'request_human' && s.kind !== 'draft_materials',
        );
        const isMaterialFlow =
          sig.intent === 'material' || sig.proposal.steps.some((s) => s.kind === 'draft_materials');
        const hasSelectionSourceRefs = Boolean(
          sig.sourceRefs && (sig.sourceRefs.nodeIds.length > 0 || sig.sourceRefs.materialIds.length > 0),
        );
        const isSelectionTaskDerivation =
          !isAnchoredSubNode &&
          hasSelectionSourceRefs &&
          (sig.entry === 'selection' || sig.intent === 'task');

        const events: EventEnvelope<PlanEvent['type'], PlanEvent['payload']>[] = [];
        let cur = state;
        let seq = state.lastSeq + 1;
        // Keep removal speculative: all validation failures return events built from state.
        const replacement =
          isPlannerAnchor &&
          !isMaterialFlow &&
          !sig.proposal.steps.some((s) => s.kind === 'request_human') &&
          sig.proposal.steps.some(
            (step) =>
              step.kind === 'spawn_work' ||
              step.kind === 'propose_branch' ||
              step.kind === 'propose_branch_fork' ||
              step.kind === 'propose_branch_merge' ||
              step.kind === 'propose_lock_acquire' ||
              step.kind === 'propose_lock_release' ||
              step.kind === 'propose_join' ||
              step.kind === 'arm_wait',
          );
        const tracksChildren =
          anchorNode?.relay ||
          (anchorNode?.kind === 'planner' && anchorNode.subPlan) ||
          state.nodes.some((n) => n.relay && n.relay.source === anchorId);
        // Authorization follows the requested operations, independent of where
        // the conversation started. Managed batches get confirmed together.
        const stageTogether =
          sig.proposal.draftOnly === true ||
          repairing ||
          !!tracksChildren ||
          sig.proposal.steps.some(
            (s) =>
              (s.kind === 'propose_branch_merge' && !!s.targetBranch) ||
              (s.kind === 'propose_join' && s.dependsOn.some((id) => selectedSourceSet.has(id))),
          );
        const draftBranch = stageTogether || branchAssist !== 'auto';
        const origin: Pick<PlanNode, 'plannerDraftOrigin' | 'relayOwner'> =
          replacement && anchorId
            ? {
                ...(tracksChildren ? { relayOwner: anchorId } : {}),
                plannerDraftOrigin: { anchorNodeId: anchorId, requestSeq: sig.requestSeq ?? seq },
              }
            : {};
        if (origin.plannerDraftOrigin) {
          const [first, ...rest] = replaceableDrafts(state, origin.plannerDraftOrigin, sig.proposal);
          if (first) {
            const removal = makeEnv(
              cur.id,
              seq++,
              {
                type: 'plan.branch_removed',
                payload: {
                  planNodeId: first,
                  archived: false,
                  cascadeRemovedIds: rest,
                },
              },
              ctx,
            );
            events.push(removal);
            cur = evolvePlan(cur, removal);
          }
        }
        const pEv = makeEnv(
          cur.id,
          seq++,
          { type: 'plan.proposal_proposed', payload: { proposal: sig.proposal } },
          ctx,
        );
        events.push(pEv);
        cur = evolvePlan(cur, pEv);

        const root = cur.nodes.find((n) => n.kind === 'root');
        const tempNodeMap = new Map<string, PlanNodeId>();
        const downstreamNodeIds = new Set<PlanNodeId>();

        const formatStepFailure = (
          stepIndex: number,
          field: string | undefined,
          reason: string,
        ): {
          readonly message: string;
          readonly issue: import('@nan-studio/protocol').ProposalValidationIssue;
        } => ({
          message: `第${stepIndex + 1}步${field ? `（${field}）` : ''}：${reason}`,
          issue: { stepIndex, ...(field ? { field } : {}), reason },
        });

        const registerTempId = (
          stepIndex: number,
          rawTempId: string | undefined,
          nodeId: PlanNodeId,
        ):
          | { readonly ok: true }
          | {
              readonly ok: false;
              readonly message: string;
              readonly issue: import('@nan-studio/protocol').ProposalValidationIssue;
            } => {
          if (rawTempId === undefined) return { ok: true };
          const trimmed = rawTempId.trim();
          if (
            !trimmed ||
            trimmed !== rawTempId ||
            trimmed === anchorId ||
            cur.nodes.some((n) => n.id === trimmed) ||
            tempNodeMap.has(trimmed)
          ) {
            return {
              ok: false,
              ...formatStepFailure(stepIndex, 'tempId', `临时编号 "${rawTempId}" 无效或重复`),
            };
          }
          tempNodeMap.set(trimmed, nodeId);
          return { ok: true };
        };

        const resolveParent = (
          stepIndex: number,
          rawParent: string | undefined,
        ):
          | { readonly ok: true; readonly nodeId: PlanNodeId | null }
          | {
              readonly ok: false;
              readonly message: string;
              readonly issue: import('@nan-studio/protocol').ProposalValidationIssue;
            } => {
          if (isAnchoredSubNode) {
            if (rawParent !== undefined) {
              const trimmed = rawParent.trim();
              if (!trimmed) {
                return {
                  ok: false,
                  ...formatStepFailure(stepIndex, 'parentNodeId', 'parentNodeId 不能为空'),
                };
              }
              const resolved = (tempNodeMap.get(trimmed) ?? trimmed) as PlanNodeId;
              if (resolved !== anchorId && !downstreamNodeIds.has(resolved)) {
                return {
                  ok: false,
                  ...formatStepFailure(
                    stepIndex,
                    'parentNodeId',
                    `父节点 "${rawParent}" 不在当前锚点子树范围内`,
                  ),
                };
              }
              return { ok: true, nodeId: resolved };
            }
            return { ok: true, nodeId: anchorId ?? null };
          }

          if (rawParent !== undefined) {
            const trimmed = rawParent.trim();
            if (!trimmed) {
              return { ok: false, ...formatStepFailure(stepIndex, 'parentNodeId', 'parentNodeId 不能为空') };
            }
            const resolved = (tempNodeMap.get(trimmed) ?? trimmed) as PlanNodeId;
            if (!cur.nodes.some((n) => n.id === resolved)) {
              return {
                ok: false,
                ...formatStepFailure(stepIndex, 'parentNodeId', `父节点 "${rawParent}" 不存在或尚未创建`),
              };
            }
            return { ok: true, nodeId: resolved };
          }

          if (isSelectionTaskDerivation) {
            return { ok: true, nodeId: null };
          }

          const fallback =
            sig.anchorNodeId && cur.nodes.some((n) => n.id === sig.anchorNodeId)
              ? sig.anchorNodeId
              : (root?.id ?? null);
          return { ok: true, nodeId: fallback };
        };

        const buildAddedBranchPayload = (
          node: PlanNode,
          parentNodeId: PlanNodeId | null,
          edgeKind: PlanEdge['kind'],
          draft: boolean,
        ): Extract<PlanEvent, { readonly type: 'plan.branch_added' }>['payload'] => {
          const finalNode: PlanNode = ['run', 'work', 'planner'].includes(node.kind)
            ? { ...node, sourceRefs: node.sourceRefs ?? { explicit: true, materialIds: [], nodeIds: [] } }
            : node;
          if (parentNodeId === null) {
            return { node: { ...finalNode, ...origin }, edges: [], by: 'assistant' };
          }
          const edge = incomingEdges(ctx, node.id, [parentNodeId], edgeKind, draft)[0]!;
          return { node: { ...finalNode, ...origin }, edge, edges: [edge], by: 'assistant' };
        };

        const resolveDeps = (
          stepIndex: number,
          rawDeps: readonly string[],
          allowRoot: boolean,
          opts?: { readonly allowSelectedExternal?: boolean },
        ):
          | { readonly ok: true; readonly deps: readonly PlanNodeId[] }
          | {
              readonly ok: false;
              readonly message: string;
              readonly issue: import('@nan-studio/protocol').ProposalValidationIssue;
            } => {
          const resolvedDeps: PlanNodeId[] = [];
          const seenDeps = new Set<PlanNodeId>();
          for (const rawDep of rawDeps) {
            const trimmedDep = rawDep.trim();
            if (!trimmedDep) {
              return { ok: false, ...formatStepFailure(stepIndex, 'dependsOn', '依赖节点编号不能为空') };
            }
            const resolved = (tempNodeMap.get(trimmedDep) ?? trimmedDep) as PlanNodeId;
            if (isAnchoredSubNode) {
              if (resolved === anchorId) {
                if (isPlannerAnchor && opts?.allowSelectedExternal) {
                  return {
                    ok: false,
                    ...formatStepFailure(stepIndex, 'dependsOn', '汇合节点不能依赖当前规划任务自身'),
                  };
                }
              } else if (downstreamNodeIds.has(resolved)) {
                if (opts?.allowSelectedExternal) {
                  const depNode = cur.nodes.find((n) => n.id === resolved);
                  if (!depNode || !isValidJoinDependencyNode(depNode)) {
                    return {
                      ok: false,
                      ...formatStepFailure(
                        stepIndex,
                        'dependsOn',
                        depNode?.kind === 'join'
                          ? '不支持汇合节点直接依赖另一个汇合节点'
                          : `节点 "${rawDep}" 的类型不可作为汇合执行依赖`,
                      ),
                    };
                  }
                }
              } else if (opts?.allowSelectedExternal && isPlannerAnchor && selectedSourceSet.has(resolved)) {
                const depNode = cur.nodes.find((n) => n.id === resolved);
                if (!depNode || !canAuthorizeExternalJoinSource(depNode, selectedSourceSet)) {
                  return {
                    ok: false,
                    ...formatStepFailure(
                      stepIndex,
                      'dependsOn',
                      `选中节点 "${rawDep}" 类型或状态不可作为汇合执行依赖`,
                    ),
                  };
                }
              } else {
                return {
                  ok: false,
                  ...formatStepFailure(stepIndex, 'dependsOn', `依赖节点 "${rawDep}" 不在当前锚点子树范围内`),
                };
              }
            } else {
              const depNode = cur.nodes.find((n) => n.id === resolved && (allowRoot || n.kind !== 'root'));
              if (!depNode || (opts?.allowSelectedExternal && !isValidJoinDependencyNode(depNode))) {
                return {
                  ok: false,
                  ...formatStepFailure(
                    stepIndex,
                    'dependsOn',
                    `依赖节点 "${rawDep}" 不存在、尚未创建或不可作为合回/汇合来源`,
                  ),
                };
              }
            }
            if (!seenDeps.has(resolved)) {
              seenDeps.add(resolved);
              resolvedDeps.push(resolved);
            }
          }
          if (resolvedDeps.length === 0) {
            return { ok: false, ...formatStepFailure(stepIndex, 'dependsOn', '缺少有效依赖节点') };
          }
          return { ok: true, deps: resolvedDeps };
        };

        let clarificationQuestion: AssistantDecisionQuestion | undefined;
        let createdTopology = false;
        const cascadeFrom = new Set<PlanNodeId>();
        const relays = new Map<PlanNodeId, readonly import('@nan-studio/protocol').RelaySettings[]>();
        const batchTargets = sig.proposal.steps.flatMap((step) =>
          step.kind === 'propose_patch_node' && step.sourceRefs ? [step.planNodeId] : [],
        );
        if (new Set(batchTargets).size !== batchTargets.length)
          return ok(
            buildFailureEvents('同一草稿只能提交一份引用清单', [{ field: 'sourceRefs', reason: '重复目标' }]),
          );
        const referenceBatch = String(state.lastSeq + 1);
        const mapRefs = (refs: PlanNodeSourceRefs) => {
          const map = (id: string) => tempNodeMap.get(id) ?? (id as PlanNodeId);
          return {
            ...refs,
            explicit: true,
            nodeIds: refs.nodeIds.map(map),
            ...(refs.reviewSources?.delivery
              ? { reviewSources: { ...refs.reviewSources, delivery: map(refs.reviewSources.delivery) } }
              : {}),
            ...(refs.rounds
              ? { rounds: Object.fromEntries(Object.entries(refs.rounds).map(([key, n]) => [map(key), n])) }
              : {}),
            ...(refs.slots
              ? { slots: Object.fromEntries(Object.entries(refs.slots).map(([key, n]) => [map(key), n])) }
              : {}),
          };
        };

        for (const [stepIndex, step] of sig.proposal.steps.entries()) {
          const mapped =
            (step.kind === 'propose_branch' || step.kind === 'propose_patch_node') && step.sourceRefs
              ? mapRefs(step.sourceRefs)
              : undefined;
          if (mapped) {
            const anchor = state.nodes.find((n) => n.id === anchorId);
            const valid =
              isPlanNodeSourceRefsValid(mapped) &&
              mapped.nodeIds.every((id) => {
                const n = cur.nodes.find((x) => x.id === id);
                return (
                  n &&
                  ['work', 'run', 'planner', 'join'].includes(n.kind) &&
                  (!isAnchoredSubNode ||
                    id === anchorId ||
                    downstreamNodeIds.has(id) ||
                    anchor?.sourceRefs?.nodeIds.includes(id) ||
                    sig.sourceRefs?.nodeIds.includes(id))
                );
              }) &&
              mapped.materialIds.every(
                (id) =>
                  !isAnchoredSubNode ||
                  anchor?.sourceRefs?.materialIds.includes(id) ||
                  sig.sourceRefs?.materialIds.includes(id),
              );
            if (!valid)
              return ok(
                buildFailureEvents('引用不存在或超出当前规划范围', [
                  { stepIndex, field: 'sourceRefs', reason: '请检查来源和授权' },
                ]),
              );
          }
          if (step.kind === 'propose_branch') {
            if (branchAssist === 'off') {
              const f = formatStepFailure(stepIndex, 'kind', '当前已关闭分支协助（branchAssist=off）');
              return ok(buildFailureEvents(f.message, [f.issue]));
            }
            if (
              cur.scope.kind === 'workspace' &&
              step.workspaceId &&
              step.workspaceId !== cur.scope.workspaceId
            ) {
              const f = formatStepFailure(stepIndex, 'workspaceId', '工作区超出当前规划范围');
              return ok(buildFailureEvents(f.message, [f.issue]));
            }
            if (
              step.inlineFlow &&
              (step.nodeKind === 'run' || step.agentId || step.flowId || step.workspaceId || step.nodeId)
            ) {
              const f = formatStepFailure(stepIndex, 'inlineFlow', '临时流程只能单独绑定本地工作节点');
              return ok(buildFailureEvents(f.message, [f.issue]));
            }
            const parentRes = resolveParent(stepIndex, step.parentNodeId);
            if (!parentRes.ok) {
              return ok(buildFailureEvents(parentRes.message, [parentRes.issue]));
            }
            const cnId = ctx.newId('plan_node');
            const tempRes = registerTempId(stepIndex, step.tempId, cnId);
            if (!tempRes.ok) {
              return ok(buildFailureEvents(tempRes.message, [tempRes.issue]));
            }
            if (step.wish)
              return ok(
                buildFailureEvents('许愿只能由用户在画布上开始', [
                  { stepIndex, field: 'wish', reason: '请改用普通步骤' },
                ]),
              );
            const isDraft = draftBranch || !!step.inlineFlow || !!step.wish;
            const node: PlanNode = step.subPlan
              ? {
                  id: cnId,
                  kind: 'planner',
                  title: step.title,
                  goal: step.goal || step.title,
                  subPlan: step.subPlan,
                  ...(step.flowId ? { flowId: step.flowId } : {}),
                  draft: isDraft,
                  status: isDraft ? 'draft' : 'pending',
                }
              : taskNode(cur, cnId, step.wish ? 'run' : (step.nodeKind ?? 'work'), isDraft, step);
            const parent = cur.nodes.find((n) => n.id === parentRes.nodeId);
            // Template planners start through the same ready signal as other queued planners.
            // Only work and chat nodes are dispatched directly on branch_added.
            if (node.kind === 'planner' && !isDraft) cascadeFrom.add(cnId);
            const ready =
              cur.status === 'active' &&
              node.kind !== 'planner' &&
              !isDraft &&
              (!parent || isUpstreamPlanNodeReady(parent)) &&
              hasWorkSlot(cur);
            const bEv = makeEnv(
              cur.id,
              seq++,
              {
                type: 'plan.branch_added',
                payload: buildAddedBranchPayload(
                  {
                    ...node,
                    ...(expanding && step.takeInputs && anchorNode?.initialImages?.length
                      ? { initialImages: anchorNode.initialImages }
                      : {}),
                    ...(mapped ? { sourceRefs: mapped } : {}),
                    ...(anchorNode?.kind === 'planner' && anchorNode.subPlan && step.publishOutput
                      ? { publishOutput: true, ...(step.tempId ? { publishedStep: step.tempId } : {}) }
                      : {}),
                    ...(ready ? { dispatchKey: ctx.newId('event') } : {}),
                  },
                  parentRes.nodeId,
                  'branch',
                  isDraft,
                ),
              },
              ctx,
            );
            events.push(bEv);
            cur = evolvePlan(cur, bEv);
            if (step.flowRelay) relays.set(cnId, [step.flowRelay]);
            if (step.relayChain) relays.set(cnId, step.relayChain);
            if (!relays.has(cnId) && typeof step.relayPrompt === 'string' && step.relayPrompt.trim())
              relays.set(cnId, [
                { prompt: step.relayPrompt.trim(), auto: !!anchorNode?.relay?.settings.auto },
              ]);
            downstreamNodeIds.add(cnId);
            createdTopology = true;
          } else if (step.kind === 'propose_branch_fork') {
            if (branchAssist === 'off') {
              const f = formatStepFailure(stepIndex, 'kind', '当前已关闭分支协助（branchAssist=off）');
              return ok(buildFailureEvents(f.message, [f.issue]));
            }
            if (
              cur.scope.kind === 'workspace' &&
              step.workspaceId &&
              step.workspaceId !== cur.scope.workspaceId
            ) {
              const f = formatStepFailure(stepIndex, 'workspaceId', '工作区超出当前规划范围');
              return ok(buildFailureEvents(f.message, [f.issue]));
            }
            const parentRes = resolveParent(stepIndex, step.parentNodeId);
            if (!parentRes.ok) {
              return ok(buildFailureEvents(parentRes.message, [parentRes.issue]));
            }
            const cnId = ctx.newId('plan_node');
            const tempRes = registerTempId(stepIndex, step.tempId, cnId);
            if (!tempRes.ok) {
              return ok(buildFailureEvents(tempRes.message, [tempRes.issue]));
            }
            const isDraft = draftBranch;
            const node: PlanNode = {
              id: cnId,
              kind: 'branch_fork',
              title: step.title?.trim() || (step.branchName ? `拉出 ${step.branchName}` : '拉出分支'),
              draft: isDraft,
              status: isDraft ? 'draft' : 'pending',
              ...(step.branchName?.trim() ? { branchName: step.branchName.trim() } : {}),
              ...(step.workspaceId
                ? { workspaceId: step.workspaceId }
                : cur.defaultWorkspaceId
                  ? { workspaceId: cur.defaultWorkspaceId }
                  : {}),
            };
            const fEv = makeEnv(
              cur.id,
              seq++,
              {
                type: 'plan.branch_added',
                payload: buildAddedBranchPayload(node, parentRes.nodeId, 'sys', isDraft),
              },
              ctx,
            );
            events.push(fEv);
            cur = evolvePlan(cur, fEv);
            downstreamNodeIds.add(cnId);
          } else if (step.kind === 'propose_branch_merge') {
            if (joinAssist === 'off') {
              const f = formatStepFailure(stepIndex, 'kind', '当前已关闭汇合协助（joinAssist=off）');
              return ok(buildFailureEvents(f.message, [f.issue]));
            }
            const depsRes = resolveDeps(stepIndex, step.dependsOn, false);
            if (!depsRes.ok) {
              return ok(buildFailureEvents(depsRes.message, [depsRes.issue]));
            }
            const mId = ctx.newId('plan_node');
            const tempRes = registerTempId(stepIndex, step.tempId, mId);
            if (!tempRes.ok) {
              return ok(buildFailureEvents(tempRes.message, [tempRes.issue]));
            }
            const isDraft = true;
            const node: PlanNode = {
              id: mId,
              kind: 'branch_merge',
              ...(!step.targetBranch?.trim() &&
              cur.settings.autoMergeToParentBranch !== false &&
              (anchorNode?.relay?.settings.auto ||
                (anchorNode?.kind === 'planner' && anchorNode.subPlan && !anchorNode.previewSubPlan))
                ? { parentOnly: true }
                : {}),
              title: step.title?.trim() || (step.targetBranch ? `合回 ${step.targetBranch}` : '合回分支'),
              draft: isDraft,
              status: isDraft ? 'draft' : 'pending',
              ...(step.targetBranch?.trim() ? { targetBranch: step.targetBranch.trim() } : {}),
              landingStyle: step.landingStyle ?? 'squash',
              releaseAfter: step.releaseAfter ?? true,

              ...(cur.defaultWorkspaceId ? { workspaceId: cur.defaultWorkspaceId } : {}),
            };
            const edges: PlanEdge[] = depsRes.deps.map((dep) => ({
              id: ctx.newId('plan_edge'),
              from: dep,
              to: mId,
              kind: 'sys',
              draft: isDraft,
            }));
            const mEv = makeEnv(
              cur.id,
              seq++,
              {
                type: 'plan.branch_added',
                payload: {
                  node: { ...node, ...origin },
                  ...(edges.length === 1 ? { edge: edges[0] } : {}),
                  edges,
                  by: 'assistant',
                },
              },
              ctx,
            );
            events.push(mEv);
            cur = evolvePlan(cur, mEv);
            downstreamNodeIds.add(mId);
          } else if (step.kind === 'propose_lock_acquire') {
            if (branchAssist === 'off') {
              const f = formatStepFailure(stepIndex, 'kind', '当前已关闭分支协助（branchAssist=off）');
              return ok(buildFailureEvents(f.message, [f.issue]));
            }
            if (step.lockIds.length === 0 || step.lockIds.some((id) => !id.trim())) {
              const f = formatStepFailure(stepIndex, 'lockIds', '资源锁列表不能为空');
              return ok(buildFailureEvents(f.message, [f.issue]));
            }
            const parentRes = resolveParent(stepIndex, step.parentNodeId);
            if (!parentRes.ok) {
              return ok(buildFailureEvents(parentRes.message, [parentRes.issue]));
            }
            const cnId = ctx.newId('plan_node');
            const tempRes = registerTempId(stepIndex, step.tempId, cnId);
            if (!tempRes.ok) {
              return ok(buildFailureEvents(tempRes.message, [tempRes.issue]));
            }
            const isDraft = draftBranch;
            const node: PlanNode = {
              id: cnId,
              kind: 'lock_acquire',
              title: step.title.trim() || '申请资源锁',
              draft: isDraft,
              status: isDraft ? 'draft' : 'pending',
              lockIds: step.lockIds,
              ...(cur.defaultWorkspaceId ? { workspaceId: cur.defaultWorkspaceId } : {}),
            };
            const lEv = makeEnv(
              cur.id,
              seq++,
              {
                type: 'plan.branch_added',
                payload: buildAddedBranchPayload(node, parentRes.nodeId, 'sys', isDraft),
              },
              ctx,
            );
            events.push(lEv);
            cur = evolvePlan(cur, lEv);
            downstreamNodeIds.add(cnId);
          } else if (step.kind === 'propose_lock_release') {
            if (branchAssist === 'off') {
              const f = formatStepFailure(stepIndex, 'kind', '当前已关闭分支协助（branchAssist=off）');
              return ok(buildFailureEvents(f.message, [f.issue]));
            }
            let resolvedDeps: readonly PlanNodeId[];
            if (step.dependsOn !== undefined) {
              const depsRes = resolveDeps(stepIndex, step.dependsOn, false);
              if (!depsRes.ok) {
                return ok(buildFailureEvents(depsRes.message, [depsRes.issue]));
              }
              resolvedDeps = depsRes.deps;
            } else if (step.parentNodeId !== undefined) {
              const parentRes = resolveParent(stepIndex, step.parentNodeId);
              if (!parentRes.ok) {
                return ok(buildFailureEvents(parentRes.message, [parentRes.issue]));
              }
              resolvedDeps = parentRes.nodeId ? [parentRes.nodeId] : [];
            } else {
              const fallback =
                sig.anchorNodeId && cur.nodes.some((n) => n.id === sig.anchorNodeId)
                  ? sig.anchorNodeId
                  : root?.id;
              resolvedDeps = fallback ? [fallback] : [];
            }
            const rId = ctx.newId('plan_node');
            const tempRes = registerTempId(stepIndex, step.tempId, rId);
            if (!tempRes.ok) {
              return ok(buildFailureEvents(tempRes.message, [tempRes.issue]));
            }
            const isDraft = draftBranch;
            const node: PlanNode = {
              id: rId,
              kind: 'lock_release',
              title: step.title.trim() || '释放资源锁',
              draft: isDraft,
              status: isDraft ? 'draft' : 'pending',
              ...(step.lockIds && step.lockIds.length > 0 ? { lockIds: step.lockIds } : {}),
              ...(cur.defaultWorkspaceId ? { workspaceId: cur.defaultWorkspaceId } : {}),
            };
            const edges: PlanEdge[] = resolvedDeps.map((dep) => ({
              id: ctx.newId('plan_edge'),
              from: dep,
              to: rId,
              kind: 'sys',
              draft: isDraft,
            }));
            const rEv = makeEnv(
              cur.id,
              seq++,
              {
                type: 'plan.branch_added',
                payload: {
                  node: { ...node, ...origin },
                  ...(edges.length === 1 ? { edge: edges[0] } : {}),
                  ...(edges.length > 0 ? { edges } : {}),
                  by: 'assistant',
                },
              },
              ctx,
            );
            events.push(rEv);
            cur = evolvePlan(cur, rEv);
            downstreamNodeIds.add(rId);
          } else if (step.kind === 'propose_join') {
            if (joinAssist === 'off') {
              const f = formatStepFailure(stepIndex, 'kind', '当前已关闭汇合协助（joinAssist=off）');
              return ok(buildFailureEvents(f.message, [f.issue]));
            }
            const depsRes = resolveDeps(stepIndex, step.dependsOn, false, {
              allowSelectedExternal: isPlannerAnchor,
            });
            if (!depsRes.ok) {
              return ok(buildFailureEvents(depsRes.message, [depsRes.issue]));
            }
            const jId = ctx.newId('plan_node');
            if (step.relayChain) relays.set(jId, step.relayChain);
            const tempRes = registerTempId(stepIndex, step.tempId, jId);
            if (!tempRes.ok) {
              return ok(buildFailureEvents(tempRes.message, [tempRes.issue]));
            }
            const isDraft = stageTogether || joinAssist !== 'auto';
            const payload = joinPayload(
              ctx,
              cur,
              jId,
              isDraft,
              { ...step, dependsOn: depsRes.deps },
              'assistant',
              origin,
            );
            const jEv = makeEnv(cur.id, seq++, { type: 'plan.join_added', payload }, ctx);
            events.push(jEv);
            cur = evolvePlan(cur, jEv);
            downstreamNodeIds.add(jId);
            createdTopology = true;
          } else if (step.kind === 'spawn_work') {
            if (branchAssist === 'off') {
              const f = formatStepFailure(stepIndex, 'kind', '当前已关闭分支协助（branchAssist=off）');
              return ok(buildFailureEvents(f.message, [f.issue]));
            }
            if (cur.scope.kind === 'workspace' && step.workspaceId !== cur.scope.workspaceId) {
              const f = formatStepFailure(stepIndex, 'workspaceId', '工作区超出当前规划范围');
              return ok(buildFailureEvents(f.message, [f.issue]));
            }
            const cnId = ctx.newId('plan_node');
            const isDraft = draftBranch;
            const node: PlanNode = {
              id: cnId,
              kind: 'work',
              title: step.title,
              goal: step.goal,
              draft: isDraft,
              status: isDraft ? 'draft' : 'pending',
              folded: true,
              workspaceId: step.workspaceId,
              ...(step.nodeId
                ? { nodeId: step.nodeId }
                : cur.defaultNodeId
                  ? { nodeId: cur.defaultNodeId }
                  : {}),
              ...(step.agentId ? { agentId: step.agentId } : {}),
            };
            const bEv = makeEnv(
              cur.id,
              seq++,
              {
                type: 'plan.branch_added',
                payload: buildAddedBranchPayload(
                  node,
                  isSelectionTaskDerivation ? null : (anchorId ?? root?.id ?? null),
                  'branch',
                  isDraft,
                ),
              },
              ctx,
            );
            events.push(bEv);
            cur = evolvePlan(cur, bEv);
          } else if (step.kind === 'arm_wait') {
            const waitRes = resolveParent(stepIndex, step.parentNodeId);
            if (!waitRes.ok) {
              return ok(buildFailureEvents(waitRes.message, [waitRes.issue]));
            }
            const cnId = ctx.newId('plan_node');
            const tempRes = registerTempId(stepIndex, step.tempId, cnId);
            if (!tempRes.ok) return ok(buildFailureEvents(tempRes.message, [tempRes.issue]));
            const isDraft = draftBranch;
            const node: PlanNode = {
              id: cnId,
              kind: 'wait',
              title: step.wait.label,
              draft: isDraft,
              status: isDraft ? 'draft' : 'waiting',
              waitArm: step.wait,
              blocks: [],
            };
            const wEv = makeEnv(
              cur.id,
              seq++,
              {
                type: 'plan.branch_added',
                payload: buildAddedBranchPayload(node, waitRes.nodeId, 'wait', isDraft),
              },
              ctx,
            );
            events.push(wEv);
            cur = evolvePlan(cur, wEv);
            downstreamNodeIds.add(cnId);
            createdTopology = true;
          } else if (step.kind === 'propose_patch_node') {
            const topologyEditAssist =
              sig.proposal.draftOnly && cur.settings.topologyEditAssist === 'auto'
                ? 'propose'
                : (cur.settings.topologyEditAssist ?? 'off');
            if (topologyEditAssist === 'off') {
              const f = formatStepFailure(
                stepIndex,
                'kind',
                '当前已关闭拓扑编辑协助（topologyEditAssist=off）',
              );
              return ok(buildFailureEvents(f.message, [f.issue]));
            }
            const target = cur.nodes.find((n) => n.id === step.planNodeId);
            if (!target || target.kind === 'root') {
              const f = formatStepFailure(
                stepIndex,
                'planNodeId',
                `目标节点 "${step.planNodeId}" 不存在或不可编辑`,
              );
              return ok(buildFailureEvents(f.message, [f.issue]));
            }
            if (
              mapped &&
              (!target.draft ||
                target.inputReceipt ||
                target.pendingProposal ||
                mapped.nodeIds.includes(target.id) ||
                !['run', 'work', 'planner'].includes(target.kind))
            )
              return ok(
                buildFailureEvents('只可更新尚未执行的草稿，不能引用自身', [
                  { stepIndex, field: 'sourceRefs', reason: '目标状态或引用无效' },
                ]),
              );
            if (topologyEditAssist === 'auto' && target.draft) {
              const patchEv = makeEnv(
                cur.id,
                seq++,
                {
                  type: 'plan.branch_patched',
                  payload: {
                    planNodeId: target.id,
                    ...(mapped
                      ? { sourceRefs: mapped, referenceEdit: { id: referenceBatch, targets: batchTargets } }
                      : {}),
                    ...editableFields(step),
                  },
                },
                ctx,
              );
              events.push(patchEv);
              cur = evolvePlan(cur, patchEv);
            } else {
              const propEv = makeEnv(
                cur.id,
                seq++,
                {
                  type: 'plan.proposal_recorded',
                  payload: {
                    planNodeId: target.id,
                    proposal: {
                      kind: 'patch',
                      ...(mapped
                        ? {
                            sourceRefs: mapped,
                            referenceBatch,
                            batchTargets,
                            ...(target.sourceRefs ? { expectedRefs: target.sourceRefs } : {}),
                          }
                        : {}),
                      ...editableFields(step),
                      ...(step.reason !== undefined ? { reason: step.reason } : {}),
                      proposedAtMs: ctx.nowMs,
                    },
                  },
                },
                ctx,
              );
              events.push(propEv);
              cur = evolvePlan(cur, propEv);
            }
          } else if (step.kind === 'propose_remove_node') {
            const topologyEditAssist =
              sig.proposal.draftOnly && cur.settings.topologyEditAssist === 'auto'
                ? 'propose'
                : (cur.settings.topologyEditAssist ?? 'off');
            if (topologyEditAssist === 'off') {
              const f = formatStepFailure(
                stepIndex,
                'kind',
                '当前已关闭拓扑编辑协助（topologyEditAssist=off）',
              );
              return ok(buildFailureEvents(f.message, [f.issue]));
            }
            const target = cur.nodes.find((n) => n.id === step.planNodeId);
            if (!target || target.kind === 'root') {
              const f = formatStepFailure(
                stepIndex,
                'planNodeId',
                `目标节点 "${step.planNodeId}" 不存在或不可删除`,
              );
              return ok(buildFailureEvents(f.message, [f.issue]));
            }
            if (topologyEditAssist === 'auto' && target.draft) {
              const rmRes = buildBranchRemoveEvents(cur, target, { detachFromJoins: true }, ctx, seq);
              if (!rmRes.ok) {
                const f = formatStepFailure(stepIndex, 'planNodeId', rmRes.error.message);
                return ok(buildFailureEvents(f.message, [f.issue]));
              }
              for (const ev of rmRes.value) {
                events.push(ev);
                cur = evolvePlan(cur, ev);
                seq = cur.lastSeq + 1;
              }
            } else {
              const propEv = makeEnv(
                cur.id,
                seq++,
                {
                  type: 'plan.proposal_recorded',
                  payload: {
                    planNodeId: target.id,
                    proposal: {
                      kind: 'remove',
                      ...(step.reason !== undefined ? { reason: step.reason } : {}),
                      proposedAtMs: ctx.nowMs,
                    },
                  },
                },
                ctx,
              );
              events.push(propEv);
              cur = evolvePlan(cur, propEv);
            }
          } else if (step.kind === 'propose_fork_alternative') {
            const topologyEditAssist =
              sig.proposal.draftOnly && cur.settings.topologyEditAssist === 'auto'
                ? 'propose'
                : (cur.settings.topologyEditAssist ?? 'off');
            if (topologyEditAssist === 'off') {
              const f = formatStepFailure(
                stepIndex,
                'kind',
                '当前已关闭拓扑编辑协助（topologyEditAssist=off）',
              );
              return ok(buildFailureEvents(f.message, [f.issue]));
            }
            const target = cur.nodes.find((n) => n.id === step.planNodeId);
            if (!target || target.kind === 'root') {
              const f = formatStepFailure(
                stepIndex,
                'planNodeId',
                `目标节点 "${step.planNodeId}" 不存在或不可分叉`,
              );
              return ok(buildFailureEvents(f.message, [f.issue]));
            }
            if (topologyEditAssist === 'auto') {
              const forkRes = buildForkAlternativeEvents(
                cur,
                target,
                {
                  title: step.title,
                  ...(step.goal !== undefined ? { goal: step.goal } : {}),
                  cancelOriginal: false,
                  draft: true,
                  by: 'assistant',
                },
                ctx,
                seq,
              );
              if (!forkRes.ok) {
                const f = formatStepFailure(stepIndex, 'planNodeId', forkRes.error.message);
                return ok(buildFailureEvents(f.message, [f.issue]));
              }
              for (const ev of forkRes.value) {
                events.push(ev);
                cur = evolvePlan(cur, ev);
                seq = cur.lastSeq + 1;
              }
            } else {
              const propEv = makeEnv(
                cur.id,
                seq++,
                {
                  type: 'plan.proposal_recorded',
                  payload: {
                    planNodeId: target.id,
                    proposal: {
                      kind: 'fork_alternative',
                      title: step.title,
                      ...(step.goal !== undefined ? { goal: step.goal } : {}),
                      ...(step.cancelOriginal !== undefined ? { cancelOriginal: step.cancelOriginal } : {}),
                      ...(step.reason !== undefined ? { reason: step.reason } : {}),
                      proposedAtMs: ctx.nowMs,
                    },
                  },
                },
                ctx,
              );
              events.push(propEv);
              cur = evolvePlan(cur, propEv);
            }
          } else if (step.kind === 'draft_lite_flow') {
            // Enforce workspace ACL (AC-S4): workspace-scoped Plan cannot propose global layer
            if (cur.scope.kind === 'workspace' && step.layer === 'global') {
              const f = formatStepFailure(stepIndex, 'layer', '工作区级规划禁止提议全局层子规划');
              return ok(buildFailureEvents(f.message, [f.issue]));
            }
            const draftId = `fd_${ctx.newId('event')}`;
            const fdEv = makeEnv(
              cur.id,
              seq++,
              {
                type: 'plan.flow_draft_proposed',
                payload: {
                  draft: {
                    draftId,
                    flowId: step.id,
                    layer: step.layer,
                    flowJson: step.flowJson,
                    proposedAtMs: ctx.nowMs,
                  },
                },
              },
              ctx,
            );
            events.push(fdEv);
            cur = evolvePlan(cur, fdEv);
          } else if (step.kind === 'draft_materials') {
            const scopeRunId = makeAssistantNodeRunId(cur.id, sig.anchorNodeId, root?.id);
            const batchId = asMaterialBatchId(`mb_${ctx.newId('event')}`);
            const sourceRefs = resolveMaterialBatchSourceRefs({
              state: cur,
              scopeRunId,
              ...(anchorNode ? { anchorNode } : {}),
              ...(sig.sourceRefs !== undefined ? { explicitSourceRefs: sig.sourceRefs } : {}),
            });
            const drafts = step.items.map((item) => ({
              draftId: asMaterialDraftId(`md_${ctx.newId('event')}`),
              title: item.title.trim(),
              text: item.text,
            }));
            const batch: PendingMaterialBatch = {
              batchId,
              scopeRunId,
              ...(sig.anchorNodeId ? { anchorNodeId: sig.anchorNodeId } : {}),
              sourceRefs,
              drafts,
              createdAtMs: ctx.nowMs,
            };
            const mEv = makeEnv(
              cur.id,
              seq++,
              { type: 'plan.material_draft_proposed', payload: { batch } },
              ctx,
            );
            events.push(mEv);
            cur = evolvePlan(cur, mEv);
            if (!sig.proposal.steps.some((s) => s.kind === 'reply')) {
              const noteEv = makeEnv(
                cur.id,
                seq++,
                {
                  type: 'plan.timeline_appended',
                  payload: {
                    entry: {
                      kind: 'note',
                      at: ctx.nowMs,
                      text: `已生成 ${drafts.length} 份素材草稿，请在待确认区预览或继续对话调整。`,
                      by: 'assistant',
                      ...(sig.anchorNodeId ? { anchorNodeId: sig.anchorNodeId } : {}),
                    },
                  },
                },
                ctx,
              );
              events.push(noteEv);
              cur = evolvePlan(cur, noteEv);
            }
          } else if (step.kind === 'reply') {
            const tEv = makeEnv(
              cur.id,
              seq++,
              {
                type: 'plan.timeline_appended',
                payload: {
                  entry: {
                    kind: 'note',
                    at: ctx.nowMs,
                    text: step.markdown,
                    by: 'assistant',
                    ...(sig.anchorNodeId ? { anchorNodeId: sig.anchorNodeId } : {}),
                  },
                },
              },
              ctx,
            );
            events.push(tEv);
            cur = evolvePlan(cur, tEv);
          } else if (step.kind === 'request_human') {
            const q: AssistantDecisionQuestion | undefined =
              step.questions && step.questions.length > 0
                ? step.questions[0]
                : step.options && step.options.length > 0
                  ? { id: ctx.newId('event'), title: step.prompt, options: step.options }
                  : undefined;
            if (q) {
              clarificationQuestion = q;
            }
            const tEv = makeEnv(
              cur.id,
              seq++,
              {
                type: 'plan.timeline_appended',
                payload: {
                  entry: {
                    kind: 'note',
                    at: ctx.nowMs,
                    text: step.prompt,
                    by: 'assistant',
                    ...(sig.anchorNodeId ? { anchorNodeId: sig.anchorNodeId } : {}),
                    ...(step.questions && step.questions.length > 0
                      ? { questions: step.questions }
                      : q
                        ? { questions: [q] }
                        : {}),
                    ...(step.options && step.options.length > 0 ? { decisionOptions: step.options } : {}),
                    ...(step.questions && step.questions.length > 0
                      ? { decisionQuestions: step.questions }
                      : {}),
                  },
                },
              },
              ctx,
            );
            events.push(tEv);
            cur = evolvePlan(cur, tEv);
          } else if (step.kind === 'suggest_land') {
            // 'suggest_land' NEVER emits lease.land — only records timeline suggestion (AC-S5)
            const targetRef = step.planNodeId ?? step.leaseId ?? '当前分支';
            const noteText = step.reason?.trim()
              ? `建议审阅总 Diff 后手动合并分支（${targetRef}）：${step.reason.trim()}`
              : `建议审阅总 Diff 后手动合并分支（${targetRef}）`;
            const tEv = makeEnv(
              cur.id,
              seq++,
              {
                type: 'plan.timeline_appended',
                payload: { entry: { kind: 'note', at: ctx.nowMs, text: noteText, by: 'assistant' } },
              },
              ctx,
            );
            events.push(tEv);
            cur = evolvePlan(cur, tEv);
          } else {
            const f = formatStepFailure(stepIndex, 'kind', `当前规划环境不支持步骤类型 "${step.kind}"`);
            return ok(buildFailureEvents(f.message, [f.issue]));
          }
        }
        // Commit every proposed template's relays in the same batch, once all
        // downstream edges exist. A failed chain discards the whole proposal.
        for (const [initial, chain] of relays) {
          const attach = attachRelayChain(cur, initial, chain, ctx);
          if (!attach.ok) return ok(buildFailureEvents(attach.error.message, []));
          for (const ev of attach.value) {
            events.push(ev);
            cur = evolvePlan(cur, ev);
            seq = ev.seq + 1;
          }
        }
        if (repairing && anchorNode) {
          const drafts = cur.nodes
            .filter((n) => n.draft && !state.nodes.some((x) => x.id === n.id))
            .map((n) => n.id);
          if (drafts.length) {
            const tails = drafts.filter(
              (id) => !cur.edges.some((e) => e.from === id && drafts.includes(e.to)),
            );
            let tail = tails[0];
            if (
              !tail ||
              tails.length !== 1 ||
              !cur.edges.some((e) => e.from === anchorNode.id && drafts.includes(e.to))
            )
              return ok(buildFailureEvents('修复草稿须从失败节点出发并汇合到一个末端', []));
            const recovery = activeRecovery;
            const sources = recovery?.failures.map((f) => f.nodeId) ?? [anchorNode.id];
            if (
              recovery &&
              (!validSources(state, recovery, failedAttempt) ||
                drafts.some((id) => {
                  const draft = cur.nodes.find((n) => n.id === id);
                  return (
                    !draft ||
                    !['work', 'run'].includes(draft.kind) ||
                    (draft.workspaceId &&
                      draft.workspaceId !== (anchorNode.workspaceId ?? state.defaultWorkspaceId))
                  );
                }))
            )
              return ok(buildFailureEvents('修复来源失效或需要新的合入授权', []));
            const sourceByDraft: Record<PlanNodeId, PlanNodeId> = {};
            if (recovery) {
              const locations = repairSites(state, sources);
              if (
                locations.length > drafts.length ||
                drafts.some(
                  (id, i) =>
                    cur.edges.filter((e) => e.to === id).length !== 1 ||
                    !cur.edges.some((e) => e.to === id && e.from === (drafts[i - 1] ?? anchorNode.id)),
                )
              )
                return ok(buildFailureEvents('须为每个独立现场提供串行修复任务，并指定统一验证现场', []));
              for (const [index, id] of drafts.entries())
                sourceByDraft[id] = locations[index] ?? anchorNode.id;
              // Only the original, confirmed destinations may be replayed. They are never model output.
              for (const id of sources) {
                const original = state.nodes.find((n) => n.id === id);
                if (original?.kind !== 'branch_merge') continue;
                if (!original.targetBranch || !original.sourceLeaseIds?.length || original.requiresApproval)
                  return ok(buildFailureEvents('合回授权或来源不完整，请人工确认', []));
                const retryId = ctx.newId('plan_node');
                const node: PlanNode = {
                  id: retryId,
                  title: `重新执行：${original.title}`,
                  kind: 'branch_merge',
                  draft: true,
                  status: 'draft',
                  targetBranch: original.targetBranch,
                  sourceLeaseIds: original.sourceLeaseIds,
                  mergedLeaseIds: original.mergedLeaseIds ?? [],
                  landingStyle: original.landingStyle ?? 'squash',
                  releaseAfter: original.releaseAfter ?? true,
                  ...(original.workspaceId ? { workspaceId: original.workspaceId } : {}),
                };
                const added = makeEnv(
                  state.id,
                  seq++,
                  { type: 'plan.branch_added', payload: buildAddedBranchPayload(node, tail, 'sys', true) },
                  ctx,
                );
                events.push(added);
                cur = evolvePlan(cur, added);
                drafts.push(retryId);
                sourceByDraft[retryId] = id;
                tail = retryId;
              }
            }
            const reconnect = state.edges
              .filter((e) => sources.includes(e.from) && e.kind !== 'repair' && isUnexecuted(state, e.to))
              .map((e) => ({ originalEdgeId: e.id, downstreamNodeId: e.to, repairTailNodeId: tail }));
            const proposal: RepairProposal = {
              id: ctx.newId('event') as unknown as RepairId,
              ...(recovery
                ? {
                    recoveryId: recovery.id,
                    failures: recovery.failures,
                    successfulNodeIds: recovery.successfulNodeIds,
                    sourceByDraft,
                  }
                : {}),
              failedNodeId: anchorNode.id,
              failedAttemptId: failedAttempt(state, anchorNode).attemptId,
              draftNodeIds: drafts,
              reconnect,
            };
            const proposed = makeEnv(
              state.id,
              seq++,
              { type: 'plan.repair_proposed', payload: proposal },
              ctx,
            );
            events.push(proposed);
            cur = evolvePlan(cur, proposed);
            if (recovery) {
              const phase = {
                status:
                  state.settings.recovery?.mode === 'automatic' && recovery.policy.mode === 'automatic'
                    ? ('waiting_lock' as const)
                    : ('awaiting_confirmation' as const),
                repairId: proposal.id,
                nodeIds: drafts,
              };
              const update = changed({ ...recovery, phase }, seq++);
              events.push(update);
              cur = evolvePlan(cur, update);
            }
          }
        }
        if (
          isPlannerAnchor &&
          anchorNode &&
          !isMaterialFlow &&
          (sig.intent === 'task' || anchorNode.status !== 'completed' || hasTaskExecutionStep)
        ) {
          if (clarificationQuestion && !createdTopology) {
            const clarifyEv = makeEnv(
              cur.id,
              seq++,
              {
                type: 'plan.node_synced',
                payload: {
                  planNodeId: anchorNode.id,
                  nodeStatus: 'awaiting_approval',
                  deliverySummary: clarificationQuestion.title,
                  pendingClarificationId: clarificationQuestion.id,
                  plannerProgress: { kind: 'clarifying', question: clarificationQuestion },
                },
              },
              ctx,
            );
            events.push(clarifyEv);
            cur = evolvePlan(cur, clarifyEv);
          } else {
            const children = tracksChildren ? cur.nodes.filter((n) => n.relayOwner === anchorNode.id) : [];
            if (
              anchorNode.relay &&
              !children.length &&
              !conclusion &&
              !sig.proposal.summary?.trim().startsWith('无需后续工作')
            )
              return ok(buildFailureEvents('接力没有给出结论', []));
            const doneEv = makeEnv(
              cur.id,
              seq++,
              {
                type: 'plan.node_synced',
                payload: {
                  planNodeId: anchorNode.id,
                  nodeStatus: children.length ? 'waiting' : 'completed',
                  deliverySummary: conclusion
                    ? '无需后续工作 · ' + conclusion.reason.trim()
                    : sig.proposal.summary,
                  plannerProgress: { kind: 'succeeded' },
                },
              },
              ctx,
            );
            events.push(doneEv);
            cur = evolvePlan(cur, doneEv);
            if (
              (anchorNode.relay?.settings.auto ||
                (anchorNode.kind === 'planner' && anchorNode.subPlan && !anchorNode.previewSubPlan)) &&
              children.length &&
              !children.some((n) => n.wish) &&
              children.every(
                (n) =>
                  !!n.relay ||
                  (n.kind === 'planner' && !!n.subPlan) ||
                  (n.kind === 'branch_merge' && n.parentOnly === true) ||
                  ['work', 'run', 'join', 'branch_fork', 'lock_acquire', 'lock_release'].includes(n.kind),
              )
            ) {
              const confirm = planDecider.decide(
                cur,
                {
                  source: 'command',
                  command: {
                    type: 'plan.branch_confirm',
                    planId: cur.id,
                    planNodeIds: children.filter((n) => n.draft).map((n) => n.id),
                  },
                },
                ctx,
              );
              if (!confirm.ok) return confirm;
              return ok([...events, ...confirm.value]);
            }
            cascadeFrom.add(anchorNode.id);
          }
        } else if (!isPlannerAnchor && !isMaterialFlow) {
          if (clarificationQuestion && !createdTopology) {
            const clarifyEv = makeEnv(
              cur.id,
              seq++,
              {
                type: 'plan.planner_progress_changed',
                payload: {
                  ...(sig.anchorNodeId !== undefined ? { anchorNodeId: sig.anchorNodeId } : {}),
                  progress: { kind: 'clarifying', question: clarificationQuestion },
                },
              },
              ctx,
            );
            events.push(clarifyEv);
            cur = evolvePlan(cur, clarifyEv);
          } else if (hasTaskExecutionStep) {
            const okEv = makeEnv(
              cur.id,
              seq++,
              {
                type: 'plan.planner_progress_changed',
                payload: {
                  ...(sig.anchorNodeId !== undefined ? { anchorNodeId: sig.anchorNodeId } : {}),
                  progress: { kind: 'succeeded' },
                },
              },
              ctx,
            );
            events.push(okEv);
            cur = evolvePlan(cur, okEv);
          }
        }
        if (cascadeFrom.size)
          events.push(...buildReadyCascadeEvents(cur, ctx, seq, { initialCompletedIds: cascadeFrom }));
        return ok(appendCompletedIfNeeded(events));
      }

      case 'material_draft.reconciled': {
        const batch = (state.pendingMaterialDrafts ?? []).find((b) => b.batchId === sig.batchId);
        if (!batch) return ok([]);
        return ok([
          makeEnv(
            state.id,
            state.lastSeq + 1,
            {
              type: 'plan.material_draft_resolved',
              payload: {
                batchId: batch.batchId,
                scopeRunId: batch.scopeRunId,
                result: {
                  kind: 'confirmed',
                  materialIds: sig.materialIds,
                },
              },
            },
            ctx,
          ),
        ]);
      }

      case 'host.recovered': {
        const events: EventEnvelope<PlanEvent['type'], PlanEvent['payload']>[] = [];
        let cur = state;
        let seq = state.lastSeq + 1;
        for (const record of recoveryUpdates(
          state,
          failedAttempt,
          () => ctx.newId('event') as unknown as RecoveryId,
          true,
        )) {
          const change = changed(record, seq++);
          events.push(change);
          cur = evolvePlan(cur, change);
        }
        for (const n of state.nodes) {
          if (
            (n.kind === 'land' || n.kind === 'branch_merge') &&
            (n.status === 'running' || n.status === 'awaiting_approval')
          ) {
            if (
              (n.status === 'awaiting_approval' || n.mergeStatus === 'queued') &&
              n.targetBranch?.trim() &&
              !n.draft &&
              areUpstreamParentsReady(cur, n.id) &&
              (n.kind !== 'land' || areLandDependenciesReady(cur, n))
            ) {
              if (state.status === 'paused') continue;
              const ready = makeEnv(
                state.id,
                seq++,
                { type: 'plan.node_ready', payload: { planNodeId: n.id, dispatchKey: ctx.newId('event') } },
                ctx,
              );
              events.push(ready);
              cur = evolvePlan(cur, ready);
              continue;
            }
            const ev = makeEnv(
              state.id,
              seq++,
              {
                type: 'plan.land_failed',
                payload: {
                  planNodeId: n.id,
                  errorCode: 'NODE_INTERRUPTED',
                  errorMessage: '合入目标分支被服务端重启中断，请核对现场后重试',
                },
              },
              ctx,
            );
            events.push(ev);
            cur = evolvePlan(cur, ev);
          }
        }
        if (state.assistantRequests) {
          const rootId = state.nodes.find((n) => n.kind === 'root')?.id;
          for (const [scopeRunId, reqState] of Object.entries(state.assistantRequests)) {
            const anchorNode = state.nodes.find(
              (n) => makeAssistantNodeRunId(state.id, n.id, rootId) === scopeRunId,
            );
            if (reqState.status === 'aborted') {
              // Older first-turn stops persisted a running card after the request ended.
              if (anchorNode?.kind === 'planner' && anchorNode.status === 'running') {
                const stopped = makeEnv(
                  cur.id,
                  seq++,
                  {
                    type: 'plan.node_synced',
                    payload: { planNodeId: anchorNode.id, nodeStatus: 'cancelled' },
                  },
                  ctx,
                );
                events.push(stopped);
                cur = evolvePlan(cur, stopped);
              }
              continue;
            }
            if (!anchorNode && scopeRunId !== makeAssistantNodeRunId(state.id)) continue;
            const anchorId = anchorNode && anchorNode.id !== rootId ? anchorNode.id : undefined;
            const abortedEvs = buildAssistantAbortedEvents(
              cur,
              seq,
              anchorId,
              reqState.requestSeq,
              reqState,
              'host_recovered',
              ctx,
            );
            for (const ev of abortedEvs) {
              events.push(ev);
              cur = evolvePlan(cur, ev);
            }
            seq += abortedEvs.length;
          }
        }
        if (cur.status !== 'done' && cur.status !== 'cancelled') {
          const completedIds = new Set<PlanNodeId>(
            cur.nodes
              .filter((n) => n.status === 'completed' || (n.repairOf && n.status === 'pending' && !n.draft))
              .map((n) => n.id),
          );
          const excludeAlreadyDispatched = new Set<PlanNodeId>(
            cur.nodes
              .filter(
                (n) =>
                  n.dispatchKey !== undefined ||
                  (n.kind === 'work' && n.workId !== undefined) ||
                  (n.kind === 'run' && n.runId !== undefined) ||
                  (n.kind === 'branch_fork' && n.leaseId !== undefined),
              )
              .map((n) => n.id),
          );
          const cascade = buildReadyCascadeEvents(cur, ctx, seq, {
            initialCompletedIds: completedIds,
            excludeWorkNodeIds: excludeAlreadyDispatched,
          });
          events.push(...cascade);
        }
        return ok(events);
      }
    }
  },

  evolve: evolvePlan,

  react(stateAfter, envelope): readonly PlanEffect[] {
    const ev = { type: envelope.type, payload: envelope.payload } as PlanEvent;
    const effects: PlanEffect[] = [];

    if (ev.type === 'plan.subgraph_redrafted') {
      for (const id of ev.payload.nodeIds) {
        if (stateAfter.nodes.some((n) => n.id === id && n.kind === 'lock_acquire'))
          effects.push({ kind: 'release_plan_locks', planId: stateAfter.id, planNodeId: id });
      }
    } else if (ev.type === 'plan.branch_confirmed') {
      if (stateAfter.status === 'paused') return effects;
      const node = stateAfter.nodes.find((n) => n.id === ev.payload.planNodeId);
      if (
        node &&
        (node.kind === 'work' || node.kind === 'run' || node.kind === 'planner') &&
        !ev.payload.dispatchKey
      )
        return effects;

      if (
        node &&
        !isBlockedByUnfedWait(stateAfter, node.id) &&
        areUpstreamParentsReady(stateAfter, node.id)
      ) {
        if (node.kind === 'work' && !node.workId) {
          effects.push(buildSpawnWorkEffectForNode(stateAfter, node));
        } else if (node.kind === 'planner' && (node.goal?.trim() || node.failedAttempts?.length)) {
          effects.push({
            kind: 'run_planner',
            planId: stateAfter.id,
            anchorNodeId: node.id,
            prompt: node.goal?.trim() || node.title,
            requestSeq: envelope.seq,
            intent: 'task',
          });
        } else if (node.kind === 'run' && !node.runId) {
          effects.push(buildSpawnRunEffectForNode(stateAfter, node));
        } else if (node.kind === 'branch_fork' && !node.leaseId) {
          effects.push(buildBranchForkEffectForNode(stateAfter, node));
        } else if (node.kind === 'lock_acquire') {
          effects.push(buildLockAcquireEffectForNode(stateAfter, node));
        } else if (node.kind === 'lock_release') {
          effects.push(buildLockReleaseEffectForNode(stateAfter, node));
        }
      }
    } else if (ev.type === 'plan.node_ready') {
      const node = stateAfter.nodes.find((n) => n.id === ev.payload.planNodeId);
      if (
        node &&
        stateAfter.status === 'active' &&
        !node.draft &&
        !isBlockedByUnfedWait(stateAfter, node.id) &&
        areUpstreamParentsReady(stateAfter, node.id)
      ) {
        if (node.kind === 'work' && !node.workId) {
          effects.push(buildSpawnWorkEffectForNode(stateAfter, node));
        } else if (node.kind === 'run' && !node.runId) {
          effects.push(buildSpawnRunEffectForNode(stateAfter, node));
        } else if (node.kind === 'branch_fork' && !node.leaseId) {
          effects.push(buildBranchForkEffectForNode(stateAfter, node));
        } else if (node.kind === 'land') {
          effects.push({
            kind: 'execute_land',
            planId: stateAfter.id,
            planNodeId: node.id,
            style: node.landingStyle ?? 'squash',
            releaseAfter: node.releaseAfter ?? true,
            ...(node.targetBranch ? { targetBranch: node.targetBranch } : {}),
            ...(node.workspaceId ? { workspaceId: node.workspaceId } : {}),
          });
        } else if (node.kind === 'branch_merge') {
          effects.push(buildExecuteMergeEffectForNode(stateAfter, node));
        } else if (node.kind === 'lock_acquire') {
          effects.push(buildLockAcquireEffectForNode(stateAfter, node));
        } else if (node.kind === 'lock_release') {
          effects.push(buildLockReleaseEffectForNode(stateAfter, node));
        }
      }
    } else if (ev.type === 'plan.node_synced') {
      const node = stateAfter.nodes.find((n) => n.id === ev.payload.planNodeId);
      if (node && node.kind === 'lock_acquire' && ev.payload.released === true) {
        effects.push({
          kind: 'release_plan_locks',
          planId: stateAfter.id,
          planNodeId: node.id,
        });
      }
    } else if (ev.type === 'plan.closed') {
      effects.push({
        kind: 'release_plan_locks',
        planId: stateAfter.id,
      });
    } else if (ev.type === 'plan.branch_added') {
      const node = ev.payload.node;
      if ((node.kind === 'work' || node.kind === 'run') && !node.dispatchKey && !hasWorkSlot(stateAfter))
        return effects;
      if (
        stateAfter.status === 'active' &&
        !node.draft &&
        !isBlockedByUnfedWait(stateAfter, node.id) &&
        areUpstreamParentsReady(stateAfter, node.id)
      ) {
        if (node.kind === 'work') {
          effects.push(buildSpawnWorkEffectForNode(stateAfter, node));
        } else if (node.kind === 'run') {
          effects.push(buildSpawnRunEffectForNode(stateAfter, node));
        } else if (node.kind === 'branch_fork') {
          effects.push(buildBranchForkEffectForNode(stateAfter, node));
        } else if (node.kind === 'lock_acquire') {
          effects.push(buildLockAcquireEffectForNode(stateAfter, node));
        } else if (node.kind === 'lock_release') {
          effects.push(buildLockReleaseEffectForNode(stateAfter, node));
        }
      }
      if (node.kind === 'wait' && node.waitArm.wakeAtMs !== undefined) {
        effects.push({
          kind: 'schedule_wake',
          planId: stateAfter.id,
          waitId: node.waitArm.waitId,
          atMs: node.waitArm.wakeAtMs,
        });
      }
    } else if (ev.type === 'plan.branch_removed') {
      if (ev.payload.cancelledWorkId) {
        effects.push({
          kind: 'cancel_work',
          workId: ev.payload.cancelledWorkId,
          ...(ev.payload.nodeId !== undefined ? { nodeId: ev.payload.nodeId } : {}),
          reason: 'branch_removed',
        });
      }
      if (ev.payload.cancelledRunId) {
        effects.push({
          kind: 'close_run',
          runId: ev.payload.cancelledRunId,
          reason: 'branch_removed',
        });
      }
      effects.push({
        kind: 'release_plan_locks',
        planId: stateAfter.id,
        planNodeId: ev.payload.planNodeId,
      });
    } else if (ev.type === 'plan.branch_forked') {
      if (ev.payload.cancelledWorkId) {
        effects.push({
          kind: 'cancel_work',
          workId: ev.payload.cancelledWorkId,
          ...(ev.payload.originalNodeRemoteId !== undefined
            ? { nodeId: ev.payload.originalNodeRemoteId }
            : {}),
          reason: 'branch_superseded',
        });
      }
      if (ev.payload.cancelledRunId) {
        effects.push({
          kind: 'close_run',
          runId: ev.payload.cancelledRunId,
          reason: 'branch_superseded',
        });
      }
      const newNode = ev.payload.newNode;
      if (
        stateAfter.status === 'active' &&
        !newNode.draft &&
        newNode.kind === 'work' &&
        !isBlockedByUnfedWait(stateAfter, newNode.id) &&
        areUpstreamParentsReady(stateAfter, newNode.id)
      ) {
        effects.push(buildSpawnWorkEffectForNode(stateAfter, newNode));
      }
    } else if (
      ev.type === 'plan.timeline_appended' &&
      ev.payload.entry.kind === 'note' &&
      ev.payload.entry.by === 'human'
    ) {
      const entry = ev.payload.entry;
      const policy = repairPolicy(
        stateAfter,
        stateAfter.nodes.find((n) => n.id === entry.anchorNodeId),
        entry.planningContext,
      );
      effects.push({
        kind: 'run_planner',
        ...(policy ? { repairPolicy: policy } : {}),
        planId: stateAfter.id,
        prompt: ev.payload.entry.text,
        requestSeq: envelope.seq,
        ...(ev.payload.entry.anchorNodeId !== undefined
          ? { anchorNodeId: ev.payload.entry.anchorNodeId }
          : {}),
        ...(ev.payload.entry.images && ev.payload.entry.images.length > 0
          ? { images: ev.payload.entry.images }
          : {}),
        ...(ev.payload.entry.sourceRefs !== undefined ? { sourceRefs: ev.payload.entry.sourceRefs } : {}),
        ...(ev.payload.entry.sourceMaterials !== undefined
          ? { sourceMaterials: ev.payload.entry.sourceMaterials }
          : {}),
        ...(ev.payload.entry.draftFlowOnly ? { draftFlowOnly: true as const } : {}),
        ...(ev.payload.entry.intent !== undefined ? { intent: ev.payload.entry.intent } : {}),
        ...(ev.payload.entry.entry !== undefined ? { entry: ev.payload.entry.entry } : {}),
      });
    } else if (ev.type === 'plan.assistant_abort_requested') {
      const rootNodeId = stateAfter.nodes.find((n) => n.kind === 'root')?.id;
      effects.push({
        kind: 'abort_assistant_planner',
        planId: stateAfter.id,
        ...(ev.payload.anchorNodeId !== undefined ? { anchorNodeId: ev.payload.anchorNodeId } : {}),
        ...(rootNodeId !== undefined ? { rootNodeId } : {}),
        requestSeq: ev.payload.requestSeq,
      });
    } else if (ev.type === 'plan.assistant_reset') {
      const rootNodeId = stateAfter.nodes.find((n) => n.kind === 'root')?.id;
      effects.push({
        kind: 'reset_assistant_session',
        planId: stateAfter.id,
        ...(ev.payload.anchorNodeId !== undefined ? { anchorNodeId: ev.payload.anchorNodeId } : {}),
        ...(rootNodeId !== undefined ? { rootNodeId } : {}),
      });
    } else if (ev.type === 'plan.handoff_claimed') {
      if (ev.payload.draftWorkId) {
        // Adopted draft is linked; host can optionally ask planner
      }
    }

    return effects;
  },

  rehydrate(state): readonly PlanEffect[] {
    if (state.status === 'done' || state.status === 'cancelled') return [];
    const effects: PlanEffect[] = [];
    for (const w of state.waits) {
      if (w.status === 'armed' && w.wakeAtMs !== undefined) {
        effects.push({
          kind: 'schedule_wake',
          planId: state.id,
          waitId: w.waitId,
          atMs: w.wakeAtMs,
        });
      }
    }
    for (const n of state.nodes) {
      if (
        n.kind === 'lock_acquire' &&
        !n.draft &&
        !n.released &&
        (n.status === 'running' || n.status === 'waiting')
      ) {
        effects.push(buildLockAcquireEffectForNode(state, n));
      } else if (!n.draft && !isBlockedByUnfedWait(state, n.id) && areUpstreamParentsReady(state, n.id)) {
        if (
          n.kind === 'work' &&
          !n.workId &&
          (n.status === 'running' || (n.status === 'pending' && n.dispatchKey !== undefined))
        ) {
          effects.push(buildSpawnWorkEffectForNode(state, n));
        } else if (
          n.kind === 'run' &&
          !n.runId &&
          (n.status === 'running' || (n.status === 'pending' && n.dispatchKey !== undefined))
        ) {
          effects.push(buildSpawnRunEffectForNode(state, n));
        } else if (
          n.kind === 'branch_fork' &&
          !n.leaseId &&
          (n.status === 'running' || (n.status === 'pending' && n.dispatchKey !== undefined))
        ) {
          effects.push(buildBranchForkEffectForNode(state, n));
        }
      }
    }
    return effects;
  },
};

// Reports from work that may still be stopping. Merge status is not listed: it never moves the node.
const LATE_REPORTS: ReadonlySet<PlanSignal['type']> = new Set([
  'work.linked_status',
  'run.linked_status',
  'branch_fork.synced',
  'branch_merge.synced',
  'lock_acquire.synced',
  'lock_release.synced',
  'node.lock_wait',
  'node.execution_failed',
  'land.failed',
]);

export const planDecider: Decider<
  PlanState,
  PlanInput,
  EventEnvelope<PlanEvent['type'], PlanEvent['payload']>,
  PlanEffect
> = {
  ...planRules,
  decide(state, input, ctx) {
    if (input.source === 'signal' && LATE_REPORTS.has(input.signal.type) && 'planNodeId' in input.signal) {
      const { planNodeId } = input.signal;
      const node = state.nodes.find((n) => n.id === planNodeId);
      if (node?.status === 'archived' || node?.status === 'superseded') return ok([]);
    }
    const res = planRules.decide(state, input, ctx);
    if (!res.ok || !res.value.length || state.status !== 'active') return res;
    let after = state;
    for (const event of res.value) after = evolvePlan(after, event);
    // Failing, cancelling, removing and replacing all free a slot. Queued tasks get it either way.
    if (countOccupiedSlots(after) >= countOccupiedSlots(state)) return res;
    return ok([...res.value, ...buildReadyCascadeEvents(after, ctx, after.lastSeq + 1)]);
  },
};

export function checkWorkspaceScopeAllowed(state: PlanState, targetWorkspaceId: WorkspaceId): boolean {
  if (state.scope.kind === 'global') return true;
  return state.scope.workspaceId === targetWorkspaceId;
}

export function createPlaceholderWorkspaceId(id: string): WorkspaceId {
  return asWorkspaceId(id);
}

// Protect all ancestors of surviving consumers, including dependencies outside the edge list.
function replaceableDrafts(
  state: PlanState,
  origin: NonNullable<PlanNode['plannerDraftOrigin']>,
  proposal: PlanProposal,
) {
  const candidates = new Set<PlanNodeId>();
  const required: PlanNodeId[] = [];
  for (const entry of state.timeline) {
    if (entry.kind === 'note') {
      if (entry.anchorNodeId) required.push(entry.anchorNodeId);
      required.push(...(entry.sourceRefs?.nodeIds ?? []));
    }
  }
  for (const batch of state.pendingMaterialDrafts ?? []) {
    if (batch.anchorNodeId) required.push(batch.anchorNodeId);
    required.push(...batch.sourceRefs.nodeIds);
  }
  const upstream = new Map<PlanNodeId, PlanNodeId[]>();
  function depend(target: PlanNodeId, source: PlanNodeId) {
    const refs = upstream.get(target) ?? [];
    refs.push(source);
    upstream.set(target, refs);
  }
  for (const n of state.nodes) {
    if (
      n.plannerDraftOrigin?.anchorNodeId === origin.anchorNodeId &&
      n.plannerDraftOrigin.requestSeq < origin.requestSeq &&
      n.draft &&
      n.status === 'draft' &&
      !n.dispatchKey &&
      !n.lockWaitOwnerKey &&
      !n.lockWaitBucket &&
      !n.mergeResolveRunId &&
      !n.pendingProposal &&
      !('workId' in n && n.workId) &&
      !('runId' in n && n.runId) &&
      !('leaseId' in n && n.leaseId) &&
      !('acquiredBuckets' in n && n.acquiredBuckets?.length) &&
      !('waitingOwnerKey' in n && n.waitingOwnerKey)
    )
      candidates.add(n.id);
    else required.push(n.id);
    for (const ref of n.sourceRefs?.nodeIds ?? []) depend(n.id, ref);
    if (n.kind === 'join') for (const id of n.dependsOn) depend(n.id, id);
    if (n.kind === 'wait') {
      for (const id of n.blocks) {
        // A retained wait must keep its configured targets, and a retained task must keep its gate.
        depend(n.id, id);
        depend(id, n.id);
      }
    }
    if (n.plannerDraftOrigin) depend(n.id, n.plannerDraftOrigin.anchorNodeId);
    if (n.kind === 'lock_acquire') for (const id of n.activeUserPaths ?? []) depend(n.id, id);
    if (n.forkedFrom) depend(n.id, n.forkedFrom);
    if (n.supersededBy) depend(n.id, n.supersededBy);
  }
  for (const edge of state.edges) depend(edge.to, edge.from);
  for (const step of proposal.steps) {
    if ('parentNodeId' in step && step.parentNodeId) required.push(step.parentNodeId);
    if ('dependsOn' in step && step.dependsOn) required.push(...step.dependsOn);
    if ('planNodeId' in step && step.planNodeId) required.push(step.planNodeId);
  }
  while (required.length) {
    const id = required.pop();
    if (!id) continue;
    candidates.delete(id);
    for (const parent of upstream.get(id) ?? []) if (candidates.delete(parent)) required.push(parent);
  }
  return [...candidates];
}
