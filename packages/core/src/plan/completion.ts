import {
  type LeaseSummary,
  makeAssistantNodeRunId,
  type PlanCompletion,
  type PlanNode,
  type PlanState,
  type RunState,
  wishPhaseLabel,
} from '@nan-studio/protocol';

export function planCompletion(
  plan: PlanState,
  leases: readonly LeaseSummary[] = [],
  runs: readonly RunState[] = [],
): PlanCompletion {
  const issues: PlanCompletion['issues'][number][] = [];
  const locks: string[] = [];
  let completedWorks = 0;
  const add = (
    reason: string,
    n?: PlanNode,
    { attention = true, branch = false, blocksCompletion = false } = {},
    leaseId?: LeaseSummary['id'],
  ) =>
    issues.push({
      reason,
      ...(n ? { nodeId: n.id } : {}),
      attention,
      ...(branch ? { branch } : {}),
      ...(leaseId ? { leaseId } : {}),
      blocksCompletion,
    });
  const executing = { attention: false, blocksCompletion: true };
  const permissions = new Set<string>(
    runs.filter((r) => r.status === 'awaiting_permission').map((r) => r.id),
  );
  if (plan.importedMode === 'feedback') add('只读现场', undefined, { blocksCompletion: true });
  for (const n of plan.nodes) {
    if (n.kind === 'lock_acquire' && n.released && n.status === 'cancelled') continue;
    if (n.kind === 'root' || n.status === 'archived' || n.status === 'superseded') continue;
    const wish = n.wishTree;
    if (wish) {
      if (wish.role === 'wish') {
        if (wish.planning.status === 'running') add('许愿规划中', n, executing);
        else if (wish.planning.status === 'failed') add('许愿规划失败', n);
      } else if (wish.role === 'milestone') {
        // Later milestones are only the lead's outlook, so they never wait for the user.
        if (wish.phase === 'draft' && wish.card) add('里程碑待开工', n);
        else if (wish.phase === 'choosing') add('等你选成品', n);
        else if (wish.phase === 'deciding') add('等你决定', n);
        else if (wish.phase === 'paused') add('许愿已暂停', n, { attention: false });
        else if (['making', 'checking', 'pausing'].includes(wish.phase))
          add(wishPhaseLabel[wish.phase], n, executing);
      }
      continue;
    }
    if (n.kind === 'work' && n.status === 'completed' && !n.draft) completedWorks++;
    if (n.kind === 'lock_acquire' && !n.released && n.status === 'completed') locks.push(...n.lockIds);
    if (n.mergeStatus === 'merging' || n.mergeStatus === 'resolving')
      add(n.mergeStatus === 'merging' ? '分支合入中' : '解决冲突中', n, { ...executing, branch: true });
    else if (n.status === 'running') {
      if (n.kind === 'planner' && permissions.has(makeAssistantNodeRunId(plan.id, n.id))) continue;
      else if (n.kind === 'work' && n.workTimingActive === false) add('等待中', n, { attention: false });
      else add(n.relay ? '接力中' : '进行中', n, executing);
    } else if (n.draft || n.status === 'draft' || n.pendingProposal) add('草稿待确认', n);
    else if (n.mergeStatus && !['idle', 'merged'].includes(n.mergeStatus))
      add(n.mergeStatus === 'conflict' ? '分支冲突' : '分支合入待核对', n, { branch: true });
    else if (n.status === 'failed')
      add(/补交|交付校验|缺少必交/.test(n.deliverySummary ?? '') ? '待补交' : '执行失败', n);
    else if (n.status === 'cancelled') add('已取消，需处理', n);
    else if (n.status === 'awaiting_approval') add('待审批', n);
    else if (n.kind === 'wait' && n.waitArm.status === 'armed') add('等待交付', n);
    else if (n.kind === 'planner' && n.plannerProgress?.kind === 'clarifying') add('等待补充', n);
    else if (n.status !== 'completed')
      add(
        n.relay
          ? n.status === 'pending'
            ? '接力待触发'
            : '接力等待中'
          : n.status === 'pending'
            ? '待启动'
            : n.kind === 'lock_acquire'
              ? '等待资源'
              : '等待中',
        n,
        { attention: false },
      );
    else if (n.relay && !n.deliverySummary?.trim() && !plan.nodes.some((x) => x.relayOwner === n.id))
      add('接力结论待核对', n);
  }
  if (plan.pendingFlowDrafts?.length || plan.pendingMaterialDrafts?.length || plan.repairs?.length)
    add('提议待确认');
  if (plan.pendingHandoffs.length) add('等待交接');
  if (plan.recoveries?.some((r) => r.phase.status === 'planning' || r.phase.status === 'running'))
    add('恢复中', undefined, executing);
  else if (
    plan.recoveries?.some(
      (r) => r.phase.status === 'waiting_lock' || r.phase.status === 'awaiting_confirmation',
    )
  )
    add('恢复待处理');
  if (permissions.size) add('待授权');
  if (
    Object.entries(plan.assistantRequests ?? {}).some(
      ([id, r]) => r.status !== 'aborted' && !permissions.has(id),
    ) ||
    runs.some((r) => r.status === 'running' || r.status === 'stopping')
  )
    add('会话回复中', undefined, executing);
  for (const l of leases) {
    const o = l.owner;
    if (
      l.status === 'released' ||
      !(
        (o.kind === 'plan' && o.planId === plan.id) ||
        (o.kind === 'work' && plan.workIds.includes(o.workId)) ||
        (o.kind === 'run' && runs.some((r) => r.id === o.runId))
      )
    )
      continue;
    const busy =
      ['mounting', 'syncing', 'landing', 'releasing'].includes(l.status) ||
      l.conflictResolveStatus === 'running';
    add(
      (busy ? '分支操作中' : l.status === 'conflict' ? '分支冲突' : '分支未释放') +
        ' · ' +
        (l.branchName ?? '规划分支') +
        (l.targetBranch ? ' → ' + l.targetBranch : ''),
      undefined,
      { branch: true, blocksCompletion: busy },
      l.id,
    );
  }
  issues.sort(
    (a, b) =>
      Number(b.blocksCompletion) - Number(a.blocksCompletion) || Number(b.attention) - Number(a.attention),
  );
  return { issues, completedWorks, locks };
}
