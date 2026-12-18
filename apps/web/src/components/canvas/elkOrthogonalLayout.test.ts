import { describe, expect, it } from 'vitest';
import {
  checkGenericLayoutOverlap,
  createElkInstance,
  estimateNodeGeometry,
  type GenericGraphEdgeInput,
  type GenericGraphNodeInput,
  layoutGenericGraphWithElk,
  type NodeGeometry,
  roundedOrthogonalPath,
  SUBFLOW_ELK_OPTIONS,
  translateEdgeRoute,
} from './elkOrthogonalLayout.js';

describe('elkOrthogonalLayout', () => {
  it('lays out LiteFlow DAG with loopback edge cleanly with zero overlaps', async () => {
    const elk = createElkInstance();
    const nodes: GenericGraphNodeInput[] = [
      { id: 'start', defaultWidth: 164, defaultHeight: 74, sourceHandleIds: ['out'], targetHandleIds: [] },
      { id: 'plan', defaultWidth: 232, defaultHeight: 96 },
      { id: 'impl', defaultWidth: 232, defaultHeight: 96 },
      { id: 'gate', defaultWidth: 224, defaultHeight: 98, sourceHandleIds: ['out', 'fail'] },
      { id: 'end', defaultWidth: 164, defaultHeight: 74, sourceHandleIds: [], targetHandleIds: ['in'] },
    ];
    const edges: GenericGraphEdgeInput[] = [
      { id: 'e1', source: 'start', target: 'plan' },
      { id: 'e2', source: 'plan', target: 'impl' },
      { id: 'e3', source: 'impl', target: 'gate' },
      { id: 'e4', source: 'gate', sourceHandle: 'out', target: 'end', label: '通过' },
      { id: 'e_back', source: 'gate', sourceHandle: 'fail', target: 'plan', label: '打回', loopback: true },
    ];

    const laid = await layoutGenericGraphWithElk(nodes, edges, elk);
    expect(Object.keys(laid.positions)).toHaveLength(5);
    expect(laid.positions['impl']!.x).toBeGreaterThan(laid.positions['plan']!.x);
    expect(laid.routes['e_back']?.points.length).toBeGreaterThanOrEqual(2);
    expect(roundedOrthogonalPath(laid.routes['e_back']!.points)).toContain('M ');

    const check = checkGenericLayoutOverlap(nodes, edges, laid);
    expect(check.issues).toEqual([]);
  });

  it('re-layouts Case graph without overlaps when a child Work node expands in-place', async () => {
    const elk = createElkInstance();
    const nodes: GenericGraphNodeInput[] = [
      { id: 'root', defaultWidth: 244, defaultHeight: 112, targetHandleIds: [] },
      { id: 'w1', defaultWidth: 268, defaultHeight: 420 },
      { id: 'w2', defaultWidth: 248, defaultHeight: 118 },
      { id: 'wait1', defaultWidth: 248, defaultHeight: 118 },
      { id: 'join1', defaultWidth: 248, defaultHeight: 118 },
    ];
    const edges: GenericGraphEdgeInput[] = [
      { id: 'e1', source: 'root', target: 'w1' },
      { id: 'e2', source: 'root', target: 'w2' },
      { id: 'e3', source: 'root', target: 'wait1' },
      { id: 'e4', source: 'w1', target: 'join1' },
      { id: 'e5', source: 'w2', target: 'join1' },
      { id: 'e6', source: 'wait1', target: 'join1' },
    ];

    const measured = new Map<string, NodeGeometry>();
    for (const n of nodes) {
      measured.set(n.id, estimateNodeGeometry(n));
    }

    const laid = await layoutGenericGraphWithElk(nodes, edges, elk, { measured });
    const check = checkGenericLayoutOverlap(nodes, edges, laid, measured);
    expect(check.issues).toEqual([]);
    // Expanded w1 (height 420) must not collide vertically with sibling w2
    const w1Pos = laid.positions['w1']!;
    const w2Pos = laid.positions['w2']!;
    const verticalSeparation = w1Pos.y < w2Pos.y ? w2Pos.y - (w1Pos.y + 420) : w1Pos.y - (w2Pos.y + 118);
    expect(verticalSeparation).toBeGreaterThanOrEqual(20);
  });

  it('lays out nested subflow graph + outer Case container cleanly with zero overlaps in both levels', async () => {
    const elk = createElkInstance();
    const subNodes: GenericGraphNodeInput[] = [
      { id: 's', defaultWidth: 124, defaultHeight: 60, sourceHandleIds: ['out'], targetHandleIds: [] },
      { id: 't1', defaultWidth: 196, defaultHeight: 88 },
      { id: 'g1', defaultWidth: 196, defaultHeight: 108, sourceHandleIds: ['out', 'reject'] },
      { id: 'e', defaultWidth: 124, defaultHeight: 60, sourceHandleIds: [], targetHandleIds: ['in'] },
    ];
    const subEdges: GenericGraphEdgeInput[] = [
      { id: 'se1', source: 's', target: 't1' },
      { id: 'se2', source: 't1', target: 'g1' },
      { id: 'se3', source: 'g1', sourceHandle: 'out', target: 'e', label: '通过' },
      { id: 'se4', source: 'g1', sourceHandle: 'reject', target: 't1', label: '打回', loopback: true },
    ];

    const subLaid = await layoutGenericGraphWithElk(subNodes, subEdges, elk, {
      origin: 0,
      layoutOptions: SUBFLOW_ELK_OPTIONS,
    });
    expect(subLaid.bounds).toBeDefined();
    expect(checkGenericLayoutOverlap(subNodes, subEdges, subLaid).issues).toEqual([]);

    const padX = 24;
    const headerH = 88;
    const padTop = 18;
    const padBottom = 22;
    const containerW = Math.max(380, Math.ceil((subLaid.bounds?.width ?? 320) + padX * 2));
    const containerH = Math.max(
      210,
      Math.ceil(headerH + padTop + (subLaid.bounds?.height ?? 140) + padBottom),
    );

    const outerNodes: GenericGraphNodeInput[] = [
      { id: 'root', defaultWidth: 248, defaultHeight: 112, targetHandleIds: [] },
      { id: 'w1', defaultWidth: containerW, defaultHeight: containerH },
      { id: 'w2', defaultWidth: 248, defaultHeight: 132 },
      { id: 'join1', defaultWidth: 248, defaultHeight: 118 },
    ];
    const outerEdges: GenericGraphEdgeInput[] = [
      { id: 'e1', source: 'root', target: 'w1' },
      { id: 'e2', source: 'root', target: 'w2' },
      { id: 'e3', source: 'w1', target: 'join1' },
      { id: 'e4', source: 'w2', target: 'join1' },
    ];

    const outerLaid = await layoutGenericGraphWithElk(outerNodes, outerEdges, elk);
    expect(checkGenericLayoutOverlap(outerNodes, outerEdges, outerLaid).issues).toEqual([]);

    const cPos = outerLaid.positions['w1']!;
    const translated = translateEdgeRoute(subLaid.routes['se4'], cPos.x + padX, cPos.y + headerH + padTop);
    expect(translated?.points[0]?.x).toBeGreaterThan(cPos.x);
  });
});
