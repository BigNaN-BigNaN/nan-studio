import { describe, expect, it } from 'vitest';
import { asPlanNodeId, asRunId, asTurnId } from '../kernel/brand.js';
import {
  type CanvasAnnotationRegion,
  type CanvasMaterialNode,
  computeObstacleAvoidanceOrthogonalPath,
  createEmptyCanvasSidecar,
  hitTestInkOwner,
  isCanvasAnnotationRegionValid,
  isCanvasMaterialNodeValid,
  normalizeCanvasDisplayState,
  normalizeCanvasGroups,
  normalizeCanvasViewport,
  polylineIntersectsRects,
  rectsOverlap,
  resolveNodesNonOverlap,
  resolveRectAgainstObstacles,
  segmentIntersectsRect,
} from './canvas-sidecar.js';

describe('canvas display recovery', () => {
  it('[PLAN-B10] [PLAN-B11] UX-04 仅保留明确标记的自动位置，旧坐标按手动位置保护', () => {
    const point = { x: -30, y: 48 };
    const auto = { ...point, automatic: true };
    const state = normalizeCanvasDisplayState({
      workOverrides: {
        draft: { position: auto },
        manual: { position: point },
        legacy: auto,
        invalid: { position: { ...point, automatic: 'true' } },
      },
    });
    expect(state.workOverrides).toEqual({
      draft: { position: auto },
      manual: { position: point },
      legacy: { position: point },
      invalid: { position: point },
    });
  });

  it('[PLAN-B09] [PLAN-B25] recovers the first viable group and assigns each member once', () => {
    const anchor = { x: -2, y: 8 };
    const member = (nodeId: string) => ({ nodeId, offset: { x: 12, y: -6 } });
    const group = { id: 'g', name: '  ', anchor, members: [member('a'), member('b')] };
    const other = { ...group, id: 'h', name: '  设计  ', members: ['b', 'c', 'd'].map(member) };
    const groups = [
      null,
      { ...group, id: '__proto__' },
      { ...group, anchor: { x: Infinity, y: 0 } },
      { ...group, members: [member('a'), member('a'), { nodeId: 'c', offset: { x: 0 } }] },
      { ...group, members: [...group.members, member('a'), member('constructor')] },
      { ...other, id: 'g' },
      other,
    ];
    const recovered = normalizeCanvasDisplayState({ groups });
    expect(recovered.groups).toEqual([
      { ...group, name: '组 1' },
      { ...other, name: '设计', members: [member('c'), member('d')] },
    ]);
    expect(normalizeCanvasGroups(recovered.groups)).toEqual(recovered.groups);
    expect(normalizeCanvasGroups(recovered.groups, new Set(['a', 'c', 'd'].map(asPlanNodeId)))).toEqual([
      recovered.groups?.[1],
    ]);
    expect(
      normalizeCanvasDisplayState({ groupOverrides: { old: { collapsed: true } } }).groups,
    ).toBeUndefined();
  });

  it('[PLAN-B23] accepts complete viewports only within the canvas zoom limits', () => {
    for (const zoom of [0.18, 1.6]) {
      const viewport = { x: -31, y: 0, zoom };
      expect(normalizeCanvasViewport(viewport)).toEqual(viewport);
    }
    for (const zoom of [0.179, 1.601, Number.NaN, '1']) {
      expect(normalizeCanvasViewport({ x: 0, y: 2, zoom })).toBeUndefined();
    }
    expect(normalizeCanvasViewport({ x: Infinity, y: 1, zoom: 1 })).toBeUndefined();
  });

  it('[PLAN-B11] [PLAN-B23] preserves independent sizes and rejects invalid dimensions', () => {
    const compactSize = { width: 218, height: 72 },
      expandedSize = { width: 430, height: 300 };
    const state = normalizeCanvasDisplayState({
      workOverrides: { n: { compactSize, expandedSize } },
      groupOverrides: { g: { compactSize, expandedSize: { width: Infinity, height: 93 } } },
      materialOverrides: { m: { compactSize: { width: 0, height: 40 }, expandedSize } },
    });
    expect(state.workOverrides['n']).toEqual({ compactSize, expandedSize });
    expect(state.groupOverrides?.['g']).toEqual({ compactSize });
    expect(state.materialOverrides?.['m']).toEqual({ expandedSize });
  });
  it('[PLAN-B10] [PLAN-B23] recovers independent fields without mixing coordinates or coercing flags', () => {
    expect(
      normalizeCanvasDisplayState({
        workOverrides: {
          root: {
            position: { x: 1, y: Number.NaN },
            height: -2,
            width: 201,
            collapsed: false,
            stagesOpen: 'false',
            stageHistoryOpen: true,
          },
          constructor: { collapsed: true },
          ' ': {},
          bad: [],
        },
        materialOverrides: { m: { bodyExpanded: true, width: 400, collapsed: 1 } },
        groupOverrides: { g: { collapsed: false, bodyExpanded: true } },
      }),
    ).toEqual({
      workOverrides: { root: { width: 201, collapsed: false, stageHistoryOpen: true } },
      materialOverrides: { m: { bodyExpanded: true } },
      groupOverrides: { g: { collapsed: false } },
    });
  });
});

describe('canvas-sidecar geometry & ownership', () => {
  it('creates an empty sidecar with materials and annotations and without areas or stickies', () => {
    expect(createEmptyCanvasSidecar()).toEqual({
      schemaVersion: 1,
      materials: [],
      strokes: [],
      workOverrides: {},
      annotations: [],
    });
  });

  it('[PLAN-B13] validates pure color-block annotation region invariants', () => {
    const valid: CanvasAnnotationRegion = {
      id: 'ann-1',
      x: -40,
      y: 120,
      width: 320,
      height: 200,
      color: '#fef08a',
      label: '背景上下文',
    };
    expect(isCanvasAnnotationRegionValid(valid)).toBe(true);
    expect(
      isCanvasAnnotationRegionValid({
        id: 'ann-2',
        x: 0,
        y: 0,
        width: 180,
        height: 90,
        color: 'rgba(59, 130, 246, 0.16)',
      }),
    ).toBe(true);
    expect(isCanvasAnnotationRegionValid({ ...valid, id: '   ' })).toBe(false);
    expect(isCanvasAnnotationRegionValid({ ...valid, color: '' })).toBe(false);
    expect(isCanvasAnnotationRegionValid({ ...valid, width: 0 })).toBe(false);
    expect(isCanvasAnnotationRegionValid({ ...valid, height: -10 })).toBe(false);
    expect(isCanvasAnnotationRegionValid({ ...valid, x: Number.NaN })).toBe(false);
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
    const staticObstacle = { x: 380, y: 0, width: 220, height: 220 };
    const rects = resolveNodesNonOverlap(
      {
        n1: { x: 0, y: 0, width: 300, height: 150 },
        n2: { x: 100, y: 40, width: 300, height: 150 },
        n3: { x: 120, y: 60, width: 300, height: 150 },
      },
      'n1',
      20,
      [staticObstacle],
    );
    expect(rectsOverlap(rects['n1']!, rects['n2']!, 19)).toBe(false);
    expect(rectsOverlap(rects['n1']!, rects['n3']!, 19)).toBe(false);
    expect(rectsOverlap(rects['n2']!, rects['n3']!, 19)).toBe(false);
    expect(rectsOverlap(rects['n2']!, staticObstacle, 19)).toBe(false);
    expect(rectsOverlap(rects['n3']!, staticObstacle, 19)).toBe(false);
  });

  it('assigns ink stroke owner with precedence Work > Global and respects collapsed state', () => {
    const works = [
      {
        id: 'w1',
        rect: { x: 50, y: 50, width: 200, height: 120 },
        collapsed: false,
      },
      {
        id: 'w2',
        rect: { x: 300, y: 50, width: 200, height: 120 },
        collapsed: true,
      },
    ];

    expect(hitTestInkOwner({ x: 80, y: 80 }, works)).toEqual({
      ownerType: 'work',
      ownerId: 'w1',
    });
    expect(hitTestInkOwner({ x: 350, y: 80 }, works)).toEqual({
      ownerType: 'global',
      ownerId: null,
    });
    expect(hitTestInkOwner({ x: 700, y: 100 }, works)).toEqual({
      ownerType: 'global',
      ownerId: null,
    });
  });

  it('validates pinned material node invariants (source.kind === snapshot.kind, snapshotHash, geometry)', () => {
    const valid: CanvasMaterialNode = {
      id: 'mat-1',
      x: 100,
      y: 120,
      width: 280,
      height: 180,
      title: '第 1 轮对话摘要',
      createdAtMs: 1700000000000,
      source: {
        kind: 'turn',
        runId: asRunId('run-1'),
        turnId: asTurnId('turn-1'),
        turnIndex: 0,
        snapshotHash: '0123456789abcdef0123456789abcdef',
      },
      snapshot: {
        kind: 'turn',
        userPrompt: '请分析方案',
        assistantText: '已完成分析',
        partCount: 1,
        truncated: false,
      },
    };
    expect(isCanvasMaterialNodeValid(valid)).toBe(true);
    expect(isCanvasMaterialNodeValid({ ...valid, title: '   ' })).toBe(false);
    expect(
      isCanvasMaterialNodeValid({
        ...valid,
        snapshot: { kind: 'artifact', text: 'x', binary: false, truncated: false },
      }),
    ).toBe(false);
    expect(
      isCanvasMaterialNodeValid({
        ...valid,
        source: { ...valid.source, snapshotHash: 'not-a-hex-hash' },
      }),
    ).toBe(false);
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
