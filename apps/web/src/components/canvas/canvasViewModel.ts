import type { CanvasArea, PlanCanvasSidecarState, PlanNode, PlanNodeId } from '@nan-studio/protocol';
import type { PlanRenderEdge } from '../../views/planLayout.js';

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
 * and `selectedSidecarIds` (bbArea / bbSticky) without triggering redundant state updates.
 */
export function reconcileCanvasSelection(
  selectedNodes: readonly SelectableCanvasNodeSummary[],
  prevMultiSelectedIds: readonly PlanNodeId[],
  prevSelectedSidecarIds: readonly string[],
): ReconciledCanvasSelection {
  if (selectedNodes.length < 2) {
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
    if (sn.kindTag === 'bbArea' || sn.kindTag === 'bbSticky') {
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

export interface RemappedPlanEdge {
  readonly edge: PlanRenderEdge;
  readonly mappedSource: string;
  readonly mappedTarget: string;
  readonly isRerouted: boolean;
}

export function buildCollapsedAreaOwnerMap(
  visibleNodes: readonly Pick<PlanNode, 'id'>[],
  areas: readonly CanvasArea[],
  workOverrides: PlanCanvasSidecarState['workOverrides'],
): Map<string, string> {
  const collapsedAreaIds = new Set(areas.filter((a) => a.collapsed).map((a) => a.id));
  const ownerByNodeId = new Map<string, string>();
  for (const n of visibleNodes) {
    const areaId = workOverrides[n.id]?.areaId;
    if (areaId && collapsedAreaIds.has(areaId)) {
      ownerByNodeId.set(n.id, areaId);
    }
  }
  return ownerByNodeId;
}

export function remapEdgesForCollapsedAreas(
  renderEdges: readonly PlanRenderEdge[],
  collapsedOwnerByNodeId: ReadonlyMap<string, string>,
): readonly RemappedPlanEdge[] {
  const out: RemappedPlanEdge[] = [];
  const seen = new Set<string>();
  for (const re of renderEdges) {
    const mappedSource = collapsedOwnerByNodeId.get(re.from) ?? re.from;
    const mappedTarget = collapsedOwnerByNodeId.get(re.to) ?? re.to;
    if (mappedSource === mappedTarget) continue;
    const dedupeKey = `${mappedSource}->${mappedTarget}:${re.kind}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    out.push({
      edge: re,
      mappedSource,
      mappedTarget,
      isRerouted: mappedSource !== re.from || mappedTarget !== re.to,
    });
  }
  return out;
}

export const STICKY_LINE_HEIGHT_PX = 19;
export const STICKY_MAX_COLLAPSED_LINES = 6;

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
