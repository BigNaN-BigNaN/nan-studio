import type { EdgeId, NodeId } from '../kernel/brand.js';
import { asWorkId } from '../kernel/brand.js';
import type { EventEnvelope } from '../kernel/envelope.js';
import { assertNever } from '../kernel/result.js';
import { initialActiveTiming, syncTimingActivity } from '../kernel/timing.js';
import type { WorkEvent } from './events.js';
import type {
  AttemptRecord,
  BlackboardWrite,
  NodeState,
  StartCause,
  WorkState,
  WorkStatus,
} from './state.js';

export const initialWorkState: WorkState = {
  id: asWorkId(''),
  title: '',
  goal: '',
  plan: { irVersion: 1, profile: 'linear', nodes: [], edges: [], blackboard: { vars: [], files: [] } },
  planSource: { kind: 'linear' },
  definitions: { configGeneration: 0, agents: {} },
  status: 'draft',
  nodes: {},
  loopCounters: {},
  haltedForks: [],
  blackboard: { writes: [] },
  input: {},
  workspaces: {},
  heldLocks: [],
  lastSeq: 0,
  createdAtMs: 0,
  updatedAtMs: 0,
  timing: initialActiveTiming(),
};

function isWorkActivelyRunning(status: WorkStatus, nodes: Readonly<Record<NodeId, NodeState>>): boolean {
  if (status !== 'running') return false;
  return Object.values(nodes).some((n) => n.status === 'running' && !n.awaitingPermission);
}

export function deriveWorkStatus(
  explicit: WorkStatus,
  nodes: Readonly<Record<NodeId, NodeState>>,
): WorkStatus {
  if (explicit === 'draft' || explicit === 'completed' || explicit === 'cancelled') {
    return explicit;
  }
  const values = Object.values(nodes);
  if (values.some((n) => n.status === 'failed')) return 'failed';
  if (values.some((n) => n.status === 'awaiting')) return 'awaiting_approval';
  if (values.some((n) => n.status === 'running' || n.status === 'queued' || n.status === 'coworking')) {
    return 'running';
  }
  return 'running';
}

function getCauseForNode(node: NodeState): StartCause {
  if (
    (node.status === 'running' ||
      node.status === 'awaiting' ||
      node.status === 'coworking' ||
      node.status === 'stopped' ||
      node.status === 'failed') &&
    node.cause !== undefined
  ) {
    return node.cause;
  }
  const last = node.history[node.history.length - 1];
  return last ? last.cause : 'initial';
}

function archiveAndResetNode(
  cur: NodeState,
  now: number,
  rejectInfo?: {
    readonly images?: AttemptRecord['images'];
    readonly targetAttempt?: number;
    readonly reason?: string;
    readonly targetNodeId: NodeId;
  },
): NodeState {
  const startedAtMs =
    cur.status === 'running' || cur.status === 'awaiting' || cur.status === 'coworking'
      ? cur.startedAtMs
      : now;
  const turnId =
    cur.status === 'running' ||
    cur.status === 'failed' ||
    cur.status === 'coworking' ||
    cur.status === 'stopped'
      ? cur.turnId
      : null;
  const runId =
    cur.status === 'running' ||
    cur.status === 'failed' ||
    cur.status === 'coworking' ||
    cur.status === 'stopped'
      ? cur.runId
      : null;
  const rec: AttemptRecord = {
    attempt: cur.attempt,
    turnId,
    runId,
    startedAtMs,
    endedAtMs: now,
    result: rejectInfo ? 'rejected' : 'reset',
    cause: getCauseForNode(cur),
    ...(rejectInfo?.images?.length ? { images: rejectInfo.images } : {}),
    ...(rejectInfo && rejectInfo.reason !== undefined
      ? {
          rejection: {
            reason: rejectInfo.reason,
            targetNodeId: rejectInfo.targetNodeId,
            ...(rejectInfo.targetAttempt !== undefined ? { targetAttempt: rejectInfo.targetAttempt } : {}),
          },
        }
      : {}),
  };
  return {
    id: cur.id,
    attempt: cur.attempt,
    history: [...cur.history, rec],
    stale: false,
    status: 'pending',
  };
}

export function evolveWork(
  state: WorkState,
  envelope: EventEnvelope<WorkEvent['type'], WorkEvent['payload']>,
): WorkState {
  const ev = { type: envelope.type, payload: envelope.payload } as WorkEvent;
  const now = envelope.occurredAtMs;

  switch (ev.type) {
    case 'work.created': {
      const p = ev.payload;
      const nodes: Record<NodeId, NodeState> = {};
      for (const n of p.plan.nodes) {
        nodes[n.id] = { id: n.id, attempt: 0, history: [], stale: false, status: 'pending' };
      }
      return {
        id: p.workId,
        title: p.title,
        goal: p.goal,
        plan: p.plan,
        planSource: p.planSource,
        definitions: p.definitions,
        status: 'draft',
        nodes,
        loopCounters: {},
        haltedForks: [],
        blackboard: { writes: [] },
        input: p.input,
        workspaces: p.workspaces ?? {},
        ...(p.workspaceId !== undefined ? { workspaceId: p.workspaceId } : {}),
        ...(p.dispatchKey !== undefined ? { dispatchKey: p.dispatchKey } : {}),
        heldLocks: [],
        lastSeq: envelope.seq,
        createdAtMs: now,
        updatedAtMs: now,
        timing: initialActiveTiming(),
      };
    }

    case 'work.started': {
      const nextStatus = deriveWorkStatus('running', state.nodes);
      return {
        ...state,
        status: nextStatus,
        lastSeq: envelope.seq,
        updatedAtMs: now,
        timing: syncTimingActivity(state.timing, isWorkActivelyRunning(nextStatus, state.nodes), now),
      };
    }

    case 'node.queued': {
      const p = ev.payload;
      const cur = state.nodes[p.nodeId];
      if (!cur) return { ...state, lastSeq: envelope.seq, updatedAtMs: now };
      const pendingContinuation = p.pendingContinuation
        ? {
            ...(cur.status === 'queued' ? cur.pendingContinuation : {}),
            turnId: p.pendingContinuation.turnId,
            runId: p.pendingContinuation.runId,
            ...(cur.status === 'stopped'
              ? {
                  ...(cur.mode !== undefined ? { mode: cur.mode } : {}),
                  ...(cur.cause !== undefined ? { cause: cur.cause } : {}),
                  ...(cur.output !== undefined ? { output: cur.output } : {}),
                }
              : {}),
          }
        : undefined;
      const nextNodes: Record<NodeId, NodeState> = {
        ...state.nodes,
        [p.nodeId]: {
          id: cur.id,
          attempt: cur.attempt,
          history: cur.history,
          stale: cur.stale,
          status: 'queued',
          since: now,
          waitingFor: p.waitingFor,
          ...(p.pendingRecovery ? { pendingRecovery: p.pendingRecovery } : {}),
          ...(p.pendingStart ? { pendingStart: p.pendingStart } : {}),
          ...(pendingContinuation !== undefined ? { pendingContinuation } : {}),
        },
      };
      const nextStatus = deriveWorkStatus('running', nextNodes);
      return {
        ...state,
        nodes: nextNodes,
        status: nextStatus,
        lastSeq: envelope.seq,
        updatedAtMs: now,
        timing: syncTimingActivity(state.timing, isWorkActivelyRunning(nextStatus, nextNodes), now),
      };
    }

    case 'node.started': {
      const p = ev.payload;
      const cur = state.nodes[p.nodeId];
      if (!cur) return { ...state, lastSeq: envelope.seq, updatedAtMs: now };
      const nextNodes: Record<NodeId, NodeState> = {
        ...state.nodes,
        [p.nodeId]: {
          id: cur.id,
          attempt: p.attempt,
          history: cur.history,
          stale: false,
          status: 'running',
          turnId: p.turnId ?? ('' as never),
          runId: p.runId ?? null,
          startedAtMs: now,
          cause: p.cause,
        },
      };
      if (p.staleNodeIds) {
        for (const sid of p.staleNodeIds) {
          const sNode = nextNodes[sid];
          if (sNode && sNode.status === 'completed') {
            nextNodes[sid] = { ...sNode, stale: true };
          }
        }
      }
      const nextStatus = deriveWorkStatus('running', nextNodes);
      return {
        ...state,
        nodes: nextNodes,
        status: nextStatus,
        lastSeq: envelope.seq,
        updatedAtMs: now,
        timing: syncTimingActivity(state.timing, isWorkActivelyRunning(nextStatus, nextNodes), now),
      };
    }

    case 'node.awaiting': {
      const p = ev.payload;
      const cur = state.nodes[p.nodeId];
      if (!cur) return { ...state, lastSeq: envelope.seq, updatedAtMs: now };
      const startedAtMs = cur.status === 'running' ? cur.startedAtMs : now;
      const nextNodes: Record<NodeId, NodeState> = {
        ...state.nodes,
        [p.nodeId]: {
          id: cur.id,
          attempt: p.attempt,
          history: cur.history,
          stale: false,
          status: 'awaiting',
          startedAtMs,
          context: p.context,
          cause: getCauseForNode(cur),
        },
      };
      const nextStatus = deriveWorkStatus('running', nextNodes);
      return {
        ...state,
        nodes: nextNodes,
        status: nextStatus,
        lastSeq: envelope.seq,
        updatedAtMs: now,
        timing: syncTimingActivity(state.timing, isWorkActivelyRunning(nextStatus, nextNodes), now),
      };
    }

    case 'node.coworking': {
      const p = ev.payload;
      const cur = state.nodes[p.nodeId];
      if (!cur) return { ...state, lastSeq: envelope.seq, updatedAtMs: now };
      const startedAtMs = cur.status === 'running' || cur.status === 'coworking' ? cur.startedAtMs : now;
      const nextOutput =
        p.output !== undefined ? p.output : cur.status === 'coworking' ? cur.output : undefined;
      const nextNodes: Record<NodeId, NodeState> = {
        ...state.nodes,
        [p.nodeId]: {
          id: cur.id,
          attempt: p.attempt,
          history: cur.history,
          stale: false,
          status: 'coworking',
          turnId: p.turnId,
          runId: p.runId,
          startedAtMs,
          cause: getCauseForNode(cur),
          ...(nextOutput !== undefined ? { output: nextOutput } : {}),
        },
      };
      let writes = state.blackboard.writes;
      if (p.writes && p.writes.length > 0) {
        const added: BlackboardWrite[] = p.writes.map((w) => ({
          seq: envelope.seq,
          name: w.name,
          value: w.value,
          by: { nodeId: p.nodeId, attempt: p.attempt },
          voided: false,
        }));
        writes = [...writes, ...added];
      }
      const nextStatus = deriveWorkStatus('running', nextNodes);
      return {
        ...state,
        nodes: nextNodes,
        blackboard: {
          writes,
          ...(state.blackboard.lockedSeq !== undefined ? { lockedSeq: state.blackboard.lockedSeq } : {}),
        },
        status: nextStatus,
        lastSeq: envelope.seq,
        updatedAtMs: now,
        timing: syncTimingActivity(state.timing, isWorkActivelyRunning(nextStatus, nextNodes), now),
      };
    }

    case 'node.cowork_signed_off': {
      return {
        ...state,
        blackboard: {
          ...state.blackboard,
          lockedSeq: ev.payload.lockedSeq,
        },
        lastSeq: envelope.seq,
        updatedAtMs: now,
      };
    }

    case 'work.stage_appended': {
      const p = ev.payload;
      const nextNodes: Record<NodeId, NodeState> = { ...state.nodes };
      for (const nid of p.resetNodeIds ?? []) {
        const cur = nextNodes[nid];
        if (!cur || cur.status === 'pending') continue;
        nextNodes[nid] = archiveAndResetNode(cur, now);
      }
      nextNodes[p.node.id] = {
        id: p.node.id,
        attempt: 0,
        history: [],
        stale: false,
        status: 'pending',
      };
      const nextStatus = deriveWorkStatus(state.status === 'draft' ? 'draft' : 'running', nextNodes);
      return {
        ...state,
        plan: p.plan,
        nodes: nextNodes,
        ...(p.agent
          ? {
              definitions: {
                ...state.definitions,
                nodeAgents: { ...state.definitions.nodeAgents, [p.node.id]: p.agent },
                ...(p.agent.resolvedModelConfig
                  ? {
                      nodeModelConfigs: {
                        ...state.definitions.nodeModelConfigs,
                        [p.node.id]: p.agent.resolvedModelConfig,
                      },
                    }
                  : {}),
                agents: Object.hasOwn(state.definitions.agents, p.agent.id)
                  ? state.definitions.agents
                  : { ...state.definitions.agents, [p.agent.id]: p.agent },
              },
            }
          : {}),
        ...(p.workspaceBinding
          ? {
              workspaces: {
                ...state.workspaces,
                [p.workspaceBinding.workspaceId]: p.workspaceBinding.binding,
              },
            }
          : {}),
        status: nextStatus,
        lastSeq: envelope.seq,
        updatedAtMs: now,
        timing: syncTimingActivity(state.timing, isWorkActivelyRunning(nextStatus, nextNodes), now),
      };
    }

    case 'node.completed': {
      const p = ev.payload;
      const cur = state.nodes[p.nodeId];
      if (!cur) return { ...state, lastSeq: envelope.seq, updatedAtMs: now };
      const startedAtMs =
        cur.status === 'running' || cur.status === 'awaiting' || cur.status === 'coworking'
          ? cur.startedAtMs
          : now;
      const turnId =
        p.turnId !== undefined
          ? p.turnId
          : cur.status === 'running' || cur.status === 'coworking'
            ? cur.turnId
            : null;
      const runId =
        p.runId !== undefined
          ? p.runId
          : cur.status === 'running' || cur.status === 'coworking'
            ? cur.runId
            : null;
      const rec: AttemptRecord = {
        attempt: p.attempt,
        turnId,
        runId,
        startedAtMs,
        endedAtMs: now,
        result: 'completed',
        cause: getCauseForNode(cur),
        ...(p.output !== undefined ? { output: p.output } : {}),
        ...(p.images?.length ? { images: p.images } : {}),
        ...(p.comment !== undefined ? { comment: p.comment } : {}),
        ...(p.exit !== undefined ? { exit: p.exit } : {}),
      };
      const nextNodes: Record<NodeId, NodeState> = {
        ...state.nodes,
        [p.nodeId]: {
          id: cur.id,
          attempt: p.attempt,
          history: [...cur.history, rec],
          stale: false,
          status: 'completed',
          ...(p.exit !== undefined ? { exit: p.exit } : {}),
          ...(p.output !== undefined ? { output: p.output } : {}),
        },
      };

      let writes = state.blackboard.writes;
      if (p.writes && p.writes.length > 0) {
        const added: BlackboardWrite[] = p.writes.map((w) => ({
          seq: envelope.seq,
          name: w.name,
          value: w.value,
          by: { nodeId: p.nodeId, attempt: p.attempt },
          voided: false,
        }));
        writes = [...writes, ...added];
      }

      const nextStatus = deriveWorkStatus('running', nextNodes);
      return {
        ...state,
        nodes: nextNodes,
        blackboard: {
          writes,
          ...(state.blackboard.lockedSeq !== undefined ? { lockedSeq: state.blackboard.lockedSeq } : {}),
        },
        status: nextStatus,
        lastSeq: envelope.seq,
        updatedAtMs: now,
        timing: syncTimingActivity(state.timing, isWorkActivelyRunning(nextStatus, nextNodes), now),
      };
    }

    case 'node.failed': {
      const p = ev.payload;
      const cur = state.nodes[p.nodeId];
      if (!cur) return { ...state, lastSeq: envelope.seq, updatedAtMs: now };
      const startedAtMs = cur.status === 'running' ? cur.startedAtMs : now;
      const rec: AttemptRecord = {
        attempt: p.attempt,
        turnId: p.turnId,
        runId: p.runId,
        startedAtMs,
        endedAtMs: now,
        result: 'failed',
        cause: getCauseForNode(cur),
        error: p.error,
        ...(p.logRef !== undefined ? { output: { logRef: p.logRef } } : {}),
      };
      const nextNodes: Record<NodeId, NodeState> = {
        ...state.nodes,
        [p.nodeId]: {
          id: cur.id,
          attempt: p.attempt,
          history: [...cur.history, rec],
          stale: false,
          status: 'failed',
          turnId: p.turnId,
          runId: p.runId,
          error: p.error,
        },
      };
      const nextStatus = deriveWorkStatus('running', nextNodes);
      return {
        ...state,
        nodes: nextNodes,
        status: nextStatus,
        lastSeq: envelope.seq,
        updatedAtMs: now,
        timing: syncTimingActivity(state.timing, isWorkActivelyRunning(nextStatus, nextNodes), now),
      };
    }

    case 'node.aborted': {
      const p = ev.payload;
      const cur = state.nodes[p.nodeId];
      if (!cur) return { ...state, lastSeq: envelope.seq, updatedAtMs: now };
      const startedAtMs = cur.status === 'running' ? cur.startedAtMs : now;
      const turnId = cur.status === 'running' ? cur.turnId : null;
      const runId = cur.status === 'running' ? cur.runId : null;
      const rec: AttemptRecord = {
        attempt: p.attempt,
        turnId,
        runId,
        startedAtMs,
        endedAtMs: now,
        result: 'aborted',
        cause: getCauseForNode(cur),
      };
      const nextNodes: Record<NodeId, NodeState> = {
        ...state.nodes,
        [p.nodeId]: {
          id: cur.id,
          attempt: cur.attempt,
          history: [...cur.history, rec],
          stale: false,
          status: 'pending',
        },
      };
      const nextStatus = deriveWorkStatus('running', nextNodes);
      return {
        ...state,
        nodes: nextNodes,
        status: nextStatus,
        lastSeq: envelope.seq,
        updatedAtMs: now,
        timing: syncTimingActivity(state.timing, isWorkActivelyRunning(nextStatus, nextNodes), now),
      };
    }

    case 'node.turn_stopped': {
      const p = ev.payload;
      const cur = state.nodes[p.nodeId];
      if (!cur) return { ...state, lastSeq: envelope.seq, updatedAtMs: now };
      const prevContinuation = cur.status === 'queued' ? cur.pendingContinuation : undefined;
      const startedAtMs =
        cur.status === 'running' ? cur.startedAtMs : cur.status === 'queued' ? cur.since : now;
      const alreadyRecorded = cur.status === 'stopped' && cur.turnId === p.turnId;
      const cause = prevContinuation?.cause ?? getCauseForNode(cur);
      const nextHistory = alreadyRecorded
        ? cur.history
        : [
            ...cur.history,
            {
              attempt: p.attempt,
              turnId: p.turnId,
              runId: p.runId,
              startedAtMs,
              endedAtMs: now,
              result: 'aborted' as const,
              cause,
              ...(p.output !== undefined ? { output: p.output } : {}),
            },
          ];
      const nextOutput =
        p.output !== undefined ? p.output : cur.status === 'stopped' ? cur.output : prevContinuation?.output;
      const nextMode =
        p.mode !== undefined ? p.mode : cur.status === 'stopped' ? cur.mode : prevContinuation?.mode;
      const nextNodes: Record<NodeId, NodeState> = {
        ...state.nodes,
        [p.nodeId]: {
          id: cur.id,
          attempt: p.attempt,
          history: nextHistory,
          stale: false,
          status: 'stopped',
          turnId: p.turnId,
          runId: p.runId,
          ...(nextMode !== undefined ? { mode: nextMode } : {}),
          cause,
          ...(nextOutput !== undefined ? { output: nextOutput } : {}),
        },
      };
      const nextStatus = deriveWorkStatus('running', nextNodes);
      return {
        ...state,
        nodes: nextNodes,
        status: nextStatus,
        lastSeq: envelope.seq,
        updatedAtMs: now,
        timing: syncTimingActivity(state.timing, isWorkActivelyRunning(nextStatus, nextNodes), now),
      };
    }

    case 'node.turn_continued': {
      const p = ev.payload;
      const cur = state.nodes[p.nodeId];
      if (!cur) return { ...state, lastSeq: envelope.seq, updatedAtMs: now };
      const nextCause =
        cur.status === 'queued' && cur.pendingContinuation?.cause
          ? cur.pendingContinuation.cause
          : getCauseForNode(cur);
      const nextNodes: Record<NodeId, NodeState> = {
        ...state.nodes,
        [p.nodeId]: {
          id: cur.id,
          attempt: p.attempt,
          history: cur.history,
          stale: false,
          status: 'running',
          turnId: p.turnId,
          runId: p.runId,
          startedAtMs: now,
          cause: nextCause,
        },
      };
      const nextStatus = deriveWorkStatus('running', nextNodes);
      return {
        ...state,
        nodes: nextNodes,
        status: nextStatus,
        lastSeq: envelope.seq,
        updatedAtMs: now,
        timing: syncTimingActivity(state.timing, isWorkActivelyRunning(nextStatus, nextNodes), now),
      };
    }

    case 'node.resumed': {
      const p = ev.payload;
      const cur = state.nodes[p.nodeId];
      if (!cur) return { ...state, lastSeq: envelope.seq, updatedAtMs: now };
      const nextNodes: Record<NodeId, NodeState> = {
        ...state.nodes,
        [p.nodeId]: {
          id: cur.id,
          attempt: p.attempt,
          history: cur.history,
          stale: false,
          status: 'running',
          turnId: p.turnId,
          runId: p.runId,
          startedAtMs: cur.status === 'running' ? cur.startedAtMs : now,
        },
      };
      const nextStatus = deriveWorkStatus('running', nextNodes);
      return {
        ...state,
        nodes: nextNodes,
        status: nextStatus,
        lastSeq: envelope.seq,
        updatedAtMs: now,
        timing: syncTimingActivity(state.timing, isWorkActivelyRunning(nextStatus, nextNodes), now),
      };
    }

    case 'node.permission_paused': {
      const p = ev.payload;
      const cur = state.nodes[p.nodeId];
      if (cur?.status !== 'running') {
        return { ...state, lastSeq: envelope.seq, updatedAtMs: now };
      }
      const nextNodes: Record<NodeId, NodeState> = {
        ...state.nodes,
        [p.nodeId]: { ...cur, awaitingPermission: true },
      };
      return {
        ...state,
        nodes: nextNodes,
        lastSeq: envelope.seq,
        updatedAtMs: now,
        timing: syncTimingActivity(state.timing, isWorkActivelyRunning(state.status, nextNodes), now),
      };
    }

    case 'node.permission_resumed': {
      const p = ev.payload;
      const cur = state.nodes[p.nodeId];
      if (cur?.status !== 'running') {
        return { ...state, lastSeq: envelope.seq, updatedAtMs: now };
      }
      const { awaitingPermission: _drop, ...rest } = cur;
      const nextNodes: Record<NodeId, NodeState> = {
        ...state.nodes,
        [p.nodeId]: rest,
      };
      return {
        ...state,
        nodes: nextNodes,
        lastSeq: envelope.seq,
        updatedAtMs: now,
        timing: syncTimingActivity(state.timing, isWorkActivelyRunning(state.status, nextNodes), now),
      };
    }

    case 'flow.rewound': {
      const p = ev.payload;
      const nextNodes: Record<NodeId, NodeState> = { ...state.nodes };
      const voidTargetSet = new Set<NodeId>([p.targetNodeId, ...p.resetNodeIds]);

      // Archive target node's current active/completed state if rerun/reject/loop resets it
      for (const nid of p.resetNodeIds) {
        const cur = nextNodes[nid];
        if (!cur || cur.status === 'pending') continue;
        const isSourceGate = nid === p.sourceNodeId && p.kind === 'reject';
        nextNodes[nid] = archiveAndResetNode(
          cur,
          now,
          isSourceGate
            ? {
                targetNodeId: p.targetNodeId,
                ...(p.images?.length
                  ? { images: p.images, targetAttempt: (state.nodes[p.targetNodeId]?.attempt ?? 0) + 1 }
                  : {}),
                ...(p.reason !== undefined ? { reason: p.reason } : {}),
              }
            : undefined,
        );
      }

      const nextLoopCounters: Record<EdgeId, number> = { ...state.loopCounters };
      if (p.edgeId !== null) {
        nextLoopCounters[p.edgeId] = p.count;
      }
      // Reset nested loop counters whose both endpoints sit in voidTargetSet
      for (const edge of state.plan.edges) {
        if (edge.back && edge.id !== p.edgeId && voidTargetSet.has(edge.from) && voidTargetSet.has(edge.to)) {
          nextLoopCounters[edge.id] = 0;
        }
      }

      const nextWrites = state.blackboard.writes.map((w) =>
        w.by !== 'human' && voidTargetSet.has(w.by.nodeId) ? { ...w, voided: true } : w,
      );

      const nextStatus = deriveWorkStatus('running', nextNodes);
      return {
        ...state,
        nodes: nextNodes,
        loopCounters: nextLoopCounters,
        blackboard: { writes: nextWrites },
        status: nextStatus,
        lastSeq: envelope.seq,
        updatedAtMs: now,
        timing: syncTimingActivity(state.timing, isWorkActivelyRunning(nextStatus, nextNodes), now),
      };
    }

    case 'fork.halted': {
      const forkId = ev.payload.forkId;
      if (state.haltedForks.includes(forkId)) {
        return { ...state, lastSeq: envelope.seq, updatedAtMs: now };
      }
      return {
        ...state,
        haltedForks: [...state.haltedForks, forkId],
        lastSeq: envelope.seq,
        updatedAtMs: now,
      };
    }

    case 'fork.resumed': {
      const forkId = ev.payload.forkId;
      return {
        ...state,
        haltedForks: state.haltedForks.filter((f) => f !== forkId),
        lastSeq: envelope.seq,
        updatedAtMs: now,
      };
    }

    case 'blackboard.patched': {
      const p = ev.payload;
      const write: BlackboardWrite = {
        seq: envelope.seq,
        name: p.name,
        value: p.value,
        by: 'human',
        voided: false,
      };
      return {
        ...state,
        blackboard: {
          writes: [...state.blackboard.writes, write],
          ...(state.blackboard.lockedSeq !== undefined ? { lockedSeq: state.blackboard.lockedSeq } : {}),
        },
        lastSeq: envelope.seq,
        updatedAtMs: now,
      };
    }

    case 'lock.granted': {
      const b = ev.payload.bucket;
      if (state.heldLocks.includes(b)) {
        return { ...state, lastSeq: envelope.seq, updatedAtMs: now };
      }
      return {
        ...state,
        heldLocks: [...state.heldLocks, b],
        lastSeq: envelope.seq,
        updatedAtMs: now,
      };
    }

    case 'lock.released': {
      const b = ev.payload.bucket;
      return {
        ...state,
        heldLocks: state.heldLocks.filter((x) => x !== b),
        lastSeq: envelope.seq,
        updatedAtMs: now,
      };
    }

    case 'workspace.bound': {
      const p = ev.payload;
      return {
        ...state,
        workspaces: {
          ...state.workspaces,
          [p.workspaceId]: { ...state.workspaces[p.workspaceId], leaseId: p.leaseId, cwd: p.cwd },
        },
        lastSeq: envelope.seq,
        updatedAtMs: now,
      };
    }

    case 'workspace.unbound': {
      const p = ev.payload;
      const cur = state.workspaces[p.workspaceId];
      return {
        ...state,
        workspaces: {
          ...state.workspaces,
          [p.workspaceId]: { ...cur, leaseId: null, cwd: cur?.cwd ?? p.cwd },
        },
        lastSeq: envelope.seq,
        updatedAtMs: now,
      };
    }

    case 'work.completed': {
      return {
        ...state,
        status: 'completed',
        lastSeq: envelope.seq,
        updatedAtMs: now,
        endedAtMs: now,
        timing: syncTimingActivity(state.timing, false, now),
      };
    }

    case 'work.cancelled': {
      const p = ev.payload;
      const nextNodes: Record<NodeId, NodeState> = { ...state.nodes };
      for (const nid of p.cancelledNodeIds) {
        const cur = nextNodes[nid];
        if (!cur) continue;
        const startedAtMs =
          cur.status === 'running' || cur.status === 'awaiting' || cur.status === 'coworking'
            ? cur.startedAtMs
            : now;
        const turnId =
          cur.status === 'running' ||
          cur.status === 'failed' ||
          cur.status === 'coworking' ||
          cur.status === 'stopped'
            ? cur.turnId
            : null;
        const runId =
          cur.status === 'running' ||
          cur.status === 'failed' ||
          cur.status === 'coworking' ||
          cur.status === 'stopped'
            ? cur.runId
            : null;
        const rec: AttemptRecord = {
          attempt: cur.attempt,
          turnId,
          runId,
          startedAtMs,
          endedAtMs: now,
          result: 'cancelled',
          cause: getCauseForNode(cur),
        };
        nextNodes[nid] = {
          id: cur.id,
          attempt: cur.attempt,
          history: [...cur.history, rec],
          stale: cur.stale,
          status: 'cancelled',
        };
      }
      return {
        ...state,
        nodes: nextNodes,
        heldLocks: [],
        status: 'cancelled',
        lastSeq: envelope.seq,
        updatedAtMs: now,
        endedAtMs: now,
        timing: syncTimingActivity(state.timing, false, now),
      };
    }

    case 'work.meta_updated': {
      const p = ev.payload;
      const { pinnedAtMs: _dropPinnedAt, ...base } = state;
      const nextPinnedAt = p.pinnedAtMs === null ? undefined : (p.pinnedAtMs ?? state.pinnedAtMs);
      return {
        ...base,
        ...(p.title !== undefined ? { title: p.title } : {}),
        ...(p.pinned !== undefined ? { pinned: p.pinned } : {}),
        ...(nextPinnedAt !== undefined ? { pinnedAtMs: nextPinnedAt } : {}),
        ...(p.tags !== undefined ? { tags: p.tags } : {}),
        lastSeq: envelope.seq,
      };
    }

    default:
      return assertNever(ev);
  }
}
