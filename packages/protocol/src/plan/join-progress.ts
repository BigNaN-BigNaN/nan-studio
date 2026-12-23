import type {
  JoinBlockReason,
  JoinDependencyDetail,
  JoinProgress,
  PlanNode,
  PlanNodeKind,
  PlanState,
} from './state.js';

const ALLOWED_JOIN_DEPENDENCY_KINDS: ReadonlySet<PlanNodeKind> = new Set([
  'work',
  'run',
  'branch_fork',
  'branch_merge',
  'lock_acquire',
  'lock_release',
  'wait',
]);

const BLOCK_PRIORITY: Readonly<Record<JoinBlockReason, number>> = {
  conflict: 5,
  failed: 4,
  cancelled: 3,
  merging: 2,
  waiting: 1,
};

const BLOCK_LABELS: Readonly<Record<JoinBlockReason, string>> = {
  conflict: '上游冲突',
  failed: '上游失败',
  cancelled: '上游已取消',
  merging: '上游合入中',
  waiting: '等待上游',
};

/** Checks whether a node kind is structurally eligible to participate as a join dependency (excludes join/land/root/planner). */
export function isValidJoinDependencyKind(kind: PlanNodeKind): boolean {
  return ALLOWED_JOIN_DEPENDENCY_KINDS.has(kind);
}

/** Checks whether a node is legally valid (non-archived/superseded and eligible kind) to be referenced by a join. */
export function isValidJoinDependencyNode(node: PlanNode): boolean {
  if (node.status === 'archived' || node.status === 'superseded') return false;
  return isValidJoinDependencyKind(node.kind);
}

/** Checks whether an external node can be bound via a multi-select planner's read-only dependency whitelist. */
export function canBeSelectedJoinDependency(node: PlanNode): boolean {
  return isValidJoinDependencyNode(node);
}

/** Authorizes an external node for read-only join binding only when explicitly selected and legally valid. */
export function canAuthorizeExternalJoinSource(
  node: PlanNode,
  authorizedSourceIds: ReadonlySet<string>,
): boolean {
  return authorizedSourceIds.has(node.id) && isValidJoinDependencyNode(node);
}

export function isUpstreamPlanNodeReady(node: PlanNode): boolean {
  if (node.kind === 'root' || node.kind === 'planner') return true;
  if (node.status !== 'completed') return false;
  if (
    node.mergeStatus === 'queued' ||
    node.mergeStatus === 'merging' ||
    node.mergeStatus === 'conflict' ||
    node.mergeStatus === 'resolving' ||
    node.mergeStatus === 'resolved'
  ) {
    return false;
  }
  return true;
}

export function getJoinBlockReasonLabel(reason: JoinBlockReason): string {
  return BLOCK_LABELS[reason];
}

export function classifyJoinDependency(
  dep: PlanNode | undefined,
  depId: PlanNode['id'],
): JoinDependencyDetail {
  if (!dep) {
    return {
      id: depId,
      title: depId,
      kind: 'missing',
      status: 'missing',
      ready: false,
      invalidReason: '依赖节点不存在或已被删除',
      statusLabel: '节点缺失',
    };
  }
  if (dep.status === 'archived' || dep.status === 'superseded') {
    const reason = dep.status === 'archived' ? '上游节点已归档' : '上游节点已被替代';
    return {
      id: dep.id,
      title: dep.title,
      kind: dep.kind,
      status: dep.status,
      ...(dep.mergeStatus !== undefined ? { mergeStatus: dep.mergeStatus } : {}),
      ready: false,
      invalidReason: reason,
      statusLabel: dep.status === 'archived' ? '已归档' : '已替代',
    };
  }
  if (!ALLOWED_JOIN_DEPENDENCY_KINDS.has(dep.kind)) {
    return {
      id: dep.id,
      title: dep.title,
      kind: dep.kind,
      status: dep.status,
      ...(dep.mergeStatus !== undefined ? { mergeStatus: dep.mergeStatus } : {}),
      ready: false,
      invalidReason: '该节点类型不可作为汇合执行依赖',
      statusLabel: '类型无效',
    };
  }
  if (dep.mergeStatus === 'conflict' || dep.mergeStatus === 'resolving') {
    return {
      id: dep.id,
      title: dep.title,
      kind: dep.kind,
      status: dep.status,
      mergeStatus: dep.mergeStatus,
      ready: false,
      blockReason: 'conflict',
      statusLabel: dep.mergeStatus === 'resolving' ? '解冲突中' : '合入冲突',
    };
  }
  if (dep.status === 'failed') {
    return {
      id: dep.id,
      title: dep.title,
      kind: dep.kind,
      status: dep.status,
      ...(dep.mergeStatus !== undefined ? { mergeStatus: dep.mergeStatus } : {}),
      ready: false,
      blockReason: 'failed',
      statusLabel: '执行失败',
    };
  }
  if (dep.status === 'cancelled') {
    return {
      id: dep.id,
      title: dep.title,
      kind: dep.kind,
      status: dep.status,
      ...(dep.mergeStatus !== undefined ? { mergeStatus: dep.mergeStatus } : {}),
      ready: false,
      blockReason: 'cancelled',
      statusLabel: '已取消',
    };
  }
  if (dep.mergeStatus === 'queued' || dep.mergeStatus === 'merging' || dep.mergeStatus === 'resolved') {
    return {
      id: dep.id,
      title: dep.title,
      kind: dep.kind,
      status: dep.status,
      mergeStatus: dep.mergeStatus,
      ready: false,
      blockReason: 'merging',
      statusLabel: dep.mergeStatus === 'queued' ? '排队合入' : '合入中',
    };
  }
  if (dep.status === 'completed') {
    return {
      id: dep.id,
      title: dep.title,
      kind: dep.kind,
      status: dep.status,
      ...(dep.mergeStatus !== undefined ? { mergeStatus: dep.mergeStatus } : {}),
      ready: true,
      statusLabel: '已完成',
    };
  }
  const waitingLabel =
    dep.status === 'draft'
      ? '草稿'
      : dep.status === 'running'
        ? '执行中'
        : dep.status === 'awaiting_approval'
          ? '待审批'
          : dep.status === 'waiting'
            ? '等待中'
            : '待启动';
  return {
    id: dep.id,
    title: dep.title,
    kind: dep.kind,
    status: dep.status,
    ...(dep.mergeStatus !== undefined ? { mergeStatus: dep.mergeStatus } : {}),
    ready: false,
    blockReason: 'waiting',
    statusLabel: waitingLabel,
  };
}

export function computeJoinDependencyDetails(
  state: PlanState,
  joinNode: Extract<PlanNode, { kind: 'join' }>,
): readonly JoinDependencyDetail[] {
  const byId = new Map(state.nodes.map((n) => [n.id, n]));
  return joinNode.dependsOn.map((depId) => classifyJoinDependency(byId.get(depId), depId));
}

export function computeJoinProgress(
  state: PlanState,
  joinNode: Extract<PlanNode, { kind: 'join' }>,
): JoinProgress {
  if (joinNode.dependsOn.length === 0) {
    return { kind: 'empty' };
  }
  const details = computeJoinDependencyDetails(state, joinNode);
  const total = details.length;
  const completed = details.filter((d) => d.ready).length;
  const invalid = details.find((d) => d.invalidReason !== undefined);
  if (invalid) {
    return { kind: 'invalid', message: invalid.invalidReason! };
  }
  let topReason: JoinBlockReason | undefined;
  for (const d of details) {
    if (!d.blockReason) continue;
    if (!topReason || BLOCK_PRIORITY[d.blockReason] > BLOCK_PRIORITY[topReason]) {
      topReason = d.blockReason;
    }
  }
  if (topReason) {
    return {
      kind: 'blocked',
      completed,
      total,
      reason: topReason,
    };
  }
  if (joinNode.status === 'completed') {
    return { kind: 'completed', completed, total };
  }
  return { kind: 'ready', completed, total };
}
