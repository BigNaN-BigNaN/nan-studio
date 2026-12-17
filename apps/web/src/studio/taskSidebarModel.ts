import {
  type CaseId,
  type CaseSummary,
  getWorkspaceDisplayName,
  type InboxItem,
  type LeaseSummary,
  type RunId,
  type RunSummary,
  type WorkId,
  type WorkSummary,
  type WorkspaceConfig,
  type WorkspaceId,
} from '@nan-studio/protocol';

export type SidebarGroupBy = 'status' | 'workspace';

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

export type UnifiedTaskKind = 'case' | 'work' | 'chat';

export type UnifiedTaskItem =
  | {
      readonly kind: 'case';
      readonly id: CaseId;
      readonly key: string;
      readonly title: string;
      readonly workspaceId?: WorkspaceId;
      readonly pinned: boolean;
      readonly pinnedAtMs?: number;
      readonly tags: readonly string[];
      readonly bucket: TaskStatusBucket;
      readonly statusLabel: string;
      readonly attentionText?: string;
      readonly sortTimestamp: number;
      readonly updatedAtMs: number;
      readonly summary: CaseSummary;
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

export function buildUnifiedTaskItems(params: {
  readonly cases: readonly CaseSummary[];
  readonly works: readonly WorkSummary[];
  readonly runs: readonly RunSummary[];
  readonly inbox: readonly InboxItem[];
  readonly leases: readonly LeaseSummary[];
}): readonly UnifiedTaskItem[] {
  const { cases, works, runs, inbox, leases } = params;

  const caseInboxIds = new Set<string>();
  const gateWorkIds = new Set<string>();
  const permRunIds = new Set<string>();
  for (const item of inbox) {
    if (item.kind === 'wait' || item.kind === 'draft') {
      caseInboxIds.add(item.caseId);
    } else if (item.kind === 'gate') {
      gateWorkIds.add(item.workId);
    } else if (item.kind === 'permission') {
      permRunIds.add(item.runId);
    }
  }

  const mountedLeaseWorkIds = new Set<string>();
  for (const l of leases) {
    if (l.status === 'mounted' && l.owner.kind === 'work') {
      mountedLeaseWorkIds.add(l.owner.workId);
    }
  }

  // Index child works belonging to Cases so Case surfaces child gates/mounted leases as Case attention,
  // while strictly excluding child Works from top-level sidebar list items.
  const childWorkGateCaseCounts = new Map<string, number>();
  const childWorkLeaseCaseCounts = new Map<string, number>();
  const childWorkAttentionCaseIds = new Set<string>();
  for (const w of works) {
    if (!w.caseId) continue;
    const hasGate = w.status === 'awaiting_approval' || gateWorkIds.has(w.id);
    const hasMountedLease = mountedLeaseWorkIds.has(w.id);
    if (hasGate) {
      childWorkGateCaseCounts.set(w.caseId, (childWorkGateCaseCounts.get(w.caseId) ?? 0) + 1);
      childWorkAttentionCaseIds.add(w.caseId);
    }
    if (hasMountedLease) {
      childWorkLeaseCaseCounts.set(w.caseId, (childWorkLeaseCaseCounts.get(w.caseId) ?? 0) + 1);
      childWorkAttentionCaseIds.add(w.caseId);
    }
  }

  const items: UnifiedTaskItem[] = [];

  for (const c of cases) {
    const isTerminal = c.status === 'done' || c.status === 'cancelled';
    const gateCount = childWorkGateCaseCounts.get(c.id) ?? 0;
    const leaseCount = childWorkLeaseCaseCounts.get(c.id) ?? 0;
    const hasAttention =
      !isTerminal &&
      ((c.pendingAttentionCount ?? 0) > 0 ||
        c.draftCount > 0 ||
        caseInboxIds.has(c.id) ||
        childWorkAttentionCaseIds.has(c.id));
    const bucket: TaskStatusBucket = isTerminal
      ? 'history'
      : hasAttention
        ? 'waiting'
        : c.status === 'paused'
          ? 'waitingRule'
          : 'active';

    const statusLabel =
      c.status === 'done'
        ? '已完成'
        : c.status === 'cancelled'
          ? '已取消'
          : hasAttention
            ? '待处理'
            : c.status === 'paused'
              ? '已暂停'
              : '推进中';

    const attentionText = hasAttention
      ? c.draftCount > 0
        ? `${c.draftCount} 个草稿待确认`
        : gateCount > 0
          ? `${gateCount} 项门禁待审批`
          : leaseCount > 0
            ? `${leaseCount} 路变更待合回/释放`
            : '待处理节点'
      : undefined;

    items.push({
      kind: 'case',
      id: c.id,
      key: `case:${c.id}`,
      title: c.title || c.id,
      ...(c.workspaceId !== undefined ? { workspaceId: c.workspaceId } : {}),
      pinned: Boolean(c.pinned),
      ...(c.pinnedAtMs !== undefined ? { pinnedAtMs: c.pinnedAtMs } : {}),
      tags: c.tags ?? [],
      bucket,
      statusLabel,
      ...(attentionText ? { attentionText } : {}),
      sortTimestamp: c.updatedAtMs,
      updatedAtMs: c.updatedAtMs,
      summary: c,
    });
  }

  for (const w of works) {
    // Child works inside a Case must NEVER appear in the sidebar list
    if (w.caseId) continue;

    const isTerminal = w.status === 'completed' || w.status === 'cancelled' || w.status === 'failed';
    const hasAttention =
      !isTerminal &&
      (w.status === 'awaiting_approval' || gateWorkIds.has(w.id) || mountedLeaseWorkIds.has(w.id));
    const bucket: TaskStatusBucket = isTerminal
      ? 'history'
      : hasAttention
        ? 'waiting'
        : w.status === 'draft'
          ? 'waitingRule'
          : 'active';

    const statusLabel =
      w.status === 'completed'
        ? '已完成'
        : w.status === 'failed'
          ? '失败'
          : w.status === 'cancelled'
            ? '已取消'
            : hasAttention
              ? '待拍板'
              : w.status === 'draft'
                ? '草稿'
                : '执行中';

    const attentionText = hasAttention
      ? gateWorkIds.has(w.id) || w.status === 'awaiting_approval'
        ? w.activeNodeNames[0]
          ? `Gate: ${w.activeNodeNames[0]}`
          : '待 Gate 拍板'
        : '待确认合回'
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
      sortTimestamp: w.updatedAtMs,
      updatedAtMs: w.updatedAtMs,
      summary: w,
    });
  }

  for (const r of runs) {
    if (r.origin.kind !== 'chat') continue;
    const isTerminal = r.status === 'closed';
    const hasAttention = !isTerminal && (r.status === 'awaiting_permission' || permRunIds.has(r.id));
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
    if (item.pinned) {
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
