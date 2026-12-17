import type { EngineId, Part, TurnRecord } from '@nan-studio/protocol';
import { useMemo, useState } from 'react';
import { IconAlertTriangle } from '../Icons.js';
import { coalesceParts, groupTurnParts } from './groupTurnParts.js';
import { MarkdownView } from './MarkdownView.js';
import { ThinkingBlock } from './ThinkingBlock.js';
import { ToolCard } from './ToolCard.js';
import { ToolGroupCard } from './ToolGroupCard.js';

const TURN_STATUS_LABELS: Record<string, string> = {
  running: '思考与执行中...',
  completed: '已完成',
  failed: '执行失败',
  aborted: '已中止',
  interrupted: '已中断',
};

export interface AssistantTurnProps {
  readonly turn: TurnRecord;
  readonly engine: EngineId;
  readonly parts: readonly Part[];
  readonly aliases?: Readonly<Record<string, string>>;
}

export function AssistantTurn({ turn, engine, parts, aliases }: AssistantTurnProps) {
  const [copied, setCopied] = useState(false);
  const isStreaming = turn.status === 'running';

  const segments = useMemo(() => groupTurnParts(parts), [parts]);

  const replyTextForCopy = useMemo(() => {
    const coalesced = coalesceParts(parts);
    const texts = coalesced
      .filter((p): p is Extract<Part, { readonly kind: 'text' }> => p.kind === 'text')
      .map((p) => p.text)
      .filter((t) => t.trim().length > 0);
    if (texts.length > 0) return texts.join('\n\n');
    return turn.summary ?? '';
  }, [parts, turn.summary]);

  const aliasHint = useMemo(() => {
    if (!aliases || !turn.model) return null;
    const hit = Object.entries(aliases).find(([, target]) => target === turn.model);
    return hit ? hit[0] : null;
  }, [aliases, turn.model]);

  const hasRenderableBody = segments.some(
    (s) =>
      s.kind === 'tool' ||
      s.kind === 'tool_group' ||
      s.part.kind === 'reasoning' ||
      s.part.kind === 'log' ||
      (s.part.kind === 'text' && s.part.text.trim().length > 0),
  );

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

  return (
    <div
      className="ns-conv-bubble ns-conv-assistant"
      data-testid="conv-assistant-turn"
      data-cm-role="assistant"
    >
      <div className="ns-conv-turn-head">
        <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
          <strong>智能体</strong>
          <span className="pill accent mono">{engine}</span>
          <span className="pill mono" title={aliasHint ? `✦ ${aliasHint} → ${turn.model}` : turn.model}>
            {turn.model}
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
        </div>
      </div>

      <div className="ns-conv-turn-body col">
        {segments.map((seg, idx) => {
          const segKey = `${turn.turnId}-seg-${idx}`;
          if (seg.kind === 'tool_group') {
            return <ToolGroupCard key={segKey} tools={seg.tools} isStreaming={isStreaming} />;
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

      {turn.usage && (
        <div className="mono muted ns-conv-usage">
          Token：输入 {turn.usage.inputTokens ?? 0} / 输出 {turn.usage.outputTokens ?? 0}
          {turn.usage.totalTokens !== undefined ? ` / 合计 ${turn.usage.totalTokens}` : ''}
        </div>
      )}
    </div>
  );
}
