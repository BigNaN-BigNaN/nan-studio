import { describe, expect, it } from 'vitest';
import {
  type CanvasArea,
  type CanvasNodeBox,
  computeAreaBoundsForRects,
  computeObstacleAvoidanceOrthogonalPath,
  DEFAULT_AREA_GAP,
  DEFAULT_NODE_GAP,
  expandAreaToContainRects,
  getEffectiveAreaRect,
  getStickyDisplayTitle,
  hasStickyTitle,
  hitTestAreaAtPoint,
  hitTestAreaMembership,
  hitTestInkOwner,
  normalizeStickyTitle,
  type PlanCanvasSidecarState,
  polylineIntersectsRects,
  rectsOverlap,
  resolveAllAreasNonOverlap,
  resolveAreaNonOverlap,
  resolveCanvasNonOverlap,
  resolveExternalNodesAgainstAreas,
  resolveNodesNonOverlap,
  resolveRectAgainstObstacles,
  segmentIntersectsRect,
  translateSidecarItemsForAreaShifts,
} from './canvas-sidecar.js';

describe('canvas-sidecar geometry & ownership', () => {
  it('prevents two Areas from overlapping when moving or expanding', () => {
    const a1: CanvasArea = {
      id: 'a1',
      title: '区域 1',
      color: 'blue',
      x: 100,
      y: 100,
      width: 300,
      height: 200,
      collapsed: false,
    };
    const a2: CanvasArea = {
      id: 'a2',
      title: '区域 2',
      color: 'purple',
      x: 220,
      y: 140,
      width: 280,
      height: 200,
      collapsed: false,
    };

    const resolved = resolveAreaNonOverlap([a1, a2], 'a2', DEFAULT_AREA_GAP);
    const r1 = getEffectiveAreaRect(resolved[0]!);
    const r2 = getEffectiveAreaRect(resolved[1]!);
    expect(rectsOverlap(r1, r2, DEFAULT_AREA_GAP - 1)).toBe(false);
  });

  it('keeps anchor Area fixed and pushes others in push-others mode', () => {
    const a1: CanvasArea = {
      id: 'a1',
      title: '展开区域',
      color: 'blue',
      x: 100,
      y: 100,
      width: 340,
      height: 260,
      collapsed: false,
    };
    const a2: CanvasArea = {
      id: 'a2',
      title: '相邻区域',
      color: 'amber',
      x: 360,
      y: 120,
      width: 260,
      height: 200,
      collapsed: false,
    };

    const resolved = resolveAllAreasNonOverlap([a1, a2], {
      anchorId: 'a1',
      mode: 'push-others',
      gap: DEFAULT_AREA_GAP,
    });
    expect(resolved[0]!.x).toBe(100);
    expect(resolved[0]!.y).toBe(100);
    expect(
      rectsOverlap(
        getEffectiveAreaRect(resolved[0]!),
        getEffectiveAreaRect(resolved[1]!),
        DEFAULT_AREA_GAP - 1,
      ),
    ).toBe(false);
  });

  it('avoids oscillation between two adjacent obstacles and handles fractional rects', () => {
    const obstacles = [
      { x: 0.4, y: 0, width: 120.3, height: 200 },
      { x: 180.6, y: 0, width: 120.2, height: 200 },
    ];
    const moving = { x: 80.2, y: 40.4, width: 160.4, height: 100.3 };
    const resolved = resolveRectAgainstObstacles(moving, obstacles, 20);
    for (const obs of obstacles) {
      expect(rectsOverlap(resolved, obs, 19)).toBe(false);
    }
  });

  it('resolves overlapping top-level node rectangles without overlap or hitting static obstacles', () => {
    const areaObstacle = { x: 380, y: 0, width: 220, height: 220 };
    const rects = resolveNodesNonOverlap(
      {
        n1: { x: 0, y: 0, width: 300, height: 150 },
        n2: { x: 100, y: 40, width: 300, height: 150 },
        n3: { x: 120, y: 60, width: 300, height: 150 },
      },
      'n1',
      20,
      [areaObstacle],
    );
    expect(rectsOverlap(rects['n1']!, rects['n2']!, 19)).toBe(false);
    expect(rectsOverlap(rects['n1']!, rects['n3']!, 19)).toBe(false);
    expect(rectsOverlap(rects['n2']!, rects['n3']!, 19)).toBe(false);
    expect(rectsOverlap(rects['n2']!, areaObstacle, 19)).toBe(false);
    expect(rectsOverlap(rects['n3']!, areaObstacle, 19)).toBe(false);
  });

  it('assigns ink stroke owner with precedence Work > Area > Global and respects collapsed state', () => {
    const areas: CanvasArea[] = [
      { id: 'a1', title: 'A1', color: 'blue', x: 0, y: 0, width: 500, height: 500, collapsed: false },
      { id: 'a2', title: 'A2', color: 'amber', x: 600, y: 0, width: 300, height: 300, collapsed: true },
    ];
    const works = [
      {
        id: 'w1',
        rect: { x: 50, y: 50, width: 200, height: 120 },
        collapsed: false,
        areaId: 'a1',
      },
    ];

    expect(hitTestInkOwner({ x: 80, y: 80 }, areas, works)).toEqual({
      ownerType: 'work',
      ownerId: 'w1',
    });
    expect(hitTestInkOwner({ x: 350, y: 350 }, areas, works)).toEqual({
      ownerType: 'area',
      ownerId: 'a1',
    });
    expect(hitTestInkOwner({ x: 700, y: 100 }, areas, works)).toEqual({
      ownerType: 'global',
      ownerId: null,
    });
  });

  it('supports optional sticky title normalization and display helpers', () => {
    expect(hasStickyTitle({ tag: '' })).toBe(false);
    expect(hasStickyTitle({ tag: '   ' })).toBe(false);
    expect(hasStickyTitle({ tag: '风险提示' })).toBe(true);
    expect(normalizeStickyTitle('  待确认  ')).toBe('待确认');
    expect(normalizeStickyTitle('   ')).toBe('');
    expect(getStickyDisplayTitle({ tag: '' })).toBeNull();
    expect(getStickyDisplayTitle({ tag: ' 架构备注 ' })).toBe('架构备注');
  });

  it('hit-tests Area membership by center point and ignores collapsed Areas', () => {
    const areas: CanvasArea[] = [
      { id: 'a1', title: 'A1', color: 'blue', x: 100, y: 100, width: 320, height: 240, collapsed: false },
      { id: 'a2', title: 'A2', color: 'purple', x: 500, y: 100, width: 300, height: 240, collapsed: true },
    ];

    expect(hitTestAreaAtPoint({ x: 200, y: 200 }, areas)?.id).toBe('a1');
    expect(hitTestAreaAtPoint({ x: 550, y: 130 }, areas)).toBeNull();

    // Center inside a1 -> owned by a1
    expect(hitTestAreaMembership({ x: 150, y: 150, width: 140, height: 100 }, areas)?.id).toBe('a1');
    // Only corner overlaps a1, center is outside -> null
    expect(hitTestAreaMembership({ x: 10, y: 150, width: 120, height: 100 }, areas)).toBeNull();
    // Dragged over collapsed a2 -> null
    expect(hitTestAreaMembership({ x: 520, y: 105, width: 120, height: 60 }, areas)).toBeNull();
  });

  it('computes enclosing Area bounds and expands Area to contain owned nodes', () => {
    const bounds = computeAreaBoundsForRects([
      { x: 100, y: 100, width: 200, height: 100 },
      { x: 340, y: 160, width: 180, height: 90 },
    ]);
    expect(bounds).toEqual({ x: 76, y: 52, width: 468, height: 222 });

    const area: CanvasArea = {
      id: 'a1',
      title: 'A1',
      color: 'blue',
      x: 100,
      y: 100,
      width: 260,
      height: 180,
      collapsed: false,
    };
    const expanded = expandAreaToContainRects(area, [{ x: 120, y: 150, width: 300, height: 160 }]);
    expect(expanded.x).toBe(96);
    expect(expanded.width).toBe(348);
    expect(expanded.height).toBe(234);
  });

  it('enforces all three non-overlap rules and translates Area-owned items together', () => {
    const a1: CanvasArea = {
      id: 'a1',
      title: 'A1',
      color: 'blue',
      x: 100,
      y: 100,
      width: 360,
      height: 260,
      collapsed: false,
    };
    const a2: CanvasArea = {
      id: 'a2',
      title: 'A2',
      color: 'purple',
      x: 420,
      y: 120,
      width: 280,
      height: 220,
      collapsed: false,
    };
    const a3Collapsed: CanvasArea = {
      id: 'a3',
      title: 'A3',
      color: 'amber',
      x: 100,
      y: 500,
      width: 300,
      height: 240,
      collapsed: true,
    };

    const nodes: CanvasNodeBox[] = [
      { id: 'w1', kind: 'work', areaId: 'a1', rect: { x: 130, y: 160, width: 220, height: 120 } },
      { id: 'w2', kind: 'work', areaId: 'a2', rect: { x: 440, y: 170, width: 200, height: 110 } },
      // External node overlapping expanding a1
      { id: 's_ext', kind: 'sticky', areaId: null, rect: { x: 380, y: 200, width: 210, height: 104 } },
      // Hidden node inside collapsed a3 (must remain untouched)
      { id: 'w_hidden', kind: 'work', areaId: 'a3', rect: { x: 120, y: 550, width: 200, height: 100 } },
    ];

    const result = resolveCanvasNonOverlap(
      { areas: [a1, a2, a3Collapsed], nodes },
      { anchorAreaId: 'a1', areaOverlapMode: 'push-others' },
    );

    const rA1 = getEffectiveAreaRect(result.areas[0]!);
    const rA2 = getEffectiveAreaRect(result.areas[1]!);
    expect(rectsOverlap(rA1, rA2, DEFAULT_AREA_GAP - 1)).toBe(false);

    // a2 shifted, and w2 owned by a2 shifted with it
    expect(result.areaShifts['a2']).toBeDefined();
    const w2Resolved = result.nodes.find((n) => n.id === 'w2')!;
    expect(w2Resolved.rect.x).toBe(440 + result.areaShifts['a2']!.x);
    expect(w2Resolved.rect.y).toBe(170 + result.areaShifts['a2']!.y);

    // External sticky pushed clear of ALL Areas and visible nodes
    const sExt = result.nodes.find((n) => n.id === 's_ext')!;
    expect(rectsOverlap(sExt.rect, rA1, DEFAULT_NODE_GAP - 1)).toBe(false);
    expect(rectsOverlap(sExt.rect, rA2, DEFAULT_NODE_GAP - 1)).toBe(false);
    expect(rectsOverlap(sExt.rect, w2Resolved.rect, DEFAULT_NODE_GAP - 1)).toBe(false);

    // Hidden node inside collapsed a3 stays put
    const hidden = result.nodes.find((n) => n.id === 'w_hidden')!;
    expect(hidden.rect).toEqual({ x: 120, y: 550, width: 200, height: 100 });

    // Sidecar translation keeps owned stickies & strokes aligned with shifted Area a2
    const sidecar: PlanCanvasSidecarState = {
      schemaVersion: 1,
      areas: result.areas,
      stickies: [
        {
          id: 'st2',
          areaId: 'a2',
          x: 450,
          y: 180,
          width: 210,
          height: 104,
          color: 'yellow',
          tag: '',
          text: 'x',
        },
      ],
      strokes: [
        { id: 'sk_a2', ownerType: 'area', ownerId: 'a2', color: '#58a6ff', points: [[460, 190]] },
        { id: 'sk_w2', ownerType: 'work', ownerId: 'w2', color: '#f85149', points: [[470, 200]] },
        { id: 'sk_g', ownerType: 'global', ownerId: null, color: '#3fb950', points: [[10, 10]] },
      ],
      workOverrides: {
        w2: { areaId: 'a2' },
      },
    };
    const shifted = translateSidecarItemsForAreaShifts(sidecar, result.areaShifts);
    const dx2 = result.areaShifts['a2']!.x;
    const dy2 = result.areaShifts['a2']!.y;
    expect(shifted.stickies[0]!.x).toBe(450 + dx2);
    expect(shifted.strokes[0]!.points[0]).toEqual([460 + dx2, 190 + dy2]);
    expect(shifted.strokes[1]!.points[0]).toEqual([470 + dx2, 200 + dy2]);
    expect(shifted.strokes[2]!.points[0]).toEqual([10, 10]);
  });

  it('pushes external nodes out of Areas without moving internal nodes of that Area', () => {
    const area: CanvasArea = {
      id: 'a1',
      title: 'A1',
      color: 'blue',
      x: 100,
      y: 100,
      width: 300,
      height: 200,
      collapsed: false,
    };
    const nodes: CanvasNodeBox[] = [
      { id: 'inside', kind: 'sticky', areaId: 'a1', rect: { x: 130, y: 150, width: 160, height: 90 } },
      { id: 'outside', kind: 'sticky', areaId: null, rect: { x: 350, y: 150, width: 160, height: 90 } },
    ];
    const resolved = resolveExternalNodesAgainstAreas(nodes, [area], DEFAULT_NODE_GAP);
    expect(resolved[0]!.rect).toEqual(nodes[0]!.rect);
    expect(rectsOverlap(resolved[1]!.rect, getEffectiveAreaRect(area), DEFAULT_NODE_GAP - 1)).toBe(false);
  });

  it('computes obstacle-avoiding orthogonal paths for forward and back edges', () => {
    const blocker = { x: 260, y: 80, width: 140, height: 140 };
    expect(segmentIntersectsRect({ x: 200, y: 150 }, { x: 460, y: 150 }, blocker, 16)).toBe(true);
    expect(segmentIntersectsRect({ x: 244, y: 64 }, { x: 416, y: 64 }, blocker, 16)).toBe(false);

    const forwardPath = computeObstacleAvoidanceOrthogonalPath({
      start: { x: 200, y: 150 },
      end: { x: 460, y: 150 },
      sourceSide: 'right',
      targetSide: 'left',
      obstacles: [
        { x: 0, y: 100, width: 200, height: 100 },
        blocker,
        { x: 460, y: 100, width: 200, height: 100 },
      ],
      padding: 16,
    });
    expect(forwardPath.length).toBeGreaterThan(2);
    expect(polylineIntersectsRects(forwardPath.slice(1, -1), [blocker], 16)).toBe(false);

    // Back edge should detour around both source and target bodies instead of piercing through them
    const sourceRect = { x: 400, y: 100, width: 200, height: 100 };
    const targetRect = { x: 0, y: 100, width: 200, height: 100 };
    const backPath = computeObstacleAvoidanceOrthogonalPath({
      start: { x: 600, y: 150 },
      end: { x: 0, y: 150 },
      sourceSide: 'right',
      targetSide: 'left',
      obstacles: [sourceRect, targetRect],
      padding: 16,
    });
    expect(polylineIntersectsRects(backPath.slice(1, -1), [sourceRect, targetRect], 16)).toBe(false);
  });
});
