import { getWorkspaceDisplayName, isStandaloneChatRun } from '@nan-studio/protocol';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useInteraction } from '../../interaction/InteractionContext.js';
import {
  DEFAULT_ACTIONS,
  formatBindingForDisplay,
  resolveActionBindings,
} from '../../interaction/keymapModel.js';
import {
  type ActiveTaskSelection,
  type SettingsSubTab,
  type StudioViewId,
  useStudio,
} from '../../studio/StudioContext.js';
import { PLAN_STATUS_LABELS, WORK_STATUS_LABELS } from '../../studio/taskSidebarModel.js';
import { ASSET_KIND_LABELS } from '../assets/assetFormatters.js';
import { ModelBadge } from '../engines/ModelBadge.js';

function deriveScope(
  view: StudioViewId,
  activeTask: ActiveTaskSelection,
  settingsSubTab: SettingsSubTab,
): string {
  if (view === 'work') return activeTask?.kind === 'chat' ? 'chat' : 'global';
  if (view === 'settings') return settingsSubTab === 'workspaces' ? 'workspaces' : 'settings';
  if (view === 'agents') return 'agents';
  return 'global';
}

type PaletteTab = 'all' | 'commands' | 'runs' | 'workspaces' | 'agents';

interface PaletteEntry {
  readonly id: string;
  readonly kindLabel: string;
  readonly title: string;
  readonly subtitle?: import('react').ReactNode;
  readonly shortcut?: string;
  readonly searchText: string;
  readonly category: Exclude<PaletteTab, 'all'> | 'canvas';
  readonly onExecute: () => void | Promise<void>;
}

const TAB_DEFS: readonly { readonly id: PaletteTab; readonly label: string }[] = [
  { id: 'all', label: '全部' },
  { id: 'commands', label: '命令' },
  { id: 'runs', label: '单聊会话' },
  { id: 'workspaces', label: '工作区' },
  { id: 'agents', label: '智能体与资产' },
];

export function CommandPalette() {
  const {
    canvasSearchRef,
    workspaceSwitchGuardRef,
    palette,
    closePalette,
    prefs,
    isMac,
    executeAction,
    copyToClipboard,
    showToast,
  } = useInteraction();
  const {
    config,
    runs,
    plans,
    works,
    activeWorkspaceId,
    activeTask,
    settingsSubTab,
    selectWorkspace,
    setAgentsSubTab,
    openChatRun,
    openPlan,
    openWork,
    setView,
    view,
  } = useStudio();

  const [tab, setTab] = useState<PaletteTab>('all');
  const [query, setQuery] = useState('');
  const [activeIdx, setActiveIdx] = useState(0);

  const inputRef = useRef<HTMLInputElement | null>(null);
  const rowRefs = useRef<(HTMLButtonElement | null)[]>([]);

  useEffect(() => {
    if (!palette.open) return;
    setTab(palette.mode === 'commands' || palette.mode === 'workspaces' ? palette.mode : 'all');
    setQuery('');
    setActiveIdx(0);
    window.requestAnimationFrame(() => inputRef.current?.focus());
  }, [palette.open, palette.mode]);

  const effectiveTab: PaletteTab = query.startsWith('>') ? 'commands' : tab;
  const searchNeedle = (query.startsWith('>') ? query.slice(1) : query).trim().toLowerCase();

  const allEntries = useMemo<readonly PaletteEntry[]>(() => {
    const entries: PaletteEntry[] = [];

    const entityEntries: PaletteEntry[] = [];
    if (palette.open && view === 'work' && searchNeedle) {
      for (const item of canvasSearchRef.current?.() ?? [])
        entityEntries.push({
          id: 'canvas:' + item.id,
          title: item.title,
          kindLabel: item.kind,
          category: 'canvas',
          searchText: (item.title + ' ' + item.id).toLowerCase(),
          onExecute: item.locate,
        });
    }
    const chatRuns = [...runs].filter(isStandaloneChatRun).sort((a, b) => b.updatedAtMs - a.updatedAtMs);
    for (const r of chatRuns) {
      entityEntries.push({
        id: `run:${r.id}`,
        kindLabel: '会话',
        title: r.title || r.id,
        subtitle: (
          <>
            <ModelBadge
              engine={r.engine}
              config={r.resolvedModelConfig}
              model={r.model}
              source="recorded"
              compact
            />{' '}
            · {r.turnCount} 轮 · {r.id}
          </>
        ),
        searchText: `${r.title} ${r.id} ${r.engine}`.toLowerCase(),
        category: 'runs',
        onExecute: () => openChatRun(r.id),
      });
    }

    for (const c of [...plans].sort((a, b) => b.updatedAtMs - a.updatedAtMs)) {
      entityEntries.push({
        id: `plan:${c.id}`,
        kindLabel: '规划图',
        title: c.title || c.id,
        subtitle: `${PLAN_STATUS_LABELS[c.status] ?? '未知状态'} · ${c.id}`,
        searchText: `${c.title} ${c.id} ${(c.tags ?? []).join(' ')}`.toLowerCase(),
        category: 'runs',
        onExecute: () => openPlan(c.id),
      });
    }

    for (const w of [...works].filter((item) => !item.planId).sort((a, b) => b.updatedAtMs - a.updatedAtMs)) {
      entityEntries.push({
        id: `work:${w.id}`,
        kindLabel: '子规划',
        title: w.title || w.id,
        subtitle: `${WORK_STATUS_LABELS[w.status] ?? '未知状态'} · ${w.id}`,
        searchText: `${w.title} ${w.id} ${(w.tags ?? []).join(' ')}`.toLowerCase(),
        category: 'runs',
        onExecute: () => openWork(w.id),
      });
    }

    for (const ws of config?.workspaces ?? []) {
      const isCur = ws.id === activeWorkspaceId;
      const displayName = getWorkspaceDisplayName(ws);
      entityEntries.push({
        id: `ws:${ws.id}`,
        kindLabel: '工作区',
        title: displayName,
        subtitle: `${isCur ? '当前 · ' : ''}${ws.alias ? `${ws.title} · ` : ''}${ws.rootPath}`,
        searchText: `${displayName} ${ws.alias ?? ''} ${ws.title} ${ws.id} ${ws.rootPath}`.toLowerCase(),
        category: 'workspaces',
        onExecute: async () => {
          if (isCur || workspaceSwitchGuardRef.current?.(ws.id) === false) return;
          if (!(await selectWorkspace(ws.id))) showToast('切换工作区失败，请重试');
        },
      });
    }

    for (const ag of config?.agents ?? []) {
      const name = ag.config?.name ?? ag.id;
      entityEntries.push({
        id: `agent:${ag.id}`,
        kindLabel: '智能体',
        title: name,
        subtitle: (
          <>
            {ag.id} ·{' '}
            {ag.config ? (
              <ModelBadge
                engine={ag.config.engine}
                config={ag.config.resolvedModelConfig ?? ag.config.modelConfig}
                aliases={config?.settings.engines[ag.config.engine]?.aliases}
                model={ag.config.model}
                compact
              />
            ) : (
              '配置无效'
            )}
          </>
        ),
        searchText:
          `${name} ${ag.id} ${ag.config?.engine ?? ''} ${ag.config?.description ?? ''}`.toLowerCase(),
        category: 'agents',
        onExecute: () => {
          setAgentsSubTab('agents');
          setView('agents');
        },
      });
    }

    for (const asset of config?.assets ?? []) {
      entityEntries.push({
        id: `asset:${asset.kind}:${asset.id}`,
        kindLabel: `资产/${ASSET_KIND_LABELS[asset.kind]}`,
        title: asset.id,
        subtitle: `复制资产正文并前往基础资产`,
        searchText: `${asset.id} ${asset.kind} ${asset.layer}`.toLowerCase(),
        category: 'agents',
        onExecute: () => {
          void copyToClipboard(asset.content, `已复制资产 ${asset.id}`);
          setAgentsSubTab('assets');
          setView('agents');
        },
      });
    }

    const derivedScope = deriveScope(view, activeTask, settingsSubTab);
    const commandEntries: PaletteEntry[] = [];
    for (const action of DEFAULT_ACTIONS) {
      if (action.id === 'app.dismiss') continue;
      if (action.scope !== 'global' && action.scope !== derivedScope) continue;
      const bindings = resolveActionBindings(action.id, prefs);
      const shortcut = bindings[0] ? formatBindingForDisplay(bindings[0], isMac) : undefined;
      commandEntries.push({
        id: `cmd:${action.id}`,
        kindLabel: action.category,
        title: action.title,
        ...(shortcut ? { shortcut } : {}),
        searchText:
          `${action.title} ${action.id} ${action.category} ${action.keywords.join(' ')}`.toLowerCase(),
        category: 'commands',
        onExecute: () => executeAction(action.id),
      });
    }

    if (palette.mode === 'quick-open') {
      entries.push(...entityEntries, ...commandEntries);
    } else {
      entries.push(...commandEntries, ...entityEntries);
    }

    return entries;
  }, [
    canvasSearchRef,
    palette.open,
    searchNeedle,
    activeTask,
    activeWorkspaceId,
    plans,
    config?.agents,
    config?.settings.engines,
    config?.assets,
    config?.workspaces,
    copyToClipboard,
    executeAction,
    isMac,
    openPlan,
    openChatRun,
    openWork,
    palette.mode,
    prefs,
    runs,
    selectWorkspace,
    workspaceSwitchGuardRef,
    setAgentsSubTab,
    showToast,
    setView,
    settingsSubTab,
    view,
    works,
  ]);

  const filtered = useMemo(() => {
    const byTab =
      effectiveTab === 'all' ? allEntries : allEntries.filter((entry) => entry.category === effectiveTab);
    if (!searchNeedle) return byTab.slice(0, 60);
    const tokens = searchNeedle.split(/\s+/).filter(Boolean);
    return byTab.filter((entry) => tokens.every((tok) => entry.searchText.includes(tok))).slice(0, 60);
  }, [allEntries, effectiveTab, searchNeedle]);

  useEffect(() => {
    const el = rowRefs.current[activeIdx];
    el?.scrollIntoView({ block: 'nearest' });
  }, [activeIdx]);

  if (!palette.open) return null;

  const runEntry = (entry: PaletteEntry | undefined) => {
    if (!entry) return;
    closePalette(false);
    void entry.onExecute();
  };

  const handleKeyDown = (ev: React.KeyboardEvent<HTMLDivElement>) => {
    if (ev.key === 'Escape') {
      ev.preventDefault();
      ev.stopPropagation();
      closePalette(true);
      return;
    }
    if (ev.key === 'ArrowDown') {
      ev.preventDefault();
      if (filtered.length > 0) {
        setActiveIdx((prev) => (prev + 1) % filtered.length);
      }
      return;
    }
    if (ev.key === 'ArrowUp') {
      ev.preventDefault();
      if (filtered.length > 0) {
        setActiveIdx((prev) => (prev - 1 + filtered.length) % filtered.length);
      }
      return;
    }
    if (ev.key === 'Tab') {
      ev.preventDefault();
      const idx = TAB_DEFS.findIndex((t) => t.id === effectiveTab);
      const nextIdx = ev.shiftKey
        ? (idx - 1 + TAB_DEFS.length) % TAB_DEFS.length
        : (idx + 1) % TAB_DEFS.length;
      const nextTab = TAB_DEFS[nextIdx];
      if (nextTab) setTab(nextTab.id);
      return;
    }
    if (ev.key === 'Enter') {
      ev.preventDefault();
      runEntry(filtered[activeIdx]);
    }
  };

  return (
    <div className="cmd-palette-backdrop" data-testid="command-palette">
      <button
        type="button"
        className="modal-scrim-btn"
        aria-label="关闭命令面板"
        onClick={() => closePalette(true)}
      />
      <div
        className="cmd-palette"
        role="dialog"
        aria-modal="true"
        aria-label="全站搜索与命令面板"
        onKeyDown={handleKeyDown}
      >
        <div className="cmd-palette-tabs" role="tablist">
          {TAB_DEFS.map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={effectiveTab === t.id}
              className={`cmd-palette-tab ${effectiveTab === t.id ? 'active' : ''}`}
              onClick={() => {
                setTab(t.id);
                setActiveIdx(0);
                if (t.id !== 'commands' && query.startsWith('>')) {
                  setQuery(query.slice(1).trimStart());
                }
                inputRef.current?.focus();
              }}
            >
              {t.label}
            </button>
          ))}
        </div>

        <div className="cmd-palette-input-wrap">
          <input
            ref={inputRef}
            type="text"
            className="cmd-palette-input"
            data-testid="command-palette-input"
            placeholder={
              effectiveTab === 'workspaces'
                ? '按名称、别名或路径搜索工作区'
                : '输入关键词搜索命令、会话、工作区或智能体（输入 > 仅搜命令）...'
            }
            value={query}
            onChange={(ev) => {
              setQuery(ev.target.value);
              setActiveIdx(0);
            }}
          />
        </div>

        <div className="cmd-palette-list" role="listbox">
          {filtered.length === 0 ? (
            <div className="cmd-palette-empty muted">未找到匹配命令或资源</div>
          ) : (
            filtered.map((entry, idx) => (
              <button
                key={entry.id}
                ref={(el) => {
                  rowRefs.current[idx] = el;
                }}
                type="button"
                role="option"
                aria-selected={activeIdx === idx}
                data-testid={`cmd-palette-row-${entry.id}`}
                className={`cmd-palette-row ${activeIdx === idx ? 'active' : ''}`}
                onMouseEnter={() => setActiveIdx(idx)}
                onClick={() => runEntry(entry)}
              >
                <div className="cmd-palette-row-main">
                  <span className="pill">{entry.kindLabel}</span>
                  <span className="cmd-palette-row-title">{entry.title}</span>
                  {entry.subtitle && <span className="cmd-palette-row-sub mono muted">{entry.subtitle}</span>}
                </div>
                {entry.shortcut && <kbd className="keymap-kbd-chip mono">{entry.shortcut}</kbd>}
              </button>
            ))
          )}
        </div>

        <div className="cmd-palette-footer muted">
          <span>↑↓ 选择 · Enter 执行 · Tab 切换分类 · Esc 关闭</span>
          <span>共 {filtered.length} 项</span>
        </div>
      </div>
    </div>
  );
}
