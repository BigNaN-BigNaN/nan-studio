import type {
  LeaseId,
  LeaseState,
  LockBucketId,
  PlanNode,
  PlanNodeId,
  PlanState,
  WorkState,
} from '@nan-studio/protocol';

export interface ActiveBranchInfo {
  readonly leaseId: LeaseId;
  readonly lease: LeaseState;
  readonly branchName?: string;
  readonly targetBranch?: string;
  readonly effectiveCwd?: string;
}

export function getActiveBranchFromLease(lease: LeaseState | undefined): ActiveBranchInfo | undefined {
  if (!lease || lease.lastSeq === 0 || lease.status === 'released') return undefined;
  const branchName = lease.branchName ?? lease.mount?.repos[0]?.branch;
  const targetBranch = lease.targetBranch ?? lease.mount?.repos[0]?.targetBranch;
  const effectiveCwd = lease.mount?.effectiveCwd;
  return {
    leaseId: lease.id,
    lease,
    ...(branchName ? { branchName } : {}),
    ...(targetBranch ? { targetBranch } : {}),
    ...(effectiveCwd ? { effectiveCwd } : {}),
  };
}

export function mountedPlanLeases(
  plan: PlanState,
  workspaceId: LeaseState['workspaceId'],
  leases: ReadonlyMap<LeaseId, LeaseState>,
) {
  const mounted = new Map<LeaseId, LeaseState>();
  for (const [id, lease] of leases) {
    if (
      lease.status === 'mounted' &&
      lease.workspaceId === workspaceId &&
      lease.owner.kind === 'plan' &&
      lease.owner.planId === plan.id
    )
      mounted.set(id, lease);
  }
  return mounted;
}

function findActiveLeaseByBranchName(
  branchName: string,
  activeLeasesById: ReadonlyMap<LeaseId, LeaseState>,
): ActiveBranchInfo | undefined {
  for (const lease of activeLeasesById.values()) {
    if (lease.lastSeq === 0 || lease.status === 'released') continue;
    const b = lease.branchName ?? lease.mount?.repos[0]?.branch;
    if (b === branchName) {
      return getActiveBranchFromLease(lease);
    }
  }
  return undefined;
}

/**
 * Resolve the single inherited active branch lease for a Plan node by walking execution edges upstream.
 *
 * Rules:
 * - Detached nodes (no incoming execution edges) or root return `undefined`.
 * - A `branch_fork` node yields its own active lease when mounted.
 * - A completed `branch_merge` node resets scope to its merged `targetBranch`
 *   (yielding the owning active lease if `targetBranch` is another active fork, or `undefined` if main).
 * - If incoming edges resolve to more than 1 DISTINCT active lease, return `undefined`
 *   (cross-branch multi-parent nodes inherit NO git branch — text context only).
 */
export type InheritedBranchLeaseResolution =
  | { readonly kind: 'none' }
  | { readonly kind: 'single'; readonly info: ActiveBranchInfo }
  | { readonly kind: 'ambiguous'; readonly branches: readonly ActiveBranchInfo[] };

/**
 * Detailed variant of `resolveInheritedBranchLease` that distinguishes
 * no upstream branch vs single unique active branch vs ambiguous multi-branch merge (GIT-M03).
 */
export function resolveInheritedBranchLeaseDetailed(
  planState: PlanState,
  nodeId: PlanNodeId,
  activeLeasesById: ReadonlyMap<LeaseId, LeaseState>,
  excludeSelf = true,
): InheritedBranchLeaseResolution {
  const byId = new Map<PlanNodeId, PlanNode>(planState.nodes.map((n) => [n.id, n]));
  const memo = new Map<PlanNodeId, readonly LeaseId[]>();
  const visiting = new Set<PlanNodeId>();

  const collectAt = (curId: PlanNodeId, skipSelf: boolean): readonly LeaseId[] => {
    if (visiting.has(curId)) return [];
    const cached = memo.get(curId);
    if (!skipSelf && cached !== undefined) return cached;

    const node = byId.get(curId);
    if (!node || node.kind === 'root') return [];

    if (!skipSelf) {
      if (node.kind === 'branch_fork' && node.leaseId) {
        const active = getActiveBranchFromLease(activeLeasesById.get(node.leaseId));
        if (active) {
          memo.set(curId, [active.leaseId]);
          return [active.leaseId];
        }
        memo.set(curId, []);
        return [];
      }
      if (node.kind === 'branch_merge' && node.status === 'completed') {
        const target = node.targetBranch;
        if (target) {
          const parentInfo = findActiveLeaseByBranchName(target, activeLeasesById);
          const res = parentInfo ? [parentInfo.leaseId] : [];
          memo.set(curId, res);
          return res;
        }
        memo.set(curId, []);
        return [];
      }
    }

    visiting.add(curId);
    const incoming = planState.edges.filter((e) => e.to === curId);
    const leaseSet = new Set<LeaseId>();
    for (const edge of incoming) {
      for (const lid of collectAt(edge.from, false)) {
        leaseSet.add(lid);
      }
    }
    visiting.delete(curId);

    const out = [...leaseSet];
    if (!skipSelf) {
      memo.set(curId, out);
    }
    return out;
  };

  const resolvedIds = collectAt(nodeId, excludeSelf);
  if (resolvedIds.length === 0) return { kind: 'none' };
  const infos = resolvedIds
    .map((lid) => getActiveBranchFromLease(activeLeasesById.get(lid)))
    .filter((x): x is ActiveBranchInfo => x !== undefined);
  if (infos.length === 0) return { kind: 'none' };
  if (infos.length === 1) return { kind: 'single', info: infos[0]! };
  return { kind: 'ambiguous', branches: infos };
}

export function resolveInheritedBranchLease(
  planState: PlanState,
  nodeId: PlanNodeId,
  activeLeasesById: ReadonlyMap<LeaseId, LeaseState>,
  excludeSelf = true,
): ActiveBranchInfo | undefined {
  const res = resolveInheritedBranchLeaseDetailed(planState, nodeId, activeLeasesById, excludeSelf);
  return res.kind === 'single' ? res.info : undefined;
}

export interface MergeScopeResolution {
  readonly leases: readonly ActiveBranchInfo[];
  readonly targetBranch: string;
  readonly isMainTarget: boolean;
}

/**
 * Collect active `branch_fork` leases immediately upstream of a `branch_merge` node
 * (stopping at completed `branch_merge` barriers) and determine target branch and
 * whether merging targets the repository's main/default base branch (requires approval).
 */
export function collectUpstreamBranchLeasesForMerge(
  planState: PlanState,
  mergeNodeId: PlanNodeId,
  activeLeasesById: ReadonlyMap<LeaseId, LeaseState>,
  defaultBaseBranch = 'main',
): MergeScopeResolution {
  const mergeNode = planState.nodes.find((n) => n.id === mergeNodeId);
  const byId = new Map<PlanNodeId, PlanNode>(planState.nodes.map((n) => [n.id, n]));
  const visited = new Set<PlanNodeId>([mergeNodeId]);
  const foundLeases = new Map<LeaseId, ActiveBranchInfo>();

  const walkUpstream = (curId: PlanNodeId): void => {
    const incoming = planState.edges.filter((e) => e.to === curId);
    for (const edge of incoming) {
      if (visited.has(edge.from)) continue;
      visited.add(edge.from);
      const node = byId.get(edge.from);
      if (!node || node.kind === 'root') continue;
      if (node.kind === 'branch_merge' && node.status === 'completed') {
        continue;
      }
      if (node.kind === 'branch_fork' && node.leaseId) {
        const info = getActiveBranchFromLease(activeLeasesById.get(node.leaseId));
        if (info) {
          foundLeases.set(info.leaseId, info);
        }
        continue;
      }
      walkUpstream(node.id);
    }
  };

  walkUpstream(mergeNodeId);

  const leases = [...foundLeases.values()];
  const explicitTarget =
    mergeNode?.kind === 'branch_merge' ? mergeNode.targetBranch?.trim() || undefined : undefined;
  const inferredTarget =
    leases.find((l) => l.targetBranch)?.targetBranch ??
    leases.find((l) => l.lease.parentBranch)?.lease.parentBranch ??
    defaultBaseBranch;
  const targetBranch = explicitTarget ?? inferredTarget;

  const isTargetActiveFork = leases.some((l) => l.branchName === targetBranch)
    ? false
    : Boolean(findActiveLeaseByBranchName(targetBranch, activeLeasesById));
  const isMainTarget = !isTargetActiveFork && targetBranch === defaultBaseBranch;

  return {
    leases,
    targetBranch,
    isMainTarget,
  };
}

/** A draft fork is a future source. A released fork or a merge ends the lineage. */
export function branchSourceNodeIds(
  plan: PlanState,
  leases: ReadonlyMap<LeaseId, LeaseState>,
): readonly PlanNodeId[] {
  const sources = new Set<PlanNodeId>();
  const boundaries = new Set<PlanNodeId>();
  for (const node of plan.nodes) {
    if (node.kind === 'branch_merge') boundaries.add(node.id);
    if (node.kind !== 'branch_fork') continue;
    boundaries.add(node.id);
    if (
      node.leaseId
        ? getActiveBranchFromLease(leases.get(node.leaseId))
        : node.draft || node.status === 'pending' || node.status === 'running'
    )
      sources.add(node.id);
  }
  const children = new Map<PlanNodeId, PlanNodeId[]>();
  for (const edge of plan.edges) {
    if (boundaries.has(edge.to)) continue;
    const list = children.get(edge.from) ?? [];
    list.push(edge.to);
    children.set(edge.from, list);
  }
  for (const id of sources) for (const child of children.get(id) ?? []) sources.add(child);
  return [...sources];
}

export function upstreamIds(plan: PlanState, target: PlanNodeId) {
  return new Set([
    ...plan.edges.filter((edge) => !edge.draft && edge.to === target).map((edge) => edge.from),
    ...(plan.nodes.find((n) => n.id === target)?.sourceRefs?.nodeIds ?? []),
  ]);
}

export function indirectUpstreamIds(plan: PlanState, target: PlanNodeId) {
  const direct = upstreamIds(plan, target);
  const visited = new Set([...direct, target]);
  const result = new Set<PlanNodeId>();
  const pending = [...direct];
  for (const id of pending) {
    for (const edge of plan.edges) {
      if (edge.draft || edge.to !== id || visited.has(edge.from)) continue;
      visited.add(edge.from);
      result.add(edge.from);
      pending.push(edge.from);
    }
  }
  return result;
}

/**
 * Deterministically build structured upstream context from execution-edge parents.
 */
export function buildStructuredUpstreamContext(
  planState: PlanState,
  nodeId: PlanNodeId,
  worksById: Readonly<Record<string, WorkState | undefined>> = {},
  sources = upstreamIds(planState, nodeId),
): string {
  const byId = new Map<PlanNodeId, PlanNode>(planState.nodes.map((n) => [n.id, n]));
  const sections: string[] = [];
  for (const id of sources) {
    const pNode = byId.get(id);
    if (!pNode || pNode.kind === 'root' || pNode.kind === 'planner') {
      if (planState.nodes.find((n) => n.id === nodeId)?.sourceRefs?.nodeIds.includes(id)) {
        sections.push(
          pNode
            ? ['- 【', pNode.title, '】', pNode.deliverySummary || pNode.goal || '（暂无输出）'].join('')
            : '一个选中的来源已不可用',
        );
      }
      continue;
    }

    if (pNode.kind === 'work') {
      const ws = pNode.workId ? worksById[pNode.workId] : undefined;
      const parts: string[] = [`- 【轻度流 · ${pNode.title}】（状态：${pNode.status}）`];
      if (pNode.stepProgress) parts.push(`  进度：${pNode.stepProgress}`);
      if (ws) {
        const stepLines: string[] = [];
        for (const fn of ws.plan.nodes) {
          const ns = ws.nodes[fn.id];
          if (ns?.status === 'completed' && !ns.stale && ns.output?.summary?.trim()) {
            stepLines.push(`  - 步骤「${fn.name}」：${ns.output.summary}`);
          }
        }
        if (stepLines.length > 0) {
          parts.push(...stepLines);
        }
      } else if (pNode.deliverySummary?.trim()) {
        parts.push(`  仅有摘要，无法读取原始工作：${pNode.deliverySummary}`);
      }
      if (!ws && !pNode.deliverySummary && pNode.goal) parts.push(pNode.goal);
      sections.push(parts.join('\n'));
      continue;
    }

    if (pNode.kind === 'run') {
      if (pNode.deliverySummary?.trim()) {
        sections.push(`- 【对话节点 · ${pNode.title}】最新输出：\n${pNode.deliverySummary}`);
      } else if (pNode.goal?.trim()) {
        sections.push(`- 【对话节点 · ${pNode.title}】目标：${pNode.goal}`);
      }
      continue;
    }

    if (pNode.kind === 'wait' && (pNode.waitArm.fedNote?.trim() || pNode.waitArm.reason)) {
      sections.push(`- 【等待节点 · ${pNode.title}】输入：${pNode.waitArm.fedNote || pNode.waitArm.reason}`);
      continue;
    }

    if (pNode.kind === 'branch_fork') {
      sections.push(
        `- 【拉出分支 · ${pNode.title}】分支=${pNode.branchName ?? '-'}（基准=${pNode.baseBranch ?? '-'}）`,
      );
      continue;
    }

    if (pNode.kind === 'branch_merge') {
      sections.push(
        `- 【合回分支 · ${pNode.title}】目标=${pNode.targetBranch ?? '-'}（状态=${pNode.status}）${pNode.deliverySummary ? `：${pNode.deliverySummary}` : ''}`,
      );
      continue;
    }

    if (pNode.kind === 'lock_acquire') {
      sections.push(
        `- 【申请资源锁 · ${pNode.title}】锁=${pNode.lockIds.join('、') || '-'}（状态=${pNode.released ? '已释放' : pNode.status}）`,
      );
      continue;
    }

    if (pNode.kind === 'lock_release') {
      sections.push(
        `- 【释放资源锁 · ${pNode.title}】锁=${pNode.lockIds?.join('、') || '上游全部'}（状态=${pNode.status}）`,
      );
      continue;
    }

    if (pNode.deliverySummary?.trim()) {
      sections.push(`- 【${pNode.title}】：${pNode.deliverySummary}`);
    }
  }

  if (sections.length === 0) return '';
  return `[上游上下文]\n${sections.join('\n')}`;
}

/**
 * Collect canonical resource lock buckets currently held by active upstream
 * `lock_acquire` nodes along execution edges, subtracting buckets released by
 * completed upstream `lock_release` nodes.
 * Used to avoid self-deadlock on re-entrant downstream nodes and to resolve
 * implicit "release all upstream locks" for `lock_release` nodes.
 */
export function collectUpstreamHeldLockBuckets(
  planState: PlanState,
  nodeId: PlanNodeId,
): readonly LockBucketId[] {
  const byId = new Map<PlanNodeId, PlanNode>(planState.nodes.map((n) => [n.id, n]));
  const memo = new Map<PlanNodeId, Set<LockBucketId>>();
  const visiting = new Set<PlanNodeId>();

  const walk = (curId: PlanNodeId, skipSelf: boolean): Set<LockBucketId> => {
    if (visiting.has(curId)) return new Set();
    if (!skipSelf && memo.has(curId)) {
      return new Set(memo.get(curId)!);
    }

    const node = byId.get(curId);
    if (!node || node.kind === 'root') return new Set();

    visiting.add(curId);
    const held = new Set<LockBucketId>();
    const incoming = planState.edges.filter((e) => e.to === curId && e.kind !== 'join');
    for (const edge of incoming) {
      for (const b of walk(edge.from, false)) {
        held.add(b);
      }
    }
    visiting.delete(curId);

    if (!skipSelf) {
      if (
        node.kind === 'lock_acquire' &&
        node.status === 'completed' &&
        node.released !== true &&
        node.acquiredBuckets
      ) {
        for (const b of node.acquiredBuckets) held.add(b);
      } else if (node.kind === 'lock_release' && node.status === 'completed' && node.releasedBuckets) {
        for (const b of node.releasedBuckets) held.delete(b);
      }
      memo.set(curId, new Set(held));
    }

    return held;
  };

  return [...walk(nodeId, true)];
}

/**
 * Collect upstream active `lock_acquire` nodes whose locks have not yet been released.
 */
export function collectUpstreamActiveLockAcquireNodes(
  planState: PlanState,
  nodeId: PlanNodeId,
): readonly Extract<PlanNode, { kind: 'lock_acquire' }>[] {
  const byId = new Map<PlanNodeId, PlanNode>(planState.nodes.map((n) => [n.id, n]));
  const visited = new Set<PlanNodeId>([nodeId]);
  const result: Extract<PlanNode, { kind: 'lock_acquire' }>[] = [];

  const walk = (curId: PlanNodeId): void => {
    const incoming = planState.edges.filter((e) => e.to === curId && e.kind !== 'join');
    for (const edge of incoming) {
      if (visited.has(edge.from)) continue;
      visited.add(edge.from);
      const node = byId.get(edge.from);
      if (!node || node.kind === 'root') continue;
      if (
        node.kind === 'lock_acquire' &&
        node.status === 'completed' &&
        node.released !== true &&
        (node.acquiredBuckets?.length ?? 0) > 0
      ) {
        result.push(node);
      }
      walk(node.id);
    }
  };

  walk(nodeId);
  return result;
}

/**
 * Resolve the serial execution group key for a plan node under workspace `serial` strategy (WS-E03).
 * - Sibling nodes explicitly forked from the same non-root parent node share one serial permit
 *   (so explicit parallel branches on the same canvas exempt intra-task serial blocking).
 * - Distinct canvases, single chats, and detached/root-level sequential nodes receive unique keys
 *   and therefore strictly serialize against one another.
 */
export function resolvePlanSerialGroupKey(planState: PlanState, nodeId: PlanNodeId): string {
  const byId = new Map<PlanNodeId, PlanNode>(planState.nodes.map((n) => [n.id, n]));
  const incoming = planState.edges.filter((e) => e.to === nodeId && e.kind !== 'input');
  for (const edge of incoming) {
    const parent = byId.get(edge.from);
    if (!parent || parent.kind === 'root') continue;
    const siblingCount = planState.edges.filter((e) => e.from === parent.id && e.kind !== 'input').length;
    if (siblingCount > 1) {
      return `plan_fork:${planState.id}:${parent.id}`;
    }
  }
  return `plan_node:${planState.id}:${nodeId}`;
}

/**
 * Find IDs of active upstream `lock_acquire` nodes reachable from `nodeId`.
 */
export function findUpstreamActiveLockAcquireIds(
  planState: PlanState,
  nodeId: PlanNodeId,
): readonly PlanNodeId[] {
  return collectUpstreamActiveLockAcquireNodes(planState, nodeId).map((n) => n.id);
}

/**
 * Determine whether an explicit `lock_acquire` node still has active downstream paths
 * other than `exitingNodeId` (used for deferred release — PLAN-C08).
 */
export function hasOtherActiveDownstreamPaths(
  planState: PlanState,
  acquireNodeId: PlanNodeId,
  exitingNodeId: PlanNodeId | undefined,
  activeUsers: ReadonlySet<PlanNodeId>,
): boolean {
  for (const uid of activeUsers) {
    if (uid !== exitingNodeId) return true;
  }
  const byId = new Map<PlanNodeId, PlanNode>(planState.nodes.map((n) => [n.id, n]));
  const visited = new Set<PlanNodeId>([acquireNodeId]);
  const stack: PlanNodeId[] = [acquireNodeId];
  while (stack.length > 0) {
    const cur = stack.pop()!;
    const outgoing = planState.edges.filter((e) => e.from === cur && e.kind !== 'input');
    for (const edge of outgoing) {
      if (visited.has(edge.to)) continue;
      visited.add(edge.to);
      if (edge.to === exitingNodeId) continue;
      const target = byId.get(edge.to);
      if (!target || target.kind === 'lock_release') continue;
      if (
        target.status === 'running' ||
        target.status === 'waiting' ||
        target.status === 'awaiting_approval'
      ) {
        return true;
      }
      stack.push(edge.to);
    }
  }
  return false;
}
