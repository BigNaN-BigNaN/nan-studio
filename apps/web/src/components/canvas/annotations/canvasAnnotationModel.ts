import type { CanvasAnnotationRegion, CanvasRect } from '@nan-studio/protocol';

export interface AnnotationPaletteColor {
  readonly value: string;
  readonly label: string;
}

export const ANNOTATION_PALETTE: readonly AnnotationPaletteColor[] = [
  { value: '#58a6ff', label: '雾蓝' },
  { value: '#3fb950', label: '青绿' },
  { value: '#d29922', label: '暖琥珀' },
  { value: '#f85149', label: '珊瑚红' },
  { value: '#a371f7', label: '薰衣紫' },
  { value: '#8b949e', label: '中性灰' },
];

export const DEFAULT_ANNOTATION_COLOR = '#58a6ff';
export const DEFAULT_ANNOTATION_WIDTH = 360;
export const DEFAULT_ANNOTATION_HEIGHT = 240;
export const MIN_ANNOTATION_WIDTH = 160;
export const MIN_ANNOTATION_HEIGHT = 100;

export type AnnotationResizeHandle = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w';
export type AnnotationInteractionMode = 'select' | 'hand' | 'passthrough';

export const HAND_ANNOTATION_CLICK_THRESHOLD_PX = 4;

/**
 * In hand mode, a pointer press/release with screen displacement strictly less than 4px
 * counts as a click to select the annotation; >= 4px pans the canvas instead.
 */
export function isHandAnnotationClick(dxPx: number, dyPx: number): boolean {
  return Math.hypot(dxPx, dyPx) < HAND_ANNOTATION_CLICK_THRESHOLD_PX;
}

export interface CanvasViewportSnapshot {
  readonly x: number;
  readonly y: number;
  readonly zoom: number;
}

/**
 * Compute the updated ReactFlow viewport when panning from an annotation header/edge in hand mode.
 */
export function computeHandPanViewport(
  startViewport: CanvasViewportSnapshot,
  dxPx: number,
  dyPx: number,
): CanvasViewportSnapshot {
  return {
    x: startViewport.x + dxPx,
    y: startViewport.y + dyPx,
    zoom: startViewport.zoom,
  };
}

export interface ParsedAnnotationLabel {
  readonly title: string;
  readonly description: string;
}

/**
 * Split protocol `label` into a single-line title and optional multi-line description.
 * Kept in `label` so it remains 100% compatible with `CanvasAnnotationRegion` schema.
 */
export function parseAnnotationLabel(label?: string): ParsedAnnotationLabel {
  if (!label) return { title: '', description: '' };
  const idx = label.indexOf('\n');
  if (idx === -1) {
    return { title: label, description: '' };
  }
  return {
    title: label.slice(0, idx),
    description: label.slice(idx + 1),
  };
}

/**
 * Encode title and optional description back into protocol `label`.
 */
export function formatAnnotationLabel(title: string, description: string): string | undefined {
  const cleanTitle = title.replace(/\r?\n/g, ' ').trim();
  const cleanDesc = description.trim();
  if (!cleanTitle && !cleanDesc) return undefined;
  if (!cleanDesc) return cleanTitle;
  return `${cleanTitle}\n${cleanDesc}`;
}

/**
 * Compute an enclosing annotation rectangle around a non-empty list of target rects.
 */
export function computeAnnotationWrapRect(rects: readonly CanvasRect[]): CanvasRect {
  if (rects.length === 0) {
    return {
      x: 0,
      y: 0,
      width: DEFAULT_ANNOTATION_WIDTH,
      height: DEFAULT_ANNOTATION_HEIGHT,
    };
  }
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
  const padX = 28;
  const padTop = 52;
  const padBottom = 28;
  const rawWidth = maxX - minX + padX * 2;
  const rawHeight = maxY - minY + padTop + padBottom;
  return {
    x: Math.round(minX - padX),
    y: Math.round(minY - padTop),
    width: Math.max(MIN_ANNOTATION_WIDTH, Math.round(rawWidth)),
    height: Math.max(MIN_ANNOTATION_HEIGHT, Math.round(rawHeight)),
  };
}

/**
 * Compute resized annotation bounds while enforcing minimum dimensions without drifting opposite edges.
 */
export function resizeAnnotationRect(
  initial: CanvasRect,
  handle: AnnotationResizeHandle,
  dx: number,
  dy: number,
  minWidth = MIN_ANNOTATION_WIDTH,
  minHeight = MIN_ANNOTATION_HEIGHT,
): CanvasRect {
  let x = initial.x;
  let y = initial.y;
  let width = initial.width;
  let height = initial.height;

  if (handle.includes('e')) {
    width = Math.max(minWidth, initial.width + dx);
  }
  if (handle.includes('s')) {
    height = Math.max(minHeight, initial.height + dy);
  }
  if (handle.includes('w')) {
    const nextWidth = Math.max(minWidth, initial.width - dx);
    x = initial.x + (initial.width - nextWidth);
    width = nextWidth;
  }
  if (handle.includes('n')) {
    const nextHeight = Math.max(minHeight, initial.height - dy);
    y = initial.y + (initial.height - nextHeight);
    height = nextHeight;
  }

  return {
    x: Math.round(x),
    y: Math.round(y),
    width: Math.round(width),
    height: Math.round(height),
  };
}

export function createAnnotationRegion(input: {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly width?: number | undefined;
  readonly height?: number | undefined;
  readonly color?: string | undefined;
  readonly label?: string | undefined;
}): CanvasAnnotationRegion {
  return {
    id: input.id,
    x: Math.round(input.x),
    y: Math.round(input.y),
    width: Math.max(MIN_ANNOTATION_WIDTH, Math.round(input.width ?? DEFAULT_ANNOTATION_WIDTH)),
    height: Math.max(MIN_ANNOTATION_HEIGHT, Math.round(input.height ?? DEFAULT_ANNOTATION_HEIGHT)),
    color: input.color ?? DEFAULT_ANNOTATION_COLOR,
    ...(input.label !== undefined ? { label: input.label } : {}),
  };
}

/**
 * Return true iff `inner` is completely enclosed within `outer` (inclusive on edges).
 */
export function isRectFullyContained(outer: CanvasRect, inner: CanvasRect): boolean {
  if (outer.width <= 0 || outer.height <= 0) return false;
  return (
    inner.x >= outer.x &&
    inner.y >= outer.y &&
    inner.x + inner.width <= outer.x + outer.width &&
    inner.y + inner.height <= outer.y + outer.height
  );
}

/**
 * Select background annotation regions only when the marquee box fully encloses them.
 * When `additive` is true (Shift/Ctrl/Meta), toggles enclosed regions against `prevSelectedIds`
 * so both additive and subtractive marquee selection work uniformly.
 */
export function selectAnnotationsInMarquee(
  marqueeRect: CanvasRect,
  annotations: readonly CanvasAnnotationRegion[],
  prevSelectedIds: readonly string[],
  additive: boolean,
): readonly string[] {
  const matched = annotations
    .filter((anno) => isRectFullyContained(marqueeRect, anno))
    .map((anno) => anno.id);
  if (!additive) return matched;
  const next = new Set(prevSelectedIds);
  for (const id of matched) {
    if (next.has(id)) {
      next.delete(id);
    } else {
      next.add(id);
    }
  }
  return [...next];
}

/**
 * Toggle or replace annotation selection on pointer click.
 */
export function toggleAnnotationSelection(
  annotationId: string,
  prevSelectedIds: readonly string[],
  additive: boolean,
): readonly string[] {
  if (!additive) return [annotationId];
  if (prevSelectedIds.includes(annotationId)) {
    return prevSelectedIds.filter((id) => id !== annotationId);
  }
  return [...prevSelectedIds, annotationId];
}
