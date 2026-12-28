import { createContext, Fragment, type ReactNode, useContext, useMemo, useState } from 'react';

export type MarkdownBlock =
  | { readonly kind: 'heading'; readonly level: 1 | 2 | 3 | 4; readonly text: string }
  | { readonly kind: 'paragraph'; readonly text: string }
  | { readonly kind: 'code'; readonly lang: string; readonly code: string; readonly unclosed: boolean }
  | { readonly kind: 'blockquote'; readonly lines: readonly string[] }
  | {
      readonly kind: 'list';
      readonly ordered: boolean;
      readonly items: readonly string[];
      readonly checklist?: ReadonlyMap<number, MarkdownChecklistItem>;
    }
  | {
      readonly kind: 'table';
      readonly headers: readonly string[];
      readonly alignments: readonly ('left' | 'center' | 'right')[];
      readonly rows: readonly (readonly string[])[];
    }
  | { readonly kind: 'hr' };

function splitTableRow(line: string): string[] {
  let trimmed = line.trim();
  if (trimmed.startsWith('|')) trimmed = trimmed.slice(1);
  if (trimmed.endsWith('|')) trimmed = trimmed.slice(0, -1);
  return trimmed.split('|').map((cell) => cell.trim());
}

function parseTableAlignments(line: string): ('left' | 'center' | 'right')[] | null {
  const trimmed = line.trim();
  if (!trimmed.includes('-')) return null;
  if (
    !/^\|?(\s*:?-{2,}:?\s*\|)+\s*:?-{2,}:?\s*\|?$/.test(trimmed) &&
    !/^\|?\s*:?-{2,}:?\s*\|?$/.test(trimmed)
  ) {
    return null;
  }
  const cells = splitTableRow(trimmed);
  if (cells.length === 0) return null;
  const out: ('left' | 'center' | 'right')[] = [];
  for (const c of cells) {
    if (!/^:?-{2,}:?$/.test(c)) return null;
    if (c.startsWith(':') && c.endsWith(':')) out.push('center');
    else if (c.endsWith(':')) out.push('right');
    else out.push('left');
  }
  return out;
}

const FENCE_OPEN_RE = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const HEADING_RE = /^(#{1,4})\s+(.+?)\s*#*$/;
const HR_RE = /^ {0,3}(?:[-*_]\s*){3,}$/;
const UL_RE = /^ {0,3}[-*+]\s+(.*)$/;
const TASK_RE = /^( {0,3}[-*+][ \t]+\[)([ xX])\](?:[ \t]+|$)/;

export interface MarkdownChecklistItem {
  readonly markerOffset: number;
  readonly checked: boolean;
}

export function parseMarkdownChecklist(text: string): readonly MarkdownChecklistItem[] {
  return parseMarkdownBlocks(text).flatMap((block) =>
    block.kind === 'list' && block.checklist ? [...block.checklist.values()] : [],
  );
}

export function setMarkdownChecklistItem(
  source: string,
  item: MarkdownChecklistItem,
  checked: boolean,
): string {
  if (!parseMarkdownChecklist(source).some((candidate) => candidate.markerOffset === item.markerOffset)) {
    throw new Error('清单内容已变更，请重新选择。');
  }
  if ((source[item.markerOffset] !== ' ') === checked) return source;
  return source.slice(0, item.markerOffset) + (checked ? 'x' : ' ') + source.slice(item.markerOffset + 1);
}

const OL_RE = /^ {0,3}\d+\.\s+(.*)$/;

/**
 * Pure block parser for the safe M1 Markdown subset.
 * Does not parse or execute raw HTML; keeps unclosed streaming fences intact.
 */
export function parseMarkdownBlocks(text: string): readonly MarkdownBlock[] {
  const offsets: number[] = [];
  let offset = 0;
  const lines = text.split('\n').map((raw) => {
    offsets.push(offset);
    offset += raw.length + 1;
    return raw.endsWith('\r') ? raw.slice(0, -1) : raw;
  });
  const blocks: MarkdownBlock[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i]!;
    if (line.trim() === '') {
      i += 1;
      continue;
    }

    // 1. Fenced code block (supports unclosed streaming fences)
    const fenceOpen = FENCE_OPEN_RE.exec(line);
    if (fenceOpen?.[1]) {
      const markerChar = fenceOpen[1][0]!;
      const markerLen = fenceOpen[1].length;
      const lang = (fenceOpen[2] ?? '').trim().split(/\s+/)[0] ?? '';
      const codeLines: string[] = [];
      let closed = false;
      i += 1;
      while (i < lines.length) {
        const cur = lines[i]!;
        const trimmed = cur.trim();
        if (
          trimmed.startsWith(markerChar.repeat(markerLen)) &&
          new RegExp(`^${markerChar}{${markerLen},}\\s*$`).test(trimmed)
        ) {
          closed = true;
          i += 1;
          break;
        }
        codeLines.push(cur);
        i += 1;
      }
      blocks.push({
        kind: 'code',
        lang,
        code: codeLines.join('\n'),
        unclosed: !closed,
      });
      continue;
    }

    if (/^(?: {4}| {0,3}\t)/.test(line)) {
      const codeLines: string[] = [];
      while (i < lines.length && /^(?: {4}| {0,3}\t)/.test(lines[i]!)) {
        codeLines.push(lines[i]!.replace(/^(?: {4}| {0,3}\t)/, ''));
        i += 1;
      }
      blocks.push({ kind: 'code', lang: '', code: codeLines.join('\n'), unclosed: false });
      continue;
    }

    // 2. Horizontal rule
    if (HR_RE.test(line)) {
      blocks.push({ kind: 'hr' });
      i += 1;
      continue;
    }

    // 3. Heading (# - ####)
    const heading = HEADING_RE.exec(line);
    if (heading?.[1] && heading[2] !== undefined) {
      blocks.push({
        kind: 'heading',
        level: heading[1].length as 1 | 2 | 3 | 4,
        text: heading[2],
      });
      i += 1;
      continue;
    }

    // 4. Pipe table
    if (!UL_RE.test(line) && line.includes('|') && i + 1 < lines.length) {
      const aligns = parseTableAlignments(lines[i + 1]!);
      const headers = splitTableRow(line);
      if (aligns && headers.length > 0 && aligns.length === headers.length) {
        const rows: string[][] = [];
        i += 2;
        while (i < lines.length) {
          const rowLine = lines[i]!;
          if (!rowLine.trim() || !rowLine.includes('|')) break;
          const cells = splitTableRow(rowLine);
          while (cells.length < headers.length) cells.push('');
          rows.push(cells.slice(0, headers.length));
          i += 1;
        }
        blocks.push({ kind: 'table', headers, alignments: aligns, rows });
        continue;
      }
    }

    // 5. Blockquote
    if (/^ {0,3}>/.test(line)) {
      const qLines: string[] = [];
      while (i < lines.length) {
        const cur = lines[i]!;
        if (!/^ {0,3}>/.test(cur)) break;
        qLines.push(cur.replace(/^ {0,3}>\s?/, ''));
        i += 1;
      }
      blocks.push({ kind: 'blockquote', lines: qLines });
      continue;
    }

    // 6. Unordered or Ordered List
    const ulMatch = UL_RE.exec(line);
    const olMatch = !ulMatch ? OL_RE.exec(line) : null;
    if (ulMatch || olMatch) {
      const ordered = Boolean(olMatch);
      const items: string[] = [];
      const checklist = new Map<number, MarkdownChecklistItem>();
      while (i < lines.length) {
        const cur = lines[i]!;
        const m = ordered ? OL_RE.exec(cur) : UL_RE.exec(cur);
        if (m) {
          const task = ordered ? null : TASK_RE.exec(cur);
          if (task) {
            checklist.set(items.length, {
              markerOffset: offsets[i]! + task[1]!.length,
              checked: task[2] !== ' ',
            });
          }
          items.push(task ? cur.slice(task[0].length) : (m[1] ?? ''));
          i += 1;
          continue;
        }
        // Continuation indented line
        if (FENCE_OPEN_RE.test(cur)) break;
        if (/^\s{2,}\S/.test(cur) && items.length > 0) {
          items[items.length - 1] = `${items[items.length - 1]}\n${cur.trim()}`;
          i += 1;
          continue;
        }
        break;
      }
      blocks.push({ kind: 'list', ordered, items, ...(checklist.size ? { checklist } : {}) });
      continue;
    }

    // 7. Paragraph (stop before block starters)
    const pLines: string[] = [line];
    i += 1;
    while (i < lines.length) {
      const cur = lines[i]!;
      if (
        cur.trim() === '' ||
        FENCE_OPEN_RE.test(cur) ||
        HEADING_RE.test(cur) ||
        HR_RE.test(cur) ||
        /^ {0,3}>/.test(cur) ||
        UL_RE.test(cur) ||
        OL_RE.test(cur)
      ) {
        break;
      }
      if (cur.includes('|') && i + 1 < lines.length && parseTableAlignments(lines[i + 1]!)) {
        break;
      }
      pLines.push(cur);
      i += 1;
    }
    blocks.push({ kind: 'paragraph', text: pLines.join('\n') });
  }

  return blocks;
}

const INLINE_TOKEN_RE = /(`[^`\n]+`|\[[^\]\n]+\]\([^)\s\n]+\)|\*\*[^*\n]+?\*\*|~~[^~\n]+?~~|\*[^*\n]+?\*)/g;

export function renderInline(text: string, keyPrefix: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  let lastIndex = 0;
  let tokenIdx = 0;
  const re = new RegExp(INLINE_TOKEN_RE.source, 'g');

  let match = re.exec(text);
  while (match !== null) {
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index));
    }
    const token = match[0];
    const key = `${keyPrefix}-${tokenIdx++}`;

    if (token.startsWith('`') && token.endsWith('`') && token.length >= 2) {
      nodes.push(
        <code key={key} className="ns-md-code">
          {token.slice(1, -1)}
        </code>,
      );
    } else if (token.startsWith('[')) {
      const closeBracket = token.indexOf('](');
      const label = token.slice(1, closeBracket);
      const rawUrl = token.slice(closeBracket + 2, -1);
      if (/^https?:\/\//i.test(rawUrl)) {
        nodes.push(
          <a key={key} href={rawUrl} target="_blank" rel="noopener noreferrer" className="ns-md-link">
            {label}
          </a>,
        );
      } else if (/^file:\/\//i.test(rawUrl)) {
        nodes.push(
          <code key={key} className="ns-md-code" title="本地文件链接（已降级只读展示）">
            {label && label !== rawUrl ? `${label} (${rawUrl})` : rawUrl}
          </code>,
        );
      } else {
        nodes.push(<Fragment key={key}>{token}</Fragment>);
      }
    } else if (token.startsWith('**') && token.endsWith('**')) {
      nodes.push(<strong key={key}>{renderInline(token.slice(2, -2), key)}</strong>);
    } else if (token.startsWith('~~') && token.endsWith('~~')) {
      nodes.push(<del key={key}>{renderInline(token.slice(2, -2), key)}</del>);
    } else if (token.startsWith('*') && token.endsWith('*')) {
      nodes.push(<em key={key}>{renderInline(token.slice(1, -1), key)}</em>);
    } else {
      nodes.push(token);
    }

    lastIndex = match.index + token.length;
    match = re.exec(text);
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }
  return nodes;
}

function CodeFenceBlock({
  lang,
  code,
  unclosed,
}: {
  readonly lang: string;
  readonly code: string;
  readonly unclosed: boolean;
}) {
  const [copied, setCopied] = useState(false);

  const handleCopy = () => {
    const markDone = () => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    };
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(code).then(markDone, () => {});
    }
  };

  return (
    <div className={`ns-md-codeblock ${unclosed ? 'is-streaming' : ''}`}>
      <div className="ns-md-codeblock-head">
        <span className="mono ns-md-codeblock-lang">
          {lang || '代码'}
          {unclosed ? ' · 输出中' : ''}
        </span>
        <button type="button" className="ns-md-copy-btn" onClick={handleCopy}>
          {copied ? '已复制' : '复制'}
        </button>
      </div>
      <pre className="ns-md-pre" data-cm-code="true">
        <code>{code}</code>
      </pre>
    </div>
  );
}

export interface MarkdownViewProps {
  readonly text: string;
  readonly isStreaming?: boolean;
  readonly className?: string;
  readonly checklist?: MarkdownChecklistInteraction;
}

interface MarkdownChecklistInteraction {
  readonly disabled?: boolean;
  readonly onChange: (item: MarkdownChecklistItem, checked: boolean) => void;
}

function nextUniqueKey(counts: Map<string, number>, raw: string): string {
  const n = counts.get(raw) ?? 0;
  counts.set(raw, n + 1);
  return n === 0 ? raw : `${raw}#${n}`;
}

export const InlineRenderer = createContext<((text: string, key: string, turn?: number) => ReactNode) | null>(
  null,
);
export const TranscriptRound = createContext<number | undefined>(undefined);

function renderBlock(
  block: MarkdownBlock,
  key: string,
  inline: (text: string, key: string) => ReactNode,
  checklist?: MarkdownChecklistInteraction,
): ReactNode {
  switch (block.kind) {
    case 'heading': {
      const content = inline(block.text, key);
      if (block.level === 1)
        return (
          <h1 key={key} className="ns-md-h1">
            {content}
          </h1>
        );
      if (block.level === 2)
        return (
          <h2 key={key} className="ns-md-h2">
            {content}
          </h2>
        );
      if (block.level === 3)
        return (
          <h3 key={key} className="ns-md-h3">
            {content}
          </h3>
        );
      return (
        <h4 key={key} className="ns-md-h4">
          {content}
        </h4>
      );
    }
    case 'paragraph':
      return (
        <p key={key} className="ns-md-p">
          {inline(block.text, key)}
        </p>
      );
    case 'code':
      return <CodeFenceBlock key={key} lang={block.lang} code={block.code} unclosed={block.unclosed} />;
    case 'hr':
      return <hr key={key} className="ns-md-hr" />;
    case 'blockquote':
      return (
        <blockquote key={key} className="ns-md-quote">
          <MarkdownView text={block.lines.join('\n')} />
        </blockquote>
      );
    case 'list': {
      const Tag = block.ordered ? 'ol' : 'ul';
      const itemKeys = new Map<string, number>();
      return (
        <Tag key={key} className="ns-md-list">
          {block.items.map((item, index) => {
            const task = block.checklist?.get(index);
            if (task) {
              const itemKey = `${key}-task-${task.markerOffset}`;
              return (
                <li key={itemKey} className={`ns-md-task ${task.checked ? 'is-done' : ''}`}>
                  <label
                    className="ns-md-task-hit nodrag nopan"
                    onPointerDown={(e) => e.stopPropagation()}
                    onMouseDown={(e) => e.stopPropagation()}
                    onClick={(e) => e.stopPropagation()}
                    onDoubleClick={(e) => e.stopPropagation()}
                    onKeyDown={(e) => e.stopPropagation()}
                  >
                    <input
                      type="checkbox"
                      checked={task.checked}
                      disabled={!checklist || checklist.disabled}
                      onChange={(e) => checklist?.onChange(task, e.currentTarget.checked)}
                    />
                    <span className="ns-md-task-text">{inline(item, itemKey)}</span>
                  </label>
                </li>
              );
            }
            const itemKey = nextUniqueKey(itemKeys, `${key}-${item.slice(0, 24)}`);
            return (
              <li key={itemKey} className="ns-md-li">
                {inline(item, itemKey)}
              </li>
            );
          })}
        </Tag>
      );
    }
    case 'table': {
      const headKeys = new Map<string, number>();
      const rowKeys = new Map<string, number>();
      return (
        <div key={key} className="ns-md-table-wrap">
          <table className="ns-md-table">
            <thead>
              <tr>
                {block.headers.map((h, ci) => {
                  const hKey = nextUniqueKey(headKeys, `${key}-h-${h}`);
                  return (
                    <th key={hKey} style={{ textAlign: block.alignments[ci] ?? 'left' }}>
                      {inline(h, hKey)}
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody>
              {block.rows.map((row) => {
                const rKey = nextUniqueKey(rowKeys, `${key}-r-${row.join('|').slice(0, 32)}`);
                const cellKeys = new Map<string, number>();
                return (
                  <tr key={rKey}>
                    {row.map((cell, ci) => {
                      const cKey = nextUniqueKey(cellKeys, `${rKey}-c-${cell.slice(0, 24)}`);
                      return (
                        <td key={cKey} style={{ textAlign: block.alignments[ci] ?? 'left' }}>
                          {inline(cell, cKey)}
                        </td>
                      );
                    })}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      );
    }
  }
}

export function MarkdownView({ text, isStreaming = false, className, checklist }: MarkdownViewProps) {
  const renderer = useContext(InlineRenderer);
  const round = useContext(TranscriptRound);
  const inline = renderer ? (text: string, key: string) => renderer(text, key, round) : renderInline;
  const blocks = useMemo(() => parseMarkdownBlocks(text), [text]);
  const blockKeys = new Map<string, number>();

  return (
    <div className={`ns-md-root ${isStreaming ? 'is-streaming' : ''} ${className ?? ''}`.trim()}>
      {blocks.map((block) => {
        const key = nextUniqueKey(blockKeys, block.kind);
        return renderBlock(block, key, inline, checklist);
      })}
    </div>
  );
}
