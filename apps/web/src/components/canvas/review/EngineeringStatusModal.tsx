import {
  getWorkspaceDisplayName,
  isWorkspaceResourceLocksEnabled,
  type LeaseSummary,
  type LockSnapshot,
  type PlanState,
  type WorkspaceConfig,
} from '@nan-studio/protocol';
import { useEffect, useState } from 'react';
import { ISOLATION_LABELS } from '../../../studio/workspaceLabels.js';
import {
  ResourceLockMonitor,
  ResourceLockStatus,
  workspaceLockBuckets,
} from '../../locks/ResourceLockStatus.js';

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
  const [tab, setTab] = useState<EngineeringStatusTab>(initialTab);
  useEffect(() => {
    if (open) {
      setTab(initialTab);
    }
  }, [open, initialTab]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const worktreeEnabled = workspace?.isolation === 'worktree';
  const locksEnabled = isWorkspaceResourceLocksEnabled(workspace);
  const relevantBuckets = workspaceLockBuckets(locks, workspace);
  const globalRepair = Object.values(locks?.buckets ?? {}).find(
    (b) => b.resource?.scope === 'global' && b.resource.id === 'auto-recovery',
  );
  const occupied = relevantBuckets.filter((b) => b.holders.length > 0 || b.waiters.length > 0).length;
  const activeLockCount = occupied + (locks?.landingQueues?.length ?? 0);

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
                前往工作区设置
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
            资源锁与合回队列（{activeLockCount}）
          </button>
        </div>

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
                      {lease.status === 'conflict' && Boolean(lease.conflictFiles?.length) && (
                        <span className="pill red" title={lease.conflictFiles?.join('\n')}>
                          冲突文件 {lease.conflictFiles?.length}
                        </span>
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
            {locks?.landingQueues?.map((queue) => (
              <section
                key={`${queue.repository}#${queue.targetBranch}`}
                className="col"
                style={{ gap: 6, overflowWrap: 'anywhere' }}
              >
                <strong>系统合回队列 · {queue.targetBranch}（固定容量 1）</strong>
                <span className="muted">{queue.repository}</span>
                {queue.members.map((m) => (
                  <span key={m.leaseId}>
                    {m.status === 'running' ? '正在合回' : `排队第 ${m.position} 位`} ·{' '}
                    {m.planNodeId && activePlan.id === m.planId
                      ? (activePlan.nodes.find((n) => n.id === m.planNodeId)?.title ?? m.leaseId)
                      : m.leaseId}
                  </span>
                ))}
              </section>
            ))}
            {!workspace && globalRepair ? (
              <ResourceLockStatus bucket={globalRepair} />
            ) : !locksEnabled && relevantBuckets.length === 0 ? (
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
            ) : workspace ? (
              <ResourceLockMonitor workspace={workspace} />
            ) : (
              <span className="muted">当前规划未绑定工作区</span>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
