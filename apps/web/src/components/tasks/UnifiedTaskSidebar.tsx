import type { PlanSummary } from '@nan-studio/protocol';
import {
  getWorkspaceDisplayName,
  isPlanDeleteReview,
  type PlanDeleteReview,
  planCompletionBlocker,
  type WorkspaceConfig,
  type WorkspaceId,
} from '@nan-studio/protocol';
import { type ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';

import { useInteraction, useRegisterContextMenuProvider } from '../../interaction/InteractionContext.js';
import { openTransfer } from '../../PlanTransfer.js';
import { useStudio } from '../../studio/StudioContext.js';
import {
  buildStatusGroupedSidebar,
  buildWorkspaceGroupedSidebar,
  collectUnifiedTags,
  filterTasksByTag,
  loadSidebarPrefs,
  SIDEBAR_PREFS_STORAGE_KEY,
  type SidebarPrefs,
  saveSidebarPrefs,
  type TaskAction,
  type UnifiedTaskItem,
} from '../../studio/taskSidebarModel.js';
import { formatUsageSummaryBadge, resolveEffectiveActiveDurationMs } from '../../studio/usageFormatters.js';
import { StudioIcon } from '../StudioVisuals.js';
import { FinishDialog } from './PlanFinish.js';
import { InlineTitleEditor, TagPickerPopover } from './WorkMetaControls.js';

export interface UnifiedTaskSidebarProps {
  readonly activeTask: { readonly kind: 'plan' | 'work' | 'chat'; readonly id: string } | null;
  readonly onSelectTask: (item: UnifiedTaskItem) => void;
  readonly items: readonly UnifiedTaskItem[];
  readonly management: ReactNode;
  readonly visible: boolean;
  readonly onNavigate: () => void;
  readonly onOpenWorkspaceSettings: () => void;
}

const KIND_TITLE: Readonly<Record<UnifiedTaskItem['kind'], string>> = {
  plan: '规划',
  work: '子规划',
  chat: '单聊',
};

function formatRelativeTime(ts: number): string {
  if (!ts) return '';
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return '刚刚';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m`;
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) return `${diffHour}h`;
  return `${Math.floor(diffHour / 24)}d`;
}

export function UnifiedTaskSidebar({
  activeTask,
  onSelectTask,
  items: allItems,
  management,
  visible,
  onNavigate,
  onOpenWorkspaceSettings,
}: UnifiedTaskSidebarProps) {
  const {
    view,
    settingsSubTab,
    client,
    authRequired,
    config,
    tasksLoading,
    snapshotError,
    refresh,
    openHomeTarget,
    dispatchResult,
    deleteRun,
    deleteWork,
    deletePlan,
  } = useStudio();
  const { contextMenu, showToast, copyToClipboard, openContextMenuForElement } = useInteraction();
  const [prefs, setPrefs] = useState<SidebarPrefs>(loadSidebarPrefs);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [kind, setKind] = useState<'all' | 'plan' | 'chat'>('all');
  const [history, setHistory] = useState(false);
  const [hint, setHint] = useState(false);
  const [navigationError, setNavigationError] = useState('');
  const [choosing, setChoosing] = useState<string>();
  const [names, setNames] = useState<ReadonlyMap<string, string>>(new Map());
  const [restore, setRestore] = useState<{
    kind: typeof kind;
    tag: string;
    top: number;
    groups: Record<string, boolean>;
  }>();
  const historyHead = useRef<HTMLButtonElement>(null);
  const settingsButton = useRef<HTMLButtonElement>(null);
  const focusKey = useRef<string | null>(null);
  const locating = useRef<string | null>(null);
  const [outside, setOutside] = useState<string>();
  const [currentOutside, setCurrentOutside] = useState(false);
  useEffect(() => {
    if (!visible || !prefs.showCompleted) return;
    const key = SIDEBAR_PREFS_STORAGE_KEY + ':history-hint';
    try {
      if (!localStorage.getItem(key)) {
        localStorage.setItem(key, '1');
        setHint(true);
      }
    } catch {
      /* Preferences may be read-only. */
    }
  }, [prefs.showCompleted, visible]);
  const [finish, setFinish] = useState<PlanSummary>();
  const closeFinish = useCallback(() => setFinish(undefined), []);
  const [tools, setTools] = useState<UnifiedTaskItem>();
  const scroll = useRef<HTMLDivElement>(null);
  const positions = useRef<Record<string, number>>({});
  const [selectedTag, setSelectedTag] = useState('');
  const [dismissedActionsKey, setDismissedActionsKey] = useState<string | null>(null);
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [tagPickerKey, setTagPickerKey] = useState<string | null>(null);
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});
  const [pinningKeys, setPinningKeys] = useState<Record<string, boolean>>({});
  const [pendingDeleteItem, setPendingDeleteItem] = useState<UnifiedTaskItem | null>(null);
  const [deletingTask, setDeletingTask] = useState(false);
  const [releaseReview, setReleaseReview] = useState<PlanDeleteReview>();
  const branches = releaseReview?.leases.flatMap((l) => l.branches);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const settingsAnchorRef = useRef<HTMLDivElement | null>(null);
  const menuOrigin = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const opener = contextMenu?.returnFocusTo;
    if (opener?.closest('[data-task-key]')) menuOrigin.current = opener;
  }, [contextMenu]);
  const cancelDeleteBtnRef = useRef<HTMLButtonElement | null>(null);

  const workspaces: readonly WorkspaceConfig[] = config?.workspaces ?? [];
  const wsMap = useMemo(() => new Map(workspaces.map((w) => [w.id, w])), [workspaces]);

  useEffect(() => {
    if (!settingsOpen) return;
    const onDown = (ev: MouseEvent) => {
      if (settingsAnchorRef.current && !settingsAnchorRef.current.contains(ev.target as Node)) {
        setSettingsOpen(false);
      }
    };
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        ev.preventDefault();
        setSettingsOpen(false);
        settingsButton.current?.focus();
      }
    };
    document.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [settingsOpen]);

  const updatePrefs = (patch: Partial<SidebarPrefs>) => {
    setPrefs((prev) => {
      const next = { ...prev, ...patch };
      saveSidebarPrefs(next);
      return next;
    });
  };

  const allTags = useMemo(() => collectUnifiedTags(allItems), [allItems]);
  const { ordinary, feedbackItems, filteredItems, hidden, duplicates } = useMemo(() => {
    const ordinary: UnifiedTaskItem[] = [],
      feedbackItems: UnifiedTaskItem[] = [];
    const titles = new Set<string>(),
      duplicates = new Set<string>();
    for (const i of allItems) {
      if (i.kind === 'plan' && i.summary.importedMode === 'feedback') {
        feedbackItems.push(i);
        continue;
      }
      if (titles.has(i.title)) duplicates.add(i.title);
      titles.add(i.title);
      ordinary.push(i);
    }
    const filter = (items: UnifiedTaskItem[]) =>
      filterTasksByTag(items, selectedTag).filter((i) => kind === 'all' || i.kind === kind);
    const filteredItems = filter(ordinary);
    const included = new Set(filteredItems);
    return {
      ordinary,
      feedbackItems: filter(feedbackItems),
      filteredItems,
      duplicates,
      hidden: ordinary.filter((i) => i.bucket === 'waiting' && !included.has(i)),
    };
  }, [kind, selectedTag, allItems]);
  const statusGroups = useMemo(
    () => buildStatusGroupedSidebar(filteredItems, { showCompleted: history }),
    [filteredItems, history],
  );
  const wsGroups = useMemo(
    () => buildWorkspaceGroupedSidebar(filteredItems, workspaces),
    [filteredItems, workspaces],
  );

  const switchPage = (next: typeof kind, top?: number) => {
    if (scroll.current) positions.current[kind] = scroll.current.scrollTop;
    setKind(next);
    requestAnimationFrame(() => {
      if (scroll.current) scroll.current.scrollTop = top ?? positions.current[next] ?? 0;
    });
  };
  const selected = filteredItems.find((i) => i.kind === activeTask?.kind && i.id === activeTask.id);
  const rowFor = (key: string) =>
    scroll.current?.querySelector<HTMLElement>('[data-task-key="' + CSS.escape(key) + '"]');
  const locate = (item: UnifiedTaskItem) => {
    if (item.bucket === 'history') setHistory(true);
    const group =
      prefs.groupBy === 'workspace'
        ? 'ws:' + (item.workspaceId && wsMap.has(item.workspaceId) ? item.workspaceId : '__global__')
        : item.pinned
          ? 'pinned'
          : item.bucket === 'waitingRule' && item.kind === 'chat'
            ? 'idle'
            : item.bucket;
    setCollapsedGroups((prev) => ({ ...prev, [kind + group]: false }));
    locating.current = item.key;
  };
  useLayoutEffect(() => {
    const root = scroll.current;
    if (!root || !visible) return;
    const key = locating.current;
    if (key) {
      locating.current = null;
      const row = rowFor(key);
      row?.scrollIntoView({ block: 'nearest' });
      row?.querySelector('button')?.focus({ preventScroll: true });
    } else if (
      focusKey.current &&
      document.activeElement === document.body &&
      !document.querySelector('dialog[open],.cm-menu')
    ) {
      const row = rowFor(focusKey.current);
      focusKey.current = null;
      (row?.querySelector('button') ?? historyHead.current)?.focus();
    }
  });
  useLayoutEffect(() => {
    const root = scroll.current;
    if (!root || !visible) return;
    const check = () => {
      const rect = root.getBoundingClientRect();
      const offscreen = (el: Element) => {
        const r = el.getBoundingClientRect();
        return r.bottom > rect.bottom + 1 || r.top < rect.top - 1;
      };
      const first = Array.from(root.querySelectorAll<HTMLElement>('[data-bucket="waiting"]')).find(offscreen);
      setOutside(first?.dataset['taskKey']);
      const active = root.querySelector('[data-active="true"]');
      setCurrentOutside(!!active && offscreen(active));
    };
    check();
    const observer = new ResizeObserver(check);
    observer.observe(root);
    const changes = new MutationObserver(check);
    changes.observe(root, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['data-bucket', 'data-active'],
    });
    root.addEventListener('scroll', check);
    return () => {
      observer.disconnect();
      changes.disconnect();
      root.removeEventListener('scroll', check);
    };
  }, [visible]);
  const offscreenItem = filteredItems.find((i) => i.key === outside);
  const choice = ordinary.find((i) => i.key === choosing);
  useEffect(() => {
    if (!choice || choice.kind !== 'plan' || !choice.actions.some((a) => !a.name)) return;
    let live = true;
    void client.getPlan(choice.id).then((res) => {
      if (live && res.ok) setNames(new Map(res.value.nodes.map((n) => [n.id, n.title])));
      if (live && !res.ok) setNavigationError('暂时无法核对待办目标');
    });
    return () => {
      live = false;
    };
  }, [client, choice]);
  const openAction = async (item: UnifiedTaskItem, action?: TaskAction) => {
    setChoosing(undefined);
    setNavigationError('');
    if (!action?.target) {
      onSelectTask(item);
      setNavigationError('暂时无法定位具体事项');
      showToast('暂时无法定位具体事项，请刷新列表');
      return;
    }
    try {
      await openHomeTarget(action.target);
      onNavigate();
    } catch {
      setNavigationError('待办已变化或无权查看，暂时无法定位具体事项');
    }
  };
  const showActions = (item: UnifiedTaskItem) => {
    if (item.attentionCount === 1 || !item.actions.length) void openAction(item, item.actions[0]);
    else {
      setNames(new Map());
      setChoosing(item.key);
    }
  };
  const stale = authRequired || snapshotError;
  const dispatchMeta = async (
    item: UnifiedTaskItem,
    patch: { readonly title?: string; readonly pinned?: boolean; readonly tags?: readonly string[] },
  ) => {
    if (item.kind === 'plan') {
      const res = await dispatchResult({ type: 'plan.update_meta', planId: item.id, ...patch });
      if (!res.ok) throw new Error(res.error.message);
    } else if (item.kind === 'work') {
      const res = await dispatchResult({ type: 'work.update_meta', workId: item.id, ...patch });
      if (!res.ok) throw new Error(res.error.message);
    } else {
      const res = await dispatchResult({ type: 'run.update_meta', runId: item.id, ...patch });
      if (!res.ok) throw new Error(res.error.message);
    }
  };

  const handleTogglePin = async (item: UnifiedTaskItem) => {
    if (pinningKeys[item.key]) return;
    setPinningKeys((prev) => ({ ...prev, [item.key]: true }));
    try {
      await dispatchMeta(item, { pinned: !item.pinned });
    } catch (e) {
      showToast(String(e) + '，请重试');
    } finally {
      setPinningKeys((prev) => {
        const next = { ...prev };
        delete next[item.key];
        return next;
      });
    }
  };

  const closeDelete = () => {
    if (deletingTask) return;
    const key = pendingDeleteItem?.key;
    setPendingDeleteItem(null);
    setReleaseReview(undefined);
    setDeleteError(null);
    const opener = menuOrigin.current;
    if (key)
      requestAnimationFrame(() => {
        const row = rowFor(key);
        if (opener && row?.contains(opener)) opener.focus();
        else row?.querySelector<HTMLButtonElement>('.task-more')?.focus();
      });
  };
  const handleConfirmDelete = async () => {
    const target = pendingDeleteItem;
    if (!target || deletingTask || stale) return;
    setDeletingTask(true);
    setDeleteError(null);
    try {
      const list =
        target.kind === 'plan'
          ? await client.listPlans()
          : target.kind === 'work'
            ? await client.listWorks()
            : await client.listRuns();
      const current = list.ok && list.value.find((i) => i.id === target.id);
      if (
        !current ||
        current.lastSeq !== target.summary.lastSeq ||
        current.title !== target.summary.title ||
        ('importedMode' in current && current.importedMode === 'feedback')
      ) {
        setDeleteError('对象已变化或无法核对，请取消并刷新列表');
        void refresh();
        return;
      }
      const res =
        target.kind === 'plan'
          ? await deletePlan(target.id, releaseReview)
          : target.kind === 'work'
            ? await deleteWork(target.id)
            : await deleteRun(target.id);
      if (!res.ok) {
        const next = res.error.details;
        if (
          target.kind === 'plan' &&
          isPlanDeleteReview(next) &&
          next.planId === target.id &&
          next.planSeq === target.summary.lastSeq
        ) {
          setReleaseReview(next);
          if (releaseReview) setDeleteError(res.error.message);
          requestAnimationFrame(() => cancelDeleteBtnRef.current?.focus());
        } else {
          setReleaseReview(undefined);
          setDeleteError(res.error.message + '，再次提交前将重新核对');
        }
        void refresh();
        return;
      }
      setPendingDeleteItem(null);
      setReleaseReview(undefined);
      showToast('已删除' + KIND_TITLE[target.kind] + '「' + target.title + '」');
      historyHead.current?.focus();
    } catch {
      setDeleteError('删除结果未知，请先刷新核对');
      void refresh();
    } finally {
      setDeletingTask(false);
    }
  };
  useRegisterContextMenuProvider('unified-task-sidebar', (req) => {
    if (req.target.kind !== 'sidebar-task') return null;
    const target = req.target;
    const item = allItems.find((it) => it.kind === target.taskKind && it.id === target.id);
    if (!item) return null;
    const p = item.kind === 'plan' ? item.summary : null;
    if (p?.importedMode === 'feedback' || document.documentElement.dataset['snapshot'])
      return [{ kind: 'item', id: 'view-snapshot', label: '查看现场', onSelect: () => onSelectTask(item) }];
    const blocker = p?.completion && planCompletionBlocker(p.completion);
    const issue = blocker ?? p?.completion?.issues[0];
    const reason = snapshotError
      ? '刷新失败，请重试'
      : !p?.completion
        ? '核对中'
        : issue
          ? issue.reason + (p.completion.issues.length > 1 ? ' 等 ' + p.completion.issues.length + ' 项' : '')
          : undefined;

    return [
      {
        kind: 'item',
        id: 'sidebar-task-open',
        label: '打开 · ' + item.title,
        onSelect: () => onSelectTask(item),
      },
      {
        kind: 'item',
        id: 'sidebar-task-rename',
        label: '重命名',
        onSelect: () => setEditingKey(item.key),
      },
      {
        kind: 'item',
        id: 'sidebar-task-pin',
        label: item.pinned ? '取消持续关注' : '持续关注',
        onSelect: () => {
          void handleTogglePin(item);
        },
      },
      { kind: 'item', id: 'edit-tags', label: '标签', onSelect: () => setTagPickerKey(item.key) },
      ...(p && (p.status === 'active' || p.status === 'paused')
        ? [
            {
              kind: 'item' as const,
              id: 'finish',
              label: '标记完成…',
              disabled: !!snapshotError || !p.completion || !!blocker,
              onSelect: () => setFinish(p),
            },
            ...(reason
              ? [
                  {
                    kind: 'item' as const,
                    id: 'why',
                    label: reason + ' · 查看',
                    onSelect: () => {
                      if (!issue) {
                        void refresh();
                        return;
                      }
                      if (item.attentionCount && !blocker) {
                        showActions(item);
                        return;
                      }
                      if (!issue.nodeId && !issue.branch) {
                        onSelectTask(item);
                        return;
                      }
                      void openAction(item, {
                        reason: issue.reason,
                        target: {
                          kind: 'plan',
                          planId: p.id,
                          ...(issue.nodeId ? { nodeId: issue.nodeId } : {}),
                          ...(issue.branch ? { branch: true } : {}),
                        },
                      });
                    },
                  },
                ]
              : []),
          ]
        : []),
      { kind: 'item', id: 'task-details', label: '详情与工具', onSelect: () => setTools(item) },
      {
        kind: 'separator',
        id: 'sidebar-task-sep-delete',
      },
      {
        kind: 'item',
        id: 'sidebar-task-delete',
        label: item.kind === 'plan' ? '删除整条规划…' : '删除' + KIND_TITLE[item.kind] + '…',
        danger: true,
        disabled: stale,
        onSelect: () => {
          setDeleteError(null);
          setReleaseReview(undefined);
          setPendingDeleteItem(item);
        },
      },
    ];
  });

  const toggleGroupCollapsed = (groupId: string) => {
    setCollapsedGroups((prev) => ({ ...prev, [kind + groupId]: !prev[kind + groupId] }));
  };

  const renderTaskRow = (item: UnifiedTaskItem) => {
    const isActive = activeTask?.kind === item.kind && activeTask.id === item.id;
    const ws = item.workspaceId ? wsMap.get(item.workspaceId) : undefined;
    const wsLabel = ws ? getWorkspaceDisplayName(ws) : '全局';
    const alias = duplicates.has(item.title) || (prefs.groupBy === 'workspace' && item.bucket === 'history');
    const plan = item.kind === 'plan' ? item.summary : undefined;
    const historic = item.bucket === 'history';
    const result =
      plan?.importedMode === 'feedback'
        ? '只读'
        : historic
          ? [
              item.pinned ? '已关注' : '',
              item.statusLabel === '已完成' ? '' : item.statusLabel,
              plan?.completion?.issues.length ? '有遗留事项' : '',
            ]
              .filter(Boolean)
              .join(' · ')
          : plan?.completion?.issues.length === 0
            ? '可完成'
            : item.statusLabel;
    const primary = item.actions[0];
    const reason =
      primary?.failure || item.actions.length === item.attentionCount
        ? (primary?.reason ?? '待处理')
        : '待处理';
    const total = item.attentionCount > 1 ? '共 ' + item.attentionCount + ' 项' : '';
    const usage = formatUsageSummaryBadge(
      item.summary.usage,
      resolveEffectiveActiveDurationMs(item.summary, Date.now()),
    );
    const menuOpen =
      contextMenu?.returnFocusTo?.closest<HTMLElement>('[data-task-key]')?.dataset['taskKey'] === item.key;
    return (
      <div
        key={item.key}
        data-task-key={item.key}
        data-testid={`sidebar-task-${item.kind}-${item.id}`}
        data-cm-type="sidebar-task"
        data-cm-kind={item.kind}
        data-cm-id={item.id}
        data-active={isActive}
        data-bucket={item.bucket}
        data-menu-open={menuOpen || undefined}
        data-actions-dismissed={dismissedActionsKey === item.key || undefined}
        onPointerLeave={() => {
          if (dismissedActionsKey === item.key) setDismissedActionsKey(null);
        }}
        onFocusCapture={(e) => {
          focusKey.current = item.key;
          if (e.target.matches(':focus-visible')) setDismissedActionsKey(null);
        }}
        onBlurCapture={(e) => {
          if (e.relatedTarget) focusKey.current = null;
        }}
        className={'ns-task-row' + (isActive ? ' active' : '')}
      >
        {editingKey === item.key ? (
          <InlineTitleEditor
            title={item.title}
            editing
            showEditButton={false}
            onEditingChange={(ed) => setEditingKey(ed ? item.key : null)}
            onSave={(title) => dispatchMeta(item, { title })}
            testIdPrefix={`task-title-${item.kind}-${item.id}`}
            className="ns-task-title-editor"
          />
        ) : (
          <button
            type="button"
            className="ns-task-hitarea"
            onFocus={(e) => {
              const title = e.currentTarget.querySelector('.ns-inline-title-text');
              if (title && title.scrollWidth > title.clientWidth)
                e.currentTarget.dataset['fullTitle'] = item.title;
              else delete e.currentTarget.dataset['fullTitle'];
            }}
            aria-current={isActive ? 'page' : undefined}
            aria-label={'打开任务 ' + item.title}
            title={[
              item.title,
              wsLabel,
              item.statusLabel,
              ...item.tags.map((t) => '#' + t),
              item.attentionText,
              formatRelativeTime(item.sortTimestamp),
              usage.visible ? usage.tooltip : null,
            ]
              .filter(Boolean)
              .join(' · ')}
            onClick={(e) => {
              if (e.detail > 0) setDismissedActionsKey(item.key);
              onSelectTask(item);
            }}
          >
            {kind === 'all' && (
              <span className="ns-task-kind-icon" title={KIND_TITLE[item.kind]}>
                <StudioIcon
                  name={item.kind === 'chat' ? 'chat' : item.kind === 'plan' ? 'work' : 'engines'}
                />
              </span>
            )}
            <span className="task-label">
              <span className="ns-inline-title-text">{item.title}</span>
              {alias && <small>{wsLabel}</small>}
            </span>
            {item.attentionCount === 0 && result && (
              <small className="task-progress" title={result}>
                {result}
              </small>
            )}
          </button>
        )}
        {item.attentionCount > 0 && (
          <button
            type="button"
            className="task-attention"
            title={[reason, total].filter(Boolean).join(' · ')}
            aria-label={[item.title, reason, total, isActive ? '当前选中' : ''].filter(Boolean).join(' · ')}
            data-testid={`task-attention-badge-${item.kind}-${item.id}`}
            onClick={() => showActions(item)}
          >
            <span className="ns-task-attn-badge" data-failure={primary?.failure || undefined}>
              <span className="task-attn-reason">{reason}</span>
              {total && <span className="task-attn-count">{total}</span>}
            </span>
          </button>
        )}
        <div className="ns-task-row-line2">
          <button
            type="button"
            className="task-more"
            aria-label={'更多 · ' + item.title}
            onClick={(e) => {
              const el = e.currentTarget;
              el.focus();
              const r = el.getBoundingClientRect();
              openContextMenuForElement(el, r.right, r.bottom);
            }}
          >
            ⋯
          </button>
          {tagPickerKey === item.key && (
            <TagPickerPopover
              tags={item.tags}
              triggerLabel="#"
              triggerTitle="标签"
              allTags={allTags}
              onChangeTags={(tags) => dispatchMeta(item, { tags })}
              open
              onOpenChange={(open) => setTagPickerKey(open ? item.key : null)}
              testId={`task-tags-${item.kind}-${item.id}`}
            />
          )}
        </div>
      </div>
    );
  };

  const renderSection = (
    id: string,
    title: string,
    items: readonly UnifiedTaskItem[],
    workspace?: WorkspaceConfig,
  ) => {
    const completed = id === 'history';
    if (!completed && !items.length && !workspace) return null;
    const open = completed ? history : !collapsedGroups[kind + id];
    const waiting = items.filter((i) => i.bucket === 'waiting').length;
    const section = (
      <div
        key={id}
        className={'ns-sidebar-section' + (completed ? ' tone-history' : '')}
        data-testid={'sidebar-section-' + id}
      >
        <div className="task-group-header">
          <button
            type="button"
            className="ns-sidebar-section-head"
            ref={completed ? historyHead : null}
            data-testid={completed ? 'sidebar-show-history-btn' : undefined}
            aria-expanded={open}
            onClick={(e) => {
              e.currentTarget.focus();
              if (completed) {
                if (!open && selected?.bucket === 'history') locating.current = selected.key;
                setHistory(!open);
              } else toggleGroupCollapsed(id);
            }}
          >
            <span className="ns-group-name">{title}</span>
            <span className="ns-sidebar-count">
              {completed ? statusGroups.historyTotalCount : items.length}
            </span>
            {!open && waiting > 0 && id !== 'waiting' && <small>其中 {waiting} 条待处理</small>}
          </button>
          {workspace && (
            <button type="button" title="工作区设置与别名" onClick={onOpenWorkspaceSettings}>
              ⚙
            </button>
          )}
        </div>
        {open && (
          <div className="ns-sidebar-section-list">
            {items.length ? (
              items.map(renderTaskRow)
            ) : (
              <div className="ns-sidebar-empty">{completed ? '暂无已完成记录' : '暂无任务'}</div>
            )}
          </div>
        )}
      </div>
    );
    return id.startsWith('ws:') ? (
      <div key={id} data-testid={'sidebar-ws-group-' + id.slice(3)}>
        {section}
      </div>
    ) : (
      section
    );
  };

  return (
    <aside className="ns-task-sidebar" data-testid="unified-task-sidebar">
      <div className="task-types" ref={settingsAnchorRef}>
        <select
          aria-label="任务类型"
          value={kind}
          onChange={(e) => {
            setRestore(undefined);
            switchPage(e.target.value as typeof kind);
          }}
        >
          <option value="all">全部</option>
          <option value="plan">规划</option>
          <option value="chat">单聊</option>
        </select>
        <button
          type="button"
          ref={settingsButton}
          data-testid="sidebar-settings-btn"
          title="筛选与分组"
          aria-expanded={settingsOpen}
          onClick={() => setSettingsOpen(!settingsOpen)}
        >
          <svg
            width="16"
            height="16"
            viewBox="0 0 16 16"
            stroke="currentColor"
            fill="none"
            aria-hidden="true"
          >
            <path d="M1 5h3m4 0h7M1 11h7m4 0h3" />
            <circle cx="6" cy="5" r="2" />
            <circle cx="10" cy="11" r="2" />
          </svg>
          筛选
        </button>
        {settingsOpen && (
          <div className="ns-sidebar-settings-popover" data-testid="sidebar-settings-popover">
            <strong>筛选与分组</strong>
            <select
              aria-label="标签"
              value={selectedTag}
              onChange={(e) => {
                setSelectedTag(e.target.value);
                setSettingsOpen(false);
                setRestore(undefined);
                settingsButton.current?.focus();
              }}
            >
              <option value="">全部标签</option>
              {allTags.map((t) => (
                <option key={t.tag}>{t.tag}</option>
              ))}
            </select>
            {(['status', 'workspace'] as const).map((groupBy) => (
              <label key={groupBy} className="ns-sidebar-radio-row">
                <input
                  type="radio"
                  name="sidebar-group-by"
                  data-testid={'sidebar-groupby-' + groupBy}
                  checked={prefs.groupBy === groupBy}
                  onChange={() => updatePrefs({ groupBy })}
                />
                {groupBy === 'status' ? '按状态分组' : '按工作区分组'}
              </label>
            ))}
          </div>
        )}
      </div>
      <div className="task-notices">
        {selectedTag && (
          <button type="button" onClick={() => setSelectedTag('')}>
            #{selectedTag} ×
          </button>
        )}
        {hint && (
          <div>
            完成记录已收在列表下方
            <button
              type="button"
              onClick={() => {
                setHistory(true);
                setHint(false);
                historyHead.current?.focus();
              }}
            >
              展开
            </button>
            <button type="button" onClick={() => setHint(false)}>
              关闭
            </button>
          </div>
        )}
        {hidden[0] && (
          <button
            type="button"
            onClick={() => {
              const first = hidden[0]!;
              setRestore({
                kind,
                tag: selectedTag,
                top: scroll.current?.scrollTop ?? 0,
                groups: collapsedGroups,
              });
              setSelectedTag('');
              setKind('all');
              setCollapsedGroups({});
              locating.current = first.key;
            }}
          >
            筛选外 {hidden.length} 条待处理 · 查看
          </button>
        )}
        {restore && (
          <button
            type="button"
            onClick={() => {
              setSelectedTag(restore.tag);
              setCollapsedGroups(restore.groups);
              switchPage(restore.kind, restore.top);
              setRestore(undefined);
            }}
          >
            返回原筛选
          </button>
        )}
        {offscreenItem && (
          <button type="button" onClick={() => locate(offscreenItem)}>
            查看屏外待办
          </button>
        )}
        {selected && currentOutside && (
          <button type="button" onClick={() => locate(selected)}>
            定位当前任务
          </button>
        )}
        {snapshotError && (
          <button type="button" onClick={() => void refresh()}>
            {allItems.length ? '列表刷新失败，内容可能过期' : '列表加载失败'} · 重试
          </button>
        )}
        {navigationError && (
          <button
            type="button"
            onClick={() => {
              setNavigationError('');
              void refresh();
            }}
          >
            {navigationError} · 刷新
          </button>
        )}
      </div>
      <div className="ns-sidebar-scroll" ref={scroll}>
        {tasksLoading ? (
          <div className="ns-sidebar-empty" data-testid="sidebar-loading">
            正在加载任务…
          </div>
        ) : (
          (!snapshotError || allItems.length > 0) && (
            <>
              {renderSection('snapshots', '现场快照', feedbackItems)}
              {prefs.groupBy === 'status' ? (
                <>
                  {renderSection('pinned', '持续关注', statusGroups.pinned)}
                  {renderSection('waiting', '待处理', statusGroups.waiting)}
                  {renderSection('active', '进行中', statusGroups.active)}
                  {renderSection(
                    'waitingRule',
                    '等待中',
                    statusGroups.waitingRule.filter((i) => i.kind !== 'chat'),
                  )}
                  {renderSection(
                    'idle',
                    '可续聊',
                    statusGroups.waitingRule.filter((i) => i.kind === 'chat'),
                  )}
                </>
              ) : (
                wsGroups.groups.map((g) =>
                  renderSection('ws:' + g.workspaceId, g.displayName, g.items, g.workspace),
                )
              )}
              {!feedbackItems.length && filteredItems.length === statusGroups.historyTotalCount && (
                <div className="ns-sidebar-empty">
                  {!filteredItems.length && (kind !== 'all' || selectedTag) ? (
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedTag('');
                        switchPage('all');
                      }}
                    >
                      暂无匹配任务 · 清除筛选
                    </button>
                  ) : (
                    '暂无活跃任务'
                  )}
                </div>
              )}
              {renderSection('history', '已完成', statusGroups.history)}
            </>
          )
        )}
      </div>
      {choice && (
        <dialog
          className="card task-choices"
          aria-label={choice.title + '的待办'}
          ref={(el) => {
            if (el && !el.open) el.showModal();
          }}
          onClose={() => setChoosing(undefined)}
        >
          <div className="col">
            <strong>
              {choice.title} · 共 {choice.attentionCount} 项
            </strong>
            {choice.actions.map((a, index) => (
              <button
                type="button"
                key={[a.reason, a.name, index].join('-')}
                onClick={() => void openAction(choice, a)}
              >
                {a.reason} ·{' '}
                {a.name ||
                  (a.target?.kind === 'plan' && a.target.nodeId && names.get(a.target.nodeId)) ||
                  choice.title}
              </button>
            ))}
            {choice.attentionCount > choice.actions.length && (
              <button type="button" onClick={() => void openAction(choice)}>
                另有 {choice.attentionCount - choice.actions.length} 项待处理 · 查看规划
              </button>
            )}
            <button type="button" onClick={(e) => e.currentTarget.closest('dialog')?.close()}>
              关闭
            </button>
          </div>
        </dialog>
      )}
      {finish && <FinishDialog target={finish} close={closeFinish} />}
      {tools && (
        <dialog
          className="card"
          style={{ margin: 'auto', maxWidth: '90vw', color: 'var(--text)' }}
          ref={(el) => {
            if (el && !el.open) el.showModal();
          }}
          onClose={() => setTools(undefined)}
        >
          <div className="col" style={{ gap: 10, overflowWrap: 'anywhere' }}>
            <strong>{tools.title}</strong>
            <div>
              {tools.workspaceId ? wsMap.get(tools.workspaceId)?.rootPath : '全局'} · {tools.statusLabel} ·{' '}
              {new Date(tools.updatedAtMs).toLocaleString()}
            </div>
            <div>
              {tools.tags.join(' · ')}{' '}
              {
                formatUsageSummaryBadge(
                  tools.summary.usage,
                  resolveEffectiveActiveDurationMs(tools.summary, Date.now()),
                ).tooltip
              }
            </div>
            {tools.kind === 'plan' && (
              <>
                <small>导出前请核对附件、引用与分享范围。</small>
                <button
                  type="button"
                  onClick={() => {
                    openTransfer(tools.id, false);
                    setTools(undefined);
                  }}
                >
                  导出规划
                </button>
                {/^[a-zA-Z0-9_][\w-]*$/.test(tools.id) && (
                  <button
                    type="button"
                    onClick={() => void copyToClipboard('pnpm repro ' + tools.id, '已复制')}
                  >
                    复制开发复现命令
                  </button>
                )}
              </>
            )}
            <button type="button" onClick={() => setTools(undefined)}>
              关闭
            </button>
          </div>
        </dialog>
      )}
      <div className="ns-sidebar-footer">
        <button
          type="button"
          className="ns-sidebar-footer-btn"
          data-testid="sidebar-manage-workspaces-btn"
          aria-current={view === 'settings' && settingsSubTab === 'workspaces' ? 'page' : undefined}
          onClick={onOpenWorkspaceSettings}
          title="工作区管理与别名"
        >
          <StudioIcon name="workspaces" />
          工作区管理
        </button>
        {management}
      </div>
      {pendingDeleteItem && (
        <dialog
          key={releaseReview ? 'release' : 'delete'}
          data-testid="sidebar-delete-confirm-modal"
          className="card task-choices"
          aria-labelledby="sidebar-delete-title"
          ref={(el) => {
            if (el && !el.open) {
              el.showModal();
              cancelDeleteBtnRef.current?.focus();
            }
          }}
          onCancel={(e) => {
            e.preventDefault();
            closeDelete();
          }}
        >
          <div className="col" style={{ gap: 12 }}>
            <div id="sidebar-delete-title" className="section-title" style={{ fontSize: 15 }}>
              {releaseReview ? '确认释放分支并删除规划？' : '确认删除' + KIND_TITLE[pendingDeleteItem.kind]}
            </div>
            {branches ? (
              <>
                <div>
                  将释放「{pendingDeleteItem.title}」的以下 {branches.length}{' '}
                  个工作分支，并删除规划及画布记录。
                </div>
                <ul className="delete-branch-list" aria-label="即将释放的工作分支">
                  {releaseReview?.leases.flatMap((lease) =>
                    lease.branches.map((branch) => (
                      <li key={lease.id + ':' + branch}>
                        <code>{branch}</code>
                      </li>
                    )),
                  )}
                </ul>
                <div className="delete-branch-warning">
                  临时工作目录会一并移除，未提交和未合并的修改将丢失。此操作无法撤销。
                </div>
              </>
            ) : (
              <div style={{ fontSize: 13.5, lineHeight: 1.5 }}>
                {pendingDeleteItem.workspaceId
                  ? (wsGroups.groups.find((g) => g.workspaceId === pendingDeleteItem.workspaceId)
                      ?.displayName ?? '工作区不可用')
                  : '全局'}{' '}
                ·{' '}
                {pendingDeleteItem.kind === 'plan'
                  ? '将删除整条规划及画布记录，要保留记录可取消后选择标记完成。'
                  : ''}
                确定要删除「{pendingDeleteItem.title}」吗？删除后将无法恢复。
              </div>
            )}
            {stale && <span role="alert">连接或权限已变化，请取消并刷新列表</span>}
            {deleteError && (
              <div className="notice-banner error" data-testid="sidebar-delete-error">
                {deleteError}
              </div>
            )}
            <div className="row" style={{ justifyContent: 'flex-end', gap: 8 }}>
              <button
                type="button"
                ref={cancelDeleteBtnRef}
                data-testid="sidebar-delete-cancel-btn"
                disabled={deletingTask}
                onClick={closeDelete}
              >
                取消 (Esc)
              </button>
              <button
                type="button"
                className="danger"
                data-testid={releaseReview ? 'sidebar-release-delete-btn' : 'sidebar-delete-confirm-btn'}
                disabled={deletingTask || stale}
                onClick={() => void handleConfirmDelete()}
              >
                {releaseReview
                  ? deletingTask
                    ? '正在释放并删除…'
                    : '释放分支并删除'
                  : deletingTask
                    ? '删除中…'
                    : '确认删除'}
              </button>
            </div>
          </div>
        </dialog>
      )}
    </aside>
  );
}
