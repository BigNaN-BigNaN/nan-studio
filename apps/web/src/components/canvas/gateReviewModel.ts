import type {
  AttemptRecord,
  BlackboardWrite,
  BlobRef,
  FlowNode,
  GateContext,
  NodeId,
  NodeState,
  RunId,
  WorkState,
} from '@nan-studio/protocol';

export interface UpstreamDeliverable {
  readonly nodeId: NodeId;
  readonly nodeName: string;
  readonly status: NodeState['status'];
  readonly attempt: number;
  readonly summary?: string;
  readonly runId: RunId | null;
  readonly artifacts: readonly BlobRef[];
}

export interface GateReviewModel {
  readonly gateNode: FlowNode;
  readonly gateState: NodeState | undefined;
  readonly gateContext: GateContext | null;
  readonly primarySummary: string | null;
  readonly primarySourceNode: UpstreamDeliverable | null;
  readonly upstreamDeliverables: readonly UpstreamDeliverable[];
  readonly blackboardWrites: readonly BlackboardWrite[];
  readonly priorDecisions: readonly AttemptRecord[];
  readonly rejectTargets: readonly FlowNode[];
  readonly defaultRejectTargetId: string;
}

export function extractNodeRunId(nodeState: NodeState | undefined): RunId | null {
  if (!nodeState) return null;
  if (nodeState.status === 'running' || nodeState.status === 'failed') {
    if (nodeState.runId) return nodeState.runId;
  }
  for (let i = nodeState.history.length - 1; i >= 0; i--) {
    const rid = nodeState.history[i]?.runId;
    if (rid) return rid;
  }
  return null;
}

function extractNodeSummary(nodeState: NodeState | undefined): string | undefined {
  if (!nodeState) return undefined;
  if (nodeState.status === 'completed' && nodeState.output?.summary?.trim()) {
    return nodeState.output.summary;
  }
  for (let i = nodeState.history.length - 1; i >= 0; i--) {
    const summary = nodeState.history[i]?.output?.summary;
    if (summary?.trim()) return summary;
  }
  return undefined;
}

function extractNodeArtifacts(nodeState: NodeState | undefined): readonly BlobRef[] {
  if (!nodeState) return [];
  if (nodeState.status === 'completed' && nodeState.output?.artifacts?.length) {
    return nodeState.output.artifacts;
  }
  for (let i = nodeState.history.length - 1; i >= 0; i--) {
    const artifacts = nodeState.history[i]?.output?.artifacts;
    if (artifacts?.length) return artifacts;
  }
  return [];
}

/**
 * Resolve all reviewable content for a gate node:
 * - gateContext.summary (when awaiting)
 * - upstream task nodes' outputs, artifacts, and runIds (for full transcript inspection)
 * - non-voided blackboard writes
 * - prior approval/rejection attempts
 * - reject targets and default target
 */
export function buildGateReviewModel(work: WorkState, gateNode: FlowNode): GateReviewModel {
  const gateState = work.nodes[gateNode.id];
  const gateContext = gateState?.status === 'awaiting' ? gateState.context : null;

  // 1. Find upstream task nodes via incoming forward edges
  const incomingNodeIds = work.plan.edges.filter((e) => e.to === gateNode.id && !e.back).map((e) => e.from);

  const upstreamTaskNodes: FlowNode[] = [];
  const seenIds = new Set<string>();
  for (const id of incomingNodeIds) {
    const n = work.plan.nodes.find((candidate) => candidate.id === id);
    if (n?.kind === 'task' && !seenIds.has(n.id)) {
      seenIds.add(n.id);
      upstreamTaskNodes.push(n);
    }
  }

  // Fallback: nearest preceding task node(s) in plan order if no direct task edges
  if (upstreamTaskNodes.length === 0) {
    const gateIdx = work.plan.nodes.findIndex((n) => n.id === gateNode.id);
    const limit = gateIdx >= 0 ? gateIdx : work.plan.nodes.length;
    for (let i = limit - 1; i >= 0; i--) {
      const candidate = work.plan.nodes[i];
      if (candidate?.kind === 'task') {
        upstreamTaskNodes.push(candidate);
        break;
      }
    }
  }

  const upstreamDeliverables: UpstreamDeliverable[] = upstreamTaskNodes.map((n) => {
    const ns = work.nodes[n.id];
    const summary = extractNodeSummary(ns);
    return {
      nodeId: n.id,
      nodeName: n.name,
      status: ns?.status ?? 'pending',
      attempt: ns?.attempt ?? 0,
      ...(summary !== undefined ? { summary } : {}),
      runId: extractNodeRunId(ns),
      artifacts: extractNodeArtifacts(ns),
    };
  });

  const primarySourceNode =
    upstreamDeliverables.find((d) => Boolean(d.summary)) ??
    upstreamDeliverables.find((d) => Boolean(d.runId)) ??
    upstreamDeliverables[0] ??
    null;

  const contextSummary = gateContext?.summary?.trim() ? gateContext.summary : null;
  const primarySummary = contextSummary ?? primarySourceNode?.summary ?? null;

  // 2. Non-voided blackboard writes
  const blackboardWrites = work.blackboard.writes.filter((w) => !w.voided);

  // 3. Prior decisions on this gate
  const priorDecisions = gateState?.history ?? [];

  // 4. Reject targets (prefer explicit gateContext.rejectTargets, fallback to reject edges)
  const rejectTargetIds =
    gateContext && gateContext.rejectTargets.length > 0
      ? gateContext.rejectTargets
      : work.plan.edges.filter((e) => e.from === gateNode.id && e.back?.kind === 'reject').map((e) => e.to);

  const rejectTargets = rejectTargetIds
    .map((tid) => work.plan.nodes.find((n) => n.id === tid))
    .filter((n): n is FlowNode => Boolean(n));

  const defaultRejectTargetId =
    (gateContext?.defaultRejectTarget && rejectTargets.some((t) => t.id === gateContext.defaultRejectTarget)
      ? gateContext.defaultRejectTarget
      : rejectTargets[0]?.id) ?? '';

  return {
    gateNode,
    gateState,
    gateContext,
    primarySummary,
    primarySourceNode,
    upstreamDeliverables,
    blackboardWrites,
    priorDecisions,
    rejectTargets,
    defaultRejectTargetId,
  };
}
