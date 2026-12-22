import {
  type CanvasRect,
  DEFAULT_NODE_GAP,
  type PlanNode,
  type PlanNodeId,
  type RunSummary,
  resolveNodesNonOverlap,
} from '@nan-studio/protocol';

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
 * and `selectedSidecarIds` (bbSticky) without triggering redundant state updates.
 */
export function reconcileCanvasSelection(
  selectedNodes: readonly SelectableCanvasNodeSummary[],
  prevMultiSelectedIds: readonly PlanNodeId[],
  prevSelectedSidecarIds: readonly string[],
): ReconciledCanvasSelection {
  if (selectedNodes.length < 2 && prevMultiSelectedIds.length + prevSelectedSidecarIds.length < 2) {
    return {
      changed: false,
      sidecarChanged: false,
      planChanged: false,
      nextSidecarIds: prevSelectedSidecarIds,
      addedPlanIds: [],
      removedPlanIds: [],
    };
  }

  const nextSidecarSet = new Set<string>();
  const nextPlanSet = new Set<PlanNodeId>();

  for (const sn of selectedNodes) {
    if (sn.kindTag === 'bbSticky') {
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

export const STICKY_LINE_HEIGHT_PX = 19;
export const STICKY_MAX_COLLAPSED_LINES = 6;
export const STICKY_BODY_MIN_HEIGHT_PX = 44;
export const STICKY_CLICK_DRAG_THRESHOLD_PX = 4;

export function isStickyBodyOverLimit(text: string, scrollHeightPx: number): boolean {
  const maxCollapsedH = STICKY_LINE_HEIGHT_PX * STICKY_MAX_COLLAPSED_LINES;
  const lineCount = text.split('\n').length;
  return lineCount > STICKY_MAX_COLLAPSED_LINES || scrollHeightPx > maxCollapsedH + 6;
}

export function shouldClampStickyBody(input: {
  readonly isEditingBody: boolean;
  readonly isLongContent: boolean;
  readonly expandedLong: boolean;
}): boolean {
  return !input.isEditingBody && input.isLongContent && !input.expandedLong;
}

export function shouldShowStickyExpandToggle(input: {
  readonly isEditingBody: boolean;
  readonly isLongContent: boolean;
}): boolean {
  return !input.isEditingBody && input.isLongContent;
}

export function computeStickyTextareaHeightPx(scrollHeightPx: number): number {
  return Math.max(STICKY_BODY_MIN_HEIGHT_PX, scrollHeightPx);
}

export function shouldEnterStickyBodyEdit(input: {
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly shiftKey?: boolean;
  readonly dragDistancePx: number;
}): boolean {
  if (input.ctrlKey || input.metaKey || input.shiftKey) return false;
  return input.dragDistancePx <= STICKY_CLICK_DRAG_THRESHOLD_PX;
}

export interface CanvasPoint {
  readonly x: number;
  readonly y: number;
}

export interface CanvasSize {
  readonly width: number;
  readonly height: number;
}

export function isCanvasNodeDraggable(tool: 'select' | 'hand' | 'pen'): boolean {
  return tool !== 'pen';
}

/**
 * Find a non-overlapping position for a newly created node or sticky note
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
  readonly flowId?: string | undefined;
}

/**
 * Default width and initial estimated height for each plan node kind,
 * aligned with the CSS card widths in styles.css.
 */
export function estimatePlanNodeDefaultSize(
  node: PlanNodeSizeInput,
  opts?: {
    readonly isExpanded?: boolean;
    readonly isCollapsed?: boolean;
    readonly subflowSize?: CanvasSize | null;
  },
): CanvasSize {
  if (node.kind === 'work' && opts?.isExpanded) {
    return opts.subflowSize ?? { width: 380, height: 220 };
  }
  if (node.kind === 'work' && opts?.isCollapsed) {
    return { width: 328, height: 46 };
  }
  switch (node.kind) {
    case 'root':
      return { width: 220, height: 112 };
    case 'planner':
      return { width: 200, height: 84 };
    case 'branch_fork':
    case 'branch_merge':
    case 'lock_acquire':
    case 'lock_release':
      return { width: 252, height: 90 };
    case 'join':
    case 'land':
      return { width: 280, height: 114 };
    case 'work':
      return { width: 328, height: node.workId || node.flowId ? 148 : 114 };
    case 'run':
      return { width: 300, height: 118 };
    case 'wait':
      return { width: 328, height: 114 };
  }
}

/**
 * Unified box size resolution for visible rects, obstacle avoidance, and overlay projection.
 */
export function resolvePlanNodeRectSize(
  node: PlanNodeSizeInput,
  opts?: {
    readonly isExpanded?: boolean;
    readonly isCollapsed?: boolean;
    readonly subflowSize?: CanvasSize | null;
    readonly overrideWidth?: number | undefined;
    readonly overrideHeight?: number | undefined;
    readonly measuredWidth?: number | undefined;
    readonly measuredHeight?: number | undefined;
  },
): CanvasSize {
  if (opts?.isExpanded && opts.subflowSize) {
    return opts.subflowSize;
  }
  const fallback = estimatePlanNodeDefaultSize(node, opts);
  const validMeasuredW =
    opts?.measuredWidth !== undefined && Number.isFinite(opts.measuredWidth) && opts.measuredWidth >= 120
      ? opts.measuredWidth
      : undefined;
  const validMeasuredH =
    opts?.measuredHeight !== undefined && Number.isFinite(opts.measuredHeight) && opts.measuredHeight >= 32
      ? opts.measuredHeight
      : undefined;
  if (opts?.isCollapsed) {
    return {
      width: validMeasuredW ?? fallback.width,
      height: validMeasuredH ?? fallback.height,
    };
  }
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

/**
 * Reconcile plan node positions after an ELK layout pass:
 * - Persisted `manualPositions` and existing `prevPositions` are preserved verbatim.
 * - Only newly added nodes (absent from both `manualPositions` and `prevPositions`)
 *   are placed at ELK's suggested coordinates and resolved to avoid overlapping
 *   existing nodes or sticky notes.
 */
export function reconcilePlanNodePositions(input: {
  readonly nodeIds: readonly string[];
  readonly elkPositions: Readonly<Record<string, CanvasPoint>>;
  readonly prevPositions: Readonly<Record<string, CanvasPoint>>;
  readonly manualPositions: Readonly<Record<string, CanvasPoint>>;
  readonly nodeSizes: Readonly<Record<string, CanvasSize>>;
  readonly stickyRects: readonly CanvasRect[];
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

  const obstacles: CanvasRect[] = [...input.stickyRects];
  for (const [id, pos] of Object.entries(fixedPositions)) {
    const size = input.nodeSizes[id] ?? { width: 328, height: 148 };
    obstacles.push({
      x: pos.x,
      y: pos.y,
      width: size.width,
      height: size.height,
    });
  }

  const out: Record<string, CanvasPoint> = { ...fixedPositions };
  for (const id of newIds) {
    const desiredPos = input.elkPositions[id] ?? { x: 36, y: 36 };
    const size = input.nodeSizes[id] ?? { width: 328, height: 148 };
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

export function canvasContent(node: PlanNode) {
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
        node.lockIds.join('、') +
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
      return `汇合 ${node.dependsOn.length} 路上游`;
    default:
      return undefined;
  }
}
