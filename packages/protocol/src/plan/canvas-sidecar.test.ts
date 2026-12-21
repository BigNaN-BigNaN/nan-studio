import { describe, expect, it } from 'vitest';
import {
  type CanvasArea,
  DEFAULT_AREA_GAP,
  getEffectiveAreaRect,
  hitTestInkOwner,
  rectsOverlap,
  resolveAreaNonOverlap,
  resolveNodesNonOverlap,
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

  it('resolves overlapping top-level node rectangles without overlap', () => {
    const rects = resolveNodesNonOverlap(
      {
        n1: { x: 0, y: 0, width: 300, height: 150 },
        n2: { x: 100, y: 40, width: 300, height: 150 },
        n3: { x: 120, y: 60, width: 300, height: 150 },
      },
      'n1',
      20,
    );
    expect(rectsOverlap(rects['n1']!, rects['n2']!, 19)).toBe(false);
    expect(rectsOverlap(rects['n1']!, rects['n3']!, 19)).toBe(false);
    expect(rectsOverlap(rects['n2']!, rects['n3']!, 19)).toBe(false);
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
});
