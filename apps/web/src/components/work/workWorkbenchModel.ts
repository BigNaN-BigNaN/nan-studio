import type {
  AttemptRecord,
  BlackboardWrite,
  ConfigSnapshotPublic,
  FlowEdge,
  FlowNode,
  JsonValue,
  NodeId,
  NodeState,
  StageContractFrontmatter,
  StageExecutionMode,
  WorkState,
} from '@nan-studio/protocol';
import { parseStageContractMarkdown } from '@nan-studio/protocol';
import { buildGateReviewModel } from '../canvas/gateReviewModel.js';

export const WORK_STATUS_LABELS: Readonly<Record<string, string>> = {
  draft: '草稿',
  running: '执行中',
  awaiting_approval: '待拍板',
  completed: '已完成',
  failed: '失败',
  cancelled: '已取消',
};

export const STEP_STATUS_LABELS: Readonly<Record<string, string>> = {
  pending: '待执行',
  queued: '排队中',
  running: '执行中',
  coworking: '协作对齐中',
  stopped: '已暂停',
  awaiting: '待拍板',
  completed: '已完成',
  failed: '失败',
  cancelled: '已取消',
};

export const STAGE_MODE_LABELS: Readonly<Record<StageExecutionMode | 'gate', string>> = {
  cowork: 'cowork',
  auto: 'auto',
  gate: 'gate',
};

export interface WorkTimelineItem {
  readonly nodeId: NodeId;
  readonly node: FlowNode;
  readonly name: string;
  readonly kind: 'task' | 'gate';
  readonly mode: StageExecutionMode | 'gate';
  readonly status: NodeState['status'];
  readonly attempt: number;
  readonly isCurrent: boolean;
  readonly isRejected: boolean;
  readonly agentRef?: string;
  readonly stageId?: string;
  readonly history: readonly AttemptRecord[];
}

export interface BlackboardVersionItem {
  readonly write: BlackboardWrite;
  readonly version: number;
  readonly isLocked: boolean;
}

export interface NodeOutputItem {
  readonly node: FlowNode;
  readonly state: NodeState | undefined;
  readonly summary?: string;
  readonly errMsg?: string;
}

export interface BlackboardViewModel {
  readonly goal: string;
  readonly inputEntries: readonly { readonly key: string; readonly value: JsonValue }[];
  readonly lockedSeq?: number;
  readonly activeWrites: readonly BlackboardVersionItem[];
  readonly voidedWrites: readonly BlackboardWrite[];
  readonly nodeOutputs: readonly NodeOutputItem[];
}

export interface ParsedStageContractEntry {
  readonly id: string;
  readonly contract: StageContractFrontmatter;
  readonly body: string;
}

export interface GateActionTargets {
  readonly devTargetId: NodeId | null;
  readonly devTargetName: string | null;
  readonly plannerNode: FlowNode | null;
  readonly rejectTargets: readonly FlowNode[];
}

const PLANNER_HINT_RE = /策划|规划|方案|对齐|spec|plan/i;
const DEV_HINT_RE = /开发|实现|编码|修复|dev|impl|fix|code/i;

function resolveNodeMode(node: FlowNode): StageExecutionMode | 'gate' {
  if (node.kind === 'gate') return 'gate';
  return node.mode ?? 'auto';
}

function isNodeRejected(state: NodeState | undefined): boolean {
  if (!state) return false;
  if (state.history.some((rec) => rec.result === 'rejected')) return true;
  if (
    (state.status === 'running' ||
      state.status === 'coworking' ||
      state.status === 'awaiting' ||
      state.status === 'failed') &&
    state.cause === 'reject'
  ) {
    return true;
  }
  return false;
}

function isNodeCurrent(status: NodeState['status']): boolean {
  return (
    status === 'running' ||
    status === 'coworking' ||
    status === 'stopped' ||
    status === 'awaiting' ||
    status === 'queued'
  );
}

/**
 * Order task/gate stages along forward edges in real execution order.
 */
export function buildWorkTimelineItems(work: WorkState): readonly WorkTimelineItem[] {
  const { nodes, edges } = work.plan;
  const nodeById = new Map<NodeId, FlowNode>();
  for (const n of nodes) nodeById.set(n.id, n);

  const forwardEdgesByFrom = new Map<NodeId, FlowEdge[]>();
  const hasForwardIn = new Set<NodeId>();
  for (const e of edges) {
    if (e.back) continue;
    hasForwardIn.add(e.to);
    const list = forwardEdgesByFrom.get(e.from);
    if (list) list.push(e);
    else forwardEdgesByFrom.set(e.from, [e]);
  }

  const startNodes = nodes.filter((n) => n.kind === 'start');
  const queue: NodeId[] =
    startNodes.length > 0
      ? startNodes.map((n) => n.id)
      : nodes.filter((n) => !hasForwardIn.has(n.id)).map((n) => n.id);

  const visited = new Set<NodeId>();
  const orderedIds: NodeId[] = [];
  let head = 0;
  while (head < queue.length) {
    const id = queue[head++]!;
    if (visited.has(id)) continue;
    visited.add(id);
    const def = nodeById.get(id);
    if (def && (def.kind === 'task' || def.kind === 'gate')) {
      orderedIds.push(id);
    }
    const out = forwardEdgesByFrom.get(id);
    if (!out) continue;
    for (const edge of out) {
      if (!visited.has(edge.to)) queue.push(edge.to);
    }
  }

  for (const n of nodes) {
    if ((n.kind === 'task' || n.kind === 'gate') && !visited.has(n.id)) {
      orderedIds.push(n.id);
    }
  }

  return orderedIds
    .map((id) => nodeById.get(id))
    .filter((n): n is FlowNode => n !== undefined && (n.kind === 'task' || n.kind === 'gate'))
    .map((node) => {
      const state = work.nodes[node.id];
      const status = state?.status ?? 'pending';
      const agentRef = node.executor?.kind === 'agent' ? (node.executor.agentRef as string) : undefined;
      return {
        nodeId: node.id,
        node,
        name: node.name,
        kind: node.kind as 'task' | 'gate',
        mode: resolveNodeMode(node),
        status,
        attempt: state?.attempt ?? 0,
        isCurrent: isNodeCurrent(status),
        isRejected: isNodeRejected(state),
        ...(agentRef ? { agentRef } : {}),
        ...(node.stageId ? { stageId: node.stageId } : {}),
        history: state?.history ?? [],
      };
    });
}

/**
 * Pick the most relevant stage to focus by default when opening a Work.
 */
export function pickDefaultSelectedNodeId(items: readonly WorkTimelineItem[]): NodeId | null {
  const awaiting = items.find((item) => item.status === 'awaiting');
  if (awaiting) return awaiting.nodeId;

  const coworking = items.find((item) => item.status === 'coworking');
  if (coworking) return coworking.nodeId;

  const running = items.find((item) => item.status === 'running' || item.status === 'queued');
  if (running) return running.nodeId;

  const failed = items.find((item) => item.status === 'failed');
  if (failed) return failed.nodeId;

  for (let i = items.length - 1; i >= 0; i--) {
    if (items[i]?.status === 'completed') return items[i]!.nodeId;
  }

  return items[0]?.nodeId ?? null;
}

/**
 * Project shared blackboard writes, original input, and node output summaries.
 */
export function buildBlackboardViewModel(work: WorkState): BlackboardViewModel {
  const lockedSeq = work.blackboard.lockedSeq;
  const activeWrites: BlackboardVersionItem[] = [];
  const voidedWrites: BlackboardWrite[] = [];

  let versionCounter = 0;
  for (const write of work.blackboard.writes) {
    if (write.voided) {
      voidedWrites.push(write);
      continue;
    }
    versionCounter += 1;
    activeWrites.push({
      write,
      version: versionCounter,
      isLocked: lockedSeq !== undefined && write.seq <= lockedSeq,
    });
  }

  const inputEntries = Object.entries(work.input ?? {}).map(([key, value]) => ({ key, value }));

  const nodeOutputs: NodeOutputItem[] = work.plan.nodes
    .filter((n) => n.kind === 'task' || n.kind === 'gate')
    .map((node) => {
      const state = work.nodes[node.id];
      const summary =
        state?.status === 'completed' || state?.status === 'coworking' ? state.output?.summary : undefined;
      const errMsg = state?.status === 'failed' ? `${state.error.code}: ${state.error.message}` : undefined;
      return {
        node,
        state,
        ...(summary !== undefined ? { summary } : {}),
        ...(errMsg !== undefined ? { errMsg } : {}),
      };
    });

  return {
    goal: work.goal,
    inputEntries,
    ...(lockedSeq !== undefined ? { lockedSeq } : {}),
    activeWrites,
    voidedWrites,
    nodeOutputs,
  };
}

/**
 * Extract OFS stage-* contracts from workspace/system prompt assets.
 */
export function extractStageContracts(
  assets: ConfigSnapshotPublic['assets'] | undefined,
): readonly ParsedStageContractEntry[] {
  if (!assets || assets.length === 0) return [];
  const parsed: ParsedStageContractEntry[] = [];
  for (const entry of assets) {
    if (entry.kind !== 'prompts' || !entry.id.startsWith('stage-')) continue;
    const raw = entry.rawContent ?? entry.content;
    if (!raw) continue;
    const res = parseStageContractMarkdown(raw);
    if (res) {
      parsed.push({ id: entry.id, contract: res.contract, body: res.body });
    }
  }
  return parsed;
}

/**
 * Match the active FlowNode to its corresponding OFS stage contract if available.
 */
export function matchStageContract(
  node: FlowNode | null,
  contracts: readonly ParsedStageContractEntry[],
): ParsedStageContractEntry | null {
  if (!node || contracts.length === 0) return null;
  if (node.stageId) {
    const byStageId = contracts.find(
      (c) => c.contract.stage === node.stageId || c.id === `stage-${node.stageId}`,
    );
    if (byStageId) return byStageId;
  }
  return contracts.find((c) => c.contract.stage === node.id || c.id === `stage-${node.id}`) ?? null;
}

/**
 * Resolve reject targets and planner continuation target for an awaiting gate.
 */
export function resolveGateActionTargets(work: WorkState, gateNode: FlowNode): GateActionTargets {
  const review = buildGateReviewModel(work, gateNode);
  const rejectTargets = review.rejectTargets;
  const devNode =
    rejectTargets.find((n) => DEV_HINT_RE.test(n.name) || DEV_HINT_RE.test(n.id)) ??
    rejectTargets.find((n) => n.id === review.defaultRejectTargetId) ??
    rejectTargets[0] ??
    null;

  const taskNodes = work.plan.nodes.filter((n) => n.kind === 'task');
  const plannerNode =
    taskNodes.find(
      (n) =>
        (n.mode === 'cowork' || PLANNER_HINT_RE.test(n.name) || PLANNER_HINT_RE.test(n.id)) &&
        n.id !== gateNode.id,
    ) ?? null;

  return {
    devTargetId: devNode?.id ?? null,
    devTargetName: devNode?.name ?? null,
    plannerNode,
    rejectTargets,
  };
}
