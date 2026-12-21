import { getWorkspaceDisplayName } from '@nan-studio/protocol';
import { useEffect, useState } from 'react';
import { useInteraction } from '../../interaction/InteractionContext.js';
import { formatBindingForDisplay, getPrimaryDisplayShortcut } from '../../interaction/keymapModel.js';
import { useStudio } from '../../studio/StudioContext.js';
import { buildUnifiedTaskItems } from '../../studio/taskSidebarModel.js';
import {
  broadcastUpdateHint,
  fetchUpdateCheck,
  requestOpenUpdateModal,
  subscribeUpdateHint,
  toUpdateHint,
  type UpdateHint,
} from '../../studio/updateCheck.js';

export function StatusBar() {
  const { hello, config, activeWorkspaceId, inbox, plans, works, runs, leases, openTask, setView } =
    useStudio();
  const { prefs, isMac, pendingChord, toast, openPalette, executeAction } = useInteraction();
  const [updateHint, setUpdateHint] = useState<UpdateHint | null>(null);

  useEffect(() => subscribeUpdateHint(setUpdateHint), []);

  useEffect(() => {
    if (hello?.build.channel !== 'prod') return;
    let cancelled = false;
    void fetchUpdateCheck()
      .then((data) => {
        if (cancelled) return;
        const hint = toUpdateHint(data);
        if (!hint) return;
        setUpdateHint(hint);
        broadcastUpdateHint(hint);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [hello]);

  const activeWs = config?.workspaces.find((w) => w.id === activeWorkspaceId) ?? null;
  const pendingAskCount = inbox.filter((i) => i.kind === 'permission').length;

  const openFirstWaiting = () => {
    const firstWaiting = buildUnifiedTaskItems({ plans, works, runs, inbox, leases }).find(
      (item) => item.bucket === 'waiting',
    );
    if (firstWaiting) {
      if (firstWaiting.kind === 'plan') openTask({ kind: 'plan', id: firstWaiting.id });
      else if (firstWaiting.kind === 'work') openTask({ kind: 'work', id: firstWaiting.id });
      else openTask({ kind: 'chat', id: firstWaiting.id });
      return;
    }
    setView('work');
  };

  const searchShortcut = getPrimaryDisplayShortcut('palette.searchEverywhere', prefs, isMac) ?? '双击 Shift';
  const cmdShortcut = getPrimaryDisplayShortcut('palette.commands', prefs, isMac) ?? 'Ctrl+Shift+P';
  const keymapShortcut = getPrimaryDisplayShortcut('nav.keymap', prefs, isMac) ?? 'Ctrl+K Ctrl+S';

  return (
    <footer className="studio-statusbar" data-testid="studio-statusbar">
      <div className="statusbar-left">
        <span className="statusbar-item mono">
          {hello?.build.channel ?? 'dev'}
          {hello?.build.version ? ` v${hello.build.version}` : ''}
        </span>
        {updateHint && (
          <button
            type="button"
            className="statusbar-btn warn"
            data-testid="statusbar-update-hint"
            title={`当前 v${updateHint.currentVersion}，最新版本 v${updateHint.latestVersion}。点击立即更新`}
            onClick={() => requestOpenUpdateModal(updateHint)}
          >
            发现新版本 v{updateHint.latestVersion}
          </button>
        )}
        <button
          type="button"
          className="statusbar-btn"
          title="点击快速切换工作区（Ctrl+P）"
          onClick={() => openPalette('quick-open')}
        >
          工作区：{activeWs ? getWorkspaceDisplayName(activeWs) : '未选定'}
        </button>
        {pendingAskCount > 0 && (
          <button
            type="button"
            className="statusbar-btn warn"
            title="前往待确认任务处理授权"
            onClick={openFirstWaiting}
          >
            待授权 {pendingAskCount}
          </button>
        )}
      </div>

      <div className="statusbar-center">
        {pendingChord ? (
          <span className="statusbar-chord" data-testid="statusbar-chord-hint">
            已按下 {formatBindingForDisplay(pendingChord, isMac)}，等待第二个键… (Esc 取消)
          </span>
        ) : toast ? (
          <span className="statusbar-toast" data-testid="statusbar-toast">
            {toast}
          </span>
        ) : null}
      </div>

      <div className="statusbar-right">
        <button
          type="button"
          className="statusbar-btn"
          onClick={() => void executeAction('palette.searchEverywhere')}
        >
          <span className="mono">{searchShortcut}</span> 全站搜索
        </button>
        <button
          type="button"
          className="statusbar-btn"
          onClick={() => void executeAction('palette.commands')}
        >
          <span className="mono">{cmdShortcut}</span> 命令
        </button>
        <button type="button" className="statusbar-btn" onClick={() => void executeAction('nav.keymap')}>
          <span className="mono">{keymapShortcut}</span> 快捷键
        </button>
      </div>
    </footer>
  );
}
