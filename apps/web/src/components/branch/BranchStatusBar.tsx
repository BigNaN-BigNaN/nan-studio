import {
  isSyncBlock,
  type LeaseId,
  type LeaseOwner,
  type LeaseSummary,
  type WorkspaceBranchInfo,
  type WorkspaceConfig,
} from '@nan-studio/protocol';
import { useState } from 'react';
import { useStudio } from '../../studio/StudioContext.js';
import { IconAlertTriangle, IconGitBranch, IconLock, IconRefresh } from '../Icons.js';
import { BranchCreateModal, BranchDiscardModal, BranchMergeModal } from './BranchActionModals.js';

const BRANCH_STATUS_LABELS: Readonly<Record<string, string>> = {
  waiting_slot: '等待槽位',
  mounting: '拉取中',
  mounted: '活跃',
  syncing: '同步中',
  landing: '合并中',
  conflict: '存在冲突',
  blocked: '已阻塞',
  releasing: '清理中',
  released: '已清理',
};

export interface BranchStatusBarProps {
  readonly routeOnly?: boolean;
  readonly lease: LeaseSummary | null;
  readonly workspace: WorkspaceConfig | null;
  readonly owner?: LeaseOwner;
  readonly parentBranch?: string | null;
  readonly childBranchCount?: number;
  readonly defaultBranchName?: string;
  readonly pullButtonLabel?: string;
  readonly pullButtonTestId?: string;
  readonly hideDiffButton?: boolean;
  readonly onOpenDiff?: () => void;
  readonly onOpenChildBranches?: () => void;
  readonly onBranchChanged?: (leaseId?: LeaseId) => void;
  readonly onBranchRemoved?: () => void;
}

export function BranchStatusBar({
  routeOnly = false,
  lease,
  workspace,
  owner,
  parentBranch = null,
  childBranchCount = 0,
  defaultBranchName,
  pullButtonLabel,
  pullButtonTestId,
  hideDiffButton = false,
  onOpenDiff,
  onOpenChildBranches,
  onBranchChanged,
  onBranchRemoved,
}: BranchStatusBarProps) {
  const { client, dispatchResult } = useStudio();
  const [createOpen, setCreateOpen] = useState(false);
  const [mergeOpen, setMergeOpen] = useState(false);
  const [discardOpen, setDiscardOpen] = useState(false);
  const [targetPickerOpen, setTargetPickerOpen] = useState(false);
  const [targetOptions, setTargetOptions] = useState<readonly WorkspaceBranchInfo[]>([]);
  const [busy, setBusy] = useState(false);
  const [opError, setOpError] = useState<string | null>(null);

  const activeLease = lease && lease.status !== 'released' ? lease : null;
  const activeLeaseId = activeLease?.id ?? null;
  const [prevLeaseId, setPrevLeaseId] = useState<string | null>(activeLeaseId);
  if (activeLeaseId !== prevLeaseId) {
    setPrevLeaseId(activeLeaseId);
    setTargetPickerOpen(false);
    setOpError(null);
  }

  const handleOpenTargetPicker = async () => {
    if (!activeLease || activeLease.targetBranchLocked) return;
    if (targetPickerOpen) {
      setTargetPickerOpen(false);
      return;
    }
    setTargetPickerOpen(true);
    const res = await client.getWorkspaceBranches?.(activeLease.workspaceId);
    if (res?.ok) {
      const currentName = activeLease.branchName;
      setTargetOptions(res.value.branches.filter((b) => b.name !== currentName));
    }
  };

  const handleSelectTargetBranch = async (nextTarget: string) => {
    if (!activeLease || activeLease.targetBranchLocked) return;
    setTargetPickerOpen(false);
    if (!nextTarget || nextTarget === activeLease.targetBranch) return;
    setBusy(true);
    setOpError(null);
    try {
      const latest = await client.getLease(activeLease.id);
      const seenSeq = latest?.ok ? latest.value.lastSeq : activeLease.lastSeq;
      const res = await dispatchResult({
        type: 'lease.set_target_branch',
        leaseId: activeLease.id,
        seenSeq,
        targetBranch: nextTarget,
      });
      if (!res.ok) {
        setOpError(res.error.message);
        return;
      }
      onBranchChanged?.(activeLease.id);
    } finally {
      setBusy(false);
    }
  };

  const handleSync = async () => {
    if (!activeLease) return;
    setBusy(true);
    setOpError(null);
    try {
      const latest = await client.getLease(activeLease.id);
      const seenSeq = latest?.ok ? latest.value.lastSeq : activeLease.lastSeq;
      const res = await dispatchResult({
        type: 'lease.sync',
        leaseId: activeLease.id,
        seenSeq,
      });
      if (!res.ok) {
        setOpError(res.error.message);
        return;
      }
      onBranchChanged?.(activeLease.id);
    } finally {
      setBusy(false);
    }
  };

  const handleContinueConflictMerge = async () => {
    if (!activeLease) return;
    setBusy(true);
    setOpError(null);
    try {
      const latest = await client.getLease(activeLease.id);
      const seenSeq = latest?.ok ? latest.value.lastSeq : activeLease.lastSeq;
      const res = await dispatchResult({
        type: 'lease.continue_landing',
        leaseId: activeLease.id,
        seenSeq,
      });
      if (!res.ok) setOpError(res.error.message);
      else onBranchChanged?.(activeLease.id);
    } finally {
      setBusy(false);
    }
  };

  const handleAbortConflictMerge = async () => {
    if (!activeLease) return;
    setBusy(true);
    setOpError(null);
    try {
      const latest = await client.getLease(activeLease.id);
      const seenSeq = latest?.ok ? latest.value.lastSeq : activeLease.lastSeq;
      const res = await dispatchResult({
        type: 'lease.abort_landing',
        leaseId: activeLease.id,
        seenSeq,
      });
      if (!res.ok) setOpError(res.error.message);
      else onBranchChanged?.(activeLease.id);
    } finally {
      setBusy(false);
    }
  };

  if (!activeLease) {
    if (routeOnly) return null;
    const canPull = Boolean(workspace && owner);
    return (
      <div className="branch-status-bar empty" data-testid="branch-status-bar">
        <div className="row" style={{ gap: 8, flexWrap: 'wrap', minWidth: 0 }}>
          <IconGitBranch />
          <span className="muted" style={{ fontSize: 12.5 }}>
            {owner?.kind === 'plan'
              ? '当前规划图未拉取分支（子子规划可直接基于目标分支工作）'
              : parentBranch
                ? `未拉取独立分支 · 拉取时将从父规划图分支 ${parentBranch} 分叉`
                : '尚未拉取独立工作分支'}
          </span>
          {parentBranch && (
            <span className="pill mono" data-testid="branch-parent-hint">
              <IconLock /> 父分支: {parentBranch}
            </span>
          )}
        </div>
        <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
          {childBranchCount > 0 && onOpenChildBranches && (
            <button type="button" data-testid="plan-open-child-branches-btn" onClick={onOpenChildBranches}>
              子分支对比与合并 ({childBranchCount})
            </button>
          )}
          {canPull && (
            <button
              type="button"
              className="btn-amber-outline"
              data-testid={
                pullButtonTestId ?? (owner?.kind === 'plan' ? 'plan-pull-branch-btn' : 'work-pull-branch-btn')
              }
              onClick={() => setCreateOpen(true)}
            >
              <IconGitBranch />
              <span>{pullButtonLabel ?? (owner?.kind === 'plan' ? '拉取规划图分支' : '拉取工作分支')}</span>
            </button>
          )}
        </div>

        {workspace && owner && (
          <BranchCreateModal
            open={createOpen}
            owner={owner}
            workspace={workspace}
            parentBranch={parentBranch}
            {...(defaultBranchName ? { defaultBranchName } : {})}
            onCreated={(lid) => onBranchChanged?.(lid)}
            onClose={() => setCreateOpen(false)}
          />
        )}
      </div>
    );
  }

  const branchName = activeLease.branchName ?? '工作分支';
  const targetBranch = activeLease.targetBranch ?? activeLease.parentBranch ?? 'main';
  const ahead = activeLease.ahead ?? 0;
  const behind = activeLease.behind ?? 0;
  const isMounted = activeLease.status === 'mounted';
  const isConflict = activeLease.status === 'conflict';
  const isBlocked = activeLease.status === 'blocked';
  const syncBlocked = isSyncBlock(activeLease.blockedError);
  const blockedMessage = activeLease.blockedError?.message;
  const blockedHint =
    activeLease.blockedError?.code === 'LANDING_BLOCKED_DIRTY'
      ? `请先在目标分支 ${targetBranch} 所在工作目录提交、暂存或清理未提交改动，再重试合并。`
      : activeLease.blockedError?.code === 'LANDING_TARGET_MOVED'
        ? `目标分支 ${targetBranch} 已有新提交，请先拉取目标分支更新后再重试合并。`
        : activeLease.blockedError?.code === 'LANDING_VERIFY_FAILED'
          ? '合入前校验命令未通过，请修复后重试合并。'
          : null;
  const isBusyState =
    busy ||
    activeLease.status === 'mounting' ||
    activeLease.status === 'syncing' ||
    activeLease.status === 'landing' ||
    activeLease.status === 'releasing';
  const statusPillClass = isConflict ? 'red' : isMounted ? 'green' : 'wait';
  const statusPillLabel = BRANCH_STATUS_LABELS[activeLease.status] ?? activeLease.status;

  const route = (
    <span
      className="branch-route-chip mono"
      data-testid="branch-route-badge"
      title={`${branchName} → ${targetBranch}`}
    >
      <IconGitBranch />
      <strong>{branchName}</strong>
      <span className="muted">→</span>
      {!activeLease.targetBranchLocked && isMounted ? (
        targetPickerOpen && targetOptions.length > 0 ? (
          <select
            aria-label="切换目标分支"
            data-testid="branch-bar-target-select"
            value={targetBranch}
            disabled={isBusyState}
            onChange={(e) => void handleSelectTargetBranch(e.target.value)}
            onBlur={() => setTargetPickerOpen(false)}
          >
            {targetOptions.map((b) => (
              <option key={b.name} value={b.name}>
                {b.name}
              </option>
            ))}
          </select>
        ) : (
          <button
            type="button"
            className="branch-target-btn mono"
            data-testid="branch-bar-target-btn"
            title="点击切换目标分支"
            disabled={isBusyState}
            onClick={() => void handleOpenTargetPicker()}
          >
            {targetBranch} ▾
          </button>
        )
      ) : (
        <span>{targetBranch}</span>
      )}
    </span>
  );
  if (routeOnly)
    return (
      <>
        {route}
        {opError && (
          <span role="alert" className="plan-route-error" title={opError}>
            {opError}
          </span>
        )}
      </>
    );
  return (
    <div className="branch-status-bar col" data-testid="branch-status-bar">
      <div className="branch-status-main">
        <div className="branch-status-info">
          <span className={`pill ${statusPillClass}`}>{statusPillLabel}</span>
          {route}
          {activeLease.targetBranchLocked && (
            <span
              className="pill accent"
              data-testid="branch-target-locked-pill"
              title={`目标分支已锁定为父规划图分支 ${activeLease.parentBranch ?? targetBranch}，禁止越级修改目标分支`}
            >
              <IconLock />
              <span>锁定父分支</span>
            </span>
          )}
          {owner?.kind === 'plan' && isMounted && (
            <span
              className={`pill mono ${ahead > 0 ? 'ask' : 'green'}`}
              data-testid="plan-branch-pending-land-pill"
              title={
                ahead > 0
                  ? `规划分支已有 ${ahead} 个提交等待合回目标分支 ${targetBranch}`
                  : `规划分支已与目标分支 ${targetBranch} 保持同步`
              }
            >
              {ahead > 0 ? `规划分支 · 待合入 ${targetBranch}` : `规划分支 · 已与 ${targetBranch} 同步`}
            </span>
          )}
          <span className="branch-ahead-behind mono" data-testid="branch-ahead-behind">
            <span className={`pill ${ahead > 0 ? 'green' : ''}`}>+{ahead} 领先</span>
            <span className={`pill ${behind > 0 ? 'wait' : ''}`}>-{behind} 落后</span>
          </span>
          {activeLease.dirty && <span className="pill accent">有未提交改动</span>}
        </div>

        <div className="branch-status-actions">
          {childBranchCount > 0 && onOpenChildBranches && (
            <button type="button" data-testid="plan-open-child-branches-btn" onClick={onOpenChildBranches}>
              子分支 ({childBranchCount})
            </button>
          )}
          {!hideDiffButton && onOpenDiff && (
            <button type="button" data-testid="branch-diff-btn" onClick={onOpenDiff}>
              查看分支 Diff
            </button>
          )}
          <button
            type="button"
            className={behind > 0 ? 'btn-amber-solid' : ''}
            data-testid="branch-sync-btn"
            disabled={(!isMounted && !isBlocked) || isBusyState}
            title={
              behind > 0 ? `落后 ${targetBranch} ${behind} 个提交，点击拉取最新代码` : '拉取目标分支最新更新'
            }
            onClick={() => void handleSync()}
          >
            <IconRefresh />
            <span>{behind > 0 ? `拉取更新 (-${behind})` : '拉取目标分支更新'}</span>
          </button>
          <button
            type="button"
            className="btn-amber-outline"
            data-testid="branch-merge-btn"
            disabled={(!isMounted && activeLease.status !== 'blocked') || isBusyState}
            onClick={() => setMergeOpen(true)}
          >
            合并到 {targetBranch}
          </button>
          <button
            type="button"
            className="danger"
            data-testid="branch-discard-btn"
            disabled={isBusyState}
            onClick={() => setDiscardOpen(true)}
          >
            丢弃分支
          </button>
        </div>
      </div>

      {isConflict && (
        <div
          className="notice-banner error"
          data-testid="branch-conflict-banner"
          style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}
        >
          <div className="col" style={{ gap: 2, minWidth: 0 }}>
            <div className="row" style={{ gap: 6 }}>
              <IconAlertTriangle />
              <span>合并冲突，请在工作树中处理后继续合并。</span>
            </div>
            {activeLease.conflictFiles?.map((file) => (
              <code key={file} style={{ overflowWrap: 'anywhere' }}>
                {file}
              </code>
            ))}
          </div>
          <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
            <button
              type="button"
              data-testid="branch-continue-merge-btn"
              disabled={busy}
              onClick={() => void handleContinueConflictMerge()}
            >
              继续合并
            </button>
            <button
              type="button"
              data-testid="branch-abort-merge-btn"
              disabled={busy}
              onClick={() => void handleAbortConflictMerge()}
            >
              中止合并
            </button>
          </div>
        </div>
      )}

      {isBlocked && (
        <div
          className="notice-banner error"
          data-testid="branch-blocked-banner"
          style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}
        >
          <div className="col" style={{ gap: 2, minWidth: 0 }}>
            <div className="row" style={{ gap: 6 }}>
              <IconAlertTriangle />
              <span>{blockedMessage ?? `合并到 ${targetBranch} 受阻，请先处理阻塞原因后重试合并。`}</span>
            </div>
            {blockedHint && (
              <span className="muted" style={{ fontSize: 12 }}>
                {blockedHint}
              </span>
            )}
          </div>
          <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
            {!syncBlocked && (
              <button
                type="button"
                className="btn-amber-solid"
                data-testid="branch-blocked-retry-merge-btn"
                disabled={isBusyState}
                onClick={() => setMergeOpen(true)}
              >
                重试合并到 {targetBranch}
              </button>
            )}
            <button
              type="button"
              data-testid="branch-blocked-sync-btn"
              disabled={isBusyState}
              onClick={() => void handleSync()}
            >
              拉取目标分支更新
            </button>
            <button
              type="button"
              data-testid="branch-blocked-clear-btn"
              disabled={isBusyState}
              onClick={() => void handleAbortConflictMerge()}
            >
              取消阻塞状态
            </button>
          </div>
        </div>
      )}

      {opError && <div className="notice-banner error">{opError}</div>}

      <BranchMergeModal
        open={mergeOpen}
        lease={activeLease}
        onMerged={() => {
          onBranchChanged?.(activeLease.id);
          onBranchRemoved?.();
        }}
        onClose={() => setMergeOpen(false)}
      />

      <BranchDiscardModal
        open={discardOpen}
        lease={activeLease}
        onDiscarded={() => {
          onBranchChanged?.();
          onBranchRemoved?.();
        }}
        onClose={() => setDiscardOpen(false)}
      />
    </div>
  );
}
