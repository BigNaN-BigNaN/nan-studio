import {
  type AssistMode,
  getWorkspaceDisplayName,
  type IsolationStrategy,
  type WorkspaceBrowseResult,
  type WorkspaceCanvasConfig,
  type WorkspaceInspectResult,
} from '@nan-studio/protocol';
import { useEffect, useRef, useState } from 'react';
import { IconCheck, IconDocument, IconRefresh } from '../components/Icons.js';
import {
  useInteraction,
  useRegisterActionHandlers,
  useRegisterContextMenuProvider,
} from '../interaction/InteractionContext.js';
import { useStudio } from '../studio/StudioContext.js';

const TOPOLOGY_LABELS: Record<string, string> = {
  single_git: '单 Git 仓库',
  root_with_subrepos: 'Git 主仓 + 子仓库',
  multi_repo: '多 Git 子目录',
  non_git: '普通目录（非 Git）',
};

const ISOLATION_LABELS: Record<string, string> = {
  worktree: 'Worktree 隔离',
  serial: 'Serial 串行',
  direct: 'Direct 直写',
  shadow: 'Shadow 影子目录',
};

export function WorkspacesView() {
  const { client, config, activeWorkspaceId, selectWorkspace, setView, refresh, reloadConfig } = useStudio();
  const { copyToClipboard } = useInteraction();
  const cardTitleRefs = useRef<(HTMLButtonElement | null)[]>([]);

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

  const workspaces = config?.workspaces ?? [];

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

  return (
    <div className="col" data-testid="workspaces-view" style={{ gap: 14 }}>
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <div className="col" style={{ gap: 2 }}>
          <span className="section-title" style={{ fontSize: 16 }}>
            工作区管理
          </span>
          <span className="muted">
            可添加任意本地目录（Git 仓库或普通目录均可），初始化后会在该目录下创建{' '}
            <span className="mono">.ns/</span> 用于存放工作区级智能体与资产。
          </span>
        </div>
        <button type="button" onClick={() => void refresh()}>
          <IconRefresh />
          <span>刷新列表</span>
        </button>
      </div>

      <div className="grid-2" style={{ alignItems: 'start' }}>
        {/* Left: Initialize / Add Workspace Form */}
        <section className="card col" style={{ gap: 10 }}>
          <span className="section-title">添加 / 初始化工作区</span>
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
                <option value="">自动（Git 用 worktree，非 Git 用 serial）</option>
                <option value="serial">serial（串行独占，兼容非 Git）</option>
                <option value="direct">direct（直写工作目录）</option>
                <option value="worktree">worktree（Git 独立分支工作树）</option>
                <option value="shadow">shadow（多仓影子工作树）</option>
              </select>
            </label>
            <label className="row" style={{ gap: 6, cursor: 'pointer' }}>
              <input type="checkbox" checked={setCurrent} onChange={(e) => setSetCurrent(e.target.checked)} />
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

        {/* Right: Workspace List */}
        <section className="card col" style={{ gap: 10 }}>
          <div className="row" style={{ justifyContent: 'space-between' }}>
            <span className="section-title">已登记工作区（{workspaces.length}）</span>
            {activeWorkspaceId && (
              <span className="pill accent">
                当前：<span className="mono">{activeWorkspaceId}</span>
              </span>
            )}
          </div>

          {workspaces.length === 0 && (
            <div className="empty-state-box" data-testid="workspaces-empty-state">
              <strong>尚未配置工作区</strong>
              <p className="muted" style={{ margin: '6px 0 0' }}>
                请点击左侧「选择本地目录…」选定任意本地文件夹（Git
                仓库或普通目录均可），系统会自动检测并在确认后初始化 <span className="mono">.ns/</span>。
              </p>
            </div>
          )}

          {workspaces.map((w, idx) => {
            const isCurrent = activeWorkspaceId === w.id;
            const nsReady = config?.workspaceNsReady?.[w.id] ?? false;
            return (
              <div
                key={w.id}
                className={`card-subtle col ${isCurrent ? 'ws-card-active' : ''}`}
                data-testid={`workspace-card-${w.id}`}
                data-cm-type="workspace"
                data-cm-id={w.id}
                style={{ gap: 6 }}
              >
                <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap' }}>
                  <div className="row">
                    <IconDocument />
                    <button
                      ref={(el) => {
                        cardTitleRefs.current[idx] = el;
                      }}
                      type="button"
                      className="ws-card-title-btn"
                      onClick={() => {
                        if (!isCurrent) void selectWorkspace(w.id);
                      }}
                      onKeyDown={(ev) => {
                        if (ev.key === 'ArrowDown') {
                          ev.preventDefault();
                          cardTitleRefs.current[(idx + 1) % workspaces.length]?.focus();
                        } else if (ev.key === 'ArrowUp') {
                          ev.preventDefault();
                          cardTitleRefs.current[(idx - 1 + workspaces.length) % workspaces.length]?.focus();
                        }
                      }}
                    >
                      <strong>{getWorkspaceDisplayName(w)}</strong>
                    </button>
                    {w.alias && <span className="muted">({w.title})</span>}
                    <span className="pill mono">{w.id}</span>
                    {isCurrent && (
                      <span className="pill green" data-testid={`workspace-current-badge-${w.id}`}>
                        <IconCheck /> 当前工作区
                      </span>
                    )}
                  </div>
                  <div className="row">
                    <span className="pill">{ISOLATION_LABELS[w.isolation] ?? w.isolation}</span>
                    <span className={`pill ${nsReady ? 'green' : 'yellow'}`}>
                      {nsReady ? '.ns 已就绪' : '未建 .ns'}
                    </span>
                  </div>
                </div>
                <div className="mono muted" style={{ fontSize: 11.5, wordBreak: 'break-all' }}>
                  {w.rootPath}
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
                {topoMap[w.id] && <div className="muted">拓扑：{topoMap[w.id]}</div>}
                <div className="row" style={{ justifyContent: 'flex-end', flexWrap: 'wrap' }}>
                  <button type="button" onClick={() => void handleProbeTopo(w.id)}>
                    探测拓扑
                  </button>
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
                  <button
                    type="button"
                    className="danger"
                    data-testid={`workspace-remove-${w.id}`}
                    onClick={() => void handleRemove(w.id)}
                  >
                    移除
                  </button>
                </div>
              </div>
            );
          })}
        </section>
      </div>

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
