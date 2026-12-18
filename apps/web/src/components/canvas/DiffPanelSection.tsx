import type {
  DecisionChainItem,
  LeaseId,
  LeaseSummary,
  WorkId,
  WorkState,
  WorkspaceConfig,
} from '@nan-studio/protocol';
import { useState } from 'react';
import { useStudio } from '../../studio/StudioContext.js';
import { BranchDiffView } from '../branch/BranchDiffView.js';
import { BranchStatusBar } from '../branch/BranchStatusBar.js';
import { IconCheck } from '../Icons.js';

const DECISION_META: Readonly<
  Record<DecisionChainItem['kind'], { readonly label: string; readonly cls: string }>
> = {
  approved: { label: '已通过', cls: 'green' },
  rejected: { label: '已打回', cls: 'red' },
  awaiting_gate: { label: '待审批', cls: 'wait' },
  retried: { label: '已重试', cls: 'accent' },
  rerun: { label: '已重跑', cls: 'accent' },
};

export interface DiffPanelSectionProps {
  readonly work: WorkState | null;
  readonly lease: LeaseSummary | null;
  readonly defaultMountWorkspace: WorkspaceConfig | null;
  readonly parentBranch?: string | null;
  readonly decisionChain: readonly DecisionChainItem[];
  readonly onDecisionMade?: () => void;
  readonly onLeaseMounted?: (leaseId: LeaseId) => void;
}

export function DiffPanelSection({
  work,
  lease,
  defaultMountWorkspace,
  parentBranch = null,
  decisionChain,
  onDecisionMade,
  onLeaseMounted,
}: DiffPanelSectionProps) {
  const { dispatch } = useStudio();
  const [rejectReason, setRejectReason] = useState('需要调整');

  const awaitingGateNode = work
    ? (Object.values(work.nodes).find((n) => n.status === 'awaiting') ?? null)
    : null;

  return (
    <div className="col" style={{ gap: 10 }}>
      {(lease || (work && defaultMountWorkspace)) && (
        <BranchStatusBar
          lease={lease}
          workspace={defaultMountWorkspace}
          {...(work ? { owner: { kind: 'work' as const, workId: work.id } } : {})}
          parentBranch={parentBranch}
          hideDiffButton
          onBranchChanged={(lid) => {
            if (lid) onLeaseMounted?.(lid);
          }}
        />
      )}

      <BranchDiffView work={work} lease={lease} />

      <div className="card-subtle col" data-testid="decision-chain">
        <strong>决策链 ({decisionChain.length})</strong>
        {decisionChain.length === 0 && <div className="muted">尚无门禁拍板记录。</div>}
        {decisionChain.length > 0 && (
          <div className="decision-chain-list">
            {decisionChain.map((item) => {
              const meta = DECISION_META[item.kind];
              return (
                <div
                  key={`${item.nodeId}-${item.at}-${item.kind}-${item.attempt}`}
                  className={`decision-chain-item mono ${item.kind === 'rejected' ? 'rejected' : ''}`}
                >
                  <span>
                    {item.nodeId} <span className="muted">#{item.attempt}</span>
                    {item.feedback ? ` — "${item.feedback}"` : ''}
                  </span>
                  <span className={`pill ${meta.cls}`}>{meta.label}</span>
                </div>
              );
            })}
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
                  comment: '在分支对比视图中批准',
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
    </div>
  );
}
