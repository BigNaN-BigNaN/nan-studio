import {
  type ActiveTimingState,
  type CanvasRect,
  DEFAULT_NODE_GAP,
  type PlanNode,
  type PlanNodeId,
  type RunSummary,
  resolveNodesNonOverlap,
} from '@nan-studio/protocol';
import { formatCompactTokens, formatExactTokens } from '../../studio/usageFormatters.js';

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

export function partitionPlanNodesForDelete(nodes: readonly PlanNode[]): {
  readonly joinNodes: readonly PlanNode[];
  readonly branchNodes: readonly PlanNode[];
} {
  const joinNodes: PlanNode[] = [];
  const branchNodes: PlanNode[] = [];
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

export function isCanvasNodeDraggable(tool: 'select' | 'hand' | 'pen' | 'eraser'): boolean {
  return tool !== 'pen' && tool !== 'eraser';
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

/**
 * Default width and initial estimated height for each plan node kind,
 * aligned with the CSS card widths in styles.css.
 */
export function estimatePlanNodeDefaultSize(
  node: PlanNodeSizeInput,
  opts?: {
    readonly isCollapsed?: boolean;
  },
): CanvasSize {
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
      return { width: 328, height: node.workId || node.flowId || node.inlineFlow ? 148 : 114 };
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
    readonly isCollapsed?: boolean;
    readonly overrideWidth?: number | undefined;
    readonly overrideHeight?: number | undefined;
    readonly measuredWidth?: number | undefined;
    readonly measuredHeight?: number | undefined;
  },
): CanvasSize {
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
 *   existing nodes or material cards.
 */
export function reconcilePlanNodePositions(input: {
  readonly nodeIds: readonly string[];
  readonly elkPositions: Readonly<Record<string, CanvasPoint>>;
  readonly prevPositions: Readonly<Record<string, CanvasPoint>>;
  readonly manualPositions: Readonly<Record<string, CanvasPoint>>;
  readonly nodeSizes: Readonly<Record<string, CanvasSize>>;
  readonly materialRects: readonly CanvasRect[];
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

  const obstacles: CanvasRect[] = [...input.materialRects];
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

export interface NodeSecondLineMeta {
  readonly agentAlias: string;
  readonly modelTooltip: string;
  readonly tokenText: string;
  readonly tokenTooltip: string;
  readonly timing?: ActiveTimingState | undefined;
  readonly activeDurationMs?: number | undefined;
  readonly hasDurationData: boolean;
}

export interface BuildNodeSecondLineInput {
  readonly agentNames: readonly (string | undefined)[];
  readonly models: readonly (string | undefined)[];
  readonly runs: readonly Pick<RunSummary, 'model' | 'usage' | 'timing' | 'activeDurationMs'>[];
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

  const uniqueRunModels = dedupeStrings(input.runs.map((r) => r.model));
  const uniqueModels = uniqueRunModels.length > 0 ? uniqueRunModels : dedupeStrings(input.models);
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
      const isActivelyRunning = aggregated.activeSegmentStartedAtMs !== null;
      hasDurationData = isActivelyRunning || aggregated.accumulatedActiveMs > 0 || Boolean(input.isTerminal);
    }
  }

  return {
    agentAlias,
    modelTooltip,
    tokenText,
    tokenTooltip,
    ...(timing !== undefined ? { timing } : {}),
    ...(activeDurationMs !== undefined ? { activeDurationMs } : {}),
    hasDurationData,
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
