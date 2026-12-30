import { useMemo } from 'react';
import { useInteraction } from '../../interaction/InteractionContext.js';
import { formatBindingForDisplay, getPrimaryDisplayShortcut } from '../../interaction/keymapModel.js';
import { useStudio } from '../../studio/StudioContext.js';
import { workbench } from '../../views/overview/overviewModel.js';

export function StatusBar() {
  const {
    connection,
    snapshotError,
    tasksLoading,
    inbox,
    plans,
    works,
    runs,
    leases,
    openHomeTarget,
    setView,
  } = useStudio();
  const { prefs, isMac, pendingChord, toast, executeAction, showToast } = useInteraction();
  const { running, attention } = useMemo(
    () => workbench({ plans, works, runs, leases, inbox }, Date.now()),
    [plans, works, runs, leases, inbox],
  );
  const queued = running.filter((row) => row.label === '排队').length;
  const asks = attention.filter((row) => row.target.item?.kind === 'permission');
  const status =
    connection === 'reconnecting'
      ? '重连中'
      : snapshotError
        ? '同步异常'
        : connection === 'connected'
          ? '已连接'
          : '连接中';

  const searchShortcut = getPrimaryDisplayShortcut('palette.searchEverywhere', prefs, isMac) ?? '双击 Shift';
  const cmdShortcut = getPrimaryDisplayShortcut('palette.commands', prefs, isMac) ?? 'Ctrl+Shift+P';
  const keymapShortcut = getPrimaryDisplayShortcut('nav.keymap', prefs, isMac) ?? 'Ctrl+K Ctrl+S';

  return (
    <footer className="studio-statusbar" data-testid="studio-statusbar">
      <div className="statusbar-left">
        <span
          className="statusbar-item statusbar-connection"
          data-online={connection === 'connected' && !snapshotError}
          data-testid="statusbar-connection"
        >
          {status}
        </span>
        {connection === 'connected' && !snapshotError && !tasksLoading && (
          <>
            <button
              type="button"
              className="statusbar-btn"
              title="查看工作台任务"
              onClick={() => setView('home')}
            >
              运行中 {running.length - queued}
              {queued > 0 && <span>排队 {queued}</span>}
              <span>待处理 {attention.length}</span>
            </button>
            {asks[0] && (
              <button
                type="button"
                className="statusbar-btn warn"
                title="前往待授权任务"
                onClick={() => {
                  const first = asks[0];
                  if (first)
                    void openHomeTarget(first.target).catch(() => showToast('任务状态已变化，请刷新后重试'));
                }}
              >
                待授权 {asks.length}
              </button>
            )}
          </>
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
