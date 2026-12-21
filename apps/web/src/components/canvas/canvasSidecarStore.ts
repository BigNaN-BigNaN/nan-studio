import {
  type CanvasArea,
  type CanvasAreaColor,
  type CanvasInkStroke,
  type CanvasStickyColor,
  type CanvasStickyNote,
  createEmptyCanvasSidecar,
  DEFAULT_AREA_GAP,
  MIN_AREA_HEIGHT,
  MIN_AREA_WIDTH,
  type PlanCanvasSidecarState,
  type PlanNode,
  resolveAreaNonOverlap,
} from '@nan-studio/protocol';

const SIDECAR_PREFIX = 'nan-studio:canvas-sidecar:v1:';

export function loadCanvasSidecar(planId: string | null): PlanCanvasSidecarState {
  if (!planId || typeof window === 'undefined') return createEmptyCanvasSidecar();
  try {
    const raw = window.localStorage.getItem(`${SIDECAR_PREFIX}${planId}`);
    if (!raw) return createEmptyCanvasSidecar();
    const parsed = JSON.parse(raw) as Partial<PlanCanvasSidecarState> | null;
    if (parsed?.schemaVersion !== 1) return createEmptyCanvasSidecar();
    return {
      schemaVersion: 1,
      areas: Array.isArray(parsed.areas) ? parsed.areas : [],
      stickies: Array.isArray(parsed.stickies) ? parsed.stickies : [],
      strokes: Array.isArray(parsed.strokes) ? parsed.strokes : [],
      workOverrides:
        parsed.workOverrides && typeof parsed.workOverrides === 'object' ? parsed.workOverrides : {},
    };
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

  const ownedWorkIds = new Set(
    Object.entries(state.workOverrides)
      .filter(([, ov]) => ov.areaId === areaId)
      .map(([workNodeId]) => workNodeId),
  );

  const stickies = state.stickies.map((s) => (s.areaId === areaId ? { ...s, x: s.x + dx, y: s.y + dy } : s));
  const strokes = state.strokes.map((st) => {
    const owned =
      (st.ownerType === 'area' && st.ownerId === areaId) ||
      (st.ownerType === 'work' && st.ownerId !== null && ownedWorkIds.has(st.ownerId));
    if (!owned) return st;
    return {
      ...st,
      points: st.points.map(([px, py]) => [px + dx, py + dy] as const),
    };
  });

  return {
    sidecar: { ...state, areas: resolvedAreas, stickies, strokes },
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
  return {
    ...state,
    areas: resolveAreaNonOverlap(updated, areaId, DEFAULT_AREA_GAP),
  };
}

export function toggleAreaCollapseInSidecar(
  state: PlanCanvasSidecarState,
  areaId: string,
): PlanCanvasSidecarState {
  const updated = state.areas.map((a) => (a.id === areaId ? { ...a, collapsed: !a.collapsed } : a));
  const target = updated.find((a) => a.id === areaId);
  return {
    ...state,
    areas: target && !target.collapsed ? resolveAreaNonOverlap(updated, areaId, DEFAULT_AREA_GAP) : updated,
  };
}

export function addStickyInSidecar(
  state: PlanCanvasSidecarState,
  input: { readonly id: string; readonly x: number; readonly y: number; readonly text?: string },
): PlanCanvasSidecarState {
  const hitArea = state.areas.find(
    (a) =>
      !a.collapsed &&
      input.x + 80 >= a.x &&
      input.x <= a.x + a.width &&
      input.y + 40 >= a.y &&
      input.y <= a.y + a.height,
  );
  const sticky: CanvasStickyNote = {
    id: input.id,
    areaId: hitArea ? hitArea.id : null,
    x: Math.round(input.x),
    y: Math.round(input.y),
    width: 210,
    height: 104,
    color: STICKY_COLORS[state.stickies.length % STICKY_COLORS.length]!,
    tag: hitArea ? `便签 · ${hitArea.title}` : '黑板便签',
    text: input.text ?? '输入想法或需求批注…',
  };
  return { ...state, stickies: [...state.stickies, sticky] };
}

export function addStrokeInSidecar(
  state: PlanCanvasSidecarState,
  stroke: CanvasInkStroke,
): PlanCanvasSidecarState {
  return { ...state, strokes: [...state.strokes, stroke] };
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
      lines.push(`- [${s.tag}] ${s.text.replace(/\n+/g, ' ')}`);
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
