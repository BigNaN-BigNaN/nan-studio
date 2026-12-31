import { readdirSync, readFileSync } from 'node:fs';
import { compile, type WorkInput, workDecider } from '@nan-studio/core';
import {
  asAgentRef,
  asNodeId,
  asWorkId,
  type FlowDocument,
  flowRelays,
  type IdKind,
  type IdOf,
  validSubPlan,
} from '@nan-studio/protocol';
import { describe, expect, it } from 'vitest';

const document: FlowDocument = JSON.parse(
  readFileSync(new URL('./fixtures/legacy-review.json', import.meta.url), 'utf8'),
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
describe('compatibility with saved parallel review graphs', () => {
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
  it('starts both reviewers together and waits for the later result in every round', () => {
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
  it('counts overlapping review time once and stops at the single-side threshold', () => {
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
    '%s prompts before each extra round, never skips required checks',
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
  const compiled = compile({ kind: 'document', document: fast }, fast.profile, {
    configGeneration: 1,
    agents: { 'ns-dev': { id: asAgentRef('ns-dev'), status: 'valid', engine: 'codex' } },
    workspaces: {},
  });
  expect(compiled.ok).toBe(true);
  expect(fast.nodes.map((n) => n.kind)).toEqual(['start', 'task', 'task', 'end']);
  expect(fast.nodes[2]?.executor).toMatchObject({ kind: 'sys_op', args: { command: 'pnpm check' } });
  expect(fast.edges.map((e) => e.to)).toEqual(['implement', 'gate_check', 'end']);
});

function workspaceFlow(id: string): FlowDocument {
  return JSON.parse(readFileSync(new URL('../../../../.ns/flows/' + id + '.json', import.meta.url), 'utf8'));
}

function workspaceText(path: string): string {
  return readFileSync(new URL('../../../../.ns/' + path, import.meta.url), 'utf8');
}

it('[WORK-B12] shares design criteria across roles and provides a marked, illustrated revision example', () => {
  for (const role of ['product-chat', 'dev', 'code-reviewer', 'regression']) {
    expect(workspaceText('agents/ns-' + role + '.md')).toContain('{{prompt:ns-product-design}}');
  }
  const agent = workspaceText('agents/ns-product-chat.md');
  for (const id of ['product-chat', 'ns-product-proposal', 'ns-web-ux']) {
    expect(agent).toContain('{{prompt:' + id + '}}');
  }
  const instructions = workspaceText('assets/prompts/product-chat.md');
  expect(instructions).toMatch(/日常讨论.*不主动生成文件/);
  expect(instructions).toMatch(/修订.*递增版本/);
  expect(instructions).toContain('不派工');
  const proposal = workspaceText('assets/prompts/ns-product-proposal.md');
  expect(proposal).toContain('proposal-vN.html');
  expect(proposal).toContain('前后对比图');
  expect(proposal).toContain('不制作独立交互原型');
  const template = workspaceText('templates/product-proposal.html');
  expect(template).toContain('data-example="true"');
  expect(template).toContain('切换对比步骤');
  expect(template).toContain('放大原图');
  expect(template).not.toMatch(/交互模拟|模拟第二棒失败|demo-title/);
  const images = [...template.matchAll(/'example\/[\w-]+\.png'/g)];
  expect(images).toHaveLength(4);
  for (const [path] of images) {
    const png = readFileSync(new URL('../../../../.ns/templates/' + path.slice(1, -1), import.meta.url));
    expect(png.toString('ascii', 1, 4)).toBe('PNG');
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([1720, 880]);
  }
});

it('[WORK-B13] starts with a single read-only scope review and delegates retests to the existing fix loop', () => {
  const flow = workspaceFlow('ns-approved-dev');
  expect(flow.nodes.map((n) => n.kind)).toEqual(['start', 'task', 'end']);
  expect(flow.nodes[1]).toMatchObject({
    delivery: true,
    executor: { kind: 'agent', agentRef: 'ns-code-reviewer' },
  });
  expect(flowRelays(flow)).toEqual([
    { prompt: 'ns-approved-relay', asset: true, auto: true, includeMaterials: true },
  ]);
  const gate = JSON.stringify(flow.nodes[1]?.executor);
  const relay = workspaceText('assets/prompts/ns-approved-relay.md');
  for (const term of [
    'scope.json',
    'materialId',
    'snapshotHash',
    'criteria',
    'blockers',
    'proposal-vN.html',
  ]) {
    expect(gate).toContain(term);
    expect(relay).toContain(term);
  }
  expect(relay).toMatch(/VERDICT: APPROVE.*多稿.*request_human/);
  expect([...relay.matchAll(/flowId=([\w-]+)/g)].map((m) => m[1])).toEqual(['ns-batch-dev', 'ns-retest']);
  expect(relay).toMatch(/propose_branch_merge.*dependsOn.*省略 targetBranch/);
  expect(flowRelays(workspaceFlow('ns-retest'))).toEqual([
    { prompt: 'ns-fix-relay', asset: true, auto: true, includeMaterials: true },
  ]);
  expect(workspaceText('agents/ns-regression.md')).toMatch(/acceptance.*complete=false/);
  const fix = workspaceText('assets/prompts/ns-fix-relay.md');
  expect(fix).toMatch(/acceptance.*全部定稿编号.*清零/);
  for (const text of [relay, fix]) {
    const example = text.split('\n').find((line) => line.startsWith('{"kind":"request_human"'));
    expect(JSON.parse(example ?? 'null')).toMatchObject({
      kind: 'request_human',
      prompt: expect.stringMatching(/\S/),
      options: expect.arrayContaining([expect.objectContaining({ label: expect.stringMatching(/\S/) })]),
    });
  }
});

describe('[WORK-B14] reviewed development', () => {
  const document = workspaceFlow('ns-dev-reviewed');
  const source = { kind: 'document' as const, document };
  const compiled = compile(source, document.profile, {
    configGeneration: 1,
    agents: Object.fromEntries(
      ['ns-dev', 'ns-code-reviewer'].map((id) => [
        id,
        { id: asAgentRef(id), status: 'valid' as const, engine: 'codex' as const },
      ]),
    ),
    workspaces: {},
  });
  if (!compiled.ok) throw Error(JSON.stringify(compiled.error));
  const plan = compiled.value;
  const workId = asWorkId('reviewed');
  const gateId = asNodeId('decision');

  // Pure state machine only. Never invoke a process or model.
  function start(answers: Record<string, string>) {
    let seq = 0;
    let state = workDecider.initial;
    const ctx = { nowMs: 1, newId: <K extends IdKind>(k: K) => (k + ++seq) as IdOf<K> };
    const steps: string[] = [];
    const apply = (input: WorkInput) => {
      const r = workDecider.decide(state, input, ctx);
      if (!r.ok) throw Error(r.error.message);
      for (const event of r.value) state = workDecider.evolve(state, event);
    };
    const advance = () => {
      for (let i = 0; i < plan.nodes.length; i++) {
        const node = Object.values(state.nodes).find((n) => n.status === 'running');
        if (!node) break;
        steps.push(node.id);
        const summary = answers[node.id] ?? 'done';
        apply({
          source: 'signal',
          signal: {
            type: 'node.outcome_reported',
            nodeId: node.id,
            turnId: node.turnId,
            runId: null,
            outcome:
              summary === 'FAILED'
                ? {
                    kind: 'failed',
                    error: { code: 'NODE_EXECUTION_FAILED', message: 'check failed' } as never,
                  }
                : { kind: 'completed', output: { summary } },
          },
        });
      }
      return steps.splice(0);
    };
    apply({
      source: 'command',
      command: {
        type: 'work.create',
        workId,
        title: 'reviewed',
        goal: 'reviewed',
        source,
        plan,
        planSource: { kind: 'inline', profile: document.profile },
        definitions: { configGeneration: 1, agents: {} },
      },
    });
    apply({ source: 'command', command: { type: 'work.start', workId } });
    return { apply, advance, state: () => state };
  }

  it.each([
    ['VERDICT: APPROVE', []],
    ['VERDICT: VERIFY', []],
    ['结论不明确', []],
    ['VERDICT: REJECT', ['fix', 'check_fix', 'recheck']],
  ])('routes "%s" and always stops for a person', (review, repair) => {
    const work = start({ review, recheck: 'VERDICT: REJECT' });
    expect(work.advance()).toEqual(['implement', 'check', 'review', ...repair]);
    expect(work.state().status).toBe('awaiting_approval');
    const attempt = work.state().nodes[gateId]!.attempt;
    work.apply({ source: 'command', command: { type: 'node.approve', workId, nodeId: gateId, attempt } });
    expect(work.state().status).toBe('completed');
  });

  it('does not review a change that failed the engineering check', () => {
    const work = start({ check: 'FAILED' });
    expect(work.advance()).toEqual(['implement', 'check']);
    expect(work.state().nodes[asNodeId('check')]?.status).toBe('failed');
  });

  it('checks and reviews again after a person returns the work', () => {
    const work = start({ review: 'VERDICT: APPROVE' });
    work.advance();
    work.apply({
      source: 'command',
      command: {
        type: 'node.reject',
        workId,
        nodeId: gateId,
        attempt: work.state().nodes[gateId]!.attempt,
        reason: '缺少失败路径测试',
        targetNodeId: asNodeId('implement'),
      },
    });
    expect(work.advance()).toEqual(['implement', 'check', 'review']);
    expect(work.state().status).toBe('awaiting_approval');
  });
});

it('[WORK-B07] compiles the workspace catalog with the six current roles and resolves each reference', () => {
  const directory = (name: string) => new URL('../../../../.ns/' + name + '/', import.meta.url);
  const profiles = readdirSync(directory('agents')).filter((f) => f.endsWith('.md'));
  const prompts = readdirSync(directory('assets/prompts'));
  const catalog = readdirSync(directory('flows'))
    .filter((f) => f.endsWith('.json') && !f.endsWith('.canvas.json'))
    .map((f) => f.slice(0, -5));
  expect(catalog.sort()).toEqual([
    'nan-release-flow',
    'ns-approved-dev',
    'ns-batch-dev',
    'ns-canvas-demo',
    'ns-daily-branch',
    'ns-dev-fast',
    'ns-dev-reviewed',
    'ns-experience',
    'ns-regression',
    'ns-retest',
  ]);
  const activeAgents = Object.fromEntries(
    profiles.map((file) => {
      const contents = readFileSync(new URL(file, directory('agents')), 'utf8');
      for (const [, id] of contents.matchAll(/\{\{prompt:([^}]+)\}\}/g)) {
        if (!id?.startsWith('orchestrator-')) expect(prompts, file).toContain(id + '.md');
      }
      const id = file.slice(0, -3);
      return [id, { id: asAgentRef(id), status: 'valid' as const, engine: 'codex' as const }];
    }),
  );
  for (const prompt of ['ns-demand-relay', 'ns-fix-relay', 'ns-approved-relay']) {
    const text = readFileSync(new URL(prompt + '.md', directory('assets/prompts')), 'utf8');
    const ids = [...text.matchAll(/flowId=([\w-]+)/g)].map((match) => match[1]);
    expect(ids).toContain('ns-batch-dev');
    expect(ids).toContain(prompt === 'ns-demand-relay' ? 'ns-regression' : 'ns-retest');
    for (const id of ids) expect(catalog).toContain(id);
    expect(text).toContain('节点直接引用');
  }
  for (const id of catalog) {
    const doc = workspaceFlow(id);
    expect(doc.id).toBe(id);
    expect(doc.profile).toBe('canvas');
    for (const r of flowRelays(doc)) if (r.asset) expect(prompts, id).toContain(r.prompt + '.md');
    if (doc.subPlan) {
      expect(validSubPlan(doc.subPlan)).toBe(true);
      for (const item of doc.subPlan) if (item.flowId) expect(catalog).toContain(item.flowId);
    } else {
      const result = compile({ kind: 'document', document: doc }, doc.profile, {
        configGeneration: 1,
        agents: activeAgents,
        workspaces: {},
      });
      expect(result.ok, JSON.stringify(result.ok ? id : result.error)).toBe(true);
    }
  }
});

it('[WORK-B07] [WORK-B08] keeps the two entry paths separate and uses a single fix relay per regression', () => {
  expect(flowRelays(workspaceFlow('ns-experience'))).toEqual([
    { prompt: 'ns-demand-relay', asset: true, auto: true },
    { prompt: 'ns-fix-relay', asset: true, auto: true },
  ]);
  const batch = workspaceFlow('ns-batch-dev');
  expect(batch.nodes.filter((n) => n.kind === 'task').map((n) => n.executor)).toMatchObject([
    { kind: 'agent', agentRef: 'ns-dev' },
  ]);
  const report = workspaceFlow('ns-regression');
  expect(flowRelays(report)).toEqual([]);
  const regression = report.nodes.find((n) => n.kind === 'task')!;
  expect(regression.delivery).toBe(true);
  const instructions = JSON.stringify(regression.executor);
  expect(instructions).toMatch(/pnpm check.*pnpm build:release.*截图.*pnpm test:all/);
  expect(instructions).toContain('BugList.json');
  expect(instructions).toContain('complete=false');
  const retest = workspaceFlow('ns-retest');
  expect(retest.subPlan?.map((n) => n.flowId)).toEqual(['ns-regression']);
  expect(flowRelays(retest)).toEqual([
    { prompt: 'ns-fix-relay', asset: true, auto: true, includeMaterials: true },
  ]);
  const publish = workspaceFlow('nan-release-flow');
  expect(publish.executionMode).toBe('target_direct');
  expect(publish.nodes.filter((n) => n.executor?.kind === 'agent').map((n) => n.executor)).toMatchObject([
    { agentRef: 'release-preparer' },
  ]);
  expect(publish.edges.filter((e) => e.to === 'publish-tag')).toMatchObject([
    { from: 'release-gate', exit: 'approve' },
  ]);
  expect(publish.nodes.find((n) => n.id === 'publish-tag')?.executor).toMatchObject({
    kind: 'sys_op',
    args: { command: 'pnpm release:publish' },
  });
});

it('[WORK-G02] [WORK-G04] release asset requires a new approval after feedback, and releases its final task only once', () => {
  const doc = workspaceFlow('nan-release-flow');
  const source = { kind: 'document' as const, document: doc };
  const result = compile(source, doc.profile, {
    configGeneration: 1,
    agents: { 'release-preparer': { id: asAgentRef('release-preparer'), status: 'valid', engine: 'codex' } },
    workspaces: {},
  });
  if (!result.ok) throw Error(JSON.stringify(result.error));
  const plan = result.value;
  let seq = 0;
  const ctx = { nowMs: 1, newId: <K extends IdKind>(k: K) => (k + ++seq) as IdOf<K> };
  const workId = asWorkId('approval-regression');
  let state = workDecider.initial;
  const feedback: string[] = [];
  const scheduled: string[] = [];
  // Pure state machine only. Never invoke a process, model or publisher.
  function apply(input: WorkInput) {
    const r = workDecider.decide(state, input, ctx);
    if (!r.ok) throw Error(r.error.message);
    for (const event of r.value) {
      state = workDecider.evolve(state, event);
      for (const effect of workDecider.react(state, event)) {
        if (effect.kind === 'request_turn' || effect.kind === 'run_node') {
          scheduled.push(effect.nodeId);
          if (effect.nodeId === 'prepare') feedback.push(...effect.input.feedback.map((x) => x.reason));
        }
      }
    }
  }
  const finish = (id: string) => {
    const waiting = state.nodes[asNodeId(id)];
    if (waiting?.status === 'queued') {
      for (const lock of waiting.waitingFor) {
        if (lock.kind === 'lock')
          apply({ source: 'signal', signal: { type: 'lock.granted', bucket: lock.bucket } });
      }
    }
    const node = state.nodes[asNodeId(id)];
    if (node?.status !== 'running') throw Error(id + ' ' + node?.status);
    apply({
      source: 'signal',
      signal: {
        type: 'node.outcome_reported',
        nodeId: node.id,
        turnId: node.turnId,
        runId: null,
        outcome: { kind: 'completed', output: { summary: '模拟结果 ' + id } },
      },
    });
  };
  apply({
    source: 'command',
    command: {
      type: 'work.create',
      workId,
      title: '模拟版本发布',
      goal: '仅复验',
      source,
      plan,
      planSource: { kind: 'inline', profile: doc.profile },
      definitions: { configGeneration: 1, agents: {} },
    },
  });
  apply({ source: 'command', command: { type: 'work.start', workId } });
  finish('guard');
  finish('prepare');
  finish('preflight');
  const nodeId = asNodeId('release-gate');
  const approve = (attempt: number): WorkInput => ({
    source: 'command',
    command: { type: 'node.approve', workId, nodeId, attempt },
  });
  expect(scheduled).not.toContain('publish-tag');
  apply({
    source: 'command',
    command: {
      type: 'node.reject',
      nodeId,
      workId,
      attempt: 1,
      reason: '缺少四棒截图',
      targetNodeId: asNodeId('prepare'),
    },
  });
  expect(feedback).toContain('缺少四棒截图');
  finish('prepare');
  finish('preflight');
  expect(workDecider.decide(state, approve(1), ctx).ok).toBe(false);
  expect(scheduled).not.toContain('publish-tag');
  apply(approve(2));
  expect(workDecider.decide(state, approve(2), ctx).ok).toBe(false);
  expect(scheduled.filter((x) => x === 'publish-tag')).toHaveLength(1);
  finish('publish-tag');
  expect(state.status).toBe('completed');
});
