import type { PlanSummary } from '@nan-studio/protocol';
import {
  getWorkspaceDisplayName,
  planCompletionBlocker,
  type WorkspaceConfig,
  type WorkspaceId,
} from '@nan-studio/protocol';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useInteraction, useRegisterContextMenuProvider } from '../../interaction/InteractionContext.js';
import { openTransfer } from '../../PlanTransfer.js';
import { useStudio } from '../../studio/StudioContext.js';
import {
  buildPlanRunIdSet,
  buildPlanWorkLinkMap,
  buildStatusGroupedSidebar,
  buildUnifiedTaskItems,
  buildWorkspaceGroupedSidebar,
  collectUnifiedTags,
  filterTasksByTag,
  groupHistoryByRecency,
  loadSidebarPrefs,
  type SidebarPrefs,
  saveSidebarPrefs,
  type UnifiedTaskItem,
} from '../../studio/taskSidebarModel.js';
import { formatUsageSummaryBadge, resolveEffectiveActiveDurationMs } from '../../studio/usageFormatters.js';
import { StudioIcon } from '../StudioVisuals.js';
import { FinishDialog } from './PlanFinish.js';
import { InlineTitleEditor, TagPickerPopover } from './WorkMetaControls.js';

export interface UnifiedTaskSidebarProps {
  readonly activeTask: { readonly kind: 'plan' | 'work' | 'chat'; readonly id: string } | null;
  readonly onSelectTask: (item: UnifiedTaskItem) => void;
  readonly onOpenLaunchModal: (opts?: {
    readonly mode?: 'chat' | 'plan';
    readonly workspaceId?: WorkspaceId;
  }) => void;
  readonly onOpenWorkspaceSettings: () => void;
}

const KIND_TITLE: Readonly<Record<UnifiedTaskItem['kind'], string>> = {
  plan: '规划图',
  work: '子规划',
  chat: '对话',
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
  onOpenLaunchModal,
  onOpenWorkspaceSettings,
}: UnifiedTaskSidebarProps) {
  const {
    view,
    settingsSubTab,
    activePlan,
    plans,
    works,
    runs,
    inbox,
    leases,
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
  const { showToast, copyToClipboard, openContextMenuForElement } = useInteraction();
  const [prefs, setPrefs] = useState<SidebarPrefs>(loadSidebarPrefs);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [kind, setKind] = useState<'all' | 'plan' | 'chat'>('all');
  const [history, setHistory] = useState(false);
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
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const settingsAnchorRef = useRef<HTMLDivElement | null>(null);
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
      if (ev.key === 'Escape') setSettingsOpen(false);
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

  const extraPlanWorkMap = useMemo(() => buildPlanWorkLinkMap(activePlan), [activePlan]);
  const extraPlanRunIds = useMemo(() => buildPlanRunIdSet(activePlan), [activePlan]);

  const allItems = useMemo(
    () => buildUnifiedTaskItems({ plans, works, runs, inbox, leases, extraPlanWorkMap, extraPlanRunIds }),
    [plans, works, runs, inbox, leases, extraPlanWorkMap, extraPlanRunIds],
  );

  const allTags = useMemo(() => collectUnifiedTags(allItems), [allItems]);
  const feedbackIds = new Set<string>(plans.filter((p) => p.importedMode === 'feedback').map((p) => p.id));
  const ordinary = allItems.filter((i) => i.kind !== 'plan' || !feedbackIds.has(i.id));
  const tagged = filterTasksByTag(ordinary, selectedTag);
  const counted = tagged.filter((i) => prefs.showCompleted || i.bucket !== 'history' || i.pinned);
  const archive = ordinary
    .filter((i) => i.bucket === 'history')
    .sort((a, b) => b.sortTimestamp - a.sortTimestamp);
  const visible = filterTasksByTag(allItems, selectedTag).filter((i) => kind === 'all' || i.kind === kind);
  const hidden = ordinary.filter((i) => i.bucket === 'waiting' && !visible.includes(i));
  const page = history ? 'history' : kind;
  const switchPage = (next: typeof kind, archive = false) => {
    if (scroll.current) positions.current[page] = scroll.current.scrollTop;
    setHistory(archive);
    setKind(next);
    requestAnimationFrame(() => {
      if (scroll.current) scroll.current.scrollTop = positions.current[archive ? 'history' : next] ?? 0;
    });
  };
  const feedbackItems = visible.filter((i) => i.kind === 'plan' && feedbackIds.has(i.id));
  const filteredItems = visible.filter((i) => i.kind !== 'plan' || !feedbackIds.has(i.id));

  const statusGroups = useMemo(
    () => buildStatusGroupedSidebar(filteredItems, { showCompleted: prefs.showCompleted }),
    [filteredItems, prefs.showCompleted],
  );

  const wsGroups = useMemo(
    () => buildWorkspaceGroupedSidebar(filteredItems, workspaces, { showCompleted: prefs.showCompleted }),
    [filteredItems, workspaces, prefs.showCompleted],
  );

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

  const handleConfirmDelete = useCallback(async () => {
    if (!pendingDeleteItem || deletingTask) return;
    const target = pendingDeleteItem;
    setDeletingTask(true);
    setDeleteError(null);
    try {
      const res =
        target.kind === 'plan'
          ? await deletePlan(target.id)
          : target.kind === 'work'
            ? await deleteWork(target.id)
            : await deleteRun(target.id);
      if (!res.ok) {
        setDeleteError(res.error.message);
        showToast(`删除失败：${res.error.message}`);
        return;
      }
      setPendingDeleteItem(null);
      setDeleteError(null);
      showToast(`已删除${KIND_TITLE[target.kind]}「${target.title}」`);
    } finally {
      setDeletingTask(false);
    }
  }, [pendingDeleteItem, deletingTask, deletePlan, deleteWork, deleteRun, showToast]);

  useEffect(() => {
    if (!pendingDeleteItem) return;
    let raf1 = 0;
    let raf2 = 0;
    raf1 = window.requestAnimationFrame(() => {
      raf2 = window.requestAnimationFrame(() => {
        cancelDeleteBtnRef.current?.focus();
      });
    });

    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.isComposing || ev.repeat) return;
      if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        if (!deletingTask) {
          setPendingDeleteItem(null);
          setDeleteError(null);
        }
        return;
      }
    };

    window.addEventListener('keydown', onKeyDown, { capture: true });
    return () => {
      window.cancelAnimationFrame(raf1);
      window.cancelAnimationFrame(raf2);
      window.removeEventListener('keydown', onKeyDown, { capture: true });
    };
  }, [pendingDeleteItem, deletingTask]);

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
                      onSelectTask(item);
                      void openHomeTarget({
                        kind: 'plan',
                        planId: p.id,
                        ...(issue.nodeId ? { nodeId: issue.nodeId } : {}),
                        ...(issue.branch ? { branch: true } : {}),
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
        onSelect: () => {
          setDeleteError(null);
          setPendingDeleteItem(item);
        },
      },
    ];
  });

  const toggleGroupCollapsed = (groupId: string) => {
    setCollapsedGroups((prev) => ({ ...prev, [page + groupId]: !prev[page + groupId] }));
  };

  const renderTaskRow = (item: UnifiedTaskItem, showWorkspaceLine2 = true) => {
    const isActive = activeTask?.kind === item.kind && activeTask.id === item.id;
    const ws = item.workspaceId ? wsMap.get(item.workspaceId) : undefined;
    const wsLabel = ws ? getWorkspaceDisplayName(ws) : item.workspaceId ? String(item.workspaceId) : '全局';
    const more = (el: HTMLElement) => {
      el.focus();
      const r = el.getBoundingClientRect();
      openContextMenuForElement(el, r.right, r.bottom);
    };
    const duplicate =
      showWorkspaceLine2 && ordinary.some((x) => x.key !== item.key && x.title === item.title);
    const result =
      item.bucket === 'history'
        ? item.statusLabel
        : item.kind === 'plan' && item.summary.completion?.issues.length === 0
          ? '可完成'
          : '';
    const timeLabel = formatRelativeTime(item.sortTimestamp);
    const activeDurationMs = resolveEffectiveActiveDurationMs(item.summary, Date.now());
    const usageBadge = formatUsageSummaryBadge(item.summary.usage, activeDurationMs);

    return (
      <div
        key={item.key}
        data-testid={`sidebar-task-${item.kind}-${item.id}`}
        data-cm-type="sidebar-task"
        data-cm-kind={item.kind}
        data-cm-id={item.id}
        data-active={isActive ? 'true' : 'false'}
        data-bucket={item.bucket}
        data-actions-dismissed={dismissedActionsKey === item.key || undefined}
        onPointerLeave={dismissedActionsKey === item.key ? () => setDismissedActionsKey(null) : undefined}
        data-show-more={!!result || !!item.attentionCount || tagPickerKey === item.key || undefined}
        className={`ns-task-row ${isActive ? 'active' : ''}`}
      >
        <button
          type="button"
          className="ns-task-hitarea"
          aria-current={isActive ? 'page' : undefined}
          aria-label={`打开任务 ${item.title}`}
          title={[
            item.title,
            wsLabel,
            item.statusLabel,
            ...item.tags.map((t) => `#${t}`),
            item.attentionText,
            timeLabel,
            usageBadge.visible ? usageBadge.tooltip : null,
          ]
            .filter(Boolean)
            .join(' · ')}
          onClick={(event) => {
            if (event.detail > 0) setDismissedActionsKey(item.key);
            onSelectTask(item);
          }}
        />
        {/* Line 1: Kind icon + inline title + status badge */}
        <div className="ns-task-row-line1">
          <span className="ns-task-kind-icon" title={KIND_TITLE[item.kind]}>
            <StudioIcon name={item.kind === 'chat' ? 'chat' : item.kind === 'plan' ? 'work' : 'engines'} />
          </span>
          <InlineTitleEditor
            title={item.title}
            editing={editingKey === item.key}
            onEditingChange={(ed) => setEditingKey(ed ? item.key : null)}
            onSave={(nextTitle) => dispatchMeta(item, { title: nextTitle })}
            testIdPrefix={`task-title-${item.kind}-${item.id}`}
            className="ns-task-title-editor"
          />
          {duplicate && <small>{wsLabel}</small>}
          {item.pinned && <small title="持续关注">★</small>}
          {result && <small>{result}</small>}
          {item.attentionCount === 0 && !result && (prefs.groupBy === 'workspace' || item.pinned) && (
            <span
              className={`ns-task-status-pill bucket-${item.bucket}`}
              title={item.attentionText ?? item.statusLabel}
            >
              {item.statusLabel}
            </span>
          )}
          {item.attentionCount > 0 && (
            <span
              className="ns-task-attn-badge"
              data-testid={`task-attention-badge-${item.kind}-${item.id}`}
              title={item.attentionText ?? `${item.attentionCount} 项待处理`}
            >
              {item.attentionText?.split(' · ')[0] ?? '待处理'}
              {item.attentionCount > 1 ? ' · ' + item.attentionCount : ''}
            </span>
          )}
        </div>

        {/* Line 2: Workspace alias + progress/time + pin + tags */}
        <div className="ns-task-row-line2">
          <div className="ns-task-row-meta">
            {showWorkspaceLine2 && (
              <span className="ns-task-ws-alias" title={ws?.title ?? wsLabel}>
                {wsLabel}
              </span>
            )}
            {item.attentionText && (
              <span className="ns-task-attn-text" title={item.attentionText}>
                {item.attentionText}
              </span>
            )}
            {usageBadge.visible && (
              <span
                className={`ns-task-usage-pill mono ${
                  usageBadge.completeness === 'unreported'
                    ? 'is-unreported'
                    : usageBadge.completeness === 'partial'
                      ? 'is-partial'
                      : ''
                }`}
                title={usageBadge.tooltip}
                data-testid={`task-usage-${item.kind}-${item.id}`}
              >
                {usageBadge.tokenText} · {usageBadge.durationText}
              </span>
            )}
            {timeLabel && <span className="ns-task-time">{timeLabel}</span>}
          </div>
          <div className="ns-task-row-actions">
            <button
              type="button"
              className="task-more"
              aria-label={'更多 · ' + item.title}
              onClick={(e) => more(e.currentTarget)}
            >
              ⋯
            </button>
            <TagPickerPopover
              tags={item.tags}
              triggerLabel="#"
              triggerTitle={item.tags.length ? item.tags.map((t) => `#${t}`).join(' ') : '添加标签'}
              allTags={allTags}
              onChangeTags={(nextTags) => dispatchMeta(item, { tags: nextTags })}
              open={tagPickerKey === item.key}
              onOpenChange={(open) => setTagPickerKey(open ? item.key : null)}
              testId={`task-tags-${item.kind}-${item.id}`}
            />
          </div>
        </div>
      </div>
    );
  };

  const renderSection = (
    sectionId: string,
    title: string,
    items: readonly UnifiedTaskItem[],
    toneClass = '',
  ) => {
    if (items.length === 0) return null;
    const collapsed = Boolean(collapsedGroups[page + sectionId]);
    return (
      <div className={`ns-sidebar-section ${toneClass}`} data-testid={`sidebar-section-${sectionId}`}>
        <button
          type="button"
          className="ns-sidebar-section-head"
          aria-expanded={!collapsed}
          onClick={() => toggleGroupCollapsed(sectionId)}
        >
          <span className="ns-group-name">{title}</span>
          <span className="mono ns-sidebar-count">{items.length}</span>
        </button>
        {!collapsed && <div className="ns-sidebar-section-list">{items.map((it) => renderTaskRow(it))}</div>}
      </div>
    );
  };

  return (
    <aside className="ns-task-sidebar" data-testid="unified-task-sidebar">
      <div className="task-types">
        {history ? (
          <button type="button" onClick={() => switchPage(kind)}>
            返回列表
          </button>
        ) : (
          (['all', 'plan', 'chat'] as const).map((k) => (
            <button key={k} type="button" aria-pressed={kind === k} onClick={() => switchPage(k)}>
              {{ all: '全部', plan: '规划', chat: '单聊' }[k]}{' '}
              {counted.filter((i) => k === 'all' || i.kind === k).length}
            </button>
          ))
        )}
      </div>
      {!history && selectedTag && (
        <button type="button" onClick={() => setSelectedTag('')}>
          #{selectedTag} ×
        </button>
      )}
      {!history && hidden.length > 0 && (
        <button
          type="button"
          onClick={() => {
            setSelectedTag('');
            setCollapsedGroups({});
            switchPage('all');
            onSelectTask(hidden[0]!);
          }}
        >
          筛选外 {hidden.length} 项待处理 · 查看
        </button>
      )}
      {snapshotError && (
        <button type="button" onClick={() => void refresh()}>
          列表刷新失败，内容可能过期 · 重试
        </button>
      )}
      <div className="ns-sidebar-scroll" ref={scroll}>
        {history ? (
          groupHistoryByRecency(archive).map((g) => renderSection(g.key, g.label, g.items))
        ) : (
          <>
            {feedbackItems.length > 0 && renderSection('snapshots', '现场快照', feedbackItems)}
            {tasksLoading && allItems.length === 0 ? (
              <div className="ns-sidebar-empty" data-testid="sidebar-loading">
                <div className="ns-loading-inline">
                  <span className="ns-loading-spinner" aria-hidden="true" />
                  <span className="muted">正在加载历史工作…</span>
                </div>
              </div>
            ) : prefs.groupBy === 'status' ? (
              <>
                {renderSection('waiting', '待处理', statusGroups.waiting, 'tone-waiting')}
                {renderSection('pinned', '持续关注', statusGroups.pinned, 'tone-pinned')}
                {renderSection('active', '进行中', statusGroups.active, 'tone-active')}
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
                {prefs.showCompleted &&
                  statusGroups.historyGroups.map((hg) =>
                    renderSection('history-' + hg.key, '已完成 · ' + hg.label, hg.items, 'tone-history'),
                  )}
                {statusGroups.pinned.length === 0 &&
                  statusGroups.waiting.length === 0 &&
                  statusGroups.active.length === 0 &&
                  statusGroups.waitingRule.length === 0 &&
                  statusGroups.history.length === 0 && (
                    <div className="ns-sidebar-empty">
                      <div className="muted">
                        {selectedTag || kind !== 'all' ? '暂无匹配任务' : '暂无活跃任务'}
                      </div>
                    </div>
                  )}
              </>
            ) : (
              <>
                {wsGroups.waitingAll.length > 0 && (
                  <details>
                    <summary>跨工作区待处理 · {wsGroups.waitingAll.length}</summary>
                    {wsGroups.waitingAll.map((i) => (
                      <button type="button" key={i.key} onClick={() => onSelectTask(i)}>
                        {i.title}
                      </button>
                    ))}
                  </details>
                )}
                {wsGroups.groups.map((grp) => {
                  const gid = `ws:${grp.workspaceId}`;
                  const collapsed = Boolean(collapsedGroups[page + gid]);
                  return (
                    <div
                      key={grp.workspaceId}
                      className="ns-ws-group-card"
                      data-testid={`sidebar-ws-group-${grp.workspaceId}`}
                    >
                      <div className="ns-ws-group-head">
                        <button
                          type="button"
                          className="ns-ws-group-toggle"
                          aria-expanded={!collapsed}
                          onClick={() => toggleGroupCollapsed(gid)}
                        >
                          <span className="ns-group-name">{grp.displayName}</span>
                          {grp.waitingCount > 0 && (
                            <span className="pill ask">{grp.waitingCount} 待处理</span>
                          )}
                        </button>
                        {grp.workspace && (
                          <div className="row" style={{ gap: 2 }}>
                            <button
                              type="button"
                              className="ns-icon-btn"
                              title={`在「${grp.displayName}」新建单聊`}
                              onClick={() =>
                                onOpenLaunchModal({
                                  workspaceId: grp.workspace!.id,
                                })
                              }
                            >
                              +
                            </button>
                            <button
                              type="button"
                              className="ns-icon-btn"
                              title="工作区设置与别名"
                              onClick={onOpenWorkspaceSettings}
                            >
                              ⚙
                            </button>
                          </div>
                        )}
                      </div>
                      {!collapsed && (
                        <div className="ns-sidebar-section-list">
                          {grp.items.length === 0 ? (
                            <div className="muted" style={{ fontSize: 11.5, padding: '6px 8px' }}>
                              暂无任务
                            </div>
                          ) : (
                            grp.items.map((it) => renderTaskRow(it, false))
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </>
            )}
          </>
        )}
      </div>
      {!history && (
        <button
          type="button"
          className="ns-sidebar-section-head"
          data-testid="sidebar-show-history-btn"
          onClick={() => switchPage(kind, true)}
        >
          历史与已完成 · {archive.length}
        </button>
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
              {tools.workspaceId ? wsMap.get(tools.workspaceId)?.title : '全局'} · {tools.statusLabel} ·{' '}
              {formatRelativeTime(tools.updatedAtMs)}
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
          工作区管理<span className="ns-sidebar-count">{workspaces.length}</span>
        </button>
        <div className="ns-sidebar-settings-anchor" ref={settingsAnchorRef}>
          <button
            type="button"
            className={`ns-icon-btn ${settingsOpen ? 'active' : ''}`}
            data-testid="sidebar-settings-btn"
            title="任务列表显示设置"
            aria-label="任务列表显示设置"
            aria-expanded={settingsOpen}
            onClick={() => setSettingsOpen((prev) => !prev)}
          >
            筛选
          </button>
          {settingsOpen && (
            <div className="ns-sidebar-settings-popover" data-testid="sidebar-settings-popover">
              <div className="ns-sidebar-pop-title">列表显示方式</div>
              <select
                aria-label="标签"
                value={selectedTag}
                onChange={(e) => {
                  setSelectedTag(e.target.value);
                  setSettingsOpen(false);
                }}
              >
                <option value="">全部标签</option>
                {allTags.map((t) => (
                  <option key={t.tag}>{t.tag}</option>
                ))}
              </select>
              <label className="ns-sidebar-radio-row">
                <input
                  type="radio"
                  name="sidebar-group-by"
                  data-testid="sidebar-groupby-status"
                  checked={prefs.groupBy === 'status'}
                  onChange={() => updatePrefs({ groupBy: 'status' })}
                />
                <span>按状态分组（默认）</span>
              </label>
              <label className="ns-sidebar-radio-row">
                <input
                  type="radio"
                  name="sidebar-group-by"
                  data-testid="sidebar-groupby-workspace"
                  checked={prefs.groupBy === 'workspace'}
                  onChange={() => updatePrefs({ groupBy: 'workspace' })}
                />
                <span>按工作区分组</span>
              </label>
              <div className="ns-sidebar-pop-sep" />
              <label className="ns-sidebar-check-row">
                <input
                  type="checkbox"
                  data-testid="sidebar-show-completed"
                  checked={prefs.showCompleted}
                  onChange={(e) => updatePrefs({ showCompleted: e.target.checked })}
                />
                <span>展示已完成工作</span>
              </label>
              <div className="muted" style={{ fontSize: 11, marginTop: 4 }}>
                持续关注的已完成任务会始终保留在列表中。
              </div>
            </div>
          )}
        </div>
      </div>

      {pendingDeleteItem &&
        createPortal(
          <div className="modal-backdrop" data-testid="sidebar-delete-confirm-modal">
            <button
              type="button"
              className="modal-scrim-btn"
              aria-label="取消删除"
              onClick={() => {
                if (!deletingTask) {
                  setPendingDeleteItem(null);
                  setDeleteError(null);
                }
              }}
            />
            <div
              className="card col"
              role="dialog"
              aria-modal="true"
              aria-label={`确认删除${KIND_TITLE[pendingDeleteItem.kind]}`}
              style={{ width: 'min(420px, 92vw)', gap: 12, zIndex: 1 }}
            >
              <div className="section-title" style={{ fontSize: 15 }}>
                确认删除{KIND_TITLE[pendingDeleteItem.kind]}
              </div>
              <div style={{ fontSize: 13.5, lineHeight: 1.5 }}>
                {pendingDeleteItem.workspaceId ? wsMap.get(pendingDeleteItem.workspaceId)?.title : '全局'} ·{' '}
                {pendingDeleteItem.kind === 'plan'
                  ? '将删除整条规划及画布记录，要保留记录可取消后选择标记完成。'
                  : ''}
                确定要删除「{pendingDeleteItem.title}」吗？删除后将无法恢复。
              </div>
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
                  onClick={() => {
                    setPendingDeleteItem(null);
                    setDeleteError(null);
                  }}
                >
                  取消 (Esc)
                </button>
                <button
                  type="button"
                  className="danger"
                  data-testid="sidebar-delete-confirm-btn"
                  disabled={deletingTask}
                  onClick={() => void handleConfirmDelete()}
                >
                  {deletingTask ? '删除中...' : '确认删除'}
                </button>
              </div>
            </div>
          </div>,
          document.body,
        )}
    </aside>
  );
}
