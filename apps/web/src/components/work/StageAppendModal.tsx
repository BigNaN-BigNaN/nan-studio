import {
  type AgentCatalogEntry,
  type AgentRef,
  asNodeId,
  type FlowNode,
  type NodeId,
  type StageExecutionMode,
  type WorkId,
  type WorkState,
} from '@nan-studio/protocol';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useStudio } from '../../studio/StudioContext.js';
import { EngineSelect } from '../engines/ModelBadge.js';

export interface StageAppendPrefill {
  readonly name?: string;
  readonly mode?: StageExecutionMode;
  readonly agentRef?: string;
  readonly prompt?: string;
  readonly beforeNodeId?: NodeId | null;
}

export interface StageAppendModalProps {
  readonly open: boolean;
  readonly work: WorkState;
  readonly agents: readonly AgentCatalogEntry[];
  readonly awaitingGateNode: FlowNode | null;
  readonly prefill?: StageAppendPrefill | null;
  readonly onAppended: (newNodeId: NodeId) => void;
  readonly onClose: () => void;
}

export function StageAppendModal({
  open,
  work,
  agents,
  awaitingGateNode,
  prefill = null,
  onAppended,
  onClose,
}: StageAppendModalProps) {
  const { dispatchResult, refresh } = useStudio();
  const selectableAgents = useMemo(() => agents.filter((a) => (a.id as string) !== 'assistant'), [agents]);

  const [name, setName] = useState('');
  const [mode, setMode] = useState<StageExecutionMode>('cowork');
  const [agentRef, setAgentRef] = useState('');
  const [insertBeforeGate, setInsertBeforeGate] = useState(false);
  const [prompt, setPrompt] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Work updates replace these objects constantly, so they only supply the values used on opening.
  const defaults = useRef({ awaitingGateNode, selectableAgents });
  defaults.current = { awaitingGateNode, selectableAgents };
  useEffect(() => {
    if (!open) return;
    const { awaitingGateNode, selectableAgents } = defaults.current;
    setName(prefill?.name ?? '临时复核阶段');
    setMode(prefill?.mode ?? 'cowork');
    setAgentRef(prefill?.agentRef ?? (selectableAgents[0]?.id as string | undefined) ?? '');
    setInsertBeforeGate(Boolean(prefill?.beforeNodeId ?? awaitingGateNode));
    setPrompt(prefill?.prompt ?? '');
    setError(null);
  }, [open, prefill]);
  const firstAgent = selectableAgents[0]?.id as string | undefined;
  useEffect(() => {
    if (open && firstAgent) setAgentRef((cur) => cur || firstAgent);
  }, [open, firstAgent]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        ev.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const targetBeforeId = prefill?.beforeNodeId ?? awaitingGateNode?.id ?? null;

  const handleSubmit = async (ev: React.FormEvent) => {
    ev.preventDefault();
    const cleanName = name.trim();
    if (!cleanName) {
      setError('请填写阶段名称');
      return;
    }
    if (!agentRef) {
      setError('请选择执行智能体');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const newNodeId = asNodeId(`stage-${Date.now().toString(36)}`);
      const res = await dispatchResult({
        type: 'work.stage_append',
        workId: work.id as WorkId,
        nodeId: newNodeId,
        name: cleanName,
        mode,
        agentRef: agentRef as AgentRef,
        ...(prompt.trim() ? { prompt: prompt.trim() } : {}),
        ...(insertBeforeGate && targetBeforeId ? { beforeNodeId: targetBeforeId } : {}),
        seenSeq: work.lastSeq,
      });
      if (!res.ok) {
        setError(res.error.message);
        return;
      }
      await refresh();
      onAppended(newNodeId);
      onClose();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-backdrop" data-testid="stage-append-modal">
      <button type="button" className="modal-scrim-btn" aria-label="关闭追加阶段弹窗" onClick={onClose} />
      <form className="card col work-append-modal" role="dialog" aria-modal="true" onSubmit={handleSubmit}>
        <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
          <strong style={{ fontSize: 15 }}>动态追加阶段</strong>
          <button type="button" onClick={onClose} disabled={busy}>
            关闭
          </button>
        </div>

        {error && <div className="notice-banner error">{error}</div>}

        <label className="col" style={{ gap: 4 }}>
          <span className="muted" style={{ fontSize: 12 }}>
            阶段名称
          </span>
          <input
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="例如：策划重议 / 审查官复核"
            data-testid="stage-append-name-input"
            disabled={busy}
          />
        </label>

        <div className="work-append-row">
          <label className="col" style={{ gap: 4, flex: 1 }}>
            <span className="muted" style={{ fontSize: 12 }}>
              协作模式
            </span>
            <select
              value={mode}
              onChange={(e) => setMode(e.target.value as StageExecutionMode)}
              data-testid="stage-append-mode-select"
              disabled={busy}
            >
              <option value="cowork">cowork（互动对齐后人工定稿）</option>
              <option value="auto">auto（自动执行并流转）</option>
            </select>
          </label>

          <label className="col" style={{ gap: 4, flex: 1 }}>
            <span className="muted" style={{ fontSize: 12 }}>
              执行智能体
            </span>
            <EngineSelect engine={selectableAgents.find((a) => a.id === agentRef)?.config?.engine}>
              <select
                value={agentRef}
                onChange={(e) => setAgentRef(e.target.value)}
                data-testid="stage-append-agent-select"
                disabled={busy}
              >
                {selectableAgents.length === 0 ? (
                  <option value="">暂无可用智能体</option>
                ) : (
                  selectableAgents.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.config?.name || a.id}
                      {a.config?.engine ? ` (${a.config.engine})` : ''}
                    </option>
                  ))
                )}
              </select>
            </EngineSelect>
          </label>
        </div>

        {targetBeforeId && (
          <label className="row" style={{ gap: 8, fontSize: 12.5, cursor: 'pointer' }}>
            <input
              type="checkbox"
              checked={insertBeforeGate}
              onChange={(e) => setInsertBeforeGate(e.target.checked)}
              disabled={busy}
            />
            <span>插入到当前待拍板门禁之前（完成后重新进入门禁验收）</span>
          </label>
        )}

        <label className="col" style={{ gap: 4 }}>
          <span className="muted" style={{ fontSize: 12 }}>
            阶段指令（可选，留空则沿用任务目标）
          </span>
          <textarea
            rows={3}
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            placeholder="补充本阶段的审查重点、上轮 Diff 批注或对齐要求…"
            data-testid="stage-append-prompt-input"
            disabled={busy}
          />
        </label>

        <div className="row" style={{ justifyContent: 'flex-end', gap: 8 }}>
          <button type="button" onClick={onClose} disabled={busy}>
            取消
          </button>
          <button
            type="submit"
            className="btn-amber-solid"
            disabled={busy || selectableAgents.length === 0}
            data-testid="stage-append-submit-btn"
          >
            {busy ? '追加中…' : '确认追加'}
          </button>
        </div>
      </form>
    </div>
  );
}
