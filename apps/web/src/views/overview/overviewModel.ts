import {
  asPlanId,
  asPlanNodeId,
  type ConfigSnapshotPublic,
  type EngineStatus,
  EXTERNAL_CLI_ENGINES,
  getRunPlanId,
  type InboxItem,
  type LeaseId,
  type LeaseSummary,
  makeAssistantNodeRunId,
  type PlanId,
  type PlanNodeId,
  type PlanSummary,
  type RunId,
  type RunSummary,
  STUDIO_GUIDE_AGENT_ID,
  type WorkId,
  type WorkSummary,
} from '@nan-studio/protocol';
import type { CanvasNode, CanvasPlan } from '../../components/canvas/display/canvasDisplayTypes.js';
import { toolCategoryLabel, toolNameLabel } from '../../studio/toolCategoryLabel.js';
import { formatActiveDuration, resolveEffectiveActiveDurationMs } from '../../studio/usageFormatters.js';

export function startupChecks(engines: readonly EngineStatus[], snapshots: readonly ConfigSnapshotPublic[]) {
  const cli = engines.find(
    (e) =>
      EXTERNAL_CLI_ENGINES.some((id) => id === e.id) && e.available && e.auth?.status !== 'unauthenticated',
  );
  const initialized = snapshots.filter(
    (s) => s.activeWorkspaceId && s.workspaceNsReady?.[s.activeWorkspaceId],
  );
  const withAgent = initialized.filter((s) =>
    s.agents.some((a) => a.status === 'valid' && a.id !== STUDIO_GUIDE_AGENT_ID),
  );
  const candidates = withAgent.length ? withAgent : initialized.length ? initialized : snapshots;
  const resolution =
    candidates.map((s) => s.assistantEngineResolution).find((r) => r?.kind === 'ready') ??
    candidates[0]?.assistantEngineResolution;
  return [
    {
      label: '命令行引擎',
      engine: cli?.id,
      ready: !!cli,
      detail: cli?.id ?? '请安装并登录至少一个命令行引擎',
      view: 'engines',
    },
    {
      label: '工作区',
      ready: initialized.length > 0,
      detail: initialized.length ? '已初始化' : '请添加并初始化工作区',
      view: 'workspaces',
    },
    {
      label: '工作区智能体',
      ready: withAgent.length > 0,
      detail: withAgent.length ? '业务智能体可用' : '请在已初始化的工作区配置有效智能体',
      view: 'agents',
    },
    {
      label: '规划助理',
      engine: resolution?.kind === 'ready' ? resolution.engine : undefined,
      ready: resolution?.kind === 'ready',
      detail:
        resolution?.kind === 'ready'
          ? (resolution.source === 'explicit' ? '已指定 ' : '已自动继承 ') + resolution.engine
          : resolution?.kind === 'unavailable'
            ? resolution.reason
            : '正在检查引擎',
      view: 'assistant',
    },
  ] as const;
}
export function homeMode(history: boolean, used: boolean, ready: boolean) {
  return history || used || ready ? 'workbench' : 'onboarding';
}

export interface HomeFocus {
  readonly planId: PlanId;
  readonly nodeId?: PlanNodeId;
  readonly leaseId?: LeaseId;
  readonly workId?: WorkId;
  readonly runId?: RunId;
  readonly globalAssistant?: boolean;
  readonly item?: InboxItem;
  readonly branch?: boolean;
}
export type HomeTarget =
  | ({ kind: 'plan' } & HomeFocus)
  | { kind: 'chat'; runId: RunId; item?: InboxItem }
  | { kind: 'work'; workId: WorkId; item?: InboxItem; leaseId?: LeaseId; runId?: RunId };
export interface HomeRow {
  key: string;
  label: string;
  title: string;
  context: string;
  detail: string;
  target: HomeTarget;
  duration?: string;
}
interface Sources {
  plans: readonly PlanSummary[];
  works: readonly WorkSummary[];
  runs: readonly RunSummary[];
  leases: readonly LeaseSummary[];
  inbox: readonly InboxItem[];
}

// Inbox and lease summaries can originate from external tools. Keep the first readable line only.
function summaryLine(text: string | undefined, fallback: string) {
  const line = text?.split(/[\r\n]/, 1)[0]?.trim();
  if (
    !line ||
    /authorization|bearer|api[_-]?key|password|secret|token\b|sk-[\w-]+|:\/\/|^at\s|^\{|^\[/i.test(line)
  )
    return fallback;
  return line.replace(/^Simulated node (.+) completed$/, '模拟节点「$1」已完成').slice(0, 180);
}

function permissionSummary(item: Extract<InboxItem, { kind: 'permission' }>) {
  const label = toolCategoryLabel[item.category];
  const tool = toolNameLabel(item.tool);
  const summary = summaryLine(item.summary, '');
  const detail = summary.includes('{') || summary.includes('[') ? '' : summary;
  return [tool, detail || `请确认${label}权限`].join(' · ');
}

export function workbench(sources: Sources, now: number) {
  return taskRows(sources, now);
}

export function attentionRows(sources: Sources) {
  return taskRows(sources).attention;
}

function taskRows({ plans, works, runs, leases, inbox }: Sources, now?: number) {
  const attention: HomeRow[] = [];
  const running: HomeRow[] = [];
  const live = new Map(
    plans.filter((p) => p.status !== 'done' && p.status !== 'cancelled').map((p) => [p.id, p]),
  );
  const byWork = new Map(works.map((w) => [w.id, w]));
  const byRun = new Map(runs.map((r) => [r.id, r]));
  const duration = (task: RunSummary | WorkSummary) =>
    formatActiveDuration(resolveEffectiveActiveDurationMs(task, now ?? 0));
  const context = (t: HomeTarget) =>
    t.kind === 'plan' ? (live.get(t.planId)?.title ?? '规划') : t.kind === 'chat' ? '单聊' : '子规划';
  const workTarget = (w: WorkSummary): HomeTarget =>
    w.planId
      ? { kind: 'plan', planId: w.planId, ...(w.planNodeId ? { nodeId: w.planNodeId } : {}), workId: w.id }
      : { kind: 'work', workId: w.id };
  const byLease = new Map(leases.map((l) => [l.id, l]));
  const runTitle = (run: RunSummary) => {
    const origin = run.origin;
    if (origin.kind === 'lease')
      return run.planNodeTitle ?? byLease.get(origin.leaseId)?.branchName ?? '解决分支冲突';
    if (origin.kind === 'assistant') return run.planNodeTitle ?? '规划助理';
    return run.title;
  };
  const runTarget = (
    r: RunSummary,
    permission?: Extract<InboxItem, { kind: 'permission' }>,
  ): HomeTarget | undefined => {
    if (r.origin.kind === 'lease' || permission?.leaseId || r.leaseId) {
      const leaseId =
        permission?.leaseId ?? r.leaseId ?? (r.origin.kind === 'lease' ? r.origin.leaseId : undefined);
      if (!leaseId) return undefined;
      const owner = byLease.get(leaseId)?.owner;
      const work = owner?.kind === 'work' ? byWork.get(owner.workId) : undefined;
      const planId =
        permission?.planId ?? getRunPlanId(r) ?? (owner?.kind === 'plan' ? owner.planId : work?.planId);
      const nodeId = permission?.planNodeId ?? r.planNodeId ?? work?.planNodeId;
      if (planId)
        return {
          kind: 'plan',
          planId,
          runId: r.id,
          leaseId,
          branch: true,
          ...(nodeId ? { nodeId } : {}),
          ...(work ? { workId: work.id } : {}),
        };
      if (owner?.kind === 'work') return { kind: 'work', workId: owner.workId, leaseId, runId: r.id };
      return undefined;
    }
    if (r.origin.kind === 'work') {
      const w = byWork.get(r.origin.workId);
      if (w) return workTarget(w);
    }
    const planId = getRunPlanId(r);
    if (planId)
      return {
        kind: 'plan',
        planId,
        runId: r.id,
        ...(r.planNodeId ? { nodeId: r.planNodeId } : {}),
        ...(r.origin.kind === 'assistant' && makeAssistantNodeRunId(planId) === r.id
          ? { globalAssistant: true }
          : {}),
      };
    if (r.origin.kind === 'chat') return { kind: 'chat', runId: r.id };
    return undefined;
  };
  const add = (
    target: HomeTarget | undefined,
    row: Omit<HomeRow, 'target' | 'context'>,
    item?: InboxItem,
  ) => {
    if (!target || (target.kind === 'plan' && !live.has(target.planId))) return;
    attention.push({
      ...row,
      detail: summaryLine(row.detail, '打开查看处理详情'),
      context: context(target),
      target: item ? { ...target, item } : target,
    });
  };
  const blockedWorks = new Set<WorkId>();
  const blockedRuns = new Set<RunId>();
  for (const item of new Map(inbox.map((i) => [i.id, i])).values()) {
    const key = item.id;
    if (item.kind === 'gate') {
      const w = byWork.get(item.workId);
      if (!w || w.status === 'completed' || w.status === 'cancelled') continue;
      blockedWorks.add(w.id);
      add(
        workTarget(w),
        {
          key,
          label: '审批',
          title: item.workTitle,
          detail: [item.nodeName, summaryLine(item.summary, '请审核阶段交付物')].filter(Boolean).join(' · '),
        },
        item,
      );
    } else if (item.kind === 'permission') {
      const r = byRun.get(item.runId);
      if (!r && item.leaseId && item.planId) {
        add(
          {
            kind: 'plan',
            planId: item.planId,
            runId: item.runId,
            leaseId: item.leaseId,
            branch: true,
            ...(item.planNodeId ? { nodeId: item.planNodeId } : {}),
          },
          {
            key,
            label: '授权',
            title: byLease.get(item.leaseId)?.branchName ?? '解决分支冲突',
            detail: permissionSummary(item),
          },
          item,
        );
        continue;
      }
      if (!r || r.status === 'closed') continue;
      blockedRuns.add(r.id);
      if (r.origin.kind === 'work') blockedWorks.add(r.origin.workId);
      add(
        runTarget(r, item),
        {
          key,
          label: '授权',
          title: item.leaseId
            ? (r.planNodeTitle ?? byLease.get(item.leaseId)?.branchName ?? '解决分支冲突')
            : runTitle(r),
          detail: permissionSummary(item),
        },
        item,
      );
    } else {
      const target = {
        kind: 'plan',
        planId: asPlanId(item.planId),
        nodeId: asPlanNodeId(item.planNodeId),
      } as const;
      add(
        target,
        {
          key,
          label: '等待确认',
          title: item.kind === 'wait' ? item.label : item.title,
          detail:
            item.kind === 'wait'
              ? item.reason
              : item.id.startsWith('wish:')
                ? '打开许愿节点处理'
                : '请确认草稿或变更提议',
        },
        item,
      );
    }
  }
  const branches = new Set<string>();
  const branchNodes = new Set<string>();
  for (const lease of leases) {
    if (lease.status !== 'blocked' && lease.status !== 'conflict') continue;
    const owner = lease.owner;
    let target: HomeTarget | undefined;
    let title: string | undefined;
    if (owner.kind === 'plan') {
      target = { kind: 'plan', planId: owner.planId };
      title = live.get(owner.planId)?.title;
    } else if (owner.kind === 'work') {
      const w = byWork.get(owner.workId);
      if (w) {
        target = workTarget(w);
        title = w.title;
      }
    } else {
      const r = byRun.get(owner.runId);
      if (r) {
        target = runTarget(r);
        title = runTitle(r);
      }
    }
    if (!target) continue;
    branches.add(lease.id);
    if (target.kind === 'plan') {
      if (target.nodeId) branchNodes.add(`${target.planId}/${target.nodeId}`);
      target = { ...target, leaseId: lease.id, branch: true };
    }
    const detail =
      lease.status === 'conflict'
        ? `分支冲突${lease.conflictFiles?.length ? ` · ${lease.conflictFiles.length} 个文件` : ''}`
        : (lease.blockedError?.message ?? '合入受阻');
    if (target.kind === 'work') target = { ...target, leaseId: lease.id };
    add(target, {
      key: `lease/${lease.id}`,
      label: '异常',
      title: title ?? '分支合入',
      detail: [lease.branchName, summaryLine(detail, '请在分支面板查看合入详情')].filter(Boolean).join(' · '),
    });
  }
  const failures = new Set<WorkId>();
  for (const plan of live.values()) {
    for (const n of plan.attentionNodes ?? []) {
      const key = `${plan.id}/${n.nodeId}`;
      if (n.kind === 'merge-blocked' && ((n.leaseId && branches.has(n.leaseId)) || branchNodes.has(key)))
        continue;
      if (n.kind === 'failed' && n.workId) failures.add(n.workId);
      add(
        { kind: 'plan', planId: plan.id, nodeId: n.nodeId, branch: n.kind === 'merge-blocked' },
        { key, label: '异常', title: n.title, detail: n.reason },
      );
    }
  }
  const queued = new Set(
    leases
      .filter((l) => l.status === 'waiting_slot' && l.owner.kind === 'work')
      .flatMap((l) => (l.owner.kind === 'work' ? [l.owner.workId] : [])),
  );
  const executing = new Set<WorkId>();
  for (const r of runs) {
    if (r.origin.kind !== 'work' || r.status === 'closed') continue;
    if (r.lockWait) queued.add(r.origin.workId);
    else if (r.status === 'running') executing.add(r.origin.workId);
  }
  for (const w of works) {
    if (w.planId && !live.has(w.planId)) continue;
    const target = workTarget(w);
    if (w.status === 'failed' && !failures.has(w.id) && (!w.planId || !live.get(w.planId)?.attentionNodes))
      add(target, {
        key: w.id,
        label: '异常',
        title: w.title,
        detail: w.failureReason ?? '工作执行失败，请查看详情',
      });
    if (
      now === undefined ||
      w.status !== 'running' ||
      (blockedWorks.has(w.id) && !executing.has(w.id)) ||
      (w.planId && live.get(w.planId)?.status === 'paused')
    )
      continue;
    const waiting = queued.has(w.id) && !executing.has(w.id);
    const names = w.activeNodeNames;
    running.push({
      key: w.id,
      title: w.title,
      context: context(target),
      target,
      label: waiting ? '排队' : '运行',
      detail:
        (waiting ? '等待资源 · ' : '') +
        (names[0] ?? '执行中') +
        (names.length > 1 ? ` +${names.length - 1}` : ''),
      duration: duration(w),
    });
  }
  if (now === undefined) return { attention, running };
  for (const plan of live.values()) {
    for (const w of plan.activeWishes ?? []) {
      const target = { kind: 'plan', planId: plan.id, nodeId: w.nodeId } as const;
      running.push({
        key: `${plan.id}/${w.nodeId}`,
        title: w.title,
        context: context(target),
        target,
        label: '运行',
        detail: '许愿 · ' + w.state,
      });
    }
  }
  for (const r of runs) {
    if (
      r.origin.kind === 'work' ||
      blockedRuns.has(r.id) ||
      (r.status !== 'running' && !r.lockWait) ||
      r.status === 'closed' ||
      r.status === 'awaiting_permission'
    )
      continue;
    const target = runTarget(r);
    if (!target || (target.kind === 'plan' && live.get(target.planId)?.status !== 'active')) continue;
    const stage =
      r.origin.kind === 'lease'
        ? '正在解决分支冲突'
        : r.origin.kind === 'assistant'
          ? '规划助理'
          : target.kind === 'plan'
            ? [r.planNodeTitle ?? '对话节点', '生成中'].join(' · ')
            : '生成中';
    running.push({
      key: r.id,
      title: runTitle(r),
      context: context(target),
      label: r.lockWait ? '排队' : '运行',
      detail: r.lockWait ? '等待资源锁' : stage,
      duration: duration(r),
      target,
    });
  }
  return { attention, running };
}

export function resolveFocusNode<N extends CanvasNode>(
  plan: Pick<CanvasPlan, 'id'> & { readonly nodes: readonly N[] },
  focus: HomeFocus,
) {
  const root = plan.nodes.find((n) => n.kind === 'root')?.id;
  return plan.nodes.find((n) => {
    if (focus.nodeId) return n.id === focus.nodeId;
    if (focus.leaseId && n.kind === 'branch_merge' && n.sourceLeaseIds?.includes(focus.leaseId)) return true;
    if (focus.workId)
      return (
        (n.kind === 'work' && n.workId === focus.workId) ||
        (n.kind === 'join' && n.integrateWorkId === focus.workId)
      );
    if (focus.runId)
      return (
        (n.kind === 'run' && n.runId === focus.runId) ||
        makeAssistantNodeRunId(plan.id, n.id, root) === focus.runId
      );
    if (focus.leaseId) return 'leaseId' in n && n.leaseId === focus.leaseId;
    return false;
  });
}
