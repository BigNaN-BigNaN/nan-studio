import type {
  AgentId,
  ArtifactTransferRef,
  Attachment,
  CanvasIsolation,
  EventEnvelope,
  FederatedNodeId,
  IsolationLatch,
  LandPreflightReport,
  PlanCommand,
  PlanEdge,
  PlanEvent,
  PlanId,
  PlanNode,
  PlanNodeExecutionMode,
  PlanNodeId,
  PlanNodeMergeStatus,
  PlanProposal,
  PlanSource,
  PlanState,
  Result,
  RunId,
  StudioError,
  WorkExecutionSettings,
  WorkId,
  WorkStatus,
  WorkspaceId,
} from '@nan-studio/protocol';
import {
  asAgentId,
  asWorkspaceId,
  DEFAULT_WORK_EXECUTION_SETTINGS,
  err,
  evolvePlan,
  initialPlanState,
  makeError,
  makeStreamId,
  normalizeTaskTags,
  normalizeTaskTitle,
  ok,
} from '@nan-studio/protocol';
import type { AggregateInput, DecideContext, Decider } from '../kernel/decider.js';

export type PlanSignal =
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
      readonly proposal: PlanProposal;
      readonly anchorNodeId?: PlanNodeId;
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
      readonly errorCode: string;
      readonly errorMessage: string;
      readonly conflictFiles?: readonly string[];
      readonly preflight?: LandPreflightReport;
    }
  | { readonly type: 'host.recovered' };

export type PlanInput = AggregateInput<PlanCommand, PlanSignal>;

export type PlanEffect =
  | {
      readonly kind: 'spawn_work';
      readonly planId: PlanId;
      readonly planNodeId: PlanNodeId;
      readonly title: string;
      readonly goal: string;
      readonly source: PlanSource;
      readonly flowId?: string;
      readonly executionMode?: PlanNodeExecutionMode;
      readonly agentId?: string;
      readonly includeGate?: boolean;
      readonly workspaceId?: WorkspaceId;
      readonly nodeId?: FederatedNodeId;
      readonly canvasIsolation: CanvasIsolation;
    }
  | {
      readonly kind: 'preflight_land';
      readonly planId: PlanId;
      readonly planNodeId: PlanNodeId;
      readonly workspaceId?: WorkspaceId;
      readonly targetBranch?: string;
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
      readonly kind: 'schedule_wake';
      readonly planId: PlanId;
      readonly waitId: string;
      readonly atMs: number;
    }
  | {
      readonly kind: 'run_planner';
      readonly planId: PlanId;
      readonly prompt: string;
      readonly anchorNodeId?: PlanNodeId;
      readonly images?: readonly Attachment[];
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
  if (prev.isolation !== next.isolation) changed.push('isolation');
  if (prev.lockPolicy !== next.lockPolicy) changed.push('lockPolicy');
  if (JSON.stringify(prev.requiredLocks) !== JSON.stringify(next.requiredLocks)) {
    changed.push('requiredLocks');
  }
  if (prev.landingMode !== next.landingMode) changed.push('landingMode');
  if (prev.gatePolicy !== next.gatePolicy) changed.push('gatePolicy');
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
      if (edge.kind !== 'branch' && edge.kind !== 'wait' && edge.kind !== 'land') continue;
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
    if (edge.kind !== 'branch' && edge.kind !== 'wait' && edge.kind !== 'land') return false;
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

function findParentNodeId(state: PlanState, nodeId: PlanNodeId): PlanNodeId {
  const incoming = state.edges.find(
    (e) => e.to === nodeId && (e.kind === 'branch' || e.kind === 'wait' || e.kind === 'land'),
  );
  if (incoming && state.nodes.some((n) => n.id === incoming.from)) {
    return incoming.from;
  }
  return state.nodes.find((n) => n.kind === 'root')?.id ?? nodeId;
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
      events.push(
        makeEnv(state.id, seq++, { type: 'plan.join_removed', payload: { planNodeId: n.id } }, ctx),
      );
      for (const desc of collectDraftDescendants(state, n.id)) {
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
    opts.archiveOnly ?? (target.status === 'completed' || hasCommittedBranchDescendants(state, target.id));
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
  const ceId = ctx.newId('plan_edge');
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

  const newEdge: PlanEdge = {
    id: ceId,
    from: parentId,
    to: cnId,
    kind: newKind === 'wait' ? 'wait' : 'branch',
    draft: isDraft,
  };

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

  return ok([
    ...joinEventsRes.value,
    makeEnv(
      state.id,
      seq,
      {
        type: 'plan.branch_forked',
        payload: {
          originalNodeId: target.id,
          markSuperseded,
          ...(cancelledWorkId !== undefined ? { cancelledWorkId } : {}),
          ...(target.nodeId !== undefined ? { originalNodeRemoteId: target.nodeId } : {}),
          ...(prunedDrafts.length > 0 ? { prunedDraftIds: prunedDrafts } : {}),
          newNode,
          newEdge,
          by: opts.by,
        },
      },
      ctx,
    ),
  ]);
}

function isUpstreamNodeReady(node: PlanNode): boolean {
  if (node.kind === 'root') return true;
  if (node.status !== 'completed') return false;
  if (
    node.mergeStatus === 'queued' ||
    node.mergeStatus === 'merging' ||
    node.mergeStatus === 'conflict' ||
    node.mergeStatus === 'resolving' ||
    node.mergeStatus === 'resolved'
  ) {
    return false;
  }
  return true;
}

function areJoinDependenciesReady(state: PlanState, joinNode: Extract<PlanNode, { kind: 'join' }>): boolean {
  if (joinNode.dependsOn.length === 0) return false;
  return joinNode.dependsOn.every((depId) => {
    const dep = state.nodes.find((n) => n.id === depId);
    return dep !== undefined && isUpstreamNodeReady(dep);
  });
}

function isBlockedByUnfedWait(state: PlanState, nodeId: PlanNodeId): boolean {
  return state.nodes.some((n) => n.kind === 'wait' && n.status !== 'completed' && n.blocks.includes(nodeId));
}

function areUpstreamParentsReady(state: PlanState, nodeId: PlanNodeId): boolean {
  const incoming = state.edges.filter((e) => e.to === nodeId && e.kind !== 'join');
  for (const e of incoming) {
    const parent = state.nodes.find((n) => n.id === e.from);
    if (!parent) continue;
    if (!isUpstreamNodeReady(parent)) {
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
  if (completedIds.size === 0) return false;
  if (state.edges.some((e) => e.to === nodeId && completedIds.has(e.from))) {
    return true;
  }
  return state.nodes.some((n) => n.kind === 'wait' && completedIds.has(n.id) && n.blocks.includes(nodeId));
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
  const events: EventEnvelope<PlanEvent['type'], PlanEvent['payload']>[] = [];
  const completedIds = new Set<PlanNodeId>(opts?.initialCompletedIds);
  let cur = stateAfter;
  let seq = startSeq;
  for (let iter = 0; iter < cur.nodes.length + 2; iter++) {
    let progressed = false;
    for (const n of cur.nodes) {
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
        const ev = makeEnv(cur.id, seq++, { type: 'plan.land_ready', payload: { planNodeId: n.id } }, ctx);
        events.push(ev);
        cur = evolvePlan(cur, ev);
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
        const ev = makeEnv(cur.id, seq++, { type: 'plan.node_ready', payload: { planNodeId: n.id } }, ctx);
        events.push(ev);
        cur = evolvePlan(cur, ev);
        progressed = true;
      }
    }
    if (!progressed) break;
  }
  return events;
}

export const planDecider: Decider<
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
      const cmd = input.command;

      if (cmd.type === 'plan.create') {
        if (state.lastSeq > 0) {
          return err(makeError('INVALID_STATE_TRANSITION', `Plan "${state.id}" already exists`));
        }
        const planId = cmd.planId ?? ctx.newId('plan');
        const rootNodeId = ctx.newId('plan_node');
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
                rootNodeId,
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
        const rootNodeId = ctx.newId('plan_node');
        const handoffNodeId = ctx.newId('plan_node');
        const edgeId = ctx.newId('plan_edge');
        const wsId = cmd.workspaceId;
        const created = makeEnv(
          planId,
          1,
          {
            type: 'plan.created',
            payload: {
              planId,
              scope: wsId ? { kind: 'workspace', workspaceId: wsId } : { kind: 'global' },
              brief: {
                title: cmd.title ?? 'Claimed Handoff Plan',
                goal: cmd.goal ?? 'Continue from chat handoff',
                revision: 1,
              },
              rootNodeId,
              canvasIsolation: 'parallel',
              ...(cmd.nodeId !== undefined ? { defaultNodeId: cmd.nodeId } : {}),
              ...(wsId !== undefined ? { defaultWorkspaceId: wsId } : {}),
              branchAssist: 'propose',
              joinAssist: 'propose',
            },
          },
          ctx,
        );
        const claimed = makeEnv(
          planId,
          2,
          {
            type: 'plan.handoff_claimed',
            payload: {
              runId: cmd.runId,
              ...(cmd.draftWorkId !== undefined ? { draftWorkId: cmd.draftWorkId } : {}),
              planNodeId: handoffNodeId,
              edgeId,
              title: cmd.title ?? 'Handoff Branch',
              ...(cmd.nodeId !== undefined ? { nodeId: cmd.nodeId } : {}),
              ...(wsId !== undefined ? { workspaceId: wsId } : {}),
            },
          },
          ctx,
        );
        return ok([created, claimed]);
      }

      if (state.lastSeq === 0) {
        return err(makeError('PLAN_NOT_FOUND', 'Plan not found'));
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

      if (state.status === 'done' || state.status === 'cancelled') {
        return err(makeError('PLAN_ALREADY_TERMINAL', `Plan "${state.id}" is ${state.status}`));
      }

      switch (cmd.type) {
        case 'plan.claim_handoff': {
          const planNodeId = ctx.newId('plan_node');
          const edgeId = ctx.newId('plan_edge');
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
                  edgeId,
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

        case 'plan.branch_add': {
          const by = cmd.by ?? 'human';
          if (by === 'assistant' && state.branchAssist === 'off') {
            return err(makeError('FORBIDDEN', 'Assistant branchAssist is off'));
          }
          const root = state.nodes.find((n) => n.kind === 'root');
          const parentId = cmd.parentNodeId ?? root?.id;
          if (!parentId || !state.nodes.some((n) => n.id === parentId)) {
            return err(makeError('PLAN_NODE_NOT_FOUND', 'Parent plan node not found'));
          }
          const isDraft =
            cmd.draft !== undefined
              ? cmd.draft
              : by === 'assistant'
                ? state.branchAssist !== 'auto'
                : !state.settings.autoConfirmDrafts;
          const nodeId = cmd.nodeId ?? state.defaultNodeId;
          const workspaceId = cmd.workspaceId ?? state.defaultWorkspaceId;

          if (state.scope.kind === 'workspace' && workspaceId && workspaceId !== state.scope.workspaceId) {
            return err(makeError('FORBIDDEN', 'Workspace-scoped Plan cannot branch into another workspace'));
          }

          const cnId = ctx.newId('plan_node');
          const ceId = ctx.newId('plan_edge');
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
              waitArm: {
                waitId,
                label: cmd.title,
                reason: cmd.waitReason ?? cmd.goal ?? 'External deliverable',
                ...(cmd.wakeAtMs !== undefined ? { wakeAtMs: cmd.wakeAtMs } : {}),
                status: 'armed',
              },
              blocks: cmd.blocks ?? [],
            };
          } else if (cmd.kind === 'run') {
            node = {
              id: cnId,
              kind: 'run',
              title: cmd.title,
              ...(cmd.goal !== undefined ? { goal: cmd.goal } : {}),
              draft: isDraft,
              status: isDraft ? 'draft' : 'pending',
              ...(nodeId !== undefined ? { nodeId } : {}),
              ...(workspaceId !== undefined ? { workspaceId } : {}),
              ...(cmd.agentId !== undefined ? { agentId: cmd.agentId } : {}),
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
            };
          } else {
            const includeGate =
              cmd.includeGate !== undefined ? cmd.includeGate : state.settings.gatePolicy === 'required';
            node = {
              id: cnId,
              kind: 'work',
              title: cmd.title,
              ...(cmd.goal !== undefined ? { goal: cmd.goal } : {}),
              draft: isDraft,
              status: isDraft ? 'draft' : 'pending',
              folded: true,
              ...(nodeId !== undefined ? { nodeId } : {}),
              ...(workspaceId !== undefined ? { workspaceId } : {}),
              ...(cmd.agentId !== undefined ? { agentId: cmd.agentId } : {}),
              ...(cmd.flowId?.trim() ? { flowId: cmd.flowId.trim() } : {}),
              ...(cmd.executionMode !== undefined ? { executionMode: cmd.executionMode } : {}),
              includeGate,
            };
          }
          const edge: PlanEdge = {
            id: ceId,
            from: parentId,
            to: cnId,
            kind: cmd.kind === 'wait' ? 'wait' : cmd.kind === 'land' ? 'land' : 'branch',
            draft: isDraft,
          };
          const addedEv = makeEnv(
            state.id,
            state.lastSeq + 1,
            { type: 'plan.branch_added', payload: { node, edge, by } },
            ctx,
          );
          if (isDraft) return ok([addedEv]);
          const afterAdd = evolvePlan(state, addedEv);
          const excl = new Set<PlanNodeId>(cmd.kind === 'work' ? [cnId] : []);
          const cascade = buildReadyCascadeEvents(afterAdd, ctx, addedEv.seq + 1, {
            excludeWorkNodeIds: excl,
          });
          return ok([addedEv, ...cascade]);
        }

        case 'plan.branch_patch': {
          const target = state.nodes.find((n) => n.id === cmd.planNodeId);
          if (!target) {
            return err(makeError('PLAN_NODE_NOT_FOUND', `Plan node "${cmd.planNodeId}" not found`));
          }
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
            newParentEdgeId = ctx.newId('plan_edge');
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
                ...(cmd.title !== undefined ? { title: cmd.title } : {}),
                ...(cmd.goal !== undefined ? { goal: cmd.goal } : {}),
                ...(cmd.agentId !== undefined ? { agentId: cmd.agentId } : {}),
                ...(cmd.flowId !== undefined ? { flowId: cmd.flowId } : {}),
                ...(cmd.executionMode !== undefined ? { executionMode: cmd.executionMode } : {}),
                ...(cmd.includeGate !== undefined ? { includeGate: cmd.includeGate } : {}),
                ...(cmd.nodeId !== undefined ? { nodeId: cmd.nodeId } : {}),
                ...(cmd.workspaceId !== undefined ? { workspaceId: cmd.workspaceId } : {}),
                ...(cmd.folded !== undefined ? { folded: cmd.folded } : {}),
                ...(sanitizedBlocks !== undefined ? { blocks: sanitizedBlocks } : {}),
                ...(cmd.parentNodeId !== undefined && newParentEdgeId !== undefined
                  ? { parentNodeId: cmd.parentNodeId, newParentEdgeId }
                  : {}),
                ...(cmd.targetBranch !== undefined ? { targetBranch: cmd.targetBranch } : {}),
                ...(cmd.landingStyle !== undefined ? { landingStyle: cmd.landingStyle } : {}),
                ...(cmd.releaseAfter !== undefined ? { releaseAfter: cmd.releaseAfter } : {}),
              },
            },
            ctx,
          );
          if (cmd.parentNodeId === undefined) {
            return ok([patchedEv]);
          }
          const afterPatch = evolvePlan(state, patchedEv);
          const excludeOtherWorks = new Set<PlanNodeId>(
            afterPatch.nodes.filter((n) => n.kind === 'work' && n.id !== cmd.planNodeId).map((n) => n.id),
          );
          const newParent = afterPatch.nodes.find((n) => n.id === cmd.parentNodeId);
          const initialCompletedIds =
            newParent && isUpstreamNodeReady(newParent) ? new Set([newParent.id]) : undefined;
          const cascade = buildReadyCascadeEvents(afterPatch, ctx, patchedEv.seq + 1, {
            ...(initialCompletedIds ? { initialCompletedIds } : {}),
            excludeWorkNodeIds: excludeOtherWorks,
          });
          return ok([patchedEv, ...cascade]);
        }

        case 'plan.branch_confirm': {
          const targets = state.nodes.filter(
            (n) =>
              n.draft &&
              n.kind !== 'root' &&
              (cmd.planNodeIds === undefined || cmd.planNodeIds.includes(n.id)),
          );
          if (targets.length === 0) return ok([]);
          const events: EventEnvelope<PlanEvent['type'], PlanEvent['payload']>[] = [];
          let cur = state;
          let seq = state.lastSeq + 1;
          for (const t of targets) {
            const ev = makeEnv(
              state.id,
              seq++,
              { type: 'plan.branch_confirmed', payload: { planNodeId: t.id } },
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
              n.kind === 'work' &&
              !n.workId &&
              !isBlockedByUnfedWait(cur, n.id) &&
              areUpstreamParentsReady(cur, n.id)
            ) {
              spawningAtConfirm.add(n.id);
            }
          }
          const cascade = buildReadyCascadeEvents(cur, ctx, seq, {
            excludeWorkNodeIds: spawningAtConfirm,
          });
          return ok([...events, ...cascade]);
        }

        case 'plan.branch_remove': {
          const by = cmd.by ?? 'human';
          const target = state.nodes.find((n) => n.id === cmd.planNodeId);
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
                    ...(proposal.title !== undefined ? { title: proposal.title } : {}),
                    ...(proposal.goal !== undefined ? { goal: proposal.goal } : {}),
                    ...(proposal.agentId !== undefined ? { agentId: proposal.agentId } : {}),
                    ...(proposal.includeGate !== undefined ? { includeGate: proposal.includeGate } : {}),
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
          const integrateNodeId = cmd.integrateNodeId ?? state.defaultNodeId;
          const integrateWorkspaceId = cmd.integrateWorkspaceId ?? state.defaultWorkspaceId;
          const node: PlanNode = {
            id: jId,
            kind: 'join',
            title: cmd.title,
            ...(cmd.goal !== undefined ? { goal: cmd.goal } : {}),
            draft: isDraft,
            status: isDraft ? 'draft' : 'pending',
            dependsOn: cmd.dependsOn,
            ...(integrateNodeId !== undefined ? { integrateNodeId } : {}),
            ...(integrateWorkspaceId !== undefined ? { integrateWorkspaceId } : {}),
          };
          const edges: PlanEdge[] = cmd.dependsOn.map((dep) => ({
            id: ctx.newId('plan_edge'),
            from: dep,
            to: jId,
            kind: 'join',
            draft: isDraft,
          }));
          const addedEv = makeEnv(
            state.id,
            state.lastSeq + 1,
            { type: 'plan.join_added', payload: { node, edges, by } },
            ctx,
          );
          if (isDraft) return ok([addedEv]);
          const afterAdd = evolvePlan(state, addedEv);
          return ok([addedEv, ...buildReadyCascadeEvents(afterAdd, ctx, addedEv.seq + 1)]);
        }

        case 'plan.join_patch': {
          const target = state.nodes.find((n) => n.id === cmd.planNodeId && n.kind === 'join');
          if (!target) {
            return err(makeError('PLAN_NODE_NOT_FOUND', `Join node "${cmd.planNodeId}" not found`));
          }
          const newEdges = cmd.dependsOn
            ? cmd.dependsOn.map((dep) => ({
                id: ctx.newId('plan_edge'),
                from: dep,
                to: cmd.planNodeId,
                kind: 'join' as const,
                draft: target.draft,
              }))
            : undefined;
          const patchedEv = makeEnv(
            state.id,
            state.lastSeq + 1,
            {
              type: 'plan.join_patched',
              payload: {
                planNodeId: cmd.planNodeId,
                ...(cmd.dependsOn !== undefined ? { dependsOn: cmd.dependsOn } : {}),
                ...(newEdges !== undefined ? { newEdges } : {}),
                ...(cmd.integrateNodeId !== undefined ? { integrateNodeId: cmd.integrateNodeId } : {}),
                ...(cmd.integrateWorkspaceId !== undefined
                  ? { integrateWorkspaceId: cmd.integrateWorkspaceId }
                  : {}),
                ...(cmd.title !== undefined ? { title: cmd.title } : {}),
              },
            },
            ctx,
          );
          if (target.draft) return ok([patchedEv]);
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
          return ok([
            makeEnv(
              state.id,
              state.lastSeq + 1,
              { type: 'plan.join_removed', payload: { planNodeId: cmd.planNodeId } },
              ctx,
            ),
          ]);
        }

        case 'plan.wait_feed': {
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
            if (bNode?.draft && !isBlockedByUnfedWait(afterFeed, bNode.id)) {
              const ev = makeEnv(
                afterFeed.id,
                seq++,
                { type: 'plan.branch_confirmed', payload: { planNodeId: bNode.id } },
                ctx,
              );
              events.push(ev);
              afterFeed = evolvePlan(afterFeed, ev);
              if (bNode.kind === 'work' && areUpstreamParentsReady(afterFeed, bNode.id)) {
                spawningOnConfirm.add(bNode.id);
              }
            }
          }
          events.push(
            ...buildReadyCascadeEvents(afterFeed, ctx, seq, {
              initialCompletedIds: new Set([cmd.planNodeId]),
              excludeWorkNodeIds: spawningOnConfirm,
            }),
          );
          return ok(events);
        }

        case 'plan.land_preflight': {
          const target = state.nodes.find((n) => n.id === cmd.planNodeId && n.kind === 'land');
          if (!target) {
            return err(makeError('PLAN_NODE_NOT_FOUND', `Land node "${cmd.planNodeId}" not found`));
          }
          return ok([
            makeEnv(
              state.id,
              state.lastSeq + 1,
              { type: 'plan.land_preflight_requested', payload: { planNodeId: cmd.planNodeId } },
              ctx,
            ),
          ]);
        }

        case 'plan.land_approve': {
          const target = state.nodes.find((n) => n.id === cmd.planNodeId && n.kind === 'land');
          if (target?.kind !== 'land') {
            return err(makeError('PLAN_NODE_NOT_FOUND', `Land node "${cmd.planNodeId}" not found`));
          }
          if (target.draft) {
            return err(makeError('INVALID_STATE_TRANSITION', 'Confirm land draft before approving'));
          }
          if (target.status !== 'awaiting_approval' && target.status !== 'pending') {
            return err(
              makeError(
                'INVALID_STATE_TRANSITION',
                `Land node "${cmd.planNodeId}" is "${target.status}", cannot approve`,
              ),
            );
          }
          const style = cmd.style ?? target.landingStyle ?? 'squash';
          const targetBranch = cmd.targetBranch ?? target.targetBranch;
          const releaseAfter = cmd.releaseAfter ?? target.releaseAfter ?? true;
          return ok([
            makeEnv(
              state.id,
              state.lastSeq + 1,
              {
                type: 'plan.land_approved',
                payload: {
                  planNodeId: cmd.planNodeId,
                  style,
                  ...(targetBranch !== undefined ? { targetBranch } : {}),
                  releaseAfter,
                },
              },
              ctx,
            ),
          ]);
        }

        case 'plan.land_confirm_manual': {
          const target = state.nodes.find((n) => n.id === cmd.planNodeId && n.kind === 'land');
          if (target?.kind !== 'land') {
            return err(makeError('PLAN_NODE_NOT_FOUND', `Land node "${cmd.planNodeId}" not found`));
          }
          if (target.draft) {
            return err(makeError('INVALID_STATE_TRANSITION', 'Confirm land draft before completing'));
          }
          if (target.status === 'completed') {
            return ok([]);
          }
          const targetBranch = target.targetBranch ?? target.preflight?.targetBranch ?? 'main';
          const doneEv = makeEnv(
            state.id,
            state.lastSeq + 1,
            {
              type: 'plan.land_completed',
              payload: {
                planNodeId: cmd.planNodeId,
                targetBranch,
                note: cmd.note?.trim() || `已人工确认合入 ${targetBranch}`,
              },
            },
            ctx,
          );
          const next = evolvePlan(state, doneEv);
          return ok([
            doneEv,
            ...buildReadyCascadeEvents(next, ctx, doneEv.seq + 1, {
              initialCompletedIds: new Set([cmd.planNodeId]),
            }),
          ]);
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
          if (cmd.anchorNodeId && !state.nodes.some((n) => n.id === cmd.anchorNodeId)) {
            return err(makeError('PLAN_NODE_NOT_FOUND', `Anchor plan node "${cmd.anchorNodeId}" not found`));
          }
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
                    text: cmd.text,
                    by: 'human',
                    ...(cmd.anchorNodeId !== undefined ? { anchorNodeId: cmd.anchorNodeId } : {}),
                    ...(cmd.images && cmd.images.length > 0 ? { images: cmd.images } : {}),
                  },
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
          return ok([makeEnv(state.id, state.lastSeq + 1, { type: 'plan.resumed', payload: {} }, ctx)]);
        }

        case 'plan.close': {
          return ok([
            makeEnv(
              state.id,
              state.lastSeq + 1,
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
    if (state.lastSeq === 0) return ok([]);

    switch (sig.type) {
      case 'work.linked_status': {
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
          syncedNode && isUpstreamNodeReady(syncedNode) ? new Set([sig.planNodeId]) : undefined;
        return ok([
          ...events,
          ...buildReadyCascadeEvents(next, ctx, seq, {
            ...(initialCompletedIds ? { initialCompletedIds } : {}),
          }),
        ]);
      }

      case 'work.merge_status': {
        const node = state.nodes.find((n) => n.id === sig.planNodeId);
        if (!node) return ok([]);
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
          syncedNode && isUpstreamNodeReady(syncedNode) ? new Set([sig.planNodeId]) : undefined;
        return ok([
          ...events,
          ...buildReadyCascadeEvents(next, ctx, seq, {
            ...(initialCompletedIds ? { initialCompletedIds } : {}),
          }),
        ]);
      }

      case 'land.preflight_result': {
        const node = state.nodes.find((n) => n.id === sig.planNodeId && n.kind === 'land');
        if (!node) return ok([]);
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
        const node = state.nodes.find((n) => n.id === sig.planNodeId && n.kind === 'land');
        if (!node) return ok([]);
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
        const node = state.nodes.find((n) => n.id === sig.planNodeId && n.kind === 'land');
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
        return ok([
          makeEnv(
            state.id,
            state.lastSeq + 1,
            { type: 'plan.wake_fired', payload: { waitId: sig.waitId, late: sig.late ?? false } },
            ctx,
          ),
        ]);
      }

      case 'planner.proposed': {
        const events: EventEnvelope<PlanEvent['type'], PlanEvent['payload']>[] = [];
        let cur = state;
        let seq = state.lastSeq + 1;
        const pEv = makeEnv(
          cur.id,
          seq++,
          { type: 'plan.proposal_proposed', payload: { proposal: sig.proposal } },
          ctx,
        );
        events.push(pEv);
        cur = evolvePlan(cur, pEv);

        const root = cur.nodes.find((n) => n.kind === 'root');
        const anchorNode = sig.anchorNodeId ? cur.nodes.find((n) => n.id === sig.anchorNodeId) : undefined;
        const hasMissingAnchor = sig.anchorNodeId !== undefined && !anchorNode;
        const isAnchoredSubNode = Boolean(anchorNode && anchorNode.kind !== 'root');
        const anchorId = isAnchoredSubNode ? anchorNode!.id : undefined;
        const tempNodeMap = new Map<string, PlanNodeId>();
        const downstreamNodeIds = new Set<PlanNodeId>();

        const resolveAnchoredParent = (rawParent?: PlanNodeId): PlanNodeId | null => {
          const trimmed = rawParent?.trim();
          if (!trimmed) return anchorId ?? null;
          const resolved = (tempNodeMap.get(trimmed) ?? trimmed) as PlanNodeId;
          if (resolved === anchorId || downstreamNodeIds.has(resolved)) {
            return resolved;
          }
          return null;
        };

        for (const step of sig.proposal.steps) {
          // Enforce Workspace scope boundary (AC-S4)
          if (step.kind === 'propose_branch') {
            if (hasMissingAnchor) continue;
            if (cur.branchAssist === 'off') continue;
            if (
              cur.scope.kind === 'workspace' &&
              step.workspaceId &&
              step.workspaceId !== cur.scope.workspaceId
            ) {
              continue;
            }
            const cnId = ctx.newId('plan_node');
            const ceId = ctx.newId('plan_edge');
            let parentFrom: PlanNodeId;
            if (isAnchoredSubNode) {
              const anchoredParent = resolveAnchoredParent(step.parentNodeId);
              if (!anchoredParent) continue;
              parentFrom = anchoredParent;
            } else {
              const resolvedParentId = step.parentNodeId
                ? (tempNodeMap.get(step.parentNodeId) ?? step.parentNodeId)
                : undefined;
              parentFrom =
                resolvedParentId && cur.nodes.some((n) => n.id === resolvedParentId)
                  ? resolvedParentId
                  : sig.anchorNodeId && cur.nodes.some((n) => n.id === sig.anchorNodeId)
                    ? sig.anchorNodeId
                    : (root?.id ?? cnId);
            }
            const isDraft = cur.branchAssist !== 'auto';
            const includeGate =
              step.includeGate !== undefined ? step.includeGate : cur.settings.gatePolicy === 'required';
            const node: PlanNode = {
              id: cnId,
              kind: 'work',
              title: step.title,
              goal: step.goal,
              draft: isDraft,
              status: isDraft ? 'draft' : 'pending',
              folded: true,
              ...(step.agentId ? { agentId: step.agentId } : {}),
              ...(step.flowId ? { flowId: step.flowId } : {}),
              includeGate,
              ...(step.nodeId
                ? { nodeId: step.nodeId }
                : cur.defaultNodeId
                  ? { nodeId: cur.defaultNodeId }
                  : {}),
              ...(step.workspaceId
                ? { workspaceId: step.workspaceId }
                : cur.defaultWorkspaceId
                  ? { workspaceId: cur.defaultWorkspaceId }
                  : {}),
            };
            const edge: PlanEdge = {
              id: ceId,
              from: parentFrom || cnId,
              to: cnId,
              kind: 'branch',
              draft: isDraft,
            };
            const bEv = makeEnv(
              cur.id,
              seq++,
              { type: 'plan.branch_added', payload: { node, edge, by: 'assistant' } },
              ctx,
            );
            events.push(bEv);
            cur = evolvePlan(cur, bEv);
            downstreamNodeIds.add(cnId);
            const trimmedTemp = step.tempId?.trim();
            if (trimmedTemp && trimmedTemp !== anchorId) {
              tempNodeMap.set(trimmedTemp, cnId);
            }
          } else if (step.kind === 'propose_join') {
            if (hasMissingAnchor) continue;
            if (cur.joinAssist === 'off') continue;
            const resolvedDeps: PlanNodeId[] = [];
            const seenDeps = new Set<PlanNodeId>();
            let hasUnauthorizedDep = false;
            for (const rawDep of step.dependsOn) {
              const trimmedDep = rawDep.trim();
              if (!trimmedDep) {
                hasUnauthorizedDep = true;
                break;
              }
              const resolved = (tempNodeMap.get(trimmedDep) ?? trimmedDep) as PlanNodeId;
              if (isAnchoredSubNode) {
                if (resolved !== anchorId && !downstreamNodeIds.has(resolved)) {
                  hasUnauthorizedDep = true;
                  break;
                }
                if (!seenDeps.has(resolved)) {
                  seenDeps.add(resolved);
                  resolvedDeps.push(resolved);
                }
              } else if (
                !seenDeps.has(resolved) &&
                cur.nodes.some((n) => n.id === resolved && n.kind !== 'root')
              ) {
                seenDeps.add(resolved);
                resolvedDeps.push(resolved);
              }
            }
            if (hasUnauthorizedDep || resolvedDeps.length === 0) continue;
            const jId = ctx.newId('plan_node');
            const isDraft = cur.joinAssist !== 'auto';
            const node: PlanNode = {
              id: jId,
              kind: 'join',
              title: step.title,
              draft: isDraft,
              status: isDraft ? 'draft' : 'pending',
              dependsOn: resolvedDeps,
              ...(step.integrateNodeId
                ? { integrateNodeId: step.integrateNodeId }
                : cur.defaultNodeId
                  ? { integrateNodeId: cur.defaultNodeId }
                  : {}),
              ...(cur.defaultWorkspaceId ? { integrateWorkspaceId: cur.defaultWorkspaceId } : {}),
            };
            const edges: PlanEdge[] = resolvedDeps.map((dep) => ({
              id: ctx.newId('plan_edge'),
              from: dep,
              to: jId,
              kind: 'join',
              draft: isDraft,
            }));
            const jEv = makeEnv(
              cur.id,
              seq++,
              { type: 'plan.join_added', payload: { node, edges, by: 'assistant' } },
              ctx,
            );
            events.push(jEv);
            cur = evolvePlan(cur, jEv);
          } else if (step.kind === 'spawn_work') {
            if (hasMissingAnchor || isAnchoredSubNode) continue;
            if (cur.scope.kind === 'workspace' && step.workspaceId !== cur.scope.workspaceId) {
              continue;
            }
            const cnId = ctx.newId('plan_node');
            const ceId = ctx.newId('plan_edge');
            const isDraft = cur.branchAssist === 'propose';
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
            const edge: PlanEdge = {
              id: ceId,
              from: root?.id ?? cnId,
              to: cnId,
              kind: 'branch',
              draft: isDraft,
            };
            const bEv = makeEnv(
              cur.id,
              seq++,
              { type: 'plan.branch_added', payload: { node, edge, by: 'assistant' } },
              ctx,
            );
            events.push(bEv);
            cur = evolvePlan(cur, bEv);
          } else if (step.kind === 'arm_wait') {
            if (hasMissingAnchor) continue;
            let waitFrom: PlanNodeId | undefined;
            if (isAnchoredSubNode) {
              const anchoredParent = resolveAnchoredParent(step.parentNodeId);
              if (!anchoredParent) continue;
              waitFrom = anchoredParent;
            } else {
              const resolvedWaitParent = step.parentNodeId
                ? (tempNodeMap.get(step.parentNodeId) ?? step.parentNodeId)
                : undefined;
              waitFrom =
                resolvedWaitParent && cur.nodes.some((n) => n.id === resolvedWaitParent)
                  ? resolvedWaitParent
                  : root?.id;
            }
            const cnId = ctx.newId('plan_node');
            const ceId = ctx.newId('plan_edge');
            const node: PlanNode = {
              id: cnId,
              kind: 'wait',
              title: step.wait.label,
              draft: false,
              status: 'waiting',
              waitArm: step.wait,
              blocks: [],
            };
            const edge: PlanEdge = {
              id: ceId,
              from: waitFrom ?? cnId,
              to: cnId,
              kind: 'wait',
              draft: false,
            };
            const wEv = makeEnv(
              cur.id,
              seq++,
              { type: 'plan.branch_added', payload: { node, edge, by: 'assistant' } },
              ctx,
            );
            events.push(wEv);
            cur = evolvePlan(cur, wEv);
            downstreamNodeIds.add(cnId);
          } else if (step.kind === 'propose_patch_node') {
            if (hasMissingAnchor || isAnchoredSubNode) continue;
            const topologyEditAssist = cur.settings.topologyEditAssist ?? 'off';
            if (topologyEditAssist === 'off') continue;
            const target = cur.nodes.find((n) => n.id === step.planNodeId);
            if (!target || target.kind === 'root') continue;
            if (topologyEditAssist === 'auto' && target.draft) {
              const patchEv = makeEnv(
                cur.id,
                seq++,
                {
                  type: 'plan.branch_patched',
                  payload: {
                    planNodeId: target.id,
                    ...(step.title !== undefined ? { title: step.title } : {}),
                    ...(step.goal !== undefined ? { goal: step.goal } : {}),
                    ...(step.agentId !== undefined ? { agentId: step.agentId } : {}),
                    ...(step.includeGate !== undefined ? { includeGate: step.includeGate } : {}),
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
                      ...(step.title !== undefined ? { title: step.title } : {}),
                      ...(step.goal !== undefined ? { goal: step.goal } : {}),
                      ...(step.agentId !== undefined ? { agentId: step.agentId } : {}),
                      ...(step.includeGate !== undefined ? { includeGate: step.includeGate } : {}),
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
            if (hasMissingAnchor || isAnchoredSubNode) continue;
            const topologyEditAssist = cur.settings.topologyEditAssist ?? 'off';
            if (topologyEditAssist === 'off') continue;
            const target = cur.nodes.find((n) => n.id === step.planNodeId);
            if (!target || target.kind === 'root') continue;
            if (topologyEditAssist === 'auto' && target.draft) {
              const rmRes = buildBranchRemoveEvents(cur, target, { detachFromJoins: true }, ctx, seq);
              if (rmRes.ok) {
                for (const ev of rmRes.value) {
                  events.push(ev);
                  cur = evolvePlan(cur, ev);
                  seq = cur.lastSeq + 1;
                }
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
            if (hasMissingAnchor || isAnchoredSubNode) continue;
            const topologyEditAssist = cur.settings.topologyEditAssist ?? 'off';
            if (topologyEditAssist === 'off') continue;
            const target = cur.nodes.find((n) => n.id === step.planNodeId);
            if (!target || target.kind === 'root') continue;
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
              if (forkRes.ok) {
                for (const ev of forkRes.value) {
                  events.push(ev);
                  cur = evolvePlan(cur, ev);
                  seq = cur.lastSeq + 1;
                }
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
            if (hasMissingAnchor || isAnchoredSubNode) continue;
            // Enforce workspace ACL (AC-S4): workspace-scoped Plan cannot propose global layer
            if (cur.scope.kind === 'workspace' && step.layer === 'global') {
              continue;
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
          } else if (step.kind === 'reply') {
            const tEv = makeEnv(
              cur.id,
              seq++,
              {
                type: 'plan.timeline_appended',
                payload: { entry: { kind: 'note', at: ctx.nowMs, text: step.markdown, by: 'assistant' } },
              },
              ctx,
            );
            events.push(tEv);
            cur = evolvePlan(cur, tEv);
          } else if (step.kind === 'request_human') {
            const tEv = makeEnv(
              cur.id,
              seq++,
              {
                type: 'plan.timeline_appended',
                payload: { entry: { kind: 'note', at: ctx.nowMs, text: step.prompt, by: 'assistant' } },
              },
              ctx,
            );
            events.push(tEv);
            cur = evolvePlan(cur, tEv);
          } else if (step.kind === 'suggest_land') {
            if (hasMissingAnchor || isAnchoredSubNode) continue;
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
          }
        }
        return ok(events);
      }

      case 'host.recovered': {
        const events: EventEnvelope<PlanEvent['type'], PlanEvent['payload']>[] = [];
        let seq = state.lastSeq + 1;
        for (const n of state.nodes) {
          if (n.kind === 'land' && n.status === 'running') {
            events.push(
              makeEnv(
                state.id,
                seq++,
                {
                  type: 'plan.land_failed',
                  payload: {
                    planNodeId: n.id,
                    errorCode: 'NODE_INTERRUPTED',
                    errorMessage: '合入目标分支被服务端重启中断，请重新确认并合入',
                  },
                },
                ctx,
              ),
            );
          }
        }
        return ok(events);
      }
    }
  },

  evolve: evolvePlan,

  react(stateAfter, envelope): readonly PlanEffect[] {
    const ev = { type: envelope.type, payload: envelope.payload } as PlanEvent;
    const effects: PlanEffect[] = [];

    const buildSpawnWorkEffect = (node: Extract<PlanNode, { kind: 'work' }>): PlanEffect => {
      const wsId = node.workspaceId ?? stateAfter.defaultWorkspaceId;
      const nodeId = node.nodeId ?? stateAfter.defaultNodeId;
      return {
        kind: 'spawn_work',
        planId: stateAfter.id,
        planNodeId: node.id,
        title: node.title,
        goal: node.goal ?? node.title,
        source: node.flowId
          ? { kind: 'template', flowId: node.flowId, version: '1', profile: 'lite' }
          : { kind: 'inline', profile: 'linear' },
        ...(node.flowId !== undefined ? { flowId: node.flowId } : {}),
        ...(node.executionMode !== undefined ? { executionMode: node.executionMode } : {}),
        agentId: node.agentId ?? asAgentId('developer'),
        ...(node.includeGate !== undefined ? { includeGate: node.includeGate } : {}),
        ...(wsId !== undefined ? { workspaceId: wsId } : {}),
        ...(nodeId !== undefined ? { nodeId } : {}),
        canvasIsolation: stateAfter.canvasIsolation,
      };
    };

    if (ev.type === 'plan.branch_confirmed') {
      const node = stateAfter.nodes.find((n) => n.id === ev.payload.planNodeId);
      if (
        node &&
        node.kind === 'work' &&
        !node.workId &&
        !isBlockedByUnfedWait(stateAfter, node.id) &&
        areUpstreamParentsReady(stateAfter, node.id)
      ) {
        effects.push(buildSpawnWorkEffect(node));
      }
    } else if (ev.type === 'plan.node_ready') {
      const node = stateAfter.nodes.find((n) => n.id === ev.payload.planNodeId);
      if (
        node &&
        node.kind === 'work' &&
        !node.draft &&
        !node.workId &&
        !isBlockedByUnfedWait(stateAfter, node.id) &&
        areUpstreamParentsReady(stateAfter, node.id)
      ) {
        effects.push(buildSpawnWorkEffect(node));
      }
    } else if (ev.type === 'plan.land_ready' || ev.type === 'plan.land_preflight_requested') {
      const node = stateAfter.nodes.find((n) => n.id === ev.payload.planNodeId);
      if (node && node.kind === 'land' && !node.draft) {
        const wsId = node.workspaceId ?? stateAfter.defaultWorkspaceId;
        effects.push({
          kind: 'preflight_land',
          planId: stateAfter.id,
          planNodeId: node.id,
          ...(wsId !== undefined ? { workspaceId: wsId } : {}),
          ...(node.targetBranch !== undefined ? { targetBranch: node.targetBranch } : {}),
        });
      }
    } else if (ev.type === 'plan.land_approved') {
      const node = stateAfter.nodes.find((n) => n.id === ev.payload.planNodeId);
      if (node && node.kind === 'land') {
        const wsId = node.workspaceId ?? stateAfter.defaultWorkspaceId;
        effects.push({
          kind: 'execute_land',
          planId: stateAfter.id,
          planNodeId: node.id,
          ...(wsId !== undefined ? { workspaceId: wsId } : {}),
          ...(ev.payload.targetBranch !== undefined ? { targetBranch: ev.payload.targetBranch } : {}),
          style: ev.payload.style,
          releaseAfter: ev.payload.releaseAfter,
        });
      }
    } else if (ev.type === 'plan.branch_added') {
      const node = ev.payload.node;
      if (
        !node.draft &&
        node.kind === 'work' &&
        !isBlockedByUnfedWait(stateAfter, node.id) &&
        areUpstreamParentsReady(stateAfter, node.id)
      ) {
        effects.push(buildSpawnWorkEffect(node));
      } else if (node.kind === 'wait' && node.waitArm.wakeAtMs !== undefined) {
        effects.push({
          kind: 'schedule_wake',
          planId: stateAfter.id,
          waitId: node.waitArm.waitId,
          atMs: node.waitArm.wakeAtMs,
        });
      }
    } else if (ev.type === 'plan.branch_removed' && ev.payload.cancelledWorkId) {
      effects.push({
        kind: 'cancel_work',
        workId: ev.payload.cancelledWorkId,
        ...(ev.payload.nodeId !== undefined ? { nodeId: ev.payload.nodeId } : {}),
        reason: 'branch_removed',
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
      const newNode = ev.payload.newNode;
      if (
        !newNode.draft &&
        newNode.kind === 'work' &&
        !isBlockedByUnfedWait(stateAfter, newNode.id) &&
        areUpstreamParentsReady(stateAfter, newNode.id)
      ) {
        effects.push(buildSpawnWorkEffect(newNode));
      }
    } else if (
      ev.type === 'plan.timeline_appended' &&
      ev.payload.entry.kind === 'note' &&
      ev.payload.entry.by === 'human'
    ) {
      effects.push({
        kind: 'run_planner',
        planId: stateAfter.id,
        prompt: ev.payload.entry.text,
        ...(ev.payload.entry.anchorNodeId !== undefined
          ? { anchorNodeId: ev.payload.entry.anchorNodeId }
          : {}),
        ...(ev.payload.entry.images && ev.payload.entry.images.length > 0
          ? { images: ev.payload.entry.images }
          : {}),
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
    return effects;
  },
};

export function checkWorkspaceScopeAllowed(state: PlanState, targetWorkspaceId: WorkspaceId): boolean {
  if (state.scope.kind === 'global') return true;
  return state.scope.workspaceId === targetWorkspaceId;
}

export function createPlaceholderWorkspaceId(id: string): WorkspaceId {
  return asWorkspaceId(id);
}
