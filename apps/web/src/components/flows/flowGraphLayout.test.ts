import type { FlowDocument } from '@nan-studio/protocol';
import { describe, expect, it } from 'vitest';
import {
  createBlankLiteFlow,
  getUpstreamAncestors,
  layoutFlowGraph,
  parseCanvasPositionsSafe,
  serializeCanvasDocument,
  summarizeFlowDocument,
  validateLiteFlowClientSide,
} from './flowGraphLayout.js';

describe('Lite Flow graph layout & client validation', () => {
  it('lays out a blank lite flow left-to-right with orthogonal forward and reject loopback edges', () => {
    const doc = createBlankLiteFlow('demo-lite', '示例轻度流', 'developer');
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
    expect(summarizeFlowDocument(doc)).toContain('1 人工 Gate');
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

    const diags = validateLiteFlowClientSide(doc);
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
