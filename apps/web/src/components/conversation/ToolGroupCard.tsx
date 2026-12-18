import type { ToolCategory } from '@nan-studio/protocol';
import { useMemo, useState } from 'react';
import { IconChevronDown, IconChevronRight } from '../Icons.js';
import { TOOL_CATEGORY_LABELS, ToolCard, type ToolPart } from './ToolCard.js';

export interface ToolGroupCardProps {
  readonly tools: readonly ToolPart[];
  readonly isStreaming: boolean;
  readonly compact?: boolean;
}

export function ToolGroupCard({ tools, isStreaming, compact = false }: ToolGroupCardProps) {
  const [expanded, setExpanded] = useState(false);

  const stats = useMemo(() => {
    let okCount = 0;
    let errCount = 0;
    let runningCount = 0;
    const cats = new Set<ToolCategory>();
    for (const t of tools) {
      cats.add(t.category);
      if (t.status === 'ok') okCount += 1;
      else if (t.status === 'error') errCount += 1;
      else runningCount += 1;
    }
    return { okCount, errCount, runningCount, cats: [...cats] };
  }, [tools]);

  const pinnedTail = !compact && !expanded && (isStreaming || stats.runningCount > 0) ? tools.slice(-2) : [];

  return (
    <div
      className={`ns-conv-tool-group ${expanded ? 'is-open' : ''}${compact ? ' is-compact' : ''}`}
      data-testid="conv-tool-group"
    >
      <button
        type="button"
        className="ns-conv-tool-group-head"
        aria-expanded={expanded}
        onClick={() => setExpanded((p) => !p)}
      >
        <span className="ns-conv-chevron">{expanded ? <IconChevronDown /> : <IconChevronRight />}</span>
        <span className="ns-conv-tool-group-title">{tools.length} 次工具调用</span>
        <span className="muted mono ns-conv-tool-group-stats">
          {stats.okCount} 成功
          {stats.errCount > 0 ? ` / ${stats.errCount} 失败` : ''}
          {stats.runningCount > 0 ? ` / ${stats.runningCount} 进行中` : ''}
        </span>
        {!compact && (
          <div className="ns-conv-tool-group-cats">
            {stats.cats.map((c) => (
              <span key={c} className={`pill ns-conv-tool-cat cat-${c}`}>
                {TOOL_CATEGORY_LABELS[c] ?? c}
              </span>
            ))}
          </div>
        )}
      </button>

      {expanded ? (
        <div className="ns-conv-tool-group-body col">
          {(() => {
            const seen = new Map<string, number>();
            return tools.map((t) => {
              const occ = seen.get(t.id) ?? 0;
              seen.set(t.id, occ + 1);
              return <ToolCard key={`${t.id}#${occ}`} tool={t} />;
            });
          })()}
        </div>
      ) : (
        pinnedTail.length > 0 && (
          <div className="ns-conv-tool-group-pinned col">
            {(() => {
              const seen = new Map<string, number>();
              return pinnedTail.map((t) => {
                const occ = seen.get(t.id) ?? 0;
                seen.set(t.id, occ + 1);
                return <ToolCard key={`pinned-${t.id}#${occ}`} tool={t} />;
              });
            })()}
          </div>
        )
      )}
    </div>
  );
}
