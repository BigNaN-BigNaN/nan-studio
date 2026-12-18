import type {
  AgentId,
  ArtifactTransferRef,
  AssistantPlan,
  Attachment,
  CanvasIsolation,
  CaseCommand,
  CaseEdge,
  CaseEvent,
  CaseId,
  CaseNode,
  CaseNodeExecutionMode,
  CaseNodeId,
  CaseNodeMergeStatus,
  CaseState,
  EventEnvelope,
  FederatedNodeId,
  IsolationLatch,
  LandPreflightReport,
  PlanSource,
  Result,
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
  evolveCase,
  initialCaseState,
  makeError,
  makeStreamId,
  normalizeTaskTags,
  normalizeTaskTitle,
  ok,
} from '@nan-studio/protocol';
import type { AggregateInput, DecideContext, Decider } from '../kernel/decider.js';

export type CaseSignal =
  | {
      readonly type: 'work.linked_status';
      readonly caseNodeId: CaseNodeId;
      readonly workId: WorkId;
      readonly workStatus: WorkStatus;
      readonly stepProgress?: string;
      readonly deliverySummary?: string;
      readonly artifactRefs?: readonly ArtifactTransferRef[];
      readonly mergeStatus?: CaseNodeMergeStatus;
    }
  | {
      readonly type: 'work.merge_status';
      readonly caseNodeId: CaseNodeId;
      readonly workId?: WorkId;
      readonly mergeStatus: CaseNodeMergeStatus;
      readonly mergedAtMs?: number;
      readonly mergeConflictFiles?: readonly string[];
      readonly targetBranch?: string;
    }
  | {
      readonly type: 'wake.fired';
      readonly waitId: string;
      readonly late?: boolean;
    }
  | {
      readonly type: 'planner.proposed';
      readonly plan: AssistantPlan;
      readonly anchorNodeId?: CaseNodeId;
    }
  | {
      readonly type: 'land.preflight_result';
      readonly caseNodeId: CaseNodeId;
      readonly report: LandPreflightReport;
    }
  | {
      readonly type: 'land.completed';
      readonly caseNodeId: CaseNodeId;
      readonly targetBranch: string;
      readonly sourceBranch?: string;
      readonly landedCommit?: string;
      readonly note?: string;
    }
  | {
      readonly type: 'land.failed';
      readonly caseNodeId: CaseNodeId;
      readonly errorCode: string;
      readonly errorMessage: string;
      readonly conflictFiles?: readonly string[];
      readonly preflight?: LandPreflightReport;
    }
  | { readonly type: 'host.recovered' };

export type CaseInput = AggregateInput<CaseCommand, CaseSignal>;

export type CaseEffect =
  | {
      readonly kind: 'spawn_work';
      readonly caseId: CaseId;
      readonly caseNodeId: CaseNodeId;
      readonly title: string;
      readonly goal: string;
      readonly source: PlanSource;
      readonly flowId?: string;
      readonly executionMode?: CaseNodeExecutionMode;
      readonly agentId?: string;
      readonly includeGate?: boolean;
      readonly workspaceId?: WorkspaceId;
      readonly nodeId?: FederatedNodeId;
      readonly canvasIsolation: CanvasIsolation;
    }
  | {
      readonly kind: 'preflight_land';
      readonly caseId: CaseId;
      readonly caseNodeId: CaseNodeId;
      readonly workspaceId?: WorkspaceId;
      readonly targetBranch?: string;
    }
  | {
      readonly kind: 'execute_land';
      readonly caseId: CaseId;
      readonly caseNodeId: CaseNodeId;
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
      readonly caseId: CaseId;
      readonly waitId: string;
      readonly atMs: number;
    }
  | {
      readonly kind: 'run_planner';
      readonly caseId: CaseId;
      readonly prompt: string;
      readonly anchorNodeId?: CaseNodeId;
      readonly images?: readonly Attachment[];
    };

function makeEnv<E extends CaseEvent>(
  caseId: CaseId,
  seq: number,
  ev: E,
  ctx: DecideContext,
): EventEnvelope<E['type'], E['payload']> {
  return {
    streamId: makeStreamId('case', caseId),
    seq,
    eventId: ctx.newId('event'),
    occurredAtMs: ctx.nowMs,
    type: ev.type,
    payload: ev.payload,
  };
}

export function evaluateIsolationLatch(
  state: CaseState,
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

function collectDraftDescendants(state: CaseState, rootNodeId: CaseNodeId): readonly CaseNodeId[] {
  const byId = new Map<CaseNodeId, CaseNode>(state.nodes.map((n) => [n.id, n]));
  const result: CaseNodeId[] = [];
  const visited = new Set<CaseNodeId>([rootNodeId]);
  const queue: CaseNodeId[] = [rootNodeId];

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

function hasCommittedBranchDescendants(state: CaseState, nodeId: CaseNodeId): boolean {
  const byId = new Map<CaseNodeId, CaseNode>(state.nodes.map((n) => [n.id, n]));
  return state.edges.some((edge) => {
    if (edge.from !== nodeId) return false;
    if (edge.kind !== 'branch' && edge.kind !== 'wait' && edge.kind !== 'land') return false;
    const child = byId.get(edge.to);
    return Boolean(child && child.kind !== 'join' && !child.draft && child.status !== 'archived');
  });
}

function isAncestor(state: CaseState, maybeAncestorId: CaseNodeId, nodeId: CaseNodeId): boolean {
  if (maybeAncestorId === nodeId) return true;
  const visited = new Set<CaseNodeId>([nodeId]);
  const queue: CaseNodeId[] = [nodeId];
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

function findParentNodeId(state: CaseState, nodeId: CaseNodeId): CaseNodeId {
  const incoming = state.edges.find(
    (e) => e.to === nodeId && (e.kind === 'branch' || e.kind === 'wait' || e.kind === 'land'),
  );
  if (incoming && state.nodes.some((n) => n.id === incoming.from)) {
    return incoming.from;
  }
  return state.nodes.find((n) => n.kind === 'root')?.id ?? nodeId;
}

function buildDetachJoinEvents(
  state: CaseState,
  removedSet: ReadonlySet<CaseNodeId>,
  allowNonDraftDetach: boolean,
  ctx: DecideContext,
  startSeq: number,
  extraCascadeOut: CaseNodeId[],
): Result<readonly EventEnvelope<CaseEvent['type'], CaseEvent['payload']>[], StudioError> {
  const events: EventEnvelope<CaseEvent['type'], CaseEvent['payload']>[] = [];
  let seq = startSeq;
  for (const n of state.nodes) {
    if (n.kind !== 'join') continue;
    const hit = n.dependsOn.some((dep) => removedSet.has(dep));
    if (!hit) continue;
    if (!n.draft && !allowNonDraftDetach) {
      const firstHit = n.dependsOn.find((dep) => removedSet.has(dep)) ?? n.id;
      return err(
        makeError(
          'CASE_BRANCH_REFERENCED',
          `Branch "${firstHit}" is referenced by join "${n.id}"; patch or remove join first`,
        ),
      );
    }
    const remainingDeps = n.dependsOn.filter((dep) => !removedSet.has(dep));
    if (n.draft && remainingDeps.length === 0) {
      events.push(
        makeEnv(state.id, seq++, { type: 'case.join_removed', payload: { caseNodeId: n.id } }, ctx),
      );
      for (const desc of collectDraftDescendants(state, n.id)) {
        extraCascadeOut.push(desc);
      }
    } else {
      const newEdges: CaseEdge[] = remainingDeps.map((dep) => ({
        id: ctx.newId('case_edge'),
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
            type: 'case.join_patched',
            payload: { caseNodeId: n.id, dependsOn: remainingDeps, newEdges },
          },
          ctx,
        ),
      );
    }
  }
  return ok(events);
}

function buildBranchRemoveEvents(
  state: CaseState,
  target: CaseNode,
  opts: { readonly archiveOnly?: boolean; readonly detachFromJoins?: boolean },
  ctx: DecideContext,
  startSeq: number,
): Result<readonly EventEnvelope<CaseEvent['type'], CaseEvent['payload']>[], StudioError> {
  if (target.kind === 'root') {
    return err(makeError('INVALID_STATE_TRANSITION', 'Cannot remove root node'));
  }

  if (target.draft) {
    const cascade = [...collectDraftDescendants(state, target.id)];
    const removedSet = new Set<CaseNodeId>([target.id, ...cascade]);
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
          type: 'case.branch_removed',
          payload: {
            caseNodeId: target.id,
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
  const removedSet = new Set<CaseNodeId>(archived ? [target.id] : [target.id, ...cascade]);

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
          type: 'case.branch_removed',
          payload: {
            caseNodeId: target.id,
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
        type: 'case.branch_removed',
        payload: {
          caseNodeId: target.id,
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
  state: CaseState,
  target: CaseNode,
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
): Result<readonly EventEnvelope<CaseEvent['type'], CaseEvent['payload']>[], StudioError> {
  if (target.kind === 'root') {
    return err(makeError('INVALID_STATE_TRANSITION', 'Cannot fork alternative from root node'));
  }
  const parentId = findParentNodeId(state, target.id);
  const newKind: 'work' | 'run' | 'wait' =
    opts.kind ?? (target.kind === 'wait' ? 'wait' : target.kind === 'run' ? 'run' : 'work');
  const isDraft = opts.draft ?? true;
  const cnId = ctx.newId('case_node');
  const ceId = ctx.newId('case_edge');
  const newTitle = opts.title?.trim() || `${target.title} (备选)`;
  const newGoal = opts.goal ?? target.goal;
  const nodeId = target.nodeId ?? state.defaultNodeId;
  const workspaceId = target.workspaceId ?? state.defaultWorkspaceId;
  const agentId = opts.agentId ?? target.agentId;
  const includeGate =
    opts.includeGate !== undefined
      ? opts.includeGate
      : (target.includeGate ?? state.settings.gatePolicy === 'required');

  let newNode: CaseNode;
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

  const newEdge: CaseEdge = {
    id: ceId,
    from: parentId,
    to: cnId,
    kind: newKind === 'wait' ? 'wait' : 'branch',
    draft: isDraft,
  };

  const markSuperseded = opts.cancelOriginal ?? target.status !== 'completed';
  const prunedDrafts = markSuperseded ? [...collectDraftDescendants(state, target.id)] : [];
  const prunedSet = new Set<CaseNodeId>(prunedDrafts);
  const joinEventsRes =
    prunedDrafts.length > 0
      ? buildDetachJoinEvents(state, prunedSet, true, ctx, startSeq, prunedDrafts)
      : ok([] as readonly EventEnvelope<CaseEvent['type'], CaseEvent['payload']>[]);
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
        type: 'case.branch_forked',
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

function isUpstreamNodeReady(node: CaseNode): boolean {
  if (node.kind === 'root') return true;
  if (node.status !== 'completed') return false;
  if (node.mergeStatus === 'queued' || node.mergeStatus === 'merging' || node.mergeStatus === 'conflict') {
    return false;
  }
  return true;
}

function areJoinDependenciesReady(state: CaseState, joinNode: Extract<CaseNode, { kind: 'join' }>): boolean {
  if (joinNode.dependsOn.length === 0) return false;
  return joinNode.dependsOn.every((depId) => {
    const dep = state.nodes.find((n) => n.id === depId);
    return dep !== undefined && isUpstreamNodeReady(dep);
  });
}

function isBlockedByUnfedWait(state: CaseState, nodeId: CaseNodeId): boolean {
  return state.nodes.some((n) => n.kind === 'wait' && n.status !== 'completed' && n.blocks.includes(nodeId));
}

function areUpstreamParentsReady(state: CaseState, nodeId: CaseNodeId): boolean {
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

function areLandDependenciesReady(state: CaseState, landNode: Extract<CaseNode, { kind: 'land' }>): boolean {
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
  state: CaseState,
  joinNode: Extract<CaseNode, { kind: 'join' }>,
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
  state: CaseState,
  nodeId: CaseNodeId,
  completedIds: ReadonlySet<CaseNodeId>,
): boolean {
  if (completedIds.size === 0) return false;
  if (state.edges.some((e) => e.to === nodeId && completedIds.has(e.from))) {
    return true;
  }
  return state.nodes.some((n) => n.kind === 'wait' && completedIds.has(n.id) && n.blocks.includes(nodeId));
}

function buildReadyCascadeEvents(
  stateAfter: CaseState,
  ctx: DecideContext,
  startSeq: number,
  opts?: {
    readonly initialCompletedIds?: ReadonlySet<CaseNodeId>;
    readonly excludeWorkNodeIds?: ReadonlySet<CaseNodeId>;
  },
): readonly EventEnvelope<CaseEvent['type'], CaseEvent['payload']>[] {
  const events: EventEnvelope<CaseEvent['type'], CaseEvent['payload']>[] = [];
  const completedIds = new Set<CaseNodeId>(opts?.initialCompletedIds);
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
            type: 'case.join_completed',
            payload: {
              caseNodeId: n.id,
              deliverySummary: agg.deliverySummary,
              ...(agg.artifactRefs.length > 0 ? { artifactRefs: agg.artifactRefs } : {}),
            },
          },
          ctx,
        );
        events.push(ev);
        cur = evolveCase(cur, ev);
        completedIds.add(n.id);
        progressed = true;
      } else if (
        n.kind === 'land' &&
        !n.draft &&
        n.status === 'pending' &&
        !isBlockedByUnfedWait(cur, n.id) &&
        areLandDependenciesReady(cur, n)
      ) {
        const ev = makeEnv(cur.id, seq++, { type: 'case.land_ready', payload: { caseNodeId: n.id } }, ctx);
        events.push(ev);
        cur = evolveCase(cur, ev);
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
        const ev = makeEnv(cur.id, seq++, { type: 'case.node_ready', payload: { caseNodeId: n.id } }, ctx);
        events.push(ev);
        cur = evolveCase(cur, ev);
        progressed = true;
      }
    }
    if (!progressed) break;
  }
  return events;
}

export const caseDecider: Decider<
  CaseState,
  CaseInput,
  EventEnvelope<CaseEvent['type'], CaseEvent['payload']>,
  CaseEffect
> = {
  initial: initialCaseState,

  decide(
    state,
    input,
    ctx,
  ): Result<readonly EventEnvelope<CaseEvent['type'], CaseEvent['payload']>[], StudioError> {
    if (input.source === 'command') {
      const cmd = input.command;

      if (cmd.type === 'case.create') {
        if (state.lastSeq > 0) {
          return err(makeError('INVALID_STATE_TRANSITION', `Case "${state.id}" already exists`));
        }
        const caseId = cmd.caseId ?? ctx.newId('case');
        const rootNodeId = ctx.newId('case_node');
        const workTypeId = cmd.workTypeId ?? 'code-feature';
        const settings = mergeWorkExecutionSettings(DEFAULT_WORK_EXECUTION_SETTINGS, cmd.settings, {
          ...(cmd.canvasIsolation !== undefined ? { isolation: cmd.canvasIsolation } : {}),
          ...(cmd.branchAssist !== undefined ? { branchAssist: cmd.branchAssist } : {}),
          ...(cmd.joinAssist !== undefined ? { joinAssist: cmd.joinAssist } : {}),
        });
        return ok([
          makeEnv(
            caseId,
            1,
            {
              type: 'case.created',
              payload: {
                caseId,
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

      if (cmd.type === 'case.claim_handoff' && state.lastSeq === 0) {
        const caseId = cmd.caseId ?? ctx.newId('case');
        const rootNodeId = ctx.newId('case_node');
        const handoffNodeId = ctx.newId('case_node');
        const edgeId = ctx.newId('case_edge');
        const wsId = cmd.workspaceId;
        const created = makeEnv(
          caseId,
          1,
          {
            type: 'case.created',
            payload: {
              caseId,
              scope: wsId ? { kind: 'workspace', workspaceId: wsId } : { kind: 'global' },
              brief: {
                title: cmd.title ?? 'Claimed Handoff Case',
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
          caseId,
          2,
          {
            type: 'case.handoff_claimed',
            payload: {
              runId: cmd.runId,
              ...(cmd.draftWorkId !== undefined ? { draftWorkId: cmd.draftWorkId } : {}),
              caseNodeId: handoffNodeId,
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
        return err(makeError('CASE_NOT_FOUND', 'Case not found'));
      }

      if (cmd.type === 'case.update_meta') {
        let nextTitle: string | undefined;
        if (cmd.title !== undefined) {
          const norm = normalizeTaskTitle(cmd.title);
          if (norm === null) {
            return err(makeError('INVALID_COMMAND_PAYLOAD', 'Case title cannot be empty'));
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
              type: 'case.meta_updated',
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
        return err(makeError('CASE_ALREADY_TERMINAL', `Case "${state.id}" is ${state.status}`));
      }

      switch (cmd.type) {
        case 'case.claim_handoff': {
          const caseNodeId = ctx.newId('case_node');
          const edgeId = ctx.newId('case_edge');
          return ok([
            makeEnv(
              state.id,
              state.lastSeq + 1,
              {
                type: 'case.handoff_claimed',
                payload: {
                  runId: cmd.runId,
                  ...(cmd.draftWorkId !== undefined ? { draftWorkId: cmd.draftWorkId } : {}),
                  caseNodeId,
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

        case 'case.branch_add': {
          const by = cmd.by ?? 'human';
          if (by === 'assistant' && state.branchAssist === 'off') {
            return err(makeError('FORBIDDEN', 'Assistant branchAssist is off'));
          }
          const root = state.nodes.find((n) => n.kind === 'root');
          const parentId = cmd.parentNodeId ?? root?.id;
          if (!parentId || !state.nodes.some((n) => n.id === parentId)) {
            return err(makeError('CASE_NODE_NOT_FOUND', 'Parent case node not found'));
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
            return err(makeError('FORBIDDEN', 'Workspace-scoped Case cannot branch into another workspace'));
          }

          const cnId = ctx.newId('case_node');
          const ceId = ctx.newId('case_edge');
          let node: CaseNode;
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
          const edge: CaseEdge = {
            id: ceId,
            from: parentId,
            to: cnId,
            kind: cmd.kind === 'wait' ? 'wait' : cmd.kind === 'land' ? 'land' : 'branch',
            draft: isDraft,
          };
          const addedEv = makeEnv(
            state.id,
            state.lastSeq + 1,
            { type: 'case.branch_added', payload: { node, edge, by } },
            ctx,
          );
          if (isDraft) return ok([addedEv]);
          const afterAdd = evolveCase(state, addedEv);
          const excl = new Set<CaseNodeId>(cmd.kind === 'work' ? [cnId] : []);
          const cascade = buildReadyCascadeEvents(afterAdd, ctx, addedEv.seq + 1, {
            excludeWorkNodeIds: excl,
          });
          return ok([addedEv, ...cascade]);
        }

        case 'case.branch_patch': {
          const target = state.nodes.find((n) => n.id === cmd.caseNodeId);
          if (!target) {
            return err(makeError('CASE_NODE_NOT_FOUND', `Case node "${cmd.caseNodeId}" not found`));
          }
          let newParentEdgeId: CaseEdge['id'] | undefined;
          if (cmd.parentNodeId !== undefined) {
            if (target.kind === 'root' || target.kind === 'join') {
              return err(
                makeError('INVALID_STATE_TRANSITION', `Cannot reparent node of kind "${target.kind}"`),
              );
            }
            if (cmd.parentNodeId === cmd.caseNodeId || !state.nodes.some((n) => n.id === cmd.parentNodeId)) {
              return err(
                makeError('CASE_NODE_NOT_FOUND', `Parent case node "${cmd.parentNodeId}" not found`),
              );
            }
            if (isAncestor(state, cmd.parentNodeId, cmd.caseNodeId)) {
              return err(makeError('INVALID_STATE_TRANSITION', 'Reparenting would introduce a cycle'));
            }
            newParentEdgeId = ctx.newId('case_edge');
          }
          let sanitizedBlocks: readonly CaseNodeId[] | undefined;
          if (cmd.blocks !== undefined) {
            if (target.kind !== 'wait') {
              return err(makeError('INVALID_STATE_TRANSITION', 'Only wait nodes can configure blocks'));
            }
            sanitizedBlocks = cmd.blocks.filter(
              (bId) => bId !== cmd.caseNodeId && state.nodes.some((n) => n.id === bId),
            );
          }
          const patchedEv = makeEnv(
            state.id,
            state.lastSeq + 1,
            {
              type: 'case.branch_patched',
              payload: {
                caseNodeId: cmd.caseNodeId,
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
          const afterPatch = evolveCase(state, patchedEv);
          const excludeOtherWorks = new Set<CaseNodeId>(
            afterPatch.nodes.filter((n) => n.kind === 'work' && n.id !== cmd.caseNodeId).map((n) => n.id),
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

        case 'case.branch_confirm': {
          const targets = state.nodes.filter(
            (n) =>
              n.draft &&
              n.kind !== 'root' &&
              (cmd.caseNodeIds === undefined || cmd.caseNodeIds.includes(n.id)),
          );
          if (targets.length === 0) return ok([]);
          const events: EventEnvelope<CaseEvent['type'], CaseEvent['payload']>[] = [];
          let cur = state;
          let seq = state.lastSeq + 1;
          for (const t of targets) {
            const ev = makeEnv(
              state.id,
              seq++,
              { type: 'case.branch_confirmed', payload: { caseNodeId: t.id } },
              ctx,
            );
            events.push(ev);
            cur = evolveCase(cur, ev);
          }
          const spawningAtConfirm = new Set<CaseNodeId>();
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

        case 'case.branch_remove': {
          const by = cmd.by ?? 'human';
          const target = state.nodes.find((n) => n.id === cmd.caseNodeId);
          if (!target) {
            return err(makeError('CASE_NODE_NOT_FOUND', `Case node "${cmd.caseNodeId}" not found`));
          }
          if (by === 'assistant') {
            const topologyEditAssist = state.settings.topologyEditAssist ?? 'off';
            if (topologyEditAssist !== 'auto' || !target.draft) {
              return err(
                makeError(
                  'FORBIDDEN',
                  'Assistant cannot remove case branches directly; human confirmation is required',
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

        case 'case.branch_fork_alternative': {
          const by = cmd.by ?? 'human';
          if (by === 'assistant' && (state.settings.topologyEditAssist ?? 'off') === 'off') {
            return err(makeError('FORBIDDEN', 'Assistant topologyEditAssist is off'));
          }
          const target = state.nodes.find((n) => n.id === cmd.targetNodeId);
          if (!target) {
            return err(makeError('CASE_NODE_NOT_FOUND', `Case node "${cmd.targetNodeId}" not found`));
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

        case 'case.flow_draft_resolve': {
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
                type: 'case.flow_draft_resolved',
                payload: { draftId: cmd.draftId, action: cmd.action },
              },
              ctx,
            ),
          ]);
        }

        case 'case.proposal_resolve': {
          const target = state.nodes.find((n) => n.id === cmd.caseNodeId);
          if (!target) {
            return err(makeError('CASE_NODE_NOT_FOUND', `Case node "${cmd.caseNodeId}" not found`));
          }
          const proposal = target.pendingProposal;
          if (!proposal) {
            return err(
              makeError('INVALID_STATE_TRANSITION', `Case node "${cmd.caseNodeId}" has no pending proposal`),
            );
          }
          const resolveEv = makeEnv(
            state.id,
            state.lastSeq + 1,
            {
              type: 'case.proposal_resolved',
              payload: { caseNodeId: cmd.caseNodeId, action: cmd.action },
            },
            ctx,
          );
          if (cmd.action === 'dismiss') {
            return ok([resolveEv]);
          }
          const afterResolve = evolveCase(state, resolveEv);
          const resolvedTarget = afterResolve.nodes.find((n) => n.id === cmd.caseNodeId) ?? target;
          if (proposal.kind === 'patch') {
            return ok([
              resolveEv,
              makeEnv(
                afterResolve.id,
                afterResolve.lastSeq + 1,
                {
                  type: 'case.branch_patched',
                  payload: {
                    caseNodeId: cmd.caseNodeId,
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

        case 'case.join_add': {
          const by = cmd.by ?? 'human';
          if (by === 'assistant' && state.joinAssist === 'off') {
            return err(makeError('FORBIDDEN', 'Assistant joinAssist is off'));
          }
          for (const dep of cmd.dependsOn) {
            if (!state.nodes.some((n) => n.id === dep)) {
              return err(makeError('CASE_NODE_NOT_FOUND', `Dependency "${dep}" not found`));
            }
          }
          const isDraft =
            cmd.draft !== undefined ? cmd.draft : by === 'assistant' && state.joinAssist !== 'auto';
          const jId = ctx.newId('case_node');
          const integrateNodeId = cmd.integrateNodeId ?? state.defaultNodeId;
          const integrateWorkspaceId = cmd.integrateWorkspaceId ?? state.defaultWorkspaceId;
          const node: CaseNode = {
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
          const edges: CaseEdge[] = cmd.dependsOn.map((dep) => ({
            id: ctx.newId('case_edge'),
            from: dep,
            to: jId,
            kind: 'join',
            draft: isDraft,
          }));
          const addedEv = makeEnv(
            state.id,
            state.lastSeq + 1,
            { type: 'case.join_added', payload: { node, edges, by } },
            ctx,
          );
          if (isDraft) return ok([addedEv]);
          const afterAdd = evolveCase(state, addedEv);
          return ok([addedEv, ...buildReadyCascadeEvents(afterAdd, ctx, addedEv.seq + 1)]);
        }

        case 'case.join_patch': {
          const target = state.nodes.find((n) => n.id === cmd.caseNodeId && n.kind === 'join');
          if (!target) {
            return err(makeError('CASE_NODE_NOT_FOUND', `Join node "${cmd.caseNodeId}" not found`));
          }
          const newEdges = cmd.dependsOn
            ? cmd.dependsOn.map((dep) => ({
                id: ctx.newId('case_edge'),
                from: dep,
                to: cmd.caseNodeId,
                kind: 'join' as const,
                draft: target.draft,
              }))
            : undefined;
          const patchedEv = makeEnv(
            state.id,
            state.lastSeq + 1,
            {
              type: 'case.join_patched',
              payload: {
                caseNodeId: cmd.caseNodeId,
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
          const afterPatch = evolveCase(state, patchedEv);
          return ok([patchedEv, ...buildReadyCascadeEvents(afterPatch, ctx, patchedEv.seq + 1)]);
        }

        case 'case.join_remove': {
          const by = cmd.by ?? 'human';
          if (by === 'assistant') {
            return err(
              makeError(
                'FORBIDDEN',
                'Assistant cannot remove case joins directly; human confirmation is required',
              ),
            );
          }
          const target = state.nodes.find((n) => n.id === cmd.caseNodeId && n.kind === 'join');
          if (!target) {
            return err(makeError('CASE_NODE_NOT_FOUND', `Join node "${cmd.caseNodeId}" not found`));
          }
          return ok([
            makeEnv(
              state.id,
              state.lastSeq + 1,
              { type: 'case.join_removed', payload: { caseNodeId: cmd.caseNodeId } },
              ctx,
            ),
          ]);
        }

        case 'case.wait_feed': {
          const target = state.nodes.find((n) => n.id === cmd.caseNodeId && n.kind === 'wait');
          if (target?.kind !== 'wait') {
            return err(makeError('CASE_NODE_NOT_FOUND', `Wait node "${cmd.caseNodeId}" not found`));
          }
          const events: EventEnvelope<CaseEvent['type'], CaseEvent['payload']>[] = [
            makeEnv(
              state.id,
              state.lastSeq + 1,
              {
                type: 'case.wait_fed',
                payload: {
                  caseNodeId: cmd.caseNodeId,
                  waitId: target.waitArm.waitId,
                  note: cmd.note,
                  ...(cmd.attachments ? { attachments: cmd.attachments } : {}),
                },
              },
              ctx,
            ),
          ];
          let afterFeed = evolveCase(state, events[0]!);
          let seq = events[0]!.seq + 1;
          const spawningOnConfirm = new Set<CaseNodeId>();
          for (const blockedId of target.blocks) {
            const bNode = afterFeed.nodes.find((n) => n.id === blockedId);
            if (bNode?.draft && !isBlockedByUnfedWait(afterFeed, bNode.id)) {
              const ev = makeEnv(
                afterFeed.id,
                seq++,
                { type: 'case.branch_confirmed', payload: { caseNodeId: bNode.id } },
                ctx,
              );
              events.push(ev);
              afterFeed = evolveCase(afterFeed, ev);
              if (bNode.kind === 'work' && areUpstreamParentsReady(afterFeed, bNode.id)) {
                spawningOnConfirm.add(bNode.id);
              }
            }
          }
          events.push(
            ...buildReadyCascadeEvents(afterFeed, ctx, seq, {
              initialCompletedIds: new Set([cmd.caseNodeId]),
              excludeWorkNodeIds: spawningOnConfirm,
            }),
          );
          return ok(events);
        }

        case 'case.land_preflight': {
          const target = state.nodes.find((n) => n.id === cmd.caseNodeId && n.kind === 'land');
          if (!target) {
            return err(makeError('CASE_NODE_NOT_FOUND', `Land node "${cmd.caseNodeId}" not found`));
          }
          return ok([
            makeEnv(
              state.id,
              state.lastSeq + 1,
              { type: 'case.land_preflight_requested', payload: { caseNodeId: cmd.caseNodeId } },
              ctx,
            ),
          ]);
        }

        case 'case.land_approve': {
          const target = state.nodes.find((n) => n.id === cmd.caseNodeId && n.kind === 'land');
          if (target?.kind !== 'land') {
            return err(makeError('CASE_NODE_NOT_FOUND', `Land node "${cmd.caseNodeId}" not found`));
          }
          if (target.draft) {
            return err(makeError('INVALID_STATE_TRANSITION', 'Confirm land draft before approving'));
          }
          if (target.status !== 'awaiting_approval' && target.status !== 'pending') {
            return err(
              makeError(
                'INVALID_STATE_TRANSITION',
                `Land node "${cmd.caseNodeId}" is "${target.status}", cannot approve`,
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
                type: 'case.land_approved',
                payload: {
                  caseNodeId: cmd.caseNodeId,
                  style,
                  ...(targetBranch !== undefined ? { targetBranch } : {}),
                  releaseAfter,
                },
              },
              ctx,
            ),
          ]);
        }

        case 'case.land_confirm_manual': {
          const target = state.nodes.find((n) => n.id === cmd.caseNodeId && n.kind === 'land');
          if (target?.kind !== 'land') {
            return err(makeError('CASE_NODE_NOT_FOUND', `Land node "${cmd.caseNodeId}" not found`));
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
              type: 'case.land_completed',
              payload: {
                caseNodeId: cmd.caseNodeId,
                targetBranch,
                note: cmd.note?.trim() || `已人工确认合入 ${targetBranch}`,
              },
            },
            ctx,
          );
          const next = evolveCase(state, doneEv);
          return ok([
            doneEv,
            ...buildReadyCascadeEvents(next, ctx, doneEv.seq + 1, {
              initialCompletedIds: new Set([cmd.caseNodeId]),
            }),
          ]);
        }

        case 'case.set_isolation': {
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
                type: 'case.isolation_set',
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

        case 'case.set_assist': {
          return ok([
            makeEnv(
              state.id,
              state.lastSeq + 1,
              {
                type: 'case.assist_set',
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

        case 'case.set_settings': {
          const by = cmd.by ?? 'human';
          if (by === 'assistant') {
            return err(makeError('FORBIDDEN', 'Assistant cannot modify case execution settings directly'));
          }
          const nextSettings = mergeWorkExecutionSettings(state.settings, cmd.settings);
          const events: EventEnvelope<CaseEvent['type'], CaseEvent['payload']>[] = [];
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
                  type: 'case.isolation_set',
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
                type: 'case.settings_set',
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

        case 'case.ask_next': {
          return ok([
            makeEnv(
              state.id,
              state.lastSeq + 1,
              {
                type: 'case.timeline_appended',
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
            return err(makeError('CASE_NODE_NOT_FOUND', `Anchor case node "${cmd.anchorNodeId}" not found`));
          }
          return ok([
            makeEnv(
              state.id,
              state.lastSeq + 1,
              {
                type: 'case.timeline_appended',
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

        case 'case.pause': {
          return ok([
            makeEnv(
              state.id,
              state.lastSeq + 1,
              { type: 'case.paused', payload: { ...(cmd.reason ? { reason: cmd.reason } : {}) } },
              ctx,
            ),
          ]);
        }

        case 'case.resume': {
          return ok([makeEnv(state.id, state.lastSeq + 1, { type: 'case.resumed', payload: {} }, ctx)]);
        }

        case 'case.close': {
          return ok([
            makeEnv(
              state.id,
              state.lastSeq + 1,
              {
                type: 'case.closed',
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
        const events: EventEnvelope<CaseEvent['type'], CaseEvent['payload']>[] = [
          makeEnv(
            state.id,
            state.lastSeq + 1,
            {
              type: 'case.node_synced',
              payload: {
                caseNodeId: sig.caseNodeId,
                workId: sig.workId,
                workStatus: sig.workStatus,
                ...(sig.stepProgress !== undefined ? { stepProgress: sig.stepProgress } : {}),
                ...(sig.deliverySummary !== undefined ? { deliverySummary: sig.deliverySummary } : {}),
                ...(sig.artifactRefs !== undefined ? { artifactRefs: sig.artifactRefs } : {}),
                ...(sig.mergeStatus !== undefined ? { mergeStatus: sig.mergeStatus } : {}),
              },
            },
            ctx,
          ),
        ];
        const next = evolveCase(state, events[0]!);
        const seq = events[0]!.seq + 1;
        const syncedNode = next.nodes.find((n) => n.id === sig.caseNodeId);
        const initialCompletedIds =
          syncedNode && isUpstreamNodeReady(syncedNode) ? new Set([sig.caseNodeId]) : undefined;
        return ok([
          ...events,
          ...buildReadyCascadeEvents(next, ctx, seq, {
            ...(initialCompletedIds ? { initialCompletedIds } : {}),
          }),
        ]);
      }

      case 'work.merge_status': {
        const node = state.nodes.find((n) => n.id === sig.caseNodeId);
        if (!node) return ok([]);
        const events: EventEnvelope<CaseEvent['type'], CaseEvent['payload']>[] = [
          makeEnv(
            state.id,
            state.lastSeq + 1,
            {
              type: 'case.node_synced',
              payload: {
                caseNodeId: sig.caseNodeId,
                ...(sig.workId !== undefined ? { workId: sig.workId } : {}),
                mergeStatus: sig.mergeStatus,
                ...(sig.mergedAtMs !== undefined ? { mergedAtMs: sig.mergedAtMs } : {}),
                ...(sig.mergeConflictFiles !== undefined
                  ? { mergeConflictFiles: sig.mergeConflictFiles }
                  : {}),
              },
            },
            ctx,
          ),
        ];
        if (sig.mergeStatus === 'merged') {
          events.push(
            makeEnv(
              state.id,
              state.lastSeq + 2,
              {
                type: 'case.timeline_appended',
                payload: {
                  entry: {
                    kind: 'decision',
                    at: sig.mergedAtMs ?? ctx.nowMs,
                    summary: `子分支「${node.title}」已自动合入规划分支${sig.targetBranch ? ` ${sig.targetBranch}` : ''}`,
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
          next = evolveCase(next, ev);
        }
        const seq = next.lastSeq + 1;
        const syncedNode = next.nodes.find((n) => n.id === sig.caseNodeId);
        const initialCompletedIds =
          syncedNode && isUpstreamNodeReady(syncedNode) ? new Set([sig.caseNodeId]) : undefined;
        return ok([
          ...events,
          ...buildReadyCascadeEvents(next, ctx, seq, {
            ...(initialCompletedIds ? { initialCompletedIds } : {}),
          }),
        ]);
      }

      case 'land.preflight_result': {
        const node = state.nodes.find((n) => n.id === sig.caseNodeId && n.kind === 'land');
        if (!node) return ok([]);
        return ok([
          makeEnv(
            state.id,
            state.lastSeq + 1,
            {
              type: 'case.land_preflight_updated',
              payload: { caseNodeId: sig.caseNodeId, report: sig.report },
            },
            ctx,
          ),
        ]);
      }

      case 'land.completed': {
        const node = state.nodes.find((n) => n.id === sig.caseNodeId && n.kind === 'land');
        if (!node) return ok([]);
        const ev = makeEnv(
          state.id,
          state.lastSeq + 1,
          {
            type: 'case.land_completed',
            payload: {
              caseNodeId: sig.caseNodeId,
              targetBranch: sig.targetBranch,
              ...(sig.sourceBranch !== undefined ? { sourceBranch: sig.sourceBranch } : {}),
              ...(sig.landedCommit !== undefined ? { landedCommit: sig.landedCommit } : {}),
              ...(sig.note !== undefined ? { note: sig.note } : {}),
            },
          },
          ctx,
        );
        const next = evolveCase(state, ev);
        return ok([
          ev,
          ...buildReadyCascadeEvents(next, ctx, ev.seq + 1, {
            initialCompletedIds: new Set([sig.caseNodeId]),
          }),
        ]);
      }

      case 'land.failed': {
        const node = state.nodes.find((n) => n.id === sig.caseNodeId && n.kind === 'land');
        if (!node) return ok([]);
        return ok([
          makeEnv(
            state.id,
            state.lastSeq + 1,
            {
              type: 'case.land_failed',
              payload: {
                caseNodeId: sig.caseNodeId,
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
            { type: 'case.wake_fired', payload: { waitId: sig.waitId, late: sig.late ?? false } },
            ctx,
          ),
        ]);
      }

      case 'planner.proposed': {
        const events: EventEnvelope<CaseEvent['type'], CaseEvent['payload']>[] = [];
        let cur = state;
        let seq = state.lastSeq + 1;
        const pEv = makeEnv(cur.id, seq++, { type: 'case.plan_proposed', payload: { plan: sig.plan } }, ctx);
        events.push(pEv);
        cur = evolveCase(cur, pEv);

        const root = cur.nodes.find((n) => n.kind === 'root');
        const anchorNode = sig.anchorNodeId ? cur.nodes.find((n) => n.id === sig.anchorNodeId) : undefined;
        const hasMissingAnchor = sig.anchorNodeId !== undefined && !anchorNode;
        const isAnchoredSubNode = Boolean(anchorNode && anchorNode.kind !== 'root');
        const anchorId = isAnchoredSubNode ? anchorNode!.id : undefined;
        const tempNodeMap = new Map<string, CaseNodeId>();
        const downstreamNodeIds = new Set<CaseNodeId>();

        const resolveAnchoredParent = (rawParent?: CaseNodeId): CaseNodeId | null => {
          const trimmed = rawParent?.trim();
          if (!trimmed) return anchorId ?? null;
          const resolved = (tempNodeMap.get(trimmed) ?? trimmed) as CaseNodeId;
          if (resolved === anchorId || downstreamNodeIds.has(resolved)) {
            return resolved;
          }
          return null;
        };

        for (const step of sig.plan.steps) {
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
            const cnId = ctx.newId('case_node');
            const ceId = ctx.newId('case_edge');
            let parentFrom: CaseNodeId;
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
            const node: CaseNode = {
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
            const edge: CaseEdge = {
              id: ceId,
              from: parentFrom || cnId,
              to: cnId,
              kind: 'branch',
              draft: isDraft,
            };
            const bEv = makeEnv(
              cur.id,
              seq++,
              { type: 'case.branch_added', payload: { node, edge, by: 'assistant' } },
              ctx,
            );
            events.push(bEv);
            cur = evolveCase(cur, bEv);
            downstreamNodeIds.add(cnId);
            const trimmedTemp = step.tempId?.trim();
            if (trimmedTemp && trimmedTemp !== anchorId) {
              tempNodeMap.set(trimmedTemp, cnId);
            }
          } else if (step.kind === 'propose_join') {
            if (hasMissingAnchor) continue;
            if (cur.joinAssist === 'off') continue;
            const resolvedDeps: CaseNodeId[] = [];
            const seenDeps = new Set<CaseNodeId>();
            let hasUnauthorizedDep = false;
            for (const rawDep of step.dependsOn) {
              const trimmedDep = rawDep.trim();
              if (!trimmedDep) {
                hasUnauthorizedDep = true;
                break;
              }
              const resolved = (tempNodeMap.get(trimmedDep) ?? trimmedDep) as CaseNodeId;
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
            const jId = ctx.newId('case_node');
            const isDraft = cur.joinAssist !== 'auto';
            const node: CaseNode = {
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
            const edges: CaseEdge[] = resolvedDeps.map((dep) => ({
              id: ctx.newId('case_edge'),
              from: dep,
              to: jId,
              kind: 'join',
              draft: isDraft,
            }));
            const jEv = makeEnv(
              cur.id,
              seq++,
              { type: 'case.join_added', payload: { node, edges, by: 'assistant' } },
              ctx,
            );
            events.push(jEv);
            cur = evolveCase(cur, jEv);
          } else if (step.kind === 'spawn_work') {
            if (hasMissingAnchor || isAnchoredSubNode) continue;
            if (cur.scope.kind === 'workspace' && step.workspaceId !== cur.scope.workspaceId) {
              continue;
            }
            const cnId = ctx.newId('case_node');
            const ceId = ctx.newId('case_edge');
            const isDraft = cur.branchAssist === 'propose';
            const node: CaseNode = {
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
            const edge: CaseEdge = {
              id: ceId,
              from: root?.id ?? cnId,
              to: cnId,
              kind: 'branch',
              draft: isDraft,
            };
            const bEv = makeEnv(
              cur.id,
              seq++,
              { type: 'case.branch_added', payload: { node, edge, by: 'assistant' } },
              ctx,
            );
            events.push(bEv);
            cur = evolveCase(cur, bEv);
          } else if (step.kind === 'arm_wait') {
            if (hasMissingAnchor) continue;
            let waitFrom: CaseNodeId | undefined;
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
            const cnId = ctx.newId('case_node');
            const ceId = ctx.newId('case_edge');
            const node: CaseNode = {
              id: cnId,
              kind: 'wait',
              title: step.wait.label,
              draft: false,
              status: 'waiting',
              waitArm: step.wait,
              blocks: [],
            };
            const edge: CaseEdge = {
              id: ceId,
              from: waitFrom ?? cnId,
              to: cnId,
              kind: 'wait',
              draft: false,
            };
            const wEv = makeEnv(
              cur.id,
              seq++,
              { type: 'case.branch_added', payload: { node, edge, by: 'assistant' } },
              ctx,
            );
            events.push(wEv);
            cur = evolveCase(cur, wEv);
            downstreamNodeIds.add(cnId);
          } else if (step.kind === 'propose_patch_node') {
            if (hasMissingAnchor || isAnchoredSubNode) continue;
            const topologyEditAssist = cur.settings.topologyEditAssist ?? 'off';
            if (topologyEditAssist === 'off') continue;
            const target = cur.nodes.find((n) => n.id === step.caseNodeId);
            if (!target || target.kind === 'root') continue;
            if (topologyEditAssist === 'auto' && target.draft) {
              const patchEv = makeEnv(
                cur.id,
                seq++,
                {
                  type: 'case.branch_patched',
                  payload: {
                    caseNodeId: target.id,
                    ...(step.title !== undefined ? { title: step.title } : {}),
                    ...(step.goal !== undefined ? { goal: step.goal } : {}),
                    ...(step.agentId !== undefined ? { agentId: step.agentId } : {}),
                    ...(step.includeGate !== undefined ? { includeGate: step.includeGate } : {}),
                  },
                },
                ctx,
              );
              events.push(patchEv);
              cur = evolveCase(cur, patchEv);
            } else {
              const propEv = makeEnv(
                cur.id,
                seq++,
                {
                  type: 'case.proposal_recorded',
                  payload: {
                    caseNodeId: target.id,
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
              cur = evolveCase(cur, propEv);
            }
          } else if (step.kind === 'propose_remove_node') {
            if (hasMissingAnchor || isAnchoredSubNode) continue;
            const topologyEditAssist = cur.settings.topologyEditAssist ?? 'off';
            if (topologyEditAssist === 'off') continue;
            const target = cur.nodes.find((n) => n.id === step.caseNodeId);
            if (!target || target.kind === 'root') continue;
            if (topologyEditAssist === 'auto' && target.draft) {
              const rmRes = buildBranchRemoveEvents(cur, target, { detachFromJoins: true }, ctx, seq);
              if (rmRes.ok) {
                for (const ev of rmRes.value) {
                  events.push(ev);
                  cur = evolveCase(cur, ev);
                  seq = cur.lastSeq + 1;
                }
              }
            } else {
              const propEv = makeEnv(
                cur.id,
                seq++,
                {
                  type: 'case.proposal_recorded',
                  payload: {
                    caseNodeId: target.id,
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
              cur = evolveCase(cur, propEv);
            }
          } else if (step.kind === 'propose_fork_alternative') {
            if (hasMissingAnchor || isAnchoredSubNode) continue;
            const topologyEditAssist = cur.settings.topologyEditAssist ?? 'off';
            if (topologyEditAssist === 'off') continue;
            const target = cur.nodes.find((n) => n.id === step.caseNodeId);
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
                  cur = evolveCase(cur, ev);
                  seq = cur.lastSeq + 1;
                }
              }
            } else {
              const propEv = makeEnv(
                cur.id,
                seq++,
                {
                  type: 'case.proposal_recorded',
                  payload: {
                    caseNodeId: target.id,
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
              cur = evolveCase(cur, propEv);
            }
          } else if (step.kind === 'draft_lite_flow') {
            if (hasMissingAnchor || isAnchoredSubNode) continue;
            // Enforce workspace ACL (AC-S4): workspace-scoped Case cannot propose global layer
            if (cur.scope.kind === 'workspace' && step.layer === 'global') {
              continue;
            }
            const draftId = `fd_${ctx.newId('event')}`;
            const fdEv = makeEnv(
              cur.id,
              seq++,
              {
                type: 'case.flow_draft_proposed',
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
            cur = evolveCase(cur, fdEv);
          } else if (step.kind === 'reply') {
            const tEv = makeEnv(
              cur.id,
              seq++,
              {
                type: 'case.timeline_appended',
                payload: { entry: { kind: 'note', at: ctx.nowMs, text: step.markdown, by: 'assistant' } },
              },
              ctx,
            );
            events.push(tEv);
            cur = evolveCase(cur, tEv);
          } else if (step.kind === 'request_human') {
            const tEv = makeEnv(
              cur.id,
              seq++,
              {
                type: 'case.timeline_appended',
                payload: { entry: { kind: 'note', at: ctx.nowMs, text: step.prompt, by: 'assistant' } },
              },
              ctx,
            );
            events.push(tEv);
            cur = evolveCase(cur, tEv);
          } else if (step.kind === 'suggest_land') {
            if (hasMissingAnchor || isAnchoredSubNode) continue;
            // 'suggest_land' NEVER emits lease.land — only records timeline suggestion (AC-S5)
            const targetRef = step.caseNodeId ?? step.leaseId ?? '当前分支';
            const noteText = step.reason?.trim()
              ? `建议审阅总 Diff 后手动合并分支（${targetRef}）：${step.reason.trim()}`
              : `建议审阅总 Diff 后手动合并分支（${targetRef}）`;
            const tEv = makeEnv(
              cur.id,
              seq++,
              {
                type: 'case.timeline_appended',
                payload: { entry: { kind: 'note', at: ctx.nowMs, text: noteText, by: 'assistant' } },
              },
              ctx,
            );
            events.push(tEv);
            cur = evolveCase(cur, tEv);
          }
        }
        return ok(events);
      }

      case 'host.recovered': {
        return ok([]);
      }
    }
  },

  evolve: evolveCase,

  react(stateAfter, envelope): readonly CaseEffect[] {
    const ev = { type: envelope.type, payload: envelope.payload } as CaseEvent;
    const effects: CaseEffect[] = [];

    const buildSpawnWorkEffect = (node: Extract<CaseNode, { kind: 'work' }>): CaseEffect => {
      const wsId = node.workspaceId ?? stateAfter.defaultWorkspaceId;
      const nodeId = node.nodeId ?? stateAfter.defaultNodeId;
      return {
        kind: 'spawn_work',
        caseId: stateAfter.id,
        caseNodeId: node.id,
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

    if (ev.type === 'case.branch_confirmed') {
      const node = stateAfter.nodes.find((n) => n.id === ev.payload.caseNodeId);
      if (
        node &&
        node.kind === 'work' &&
        !node.workId &&
        !isBlockedByUnfedWait(stateAfter, node.id) &&
        areUpstreamParentsReady(stateAfter, node.id)
      ) {
        effects.push(buildSpawnWorkEffect(node));
      }
    } else if (ev.type === 'case.node_ready') {
      const node = stateAfter.nodes.find((n) => n.id === ev.payload.caseNodeId);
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
    } else if (ev.type === 'case.land_ready' || ev.type === 'case.land_preflight_requested') {
      const node = stateAfter.nodes.find((n) => n.id === ev.payload.caseNodeId);
      if (node && node.kind === 'land' && !node.draft) {
        const wsId = node.workspaceId ?? stateAfter.defaultWorkspaceId;
        effects.push({
          kind: 'preflight_land',
          caseId: stateAfter.id,
          caseNodeId: node.id,
          ...(wsId !== undefined ? { workspaceId: wsId } : {}),
          ...(node.targetBranch !== undefined ? { targetBranch: node.targetBranch } : {}),
        });
      }
    } else if (ev.type === 'case.land_approved') {
      const node = stateAfter.nodes.find((n) => n.id === ev.payload.caseNodeId);
      if (node && node.kind === 'land') {
        const wsId = node.workspaceId ?? stateAfter.defaultWorkspaceId;
        effects.push({
          kind: 'execute_land',
          caseId: stateAfter.id,
          caseNodeId: node.id,
          ...(wsId !== undefined ? { workspaceId: wsId } : {}),
          ...(ev.payload.targetBranch !== undefined ? { targetBranch: ev.payload.targetBranch } : {}),
          style: ev.payload.style,
          releaseAfter: ev.payload.releaseAfter,
        });
      }
    } else if (ev.type === 'case.branch_added') {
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
          caseId: stateAfter.id,
          waitId: node.waitArm.waitId,
          atMs: node.waitArm.wakeAtMs,
        });
      }
    } else if (ev.type === 'case.branch_removed' && ev.payload.cancelledWorkId) {
      effects.push({
        kind: 'cancel_work',
        workId: ev.payload.cancelledWorkId,
        ...(ev.payload.nodeId !== undefined ? { nodeId: ev.payload.nodeId } : {}),
        reason: 'branch_removed',
      });
    } else if (ev.type === 'case.branch_forked') {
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
      ev.type === 'case.timeline_appended' &&
      ev.payload.entry.kind === 'note' &&
      ev.payload.entry.by === 'human'
    ) {
      effects.push({
        kind: 'run_planner',
        caseId: stateAfter.id,
        prompt: ev.payload.entry.text,
        ...(ev.payload.entry.anchorNodeId !== undefined
          ? { anchorNodeId: ev.payload.entry.anchorNodeId }
          : {}),
        ...(ev.payload.entry.images && ev.payload.entry.images.length > 0
          ? { images: ev.payload.entry.images }
          : {}),
      });
    } else if (ev.type === 'case.handoff_claimed') {
      if (ev.payload.draftWorkId) {
        // Adopted draft is linked; host can optionally ask planner
      }
    }

    return effects;
  },

  rehydrate(state): readonly CaseEffect[] {
    if (state.status === 'done' || state.status === 'cancelled') return [];
    const effects: CaseEffect[] = [];
    for (const w of state.waits) {
      if (w.status === 'armed' && w.wakeAtMs !== undefined) {
        effects.push({
          kind: 'schedule_wake',
          caseId: state.id,
          waitId: w.waitId,
          atMs: w.wakeAtMs,
        });
      }
    }
    return effects;
  },
};

export function checkWorkspaceScopeAllowed(state: CaseState, targetWorkspaceId: WorkspaceId): boolean {
  if (state.scope.kind === 'global') return true;
  return state.scope.workspaceId === targetWorkspaceId;
}

export function createPlaceholderWorkspaceId(id: string): WorkspaceId {
  return asWorkspaceId(id);
}
