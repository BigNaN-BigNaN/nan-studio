import type { PlanAttentionNode, PlanNode, PlanState, WorkState } from '@nan-studio/protocol';

function brief(message: string | undefined, fallback: string): string {
  const line = message?.split(/[\r\n]/, 1)[0]?.trim();
  if (
    !line ||
    /authorization|bearer|api[_-]?key|password|secret|token\b|sk-[\w-]+|:\/\/|^at\s|^[{[]/i.test(line)
  )
    return fallback;
  return line.slice(0, 180);
}

export function workFailureReason(work: WorkState | undefined): string | undefined {
  if (work?.status !== 'failed') return undefined;
  for (const node of Object.values(work.nodes)) {
    if (node.status === 'failed' && !node.stale) return brief(node.error.message, '工作节点执行失败');
  }
  return '工作执行失败';
}

export function planAttentionNodes(
  plan: PlanState,
  linkedFailure: (node: PlanNode) => string | undefined,
): readonly PlanAttentionNode[] {
  if (plan.status === 'done' || plan.status === 'cancelled') return [];
  const result: PlanAttentionNode[] = [];
  for (const node of plan.nodes) {
    if (
      node.draft ||
      node.wishTree ||
      node.supersededBy ||
      node.status === 'archived' ||
      node.status === 'superseded' ||
      node.status === 'cancelled'
    )
      continue;
    const base = { nodeId: node.id, title: node.title };
    const leaseId = node.kind === 'run' || node.kind === 'branch_fork' ? node.leaseId : undefined;
    const mergeError =
      node.kind === 'branch_merge'
        ? (node.mergeErrorMessage ?? node.mergeErrorSummary)
        : node.mergeErrorSummary;
    if (
      node.mergeStatus === 'conflict' ||
      (node.kind === 'branch_merge' && node.status === 'failed' && mergeError)
    ) {
      result.push({
        ...base,
        kind: 'merge-blocked',
        reason: brief(mergeError, '分支合入冲突'),
        ...(leaseId ? { leaseId } : {}),
      });
      continue;
    }
    if (node.status !== 'failed') continue;
    const workId =
      node.kind === 'work' ? node.workId : node.kind === 'join' ? node.integrateWorkId : undefined;
    const reason =
      linkedFailure(node) ??
      ('errorMessage' in node ? node.errorMessage : undefined) ??
      (node.kind === 'planner' && node.plannerProgress?.kind === 'failed'
        ? node.plannerProgress.message
        : undefined);
    result.push({
      ...base,
      kind: 'failed',
      reason: brief(reason, '节点执行失败'),
      ...(workId ? { workId } : {}),
      ...(node.kind === 'run' && node.runId ? { runId: node.runId } : {}),
    });
  }
  return result;
}
