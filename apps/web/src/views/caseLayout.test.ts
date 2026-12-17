import type { CaseEdge, CaseNode } from '@nan-studio/protocol';
import { asCaseEdgeId, asCaseNodeId } from '@nan-studio/protocol';
import { describe, expect, it } from 'vitest';
import { layoutCaseGraph } from './caseLayout.js';

const rootId = asCaseNodeId('root');
const aId = asCaseNodeId('node_a');
const archId = asCaseNodeId('node_arch');

const sampleNodes: readonly CaseNode[] = [
  { id: rootId, kind: 'root', title: 'Root', draft: false, status: 'running' },
  { id: aId, kind: 'work', title: 'Active Work', draft: false, status: 'running', folded: true },
  { id: archId, kind: 'work', title: 'Archived Work', draft: false, status: 'archived', folded: true },
];

const sampleEdges: readonly CaseEdge[] = [
  { id: asCaseEdgeId('e1'), from: rootId, to: aId, kind: 'branch', draft: false },
  { id: asCaseEdgeId('e2'), from: rootId, to: archId, kind: 'branch', draft: false },
];

describe('layoutCaseGraph', () => {
  it('hides archived nodes and their edges by default, and includes them when showArchived=true', () => {
    const hidden = layoutCaseGraph(sampleNodes, sampleEdges);
    expect(hidden.coords.has(aId)).toBe(true);
    expect(hidden.coords.has(archId)).toBe(false);
    expect(hidden.renderEdges.map((e) => e.to)).toEqual([aId]);

    const shown = layoutCaseGraph(sampleNodes, sampleEdges, { showArchived: true });
    expect(shown.coords.has(archId)).toBe(true);
    expect(shown.renderEdges).toHaveLength(2);
  });

  it('applies manualPositions overrides and expands canvas bounds accordingly', () => {
    const layout = layoutCaseGraph(sampleNodes, sampleEdges, {
      manualPositions: {
        [aId]: { x: 900, y: 700 },
      },
    });
    expect(layout.coords.get(aId)?.x).toBe(900);
    expect(layout.coords.get(aId)?.y).toBe(700);
    expect(layout.width).toBeGreaterThanOrEqual(900 + 280);
    expect(layout.height).toBeGreaterThanOrEqual(700 + 200);
  });
});
