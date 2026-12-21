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
  /**
   * Optional sticky header title (`''` / whitespace means untitled state).
   * Preserves wire compatibility with server Zod `canvasStickyNoteSchema`.
   */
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
export const DEFAULT_AREA_PADDING = {
  top: 48,
  right: 24,
  bottom: 24,
  left: 24,
} as const;
export const DEFAULT_EDGE_OBSTACLE_PADDING = 16;

export type CanvasEdgeSide = 'left' | 'right' | 'top' | 'bottom';

export interface CanvasNodeBox {
  readonly id: string;
  readonly kind: 'work' | 'sticky';
  readonly areaId: string | null;
  readonly rect: CanvasRect;
}

export interface CanvasLayoutState {
  readonly areas: readonly CanvasArea[];
  readonly nodes: readonly CanvasNodeBox[];
}

export interface CanvasLayoutDelta {
  readonly areas: readonly CanvasArea[];
  readonly nodes: readonly CanvasNodeBox[];
  readonly areaShifts: Readonly<Record<string, CanvasPoint>>;
}

export function createEmptyCanvasSidecar(): PlanCanvasSidecarState {
  return {
    schemaVersion: 1,
    areas: [],
    stickies: [],
    strokes: [],
    workOverrides: {},
  };
}

/** Whether a sticky note currently has a non-empty optional header title. */
export function hasStickyTitle(sticky: Pick<CanvasStickyNote, 'tag'>): boolean {
  return sticky.tag.trim().length > 0;
}

/** Normalize user-edited sticky title; clearing returns `''` (untitled state). */
export function normalizeStickyTitle(raw: string): string {
  return raw.trim();
}

/** Return the trimmed header title or `null` when untitled. */
export function getStickyDisplayTitle(sticky: Pick<CanvasStickyNote, 'tag'>): string | null {
  const trimmed = sticky.tag.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function getEffectiveAreaRect(area: CanvasArea): CanvasRect {
  return {
    x: area.x,
    y: area.y,
    width: area.collapsed ? Math.min(340, Math.max(240, area.width)) : area.width,
    height: area.collapsed ? COLLAPSED_AREA_HEIGHT : area.height,
  };
}

export function pointInRect(point: CanvasPoint, rect: CanvasRect): boolean {
  return (
    point.x >= rect.x &&
    point.x <= rect.x + rect.width &&
    point.y >= rect.y &&
    point.y <= rect.y + rect.height
  );
}

export function rectsOverlap(a: CanvasRect, b: CanvasRect, gap = 0): boolean {
  return (
    a.x < b.x + b.width + gap &&
    a.x + a.width + gap > b.x &&
    a.y < b.y + b.height + gap &&
    a.y + a.height + gap > b.y
  );
}

function hasAnyOverlap(rect: CanvasRect, obstacles: readonly CanvasRect[], gap: number): boolean {
  for (const obs of obstacles) {
    if (rectsOverlap(rect, obs, gap)) return true;
  }
  return false;
}

/**
 * Push `moving` out of any overlapping static rectangles using best-first search
 * over axis-aligned clearances, avoiding two-obstacle oscillation and sub-pixel rounding traps.
 */
export function resolveRectAgainstObstacles(
  moving: CanvasRect,
  obstacles: readonly CanvasRect[],
  gap = DEFAULT_AREA_GAP,
  maxIterations = 64,
): CanvasRect {
  if (obstacles.length === 0 || !hasAnyOverlap(moving, obstacles, gap)) {
    return { ...moving };
  }

  interface Candidate {
    readonly x: number;
    readonly y: number;
    readonly manhattan: number;
    readonly distSq: number;
  }

  const makeCandidate = (x: number, y: number): Candidate => {
    const dx = x - moving.x;
    const dy = y - moving.y;
    return {
      x,
      y,
      manhattan: Math.abs(dx) + Math.abs(dy),
      distSq: dx * dx + dy * dy,
    };
  };

  const visited = new Set<string>();
  const queue: Candidate[] = [];
  const enqueue = (x: number, y: number): void => {
    const key = `${x},${y}`;
    if (visited.has(key)) return;
    visited.add(key);
    queue.push(makeCandidate(x, y));
  };

  enqueue(moving.x, moving.y);
  const maxSteps = Math.max(64, maxIterations * 4);

  for (let step = 0; step < maxSteps && queue.length > 0; step += 1) {
    let bestIdx = 0;
    for (let i = 1; i < queue.length; i += 1) {
      const cand = queue[i]!;
      const curBest = queue[bestIdx]!;
      if (
        cand.manhattan < curBest.manhattan ||
        (cand.manhattan === curBest.manhattan && cand.distSq < curBest.distSq)
      ) {
        bestIdx = i;
      }
    }
    const cur = queue.splice(bestIdx, 1)[0]!;
    const curRect: CanvasRect = {
      x: cur.x,
      y: cur.y,
      width: moving.width,
      height: moving.height,
    };

    let hitObs: CanvasRect | null = null;
    for (const obs of obstacles) {
      if (rectsOverlap(curRect, obs, gap)) {
        hitObs = obs;
        break;
      }
    }
    if (!hitObs) {
      return curRect;
    }

    enqueue(Math.ceil(hitObs.x + hitObs.width + gap), cur.y);
    enqueue(Math.floor(hitObs.x - gap - moving.width), cur.y);
    enqueue(cur.x, Math.ceil(hitObs.y + hitObs.height + gap));
    enqueue(cur.x, Math.floor(hitObs.y - gap - moving.height));
  }

  // Deterministic fallback outside the union bounding box of all obstacles
  let minLeft = obstacles[0]!.x;
  let minTop = obstacles[0]!.y;
  let maxRight = obstacles[0]!.x + obstacles[0]!.width;
  let maxBottom = obstacles[0]!.y + obstacles[0]!.height;
  for (let i = 1; i < obstacles.length; i += 1) {
    const o = obstacles[i]!;
    if (o.x < minLeft) minLeft = o.x;
    if (o.y < minTop) minTop = o.y;
    if (o.x + o.width > maxRight) maxRight = o.x + o.width;
    if (o.y + o.height > maxBottom) maxBottom = o.y + o.height;
  }

  const fallbacks = [
    makeCandidate(Math.ceil(maxRight + gap), moving.y),
    makeCandidate(Math.floor(minLeft - gap - moving.width), moving.y),
    makeCandidate(moving.x, Math.ceil(maxBottom + gap)),
    makeCandidate(moving.x, Math.floor(minTop - gap - moving.height)),
  ];
  let bestFallback = fallbacks[0]!;
  for (const fb of fallbacks) {
    if (fb.distSq < bestFallback.distSq) bestFallback = fb;
  }
  return {
    x: bestFallback.x,
    y: bestFallback.y,
    width: moving.width,
    height: moving.height,
  };
}

/**
 * Hit-test the topmost expanded Area containing a canvas point.
 * Collapsed Areas never accept new members.
 */
export function hitTestAreaAtPoint(point: CanvasPoint, areas: readonly CanvasArea[]): CanvasArea | null {
  for (let i = areas.length - 1; i >= 0; i -= 1) {
    const area = areas[i]!;
    if (area.collapsed) continue;
    if (pointInRect(point, getEffectiveAreaRect(area))) {
      return area;
    }
  }
  return null;
}

/**
 * Determine whether a node rect belongs to an expanded Area by center-point containment.
 * Collapsed Areas are excluded so dragging over a collapsed bar does not capture nodes.
 */
export function hitTestAreaMembership(rect: CanvasRect, areas: readonly CanvasArea[]): CanvasArea | null {
  const center: CanvasPoint = {
    x: rect.x + rect.width / 2,
    y: rect.y + rect.height / 2,
  };
  return hitTestAreaAtPoint(center, areas);
}

/**
 * Compute an Area bounding rect wrapping a set of member rects with header/side padding.
 */
export function computeAreaBoundsForRects(
  rects: readonly CanvasRect[],
  opts?: {
    readonly paddingTop?: number;
    readonly paddingRight?: number;
    readonly paddingBottom?: number;
    readonly paddingLeft?: number;
    readonly minWidth?: number;
    readonly minHeight?: number;
  },
): CanvasRect | null {
  if (rects.length === 0) return null;
  const padTop = opts?.paddingTop ?? DEFAULT_AREA_PADDING.top;
  const padRight = opts?.paddingRight ?? DEFAULT_AREA_PADDING.right;
  const padBottom = opts?.paddingBottom ?? DEFAULT_AREA_PADDING.bottom;
  const padLeft = opts?.paddingLeft ?? DEFAULT_AREA_PADDING.left;
  const minW = opts?.minWidth ?? MIN_AREA_WIDTH;
  const minH = opts?.minHeight ?? MIN_AREA_HEIGHT;

  let minX = rects[0]!.x;
  let minY = rects[0]!.y;
  let maxX = rects[0]!.x + rects[0]!.width;
  let maxY = rects[0]!.y + rects[0]!.height;
  for (let i = 1; i < rects.length; i += 1) {
    const r = rects[i]!;
    if (r.x < minX) minX = r.x;
    if (r.y < minY) minY = r.y;
    if (r.x + r.width > maxX) maxX = r.x + r.width;
    if (r.y + r.height > maxY) maxY = r.y + r.height;
  }

  const x = Math.floor(minX - padLeft);
  const y = Math.floor(minY - padTop);
  const width = Math.max(minW, Math.ceil(maxX + padRight - x));
  const height = Math.max(minH, Math.ceil(maxY + padBottom - y));
  return { x, y, width, height };
}

/**
 * Expand an expanded Area's bounds just enough to enclose all owned node rects.
 */
export function expandAreaToContainRects(
  area: CanvasArea,
  ownedRects: readonly CanvasRect[],
  opts?: {
    readonly paddingTop?: number;
    readonly paddingRight?: number;
    readonly paddingBottom?: number;
    readonly paddingLeft?: number;
  },
): CanvasArea {
  if (area.collapsed || ownedRects.length === 0) return area;
  const needed = computeAreaBoundsForRects(ownedRects, {
    ...(opts?.paddingTop !== undefined ? { paddingTop: opts.paddingTop } : {}),
    ...(opts?.paddingRight !== undefined ? { paddingRight: opts.paddingRight } : {}),
    ...(opts?.paddingBottom !== undefined ? { paddingBottom: opts.paddingBottom } : {}),
    ...(opts?.paddingLeft !== undefined ? { paddingLeft: opts.paddingLeft } : {}),
  });
  if (!needed) return area;

  const nextX = Math.min(area.x, needed.x);
  const nextY = Math.min(area.y, needed.y);
  const nextRight = Math.max(area.x + area.width, needed.x + needed.width);
  const nextBottom = Math.max(area.y + area.height, needed.y + needed.height);
  const nextWidth = Math.max(MIN_AREA_WIDTH, nextRight - nextX);
  const nextHeight = Math.max(MIN_AREA_HEIGHT, nextBottom - nextY);
  if (nextX === area.x && nextY === area.y && nextWidth === area.width && nextHeight === area.height) {
    return area;
  }
  return { ...area, x: nextX, y: nextY, width: nextWidth, height: nextHeight };
}

/**
 * Resolve non-overlapping positions for all Areas when a specific Area (`anchorId`)
 * is created, dragged, resized, or expanded (moves `anchorId` out of others).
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
 * Resolve pairwise non-overlap across all Areas.
 * - `mode: 'push-anchor'` moves `anchorId` out of existing Areas (default for create/drag).
 * - `mode: 'push-others'` keeps `anchorId` fixed in place and pushes colliding Areas away (for expand/resize).
 * - When `anchorId` is omitted, resolves all Areas in order.
 */
export function resolveAllAreasNonOverlap(
  areas: readonly CanvasArea[],
  opts?: {
    readonly anchorId?: string;
    readonly mode?: 'push-anchor' | 'push-others';
    readonly gap?: number;
  },
): readonly CanvasArea[] {
  if (areas.length < 2) return areas;
  const gap = opts?.gap ?? DEFAULT_AREA_GAP;
  const anchorId = opts?.anchorId;
  const mode = opts?.mode ?? 'push-anchor';

  if (anchorId && mode === 'push-anchor') {
    return resolveAreaNonOverlap(areas, anchorId, gap);
  }

  const orderedIds =
    anchorId && areas.some((a) => a.id === anchorId)
      ? [anchorId, ...areas.filter((a) => a.id !== anchorId).map((a) => a.id)]
      : areas.map((a) => a.id);

  const byId = new Map<string, CanvasArea>(areas.map((a) => [a.id, a]));
  const placedRects: CanvasRect[] = [];

  for (const id of orderedIds) {
    const area = byId.get(id)!;
    const eff = getEffectiveAreaRect(area);
    const resolved = resolveRectAgainstObstacles(eff, placedRects, gap);
    if (resolved.x !== area.x || resolved.y !== area.y) {
      byId.set(id, { ...area, x: resolved.x, y: resolved.y });
    }
    placedRects.push(resolved);
  }

  return areas.map((a) => byId.get(a.id)!);
}

/**
 * Push sibling nodes away from `anchorId` (and optionally away from `staticObstacles`)
 * in a single obstacle-aware pass so no two top-level nodes overlap or collide with static obstacles.
 */
export function resolveNodesNonOverlap(
  rects: Readonly<Record<string, CanvasRect>>,
  anchorId?: string,
  gap = DEFAULT_NODE_GAP,
  staticObstacles: readonly CanvasRect[] = [],
): Readonly<Record<string, CanvasRect>> {
  const ids = Object.keys(rects);
  if (ids.length === 0) return rects;
  if (ids.length < 2 && staticObstacles.length === 0) return rects;

  const out: Record<string, CanvasRect> = { ...rects };
  const ordered = anchorId && out[anchorId] ? [anchorId, ...ids.filter((id) => id !== anchorId)] : ids;
  const placedObstacles: CanvasRect[] = [...staticObstacles];

  for (const id of ordered) {
    const cur = out[id]!;
    const resolved = resolveRectAgainstObstacles(cur, placedObstacles, gap);
    out[id] = resolved;
    placedObstacles.push(resolved);
  }
  return out;
}

/**
 * Push nodes that do not belong to an Area (`node.areaId !== area.id`) out of overlapping Areas.
 * Hidden nodes inside a collapsed Area are left untouched.
 */
export function resolveExternalNodesAgainstAreas(
  nodes: readonly CanvasNodeBox[],
  areas: readonly CanvasArea[],
  gap = DEFAULT_NODE_GAP,
): readonly CanvasNodeBox[] {
  if (nodes.length === 0 || areas.length === 0) return nodes;
  const collapsedAreaIds = new Set(areas.filter((a) => a.collapsed).map((a) => a.id));
  const areaRects = areas.map((a) => ({ id: a.id, rect: getEffectiveAreaRect(a) }));

  return nodes.map((node) => {
    if (node.areaId !== null && collapsedAreaIds.has(node.areaId)) {
      return node;
    }
    const obstacles = areaRects.filter((ar) => ar.id !== node.areaId).map((ar) => ar.rect);
    const resolved = resolveRectAgainstObstacles(node.rect, obstacles, gap);
    if (resolved.x === node.rect.x && resolved.y === node.rect.y) {
      return node;
    }
    return { ...node, rect: resolved };
  });
}

/**
 * Unified three-group non-overlap solver (AC-7):
 * (a) Area vs Area non-overlap (translating owned nodes when an Area shifts),
 * (b) External node vs non-owning Area avoidance (create/drag/resize/expand),
 * (c) Visible node vs visible node non-overlap (ignoring nodes hidden inside collapsed Areas).
 */
export function resolveCanvasNonOverlap(
  input: CanvasLayoutState,
  opts?: {
    readonly anchorAreaId?: string;
    readonly areaOverlapMode?: 'push-anchor' | 'push-others';
    readonly anchorNodeId?: string;
    readonly areaGap?: number;
    readonly nodeGap?: number;
  },
): CanvasLayoutDelta {
  const areaGap = opts?.areaGap ?? DEFAULT_AREA_GAP;
  const nodeGap = opts?.nodeGap ?? DEFAULT_NODE_GAP;

  // Step (a): Resolve Area vs Area non-overlap
  const resolvedAreas = resolveAllAreasNonOverlap(input.areas, {
    ...(opts?.anchorAreaId !== undefined ? { anchorId: opts.anchorAreaId } : {}),
    ...(opts?.areaOverlapMode !== undefined ? { mode: opts.areaOverlapMode } : {}),
    gap: areaGap,
  });

  const origAreaById = new Map(input.areas.map((a) => [a.id, a]));
  const areaShifts: Record<string, CanvasPoint> = {};
  for (const nextArea of resolvedAreas) {
    const prevArea = origAreaById.get(nextArea.id);
    if (!prevArea) continue;
    const dx = nextArea.x - prevArea.x;
    const dy = nextArea.y - prevArea.y;
    if (dx !== 0 || dy !== 0) {
      areaShifts[nextArea.id] = { x: dx, y: dy };
    }
  }

  // Translate nodes owned by any Area that shifted during Step (a)
  const translatedNodes: CanvasNodeBox[] = input.nodes.map((node) => {
    const shift = node.areaId ? areaShifts[node.areaId] : undefined;
    if (!shift) return node;
    return {
      ...node,
      rect: {
        ...node.rect,
        x: node.rect.x + shift.x,
        y: node.rect.y + shift.y,
      },
    };
  });

  // Step (b) + (c): Resolve visible nodes against non-owning Areas and each other
  const collapsedAreaIds = new Set(resolvedAreas.filter((a) => a.collapsed).map((a) => a.id));
  const areaRectById = new Map(resolvedAreas.map((a) => [a.id, getEffectiveAreaRect(a)]));

  const visibleIndices: number[] = [];
  for (let i = 0; i < translatedNodes.length; i += 1) {
    const n = translatedNodes[i]!;
    if (n.areaId !== null && collapsedAreaIds.has(n.areaId)) continue;
    visibleIndices.push(i);
  }

  // Order visible nodes: anchorNode first, or anchorArea's internal nodes first so external nodes yield to the Area
  visibleIndices.sort((idxA, idxB) => {
    const a = translatedNodes[idxA]!;
    const b = translatedNodes[idxB]!;
    if (opts?.anchorNodeId) {
      if (a.id === opts.anchorNodeId && b.id !== opts.anchorNodeId) return -1;
      if (b.id === opts.anchorNodeId && a.id !== opts.anchorNodeId) return 1;
    }
    if (opts?.anchorAreaId) {
      const aOwned = a.areaId === opts.anchorAreaId;
      const bOwned = b.areaId === opts.anchorAreaId;
      if (aOwned && !bOwned) return -1;
      if (bOwned && !aOwned) return 1;
    }
    return idxA - idxB;
  });

  const resolvedNodes = [...translatedNodes];
  const placedVisibleRects: CanvasRect[] = [];

  for (const idx of visibleIndices) {
    const node = resolvedNodes[idx]!;
    const obstacles: CanvasRect[] = [...placedVisibleRects];
    for (const [areaId, rect] of areaRectById) {
      if (areaId !== node.areaId) {
        obstacles.push(rect);
      }
    }
    const nextRect = resolveRectAgainstObstacles(node.rect, obstacles, nodeGap);
    if (nextRect.x !== node.rect.x || nextRect.y !== node.rect.y) {
      resolvedNodes[idx] = { ...node, rect: nextRect };
    }
    placedVisibleRects.push(nextRect);
  }

  return {
    areas: resolvedAreas,
    nodes: resolvedNodes,
    areaShifts,
  };
}

/**
 * Translate owned stickies and ink strokes (both Area-owned and owned-Work-owned)
 * according to net Area shifts.
 */
export function translateSidecarItemsForAreaShifts(
  sidecar: PlanCanvasSidecarState,
  areaShifts: Readonly<Record<string, CanvasPoint>>,
): PlanCanvasSidecarState {
  const activeShiftIds = Object.keys(areaShifts).filter((id) => {
    const s = areaShifts[id];
    return s !== undefined && (s.x !== 0 || s.y !== 0);
  });
  if (activeShiftIds.length === 0) return sidecar;

  const workToArea = new Map<string, string>();
  for (const [workId, ov] of Object.entries(sidecar.workOverrides)) {
    if (ov.areaId) workToArea.set(workId, ov.areaId);
  }

  const stickies = sidecar.stickies.map((s) => {
    const shift = s.areaId ? areaShifts[s.areaId] : undefined;
    if (!shift || (shift.x === 0 && shift.y === 0)) return s;
    return { ...s, x: s.x + shift.x, y: s.y + shift.y };
  });

  const strokes = sidecar.strokes.map((st) => {
    let shift: CanvasPoint | undefined;
    if (st.ownerType === 'area' && st.ownerId) {
      shift = areaShifts[st.ownerId];
    } else if (st.ownerType === 'work' && st.ownerId) {
      const areaId = workToArea.get(st.ownerId);
      if (areaId) shift = areaShifts[areaId];
    }
    if (!shift || (shift.x === 0 && shift.y === 0)) return st;
    return {
      ...st,
      points: st.points.map(([px, py]) => [px + shift.x, py + shift.y] as const),
    };
  });

  return { ...sidecar, stickies, strokes };
}

/**
 * Liang-Barsky segment-vs-AABB interior intersection test.
 * Grazing the outer boundary (`rect.x - padding`, etc.) returns `false` so orthogonal
 * avoidance paths can route cleanly along the padded perimeter.
 */
export function segmentIntersectsRect(
  a: CanvasPoint,
  b: CanvasPoint,
  rect: CanvasRect,
  padding = 0,
): boolean {
  const minX = rect.x - padding;
  const maxX = rect.x + rect.width + padding;
  const minY = rect.y - padding;
  const maxY = rect.y + rect.height + padding;
  if (minX >= maxX || minY >= maxY) return false;

  const dx = b.x - a.x;
  const dy = b.y - a.y;
  let t0 = 0;
  let t1 = 1;

  const checks: readonly (readonly [number, number])[] = [
    [-dx, a.x - minX],
    [dx, maxX - a.x],
    [-dy, a.y - minY],
    [dy, maxY - a.y],
  ];

  for (const [p, q] of checks) {
    if (p === 0) {
      if (q <= 0) return false;
    } else {
      const r = q / p;
      if (p < 0) {
        if (r > t1) return false;
        if (r > t0) t0 = r;
      } else {
        if (r < t0) return false;
        if (r < t1) t1 = r;
      }
    }
  }
  return t0 < t1;
}

/** Check whether any segment of a polyline pierces any rectangle's padded interior. */
export function polylineIntersectsRects(
  points: readonly CanvasPoint[],
  rects: readonly CanvasRect[],
  padding = 0,
): boolean {
  for (let i = 0; i < points.length - 1; i += 1) {
    const p1 = points[i]!;
    const p2 = points[i + 1]!;
    for (const rect of rects) {
      if (segmentIntersectsRect(p1, p2, rect, padding)) return true;
    }
  }
  return false;
}

function stepFromSide(point: CanvasPoint, side: CanvasEdgeSide, dist: number): CanvasPoint {
  switch (side) {
    case 'left':
      return { x: point.x - dist, y: point.y };
    case 'right':
      return { x: point.x + dist, y: point.y };
    case 'top':
      return { x: point.x, y: point.y - dist };
    case 'bottom':
      return { x: point.x, y: point.y + dist };
  }
}

function simplifyOrthogonalPoints(points: readonly CanvasPoint[]): readonly CanvasPoint[] {
  if (points.length <= 2) return points;
  const deduped: CanvasPoint[] = [points[0]!];
  for (let i = 1; i < points.length; i += 1) {
    const prev = deduped[deduped.length - 1]!;
    const cur = points[i]!;
    if (cur.x === prev.x && cur.y === prev.y) continue;
    deduped.push(cur);
  }
  if (deduped.length <= 2) return deduped;

  const out: CanvasPoint[] = [deduped[0]!];
  for (let i = 1; i < deduped.length - 1; i += 1) {
    const a = out[out.length - 1]!;
    const b = deduped[i]!;
    const c = deduped[i + 1]!;
    const sameX = a.x === b.x && b.x === c.x;
    const sameY = a.y === b.y && b.y === c.y;
    if (!sameX && !sameY) {
      out.push(b);
    }
  }
  out.push(deduped[deduped.length - 1]!);
  return out;
}

/**
 * Compute an obstacle-avoiding orthogonal polyline between `start` and `end`
 * on a Hanan grid derived from `obstacles`. Useful as a pure fallback when ELK routes
 * are invalidated during manual node drags.
 */
export function computeObstacleAvoidanceOrthogonalPath(opts: {
  readonly start: CanvasPoint;
  readonly end: CanvasPoint;
  readonly sourceSide?: CanvasEdgeSide;
  readonly targetSide?: CanvasEdgeSide;
  readonly obstacles: readonly CanvasRect[];
  readonly padding?: number;
}): readonly CanvasPoint[] {
  const padding = opts.padding ?? DEFAULT_EDGE_OBSTACLE_PADDING;
  const sourceSide = opts.sourceSide ?? 'right';
  const targetSide = opts.targetSide ?? 'left';
  const startStub = stepFromSide(opts.start, sourceSide, padding);
  const endStub = stepFromSide(opts.end, targetSide, padding);

  // Exclude only obstacles that strictly enclose startStub or endStub (so port stubs remain reachable),
  // while still preventing paths from cutting back through the source or target node bodies.
  const strictlyInsidePadded = (pt: CanvasPoint, rect: CanvasRect): boolean =>
    pt.x > rect.x - padding &&
    pt.x < rect.x + rect.width + padding &&
    pt.y > rect.y - padding &&
    pt.y < rect.y + rect.height + padding;

  const blockingObstacles = opts.obstacles.filter(
    (r) => !strictlyInsidePadded(startStub, r) && !strictlyInsidePadded(endStub, r),
  );

  // Fast path: check middle segments (excluding port entry/exit stubs)
  const midX = Math.round((startStub.x + endStub.x) / 2);
  const fastMiddle: readonly CanvasPoint[] = [
    startStub,
    { x: midX, y: startStub.y },
    { x: midX, y: endStub.y },
    endStub,
  ];
  const fastRoute = simplifyOrthogonalPoints([opts.start, ...fastMiddle, opts.end]);
  if (blockingObstacles.length === 0 || !polylineIntersectsRects(fastMiddle, blockingObstacles, padding)) {
    return fastRoute;
  }

  // Build Hanan grid from stub endpoints and padded obstacle boundaries
  const xSet = new Set<number>([opts.start.x, startStub.x, endStub.x, opts.end.x]);
  const ySet = new Set<number>([opts.start.y, startStub.y, endStub.y, opts.end.y]);
  for (const obs of blockingObstacles) {
    xSet.add(obs.x - padding);
    xSet.add(obs.x + obs.width + padding);
    ySet.add(obs.y - padding);
    ySet.add(obs.y + obs.height + padding);
  }
  const xs = [...xSet].sort((a, b) => a - b);
  const ys = [...ySet].sort((a, b) => a - b);

  const xIdxMap = new Map<number, number>(xs.map((v, i) => [v, i]));
  const yIdxMap = new Map<number, number>(ys.map((v, i) => [v, i]));
  const sx = xIdxMap.get(startStub.x)!;
  const sy = yIdxMap.get(startStub.y)!;
  const tx = xIdxMap.get(endStub.x)!;
  const ty = yIdxMap.get(endStub.y)!;

  type Dir = 0 | 1 | 2 | 3; // 0=right, 1=left, 2=down, 3=up
  const dirs: readonly (readonly [number, number])[] = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ];

  const keyOf = (xi: number, yi: number, d: Dir): string => `${xi},${yi},${d}`;
  const dist = new Map<string, number>();
  const parent = new Map<string, string | null>();
  const stateCoord = new Map<string, readonly [number, number]>();
  const open: { key: string; xi: number; yi: number; dir: Dir; cost: number; f: number }[] = [];

  for (let d = 0 as Dir; d < 4; d = (d + 1) as Dir) {
    const k = keyOf(sx, sy, d);
    const h = Math.abs(xs[tx]! - xs[sx]!) + Math.abs(ys[ty]! - ys[sy]!);
    dist.set(k, 0);
    parent.set(k, null);
    stateCoord.set(k, [xs[sx]!, ys[sy]!]);
    open.push({ key: k, xi: sx, yi: sy, dir: d, cost: 0, f: h });
  }

  let goalKey: string | null = null;
  const bendPenalty = 16;

  while (open.length > 0) {
    let bestIdx = 0;
    for (let i = 1; i < open.length; i += 1) {
      if (open[i]!.f < open[bestIdx]!.f) bestIdx = i;
    }
    const cur = open.splice(bestIdx, 1)[0]!;
    if (cur.cost > (dist.get(cur.key) ?? Infinity)) continue;
    if (cur.xi === tx && cur.yi === ty) {
      goalKey = cur.key;
      break;
    }

    const pFrom: CanvasPoint = { x: xs[cur.xi]!, y: ys[cur.yi]! };
    for (let nd = 0 as Dir; nd < 4; nd = (nd + 1) as Dir) {
      const [dx, dy] = dirs[nd]!;
      const nxi = cur.xi + dx;
      const nyi = cur.yi + dy;
      if (nxi < 0 || nxi >= xs.length || nyi < 0 || nyi >= ys.length) continue;

      const pTo: CanvasPoint = { x: xs[nxi]!, y: ys[nyi]! };
      let blocked = false;
      for (const obs of blockingObstacles) {
        if (segmentIntersectsRect(pFrom, pTo, obs, padding)) {
          blocked = true;
          break;
        }
      }
      if (blocked) continue;

      const segLen = Math.abs(pTo.x - pFrom.x) + Math.abs(pTo.y - pFrom.y);
      const nextCost = cur.cost + segLen + (nd !== cur.dir ? bendPenalty : 0);
      const nk = keyOf(nxi, nyi, nd);
      if (nextCost < (dist.get(nk) ?? Infinity)) {
        dist.set(nk, nextCost);
        parent.set(nk, cur.key);
        stateCoord.set(nk, [pTo.x, pTo.y]);
        const h = Math.abs(xs[tx]! - pTo.x) + Math.abs(ys[ty]! - pTo.y);
        open.push({ key: nk, xi: nxi, yi: nyi, dir: nd, cost: nextCost, f: nextCost + h });
      }
    }
  }

  if (!goalKey) return fastRoute;

  const gridPoints: CanvasPoint[] = [];
  let cursor: string | null = goalKey;
  while (cursor) {
    const coord = stateCoord.get(cursor)!;
    gridPoints.push({ x: coord[0], y: coord[1] });
    cursor = parent.get(cursor) ?? null;
  }
  gridPoints.reverse();
  return simplifyOrthogonalPoints([opts.start, ...gridPoints, opts.end]);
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
