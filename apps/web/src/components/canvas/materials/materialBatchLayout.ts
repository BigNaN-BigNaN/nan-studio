import { type CanvasRect, DEFAULT_NODE_GAP } from '@nan-studio/protocol';
import { MATERIAL_DEFAULT_HEIGHT, MATERIAL_DEFAULT_WIDTH } from '../display/canvasSidecarStore.js';
import { findNonOverlapPositionForNewItem } from '../layout/canvasViewModel.js';

export interface ComputeMaterialBatchRectsInput {
  readonly count: number;
  readonly sourceRects: readonly CanvasRect[];
  readonly fallbackRect?: CanvasRect;
  readonly existingObstacles: readonly CanvasRect[];
  readonly cardWidth?: number;
  readonly cardHeight?: number;
  readonly gap?: number;
}

const DEFAULT_FALLBACK_RECT: CanvasRect = { x: 120, y: 120, width: 220, height: 112 };
const ANCHOR_HORIZONTAL_OFFSET = 44;

function computeBoundingRect(rects: readonly CanvasRect[]): CanvasRect {
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const r of rects) {
    if (r.x < minX) minX = r.x;
    if (r.y < minY) minY = r.y;
    if (r.x + r.width > maxX) maxX = r.x + r.width;
    if (r.y + r.height > maxY) maxY = r.y + r.height;
  }
  return {
    x: minX,
    y: minY,
    width: Math.max(0, maxX - minX),
    height: Math.max(0, maxY - minY),
  };
}

/**
 * Compute non-overlapping canvas rectangles for a batch of newly confirmed material cards.
 * - 1 card: placed immediately to the right of the source bounding box.
 * - 2-5 cards: stacked in a single vertical column.
 * - 6+ cards: arranged in a 2-column grid.
 * Existing obstacles are never moved; each placed card is added to the obstacle list for subsequent cards.
 */
export function computeMaterialBatchRects(input: ComputeMaterialBatchRectsInput): readonly CanvasRect[] {
  const {
    count,
    sourceRects,
    fallbackRect,
    existingObstacles,
    cardWidth = MATERIAL_DEFAULT_WIDTH,
    cardHeight = MATERIAL_DEFAULT_HEIGHT,
    gap = DEFAULT_NODE_GAP,
  } = input;

  if (count <= 0) return [];

  const anchor =
    sourceRects.length > 0 ? computeBoundingRect(sourceRects) : (fallbackRect ?? DEFAULT_FALLBACK_RECT);

  const baseX = Math.round(anchor.x + anchor.width + ANCHOR_HORIZONTAL_OFFSET);
  const baseY = Math.round(anchor.y);
  const columns = count >= 6 ? 2 : 1;

  const obstacles: CanvasRect[] = [...existingObstacles];
  const placedRects: CanvasRect[] = [];

  for (let i = 0; i < count; i += 1) {
    const col = i % columns;
    const row = Math.floor(i / columns);
    const desired: CanvasRect = {
      x: baseX + col * (cardWidth + gap),
      y: baseY + row * (cardHeight + gap),
      width: cardWidth,
      height: cardHeight,
    };
    const pos = findNonOverlapPositionForNewItem({
      id: `__batch_mat_${i}`,
      desired,
      existingObstacles: obstacles,
      gap,
    });
    const finalRect: CanvasRect = {
      x: Math.round(pos.x),
      y: Math.round(pos.y),
      width: cardWidth,
      height: cardHeight,
    };
    placedRects.push(finalRect);
    obstacles.push(finalRect);
  }

  return placedRects;
}
