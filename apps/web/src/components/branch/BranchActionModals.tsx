import type {
  LeaseId,
  LeaseOwner,
  LeaseSummary,
  WorkspaceBranchInfo,
  WorkspaceConfig,
} from '@nan-studio/protocol';
import { asLeaseId } from '@nan-studio/protocol';
import { useEffect, useMemo, useState } from 'react';
import { useStudio } from '../../studio/StudioContext.js';
import { IconAlertTriangle, IconGitBranch, IconLock } from '../Icons.js';

export function makeSuggestedBranchName(owner: LeaseOwner): string {
  const rawId = owner.kind === 'work' ? owner.workId : owner.kind === 'run' ? owner.runId : owner.planId;
  const prefixRegex = new RegExp(`^${owner.kind}[_-]?`, 'i');
  const stripped = rawId.replace(prefixRegex, '');
  const slug = (stripped || rawId).replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'branch';
  return `${owner.kind}/${slug}`;
}

export interface BranchCreateModalProps {
  readonly open: boolean;
  readonly owner: LeaseOwner;
  readonly workspace: WorkspaceConfig;
  readonly parentBranch?: string | null;
  readonly defaultBranchName?: string;
  readonly onCreated?: (leaseId: LeaseId) => void;
  readonly onClose: () => void;
}

export function BranchCreateModal({
  open,
  owner,
  workspace,
  parentBranch = null,
  defaultBranchName,
  onCreated,
  onClose,
}: BranchCreateModalProps) {
  const { client, dispatchResult } = useStudio();
  const [branches, setBranches] = useState<readonly WorkspaceBranchInfo[]>([]);
  const [targetBranch, setTargetBranch] = useState<string>(parentBranch ?? 'main');
  const [branchName, setBranchName] = useState<string>(defaultBranchName ?? makeSuggestedBranchName(owner));
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Depend on values: a config or lease refresh replaces the objects while the user is typing.
  const suggestedName = defaultBranchName ?? makeSuggestedBranchName(owner);
  const fallbackBranch = workspace.worktree?.defaultBaseBranch ?? 'main';
  useEffect(() => {
    if (!open) return;
    setErrorMsg(null);
    setBranchName(suggestedName);
    if (parentBranch) {
      setTargetBranch(parentBranch);
      setBranches([]);
      return;
    }
    let cancelled = false;
    setLoading(true);
    void client.getWorkspaceBranches?.(workspace.id).then((res) => {
      if (cancelled) return;
      setLoading(false);
      if (res.ok) {
        setBranches(res.value.branches);
        setTargetBranch(
          res.value.defaultBranch ?? res.value.current ?? res.value.branches[0]?.name ?? fallbackBranch,
        );
      } else {
        setTargetBranch(fallbackBranch);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [open, suggestedName, workspace.id, fallbackBranch, parentBranch, client]);

  useEffect(() => {
    if (!open) return;
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey, { capture: true });
    return () => window.removeEventListener('keydown', onKey, { capture: true });
  }, [open, onClose]);

  if (!open) return null;

  const isLockedToParent = Boolean(parentBranch);
  const cleanBranch = branchName.trim() || makeSuggestedBranchName(owner);
  const cleanTarget = targetBranch.trim() || 'main';

  const handleConfirm = async () => {
    setSubmitting(true);
    setErrorMsg(null);
    try {
      const lid = asLeaseId(`br-${Date.now().toString(36)}`);
      const res = await dispatchResult({
        type: 'lease.mount',
        leaseId: lid,
        owner,
        workspaceId: workspace.id,
        strategy: workspace.isolation === 'shadow' ? 'shadow' : 'worktree',
        branchName: cleanBranch,
        targetBranch: cleanTarget,
        ...(parentBranch ? { parentBranch } : {}),
      });
      if (!res.ok) {
        setErrorMsg(res.error.message);
        return;
      }
      onCreated?.(lid);
      onClose();
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="modal-backdrop" data-testid="branch-create-modal">
      <button type="button" className="modal-scrim-btn" aria-label="关闭弹窗" onClick={onClose} />
      <div className="card col branch-action-modal" role="dialog" aria-modal="true" aria-label="拉取工作分支">
        <div className="row" style={{ justifyContent: 'space-between', gap: 8 }}>
          <div className="row" style={{ gap: 8 }}>
            <IconGitBranch />
            <strong style={{ fontSize: 15 }}>
              {owner.kind === 'plan' ? '拉取规划图工作分支' : '拉取工作分支'}
            </strong>
          </div>
          <button type="button" onClick={onClose}>
            取消
          </button>
        </div>

        <label className="col" style={{ gap: 4 }}>
          <span className="muted">工作分支名称（独立 Worktree 目录隔离运行）</span>
          <input
            data-testid="branch-create-name-input"
            value={branchName}
            onChange={(e) => setBranchName(e.target.value)}
            placeholder={makeSuggestedBranchName(owner)}
          />
        </label>

        {isLockedToParent ? (
          <div className="card-subtle col" style={{ gap: 4 }} data-testid="branch-create-locked-target">
            <div className="row" style={{ gap: 6 }}>
              <IconLock />
              <span>目标分支（已锁定为父规划图分支）</span>
            </div>
            <div className="mono" style={{ fontWeight: 600 }}>
              {parentBranch}
            </div>
            <span className="muted" style={{ fontSize: 12 }}>
              所属规划图已拉取工作分支，子子规划必须从父规划图分支拉出，且后续只能合并回该父分支，禁止越级修改目标分支。
            </span>
          </div>
        ) : (
          <div className="col" style={{ gap: 4 }}>
            <label htmlFor="branch-create-target-control" className="muted">
              基于目标分支拉出（合后默认合回此分支）
            </label>
            {branches.length > 0 ? (
              <select
                id="branch-create-target-control"
                data-testid="branch-create-target-select"
                value={targetBranch}
                disabled={loading}
                onChange={(e) => setTargetBranch(e.target.value)}
              >
                {branches.map((b) => (
                  <option key={b.name} value={b.name}>
                    {b.name}
                    {b.current ? ' (当前)' : ''}
                  </option>
                ))}
              </select>
            ) : (
              <input
                id="branch-create-target-control"
                data-testid="branch-create-target-input"
                value={targetBranch}
                disabled={loading}
                onChange={(e) => setTargetBranch(e.target.value)}
                placeholder="main"
              />
            )}
          </div>
        )}

        {errorMsg && <div className="notice-banner error">{errorMsg}</div>}

        <div className="row" style={{ justifyContent: 'flex-end', gap: 8 }}>
          <button type="button" disabled={submitting} onClick={onClose}>
            取消
          </button>
          <button
            type="button"
            className="btn-amber-solid"
            data-testid="branch-create-confirm-btn"
            disabled={submitting}
            onClick={() => void handleConfirm()}
          >
            {submitting ? '创建分支中...' : `创建分支 ${cleanBranch}`}
          </button>
        </div>
      </div>
    </div>
  );
}

export interface BranchMergeModalProps {
  readonly open: boolean;
  readonly lease: LeaseSummary;
  readonly onMerged?: () => void;
  readonly onClose: () => void;
}

export function BranchMergeModal({ open, lease, onMerged, onClose }: BranchMergeModalProps) {
  const { client, dispatchResult } = useStudio();
  const [branches, setBranches] = useState<readonly WorkspaceBranchInfo[]>([]);
  const [selectedTarget, setSelectedTarget] = useState<string>(lease.targetBranch ?? 'main');
  const [mergeStyle, setMergeStyle] = useState<'squash' | 'merge'>('squash');
  const [commitMessage, setCommitMessage] = useState('');
  const [updatingTarget, setUpdatingTarget] = useState(false);
  const [merging, setMerging] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const sourceBranch = lease.branchName ?? '工作分支';
  const isLocked = Boolean(lease.targetBranchLocked);

  useEffect(() => {
    if (!open) return;
    void lease.id;
    setMergeStyle('squash');
    setCommitMessage('');
    setErrorMsg(null);
  }, [open, lease.id]);

  useEffect(() => {
    if (open) setSelectedTarget(lease.targetBranch ?? lease.parentBranch ?? 'main');
  }, [open, lease.targetBranch, lease.parentBranch]);

  useEffect(() => {
    if (!open) return;
    if (isLocked) {
      setBranches([]);
      return;
    }
    let cancelled = false;
    void client.getWorkspaceBranches?.(lease.workspaceId).then((res) => {
      if (cancelled || !res.ok) return;
      setBranches(res.value.branches.filter((b) => b.name !== sourceBranch));
    });
    return () => {
      cancelled = true;
    };
  }, [open, lease.workspaceId, isLocked, sourceBranch, client]);

  useEffect(() => {
    if (!open) return;
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey, { capture: true });
    return () => window.removeEventListener('keydown', onKey, { capture: true });
  }, [open, onClose]);

  const targetOptions = useMemo(() => {
    const names = new Set(branches.map((b) => b.name));
    if (selectedTarget && !names.has(selectedTarget)) {
      return [selectedTarget, ...branches.map((b) => b.name)];
    }
    return branches.map((b) => b.name);
  }, [branches, selectedTarget]);

  if (!open) return null;

  const handleTargetChange = async (nextTarget: string) => {
    setSelectedTarget(nextTarget);
    setErrorMsg(null);
    if (isLocked || nextTarget === lease.targetBranch) return;
    setUpdatingTarget(true);
    try {
      const latest = await client.getLease(lease.id);
      const seenSeq = latest.ok ? latest.value.lastSeq : lease.lastSeq;
      const res = await dispatchResult({
        type: 'lease.set_target_branch',
        leaseId: lease.id,
        seenSeq,
        targetBranch: nextTarget,
      });
      if (!res.ok) {
        setErrorMsg(res.error.message);
      }
    } finally {
      setUpdatingTarget(false);
    }
  };

  const handleConfirmMerge = async () => {
    setMerging(true);
    setErrorMsg(null);
    try {
      const latest = await client.getLease(lease.id);
      const seenSeq = latest.ok ? latest.value.lastSeq : lease.lastSeq;
      const trimmedMessage = commitMessage.trim();
      const res = await dispatchResult({
        type: 'lease.land',
        leaseId: lease.id,
        seenSeq,
        style: mergeStyle,
        releaseAfter: true,
        ...(selectedTarget ? { targetBranch: selectedTarget } : {}),
        ...(trimmedMessage ? { commitMessage: trimmedMessage } : {}),
      });
      if (!res.ok) {
        setErrorMsg(res.error.message);
        return;
      }
      onMerged?.();
      onClose();
    } finally {
      setMerging(false);
    }
  };

  const behind = lease.behind ?? 0;

  return (
    <div className="modal-backdrop" data-testid="branch-merge-modal">
      <button type="button" className="modal-scrim-btn" aria-label="关闭弹窗" onClick={onClose} />
      <div className="card col branch-action-modal" role="dialog" aria-modal="true" aria-label="确认合并分支">
        <div className="row" style={{ justifyContent: 'space-between', gap: 8 }}>
          <div className="row" style={{ gap: 8 }}>
            <IconGitBranch />
            <strong style={{ fontSize: 15 }}>确认合并分支</strong>
          </div>
          <button type="button" onClick={onClose}>
            关闭
          </button>
        </div>

        <div className="card-subtle col" style={{ gap: 8 }}>
          <div className="row" style={{ justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
            <span className="muted">源分支</span>
            <span className="pill mono" data-testid="branch-merge-source">
              {sourceBranch}
            </span>
          </div>

          <div className="row" style={{ justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
            <span className="muted">目标分支</span>
            {isLocked ? (
              <div className="row" style={{ gap: 6 }}>
                <span className="pill accent mono" data-testid="branch-merge-locked-target">
                  <IconLock /> {lease.parentBranch ?? selectedTarget}
                </span>
              </div>
            ) : targetOptions.length > 0 ? (
              <select
                data-testid="branch-merge-target-select"
                value={selectedTarget}
                disabled={updatingTarget || merging}
                onChange={(e) => void handleTargetChange(e.target.value)}
              >
                {targetOptions.map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
              </select>
            ) : (
              <span className="pill mono">{selectedTarget}</span>
            )}
          </div>

          {isLocked && (
            <div className="muted" style={{ fontSize: 12 }} data-testid="branch-merge-lock-reason">
              目标分支已锁定为父规划图分支「{lease.parentBranch ?? selectedTarget}
              」，子子规划只能合并回规划图分支，禁止越级合并到主分支。
            </div>
          )}
        </div>

        <div className="col" style={{ gap: 6 }}>
          <span className="muted">合并方式</span>
          <div className="nan-seg" style={{ flexWrap: 'wrap' }}>
            <button
              type="button"
              className={`nan-seg-btn${mergeStyle === 'squash' ? ' active' : ''}`}
              data-testid="branch-merge-style-squash"
              aria-pressed={mergeStyle === 'squash'}
              disabled={merging}
              onClick={() => setMergeStyle('squash')}
            >
              压缩合并（推荐）
            </button>
            <button
              type="button"
              className={`nan-seg-btn${mergeStyle === 'merge' ? ' active' : ''}`}
              data-testid="branch-merge-style-merge"
              aria-pressed={mergeStyle === 'merge'}
              disabled={merging}
              onClick={() => setMergeStyle('merge')}
            >
              保留分支合并
            </button>
          </div>
        </div>

        <label className="col" style={{ gap: 4 }}>
          <span className="muted">提交说明（可选）</span>
          <textarea
            data-testid="branch-merge-commit-message"
            rows={3}
            value={commitMessage}
            disabled={merging}
            onChange={(e) => setCommitMessage(e.target.value)}
            placeholder="留空将根据任务标题、有效提交与变更文件自动生成"
          />
        </label>

        <div className="notice-banner" data-testid="branch-merge-policy-notice">
          <div className="col" style={{ gap: 4 }}>
            <strong>
              {mergeStyle === 'squash' ? '压缩合并并自动清理工作分支' : '保留分支提交记录并自动清理工作分支'}
            </strong>
            <span className="muted" style={{ fontSize: 12 }}>
              {mergeStyle === 'squash'
                ? `将「${sourceBranch}」上的改动压缩为单个提交合并到「${selectedTarget}」，合并成功后自动清理对应的 worktree 目录并删除临时工作分支。`
                : `将使用 git merge（保留完整提交记录）把「${sourceBranch}」合并到「${selectedTarget}」，合并成功后自动清理对应的 worktree 目录并删除临时工作分支。`}
            </span>
          </div>
        </div>

        {behind > 0 && (
          <div className="notice-banner warn">
            <IconAlertTriangle />
            <span>当前分支落后目标分支 {behind} 个提交，建议先拉取目标分支更新以提前处理潜在冲突。</span>
          </div>
        )}

        {errorMsg && <div className="notice-banner error">{errorMsg}</div>}

        <div className="row" style={{ justifyContent: 'flex-end', gap: 8 }}>
          <button type="button" disabled={merging || updatingTarget} onClick={onClose}>
            取消
          </button>
          <button
            type="button"
            className="btn-amber-solid"
            data-testid="branch-merge-confirm-btn"
            disabled={merging || updatingTarget}
            onClick={() => void handleConfirmMerge()}
          >
            {merging ? '合并并清理中...' : `确认合并到 ${selectedTarget}`}
          </button>
        </div>
      </div>
    </div>
  );
}

export interface BranchDiscardModalProps {
  readonly open: boolean;
  readonly lease: LeaseSummary;
  readonly onDiscarded?: () => void;
  readonly onClose: () => void;
}

export function BranchDiscardModal({ open, lease, onDiscarded, onClose }: BranchDiscardModalProps) {
  const { client, dispatchResult } = useStudio();
  const [discarding, setDiscarding] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setErrorMsg(null);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey, { capture: true });
    return () => window.removeEventListener('keydown', onKey, { capture: true });
  }, [open, onClose]);

  if (!open) return null;

  const sourceBranch = lease.branchName ?? '工作分支';
  const targetBranch = lease.targetBranch ?? '目标分支';

  const handleConfirmDiscard = async () => {
    setDiscarding(true);
    setErrorMsg(null);
    try {
      const latest = await client.getLease(lease.id);
      const seenSeq = latest.ok ? latest.value.lastSeq : lease.lastSeq;
      const res = await dispatchResult({
        type: 'lease.release',
        leaseId: lease.id,
        seenSeq,
        dirty: 'discard',
        deleteBranch: true,
      });
      if (!res.ok) {
        setErrorMsg(res.error.message);
        return;
      }
      onDiscarded?.();
      onClose();
    } finally {
      setDiscarding(false);
    }
  };

  return (
    <div className="modal-backdrop" data-testid="branch-discard-modal">
      <button type="button" className="modal-scrim-btn" aria-label="关闭弹窗" onClick={onClose} />
      <div className="card col branch-action-modal" role="dialog" aria-modal="true" aria-label="确认丢弃分支">
        <div className="row" style={{ justifyContent: 'space-between', gap: 8 }}>
          <div className="row" style={{ gap: 8 }}>
            <IconAlertTriangle />
            <strong style={{ fontSize: 15 }}>确认丢弃工作分支</strong>
          </div>
          <button type="button" onClick={onClose}>
            取消
          </button>
        </div>

        <div className="land-confirm-box">
          <strong>将删除临时分支与 Worktree 目录</strong>
          <span className="muted" style={{ fontSize: 12.5 }}>
            此操作将移除工作分支 <span className="mono">{sourceBranch}</span> 的 worktree
            目录并删除该临时分支。分支内未合并的改动将被丢弃，绝不会修改目标分支{' '}
            <span className="mono">{targetBranch}</span>。
          </span>
        </div>

        {errorMsg && <div className="notice-banner error">{errorMsg}</div>}

        <div className="row" style={{ justifyContent: 'flex-end', gap: 8 }}>
          <button type="button" disabled={discarding} onClick={onClose}>
            取消
          </button>
          <button
            type="button"
            className="danger"
            data-testid="branch-discard-confirm-btn"
            disabled={discarding}
            onClick={() => void handleConfirmDiscard()}
          >
            {discarding ? '清理中...' : '确认丢弃分支'}
          </button>
        </div>
      </div>
    </div>
  );
}
