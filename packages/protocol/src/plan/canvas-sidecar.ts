export type CanvasAreaColor = 'blue' | 'purple' | 'amber';
export type CanvasStickyColor = 'yellow' | 'mint' | 'coral';
export type CanvasInkOwnerType = 'global' | 'area' | 'work';

export interface CanvasRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface CanvasPoint {
  readonly x: number;
  readonly y: number;
}

export interface CanvasArea {
  readonly id: string;
  readonly title: string;
  readonly color: CanvasAreaColor;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly collapsed: boolean;
}

export interface CanvasStickyNote {
  readonly id: string;
  readonly areaId: string | null;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly color: CanvasStickyColor;
  readonly tag: string;
  readonly text: string;
}

export interface CanvasInkStroke {
  readonly id: string;
  readonly ownerType: CanvasInkOwnerType;
  readonly ownerId: string | null;
  readonly color: string;
  readonly points: readonly (readonly [number, number])[];
}

export interface CanvasWorkBoxOverride {
  readonly width?: number;
  readonly height?: number;
  readonly collapsed?: boolean;
  readonly areaId?: string | null;
}

export interface PlanCanvasSidecarState {
  readonly schemaVersion: 1;
  readonly areas: readonly CanvasArea[];
  readonly stickies: readonly CanvasStickyNote[];
  readonly strokes: readonly CanvasInkStroke[];
  readonly workOverrides: Readonly<Record<string, CanvasWorkBoxOverride>>;
}

export const DEFAULT_AREA_GAP = 24;
export const DEFAULT_NODE_GAP = 20;
export const MIN_AREA_WIDTH = 220;
export const MIN_AREA_HEIGHT = 150;
export const COLLAPSED_AREA_HEIGHT = 76;

export function createEmptyCanvasSidecar(): PlanCanvasSidecarState {
  return {
    schemaVersion: 1,
    areas: [],
    stickies: [],
    strokes: [],
    workOverrides: {},
  };
}

export function getEffectiveAreaRect(area: CanvasArea): CanvasRect {
  return {
    x: area.x,
    y: area.y,
    width: area.collapsed ? Math.min(340, Math.max(240, area.width)) : area.width,
    height: area.collapsed ? COLLAPSED_AREA_HEIGHT : area.height,
  };
}

export function rectsOverlap(a: CanvasRect, b: CanvasRect, gap = 0): boolean {
  return (
    a.x < b.x + b.width + gap &&
    a.x + a.width + gap > b.x &&
    a.y < b.y + b.height + gap &&
    a.y + a.height + gap > b.y
  );
}

/**
 * Push `moving` out of any overlapping static rectangles using minimal axis displacement.
 * Guarantees no two Areas overlap with at least `gap` pixels of clearance.
 */
export function resolveRectAgainstObstacles(
  moving: CanvasRect,
  obstacles: readonly CanvasRect[],
  gap = DEFAULT_AREA_GAP,
  maxIterations = 24,
): CanvasRect {
  let cur: CanvasRect = { ...moving };
  for (let iter = 0; iter < maxIterations; iter += 1) {
    let pushed = false;
    for (const obs of obstacles) {
      if (!rectsOverlap(cur, obs, gap)) continue;
      const pushLeft = obs.x - gap - cur.width - cur.x;
      const pushRight = obs.x + obs.width + gap - cur.x;
      const pushUp = obs.y - gap - cur.height - cur.y;
      const pushDown = obs.y + obs.height + gap - cur.y;

      const candidates: readonly { readonly dx: number; readonly dy: number; readonly dist: number }[] = [
        { dx: pushRight, dy: 0, dist: Math.abs(pushRight) },
        { dx: pushLeft, dy: 0, dist: Math.abs(pushLeft) },
        { dx: 0, dy: pushDown, dist: Math.abs(pushDown) },
        { dx: 0, dy: pushUp, dist: Math.abs(pushUp) },
      ];
      let best = candidates[0]!;
      for (const c of candidates) {
        if (c.dist < best.dist) best = c;
      }
      cur = {
        ...cur,
        x: Math.round(cur.x + best.dx),
        y: Math.round(cur.y + best.dy),
      };
      pushed = true;
    }
    if (!pushed) break;
  }
  return cur;
}

/**
 * Resolve non-overlapping positions for all Areas when a specific Area (`anchorId`)
 * is created, dragged, resized, or expanded.
 */
export function resolveAreaNonOverlap(
  areas: readonly CanvasArea[],
  anchorId: string,
  gap = DEFAULT_AREA_GAP,
): readonly CanvasArea[] {
  const anchor = areas.find((a) => a.id === anchorId);
  if (!anchor) return areas;

  const others = areas.filter((a) => a.id !== anchorId).map(getEffectiveAreaRect);
  const resolvedRect = resolveRectAgainstObstacles(getEffectiveAreaRect(anchor), others, gap);
  if (resolvedRect.x === anchor.x && resolvedRect.y === anchor.y) {
    return areas;
  }
  return areas.map((a) => (a.id === anchorId ? { ...a, x: resolvedRect.x, y: resolvedRect.y } : a));
}

/**
 * Push other sibling nodes away from `anchorId` (or resolve all pairwise overlaps)
 * so no two top-level nodes overlap or cover each other.
 */
export function resolveNodesNonOverlap(
  rects: Readonly<Record<string, CanvasRect>>,
  anchorId?: string,
  gap = DEFAULT_NODE_GAP,
): Readonly<Record<string, CanvasRect>> {
  const ids = Object.keys(rects);
  if (ids.length < 2) return rects;

  const out: Record<string, CanvasRect> = { ...rects };
  const ordered = anchorId && out[anchorId] ? [anchorId, ...ids.filter((id) => id !== anchorId)] : ids;

  for (let pass = 0; pass < 8; pass += 1) {
    let changed = false;
    for (let i = 0; i < ordered.length; i += 1) {
      const idA = ordered[i]!;
      const rectA = out[idA]!;
      for (let j = i + 1; j < ordered.length; j += 1) {
        const idB = ordered[j]!;
        const rectB = out[idB]!;
        if (!rectsOverlap(rectA, rectB, gap)) continue;
        const nextB = resolveRectAgainstObstacles(rectB, [rectA], gap, 4);
        if (nextB.x !== rectB.x || nextB.y !== rectB.y) {
          out[idB] = nextB;
          changed = true;
        }
      }
    }
    if (!changed) break;
  }
  return out;
}

export interface InkOwnerMatch {
  readonly ownerType: CanvasInkOwnerType;
  readonly ownerId: string | null;
}

/**
 * Determine which container owns a freehand stroke start point:
 * expanded Work block > expanded Area > Global canvas.
 */
export function hitTestInkOwner(
  point: CanvasPoint,
  areas: readonly CanvasArea[],
  workRects: readonly {
    readonly id: string;
    readonly rect: CanvasRect;
    readonly collapsed: boolean;
    readonly areaId: string | null;
  }[],
): InkOwnerMatch {
  const collapsedAreaIds = new Set(areas.filter((a) => a.collapsed).map((a) => a.id));

  for (let i = workRects.length - 1; i >= 0; i -= 1) {
    const w = workRects[i]!;
    if (w.collapsed) continue;
    if (w.areaId && collapsedAreaIds.has(w.areaId)) continue;
    const r = w.rect;
    if (point.x >= r.x && point.x <= r.x + r.width && point.y >= r.y && point.y <= r.y + r.height) {
      return { ownerType: 'work', ownerId: w.id };
    }
  }

  for (let i = areas.length - 1; i >= 0; i -= 1) {
    const a = areas[i]!;
    if (a.collapsed) continue;
    if (point.x >= a.x && point.x <= a.x + a.width && point.y >= a.y && point.y <= a.y + a.height) {
      return { ownerType: 'area', ownerId: a.id };
    }
  }

  return { ownerType: 'global', ownerId: null };
}
