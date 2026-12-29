import { type Attachment, type BlobRef, IMAGE_LIMITS } from '../kernel/blob.js';
import {
  asCanvasGroupId,
  asPlanNodeId,
  type CanvasGroupId,
  type LeaseId,
  type PlanNodeId,
  type RunId,
  type TurnId,
  type WorkId,
  type WorkspaceId,
} from '../kernel/brand.js';
import type { DiffSide, DiffSummaryFile } from '../review/diff.js';
import type { PlanNodeSourceRefs } from './state.js';

export type CanvasInkOwnerType = 'global' | 'work';

export type InkOwnerMatch =
  | { readonly ownerType: 'global'; readonly ownerId: null }
  | { readonly ownerType: 'work'; readonly ownerId: string };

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

export type CanvasMaterialSourceKind = 'text' | 'files' | 'image' | 'turn' | 'artifact' | 'diff';

export type CanvasMaterialSource =
  | {
      readonly kind: 'text' | 'files' | 'image';
      readonly snapshotHash: string;
      readonly planNodeId?: PlanNodeId;
      readonly deliveryRound?: number;
      readonly sourceRefs?: PlanNodeSourceRefs;
    }
  | {
      readonly kind: 'turn';
      readonly runId: RunId;
      readonly turnId: TurnId;
      readonly turnIndex: number;
      readonly planNodeId?: PlanNodeId;
      readonly model?: string;
      readonly snapshotHash: string;
    }
  | {
      readonly kind: 'artifact';
      readonly sha256: string;
      readonly size: number;
      readonly mime: string;
      readonly path?: string;
      readonly workspaceId?: WorkspaceId;
      readonly workId?: WorkId;
      readonly leaseId?: LeaseId;
      readonly planNodeId?: PlanNodeId;
      readonly blobRef?: BlobRef;
      readonly snapshotHash: string;
    }
  | {
      readonly kind: 'diff';
      readonly relPath: string;
      readonly leftLabel: string;
      readonly rightLabel: string;
      readonly filePath?: string;
      readonly workspaceId?: WorkspaceId;
      readonly workId?: WorkId;
      readonly leaseId?: LeaseId;
      readonly planNodeId?: PlanNodeId;
      readonly snapshotHash: string;
    };

export const INLINE_MATERIAL_CHARS = 12_000;

export type CanvasTurnEditedBody =
  { readonly kind: 'inline'; readonly text: string } | { readonly kind: 'blob'; readonly ref: BlobRef };

export type CanvasMaterialSnapshot =
  | { readonly kind: 'text'; readonly text: string }
  | { readonly kind: 'files'; readonly items: readonly Attachment[] }
  | { readonly kind: 'image'; readonly items: readonly Attachment[] }
  | {
      readonly kind: 'turn';
      readonly userPrompt: string;
      readonly assistantText: string;
      readonly fullContent?: BlobRef;
      readonly partCount: number;
      readonly truncated: boolean;
      readonly editedBody?: CanvasTurnEditedBody;
    }
  | {
      readonly kind: 'artifact';
      readonly text?: string;
      readonly binary: boolean;
      readonly truncated: boolean;
    }
  | {
      readonly kind: 'diff';
      readonly files: readonly DiffSummaryFile[];
      readonly fullContent?: BlobRef;
      readonly patch?: string;
      readonly totalInsertions: number;
      readonly totalDeletions: number;
      readonly truncated: boolean;
    };

export interface CanvasMaterialNode {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly title: string;
  readonly createdAtMs: number;
  readonly source: CanvasMaterialSource;
  readonly snapshot: CanvasMaterialSnapshot;
}

export function isWebFile(item: Attachment) {
  return /\.html?$/i.test(item.name ?? '') || /^text\/html(?:;|$)/i.test(item.blob.mime);
}

export function webMaterialFiles(material: CanvasMaterialNode): readonly Attachment[] {
  if (material.snapshot.kind === 'files') return material.snapshot.items;
  const source = material.source;
  if (source.kind === 'artifact' && source.blobRef)
    return [{ name: source.path ?? 'index', blob: source.blobRef }];
  return [];
}

export function resolveCanvasMaterialBody(
  snapshot: CanvasMaterialSnapshot,
  version: 'current' | 'original' = 'current',
): CanvasTurnEditedBody | undefined {
  if (snapshot.kind === 'text') return { kind: 'inline', text: snapshot.text };
  if (snapshot.kind !== 'turn') return undefined;
  if (version === 'current' && snapshot.editedBody) return snapshot.editedBody;
  return snapshot.fullContent
    ? { kind: 'blob', ref: snapshot.fullContent }
    : { kind: 'inline', text: snapshot.assistantText || snapshot.userPrompt };
}

export function isCanvasTurnEditedBodyValid(body: CanvasTurnEditedBody): boolean {
  if (!body || typeof body !== 'object') return false;
  if (body.kind === 'inline') {
    return typeof body.text === 'string' && body.text.length <= INLINE_MATERIAL_CHARS && !!body.text.trim();
  }
  return body.kind === 'blob' && isMaterialBlobRefValid(body.ref) && body.ref.mime === 'text/plain';
}

function isMaterialBlobRefValid(ref: BlobRef): boolean {
  return (
    !!ref &&
    typeof ref.sha256 === 'string' &&
    /^[a-f0-9]{64}$/.test(ref.sha256) &&
    Number.isSafeInteger(ref.size) &&
    ref.size > 0 &&
    typeof ref.mime === 'string' &&
    !!ref.mime.trim()
  );
}

export type ExtractMaterialRequest =
  | {
      readonly kind: 'turn';
      readonly runId: RunId;
      readonly turnId: TurnId;
      readonly planNodeId?: PlanNodeId;
      readonly title?: string;
      readonly maxChars?: number;
    }
  | {
      readonly kind: 'artifact';
      readonly sha256?: string;
      readonly workspaceId?: WorkspaceId;
      readonly workId?: WorkId;
      readonly leaseId?: LeaseId;
      readonly path?: string;
      readonly planNodeId?: PlanNodeId;
      readonly title?: string;
      readonly maxBytes?: number;
    }
  | {
      readonly kind: 'diff';
      readonly workId?: WorkId;
      readonly leaseId?: LeaseId;
      readonly workspaceId?: WorkspaceId;
      readonly path?: string;
      readonly relPath?: string;
      readonly left?: DiffSide;
      readonly right?: DiffSide;
      readonly planNodeId?: PlanNodeId;
      readonly title?: string;
      readonly maxBytes?: number;
    };

export interface ExtractedMaterialDraft {
  readonly title: string;
  readonly createdAtMs: number;
  readonly source: CanvasMaterialSource;
  readonly snapshot: CanvasMaterialSnapshot;
}

export type CanvasInkStroke = InkOwnerMatch & {
  readonly id: string;
  readonly color: string;
  readonly points: readonly (readonly [number, number])[];
};

export interface CanvasGroupMember {
  readonly nodeId: PlanNodeId;
  readonly offset: CanvasPoint;
}

export interface CanvasNodeGroup {
  readonly id: CanvasGroupId;
  readonly name: string;
  readonly anchor: CanvasPoint;
  readonly members: readonly CanvasGroupMember[];
}

export interface CanvasBoxSize {
  readonly width: number;
  readonly height: number;
}
export interface CanvasGroupDisplayState {
  readonly compactSize?: CanvasBoxSize;
  readonly expandedSize?: CanvasBoxSize;
  readonly collapsed?: boolean;
}

export interface CanvasCardDisplayState extends CanvasGroupDisplayState {
  readonly bodyExpanded?: boolean;
}

export interface CanvasWorkBoxOverride extends CanvasCardDisplayState {
  /** Visual membership only. Null means explicitly detached. */
  readonly groupOwner?: string | null;
  /** Distinguish an explicit user adjustment from old, nested layout coordinates. */
  /** Initial membership has been applied, including when later dissolved by the user. */
  readonly workflowGrouped?: true;
  readonly flatPosition?: true;
  readonly flatSize?: true;
  readonly displayTitle?: string;
  /** Missing on manual and legacy coordinates. Keep the origin atomic with the point. */
  readonly position?: CanvasPoint & { readonly automatic?: true | undefined };
  readonly width?: number;
  readonly height?: number;
  readonly stagesOpen?: boolean;
  readonly stageHistoryOpen?: boolean;
}

export interface CanvasViewport extends CanvasPoint {
  readonly zoom: number;
}

export const CANVAS_MIN_ZOOM = 0.18;
export const CANVAS_MAX_ZOOM = 1.6;

export function isCanvasDisplayKeyValid(key: string): boolean {
  return !!key.trim() && key !== '__proto__' && key !== 'constructor' && key !== 'prototype';
}

function isDisplayRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Only pass eligible IDs from a complete plan, never from a filtered view. */
export function normalizeCanvasGroups(raw: unknown, eligible?: ReadonlySet<PlanNodeId>): CanvasNodeGroup[] {
  if (!Array.isArray(raw)) return [];
  const groups: CanvasNodeGroup[] = [];
  const ids = new Set<string>();
  const assigned = new Set<PlanNodeId>();
  for (const entry of raw) {
    if (!isDisplayRecord(entry)) continue;
    const { id, name, members } = entry;
    const anchor = normalizeCanvasPoint(entry['anchor']);
    if (
      typeof id !== 'string' ||
      !isCanvasDisplayKeyValid(id) ||
      ids.has(id) ||
      !anchor ||
      !Array.isArray(members)
    )
      continue;
    const accepted = new Map<PlanNodeId, CanvasGroupMember>();
    for (const member of members) {
      if (!isDisplayRecord(member)) continue;
      const key = member['nodeId'];
      const offset = normalizeCanvasPoint(member['offset']);
      if (typeof key !== 'string' || !isCanvasDisplayKeyValid(key) || !offset) continue;
      const nodeId = asPlanNodeId(key);
      if (assigned.has(nodeId) || accepted.has(nodeId) || (eligible && !eligible.has(nodeId))) continue;
      accepted.set(nodeId, { nodeId, offset });
    }
    // An invalid group must not reserve its ID or any members during recovery.
    if (accepted.size < 2) continue;
    ids.add(id);
    for (const nodeId of accepted.keys()) assigned.add(nodeId);
    const title = typeof name === 'string' ? name.trim() : '';
    groups.push({
      id: asCanvasGroupId(id),
      name: title || `组 ${groups.length + 1}`,
      anchor,
      members: [...accepted.values()],
    });
  }
  return groups;
}

export function normalizeCanvasPoint(value: unknown): CanvasPoint | undefined {
  if (!isDisplayRecord(value)) return undefined;
  const { x, y } = value;
  return typeof x === 'number' && Number.isFinite(x) && typeof y === 'number' && Number.isFinite(y)
    ? { x, y }
    : undefined;
}

export function normalizeCanvasViewport(value: unknown): CanvasViewport | undefined {
  const point = normalizeCanvasPoint(value);
  if (!point || !isDisplayRecord(value)) return undefined;
  const { zoom } = value;
  return typeof zoom === 'number' && zoom >= CANVAS_MIN_ZOOM && zoom <= CANVAS_MAX_ZOOM
    ? { ...point, zoom }
    : undefined;
}

function normalizeDisplayMap<T>(
  raw: unknown,
  parse: (entry: Record<string, unknown>) => T,
): Record<string, T> {
  const result: Record<string, T> = {};
  if (!isDisplayRecord(raw)) return result;
  for (const [id, entry] of Object.entries(raw)) {
    if (isCanvasDisplayKeyValid(id) && isDisplayRecord(entry)) result[id] = parse(entry);
  }
  return result;
}

function boxSize(value: unknown): CanvasBoxSize | undefined {
  if (!isDisplayRecord(value)) return;
  const { width, height } = value;
  return typeof width === 'number' &&
    Number.isFinite(width) &&
    width > 0 &&
    typeof height === 'number' &&
    Number.isFinite(height) &&
    height > 0
    ? { width, height }
    : undefined;
}
function groupDisplay(entry: Record<string, unknown>): CanvasGroupDisplayState {
  const { collapsed } = entry;
  const compactSize = boxSize(entry['compactSize']),
    expandedSize = boxSize(entry['expandedSize']);
  return {
    ...(typeof collapsed === 'boolean' ? { collapsed } : {}),
    ...(compactSize ? { compactSize } : {}),
    ...(expandedSize ? { expandedSize } : {}),
  };
}

function cardDisplay(entry: Record<string, unknown>): CanvasCardDisplayState {
  const { bodyExpanded } = entry;
  return { ...groupDisplay(entry), ...(typeof bodyExpanded === 'boolean' ? { bodyExpanded } : {}) };
}

function workDisplay(entry: Record<string, unknown>): CanvasWorkBoxOverride {
  const { width, height, stagesOpen, stageHistoryOpen } = entry;
  // Early sidecars stored the coordinate pair directly on the override.
  const raw = entry['position'];
  const position = normalizeCanvasPoint('position' in entry ? raw : entry);
  const automatic = isDisplayRecord(raw) && raw['automatic'] === true;
  return {
    ...cardDisplay(entry),
    ...(entry['workflowGrouped'] === true ? { workflowGrouped: true as const } : {}),
    ...(entry['flatPosition'] === true ? { flatPosition: true } : {}),
    ...(entry['flatSize'] === true ? { flatSize: true } : {}),
    ...(typeof entry['groupOwner'] === 'string' || entry['groupOwner'] === null
      ? { groupOwner: entry['groupOwner'] }
      : {}),
    ...(typeof entry['displayTitle'] === 'string' && entry['displayTitle'].trim()
      ? { displayTitle: entry['displayTitle'].trim() }
      : {}),
    ...(position ? { position: automatic ? { ...position, automatic: true } : position } : {}),
    ...(typeof width === 'number' && Number.isFinite(width) && width > 0 ? { width } : {}),
    ...(typeof height === 'number' && Number.isFinite(height) && height > 0 ? { height } : {}),
    ...(typeof stagesOpen === 'boolean' ? { stagesOpen } : {}),
    ...(typeof stageHistoryOpen === 'boolean' ? { stageHistoryOpen } : {}),
  };
}

export interface CanvasAnnotationRegion {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly color: string;
  readonly label?: string;
}

export interface PlanCanvasSidecarState {
  readonly schemaVersion: 1;
  readonly materials: readonly CanvasMaterialNode[];
  readonly strokes: readonly CanvasInkStroke[];
  readonly workOverrides: Readonly<Record<string, CanvasWorkBoxOverride>>;
  readonly annotations?: readonly CanvasAnnotationRegion[];
  readonly materialOverrides?: Readonly<Record<string, CanvasCardDisplayState>>;
  readonly viewport?: CanvasViewport;
  readonly groups?: readonly CanvasNodeGroup[];
  readonly groupOverrides?: Readonly<Record<string, CanvasGroupDisplayState>>;
}

/** Recover display fields independently from disk or browser caches. */
export function normalizeCanvasDisplayState(
  raw: unknown,
): Pick<
  PlanCanvasSidecarState,
  'workOverrides' | 'materialOverrides' | 'viewport' | 'groupOverrides' | 'groups'
> {
  if (!isDisplayRecord(raw)) return { workOverrides: {} };
  const { workOverrides, materialOverrides, groupOverrides, viewport: rawViewport } = raw;
  const viewport = normalizeCanvasViewport(rawViewport);
  return {
    workOverrides: normalizeDisplayMap(workOverrides, workDisplay),
    ...(isDisplayRecord(materialOverrides)
      ? { materialOverrides: normalizeDisplayMap(materialOverrides, cardDisplay) }
      : {}),
    ...(Array.isArray(raw['groups']) ? { groups: normalizeCanvasGroups(raw['groups']) } : {}),
    ...(isDisplayRecord(groupOverrides)
      ? { groupOverrides: normalizeDisplayMap(groupOverrides, groupDisplay) }
      : {}),
    ...(viewport ? { viewport } : {}),
  };
}

export const DEFAULT_NODE_GAP = 20;
export const DEFAULT_EDGE_OBSTACLE_PADDING = 16;

export type CanvasEdgeSide = 'left' | 'right' | 'top' | 'bottom';

export function createEmptyCanvasSidecar(): PlanCanvasSidecarState {
  return {
    schemaVersion: 1,
    materials: [],
    strokes: [],
    workOverrides: {},
    annotations: [],
  };
}

/** Validate structural invariants of a pure color-block annotation region. */
export function isCanvasAnnotationRegionValid(region: CanvasAnnotationRegion): boolean {
  if (!region.id.trim() || !region.color.trim()) return false;
  if (!Number.isFinite(region.x) || !Number.isFinite(region.y)) return false;
  if (!Number.isFinite(region.width) || region.width <= 0) return false;
  if (!Number.isFinite(region.height) || region.height <= 0) return false;
  if (region.label !== undefined && typeof region.label !== 'string') return false;
  return true;
}

/** Validate structural invariants of source references (`nodeIds` and `materialIds`). */
export function isPlanNodeSourceRefsValid(refs: PlanNodeSourceRefs, selfMaterialId?: string): boolean {
  if (!refs || typeof refs !== 'object') return false;
  if (!Array.isArray(refs.nodeIds) || !Array.isArray(refs.materialIds)) return false;
  if (refs.reviewSources !== undefined) {
    const roles = refs.reviewSources;
    if (
      !roles ||
      typeof roles !== 'object' ||
      Array.isArray(roles) ||
      Object.entries(roles).some(
        ([key, id]) =>
          typeof id !== 'string' ||
          !id.trim() ||
          (key === 'delivery'
            ? !refs.nodeIds.some((n) => n === id)
            : !['proposal', 'requirement'].includes(key) || !refs.materialIds.includes(id)),
      )
    )
      return false;
    if (roles.requirement && roles.requirement === roles.proposal) return false;
  }
  if (refs.review !== undefined && typeof refs.review !== 'boolean') return false;
  for (const field of [refs.rounds, refs.slots])
    if (field !== undefined && (!field || typeof field !== 'object' || Array.isArray(field))) return false;
  const seenNodes = new Set<string>();
  for (const id of refs.nodeIds) {
    if (typeof id !== 'string') return false;
    const trimmed = id.trim();
    if (!trimmed || trimmed !== id || seenNodes.has(trimmed)) return false;
    seenNodes.add(trimmed);
  }
  for (const [key, values] of Object.entries(refs.slots ?? {})) {
    if (
      !seenNodes.has(key) ||
      !Array.isArray(values) ||
      !values.length ||
      new Set(values).size !== values.length ||
      values.some((v) => typeof v !== 'string' || !v.trim())
    )
      return false;
  }
  for (const [key, round] of Object.entries(refs.rounds ?? {}))
    if (!seenNodes.has(key) || !Number.isSafeInteger(round) || round < 1) return false;
  const seenMaterials = new Set<string>();
  for (const id of refs.materialIds) {
    if (typeof id !== 'string') return false;
    const trimmed = id.trim();
    if (!trimmed || trimmed !== id || seenMaterials.has(trimmed)) return false;
    if (selfMaterialId !== undefined && trimmed === selfMaterialId) return false;
    seenMaterials.add(trimmed);
  }
  return true;
}

/** Merge legacy `planNodeId` and `sourceRefs` into a deduplicated `PlanNodeSourceRefs` object. */
export function collectMaterialSourceRefs(source: CanvasMaterialSource): PlanNodeSourceRefs {
  const nodeIds: PlanNodeId[] = [];
  const seenNodes = new Set<string>();
  if (source.planNodeId?.trim()) {
    seenNodes.add(source.planNodeId);
    nodeIds.push(source.planNodeId);
  }
  const materialIds: string[] = [];
  const seenMaterials = new Set<string>();
  if ('sourceRefs' in source && source.sourceRefs) {
    for (const nid of source.sourceRefs.nodeIds ?? []) {
      if (nid.trim() && !seenNodes.has(nid)) {
        seenNodes.add(nid);
        nodeIds.push(nid);
      }
    }
    for (const mid of source.sourceRefs.materialIds ?? []) {
      if (mid.trim() && !seenMaterials.has(mid)) {
        seenMaterials.add(mid);
        materialIds.push(mid);
      }
    }
  }
  return { nodeIds, materialIds };
}

/** Validate structural invariants of a pinned material node. */
export function isCanvasMaterialNodeValid(node: CanvasMaterialNode): boolean {
  if (!node.id.trim() || !node.title.trim()) return false;
  if (!Number.isFinite(node.x) || !Number.isFinite(node.y)) return false;
  if (!Number.isFinite(node.width) || node.width < 0) return false;
  if (!Number.isFinite(node.height) || node.height < 0) return false;
  if (!Number.isFinite(node.createdAtMs) || node.createdAtMs < 0) return false;
  if (node.source.kind !== node.snapshot.kind) return false;
  if ('sourceRefs' in node.source && node.source.sourceRefs !== undefined) {
    if (!isPlanNodeSourceRefsValid(node.source.sourceRefs, node.id)) return false;
  }
  const snap = node.snapshot;
  if (snap.kind === 'turn') {
    if (
      typeof snap.userPrompt !== 'string' ||
      typeof snap.assistantText !== 'string' ||
      !Number.isInteger(snap.partCount) ||
      snap.partCount < 0 ||
      typeof snap.truncated !== 'boolean' ||
      (snap.fullContent !== undefined && !isMaterialBlobRefValid(snap.fullContent)) ||
      (snap.editedBody !== undefined && !isCanvasTurnEditedBodyValid(snap.editedBody))
    )
      return false;
  }
  if (snap.kind === 'text')
    return (
      typeof snap.text === 'string' &&
      !!snap.text.trim() &&
      /^[a-f0-9]{16,128}$/i.test(node.source.snapshotHash)
    );
  if (snap.kind === 'files' || snap.kind === 'image') {
    if (
      !Array.isArray(snap.items) ||
      !snap.items.length ||
      (snap.kind === 'image' &&
        (snap.items.length > IMAGE_LIMITS.MAX_IMAGES_PER_TURN ||
          snap.items.some((item) => !IMAGE_LIMITS.ALLOWED_MIMES.some((m) => m === item?.blob?.mime)) ||
          snap.items.reduce((n, item) => n + item.blob.size, 0) > IMAGE_LIMITS.MAX_TOTAL_IMAGE_BYTES)) ||
      snap.items.some((item) => !item?.blob || !/^[a-f0-9]{64}$/i.test(item.blob.sha256))
    )
      return false;
  }
  if (!/^[a-f0-9]{16,128}$/i.test(node.source.snapshotHash)) return false;
  return true;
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
  gap = DEFAULT_NODE_GAP,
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

/**
 * Determine which container owns a freehand stroke start point:
 * expanded Work block > Global canvas.
 */
export function hitTestInkOwner(
  point: CanvasPoint,
  workRects: readonly {
    readonly id: string;
    readonly rect: CanvasRect;
    readonly collapsed: boolean;
  }[],
): InkOwnerMatch {
  for (let i = workRects.length - 1; i >= 0; i -= 1) {
    const w = workRects[i]!;
    if (w.collapsed) continue;
    const r = w.rect;
    if (point.x >= r.x && point.x <= r.x + r.width && point.y >= r.y && point.y <= r.y + r.height) {
      return { ownerType: 'work', ownerId: w.id };
    }
  }

  return { ownerType: 'global', ownerId: null };
}
