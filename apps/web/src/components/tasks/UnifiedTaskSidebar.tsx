import { getWorkspaceDisplayName, type WorkspaceConfig, type WorkspaceId } from '@nan-studio/protocol';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useStudio } from '../../studio/StudioContext.js';
import {
  buildStatusGroupedSidebar,
  buildUnifiedTaskItems,
  buildWorkspaceGroupedSidebar,
  collectUnifiedTags,
  filterTasksByTag,
  loadSidebarPrefs,
  type SidebarPrefs,
  saveSidebarPrefs,
  type UnifiedTaskItem,
} from '../../studio/taskSidebarModel.js';
import { InlineTagList, InlineTitleEditor, PinToggleButton } from './WorkMetaControls.js';

export interface UnifiedTaskSidebarProps {
  readonly activeTask: { readonly kind: 'case' | 'work' | 'chat'; readonly id: string } | null;
  readonly onSelectTask: (item: UnifiedTaskItem) => void;
  readonly onOpenLaunchModal: (opts?: {
    readonly mode?: 'chat' | 'work' | 'case';
    readonly workspaceId?: WorkspaceId;
  }) => void;
  readonly onOpenWorkspaceSettings: () => void;
  readonly onCollapse?: () => void;
}

const KIND_ICON: Readonly<Record<UnifiedTaskItem['kind'], string>> = {
  case: '🗺',
  work: '⚡',
  chat: '💬',
};

const KIND_TITLE: Readonly<Record<UnifiedTaskItem['kind'], string>> = {
  case: '规划图',
  work: '轻度流',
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
  onCollapse,
}: UnifiedTaskSidebarProps) {
  const { cases, works, runs, inbox, leases, config, dispatchResult } = useStudio();
  const [prefs, setPrefs] = useState<SidebarPrefs>(loadSidebarPrefs);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [selectedTag, setSelectedTag] = useState('');
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [tagPickerKey, setTagPickerKey] = useState<string | null>(null);
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});
  const [pinningKeys, setPinningKeys] = useState<Record<string, boolean>>({});
  const settingsAnchorRef = useRef<HTMLDivElement | null>(null);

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

  const allItems = useMemo(
    () => buildUnifiedTaskItems({ cases, works, runs, inbox, leases }),
    [cases, works, runs, inbox, leases],
  );

  const allTags = useMemo(() => collectUnifiedTags(allItems), [allItems]);
  const filteredItems = useMemo(() => filterTasksByTag(allItems, selectedTag), [allItems, selectedTag]);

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
    if (item.kind === 'case') {
      const res = await dispatchResult({ type: 'case.update_meta', caseId: item.id, ...patch });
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
    } finally {
      setPinningKeys((prev) => {
        const next = { ...prev };
        delete next[item.key];
        return next;
      });
    }
  };

  const toggleGroupCollapsed = (groupId: string) => {
    setCollapsedGroups((prev) => ({ ...prev, [groupId]: !prev[groupId] }));
  };

  const renderTaskRow = (item: UnifiedTaskItem, showWorkspaceLine2 = true) => {
    const isActive = activeTask?.kind === item.kind && activeTask.id === item.id;
    const ws = item.workspaceId ? wsMap.get(item.workspaceId) : undefined;
    const wsLabel = ws ? getWorkspaceDisplayName(ws) : item.workspaceId ? String(item.workspaceId) : '全局';
    const timeLabel = formatRelativeTime(item.sortTimestamp);

    return (
      <div
        key={item.key}
        data-testid={`sidebar-task-${item.kind}-${item.id}`}
        data-active={isActive ? 'true' : 'false'}
        data-bucket={item.bucket}
        className={`ns-task-row ${isActive ? 'active' : ''}`}
      >
        <button
          type="button"
          className="ns-task-hitarea"
          aria-label={`打开任务 ${item.title}`}
          onClick={() => onSelectTask(item)}
        />
        {/* Line 1: Kind icon + inline title + status badge */}
        <div className="ns-task-row-line1">
          <span className="ns-task-kind-icon" title={KIND_TITLE[item.kind]}>
            {KIND_ICON[item.kind]}
          </span>
          <InlineTitleEditor
            title={item.title}
            editing={editingKey === item.key}
            onEditingChange={(ed) => setEditingKey(ed ? item.key : null)}
            onSave={(nextTitle) => dispatchMeta(item, { title: nextTitle })}
            testIdPrefix={`task-title-${item.kind}-${item.id}`}
            className="ns-task-title-editor"
          />
          <span
            className={`ns-task-status-pill bucket-${item.bucket}`}
            title={item.attentionText ?? item.statusLabel}
          >
            {item.statusLabel}
          </span>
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
            {timeLabel && <span className="ns-task-time">{timeLabel}</span>}
          </div>
          <div className="ns-task-row-actions">
            <PinToggleButton
              size="sm"
              pinned={item.pinned}
              busy={Boolean(pinningKeys[item.key])}
              testId={`task-pin-${item.kind}-${item.id}`}
              onToggle={() => void handleTogglePin(item)}
            />
            <InlineTagList
              tags={item.tags}
              maxVisible={2}
              activeTag={selectedTag}
              onTagClick={(t) => setSelectedTag((prev) => (prev.toLowerCase() === t.toLowerCase() ? '' : t))}
              allTags={allTags}
              onChangeTags={(nextTags) => dispatchMeta(item, { tags: nextTags })}
              pickerOpen={tagPickerKey === item.key}
              onPickerOpenChange={(open) => setTagPickerKey(open ? item.key : null)}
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
    const collapsed = Boolean(collapsedGroups[sectionId]);
    return (
      <div className={`ns-sidebar-section ${toneClass}`} data-testid={`sidebar-section-${sectionId}`}>
        <button
          type="button"
          className="ns-sidebar-section-head"
          onClick={() => toggleGroupCollapsed(sectionId)}
        >
          <span>
            {collapsed ? '▶' : '▼'} {title}
          </span>
          <span className="mono ns-sidebar-count">{items.length}</span>
        </button>
        {!collapsed && <div className="ns-sidebar-section-list">{items.map((it) => renderTaskRow(it))}</div>}
      </div>
    );
  };

  return (
    <aside className="ns-task-sidebar" data-testid="unified-task-sidebar">
      <div className="ns-sidebar-header">
        <button
          type="button"
          className="btn-amber-solid ns-sidebar-new-btn"
          data-testid="sidebar-new-task-btn"
          onClick={() => onOpenLaunchModal()}
        >
          + 新建
        </button>
        <div className="row" style={{ gap: 4 }}>
          <div className="ns-sidebar-settings-anchor" ref={settingsAnchorRef}>
            <button
              type="button"
              className={`ns-icon-btn ${settingsOpen ? 'active' : ''}`}
              data-testid="sidebar-settings-btn"
              title="列表分组与展示设置"
              aria-expanded={settingsOpen}
              onClick={() => setSettingsOpen((prev) => !prev)}
            >
              ⚙
            </button>
            {settingsOpen && (
              <div className="ns-sidebar-settings-popover" data-testid="sidebar-settings-popover">
                <div className="ns-sidebar-pop-title">列表显示方式</div>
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
          {onCollapse && (
            <button
              type="button"
              className="ns-icon-btn"
              data-testid="sidebar-collapse-btn"
              title="收起任务栏"
              onClick={onCollapse}
            >
              ◧
            </button>
          )}
        </div>
      </div>

      {allTags.length > 0 && (
        <div className="ns-sidebar-tags-bar" data-testid="sidebar-tag-filter-bar">
          {selectedTag && (
            <button
              type="button"
              className="ns-tag-filter-chip active"
              onClick={() => setSelectedTag('')}
              title="清除标签筛选"
            >
              #{selectedTag} ×
            </button>
          )}
          {allTags
            .filter((t) => t.tag.toLowerCase() !== selectedTag.toLowerCase())
            .slice(0, 6)
            .map((t) => (
              <button
                key={t.tag}
                type="button"
                className="ns-tag-filter-chip"
                onClick={() => setSelectedTag(t.tag)}
              >
                #{t.tag} <span className="muted">{t.count}</span>
              </button>
            ))}
        </div>
      )}

      <div className="ns-sidebar-scroll">
        {prefs.groupBy === 'status' ? (
          <>
            {renderSection('pinned', '📌 持续关注', statusGroups.pinned, 'tone-pinned')}
            {renderSection('waiting', '⚡ 待处理', statusGroups.waiting, 'tone-waiting')}
            {renderSection('active', '🔵 进行中', statusGroups.active, 'tone-active')}
            {renderSection('waitingRule', '⏳ 等待中', statusGroups.waitingRule)}
            {prefs.showCompleted &&
              statusGroups.historyGroups.map((hg) =>
                renderSection(`history-${hg.key}`, `✅ 已完成 · ${hg.label}`, hg.items),
              )}
            {statusGroups.pinned.length === 0 &&
              statusGroups.waiting.length === 0 &&
              statusGroups.active.length === 0 &&
              statusGroups.waitingRule.length === 0 &&
              statusGroups.history.length === 0 && (
                <div className="ns-sidebar-empty">
                  <div className="muted">暂无活跃任务</div>
                  <button type="button" className="btn-amber-outline" onClick={() => onOpenLaunchModal()}>
                    + 发起新任务
                  </button>
                </div>
              )}
          </>
        ) : (
          <>
            {renderSection('ws-waiting-all', '⚡ 待处理（跨工作区）', wsGroups.waitingAll, 'tone-waiting')}
            {wsGroups.groups.map((grp) => {
              const gid = `ws:${grp.workspaceId}`;
              const collapsed = Boolean(collapsedGroups[gid]);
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
                      onClick={() => toggleGroupCollapsed(gid)}
                    >
                      <span>
                        {collapsed ? '▶' : '▼'} {grp.displayName}
                      </span>
                      {grp.waitingCount > 0 && <span className="pill ask">{grp.waitingCount} 待处理</span>}
                    </button>
                    {grp.workspace && (
                      <div className="row" style={{ gap: 2 }}>
                        <button
                          type="button"
                          className="ns-icon-btn"
                          title={`在「${grp.displayName}」新建任务`}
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
      </div>

      <div className="ns-sidebar-footer">
        <button
          type="button"
          className="ns-sidebar-footer-btn"
          data-testid="sidebar-manage-workspaces-btn"
          onClick={onOpenWorkspaceSettings}
        >
          工作区管理与别名 ({workspaces.length})
        </button>
      </div>
    </aside>
  );
}
