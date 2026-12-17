import type {
  DecisionChainItem,
  DiffFileResult,
  DiffSummaryResult,
  LeaseId,
  LeaseSummary,
  WorkId,
  WorkState,
  WorkspaceConfig,
} from '@nan-studio/protocol';
import { asLeaseId } from '@nan-studio/protocol';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useStudio } from '../../studio/StudioContext.js';
import { IconAlertTriangle, IconCheck } from '../Icons.js';

export function renderDiffLines(patchText: string) {
  const lines = patchText.split('\n');
  const seen = new Map<string, number>();
  return lines.map((line, pos) => {
    const occ = seen.get(line) ?? 0;
    seen.set(line, occ + 1);
    const cls =
      line.startsWith('+') && !line.startsWith('+++')
        ? 'diff-line-add'
        : line.startsWith('-') && !line.startsWith('---')
          ? 'diff-line-del'
          : line.startsWith('@@') || line.startsWith('diff ') || line.startsWith('index ')
            ? 'diff-line-hunk'
            : 'diff-line-ctx';
    return (
      <span key={`${line.slice(0, 24)}#${occ}`} className={cls}>
        {line}
        {pos < lines.length - 1 ? '\n' : ''}
      </span>
    );
  });
}

const LEASE_STATUS_LABELS: Readonly<Record<string, string>> = {
  requested: '申请中',
  waiting_slot: '等待槽位',
  mounting: '挂载中',
  mounted: '已挂载',
  syncing: '同步中',
  landing: '合回中',
  conflict: '合回冲突',
  releasing: '释放中',
  released: '已释放',
  failed: '失败',
};

export interface DiffPanelSectionProps {
  readonly work: WorkState | null;
  readonly lease: LeaseSummary | null;
  readonly defaultMountWorkspace: WorkspaceConfig | null;
  readonly decisionChain: readonly DecisionChainItem[];
  readonly onDecisionMade?: () => void;
  readonly onLeaseMounted?: (leaseId: LeaseId) => void;
}

export function DiffPanelSection({
  work,
  lease,
  defaultMountWorkspace,
  decisionChain,
  onDecisionMade,
  onLeaseMounted,
}: DiffPanelSectionProps) {
  const { client, dispatch, refresh } = useStudio();
  const [diffSummary, setDiffSummary] = useState<DiffSummaryResult | null>(null);
  const [diffFile, setDiffFile] = useState<DiffFileResult | null>(null);
  const [diffError, setDiffError] = useState<string | null>(null);
  const [rejectReason, setRejectReason] = useState('需要调整');
  const [landConfirming, setLandConfirming] = useState(false);
  const [releaseConfirming, setReleaseConfirming] = useState(false);
  const [leaseBusy, setLeaseBusy] = useState(false);
  const [leaseOpError, setLeaseOpError] = useState<string | null>(null);
  const diffReqIdRef = useRef(0);

  const leaseId = lease?.id ?? null;
  const leaseStatus = lease?.status ?? null;
  const workId = work?.id ?? null;

  const prevLeaseIdRef = useRef<LeaseId | null>(leaseId);
  useEffect(() => {
    if (prevLeaseIdRef.current === leaseId) return;
    prevLeaseIdRef.current = leaseId;
    setLandConfirming(false);
    setReleaseConfirming(false);
    setLeaseOpError(null);
  }, [leaseId]);

  const loadDiffStage1 = useCallback(async () => {
    const reqId = ++diffReqIdRef.current;
    setDiffFile(null);
    setDiffError(null);
    if (leaseId && leaseStatus === 'mounted') {
      const r = await client.getLeaseDiffSummary(leaseId);
      if (reqId !== diffReqIdRef.current) return;
      if (r.ok) setDiffSummary(r.value);
      else setDiffError(r.error.message);
      return;
    }
    if (workId) {
      const r = await client.getWorkDiffSummary(workId);
      if (reqId !== diffReqIdRef.current) return;
      if (r.ok) setDiffSummary(r.value);
      else {
        setDiffSummary(null);
        setDiffError(r.error.message);
      }
      return;
    }
    setDiffSummary(null);
  }, [client, leaseId, leaseStatus, workId]);

  useEffect(() => {
    void loadDiffStage1();
  }, [loadDiffStage1]);

  const handleLoadDiffFile = async (filePath: string) => {
    if (leaseId && leaseStatus === 'mounted') {
      const r = await client.getLeaseDiffFile(leaseId, filePath);
      if (r.ok) setDiffFile(r.value);
      else setDiffError(r.error.message);
      return;
    }
    if (workId) {
      const r = await client.getWorkDiffFile(workId, filePath);
      if (r.ok) setDiffFile(r.value);
      else setDiffError(r.error.message);
    }
  };

  const handleMountLease = async () => {
    if (!work || !defaultMountWorkspace) return;
    setLeaseOpError(null);
    const lid = asLeaseId(`lease-${Date.now().toString(36)}`);
    const res = await client.dispatch({
      type: 'lease.mount',
      leaseId: lid,
      owner: { kind: 'work', workId: work.id },
      workspaceId: defaultMountWorkspace.id,
      strategy: defaultMountWorkspace.isolation === 'shadow' ? 'shadow' : 'worktree',
    });
    if (!res.ok) {
      setLeaseOpError(res.error.message);
      return;
    }
    onLeaseMounted?.(lid);
    await refresh();
  };

  const handleConfirmLand = async () => {
    if (!leaseId) return;
    setLeaseBusy(true);
    setLeaseOpError(null);
    try {
      const lRes = await client.getLease(leaseId);
      const seenSeq = lRes.ok ? lRes.value.lastSeq : 1;
      const res = await client.dispatch({
        type: 'lease.land',
        leaseId,
        seenSeq,
        releaseAfter: true,
      });
      if (!res.ok) {
        setLeaseOpError(res.error.message);
      }
      setLandConfirming(false);
      await refresh();
    } finally {
      setLeaseBusy(false);
    }
  };

  const handleConfirmRelease = async () => {
    if (!leaseId) return;
    setLeaseBusy(true);
    setLeaseOpError(null);
    try {
      const lRes = await client.getLease(leaseId);
      const seenSeq = lRes.ok ? lRes.value.lastSeq : (lease?.lastSeq ?? 1);
      const res = await client.dispatch({
        type: 'lease.release',
        leaseId,
        seenSeq,
        dirty: 'discard',
      });
      if (!res.ok) {
        setLeaseOpError(res.error.message);
      }
      setReleaseConfirming(false);
      await refresh();
    } finally {
      setLeaseBusy(false);
    }
  };

  const awaitingGateNode = work
    ? (Object.values(work.nodes).find((n) => n.status === 'awaiting') ?? null)
    : null;

  return (
    <div className="col" style={{ gap: 10 }}>
      <div className="diff-stage-card col" data-testid="diff-viewer">
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <strong>变更摘要（阶段 1）</strong>
          <button type="button" onClick={() => void loadDiffStage1()}>
            刷新摘要
          </button>
        </div>
        {diffError && <div className="muted">{diffError}</div>}
        {diffSummary && (
          <div className="col">
            <div className="muted mono" style={{ fontSize: 11 }}>
              {diffSummary.leftLabel.slice(0, 12)} → {diffSummary.rightLabel} ({diffSummary.files.length}{' '}
              files)
            </div>
            {diffSummary.files.map((f) => (
              <button
                key={f.path}
                type="button"
                data-testid="diff-file-row"
                style={{ textAlign: 'left', justifyContent: 'space-between' }}
                onClick={() => void handleLoadDiffFile(f.path)}
              >
                <span className="mono">{f.path}</span>
                <span className="mono muted">
                  +{f.insertions} -{f.deletions}
                </span>
              </button>
            ))}
          </div>
        )}
      </div>

      {diffFile && (
        <div className="diff-stage-card stage-2 col">
          <strong>文件补丁（阶段 2）: {diffFile.path}</strong>
          <div className="diff-patch" data-testid="diff-patch">
            {diffFile.patch ? renderDiffLines(diffFile.patch) : '(空补丁)'}
          </div>
        </div>
      )}

      <div className="card-subtle col" data-testid="decision-chain">
        <strong>决策链 ({decisionChain.length})</strong>
        {decisionChain.length === 0 && <div className="muted">尚无门禁拍板记录。</div>}
        {decisionChain.length > 0 && (
          <div className="decision-chain-list">
            {decisionChain.map((item) => (
              <div
                key={`${item.nodeId}-${item.at}-${item.kind}-${item.attempt}`}
                className={`decision-chain-item mono ${item.kind === 'rejected' ? 'rejected' : ''}`}
              >
                <span>
                  {item.nodeId} <span className="muted">#{item.attempt}</span>
                  {item.feedback ? ` — "${item.feedback}"` : ''}
                </span>
                <span className={`pill ${item.kind === 'approved' ? 'green' : 'red'}`}>{item.kind}</span>
              </div>
            ))}
          </div>
        )}
      </div>

      {work && awaitingGateNode && (
        <div className="card-subtle col" data-testid="gate-review-panel">
          <div className="row" style={{ justifyContent: 'space-between' }}>
            <strong>待审批门禁: {awaitingGateNode.id}</strong>
            <span className="pill gate">拍板</span>
          </div>
          <div className="row">
            <button
              type="button"
              style={{ flex: 1 }}
              data-testid="gate-approve-btn"
              onClick={() =>
                void dispatch({
                  type: 'node.approve',
                  workId: work.id as WorkId,
                  nodeId: awaitingGateNode.id,
                  attempt: awaitingGateNode.attempt,
                  comment: '在 Web 抽屉中批准',
                }).then(() => onDecisionMade?.())
              }
            >
              <IconCheck />
              <span>批准通过</span>
            </button>
            <button
              type="button"
              className="danger"
              data-testid="gate-reject-btn"
              onClick={() =>
                void dispatch({
                  type: 'node.reject',
                  workId: work.id as WorkId,
                  nodeId: awaitingGateNode.id,
                  attempt: awaitingGateNode.attempt,
                  reason: rejectReason,
                }).then(() => onDecisionMade?.())
              }
            >
              打回
            </button>
          </div>
          <input
            value={rejectReason}
            onChange={(e) => setRejectReason(e.target.value)}
            placeholder="打回反馈说明..."
          />
        </div>
      )}

      {work && !lease && defaultMountWorkspace && (
        <div className="card-subtle col" data-testid="lease-mount-panel">
          <div className="row" style={{ justifyContent: 'space-between' }}>
            <strong>Worktree Lease</strong>
            <span className="pill mono">{defaultMountWorkspace.id}</span>
          </div>
          <button type="button" data-testid="lease-mount-btn" onClick={() => void handleMountLease()}>
            挂载 {defaultMountWorkspace.isolation} 租约
          </button>
          {leaseOpError && <span className="pill red">{leaseOpError}</span>}
        </div>
      )}

      {lease && (
        <div className="card-subtle col" data-testid="lease-panel">
          <div className="row" style={{ justifyContent: 'space-between' }}>
            <strong className="mono">Worktree 租约：{lease.id}</strong>
            <span className={`pill ${lease.status === 'mounted' ? 'wait' : ''}`}>
              {LEASE_STATUS_LABELS[lease.status] ?? lease.status}
            </span>
          </div>
          {leaseOpError && <span className="pill red">{leaseOpError}</span>}
          <button
            type="button"
            disabled={lease.status !== 'mounted' || leaseBusy}
            onClick={() =>
              void dispatch({
                type: 'lease.sync',
                leaseId: lease.id as LeaseId,
                seenSeq: lease.lastSeq,
              })
            }
          >
            同步 Worktree
          </button>
          <button
            type="button"
            className="land-trigger"
            data-testid="lease-land-btn"
            disabled={lease.status !== 'mounted' || leaseBusy}
            onClick={() => {
              setReleaseConfirming(false);
              setLandConfirming(true);
            }}
          >
            <IconAlertTriangle />
            <span>合回 Land...</span>
          </button>
          {landConfirming && (
            <div className="land-confirm-box">
              <strong>显式 Land 二次确认</strong>
              <span className="muted">
                确认将 <span className="mono">{lease.id}</span> 合回主仓{' '}
                <span className="mono">{lease.workspaceId}</span>
                ？此操作修改主分支，永不静默执行。
              </span>
              <div className="row">
                <button
                  type="button"
                  className="danger"
                  data-testid="lease-land-confirm-btn"
                  disabled={leaseBusy}
                  onClick={() => void handleConfirmLand()}
                >
                  {leaseBusy ? '合回中...' : '确认合回 (Land)'}
                </button>
                <button type="button" disabled={leaseBusy} onClick={() => setLandConfirming(false)}>
                  取消
                </button>
              </div>
            </div>
          )}
          <button
            type="button"
            className="danger"
            data-testid="lease-release-btn"
            disabled={
              lease.status === 'released' ||
              lease.status === 'landing' ||
              lease.status === 'syncing' ||
              leaseBusy
            }
            onClick={() => {
              setLandConfirming(false);
              setReleaseConfirming(true);
            }}
          >
            释放 Worktree（不合回）
          </button>
          {releaseConfirming && (
            <div className="land-confirm-box" data-testid="lease-release-confirm-box">
              <strong>确认释放 Worktree（不合回）</strong>
              <span className="muted">
                将直接丢弃 <span className="mono">{lease.id}</span> 中的未合回改动并移除该 Worktree
                目录，不会修改主分支。
              </span>
              <div className="row">
                <button
                  type="button"
                  className="danger"
                  data-testid="lease-release-confirm-btn"
                  disabled={leaseBusy}
                  onClick={() => void handleConfirmRelease()}
                >
                  {leaseBusy ? '释放中...' : '确认释放并丢弃'}
                </button>
                <button type="button" disabled={leaseBusy} onClick={() => setReleaseConfirming(false)}>
                  取消
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
