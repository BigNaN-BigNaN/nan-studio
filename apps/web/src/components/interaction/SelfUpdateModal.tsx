import { useCallback, useEffect, useRef, useState } from 'react';
import { useInteraction } from '../../interaction/InteractionContext.js';
import {
  broadcastUpdateHint,
  fetchUpdateCheck,
  triggerWebSelfUpdate,
  type UpdateHint,
} from '../../studio/updateCheck.js';

interface SelfUpdateModalProps {
  readonly hint: UpdateHint | null;
  readonly initialBuildId?: string;
  readonly onClose: () => void;
}

type UpdatePhase = 'idle' | 'submitting' | 'installing' | 'restarting' | 'reloading' | 'failed';

const POLL_INTERVAL_MS = 1500;
const POLL_TIMEOUT_MS = 180_000;

export function SelfUpdateModal({ hint, initialBuildId, onClose }: SelfUpdateModalProps) {
  const { showToast } = useInteraction();
  const [phase, setPhase] = useState<UpdatePhase>('idle');
  const [errorMsg, setErrorMsg] = useState('');
  const [activeCommand, setActiveCommand] = useState<string | null>(null);
  const pollTimerRef = useRef<number | null>(null);
  const activeHintRef = useRef<UpdateHint | null>(hint);
  activeHintRef.current = hint;

  const stopPolling = useCallback(() => {
    if (pollTimerRef.current !== null) {
      window.clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    if (!hint) {
      stopPolling();
      setPhase('idle');
      setErrorMsg('');
      setActiveCommand(null);
    }
    return () => {
      stopPolling();
    };
  }, [hint, stopPolling]);

  if (!hint) return null;

  const busy =
    phase === 'submitting' || phase === 'installing' || phase === 'restarting' || phase === 'reloading';

  const startPolling = (targetVersion: string, startedAtMs: number) => {
    stopPolling();
    const deadline = Date.now() + POLL_TIMEOUT_MS;

    const finishAndReload = (toastMessage: string) => {
      stopPolling();
      setPhase('reloading');
      broadcastUpdateHint(null);
      showToast(toastMessage);
      window.setTimeout(() => {
        window.location.reload();
      }, 600);
    };

    const tick = async () => {
      if (Date.now() > deadline) {
        stopPolling();
        setPhase('failed');
        setErrorMsg('等待新版本上线超时，请稍后手动刷新页面或检查本地服务状态。');
        return;
      }

      try {
        const res = await fetch('/api/hello', { cache: 'no-store' });
        if (res.status === 401) {
          finishAndReload('新版本服务已重启，正在刷新页面…');
          return;
        }
        if (res.ok) {
          const helloData = (await res.json()) as {
            build?: { version?: string; buildId?: string };
          };
          const liveVersion = helloData.build?.version;
          const liveBuildId = helloData.build?.buildId;
          if (
            liveVersion === targetVersion ||
            (initialBuildId && liveBuildId && liveBuildId !== initialBuildId)
          ) {
            finishAndReload(`已更新至 v${liveVersion ?? targetVersion}，正在刷新页面…`);
            return;
          }
        }
      } catch {
        // Expected during the brief server restart window
        setPhase('restarting');
        return;
      }

      try {
        const check = await fetchUpdateCheck();
        if (
          check &&
          !check.updating &&
          check.lastUpdateResult &&
          check.lastUpdateResult.finishedAtMs >= startedAtMs &&
          !check.lastUpdateResult.ok
        ) {
          stopPolling();
          setPhase('failed');
          setErrorMsg(check.lastUpdateResult.message || '后台安装失败，请查看本地终端或稍后重试。');
        }
      } catch {
        setPhase('restarting');
      }
    };

    pollTimerRef.current = window.setInterval(() => {
      void tick();
    }, POLL_INTERVAL_MS);
  };

  const handleConfirmUpdate = async () => {
    if (busy || !hint.canUpdate) return;
    setErrorMsg('');
    setPhase('submitting');

    const res = await triggerWebSelfUpdate({ version: hint.latestVersion });
    if (!res.ok) {
      setPhase('failed');
      setErrorMsg(res.message);
      return;
    }

    if (res.data.status === 'up_to_date') {
      broadcastUpdateHint(null);
      showToast(`当前已是最新版本 v${res.data.fromVersion}`);
      onClose();
      return;
    }

    setActiveCommand(res.data.command ?? hint.updateCommand ?? 'nan update');
    setPhase('installing');
    startPolling(res.data.toVersion, res.data.startedAtMs);
  };

  const handleCopyCommand = async () => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText('nan update');
        showToast('已复制升级命令 "nan update"');
        return;
      }
    } catch {
      // ignore clipboard error
    }
    showToast('请手动在终端运行 nan update');
  };

  const statusText =
    phase === 'submitting'
      ? '正在提交更新任务…'
      : phase === 'installing'
        ? `正在后台下载并安装 v${hint.latestVersion}，完成后将自动重启服务…`
        : phase === 'restarting'
          ? `安装完成，服务正在重启并切换至 v${hint.latestVersion}…`
          : phase === 'reloading'
            ? `v${hint.latestVersion} 已就绪，正在刷新页面…`
            : '';

  return (
    <div className="modal-backdrop">
      <button
        type="button"
        className="modal-scrim-btn"
        aria-label="关闭弹窗"
        disabled={busy}
        onClick={() => {
          if (!busy) onClose();
        }}
      />
      <div
        className="card col"
        style={{ width: 'min(520px, 100%)', gap: 12, position: 'relative', zIndex: 1 }}
        role="dialog"
        aria-modal="true"
        data-testid="self-update-modal"
      >
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <span className="section-title">发现新版本 v{hint.latestVersion}</span>
          <button type="button" disabled={busy} onClick={onClose}>
            关闭
          </button>
        </div>

        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          <span className="pill mono">当前 v{hint.currentVersion}</span>
          <span className="muted">→</span>
          <span className="pill accent mono">最新 v{hint.latestVersion}</span>
        </div>

        {errorMsg && <div className="notice-banner error">{errorMsg}</div>}

        {statusText && (
          <div className="notice-banner warn" data-testid="self-update-progress">
            {statusText}
          </div>
        )}

        {!hint.canUpdate ? (
          <div className="col" style={{ gap: 8 }}>
            <div className="notice-banner warn">
              {hint.cannotUpdateReason ?? '当前运行通道不支持页面内一键更新。'}
            </div>
            <div className="muted">如需更新正式版，请在终端运行：</div>
            <pre className="engine-confirm-cmd mono">
              <code>nan update</code>
            </pre>
          </div>
        ) : (
          <div className="col" style={{ gap: 8 }}>
            <div className="muted">将在本机后台执行以下更新命令，完成后自动重启服务并刷新页面：</div>
            <pre className="engine-confirm-cmd mono">
              <code>{activeCommand ?? hint.updateCommand ?? 'nan update'}</code>
            </pre>
            <div className="muted">重启期间页面会短暂断开约数秒，新版本就绪后自动重连刷新。</div>
            {hint.runningTaskCount > 0 && (
              <div className="notice-banner warn">
                当前有 {hint.runningTaskCount} 个运行中的任务，更新将在安装完成后等待任务空闲再切换至新版本。
              </div>
            )}
          </div>
        )}

        <div className="row" style={{ justifyContent: 'flex-end', gap: 8 }}>
          {!hint.canUpdate ? (
            <>
              <button type="button" onClick={() => void handleCopyCommand()}>
                复制 nan update
              </button>
              <button type="button" className="btn-amber-solid" onClick={onClose}>
                知道了
              </button>
            </>
          ) : (
            <>
              <button type="button" disabled={busy} onClick={onClose}>
                取消
              </button>
              <button
                type="button"
                className="btn-amber-solid"
                data-testid="self-update-confirm-btn"
                disabled={busy}
                onClick={() => void handleConfirmUpdate()}
              >
                {busy ? '更新中…' : phase === 'failed' ? '重试更新' : '立即更新'}
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
