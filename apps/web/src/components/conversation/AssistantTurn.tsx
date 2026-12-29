import { type EngineId, isTokenUsageReported, type Part, type TurnRecord } from '@nan-studio/protocol';
import { useMemo, useState } from 'react';
import { describeModel } from '../engines/ModelSelect.js';
import { IconAlertTriangle } from '../Icons.js';
import { DecisionCard, type DecisionSubmitMeta } from './DecisionCard.js';
import { extractFallbackDecisionOptions } from './decisionReply.js';
import { coalesceParts, groupTurnParts } from './groupTurnParts.js';
import { MarkdownView } from './MarkdownView.js';
import {
  formatOrchestratorPlanForCopy,
  type ParsedOrchestratorPlan,
  parseOrchestratorPlanText,
} from './orchestratorPlanFormat.js';
import { ThinkingBlock } from './ThinkingBlock.js';
import { ToolCard } from './ToolCard.js';
import { ToolGroupCard } from './ToolGroupCard.js';

const TURN_STATUS_LABELS: Record<string, string> = {
  running: '思考与执行中...',
  stopping: '停止中...',
  completed: '已完成',
  failed: '执行失败',
  aborted: '已中止',
  interrupted: '已中断',
};

export type OrchestratorTurnOutcome = 'valid' | 'retried' | 'invalid';

export interface AssistantTurnProps {
  readonly turn: TurnRecord;
  readonly engine: EngineId;
  readonly parts: readonly Part[];
  readonly aliases?: Readonly<Record<string, string>>;
  readonly parseOrchestratorOutput?: boolean;
  readonly orchestratorError?: string;
  readonly orchestratorTurnOutcome?: OrchestratorTurnOutcome;
  readonly compact?: boolean;
  readonly isLatestTurn?: boolean;
  readonly nextUserReply?: string;
  readonly onQuickReply?: (text: string, meta?: DecisionSubmitMeta) => void | Promise<void>;
  readonly onExtractTurnMaterial?: (turn: TurnRecord) => Promise<boolean> | boolean;
}

function OrchestratorPlanView({
  plan,
  isStreaming,
  error,
  outcome = 'valid',
  compact = false,
  isActiveDecision = false,
  nextUserReply,
  onQuickReply,
}: {
  readonly plan: ParsedOrchestratorPlan;
  readonly isStreaming: boolean;
  readonly error?: string;
  readonly outcome?: OrchestratorTurnOutcome;
  readonly compact?: boolean;
  readonly isActiveDecision?: boolean;
  readonly nextUserReply?: string;
  readonly onQuickReply?: (text: string, meta?: DecisionSubmitMeta) => void | Promise<void>;
  readonly onExtractTurnMaterial?: (turn: TurnRecord) => Promise<boolean> | boolean;
}) {
  const showSummaryBanner = Boolean(
    plan.summary && (plan.actions.length > 0 || plan.replies.length === 0 || plan.streaming),
  );

  const keyedReplies = useMemo(() => {
    const seen = new Map<string, number>();
    return plan.replies.map((md) => {
      const base = md.slice(0, 32);
      const count = (seen.get(base) ?? 0) + 1;
      seen.set(base, count);
      return { key: `reply-${base}-${count}`, md };
    });
  }, [plan.replies]);

  const keyedActions = useMemo(() => {
    const seen = new Map<string, number>();
    return plan.actions.map((act) => {
      const base = `${act.kind}:${act.title}`;
      const count = (seen.get(base) ?? 0) + 1;
      seen.set(base, count);
      return { key: `${base}-${count}`, act };
    });
  }, [plan.actions]);

  if (outcome === 'invalid' || outcome === 'retried') {
    const badgeText = outcome === 'retried' ? '校验未通过（已触发自动纠错）' : '提案无效（未创建节点）';
    const badgeClass = outcome === 'retried' ? 'pill yellow' : 'pill red';
    return (
      <div className="ns-orch-plan" data-testid="orchestrator-plan-invalid" data-outcome={outcome}>
        {plan.leadingProse && <MarkdownView text={plan.leadingProse} isStreaming={isStreaming} />}
        <div className="ns-orch-summary is-invalid">
          <span className={badgeClass}>{badgeText}</span>
          {plan.summary && <span className="ns-orch-summary-text muted">{plan.summary}</span>}
        </div>
        {outcome === 'invalid' && error && <div className="assistant-plan-error">未创建原因：{error}</div>}
        <details className="ns-orch-raw-fold">
          <summary className="ns-orch-branch-fold-summary">查看原始输出</summary>
          <pre className="ns-conv-context-pre">{plan.rawJson}</pre>
        </details>
        {plan.trailingProse && <MarkdownView text={plan.trailingProse} isStreaming={isStreaming} />}
      </div>
    );
  }

  return (
    <div className="ns-orch-plan" data-testid="orchestrator-plan-view">
      {plan.leadingProse && <MarkdownView text={plan.leadingProse} isStreaming={isStreaming} />}

      {showSummaryBanner && plan.summary && (
        <div className="ns-orch-summary" data-testid="orchestrator-plan-summary">
          <span className="pill accent">规划结论</span>
          <span className="ns-orch-summary-text">{plan.summary}</span>
        </div>
      )}

      {keyedReplies.map(({ key, md }) => (
        <MarkdownView key={key} text={md} isStreaming={isStreaming} />
      ))}

      {keyedActions.length > 0 && (
        <div className="ns-orch-actions" data-testid="orchestrator-plan-actions">
          {keyedActions.map(({ key, act }) => (
            <div key={key} className="ns-orch-action-card">
              <div className="ns-orch-action-head">
                <span className="ns-orch-action-badge">
                  <span aria-hidden="true">{act.icon}</span>
                  <span>{act.label}</span>
                </span>
                <strong className="ns-orch-action-title">{act.title}</strong>
                {act.meta && act.meta.length > 0 && (
                  <span className="row" style={{ gap: 4, flexWrap: 'wrap', marginLeft: 'auto' }}>
                    {act.meta.map((m) => (
                      <span key={m} className="pill mono">
                        {m}
                      </span>
                    ))}
                  </span>
                )}
              </div>
              {act.detail &&
                (act.kind === 'propose_branch' ? (
                  <details className="ns-orch-branch-fold" data-testid="orch-branch-prompt-fold">
                    <summary className="ns-orch-branch-fold-summary">分支提示词</summary>
                    <div className="ns-orch-action-detail muted">{act.detail}</div>
                  </details>
                ) : (
                  <div className="ns-orch-action-detail muted">{act.detail}</div>
                ))}
            </div>
          ))}
        </div>
      )}

      {plan.streaming && plan.replies.length === 0 && !plan.summary && (
        <div className="muted" style={{ fontSize: 12 }}>
          正在整理规划方案...
        </div>
      )}

      {plan.trailingProse && <MarkdownView text={plan.trailingProse} isStreaming={isStreaming} />}

      {(() => {
        const seenDec = new Map<string, number>();
        return plan.decisions.map((dec) => {
          const base = dec.prompt.slice(0, 24);
          const count = (seenDec.get(base) ?? 0) + 1;
          seenDec.set(base, count);
          return (
            <DecisionCard
              key={`dec-${base}-${count}`}
              request={dec}
              isActive={isActiveDecision}
              {...(nextUserReply !== undefined ? { nextUserReply } : {})}
              {...(onQuickReply ? { onSubmit: onQuickReply } : {})}
            />
          );
        });
      })()}

      {!plan.streaming &&
        plan.decisions.length === 0 &&
        plan.actions.length === 0 &&
        plan.replies.length > 0 &&
        (() => {
          const fallbackOpts = extractFallbackDecisionOptions(plan.replies.join('\n\n'));
          if (fallbackOpts.length < 2) return null;
          return (
            <DecisionCard
              request={{ prompt: '请选择推进方案', options: fallbackOpts }}
              isActive={isActiveDecision}
              {...(nextUserReply !== undefined ? { nextUserReply } : {})}
              {...(onQuickReply ? { onSubmit: onQuickReply } : {})}
            />
          );
        })()}

      {!plan.streaming && !compact && (
        <details className="ns-conv-context-fold ns-orch-raw-fold" data-testid="orchestrator-raw-json-fold">
          <summary>查看原始规划 JSON</summary>
          <pre className="ns-conv-context-pre">{plan.rawJson}</pre>
        </details>
      )}
    </div>
  );
}

export function AssistantTurn({
  turn,
  engine,
  parts,
  aliases,
  parseOrchestratorOutput = false,
  orchestratorError,
  orchestratorTurnOutcome,
  compact = false,
  isLatestTurn = true,
  nextUserReply,
  onQuickReply,
  onExtractTurnMaterial,
}: AssistantTurnProps) {
  const [copied, setCopied] = useState(false);
  const [extractStatus, setExtractStatus] = useState<'idle' | 'extracting' | 'extracted'>('idle');
  const [detailOpen, setDetailOpen] = useState(false);
  const isStreaming = turn.status === 'running';
  const effectiveOutcome: OrchestratorTurnOutcome =
    orchestratorTurnOutcome ??
    (turn.status === 'failed' || turn.status === 'aborted' || turn.status === 'interrupted'
      ? 'invalid'
      : 'valid');
  const isActiveDecision =
    isLatestTurn &&
    !isStreaming &&
    turn.status !== 'failed' &&
    turn.status !== 'aborted' &&
    effectiveOutcome === 'valid';

  const segments = useMemo(() => groupTurnParts(parts), [parts]);

  const replyTextForCopy = useMemo(() => {
    const coalesced = coalesceParts(parts);
    const texts = coalesced
      .filter((p): p is Extract<Part, { readonly kind: 'text' }> => p.kind === 'text')
      .map((p) => {
        if (parseOrchestratorOutput) {
          const parsedPlan = parseOrchestratorPlanText(p.text, { isStreaming });
          if (parsedPlan) return formatOrchestratorPlanForCopy(parsedPlan);
        }
        return p.text;
      })
      .filter((t) => t.trim().length > 0);
    if (texts.length > 0) return texts.join('\n\n');
    return turn.summary ?? '';
  }, [parts, turn.summary, parseOrchestratorOutput, isStreaming]);

  const aliasHint = useMemo(() => {
    if (!aliases || !turn.model) return null;
    const hit = Object.entries(aliases).find(([, target]) => target === turn.model);
    return hit ? hit[0] : null;
  }, [aliases, turn.model]);

  const hasTextOutput = segments.some(
    (s) => s.kind === 'part' && s.part.kind === 'text' && s.part.text.trim().length > 0,
  );

  const hasRenderableBody = segments.some(
    (s) =>
      s.kind === 'tool' ||
      s.kind === 'tool_group' ||
      s.part.kind === 'reasoning' ||
      s.part.kind === 'log' ||
      (s.part.kind === 'text' && s.part.text.trim().length > 0),
  );

  const rawPlanJsonForDetail = useMemo(() => {
    if (!parseOrchestratorOutput || isStreaming) return null;
    for (const seg of segments) {
      if (seg.kind === 'part' && seg.part.kind === 'text' && seg.part.text.trim()) {
        const parsedPlan = parseOrchestratorPlanText(seg.part.text, { isStreaming: false });
        if (parsedPlan) return parsedPlan.rawJson;
      }
    }
    return null;
  }, [segments, parseOrchestratorOutput, isStreaming]);

  const handleCopyReply = () => {
    if (!replyTextForCopy) return;
    const markCopied = () => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    };
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(replyTextForCopy).then(markCopied, () => {});
    }
  };

  const handleExtractTurn = async () => {
    if (!onExtractTurnMaterial || extractStatus === 'extracting' || isStreaming) return;
    setExtractStatus('extracting');
    try {
      const ok = await onExtractTurnMaterial(turn);
      setExtractStatus(ok ? 'extracted' : 'idle');
    } catch {
      setExtractStatus('idle');
    }
  };

  return (
    <div
      className={`ns-conv-bubble ns-conv-assistant${compact ? ' is-compact' : ''}`}
      data-testid="conv-assistant-turn"
      data-cm-role="assistant"
    >
      {!compact ? (
        <div className="ns-conv-turn-head">
          <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
            <strong>智能体</strong>
            <span className="pill accent mono">{engine}</span>
            <span className="pill mono" title={aliasHint ? `✦ ${aliasHint} → ${turn.model}` : turn.model}>
              {turn.resolvedModelConfig ? `已记录 · ${describeModel(turn.resolvedModelConfig)}` : turn.model}
            </span>
          </div>

          <div className="row" style={{ gap: 6 }}>
            <span
              className={`pill ${
                turn.status === 'completed'
                  ? 'green'
                  : turn.status === 'failed'
                    ? 'red'
                    : turn.status === 'aborted'
                      ? 'yellow'
                      : 'accent'
              }`}
            >
              {TURN_STATUS_LABELS[turn.status] ?? turn.status}
            </span>
            <button
              type="button"
              className="ns-conv-copy-btn"
              data-testid={`conv-copy-turn-${turn.turnId}`}
              disabled={!replyTextForCopy}
              onClick={handleCopyReply}
            >
              {copied ? '已复制' : '复制回复'}
            </button>
            {onExtractTurnMaterial && !isStreaming && (
              <button
                type="button"
                className="ns-conv-copy-btn"
                data-testid={`extract-turn-material-${turn.turnId}`}
                disabled={extractStatus === 'extracting' || extractStatus === 'extracted'}
                onClick={() => void handleExtractTurn()}
              >
                {extractStatus === 'extracted'
                  ? '已摘取'
                  : extractStatus === 'extracting'
                    ? '摘取中…'
                    : '摘取为素材'}
              </button>
            )}
          </div>
        </div>
      ) : null}

      {compact &&
        (turn.status === 'aborted' ||
          turn.status === 'stopping' ||
          turn.status === 'failed' ||
          turn.status === 'interrupted') && (
          <div className="ns-conv-compact-status-row" data-testid={`conv-turn-status-${turn.turnId}`}>
            <span
              className={`pill ${
                turn.status === 'failed'
                  ? 'red'
                  : turn.status === 'aborted' || turn.status === 'stopping'
                    ? 'yellow'
                    : 'accent'
              }`}
            >
              {TURN_STATUS_LABELS[turn.status] ?? turn.status}
            </span>
          </div>
        )}

      {compact && detailOpen && !isStreaming && (
        <div className="ns-conv-compact-detail" data-testid={`conv-compact-detail-${turn.turnId}`}>
          <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
            <span className="pill accent mono">{engine}</span>
            <span className="pill mono">
              {turn.resolvedModelConfig ? `已记录 · ${describeModel(turn.resolvedModelConfig)}` : turn.model}
            </span>
            <span className="pill">{TURN_STATUS_LABELS[turn.status] ?? turn.status}</span>
            {turn.usage && (
              <span className="mono muted" style={{ fontSize: 11 }}>
                {isTokenUsageReported(turn.usage)
                  ? `Token：${turn.usage.inputTokens ?? 0} / ${turn.usage.outputTokens ?? 0}${
                      turn.usage.totalTokens !== undefined ? ` (${turn.usage.totalTokens})` : ''
                    }`
                  : 'Token：未上报'}
              </span>
            )}
          </div>
          {rawPlanJsonForDetail && <pre className="ns-conv-context-pre">{rawPlanJsonForDetail}</pre>}
        </div>
      )}

      {compact && isStreaming && (
        <div className="ns-conv-compact-streaming-hint" data-testid="conv-compact-streaming-hint">
          <span className="ns-conv-compact-dot" aria-hidden="true" />
          <span>思考与规划中…</span>
        </div>
      )}

      <div className="ns-conv-turn-body col">
        {segments.map((seg, idx) => {
          const segKey = `${turn.turnId}-seg-${idx}`;
          if (seg.kind === 'tool_group') {
            return (
              <ToolGroupCard key={segKey} tools={seg.tools} isStreaming={isStreaming} compact={compact} />
            );
          }
          if (seg.kind === 'tool') {
            return <ToolCard key={`${segKey}-${seg.tool.id}`} tool={seg.tool} />;
          }
          const p = seg.part;
          if (p.kind === 'reasoning') {
            return <ThinkingBlock key={segKey} text={p.text} isStreaming={isStreaming} />;
          }
          if (p.kind === 'text') {
            if (!p.text.trim()) return null;
            if (parseOrchestratorOutput) {
              const parsedPlan = parseOrchestratorPlanText(p.text, { isStreaming });
              if (parsedPlan) {
                return (
                  <OrchestratorPlanView
                    key={segKey}
                    plan={parsedPlan}
                    isStreaming={isStreaming}
                    {...(orchestratorError ? { error: orchestratorError } : {})}
                    outcome={effectiveOutcome}
                    compact={compact}
                    isActiveDecision={isActiveDecision}
                    {...(nextUserReply !== undefined ? { nextUserReply } : {})}
                    {...(onQuickReply ? { onQuickReply } : {})}
                  />
                );
              }
              if (!isStreaming) {
                const fallbackOpts = extractFallbackDecisionOptions(p.text);
                if (fallbackOpts.length >= 2) {
                  return (
                    <div key={segKey} className="col" style={{ gap: 8 }}>
                      <MarkdownView text={p.text} isStreaming={false} />
                      <DecisionCard
                        request={{ prompt: '请选择推进方案', options: fallbackOpts }}
                        isActive={isActiveDecision}
                        {...(nextUserReply !== undefined ? { nextUserReply } : {})}
                        {...(onQuickReply ? { onSubmit: onQuickReply } : {})}
                      />
                    </div>
                  );
                }
              }
            }
            return <MarkdownView key={segKey} text={p.text} isStreaming={isStreaming} />;
          }
          if (p.kind === 'log') {
            return (
              <details key={segKey} className="ns-conv-log">
                <summary className="muted">stderr 日志</summary>
                <pre className="ns-conv-tool-pre">{p.text}</pre>
              </details>
            );
          }
          return null;
        })}

        {!hasRenderableBody &&
          (turn.summary ? (
            <MarkdownView text={turn.summary} isStreaming={isStreaming} />
          ) : turn.status === 'running' ? (
            <div className="muted">正在等待引擎输出...</div>
          ) : turn.status === 'stopping' ? (
            <div className="muted">正在停止当前轮次...</div>
          ) : turn.status === 'aborted' ? (
            <div className="muted" data-testid={`conv-aborted-empty-${turn.turnId}`}>
              本轮已中止（未产生输出）
            </div>
          ) : null)}
      </div>

      {turn.status === 'failed' && turn.error && (
        <div className="notice-banner error" data-testid="chat-turn-error" style={{ marginTop: 8 }}>
          <div className="col" style={{ gap: 4 }}>
            <div className="row">
              <IconAlertTriangle />
              <strong>失败原因（{turn.error.code}）</strong>
            </div>
            <div>{turn.error.message}</div>
          </div>
        </div>
      )}

      {turn.status === 'completed' && !hasTextOutput && !turn.summary && (
        <div className="notice-banner warning" data-testid="chat-turn-empty-reply" style={{ marginTop: 8 }}>
          <div className="col" style={{ gap: 4 }}>
            <div className="row">
              <IconAlertTriangle />
              <strong>本轮未产生文本回复</strong>
            </div>
            <div>
              引擎已结束运行但未返回正文（常见于工具调用失败或无头模式权限被拦截）。可展开上方工具结果或
              stderr 日志查看详情，或重新发送指令。
            </div>
          </div>
        </div>
      )}

      {compact && !isStreaming && (
        <div className="ns-conv-compact-actions" data-testid={`conv-compact-actions-${turn.turnId}`}>
          <button
            type="button"
            className="ns-conv-compact-action-btn"
            data-testid={`conv-copy-turn-${turn.turnId}`}
            disabled={!replyTextForCopy}
            onClick={handleCopyReply}
          >
            {copied ? '已复制' : '复制'}
          </button>
          {onExtractTurnMaterial && (
            <button
              type="button"
              className="ns-conv-compact-action-btn"
              data-testid={`extract-turn-material-${turn.turnId}`}
              disabled={extractStatus === 'extracting' || extractStatus === 'extracted'}
              onClick={() => void handleExtractTurn()}
            >
              {extractStatus === 'extracted' ? '已摘取' : extractStatus === 'extracting' ? '摘取中…' : '摘取'}
            </button>
          )}
          <button
            type="button"
            className="ns-conv-compact-action-btn"
            aria-expanded={detailOpen}
            onClick={() => setDetailOpen((v) => !v)}
          >
            {detailOpen ? '收起详情' : '详情'}
          </button>
        </div>
      )}

      {!compact && turn.usage && (
        <div className="mono muted ns-conv-usage">
          {isTokenUsageReported(turn.usage) ? (
            <>
              Token：输入 {turn.usage.inputTokens ?? 0} / 输出 {turn.usage.outputTokens ?? 0}
              {turn.usage.totalTokens !== undefined ? ` / 合计 ${turn.usage.totalTokens}` : ''}
            </>
          ) : (
            'Token：未上报'
          )}
        </div>
      )}
    </div>
  );
}
