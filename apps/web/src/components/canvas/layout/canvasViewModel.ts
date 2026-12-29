import {
  type ActiveTimingState,
  type CanvasRect,
  computeJoinDependencyDetails,
  computeJoinProgress,
  DEFAULT_NODE_GAP,
  getJoinBlockReasonLabel,
  type JoinDependencyDetail,
  type JoinProgress,
  type LeaseSummary,
  type PlanNode,
  type PlanNodeId,
  type PlanState,
  type RunSummary,
  resolveNodesNonOverlap,
} from '@nan-studio/protocol';
import { formatCompactTokens, formatExactTokens } from '../../../studio/usageFormatters.js';
import { describeModel } from '../../engines/ModelSelect.js';
import type { CanvasNode } from '../display/canvasDisplayTypes.js';
import { resolveEffectiveMergeStatus } from '../editing/planFlowModel.js';

export interface SelectableCanvasNodeSummary {
  readonly id: string;
  readonly kindTag: string;
  readonly nodeKind?: string;
}

export interface ReconciledCanvasSelection {
  readonly changed: boolean;
  readonly sidecarChanged: boolean;
  readonly planChanged: boolean;
  readonly nextSidecarIds: readonly string[];
  readonly addedPlanIds: readonly PlanNodeId[];
  readonly removedPlanIds: readonly PlanNodeId[];
}

function areIdSetsEqual(a: readonly string[], b: readonly string[]): boolean {
  const setA = new Set(a);
  const setB = new Set(b);
  if (setA.size !== setB.size) return false;
  for (const id of setA) {
    if (!setB.has(id)) return false;
  }
  return true;
}

/**
 * Reconcile ReactFlow `onSelectionChange` output against current `multiSelectedIds` (PlanNode)
 * and `selectedSidecarIds` (bbMaterial + preserved background annotations) without triggering redundant state updates.
 */
export function reconcileCanvasSelection(
  selectedNodes: readonly SelectableCanvasNodeSummary[],
  prevMultiSelectedIds: readonly PlanNodeId[],
  prevSelectedSidecarIds: readonly string[],
  annotationIds?: ReadonlySet<string>,
): ReconciledCanvasSelection {
  const preservedAnnotationIds = annotationIds
    ? prevSelectedSidecarIds.filter((id) => annotationIds.has(id))
    : [];

  if (
    selectedNodes.length < 2 &&
    prevMultiSelectedIds.length + prevSelectedSidecarIds.length < 2 &&
    selectedNodes.length + preservedAnnotationIds.length < 2
  ) {
    return {
      changed: false,
      sidecarChanged: false,
      planChanged: false,
      nextSidecarIds: prevSelectedSidecarIds,
      addedPlanIds: [],
      removedPlanIds: [],
    };
  }

  const nextSidecarSet = new Set<string>(preservedAnnotationIds);
  const nextPlanSet = new Set<PlanNodeId>();

  for (const sn of selectedNodes) {
    if (sn.kindTag === 'bbMaterial') {
      nextSidecarSet.add(sn.id);
    } else if (sn.kindTag === 'planNode' && sn.nodeKind !== 'root') {
      nextPlanSet.add(sn.id as PlanNodeId);
    }
  }

  const nextSidecarIds = [...nextSidecarSet];
  const nextPlanIds = [...nextPlanSet];

  const sidecarChanged = !areIdSetsEqual(nextSidecarIds, prevSelectedSidecarIds);
  const planChanged = !areIdSetsEqual(nextPlanIds, prevMultiSelectedIds);

  if (!sidecarChanged && !planChanged) {
    return {
      changed: false,
      sidecarChanged: false,
      planChanged: false,
      nextSidecarIds: prevSelectedSidecarIds,
      addedPlanIds: [],
      removedPlanIds: [],
    };
  }

  const prevPlanSet = new Set<string>(prevMultiSelectedIds);
  const addedPlanIds = nextPlanIds.filter((id) => !prevPlanSet.has(id));
  const removedPlanIds = prevMultiSelectedIds.filter((id) => !nextPlanSet.has(id));

  return {
    changed: true,
    sidecarChanged,
    planChanged,
    nextSidecarIds: sidecarChanged ? nextSidecarIds : prevSelectedSidecarIds,
    addedPlanIds,
    removedPlanIds,
  };
}

export function formatMultiDeleteConfirmMessage(counts: {
  readonly nodeCount: number;
  readonly materialCount: number;
  readonly annotationCount: number;
}): string {
  const parts: string[] = [];
  if (counts.nodeCount > 0) parts.push(`${counts.nodeCount} 个节点`);
  if (counts.materialCount > 0) parts.push(`${counts.materialCount} 个素材`);
  if (counts.annotationCount > 0) parts.push(`${counts.annotationCount} 个注释区域`);
  const summary = parts.length > 0 ? parts.join('、') : '0 项';
  const suffix = counts.nodeCount > 0 ? '未选中的下游草稿节点可能被级联删除，节点删除/归档后不可撤销。' : '';
  return `确认删除选中的 ${summary}？${suffix}`;
}

export function rectsIntersect(a: CanvasRect, b: CanvasRect): boolean {
  if (a.width <= 0 || a.height <= 0 || b.width <= 0 || b.height <= 0) return false;
  return a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
}

export interface MarqueeForegroundNode {
  readonly id: string;
  readonly kindTag: string;
  readonly nodeKind?: string;
  readonly rect: CanvasRect;
}

/**
 * Compute foreground planNode + bbMaterial selection for a marquee rectangle (partial intersection).
 * When `additive` is true (Shift/Ctrl/Meta), toggles matched items against previous selection.
 */
export function selectForegroundInMarquee(
  marqueeRect: CanvasRect,
  nodes: readonly MarqueeForegroundNode[],
  prevPlanIds: readonly PlanNodeId[],
  prevMaterialIds: readonly string[],
  additive: boolean,
): { readonly nextPlanIds: readonly PlanNodeId[]; readonly nextMaterialIds: readonly string[] } {
  const matchedPlanIds: PlanNodeId[] = [];
  const matchedMaterialIds: string[] = [];
  for (const n of nodes) {
    if (!rectsIntersect(marqueeRect, n.rect)) continue;
    if (n.kindTag === 'bbMaterial') {
      matchedMaterialIds.push(n.id);
    } else if (n.kindTag === 'planNode' && n.nodeKind !== 'root') {
      matchedPlanIds.push(n.id as PlanNodeId);
    }
  }
  if (!additive) {
    return { nextPlanIds: matchedPlanIds, nextMaterialIds: matchedMaterialIds };
  }
  const nextPlan = new Set<PlanNodeId>(prevPlanIds);
  for (const id of matchedPlanIds) {
    if (nextPlan.has(id)) nextPlan.delete(id);
    else nextPlan.add(id);
  }
  const nextMaterials = new Set<string>(prevMaterialIds);
  for (const id of matchedMaterialIds) {
    if (nextMaterials.has(id)) nextMaterials.delete(id);
    else nextMaterials.add(id);
  }
  return { nextPlanIds: [...nextPlan], nextMaterialIds: [...nextMaterials] };
}

export function partitionPlanNodesForDelete(nodes: readonly CanvasNode[]): {
  readonly joinNodes: readonly CanvasNode[];
  readonly branchNodes: readonly CanvasNode[];
} {
  const joinNodes: CanvasNode[] = [];
  const branchNodes: CanvasNode[] = [];
  for (const node of nodes) {
    if (node.kind === 'root') continue;
    if (node.kind === 'join') {
      joinNodes.push(node);
    } else {
      branchNodes.push(node);
    }
  }
  return { joinNodes, branchNodes };
}

export interface PlanEdgeFlowState {
  readonly isFlowing: boolean;
  readonly isConflict: boolean;
  readonly isDraft: boolean;
  readonly animated: boolean;
}

/**
 * Determine edge visual flow state strictly from the target node status and merge status,
 * preventing running root nodes from animating outgoing edges to idle/completed/draft targets.
 */
export function computePlanEdgeFlowState(input: {
  readonly targetStatus?: string | undefined;
  readonly targetEffectiveMergeStatus?: string | undefined;
  readonly dashed?: boolean | undefined;
}): PlanEdgeFlowState {
  const isDraft = Boolean(input.dashed);
  const isResolving = input.targetEffectiveMergeStatus === 'resolving';
  const isConflict = input.targetEffectiveMergeStatus === 'conflict';
  const isFlowing = !isDraft && (input.targetStatus === 'running' || isResolving);
  return {
    isFlowing,
    isConflict,
    isDraft,
    animated: isFlowing,
  };
}

export type PlanEdgeLinePattern = 'flowing_dashed' | 'static_dashed' | 'solid' | 'source_ref';

const UNEXECUTED_EDGE_TARGET_STATUSES = new Set(['draft', 'pending', 'waiting']);
const TERMINAL_EDGE_TARGET_STATUSES = new Set(['completed', 'failed', 'cancelled', 'archived', 'superseded']);

/**
 * Resolve the visual line pattern for a main-topology plan edge strictly from
 * edge kind, target node lifecycle/draft/merge status, and edge draft flag.
 */
export function resolvePlanEdgeLinePattern(input: {
  readonly kind?: string | undefined;
  readonly targetStatus?: string | undefined;
  readonly targetDraft?: boolean | undefined;
  readonly targetEffectiveMergeStatus?: string | undefined;
  readonly dashed?: boolean | undefined;
}): PlanEdgeLinePattern {
  if (input.kind === 'source_ref') {
    return 'source_ref';
  }
  const flowState = computePlanEdgeFlowState({
    targetStatus: input.targetStatus,
    targetEffectiveMergeStatus: input.targetEffectiveMergeStatus,
    dashed: input.dashed,
  });
  if (flowState.isFlowing) {
    return 'flowing_dashed';
  }
  if (
    input.targetDraft === true ||
    (input.targetStatus !== undefined && UNEXECUTED_EDGE_TARGET_STATUSES.has(input.targetStatus))
  ) {
    return 'static_dashed';
  }
  if (input.targetStatus !== undefined && TERMINAL_EDGE_TARGET_STATUSES.has(input.targetStatus)) {
    return 'solid';
  }
  return input.dashed ? 'static_dashed' : 'solid';
}

export const MATERIAL_LINE_HEIGHT_PX = 18;
export const MATERIAL_MAX_COLLAPSED_LINES = 5;
export const MATERIAL_MARKDOWN_MAX_COLLAPSED_PX = 112;

export function isMaterialBodyOverLimit(text: string, scrollHeightPx: number): boolean {
  const maxCollapsedH = MATERIAL_LINE_HEIGHT_PX * MATERIAL_MAX_COLLAPSED_LINES;
  const lineCount = text.split('\n').length;
  return lineCount > MATERIAL_MAX_COLLAPSED_LINES || scrollHeightPx > maxCollapsedH + 6;
}

export function isMarkdownMaterialBodyOverLimit(scrollHeightPx: number): boolean {
  return scrollHeightPx > MATERIAL_MARKDOWN_MAX_COLLAPSED_PX + 6;
}

export interface CanvasPoint {
  readonly x: number;
  readonly y: number;
}

export interface CanvasSize {
  readonly width: number;
  readonly height: number;
}

export function isCanvasNodeDraggable(tool: 'select' | 'hand' | 'pen' | 'eraser' | 'rect-eraser'): boolean {
  return tool !== 'pen' && tool !== 'eraser' && tool !== 'rect-eraser';
}

/**
 * Find a non-overlapping position for a newly created node or material card
 * against all existing obstacles, without moving any existing items.
 */
export function findNonOverlapPositionForNewItem(input: {
  readonly id: string;
  readonly desired: CanvasRect;
  readonly existingObstacles: readonly CanvasRect[];
  readonly gap?: number;
}): CanvasPoint {
  if (input.existingObstacles.length === 0) {
    return { x: input.desired.x, y: input.desired.y };
  }
  const resolved = resolveNodesNonOverlap(
    { [input.id]: input.desired },
    undefined,
    input.gap ?? DEFAULT_NODE_GAP,
    input.existingObstacles,
  );
  const placed = resolved[input.id] ?? input.desired;
  return { x: placed.x, y: placed.y };
}

export interface PlanNodeSizeInput {
  readonly kind: PlanNode['kind'];
  readonly workId?: string | undefined;
  readonly inlineFlow?: unknown;
  readonly flowId?: string | undefined;
}

export const defaultCardSize = { width: 260, height: 68 } as const;

/**
 * Default width and initial estimated height for each plan node kind,
 * aligned with the CSS card widths in styles.css.
 */
export function estimatePlanNodeDefaultSize(node: PlanNodeSizeInput): CanvasSize {
  return node.kind === 'root' || node.kind === 'land' || node.kind === 'wait'
    ? { width: defaultCardSize.width, height: 44 }
    : defaultCardSize;
}

export function canvasDensity(zoom: number, simplify = false) {
  if (simplify && zoom < 0.6) return 'compact';
  return zoom > 1 ? 'detail' : 'normal';
}

/**
 * Unified box size resolution for visible rects, obstacle avoidance, and overlay projection.
 */
export function resolvePlanNodeRectSize(
  node: PlanNodeSizeInput,
  opts?: {
    readonly overrideWidth?: number | undefined;
    readonly overrideHeight?: number | undefined;
    readonly measuredWidth?: number | undefined;
    readonly measuredHeight?: number | undefined;
  },
): CanvasSize {
  const fallback = estimatePlanNodeDefaultSize(node);
  const validMeasuredW =
    opts?.measuredWidth !== undefined && Number.isFinite(opts.measuredWidth) && opts.measuredWidth >= 120
      ? opts.measuredWidth
      : undefined;
  const validMeasuredH =
    opts?.measuredHeight !== undefined && Number.isFinite(opts.measuredHeight) && opts.measuredHeight >= 32
      ? opts.measuredHeight
      : undefined;
  return {
    width: opts?.overrideWidth ?? validMeasuredW ?? fallback.width,
    height: opts?.overrideHeight ?? validMeasuredH ?? fallback.height,
  };
}

/**
 * Validate whether a ReactFlow DOM measurement is sane to feed back into ELK layout.
 * Accepts expanded heights > defaultHeight + 80 (e.g. expanded stage history or wrapped labels).
 */
export function isValidMeasuredNodeBox(width?: number, height?: number): boolean {
  return (
    typeof width === 'number' &&
    typeof height === 'number' &&
    Number.isFinite(width) &&
    Number.isFinite(height) &&
    width >= 120 &&
    height >= 32
  );
}

/**
 * Terminal `land` nodes only render a right output handle when they actually have outgoing edges.
 */
export function shouldRenderPlanOutHandle(kind: PlanNode['kind'], hasOutgoingEdges: boolean): boolean {
  return kind !== 'land' || hasOutgoingEdges;
}

export interface PlanLayoutEdge {
  readonly from: string;
  readonly to: string;
}

const DEFAULT_LAYER_GAP = 56;

function buildAdjacency(
  nodeIds: readonly string[],
  edges: readonly PlanLayoutEdge[],
  fixedSet: ReadonlySet<string>,
  newSet: ReadonlySet<string>,
) {
  const newIncoming = new Map<string, string[]>();
  const newOutgoing = new Map<string, string[]>();
  const fixedIncoming = new Map<string, string[]>();
  for (const id of nodeIds) {
    if (newSet.has(id)) {
      newIncoming.set(id, []);
      newOutgoing.set(id, []);
      fixedIncoming.set(id, []);
    }
  }
  for (const edge of edges) {
    if (edge.from === edge.to) continue;
    if (!newSet.has(edge.to)) continue;
    if (newSet.has(edge.from)) {
      newOutgoing.get(edge.from)!.push(edge.to);
      newIncoming.get(edge.to)!.push(edge.from);
    } else if (fixedSet.has(edge.from)) {
      fixedIncoming.get(edge.to)!.push(edge.from);
    }
  }
  return { newIncoming, newOutgoing, fixedIncoming };
}

function collectNewComponents(
  newIds: readonly string[],
  newIncoming: ReadonlyMap<string, readonly string[]>,
  newOutgoing: ReadonlyMap<string, readonly string[]>,
): string[][] {
  const visited = new Set<string>();
  const components: string[][] = [];
  const orderMap = new Map(newIds.map((id, idx) => [id, idx]));

  for (const startId of newIds) {
    if (visited.has(startId)) continue;
    const comp: string[] = [];
    const queue = [startId];
    visited.add(startId);
    while (queue.length > 0) {
      const cur = queue.shift()!;
      comp.push(cur);
      for (const next of newOutgoing.get(cur) ?? []) {
        if (!visited.has(next)) {
          visited.add(next);
          queue.push(next);
        }
      }
      for (const prev of newIncoming.get(cur) ?? []) {
        if (!visited.has(prev)) {
          visited.add(prev);
          queue.push(prev);
        }
      }
    }
    comp.sort((a, b) => (orderMap.get(a) ?? 0) - (orderMap.get(b) ?? 0));
    components.push(comp);
  }
  return components;
}

function assignComponentColumns(
  compIds: readonly string[],
  newIncoming: ReadonlyMap<string, readonly string[]>,
  newOutgoing: ReadonlyMap<string, readonly string[]>,
): Map<string, number> {
  const compSet = new Set(compIds);
  const inDeg = new Map<string, number>();
  const col = new Map<string, number>();
  const queue: string[] = [];

  for (const id of compIds) {
    const preds = (newIncoming.get(id) ?? []).filter((p) => compSet.has(p));
    inDeg.set(id, preds.length);
    if (preds.length === 0) {
      col.set(id, 0);
      queue.push(id);
    }
  }

  while (queue.length > 0) {
    const u = queue.shift()!;
    const uCol = col.get(u) ?? 0;
    for (const v of newOutgoing.get(u) ?? []) {
      if (!compSet.has(v)) continue;
      col.set(v, Math.max(col.get(v) ?? 0, uCol + 1));
      const rem = (inDeg.get(v) ?? 1) - 1;
      inDeg.set(v, rem);
      if (rem === 0) queue.push(v);
    }
  }

  let maxCol = 0;
  for (const c of col.values()) {
    if (c > maxCol) maxCol = c;
  }
  for (const id of compIds) {
    if (!col.has(id)) {
      maxCol += 1;
      col.set(id, maxCol);
    }
  }
  return col;
}

/**
 * Reconcile plan node positions after an ELK layout pass:
 * - Persisted `manualPositions` and existing `prevPositions` are preserved verbatim.
 * - Newly added nodes connected to existing nodes expand incrementally to the right of
 *   their actual anchor position (serial right-aligned, parallel same-column vertically
 *   centered, join right-centered) while avoiding existing obstacles.
 * - Detached new nodes fall back to ELK's suggested coordinates with obstacle avoidance.
 */
export function reconcilePlanNodePositions(input: {
  readonly nodeIds: readonly string[];
  readonly elkPositions: Readonly<Record<string, CanvasPoint>>;
  readonly prevPositions: Readonly<Record<string, CanvasPoint>>;
  readonly manualPositions: Readonly<Record<string, CanvasPoint>>;
  readonly nodeSizes: Readonly<Record<string, CanvasSize>>;
  readonly materialRects: readonly CanvasRect[];
  readonly edges?: readonly PlanLayoutEdge[];
  readonly forceReset?: boolean;
  readonly gap?: number;
}): Record<string, CanvasPoint> {
  if (input.forceReset) {
    const resetOut: Record<string, CanvasPoint> = {};
    for (const id of input.nodeIds) {
      resetOut[id] = input.elkPositions[id] ?? { x: 36, y: 36 };
    }
    return resetOut;
  }

  const fixedPositions: Record<string, CanvasPoint> = {};
  const newIds: string[] = [];

  for (const id of input.nodeIds) {
    const fixed = input.manualPositions[id] ?? input.prevPositions[id];
    if (fixed) {
      fixedPositions[id] = fixed;
    } else {
      newIds.push(id);
    }
  }

  if (Object.keys(fixedPositions).length === 0) {
    const initialOut: Record<string, CanvasPoint> = {};
    for (const id of input.nodeIds) {
      initialOut[id] = input.elkPositions[id] ?? { x: 36, y: 36 };
    }
    return initialOut;
  }

  const getSize = (id: string): CanvasSize => input.nodeSizes[id] ?? defaultCardSize;
  const rowGap = input.gap ?? 24;

  const obstacles: CanvasRect[] = [...input.materialRects];
  for (const [id, pos] of Object.entries(fixedPositions)) {
    const size = getSize(id);
    obstacles.push({
      x: pos.x,
      y: pos.y,
      width: size.width,
      height: size.height,
    });
  }

  const out: Record<string, CanvasPoint> = { ...fixedPositions };
  if (newIds.length === 0) {
    return out;
  }

  if (!input.edges || input.edges.length === 0) {
    for (const id of newIds) {
      const desiredPos = input.elkPositions[id] ?? { x: 36, y: 36 };
      const size = getSize(id);
      const placed = findNonOverlapPositionForNewItem({
        id,
        desired: {
          x: desiredPos.x,
          y: desiredPos.y,
          width: size.width,
          height: size.height,
        },
        existingObstacles: obstacles,
        ...(input.gap !== undefined ? { gap: input.gap } : {}),
      });
      out[id] = placed;
      obstacles.push({
        x: placed.x,
        y: placed.y,
        width: size.width,
        height: size.height,
      });
    }
    return out;
  }

  const fixedSet = new Set(Object.keys(fixedPositions));
  const newSet = new Set(newIds);
  const orderMap = new Map(newIds.map((id, idx) => [id, idx]));
  const { newIncoming, newOutgoing, fixedIncoming } = buildAdjacency(
    input.nodeIds,
    input.edges,
    fixedSet,
    newSet,
  );
  const components = collectNewComponents(newIds, newIncoming, newOutgoing);

  for (const compIds of components) {
    const fixedAnchors: string[] = [];
    const seenAnchor = new Set<string>();
    for (const id of compIds) {
      for (const f of fixedIncoming.get(id) ?? []) {
        if (!seenAnchor.has(f)) {
          seenAnchor.add(f);
          fixedAnchors.push(f);
        }
      }
    }

    if (fixedAnchors.length === 0) {
      for (const id of compIds) {
        const desiredPos = input.elkPositions[id] ?? { x: 36, y: 36 };
        const size = getSize(id);
        const placed = findNonOverlapPositionForNewItem({
          id,
          desired: {
            x: desiredPos.x,
            y: desiredPos.y,
            width: size.width,
            height: size.height,
          },
          existingObstacles: obstacles,
          gap: rowGap,
        });
        out[id] = placed;
        obstacles.push({
          x: placed.x,
          y: placed.y,
          width: size.width,
          height: size.height,
        });
      }
      continue;
    }

    const colMap = assignComponentColumns(compIds, newIncoming, newOutgoing);
    const byCol = new Map<number, string[]>();
    let maxCol = 0;
    for (const id of compIds) {
      const c = colMap.get(id) ?? 0;
      if (c > maxCol) maxCol = c;
      const list = byCol.get(c) ?? [];
      list.push(id);
      byCol.set(c, list);
    }

    let startX = -Infinity;
    let anchorCenterYSum = 0;
    for (const f of fixedAnchors) {
      const fPos = fixedPositions[f]!;
      const fSize = getSize(f);
      startX = Math.max(startX, fPos.x + fSize.width + DEFAULT_LAYER_GAP);
      anchorCenterYSum += fPos.y + fSize.height / 2;
    }
    const anchorCenterY = anchorCenterYSum / fixedAnchors.length;

    const colX: number[] = [];
    let curX = Math.round(startX);
    for (let c = 0; c <= maxCol; c++) {
      colX[c] = curX;
      let colW = 180;
      for (const id of byCol.get(c) ?? []) {
        colW = Math.max(colW, getSize(id).width);
      }
      curX += colW + DEFAULT_LAYER_GAP;
    }

    for (let c = 0; c <= maxCol; c++) {
      const colNodes = byCol.get(c) ?? [];
      if (colNodes.length === 0) continue;

      // Group nodes in this column by their exact predecessor set so parallel siblings
      // from the same parent(s) are stacked and centered together around their target Y.
      const groups = new Map<string, { targetCenterY: number; ids: string[] }>();
      for (const id of colNodes) {
        const preds = [...(newIncoming.get(id) ?? []), ...(fixedIncoming.get(id) ?? [])].filter(
          (p) => out[p] !== undefined,
        );
        const predKey = preds.length === 0 ? '__anchor__' : [...preds].sort().join('|');
        let targetCenterY = anchorCenterY;
        if (preds.length === 1) {
          const p = preds[0]!;
          targetCenterY = out[p]!.y + getSize(p).height / 2;
        } else if (preds.length >= 2) {
          let minTop = Infinity;
          let maxBottom = -Infinity;
          for (const p of preds) {
            const pPos = out[p]!;
            const pSize = getSize(p);
            minTop = Math.min(minTop, pPos.y);
            maxBottom = Math.max(maxBottom, pPos.y + pSize.height);
          }
          targetCenterY = (minTop + maxBottom) / 2;
        }
        const existingGroup = groups.get(predKey);
        if (existingGroup) {
          existingGroup.ids.push(id);
        } else {
          groups.set(predKey, { targetCenterY, ids: [id] });
        }
      }

      const idealY = new Map<string, number>();
      for (const group of groups.values()) {
        const totalH =
          group.ids.reduce((sum, id) => sum + getSize(id).height, 0) +
          Math.max(0, group.ids.length - 1) * rowGap;
        let curY = group.targetCenterY - totalH / 2;
        for (const id of group.ids) {
          idealY.set(id, curY);
          curY += getSize(id).height + rowGap;
        }
      }

      const sortedColNodes = [...colNodes].sort((a, b) => {
        const dy = (idealY.get(a) ?? 0) - (idealY.get(b) ?? 0);
        if (Math.abs(dy) > 0.5) return dy;
        return (orderMap.get(a) ?? 0) - (orderMap.get(b) ?? 0);
      });

      let minAllowedY = -Infinity;
      for (const id of sortedColNodes) {
        const desiredY = Math.round(Math.max(idealY.get(id) ?? 0, minAllowedY));
        const size = getSize(id);
        const placed = findNonOverlapPositionForNewItem({
          id,
          desired: {
            x: colX[c]!,
            y: desiredY,
            width: size.width,
            height: size.height,
          },
          existingObstacles: obstacles,
          gap: rowGap,
        });
        out[id] = placed;
        obstacles.push({
          x: placed.x,
          y: placed.y,
          width: size.width,
          height: size.height,
        });
        minAllowedY = Math.max(minAllowedY, placed.y + size.height + rowGap);
      }
    }
  }

  return out;
}

type PreviewRequest = import('@nan-studio/protocol').ModelPreviewRequest;
export function plannedModelRequest(
  agentRef: string,
  engine: PreviewRequest['engine'],
  opts: { workspaceId?: PreviewRequest['workspaceId']; override?: PreviewRequest['nodeOverride'] },
) {
  const request: PreviewRequest = {
    agentRef,
    engine,
    ...(opts.workspaceId ? { workspaceId: opts.workspaceId } : {}),
    ...(opts.override ? { nodeOverride: opts.override } : {}),
  };
  return { key: JSON.stringify(request), request };
}

export function expectedModelLabel(
  previews: ReadonlyMap<string, string>,
  key: string,
  snapshot?: import('@nan-studio/protocol').ResolvedModelConfig,
) {
  return (
    previews.get(key) ?? (snapshot ? projectionLabel({ kind: 'expected', config: snapshot }) : '预计使用 · —')
  );
}

export function projectionLabel(
  projection?: import('@nan-studio/protocol').ModelProjection,
  legacy?: string,
) {
  if (!projection || projection.kind === 'unknown') {
    const id = projection?.legacyModel ?? legacy;
    return id ? `已记录 · ${id}` : '—';
  }
  return `${projection.kind === 'expected' ? '预计使用' : '已记录'} · ${describeModel(projection.config)}`;
}

export interface NodeSecondLineMeta {
  readonly agentAlias: string;
  readonly modelTooltip: string;
  readonly modelLabel?: string;
  readonly tokenText: string;
  readonly tokenTooltip: string;
  readonly timing?: ActiveTimingState | undefined;
  readonly activeDurationMs?: number | undefined;
  readonly concurrentStarts?: readonly number[];
  readonly hasDurationData: boolean;
}

export interface BuildNodeSecondLineInput {
  readonly agentNames: readonly (string | undefined)[];
  readonly models: readonly (string | undefined)[];
  readonly runs: readonly Pick<
    RunSummary,
    'resolvedModelConfig' | 'model' | 'usage' | 'timing' | 'activeDurationMs'
  >[];
  readonly timing?: ActiveTimingState | undefined;
  readonly activeDurationMs?: number | undefined;
  readonly isTerminal?: boolean;
}

function dedupeStrings(values: readonly (string | undefined)[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const v of values) {
    const trimmed = v?.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

function aggregateRunsTiming(
  runs: readonly Pick<RunSummary, 'timing' | 'activeDurationMs'>[],
): ActiveTimingState | undefined {
  if (runs.length === 0) return undefined;
  if (runs.length === 1) {
    const only = runs[0];
    if (only?.timing) return only.timing;
    if (typeof only?.activeDurationMs === 'number' && Number.isFinite(only.activeDurationMs)) {
      return {
        accumulatedActiveMs: Math.max(0, only.activeDurationMs),
        activeSegmentStartedAtMs: null,
      };
    }
    return undefined;
  }
  let accumulatedActiveMs = 0;
  let activeSegmentStartedAtMs: number | null = null;
  let hasAnyTiming = false;
  for (const r of runs) {
    if (r.timing) {
      hasAnyTiming = true;
      accumulatedActiveMs += r.timing.accumulatedActiveMs;
      if (r.timing.activeSegmentStartedAtMs !== null) {
        activeSegmentStartedAtMs = r.timing.activeSegmentStartedAtMs;
      }
    } else if (typeof r.activeDurationMs === 'number' && Number.isFinite(r.activeDurationMs)) {
      hasAnyTiming = true;
      accumulatedActiveMs += Math.max(0, r.activeDurationMs);
    }
  }
  return hasAnyTiming ? { accumulatedActiveMs, activeSegmentStartedAtMs } : undefined;
}

export function buildNodeSecondLineMeta(input: BuildNodeSecondLineInput): NodeSecondLineMeta {
  const uniqueNames = dedupeStrings(input.agentNames);
  const agentAlias = uniqueNames.length > 0 ? uniqueNames.join(' / ') : '—';

  const uniqueModels = input.models.some((m) => m?.startsWith('预计使用') || m?.startsWith('已记录'))
    ? dedupeStrings(input.models)
    : input.runs.length
      ? dedupeStrings(
          input.runs.map((r) =>
            r.resolvedModelConfig
              ? `已记录 · ${describeModel(r.resolvedModelConfig)}`
              : r.model
                ? `已记录 · ${r.model}`
                : undefined,
          ),
        )
      : dedupeStrings(input.models);
  const modelTooltip = uniqueModels.length > 0 ? `模型：${uniqueModels.join(' / ')}` : '模型：—';

  const runsWithUsage = input.runs.filter((r) => r.usage && r.usage.turnCount > 0);
  let tokenText = '—';
  let tokenTooltip = '尚无 Token 用量记录';
  if (runsWithUsage.length > 0) {
    let totalTokens = 0;
    let inputTokens = 0;
    let outputTokens = 0;
    let reported = false;
    let partial = input.runs.length > runsWithUsage.length;
    for (const { usage } of runsWithUsage) {
      if (!usage) continue;
      if (usage.status !== 'complete') partial = true;
      if (usage.status === 'unreported') continue;
      reported = true;
      totalTokens += usage.totalTokens;
      inputTokens += usage.inputTokens;
      outputTokens += usage.outputTokens;
    }
    if (!reported) {
      tokenText = 'Token 未上报';
      tokenTooltip = 'Token 未上报';
    } else {
      tokenText = `${formatCompactTokens(totalTokens)} Token${partial ? '*' : ''}`;
      tokenTooltip = `总计 ${formatExactTokens(totalTokens)} Token（输入 ${formatExactTokens(inputTokens)} / 输出 ${formatExactTokens(outputTokens)}）${partial ? '（部分上报）' : ''}`;
    }
  }

  let timing: ActiveTimingState | undefined = input.timing;
  let concurrentStarts: number[] = [];
  const activeDurationMs: number | undefined = input.activeDurationMs;
  let hasDurationData = false;

  if (timing) {
    const isActivelyRunning = timing.activeSegmentStartedAtMs !== null;
    hasDurationData =
      isActivelyRunning ||
      timing.accumulatedActiveMs > 0 ||
      (Boolean(input.isTerminal) && input.runs.length > 0);
  } else if (
    typeof activeDurationMs === 'number' &&
    Number.isFinite(activeDurationMs) &&
    activeDurationMs > 0
  ) {
    hasDurationData = true;
  } else {
    const aggregated = aggregateRunsTiming(input.runs);
    if (aggregated) {
      timing = aggregated;
      // The aggregate already includes the last running segment.
      concurrentStarts = input.runs
        .flatMap((r) =>
          r.timing && r.timing.activeSegmentStartedAtMs !== null ? [r.timing.activeSegmentStartedAtMs] : [],
        )
        .slice(0, -1);
      const isActivelyRunning = aggregated.activeSegmentStartedAtMs !== null;
      hasDurationData = isActivelyRunning || aggregated.accumulatedActiveMs > 0 || Boolean(input.isTerminal);
    }
  }

  return {
    agentAlias,
    modelTooltip,
    ...(uniqueModels.length ? { modelLabel: uniqueModels.join(' / ') } : {}),
    tokenText,
    tokenTooltip,
    ...(timing !== undefined ? { timing } : {}),
    ...(activeDurationMs !== undefined ? { activeDurationMs } : {}),
    hasDurationData,
    ...(concurrentStarts.length && { concurrentStarts }),
  };
}

export function canvasUsage(runs: readonly Pick<RunSummary, 'model' | 'usage'>[]) {
  const models = [...new Set(runs.map((r) => r.model).filter(Boolean))];
  let total = 0;
  let reported = false;
  let partial = false;
  for (const { usage } of runs) {
    if (usage?.status !== 'complete') partial = true;
    if (!usage || usage.status === 'unreported') continue;
    reported = true;
    total += usage.totalTokens;
  }
  return (
    (models.join(' / ') || '模型未知') +
    ' · ' +
    (reported ? `${total.toLocaleString('zh-CN')} Token${partial ? '（部分）' : ''}` : 'Token 未上报')
  );
}

export interface JoinCardPresentation {
  readonly progress: JoinProgress;
  readonly details: readonly JoinDependencyDetail[];
  readonly badgeLabel?: string;
  readonly badgeTone: 'red' | 'wait' | 'green' | 'neutral';
  readonly progressText: string;
  readonly blockSummary?: string;
  readonly blockSummaryTitle?: string;
}

export function buildJoinCardPresentation(
  nodes: readonly PlanNode[],
  joinNode: Extract<PlanNode, { readonly kind: 'join' }>,
  branchByWorkId?: Readonly<Record<string, LeaseSummary>>,
): JoinCardPresentation {
  const normalizedNodes = branchByWorkId
    ? nodes.map((n) => {
        if (n.kind !== 'work' || !n.workId) return n;
        const effectiveMerge = resolveEffectiveMergeStatus(n, branchByWorkId[n.workId]);
        if (effectiveMerge === n.mergeStatus) return n;
        return { ...n, ...(effectiveMerge !== undefined ? { mergeStatus: effectiveMerge } : {}) };
      })
    : nodes;
  const syntheticPlan = { nodes: normalizedNodes } as PlanState;
  const progress = computeJoinProgress(syntheticPlan, joinNode);
  const details = computeJoinDependencyDetails(syntheticPlan, joinNode);

  return presentJoin(progress, details);
}

export function projectedJoin({
  progress,
  firstBlocker,
}: import('@nan-studio/protocol').CanvasJoinSummary): JoinCardPresentation {
  const presentation = presentJoin(progress, firstBlocker ? [firstBlocker] : []);
  return progress.kind === 'invalid' ? { ...presentation, progressText: '依赖异常' } : presentation;
}

export function presentJoin(
  progress: JoinProgress,
  details: readonly JoinDependencyDetail[],
): JoinCardPresentation {
  if (progress.kind === 'empty') {
    return {
      progress,
      details,
      badgeLabel: '暂无上游依赖',
      badgeTone: 'neutral',
      progressText: '暂无上游依赖',
    };
  }
  if (progress.kind === 'invalid') {
    const firstInvalid = details.find((d) => d.invalidReason !== undefined);
    const reasonText = firstInvalid
      ? `${firstInvalid.title} · ${firstInvalid.invalidReason}`
      : progress.message;
    return {
      progress,
      details,
      badgeLabel: '依赖异常',
      badgeTone: 'red',
      progressText: `已完成 ${details.filter((d) => d.ready).length}/${details.length}`,
      blockSummary: `阻塞：${reasonText}`,
      blockSummaryTitle: `阻塞：${reasonText}`,
    };
  }
  if (progress.kind === 'blocked') {
    const badgeLabel = getJoinBlockReasonLabel(progress.reason);
    const badgeTone: JoinCardPresentation['badgeTone'] =
      progress.reason === 'conflict' || progress.reason === 'failed'
        ? 'red'
        : progress.reason === 'cancelled'
          ? 'neutral'
          : 'wait';
    const topBlocked =
      details.find((d) => d.blockReason === progress.reason) ?? details.find((d) => !d.ready);
    const blockSummary = topBlocked ? `阻塞：${topBlocked.title}（${topBlocked.statusLabel}）` : undefined;
    return {
      progress,
      details,
      badgeLabel,
      badgeTone,
      progressText: `已完成 ${progress.completed}/${progress.total}`,
      ...(blockSummary ? { blockSummary, blockSummaryTitle: blockSummary } : {}),
    };
  }
  return {
    progress,
    details,
    ...(progress.kind === 'completed' ? { badgeLabel: '已完成' } : {}),
    badgeTone: 'green',
    progressText: `已完成 ${progress.completed}/${progress.total}`,
  };
}

export function plannerPrompt(goal: string) {
  return goal.startsWith('### 引用') ? goal.split('\n\n---\n').slice(1).join('\n\n---\n').trim() : goal;
}

export function canvasContent(node: CanvasNode) {
  switch (node.kind) {
    case 'run':
      return node.runId ? node.deliverySummary?.trim() : undefined;
    case 'work':
      return node.deliverySummary?.trim();
    case 'branch_fork':
      return `拉出分支 ${node.baseBranch ?? '工作区基线'} → ${node.branchName ?? '自动命名'}`;
    case 'branch_merge':
      return `合回分支 → ${node.targetBranch ?? '上游父分支'}`;
    case 'lock_acquire':
      return (
        '申请资源锁 ' +
        (node.lockIds?.join('、') ?? '') +
        (node.status === 'waiting' && node.holderSummary ? ` · 持有者 ${node.holderSummary}` : '')
      );
    case 'lock_release':
      return `释放资源锁 ${node.lockIds?.join('、') || '上游全部已持锁'}`;
    case 'land':
      return (
        '合入 ' +
        (node.targetBranch ?? 'main') +
        ' · ' +
        (node.landingStyle === 'squash'
          ? '压平合入'
          : node.landingStyle === 'ff_only'
            ? '快进合入'
            : '保留提交合并')
      );
    case 'join':
      return node.dependsOn ? `汇合 ${node.dependsOn.length} 路上游` : undefined;
    default:
      return undefined;
  }
}

// Recheck at animation-frame time because layout can finish after a user gesture.
export function shouldFitCanvas(input: {
  explicit: boolean;
  hasViewport: boolean;
  hasMoved: boolean;
}): boolean {
  return input.explicit || (!input.hasViewport && !input.hasMoved);
}
