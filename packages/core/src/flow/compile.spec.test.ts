import type { CanvasDocument, CompileEnv, FlowDocument, LinearSource } from '@nan-studio/protocol';
import { asAgentRef, asNodeId, asWorkspaceId } from '@nan-studio/protocol';
import { describe, expect, it } from 'vitest';
import { compile, validateCanvasSidecar } from './compile.js';

const emptyEnv: CompileEnv = {
  configGeneration: 1,
  agents: {},
  workspaces: {},
};

const richEnv: CompileEnv = {
  configGeneration: 2,
  defaultWorkspaceId: asWorkspaceId('ws1'),
  agents: {
    dev: {
      id: asAgentRef('dev'),
      status: 'valid',
      engine: 'codex',
      model: 'gpt-5-codex',
      permission: { mode: 'auto' },
      capabilities: {
        resume: true,
        permissionModes: ['read_only', 'auto'],
        toolFilter: 'none',
        systemPrompt: 'fold_into_prompt',
        images: 'none',
        mcp: 'via_assets_sync',
      },
      requiredLocks: ['build'],
    },
    broken: {
      id: asAgentRef('broken'),
      status: 'invalid',
      errorCode: 'MODEL_ALIAS_NOT_FOUND',
      errorMessage: 'Alias @nope missing',
    },
    askCli: {
      id: asAgentRef('askCli'),
      status: 'valid',
      engine: 'codex',
      permission: { mode: 'ask' },
      capabilities: {
        resume: true,
        permissionModes: ['read_only', 'auto'],
        toolFilter: 'none',
        systemPrompt: 'fold_into_prompt',
        images: 'none',
        mcp: 'via_assets_sync',
      },
    },
  },
  workspaces: {
    ws1: {
      id: asWorkspaceId('ws1'),
      resourceLockPatterns: [{ id: 'unity', patterns: ['unity'] }],
    },
  },
  modelAliases: {
    codex: { fast: 'gpt-5-codex-mini' },
  },
};

describe('FlowIR compiler (T0)', () => {
  it('compiles linear flow with reject back-edges and resetCandidates (AC-2)', () => {
    const src: LinearSource = {
      kind: 'linear',
      steps: [
        { kind: 'task', id: asNodeId('plan'), name: 'Plan', executor: { kind: 'simulated' } },
        { kind: 'task', id: asNodeId('impl'), name: 'Impl', executor: { kind: 'simulated' } },
        { kind: 'gate', id: asNodeId('review'), name: 'Review' },
      ],
    };
    const res = compile(src, 'linear', emptyEnv);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.nodes.map((n) => n.id)).toEqual(['__start__', 'plan', 'impl', 'review', '__end__']);
    const rejectToPlan = res.value.edges.find((e) => e.back?.kind === 'reject' && e.to === 'plan');
    expect(rejectToPlan?.back?.resetCandidates).toEqual(['impl', 'review']);
    const rejectToImpl = res.value.edges.find((e) => e.back?.kind === 'reject' && e.to === 'impl');
    expect(rejectToImpl?.back?.resetCandidates).toEqual(['review']);
  });

  it('rejects empty flow, empty name, duplicate id, unsupported agent in R0 (AC-2)', () => {
    expect(compile({ kind: 'linear', steps: [] }, 'linear', emptyEnv).ok).toBe(false);
    const dup = compile(
      {
        kind: 'linear',
        steps: [
          { kind: 'task', id: asNodeId('a'), name: 'A', executor: { kind: 'simulated' } },
          { kind: 'task', id: asNodeId('a'), name: '', executor: { kind: 'simulated' } },
        ],
      },
      'linear',
      emptyEnv,
    );
    expect(dup.ok).toBe(false);
    if (!dup.ok) {
      expect(dup.error.map((d) => d.code)).toEqual(expect.arrayContaining(['DUPLICATE_ID', 'EMPTY_NAME']));
    }
    const agentInR0 = compile(
      {
        kind: 'linear',
        steps: [
          {
            kind: 'task',
            name: 'T',
            executor: { kind: 'agent', agentRef: asAgentRef('dev'), prompt: { template: 'hi' } },
          },
        ],
      },
      'linear',
      emptyEnv,
    );
    expect(agentInR0.ok).toBe(false);
    if (!agentInR0.ok) {
      expect(agentInR0.error[0]?.code).toBe('EXECUTOR_NOT_SUPPORTED');
    }
  });

  it('forbids branch, loop, and blackboard in lite profile (AC-F2)', () => {
    const doc: FlowDocument = {
      schemaVersion: 1,
      id: 'f1',
      name: 'Lite bad',
      profile: 'lite',
      blackboard: { vars: [{ name: 'x', type: 'number', default: 0 }], files: [] },
      nodes: [
        { id: 's', kind: 'start', name: 'S' },
        { id: 'b', kind: 'branch', name: 'B', condition: 'vars.x > 0' },
        { id: 'e', kind: 'end', name: 'E' },
      ],
      edges: [
        { from: 's', to: 'b' },
        { from: 'b', to: 'e', exit: 'true' },
      ],
    };
    const res = compile({ kind: 'document', document: doc }, 'lite', emptyEnv);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error.some((d) => d.code === 'PROFILE_FEATURE_FORBIDDEN')).toBe(true);
    }
  });

  it('compiles contextFrom sugar identically to manual inputs (AC-F3)', () => {
    const docSugar: FlowDocument = {
      schemaVersion: 1,
      id: 'sugar',
      name: 'Sugar',
      profile: 'lite',
      nodes: [
        { id: 's', kind: 'start', name: 'S' },
        { id: 't1', kind: 'task', name: 'T1', executor: { kind: 'simulated' } },
        { id: 't2', kind: 'task', name: 'T2', executor: { kind: 'simulated' }, contextFrom: ['t1'] },
        { id: 'e', kind: 'end', name: 'E' },
      ],
      edges: [
        { id: 'e1', from: 's', to: 't1' },
        { id: 'e2', from: 't1', to: 't2' },
        { id: 'e3', from: 't2', to: 'e' },
      ],
    };
    const res = compile({ kind: 'document', document: docSugar }, 'lite', emptyEnv);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const t2 = res.value.nodes.find((n) => n.id === 't2');
    expect(t2?.inputs).toEqual({ t1: 'nodes.t1.output' });
  });

  it('detects pin type mismatch in blueprint (AC-F4) and validates canvas sidecar (AC-F1, AC-F7)', () => {
    const doc: FlowDocument = {
      schemaVersion: 1,
      id: 'bp1',
      name: 'BP',
      profile: 'blueprint',
      nodes: [
        { id: 's', kind: 'start', name: 'S' },
        {
          id: 't1',
          kind: 'task',
          name: 'T1',
          executor: { kind: 'simulated' },
          outPins: [{ name: 'out', type: 'string' }],
        },
        {
          id: 't2',
          kind: 'task',
          name: 'T2',
          executor: { kind: 'simulated' },
          inPins: [{ name: 'inp', type: 'number' }],
        },
        { id: 'e', kind: 'end', name: 'E' },
      ],
      edges: [
        { from: 's', to: 't1' },
        { from: 't1', to: 't2', data: { fromPin: 'out', toPin: 'inp' } },
        { from: 't2', to: 'e' },
      ],
    };
    const res = compile({ kind: 'document', document: doc }, 'blueprint', emptyEnv);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error[0]?.code).toBe('PIN_TYPE_MISMATCH');
      expect(res.error[0]?.at?.pin).toBe('inp');
    }

    const canvas: CanvasDocument = {
      schemaVersion: 1,
      flowId: 'bp1',
      nodes: { s: { x: 0, y: 0 }, deleted_node: { x: 100, y: 0 } },
    };
    const sidecarDiags = validateCanvasSidecar(doc, canvas);
    expect(sidecarDiags.some((d) => d.code === 'CANVAS_DANGLING_REF')).toBe(true);
  });

  it('checks permission support (AC-R8), concurrent continueFrom (AC-R9), and resource lock pattern matching', () => {
    const badPerm: FlowDocument = {
      schemaVersion: 1,
      id: 'perm',
      name: 'Perm',
      profile: 'lite',
      nodes: [
        { id: 's', kind: 'start', name: 'S' },
        {
          id: 't',
          kind: 'task',
          name: 'T',
          executor: { kind: 'agent', agentRef: asAgentRef('askCli'), prompt: { template: 'hi' } },
        },
        { id: 'e', kind: 'end', name: 'E' },
      ],
      edges: [
        { from: 's', to: 't' },
        { from: 't', to: 'e' },
      ],
    };
    const rPerm = compile({ kind: 'document', document: badPerm }, 'lite', richEnv);
    expect(rPerm.ok).toBe(false);
    if (!rPerm.ok) expect(rPerm.error[0]?.code).toBe('PERMISSION_UNSUPPORTED');

    const concurrentCont: FlowDocument = {
      schemaVersion: 1,
      id: 'cc',
      name: 'CC',
      profile: 'lite',
      nodes: [
        { id: 's', kind: 'start', name: 'S' },
        { id: 't0', kind: 'task', name: 'T0', executor: { kind: 'simulated' } },
        { id: 'f', kind: 'fork', name: 'F' },
        {
          id: 'b1',
          kind: 'task',
          name: 'B1',
          executor: { kind: 'simulated' },
          session: { firstRun: { continueFrom: asNodeId('t0') } },
        },
        {
          id: 'b2',
          kind: 'task',
          name: 'B2',
          executor: { kind: 'simulated' },
          session: { firstRun: { continueFrom: asNodeId('t0') } },
        },
        { id: 'j', kind: 'join', name: 'J' },
        { id: 'e', kind: 'end', name: 'E' },
      ],
      edges: [
        { from: 's', to: 't0' },
        { from: 't0', to: 'f' },
        { from: 'f', to: 'b1' },
        { from: 'f', to: 'b2' },
        { from: 'b1', to: 'j' },
        { from: 'b2', to: 'j' },
        { from: 'j', to: 'e' },
      ],
    };
    const rCC = compile({ kind: 'document', document: concurrentCont }, 'lite', richEnv);
    expect(rCC.ok).toBe(false);
    if (!rCC.ok) expect(rCC.error.some((d) => d.code === 'SESSION_CONCURRENT_CONTINUE')).toBe(true);

    const lockDoc: FlowDocument = {
      schemaVersion: 1,
      id: 'lk',
      name: 'Lock',
      profile: 'lite',
      nodes: [
        { id: 's', kind: 'start', name: 'S' },
        {
          id: 't1',
          kind: 'task',
          name: 'T1',
          executor: {
            kind: 'agent',
            agentRef: asAgentRef('dev'),
            prompt: { template: 'Run Unity editor build' },
          },
        },
        { id: 'e', kind: 'end', name: 'E' },
      ],
      edges: [
        { from: 's', to: 't1' },
        { from: 't1', to: 'e' },
      ],
    };
    const rLk = compile({ kind: 'document', document: lockDoc }, 'lite', richEnv);
    expect(rLk.ok).toBe(true);
    if (rLk.ok) {
      const t1 = rLk.value.nodes.find((n) => n.id === 't1');
      expect(t1?.locks).toEqual(['unity']);
    }
  });

  it('enforces lite vars/files ban, contextFrom ancestry validation, and implicit previous injection', () => {
    const varsRefDoc: FlowDocument = {
      schemaVersion: 1,
      id: 'vars-ref',
      name: 'Vars Ref',
      profile: 'lite',
      nodes: [
        { id: 's', kind: 'start', name: 'S' },
        {
          id: 't1',
          kind: 'task',
          name: 'T1',
          executor: { kind: 'agent', agentRef: asAgentRef('dev'), prompt: { template: 'Use {{vars.plan}}' } },
          inputs: { x: 'files.spec' },
        },
        { id: 'e', kind: 'end', name: 'E' },
      ],
      edges: [
        { from: 's', to: 't1' },
        { from: 't1', to: 'e' },
      ],
    };
    const rVars = compile({ kind: 'document', document: varsRefDoc }, 'lite', richEnv);
    expect(rVars.ok).toBe(false);
    if (!rVars.ok) {
      expect(rVars.error.filter((d) => d.code === 'PROFILE_FEATURE_FORBIDDEN').length).toBeGreaterThanOrEqual(
        2,
      );
    }

    const badCtxDoc: FlowDocument = {
      schemaVersion: 1,
      id: 'bad-ctx',
      name: 'Bad Ctx',
      profile: 'lite',
      nodes: [
        { id: 's', kind: 'start', name: 'S' },
        {
          id: 't1',
          kind: 'task',
          name: 'T1',
          executor: { kind: 'simulated' },
          contextFrom: ['t2', 'missing'],
        },
        { id: 't2', kind: 'task', name: 'T2', executor: { kind: 'simulated' } },
        { id: 'e', kind: 'end', name: 'E' },
      ],
      edges: [
        { from: 's', to: 't1' },
        { from: 't1', to: 't2' },
        { from: 't2', to: 'e' },
      ],
    };
    const rBadCtx = compile({ kind: 'document', document: badCtxDoc }, 'lite', emptyEnv);
    expect(rBadCtx.ok).toBe(false);
    if (!rBadCtx.ok) {
      expect(rBadCtx.error.map((d) => d.code)).toEqual(
        expect.arrayContaining(['CONTEXT_REF_INVALID', 'CONTEXT_REF_NOT_FOUND']),
      );
    }

    // Implicit `previous` for unique serial predecessor (even across a gate)
    const implicitPrevDoc: FlowDocument = {
      schemaVersion: 1,
      id: 'imp-prev',
      name: 'Implicit Prev',
      profile: 'lite',
      nodes: [
        { id: 's', kind: 'start', name: 'S' },
        { id: 't1', kind: 'task', name: 'T1', executor: { kind: 'simulated' } },
        { id: 'g1', kind: 'gate', name: 'G1', gate: { form: 'plain' } },
        { id: 't2', kind: 'task', name: 'T2', executor: { kind: 'simulated' } },
        { id: 'e', kind: 'end', name: 'E' },
      ],
      edges: [
        { from: 's', to: 't1' },
        { from: 't1', to: 'g1' },
        { from: 'g1', to: 't2', exit: 'approve' },
        { from: 't2', to: 'e' },
      ],
    };
    const rPrev = compile({ kind: 'document', document: implicitPrevDoc }, 'lite', emptyEnv);
    expect(rPrev.ok).toBe(true);
    if (rPrev.ok) {
      const t2 = rPrev.value.nodes.find((n) => n.id === 't2');
      expect(t2?.inputs?.['previous']).toBe('nodes.t1.output');
    }
  });

  it('passes through node mode (cowork/auto) in linear & document flows and accepts continue_agent session', () => {
    const imgEnv: CompileEnv = {
      ...richEnv,
      agents: {
        ...richEnv.agents,
        dev: {
          ...richEnv.agents['dev']!,
          capabilities: { ...richEnv.agents['dev']!.capabilities!, images: 'via_file' },
        },
      },
    };
    const linRes = compile(
      {
        kind: 'linear',
        steps: [
          {
            kind: 'task',
            id: asNodeId('spec'),
            name: 'Spec Cowork',
            mode: 'cowork',
            executor: { kind: 'agent', agentRef: asAgentRef('dev'), prompt: { template: 'spec' } },
          },
          {
            kind: 'task',
            id: asNodeId('impl'),
            name: 'Impl Auto',
            mode: 'auto',
            executor: { kind: 'agent', agentRef: asAgentRef('dev'), prompt: { template: 'impl' } },
            session: { firstRun: 'continue_agent', onRestart: 'continue' },
          },
        ],
      },
      'linear',
      imgEnv,
    );
    expect(linRes.ok).toBe(true);
    if (linRes.ok) {
      expect(linRes.value.nodes.find((n) => n.id === 'spec')?.mode).toBe('cowork');
      expect(linRes.value.nodes.find((n) => n.id === 'impl')?.mode).toBe('auto');
      expect(linRes.value.nodes.find((n) => n.id === 'impl')?.session?.firstRun).toBe('continue_agent');
    }

    const doc: FlowDocument = {
      schemaVersion: 1,
      id: 'cowork-doc',
      name: 'Cowork Doc',
      profile: 'blueprint',
      nodes: [
        { id: 's', kind: 'start', name: 'S' },
        {
          id: 'spec',
          kind: 'task',
          name: 'Spec',
          mode: 'cowork',
          executor: { kind: 'agent', agentRef: asAgentRef('dev'), prompt: { template: 'spec' } },
        },
        {
          id: 'revise',
          kind: 'task',
          name: 'Revise',
          executor: { kind: 'agent', agentRef: asAgentRef('dev'), prompt: { template: 'revise' } },
          session: { firstRun: 'continue_agent' },
        },
        { id: 'e', kind: 'end', name: 'E' },
      ],
      edges: [
        { from: 's', to: 'spec' },
        { from: 'spec', to: 'revise' },
        { from: 'revise', to: 'e' },
      ],
    };
    const docRes = compile({ kind: 'document', document: doc }, 'blueprint', richEnv);
    expect(docRes.ok).toBe(true);
    if (docRes.ok) {
      expect(docRes.value.nodes.find((n) => n.id === 'spec')?.mode).toBe('cowork');
      expect(docRes.value.nodes.find((n) => n.id === 'revise')?.session?.firstRun).toBe('continue_agent');
    }
  });
});

it('[WORK-B20] 并行任务可只引用交付，必需引用与流程互相等待时拒绝保存', () => {
  const slot = { id: 'report', name: '清单', type: 'list' as const, required: 'always' as const };
  const doc: FlowDocument = {
    profile: 'canvas',
    name: '并行',
    id: 'check',
    schemaVersion: 1,
    nodes: [
      { id: 'start', name: '入口', kind: 'start' },
      { id: 'fork', name: '并行', kind: 'fork' },
      { id: 'a', name: '提供方', kind: 'task', executor: { kind: 'simulated' }, deliverySlots: [slot] },
      {
        id: 'b',
        name: '引用方',
        kind: 'task',
        executor: { kind: 'simulated' },
        deliveryInputs: [{ from: 'a', slot: 'report', type: 'list', name: '输入' }],
      },
      { id: 'join', name: '汇合', kind: 'join' },
      { id: 'end', name: '结束', kind: 'end' },
    ],
    edges: [
      ['start', 'fork'],
      ['fork', 'a'],
      ['fork', 'b'],
      ['a', 'join'],
      ['b', 'join'],
      ['join', 'end'],
    ].map(([from, to]) => ({ from: from!, to: to! })),
  };
  const result = compile({ kind: 'document', document: doc }, 'canvas', emptyEnv);
  if (!result.ok) throw Error(JSON.stringify(result.error));
  expect(result.value.edges.some((e) => e.from === 'a' && e.to === 'b')).toBe(false);
  const mutual = compile(
    {
      kind: 'document',
      document: { ...doc, nodes: doc.nodes.map((n) => (n.id === 'a' ? { ...n, contextFrom: ['b'] } : n)) },
    },
    'canvas',
    emptyEnv,
  );
  expect(mutual.ok).toBe(false);
  if (!mutual.ok) expect(mutual.error.some((e) => e.message.includes('互相等待'))).toBe(true);
});
