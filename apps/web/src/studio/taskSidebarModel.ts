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
import type { CanvasPlan } from '../components/canvas/canvasDisplayTypes.js';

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

export type UnifiedTaskItem =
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
    };

export interface StatusGroupedSidebar {
  readonly pinned: readonly UnifiedTaskItem[];
  readonly waiting: readonly UnifiedTaskItem[];
  readonly active: readonly UnifiedTaskItem[];
  readonly waitingRule: readonly UnifiedTaskItem[];
  readonly history: readonly UnifiedTaskItem[];
  readonly historyGroups: readonly {
    readonly key: 'today' | 'last7Days' | 'earlier';
    readonly label: string;
    readonly items: readonly UnifiedTaskItem[];
  }[];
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
  if (a.bucket === 'history') {
    const aTs = a.pinnedAtMs ?? a.sortTimestamp;
    const bTs = b.pinnedAtMs ?? b.sortTimestamp;
    if (bTs !== aTs) return bTs - aTs;
  }
  return compareUnifiedTasks(a, b);
}

function compareWorkspaceGroupTasks(a: UnifiedTaskItem, b: UnifiedTaskItem): number {
  const aTop = a.bucket === 'waiting' ? 0 : a.pinned ? 1 : 2;
  const bTop = b.bucket === 'waiting' ? 0 : b.pinned ? 1 : 2;
  if (aTop !== bTop) return aTop - bTop;
  if (aTop === 0) return compareUnifiedTasks(a, b);
  if (aTop === 1) return comparePinnedTasks(a, b);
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

export function buildUnifiedTaskItems(params: {
  readonly plans: readonly PlanSummary[];
  readonly works: readonly WorkSummary[];
  readonly runs: readonly RunSummary[];
  readonly inbox: readonly InboxItem[];
  readonly leases: readonly LeaseSummary[];
  readonly extraPlanWorkMap?: ReadonlyMap<string, string>;
  readonly extraPlanRunIds?: ReadonlySet<string>;
}): readonly UnifiedTaskItem[] {
  const { plans, works, runs, inbox, leases, extraPlanWorkMap, extraPlanRunIds } = params;

  const workToPlanId = new Map<string, string>();
  for (const w of works) {
    if (w.planId) {
      workToPlanId.set(w.id, w.planId);
    }
  }
  if (extraPlanWorkMap) {
    for (const [wid, cid] of extraPlanWorkMap) {
      if (!workToPlanId.has(wid)) {
        workToPlanId.set(wid, cid);
      }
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

    const nodeAndGateCount = Math.max(draftCount + waitCount + gateCount, c.pendingAttentionCount ?? 0);
    const attentionCount = isTerminal
      ? 0
      : Math.max(
          nodeAndGateCount + permCount + conflictLeaseCount + mergeLeaseCount,
          c.completion?.issues.filter((i) => i.attention).length ?? 0,
        );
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

    const attentionCount = wGateCount + wPermCount + wConflictLeaseCount + wMergeLeaseCount;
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
    const permCount = isTerminal
      ? 0
      : Math.max(permInboxCountByRun.get(r.id) ?? 0, r.status === 'awaiting_permission' ? 1 : 0);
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

  return items;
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

export function groupHistoryByRecency(
  items: readonly UnifiedTaskItem[],
  now = Date.now(),
): readonly {
  readonly key: 'today' | 'last7Days' | 'earlier';
  readonly label: string;
  readonly items: readonly UnifiedTaskItem[];
}[] {
  const startOfToday = new Date(now);
  startOfToday.setHours(0, 0, 0, 0);
  const todayMs = startOfToday.getTime();
  const sevenDaysMs = todayMs - 6 * 24 * 60 * 60 * 1000;

  const today: UnifiedTaskItem[] = [];
  const last7Days: UnifiedTaskItem[] = [];
  const earlier: UnifiedTaskItem[] = [];

  for (const item of items) {
    if (item.sortTimestamp >= todayMs) today.push(item);
    else if (item.sortTimestamp >= sevenDaysMs) last7Days.push(item);
    else earlier.push(item);
  }

  const out: {
    key: 'today' | 'last7Days' | 'earlier';
    label: string;
    items: readonly UnifiedTaskItem[];
  }[] = [];
  if (today.length > 0) out.push({ key: 'today', label: '今天', items: today });
  if (last7Days.length > 0) out.push({ key: 'last7Days', label: '近 7 天', items: last7Days });
  if (earlier.length > 0) out.push({ key: 'earlier', label: '更早', items: earlier });
  return out;
}

export function buildStatusGroupedSidebar(
  items: readonly UnifiedTaskItem[],
  opts: { readonly showCompleted: boolean; readonly now?: number },
): StatusGroupedSidebar {
  const pinned: UnifiedTaskItem[] = [];
  const waiting: UnifiedTaskItem[] = [];
  const active: UnifiedTaskItem[] = [];
  const waitingRule: UnifiedTaskItem[] = [];
  const historyAll: UnifiedTaskItem[] = [];
  let waitingTotalCount = 0;

  for (const item of items) {
    if (item.bucket === 'waiting') waitingTotalCount += 1;
    if (item.pinned && item.bucket !== 'waiting') {
      // Pinned items remain visible in Pinned section even when completed & showCompleted === false
      pinned.push(item);
      if (item.bucket === 'history') historyAll.push(item);
      continue;
    }
    if (item.bucket === 'waiting') waiting.push(item);
    else if (item.bucket === 'active') active.push(item);
    else if (item.bucket === 'waitingRule') waitingRule.push(item);
    else historyAll.push(item);
  }

  pinned.sort(comparePinnedTasks);
  waiting.sort(compareUnifiedTasks);
  active.sort(compareUnifiedTasks);
  waitingRule.sort(compareUnifiedTasks);
  historyAll.sort(compareUnifiedTasks);

  const visibleHistory = opts.showCompleted ? historyAll.filter((it) => !it.pinned) : [];

  return {
    pinned,
    waiting,
    active,
    waitingRule,
    history: visibleHistory,
    historyGroups: groupHistoryByRecency(visibleHistory, opts.now),
    historyTotalCount: historyAll.length,
    waitingTotalCount,
  };
}

export function buildWorkspaceGroupedSidebar(
  items: readonly UnifiedTaskItem[],
  workspaces: readonly WorkspaceConfig[],
  opts: { readonly showCompleted: boolean },
): WorkspaceGroupedSidebar {
  const waitingAll: UnifiedTaskItem[] = [];
  const byWs = new Map<WorkspaceId | '__global__', UnifiedTaskItem[]>();

  for (const ws of workspaces) {
    byWs.set(ws.id, []);
  }

  for (const item of items) {
    if (item.bucket === 'waiting') waitingAll.push(item);
    // Keep pinned completed items visible even when showCompleted === false
    if (item.bucket === 'history' && !item.pinned && !opts.showCompleted) {
      continue;
    }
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
