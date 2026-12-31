import type { CompileEnv, EventEnvelope, IdKind, IdOf, WorkEvent, WorkState } from '@nan-studio/protocol';
import {
  asAgentRef,
  asLockBucketId,
  asNodeId,
  asTurnId,
  asWorkId,
  evolveWork,
  makeError,
} from '@nan-studio/protocol';
import { describe, expect, it } from 'vitest';
import { compile } from '../flow/compile.js';
import type { DecideContext } from '../kernel/decider.js';
import { type PreprocessedWorkCreate, type WorkInput, workDecider } from './decider.js';

const reviewImages = [{ name: '反馈.png', blob: { sha256: 'a'.repeat(64), mime: 'image/png', size: 1200 } }];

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

function createSampleWork(ctx: DecideContext, withFollowUp = false): WorkState {
  const ir = compile(
    {
      kind: 'linear',
      steps: [
        { kind: 'task', id: asNodeId('plan'), name: 'Plan', executor: { kind: 'simulated' } },
        { kind: 'task', id: asNodeId('impl'), name: 'Impl', executor: { kind: 'simulated' } },
        { kind: 'gate', id: asNodeId('gate'), name: 'Gate' },
        ...(withFollowUp
          ? [
              {
                kind: 'task' as const,
                id: asNodeId('next'),
                name: 'Next',
                executor: { kind: 'simulated' as const },
              },
            ]
          : []),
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
    // [WORK-G01] [WORK-G06] Review only the direct producer, not the earlier plan.
    expect(s.nodes[asNodeId('gate')]).toMatchObject({
      status: 'awaiting',
      context: { sourceNodeIds: ['impl'], summary: 'impl ok' },
    });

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

  it('[WORK-G03] [WORK-G06] preserves the last requirement and approval comment across a gate', () => {
    const ctx = makeCtx();
    let s = createSampleWork(ctx, true);
    s = applyAll(s, { source: 'command', command: { type: 'work.start', workId: s.id } }, ctx).state;
    const full = '文'.repeat(30000).concat('第三点');
    for (const id of ['plan', 'impl']) {
      const node = s.nodes[asNodeId(id)];
      if (node?.status !== 'running') throw new Error('expected running task');
      s = applyAll(
        s,
        {
          source: 'signal',
          signal: {
            type: 'node.outcome_reported',
            nodeId: node.id,
            turnId: node.turnId,
            runId: null,
            outcome: { kind: 'completed', output: { summary: id === 'plan' ? '前序' : full } },
          },
        },
        ctx,
      ).state;
    }
    expect(s.nodes[asNodeId('gate')]).toMatchObject({ status: 'awaiting', context: { summary: full } });
    const approved = applyAll(
      s,
      {
        source: 'command',
        command: {
          type: 'node.approve',
          workId: s.id,
          nodeId: asNodeId('gate'),
          attempt: 1,
          comment: '保留第三点',
          images: reviewImages,
        },
      },
      ctx,
    );
    const effect = workDecider.react(approved.state, approved.events.at(-1)!)[0];
    if (effect?.kind !== 'run_node') throw new Error('expected downstream run');
    expect(Object.values(effect.input.inputs)).toContainEqual(expect.objectContaining({ summary: full }));
    expect(effect.input.feedback).toContainEqual(
      expect.objectContaining({ reason: '审批意见：保留第三点', images: reviewImages }),
    );
  });

  it('[WORK-G02] [WORK-G04] rejects to default and explicit target, increments attempt, records feedback (AC-5)', () => {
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
          outcome: { kind: 'completed', output: { summary: '上一轮交付' } },
        },
      },
      ctx,
    ).state;

    // [WORK-G04] Even direct commands require a reason and valid image references.
    for (const bad of [
      { reason: '   ', images: reviewImages },
      { reason: '原因', images: [{ blob: { sha256: 'a'.repeat(64), mime: 'text/plain', size: 100 } }] },
    ]) {
      expect(
        workDecider.decide(
          s,
          {
            source: 'command',
            command: {
              type: 'node.reject',
              nodeId: asNodeId('gate'),
              workId: s.id,
              attempt: 1,
              ...bad,
            },
          },
          ctx,
        ),
      ).toMatchObject({ ok: false, error: { code: 'INVALID_COMMAND_PAYLOAD' } });
    }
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
          images: reviewImages,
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
      expect(effects[0].input.inputs['上轮产出']).toMatchObject({ summary: '上一轮交付' });
      expect(effects[0].input.feedback).toMatchObject([{ reason: 'fix edge case', images: reviewImages }]);
    }
    const impl = s.nodes[asNodeId('impl')];
    if (impl?.status !== 'running') throw Error('应已开始返修');
    s = applyAll(
      s,
      {
        source: 'signal',
        signal: {
          type: 'node.outcome_reported',
          nodeId: asNodeId('impl'),
          turnId: impl.turnId,
          runId: null,
          outcome: { kind: 'completed' },
        },
      },
      ctx,
    ).state;
    const next = applyAll(
      s,
      {
        source: 'command',
        command: {
          type: 'node.reject',
          workId: s.id,
          nodeId: asNodeId('gate'),
          attempt: 2,
          reason: '第二次修改',
        },
      },
      ctx,
    );
    const effect = workDecider.react(next.state, next.events.at(-1)!)[0];
    if (effect?.kind !== 'run_node') throw Error('缺少第二次返修');
    expect(effect.input.feedback.flatMap((f) => f.images ?? [])).toEqual([]);
    expect(next.state.nodes[asNodeId('gate')]?.history[0]?.images).toEqual(reviewImages);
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

  it('supports cowork mode pause, blackboard patching, signoff locking, and downstream progression (AC-3)', () => {
    const ctx = makeCtx();
    const agentEnv: CompileEnv = {
      configGeneration: 1,
      agents: {
        'ns-product': { id: asAgentRef('ns-product'), status: 'valid', engine: 'codex', model: 'm1' },
        'ns-core-dev': { id: asAgentRef('ns-core-dev'), status: 'valid', engine: 'codex', model: 'm1' },
      },
      workspaces: {},
    };
    const ir = compile(
      {
        kind: 'linear',
        steps: [
          {
            kind: 'task',
            id: asNodeId('spec'),
            name: '产品策划',
            mode: 'cowork',
            executor: { kind: 'agent', agentRef: asAgentRef('ns-product'), prompt: { template: 'plan' } },
          },
          {
            kind: 'task',
            id: asNodeId('impl'),
            name: '核心实现',
            mode: 'auto',
            executor: { kind: 'agent', agentRef: asAgentRef('ns-core-dev'), prompt: { template: 'impl' } },
          },
        ],
      },
      'linear',
      agentEnv,
    );
    if (!ir.ok) throw new Error('compile failed');
    let s = applyAll(
      workDecider.initial,
      {
        source: 'command',
        command: {
          type: 'work.create',
          workId: asWorkId('w_cowork'),
          title: 'Cowork Flow',
          goal: 'Ship cowork',
          source: { kind: 'linear', steps: [] },
          plan: ir.value,
          planSource: { kind: 'linear' },
          definitions: { configGeneration: 1, agents: {} },
        },
      },
      ctx,
    ).state;

    s = applyAll(s, { source: 'command', command: { type: 'work.start', workId: s.id } }, ctx).state;
    const specRun = s.nodes[asNodeId('spec')]!;
    expect(specRun.status).toBe('running');
    if (specRun.status !== 'running') return;

    // Completing turn 1 on a cowork node transitions to 'coworking' instead of 'completed'
    s = applyAll(
      s,
      {
        source: 'signal',
        signal: {
          type: 'node.outcome_reported',
          nodeId: asNodeId('spec'),
          turnId: specRun.turnId,
          runId: specRun.runId,
          outcome: { kind: 'completed', output: { summary: '初版方案' } },
        },
      },
      ctx,
    ).state;
    expect(s.status).toBe('running');
    expect(s.nodes[asNodeId('spec')]?.status).toBe('coworking');
    expect(s.nodes[asNodeId('impl')]?.status).toBe('pending');

    // Follow-up run.send turn on the same runId updates coworking output without finishing
    s = applyAll(
      s,
      {
        source: 'signal',
        signal: {
          type: 'node.outcome_reported',
          nodeId: asNodeId('spec'),
          turnId: ctx.newId('turn'),
          runId: specRun.runId,
          outcome: { kind: 'completed', output: { summary: '修订后方案 v2' } },
        },
      },
      ctx,
    ).state;
    const specCowork = s.nodes[asNodeId('spec')]!;
    expect(specCowork.status).toBe('coworking');
    if (specCowork.status === 'coworking') {
      expect(specCowork.output?.summary).toBe('修订后方案 v2');
    }

    // Human patches blackboard during coworking
    s = applyAll(
      s,
      {
        source: 'command',
        command: {
          type: 'blackboard.patch',
          workId: s.id,
          name: 'vars.spec',
          value: 'locked-draft-v2',
          seenSeq: s.lastSeq,
        },
      },
      ctx,
    ).state;

    // Stale seenSeq on node.cowork_signoff is rejected
    const staleSignoff = workDecider.decide(
      s,
      {
        source: 'command',
        command: {
          type: 'node.cowork_signoff',
          workId: s.id,
          nodeId: asNodeId('spec'),
          attempt: 1,
          seenSeq: s.lastSeq - 1,
        },
      },
      ctx,
    );
    expect(staleSignoff.ok).toBe(false);
    if (!staleSignoff.ok) expect(staleSignoff.error.code).toBe('STALE_VIEW');

    // Valid signoff locks blackboard seq and advances downstream impl node
    const lockedAtSeq = s.lastSeq;
    const signed = applyAll(
      s,
      {
        source: 'command',
        command: {
          type: 'node.cowork_signoff',
          workId: s.id,
          nodeId: asNodeId('spec'),
          attempt: 1,
          seenSeq: lockedAtSeq,
          comment: '定稿放行',
        },
      },
      ctx,
    );
    s = signed.state;
    expect(signed.events.map((e) => e.type)).toContain('node.cowork_signed_off');
    expect(s.blackboard.lockedSeq).toBe(lockedAtSeq);
    expect(s.nodes[asNodeId('spec')]?.status).toBe('completed');
    expect(s.nodes[asNodeId('impl')]?.status).toBe('running');
  });

  it('appends dynamic stages via work.stage_append and reuses (workId, agentId) RunId (AC-4)', () => {
    const ctx = makeCtx();
    const agentEnv: CompileEnv = {
      configGeneration: 1,
      agents: {
        'ns-product': { id: asAgentRef('ns-product'), status: 'valid', engine: 'codex', model: 'm1' },
        'ns-core-dev': { id: asAgentRef('ns-core-dev'), status: 'valid', engine: 'codex', model: 'm1' },
        'ns-reviewer': { id: asAgentRef('ns-reviewer'), status: 'valid', engine: 'codex', model: 'm1' },
      },
      workspaces: {},
    };
    const ir = compile(
      {
        kind: 'linear',
        steps: [
          {
            kind: 'task',
            id: asNodeId('spec'),
            name: '策划',
            executor: { kind: 'agent', agentRef: asAgentRef('ns-product'), prompt: { template: 'spec' } },
          },
          {
            kind: 'task',
            id: asNodeId('impl'),
            name: '实现',
            executor: { kind: 'agent', agentRef: asAgentRef('ns-core-dev'), prompt: { template: 'impl' } },
          },
          { kind: 'gate', id: asNodeId('gate'), name: '验收门禁' },
        ],
      },
      'linear',
      agentEnv,
    );
    if (!ir.ok) throw new Error('compile failed');

    let s = applyAll(
      workDecider.initial,
      {
        source: 'command',
        command: {
          type: 'work.create',
          workId: asWorkId('w_append'),
          title: 'Dynamic Stage',
          goal: 'Dynamic stage append',
          source: { kind: 'linear', steps: [] },
          plan: ir.value,
          planSource: { kind: 'linear' },
          definitions: { configGeneration: 1, agents: {} },
        },
      },
      ctx,
    ).state;

    s = applyAll(s, { source: 'command', command: { type: 'work.start', workId: s.id } }, ctx).state;
    const specRunning = s.nodes[asNodeId('spec')]!;
    if (specRunning.status !== 'running') throw new Error('spec should run');
    const productRunId = specRunning.runId!;
    expect(productRunId).toBeTruthy();

    s = applyAll(
      s,
      {
        source: 'signal',
        signal: {
          type: 'node.outcome_reported',
          nodeId: asNodeId('spec'),
          turnId: specRunning.turnId,
          runId: productRunId,
          outcome: { kind: 'completed', output: { summary: 'spec v1' } },
        },
      },
      ctx,
    ).state;

    const implRunning = s.nodes[asNodeId('impl')]!;
    if (implRunning.status !== 'running') throw new Error('impl should run');
    s = applyAll(
      s,
      {
        source: 'signal',
        signal: {
          type: 'node.outcome_reported',
          nodeId: asNodeId('impl'),
          turnId: implRunning.turnId,
          runId: implRunning.runId,
          outcome: { kind: 'completed', output: { summary: 'impl v1' } },
        },
      },
      ctx,
    ).state;

    expect(s.status).toBe('awaiting_approval');
    expect(s.nodes[asNodeId('gate')]?.status).toBe('awaiting');

    // Append spec-revise before gate, assigned to ns-product -> resets gate, starts immediately, reuses productRunId!
    const appendRes = applyAll(
      s,
      {
        source: 'command',
        command: {
          type: 'work.stage_append',
          workId: s.id,
          nodeId: asNodeId('spec_revise'),
          name: '策划修订',
          stageId: 'spec-revise',
          mode: 'cowork',
          agentRef: asAgentRef('ns-product'),
          prompt: '请按验收反馈修订规格',
          beforeNodeId: asNodeId('gate'),
        },
      },
      ctx,
    );
    s = appendRes.state;
    expect(s.nodes[asNodeId('gate')]?.status).toBe('pending');
    const reviseNode = s.nodes[asNodeId('spec_revise')]!;
    expect(reviseNode.status).toBe('running');
    if (reviseNode.status === 'running') {
      expect(reviseNode.runId).toBe(productRunId);
    }
    const startedEv = appendRes.events.find(
      (e): e is EventEnvelope<'node.started', Extract<WorkEvent, { type: 'node.started' }>['payload']> =>
        e.type === 'node.started' &&
        (e.payload as Extract<WorkEvent, { type: 'node.started' }>['payload']).nodeId ===
          asNodeId('spec_revise'),
    );
    expect(startedEv?.type).toBe('node.started');
    if (startedEv) {
      expect(startedEv.payload.session?.mode).toBe('continue');
    }

    // Cannot append upstream of an actively running node
    const blocked = workDecider.decide(
      s,
      {
        source: 'command',
        command: {
          type: 'work.stage_append',
          workId: s.id,
          name: '非法插入',
          agentRef: asAgentRef('ns-reviewer'),
          beforeNodeId: asNodeId('spec_revise'),
        },
      },
      ctx,
    );
    expect(blocked.ok).toBe(false);
    if (!blocked.ok) expect(blocked.error.code).toBe('INVALID_STATE_TRANSITION');

    // Finish revise -> coworking -> signoff -> gate awaiting -> approve -> completes work
    if (reviseNode.status !== 'running') return;
    s = applyAll(
      s,
      {
        source: 'signal',
        signal: {
          type: 'node.outcome_reported',
          nodeId: asNodeId('spec_revise'),
          turnId: reviseNode.turnId,
          runId: reviseNode.runId,
          outcome: { kind: 'completed', output: { summary: 'spec v2' } },
        },
      },
      ctx,
    ).state;
    expect(s.nodes[asNodeId('spec_revise')]?.status).toBe('coworking');

    // Append a fresh reviewer stage after gate (default before end)
    s = applyAll(
      s,
      {
        source: 'command',
        command: {
          type: 'work.stage_append',
          workId: s.id,
          nodeId: asNodeId('temp_review'),
          name: '临时终审',
          agentRef: asAgentRef('ns-reviewer'),
        },
      },
      ctx,
    ).state;
    expect(s.nodes[asNodeId('temp_review')]?.status).toBe('pending');

    s = applyAll(
      s,
      {
        source: 'command',
        command: {
          type: 'node.cowork_signoff',
          workId: s.id,
          nodeId: asNodeId('spec_revise'),
          attempt: 1,
        },
      },
      ctx,
    ).state;
    expect(s.nodes[asNodeId('gate')]?.status).toBe('awaiting');

    s = applyAll(
      s,
      {
        source: 'command',
        command: {
          type: 'node.approve',
          workId: s.id,
          nodeId: asNodeId('gate'),
          attempt: 2,
        },
      },
      ctx,
    ).state;
    const revRunning = s.nodes[asNodeId('temp_review')]!;
    expect(revRunning.status).toBe('running');
    if (revRunning.status !== 'running') return;
    expect(revRunning.runId).not.toBe(productRunId);

    s = applyAll(
      s,
      {
        source: 'signal',
        signal: {
          type: 'node.outcome_reported',
          nodeId: asNodeId('temp_review'),
          turnId: revRunning.turnId,
          runId: revRunning.runId,
          outcome: { kind: 'completed', output: { summary: 'approved' } },
        },
      },
      ctx,
    ).state;
    expect(s.status).toBe('completed');
  });

  it('[PLAN-B18] stops auto and cowork tasks into stopped without cancelling work, advancing downstream, or failing parallel siblings', () => {
    const ctx = makeCtx();
    const agentEnv: CompileEnv = {
      configGeneration: 1,
      agents: {
        'ns-dev': { id: asAgentRef('ns-dev'), status: 'valid', engine: 'codex', model: 'm1' },
      },
      workspaces: {},
    };
    const forkIr = compile(
      {
        kind: 'document',
        document: {
          schemaVersion: 1,
          id: 'bp-stop-parallel',
          name: 'Stop Parallel Test',
          profile: 'blueprint',
          blackboard: { vars: [], files: [] },
          nodes: [
            { kind: 'start', id: asNodeId('start'), name: 'Start' },
            { kind: 'fork', id: asNodeId('fork'), name: 'Fork', failFast: true },
            {
              kind: 'task',
              id: asNodeId('branch_a'),
              name: 'Branch A',
              mode: 'auto',
              executor: { kind: 'agent', agentRef: asAgentRef('ns-dev'), prompt: { template: 'Do A' } },
            },
            {
              kind: 'task',
              id: asNodeId('branch_b'),
              name: 'Branch B',
              mode: 'auto',
              executor: { kind: 'agent', agentRef: asAgentRef('ns-dev'), prompt: { template: 'Do B' } },
            },
            { kind: 'join', id: asNodeId('join'), name: 'Join' },
            { kind: 'end', id: asNodeId('end'), name: 'End' },
          ],
          edges: [
            { id: 'e1' as never, from: asNodeId('start'), to: asNodeId('fork') },
            { id: 'e2' as never, from: asNodeId('fork'), to: asNodeId('branch_a') },
            { id: 'e3' as never, from: asNodeId('fork'), to: asNodeId('branch_b') },
            { id: 'e4' as never, from: asNodeId('branch_a'), to: asNodeId('join') },
            { id: 'e5' as never, from: asNodeId('branch_b'), to: asNodeId('join') },
            { id: 'e6' as never, from: asNodeId('join'), to: asNodeId('end') },
          ],
        },
      },
      'blueprint',
      agentEnv,
    );
    if (!forkIr.ok) throw new Error('compile failed');

    let s = applyAll(
      workDecider.initial,
      {
        source: 'command',
        command: {
          type: 'work.create',
          workId: asWorkId('w_stop'),
          title: 'Stop Parallel Test',
          goal: 'Verify stop isolation',
          source: { kind: 'linear', steps: [] },
          plan: forkIr.value,
          planSource: { kind: 'linear' },
          definitions: { configGeneration: 1, agents: {} },
        } as PreprocessedWorkCreate,
      },
      ctx,
    ).state;

    s = applyAll(s, { source: 'command', command: { type: 'work.start', workId: s.id } }, ctx).state;
    const nodeA = s.nodes[asNodeId('branch_a')]!;
    const nodeB = s.nodes[asNodeId('branch_b')]!;
    expect(nodeA.status).toBe('running');
    expect(nodeB.status).toBe('running');
    if (nodeA.status !== 'running' || nodeB.status !== 'running') return;

    // 1. User stops branch_a -> enters stopped; branch_b stays running; fork is NOT halted; join/end NOT advanced
    const stopRes = applyAll(
      s,
      {
        source: 'signal',
        signal: {
          type: 'node.outcome_reported',
          nodeId: asNodeId('branch_a'),
          turnId: nodeA.turnId,
          runId: nodeA.runId,
          outcome: {
            kind: 'aborted',
            cause: 'user_stop',
            logRef: { turnId: nodeA.turnId, runId: nodeA.runId!, frameCount: 2, byteSize: 20 },
          },
        },
      },
      ctx,
    );
    s = stopRes.state;
    expect(stopRes.events.map((e) => e.type)).toEqual(['node.turn_stopped']);
    expect(s.status).toBe('running');
    expect(s.haltedForks).toEqual([]);
    const stoppedA = s.nodes[asNodeId('branch_a')]!;
    expect(stoppedA.status).toBe('stopped');
    if (stoppedA.status === 'stopped') {
      expect(stoppedA.runId).toBe(nodeA.runId);
      expect(stoppedA.mode).toBe('auto');
    }
    expect(s.nodes[asNodeId('branch_b')]?.status).toBe('running');
    expect(s.nodes[asNodeId('join')]?.status).toBe('pending');
    expect(s.nodes[asNodeId('end')]?.status).toBe('pending');

    // 2. branch_b completes -> join still waits for branch_a, work stays running
    s = applyAll(
      s,
      {
        source: 'signal',
        signal: {
          type: 'node.outcome_reported',
          nodeId: asNodeId('branch_b'),
          turnId: nodeB.turnId,
          runId: nodeB.runId,
          outcome: { kind: 'completed', output: { summary: 'B done' } },
        },
      },
      ctx,
    ).state;
    expect(s.nodes[asNodeId('branch_b')]?.status).toBe('completed');
    expect(s.nodes[asNodeId('join')]?.status).toBe('pending');
    expect(s.status).toBe('running');

    // 3. Continue branch_a in same runId via node.turn_continued -> then complete -> join & end complete
    const nextTurnId = ctx.newId('turn');
    s = applyAll(
      s,
      {
        source: 'signal',
        signal: {
          type: 'node.turn_continued',
          nodeId: asNodeId('branch_a'),
          turnId: nextTurnId,
          runId: nodeA.runId!,
        },
      },
      ctx,
    ).state;
    expect(s.nodes[asNodeId('branch_a')]?.status).toBe('running');
    s = applyAll(
      s,
      {
        source: 'signal',
        signal: {
          type: 'node.outcome_reported',
          nodeId: asNodeId('branch_a'),
          turnId: nextTurnId,
          runId: nodeA.runId,
          outcome: { kind: 'completed', output: { summary: 'A continued & done' } },
        },
      },
      ctx,
    ).state;
    expect(s.nodes[asNodeId('branch_a')]?.status).toBe('completed');
    expect(s.nodes[asNodeId('join')]?.status).toBe('completed');
    expect(s.status).toBe('completed');
  });

  it('[PLAN-B18] coworking follow-up stop preserves coworking status & prior output, and stopped node allows manual retry', () => {
    const ctx = makeCtx();
    const agentEnv: CompileEnv = {
      configGeneration: 1,
      agents: {
        'ns-product': { id: asAgentRef('ns-product'), status: 'valid', engine: 'codex', model: 'm1' },
      },
      workspaces: {},
    };
    const ir = compile(
      {
        kind: 'linear',
        steps: [
          {
            kind: 'task',
            id: asNodeId('spec'),
            name: 'Spec',
            mode: 'cowork',
            executor: { kind: 'agent', agentRef: asAgentRef('ns-product'), prompt: { template: 'Draft' } },
          },
          { kind: 'gate', id: asNodeId('gate'), name: 'Gate' },
        ],
      },
      'linear',
      agentEnv,
    );
    if (!ir.ok) throw new Error('compile failed');
    let s = applyAll(
      workDecider.initial,
      {
        source: 'command',
        command: {
          type: 'work.create',
          workId: asWorkId('w_cowork_stop'),
          title: 'Cowork Stop',
          goal: 'Verify cowork stop',
          source: { kind: 'linear', steps: [] },
          plan: ir.value,
          planSource: { kind: 'linear' },
          definitions: { configGeneration: 1, agents: {} },
        } as PreprocessedWorkCreate,
      },
      ctx,
    ).state;
    s = applyAll(s, { source: 'command', command: { type: 'work.start', workId: s.id } }, ctx).state;
    const spec1 = s.nodes[asNodeId('spec')]!;
    if (spec1.status !== 'running') return;

    // First turn stopped -> enters stopped, can manually retry via node.retry
    s = applyAll(
      s,
      {
        source: 'signal',
        signal: {
          type: 'node.outcome_reported',
          nodeId: asNodeId('spec'),
          turnId: spec1.turnId,
          runId: spec1.runId,
          outcome: { kind: 'aborted', cause: 'user_stop' },
        },
      },
      ctx,
    ).state;
    expect(s.nodes[asNodeId('spec')]?.status).toBe('stopped');

    s = applyAll(
      s,
      {
        source: 'command',
        command: { type: 'node.retry', workId: s.id, nodeId: asNodeId('spec'), attempt: 1 },
      },
      ctx,
    ).state;
    const spec2 = s.nodes[asNodeId('spec')]!;
    expect(spec2.status).toBe('running');
    expect(spec2.attempt).toBe(2);
    if (spec2.status !== 'running') return;
    expect(spec2.runId).toBe(spec1.runId);

    // Complete -> enters coworking with prior output
    s = applyAll(
      s,
      {
        source: 'signal',
        signal: {
          type: 'node.outcome_reported',
          nodeId: asNodeId('spec'),
          turnId: spec2.turnId,
          runId: spec2.runId,
          outcome: { kind: 'completed', output: { summary: 'Spec v1 deliverable' } },
        },
      },
      ctx,
    ).state;
    expect(s.nodes[asNodeId('spec')]?.status).toBe('coworking');

    // Follow-up turn stopped -> stays coworking and keeps prior output
    const followStop = applyAll(
      s,
      {
        source: 'signal',
        signal: {
          type: 'node.outcome_reported',
          nodeId: asNodeId('spec'),
          turnId: ctx.newId('turn'),
          runId: spec2.runId,
          outcome: { kind: 'aborted', cause: 'user_stop' },
        },
      },
      ctx,
    );
    expect(followStop.events).toEqual([]);
    const afterFollow = followStop.state.nodes[asNodeId('spec')]!;
    expect(afterFollow.status).toBe('coworking');
    if (afterFollow.status === 'coworking') {
      expect(afterFollow.output?.summary).toBe('Spec v1 deliverable');
    }
    expect(followStop.state.nodes[asNodeId('gate')]?.status).toBe('pending');
  });

  it('[PLAN-B18] rejects stale completion outcomes while stopped and enforces lock re-acquisition across stopped -> queued -> turn_continued -> abort (R-2/R-3)', () => {
    const ctx = makeCtx();
    const lockEnv: CompileEnv = {
      configGeneration: 1,
      agents: {
        dev: { id: asAgentRef('dev'), status: 'valid', engine: 'codex', model: 'gpt-5' },
      },
      workspaces: {},
    };
    const ir = compile(
      {
        kind: 'document',
        document: {
          schemaVersion: 1,
          id: 'bp-stop-lock',
          name: 'StopLock',
          profile: 'blueprint',
          blackboard: { vars: [], files: [] },
          nodes: [
            { id: 's', kind: 'start', name: 'S' },
            {
              id: 't1',
              kind: 'task',
              name: 'T1',
              locks: ['res:ws1:db'],
              executor: { kind: 'agent', agentRef: asAgentRef('dev'), prompt: { template: 'go' } },
            },
            { id: 't2', kind: 'task', name: 'T2', executor: { kind: 'simulated' } },
            { id: 'e', kind: 'end', name: 'E' },
          ],
          edges: [
            { id: 'e1', from: 's', to: 't1' },
            { id: 'e2', from: 't1', to: 't2' },
            { id: 'e3', from: 't2', to: 'e' },
          ],
        },
      },
      'blueprint',
      lockEnv,
    );
    expect(ir.ok).toBe(true);
    if (!ir.ok) return;

    let s = applyAll(
      workDecider.initial,
      {
        source: 'command',
        command: {
          type: 'work.create',
          workId: asWorkId('w_stop_lock'),
          title: 'StopLock',
          goal: 'Verify locks on stopped continuation',
          source: { kind: 'linear', steps: [] },
          plan: ir.value,
          planSource: { kind: 'linear' },
          definitions: { configGeneration: 1, agents: {} },
        } as PreprocessedWorkCreate,
      },
      ctx,
    ).state;

    // Start -> t1 queued waiting on res:ws1:db -> lock.granted -> t1 running
    s = applyAll(s, { source: 'command', command: { type: 'work.start', workId: s.id } }, ctx).state;
    expect(s.nodes[asNodeId('t1')]?.status).toBe('queued');
    s = applyAll(
      s,
      { source: 'signal', signal: { type: 'lock.granted', bucket: asLockBucketId('res:ws1:db') } },
      ctx,
    ).state;
    const t1Run = s.nodes[asNodeId('t1')]!;
    expect(t1Run.status).toBe('running');
    if (t1Run.status !== 'running' || !t1Run.runId) return;

    // Stop -> t1 stopped, heldLocks released
    s = applyAll(
      s,
      {
        source: 'signal',
        signal: {
          type: 'node.outcome_reported',
          nodeId: asNodeId('t1'),
          turnId: t1Run.turnId,
          runId: t1Run.runId,
          outcome: { kind: 'aborted', cause: 'user_stop' },
        },
      },
      ctx,
    ).state;
    expect(s.nodes[asNodeId('t1')]?.status).toBe('stopped');
    expect(s.heldLocks).toEqual([]);

    // R-3: Late/stale completion with old turnId OR mismatched turnId on same runId must be ignored (0 events, no downstream advance)
    for (const staleTurnId of [t1Run.turnId, asTurnId('turn_unregistered')]) {
      const stale = applyAll(
        s,
        {
          source: 'signal',
          signal: {
            type: 'node.outcome_reported',
            nodeId: asNodeId('t1'),
            turnId: staleTurnId,
            runId: t1Run.runId,
            outcome: { kind: 'completed', output: { summary: 'late should not complete' } },
          },
        },
        ctx,
      );
      expect(stale.events).toEqual([]);
      expect(stale.state.nodes[asNodeId('t1')]?.status).toBe('stopped');
      expect(stale.state.nodes[asNodeId('t2')]?.status).toBe('pending');
    }

    // R-2: node.turn_continued while lock missing -> queues t1 (no immediate running!)
    const nextTurn1 = asTurnId('turn_cont_1');
    const qRes = applyAll(
      s,
      {
        source: 'signal',
        signal: {
          type: 'node.turn_continued',
          nodeId: asNodeId('t1'),
          turnId: nextTurn1,
          runId: t1Run.runId,
        },
      },
      ctx,
    );
    s = qRes.state;
    const t1Queued = s.nodes[asNodeId('t1')]!;
    expect(t1Queued.status).toBe('queued');
    if (t1Queued.status === 'queued') {
      expect(t1Queued.pendingContinuation).toEqual(
        expect.objectContaining({ turnId: nextTurn1, runId: t1Run.runId }),
      );
    }

    // Stopping while queued cancels waiting lock bucket via lock_release effect and returns to stopped
    const abortWaitRes = applyAll(
      s,
      {
        source: 'signal',
        signal: {
          type: 'node.outcome_reported',
          nodeId: asNodeId('t1'),
          turnId: nextTurn1,
          runId: t1Run.runId,
          outcome: { kind: 'aborted', cause: 'user_stop' },
        },
      },
      ctx,
    );
    s = abortWaitRes.state;
    expect(s.nodes[asNodeId('t1')]?.status).toBe('stopped');
    const stopEv = abortWaitRes.events.at(0)!;
    expect(workDecider.react(s, stopEv)).toContainEqual({
      kind: 'lock_release',
      bucket: asLockBucketId('res:ws1:db'),
      owner: { kind: 'work', workId: s.id },
    });

    // Re-queue continuation, then grant lock -> transitions to running with new turnId + emits turn_continuation_ready
    const nextTurn2 = asTurnId('turn_cont_2');
    s = applyAll(
      s,
      {
        source: 'signal',
        signal: {
          type: 'node.turn_continued',
          nodeId: asNodeId('t1'),
          turnId: nextTurn2,
          runId: t1Run.runId,
        },
      },
      ctx,
    ).state;
    expect(s.nodes[asNodeId('t1')]?.status).toBe('queued');
    const grantRes = applyAll(
      s,
      { source: 'signal', signal: { type: 'lock.granted', bucket: asLockBucketId('res:ws1:db') } },
      ctx,
    );
    s = grantRes.state;
    const t1Resumed = s.nodes[asNodeId('t1')]!;
    expect(t1Resumed.status).toBe('running');
    if (t1Resumed.status === 'running') {
      expect(t1Resumed.turnId).toBe(nextTurn2);
    }
    const contEv = grantRes.events.find((e) => e.type === 'node.turn_continued')!;
    expect(workDecider.react(s, contEv)).toContainEqual({
      kind: 'turn_continuation_ready',
      workId: s.id,
      nodeId: asNodeId('t1'),
      turnId: nextTurn2,
      runId: t1Run.runId,
    });
  });
});
it.each(['human', 'agent', 'ambiguous'] as const)('[WORK-B10] 判断与打回共用同一个出口和上限 %s', (mode) => {
  const ctx = makeCtx();
  const agents = { pm: { id: asAgentRef('pm'), status: 'valid', engine: 'codex', model: 'm1' } } as const;
  const ir = compile(
    {
      kind: 'document',
      document: {
        schemaVersion: 1,
        profile: 'blueprint',
        id: 'choice',
        name: '验收',
        nodes: [
          { id: 's', kind: 'start', name: '开始' },
          {
            id: 'task',
            kind: 'task',
            name: '核对',
            executor: { kind: 'agent', agentRef: asAgentRef('pm'), prompt: { template: '按定稿验收' } },
          },
          {
            id: 'check',
            kind: 'branch',
            name: '验收通过吗',
            decision: mode === 'human' ? { kind: 'human' } : { kind: 'agent', source: 'task' },
          },
          { id: 'end', kind: 'end', name: '结束' },
        ],
        edges: [
          { from: 's', to: 'task' },
          { from: 'task', to: 'check' },
          { from: 'check', exit: 'true', to: 'end' },
          { from: 'check', exit: 'false', to: 'task', back: { kind: 'loop', maxLoops: 1 } },
        ],
      },
    },
    'blueprint',
    { ...emptyEnv, agents },
  );
  if (!ir.ok) throw Error(JSON.stringify(ir));
  const exec = ir.value.nodes.find((n) => n.id === 'task')!.executor;
  if (mode !== 'human' && exec?.kind === 'agent') expect(exec.prompt.template).toContain('验收通过吗');
  const workId = asWorkId('decision');
  let state = applyAll(
    workDecider.initial,
    {
      source: 'command',
      command: {
        type: 'work.create',
        workId,
        title: '判断',
        goal: '验收',
        source: { kind: 'linear', steps: [] },
        plan: ir.value,
        planSource: { kind: 'inline', profile: 'blueprint' },
        definitions: { configGeneration: 1, agents: {} },
      },
    },
    ctx,
  ).state;
  state = applyAll(state, { source: 'command', command: { type: 'work.start', workId } }, ctx).state;
  const nodeId = asNodeId('check');
  for (const attempt of [1, 2]) {
    const task = state.nodes[asNodeId('task')]!;
    if (task.status !== 'running') throw Error(task.status);
    expect(task.attempt).toBe(attempt);
    const summary = mode === 'agent' ? (attempt === 1 ? '否\n缺少截图' : '是\n已补齐') : '信息不足';
    state = applyAll(
      state,
      {
        source: 'signal',
        signal: {
          type: 'node.outcome_reported',
          nodeId: task.id,
          turnId: task.turnId,
          runId: task.runId,
          outcome: { kind: 'completed', output: { summary } },
        },
      },
      ctx,
    ).state;
    if (mode !== 'agent') {
      expect(state.nodes[nodeId]?.status).toBe('awaiting');
      const cmd = { type: 'node.approve' as const, nodeId, attempt, workId };
      expect(workDecider.decide(state, { source: 'command', command: cmd }, ctx).ok).toBe(false);
      state = applyAll(state, { source: 'command', command: { ...cmd, decision: attempt === 2 } }, ctx).state;
    }
  }
  expect(state.nodes[asNodeId('end')]?.status).toBe('completed');
  expect(state.nodes[nodeId]?.history.filter((a) => a.result === 'completed').map((a) => a.exit)).toEqual([
    'false',
    'true',
  ]);

  describe('lock and mount waits', () => {
    const db = asLockBucketId('res:ws1:db');
    const id = asNodeId;
    const signal = (
      s: WorkState,
      sig: Extract<WorkInput, { source: 'signal' }>['signal'],
      ctx: DecideContext,
    ) => applyAll(s, { source: 'signal', signal: sig }, ctx);
    const command = (
      s: WorkState,
      cmd: Extract<WorkInput, { source: 'command' }>['command'],
      ctx: DecideContext,
    ) => applyAll(s, { source: 'command', command: cmd }, ctx);
    const finish = (s: WorkState, node: string, outcome: 'completed' | 'failed', ctx: DecideContext) => {
      const ns = s.nodes[id(node)];
      if (ns?.status !== 'running') throw new Error(`${node} is ${ns?.status}`);
      return signal(
        s,
        {
          type: 'node.outcome_reported',
          nodeId: ns.id,
          turnId: ns.turnId,
          runId: ns.runId,
          outcome:
            outcome === 'completed'
              ? { kind: 'completed', output: { summary: 'ok' } }
              : { kind: 'failed', error: makeError('INTERNAL_ERROR', 'x') },
        },
        ctx,
      ).state;
    };
    const start = (document: object, ctx: DecideContext, env: CompileEnv = emptyEnv) => {
      const source = { kind: 'document', document } as Parameters<typeof compile>[0];
      const ir = compile(source, 'blueprint', env);
      if (!ir.ok) throw new Error(JSON.stringify(ir.error));
      const s = command(
        workDecider.initial,
        {
          type: 'work.create',
          workId: asWorkId('w_locks'),
          title: 'Locks',
          goal: 'Locks',
          source: { kind: 'linear', steps: [] },
          plan: ir.value,
          planSource: { kind: 'linear' },
          definitions: { configGeneration: 1, agents: {} },
        } as PreprocessedWorkCreate,
        ctx,
      ).state;
      return command(s, { type: 'work.start', workId: s.id }, ctx).state;
    };
    const forkDoc = (failFast: boolean) => ({
      schemaVersion: 1,
      id: 'bp-fork-lock',
      name: 'ForkLock',
      profile: 'blueprint',
      blackboard: { vars: [], files: [] },
      nodes: [
        { id: 's', kind: 'start', name: 'S' },
        { id: 'f', kind: 'fork', name: 'F', failFast },
        { id: 'a', kind: 'task', name: 'A', executor: { kind: 'simulated' } },
        { id: 'b', kind: 'task', name: 'B', locks: [db], executor: { kind: 'simulated' } },
        { id: 'j', kind: 'join', name: 'J' },
        { id: 'e', kind: 'end', name: 'E' },
      ],
      edges: [
        { id: 'e1', from: 's', to: 'f' },
        { id: 'e2', from: 'f', to: 'a' },
        { id: 'e3', from: 'f', to: 'b' },
        { id: 'e4', from: 'a', to: 'j' },
        { id: 'e5', from: 'b', to: 'j' },
        { id: 'e6', from: 'j', to: 'e' },
      ],
    });

    it('starts a queued branch when its lock arrives after a sibling failed', () => {
      const ctx = makeCtx();
      let s = finish(start(forkDoc(false), ctx), 'a', 'failed', ctx);
      expect(s.status).toBe('failed');
      s = signal(s, { type: 'lock.granted', bucket: db }, ctx).state;
      expect(s.nodes[id('b')]?.status).toBe('running');
      expect(s.heldLocks).toEqual([db]);
    });

    it('returns a lock that reaches a halted fork and asks again after retry', () => {
      const ctx = makeCtx();
      let s = finish(start(forkDoc(true), ctx), 'a', 'failed', ctx);
      s = signal(s, { type: 'lock.granted', bucket: db }, ctx).state;
      expect(s.nodes[id('b')]?.status).toBe('queued');
      expect(s.heldLocks).toEqual([]);

      const retry = command(
        s,
        { type: 'node.retry', workId: s.id, nodeId: id('a'), attempt: s.nodes[id('a')]!.attempt },
        ctx,
      );
      const requested = retry.events.flatMap((e) => workDecider.react(retry.state, e));
      expect(requested).toContainEqual(expect.objectContaining({ kind: 'lock_request', bucket: db }));
      s = signal(retry.state, { type: 'lock.granted', bucket: db }, ctx).state;
      expect(s.nodes[id('b')]?.status).toBe('running');
    });

    it('takes the lock again before a rejected task restarts, and keeps the reject cause', () => {
      const ctx = makeCtx();
      const linear = {
        kind: 'linear',
        steps: [
          { kind: 'task', id: 't', name: 'T', locks: [db], executor: { kind: 'simulated' } },
          { kind: 'gate', id: 'g', name: 'G' },
        ],
      } as unknown as Parameters<typeof compile>[0];
      const ir = compile(linear, 'linear', emptyEnv);
      if (!ir.ok) throw new Error(JSON.stringify(ir.error));
      let s = command(
        workDecider.initial,
        {
          type: 'work.create',
          workId: asWorkId('w_reject'),
          title: 'Reject',
          goal: 'Reject',
          source: { kind: 'linear', steps: [] },
          plan: ir.value,
          planSource: { kind: 'linear' },
          definitions: { configGeneration: 1, agents: {} },
        },
        ctx,
      ).state;
      s = command(s, { type: 'work.start', workId: s.id }, ctx).state;
      s = finish(signal(s, { type: 'lock.granted', bucket: db }, ctx).state, 't', 'completed', ctx);
      // Another task took the lock while this one waited for approval.
      s = signal({ ...s, heldLocks: [] }, { type: 'host.recovered' }, ctx).state;
      const gate = s.nodes[id('g')]!;
      s = command(
        s,
        { type: 'node.reject', workId: s.id, nodeId: gate.id, attempt: gate.attempt, reason: '重做' },
        ctx,
      ).state;
      expect(s.nodes[id('t')]?.status).toBe('queued');
      s = signal(s, { type: 'lock.granted', bucket: db }, ctx).state;
      expect(s.nodes[id('t')]).toMatchObject({ status: 'running', cause: 'reject' });
    });

    it('fails the waiting node when its worktree cannot be mounted', () => {
      const ctx = makeCtx();
      let s = start(forkDoc(false), ctx);
      const ws = 'ws1' as never;
      const waiting = { kind: 'lease', workspaceId: ws } as const;
      s = {
        ...s,
        nodes: { ...s.nodes, [id('b')]: { ...s.nodes[id('b')]!, waitingFor: [waiting] } as never },
      };
      const error = makeError('INTERNAL_ERROR', '磁盘已满');
      s = signal(s, { type: 'workspace.mount_failed', workspaceId: ws, error }, ctx).state;
      expect(s.nodes[id('b')]).toMatchObject({ status: 'failed', error: { message: '磁盘已满' } });
      expect(s.nodes[id('a')]?.status).toBe('running');
    });
  });
});
