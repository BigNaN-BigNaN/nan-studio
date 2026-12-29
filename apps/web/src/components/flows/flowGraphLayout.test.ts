import type { FlowDocument } from '@nan-studio/protocol';
import { describe, expect, it } from 'vitest';
import { flowGraph, readFlowDisplay, writeFlowDisplay } from './FlowEditorCanvas.js';
import {
  connectWorkflow,
  createBlankSubPlan,
  getUpstreamAncestors,
  layoutFlowGraph,
  parseCanvasPositionsSafe,
  parseFlowDocumentSafe,
  serializeCanvasDocument,
  summarizeFlowDocument,
  validateSubPlanDraft,
} from './flowGraphLayout.js';

describe('Sub Plan graph layout & client validation', () => {
  it('lays out a blank lite flow left-to-right with orthogonal forward and reject loopback edges', () => {
    const doc = createBlankSubPlan('demo-lite', '示例子规划', 'developer');
    const layout = layoutFlowGraph(doc.nodes, doc.edges);

    expect(layout.nodes['start']!.layer).toBe(0);
    expect(layout.nodes['step_1']!.layer).toBe(1);
    expect(layout.nodes['gate_1']!.layer).toBe(2);
    expect(layout.nodes['end']!.layer).toBe(3);

    expect(layout.nodes['step_1']!.x).toBeGreaterThan(layout.nodes['start']!.x);
    expect(layout.nodes['gate_1']!.x).toBeGreaterThan(layout.nodes['step_1']!.x);

    const rejectEdge = layout.edges.find((e) => e.isBack);
    expect(rejectEdge?.from).toBe('gate_1');
    expect(rejectEdge?.to).toBe('step_1');
    expect(rejectEdge?.label).toBe('打回');
    expect(rejectEdge?.path.startsWith('M ')).toBe(true);

    expect(summarizeFlowDocument(doc)).toContain('1 任务');
    expect(summarizeFlowDocument(doc)).toContain('1 人工审批');
  });

  it('computes strict upstream ancestors and catches forbidden lite features client-side', () => {
    const doc: FlowDocument = {
      schemaVersion: 1,
      id: 'bad-flow',
      name: 'Bad',
      profile: 'lite',
      blackboard: { vars: [{ name: 'x', type: 'string' }], files: [] },
      nodes: [
        { id: 'start', kind: 'start', name: 'Start' },
        { id: 'a', kind: 'task', name: 'A', executor: { kind: 'simulated' }, contextFrom: ['b'] },
        { id: 'b', kind: 'task', name: 'B', executor: { kind: 'simulated' } },
        { id: 'end', kind: 'end', name: 'End' },
      ],
      edges: [
        { id: 'e1', from: 'start', to: 'a' },
        { id: 'e2', from: 'a', to: 'b' },
        { id: 'e3', from: 'b', to: 'end' },
      ],
    };

    const ancB = getUpstreamAncestors(doc.nodes, doc.edges, 'b');
    expect(ancB.has('a')).toBe(true);
    expect(ancB.has('start')).toBe(true);
    expect(ancB.has('b')).toBe(false);

    const diags = validateSubPlanDraft(doc);
    expect(diags.some((d) => d.code === 'PROFILE_FEATURE_FORBIDDEN')).toBe(true);
    expect(diags.some((d) => d.code === 'CONTEXT_REF_INVALID')).toBe(true);
  });

  it('round-trips canonical CanvasDocument and migrates legacy positions shape', () => {
    const raw = serializeCanvasDocument('f1', { step_1: { x: 120, y: 80 } });
    expect(parseCanvasPositionsSafe(raw)).toEqual({ step_1: { x: 120, y: 80 } });

    const legacy = JSON.stringify({ positions: { plan: { x: 40, y: 60 } } });
    expect(parseCanvasPositionsSafe(legacy)).toEqual({ plan: { x: 40, y: 60 } });
  });
});

it('[WORK-B10] 统一画布读取旧坐标、清理已删除节点并保护高版本画布', () => {
  const doc = createBlankSubPlan('example', '示例', 'dev');
  const previous = JSON.stringify({
    positions: { step_1: { x: 10, y: 20 }, gone: { x: 0, y: 0 } },
    extra: '保留',
  });
  const display = readFlowDisplay(previous);
  const raw = writeFlowDisplay(doc, display, previous);
  expect(JSON.parse(raw).extra).toBe('保留');
  expect(parseCanvasPositionsSafe(raw)).toEqual({ step_1: { x: 10, y: 20 } });
  expect(readFlowDisplay(raw).workOverrides).toEqual({ step_1: { position: { x: 10, y: 20 } } });
  expect(() => writeFlowDisplay(doc, display, '{"schemaVersion":2}')).toThrow('版本过高');
  const graph = flowGraph(doc);
  expect([...graph.wires.values()].filter((e) => e.back)).toEqual([{ back: true, label: '打回' }]);
});

it('[WORK-B10] imports compatible documents without mutating the original or guessing future profiles', () => {
  const doc = { ...createBlankSubPlan('sample', '兼容', 'dev'), profile: 'lite' };
  const original = JSON.stringify(doc);
  expect(parseFlowDocumentSafe(original)).toMatchObject({ profile: 'canvas', serialContext: true });
  expect(JSON.stringify(doc)).toBe(original);
  for (const change of [
    { schemaVersion: 3 },
    { profile: 'future' },
    { subPlan: [{ id: 'x', kind: 'work', parents: [] }] },
  ]) {
    expect(parseFlowDocumentSafe(JSON.stringify({ ...doc, ...change }))).toBeNull();
  }
});
it('[WORK-B10] 拖动否出口只重连该出口，指向结束不计打回', () => {
  const doc: FlowDocument = {
    schemaVersion: 1,
    id: 'check',
    profile: 'canvas',
    name: '判断',
    nodes: [
      { id: 's', kind: 'start', name: '开始' },
      { id: 'a', kind: 'task', name: '开发' },
      { id: 'b', kind: 'branch', name: '验收通过吗', condition: 'true' },
      { id: 'e', kind: 'end', name: '结束' },
    ],
    edges: [
      { from: 's', to: 'a' },
      { from: 'a', to: 'b' },
      { from: 'b', to: 'e', exit: 'true' },
    ],
  };
  const back = connectWorkflow(doc, 'b', 'a', false, 'false');
  expect(back.edges.at(-1)).toMatchObject({
    from: 'b',
    to: 'a',
    exit: 'false',
    back: { kind: 'loop', maxLoops: 1 },
  });
  const done = connectWorkflow(back, 'b', 'e', false, 'false');
  expect(done.edges.filter((e) => e.from === 'b').map((e) => [e.exit, e.to, !!e.back])).toEqual([
    ['true', 'e', false],
    ['false', 'e', false],
  ]);
});
