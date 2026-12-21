import { describe, expect, it } from 'vitest';
import {
  computeObstacleAvoidanceOrthogonalPath,
  createEmptyCanvasSidecar,
  getStickyDisplayTitle,
  hasStickyTitle,
  hitTestInkOwner,
  normalizeStickyTitle,
  polylineIntersectsRects,
  rectsOverlap,
  resolveNodesNonOverlap,
  resolveRectAgainstObstacles,
  segmentIntersectsRect,
} from './canvas-sidecar.js';

describe('canvas-sidecar geometry & ownership', () => {
  it('creates an empty sidecar without areas', () => {
    expect(createEmptyCanvasSidecar()).toEqual({
      schemaVersion: 1,
      stickies: [],
      strokes: [],
      workOverrides: {},
    });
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

  it('supports optional sticky title normalization and display helpers', () => {
    expect(hasStickyTitle({ tag: '' })).toBe(false);
    expect(hasStickyTitle({ tag: '   ' })).toBe(false);
    expect(hasStickyTitle({ tag: '风险提示' })).toBe(true);
    expect(normalizeStickyTitle('  待确认  ')).toBe('待确认');
    expect(normalizeStickyTitle('   ')).toBe('');
    expect(getStickyDisplayTitle({ tag: '' })).toBeNull();
    expect(getStickyDisplayTitle({ tag: ' 架构备注 ' })).toBe('架构备注');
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
