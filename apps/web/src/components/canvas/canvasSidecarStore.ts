import {
  type CanvasAnnotationRegion,
  type CanvasInkStroke,
  type CanvasMaterialNode,
  type CanvasWorkBoxOverride,
  type CommandResult,
  createEmptyCanvasSidecar,
  type ExtractedMaterialDraft,
  isCanvasAnnotationRegionValid,
  isCanvasMaterialNodeValid,
  type PlanCanvasSidecarSnapshot,
  type PlanCanvasSidecarState,
  type PlanId,
  type PlanNode,
  resolveCanvasMaterialBody,
} from '@nan-studio/protocol';

const SIDECAR_PREFIX = 'nan-studio:canvas-sidecar:v1:';

export interface PlanCanvasSidecarClient {
  getPlanCanvasSidecar(planId: PlanId): Promise<CommandResult<PlanCanvasSidecarState>>;
  savePlanCanvasSidecar(
    planId: PlanId,
    state: PlanCanvasSidecarState,
    opts?: { readonly expectedRevision?: number },
  ): Promise<CommandResult<PlanCanvasSidecarState>>;
  getPlanCanvasSidecarSnapshot?(planId: PlanId): Promise<CommandResult<PlanCanvasSidecarSnapshot>>;
  savePlanCanvasSidecarSnapshot?(
    planId: PlanId,
    state: PlanCanvasSidecarState,
    opts?: { readonly expectedRevision?: number },
  ): Promise<CommandResult<PlanCanvasSidecarSnapshot>>;
}

interface RawSidecarRecord {
  schemaVersion?: unknown;
  materials?: unknown;
  strokes?: unknown;
  workOverrides?: unknown;
  annotations?: unknown;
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

  const materials: CanvasMaterialNode[] = Array.isArray(record.materials)
    ? record.materials.filter(
        (item): item is CanvasMaterialNode =>
          Boolean(item && typeof item === 'object') && isCanvasMaterialNodeValid(item as CanvasMaterialNode),
      )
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

  const annotations: CanvasAnnotationRegion[] = Array.isArray(record.annotations)
    ? record.annotations.filter(
        (item): item is CanvasAnnotationRegion =>
          Boolean(item && typeof item === 'object') &&
          isCanvasAnnotationRegionValid(item as CanvasAnnotationRegion),
      )
    : [];

  return {
    schemaVersion: 1,
    materials,
    strokes,
    workOverrides,
    annotations,
  };
}

/** Layout overrides must survive persistence but do not occupy the canvas on their own. */
export function hasSidecarContent(state: PlanCanvasSidecarState): boolean {
  return Boolean(state.materials.length || state.strokes.length || state.annotations?.length);
}

function isSidecarEmpty(state: PlanCanvasSidecarState): boolean {
  return !hasSidecarContent(state) && Object.keys(state.workOverrides).length === 0;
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
export async function loadPlanCanvasSidecarSnapshotFromServer(
  client: PlanCanvasSidecarClient,
  planId: string,
  opts?: { readonly strict?: boolean },
): Promise<{ readonly state: PlanCanvasSidecarState; readonly revision: number }> {
  const local = loadCanvasSidecar(planId);
  try {
    if (client.getPlanCanvasSidecarSnapshot) {
      const snapRes = await client.getPlanCanvasSidecarSnapshot(planId as PlanId);
      if (!snapRes.ok) throw Error(snapRes.error.message);
      const remote = normalizeSidecarState(snapRes.value.state);
      if (opts?.strict) return { state: remote, revision: snapRes.value.revision };
      if (isSidecarEmpty(remote) && !isSidecarEmpty(local)) {
        if (client.savePlanCanvasSidecarSnapshot) {
          const saved = await client.savePlanCanvasSidecarSnapshot(planId as PlanId, local, {
            expectedRevision: snapRes.value.revision,
          });
          if (saved.ok) {
            return { state: local, revision: saved.value.revision };
          }
        } else {
          void client.savePlanCanvasSidecar(planId as PlanId, local);
        }
        return { state: local, revision: snapRes.value.revision };
      }
      saveCanvasSidecar(planId, remote);
      return { state: remote, revision: snapRes.value.revision };
    }
    const res = await client.getPlanCanvasSidecar(planId as PlanId);
    if (!res.ok) throw Error(res.error.message);
    const remote = normalizeSidecarState(res.value);
    if (opts?.strict) return { state: remote, revision: 0 };
    if (isSidecarEmpty(remote) && !isSidecarEmpty(local)) {
      void client.savePlanCanvasSidecar(planId as PlanId, local);
      return { state: local, revision: 0 };
    }
    saveCanvasSidecar(planId, remote);
    return { state: remote, revision: 0 };
  } catch (error) {
    if (opts?.strict) throw error;
    return { state: local, revision: 0 };
  }
}

export async function loadPlanCanvasSidecarFromServer(
  client: PlanCanvasSidecarClient,
  planId: string,
): Promise<PlanCanvasSidecarState> {
  const snap = await loadPlanCanvasSidecarSnapshotFromServer(client, planId);
  return snap.state;
}

export type SavePlanCanvasSidecarResult =
  | { readonly ok: true; readonly revision?: number }
  | { readonly ok: false; readonly conflict: boolean; readonly message: string };

/**
 * Merge local unsaved sidecar edits on top of a newer remote snapshot after a 409 revision conflict.
 * Preserves remote additions (e.g. batch-confirmed materials) while keeping local positions/titles/edits.
 */
export function mergeSidecarStatesOnConflict({
  base,
  local,
  remote,
}: {
  readonly base: PlanCanvasSidecarState;
  readonly local: PlanCanvasSidecarState;
  readonly remote: PlanCanvasSidecarState;
}): PlanCanvasSidecarState {
  return {
    schemaVersion: 1,
    materials: mergeById(base.materials, local.materials, remote.materials),
    strokes: mergeById(base.strokes, local.strokes, remote.strokes),
    annotations: mergeById(base.annotations ?? [], local.annotations ?? [], remote.annotations ?? []),
    workOverrides: mergeFields(base.workOverrides, local.workOverrides, remote.workOverrides),
  };
}

function equalValue(left: unknown, right: unknown) {
  return left === right || JSON.stringify(left) === JSON.stringify(right);
}

function mergeFields<T extends object>(base: T, local: T, remote: T): T {
  const merged = { ...remote };
  for (const key of new Set([...Object.keys(base), ...Object.keys(local)]) as Set<keyof T>) {
    if (equalValue(base[key], local[key])) continue;
    if (Object.hasOwn(local, key)) merged[key] = local[key];
    else delete merged[key];
  }
  return merged;
}

function mergeById<T extends { readonly id: string }>(
  base: readonly T[],
  local: readonly T[],
  remote: readonly T[],
): T[] {
  const before = new Map(base.map((item) => [item.id, item]));
  const changed = new Map(local.map((item) => [item.id, item]));
  const merged = new Map(remote.map((item) => [item.id, item]));
  for (const [id, original] of before) {
    const next = changed.get(id);
    const latest = merged.get(id);
    if (!next) merged.delete(id);
    else if (latest) merged.set(id, mergeFields(original, next, latest));
  }
  for (const [id, item] of changed) {
    if (!before.has(id) && !merged.has(id)) merged.set(id, item);
  }
  return [...merged.values()];
}

function isSidecarRevisionConflict(details: unknown) {
  return (
    !!details &&
    typeof details === 'object' &&
    'reason' in details &&
    details.reason === 'sidecar_revision_conflict'
  );
}

export async function savePlanCanvasSidecarToServer(
  client: PlanCanvasSidecarClient,
  planId: string,
  sidecar: PlanCanvasSidecarState,
  opts?: { readonly expectedRevision?: number; readonly cache?: boolean },
): Promise<SavePlanCanvasSidecarResult> {
  if (opts?.cache !== false) saveCanvasSidecar(planId, sidecar);
  try {
    if (client.savePlanCanvasSidecarSnapshot) {
      const res = await client.savePlanCanvasSidecarSnapshot(planId as PlanId, sidecar, opts);
      if (res.ok) return { ok: true, revision: res.value.revision };
      return {
        ok: false,
        conflict:
          res.error.code === 'INVALID_STATE_TRANSITION' && isSidecarRevisionConflict(res.error.details),
        message: res.error.message,
      };
    }
    const res = await client.savePlanCanvasSidecar(planId as PlanId, sidecar, opts);
    if (res.ok) return { ok: true };
    return {
      ok: false,
      conflict: res.error.code === 'INVALID_STATE_TRANSITION' && isSidecarRevisionConflict(res.error.details),
      message: res.error.message,
    };
  } catch (e) {
    return {
      ok: false,
      conflict: false,
      message: e instanceof Error ? e.message : '保存画布附属数据失败',
    };
  }
}

export const MATERIAL_DEFAULT_WIDTH = 256;
export const MATERIAL_DEFAULT_HEIGHT = 136;

export function addMaterialInSidecar(
  state: PlanCanvasSidecarState,
  input: {
    readonly id: string;
    readonly x: number;
    readonly y: number;
    readonly draft: ExtractedMaterialDraft;
    readonly width?: number;
    readonly height?: number;
  },
): PlanCanvasSidecarState {
  const material: CanvasMaterialNode = {
    id: input.id,
    x: Math.round(input.x),
    y: Math.round(input.y),
    width: input.width ?? MATERIAL_DEFAULT_WIDTH,
    height: input.height ?? MATERIAL_DEFAULT_HEIGHT,
    title: input.draft.title.trim() || '未命名素材',
    createdAtMs: input.draft.createdAtMs,
    source: input.draft.source,
    snapshot: input.draft.snapshot,
  };
  return { ...state, materials: [...state.materials, material] };
}

export function updateMaterialTitleInSidecar(
  state: PlanCanvasSidecarState,
  materialId: string,
  title: string,
): PlanCanvasSidecarState {
  const trimmed = title.trim();
  if (!trimmed) return state;
  return {
    ...state,
    materials: state.materials.map((m) => (m.id === materialId ? { ...m, title: trimmed } : m)),
  };
}

export function addStrokeInSidecar(
  state: PlanCanvasSidecarState,
  stroke: CanvasInkStroke,
): PlanCanvasSidecarState {
  return { ...state, strokes: [...state.strokes, stroke] };
}

export function addAnnotationInSidecar(
  state: PlanCanvasSidecarState,
  annotation: CanvasAnnotationRegion,
): PlanCanvasSidecarState {
  return { ...state, annotations: [...(state.annotations ?? []), annotation] };
}

export interface AnnotationPatch {
  readonly x?: number | undefined;
  readonly y?: number | undefined;
  readonly width?: number | undefined;
  readonly height?: number | undefined;
  readonly color?: string | undefined;
  readonly label?: string | undefined;
}

export function updateAnnotationInSidecar(
  state: PlanCanvasSidecarState,
  annotationId: string,
  patch: AnnotationPatch,
): PlanCanvasSidecarState {
  const list = state.annotations ?? [];
  let changed = false;
  const next = list.map((item) => {
    if (item.id !== annotationId) return item;
    changed = true;
    const updated: CanvasAnnotationRegion = {
      id: item.id,
      x: patch.x !== undefined ? Math.round(patch.x) : item.x,
      y: patch.y !== undefined ? Math.round(patch.y) : item.y,
      width: patch.width !== undefined ? Math.max(1, Math.round(patch.width)) : item.width,
      height: patch.height !== undefined ? Math.max(1, Math.round(patch.height)) : item.height,
      color: patch.color?.trim() ? patch.color : item.color,
      ...('label' in patch
        ? patch.label !== undefined
          ? { label: patch.label }
          : {}
        : item.label !== undefined
          ? { label: item.label }
          : {}),
    };
    return updated;
  });
  return changed ? { ...state, annotations: next } : state;
}

export function deleteSidecarItems(
  state: PlanCanvasSidecarState,
  ids: readonly string[],
): PlanCanvasSidecarState {
  const idSet = new Set(ids);
  const materials = state.materials.filter((m) => !idSet.has(m.id));
  const strokes = state.strokes.filter((st) => !idSet.has(st.id));
  const annotations = state.annotations?.filter((a) => !idSet.has(a.id));
  return {
    ...state,
    materials,
    strokes,
    ...(annotations !== undefined ? { annotations } : {}),
  };
}

export function getMaterialKindLabel(kind: CanvasMaterialNode['source']['kind']): string {
  if (kind === 'text') return '文本';
  if (kind === 'files') return '文件';
  if (kind === 'image') return '图片';
  if (kind === 'turn') return '轮次结论';
  if (kind === 'artifact') return '产物文件';
  return '代码改动';
}

const AUTO_TURN_TITLE_RE = /^对话轮次\s*#\d+$/;

/**
 * Project auto-generated turn titles (e.g. "对话轮次 #2") without the turn index
 * while preserving user-customized titles and underlying source metadata.
 */
export function formatMaterialDisplayTitle(material: Pick<CanvasMaterialNode, 'title' | 'source'>): string {
  if (material.source.kind === 'turn' && AUTO_TURN_TITLE_RE.test(material.title.trim())) {
    return '对话轮次';
  }
  return material.title;
}

export function formatMaterialSnapshotSummary(material: CanvasMaterialNode, maxChars = 240): string {
  const clip = (raw: string): string => {
    const s = raw.trim();
    if (s.length <= maxChars) return s;
    return `${s.slice(0, maxChars)}…`;
  };

  const snap = material.snapshot;
  if (snap.kind === 'text') return clip(snap.text);
  if (snap.kind === 'files' || snap.kind === 'image')
    return clip(snap.items.map((a) => a.name || a.blob.sha256.slice(0, 8)).join('\n'));
  if (snap.kind === 'turn') {
    const current = resolveCanvasMaterialBody(snap);
    if (snap.editedBody && current)
      return current.kind === 'inline' ? clip(current.text) : '完整内容见只读快照';
    const reply = snap.assistantText.trim();
    if (reply) return clip(reply);
    const prompt = snap.userPrompt.trim();
    return prompt ? clip(`提问：${prompt}`) : '（空轮次快照）';
  }

  if (snap.kind === 'artifact') {
    if (snap.binary) {
      const mime = material.source.kind === 'artifact' ? material.source.mime : 'application/octet-stream';
      const size = material.source.kind === 'artifact' ? material.source.size : 0;
      return `二进制产物（${mime}，${size} B）`;
    }
    return snap.text?.trim() ? clip(snap.text) : '（空文件快照）';
  }

  // diff
  const { files, totalInsertions, totalDeletions, patch } = snap;
  const header = `${files.length} 个文件（+${totalInsertions} / -${totalDeletions}）`;
  if (patch?.trim()) {
    return `${header}\n${clip(patch)}`;
  }
  const fileList = files
    .slice(0, 4)
    .map((f) => f.path)
    .join('、');
  return fileList ? `${header}：${fileList}` : header;
}

export function buildAssistantBriefFromSelection(input: {
  readonly selectedMaterials: readonly CanvasMaterialNode[];
  readonly selectedNodes: readonly PlanNode[];
  readonly materialRefs?: ReadonlyMap<string, string>;
}): string {
  const lines: string[] = ['请基于以下我在规划黑板上多选的内容，帮我拆解为待拍板的草稿预览分支：'];
  if (input.selectedMaterials.length > 0) {
    lines.push('\n### 固定版本素材');
    for (const m of input.selectedMaterials) {
      const kindLabel = getMaterialKindLabel(m.source.kind);
      const body = resolveCanvasMaterialBody(m.snapshot);
      const rawMarkdown = input.materialRefs?.get(m.id) ?? (body?.kind === 'inline' ? body.text : '');
      const summary = rawMarkdown || formatMaterialSnapshotSummary(m, 320).replace(/\n+/g, ' ');
      const hashTag = m.source.snapshotHash.slice(0, 8);
      if (rawMarkdown.includes('\n')) {
        lines.push(`- [${kindLabel} · ${m.title} #${hashTag}]\n${summary}`);
      } else {
        lines.push(`- [${kindLabel} · ${m.title} #${hashTag}] ${summary}`);
      }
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
