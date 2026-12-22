import {
  getWorkspaceDisplayName,
  isWorkspaceResourceLocksEnabled,
  type LeaseSummary,
  type LockBucketState,
  type LockSnapshot,
  type PlanState,
  type WorkspaceConfig,
} from '@nan-studio/protocol';
import { useEffect, useState } from 'react';
import { useStudio } from '../../studio/StudioContext.js';
import { ISOLATION_LABELS } from '../../studio/workspaceLabels.js';

export type EngineeringStatusTab = 'worktrees' | 'locks';

export interface EngineeringStatusModalProps {
  readonly open: boolean;
  readonly initialTab?: EngineeringStatusTab;
  readonly activePlan: PlanState;
  readonly workspace?: WorkspaceConfig;
  readonly planLeases: readonly LeaseSummary[];
  readonly locks: LockSnapshot | null;
  readonly onClose: () => void;
  readonly onOpenLeaseDiff: (leaseId: LeaseSummary['id']) => void;
  readonly onOpenWorkspaceSettings: (workspaceId: WorkspaceConfig['id']) => void;
}

const LEASE_STATUS_LABELS: Record<string, string> = {
  waiting_slot: '等待槽位',
  mounting: '挂载中',
  mounted: '活跃',
  syncing: '同步中',
  landing: '合入中',
  conflict: '合并冲突',
  blocked: '合并受阻',
  releasing: '清理中',
  released: '已释放',
};

const LEASE_STATUS_PILL: Record<string, string> = {
  waiting_slot: 'wait',
  mounting: 'accent',
  mounted: 'green',
  syncing: 'accent',
  landing: 'accent',
  conflict: 'red',
  blocked: 'yellow',
  releasing: 'wait',
};

export function EngineeringStatusModal({
  open,
  initialTab = 'worktrees',
  activePlan,
  workspace,
  planLeases,
  locks,
  onClose,
  onOpenLeaseDiff,
  onOpenWorkspaceSettings,
}: EngineeringStatusModalProps) {
  const { forceReleaseLock, config } = useStudio();
  const [tab, setTab] = useState<EngineeringStatusTab>(initialTab);
  const [confirmEvict, setConfirmEvict] = useState<{
    readonly bucket: LockBucketState['bucket'];
    readonly ownerKey: string;
    readonly ownerLabel: string;
    readonly affectedPaths: readonly string[];
  } | null>(null);
  const [feedback, setFeedback] = useState<{ readonly kind: 'ok' | 'err'; readonly text: string } | null>(
    null,
  );

  useEffect(() => {
    if (open) {
      setTab(initialTab);
      setConfirmEvict(null);
      setFeedback(null);
    }
  }, [open, initialTab]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        if (confirmEvict) setConfirmEvict(null);
        else onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, confirmEvict, onClose]);

  if (!open) return null;

  const worktreeEnabled = workspace?.isolation === 'worktree';
  const locksEnabled = isWorkspaceResourceLocksEnabled(workspace);
  const globalLocks = config?.settings.globalResourceLocks ?? [];
  const globalRefSet = new Set(workspace?.globalLockRefs ?? []);
  const wsPrivatePrefix = workspace ? `res:${workspace.id}:` : '';

  const relevantBuckets: readonly LockBucketState[] = locks
    ? Object.values(locks.buckets).filter((b) => {
        if (workspace && b.bucket.startsWith(wsPrivatePrefix)) return true;
        if (b.bucket.startsWith('res:global:')) {
          const id = b.bucket.slice('res:global:'.length);
          return globalRefSet.has(id) || b.holders.length > 0 || b.waiters.length > 0;
        }
        return false;
      })
    : [];

  const activeLockCount = relevantBuckets.filter((b) => b.holders.length > 0 || b.waiters.length > 0).length;

  const handleGotoSettings = () => {
    if (workspace) {
      onOpenWorkspaceSettings(workspace.id);
    }
    onClose();
  };

  return (
    <div className="modal-backdrop" data-testid="engineering-status-modal">
      <button type="button" className="modal-scrim-btn" aria-label="关闭工程状态面板" onClick={onClose} />
      <div
        className="card col"
        style={{
          width: 'min(760px, 92vw)',
          maxHeight: '82vh',
          overflowY: 'auto',
          gap: 12,
          zIndex: 1,
        }}
      >
        <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            <span className="section-title">工程状态</span>
            <span className="pill">{activePlan.brief.title}</span>
            {workspace && (
              <>
                <span className="pill accent">{getWorkspaceDisplayName(workspace)}</span>
                <span className="pill">{ISOLATION_LABELS[workspace.isolation] ?? workspace.isolation}</span>
              </>
            )}
          </div>
          <div className="row" style={{ gap: 6 }}>
            {workspace && (
              <button
                type="button"
                className="btn-amber-outline"
                data-testid="engineering-goto-ws-settings"
                onClick={handleGotoSettings}
              >
                前往工作区设置 →
              </button>
            )}
            <button type="button" onClick={onClose}>
              关闭
            </button>
          </div>
        </div>

        <div className="nan-seg" role="tablist" aria-label="工程状态页签">
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'worktrees'}
            data-testid="engineering-tab-worktrees"
            className={`nan-seg-btn ${tab === 'worktrees' ? 'active' : ''}`}
            onClick={() => setTab('worktrees')}
          >
            当前画布工作树状态（{planLeases.length}）
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'locks'}
            data-testid="engineering-tab-locks"
            className={`nan-seg-btn ${tab === 'locks' ? 'active' : ''}`}
            onClick={() => setTab('locks')}
          >
            工作区资源锁状态（{activeLockCount}）
          </button>
        </div>

        {feedback && (
          <div className={`notice-banner ${feedback.kind === 'err' ? 'error' : 'ok'}`}>{feedback.text}</div>
        )}

        {tab === 'worktrees' ? (
          <div className="col" style={{ gap: 8 }} data-testid="engineering-panel-worktrees">
            {!worktreeEnabled && planLeases.length === 0 ? (
              <div className="empty-state-box">
                <strong>当前工作区未开启 Git 独立工作树</strong>
                <p className="muted" style={{ margin: '6px 0 10px' }}>
                  当前策略为「
                  {workspace ? (ISOLATION_LABELS[workspace.isolation] ?? workspace.isolation) : '未绑定'}
                  」。如需在画布中拉出隔离分支与独立工作树，请前往工作区设置开启。
                </p>
                {workspace && (
                  <button type="button" className="btn-amber-solid" onClick={handleGotoSettings}>
                    前往工作区设置开启
                  </button>
                )}
              </div>
            ) : planLeases.length === 0 ? (
              <div className="empty-state-box">
                <strong>当前画布暂无活跃工作树</strong>
                <p className="muted" style={{ margin: '6px 0 0' }}>
                  可在画布中通过快捷选单或右键「系统指令 → 拉出分支」创建隔离分支与工作树。
                </p>
              </div>
            ) : (
              <div className="col" style={{ gap: 6 }}>
                {planLeases.map((lease) => (
                  <div
                    key={lease.id}
                    className="card-subtle col"
                    style={{ gap: 6, fontSize: 12 }}
                    data-testid={`engineering-lease-row-${lease.id}`}
                  >
                    <div
                      className="row"
                      style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 6 }}
                    >
                      <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                        <span className="pill mono">{lease.branchName ?? lease.id}</span>
                        <span className="muted">→</span>
                        <span className="pill mono">
                          {lease.targetBranch ?? lease.parentBranch ?? 'main'}
                        </span>
                        <span className={`pill ${LEASE_STATUS_PILL[lease.status] ?? ''}`}>
                          {LEASE_STATUS_LABELS[lease.status] ?? lease.status}
                        </span>
                        {lease.targetBranchLocked && <span className="pill accent">锁定父分支</span>}
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          onOpenLeaseDiff(lease.id);
                          onClose();
                        }}
                      >
                        对比与操作
                      </button>
                    </div>
                    <div className="row muted" style={{ gap: 10, flexWrap: 'wrap' }}>
                      <span>
                        领先 {lease.ahead ?? 0} / 落后 {lease.behind ?? 0}
                      </span>
                      {lease.dirty && <span className="pill yellow">有未提交改动</span>}
                      {lease.status === 'conflict' && (
                        <span className="pill red">冲突文件 {lease.conflictFiles?.length ?? 0}</span>
                      )}
                      {lease.status === 'blocked' && lease.blockedError && (
                        <span className="pill yellow">受阻：{lease.blockedError.message}</span>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        ) : (
          <div className="col" style={{ gap: 8 }} data-testid="engineering-panel-locks">
            {!locksEnabled && activeLockCount === 0 ? (
              <div className="empty-state-box">
                <strong>当前工作区未启用资源锁调度</strong>
                <p className="muted" style={{ margin: '6px 0 10px' }}>
                  未启用时，智能体与画布锁指令节点会直接放行且不排队。如需按容量排队，请前往工作区设置开启。
                </p>
                {workspace && (
                  <button type="button" className="btn-amber-solid" onClick={handleGotoSettings}>
                    前往工作区设置开启
                  </button>
                )}
              </div>
            ) : relevantBuckets.length === 0 ? (
              <div className="empty-state-box">
                <strong>当前无活跃资源锁占用或排队</strong>
                <p className="muted" style={{ margin: '6px 0 0' }}>
                  工作区已启用资源锁，当智能体执行命令或画布运行锁节点时将在此实时展示。
                  {globalLocks.length > 0 ? ` 当前通道共定义了 ${globalLocks.length} 把全局锁。` : ''}
                </p>
              </div>
            ) : (
              <div className="col" style={{ gap: 6 }}>
                {relevantBuckets.map((bucket) => {
                  const isGlobal = bucket.bucket.startsWith('res:global:');
                  const displayId = isGlobal
                    ? bucket.bucket.slice('res:global:'.length)
                    : bucket.bucket.split(':').slice(2).join(':') || bucket.bucket;
                  return (
                    <div
                      key={bucket.bucket}
                      className="card-subtle col"
                      style={{ gap: 6, fontSize: 12 }}
                      data-testid={`engineering-lock-bucket-${bucket.bucket}`}
                    >
                      <div
                        className="row"
                        style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 6 }}
                      >
                        <div className="row" style={{ gap: 6 }}>
                          <span className={`pill ${isGlobal ? 'accent' : ''}`}>
                            {isGlobal ? '全局' : '工作区'}
                          </span>
                          <span className="mono">
                            <strong>{displayId}</strong>
                          </span>
                        </div>
                        <span className="pill mono">
                          占用 {bucket.holders.length}/{bucket.capacity} · 排队 {bucket.waiters.length}
                        </span>
                      </div>

                      {bucket.holders.length > 0 && (
                        <div className="col" style={{ gap: 4 }}>
                          {bucket.holders.map((h) => {
                            const label =
                              h.owner.kind === 'external' ? (h.owner.label ?? h.ownerKey) : h.ownerKey;
                            const affected = (h.activeUsers ?? []).map((u) => u.label || u.id);
                            return (
                              <div
                                key={h.ownerKey}
                                className="row"
                                style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 6 }}
                              >
                                <div className="col" style={{ gap: 2 }}>
                                  <span className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                                    <span className="mono">持有：{label}</span>
                                    {h.pendingRelease && <span className="pill wait">待释放</span>}
                                  </span>
                                  {affected.length > 0 && (
                                    <span className="muted">使用路径：{affected.join('、')}</span>
                                  )}
                                </div>
                                <button
                                  type="button"
                                  className="danger"
                                  data-testid={`engineering-force-release-${bucket.bucket}-${h.ownerKey}`}
                                  onClick={() =>
                                    setConfirmEvict({
                                      bucket: bucket.bucket,
                                      ownerKey: h.ownerKey,
                                      ownerLabel: label,
                                      affectedPaths: affected,
                                    })
                                  }
                                >
                                  强行释放
                                </button>
                              </div>
                            );
                          })}
                        </div>
                      )}

                      {bucket.waiters.length > 0 && (
                        <div className="col" style={{ gap: 2 }}>
                          {bucket.waiters.map((w, idx) => (
                            <span key={w.ownerKey} className="muted mono">
                              排队 #{idx + 1}：
                              {w.owner.kind === 'external' ? (w.owner.label ?? w.ownerKey) : w.ownerKey}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            {confirmEvict && (
              <div
                className="notice-banner error col"
                style={{ gap: 8 }}
                data-testid="engineering-force-release-confirm"
              >
                <strong>确认强行释放锁「{confirmEvict.bucket}」？</strong>
                <div style={{ fontSize: 12 }}>
                  持有者：<span className="mono">{confirmEvict.ownerLabel}</span>
                </div>
                {confirmEvict.affectedPaths.length > 0 && (
                  <div style={{ fontSize: 12 }}>受影响路径：{confirmEvict.affectedPaths.join('、')}</div>
                )}
                <div style={{ fontSize: 12 }}>
                  强行释放将立即撤销当前使用权并阻止关联任务在无锁状态下继续执行，旧使用者的迟到释放不会影响新持有者。
                </div>
                <div className="row" style={{ justifyContent: 'flex-end', gap: 6 }}>
                  <button type="button" onClick={() => setConfirmEvict(null)}>
                    取消
                  </button>
                  <button
                    type="button"
                    className="danger"
                    data-testid="engineering-force-release-confirm-btn"
                    onClick={() => {
                      const target = confirmEvict;
                      setConfirmEvict(null);
                      void forceReleaseLock({
                        bucket: target.bucket,
                        ownerKey: target.ownerKey,
                      }).then((r) => {
                        if (r.ok) {
                          setFeedback({ kind: 'ok', text: `已强行释放 ${target.ownerLabel}` });
                        } else {
                          setFeedback({ kind: 'err', text: `强行释放失败：${r.error.message}` });
                        }
                      });
                    }}
                  >
                    确认强行释放
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
