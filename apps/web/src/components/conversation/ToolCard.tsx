import type { Part, ToolCategory } from '@nan-studio/protocol';
import { useMemo, useState } from 'react';
import { toolNameLabel } from '../../studio/toolCategoryLabel.js';
import { IconChevronDown, IconChevronRight } from '../Icons.js';
import { extractEditDiff } from './extractEditDiff.js';

export type ToolPart = Extract<Part, { readonly kind: 'tool' }>;

export const TOOL_CATEGORY_LABELS: Record<ToolCategory, string> = {
  look: '查看',
  edit: '编辑',
  shell: '命令',
  todo: '任务',
  other: '工具',
};

const TOOL_STATUS_LABELS: Record<ToolPart['status'], string> = {
  ok: '成功',
  error: '失败',
  unknown: '执行中',
};

function summarizeToolCall(tool: ToolPart): string {
  const rawInput = tool.input?.trim();
  if (rawInput) {
    if (rawInput.startsWith('{')) {
      try {
        const obj = JSON.parse(rawInput) as Record<string, unknown>;
        for (const key of [
          'command',
          'cmd',
          'file_path',
          'filePath',
          'path',
          'target_file',
          'pattern',
          'query',
          'url',
          'description',
        ]) {
          const val = obj[key];
          if (typeof val === 'string' && val.trim()) {
            return val.trim().split(/\r?\n/)[0]!.slice(0, 96);
          }
        }
      } catch {
        // fall through to first line
      }
    }
    const firstLine =
      rawInput
        .split(/\r?\n/)
        .find((l) => l.trim())
        ?.trim() ?? '';
    if (firstLine) return firstLine.slice(0, 96);
  }
  const rawOut = tool.output?.trim();
  if (rawOut) {
    const firstLine =
      rawOut
        .split(/\r?\n/)
        .find((l) => l.trim())
        ?.trim() ?? '';
    if (firstLine) return firstLine.slice(0, 96);
  }
  return '';
}

export interface ToolCardProps {
  readonly tool: ToolPart;
}

export function ToolCard({ tool }: ToolCardProps) {
  const [expanded, setExpanded] = useState(false);

  const summary = useMemo(() => summarizeToolCall(tool), [tool]);
  const editDiff = useMemo(
    () => (expanded && tool.category === 'edit' ? extractEditDiff(tool) : null),
    [expanded, tool],
  );

  const statusPillClass = tool.status === 'ok' ? 'green' : tool.status === 'error' ? 'red' : 'accent';

  return (
    <div
      className={`ns-conv-tool ${expanded ? 'is-open' : ''} status-${tool.status}`}
      data-testid="conv-tool-card"
    >
      <button
        type="button"
        className="ns-conv-tool-row"
        aria-expanded={expanded}
        onClick={() => setExpanded((p) => !p)}
      >
        <span className="ns-conv-chevron">{expanded ? <IconChevronDown /> : <IconChevronRight />}</span>
        <span className={`pill ns-conv-tool-cat cat-${tool.category}`}>
          {TOOL_CATEGORY_LABELS[tool.category] ?? tool.category}
        </span>
        <span className="ns-conv-tool-name">{toolNameLabel(tool.name)}</span>
        {summary && (
          <span className="mono muted ns-conv-tool-summary" title={summary}>
            {summary}
          </span>
        )}
        <span className={`pill ${statusPillClass} ns-conv-tool-status`}>
          {TOOL_STATUS_LABELS[tool.status] ?? tool.status}
        </span>
      </button>

      {expanded && (
        <div className="ns-conv-tool-detail col" data-testid="conv-tool-detail">
          {editDiff ? (
            <div className="ns-conv-diff col" data-testid="conv-edit-diff">
              {(() => {
                const hunkKeys = new Map<string, number>();
                return editDiff.hunks.map((hunk) => {
                  const baseH = hunk.filePath ?? 'hunk';
                  const hn = hunkKeys.get(baseH) ?? 0;
                  hunkKeys.set(baseH, hn + 1);
                  const hKey = `${baseH}#${hn}`;
                  const lineKeys = new Map<string, number>();
                  return (
                    <div key={hKey} className="ns-conv-diff-hunk">
                      <div className="ns-conv-diff-head">
                        <span className="mono">{hunk.filePath ?? '变更 Diff'}</span>
                        <span className="mono ns-conv-diff-stats">
                          <span className="ns-conv-diff-stat-add">+{hunk.additions}</span>{' '}
                          <span className="ns-conv-diff-stat-del">-{hunk.deletions}</span>
                        </span>
                      </div>
                      <pre className="ns-conv-diff-body">
                        {hunk.lines.map((line) => {
                          const baseL = `${line.type}:${line.text.slice(0, 24)}`;
                          const ln = lineKeys.get(baseL) ?? 0;
                          lineKeys.set(baseL, ln + 1);
                          return (
                            <span
                              key={`${hKey}-${baseL}#${ln}`}
                              className={
                                line.type === 'add'
                                  ? 'diff-line-add'
                                  : line.type === 'del'
                                    ? 'diff-line-del'
                                    : 'diff-line-ctx'
                              }
                            >
                              {line.type === 'add' ? '+ ' : line.type === 'del' ? '- ' : '  '}
                              {line.text}
                            </span>
                          );
                        })}
                      </pre>
                    </div>
                  );
                });
              })()}
            </div>
          ) : (
            tool.input !== undefined &&
            tool.input !== '' && (
              <div className="col" style={{ gap: 4 }}>
                <span className="muted ns-conv-io-label">输入参数</span>
                <pre className="ns-conv-tool-pre">{tool.input}</pre>
              </div>
            )
          )}

          {tool.output !== undefined && tool.output !== '' && (
            <div className="col" style={{ gap: 4 }}>
              <span className="muted ns-conv-io-label">执行输出</span>
              <pre className="ns-conv-tool-pre">{tool.output}</pre>
            </div>
          )}

          {!editDiff && !tool.input && !tool.output && (
            <div className="muted" style={{ fontSize: 11.5 }}>
              无输入/输出明细。
            </div>
          )}
        </div>
      )}
    </div>
  );
}
