import {
  asEdgeId,
  asNodeId,
  asRunId,
  asTurnId,
  initialWorkState,
  type NodeState,
  type WorkState,
} from '@nan-studio/protocol';
import { expect, it } from 'vitest';
import { workConversation } from './conversation.js';

it('[WORK-G01] [PLAN-B07] recovers a legacy gate through a join without borrowing a parallel summary', () => {
  const source = step('completed', 'source');
  const gate = step('awaiting', 'review');
  const join = asNodeId('join');
  const state = work(source, step('completed', 'unrelated'), gate);
  const view = workConversation({
    ...state,
    plan: {
      ...state.plan,
      nodes: [...state.plan.nodes, { kind: 'join', id: join, name: '汇合' }],
      edges: [
        { id: asEdgeId('input'), from: source.id, to: join },
        { id: asEdgeId('output'), from: join, to: gate.id },
      ],
    },
  });
  expect(view.gateSources?.[gate.id]).toEqual([source.id]);
});

function step(status: NodeState['status'], name: string, time = 1, permission = false): NodeState {
  const base = { id: asNodeId(name), attempt: 1, stale: false, history: [] };
  const active = { ...base, runId: asRunId(name), turnId: asTurnId(name), startedAtMs: time };
  switch (status) {
    case 'running':
      return { ...active, status, awaitingPermission: permission };
    case 'awaiting':
      return { ...base, status, startedAtMs: time, context: { form: 'plain', rejectTargets: [] } };
    case 'failed':
      return { ...active, status, error: { code: 'NODE_EXECUTION_FAILED', message: name } };
    case 'stopped':
    case 'coworking':
      return { ...active, status };
    case 'completed':
      return {
        ...base,
        status,
        output: { summary: name },
        history: [{ ...active, endedAtMs: time, cause: 'initial', result: 'completed', attempt: 1 }],
      };
    case 'queued':
      return { ...base, status, since: time, waitingFor: [] };
    default:
      return { ...base, status };
  }
}
function work(...nodes: NodeState[]): WorkState {
  return {
    ...initialWorkState,
    status: 'running',
    nodes: Object.fromEntries(nodes.map((n) => [n.id, n])),
    plan: {
      ...initialWorkState.plan,
      nodes: nodes.map((n) => ({ id: n.id, name: n.id, kind: n.status === 'awaiting' ? 'gate' : 'task' })),
    },
  };
}

it('[PLAN-B07] [CHAT-T05] orders approval, permission, failure, collaboration, running, terminal and pending by attention then current activity', () => {
  const ranked = [
    step('awaiting', 'review', 8),
    step('running', 'permission', 7, true),
    step('failed', 'failed'),
    step('stopped', 'stop'),
    step('coworking', 'reply'),
    step('running', 'start', 100),
    step('cancelled', 'cancel'),
    step('pending', 'todo'),
  ];
  for (let i = 0; i < ranked.length; i++) {
    const rest = ranked.slice(i);
    expect(workConversation(work(...rest)).preferredStep).toBe(rest[0]?.id);
  }
  const [gate, tool] = ranked;
  expect(workConversation(work(tool!, gate!), new Map([[tool!.id, 12]])).preferredStep).toBe(tool!.id);
  expect(workConversation(work(step('running', 'A'), step('running', 'B', 20))).preferredStep).toBe('B');
  expect(workConversation(work(step('running', 'A'), step('running', 'B'))).preferredStep).toBe('A');
  expect(workConversation(work(step('cancelled', 'C'), step('completed', 'D', 20))).preferredStep).toBe('C');
});
it('[PLAN-B18] [PLAN-P12] [WORK-W06] never selects a stale delivery or a gate with no output as the last productive step', () => {
  const a = step('completed', 'a', 10),
    b = step('completed', 'b', 20),
    c = { ...step('completed', 'c', 30), stale: true };
  const done = work(b, a, c);
  expect(workConversation({ ...done, status: 'completed' })).toMatchObject({
    preferredStep: 'b',
    lastOutputStep: 'b',
    cancel: false,
  });
  const live = work(step('running', 'r'), step('failed', 'f'), a);
  expect(workConversation(live)).toMatchObject({
    preferredStep: 'f',
    retry: ['f'],
    cascade: [],
    cancel: true,
  });
  expect(workConversation(work(a, step('stopped', 's')))).toMatchObject({ cascade: ['a'], retry: ['s'] });
});
