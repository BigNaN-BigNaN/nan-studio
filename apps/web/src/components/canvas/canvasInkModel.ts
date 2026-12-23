import type { CanvasInkStroke, CanvasRect } from '@nan-studio/protocol';

export const INK_ERASER_SIZE_MIN = 4;
export const INK_ERASER_SIZE_MAX = 100;
export const DEFAULT_INK_ERASER_SIZE = 20;
export const DEFAULT_INK_ERASER_RADIUS = DEFAULT_INK_ERASER_SIZE / 2;
export const INK_ERASER_SIZE_STORAGE_KEY = 'nan.canvas.eraserSize';

export const INK_ERASER_SIZE_PRESETS: readonly {
  readonly id: 'sm' | 'md' | 'lg';
  readonly label: string;
  readonly size: number;
}[] = [
  { id: 'sm', label: '小', size: 8 },
  { id: 'md', label: '中', size: 20 },
  { id: 'lg', label: '大', size: 40 },
];

export function clampInkEraserSize(size: number): number {
  if (!Number.isFinite(size)) return DEFAULT_INK_ERASER_SIZE;
  return Math.min(INK_ERASER_SIZE_MAX, Math.max(INK_ERASER_SIZE_MIN, Math.round(size)));
}

export function loadInkEraserSize(storage?: Pick<Storage, 'getItem'> | null): number {
  try {
    const target = storage ?? (typeof window !== 'undefined' ? window.localStorage : null);
    if (!target) return DEFAULT_INK_ERASER_SIZE;
    const raw = target.getItem(INK_ERASER_SIZE_STORAGE_KEY);
    if (raw === null) return DEFAULT_INK_ERASER_SIZE;
    const parsed = Number(raw);
    return Number.isFinite(parsed) ? clampInkEraserSize(parsed) : DEFAULT_INK_ERASER_SIZE;
  } catch {
    return DEFAULT_INK_ERASER_SIZE;
  }
}

export function saveInkEraserSize(size: number, storage?: Pick<Storage, 'setItem'> | null): number {
  const clamped = clampInkEraserSize(size);
  try {
    const target = storage ?? (typeof window !== 'undefined' ? window.localStorage : null);
    target?.setItem(INK_ERASER_SIZE_STORAGE_KEY, String(clamped));
  } catch {
    // Ignore storage quota / private mode failures
  }
  return clamped;
}

export interface InkPoint {
  readonly x: number;
  readonly y: number;
}

export interface InkWorkRect {
  readonly id: string;
  readonly rect: CanvasRect;
  readonly collapsed: boolean;
}

export interface EraseInkStrokesOptions {
  readonly strokes: readonly CanvasInkStroke[];
  readonly from: InkPoint;
  readonly to: InkPoint;
  readonly radius?: number;
  readonly workRects: readonly InkWorkRect[];
}

export interface EraseInkStrokesInRectOptions {
  readonly strokes: readonly CanvasInkStroke[];
  readonly rect: CanvasRect;
  readonly workRects: readonly InkWorkRect[];
}

export function normalizeInkRect(a: InkPoint, b: InkPoint): CanvasRect {
  return {
    x: Math.min(a.x, b.x),
    y: Math.min(a.y, b.y),
    width: Math.abs(b.x - a.x),
    height: Math.abs(b.y - a.y),
  };
}

const EPS = 1e-6;
const MIN_POINT_DIST_SQ = 0.01;

/**
 * Determine whether a stroke is currently visible and eligible for erasing,
 * and return its visible clipping rect when scoped to a work card.
 * Hidden strokes inside collapsed work cards must not be erased.
 */
export function resolveStrokeEraseClipRect(
  stroke: CanvasInkStroke,
  workRects: readonly InkWorkRect[],
): { readonly visible: boolean; readonly clipRect?: CanvasRect } {
  if (stroke.ownerType !== 'work' || !stroke.ownerId) {
    return { visible: true };
  }
  const workInfo = workRects.find((w) => w.id === stroke.ownerId);
  if (!workInfo || workInfo.collapsed) {
    return { visible: false };
  }
  return { visible: true, clipRect: workInfo.rect };
}

export function isStrokeVisibleInWorkRects(
  stroke: CanvasInkStroke,
  workRects: readonly InkWorkRect[],
): boolean {
  return resolveStrokeEraseClipRect(stroke, workRects).visible;
}

/**
 * Build work-card rect descriptors from plan nodes, positions, sizes, and sidecar overrides.
 * Shared between SVG rendering and eraser hit-testing so visibility rules never drift.
 */
export function buildInkWorkRectList(opts: {
  readonly planNodes: readonly { readonly id: string; readonly kind: string }[];
  readonly nodePositions: Readonly<Record<string, { readonly x: number; readonly y: number }>>;
  readonly nodeSizes: Readonly<Record<string, { readonly width: number; readonly height: number }>>;
  readonly workOverrides: Readonly<
    Record<string, { readonly width?: number; readonly height?: number; readonly collapsed?: boolean }>
  >;
}): readonly InkWorkRect[] {
  const list: InkWorkRect[] = [];
  for (const n of opts.planNodes) {
    if (n.kind !== 'work') continue;
    const pos = opts.nodePositions[n.id];
    if (!pos) continue;
    const sz = opts.nodeSizes[n.id] ?? { width: 320, height: 150 };
    const ov = opts.workOverrides[n.id];
    list.push({
      id: n.id,
      rect: {
        x: pos.x,
        y: pos.y,
        width: ov?.width ?? sz.width,
        height: ov?.height ?? sz.height,
      },
      collapsed: Boolean(ov?.collapsed),
    });
  }
  return list;
}

function intersectSegmentWithDisk(
  ax: number,
  ay: number,
  dx: number,
  dy: number,
  cx: number,
  cy: number,
  rSq: number,
): readonly [number, number] | null {
  const fx = ax - cx;
  const fy = ay - cy;
  const a = dx * dx + dy * dy;
  if (a < EPS) {
    return fx * fx + fy * fy <= rSq ? [0, 1] : null;
  }
  const b = 2 * (fx * dx + fy * dy);
  const c = fx * fx + fy * fy - rSq;
  const disc = b * b - 4 * a * c;
  if (disc < 0) return null;
  const sqrtDisc = Math.sqrt(disc);
  const t0 = Math.max(0, (-b - sqrtDisc) / (2 * a));
  const t1 = Math.min(1, (-b + sqrtDisc) / (2 * a));
  return t0 <= t1 + EPS ? [t0, Math.max(t0, t1)] : null;
}

function clipLinearConstraint(
  p: number,
  q: number,
  tMin: number,
  tMax: number,
): readonly [number, number] | null {
  if (Math.abs(p) < EPS) {
    return q >= -EPS ? [tMin, tMax] : null;
  }
  const r = q / p;
  if (p < 0) {
    if (r > tMax) return null;
    return [Math.max(tMin, r), tMax];
  }
  if (r < tMin) return null;
  return [tMin, Math.min(tMax, r)];
}

/**
 * Compute the closed parameter interval [t0, t1] in [0, 1] where segment AB
 * lies within `radius` of capsule segment `from -> to`.
 * Because a capsule is convex, the intersection with AB is always a single interval or null.
 */
function intersectSegmentWithCapsule(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  from: InkPoint,
  to: InkPoint,
  radius: number,
): readonly [number, number] | null {
  const dx = bx - ax;
  const dy = by - ay;
  const rSq = radius * radius;
  const sx = to.x - from.x;
  const sy = to.y - from.y;
  const segLenSq = sx * sx + sy * sy;

  if (segLenSq < EPS) {
    return intersectSegmentWithDisk(ax, ay, dx, dy, from.x, from.y, rSq);
  }

  let hasHit = false;
  let minT = 1;
  let maxT = 0;

  const merge = (iv: readonly [number, number] | null) => {
    if (!iv) return;
    hasHit = true;
    if (iv[0] < minT) minT = iv[0];
    if (iv[1] > maxT) maxT = iv[1];
  };

  merge(intersectSegmentWithDisk(ax, ay, dx, dy, from.x, from.y, rSq));
  merge(intersectSegmentWithDisk(ax, ay, dx, dy, to.x, to.y, rSq));

  // Middle rectangle of the capsule: 0 <= u <= segLen and |v| <= radius
  const segLen = Math.sqrt(segLenSq);
  const ux = sx / segLen;
  const uy = sy / segLen;
  // Normal (-uy, ux)
  const fx = ax - from.x;
  const fy = ay - from.y;
  const u0 = fx * ux + fy * uy;
  const du = dx * ux + dy * uy;
  const v0 = fx * -uy + fy * ux;
  const dv = dx * -uy + dy * ux;

  let rectIv: readonly [number, number] | null = [0, 1];
  rectIv = rectIv ? clipLinearConstraint(-du, u0, rectIv[0], rectIv[1]) : null;
  rectIv = rectIv ? clipLinearConstraint(du, segLen - u0, rectIv[0], rectIv[1]) : null;
  rectIv = rectIv ? clipLinearConstraint(-dv, v0 + radius, rectIv[0], rectIv[1]) : null;
  rectIv = rectIv ? clipLinearConstraint(dv, radius - v0, rectIv[0], rectIv[1]) : null;
  merge(rectIv);

  return hasHit && minT <= maxT + EPS ? [minT, Math.max(minT, maxT)] : null;
}

function intersectSegmentWithRect(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  rect: CanvasRect,
): readonly [number, number] | null {
  const dx = bx - ax;
  const dy = by - ay;
  let iv: readonly [number, number] | null = [0, 1];
  iv = iv ? clipLinearConstraint(-dx, ax - rect.x, iv[0], iv[1]) : null;
  iv = iv ? clipLinearConstraint(dx, rect.x + rect.width - ax, iv[0], iv[1]) : null;
  iv = iv ? clipLinearConstraint(-dy, ay - rect.y, iv[0], iv[1]) : null;
  iv = iv ? clipLinearConstraint(dy, rect.y + rect.height - ay, iv[0], iv[1]) : null;
  return iv && iv[0] <= iv[1] + EPS ? iv : null;
}

function pushUniquePoint(segment: [number, number][], x: number, y: number): void {
  const rx = Math.round(x * 100) / 100;
  const ry = Math.round(y * 100) / 100;
  const last = segment[segment.length - 1];
  if (last) {
    const dx = rx - last[0];
    const dy = ry - last[1];
    if (dx * dx + dy * dy < MIN_POINT_DIST_SQ) return;
  }
  segment.push([rx, ry]);
}

function splitStrokeByInterval(
  stroke: CanvasInkStroke,
  clipRect: CanvasRect | undefined,
  getHitInterval: (ax: number, ay: number, bx: number, by: number) => readonly [number, number] | null,
): { readonly changed: boolean; readonly segments: readonly (readonly (readonly [number, number])[])[] } {
  const pts = stroke.points;
  if (pts.length < 2) {
    return { changed: false, segments: [] };
  }

  let anyHit = false;
  const segments: [number, number][][] = [];
  let current: [number, number][] = [];

  for (let i = 0; i < pts.length - 1; i += 1) {
    const a = pts[i]!;
    const b = pts[i + 1]!;
    let iv = getHitInterval(a[0], a[1], b[0], b[1]);

    if (iv && clipRect) {
      const clipIv = intersectSegmentWithRect(a[0], a[1], b[0], b[1], clipRect);
      if (!clipIv) {
        iv = null;
      } else {
        const clippedT0 = Math.max(iv[0], clipIv[0]);
        const clippedT1 = Math.min(iv[1], clipIv[1]);
        iv = clippedT0 < clippedT1 - 1e-4 ? [clippedT0, clippedT1] : null;
      }
    }

    if (!iv) {
      if (current.length === 0) {
        pushUniquePoint(current, a[0], a[1]);
      }
      pushUniquePoint(current, b[0], b[1]);
      continue;
    }

    anyHit = true;
    const [t0, t1] = iv;
    if (t0 > 1e-4) {
      if (current.length === 0) {
        pushUniquePoint(current, a[0], a[1]);
      }
      pushUniquePoint(current, a[0] + (b[0] - a[0]) * t0, a[1] + (b[1] - a[1]) * t0);
    }

    if (current.length >= 2) {
      segments.push(current);
    }
    current = [];

    if (t1 < 1 - 1e-4) {
      pushUniquePoint(current, a[0] + (b[0] - a[0]) * t1, a[1] + (b[1] - a[1]) * t1);
      pushUniquePoint(current, b[0], b[1]);
    }
  }

  if (current.length >= 2) {
    segments.push(current);
  }

  if (!anyHit) {
    return { changed: false, segments: [pts] };
  }

  return { changed: true, segments };
}

function allocateSegmentStrokeId(originalId: string, segIndex: number, usedIds: Set<string>): string {
  if (segIndex === 0) {
    usedIds.add(originalId);
    return originalId;
  }
  let idx = 1;
  while (usedIds.has(`${originalId}__e${idx}`)) {
    idx += 1;
  }
  const id = `${originalId}__e${idx}`;
  usedIds.add(id);
  return id;
}

function applyStrokeEraser(
  strokes: readonly CanvasInkStroke[],
  workRects: readonly InkWorkRect[],
  getHitInterval: (ax: number, ay: number, bx: number, by: number) => readonly [number, number] | null,
): readonly CanvasInkStroke[] {
  let anyChanged = false;
  // Pre-seed all existing stroke IDs so split segments never collide with later strokes.
  const usedIds = new Set<string>(strokes.map((s) => s.id));
  const nextStrokes: CanvasInkStroke[] = [];

  for (const stroke of strokes) {
    const scope = resolveStrokeEraseClipRect(stroke, workRects);
    if (!scope.visible) {
      nextStrokes.push(stroke);
      continue;
    }

    const split = splitStrokeByInterval(stroke, scope.clipRect, getHitInterval);
    if (!split.changed) {
      nextStrokes.push(stroke);
      continue;
    }

    anyChanged = true;
    const validSegments = split.segments.filter((seg) => seg.length >= 2);
    for (let segIdx = 0; segIdx < validSegments.length; segIdx += 1) {
      const segPoints = validSegments[segIdx]!;
      nextStrokes.push({
        ...stroke,
        id: allocateSegmentStrokeId(stroke.id, segIdx, usedIds),
        points: segPoints,
      });
    }
  }

  return anyChanged ? nextStrokes : strokes;
}

/**
 * Erase ink strokes along the capsule swept from `from` to `to` with `radius`.
 * Preserves un-erased segments, original color/owner, and returns the exact
 * input array reference when nothing was erased.
 */
export function eraseInkStrokes(opts: EraseInkStrokesOptions): readonly CanvasInkStroke[] {
  const radius = opts.radius ?? DEFAULT_INK_ERASER_RADIUS;
  if (opts.strokes.length === 0 || radius <= 0) {
    return opts.strokes;
  }
  return applyStrokeEraser(opts.strokes, opts.workRects, (ax, ay, bx, by) =>
    intersectSegmentWithCapsule(ax, ay, bx, by, opts.from, opts.to, radius),
  );
}

/**
 * Erase ink strokes intersecting the axis-aligned `rect` in canvas coordinates.
 * Preserves segments outside the rectangle, respects collapsed work-card visibility
 * and work-card clip bounds, and returns the exact input array reference when nothing was erased.
 */
export function eraseInkStrokesInRect(opts: EraseInkStrokesInRectOptions): readonly CanvasInkStroke[] {
  if (opts.strokes.length === 0 || opts.rect.width <= EPS || opts.rect.height <= EPS) {
    return opts.strokes;
  }
  return applyStrokeEraser(opts.strokes, opts.workRects, (ax, ay, bx, by) => {
    const iv = intersectSegmentWithRect(ax, ay, bx, by, opts.rect);
    return iv && iv[1] - iv[0] > 1e-4 ? iv : null;
  });
}
