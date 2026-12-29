import { ExecutionLimits } from '../../components/canvas/settings/ExecutionLimits.js';
import { ModelBadge } from '../../components/engines/ModelBadge.js';
import { ResourceLockMonitor } from '../../components/locks/ResourceLockStatus.js';
import { WorkspaceMcp } from './WorkspaceMcp.js';
import '../workspaces.css';
import {
  type AssistMode,
  getWorkspaceDisplayName,
  type IsolationStrategy,
  isWorkspaceResourceLocksEnabled,
  type LandingMode,
  type LandingStyle,
  type ResourceLockRule,
  type WorkspaceBrowseResult,
  type WorkspaceCanvasConfig,
  type WorkspaceInspectResult,
  type WorkspaceLandingConfig,
  type WorkspaceWorktreeConfig,
} from '@nan-studio/protocol';
import { useEffect, useState } from 'react';
import { IconCheck, IconDocument, IconRefresh } from '../../components/Icons.js';
import {
  useInteraction,
  useRegisterActionHandlers,
  useRegisterContextMenuProvider,
} from '../../interaction/InteractionContext.js';
import { useStudio } from '../../studio/StudioContext.js';
import { ISOLATION_LABELS } from '../../studio/workspaceLabels.js';

const TOPOLOGY_LABELS: Record<string, string> = {
  single_git: '单 Git 仓库',
  root_with_subrepos: 'Git 主仓 + 子仓库',
  multi_repo: '多 Git 子目录',
  non_git: '普通目录（非 Git）',
};

export function WorkspacesView() {
  const {
    client,
    config,
    activeWorkspaceId,
    selectWorkspace,
    setView,
    refresh,
    reloadConfig,
    focusWorkspaceSettingsId,
    clearFocusWorkspaceSettings,
  } = useStudio();
  const { copyToClipboard } = useInteraction();

  const [selected, setSelected] = useState('');
  const [search, setSearch] = useState('');
  const [section, setSection] = useState('概览');
  const [adding, setAdding] = useState(false);
  const [globalPage, setGlobalPage] = useState(false);
  const [counts, setCounts] = useState<
    Record<string, { text: string; problems: number; engine: import('@nan-studio/protocol').EngineId }>
  >({});

  const [rootPath, setRootPath] = useState('');
  const [title, setTitle] = useState('');
  const [aliasInput, setAliasInput] = useState('');
  const [wsIdInput, setWsIdInput] = useState('');
  const [aliasEdits, setAliasEdits] = useState<Record<string, string>>({});
  const [isolation, setIsolation] = useState<IsolationStrategy | ''>('');
  const [setCurrent, setSetCurrent] = useState(true);
  const [inspected, setInspected] = useState<WorkspaceInspectResult | null>(null);
  const [inspecting, setInspecting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [browseLoading, setBrowseLoading] = useState(false);
  const [browseError, setBrowseError] = useState<string | null>(null);
  const [browseData, setBrowseData] = useState<WorkspaceBrowseResult | null>(null);
  const [browseFilter, setBrowseFilter] = useState('');
  const [feedback, setFeedback] = useState<{
    readonly kind: 'ok' | 'warn' | 'err';
    readonly text: string;
  } | null>(null);
  const [topoMap, setTopoMap] = useState<Record<string, string>>({});
  const [newLockDrafts, setNewLockDrafts] = useState<
    Record<string, { id: string; label: string; capacity: number; description: string }>
  >({});
  const [newGlobalLockDraft, setNewGlobalLockDraft] = useState<{
    id: string;
    label: string;
    capacity: number;
    description: string;
  }>({ id: '', label: '', capacity: 1, description: '' });
  const [expandedAdvWtWs, setExpandedAdvWtWs] = useState<Record<string, boolean>>({});
  const [highlightedWsId, setHighlightedWsId] = useState<string | null>(null);
  const [blockingLeasesByWs, setBlockingLeasesByWs] = useState<
    Record<string, readonly { leaseId: string; branchName?: string; status: string }[]>
  >({});

  const workspaces = config?.workspaces ?? [];
  const globalLocks = config?.settings.globalResourceLocks ?? [];

  useEffect(() => {
    if (!focusWorkspaceSettingsId) return;

    setSelected(focusWorkspaceSettingsId);
    setSection('工程设置');
    setGlobalPage(false);
    setHighlightedWsId(focusWorkspaceSettingsId);
    const raf = window.requestAnimationFrame(() => {
      document
        .querySelector(`[data-testid="workspace-card-${focusWorkspaceSettingsId}"]`)
        ?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    });
    const timer = window.setTimeout(() => {
      setHighlightedWsId((cur) => (cur === focusWorkspaceSettingsId ? null : cur));
    }, 2400);
    clearFocusWorkspaceSettings();
    return () => {
      window.cancelAnimationFrame(raf);
      window.clearTimeout(timer);
    };
  }, [focusWorkspaceSettingsId, clearFocusWorkspaceSettings]);

  const saveGlobalLocks = async (nextGlobalLocks: readonly ResourceLockRule[], okMsg?: string) => {
    if (!config) return;
    const nextSettings = {
      ...config.settings,
      recoveryLockInitialized: true,
      globalResourceLocks: nextGlobalLocks,
    };
    const res = await client.putConfig(
      'settings',
      'settings',
      JSON.stringify(nextSettings, null, 2),
      config.settingsEtag,
    );
    if (!res.ok) {
      setFeedback({ kind: 'err', text: `保存通道全局锁失败：${res.error.message}` });
      return;
    }
    if (okMsg) setFeedback({ kind: 'ok', text: okMsg });
    await reloadConfig();
    await refresh();
  };

  const handleUpsertGlobalLock = async (rule: ResourceLockRule) => {
    const cleanId = rule.id.trim();
    if (!cleanId) return;
    const normalized: ResourceLockRule = {
      ...rule,
      id: cleanId,
      scope: 'global',
      capacity: Math.max(1, Math.floor(rule.capacity ?? 1)),
      enabled: rule.enabled !== false,
    };
    const exists = globalLocks.some((g) => g.id === cleanId);
    const nextList = exists
      ? globalLocks.map((g) => (g.id === cleanId ? { ...g, ...normalized } : g))
      : [...globalLocks, normalized];
    await saveGlobalLocks(nextList, `已保存通道全局锁 ${cleanId}`);
  };

  const handleDeleteGlobalLock = async (lockId: string) => {
    const nextList = globalLocks.filter((g) => g.id !== lockId);
    await saveGlobalLocks(nextList, `已移除通道全局锁 ${lockId}`);
  };

  const saveWorkspacesList = async (
    nextList: readonly (typeof workspaces)[number][],
    okMsg?: string,
    targetWsIdForErr?: string,
  ) => {
    if (!config) return;
    const res = await client.putConfig(
      'workspaces',
      'workspaces',
      JSON.stringify(
        {
          schemaVersion: 1,
          ...(config.activeWorkspaceId ? { activeWorkspaceId: config.activeWorkspaceId } : {}),
          workspaces: nextList,
        },
        null,
        2,
      ),
      config.workspacesEtag,
    );
    if (!res.ok) {
      const details = res.error.details as
        | { blockingLeases?: readonly { leaseId: string; branchName?: string; status: string }[] }
        | undefined;
      if (targetWsIdForErr && details?.blockingLeases) {
        setBlockingLeasesByWs((prev) => ({ ...prev, [targetWsIdForErr]: details.blockingLeases! }));
      }
      setFeedback({ kind: 'err', text: `保存工作区配置失败：${res.error.message}` });
      return;
    }
    if (targetWsIdForErr) {
      setBlockingLeasesByWs((prev) => {
        const next = { ...prev };
        delete next[targetWsIdForErr];
        return next;
      });
    }
    if (okMsg) setFeedback({ kind: 'ok', text: okMsg });
    await reloadConfig();
    await refresh();
  };

  const handleChangeWorkspaceIsolation = async (wsId: string, nextIso: IsolationStrategy) => {
    if (!config) return;
    const nextList = config.workspaces.map((w) => (w.id === wsId ? { ...w, isolation: nextIso } : w));
    await saveWorkspacesList(
      nextList,
      `已将 ${wsId} 工作策略切换为「${ISOLATION_LABELS[nextIso] ?? nextIso}」`,
      wsId,
    );
  };

  const handleUpdateWorkspaceWorktree = async (
    wsId: string,
    patch: { [K in keyof WorkspaceWorktreeConfig]?: WorkspaceWorktreeConfig[K] | undefined },
  ) => {
    if (!config) return;
    const nextList = config.workspaces.map((w) => {
      if (w.id !== wsId) return w;
      const merged: Record<string, unknown> = { ...(w.worktree ?? {}) };
      for (const [k, v] of Object.entries(patch)) {
        if (v === undefined) delete merged[k];
        else merged[k] = v;
      }
      return { ...w, worktree: merged as WorkspaceWorktreeConfig };
    });
    await saveWorkspacesList(nextList, `已更新 ${wsId} 工作树设置`);
  };

  const handleUpdateWorkspaceLanding = async (
    wsId: string,
    patch: { [K in keyof WorkspaceLandingConfig]?: WorkspaceLandingConfig[K] | undefined },
  ) => {
    if (!config) return;
    const nextList = config.workspaces.map((w) => {
      if (w.id !== wsId) return w;
      const merged: Record<string, unknown> = { ...(w.landing ?? {}) };
      for (const [k, v] of Object.entries(patch)) {
        if (v === undefined) delete merged[k];
        else merged[k] = v;
      }
      return { ...w, landing: merged as WorkspaceLandingConfig };
    });
    await saveWorkspacesList(nextList, `已更新 ${wsId} 默认合入设置`);
  };

  const handleToggleGlobalLockRef = async (wsId: string, lockId: string, checked: boolean) => {
    if (!config) return;
    const nextList = config.workspaces.map((w) => {
      if (w.id !== wsId) return w;
      const cur = new Set(w.globalLockRefs ?? []);
      if (checked) cur.add(lockId);
      else cur.delete(lockId);
      return { ...w, globalLockRefs: [...cur] };
    });
    await saveWorkspacesList(nextList, checked ? `已引用全局锁 ${lockId}` : `已移除全局锁引用 ${lockId}`);
  };

  const handleToggleResourceLocks = async (wsId: string, enabled: boolean) => {
    if (!config) return;
    const nextList = config.workspaces.map((w) =>
      w.id === wsId ? { ...w, resourceLocksEnabled: enabled } : w,
    );
    await saveWorkspacesList(
      nextList,
      enabled ? `已开启 ${wsId} 资源锁调度` : `已关闭 ${wsId} 资源锁调度（已保留规则）`,
    );
  };

  const handleUpsertLockRule = async (wsId: string, rule: ResourceLockRule) => {
    if (!config) return;
    const cleanId = rule.id.trim();
    if (!cleanId) return;
    const normalized: ResourceLockRule = {
      ...rule,
      id: cleanId,
      scope: 'workspace',
      capacity: Math.max(1, Math.floor(rule.capacity ?? 1)),
      enabled: rule.enabled !== false,
    };
    const nextList = config.workspaces.map((w) => {
      if (w.id !== wsId) return w;
      const prev = w.resourceLocks ?? [];
      const exists = prev.some((r) => r.id === cleanId);
      const nextRules = exists
        ? prev.map((r) => (r.id === cleanId ? { ...r, ...normalized } : r))
        : [...prev, normalized];
      return { ...w, resourceLocks: nextRules };
    });
    await saveWorkspacesList(nextList, `已保存私有锁 ${cleanId}`);
  };

  const handleDeleteLockRule = async (wsId: string, lockId: string) => {
    if (!config) return;
    const nextList = config.workspaces.map((w) =>
      w.id === wsId ? { ...w, resourceLocks: (w.resourceLocks ?? []).filter((r) => r.id !== lockId) } : w,
    );
    await saveWorkspacesList(nextList, `已移除私有锁 ${lockId}`);
  };

  useEffect(() => {
    if (!pickerOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setPickerOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [pickerOpen]);

  const inspectSelectedPath = async (targetPath: string) => {
    if (!client.inspectWorkspacePath) return;
    setInspecting(true);
    setFeedback(null);
    try {
      const res = await client.inspectWorkspacePath(targetPath);
      if (!res.ok) {
        setFeedback({ kind: 'err', text: `目录检测失败：${res.error.message}` });
        return;
      }
      setInspected(res.value);
      setTitle(res.value.suggestedTitle);
      setWsIdInput(res.value.suggestedId);
      setIsolation(res.value.recommendedIsolation);
      if (!res.value.exists || !res.value.isDirectory) {
        setFeedback({ kind: 'err', text: res.value.isolationWarning ?? '所选路径不可用。' });
      } else if (res.value.isolationWarning) {
        setFeedback({ kind: 'warn', text: res.value.isolationWarning });
      }
    } finally {
      setInspecting(false);
    }
  };

  const loadDirectoryListing = async (targetPath?: string) => {
    if (!client.browseWorkspaceDirectories) {
      setBrowseError('当前客户端不支持目录浏览。');
      return;
    }
    setBrowseLoading(true);
    setBrowseError(null);
    try {
      const res = await client.browseWorkspaceDirectories(targetPath);
      if (!res.ok) {
        setBrowseError(res.error.message);
        return;
      }
      setBrowseData(res.value);
      setBrowseFilter('');
    } finally {
      setBrowseLoading(false);
    }
  };

  const handleOpenPicker = () => {
    setPickerOpen(true);
    void loadDirectoryListing(rootPath || undefined);
  };

  useRegisterActionHandlers({
    'workspaces.pickDirectory': () => handleOpenPicker(),
  });

  useRegisterContextMenuProvider('workspaces-view', (req) => {
    if (req.target.kind !== 'workspace') return null;
    const targetId = req.target.id;
    const ws = workspaces.find((item) => item.id === targetId);
    if (!ws) return null;
    const isCurrent = activeWorkspaceId === ws.id;
    return [
      {
        kind: 'item',
        id: 'ws-set-current',
        label: '设为当前工作区',
        disabled: isCurrent,
        disabledReason: '当前已是激活工作区',
        onSelect: () => {
          void selectWorkspace(ws.id);
        },
      },
      {
        kind: 'item',
        id: 'ws-open-chat',
        label: '切换并前往单聊',
        onSelect: () => {
          void selectWorkspace(ws.id).then(() => setView('chat'));
        },
      },
      {
        kind: 'item',
        id: 'ws-probe-topo',
        label: '探测 Git 拓扑',
        onSelect: () => handleProbeTopo(ws.id),
      },
      {
        kind: 'submenu',
        id: 'ws-copy-sub',
        label: '复制',
        children: [
          {
            kind: 'item',
            id: 'ws-copy-path',
            label: '复制根目录路径',
            onSelect: () => {
              void copyToClipboard(ws.rootPath, '已复制工作区路径');
            },
          },
          {
            kind: 'item',
            id: 'ws-copy-id',
            label: '复制工作区 ID',
            onSelect: () => {
              void copyToClipboard(ws.id, '已复制工作区 ID');
            },
          },
        ],
      },
      { kind: 'separator', id: 'ws-sep-danger' },
      {
        kind: 'item',
        id: 'ws-remove',
        label: '从列表移除',
        danger: true,
        onSelect: () => handleRemove(ws.id),
      },
    ];
  });

  const handleChooseDirectory = (chosenPath: string) => {
    setPickerOpen(false);
    setRootPath(chosenPath);
    setTitle('');
    setAliasInput('');
    setWsIdInput('');
    setIsolation('');
    setInspected(null);
    void inspectSelectedPath(chosenPath);
  };

  const handleRegister = async () => {
    const trimmed = rootPath.trim();
    if (!trimmed) {
      setFeedback({ kind: 'warn', text: '请先选择要初始化的本地目录。' });
      return;
    }
    if (!client.registerWorkspace) return;
    setBusy(true);
    setFeedback(null);
    try {
      const res = await client.registerWorkspace({
        rootPath: trimmed,
        ...(wsIdInput.trim() ? { id: wsIdInput.trim() } : {}),
        ...(title.trim() ? { title: title.trim() } : {}),
        ...(aliasInput.trim() ? { alias: aliasInput.trim() } : {}),
        ...(isolation ? { isolation } : {}),
        configMode: 'repo',
        setCurrent,
      });
      if (!res.ok) {
        setFeedback({ kind: 'err', text: `初始化失败：${res.error.message}` });
        return;
      }

      setAdding(false);
      setSelected(res.value.workspace.id);
      setGlobalPage(false);
      setSection('概览');
      setSearch('');
      const msgs = [
        `工作区「${getWorkspaceDisplayName(res.value.workspace)}」已就绪，并已初始化配置目录 ${res.value.nsDirPath}`,
      ];
      if (res.value.warning) msgs.push(res.value.warning);
      setFeedback({
        kind: res.value.warning ? 'warn' : 'ok',
        text: msgs.join(' · '),
      });
      setRootPath('');
      setTitle('');
      setAliasInput('');
      setWsIdInput('');
      setIsolation('');
      setInspected(null);
      await refresh();
    } finally {
      setBusy(false);
    }
  };

  const handleProbeTopo = async (wsId: string) => {
    const res = await client.getWorkspaceTopology(wsId as never);
    if (res.ok) {
      setTopoMap((prev) => ({
        ...prev,
        [wsId]: `${TOPOLOGY_LABELS[res.value.kind] ?? res.value.kind}（${res.value.repos.length} 个仓库）`,
      }));
    } else {
      setTopoMap((prev) => ({ ...prev, [wsId]: `探测失败：${res.error.message}` }));
    }
  };

  const handleRemove = async (wsId: string) => {
    if (!client.removeWorkspace) return;
    if (!window.confirm('从列表移除此工作区？本地文件将保留。')) return;
    const res = await client.removeWorkspace(wsId as never);
    if (!res.ok) {
      setFeedback({ kind: 'err', text: `移除失败：${res.error.message}` });
      return;
    }
    setFeedback({ kind: 'ok', text: `已从列表移除工作区 ${wsId}（本地目录与 .ns 文件已保留）。` });
    await refresh();
  };

  const handleSaveWorkspaceAlias = async (wsId: string, nextAliasRaw: string) => {
    if (!config) return;
    const cleanAlias = nextAliasRaw.trim();
    const nextList = config.workspaces.map((w) => {
      if (w.id !== wsId) return w;
      const { alias: _drop, ...rest } = w;
      return cleanAlias ? { ...rest, alias: cleanAlias } : rest;
    });
    const res = await client.putConfig(
      'workspaces',
      'workspaces',
      JSON.stringify(
        {
          schemaVersion: 1,
          ...(config.activeWorkspaceId ? { activeWorkspaceId: config.activeWorkspaceId } : {}),
          workspaces: nextList,
        },
        null,
        2,
      ),
      config.workspacesEtag,
    );
    if (!res.ok) {
      setFeedback({ kind: 'err', text: `更新别名失败：${res.error.message}` });
      return;
    }
    setFeedback({ kind: 'ok', text: cleanAlias ? `已更新别名为「${cleanAlias}」` : '已清除工作区别名' });
    await reloadConfig();
    await refresh();
  };

  const handleUpdateWorkspaceCanvas = async (wsId: string, patch: Partial<WorkspaceCanvasConfig>) => {
    if (!config) return;
    const nextList = config.workspaces.map((w) =>
      w.id === wsId
        ? {
            ...w,
            canvas: {
              ...w.canvas,
              ...patch,
              manualDrag: patch.manualDrag ?? w.canvas?.manualDrag ?? false,
              topologyEditAssist: patch.topologyEditAssist ?? w.canvas?.topologyEditAssist ?? 'off',
            },
          }
        : w,
    );
    const res = await client.putConfig(
      'workspaces',
      'workspaces',
      JSON.stringify(
        {
          schemaVersion: 1,
          ...(config.activeWorkspaceId ? { activeWorkspaceId: config.activeWorkspaceId } : {}),
          workspaces: nextList,
        },
        null,
        2,
      ),
      config.workspacesEtag,
    );
    if (!res.ok) {
      setFeedback({ kind: 'err', text: `更新规划图偏好失败：${res.error.message}` });
      return;
    }
    await reloadConfig();
    await refresh();
  };

  const current =
    workspaces.find((w) => w.id === selected) ??
    workspaces.find((w) => w.id === activeWorkspaceId) ??
    workspaces[0];
  const filtered = workspaces.filter((w) =>
    [w.id, w.title, w.alias, w.rootPath].join(' ').toLowerCase().includes(search.trim().toLowerCase()),
  );
  return (
    <div className="col" data-testid="workspaces-view" style={{ gap: 14 }}>
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <div className="col" style={{ gap: 2 }}>
          <span className="section-title" style={{ fontSize: 16 }}>
            工作区管理
          </span>
        </div>
        <div className="row">
          <button type="button" onClick={() => setGlobalPage(!globalPage)}>
            {globalPage ? '返回工作区' : '全局资源管理'}
          </button>
          <button type="button" onClick={() => void refresh()}>
            <IconRefresh />
            <span>刷新列表</span>
          </button>

          <button
            type="button"
            className="primary"
            onClick={() => {
              setFeedback(null);
              setAdding(true);
            }}
          >
            ＋ 添加工作区
          </button>
        </div>
      </div>
      {!adding && (
        <>
          {' '}
          {feedback && (
            <div
              className={`notice-banner ${feedback.kind === 'err' ? 'error' : feedback.kind === 'warn' ? 'warn' : 'ok'}`}
              data-testid="workspace-feedback"
            >
              {feedback.text}
            </div>
          )}
        </>
      )}
      {adding && (
        <div className="modal-backdrop">
          <button
            type="button"
            className="modal-scrim-btn"
            aria-label="取消添加"
            onClick={() => setAdding(false)}
          />
          <div role="dialog" aria-label="添加工作区" className="ws-add">
            <section className="card col" style={{ gap: 10 }}>
              <div className="ws-between">
                <strong>添加工作区</strong>
                <button type="button" onClick={() => setAdding(false)}>
                  取消
                </button>
              </div>
              <div className="col" style={{ gap: 6 }}>
                <span className="muted">本地工作区目录（选定后自动检测）</span>
                <div className="row" style={{ gap: 8, alignItems: 'stretch' }}>
                  <div
                    className="card-subtle mono"
                    data-testid="workspace-selected-path"
                    style={{
                      flex: 1,
                      display: 'flex',
                      alignItems: 'center',
                      minHeight: 34,
                      fontSize: 12,
                      color: rootPath ? 'var(--text-primary)' : 'var(--text-muted)',
                      wordBreak: 'break-all',
                    }}
                  >
                    {rootPath || '尚未选择目录（点击右侧按钮从本地文件夹中挑选）'}
                  </div>
                  <button
                    type="button"
                    className="btn-amber-outline"
                    data-testid="workspace-pick-dir-btn"
                    disabled={inspecting || busy}
                    onClick={handleOpenPicker}
                  >
                    {inspecting ? '检测中...' : rootPath ? '重新选择' : '选择本地目录…'}
                  </button>
                </div>
              </div>

              {inspecting && (
                <div className="notice-banner" data-testid="workspace-inspecting-banner">
                  正在自动检测所选目录结构与 .ns 配置状态...
                </div>
              )}

              {inspected && (
                <div className="card-subtle col" style={{ gap: 4 }} data-testid="workspace-inspect-preview">
                  <div className="row" style={{ justifyContent: 'space-between' }}>
                    <span>自动检测结果</span>
                    <span className={`pill ${inspected.exists && inspected.isDirectory ? 'green' : 'red'}`}>
                      {inspected.exists && inspected.isDirectory ? '目录有效' : '目录无效'}
                    </span>
                  </div>
                  <div className="mono muted" style={{ fontSize: 11 }}>
                    路径：{inspected.resolvedPath}
                  </div>
                  <div className="row" style={{ flexWrap: 'wrap' }}>
                    <span className="pill">
                      拓扑：{TOPOLOGY_LABELS[inspected.topology.kind] ?? inspected.topology.kind}
                    </span>
                    <span className={`pill ${inspected.hasNsDir ? 'green' : 'accent'}`}>
                      {inspected.hasNsDir ? '已存在 .ns/' : '将新建 .ns/'}
                    </span>
                  </div>
                </div>
              )}

              <div className="grid-2">
                <label className="col" style={{ gap: 4 }}>
                  <span className="muted">显示标题（可选）</span>
                  <input
                    data-testid="workspace-title-input"
                    placeholder="留空自动使用目录名"
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                  />
                </label>
                <label className="col" style={{ gap: 4 }}>
                  <span className="muted">工作区别名（可选，全局优先显示）</span>
                  <input
                    data-testid="workspace-alias-input"
                    placeholder="例如：主仓、文档仓..."
                    value={aliasInput}
                    onChange={(e) => setAliasInput(e.target.value)}
                  />
                </label>
              </div>
              <label className="col" style={{ gap: 4 }}>
                <span className="muted">工作区 ID（可选）</span>
                <input
                  className="mono"
                  data-testid="workspace-id-input"
                  placeholder="留空自动生成 slug"
                  value={wsIdInput}
                  onChange={(e) => setWsIdInput(e.target.value)}
                />
              </label>

              <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap' }}>
                <label className="row" style={{ gap: 6 }}>
                  <span className="muted">隔离策略</span>
                  <select
                    data-testid="workspace-isolation-select"
                    value={isolation}
                    onChange={(e) => setIsolation(e.target.value as IsolationStrategy | '')}
                  >
                    <option value="">自动（Git 用独立工作树，非 Git 用任务间串行）</option>
                    <option value="serial">任务间串行（兼容非 Git）</option>
                    <option value="direct">不限制（主目录直接并发）</option>
                    <option value="worktree">Git 独立工作树</option>
                  </select>
                </label>
                <label className="row" style={{ gap: 6, cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={setCurrent}
                    onChange={(e) => setSetCurrent(e.target.checked)}
                  />
                  <span>设为当前工作区</span>
                </label>
              </div>

              {feedback && (
                <div
                  className={`notice-banner ${feedback.kind === 'err' ? 'error' : feedback.kind === 'warn' ? 'warn' : 'ok'}`}
                  data-testid="workspace-feedback"
                >
                  {feedback.text}
                </div>
              )}

              <div className="row" style={{ justifyContent: 'flex-end' }}>
                <button
                  type="button"
                  className="btn-amber-solid"
                  data-testid="workspace-submit-btn"
                  disabled={inspecting || busy || !rootPath || !inspected?.exists || !inspected?.isDirectory}
                  onClick={() => void handleRegister()}
                >
                  {busy ? '处理中...' : '添加并初始化 .ns'}
                </button>
              </div>
            </section>
          </div>
        </div>
      )}
      {!globalPage ? (
        <div className="ws-browser">
          <aside className="card col ws-list">
            <input
              type="search"
              placeholder="搜索名称或路径"
              aria-label="搜索工作区"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            <span className="muted">已登记工作区 · {filtered.length}</span>
            {filtered.map((w) => (
              <button
                type="button"
                key={w.id}
                aria-pressed={w.id === current?.id}
                data-cm-type="workspace"
                data-cm-id={w.id}
                onClick={() => {
                  setFeedback(null);
                  setSelected(w.id);
                }}
              >
                <span className="ws-between">
                  <strong>{getWorkspaceDisplayName(w)}</strong>
                  {w.id === activeWorkspaceId && <span style={{ color: 'var(--ok)' }}>当前</span>}
                </span>
                <small className="muted">{w.id}</small>
              </button>
            ))}
            {!filtered.length && <span className="muted">暂无匹配项</span>}
          </aside>
          <section className="card col ws-detail">
            {workspaces.length === 0 && (
              <div className="empty-state-box" data-testid="workspaces-empty-state">
                <strong>尚未配置工作区</strong>
                <p className="muted" style={{ margin: '6px 0 0' }}>
                  请点击右上角「添加工作区」选定任意本地文件夹（Git
                  仓库或普通目录均可），系统会自动检测并在确认后初始化 <span className="mono">.ns/</span>。
                </p>
              </div>
            )}

            {workspaces
              .filter((w) => w.id === current?.id)
              .map((w) => {
                const isCurrent = activeWorkspaceId === w.id;
                const nsReady = config?.workspaceNsReady?.[w.id] ?? false;
                return (
                  <div
                    key={w.id}
                    className="col"
                    data-testid={`workspace-card-${w.id}`}
                    data-cm-type="workspace"
                    data-cm-id={w.id}
                    style={{ gap: 6 }}
                  >
                    <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap' }}>
                      <div className="row">
                        <IconDocument />
                        <strong style={{ fontSize: 18 }}>{getWorkspaceDisplayName(w)}</strong>
                        {w.alias && w.title !== w.id && <span className="muted">({w.title})</span>}
                        <span className="pill mono">{w.id}</span>
                        {isCurrent && (
                          <span className="pill green" data-testid={`workspace-current-badge-${w.id}`}>
                            <IconCheck /> 当前工作区
                          </span>
                        )}
                      </div>
                      <div className="row" style={{ justifyContent: 'flex-end', flexWrap: 'wrap' }}>
                        {!isCurrent && (
                          <button
                            type="button"
                            data-testid={`workspace-set-current-${w.id}`}
                            onClick={() => void selectWorkspace(w.id)}
                          >
                            设为当前
                          </button>
                        )}
                        <button
                          type="button"
                          className="btn-amber-outline"
                          onClick={() => {
                            void selectWorkspace(w.id).then(() => setView('chat'));
                          }}
                        >
                          去单聊
                        </button>
                      </div>
                    </div>
                    <div className="mono muted" style={{ fontSize: 11.5, wordBreak: 'break-all' }}>
                      {w.rootPath}
                    </div>

                    <nav className="ws-tabs">
                      {['概览', 'MCP 连接', '工程设置', '资源锁', '高级设置'].map((item) => (
                        <button
                          type="button"
                          key={item}
                          aria-pressed={section === item}
                          onClick={() => {
                            setFeedback(null);
                            setSection(item);
                          }}
                        >
                          {item}
                          {item === 'MCP 连接' && !!counts[w.id]?.problems && (
                            <span className="pill yellow">{counts[w.id]?.problems}</span>
                          )}
                        </button>
                      ))}
                    </nav>
                    {section === 'MCP 连接' && (
                      <WorkspaceMcp
                        workspaceId={w.id}
                        onSummary={(text, problems, engine) =>
                          setCounts((prev) => ({ ...prev, [w.id]: { text, problems, engine } }))
                        }
                      />
                    )}
                    {section === '概览' && (
                      <>
                        <div className="ws-between">
                          <strong>工作区信息</strong>
                          <div className="row">
                            <span className="pill">{ISOLATION_LABELS[w.isolation] ?? w.isolation}</span>
                            <span className={`pill ${nsReady ? 'green' : 'yellow'}`}>
                              {nsReady ? '.ns 已就绪' : '未建 .ns'}
                            </span>
                          </div>
                        </div>
                        <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                          <span className="muted" style={{ fontSize: 12 }}>
                            别名：
                          </span>
                          <input
                            data-testid={`workspace-alias-edit-${w.id}`}
                            placeholder="设置别名（留空显示原标题）"
                            value={aliasEdits[w.id] ?? w.alias ?? ''}
                            onChange={(e) => setAliasEdits((prev) => ({ ...prev, [w.id]: e.target.value }))}
                            style={{ maxWidth: 200 }}
                          />
                          {(aliasEdits[w.id] ?? w.alias ?? '') !== (w.alias ?? '') && (
                            <button
                              type="button"
                              className="btn-amber-outline"
                              data-testid={`workspace-alias-save-${w.id}`}
                              onClick={() => void handleSaveWorkspaceAlias(w.id, aliasEdits[w.id] ?? '')}
                            >
                              保存别名
                            </button>
                          )}
                        </div>

                        <button type="button" className="ws-summary" onClick={() => setSection('MCP 连接')}>
                          <strong>MCP 连接</strong>
                          <span>
                            <ModelBadge engine={counts[w.id]?.engine} compact />{' '}
                            {counts[w.id]?.text ?? '查看配置与认证状态'}　›
                          </span>
                        </button>
                        <button type="button" className="ws-summary" onClick={() => setSection('工程设置')}>
                          <strong>工程设置</strong>
                          <span>{ISOLATION_LABELS[w.isolation]}　›</span>
                        </button>
                        <button type="button" className="ws-summary" onClick={() => setSection('资源锁')}>
                          <strong>资源锁</strong>
                          <span>{isWorkspaceResourceLocksEnabled(w) ? '已开启' : '已关闭'}　›</span>
                        </button>
                      </>
                    )}
                    {section === '高级设置' && (
                      <>
                        <div
                          className="row"
                          style={{
                            justifyContent: 'space-between',
                            flexWrap: 'wrap',
                            paddingTop: 4,
                            borderTop: '1px solid var(--border)',
                            fontSize: 12,
                          }}
                        >
                          <ExecutionLimits
                            value={w.canvas ?? {}}
                            onChange={(patch) => void handleUpdateWorkspaceCanvas(w.id, patch)}
                          />{' '}
                          <label className="row" style={{ gap: 6, cursor: 'pointer' }}>
                            <input
                              type="checkbox"
                              data-testid={`workspace-manual-drag-${w.id}`}
                              checked={Boolean(w.canvas?.manualDrag)}
                              onChange={(e) =>
                                void handleUpdateWorkspaceCanvas(w.id, { manualDrag: e.target.checked })
                              }
                            />
                            <span>画布全手拉模式</span>
                          </label>
                          <label className="row" style={{ gap: 6 }}>
                            <span className="muted">助理删改节点</span>
                            <select
                              data-testid={`workspace-topology-edit-${w.id}`}
                              value={w.canvas?.topologyEditAssist ?? 'off'}
                              onChange={(e) =>
                                void handleUpdateWorkspaceCanvas(w.id, {
                                  topologyEditAssist: e.target.value as AssistMode,
                                })
                              }
                            >
                              <option value="off">关闭 (off)</option>
                              <option value="propose">画布提议 (propose)</option>
                              <option value="auto">自动改草稿 (auto)</option>
                            </select>
                          </label>
                        </div>
                        <div className="ws-between">
                          移除工作区将保留本地文件{' '}
                          <button
                            type="button"
                            className="danger"
                            data-testid={`workspace-remove-${w.id}`}
                            onClick={() => void handleRemove(w.id)}
                          >
                            移除
                          </button>
                        </div>
                      </>
                    )}
                    {section === '工程设置' && (
                      <>
                        <div>
                          {' '}
                          <button type="button" onClick={() => void handleProbeTopo(w.id)}>
                            探测拓扑
                          </button>
                        </div>{' '}
                        {topoMap[w.id] && <div className="muted">拓扑：{topoMap[w.id]}</div>}
                      </>
                    )}
                    {(section === '工程设置' || section === '资源锁') &&
                      (() => {
                        const isHighlighted = highlightedWsId === w.id;
                        const locksEnabled = isWorkspaceResourceLocksEnabled(w);
                        const advWtOpen = Boolean(expandedAdvWtWs[w.id]);
                        const blockingLeases = blockingLeasesByWs[w.id] ?? [];
                        const privateRules = (w.resourceLocks ?? []).filter((r) => r.scope !== 'global');
                        const refSet = new Set(w.globalLockRefs ?? []);
                        const draft = newLockDrafts[w.id] ?? {
                          id: '',
                          label: '',
                          capacity: 1,
                          description: '',
                        };
                        const isNonGit = Boolean(
                          topoMap[w.id]?.includes('non_git') || topoMap[w.id]?.includes('普通目录'),
                        );
                        return (
                          <div
                            className="col"
                            data-testid={`workspace-engineering-section-${w.id}`}
                            style={{
                              gap: 8,
                              paddingTop: 6,
                              borderTop: '1px solid var(--border)',
                              fontSize: 12,
                              ...(isHighlighted
                                ? { outline: '2px solid var(--accent)', borderRadius: 6, padding: 8 }
                                : {}),
                            }}
                          >
                            <div className="col" style={{ gap: 12 }}>
                              {section === '工程设置' ? (
                                <>
                                  {/* 1. 工作策略（初期 3 选 1） */}
                                  <div className="col" style={{ gap: 6 }}>
                                    <strong>工作策略</strong>
                                    <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                                      {(
                                        [
                                          { id: 'serial', label: '任务间串行' },
                                          { id: 'direct', label: '不限制' },
                                          { id: 'worktree', label: 'Git 独立工作树' },
                                        ] as const
                                      ).map((opt) => {
                                        const active = w.isolation === opt.id;
                                        const disabled = opt.id === 'worktree' && isNonGit;
                                        return (
                                          <button
                                            key={opt.id}
                                            type="button"
                                            className={active ? 'btn-amber-solid' : ''}
                                            disabled={disabled}
                                            title={
                                              disabled ? '非 Git 目录无法开启 Git 独立工作树' : undefined
                                            }
                                            data-testid={`workspace-strategy-${w.id}-${opt.id}`}
                                            onClick={() => {
                                              if (!active) void handleChangeWorkspaceIsolation(w.id, opt.id);
                                            }}
                                          >
                                            {opt.label}
                                          </button>
                                        );
                                      })}
                                    </div>
                                    {isNonGit && (
                                      <div className="muted">
                                        当前工作区为非 Git 目录，无法开启 Git 独立工作树。
                                      </div>
                                    )}
                                    {w.isolation === 'serial' && (
                                      <div className="notice-banner warn">
                                        并行步骤共享目录，可能互相覆盖。请自行处理冲突。
                                      </div>
                                    )}
                                    {blockingLeases.length > 0 && (
                                      <div className="notice-banner error col" style={{ gap: 4 }}>
                                        <strong>请先处理以下未释放的工作树租约后再关闭工作树：</strong>
                                        {blockingLeases.map((bl) => (
                                          <span key={bl.leaseId} className="mono">
                                            {bl.branchName ?? bl.leaseId}（{bl.status}）
                                          </span>
                                        ))}
                                      </div>
                                    )}
                                  </div>

                                  {/* 2. Git 独立工作树渐进配置 */}
                                  {w.isolation === 'worktree' && (
                                    <div
                                      className="card-subtle col"
                                      data-testid={`workspace-worktree-settings-${w.id}`}
                                      style={{ gap: 8 }}
                                    >
                                      <div className="row" style={{ justifyContent: 'space-between' }}>
                                        <strong>Git 独立工作树配置</strong>
                                        <button
                                          type="button"
                                          data-testid={`workspace-worktree-adv-toggle-${w.id}`}
                                          onClick={() =>
                                            setExpandedAdvWtWs((prev) => ({ ...prev, [w.id]: !prev[w.id] }))
                                          }
                                        >
                                          {advWtOpen ? '▾ 收起高级项' : '▸ 高级工程项'}
                                        </button>
                                      </div>
                                      <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                                        <label className="col" style={{ gap: 2 }}>
                                          <span className="muted">默认基线分支</span>
                                          <input
                                            style={{ width: 130 }}
                                            placeholder="main"
                                            defaultValue={w.worktree?.defaultBaseBranch ?? ''}
                                            onBlur={(e) =>
                                              void handleUpdateWorkspaceWorktree(w.id, {
                                                defaultBaseBranch: e.target.value.trim() || undefined,
                                              })
                                            }
                                          />
                                        </label>
                                        <label className="col" style={{ gap: 2 }}>
                                          <span className="muted">分支前缀</span>
                                          <input
                                            style={{ width: 130 }}
                                            placeholder="plan/"
                                            data-testid={`workspace-branch-prefix-${w.id}`}
                                            defaultValue={w.worktree?.branchPrefix ?? ''}
                                            onBlur={(e) =>
                                              void handleUpdateWorkspaceWorktree(w.id, {
                                                branchPrefix: e.target.value.trim() || undefined,
                                              })
                                            }
                                          />
                                        </label>
                                        <label className="col" style={{ gap: 2 }}>
                                          <span className="muted">最大并发槽位（0 为不限）</span>
                                          <input
                                            type="number"
                                            min={0}
                                            max={32}
                                            style={{ width: 90 }}
                                            data-testid={`workspace-max-slots-${w.id}`}
                                            defaultValue={w.worktree?.maxSlots ?? 0}
                                            onBlur={(e) =>
                                              void handleUpdateWorkspaceWorktree(w.id, {
                                                maxSlots: Math.max(
                                                  0,
                                                  Math.floor(Number(e.target.value) || 0),
                                                ),
                                              })
                                            }
                                          />
                                        </label>
                                      </div>

                                      {advWtOpen && (
                                        <div
                                          className="col"
                                          style={{
                                            gap: 8,
                                            paddingTop: 6,
                                            borderTop: '1px solid var(--border)',
                                          }}
                                        >
                                          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                                            <label className="col" style={{ gap: 2, flex: 1, minWidth: 160 }}>
                                              <span className="muted">工作树根目录</span>
                                              <input
                                                placeholder="留空使用通道默认目录"
                                                defaultValue={w.worktree?.baseDir ?? ''}
                                                onBlur={(e) =>
                                                  void handleUpdateWorkspaceWorktree(w.id, {
                                                    baseDir: e.target.value.trim() || undefined,
                                                  })
                                                }
                                              />
                                            </label>
                                            <span className="muted">
                                              拉出分支前会检查基线工作目录。如有未提交或未跟踪的文件，请先手动处理后重试。
                                            </span>
                                          </div>
                                          <label className="col" style={{ gap: 2 }}>
                                            <span className="muted">初始化拷贝路径（逗号分隔）</span>
                                            <input
                                              placeholder="例如：.env, .npmrc"
                                              defaultValue={(w.worktree?.copyPaths ?? []).join(', ')}
                                              onBlur={(e) => {
                                                const arr = e.target.value
                                                  .split(',')
                                                  .map((s) => s.trim())
                                                  .filter(Boolean);
                                                void handleUpdateWorkspaceWorktree(w.id, { copyPaths: arr });
                                              }}
                                            />
                                          </label>
                                          <label className="col" style={{ gap: 2 }}>
                                            <span className="muted">初始化命令</span>
                                            <input
                                              placeholder="例如：pnpm install --frozen-lockfile"
                                              defaultValue={w.worktree?.initCommand ?? ''}
                                              onBlur={(e) =>
                                                void handleUpdateWorkspaceWorktree(w.id, {
                                                  initCommand: e.target.value.trim() || undefined,
                                                })
                                              }
                                            />
                                          </label>
                                          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                                            <label className="col" style={{ gap: 2 }}>
                                              <span className="muted">默认合入方式</span>
                                              <select
                                                value={w.landing?.mode ?? 'merge_local'}
                                                onChange={(e) =>
                                                  void handleUpdateWorkspaceLanding(w.id, {
                                                    mode: e.target.value as LandingMode,
                                                  })
                                                }
                                              >
                                                <option value="merge_local">合入本地目标分支</option>
                                                <option value="push_branch">仅推送分支</option>
                                                <option value="keep_branch">保留分支</option>
                                              </select>
                                            </label>
                                            <label className="col" style={{ gap: 2 }}>
                                              <span className="muted">默认合并风格</span>
                                              <select
                                                value={w.landing?.style ?? 'squash'}
                                                onChange={(e) =>
                                                  void handleUpdateWorkspaceLanding(w.id, {
                                                    style: e.target.value as LandingStyle,
                                                  })
                                                }
                                              >
                                                <option value="squash">压缩合并（squash）</option>
                                                <option value="merge">普通合并（merge）</option>
                                                <option value="no_ff">保留历史（no_ff）</option>
                                                <option value="ff_only">仅快进（ff_only）</option>
                                              </select>
                                            </label>
                                            <label
                                              className="row"
                                              style={{ gap: 4, cursor: 'pointer', marginTop: 14 }}
                                            >
                                              <input
                                                type="checkbox"
                                                checked={w.landing?.deleteBranchAfterMerge !== false}
                                                onChange={(e) =>
                                                  void handleUpdateWorkspaceLanding(w.id, {
                                                    deleteBranchAfterMerge: e.target.checked,
                                                  })
                                                }
                                              />
                                              <span>合入后删临时分支</span>
                                            </label>
                                          </div>
                                          <label className="col" style={{ gap: 2 }}>
                                            <span className="muted">合入前校验命令</span>
                                            <input
                                              placeholder="例如：pnpm check"
                                              defaultValue={w.landing?.verifyCommand ?? ''}
                                              onBlur={(e) =>
                                                void handleUpdateWorkspaceLanding(w.id, {
                                                  verifyCommand: e.target.value.trim() || undefined,
                                                })
                                              }
                                            />
                                          </label>
                                        </div>
                                      )}
                                    </div>
                                  )}
                                </>
                              ) : (
                                <>
                                  {/* 3. 资源锁渐进配置（关闭时收起保留草稿） */}
                                  <div
                                    className="col"
                                    data-testid={`workspace-locks-section-${w.id}`}
                                    style={{ gap: 6, paddingTop: 6, borderTop: '1px solid var(--border)' }}
                                  >
                                    <div
                                      className="row"
                                      style={{ justifyContent: 'space-between', flexWrap: 'wrap' }}
                                    >
                                      <label className="row" style={{ gap: 6, cursor: 'pointer' }}>
                                        <input
                                          type="checkbox"
                                          data-testid={`workspace-locks-toggle-${w.id}`}
                                          checked={locksEnabled}
                                          onChange={(e) =>
                                            void handleToggleResourceLocks(w.id, e.target.checked)
                                          }
                                        />
                                        <strong>启用资源锁调度</strong>
                                      </label>
                                      <span className={`pill ${locksEnabled ? 'green' : ''}`}>
                                        {locksEnabled ? '已启用（执行前排队）' : '已关闭（保留草稿）'}
                                      </span>
                                    </div>

                                    {locksEnabled && (
                                      <div className="col" style={{ gap: 8 }}>
                                        {/* 通道全局锁引用（只读查看容量） */}
                                        <div className="col" style={{ gap: 4 }}>
                                          <span className="muted">
                                            引用通道全局锁（容量由下方通道全局设置统一管理，此处只读）
                                          </span>
                                          {globalLocks.length === 0 ? (
                                            <span className="muted">当前通道尚未定义全局锁。</span>
                                          ) : (
                                            globalLocks.map((g) => (
                                              <label
                                                key={g.id}
                                                className="row"
                                                style={{ justifyContent: 'space-between', cursor: 'pointer' }}
                                              >
                                                <span className="row" style={{ gap: 6 }}>
                                                  <input
                                                    type="checkbox"
                                                    checked={refSet.has(g.id)}
                                                    onChange={(e) =>
                                                      void handleToggleGlobalLockRef(
                                                        w.id,
                                                        g.id,
                                                        e.target.checked,
                                                      )
                                                    }
                                                  />
                                                  <span className="pill mono">{g.id}</span>
                                                  <span>{g.label ?? g.id}</span>
                                                </span>
                                                <span className="pill mono">全局上限 {g.capacity ?? 1}</span>
                                              </label>
                                            ))
                                          )}
                                        </div>

                                        {/* 工作区私有锁 */}
                                        <div className="col" style={{ gap: 4 }}>
                                          <span className="muted">工作区私有锁（仅本工作区内计数）</span>
                                          {privateRules.length === 0 && (
                                            <span className="muted">暂无私有锁。</span>
                                          )}
                                          {privateRules.map((rule) => (
                                            <div
                                              key={rule.id}
                                              className="row"
                                              style={{
                                                justifyContent: 'space-between',
                                                flexWrap: 'wrap',
                                                gap: 6,
                                              }}
                                            >
                                              <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                                                <input
                                                  type="checkbox"
                                                  checked={rule.enabled !== false}
                                                  aria-label={`启用私有锁 ${rule.id}`}
                                                  onChange={(e) =>
                                                    void handleUpsertLockRule(w.id, {
                                                      ...rule,
                                                      enabled: e.target.checked,
                                                    })
                                                  }
                                                />
                                                <span className="pill mono">{rule.id}</span>
                                                <span>{rule.label ?? rule.id}</span>
                                                <span className="pill mono">上限 {rule.capacity ?? 1}</span>
                                              </div>
                                              <div className="row" style={{ gap: 6 }}>
                                                <input
                                                  type="number"
                                                  min={1}
                                                  max={32}
                                                  style={{ width: 64 }}
                                                  defaultValue={rule.capacity ?? 1}
                                                  aria-label={`${rule.id} 申请上限`}
                                                  onBlur={(e) => {
                                                    const nextCap = Math.min(
                                                      64,
                                                      Math.max(1, Math.floor(Number(e.target.value) || 1)),
                                                    );
                                                    e.target.value = String(nextCap);
                                                    if (nextCap !== (rule.capacity ?? 1)) {
                                                      void handleUpsertLockRule(w.id, {
                                                        ...rule,
                                                        capacity: nextCap,
                                                      });
                                                    }
                                                  }}
                                                />
                                                <button
                                                  type="button"
                                                  className="danger"
                                                  onClick={() => void handleDeleteLockRule(w.id, rule.id)}
                                                >
                                                  删
                                                </button>
                                              </div>
                                            </div>
                                          ))}
                                          <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                                            <input
                                              placeholder="私有锁标识（如 db-migrate）"
                                              style={{ width: 160 }}
                                              data-testid={`workspace-lock-new-id-${w.id}`}
                                              value={draft.id}
                                              onChange={(e) =>
                                                setNewLockDrafts((p) => ({
                                                  ...p,
                                                  [w.id]: { ...draft, id: e.target.value },
                                                }))
                                              }
                                            />
                                            <input
                                              placeholder="显示名称"
                                              style={{ width: 120 }}
                                              value={draft.label}
                                              onChange={(e) =>
                                                setNewLockDrafts((p) => ({
                                                  ...p,
                                                  [w.id]: { ...draft, label: e.target.value },
                                                }))
                                              }
                                            />
                                            <input
                                              type="number"
                                              min={1}
                                              max={32}
                                              style={{ width: 60 }}
                                              value={draft.capacity}
                                              onChange={(e) =>
                                                setNewLockDrafts((p) => ({
                                                  ...p,
                                                  [w.id]: {
                                                    ...draft,
                                                    capacity: Math.max(1, Number(e.target.value) || 1),
                                                  },
                                                }))
                                              }
                                            />
                                            <button
                                              type="button"
                                              data-testid={`workspace-lock-new-add-${w.id}`}
                                              disabled={!draft.id.trim()}
                                              onClick={() => {
                                                void handleUpsertLockRule(w.id, {
                                                  ...draft,
                                                  scope: 'workspace',
                                                }).then(() => {
                                                  setNewLockDrafts((p) => ({
                                                    ...p,
                                                    [w.id]: {
                                                      id: '',
                                                      label: '',
                                                      capacity: 1,
                                                      description: '',
                                                    },
                                                  }));
                                                });
                                              }}
                                            >
                                              添加私有锁
                                            </button>
                                          </div>
                                        </div>
                                      </div>
                                    )}
                                    <section className="resource-lock-list">
                                      <strong>当前工作区实时占用与排队</strong>
                                      <ResourceLockMonitor workspace={w} />
                                    </section>
                                  </div>
                                </>
                              )}
                            </div>
                          </div>
                        );
                      })()}
                  </div>
                );
              })}
          </section>
        </div>
      ) : (
        <>
          <section
            className="card col"
            style={{ gap: 8, marginTop: 12 }}
            data-testid="channel-global-locks-panel"
          >
            <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap' }}>
              <span className="section-title">通道全局资源锁</span>
              <span className="muted" style={{ fontSize: 12 }}>
                跨工作区共享上限与队列；调低上限保留已有占用，低于新上限后继续发放
              </span>
            </div>
            <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
              <span className="muted">
                全局修复锁跨规划生效，独立于工作区开关。系统合回队列始终按仓库和目标分支串行。
              </span>
              <button
                type="button"
                onClick={() =>
                  void saveGlobalLocks(
                    [
                      ...globalLocks.filter((lock) => lock.id !== 'auto-recovery'),
                      {
                        id: 'auto-recovery',
                        scope: 'global',
                        label: '全局修复锁',
                        enabled: true,
                        capacity: 1,
                      },
                    ],
                    '已恢复默认修复锁',
                  )
                }
              >
                恢复默认修复锁
              </button>
            </div>
            {globalLocks.length === 0 ? (
              <div className="muted" style={{ fontSize: 12 }}>
                当前通道尚未定义全局资源锁。
              </div>
            ) : (
              <div className="col" style={{ gap: 6 }}>
                {globalLocks.map((rule) =>
                  rule.id === 'auto-recovery' ? (
                    <form
                      key={[rule.id, rule.capacity, rule.label, rule.description].join('/')}
                      className="recovery-lock-form"
                      onSubmit={(event) => {
                        event.preventDefault();
                        const fields = new FormData(event.currentTarget);
                        void handleUpsertGlobalLock({
                          ...rule,
                          label: String(fields.get('label')).trim() || '全局修复锁',
                          description: String(fields.get('description')).trim(),
                          capacity: Number(fields.get('capacity')),
                        });
                      }}
                    >
                      <label className="row" style={{ gap: 8 }}>
                        <input
                          type="checkbox"
                          checked={rule.enabled !== false}
                          onChange={(event) =>
                            void handleUpsertGlobalLock({ ...rule, enabled: event.target.checked })
                          }
                        />
                        启用全局修复锁
                      </label>
                      <label>
                        名称
                        <input name="label" required defaultValue={rule.label ?? '全局修复锁'} />
                      </label>
                      <label>
                        容量
                        <input
                          name="capacity"
                          type="number"
                          required
                          min={1}
                          max={64}
                          defaultValue={rule.capacity ?? 1}
                        />
                      </label>
                      <label>
                        说明
                        <input name="description" defaultValue={rule.description} />
                      </label>
                      <div className="row" style={{ gap: 8 }}>
                        <button type="submit">保存修复锁</button>
                        <button
                          className="danger"
                          type="button"
                          onClick={() => void handleDeleteGlobalLock(rule.id)}
                        >
                          删除
                        </button>
                      </div>
                    </form>
                  ) : (
                    <div
                      key={rule.id}
                      className="row"
                      style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 6, fontSize: 12 }}
                    >
                      <div className="row" style={{ gap: 6, flexWrap: 'wrap', minWidth: 0 }}>
                        <input
                          type="checkbox"
                          aria-label={`启用${rule.label ?? rule.id}`}
                          checked={rule.enabled !== false}
                          onChange={(e) =>
                            void handleUpsertGlobalLock({ ...rule, enabled: e.target.checked })
                          }
                        />
                        <span className="pill mono">{rule.id}</span>
                        <span>{rule.label ?? rule.id}</span>
                        <span className="pill mono">上限 {rule.capacity ?? 1}</span>
                      </div>
                      <div className="row" style={{ gap: 6 }}>
                        <input
                          type="number"
                          min={1}
                          max={64}
                          style={{ width: 64 }}
                          defaultValue={rule.capacity ?? 1}
                          onBlur={(e) => {
                            const nextCap = Math.min(
                              64,
                              Math.max(1, Math.floor(Number(e.target.value) || 1)),
                            );
                            e.target.value = String(nextCap);
                            if (nextCap !== (rule.capacity ?? 1)) {
                              void handleUpsertGlobalLock({ ...rule, capacity: nextCap });
                            }
                          }}
                        />
                        <button
                          type="button"
                          className="danger"
                          onClick={() => void handleDeleteGlobalLock(rule.id)}
                        >
                          删除
                        </button>
                      </div>
                    </div>
                  ),
                )}
              </div>
            )}
            <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
              <input
                placeholder="全局锁标识（如 browser-pool）"
                style={{ width: 170 }}
                data-testid="global-lock-new-id"
                value={newGlobalLockDraft.id}
                onChange={(e) => setNewGlobalLockDraft((p) => ({ ...p, id: e.target.value }))}
              />
              <input
                placeholder="显示名称"
                style={{ width: 140 }}
                value={newGlobalLockDraft.label}
                onChange={(e) => setNewGlobalLockDraft((p) => ({ ...p, label: e.target.value }))}
              />
              <input
                type="number"
                min={1}
                max={64}
                style={{ width: 70 }}
                value={newGlobalLockDraft.capacity}
                onChange={(e) =>
                  setNewGlobalLockDraft((p) => ({
                    ...p,
                    capacity: Math.max(1, Number(e.target.value) || 1),
                  }))
                }
              />
              <button
                type="button"
                data-testid="global-lock-new-add"
                disabled={!newGlobalLockDraft.id.trim()}
                onClick={() => {
                  void handleUpsertGlobalLock({
                    ...newGlobalLockDraft,
                    scope: 'global',
                  }).then(() => setNewGlobalLockDraft({ id: '', label: '', capacity: 1, description: '' }));
                }}
              >
                添加全局锁
              </button>
            </div>
          </section>

          <section className="card col" style={{ gap: 8, marginTop: 12 }} data-testid="live-locks-panel">
            <span className="section-title">实时资源锁监控</span>
            <ResourceLockMonitor />
          </section>
        </>
      )}

      {pickerOpen && (
        <div className="modal-backdrop">
          <button
            type="button"
            className="modal-scrim-btn"
            aria-label="关闭目录选择弹窗"
            onClick={() => setPickerOpen(false)}
          />
          <div
            className="card dir-picker-modal col"
            role="dialog"
            aria-modal="true"
            aria-label="选择本地工作区目录"
            data-testid="dir-picker-modal"
          >
            <div className="row" style={{ justifyContent: 'space-between' }}>
              <span className="section-title">选择本地工作区目录</span>
              <button type="button" onClick={() => setPickerOpen(false)}>
                关闭
              </button>
            </div>

            {browseData && browseData.quickLinks.length > 0 && (
              <div className="row" style={{ flexWrap: 'wrap', gap: 6 }}>
                {browseData.quickLinks.map((ql) => {
                  const active = browseData.currentPath.toLowerCase() === ql.path.toLowerCase();
                  return (
                    <button
                      key={ql.path}
                      type="button"
                      className={active ? 'btn-amber-outline' : ''}
                      onClick={() => void loadDirectoryListing(ql.path)}
                    >
                      {ql.label}
                    </button>
                  );
                })}
              </div>
            )}

            <div className="row" style={{ gap: 8 }}>
              <button
                type="button"
                data-testid="dir-picker-up-btn"
                disabled={browseLoading || !browseData?.parentPath}
                onClick={() => browseData?.parentPath && void loadDirectoryListing(browseData.parentPath)}
              >
                上一级
              </button>
              <div
                className="card-subtle mono"
                data-testid="dir-picker-current-path"
                style={{ flex: 1, fontSize: 12, padding: '6px 10px', wordBreak: 'break-all' }}
              >
                {browseData?.currentPath ?? '正在加载目录...'}
              </div>
            </div>

            <input
              data-testid="dir-picker-filter-input"
              placeholder="输入关键字快速筛选当前目录..."
              value={browseFilter}
              onChange={(e) => setBrowseFilter(e.target.value)}
            />

            {browseError && <div className="notice-banner error">{browseError}</div>}

            <div className="dir-picker-list" data-testid="dir-picker-list">
              {browseLoading && (
                <div className="muted" style={{ padding: 12 }}>
                  正在读取子目录...
                </div>
              )}
              {!browseLoading &&
                browseData &&
                (() => {
                  const kw = browseFilter.trim().toLowerCase();
                  const filtered = kw
                    ? browseData.entries.filter((item) => item.name.toLowerCase().includes(kw))
                    : browseData.entries;
                  if (filtered.length === 0) {
                    return (
                      <div className="muted" style={{ padding: 12 }}>
                        {kw ? '无匹配的子目录' : '当前目录下没有子目录，可直接点击右下角「选择当前目录」'}
                      </div>
                    );
                  }
                  return filtered.map((entry) => (
                    <div key={entry.path} className="dir-picker-row">
                      <button
                        type="button"
                        className="dir-picker-enter-btn"
                        data-testid={`dir-picker-enter-${entry.name}`}
                        onClick={() => void loadDirectoryListing(entry.path)}
                      >
                        <IconDocument />
                        <span className="mono">{entry.name}</span>
                        {entry.isGit && <span className="pill">Git</span>}
                        {entry.hasNsDir && <span className="pill green">.ns</span>}
                      </button>
                      <button
                        type="button"
                        className="btn-amber-outline"
                        data-testid={`dir-picker-choose-${entry.name}`}
                        onClick={() => handleChooseDirectory(entry.path)}
                      >
                        选此目录
                      </button>
                    </div>
                  ));
                })()}
            </div>

            <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap' }}>
              <span className="muted" style={{ fontSize: 12 }}>
                单击左侧文件夹名称可进入下级；点「选此目录」或「选择当前目录」将立即自动检测。
              </span>
              <div className="row">
                <button type="button" onClick={() => setPickerOpen(false)}>
                  取消
                </button>
                <button
                  type="button"
                  className="btn-amber-solid"
                  data-testid="dir-picker-confirm-btn"
                  disabled={browseLoading || !browseData?.currentPath}
                  onClick={() => browseData?.currentPath && handleChooseDirectory(browseData.currentPath)}
                >
                  选择当前目录
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
