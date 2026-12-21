import type {
  AgentCatalogEntry,
  AgentConfig,
  LeaseSummary,
  ResolveLeaseConflictResult,
} from '@nan-studio/protocol';
import { ASSISTANT_AGENT_ID, asAgentId } from '@nan-studio/protocol';
import { useEffect, useMemo, useState } from 'react';
import { useStudio } from '../../studio/StudioContext.js';
import { IconAlertTriangle, IconGitBranch } from '../Icons.js';

export function filterConflictAgents(entries: readonly AgentCatalogEntry[]): readonly AgentConfig[] {
  const out: AgentConfig[] = [];
  for (const entry of entries) {
    if (entry.status !== 'valid' || !entry.config) continue;
    const ag = entry.config;
    if (ag.id === ASSISTANT_AGENT_ID || ag.permission.mode === 'read_only') continue;
    out.push(ag);
  }
  return out;
}

export interface BranchConflictResolveModalProps {
  readonly open: boolean;
  readonly lease: LeaseSummary;
  readonly defaultAutoContinue?: boolean;
  readonly onStarted: (result: ResolveLeaseConflictResult) => void;
  readonly onClose: () => void;
}

export function BranchConflictResolveModal({
  open,
  lease,
  defaultAutoContinue,
  onStarted,
  onClose,
}: BranchConflictResolveModalProps) {
  const { client, config } = useStudio();
  const initialAutoContinue = defaultAutoContinue ?? Boolean(lease.targetBranchLocked);
  const [selectedAgentId, setSelectedAgentId] = useState<string>('');
  const [promptNote, setPromptNote] = useState('');
  const [autoContinue, setAutoContinue] = useState<boolean>(initialAutoContinue);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const eligibleAgents = useMemo(() => filterConflictAgents(config?.agents ?? []), [config?.agents]);

  useEffect(() => {
    if (!open) return;
    setSelectedAgentId('');
    setPromptNote('');
    setAutoContinue(defaultAutoContinue ?? Boolean(lease.targetBranchLocked));
    setErrorMsg(null);
  }, [open, defaultAutoContinue, lease.targetBranchLocked]);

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

  const branchName = lease.branchName ?? '工作分支';
  const targetBranch = lease.targetBranch ?? lease.parentBranch ?? 'main';
  const conflictFiles = lease.conflictFiles ?? [];
  const hasEligibleAgent = eligibleAgents.length > 0;

  const handleConfirm = async () => {
    if (submitting || !hasEligibleAgent) return;
    if (!client.resolveLeaseConflict) {
      setErrorMsg('当前客户端不支持智能体解冲突');
      return;
    }
    setSubmitting(true);
    setErrorMsg(null);
    try {
      const trimmedNote = promptNote.trim();
      const res = await client.resolveLeaseConflict(lease.id, {
        ...(selectedAgentId ? { agentId: asAgentId(selectedAgentId) } : {}),
        ...(trimmedNote ? { prompt: trimmedNote } : {}),
        ...(autoContinue ? { autoContinue: true } : {}),
        seenSeq: lease.lastSeq,
      });
      if (!res.ok) {
        setErrorMsg(res.error.message);
        return;
      }
      onStarted(res.value);
      onClose();
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="modal-backdrop" data-testid="branch-conflict-resolve-modal">
      <button type="button" className="modal-scrim-btn" aria-label="关闭弹窗" onClick={onClose} />
      <div
        className="card col branch-action-modal"
        role="dialog"
        aria-modal="true"
        aria-label="派智能体解冲突"
      >
        <div className="row" style={{ justifyContent: 'space-between', gap: 8 }}>
          <div className="row" style={{ gap: 8 }}>
            <IconGitBranch />
            <strong style={{ fontSize: 15 }}>派执行智能体解冲突</strong>
          </div>
          <button type="button" disabled={submitting} onClick={onClose}>
            取消
          </button>
        </div>

        <div className="card-subtle col" style={{ gap: 4 }}>
          <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
            <span className="muted">分支路由：</span>
            <span className="mono" style={{ fontWeight: 600 }}>
              {branchName} → {targetBranch}
            </span>
          </div>
          {lease.effectiveCwd && (
            <div className="muted mono" style={{ fontSize: 12, wordBreak: 'break-all' }}>
              Worktree: {lease.effectiveCwd}
            </div>
          )}
        </div>

        <div className="col" style={{ gap: 4 }}>
          <span className="muted">冲突文件清单</span>
          {conflictFiles.length > 0 ? (
            <div
              className="card-subtle col mono"
              style={{ gap: 3, maxHeight: 140, overflowY: 'auto', fontSize: 12 }}
              data-testid="branch-conflict-files-list"
            >
              {conflictFiles.map((file) => (
                <div key={file} style={{ wordBreak: 'break-all' }}>
                  {file}
                </div>
              ))}
            </div>
          ) : (
            <div className="card-subtle muted" style={{ fontSize: 12.5 }}>
              将在 Worktree 目录实时检测未解决的冲突文件。
            </div>
          )}
        </div>

        {hasEligibleAgent ? (
          <div className="col" style={{ gap: 4 }}>
            <label htmlFor="branch-conflict-agent-select" className="muted">
              指派执行智能体（仅非只读智能体，默认自动匹配）
            </label>
            <select
              id="branch-conflict-agent-select"
              data-testid="branch-conflict-agent-select"
              value={selectedAgentId}
              disabled={submitting}
              onChange={(e) => setSelectedAgentId(e.target.value)}
            >
              <option value="">自动选择（优先工作节点绑定智能体）</option>
              {eligibleAgents.map((ag) => (
                <option key={ag.id} value={ag.id}>
                  {ag.name} ({ag.engine})
                </option>
              ))}
            </select>
          </div>
        ) : (
          <div
            className="notice-banner warn row"
            style={{ gap: 6 }}
            data-testid="branch-conflict-no-agent-warn"
          >
            <IconAlertTriangle />
            <span>当前没有可用的非只读执行智能体，请先在智能体配置中启用可执行智能体。</span>
          </div>
        )}

        <label className="col" style={{ gap: 4 }}>
          <span className="muted">补充指令（可选）</span>
          <textarea
            rows={2}
            data-testid="branch-conflict-prompt-input"
            value={promptNote}
            disabled={submitting || !hasEligibleAgent}
            onChange={(e) => setPromptNote(e.target.value)}
            placeholder="例如：保留两侧新增接口，解冲突后运行 pnpm test:affected"
          />
        </label>

        <label className="row" style={{ gap: 8, alignItems: 'center', fontSize: 12.5, cursor: 'pointer' }}>
          <input
            type="checkbox"
            data-testid="branch-conflict-auto-continue-checkbox"
            checked={autoContinue}
            disabled={submitting || !hasEligibleAgent}
            onChange={(e) => setAutoContinue(e.target.checked)}
          />
          <span>
            解冲突并通过校验后自动继续合入 <span className="mono">{targetBranch}</span>
          </span>
        </label>

        <div className="muted" style={{ fontSize: 12 }}>
          {autoContinue
            ? `将以 auto 权限在 Worktree 内解决冲突并提交；系统复检无残留冲突标记且校验通过后，将自动继续合入「${targetBranch}」并清理分支。`
            : '将以 auto 权限在 Worktree 内解决冲突并提交；完成后状态将切为「冲突已解 · 待合入」，需人工点击「继续合并」。'}
        </div>

        {errorMsg && (
          <div className="notice-banner error" data-testid="branch-conflict-resolve-error">
            {errorMsg}
          </div>
        )}

        <div className="row" style={{ justifyContent: 'flex-end', gap: 8 }}>
          <button type="button" disabled={submitting} onClick={onClose}>
            取消
          </button>
          <button
            type="button"
            className="btn-amber-solid"
            data-testid="branch-conflict-resolve-confirm-btn"
            disabled={submitting || !hasEligibleAgent}
            onClick={() => void handleConfirm()}
          >
            {submitting ? '正在派发...' : autoContinue ? '开始解冲突并合入' : '开始解冲突'}
          </button>
        </div>
      </div>
    </div>
  );
}
