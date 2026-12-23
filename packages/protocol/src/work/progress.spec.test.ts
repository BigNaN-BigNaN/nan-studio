import { describe, expect, it } from 'vitest';
import type { FlowEdge, FlowNode } from '../flow/ir.js';
import { asEdgeId, asNodeId, asTurnId, asWorkId } from '../kernel/brand.js';
import { computeWorkStepProgress } from './progress.js';
import type { NodeState, WorkState } from './state.js';

function makeNodeState(
  id: string,
  status: NodeState['status'],
  extra?: { readonly exit?: string },
): NodeState {
  const base = { id: asNodeId(id), attempt: status === 'pending' ? 0 : 1, history: [], stale: false };
  switch (status) {
    case 'pending':
      return { ...base, status: 'pending' };
    case 'queued':
      return { ...base, status: 'queued', since: 1000, waitingFor: [] };
    case 'running':
      return { ...base, status: 'running', turnId: asTurnId(`turn_${id}`), runId: null, startedAtMs: 1000 };
    case 'awaiting':
      return {
        ...base,
        status: 'awaiting',
        startedAtMs: 1000,
        context: { form: 'both', rejectTargets: [] },
      };
    case 'coworking':
      return {
        ...base,
        status: 'coworking',
        turnId: asTurnId(`turn_${id}`),
        runId: null,
        startedAtMs: 1000,
      };
    case 'completed':
      return {
        ...base,
        status: 'completed',
        ...(extra?.exit !== undefined ? { exit: extra.exit } : {}),
      };
    case 'failed':
      return {
        ...base,
        status: 'failed',
        turnId: null,
        runId: null,
        error: { code: 'NODE_EXECUTION_FAILED', message: 'failed' },
      };
    case 'stopped':
      return {
        ...base,
        status: 'stopped',
        turnId: asTurnId(`turn_${id}`),
        runId: null,
      };
    case 'cancelled':
      return { ...base, status: 'cancelled' };
  }
}

function makeWorkState(opts: {
  readonly status: WorkState['status'];
  readonly nodes: readonly FlowNode[];
  readonly edges: readonly FlowEdge[];
  readonly nodeStates: Readonly<Record<string, NodeState>>;
}): WorkState {
  const nodesMap: Record<string, NodeState> = {};
  for (const n of opts.nodes) {
    nodesMap[n.id] = opts.nodeStates[n.id] ?? makeNodeState(n.id, 'pending');
  }
  return {
    id: asWorkId('w_test'),
    title: 'Test Work',
    goal: 'Test Goal',
    plan: {
      irVersion: 1,
      profile: 'blueprint',
      nodes: opts.nodes,
      edges: opts.edges,
      blackboard: { vars: [], files: [] },
    },
    planSource: { kind: 'inline', profile: 'blueprint' },
    definitions: { configGeneration: 1, agents: {} },
    status: opts.status,
    nodes: nodesMap,
    loopCounters: {},
    haltedForks: [],
    blackboard: { writes: [] },
    input: {},
    workspaces: {},
    heldLocks: [],
    lastSeq: 1,
    createdAtMs: 1000,
    updatedAtMs: 2000,
  };
}

function edge(id: string, from: string, to: string, extra?: Partial<FlowEdge>): FlowEdge {
  return {
    id: asEdgeId(id),
    from: asNodeId(from),
    to: asNodeId(to),
    ...extra,
  };
}

function node(id: string, kind: FlowNode['kind']): FlowNode {
  return { id: asNodeId(id), kind, name: id };
}

describe('computeWorkStepProgress', () => {
  it('computes progress for sequential and parallel flows without branches (2/4 -> 4/4)', () => {
    const nodes: FlowNode[] = [
      node('start', 'start'),
      node('t1', 'task'),
      node('fork', 'fork'),
      node('t2', 'task'),
      node('t3', 'task'),
      node('join', 'join'),
      node('g1', 'gate'),
      node('end', 'end'),
    ];
    const edges: FlowEdge[] = [
      edge('e1', 'start', 't1'),
      edge('e2', 't1', 'fork'),
      edge('e3', 'fork', 't2'),
      edge('e4', 'fork', 't3'),
      edge('e5', 't2', 'join'),
      edge('e6', 't3', 'join'),
      edge('e7', 'join', 'g1'),
      edge('e8', 'g1', 'end', { exit: 'approve' }),
    ];

    const runningWs = makeWorkState({
      status: 'running',
      nodes,
      edges,
      nodeStates: {
        start: makeNodeState('start', 'completed'),
        t1: makeNodeState('t1', 'completed'),
        fork: makeNodeState('fork', 'completed'),
        t2: makeNodeState('t2', 'completed'),
        t3: makeNodeState('t3', 'running'),
        g1: makeNodeState('g1', 'pending'),
      },
    });
    expect(computeWorkStepProgress(runningWs)).toEqual({ done: 2, total: 4, text: '2/4' });

    const completedWs = makeWorkState({
      status: 'completed',
      nodes,
      edges,
      nodeStates: {
        start: makeNodeState('start', 'completed'),
        t1: makeNodeState('t1', 'completed'),
        fork: makeNodeState('fork', 'completed'),
        t2: makeNodeState('t2', 'completed'),
        t3: makeNodeState('t3', 'completed'),
        join: makeNodeState('join', 'completed'),
        g1: makeNodeState('g1', 'completed', { exit: 'approve' }),
        end: makeNodeState('end', 'completed'),
      },
    });
    expect(computeWorkStepProgress(completedWs)).toEqual({ done: 4, total: 4, text: '4/4' });
  });

  it('prunes untaken conditional branches once branch completes with exit (1/10 -> 2/7 -> 7/7)', () => {
    const nodes: FlowNode[] = [
      node('start', 'start'),
      node('t1', 'task'),
      node('t2', 'task'),
      node('b1', 'branch'),
      // fast path: 5 steps
      node('t3', 'task'),
      node('t4', 'task'),
      node('t5', 'task'),
      node('t6', 'task'),
      node('g1', 'gate'),
      // full path: 3 steps
      node('t7', 'task'),
      node('t8', 'task'),
      node('t9', 'task'),
      node('end', 'end'),
    ];
    const edges: FlowEdge[] = [
      edge('e1', 'start', 't1'),
      edge('e2', 't1', 't2'),
      edge('e3', 't2', 'b1'),
      edge('ef1', 'b1', 't3', { exit: 'fast' }),
      edge('ef2', 't3', 't4'),
      edge('ef3', 't4', 't5'),
      edge('ef4', 't5', 't6'),
      edge('ef5', 't6', 'g1'),
      edge('ef6', 'g1', 'end', { exit: 'approve' }),
      edge('es1', 'b1', 't7', { exit: 'full' }),
      edge('es2', 't7', 't8'),
      edge('es3', 't8', 't9'),
      edge('es4', 't9', 'end'),
    ];

    // Before branch runs: both paths are reachable (total = 10)
    const beforeBranch = makeWorkState({
      status: 'running',
      nodes,
      edges,
      nodeStates: {
        start: makeNodeState('start', 'completed'),
        t1: makeNodeState('t1', 'completed'),
        t2: makeNodeState('t2', 'running'),
      },
    });
    expect(computeWorkStepProgress(beforeBranch)).toEqual({ done: 1, total: 10, text: '1/10' });

    // Branch took 'fast': denominator shrinks from 10 to 7
    const afterBranch = makeWorkState({
      status: 'running',
      nodes,
      edges,
      nodeStates: {
        start: makeNodeState('start', 'completed'),
        t1: makeNodeState('t1', 'completed'),
        t2: makeNodeState('t2', 'completed'),
        b1: makeNodeState('b1', 'completed', { exit: 'fast' }),
        t3: makeNodeState('t3', 'running'),
      },
    });
    expect(computeWorkStepProgress(afterBranch)).toEqual({ done: 2, total: 7, text: '2/7' });

    // Fast path completed: 7/7 instead of 7/10
    const completedFast = makeWorkState({
      status: 'completed',
      nodes,
      edges,
      nodeStates: {
        start: makeNodeState('start', 'completed'),
        t1: makeNodeState('t1', 'completed'),
        t2: makeNodeState('t2', 'completed'),
        b1: makeNodeState('b1', 'completed', { exit: 'fast' }),
        t3: makeNodeState('t3', 'completed'),
        t4: makeNodeState('t4', 'completed'),
        t5: makeNodeState('t5', 'completed'),
        t6: makeNodeState('t6', 'completed'),
        g1: makeNodeState('g1', 'completed', { exit: 'approve' }),
        end: makeNodeState('end', 'completed'),
      },
    });
    expect(computeWorkStepProgress(completedFast)).toEqual({ done: 7, total: 7, text: '7/7' });

    // If an untaken branch node had actually executed earlier (e.g. failed/completed), keep it counted
    const executedOffBranch = makeWorkState({
      status: 'running',
      nodes,
      edges,
      nodeStates: {
        start: makeNodeState('start', 'completed'),
        t1: makeNodeState('t1', 'completed'),
        t2: makeNodeState('t2', 'completed'),
        b1: makeNodeState('b1', 'completed', { exit: 'fast' }),
        t3: makeNodeState('t3', 'running'),
        t7: makeNodeState('t7', 'completed'),
        t8: makeNodeState('t8', 'failed'),
      },
    });
    expect(computeWorkStepProgress(executedOffBranch)).toEqual({ done: 3, total: 9, text: '3/9' });
  });

  it('handles reject and loop back-edges and forward cycles without infinite loops', () => {
    const nodes: FlowNode[] = [
      node('start', 'start'),
      node('t1', 'task'),
      node('t2', 'task'),
      node('g1', 'gate'),
      node('b_loop', 'branch'),
      node('end', 'end'),
    ];
    const edges: FlowEdge[] = [
      edge('e1', 'start', 't1'),
      edge('e2', 't1', 't2'),
      edge('e3', 't2', 'g1'),
      edge('e_reject', 'g1', 't1', {
        exit: 'reject',
        back: { kind: 'reject', resetCandidates: [asNodeId('t1'), asNodeId('t2')] },
      }),
      edge('e4', 'g1', 'b_loop', { exit: 'approve' }),
      edge('e_loop', 'b_loop', 't1', {
        exit: 'false',
        back: {
          kind: 'loop',
          maxLoops: 2,
          resetCandidates: [asNodeId('t1'), asNodeId('t2'), asNodeId('g1')],
        },
      }),
      edge('e_done', 'b_loop', 'end', { exit: 'true' }),
      // Extra unflagged cycle edge to verify visited-set safety
      edge('e_cycle_guard', 't2', 't1'),
    ];

    // After reject reset: t1 running, t2 and g1 reset to pending
    const afterReject = makeWorkState({
      status: 'running',
      nodes,
      edges,
      nodeStates: {
        start: makeNodeState('start', 'completed'),
        t1: makeNodeState('t1', 'running'),
        t2: makeNodeState('t2', 'pending'),
        g1: makeNodeState('g1', 'pending'),
      },
    });
    expect(computeWorkStepProgress(afterReject)).toEqual({ done: 0, total: 3, text: '0/3' });

    // Gate awaiting approval
    const awaitingGate = makeWorkState({
      status: 'awaiting_approval',
      nodes,
      edges,
      nodeStates: {
        start: makeNodeState('start', 'completed'),
        t1: makeNodeState('t1', 'completed'),
        t2: makeNodeState('t2', 'completed'),
        g1: makeNodeState('g1', 'awaiting'),
      },
    });
    expect(computeWorkStepProgress(awaitingGate)).toEqual({ done: 2, total: 3, text: '2/3' });

    // Completed after loop finishes
    const completed = makeWorkState({
      status: 'completed',
      nodes,
      edges,
      nodeStates: {
        start: makeNodeState('start', 'completed'),
        t1: makeNodeState('t1', 'completed'),
        t2: makeNodeState('t2', 'completed'),
        g1: makeNodeState('g1', 'completed', { exit: 'approve' }),
        b_loop: makeNodeState('b_loop', 'completed', { exit: 'true' }),
        end: makeNodeState('end', 'completed'),
      },
    });
    expect(computeWorkStepProgress(completed)).toEqual({ done: 3, total: 3, text: '3/3' });
  });

  it('prevents unexecuted pending/cancelled conditional nodes from lowering completed work progress', () => {
    const nodes: FlowNode[] = [
      node('start', 'start'),
      node('t1', 'task'),
      node('t2', 'task'),
      node('b1', 'branch'),
      node('t3', 'task'),
      node('t4', 'task'),
      node('t5', 'task'),
      node('t6', 'task'),
      node('g1', 'gate'),
      node('t7', 'task'),
      node('t8', 'task'),
      node('t9', 'task'),
      node('end', 'end'),
    ];
    const edges: FlowEdge[] = [
      edge('e1', 'start', 't1'),
      edge('e2', 't1', 't2'),
      edge('e3', 't2', 'b1'),
      edge('ef1', 'b1', 't3', { exit: 'a' }),
      edge('ef2', 't3', 't4'),
      edge('ef3', 't4', 't5'),
      edge('ef4', 't5', 't6'),
      edge('ef5', 't6', 'g1'),
      edge('ef6', 'g1', 'end', { exit: 'approve' }),
      edge('es1', 'b1', 't7', { exit: 'b' }),
      edge('es2', 't7', 't8'),
      edge('es3', 't8', 't9'),
      edge('es4', 't9', 'end'),
    ];

    // Historical/extreme completed state where b1 lacked exit and t7..t9 remained pending/cancelled
    const historicalCompleted = makeWorkState({
      status: 'completed',
      nodes,
      edges,
      nodeStates: {
        start: makeNodeState('start', 'completed'),
        t1: makeNodeState('t1', 'completed'),
        t2: makeNodeState('t2', 'completed'),
        b1: makeNodeState('b1', 'completed'), // missing exit
        t3: makeNodeState('t3', 'completed'),
        t4: makeNodeState('t4', 'completed'),
        t5: makeNodeState('t5', 'completed'),
        t6: makeNodeState('t6', 'completed'),
        g1: makeNodeState('g1', 'completed', { exit: 'approve' }),
        t7: makeNodeState('t7', 'pending'),
        t8: makeNodeState('t8', 'cancelled'),
        t9: makeNodeState('t9', 'pending'),
        end: makeNodeState('end', 'completed'),
      },
    });
    expect(computeWorkStepProgress(historicalCompleted)).toEqual({ done: 7, total: 7, text: '7/7' });

    // Cancelled work keeps unexecuted steps in total (does not trigger completed fallback)
    const cancelledWork = makeWorkState({
      status: 'cancelled',
      nodes,
      edges,
      nodeStates: {
        start: makeNodeState('start', 'completed'),
        t1: makeNodeState('t1', 'completed'),
        t2: makeNodeState('t2', 'completed'),
        b1: makeNodeState('b1', 'cancelled'),
        t3: makeNodeState('t3', 'completed'),
        t4: makeNodeState('t4', 'completed'),
        t5: makeNodeState('t5', 'completed'),
        t6: makeNodeState('t6', 'completed'),
        g1: makeNodeState('g1', 'completed', { exit: 'approve' }),
        t7: makeNodeState('t7', 'cancelled'),
        t8: makeNodeState('t8', 'cancelled'),
        t9: makeNodeState('t9', 'cancelled'),
      },
    });
    expect(computeWorkStepProgress(cancelledWork)).toEqual({ done: 7, total: 10, text: '7/10' });

    // Edge case: completed work with 0 completed steps keeps reachable denominator
    const zeroDoneCompleted = makeWorkState({
      status: 'completed',
      nodes: [node('start', 'start'), node('t1', 'task'), node('end', 'end')],
      edges: [edge('e1', 'start', 't1'), edge('e2', 't1', 'end')],
      nodeStates: {
        start: makeNodeState('start', 'completed'),
        t1: makeNodeState('t1', 'cancelled'),
        end: makeNodeState('end', 'completed'),
      },
    });
    expect(computeWorkStepProgress(zeroDoneCompleted)).toEqual({ done: 0, total: 1, text: '0/1' });
  });
});
