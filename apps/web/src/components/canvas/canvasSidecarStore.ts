import {
  type CanvasArea,
  type CanvasAreaColor,
  type CanvasInkStroke,
  type CanvasRect,
  type CanvasStickyColor,
  type CanvasStickyNote,
  type CommandResult,
  computeAreaBoundsForRects,
  createEmptyCanvasSidecar,
  DEFAULT_AREA_GAP,
  expandAreaToContainRects,
  getStickyDisplayTitle,
  hitTestAreaMembership,
  MIN_AREA_HEIGHT,
  MIN_AREA_WIDTH,
  type PlanCanvasSidecarState,
  type PlanId,
  type PlanNode,
  resolveAllAreasNonOverlap,
  resolveAreaNonOverlap,
  translateSidecarItemsForAreaShifts,
} from '@nan-studio/protocol';

const SIDECAR_PREFIX = 'nan-studio:canvas-sidecar:v1:';

export interface PlanCanvasSidecarClient {
  getPlanCanvasSidecar(planId: PlanId): Promise<CommandResult<PlanCanvasSidecarState>>;
  savePlanCanvasSidecar(
    planId: PlanId,
    state: PlanCanvasSidecarState,
  ): Promise<CommandResult<PlanCanvasSidecarState>>;
}

function normalizeSidecarState(
  parsed: Partial<PlanCanvasSidecarState> | null | undefined,
): PlanCanvasSidecarState {
  if (parsed?.schemaVersion !== 1) return createEmptyCanvasSidecar();
  return {
    schemaVersion: 1,
    areas: Array.isArray(parsed.areas) ? parsed.areas : [],
    stickies: Array.isArray(parsed.stickies) ? parsed.stickies : [],
    strokes: Array.isArray(parsed.strokes) ? parsed.strokes : [],
    workOverrides:
      parsed.workOverrides && typeof parsed.workOverrides === 'object' ? parsed.workOverrides : {},
  };
}

function isSidecarEmpty(state: PlanCanvasSidecarState): boolean {
  return (
    state.areas.length === 0 &&
    state.stickies.length === 0 &&
    state.strokes.length === 0 &&
    Object.keys(state.workOverrides).length === 0
  );
}

export function loadCanvasSidecar(planId: string | null): PlanCanvasSidecarState {
  if (!planId || typeof window === 'undefined') return createEmptyCanvasSidecar();
  try {
    const raw = window.localStorage.getItem(`${SIDECAR_PREFIX}${planId}`);
    if (!raw) return createEmptyCanvasSidecar();
    return normalizeSidecarState(JSON.parse(raw) as Partial<PlanCanvasSidecarState> | null);
  } catch {
    return createEmptyCanvasSidecar();
  }
}

export function saveCanvasSidecar(planId: string | null, sidecar: PlanCanvasSidecarState): void {
  if (!planId || typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(`${SIDECAR_PREFIX}${planId}`, JSON.stringify(sidecar));
  } catch {
    // ignore storage quota errors
  }
}

/**
 * Load sidecar from server with localStorage fallback.
 * If server has an empty sidecar while localStorage has legacy data, migrate localStorage up to server.
 */
export async function loadPlanCanvasSidecarFromServer(
  client: PlanCanvasSidecarClient,
  planId: string,
): Promise<PlanCanvasSidecarState> {
  const local = loadCanvasSidecar(planId);
  try {
    const res = await client.getPlanCanvasSidecar(planId as PlanId);
    if (!res.ok) return local;
    const remote = normalizeSidecarState(res.value);
    if (isSidecarEmpty(remote) && !isSidecarEmpty(local)) {
      void client.savePlanCanvasSidecar(planId as PlanId, local);
      return local;
    }
    saveCanvasSidecar(planId, remote);
    return remote;
  } catch {
    return local;
  }
}

export async function savePlanCanvasSidecarToServer(
  client: PlanCanvasSidecarClient,
  planId: string,
  sidecar: PlanCanvasSidecarState,
): Promise<void> {
  saveCanvasSidecar(planId, sidecar);
  try {
    await client.savePlanCanvasSidecar(planId as PlanId, sidecar);
  } catch {
    // localStorage cache already written as fallback
  }
}

const AREA_COLORS: readonly CanvasAreaColor[] = ['purple', 'blue', 'amber'];
const STICKY_COLORS: readonly CanvasStickyColor[] = ['yellow', 'mint', 'coral'];

export function addAreaInSidecar(
  state: PlanCanvasSidecarState,
  input: {
    readonly id: string;
    readonly title?: string;
    readonly x: number;
    readonly y: number;
    readonly width?: number;
    readonly height?: number;
    readonly color?: CanvasAreaColor;
  },
): PlanCanvasSidecarState {
  const newArea: CanvasArea = {
    id: input.id,
    title: input.title ?? `工作区 Area #${state.areas.length + 1}`,
    color: input.color ?? AREA_COLORS[state.areas.length % AREA_COLORS.length]!,
    x: Math.round(input.x),
    y: Math.round(input.y),
    width: Math.max(MIN_AREA_WIDTH, Math.round(input.width ?? 340)),
    height: Math.max(MIN_AREA_HEIGHT, Math.round(input.height ?? 240)),
    collapsed: false,
  };
  const nextAreas = resolveAreaNonOverlap([...state.areas, newArea], newArea.id, DEFAULT_AREA_GAP);
  return { ...state, areas: nextAreas };
}

export function moveAreaInSidecar(
  state: PlanCanvasSidecarState,
  areaId: string,
  targetX: number,
  targetY: number,
): { readonly sidecar: PlanCanvasSidecarState; readonly dx: number; readonly dy: number } {
  const prev = state.areas.find((a) => a.id === areaId);
  if (!prev) return { sidecar: state, dx: 0, dy: 0 };

  const movedAreas = state.areas.map((a) =>
    a.id === areaId ? { ...a, x: Math.round(targetX), y: Math.round(targetY) } : a,
  );
  const resolvedAreas = resolveAreaNonOverlap(movedAreas, areaId, DEFAULT_AREA_GAP);
  const finalArea = resolvedAreas.find((a) => a.id === areaId)!;
  const dx = finalArea.x - prev.x;
  const dy = finalArea.y - prev.y;

  if (dx === 0 && dy === 0) {
    return { sidecar: state, dx: 0, dy: 0 };
  }

  const shifted = translateSidecarItemsForAreaShifts(
    { ...state, areas: resolvedAreas },
    { [areaId]: { x: dx, y: dy } },
  );

  return {
    sidecar: shifted,
    dx,
    dy,
  };
}

export function resizeAreaInSidecar(
  state: PlanCanvasSidecarState,
  areaId: string,
  width: number,
  height: number,
): PlanCanvasSidecarState {
  const updated = state.areas.map((a) =>
    a.id === areaId
      ? {
          ...a,
          width: Math.max(MIN_AREA_WIDTH, Math.round(width)),
          height: Math.max(MIN_AREA_HEIGHT, Math.round(height)),
        }
      : a,
  );
  const resolved = resolveAllAreasNonOverlap(updated, {
    anchorId: areaId,
    mode: 'push-others',
    gap: DEFAULT_AREA_GAP,
  });
  return {
    ...state,
    areas: resolved,
  };
}

export function toggleAreaCollapseInSidecar(
  state: PlanCanvasSidecarState,
  areaId: string,
): PlanCanvasSidecarState {
  const updated = state.areas.map((a) => (a.id === areaId ? { ...a, collapsed: !a.collapsed } : a));
  const target = updated.find((a) => a.id === areaId);
  if (!target || target.collapsed) {
    return { ...state, areas: updated };
  }
  const resolved = resolveAllAreasNonOverlap(updated, {
    anchorId: areaId,
    mode: 'push-others',
    gap: DEFAULT_AREA_GAP,
  });
  return { ...state, areas: resolved };
}

export function addStickyInSidecar(
  state: PlanCanvasSidecarState,
  input: {
    readonly id: string;
    readonly x: number;
    readonly y: number;
    readonly text?: string;
    readonly tag?: string;
    readonly color?: CanvasStickyColor;
  },
): PlanCanvasSidecarState {
  const width = 210;
  const height = 88;
  const rect: CanvasRect = { x: Math.round(input.x), y: Math.round(input.y), width, height };
  const hitArea = hitTestAreaMembership(rect, state.areas);
  const sticky: CanvasStickyNote = {
    id: input.id,
    areaId: hitArea ? hitArea.id : null,
    x: rect.x,
    y: rect.y,
    width,
    height,
    color: input.color ?? STICKY_COLORS[state.stickies.length % STICKY_COLORS.length]!,
    tag: input.tag ?? '',
    text: input.text ?? '',
  };
  return { ...state, stickies: [...state.stickies, sticky] };
}

export function addStrokeInSidecar(
  state: PlanCanvasSidecarState,
  stroke: CanvasInkStroke,
): PlanCanvasSidecarState {
  return { ...state, strokes: [...state.strokes, stroke] };
}

export function packSelectionIntoAreaInSidecar(
  state: PlanCanvasSidecarState,
  input: {
    readonly areaId: string;
    readonly title?: string;
    readonly selectedWorkIds: readonly string[];
    readonly selectedStickyIds: readonly string[];
    readonly workRectsById: Readonly<Record<string, CanvasRect>>;
  },
): PlanCanvasSidecarState {
  const stickySet = new Set(input.selectedStickyIds);
  const workSet = new Set(input.selectedWorkIds);
  const rects: CanvasRect[] = [];
  for (const s of state.stickies) {
    if (stickySet.has(s.id)) {
      rects.push({ x: s.x, y: s.y, width: s.width, height: s.height });
    }
  }
  for (const wid of workSet) {
    const r = input.workRectsById[wid];
    if (r) rects.push(r);
  }
  const bounds = computeAreaBoundsForRects(rects);
  if (!bounds) return state;

  const newArea: CanvasArea = {
    id: input.areaId,
    title: input.title ?? `工作区 Area #${state.areas.length + 1}`,
    color: AREA_COLORS[state.areas.length % AREA_COLORS.length]!,
    x: bounds.x,
    y: bounds.y,
    width: bounds.width,
    height: bounds.height,
    collapsed: false,
  };
  const nextAreas = resolveAllAreasNonOverlap([...state.areas, newArea], {
    anchorId: newArea.id,
    mode: 'push-others',
    gap: DEFAULT_AREA_GAP,
  });
  const nextWorkOverrides: Record<string, PlanCanvasSidecarState['workOverrides'][string]> = {
    ...state.workOverrides,
  };
  for (const wid of workSet) {
    nextWorkOverrides[wid] = {
      ...nextWorkOverrides[wid],
      areaId: newArea.id,
    };
  }
  const stickies = state.stickies.map((s) => (stickySet.has(s.id) ? { ...s, areaId: newArea.id } : s));
  return {
    ...state,
    areas: nextAreas,
    stickies,
    workOverrides: nextWorkOverrides,
  };
}

export function assignSelectionToAreaInSidecar(
  state: PlanCanvasSidecarState,
  input: {
    readonly areaId: string;
    readonly selectedWorkIds: readonly string[];
    readonly selectedStickyIds: readonly string[];
    readonly workRectsById: Readonly<Record<string, CanvasRect>>;
  },
): PlanCanvasSidecarState {
  const targetArea = state.areas.find((a) => a.id === input.areaId);
  if (!targetArea) return state;

  const stickySet = new Set(input.selectedStickyIds);
  const workSet = new Set(input.selectedWorkIds);

  const stickies = state.stickies.map((s) => (stickySet.has(s.id) ? { ...s, areaId: input.areaId } : s));
  const nextWorkOverrides: Record<string, PlanCanvasSidecarState['workOverrides'][string]> = {
    ...state.workOverrides,
  };
  for (const wid of workSet) {
    nextWorkOverrides[wid] = {
      ...nextWorkOverrides[wid],
      areaId: input.areaId,
    };
  }

  const ownedRects: CanvasRect[] = [];
  for (const s of stickies) {
    if (s.areaId === input.areaId) {
      ownedRects.push({ x: s.x, y: s.y, width: s.width, height: s.height });
    }
  }
  for (const [wid, ov] of Object.entries(nextWorkOverrides)) {
    if (ov.areaId === input.areaId) {
      const r = input.workRectsById[wid];
      if (r) ownedRects.push(r);
    }
  }

  const expandedArea = expandAreaToContainRects(targetArea, ownedRects);
  const updatedAreas = state.areas.map((a) => (a.id === input.areaId ? expandedArea : a));
  const resolvedAreas = resolveAllAreasNonOverlap(updatedAreas, {
    anchorId: input.areaId,
    mode: 'push-others',
    gap: DEFAULT_AREA_GAP,
  });

  return {
    ...state,
    areas: resolvedAreas,
    stickies,
    workOverrides: nextWorkOverrides,
  };
}

export function deleteSidecarItems(
  state: PlanCanvasSidecarState,
  ids: readonly string[],
): PlanCanvasSidecarState {
  const idSet = new Set(ids);
  const removedAreaIds = new Set(state.areas.filter((a) => idSet.has(a.id)).map((a) => a.id));
  const areas = state.areas.filter((a) => !idSet.has(a.id));
  const stickies = state.stickies
    .filter((s) => !idSet.has(s.id))
    .map((s) => (s.areaId && removedAreaIds.has(s.areaId) ? { ...s, areaId: null } : s));
  const strokes = state.strokes.filter(
    (st) => !idSet.has(st.id) && !(st.ownerType === 'area' && st.ownerId && removedAreaIds.has(st.ownerId)),
  );
  const nextWorkOverrides: Record<string, PlanCanvasSidecarState['workOverrides'][string]> = {};
  for (const [k, v] of Object.entries(state.workOverrides)) {
    nextWorkOverrides[k] = v.areaId && removedAreaIds.has(v.areaId) ? { ...v, areaId: null } : v;
  }
  return { ...state, areas, stickies, strokes, workOverrides: nextWorkOverrides };
}

export function buildAssistantBriefFromSelection(input: {
  readonly selectedStickies: readonly CanvasStickyNote[];
  readonly selectedNodes: readonly PlanNode[];
  readonly selectedAreas: readonly CanvasArea[];
}): string {
  const lines: string[] = ['请基于以下我在规划黑板上多选的内容，帮我拆解为待拍板的草稿分支（灰卡）：'];
  if (input.selectedAreas.length > 0) {
    lines.push('\n### 选中的 Area 区域');
    for (const a of input.selectedAreas) {
      lines.push(`- ${a.title}`);
    }
  }
  if (input.selectedStickies.length > 0) {
    lines.push('\n### 黑板便签与想法');
    for (const s of input.selectedStickies) {
      const title = getStickyDisplayTitle(s);
      const prefix = title ? `[${title}] ` : '';
      lines.push(`- ${prefix}${s.text.replace(/\n+/g, ' ')}`);
    }
  }
  if (input.selectedNodes.length > 0) {
    lines.push('\n### 关联的既有规划节点');
    for (const n of input.selectedNodes) {
      lines.push(`- ${n.title}（${n.status}）${n.goal ? `：${n.goal}` : ''}`);
    }
  }
  lines.push('\n请优先以草稿灰卡（propose_branch）呈现，等待我拍板确认后再拉起执行。');
  return lines.join('\n');
}
