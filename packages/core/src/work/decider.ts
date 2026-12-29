import type {
  AgentRef,
  Attachment,
  EdgeId,
  EventEnvelope,
  ExecutorSpec,
  FileVersionRef,
  FlowEdge,
  FlowIR,
  FlowNode,
  FrozenAgent,
  JsonValue,
  LeaseId,
  LockBucketId,
  LogRef,
  NodeId,
  NodeOutput,
  PendingWorkRecovery,
  PlanSource,
  RequestId,
  ResolvedInput,
  Result,
  RunId,
  RunNodeInput,
  SessionSpec,
  StageExecutionMode,
  StartCause,
  StudioError,
  TurnId,
  WaitReason,
  WorkCommand,
  WorkDefinitions,
  WorkEvent,
  WorkId,
  WorkState,
  WorkspaceId,
  WorkWorkspaceBinding,
} from '@nan-studio/protocol';
import {
  asLockBucketId,
  err,
  evolveWork,
  initialWorkState,
  makeError,
  makeStreamId,
  normalizeTaskTags,
  normalizeTaskTitle,
  ok,
  requiredFlowSources,
} from '@nan-studio/protocol';
import { computeForkScopes, computeResetCandidates } from '../flow/dominance.js';
import { evalExpr, resolveBindingValue } from '../flow/expr.js';
import type { AggregateInput, DecideContext, Decider } from '../kernel/decider.js';
import { validImages } from '../kernel/valid-images.js';
import { gateSourceIds } from './conversation.js';

export interface PreprocessedWorkCreate {
  readonly type: 'work.create';
  readonly workId?: WorkId;
  readonly title: string;
  readonly goal: string;
  readonly source: import('@nan-studio/protocol').FlowSource;
  readonly workspaceId?: WorkspaceId;
  readonly input?: Readonly<Record<string, JsonValue>>;
  readonly plan: FlowIR;
  readonly planSource: PlanSource;
  readonly definitions: WorkDefinitions;
  readonly workspaces?: Readonly<Record<WorkspaceId, WorkWorkspaceBinding>>;
  readonly dispatchKey?: string;
}

export interface PreprocessedWorkStageAppend {
  readonly type: 'work.stage_append';
  readonly workId: WorkId;
  readonly nodeId?: NodeId;
  readonly name: string;
  readonly stageId?: string;
  readonly mode?: StageExecutionMode;
  readonly agentRef?: AgentRef;
  readonly prompt?: string;
  readonly executor?: ExecutorSpec;
  readonly afterNodeId?: NodeId;
  readonly beforeNodeId?: NodeId;
  readonly session?: SessionSpec;
  readonly workspace?: WorkspaceId;
  readonly autoMount?: boolean;
  readonly locks?: readonly string[];
  readonly seenSeq?: number;
  readonly frozenAgent?: FrozenAgent;
  readonly workspaceBinding?: {
    readonly workspaceId: WorkspaceId;
    readonly binding: WorkWorkspaceBinding;
  };
}

export type WorkCommandInput =
  | Exclude<WorkCommand, { readonly type: 'work.create' | 'work.stage_append' }>
  | PreprocessedWorkCreate
  | PreprocessedWorkStageAppend
  | WorkCommand;

export type WorkSignal =
  | {
      readonly type: 'node.outcome_reported';
      readonly nodeId: NodeId;
      readonly turnId: TurnId;
      readonly runId: RunId | null;
      readonly outcome:
        | {
            readonly kind: 'completed';
            readonly output?: NodeOutput;
            readonly writes?: readonly {
              readonly name: string;
              readonly value: JsonValue | FileVersionRef;
            }[];
          }
        | { readonly kind: 'failed'; readonly error: StudioError; readonly logRef?: LogRef }
        | {
            readonly kind: 'aborted';
            readonly cause?: 'user_stop' | 'execution_abort';
            readonly logRef?: LogRef;
          };
    }
  | {
      readonly type: 'node.turn_continued';
      readonly nodeId: NodeId;
      readonly turnId: TurnId;
      readonly runId: RunId;
    }
  | {
      readonly type: 'lock.granted';
      readonly bucket: LockBucketId;
    }
  | {
      readonly type: 'workspace.bound';
      readonly workspaceId: WorkspaceId;
      readonly leaseId: LeaseId | null;
      readonly cwd: string;
    }
  | {
      readonly type: 'node.permission_state';
      readonly nodeId: NodeId;
      readonly turnId: TurnId;
      readonly requestId: RequestId;
      readonly waiting: boolean;
    }
  | {
      readonly type: 'host.recovered';
    };

export type WorkInput = AggregateInput<WorkCommandInput, WorkSignal>;

export type WorkEffect =
  | {
      readonly kind: 'run_node';
      readonly workId: WorkId;
      readonly nodeId: NodeId;
      readonly turnId: TurnId;
      readonly attempt: number;
      readonly input: RunNodeInput;
    }
  | {
      readonly kind: 'request_turn';
      readonly workId: WorkId;
      readonly nodeId: NodeId;
      readonly turnId: TurnId;
      readonly attempt: number;
      readonly target: { readonly runId: RunId; readonly mode: 'new' | 'continue' };
      readonly agentRef: string;
      readonly input: RunNodeInput;
    }
  | {
      readonly kind: 'abort_turn';
      readonly turnId: TurnId;
      readonly runId: RunId | null;
      readonly reason: 'cancelled' | 'fail_fast';
    }
  | {
      readonly kind: 'resume_run';
      readonly workId: WorkId;
      readonly nodeId: NodeId;
      readonly runId: RunId;
      readonly turnId: TurnId;
    }
  | {
      readonly kind: 'close_run';
      readonly runId: RunId;
      readonly reason: string;
    }
  | {
      readonly kind: 'lock_request';
      readonly bucket: LockBucketId;
      readonly owner: { readonly kind: 'work'; readonly workId: WorkId };
      readonly capacity: number;
    }
  | {
      readonly kind: 'lock_release';
      readonly bucket: LockBucketId;
      readonly owner: { readonly kind: 'work'; readonly workId: WorkId };
    }
  | {
      readonly kind: 'mount_lease';
      readonly owner: { readonly kind: 'work'; readonly workId: WorkId };
      readonly workspaceId: WorkspaceId;
      readonly parent?: { readonly leaseId: LeaseId; readonly forkId: NodeId; readonly branch: string };
    }
  | {
      readonly kind: 'merge_children';
      readonly workId: WorkId;
      readonly forkId: NodeId;
      readonly childLeaseIds: readonly LeaseId[];
      readonly turnId: TurnId;
    }
  | {
      readonly kind: 'turn_continuation_ready';
      readonly workId: WorkId;
      readonly nodeId: NodeId;
      readonly turnId: TurnId;
      readonly runId: RunId;
    };

function makeEnvelope<E extends WorkEvent>(
  state: WorkState,
  seq: number,
  ev: E,
  ctx: DecideContext,
): EventEnvelope<E['type'], E['payload']> {
  return {
    streamId: makeStreamId('work', state.id),
    seq,
    eventId: ctx.newId('event'),
    occurredAtMs: ctx.nowMs,
    type: ev.type,
    payload: ev.payload,
  };
}

function getLatestValidRunId(state: WorkState, nodeId: NodeId): RunId | null {
  const ns = state.nodes[nodeId];
  if (!ns) return null;
  if ((ns.status === 'running' || ns.status === 'coworking') && ns.runId) return ns.runId;
  for (let i = ns.history.length - 1; i >= 0; i--) {
    const h = ns.history[i];
    if (h?.runId) return h.runId;
  }
  return null;
}

function getLatestValidRunIdForAgent(
  state: WorkState,
  agentRef: AgentRef,
  excludeNodeId?: NodeId,
): RunId | null {
  let bestRunId: RunId | null = null;
  let bestAtMs = -1;
  let bestOrder = -1;
  let bestAttempt = -1;

  for (let idx = 0; idx < state.plan.nodes.length; idx++) {
    const n = state.plan.nodes[idx]!;
    if (n.id === excludeNodeId) continue;
    if (n.kind !== 'task' || n.executor?.kind !== 'agent' || n.executor.agentRef !== agentRef) {
      continue;
    }
    const ns = state.nodes[n.id];
    if (!ns) continue;

    if ((ns.status === 'running' || ns.status === 'coworking') && ns.runId) {
      if (
        ns.startedAtMs > bestAtMs ||
        (ns.startedAtMs === bestAtMs && (idx > bestOrder || (idx === bestOrder && ns.attempt > bestAttempt)))
      ) {
        bestRunId = ns.runId;
        bestAtMs = ns.startedAtMs;
        bestOrder = idx;
        bestAttempt = ns.attempt;
      }
    }

    for (const h of ns.history) {
      if (!h.runId) continue;
      if (
        h.endedAtMs > bestAtMs ||
        (h.endedAtMs === bestAtMs && (idx > bestOrder || (idx === bestOrder && h.attempt > bestAttempt)))
      ) {
        bestRunId = h.runId;
        bestAtMs = h.endedAtMs;
        bestOrder = idx;
        bestAttempt = h.attempt;
      }
    }
  }
  return bestRunId;
}

export function resolveSessionTarget(
  state: WorkState,
  node: FlowNode,
  cause: StartCause,
  ctx: DecideContext,
): { readonly runId: RunId | null; readonly mode: 'new' | 'continue'; readonly reason?: string } {
  if (node.executor?.kind !== 'agent') {
    return { runId: null, mode: 'new' };
  }
  const spec = node.session;
  if (cause === 'initial') {
    if (spec?.firstRun === 'continue_agent') {
      const prior = getLatestValidRunIdForAgent(state, node.executor.agentRef, node.id);
      if (prior) return { runId: prior, mode: 'continue' };
      return { runId: ctx.newId('run'), mode: 'new', reason: 'no_prior_run' };
    }
    if (spec?.firstRun && typeof spec.firstRun === 'object') {
      const prior = getLatestValidRunId(state, spec.firstRun.continueFrom);
      if (prior) return { runId: prior, mode: 'continue' };
      return { runId: ctx.newId('run'), mode: 'new', reason: 'no_prior_run' };
    }
    return { runId: ctx.newId('run'), mode: 'new' };
  }

  if (spec?.onRestart === 'new') {
    return { runId: ctx.newId('run'), mode: 'new' };
  }
  const selfPrior = getLatestValidRunId(state, node.id);
  if (selfPrior) return { runId: selfPrior, mode: 'continue' };
  if (spec?.firstRun === 'continue_agent') {
    const agentPrior = getLatestValidRunIdForAgent(state, node.executor.agentRef, node.id);
    if (agentPrior) return { runId: agentPrior, mode: 'continue' };
  }
  if (spec?.firstRun && typeof spec.firstRun === 'object') {
    const upstreamPrior = getLatestValidRunId(state, spec.firstRun.continueFrom);
    if (upstreamPrior) return { runId: upstreamPrior, mode: 'continue' };
  }
  return { runId: ctx.newId('run'), mode: 'new', reason: 'no_prior_run' };
}

function getRequiredLocksForNode(
  state: WorkState,
  node: FlowNode,
): readonly { readonly bucket: LockBucketId; readonly capacity: number }[] {
  const out: { bucket: LockBucketId; capacity: number }[] = [];
  if (node.workspace) {
    const binding = state.workspaces[node.workspace];
    // Serial lock bucket if no lease mounted and node does not opt out
    if (binding && binding.serial !== false && !binding.leaseId) {
      out.push({ bucket: asLockBucketId(`serial:${node.workspace}`), capacity: 1 });
    }
  }
  for (const l of node.locks ?? []) {
    const trimmed = l.trim();
    if (!trimmed) continue;
    const bucket = trimmed.startsWith('res:')
      ? asLockBucketId(trimmed)
      : asLockBucketId(`res:${node.workspace ?? 'global'}:${trimmed}`);
    out.push({ bucket, capacity: 1 });
  }
  const dedup = new Map<string, { bucket: LockBucketId; capacity: number }>();
  for (const item of out) {
    if (!dedup.has(item.bucket)) {
      dedup.set(item.bucket, item);
    }
  }
  return [...dedup.values()].sort((a, b) => a.bucket.localeCompare(b.bucket));
}

function collectMissingWaits(state: WorkState, node: FlowNode): WaitReason[] {
  const missingWaits: WaitReason[] = [];
  const needsLease = Boolean(node.autoMount && node.workspace && !state.workspaces[node.workspace]?.leaseId);
  if (needsLease && node.workspace) {
    missingWaits.push({ kind: 'lease', workspaceId: node.workspace });
  }
  for (const reqLock of getRequiredLocksForNode(state, node)) {
    if (needsLease && reqLock.bucket.startsWith('serial:')) continue;
    if (!state.heldLocks.includes(reqLock.bucket)) {
      missingWaits.push({ kind: 'lock', bucket: reqLock.bucket });
    }
  }
  return missingWaits;
}

function recoverWorkNode(
  state: WorkState,
  node: FlowNode,
  opts: { readonly recovery: PendingWorkRecovery; readonly seq: number; readonly ctx: DecideContext },
): EventEnvelope<WorkEvent['type'], WorkEvent['payload']> {
  const { recovery, seq, ctx } = opts;
  const attempt = state.nodes[node.id]!.attempt;
  if (recovery.kind === 'resume') {
    return makeEnvelope(
      state,
      seq,
      {
        type: 'node.resumed',
        payload: { nodeId: node.id, attempt, turnId: recovery.turnId, runId: recovery.runId },
      },
      ctx,
    );
  }
  const turnId = ctx.newId('turn');
  const session = resolveSessionTarget(state, node, 'recovered', ctx);
  return makeEnvelope(
    state,
    seq,
    {
      type: 'node.started',
      payload: {
        nodeId: node.id,
        attempt: attempt + 1,
        cause: 'recovered',
        turnId,
        runId: session.runId,
        ...(node.executor?.kind === 'agent'
          ? { session: { mode: session.mode, ...(session.reason ? { reason: session.reason } : {}) } }
          : {}),
      },
    },
    ctx,
  );
}

function isBucketNeededByActiveNode(state: WorkState, bucket: LockBucketId, excludeNodeId?: NodeId): boolean {
  for (const ns of Object.values(state.nodes)) {
    if (ns.id === excludeNodeId) continue;
    if (ns.status !== 'running' && ns.status !== 'queued') continue;
    if (ns.status === 'queued' && ns.waitingFor.some((w) => w.kind === 'lock' && w.bucket === bucket)) {
      return true;
    }
    const nDef = state.plan.nodes.find((n) => n.id === ns.id);
    if (nDef && getRequiredLocksForNode(state, nDef).some((l) => l.bucket === bucket)) {
      return true;
    }
  }
  return false;
}

function isNodeReady(state: WorkState, node: FlowNode): boolean {
  const ns = state.nodes[node.id];
  if (ns?.status !== 'pending') return false;

  // A reference only waits for an independently scheduled producer. Never start it here.
  if (
    state.plan.profile === 'canvas' &&
    requiredFlowSources(node).some((id) => {
      const source = state.nodes[id];
      return source?.status !== 'completed' || source.stale;
    })
  )
    return false;
  // Halted fork check
  const forkOwner = findEnclosingFork(state.plan, node.id);
  if (forkOwner && state.haltedForks.includes(forkOwner)) return false;

  if (node.kind === 'start') {
    return state.status !== 'draft';
  }

  const forwardIn = state.plan.edges.filter((e) => !e.back && e.to === node.id);
  if (forwardIn.length === 0) return false;

  if (node.kind === 'join') {
    return forwardIn.every((e) => {
      const pred = state.nodes[e.from];
      if (pred?.status !== 'completed') return false;
      return e.exit === undefined || pred.exit === e.exit;
    });
  }

  return forwardIn.some((e) => {
    const pred = state.nodes[e.from];
    if (pred?.status !== 'completed') return false;
    const predDef = state.plan.nodes.find((n) => n.id === e.from);
    if (predDef?.kind === 'gate') return e.exit === 'approve';
    if (predDef?.kind === 'branch') return e.exit === pred.exit;
    return true;
  });
}

function findEnclosingFork(plan: FlowIR, nodeId: NodeId): NodeId | null {
  // Walk backwards on forward edges to detect if node sits inside an active fork before its join
  const visited = new Set<NodeId>();
  const queue: NodeId[] = [nodeId];
  while (queue.length > 0) {
    const cur = queue.shift()!;
    if (visited.has(cur)) continue;
    visited.add(cur);
    for (const e of plan.edges) {
      if (e.back || e.to !== cur) continue;
      const fromNode = plan.nodes.find((n) => n.id === e.from);
      if (!fromNode) continue;
      if (fromNode.kind === 'fork') return fromNode.id;
      if (fromNode.kind !== 'join') queue.push(fromNode.id);
    }
  }
  return null;
}

function buildGateContext(
  state: WorkState,
  gateNode: FlowNode,
): {
  readonly sourceNodeIds: readonly NodeId[];
  readonly form: 'report' | 'diff' | 'both' | 'plain';
  readonly summary?: string;
  readonly rejectTargets: readonly NodeId[];
  readonly defaultRejectTarget?: NodeId;
} {
  const rejectEdges = state.plan.edges.filter((e) => e.from === gateNode.id && e.back?.kind === 'reject');
  const rejectTargets = rejectEdges.map((e) => e.to);
  // Nearest preceding task: last reject edge target in plan node order
  const orderMap = new Map(state.plan.nodes.map((n, i) => [n.id, i]));
  let defaultRejectTarget: NodeId | undefined;
  let bestIdx = -1;
  for (const tid of rejectTargets) {
    const idx = orderMap.get(tid) ?? -1;
    if (idx > bestIdx) {
      bestIdx = idx;
      defaultRejectTarget = tid;
    }
  }
  const sourceNodeIds = gateSourceIds(state, gateNode.id);
  let summary: string | undefined;
  for (const id of sourceNodeIds.slice().reverse()) {
    const ns = state.nodes[id];
    if (ns?.status === 'completed' && !ns.stale && ns.output?.summary?.trim()) {
      summary = ns.output.summary;
      break;
    }
  }
  return {
    sourceNodeIds,
    form: gateNode.gate?.form ?? 'both',
    ...(summary !== undefined ? { summary } : {}),
    rejectTargets,
    ...(defaultRejectTarget !== undefined ? { defaultRejectTarget } : {}),
  };
}

function resolveDecision(
  initial: WorkState,
  node: FlowNode,
  ctx: DecideContext,
  eventsOut: EventEnvelope<WorkEvent['type'], WorkEvent['payload']>[],
  answer?: boolean,
  feedback?: string,
  images?: readonly Attachment[],
) {
  let cur = initial;
  let seq = cur.lastSeq + 1;
  const nextAttempt = cur.nodes[node.id]!.attempt;
  const human = answer !== undefined;
  let comment = feedback?.trim();
  let requestedExit: string;
  if (human) requestedExit = String(answer);
  else if (node.decision) {
    const source = node.decision.kind === 'agent' ? cur.nodes[node.decision.source as NodeId] : undefined;
    const summary =
      source?.status === 'completed' && !source.stale ? source.output?.summary?.trim() : undefined;
    const verdict = summary?.split(/\r?\n/, 1)[0]?.trim();
    if (verdict !== '是' && verdict !== '否') {
      const wait = makeEnvelope(
        cur,
        seq,
        {
          type: 'node.awaiting',
          payload: {
            nodeId: node.id,
            attempt: nextAttempt,
            context: {
              ...buildGateContext(cur, node),
              ...(node.decision.kind === 'agent'
                ? { summary: '智能体未给出明确结论，请人工判断。' + (summary ?? '') }
                : {}),
            },
          },
        },
        ctx,
      );
      eventsOut.push(wait);
      return evolveWork(cur, wait);
    }
    requestedExit = String(verdict === '是');
    comment = summary;
  } else {
    const val = node.condition
      ? evalExpr(node.condition, {
          input: cur.input,
          nodes: cur.nodes,
          blackboardWrites: cur.blackboard.writes,
          blackboardSchema: cur.plan.blackboard,
        })
      : true;
    requestedExit = typeof val === 'string' ? val : val ? 'true' : 'false';
  }
  const repeat = cur.plan.edges.find(
    (e) =>
      e.from === node.id && e.back?.kind === 'loop' && (e.exit === undefined || e.exit === requestedExit),
  );
  const limitReached =
    repeat?.back?.maxLoops !== undefined && (cur.loopCounters[repeat.id] ?? 0) >= repeat.back.maxLoops;
  const handOff =
    limitReached &&
    cur.plan.edges.some(
      (e) =>
        e.from === node.id &&
        !e.back &&
        e.exit === 'limit' &&
        cur.plan.nodes.some((n) => n.id === e.to && n.kind === 'gate'),
    );
  const exit = handOff ? 'limit' : requestedExit;

  const cEv = makeEnvelope(
    cur,
    seq++,
    {
      type: 'node.completed',
      payload: {
        nodeId: node.id,
        attempt: nextAttempt,
        by: human ? 'human' : 'engine',
        exit,
        ...(comment ? { comment } : {}),
        ...(images?.length ? { images } : {}),
      },
    },
    ctx,
  );
  cur = evolveWork(cur, cEv);
  eventsOut.push(cEv);

  // Check if selected edge is a loop back-edge
  const loopEdge = handOff ? undefined : repeat;
  if (loopEdge?.back) {
    const prevCount = cur.loopCounters[loopEdge.id] ?? 0;
    const nextCount = prevCount + 1;
    if (loopEdge.back.maxLoops !== undefined && nextCount > loopEdge.back.maxLoops) {
      const fEv = makeEnvelope(
        cur,
        seq++,
        {
          type: 'node.failed',
          payload: {
            nodeId: node.id,
            turnId: null,
            runId: null,
            attempt: nextAttempt,
            error: makeError(
              'LOOP_LIMIT_EXCEEDED',
              `Loop edge "${loopEdge.id}" exceeded maxLoops (${loopEdge.back.maxLoops})`,
            ),
          },
        },
        ctx,
      );
      cur = evolveWork(cur, fEv);
      eventsOut.push(fEv);
    } else {
      const resetNodeIds = loopEdge.back.resetCandidates.filter(
        (rid) => cur.nodes[rid]?.status !== 'pending',
      );
      const rEv = makeEnvelope(
        cur,
        seq++,
        {
          type: 'flow.rewound',
          payload: {
            edgeId: loopEdge.id,
            kind: 'loop',
            count: nextCount,
            sourceNodeId: node.id,
            targetNodeId: loopEdge.to,
            resetNodeIds,
            ...(comment ? { reason: comment } : {}),
            by: human ? 'human' : 'engine',
          },
        },
        ctx,
      );
      cur = evolveWork(cur, rEv);
      eventsOut.push(rEv);

      const tDef = cur.plan.nodes.find((n) => n.id === loopEdge.to);
      if (tDef) {
        const tState = cur.nodes[tDef.id]!;
        const turnId = ctx.newId('turn');
        const session = resolveSessionTarget(cur, tDef, 'loop', ctx);
        const tsEv = makeEnvelope(
          cur,
          seq++,
          {
            type: 'node.started',
            payload: {
              nodeId: tDef.id,
              attempt: tState.attempt + 1,
              cause: 'loop',
              turnId,
              runId: session.runId,
              session: { mode: session.mode, ...(session.reason ? { reason: session.reason } : {}) },
            },
          },
          ctx,
        );
        cur = evolveWork(cur, tsEv);
        eventsOut.push(tsEv);
      }
    }
  }

  return cur;
}

function advanceFlow(
  initialState: WorkState,
  startSeq: number,
  ctx: DecideContext,
  eventsOut: EventEnvelope<WorkEvent['type'], WorkEvent['payload']>[],
): WorkState {
  let cur = initialState;
  let seq = startSeq;
  let progress = true;

  while (progress) {
    progress = false;
    for (const node of cur.plan.nodes) {
      if (!isNodeReady(cur, node)) continue;
      progress = true;
      const ns = cur.nodes[node.id]!;
      const nextAttempt = ns.attempt + 1;

      if (node.kind === 'start' || node.kind === 'fork') {
        const sEv = makeEnvelope(
          cur,
          seq++,
          { type: 'node.started', payload: { nodeId: node.id, attempt: nextAttempt, cause: 'initial' } },
          ctx,
        );
        cur = evolveWork(cur, sEv);
        eventsOut.push(sEv);
        const cEv = makeEnvelope(
          cur,
          seq++,
          { type: 'node.completed', payload: { nodeId: node.id, attempt: nextAttempt, by: 'engine' } },
          ctx,
        );
        cur = evolveWork(cur, cEv);
        eventsOut.push(cEv);
      } else if (node.kind === 'branch') {
        const sEv = makeEnvelope(
          cur,
          seq++,
          { type: 'node.started', payload: { nodeId: node.id, attempt: nextAttempt, cause: 'initial' } },
          ctx,
        );
        cur = evolveWork(cur, sEv);
        eventsOut.push(sEv);

        cur = resolveDecision(cur, node, ctx, eventsOut);
        seq = cur.lastSeq + 1;
      } else if (node.kind === 'join') {
        const sEv = makeEnvelope(
          cur,
          seq++,
          { type: 'node.started', payload: { nodeId: node.id, attempt: nextAttempt, cause: 'initial' } },
          ctx,
        );
        cur = evolveWork(cur, sEv);
        eventsOut.push(sEv);
        const cEv = makeEnvelope(
          cur,
          seq++,
          { type: 'node.completed', payload: { nodeId: node.id, attempt: nextAttempt, by: 'engine' } },
          ctx,
        );
        cur = evolveWork(cur, cEv);
        eventsOut.push(cEv);
      } else if (node.kind === 'gate') {
        const sEv = makeEnvelope(
          cur,
          seq++,
          { type: 'node.started', payload: { nodeId: node.id, attempt: nextAttempt, cause: 'initial' } },
          ctx,
        );
        cur = evolveWork(cur, sEv);
        eventsOut.push(sEv);
        const aEv = makeEnvelope(
          cur,
          seq++,
          {
            type: 'node.awaiting',
            payload: { nodeId: node.id, attempt: nextAttempt, context: buildGateContext(cur, node) },
          },
          ctx,
        );
        cur = evolveWork(cur, aEv);
        eventsOut.push(aEv);
      } else if (node.kind === 'task') {
        const missingWaits = collectMissingWaits(cur, node);
        if (missingWaits.length > 0) {
          const qEv = makeEnvelope(
            cur,
            seq++,
            { type: 'node.queued', payload: { nodeId: node.id, waitingFor: missingWaits } },
            ctx,
          );
          cur = evolveWork(cur, qEv);
          eventsOut.push(qEv);
        } else {
          const turnId = ctx.newId('turn');
          const session = resolveSessionTarget(cur, node, 'initial', ctx);
          const sEv = makeEnvelope(
            cur,
            seq++,
            {
              type: 'node.started',
              payload: {
                nodeId: node.id,
                attempt: nextAttempt,
                cause: 'initial',
                turnId,
                runId: session.runId,
                ...(node.executor?.kind === 'agent'
                  ? { session: { mode: session.mode, ...(session.reason ? { reason: session.reason } : {}) } }
                  : {}),
              },
            },
            ctx,
          );
          cur = evolveWork(cur, sEv);
          eventsOut.push(sEv);
        }
      } else if (node.kind === 'end') {
        const sEv = makeEnvelope(
          cur,
          seq++,
          { type: 'node.started', payload: { nodeId: node.id, attempt: nextAttempt, cause: 'initial' } },
          ctx,
        );
        cur = evolveWork(cur, sEv);
        eventsOut.push(sEv);
        const cEv = makeEnvelope(
          cur,
          seq++,
          { type: 'node.completed', payload: { nodeId: node.id, attempt: nextAttempt, by: 'engine' } },
          ctx,
        );
        cur = evolveWork(cur, cEv);
        eventsOut.push(cEv);
      }
    }
  }

  // Check if end is completed and no active (running/queued/awaiting/failed) nodes remain
  const anyEndCompleted = cur.plan.nodes.some(
    (n) => n.kind === 'end' && cur.nodes[n.id]?.status === 'completed',
  );
  const anyActive = Object.values(cur.nodes).some(
    (n) =>
      n.status === 'running' ||
      n.status === 'queued' ||
      n.status === 'awaiting' ||
      n.status === 'coworking' ||
      n.status === 'stopped' ||
      n.status === 'failed',
  );
  if (anyEndCompleted && !anyActive && cur.status !== 'completed' && cur.status !== 'cancelled') {
    const wEv = makeEnvelope(cur, seq++, { type: 'work.completed', payload: {} }, ctx);
    cur = evolveWork(cur, wEv);
    eventsOut.push(wEv);
  }

  return releaseSerialLocksIfIdle(cur, seq, ctx, eventsOut);
}

function releaseSerialLocksIfIdle(
  initialState: WorkState,
  startSeq: number,
  ctx: DecideContext,
  eventsOut: EventEnvelope<WorkEvent['type'], WorkEvent['payload']>[],
): WorkState {
  let cur = initialState;
  let seq = startSeq;
  const stillRunningOrQueued = Object.values(cur.nodes).some(
    (n) => n.status === 'running' || n.status === 'queued',
  );
  if (!stillRunningOrQueued && cur.heldLocks.length > 0) {
    for (const bucket of cur.heldLocks) {
      if (cur.status === 'completed' || bucket.startsWith('serial:')) {
        const relEv = makeEnvelope(
          cur,
          seq++,
          { type: 'lock.released', payload: { bucket, reason: 'segment_end' } },
          ctx,
        );
        cur = evolveWork(cur, relEv);
        eventsOut.push(relEv);
      }
    }
  }
  return cur;
}

function collectNodeInputs(state: WorkState, node: FlowNode): Readonly<Record<string, ResolvedInput>> {
  const inputs: Record<string, ResolvedInput> = {};
  const ctx = {
    input: state.input,
    nodes: state.nodes,
    blackboardWrites: state.blackboard.writes,
    blackboardSchema: state.plan.blackboard,
  };
  for (const [k, ref] of Object.entries(node.inputs ?? {})) {
    const cleanRef = ref.endsWith('?') ? ref.slice(0, -1) : ref;
    if (cleanRef === 'input.attachments') {
      const att = state.input['attachments'];
      if (Array.isArray(att) && att.length > 0) {
        inputs[k] = { kind: 'blob', attachments: att as unknown as readonly Attachment[] };
      } else {
        inputs[k] = { kind: 'missing' };
      }
      continue;
    }
    if (cleanRef.startsWith('nodes.')) {
      const nid = cleanRef.slice(6).split('.')[0];
      if (nid) {
        const ns = state.nodes[nid as NodeId];
        if (ns?.status === 'completed') {
          inputs[k] = {
            kind: 'output',
            nodeId: ns.id,
            ...(ns.output?.summary !== undefined ? { summary: ns.output.summary } : {}),
            ...(ns.output?.logRef !== undefined ? { logRef: ns.output.logRef } : {}),
            ...(ns.output?.artifacts !== undefined ? { artifacts: ns.output.artifacts } : {}),
          };
          continue;
        }
      }
      inputs[k] = { kind: 'missing' };
      continue;
    }
    const val = resolveBindingValue(ref, ctx);
    inputs[k] = val !== undefined ? { kind: 'value', value: val } : { kind: 'missing' };
  }
  // Control edges never contribute business data. Legacy serial templates
  // already have an explicit "previous" binding in their compiled inputs.
  const current = state.nodes[node.id];
  if (current?.status === 'running' && (current.cause === 'reject' || current.cause === 'loop')) {
    const prior = [...current.history].reverse().find((h) => h.output?.summary);
    if (prior?.output?.summary)
      inputs['上轮产出'] = { kind: 'output', nodeId: node.id, summary: prior.output.summary };
  }
  return inputs;
}

function collectNodeFeedback(state: WorkState, nodeId: NodeId): RunNodeInput['feedback'] {
  const out: RunNodeInput['feedback'][number][] = [];
  const target = state.nodes[nodeId];
  if (target?.status === 'running' && target.cause === 'loop') {
    for (const edge of state.plan.edges) {
      if (edge.back?.kind !== 'loop' || edge.to !== nodeId) continue;
      const source = state.nodes[edge.from]?.history.filter((h) => h.exit !== undefined).at(-1);
      if (!source || source.endedAtMs !== target.startedAtMs || (edge.exit && source.exit !== edge.exit))
        continue;
      const name = state.plan.nodes.find((n) => n.id === edge.from)?.name ?? edge.from;
      out.push({
        reason:
          '条件「' +
          name +
          '」触发返工，已自动打回 ' +
          state.loopCounters[edge.id] +
          ' 次' +
          (source.comment ? '。判断依据：' + source.comment : ''),
        atMs: source.endedAtMs,
        ...(source.images ? { images: source.images } : {}),
      });
    }
  }
  // Reuse the current rejection's attachments on retry, never replay an earlier round's photos.
  const feedbackAttempt =
    target?.status === 'running' && target.cause === 'retry'
      ? target.history.filter((h) => h.cause !== 'retry').at(-1)?.attempt
      : target?.attempt;
  for (const ns of Object.values(state.nodes)) {
    for (const h of ns.history) {
      if (h.result === 'rejected' && h.rejection?.targetNodeId === nodeId) {
        out.push({
          reason: h.rejection.reason,
          atMs: h.endedAtMs,
          ...(h.images && h.rejection.targetAttempt === feedbackAttempt ? { images: h.images } : {}),
        });
      }
    }
  }
  for (const edge of state.plan.edges) {
    if (edge.back || edge.to !== nodeId) continue;
    const source = state.nodes[edge.from];
    if (source?.status !== 'completed' || source.stale) continue;
    const kind = state.plan.nodes.find((n) => n.id === edge.from)?.kind;
    const approval = source.history.at(-1);
    const manualChoice = kind === 'branch' && edge.exit === source.exit && approval?.images?.length;
    if (!approval || (kind !== 'gate' && !manualChoice)) continue;
    if (approval.comment?.trim() || approval.images?.length)
      out.push({
        reason: '审批意见：' + (approval.comment?.trim() || '见附图'),
        atMs: approval.endedAtMs,
        ...(approval.images ? { images: approval.images } : {}),
      });
  }
  out.sort((a, b) => a.atMs - b.atMs);
  return out;
}

function collectDownstream(plan: FlowIR, startNodeId: NodeId): readonly NodeId[] {
  const out: NodeId[] = [];
  const visited = new Set<NodeId>([startNodeId]);
  const queue: NodeId[] = [];
  for (const e of plan.edges) {
    if (!e.back && e.from === startNodeId) queue.push(e.to);
  }
  while (queue.length > 0) {
    const cur = queue.shift()!;
    if (visited.has(cur)) continue;
    visited.add(cur);
    out.push(cur);
    for (const e of plan.edges) {
      if (!e.back && e.from === cur && !visited.has(e.to)) queue.push(e.to);
    }
  }
  return out;
}

function buildStageAppendPlan(
  state: WorkState,
  cmd: PreprocessedWorkStageAppend,
  ctx: DecideContext,
): Result<
  {
    readonly newNode: FlowNode;
    readonly nextPlan: FlowIR;
    readonly resetNodeIds: readonly NodeId[];
  },
  StudioError
> {
  if (cmd.seenSeq !== undefined && cmd.seenSeq !== state.lastSeq) {
    return err(
      makeError('STALE_VIEW', `Stale seenSeq ${cmd.seenSeq}, current is ${state.lastSeq}`, {
        seenSeq: state.lastSeq,
      }),
    );
  }
  const trimmedName = cmd.name.trim();
  if (!trimmedName) {
    return err(makeError('INVALID_COMMAND_PAYLOAD', 'Stage name cannot be empty'));
  }

  const executor: ExecutorSpec | undefined =
    cmd.executor ??
    (cmd.agentRef
      ? {
          kind: 'agent',
          agentRef: cmd.agentRef,
          prompt: { template: cmd.prompt?.trim() || '{{work.goal}}' },
        }
      : undefined);
  if (!executor) {
    return err(makeError('INVALID_COMMAND_PAYLOAD', 'work.stage_append requires executor or agentRef'));
  }

  const newNodeId = cmd.nodeId ?? ctx.newId('node');
  if (state.plan.nodes.some((n) => n.id === newNodeId) || state.nodes[newNodeId]) {
    return err(makeError('INVALID_COMMAND_PAYLOAD', `Node "${newNodeId}" already exists`));
  }

  const forwardEdges = state.plan.edges.filter((e) => !e.back);
  let targetIds: NodeId[] = [];
  let spliceEdgeIds: Set<EdgeId> = new Set();
  let insertedNewEdges: FlowEdge[] = [];
  let anchorInsertBeforeId: NodeId | undefined;
  let anchorInsertAfterId: NodeId | undefined;
  let prevTaskId: NodeId | undefined;

  if (cmd.afterNodeId && cmd.beforeNodeId) {
    if (cmd.afterNodeId === cmd.beforeNodeId) {
      return err(makeError('INVALID_COMMAND_PAYLOAD', 'afterNodeId and beforeNodeId cannot be identical'));
    }
    const afterDef = state.plan.nodes.find((n) => n.id === cmd.afterNodeId);
    const beforeDef = state.plan.nodes.find((n) => n.id === cmd.beforeNodeId);
    if (!afterDef) return err(makeError('NODE_NOT_FOUND', `Node "${cmd.afterNodeId}" not found`));
    if (!beforeDef) return err(makeError('NODE_NOT_FOUND', `Node "${cmd.beforeNodeId}" not found`));
    if (afterDef.kind === 'end' || beforeDef.kind === 'start') {
      return err(makeError('INVALID_COMMAND_PAYLOAD', 'Cannot append stage after end or before start'));
    }
    const matching = forwardEdges.filter((e) => e.from === cmd.afterNodeId && e.to === cmd.beforeNodeId);
    if (matching.length === 0) {
      return err(
        makeError(
          'INVALID_COMMAND_PAYLOAD',
          `No forward edge from "${cmd.afterNodeId}" to "${cmd.beforeNodeId}"`,
        ),
      );
    }
    spliceEdgeIds = new Set(matching.map((e) => e.id));
    targetIds = [cmd.beforeNodeId];
    insertedNewEdges = [{ id: ctx.newId('edge'), from: newNodeId, to: cmd.beforeNodeId }];
    anchorInsertBeforeId = cmd.beforeNodeId;
    if (afterDef.kind === 'task') prevTaskId = afterDef.id;
  } else if (cmd.afterNodeId) {
    const afterDef = state.plan.nodes.find((n) => n.id === cmd.afterNodeId);
    if (!afterDef) return err(makeError('NODE_NOT_FOUND', `Node "${cmd.afterNodeId}" not found`));
    if (afterDef.kind === 'end') {
      return err(makeError('INVALID_COMMAND_PAYLOAD', 'Cannot append stage after end node'));
    }
    const outEdges = forwardEdges.filter((e) => e.from === cmd.afterNodeId);
    if (outEdges.length === 0) {
      return err(makeError('INVALID_COMMAND_PAYLOAD', `Node "${cmd.afterNodeId}" has no outgoing edge`));
    }
    if (outEdges.length > 1) {
      return err(
        makeError(
          'INVALID_COMMAND_PAYLOAD',
          `Node "${cmd.afterNodeId}" has multiple outgoing edges; specify beforeNodeId`,
        ),
      );
    }
    const outEdge = outEdges[0]!;
    spliceEdgeIds = new Set([outEdge.id]);
    targetIds = [outEdge.to];
    insertedNewEdges = [{ id: ctx.newId('edge'), from: newNodeId, to: outEdge.to }];
    anchorInsertAfterId = afterDef.id;
    if (afterDef.kind === 'task') prevTaskId = afterDef.id;
  } else {
    let beforeId = cmd.beforeNodeId;
    if (!beforeId) {
      const ends = state.plan.nodes.filter((n) => n.kind === 'end');
      if (ends.length !== 1) {
        return err(
          makeError(
            'INVALID_COMMAND_PAYLOAD',
            'Cannot infer append target without unique end node; specify afterNodeId or beforeNodeId',
          ),
        );
      }
      beforeId = ends[0]!.id;
    }
    const beforeDef = state.plan.nodes.find((n) => n.id === beforeId);
    if (!beforeDef) return err(makeError('NODE_NOT_FOUND', `Node "${beforeId}" not found`));
    if (beforeDef.kind === 'start' || beforeDef.kind === 'join') {
      return err(makeError('INVALID_COMMAND_PAYLOAD', `Cannot append stage before "${beforeDef.kind}" node`));
    }
    const inEdges = forwardEdges.filter((e) => e.to === beforeId);
    if (inEdges.length === 0) {
      return err(makeError('INVALID_COMMAND_PAYLOAD', `Node "${beforeId}" has no incoming forward edge`));
    }
    spliceEdgeIds = new Set(inEdges.map((e) => e.id));
    targetIds = [beforeId];
    insertedNewEdges = [{ id: ctx.newId('edge'), from: newNodeId, to: beforeId }];
    anchorInsertBeforeId = beforeId;
    if (inEdges.length === 1) {
      const pred = state.plan.nodes.find((n) => n.id === inEdges[0]!.from);
      if (pred?.kind === 'task') prevTaskId = pred.id;
    }
  }

  const downstreamSet = new Set<NodeId>();
  for (const tid of targetIds) {
    downstreamSet.add(tid);
    for (const d of collectDownstream(state.plan, tid)) {
      downstreamSet.add(d);
    }
  }
  for (const nid of downstreamSet) {
    const ns = state.nodes[nid];
    if (ns && (ns.status === 'running' || ns.status === 'queued')) {
      return err(
        makeError(
          'INVALID_STATE_TRANSITION',
          `Cannot append stage upstream of active node "${nid}" (${ns.status})`,
        ),
      );
    }
  }

  const resetNodeIds: NodeId[] = [];
  for (const n of state.plan.nodes) {
    if (!downstreamSet.has(n.id)) continue;
    const ns = state.nodes[n.id];
    if (ns && ns.status !== 'pending') {
      resetNodeIds.push(n.id);
    }
  }

  const defaultWs =
    cmd.workspace ?? state.workspaceId ?? (Object.keys(state.workspaces)[0] as WorkspaceId | undefined);
  const session: SessionSpec | undefined =
    cmd.session ??
    (executor.kind === 'agent' ? { firstRun: 'continue_agent', onRestart: 'continue' } : undefined);
  const newNode: FlowNode = {
    id: newNodeId,
    kind: 'task',
    name: trimmedName,
    ...(cmd.stageId !== undefined ? { stageId: cmd.stageId } : {}),
    ...(cmd.mode !== undefined ? { mode: cmd.mode } : {}),
    executor,
    ...(prevTaskId !== undefined ? { inputs: { previous: `nodes.${prevTaskId}.output?` } } : {}),
    onInterrupt: 'fail',
    ...(session !== undefined ? { session } : {}),
    ...(defaultWs !== undefined ? { workspace: defaultWs } : {}),
    ...(cmd.autoMount !== undefined ? { autoMount: cmd.autoMount } : {}),
    ...(cmd.locks && cmd.locks.length > 0 ? { locks: cmd.locks } : {}),
  };

  const updatedNodes: FlowNode[] = [];
  let inserted = false;
  for (const n of state.plan.nodes) {
    if (!inserted && anchorInsertBeforeId && n.id === anchorInsertBeforeId) {
      updatedNodes.push(newNode);
      inserted = true;
    }
    updatedNodes.push(n);
    if (!inserted && anchorInsertAfterId && n.id === anchorInsertAfterId) {
      updatedNodes.push(newNode);
      inserted = true;
    }
  }
  if (!inserted) updatedNodes.push(newNode);

  const rewiredEdges = state.plan.edges.map((e) => (spliceEdgeIds.has(e.id) ? { ...e, to: newNodeId } : e));
  const rawEdges = [...rewiredEdges, ...insertedNewEdges];
  const startNode = updatedNodes.find((n) => n.kind === 'start');
  let finalEdges: readonly FlowEdge[] = rawEdges;
  if (startNode) {
    const { scopeKey } = computeForkScopes(startNode.id, updatedNodes, rawEdges);
    finalEdges = rawEdges.map((edge) => {
      if (!edge.back) return edge;
      const resetCandidates = computeResetCandidates(edge.to, edge.from, updatedNodes, rawEdges, scopeKey);
      return { ...edge, back: { ...edge.back, resetCandidates } };
    });
  }

  return ok({
    newNode,
    nextPlan: {
      ...state.plan,
      nodes: updatedNodes,
      edges: finalEdges,
    },
    resetNodeIds,
  });
}

export const workDecider: Decider<
  WorkState,
  WorkInput,
  EventEnvelope<WorkEvent['type'], WorkEvent['payload']>,
  WorkEffect
> = {
  initial: initialWorkState,

  decide(
    state,
    input,
    ctx,
  ): Result<readonly EventEnvelope<WorkEvent['type'], WorkEvent['payload']>[], StudioError> {
    if (input.source === 'command') {
      const cmd = input.command;
      if (cmd.type === 'work.create') {
        if (state.lastSeq > 0) {
          return err(makeError('WORK_ALREADY_EXISTS', `Work "${state.id}" already exists`));
        }
        const pre = cmd as PreprocessedWorkCreate;
        if (!pre.plan) {
          return err(makeError('INVALID_COMMAND_PAYLOAD', 'work.create requires compiled FlowIR plan'));
        }
        const wid = pre.workId ?? ctx.newId('work');
        const ev: EventEnvelope<'work.created', Extract<WorkEvent, { type: 'work.created' }>['payload']> = {
          streamId: makeStreamId('work', wid),
          seq: 1,
          eventId: ctx.newId('event'),
          occurredAtMs: ctx.nowMs,
          type: 'work.created',
          payload: {
            workId: wid,
            title: pre.title,
            goal: pre.goal,
            plan: pre.plan,
            planSource: pre.planSource ?? { kind: 'linear' },
            input: pre.input ?? {},
            definitions: pre.definitions ?? { configGeneration: 0, agents: {} },
            ...(pre.workspaces ? { workspaces: pre.workspaces } : {}),
            ...(pre.workspaceId !== undefined ? { workspaceId: pre.workspaceId } : {}),
            ...(pre.dispatchKey !== undefined ? { dispatchKey: pre.dispatchKey } : {}),
          },
        };
        return ok([ev]);
      }

      if (state.lastSeq === 0) {
        return err(makeError('WORK_NOT_FOUND', 'Work does not exist'));
      }

      if (cmd.type === 'work.update_meta') {
        let nextTitle: string | undefined;
        if (cmd.title !== undefined) {
          const norm = normalizeTaskTitle(cmd.title);
          if (norm === null) {
            return err(makeError('INVALID_COMMAND_PAYLOAD', 'Work title cannot be empty'));
          }
          nextTitle = norm;
        }
        const nextTags = cmd.tags !== undefined ? normalizeTaskTags(cmd.tags) : undefined;
        const nextPinnedAt =
          cmd.pinned === true ? (state.pinnedAtMs ?? ctx.nowMs) : cmd.pinned === false ? null : undefined;
        return ok([
          makeEnvelope(
            state,
            state.lastSeq + 1,
            {
              type: 'work.meta_updated',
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

      if (state.status === 'completed' || state.status === 'cancelled') {
        return err(makeError('WORK_ALREADY_TERMINAL', `Work "${state.id}" is already ${state.status}`));
      }

      switch (cmd.type) {
        case 'work.start': {
          if (state.status !== 'draft') {
            return err(
              makeError('INVALID_STATE_TRANSITION', `Cannot start Work in "${state.status}" status`),
            );
          }
          const events: EventEnvelope<WorkEvent['type'], WorkEvent['payload']>[] = [];
          const startedEv = makeEnvelope(
            state,
            state.lastSeq + 1,
            { type: 'work.started', payload: {} },
            ctx,
          );
          events.push(startedEv);
          const next = evolveWork(state, startedEv);
          advanceFlow(next, startedEv.seq + 1, ctx, events);
          return ok(events);
        }

        case 'node.approve': {
          if (!validImages(cmd.images))
            return err(makeError('INVALID_COMMAND_PAYLOAD', '审批图片格式、数量或大小不符合要求'));
          const ns = state.nodes[cmd.nodeId];
          if (!ns) return err(makeError('NODE_NOT_FOUND', `Node "${cmd.nodeId}" not found`));
          if (ns.attempt !== cmd.attempt) {
            return err(
              makeError('STALE_VIEW', `Stale attempt ${cmd.attempt}, current is ${ns.attempt}`, {
                attempt: ns.attempt,
                status: ns.status,
              }),
            );
          }
          if (ns.status !== 'awaiting') {
            return err(
              makeError('INVALID_STATE_TRANSITION', `Node "${cmd.nodeId}" is not awaiting approval`),
            );
          }
          const events: EventEnvelope<WorkEvent['type'], WorkEvent['payload']>[] = [];
          const node = state.plan.nodes.find((n) => n.id === cmd.nodeId);
          if (node?.kind === 'branch') {
            if (typeof cmd.decision !== 'boolean')
              return err(makeError('INVALID_COMMAND_PAYLOAD', '请选择是或否'));
            const next = resolveDecision(state, node, ctx, events, cmd.decision, cmd.comment, cmd.images);
            advanceFlow(next, next.lastSeq + 1, ctx, events);
            return ok(events);
          }
          if (cmd.decision !== undefined)
            return err(makeError('INVALID_COMMAND_PAYLOAD', '仅判断节点可以选择是或否'));
          const cEv = makeEnvelope(
            state,
            state.lastSeq + 1,
            {
              type: 'node.completed',
              payload: {
                nodeId: cmd.nodeId,
                attempt: cmd.attempt,
                by: 'human',
                exit: 'approve',
                ...(cmd.images?.length ? { images: cmd.images } : {}),
                ...(cmd.comment !== undefined ? { comment: cmd.comment } : {}),
              },
            },
            ctx,
          );
          events.push(cEv);
          const next = evolveWork(state, cEv);
          advanceFlow(next, cEv.seq + 1, ctx, events);
          return ok(events);
        }

        case 'node.reject': {
          if (!validImages(cmd.images))
            return err(makeError('INVALID_COMMAND_PAYLOAD', '审批图片格式、数量或大小不符合要求'));
          const ns = state.nodes[cmd.nodeId];
          if (!ns) return err(makeError('NODE_NOT_FOUND', `Node "${cmd.nodeId}" not found`));
          if (ns.attempt !== cmd.attempt) {
            return err(
              makeError('STALE_VIEW', `Stale attempt ${cmd.attempt}, current is ${ns.attempt}`, {
                attempt: ns.attempt,
                status: ns.status,
              }),
            );
          }
          if (ns.status !== 'awaiting') {
            return err(
              makeError('INVALID_STATE_TRANSITION', `Node "${cmd.nodeId}" is not awaiting approval`),
            );
          }
          if (!cmd.reason || cmd.reason.trim().length === 0) {
            return err(makeError('INVALID_COMMAND_PAYLOAD', 'Reject reason must be non-empty'));
          }
          const gateCtx = ns.context;
          const targetId = cmd.targetNodeId ?? gateCtx.defaultRejectTarget;
          if (!targetId || !gateCtx.rejectTargets.includes(targetId)) {
            return err(makeError('INVALID_REJECT_TARGET', `Invalid reject target "${targetId ?? 'none'}"`));
          }
          const edge = state.plan.edges.find(
            (e) => e.from === cmd.nodeId && e.to === targetId && e.back?.kind === 'reject',
          );
          if (!edge?.back) {
            return err(
              makeError('INVALID_REJECT_TARGET', `No reject edge from "${cmd.nodeId}" to "${targetId}"`),
            );
          }
          const count = (state.loopCounters[edge.id] ?? 0) + 1;
          const resetNodeIds = edge.back.resetCandidates.filter(
            (rid) => state.nodes[rid]?.status !== 'pending',
          );

          const events: EventEnvelope<WorkEvent['type'], WorkEvent['payload']>[] = [];
          const rEv = makeEnvelope(
            state,
            state.lastSeq + 1,
            {
              type: 'flow.rewound',
              payload: {
                edgeId: edge.id,
                kind: 'reject',
                count,
                sourceNodeId: cmd.nodeId,
                targetNodeId: targetId,
                resetNodeIds,
                reason: cmd.reason,
                ...(cmd.images?.length ? { images: cmd.images } : {}),
                by: 'human',
              },
            },
            ctx,
          );
          events.push(rEv);
          let cur = evolveWork(state, rEv);

          const tDef = cur.plan.nodes.find((n) => n.id === targetId);
          const tState = cur.nodes[targetId];
          if (tDef && tState) {
            const turnId = ctx.newId('turn');
            const session = resolveSessionTarget(cur, tDef, 'reject', ctx);
            const sEv = makeEnvelope(
              cur,
              rEv.seq + 1,
              {
                type: 'node.started',
                payload: {
                  nodeId: targetId,
                  attempt: tState.attempt + 1,
                  cause: 'reject',
                  turnId,
                  runId: session.runId,
                  ...(tDef.executor?.kind === 'agent'
                    ? {
                        session: {
                          mode: session.mode,
                          ...(session.reason ? { reason: session.reason } : {}),
                        },
                      }
                    : {}),
                },
              },
              ctx,
            );
            events.push(sEv);
            cur = evolveWork(cur, sEv);
          }
          return ok(events);
        }

        case 'node.retry': {
          const ns = state.nodes[cmd.nodeId];
          if (!ns) return err(makeError('NODE_NOT_FOUND', `Node "${cmd.nodeId}" not found`));
          if (ns.attempt !== cmd.attempt) {
            return err(
              makeError('STALE_VIEW', `Stale attempt ${cmd.attempt}, current is ${ns.attempt}`, {
                attempt: ns.attempt,
                status: ns.status,
              }),
            );
          }
          if (ns.status !== 'failed' && ns.status !== 'stopped') {
            return err(
              makeError('INVALID_STATE_TRANSITION', `Node "${cmd.nodeId}" is not failed or stopped`),
            );
          }
          const nDef = state.plan.nodes.find((n) => n.id === cmd.nodeId);
          if (!nDef) return err(makeError('NODE_NOT_FOUND', `Node def "${cmd.nodeId}" not found`));

          const events: EventEnvelope<WorkEvent['type'], WorkEvent['payload']>[] = [];
          let cur = state;
          let seq = state.lastSeq + 1;

          const forkOwner = findEnclosingFork(cur.plan, cmd.nodeId);
          if (forkOwner && cur.haltedForks.includes(forkOwner)) {
            const hEv = makeEnvelope(
              cur,
              seq++,
              { type: 'fork.resumed', payload: { forkId: forkOwner } },
              ctx,
            );
            events.push(hEv);
            cur = evolveWork(cur, hEv);
          }

          if (nDef.kind === 'branch') {
            const nextAttempt = ns.attempt + 1;
            const sEv = makeEnvelope(
              cur,
              seq++,
              { type: 'node.started', payload: { nodeId: cmd.nodeId, attempt: nextAttempt, cause: 'retry' } },
              ctx,
            );
            events.push(sEv);
            cur = evolveWork(cur, sEv);
            cur = resolveDecision(cur, nDef, ctx, events);
            advanceFlow(cur, cur.lastSeq + 1, ctx, events);
          } else {
            const missingWaits = collectMissingWaits(cur, nDef);
            if (missingWaits.length > 0) {
              const qEv = makeEnvelope(
                cur,
                seq++,
                { type: 'node.queued', payload: { nodeId: cmd.nodeId, waitingFor: missingWaits } },
                ctx,
              );
              events.push(qEv);
              cur = evolveWork(cur, qEv);
            } else {
              const turnId = ctx.newId('turn');
              const session = resolveSessionTarget(cur, nDef, 'retry', ctx);
              const sEv = makeEnvelope(
                cur,
                seq++,
                {
                  type: 'node.started',
                  payload: {
                    nodeId: cmd.nodeId,
                    attempt: ns.attempt + 1,
                    cause: 'retry',
                    turnId,
                    runId: session.runId,
                    ...(nDef.executor?.kind === 'agent'
                      ? {
                          session: {
                            mode: session.mode,
                            ...(session.reason ? { reason: session.reason } : {}),
                          },
                        }
                      : {}),
                  },
                },
                ctx,
              );
              events.push(sEv);
              cur = evolveWork(cur, sEv);
            }
            advanceFlow(cur, seq, ctx, events);
          }
          return ok(events);
        }

        case 'node.rerun': {
          const ns = state.nodes[cmd.nodeId];
          if (!ns) return err(makeError('NODE_NOT_FOUND', `Node "${cmd.nodeId}" not found`));
          if (ns.attempt !== cmd.attempt) {
            return err(
              makeError('STALE_VIEW', `Stale attempt ${cmd.attempt}, current is ${ns.attempt}`, {
                attempt: ns.attempt,
                status: ns.status,
              }),
            );
          }
          if (Object.values(state.nodes).some((n) => n.status === 'running')) {
            return err(makeError('INVALID_STATE_TRANSITION', 'Cannot rerun while another node is running'));
          }
          const nDef = state.plan.nodes.find((n) => n.id === cmd.nodeId);
          if (nDef?.kind !== 'task') {
            return err(makeError('INVALID_STATE_TRANSITION', 'Only task nodes can be rerun'));
          }
          const downstream = collectDownstream(state.plan, cmd.nodeId);
          const events: EventEnvelope<WorkEvent['type'], WorkEvent['payload']>[] = [];
          let cur = state;
          let seq = state.lastSeq + 1;

          if (cmd.mode === 'cascade') {
            const resetNodeIds = downstream.filter((id) => cur.nodes[id]?.status !== 'pending');
            const rEv = makeEnvelope(
              cur,
              seq++,
              {
                type: 'flow.rewound',
                payload: {
                  edgeId: null,
                  kind: 'rerun',
                  count: 1,
                  sourceNodeId: cmd.nodeId,
                  targetNodeId: cmd.nodeId,
                  resetNodeIds,
                  by: 'human',
                },
              },
              ctx,
            );
            events.push(rEv);
            cur = evolveWork(cur, rEv);
          }

          const turnId = ctx.newId('turn');
          const session = resolveSessionTarget(cur, nDef, 'rerun', ctx);
          const staleNodeIds =
            cmd.mode === 'single_step'
              ? downstream.filter((id) => cur.nodes[id]?.status === 'completed')
              : undefined;
          const sEv = makeEnvelope(
            cur,
            seq++,
            {
              type: 'node.started',
              payload: {
                nodeId: cmd.nodeId,
                attempt: ns.attempt + 1,
                cause: 'rerun',
                turnId,
                runId: session.runId,
                ...(nDef.executor?.kind === 'agent'
                  ? { session: { mode: session.mode, ...(session.reason ? { reason: session.reason } : {}) } }
                  : {}),
                ...(staleNodeIds && staleNodeIds.length > 0 ? { staleNodeIds } : {}),
              },
            },
            ctx,
          );
          events.push(sEv);
          return ok(events);
        }

        case 'node.cowork_signoff': {
          const ns = state.nodes[cmd.nodeId];
          if (!ns) return err(makeError('NODE_NOT_FOUND', `Node "${cmd.nodeId}" not found`));
          if (ns.attempt !== cmd.attempt) {
            return err(
              makeError('STALE_VIEW', `Stale attempt ${cmd.attempt}, current is ${ns.attempt}`, {
                attempt: ns.attempt,
                status: ns.status,
              }),
            );
          }
          if (ns.status !== 'coworking') {
            return err(
              makeError('INVALID_STATE_TRANSITION', `Node "${cmd.nodeId}" is not in coworking state`),
            );
          }
          if (cmd.seenSeq !== undefined && cmd.seenSeq !== state.lastSeq) {
            return err(
              makeError('STALE_VIEW', `Stale seenSeq ${cmd.seenSeq}, current is ${state.lastSeq}`, {
                seenSeq: state.lastSeq,
              }),
            );
          }
          const finalOutput: NodeOutput | undefined =
            cmd.summary !== undefined ? { ...(ns.output ?? {}), summary: cmd.summary } : ns.output;

          const events: EventEnvelope<WorkEvent['type'], WorkEvent['payload']>[] = [];
          const signoffEv = makeEnvelope(
            state,
            state.lastSeq + 1,
            {
              type: 'node.cowork_signed_off',
              payload: {
                nodeId: cmd.nodeId,
                attempt: cmd.attempt,
                lockedSeq: state.lastSeq,
                ...(cmd.comment !== undefined ? { comment: cmd.comment } : {}),
              },
            },
            ctx,
          );
          events.push(signoffEv);
          let cur = evolveWork(state, signoffEv);

          const cEv = makeEnvelope(
            cur,
            signoffEv.seq + 1,
            {
              type: 'node.completed',
              payload: {
                nodeId: cmd.nodeId,
                attempt: cmd.attempt,
                by: 'human',
                turnId: ns.turnId,
                runId: ns.runId,
                ...(finalOutput !== undefined ? { output: finalOutput } : {}),
                ...(cmd.writes !== undefined ? { writes: cmd.writes } : {}),
                ...(cmd.comment !== undefined ? { comment: cmd.comment } : {}),
              },
            },
            ctx,
          );
          events.push(cEv);
          cur = evolveWork(cur, cEv);
          advanceFlow(cur, cEv.seq + 1, ctx, events);
          return ok(events);
        }

        case 'work.stage_append': {
          const pre = cmd as PreprocessedWorkStageAppend;
          const built = buildStageAppendPlan(state, pre, ctx);
          if (!built.ok) return built;
          const events: EventEnvelope<WorkEvent['type'], WorkEvent['payload']>[] = [];
          const appEv = makeEnvelope(
            state,
            state.lastSeq + 1,
            {
              type: 'work.stage_appended',
              payload: {
                node: built.value.newNode,
                plan: built.value.nextPlan,
                ...(built.value.resetNodeIds.length > 0 ? { resetNodeIds: built.value.resetNodeIds } : {}),
                ...(pre.frozenAgent ? { agent: pre.frozenAgent } : {}),
                ...(pre.workspaceBinding ? { workspaceBinding: pre.workspaceBinding } : {}),
              },
            },
            ctx,
          );
          events.push(appEv);
          const next = evolveWork(state, appEv);
          if (next.status !== 'draft') {
            advanceFlow(next, appEv.seq + 1, ctx, events);
          }
          return ok(events);
        }

        case 'blackboard.patch': {
          const hasCoworking = Object.values(state.nodes).some((n) => n.status === 'coworking');
          if (state.status !== 'awaiting_approval' && state.status !== 'failed' && !hasCoworking) {
            return err(
              makeError(
                'INVALID_STATE_TRANSITION',
                'Can only patch blackboard when Work is paused or coworking',
              ),
            );
          }
          if (cmd.seenSeq !== state.lastSeq) {
            return err(
              makeError('STALE_VIEW', `Stale seenSeq ${cmd.seenSeq}, current is ${state.lastSeq}`, {
                seenSeq: state.lastSeq,
              }),
            );
          }
          const ev = makeEnvelope(
            state,
            state.lastSeq + 1,
            {
              type: 'blackboard.patched',
              payload: {
                name: cmd.name,
                value: cmd.value,
                ...(cmd.note !== undefined ? { note: cmd.note } : {}),
              },
            },
            ctx,
          );
          return ok([ev]);
        }

        case 'work.cancel': {
          const cancelledNodeIds: NodeId[] = [];
          const abortedTurnIds: TurnId[] = [];
          for (const ns of Object.values(state.nodes)) {
            if (ns.status !== 'completed' && ns.status !== 'cancelled') {
              cancelledNodeIds.push(ns.id);
              if (ns.status === 'running') {
                abortedTurnIds.push(ns.turnId);
              }
            }
          }
          const ev = makeEnvelope(
            state,
            state.lastSeq + 1,
            {
              type: 'work.cancelled',
              payload: {
                ...(cmd.reason !== undefined ? { reason: cmd.reason } : {}),
                cancelledNodeIds,
                abortedTurnIds,
              },
            },
            ctx,
          );
          return ok([ev]);
        }
      }
    }

    // Signals
    const sig = input.signal;
    if (
      state.lastSeq === 0 ||
      (sig.type !== 'host.recovered' && (state.status === 'completed' || state.status === 'cancelled'))
    ) {
      return ok([]);
    }

    switch (sig.type) {
      case 'node.outcome_reported': {
        const ns = state.nodes[sig.nodeId];
        if (!ns) return ok([]);
        if (ns.status === 'coworking') {
          if (ns.runId === null || sig.runId !== ns.runId || sig.outcome.kind !== 'completed') {
            return ok([]);
          }
          return ok([
            makeEnvelope(
              state,
              state.lastSeq + 1,
              {
                type: 'node.coworking',
                payload: {
                  nodeId: sig.nodeId,
                  attempt: ns.attempt,
                  turnId: sig.turnId,
                  runId: sig.runId,
                  ...(sig.outcome.output !== undefined ? { output: sig.outcome.output } : {}),
                  ...(sig.outcome.writes !== undefined ? { writes: sig.outcome.writes } : {}),
                },
              },
              ctx,
            ),
          ]);
        }
        const matchesRunning = ns.status === 'running' && ns.turnId === sig.turnId;
        const matchesQueuedContinuation =
          ns.status === 'queued' &&
          ns.pendingContinuation?.turnId === sig.turnId &&
          (sig.outcome.kind === 'aborted' || sig.outcome.kind === 'failed');
        if (!matchesRunning && !matchesQueuedContinuation) {
          return ok([]);
        }
        const events: EventEnvelope<WorkEvent['type'], WorkEvent['payload']>[] = [];
        let cur = state;
        let seq = state.lastSeq + 1;

        const cancelledLockBuckets =
          ns.status === 'queued'
            ? ns.waitingFor
                .filter(
                  (w): w is Extract<WaitReason, { kind: 'lock' }> =>
                    w.kind === 'lock' && !isBucketNeededByActiveNode(cur, w.bucket, ns.id),
                )
                .map((w) => w.bucket)
            : [];

        if (sig.outcome.kind === 'aborted' && sig.outcome.cause === 'user_stop') {
          const nDef = cur.plan.nodes.find((n) => n.id === sig.nodeId);
          const mode =
            ns.status === 'queued'
              ? ns.pendingContinuation?.mode
              : nDef?.kind === 'task'
                ? (nDef.mode ?? 'auto')
                : undefined;
          const fallbackOutput = ns.status === 'queued' ? ns.pendingContinuation?.output : undefined;
          const output = sig.outcome.logRef !== undefined ? { logRef: sig.outcome.logRef } : fallbackOutput;
          const stopEv = makeEnvelope(
            cur,
            seq++,
            {
              type: 'node.turn_stopped',
              payload: {
                nodeId: sig.nodeId,
                turnId: sig.turnId,
                runId: sig.runId,
                attempt: ns.attempt,
                ...(mode ? { mode } : {}),
                ...(output !== undefined ? { output } : {}),
                ...(cancelledLockBuckets.length > 0 ? { cancelledLockBuckets } : {}),
              },
            },
            ctx,
          );
          events.push(stopEv);
          cur = evolveWork(cur, stopEv);
          const stillBusy = Object.values(cur.nodes).some(
            (n) => n.status === 'running' || n.status === 'queued',
          );
          if (!stillBusy) {
            for (const b of cur.heldLocks) {
              const rEv = makeEnvelope(
                cur,
                seq++,
                { type: 'lock.released', payload: { bucket: b, reason: 'stopped' } },
                ctx,
              );
              events.push(rEv);
              cur = evolveWork(cur, rEv);
            }
          }
          return ok(events);
        }

        if (sig.outcome.kind === 'completed') {
          const nDef = cur.plan.nodes.find((n) => n.id === sig.nodeId);
          if (nDef?.kind === 'task' && nDef.mode === 'cowork') {
            const cwEv = makeEnvelope(
              cur,
              seq++,
              {
                type: 'node.coworking',
                payload: {
                  nodeId: sig.nodeId,
                  attempt: ns.attempt,
                  turnId: sig.turnId,
                  runId: sig.runId,
                  ...(sig.outcome.output !== undefined ? { output: sig.outcome.output } : {}),
                  ...(sig.outcome.writes !== undefined ? { writes: sig.outcome.writes } : {}),
                },
              },
              ctx,
            );
            events.push(cwEv);
            cur = evolveWork(cur, cwEv);
            releaseSerialLocksIfIdle(cur, seq, ctx, events);
          } else {
            const cEv = makeEnvelope(
              cur,
              seq++,
              {
                type: 'node.completed',
                payload: {
                  nodeId: sig.nodeId,
                  attempt: ns.attempt,
                  by: 'runner',
                  turnId: sig.turnId,
                  runId: sig.runId,
                  ...(sig.outcome.output !== undefined ? { output: sig.outcome.output } : {}),
                  ...(sig.outcome.writes !== undefined ? { writes: sig.outcome.writes } : {}),
                },
              },
              ctx,
            );
            events.push(cEv);
            cur = evolveWork(cur, cEv);
            advanceFlow(cur, seq, ctx, events);
          }
        } else {
          const error =
            sig.outcome.kind === 'aborted'
              ? makeError('NODE_ABORTED', 'Node execution aborted')
              : sig.outcome.error;
          const fEv = makeEnvelope(
            cur,
            seq++,
            {
              type: 'node.failed',
              payload: {
                nodeId: sig.nodeId,
                turnId: sig.turnId,
                runId: sig.runId,
                attempt: ns.attempt,
                error,
                ...(sig.outcome.kind === 'failed' && sig.outcome.logRef !== undefined
                  ? { logRef: sig.outcome.logRef }
                  : {}),
                ...(cancelledLockBuckets.length > 0 ? { cancelledLockBuckets } : {}),
              },
            },
            ctx,
          );
          events.push(fEv);
          cur = evolveWork(cur, fEv);

          // failFast fork handling
          const forkOwner = findEnclosingFork(cur.plan, sig.nodeId);
          if (forkOwner) {
            const forkDef = cur.plan.nodes.find((n) => n.id === forkOwner);
            if (forkDef?.failFast && !cur.haltedForks.includes(forkOwner)) {
              const hEv = makeEnvelope(
                cur,
                seq++,
                { type: 'fork.halted', payload: { forkId: forkOwner } },
                ctx,
              );
              events.push(hEv);
              cur = evolveWork(cur, hEv);
              for (const other of Object.values(cur.nodes)) {
                if (
                  other.id !== sig.nodeId &&
                  other.status === 'running' &&
                  findEnclosingFork(cur.plan, other.id) === forkOwner
                ) {
                  const aEv = makeEnvelope(
                    cur,
                    seq++,
                    {
                      type: 'node.aborted',
                      payload: { nodeId: other.id, attempt: other.attempt, reason: 'fail_fast' },
                    },
                    ctx,
                  );
                  events.push(aEv);
                  cur = evolveWork(cur, aEv);
                }
              }
            }
          }
          // Release serial locks if no running/queued remain
          const stillBusy = Object.values(cur.nodes).some(
            (n) => n.status === 'running' || n.status === 'queued',
          );
          if (!stillBusy) {
            for (const b of cur.heldLocks) {
              const rEv = makeEnvelope(
                cur,
                seq++,
                { type: 'lock.released', payload: { bucket: b, reason: 'failed' } },
                ctx,
              );
              events.push(rEv);
              cur = evolveWork(cur, rEv);
            }
          }
        }
        return ok(events);
      }

      case 'node.turn_continued': {
        const ns = state.nodes[sig.nodeId];
        if (ns?.status !== 'stopped' || ns.runId !== sig.runId) {
          return ok([]);
        }
        const nDef = state.plan.nodes.find((n) => n.id === sig.nodeId);
        if (!nDef) {
          return ok([]);
        }
        const missingWaits = collectMissingWaits(state, nDef);
        if (missingWaits.length > 0) {
          return ok([
            makeEnvelope(
              state,
              state.lastSeq + 1,
              {
                type: 'node.queued',
                payload: {
                  nodeId: sig.nodeId,
                  waitingFor: missingWaits,
                  pendingContinuation: {
                    turnId: sig.turnId,
                    runId: sig.runId,
                  },
                },
              },
              ctx,
            ),
          ]);
        }
        return ok([
          makeEnvelope(
            state,
            state.lastSeq + 1,
            {
              type: 'node.turn_continued',
              payload: {
                nodeId: sig.nodeId,
                turnId: sig.turnId,
                runId: sig.runId,
                attempt: ns.attempt,
              },
            },
            ctx,
          ),
        ]);
      }

      case 'lock.granted': {
        if (state.status === 'failed') {
          return ok([
            makeEnvelope(
              state,
              state.lastSeq + 1,
              { type: 'lock.released', payload: { bucket: sig.bucket, reason: 'already_terminal' } },
              ctx,
            ),
          ]);
        }
        const events: EventEnvelope<WorkEvent['type'], WorkEvent['payload']>[] = [];
        let seq = state.lastSeq + 1;
        const gEv = makeEnvelope(
          state,
          seq++,
          { type: 'lock.granted', payload: { bucket: sig.bucket } },
          ctx,
        );
        events.push(gEv);
        let cur = evolveWork(state, gEv);
        // Unqueue any node whose waits are now satisfied
        let usedGrantedBucket = false;
        for (const ns of Object.values(cur.nodes)) {
          if (ns.status !== 'queued') continue;
          const nDef = cur.plan.nodes.find((n) => n.id === ns.id);
          if (!nDef) continue;
          const reqLocks = getRequiredLocksForNode(cur, nDef);
          if (reqLocks.some((l) => l.bucket === sig.bucket)) {
            usedGrantedBucket = true;
          }
          const stillMissing =
            (nDef.autoMount && nDef.workspace && !cur.workspaces[nDef.workspace]?.leaseId) ||
            reqLocks.some((l) => !cur.heldLocks.includes(l.bucket));
          if (!stillMissing) {
            if (ns.pendingRecovery) {
              const event = recoverWorkNode(cur, nDef, { recovery: ns.pendingRecovery, seq: seq++, ctx });
              events.push(event);
              cur = evolveWork(cur, event);
            } else if (ns.pendingContinuation) {
              const cEv = makeEnvelope(
                cur,
                seq++,
                {
                  type: 'node.turn_continued',
                  payload: {
                    nodeId: nDef.id,
                    turnId: ns.pendingContinuation.turnId,
                    runId: ns.pendingContinuation.runId,
                    attempt: ns.attempt,
                  },
                },
                ctx,
              );
              events.push(cEv);
              cur = evolveWork(cur, cEv);
            } else {
              const turnId = ctx.newId('turn');
              const cause: StartCause = ns.history.length > 0 ? 'retry' : 'initial';
              const session = resolveSessionTarget(cur, nDef, cause, ctx);
              const sEv = makeEnvelope(
                cur,
                seq++,
                {
                  type: 'node.started',
                  payload: {
                    nodeId: nDef.id,
                    attempt: ns.attempt + 1,
                    cause,
                    turnId,
                    runId: session.runId,
                    ...(nDef.executor?.kind === 'agent'
                      ? {
                          session: {
                            mode: session.mode,
                            ...(session.reason ? { reason: session.reason } : {}),
                          },
                        }
                      : {}),
                  },
                },
                ctx,
              );
              events.push(sEv);
              cur = evolveWork(cur, sEv);
            }
          }
        }
        if (!usedGrantedBucket && !isBucketNeededByActiveNode(cur, sig.bucket)) {
          events.push(
            makeEnvelope(
              cur,
              seq++,
              { type: 'lock.released', payload: { bucket: sig.bucket, reason: 'no_longer_needed' } },
              ctx,
            ),
          );
        }
        return ok(events);
      }

      case 'workspace.bound': {
        const events: EventEnvelope<WorkEvent['type'], WorkEvent['payload']>[] = [];
        let seq = state.lastSeq + 1;
        const bEv = makeEnvelope(
          state,
          seq++,
          {
            type: 'workspace.bound',
            payload: { workspaceId: sig.workspaceId, leaseId: sig.leaseId, cwd: sig.cwd },
          },
          ctx,
        );
        events.push(bEv);
        let cur = evolveWork(state, bEv);
        for (const ns of Object.values(cur.nodes)) {
          if (ns.status !== 'queued') continue;
          const nDef = cur.plan.nodes.find((n) => n.id === ns.id);
          if (!nDef) continue;
          const stillMissing =
            (nDef.autoMount && nDef.workspace && !cur.workspaces[nDef.workspace]?.leaseId) ||
            getRequiredLocksForNode(cur, nDef).some((l) => !cur.heldLocks.includes(l.bucket));
          if (!stillMissing) {
            if (ns.pendingRecovery) {
              const event = recoverWorkNode(cur, nDef, { recovery: ns.pendingRecovery, seq: seq++, ctx });
              events.push(event);
              cur = evolveWork(cur, event);
            } else if (ns.pendingContinuation) {
              const cEv = makeEnvelope(
                cur,
                seq++,
                {
                  type: 'node.turn_continued',
                  payload: {
                    nodeId: nDef.id,
                    turnId: ns.pendingContinuation.turnId,
                    runId: ns.pendingContinuation.runId,
                    attempt: ns.attempt,
                  },
                },
                ctx,
              );
              events.push(cEv);
              cur = evolveWork(cur, cEv);
            } else {
              const turnId = ctx.newId('turn');
              const cause: StartCause = ns.history.length > 0 ? 'retry' : 'initial';
              const session = resolveSessionTarget(cur, nDef, cause, ctx);
              const sEv = makeEnvelope(
                cur,
                seq++,
                {
                  type: 'node.started',
                  payload: {
                    nodeId: nDef.id,
                    attempt: ns.attempt + 1,
                    cause,
                    turnId,
                    runId: session.runId,
                    ...(nDef.executor?.kind === 'agent'
                      ? {
                          session: {
                            mode: session.mode,
                            ...(session.reason ? { reason: session.reason } : {}),
                          },
                        }
                      : {}),
                  },
                },
                ctx,
              );
              events.push(sEv);
              cur = evolveWork(cur, sEv);
            }
          }
        }
        return ok(events);
      }

      case 'node.permission_state': {
        const ns = state.nodes[sig.nodeId];
        if (ns?.status !== 'running' || ns.turnId !== sig.turnId) {
          return ok([]);
        }
        if (sig.waiting && !ns.awaitingPermission) {
          return ok([
            makeEnvelope(
              state,
              state.lastSeq + 1,
              {
                type: 'node.permission_paused',
                payload: { nodeId: sig.nodeId, requestId: sig.requestId },
              },
              ctx,
            ),
          ]);
        }
        if (!sig.waiting && ns.awaitingPermission) {
          return ok([
            makeEnvelope(
              state,
              state.lastSeq + 1,
              {
                type: 'node.permission_resumed',
                payload: { nodeId: sig.nodeId, requestId: sig.requestId },
              },
              ctx,
            ),
          ]);
        }
        return ok([]);
      }

      case 'host.recovered': {
        const events: EventEnvelope<WorkEvent['type'], WorkEvent['payload']>[] = [];
        let cur = state;
        let seq = state.lastSeq + 1;

        for (const b of cur.heldLocks) {
          const rEv = makeEnvelope(
            cur,
            seq++,
            { type: 'lock.released', payload: { bucket: b, reason: 'recovered' } },
            ctx,
          );
          events.push(rEv);
          cur = evolveWork(cur, rEv);
        }

        for (const ns of Object.values(cur.nodes)) {
          if (ns.status !== 'running') continue;
          const nDef = cur.plan.nodes.find((n) => n.id === ns.id);
          if (nDef?.kind !== 'task') continue;
          const policy = nDef.onInterrupt ?? 'fail';
          const recovery: PendingWorkRecovery | undefined =
            policy === 'rerun'
              ? { kind: 'rerun' }
              : policy === 'resume' && ns.runId && ns.turnId
                ? { kind: 'resume', turnId: ns.turnId, runId: ns.runId }
                : undefined;
          const waits = recovery ? collectMissingWaits(cur, nDef) : [];
          const event = recovery
            ? waits.length
              ? makeEnvelope(
                  cur,
                  seq++,
                  {
                    type: 'node.queued',
                    payload: { nodeId: ns.id, waitingFor: waits, pendingRecovery: recovery },
                  },
                  ctx,
                )
              : recoverWorkNode(cur, nDef, { recovery, seq: seq++, ctx })
            : makeEnvelope(
                cur,
                seq++,
                {
                  type: 'node.failed',
                  payload: {
                    nodeId: ns.id,
                    turnId: ns.turnId,
                    runId: ns.runId,
                    attempt: ns.attempt,
                    error: makeError('NODE_INTERRUPTED', 'Node interrupted by server restart'),
                  },
                },
                ctx,
              );
          events.push(event);
          cur = evolveWork(cur, event);
        }
        return ok(events);
      }
    }
  },

  evolve: evolveWork,

  react(stateAfter, envelope): readonly WorkEffect[] {
    const ev = { type: envelope.type, payload: envelope.payload } as WorkEvent;
    const effects: WorkEffect[] = [];

    if (ev.type === 'node.started') {
      const p = ev.payload;
      const nDef = stateAfter.plan.nodes.find((n) => n.id === p.nodeId);
      if (nDef?.kind === 'task' && p.turnId && nDef.executor) {
        const input: RunNodeInput = {
          work: { id: stateAfter.id, title: stateAfter.title, goal: stateAfter.goal },
          node: {
            id: nDef.id,
            name: nDef.name,
            attempt: p.attempt,
            cause: p.cause,
            turnId: p.turnId,
          },
          executor: nDef.executor,
          inputs: collectNodeInputs(stateAfter, nDef),
          feedback: collectNodeFeedback(stateAfter, nDef.id),
        };
        if (nDef.executor.kind === 'agent' && p.runId) {
          effects.push({
            kind: 'request_turn',
            workId: stateAfter.id,
            nodeId: nDef.id,
            turnId: p.turnId,
            attempt: p.attempt,
            target: { runId: p.runId, mode: p.session?.mode ?? 'new' },
            agentRef: nDef.executor.agentRef,
            input,
          });
        } else {
          effects.push({
            kind: 'run_node',
            workId: stateAfter.id,
            nodeId: nDef.id,
            turnId: p.turnId,
            attempt: p.attempt,
            input,
          });
        }
      }
    } else if (ev.type === 'node.queued') {
      for (const w of ev.payload.waitingFor) {
        if (w.kind === 'lock') {
          effects.push({
            kind: 'lock_request',
            bucket: w.bucket,
            owner: { kind: 'work', workId: stateAfter.id },
            capacity: 1,
          });
        } else {
          effects.push({
            kind: 'mount_lease',
            owner: { kind: 'work', workId: stateAfter.id },
            workspaceId: w.workspaceId,
          });
        }
      }
    } else if (ev.type === 'node.resumed') {
      effects.push({
        kind: 'resume_run',
        workId: stateAfter.id,
        nodeId: ev.payload.nodeId,
        runId: ev.payload.runId,
        turnId: ev.payload.turnId,
      });
    } else if (ev.type === 'node.aborted') {
      const ns = stateAfter.nodes[ev.payload.nodeId];
      const last = ns?.history[ns.history.length - 1];
      if (last?.turnId) {
        effects.push({
          kind: 'abort_turn',
          turnId: last.turnId,
          runId: last.runId,
          reason: 'fail_fast',
        });
      }
    } else if (ev.type === 'node.turn_continued') {
      effects.push({
        kind: 'turn_continuation_ready',
        workId: stateAfter.id,
        nodeId: ev.payload.nodeId,
        turnId: ev.payload.turnId,
        runId: ev.payload.runId,
      });
    } else if (ev.type === 'node.turn_stopped' || ev.type === 'node.failed') {
      for (const bucket of ev.payload.cancelledLockBuckets ?? []) {
        effects.push({
          kind: 'lock_release',
          bucket,
          owner: { kind: 'work', workId: stateAfter.id },
        });
      }
    } else if (ev.type === 'lock.released') {
      effects.push({
        kind: 'lock_release',
        bucket: ev.payload.bucket,
        owner: { kind: 'work', workId: stateAfter.id },
      });
    } else if (ev.type === 'work.completed' || ev.type === 'work.cancelled') {
      if (ev.type === 'work.cancelled') {
        for (const tid of ev.payload.abortedTurnIds) {
          const ns = Object.values(stateAfter.nodes).find((n) => n.history.some((h) => h.turnId === tid));
          const rec = ns?.history.find((h) => h.turnId === tid);
          effects.push({
            kind: 'abort_turn',
            turnId: tid,
            runId: rec?.runId ?? null,
            reason: 'cancelled',
          });
        }
      }
      const runIds = new Set<RunId>();
      for (const ns of Object.values(stateAfter.nodes)) {
        for (const h of ns.history) {
          if (h.runId) runIds.add(h.runId);
        }
      }
      for (const rid of runIds) {
        effects.push({
          kind: 'close_run',
          runId: rid,
          reason: ev.type,
        });
      }
    }

    return effects;
  },
};
