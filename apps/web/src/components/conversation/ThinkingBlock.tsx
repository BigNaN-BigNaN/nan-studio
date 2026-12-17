import { useEffect, useRef, useState } from 'react';
import { IconChevronDown, IconChevronRight } from '../Icons.js';

export interface ThinkingBlockProps {
  readonly text: string;
  readonly isStreaming: boolean;
}

export function ThinkingBlock({ text, isStreaming }: ThinkingBlockProps) {
  const trimmed = text.trim();
  const [expanded, setExpanded] = useState(isStreaming);
  const prevStreamingRef = useRef(isStreaming);
  const bodyRef = useRef<HTMLPreElement | null>(null);

  useEffect(() => {
    if (prevStreamingRef.current !== isStreaming) {
      prevStreamingRef.current = isStreaming;
      setExpanded(isStreaming);
    }
  }, [isStreaming]);

  const textLen = text.length;
  useEffect(() => {
    if (textLen > 0 && isStreaming && expanded && bodyRef.current) {
      bodyRef.current.scrollTop = bodyRef.current.scrollHeight;
    }
  }, [isStreaming, expanded, textLen]);

  if (!trimmed) {
    return (
      <div className="ns-conv-thinking ns-conv-thinking-empty" data-testid="conv-thinking-empty">
        <span className="muted">已思考</span>
      </div>
    );
  }

  return (
    <div className={`ns-conv-thinking ${expanded ? 'is-open' : ''}`} data-testid="conv-thinking-block">
      <button
        type="button"
        className="ns-conv-thinking-head"
        aria-expanded={expanded}
        onClick={() => setExpanded((p) => !p)}
      >
        <span className="ns-conv-chevron">{expanded ? <IconChevronDown /> : <IconChevronRight />}</span>
        <span className="ns-conv-thinking-title">思考过程{isStreaming ? '（流式）' : ''}</span>
        <span className="muted mono ns-conv-thinking-meta">{trimmed.length} 字</span>
      </button>
      {expanded && (
        <pre ref={bodyRef} className="ns-conv-thinking-body">
          {text}
        </pre>
      )}
    </div>
  );
}
