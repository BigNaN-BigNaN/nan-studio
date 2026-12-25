import { readFileSync } from 'node:fs';
import { compile, type WorkInput, workDecider } from '@nan-studio/core';
import { asWorkId, type FlowDocument, type IdKind, type IdOf } from '@nan-studio/protocol';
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
function run(arch: string, answers: Record<string, string> = {}, inputs: Record<string, string[]> = {}) {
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
    const n = running[0];
    if (!n) break;
    steps.push(n.id);
    if (n.id === 'blocked') return steps;
    if (n.id === 'parallel_core') expect(running.map((x) => x.id)).toContain('parallel_web');
    const summary = n.id === 'arch' ? arch : (answers[n.id] ?? approve);
    apply({
      source: 'signal',
      signal: {
        type: 'node.outcome_reported',
        nodeId: n.id,
        turnId: n.turnId,
        runId: null,
        outcome: { kind: 'completed', output: { summary } },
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
  it('blocks missing or conflicting decisions and failed rechecks', () => {
    for (const code_review of ['', reject, approve + reject])
      expect(run('', { code_review }).at(-1)).toBe('blocked');
    for (const step of ['visual_recheck', 'code_recheck'])
      expect(run('', { visual_qa: reject, [step]: reject }).at(-1)).toBe('blocked');
  });
});
