import {
  type CanvasInkStroke,
  type CanvasStickyColor,
  type CanvasStickyNote,
  type CanvasWorkBoxOverride,
  type CommandResult,
  createEmptyCanvasSidecar,
  getStickyDisplayTitle,
  type PlanCanvasSidecarState,
  type PlanId,
  type PlanNode,
} from '@nan-studio/protocol';

const SIDECAR_PREFIX = 'nan-studio:canvas-sidecar:v1:';

export interface PlanCanvasSidecarClient {
  getPlanCanvasSidecar(planId: PlanId): Promise<CommandResult<PlanCanvasSidecarState>>;
  savePlanCanvasSidecar(
    planId: PlanId,
    state: PlanCanvasSidecarState,
  ): Promise<CommandResult<PlanCanvasSidecarState>>;
}

interface RawSidecarRecord {
  schemaVersion?: unknown;
  stickies?: unknown;
  strokes?: unknown;
  workOverrides?: unknown;
}

interface RawStickyRecord {
  id?: unknown;
  x?: unknown;
  y?: unknown;
  width?: unknown;
  height?: unknown;
  color?: unknown;
  tag?: unknown;
  text?: unknown;
}

interface RawStrokeRecord {
  id?: unknown;
  ownerType?: unknown;
  ownerId?: unknown;
  color?: unknown;
  points?: unknown;
}

interface RawWorkOverrideRecord {
  width?: unknown;
  height?: unknown;
  collapsed?: unknown;
}

function normalizeSidecarState(parsed: unknown): PlanCanvasSidecarState {
  if (!parsed || typeof parsed !== 'object') return createEmptyCanvasSidecar();
  const record = parsed as RawSidecarRecord;
  if (record.schemaVersion !== 1) return createEmptyCanvasSidecar();

  const stickies: CanvasStickyNote[] = Array.isArray(record.stickies)
    ? record.stickies
        .filter((item): item is RawStickyRecord => Boolean(item && typeof item === 'object'))
        .map((s) => ({
          id: typeof s.id === 'string' ? s.id : '',
          x: typeof s.x === 'number' ? s.x : 0,
          y: typeof s.y === 'number' ? s.y : 0,
          width: typeof s.width === 'number' ? s.width : 210,
          height: typeof s.height === 'number' ? s.height : 88,
          color: (s.color === 'yellow' || s.color === 'mint' || s.color === 'coral'
            ? s.color
            : 'yellow') as CanvasStickyColor,
          tag: typeof s.tag === 'string' ? s.tag : '',
          text: typeof s.text === 'string' ? s.text : '',
        }))
        .filter((s) => s.id.length > 0)
    : [];

  const strokes: CanvasInkStroke[] = Array.isArray(record.strokes)
    ? record.strokes
        .filter((item): item is RawStrokeRecord => Boolean(item && typeof item === 'object'))
        .map((st): CanvasInkStroke | null => {
          if (typeof st.id !== 'string' || st.id.length === 0) return null;
          if (typeof st.color !== 'string' || !Array.isArray(st.points)) return null;
          const points = st.points.filter(
            (pt): pt is readonly [number, number] =>
              Array.isArray(pt) && pt.length >= 2 && typeof pt[0] === 'number' && typeof pt[1] === 'number',
          );
          if (points.length === 0) return null;
          if (st.ownerType === 'work' && typeof st.ownerId === 'string' && st.ownerId.length > 0) {
            return { id: st.id, ownerType: 'work', ownerId: st.ownerId, color: st.color, points };
          }
          // Legacy ownerType: 'area' is silently downgraded to global
          return { id: st.id, ownerType: 'global', ownerId: null, color: st.color, points };
        })
        .filter((st): st is CanvasInkStroke => st !== null)
    : [];

  const workOverrides: Record<string, CanvasWorkBoxOverride> = {};
  if (
    record.workOverrides &&
    typeof record.workOverrides === 'object' &&
    !Array.isArray(record.workOverrides)
  ) {
    for (const [key, val] of Object.entries(record.workOverrides as Record<string, unknown>)) {
      if (!val || typeof val !== 'object') continue;
      const ov = val as RawWorkOverrideRecord;
      const cleaned: CanvasWorkBoxOverride = {
        ...(typeof ov.width === 'number' ? { width: ov.width } : {}),
        ...(typeof ov.height === 'number' ? { height: ov.height } : {}),
        ...(typeof ov.collapsed === 'boolean' ? { collapsed: ov.collapsed } : {}),
      };
      if (Object.keys(cleaned).length > 0) {
        workOverrides[key] = cleaned;
      }
    }
  }

  return {
    schemaVersion: 1,
    stickies,
    strokes,
    workOverrides,
  };
}

function isSidecarEmpty(state: PlanCanvasSidecarState): boolean {
  return (
    state.stickies.length === 0 && state.strokes.length === 0 && Object.keys(state.workOverrides).length === 0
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

const STICKY_COLORS: readonly CanvasStickyColor[] = ['yellow', 'mint', 'coral'];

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
  const sticky: CanvasStickyNote = {
    id: input.id,
    x: Math.round(input.x),
    y: Math.round(input.y),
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

export function deleteSidecarItems(
  state: PlanCanvasSidecarState,
  ids: readonly string[],
): PlanCanvasSidecarState {
  const idSet = new Set(ids);
  const stickies = state.stickies.filter((s) => !idSet.has(s.id));
  const strokes = state.strokes.filter((st) => !idSet.has(st.id));
  return { ...state, stickies, strokes };
}

export function buildAssistantBriefFromSelection(input: {
  readonly selectedStickies: readonly CanvasStickyNote[];
  readonly selectedNodes: readonly PlanNode[];
}): string {
  const lines: string[] = ['请基于以下我在规划黑板上多选的内容，帮我拆解为待拍板的草稿预览分支：'];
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
  lines.push('\n请优先以草稿预览（propose_branch）呈现，等待我拍板确认后再拉起执行。');
  return lines.join('\n');
}
