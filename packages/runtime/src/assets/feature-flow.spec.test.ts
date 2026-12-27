import { readFileSync } from 'node:fs';
import { compile, type WorkInput, workDecider } from '@nan-studio/core';
import { asAgentRef, asWorkId, type FlowDocument, type IdKind, type IdOf } from '@nan-studio/protocol';
import { describe, expect, it } from 'vitest';

const document: FlowDocument = JSON.parse(
  readFileSync(new URL('../../../../.ns/flows/ns-feature-auto.json', import.meta.url), 'utf8'),
);
const agents = Object.fromEntries(
  document.nodes.flatMap((n) =>
    n.executor?.kind === 'agent'
      ? [
          [
            n.executor.agentRef,
            { id: n.executor.agentRef, status: 'valid' as const, engine: 'codex' as const },
          ],
        ]
      : [],
  ),
);
const source = { kind: 'document', document } as const;
const result = compile(source, 'blueprint', { configGeneration: 1, agents, workspaces: {} });
if (!result.ok) throw Error(JSON.stringify(result.error));
const plan = result.value;
const approve = 'VERDICT: APPROVE';
const reject = 'VERDICT: REJECT';
function run(
  arch: string,
  answers: Record<string, string | null> = {},
  inputs: Record<string, string[]> = {},
  approveManual = false,
  timing: {
    advance?: Record<string, number>;
    parallel?: string[][];
    codeFirst?: boolean;
    approveExtensions?: number;
  } = {},
) {
  let seq = 0;
  const ctx = { nowMs: 1, newId: <K extends IdKind>(k: K) => (k + ++seq) as IdOf<K> };
  let state = workDecider.initial;
  const workId = asWorkId('feature');
  function apply(input: WorkInput) {
    const r = workDecider.decide(state, input, ctx);
    if (!r.ok) throw Error(r.error.message);
    for (const event of r.value) {
      state = workDecider.evolve(state, event);
      for (const effect of workDecider.react(state, event)) {
        if (effect.kind === 'request_turn')
          inputs[effect.nodeId] = Object.values(effect.input.inputs).flatMap((v) =>
            v.kind === 'output' ? [v.nodeId] : [],
          );
      }
    }
  }
  apply({
    source: 'command',
    command: {
      type: 'work.create',
      workId,
      title: 'feature',
      goal: 'feature',
      source,
      plan,
      planSource: { kind: 'inline', profile: 'blueprint' },
      definitions: { configGeneration: 1, agents: {} },
    },
  });
  apply({ source: 'command', command: { type: 'work.start', workId } });
  const steps: string[] = [];
  for (let i = 0; i < plan.nodes.length; i++) {
    const running = Object.values(state.nodes).filter((n) => n.status === 'running');
    if (running.length > 1) timing.parallel?.push(running.map((n) => n.id));
    const n = (timing.codeFirst && running.find((node) => node.id.startsWith('code_recheck'))) || running[0];
    if (state.status === 'awaiting_approval') {
      const gate = Object.values(state.nodes).find((x) => x.status === 'awaiting');
      if (!gate) throw Error('Expected a manual gate');
      steps.push(gate.id);
      if (gate.id === 'manual') {
        if (!approveManual) return steps.slice(2);
      } else {
        expect(gate.id).toMatch(/^extend(_[23])?$/);
        if (steps.filter((id) => id.startsWith('extend')).length > (timing.approveExtensions ?? 0))
          return steps.slice(2);
      }
      apply({
        source: 'command',
        command: {
          type: 'node.approve',
          workId,
          nodeId: gate.id,
          attempt: gate.attempt,
          comment: 'Evidence verified',
        },
      });
      continue;
    }
    if (!n) break;
    steps.push(n.id);
    ctx.nowMs += timing.advance?.[n.id] ?? 0;

    if (n.id === 'parallel_core') expect(running.map((x) => x.id)).toContain('parallel_web');
    const summary = n.id === 'arch' ? arch : answers[n.id] === null ? null : (answers[n.id] ?? approve);
    apply({
      source: 'signal',
      signal: {
        type: 'node.outcome_reported',
        nodeId: n.id,
        turnId: n.turnId,
        runId: null,
        outcome: summary === null ? { kind: 'completed' } : { kind: 'completed', output: { summary } },
      },
    });
  }
  expect(state.status, steps.join(',')).toBe('completed');
  return steps.slice(2);
}
describe('[WORK-B07] feature workflow', () => {
  it.each([
    ['[ROUTE:CORE_ONLY]', 'impl_core core_review'],
    ['[ROUTE:WEB_ONLY]', 'impl_web code_review visual_qa'],
    ['[ROUTE:PARALLEL]', 'parallel_core parallel_web code_review visual_qa'],
    ['[ROUTE:SEQUENTIAL]', 'impl_core impl_web code_review visual_qa'],
    ['', 'impl_core impl_web code_review visual_qa'],
    ['[ROUTE:CORE_ONLY][ROUTE:WEB_ONLY]', 'impl_core impl_web code_review visual_qa'],
  ])('routes %s', (route, expected) => expect(run(route)).toEqual([...expected.split(' '), 'gate_check']));
  it('passes only reports from active paths', () => {
    const inputs: Record<string, string[]> = {};
    run('[ROUTE:SEQUENTIAL]', {}, inputs);
    expect(inputs['impl_web']).toEqual(['plan', 'arch', 'impl_core']);
    run('[ROUTE:WEB_ONLY]', {}, inputs);
    expect(inputs['impl_web']).toEqual(['plan', 'arch']);
    run('[ROUTE:PARALLEL]', {}, inputs);
    expect(inputs['parallel_web']).toEqual(['plan', 'arch']);
    expect(inputs['code_review']).toEqual(['plan', 'arch', 'parallel_core', 'parallel_web']);
    expect(inputs['visual_qa']).toEqual(['plan', 'parallel_web']);
  });
  it('repairs only rejected scopes and rechecks', () => {
    expect(run('[ROUTE:CORE_ONLY]', { core_review: `${reject} [FIX:CORE]` })).toEqual([
      'impl_core',
      'core_review',
      'fix_core',
      'code_recheck',
      'gate_check',
    ]);
    expect(run('', { visual_qa: reject }).slice(4)).toEqual([
      'fix_web',
      'visual_recheck',
      'code_recheck',
      'gate_check',
    ]);
    expect(run('', { code_review: `${reject} [FIX:WEB]` }).slice(4)).toEqual([
      'fix_web',
      'visual_recheck',
      'code_recheck',
      'gate_check',
    ]);
    expect(run('', { code_review: `${reject} [FIX:WEB][FIX:CORE]` }).slice(4)).toEqual([
      'fix_core',
      'fix_web',
      'visual_recheck',
      'code_recheck',
      'gate_check',
    ]);
  });
  const verify = 'VERDICT: VERIFY';
  const core = `${reject} [FIX:CORE]`;
  const web = `${reject} [FIX:WEB]`;
  it('[WORK-B07] starts both reviewers together and waits for the later result in every round', () => {
    const parallel: string[][] = [];
    const steps = run(
      '',
      { visual_qa: reject, visual_recheck: reject, visual_recheck_2: reject },
      {},
      false,
      { parallel, codeFirst: true },
    );
    expect(parallel).toEqual([
      ['code_review', 'visual_qa'],
      ['visual_recheck', 'code_recheck'],
      ['visual_recheck_2', 'code_recheck_2'],
      ['visual_recheck_3', 'code_recheck_3'],
    ]);
    expect(steps.slice(-3)).toEqual(['code_recheck_3', 'visual_recheck_3', 'gate_check']);
  });
  it('[WORK-B08] counts overlapping review time once and stops at the single-side threshold', () => {
    const route = '[ROUTE:WEB_ONLY]';
    const advance = { impl_web: 20 * 60000, code_review: 4 * 60000, visual_qa: 59999 };
    expect(run(route, { visual_qa: reject }, {}, false, { advance }).at(-1)).toBe('gate_check');
    advance.visual_qa++;
    expect(run(route, { visual_qa: reject }, {}, false, { advance }).slice(-2)).toEqual([
      'visual_qa',
      'extend',
    ]);
    expect(run(route, {}, {}, false, { advance }).at(-1)).toBe('gate_check');
    expect(
      run('[ROUTE:CORE_ONLY]', { core_review: core }, {}, false, { advance: { impl_core: 1500000 } }).at(-1),
    ).toBe('extend');
  });
  it.each(['[ROUTE:SEQUENTIAL]', '[ROUTE:PARALLEL]'])(
    '[WORK-B08] %s prompts before each extra round, never skips required checks',
    (route) => {
      const advance = { plan: 29 * 60000, fix_web: 60000 };
      const answers = { code_review: web, code_recheck: web, code_recheck_2: web };
      expect(run(route, answers, {}, false, { advance, approveExtensions: 1 }).slice(-5)).toEqual([
        'extend_2',
        'fix_web_2',
        'visual_recheck_2',
        'code_recheck_2',
        'extend_3',
      ]);
      expect(run(route, answers, {}, false, { advance, approveExtensions: 2 }).slice(-5)).toEqual([
        'extend_3',
        'fix_web_3',
        'visual_recheck_3',
        'code_recheck_3',
        'gate_check',
      ]);
    },
  );
  it('supplements only missing evidence without a development turn', () => {
    expect(run('', { visual_qa: verify }).slice(4)).toEqual(['visual_recheck', 'gate_check']);
    expect(run('[ROUTE:CORE_ONLY]', { core_review: verify }).slice(2)).toEqual([
      'code_recheck',
      'gate_check',
    ]);
    expect(run('', { visual_qa: verify, code_review: verify }).slice(4)).toEqual([
      'visual_recheck',
      'code_recheck',
      'gate_check',
    ]);
    expect(run('', { visual_qa: verify, visual_recheck: reject }).slice(4)).toEqual([
      'visual_recheck',
      'fix_web_2',
      'visual_recheck_2',
      'code_recheck_2',
      'gate_check',
    ]);
  });
  it('uses only current findings when ownership changes and can pass on round three', () => {
    const inputs: Record<string, string[]> = {};
    expect(run('', { code_review: web, code_recheck: core, code_recheck_2: web }, inputs).slice(4)).toEqual([
      'fix_web',
      'visual_recheck',
      'code_recheck',
      'fix_core_2',
      'code_recheck_2',
      'fix_web_3',
      'visual_recheck_3',
      'code_recheck_3',
      'gate_check',
    ]);
    expect(inputs['fix_core_2']).toEqual(['code_recheck', 'visual_recheck']);
    expect(inputs['fix_web_3']).toEqual(['code_recheck_2']);
  });
  it('waits for manual resolution on ambiguous verdicts or missing ownership', () => {
    for (const code_review of [
      '',
      reject,
      approve + reject,
      approve + verify,
      verify + reject,
      `${approve} [FIX:WEB]`,
    ]) {
      expect(run('', { code_review }).slice(4)).toEqual(['manual']);
    }
    expect(run('', { visual_qa: reject, visual_recheck: '' }).at(-1)).toBe('manual');
    expect(run('', { code_review: core, code_recheck: reject }).at(-1)).toBe('manual');
  });
  // Completed nodes expose an artifacts list even if no output was reported.
  // A missing review must never be treated like an unselected branch.
  it('requires both reviews after a web fix even if a runner returns no output', () => {
    for (const step of ['visual_recheck', 'code_recheck']) {
      expect(run('', { visual_qa: reject, fix_web: null, [step]: null }).slice(4)).toEqual([
        'fix_web',
        'visual_recheck',
        'code_recheck',
        'manual',
      ]);
    }
  });
  it('caps unresolved fixes and evidence collection, requiring approval before the final check', () => {
    const answers = {
      visual_qa: reject,
      visual_recheck: reject,
      visual_recheck_2: reject,
      visual_recheck_3: reject,
    };
    const stalled = run('', answers);
    expect(stalled.filter((x) => x.startsWith('fix_web'))).toHaveLength(3);
    expect(stalled.at(-1)).toBe('manual');
    expect(stalled).not.toContain('gate_check');
    expect(run('', answers, {}, true)).toEqual([...stalled, 'gate_check']);
    expect(
      run('', {
        code_review: verify,
        code_recheck: verify,
        code_recheck_2: verify,
        code_recheck_3: verify,
      }).slice(4),
    ).toEqual(['code_recheck', 'code_recheck_2', 'code_recheck_3', 'manual']);
  });
});

it('[WORK-B09] compiles daily development with a single developer and a mandatory check', () => {
  const fast: FlowDocument = JSON.parse(
    readFileSync(new URL('../../../../.ns/flows/ns-dev-fast.json', import.meta.url), 'utf8'),
  );
  const compiled = compile({ kind: 'document', document: fast }, 'blueprint', {
    configGeneration: 1,
    agents: { 'ns-dev': { id: asAgentRef('ns-dev'), status: 'valid', engine: 'codex' } },
    workspaces: {},
  });
  expect(compiled.ok).toBe(true);
  expect(fast.nodes.map((n) => n.kind)).toEqual(['start', 'task', 'task', 'end']);
  expect(fast.nodes[2]?.executor).toMatchObject({ kind: 'sys_op', args: { command: 'pnpm check' } });
  expect(fast.edges.map((e) => e.to)).toEqual(['implement', 'gate_check', 'end']);
});
