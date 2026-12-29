import { type CanvasRect, DEFAULT_NODE_GAP, rectsOverlap } from '@nan-studio/protocol';
import { describe, expect, it } from 'vitest';
import { computeMaterialBatchRects } from './materialBatchLayout.js';

function assertNoPairwiseOverlap(rects: readonly CanvasRect[], gap = DEFAULT_NODE_GAP): void {
  for (let i = 0; i < rects.length; i += 1) {
    for (let j = i + 1; j < rects.length; j += 1) {
      expect(rectsOverlap(rects[i]!, rects[j]!, gap - 1)).toBe(false);
    }
  }
}

describe('materialBatchLayout', () => {
  it('[PLAN-A07] places 1, 3, and 6 material cards without overlapping each other or existing obstacles', () => {
    const sourceRect: CanvasRect = { x: 100, y: 100, width: 256, height: 136 };
    const existingObstacles: readonly CanvasRect[] = [
      sourceRect,
      { x: 400, y: 100, width: 256, height: 136 }, // occupies immediate right slot
    ];

    // 1 card
    const one = computeMaterialBatchRects({
      count: 1,
      sourceRects: [sourceRect],
      existingObstacles,
    });
    expect(one).toHaveLength(1);
    expect(rectsOverlap(one[0]!, existingObstacles[0]!, 0)).toBe(false);
    expect(rectsOverlap(one[0]!, existingObstacles[1]!, 0)).toBe(false);

    // 3 cards (1-column vertical stack)
    const three = computeMaterialBatchRects({
      count: 3,
      sourceRects: [sourceRect],
      existingObstacles,
    });
    expect(three).toHaveLength(3);
    assertNoPairwiseOverlap(three);
    for (const r of three) {
      for (const obs of existingObstacles) {
        expect(rectsOverlap(r, obs, 0)).toBe(false);
      }
    }

    // 6 cards (2-column grid)
    const six = computeMaterialBatchRects({
      count: 6,
      sourceRects: [sourceRect],
      existingObstacles,
    });
    expect(six).toHaveLength(6);
    assertNoPairwiseOverlap(six);
    const distinctX = new Set(six.map((r) => r.x));
    expect(distinctX.size).toBeGreaterThanOrEqual(2);
    for (const r of six) {
      for (const obs of existingObstacles) {
        expect(rectsOverlap(r, obs, 0)).toBe(false);
      }
    }
  });

  it('[PLAN-B10] never mutates existing obstacles and uses fallback anchor when sourceRects is empty', () => {
    const obstacle: CanvasRect = { x: 300, y: 200, width: 220, height: 112 };
    const obstaclesSnapshot = [{ ...obstacle }];

    const placed = computeMaterialBatchRects({
      count: 2,
      sourceRects: [],
      fallbackRect: { x: 80, y: 80, width: 220, height: 112 },
      existingObstacles: obstaclesSnapshot,
    });

    expect(placed).toHaveLength(2);
    assertNoPairwiseOverlap(placed);
    expect(obstaclesSnapshot[0]).toEqual(obstacle);
    for (const r of placed) {
      expect(rectsOverlap(r, obstacle, 0)).toBe(false);
    }
  });
});
