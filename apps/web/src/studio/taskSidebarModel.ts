import {
  getRunPlanId,
  getWorkspaceDisplayName,
  type InboxItem,
  isStandaloneChatRun,
  type LeaseSummary,
  type PlanId,
  type PlanSummary,
  type RunId,
  type RunOrigin,
  type RunSummary,
  type WorkId,
  type WorkSummary,
  type WorkspaceConfig,
  type WorkspaceId,
} from '@nan-studio/protocol';
import type { CanvasPlan } from '../components/canvas/display/canvasDisplayTypes.js';
import { attentionRows, type HomeTarget } from '../views/overview/overviewModel.js';

export type SidebarGroupBy = 'status' | 'workspace';

export const PLAN_STATUS_LABELS: Readonly<Record<PlanSummary['status'], string>> = {
  active: '推进中',
  paused: '已暂停',
  done: '已完成',
  cancelled: '已取消',
};

export const WORK_STATUS_LABELS: Readonly<Record<WorkSummary['status'], string>> = {
  draft: '草稿',
  running: '执行中',
  awaiting_approval: '待拍板',
  completed: '已完成',
  failed: '失败',
  cancelled: '已取消',
};

export interface SidebarPrefs {
  readonly groupBy: SidebarGroupBy;
  readonly showCompleted: boolean;
}

export const SIDEBAR_PREFS_STORAGE_KEY = 'nan-studio:sidebar-prefs:v1';

export const DEFAULT_SIDEBAR_PREFS: SidebarPrefs = {
  groupBy: 'status',
  showCompleted: false,
};

export function loadSidebarPrefs(): SidebarPrefs {
  if (typeof window === 'undefined') return DEFAULT_SIDEBAR_PREFS;
  try {
    const raw = window.localStorage.getItem(SIDEBAR_PREFS_STORAGE_KEY);
    if (!raw) return DEFAULT_SIDEBAR_PREFS;
    const parsed = JSON.parse(raw) as Partial<SidebarPrefs> | null;
    if (!parsed || typeof parsed !== 'object') return DEFAULT_SIDEBAR_PREFS;
    return {
      groupBy: parsed.groupBy === 'workspace' ? 'workspace' : 'status',
      showCompleted: parsed.showCompleted === true,
    };
  } catch {
    return DEFAULT_SIDEBAR_PREFS;
  }
}

export function saveSidebarPrefs(prefs: SidebarPrefs): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(SIDEBAR_PREFS_STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // ignore storage quota errors
  }
}

export type TaskStatusBucket = 'waiting' | 'active' | 'waitingRule' | 'history';

export type UnifiedTaskKind = 'plan' | 'work' | 'chat';

export interface TaskAction {
  readonly reason: string;
  readonly name?: string;
  readonly target?: HomeTarget;
  readonly failure?: boolean;
}

export type UnifiedTaskItem = { readonly actions: readonly TaskAction[] } & (
  | {
      readonly kind: 'plan';
      readonly id: PlanId;
      readonly key: string;
      readonly title: string;
      readonly workspaceId?: WorkspaceId;
      readonly pinned: boolean;
      readonly pinnedAtMs?: number;
      readonly tags: readonly string[];
      readonly bucket: TaskStatusBucket;
      readonly statusLabel: string;
      readonly attentionText?: string;
      readonly attentionCount: number;
      readonly sortTimestamp: number;
      readonly updatedAtMs: number;
      readonly summary: PlanSummary;
    }
  | {
      readonly kind: 'work';
      readonly id: WorkId;
      readonly key: string;
      readonly title: string;
      readonly workspaceId?: WorkspaceId;
      readonly pinned: boolean;
      readonly pinnedAtMs?: number;
      readonly tags: readonly string[];
      readonly bucket: TaskStatusBucket;
      readonly statusLabel: string;
      readonly attentionText?: string;
      readonly attentionCount: number;
      readonly sortTimestamp: number;
      readonly updatedAtMs: number;
      readonly summary: WorkSummary;
    }
  | {
      readonly kind: 'chat';
      readonly id: RunId;
      readonly key: string;
      readonly title: string;
      readonly workspaceId?: WorkspaceId;
      readonly pinned: boolean;
      readonly pinnedAtMs?: number;
      readonly tags: readonly string[];
      readonly bucket: TaskStatusBucket;
      readonly statusLabel: string;
      readonly attentionText?: string;
      readonly attentionCount: number;
      readonly sortTimestamp: number;
      readonly updatedAtMs: number;
      readonly summary: RunSummary;
    }
);

export interface StatusGroupedSidebar {
  readonly pinned: readonly UnifiedTaskItem[];
  readonly waiting: readonly UnifiedTaskItem[];
  readonly active: readonly UnifiedTaskItem[];
  readonly waitingRule: readonly UnifiedTaskItem[];
  readonly history: readonly UnifiedTaskItem[];
  readonly historyTotalCount: number;
  readonly waitingTotalCount: number;
}

export interface WorkspaceSidebarGroup {
  readonly workspaceId: WorkspaceId | '__global__';
  readonly displayName: string;
  readonly workspace?: WorkspaceConfig;
  readonly hasWaiting: boolean;
  readonly waitingCount: number;
  readonly items: readonly UnifiedTaskItem[];
}

export interface WorkspaceGroupedSidebar {
  readonly waitingAll: readonly UnifiedTaskItem[];
  readonly groups: readonly WorkspaceSidebarGroup[];
  readonly waitingTotalCount: number;
}

function getBucketRank(bucket: TaskStatusBucket): number {
  if (bucket === 'waiting') return 0;
  if (bucket === 'active') return 1;
  if (bucket === 'waitingRule') return 2;
  return 3;
}

export function compareUnifiedTasks(a: UnifiedTaskItem, b: UnifiedTaskItem): number {
  if (b.sortTimestamp !== a.sortTimestamp) return b.sortTimestamp - a.sortTimestamp;
  if (b.updatedAtMs !== a.updatedAtMs) return b.updatedAtMs - a.updatedAtMs;
  return a.key.localeCompare(b.key);
}

function comparePinnedTasks(a: UnifiedTaskItem, b: UnifiedTaskItem): number {
  const tierDiff = getBucketRank(a.bucket) - getBucketRank(b.bucket);
  if (tierDiff !== 0) return tierDiff;
  return compareUnifiedTasks(a, b);
}

function compareWorkspaceGroupTasks(a: UnifiedTaskItem, b: UnifiedTaskItem): number {
  if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
  if (a.pinned) return comparePinnedTasks(a, b);
  const rankDiff = getBucketRank(a.bucket) - getBucketRank(b.bucket);
  if (rankDiff !== 0) return rankDiff;
  return compareUnifiedTasks(a, b);
}

export function buildPlanRunIdSet(activePlan: CanvasPlan | null | undefined): ReadonlySet<string> {
  const set = new Set<string>();
  if (!activePlan) return set;
  for (const node of activePlan.nodes) {
    if (node.kind === 'run' && node.runId) {
      set.add(node.runId);
    }
  }
  return set;
}

export function buildPlanWorkLinkMap(activePlan: CanvasPlan | null | undefined): ReadonlyMap<string, string> {
  const map = new Map<string, string>();
  if (!activePlan) return map;
  for (const wid of activePlan.workIds) {
    map.set(wid, activePlan.id);
  }
  for (const node of activePlan.nodes) {
    if (node.kind === 'work' && node.workId) {
      map.set(node.workId, activePlan.id);
    } else if (node.kind === 'join' && node.integrateWorkId) {
      map.set(node.integrateWorkId, activePlan.id);
    }
  }
  return map;
}

function isLeaseConflictOrBlocked(lease: LeaseSummary): boolean {
  return lease.status === 'conflict' || lease.status === 'blocked';
}

function hasWorkLeasePendingChanges(lease: LeaseSummary): boolean {
  if (lease.ahead === undefined && lease.dirty === undefined) return true;
  return (lease.ahead ?? 0) > 0 || lease.dirty === true;
}

function isWorkLeaseMergeable(lease: LeaseSummary, workStatus: WorkSummary['status']): boolean {
  return lease.status === 'mounted' && workStatus === 'completed' && hasWorkLeasePendingChanges(lease);
}

function isPlanLeaseMergeable(lease: LeaseSummary): boolean {
  return lease.status === 'mounted' && ((lease.ahead ?? 0) > 0 || lease.dirty === true);
}

interface TaskSources {
  readonly plans: readonly PlanSummary[];
  readonly works: readonly WorkSummary[];
  readonly runs: readonly RunSummary[];
  readonly inbox: readonly InboxItem[];
  readonly leases: readonly LeaseSummary[];
  readonly extraPlanWorkMap?: ReadonlyMap<string, string>;
  readonly extraPlanRunIds?: ReadonlySet<string>;
}

function collectActions(sources: TaskSources) {
  const result = new Map<string, TaskAction[]>();
  const actionsFor = (key: string) => {
    const actions = result.get(key) ?? [];
    result.set(key, actions);
    return actions;
  };
  const workMap = new Map(sources.works.map((w) => [w.id, w]));
  const withReport = new Set(sources.plans.filter((p) => p.completion).map((p) => p.id));
  const leaseMap = new Map(sources.leases.map((l) => [l.id, l]));
  for (const row of attentionRows(sources)) {
    const t = row.target;
    const key =
      t.kind === 'plan' ? 'plan:' + t.planId : t.kind === 'work' ? 'work:' + t.workId : 'chat:' + t.runId;
    const lease = t.kind !== 'chat' && t.leaseId ? leaseMap.get(t.leaseId) : undefined;
    const reason = t.item
      ? t.item.id.startsWith('wish:')
        ? '许愿等你处理'
        : { gate: '待审批', permission: '待授权', wait: '等待交付', draft: '草稿待确认' }[t.item.kind]
      : lease?.status === 'blocked'
        ? '合入受阻'
        : lease || (t.kind === 'plan' && t.branch)
          ? '分支冲突'
          : '执行失败';
    actionsFor(key).push({
      name: lease?.branchName || row.title,
      reason,
      target: t,
      failure: row.label === '异常',
    });
  }
  for (const p of sources.plans) {
    if (p.status === 'done' || p.status === 'cancelled' || p.importedMode === 'feedback') continue;
    const actions = actionsFor('plan:' + p.id);
    // A completion issue is often a second description of an inbox item or failed node.
    const matched = new Set<TaskAction>();
    for (const issue of p.completion?.issues ?? []) {
      if (!issue.attention) continue;
      const [label, branch] = issue.reason.split(' · ');
      const reason = label || '待处理';
      const known = actions.find((a) => {
        const t = a.target;
        if (t?.kind !== 'plan') return false;
        if (reason === '待授权') return a.reason === reason;
        if (matched.has(a)) return false;
        if (issue.nodeId && t.nodeId === issue.nodeId)
          return a.reason === reason || (a.failure && (issue.branch || reason === '待补交'));
        if (issue.branch && t.branch && !t.item)
          return !branch || branch.split(' → ')[0] === a.name || !t.leaseId;
        return !issue.nodeId && a.reason === reason;
      });
      if (known) {
        matched.add(known);
        continue;
      }
      actions.push({
        reason,
        failure: /失败|冲突|受阻/.test(reason),
        ...(branch ? { name: branch } : {}),
        ...(issue.nodeId || issue.branch
          ? {
              target: {
                kind: 'plan',
                planId: p.id,
                ...(issue.nodeId ? { nodeId: issue.nodeId } : {}),
                ...(issue.branch ? { branch: true } : {}),
              },
            }
          : {}),
      });
    }
  }
  for (const l of sources.leases) {
    const owner = l.owner;
    if (owner.kind === 'run') continue;
    const work = owner.kind === 'work' ? workMap.get(owner.workId) : undefined;
    const planId = owner.kind === 'plan' ? owner.planId : work?.planId;
    if (work ? !isWorkLeaseMergeable(l, work.status) : !isPlanLeaseMergeable(l)) continue;
    if (planId && withReport.has(planId)) continue;
    const target: HomeTarget | undefined = planId
      ? {
          kind: 'plan',
          planId,
          leaseId: l.id,
          branch: true,
          ...(work?.planNodeId ? { nodeId: work.planNodeId } : {}),
        }
      : work
        ? { kind: 'work', workId: work.id, leaseId: l.id }
        : undefined;
    if (target)
      actionsFor(planId ? 'plan:' + planId : 'work:' + work?.id).push({
        reason: '分支待合并',
        name: l.branchName || '工作分支',
        target,
      });
  }
  for (const actions of result.values()) actions.sort((a, b) => Number(!!b.failure) - Number(!!a.failure));
  return result;
}

export function buildUnifiedTaskItems(params: TaskSources): readonly UnifiedTaskItem[] {
  const { extraPlanWorkMap, extraPlanRunIds } = params;
  const plans = [...new Map(params.plans.map((p) => [p.id, p])).values()];
  const works = params.works.map((w) => {
    const planId = extraPlanWorkMap?.get(w.id);
    return !w.planId && planId ? { ...w, planId: planId as PlanId } : w;
  });
  const { runs } = params;
  const leases = [...new Map(params.leases.map((l) => [l.id, l])).values()];
  const inbox = [...new Map(params.inbox.map((i) => [i.id, i])).values()];
  const actionsByKey = collectActions({ plans, works, runs, leases, inbox });

  const workToPlanId = new Map<string, string>();
  for (const w of works) {
    if (w.planId) {
      workToPlanId.set(w.id, w.planId);
    }
  }
  const planDraftInboxCounts = new Map<string, number>();
  const planWaitInboxCounts = new Map<string, number>();
  const gateInboxCountByWork = new Map<string, number>();
  const permInboxCountByRun = new Map<string, number>();
  for (const item of inbox) {
    if (item.kind === 'draft') {
      planDraftInboxCounts.set(item.planId, (planDraftInboxCounts.get(item.planId) ?? 0) + 1);
    } else if (item.kind === 'wait') {
      planWaitInboxCounts.set(item.planId, (planWaitInboxCounts.get(item.planId) ?? 0) + 1);
    } else if (item.kind === 'gate') {
      gateInboxCountByWork.set(item.workId, (gateInboxCountByWork.get(item.workId) ?? 0) + 1);
    } else if (item.kind === 'permission') {
      permInboxCountByRun.set(item.runId, (permInboxCountByRun.get(item.runId) ?? 0) + 1);
    }
  }

  const leasesByWork = new Map<string, LeaseSummary[]>();
  const leasesByPlan = new Map<string, LeaseSummary[]>();
  for (const l of leases) {
    if (l.owner.kind === 'work') {
      const list = leasesByWork.get(l.owner.workId);
      if (list) list.push(l);
      else leasesByWork.set(l.owner.workId, [l]);
    } else if (l.owner.kind === 'plan') {
      const list = leasesByPlan.get(l.owner.planId);
      if (list) list.push(l);
      else leasesByPlan.set(l.owner.planId, [l]);
    }
  }

  const planPermCount = new Map<string, number>();
  const workPermCount = new Map<string, number>();
  for (const r of runs) {
    const runPermCount =
      r.status === 'closed'
        ? 0
        : Math.max(permInboxCountByRun.get(r.id) ?? 0, r.status === 'awaiting_permission' ? 1 : 0);
    if (runPermCount <= 0) continue;
    const ownedPlanId = getRunPlanId(r);
    if (r.origin.kind === 'work') {
      const cid = workToPlanId.get(r.origin.workId);
      if (cid) {
        planPermCount.set(cid, (planPermCount.get(cid) ?? 0) + runPermCount);
      } else {
        workPermCount.set(r.origin.workId, (workPermCount.get(r.origin.workId) ?? 0) + runPermCount);
      }
    } else if (ownedPlanId) {
      planPermCount.set(ownedPlanId, (planPermCount.get(ownedPlanId) ?? 0) + runPermCount);
    }
  }

  // Index child works belonging to Plans so Plan surfaces child gates/permissions/mergeable leases
  // as aggregated Plan attention, while excluding child Works from top-level lists.
  const planGateCount = new Map<string, number>();
  const planConflictLeaseCount = new Map<string, number>();
  const planMergeLeaseCount = new Map<string, number>();
  const planHasActiveChildWork = new Set<string>();
  for (const w of works) {
    const cid = workToPlanId.get(w.id);
    if (!cid) continue;
    const isWorkTerminal = w.status === 'completed' || w.status === 'cancelled' || w.status === 'failed';
    if (!isWorkTerminal) {
      planHasActiveChildWork.add(cid);
    }
    const wGateCount = isWorkTerminal
      ? 0
      : (gateInboxCountByWork.get(w.id) ?? (w.status === 'awaiting_approval' ? 1 : 0));
    if (wGateCount > 0) {
      planGateCount.set(cid, (planGateCount.get(cid) ?? 0) + wGateCount);
    }
    const workLeases = leasesByWork.get(w.id) ?? [];
    for (const l of workLeases) {
      if (isLeaseConflictOrBlocked(l)) {
        planConflictLeaseCount.set(cid, (planConflictLeaseCount.get(cid) ?? 0) + 1);
      } else if (isWorkLeaseMergeable(l, w.status)) {
        planMergeLeaseCount.set(cid, (planMergeLeaseCount.get(cid) ?? 0) + 1);
      }
    }
  }

  const items: UnifiedTaskItem[] = [];

  for (const c of plans) {
    const isTerminal = c.status === 'done' || c.status === 'cancelled';

    const draftCount = Math.max(c.draftCount, planDraftInboxCounts.get(c.id) ?? 0);
    const waitCount = planWaitInboxCounts.get(c.id) ?? 0;
    const gateCount = planGateCount.get(c.id) ?? 0;
    const permCount = planPermCount.get(c.id) ?? 0;

    const planOwnLeases = leasesByPlan.get(c.id) ?? [];
    const hasActiveChildWork = planHasActiveChildWork.has(c.id);
    let ownConflictLeaseCount = 0;
    let ownMergeLeaseCount = 0;
    for (const l of planOwnLeases) {
      if (isLeaseConflictOrBlocked(l)) {
        ownConflictLeaseCount += 1;
      } else if (!hasActiveChildWork && isPlanLeaseMergeable(l)) {
        ownMergeLeaseCount += 1;
      }
    }
    const conflictLeaseCount = (planConflictLeaseCount.get(c.id) ?? 0) + ownConflictLeaseCount;
    const mergeLeaseCount = (planMergeLeaseCount.get(c.id) ?? 0) + ownMergeLeaseCount;

    const actions = (actionsByKey.get('plan:' + c.id) ?? []).filter(
      (a) => a.reason !== '分支待合并' || mergeLeaseCount > 0,
    );
    const nodeAndGateCount = Math.max(draftCount + waitCount + gateCount, c.pendingAttentionCount ?? 0);
    const attentionCount =
      isTerminal || c.importedMode === 'feedback'
        ? 0
        : Math.max(nodeAndGateCount + permCount + conflictLeaseCount + mergeLeaseCount, actions.length);
    const hasAttention = !isTerminal && attentionCount > 0;
    const bucket: TaskStatusBucket = isTerminal
      ? 'history'
      : hasAttention
        ? 'waiting'
        : c.status === 'paused'
          ? 'waitingRule'
          : 'active';

    const statusLabel = hasAttention ? '待处理' : PLAN_STATUS_LABELS[c.status];

    const attentionSegments: string[] = [];
    if (draftCount > 0) attentionSegments.push(`${draftCount} 个草稿待确认`);
    if (waitCount > 0) attentionSegments.push(`${waitCount} 项等待交付`);
    if (gateCount > 0) attentionSegments.push(`${gateCount} 项门禁待审批`);
    if (permCount > 0) attentionSegments.push(`${permCount} 项授权待确认`);
    if (conflictLeaseCount > 0) attentionSegments.push(`${conflictLeaseCount} 个分支冲突/受阻`);
    if (mergeLeaseCount > 0) attentionSegments.push(`${mergeLeaseCount} 个分支待合并`);
    const attentionText = hasAttention
      ? (c.completion?.issues.find((i) => i.attention)?.reason ??
        (attentionSegments.length > 0 ? attentionSegments.join(' · ') : '待处理节点'))
      : undefined;

    items.push({
      kind: 'plan',
      actions: attentionCount ? actions : [],
      id: c.id,
      key: `plan:${c.id}`,
      title: c.title || c.id,
      ...(c.workspaceId !== undefined ? { workspaceId: c.workspaceId } : {}),
      pinned: Boolean(c.pinned),
      ...(c.pinnedAtMs !== undefined ? { pinnedAtMs: c.pinnedAtMs } : {}),
      tags: c.tags ?? [],
      bucket,
      statusLabel,
      ...(attentionText ? { attentionText } : {}),
      attentionCount,
      sortTimestamp: c.updatedAtMs,
      updatedAtMs: c.updatedAtMs,
      summary: c,
    });
  }

  for (const w of works) {
    // Child works inside a Plan must NEVER appear in top-level work/sidebar lists
    if (workToPlanId.has(w.id)) continue;

    const isTerminal = w.status === 'completed' || w.status === 'cancelled' || w.status === 'failed';
    const wGateCount = isTerminal
      ? 0
      : (gateInboxCountByWork.get(w.id) ?? (w.status === 'awaiting_approval' ? 1 : 0));
    const wPermCount = isTerminal ? 0 : (workPermCount.get(w.id) ?? 0);

    const workLeases = leasesByWork.get(w.id) ?? [];
    let wConflictLeaseCount = 0;
    let wMergeLeaseCount = 0;
    for (const l of workLeases) {
      if (isLeaseConflictOrBlocked(l)) {
        wConflictLeaseCount += 1;
      } else if (isWorkLeaseMergeable(l, w.status)) {
        wMergeLeaseCount += 1;
      }
    }

    const actions = actionsByKey.get('work:' + w.id) ?? [];
    const attentionCount = Math.max(
      actions.length,
      wGateCount + wPermCount + wConflictLeaseCount + wMergeLeaseCount,
    );
    const hasAttention = attentionCount > 0;
    const bucket: TaskStatusBucket = hasAttention
      ? 'waiting'
      : isTerminal
        ? 'history'
        : w.status === 'draft'
          ? 'waitingRule'
          : 'active';

    const statusLabel = hasAttention
      ? wPermCount > 0 && wGateCount === 0 && wConflictLeaseCount === 0
        ? '待授权'
        : '待拍板'
      : WORK_STATUS_LABELS[w.status];

    const attentionText = hasAttention
      ? wPermCount > 0 && wGateCount === 0 && wConflictLeaseCount === 0
        ? '等待权限确认'
        : wConflictLeaseCount > 0 && wGateCount === 0
          ? '分支冲突/受阻'
          : wGateCount > 0
            ? w.activeNodeNames[0]
              ? `门禁：${w.activeNodeNames[0]}`
              : '待门禁审批'
            : '分支待合并'
      : w.activeNodeNames[0]
        ? `当前: ${w.activeNodeNames[0]}`
        : undefined;

    items.push({
      kind: 'work',
      actions,
      id: w.id,
      key: `work:${w.id}`,
      title: w.title || w.id,
      ...(w.workspaceId !== undefined ? { workspaceId: w.workspaceId } : {}),
      pinned: Boolean(w.pinned),
      ...(w.pinnedAtMs !== undefined ? { pinnedAtMs: w.pinnedAtMs } : {}),
      tags: w.tags ?? [],
      bucket,
      statusLabel,
      ...(attentionText ? { attentionText } : {}),
      attentionCount,
      sortTimestamp: w.updatedAtMs,
      updatedAtMs: w.updatedAtMs,
      summary: w,
    });
  }

  for (const r of runs) {
    if (r.origin.kind !== 'chat' || !isStandaloneChatRun(r)) continue;
    if (extraPlanRunIds?.has(r.id)) continue;
    const isTerminal = r.status === 'closed';
    const actions = actionsByKey.get('chat:' + r.id) ?? [];
    const permCount = isTerminal
      ? 0
      : Math.max(
          actions.length,
          permInboxCountByRun.get(r.id) ?? 0,
          r.status === 'awaiting_permission' ? 1 : 0,
        );
    const hasAttention = !isTerminal && permCount > 0;
    const bucket: TaskStatusBucket = isTerminal
      ? 'history'
      : hasAttention
        ? 'waiting'
        : r.status === 'running'
          ? 'active'
          : 'waitingRule';

    const statusLabel =
      r.status === 'closed'
        ? '已关闭'
        : hasAttention
          ? '待授权'
          : r.status === 'running'
            ? '回复中'
            : `${r.turnCount} 轮`;

    const sortTimestamp = r.lastReplyAtMs ?? r.updatedAtMs;
    items.push({
      kind: 'chat',
      actions,
      id: r.id,
      key: `chat:${r.id}`,
      title: r.title || r.id,
      workspaceId: r.origin.workspaceId,
      pinned: Boolean(r.pinned),
      ...(r.pinnedAtMs !== undefined ? { pinnedAtMs: r.pinnedAtMs } : {}),
      tags: r.tags ?? [],
      bucket,
      statusLabel,
      ...(hasAttention ? { attentionText: '等待权限确认' } : {}),
      attentionCount: permCount,
      sortTimestamp,
      updatedAtMs: r.updatedAtMs,
      summary: r,
    });
  }

  return [...new Map(items.map((i) => [i.key, i])).values()];
}

export function collectUnifiedTags(
  items: readonly UnifiedTaskItem[],
): readonly { readonly tag: string; readonly count: number }[] {
  const counts = new Map<string, { tag: string; count: number }>();
  for (const item of items) {
    const seen = new Set<string>();
    for (const raw of item.tags) {
      const clean = raw.trim();
      if (!clean) continue;
      const key = clean.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      const ex = counts.get(key);
      if (ex) ex.count += 1;
      else counts.set(key, { tag: clean, count: 1 });
    }
  }
  return [...counts.values()].sort((a, b) => {
    if (b.count !== a.count) return b.count - a.count;
    return a.tag.localeCompare(b.tag, 'zh-Hans-CN');
  });
}

export function filterTasksByTag(
  items: readonly UnifiedTaskItem[],
  selectedTag: string,
): readonly UnifiedTaskItem[] {
  const needle = selectedTag.trim().toLowerCase();
  if (!needle) return items;
  return items.filter((it) => it.tags.some((t) => t.toLowerCase() === needle));
}

export function buildStatusGroupedSidebar(
  items: readonly UnifiedTaskItem[],
  opts: { readonly showCompleted: boolean },
): StatusGroupedSidebar {
  const pinned: UnifiedTaskItem[] = [];
  const waiting: UnifiedTaskItem[] = [];
  const active: UnifiedTaskItem[] = [];
  const waitingRule: UnifiedTaskItem[] = [];
  const historyAll: UnifiedTaskItem[] = [];
  let waitingTotalCount = 0;

  for (const item of items) {
    if (item.bucket === 'waiting') waitingTotalCount += 1;
    if (item.bucket === 'history') historyAll.push(item);
    else if (item.pinned) pinned.push(item);
    else if (item.bucket === 'waiting') waiting.push(item);
    else if (item.bucket === 'active') active.push(item);
    else if (item.bucket === 'waitingRule') waitingRule.push(item);
  }

  pinned.sort(comparePinnedTasks);
  waiting.sort(compareUnifiedTasks);
  active.sort(compareUnifiedTasks);
  waitingRule.sort(compareUnifiedTasks);
  historyAll.sort((a, b) => b.sortTimestamp - a.sortTimestamp);

  const visibleHistory = opts.showCompleted ? historyAll : [];

  return {
    pinned,
    waiting,
    active,
    waitingRule,
    history: visibleHistory,

    historyTotalCount: historyAll.length,
    waitingTotalCount,
  };
}

export function buildWorkspaceGroupedSidebar(
  items: readonly UnifiedTaskItem[],
  workspaces: readonly WorkspaceConfig[],
): WorkspaceGroupedSidebar {
  const waitingAll: UnifiedTaskItem[] = [];
  const byWs = new Map<WorkspaceId | '__global__', UnifiedTaskItem[]>();

  for (const ws of workspaces) {
    byWs.set(ws.id, []);
  }

  for (const item of items) {
    if (item.bucket === 'waiting') waitingAll.push(item);
    if (item.bucket === 'history') continue;
    const key: WorkspaceId | '__global__' =
      item.workspaceId && byWs.has(item.workspaceId) ? item.workspaceId : '__global__';
    const list = byWs.get(key) ?? [];
    list.push(item);
    byWs.set(key, list);
  }

  waitingAll.sort(compareUnifiedTasks);

  const groups: WorkspaceSidebarGroup[] = [];
  for (const ws of workspaces) {
    const wsItems = [...(byWs.get(ws.id) ?? [])].sort(compareWorkspaceGroupTasks);
    const waitingCount = wsItems.filter((i) => i.bucket === 'waiting').length;
    groups.push({
      workspaceId: ws.id,
      displayName: getWorkspaceDisplayName(ws),
      workspace: ws,
      hasWaiting: waitingCount > 0,
      waitingCount,
      items: wsItems,
    });
  }

  const globalItems = [...(byWs.get('__global__') ?? [])].sort(compareWorkspaceGroupTasks);
  if (globalItems.length > 0) {
    const waitingCount = globalItems.filter((i) => i.bucket === 'waiting').length;
    groups.push({
      workspaceId: '__global__',
      displayName: '全局 / 未绑定工作区',
      hasWaiting: waitingCount > 0,
      waitingCount,
      items: globalItems,
    });
  }

  // Hoist workspaces that have waiting tasks to the top, preserving configured order otherwise
  groups.sort((a, b) => {
    if (a.hasWaiting !== b.hasWaiting) return a.hasWaiting ? -1 : 1;
    if (b.waitingCount !== a.waitingCount) return b.waitingCount - a.waitingCount;
    return 0;
  });

  return {
    waitingAll,
    groups,
    waitingTotalCount: waitingAll.length,
  };
}

export type ChatSelectionResolution =
  | { readonly kind: 'keep-chat'; readonly runId: RunId }
  | { readonly kind: 'redirect-plan'; readonly planId: PlanId; readonly fallbackRunId: RunId | null }
  | { readonly kind: 'fallback-chat'; readonly runId: RunId | null };

/** Resolve whether a requested chat run ID is a standalone chat or must redirect to its owning Plan. */
export function resolveChatSelection(
  runs: readonly RunSummary[],
  candidateRunId: RunId | null,
): ChatSelectionResolution {
  const firstStandaloneId = runs.find(isStandaloneChatRun)?.id ?? null;
  if (!candidateRunId) {
    return { kind: 'fallback-chat', runId: firstStandaloneId };
  }
  const target = runs.find((r) => r.id === candidateRunId);
  if (!target) {
    return { kind: 'fallback-chat', runId: firstStandaloneId };
  }
  if (!isStandaloneChatRun(target)) {
    const owningPlanId = getRunPlanId(target);
    if (owningPlanId) {
      return { kind: 'redirect-plan', planId: owningPlanId, fallbackRunId: firstStandaloneId };
    }
    return { kind: 'fallback-chat', runId: firstStandaloneId };
  }
  return { kind: 'keep-chat', runId: target.id };
}

/** Guard async RunState detail responses against stale sequences, mismatched run IDs, and non-standalone runs. */
export function shouldApplyRunDetailResponse(opts: {
  readonly seq: number;
  readonly currentSeq: number;
  readonly targetRunId: RunId | null;
  readonly fetchedRun: { readonly id: RunId; readonly origin: RunOrigin; readonly planId?: PlanId };
}): boolean {
  if (opts.seq !== opts.currentSeq) return false;
  if (!opts.targetRunId || opts.fetchedRun.id !== opts.targetRunId) return false;
  return isStandaloneChatRun(opts.fetchedRun);
}
