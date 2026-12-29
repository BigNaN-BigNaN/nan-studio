import type { PlanEdge, PlanNode } from '@nan-studio/protocol';
import { asPlanEdgeId, asPlanNodeId } from '@nan-studio/protocol';
import { describe, expect, it } from 'vitest';
import { buildPlanRenderEdges, layoutPlanGraph } from './planLayout.js';

const rootId = asPlanNodeId('root');
const aId = asPlanNodeId('node_a');
const archId = asPlanNodeId('node_arch');

const sampleNodes: readonly PlanNode[] = [
  { id: rootId, kind: 'root', title: 'Root', draft: false, status: 'running' },
  { id: aId, kind: 'work', title: 'Active Work', draft: false, status: 'running', folded: true },
  { id: archId, kind: 'work', title: 'Archived Work', draft: false, status: 'archived', folded: true },
];

const sampleEdges: readonly PlanEdge[] = [
  { id: asPlanEdgeId('e1'), from: rootId, to: aId, kind: 'branch', draft: false },
  { id: asPlanEdgeId('e2'), from: rootId, to: archId, kind: 'branch', draft: false },
];

describe('layoutPlanGraph', () => {
  it('hides archived nodes and their edges by default, and includes them when showArchived=true', () => {
    const hidden = layoutPlanGraph(sampleNodes, sampleEdges);
    expect(hidden.coords.has(aId)).toBe(true);
    expect(hidden.coords.has(archId)).toBe(false);
    expect(hidden.renderEdges.map((e) => e.to)).toEqual([aId]);

    const shown = layoutPlanGraph(sampleNodes, sampleEdges, { showArchived: true });
    expect(shown.coords.has(archId)).toBe(true);
    expect(shown.renderEdges).toHaveLength(2);
  });

  it('applies manualPositions overrides and expands canvas bounds accordingly', () => {
    const layout = layoutPlanGraph(sampleNodes, sampleEdges, {
      manualPositions: {
        [aId]: { x: 900, y: 700 },
      },
    });
    expect(layout.coords.get(aId)?.x).toBe(900);
    expect(layout.coords.get(aId)?.y).toBe(700);
    expect(layout.width).toBeGreaterThanOrEqual(900 + 280);
    expect(layout.height).toBeGreaterThanOrEqual(700 + 200);
  });

  it('[PLAN-B09] opens a v1.2.0 canvas with sticky references and preserves node references', () => {
    const legacyNode: PlanNode = {
      ...sampleNodes[1]!,
      sourceRefs: JSON.parse('{"nodeIds":["root"],"stickyIds":["sticky-1"]}'),
    };
    const nodes = [sampleNodes[0]!, legacyNode];
    const edges = [sampleEdges[0]!];
    const layout = layoutPlanGraph(nodes, edges);
    expect(layout.coords.has(aId)).toBe(true);
    expect(layout.renderEdges).toHaveLength(1);
    expect(buildPlanRenderEdges(nodes, edges)).toMatchObject([
      { kind: 'branch', from: rootId, to: aId },
      { kind: 'source_ref', from: rootId, to: aId, sourceIsMaterial: false },
    ]);
  });

  it('[PLAN-B06] [PLAN-C03] always renders source_ref dashed edges and skips deleted materials', () => {
    const derivedId = asPlanNodeId('node_derived');
    const nodes: readonly PlanNode[] = [
      { id: rootId, kind: 'root', title: 'Root', draft: false, status: 'completed' },
      { id: aId, kind: 'run', title: 'Source Chat', draft: false, status: 'completed' },
      {
        id: derivedId,
        kind: 'run',
        title: 'Derived Node',
        draft: false,
        status: 'running',
        sourceRefs: {
          nodeIds: [aId],
          materialIds: ['mat_live', 'mat_deleted'],
        },
      },
    ];
    const edges: readonly PlanEdge[] = [];

    const unselected = buildPlanRenderEdges(nodes, edges, {
      selectedNodeId: null,
      materialIds: new Set(['mat_live']),
    });
    expect(unselected.filter((e) => e.kind === 'source_ref')).toHaveLength(2);

    const otherSelected = buildPlanRenderEdges(nodes, edges, {
      selectedNodeId: aId,
      materialIds: new Set(['mat_live']),
    });
    expect(otherSelected.filter((e) => e.kind === 'source_ref')).toHaveLength(2);

    const selected = buildPlanRenderEdges(nodes, edges, {
      selectedNodeId: derivedId,
      materialIds: new Set(['mat_live']),
    });
    const refEdges = selected.filter((e) => e.kind === 'source_ref');
    expect(refEdges).toHaveLength(2);
    expect(refEdges.map((e) => ({ from: e.from, to: e.to, sourceIsMaterial: e.sourceIsMaterial }))).toEqual([
      { from: aId, to: derivedId, sourceIsMaterial: false },
      { from: 'mat_live', to: derivedId, sourceIsMaterial: true },
    ]);
  });
});
