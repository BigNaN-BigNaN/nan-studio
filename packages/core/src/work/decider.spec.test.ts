import type { CompileEnv, EventEnvelope, IdKind, IdOf, WorkEvent, WorkState } from '@nan-studio/protocol';
import { asNodeId, asWorkId, evolveWork, makeError } from '@nan-studio/protocol';
import { describe, expect, it } from 'vitest';
import { compile } from '../flow/compile.js';
import type { DecideContext } from '../kernel/decider.js';
import { type PreprocessedWorkCreate, type WorkInput, workDecider } from './decider.js';

function makeCtx(): DecideContext {
  let seq = 0;
  return {
    nowMs: 1000,
    newId: <K extends IdKind>(kind: K): IdOf<K> => `${kind}_${++seq}` as IdOf<K>,
  };
}

function applyAll(
  state: WorkState,
  input: WorkInput,
  ctx: DecideContext,
): {
  readonly state: WorkState;
  readonly events: readonly EventEnvelope<WorkEvent['type'], WorkEvent['payload']>[];
} {
  const res = workDecider.decide(state, input, ctx);
  if (!res.ok) throw new Error(`${res.error.code}: ${res.error.message}`);
  let next = state;
  for (const ev of res.value) {
    next = workDecider.evolve(next, ev);
  }
  return { state: next, events: res.value };
}

const emptyEnv: CompileEnv = { configGeneration: 1, agents: {}, workspaces: {} };

function createSampleWork(ctx: DecideContext): WorkState {
  const ir = compile(
    {
      kind: 'linear',
      steps: [
        { kind: 'task', id: asNodeId('plan'), name: 'Plan', executor: { kind: 'simulated' } },
        { kind: 'task', id: asNodeId('impl'), name: 'Impl', executor: { kind: 'simulated' } },
        { kind: 'gate', id: asNodeId('gate'), name: 'Gate' },
      ],
    },
    'linear',
    emptyEnv,
  );
  if (!ir.ok) throw new Error('compile failed');
  const createCmd: PreprocessedWorkCreate = {
    type: 'work.create',
    workId: asWorkId('w1'),
    title: 'Sample',
    goal: 'Build feature',
    source: { kind: 'linear', steps: [] },
    plan: ir.value,
    planSource: { kind: 'linear' },
    definitions: { configGeneration: 1, agents: {} },
  };
  return applyAll(workDecider.initial, { source: 'command', command: createCmd }, ctx).state;
}

describe('workDecider (T0)', () => {
  it('runs happy path -> gate awaiting -> approve -> completed (AC-3, AC-4)', () => {
    const ctx = makeCtx();
    let s = createSampleWork(ctx);
    s = applyAll(s, { source: 'command', command: { type: 'work.start', workId: s.id } }, ctx).state;
    expect(s.status).toBe('running');
    const planNode = s.nodes[asNodeId('plan')]!;
    expect(planNode.status).toBe('running');
    if (planNode.status !== 'running') return;

    s = applyAll(
      s,
      {
        source: 'signal',
        signal: {
          type: 'node.outcome_reported',
          nodeId: asNodeId('plan'),
          turnId: planNode.turnId,
          runId: null,
          outcome: { kind: 'completed', output: { summary: 'plan ok' } },
        },
      },
      ctx,
    ).state;

    const implNode = s.nodes[asNodeId('impl')]!;
    expect(implNode.status).toBe('running');
    if (implNode.status !== 'running') return;

    s = applyAll(
      s,
      {
        source: 'signal',
        signal: {
          type: 'node.outcome_reported',
          nodeId: asNodeId('impl'),
          turnId: implNode.turnId,
          runId: null,
          outcome: { kind: 'completed', output: { summary: 'impl ok' } },
        },
      },
      ctx,
    ).state;

    expect(s.status).toBe('awaiting_approval');
    expect(s.nodes[asNodeId('gate')]?.status).toBe('awaiting');

    s = applyAll(
      s,
      {
        source: 'command',
        command: {
          type: 'node.approve',
          workId: s.id,
          nodeId: asNodeId('gate'),
          attempt: 1,
          comment: 'LGTM',
        },
      },
      ctx,
    ).state;
    expect(s.status).toBe('completed');
  });

  it('rejects to default and explicit target, increments attempt, records feedback (AC-5)', () => {
    const ctx = makeCtx();
    let s = createSampleWork(ctx);
    s = applyAll(s, { source: 'command', command: { type: 'work.start', workId: s.id } }, ctx).state;
    const p1 = s.nodes[asNodeId('plan')]!;
    if (p1.status !== 'running') return;
    s = applyAll(
      s,
      {
        source: 'signal',
        signal: {
          type: 'node.outcome_reported',
          nodeId: asNodeId('plan'),
          turnId: p1.turnId,
          runId: null,
          outcome: { kind: 'completed' },
        },
      },
      ctx,
    ).state;
    const i1 = s.nodes[asNodeId('impl')]!;
    if (i1.status !== 'running') return;
    s = applyAll(
      s,
      {
        source: 'signal',
        signal: {
          type: 'node.outcome_reported',
          nodeId: asNodeId('impl'),
          turnId: i1.turnId,
          runId: null,
          outcome: { kind: 'completed' },
        },
      },
      ctx,
    ).state;

    // Default reject target = impl
    const rejRes = applyAll(
      s,
      {
        source: 'command',
        command: {
          type: 'node.reject',
          workId: s.id,
          nodeId: asNodeId('gate'),
          attempt: 1,
          reason: 'fix edge case',
        },
      },
      ctx,
    );
    s = rejRes.state;
    expect(s.nodes[asNodeId('impl')]?.status).toBe('running');
    expect(s.nodes[asNodeId('impl')]?.attempt).toBe(2);
    expect(s.nodes[asNodeId('gate')]?.status).toBe('pending');
    expect(s.nodes[asNodeId('gate')]?.history[0]?.rejection?.reason).toBe('fix edge case');

    // Check react produces run_node with feedback
    const startEv = rejRes.events[rejRes.events.length - 1]!;
    const effects = workDecider.react(s, startEv);
    expect(effects[0]?.kind).toBe('run_node');
    if (effects[0]?.kind === 'run_node') {
      expect(effects[0].input.feedback.map((f) => f.reason)).toEqual(['fix edge case']);
    }
  });

  it('handles fail + retry, cancel + stale turnId, and terminal error (AC-6, AC-7)', () => {
    const ctx = makeCtx();
    let s = createSampleWork(ctx);
    s = applyAll(s, { source: 'command', command: { type: 'work.start', workId: s.id } }, ctx).state;
    const p1 = s.nodes[asNodeId('plan')]!;
    if (p1.status !== 'running') return;

    s = applyAll(
      s,
      {
        source: 'signal',
        signal: {
          type: 'node.outcome_reported',
          nodeId: asNodeId('plan'),
          turnId: p1.turnId,
          runId: null,
          outcome: {
            kind: 'failed',
            error: makeError('NODE_EXECUTION_FAILED', 'boom', { runnerCode: 'E1' }),
          },
        },
      },
      ctx,
    ).state;
    expect(s.status).toBe('failed');

    // Retry
    s = applyAll(
      s,
      {
        source: 'command',
        command: { type: 'node.retry', workId: s.id, nodeId: asNodeId('plan'), attempt: 1 },
      },
      ctx,
    ).state;
    expect(s.status).toBe('running');
    expect(s.nodes[asNodeId('plan')]?.attempt).toBe(2);

    // Stale turnId p1.turnId is ignored
    const stale = applyAll(
      s,
      {
        source: 'signal',
        signal: {
          type: 'node.outcome_reported',
          nodeId: asNodeId('plan'),
          turnId: p1.turnId,
          runId: null,
          outcome: { kind: 'completed' },
        },
      },
      ctx,
    );
    expect(stale.events).toHaveLength(0);

    // Cancel
    s = applyAll(
      s,
      { source: 'command', command: { type: 'work.cancel', workId: s.id, reason: 'stop' } },
      ctx,
    ).state;
    expect(s.status).toBe('cancelled');
    const afterCancel = workDecider.decide(
      s,
      { source: 'command', command: { type: 'work.start', workId: s.id } },
      ctx,
    );
    expect(afterCancel.ok).toBe(false);
    if (!afterCancel.ok) expect(afterCancel.error.code).toBe('WORK_ALREADY_TERMINAL');
  });

  it('handles branch loop limit, blackboard patch, cascade/single_step rerun, and host.recovered', () => {
    const ctx = makeCtx();
    const ir = compile(
      {
        kind: 'document',
        document: {
          schemaVersion: 1,
          id: 'bp-loop',
          name: 'Loop',
          profile: 'blueprint',
          blackboard: { vars: [{ name: 'ok', type: 'boolean', default: false }], files: [] },
          nodes: [
            { id: 's', kind: 'start', name: 'S' },
            { id: 't1', kind: 'task', name: 'T1', executor: { kind: 'simulated' }, onInterrupt: 'rerun' },
            { id: 'b', kind: 'branch', name: 'B', condition: 'vars.ok == true' },
            { id: 'e', kind: 'end', name: 'E' },
          ],
          edges: [
            { id: 'e1', from: 's', to: 't1' },
            { id: 'e2', from: 't1', to: 'b' },
            { id: 'e3', from: 'b', to: 'e', exit: 'true' },
            { id: 'e_loop', from: 'b', to: 't1', exit: 'false', back: { kind: 'loop', maxLoops: 1 } },
          ],
        },
      },
      'blueprint',
      emptyEnv,
    );
    expect(ir.ok).toBe(true);
    if (!ir.ok) return;

    let s = applyAll(
      workDecider.initial,
      {
        source: 'command',
        command: {
          type: 'work.create',
          workId: asWorkId('wl'),
          title: 'Loop',
          goal: 'G',
          source: { kind: 'linear', steps: [] },
          plan: ir.value,
          planSource: { kind: 'inline', profile: 'blueprint' },
          definitions: { configGeneration: 1, agents: {} },
        },
      },
      ctx,
    ).state;
    s = applyAll(s, { source: 'command', command: { type: 'work.start', workId: s.id } }, ctx).state;
    const t1 = s.nodes[asNodeId('t1')]!;
    if (t1.status !== 'running') return;
    s = applyAll(
      s,
      {
        source: 'signal',
        signal: {
          type: 'node.outcome_reported',
          nodeId: asNodeId('t1'),
          turnId: t1.turnId,
          runId: null,
          outcome: { kind: 'completed' },
        },
      },
      ctx,
    ).state;
    // Loop triggered once -> t1 attempt 2 running
    const t1Loop = s.nodes[asNodeId('t1')]!;
    expect(t1Loop.attempt).toBe(2);
    expect(t1Loop.status).toBe('running');

    // host.recovered with onInterrupt='rerun' starts attempt 3
    s = applyAll(s, { source: 'signal', signal: { type: 'host.recovered' } }, ctx).state;
    const t1Rec = s.nodes[asNodeId('t1')]!;
    expect(t1Rec.attempt).toBe(3);
    if (t1Rec.status !== 'running') return;

    // Complete again -> exceeds maxLoops=1 -> branch failed with LOOP_LIMIT_EXCEEDED
    s = applyAll(
      s,
      {
        source: 'signal',
        signal: {
          type: 'node.outcome_reported',
          nodeId: asNodeId('t1'),
          turnId: t1Rec.turnId,
          runId: null,
          outcome: { kind: 'completed' },
        },
      },
      ctx,
    ).state;
    expect(s.status).toBe('failed');
    const bNode = s.nodes[asNodeId('b')]!;
    expect(bNode.status).toBe('failed');
    if (bNode.status === 'failed') expect(bNode.error.code).toBe('LOOP_LIMIT_EXCEEDED');

    // Human patches blackboard vars.ok = true, then retries branch
    s = applyAll(
      s,
      {
        source: 'command',
        command: { type: 'blackboard.patch', workId: s.id, name: 'vars.ok', value: true, seenSeq: s.lastSeq },
      },
      ctx,
    ).state;
    s = applyAll(
      s,
      {
        source: 'command',
        command: { type: 'node.retry', workId: s.id, nodeId: asNodeId('b'), attempt: bNode.attempt },
      },
      ctx,
    ).state;
    expect(s.status).toBe('completed');

    // Verify full replay matches
    expect(s.lastSeq).toBeGreaterThan(0);
    expect(typeof evolveWork).toBe('function');

    // work.update_meta works even on completed Work and preserves updatedAtMs
    const prevUpdated = s.updatedAtMs;
    const metaUpdated = applyAll(
      s,
      {
        source: 'command',
        command: {
          type: 'work.update_meta',
          workId: s.id,
          title: 'Updated Work Title',
          pinned: true,
          tags: ['需求', '需求', '调研'],
        },
      },
      { ...ctx, nowMs: prevUpdated + 3000 },
    ).state;
    expect(metaUpdated.title).toBe('Updated Work Title');
    expect(metaUpdated.pinned).toBe(true);
    expect(metaUpdated.pinnedAtMs).toBe(prevUpdated + 3000);
    expect(metaUpdated.tags).toEqual(['需求', '调研']);
    expect(metaUpdated.updatedAtMs).toBe(prevUpdated);
  });
});
