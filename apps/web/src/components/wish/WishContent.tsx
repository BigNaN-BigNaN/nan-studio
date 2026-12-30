import {
  type WishAction,
  type WishRound,
  type WishState,
  type WishTask,
  wishTaskId,
} from '@nan-studio/protocol';
import { createContext, type ReactNode, useContext, useState } from 'react';
import { InlineRenderer, MarkdownView, renderInline } from '../conversation/MarkdownView.js';
import { type buildIndex, intent } from './wishModel.js';
export type Target = { task?: WishTask; turn: number; gate?: WishAction | undefined };
export type Desk = {
  view?: Target | undefined;
  w: WishState;
  index: ReturnType<typeof buildIndex>;
  names: Map<string, string>;
  open: (v: Target) => void;
  metrics: (t: WishTask) => ReactNode;
};
export const labels = {
  dispatch_chat: '派发',
  dispatch_flow: '子规划',
  cancel_task: '叫停',
  resolve_work: '代批',
  schedule_check: '预约检查',
  wait: '等待',
  finish: '收口',
};
export const states = {
  queued: '排队中',
  running: '执行中',
  blocked: '等待队长',
  completed: '已完成',
  cancelled: '已停止',
  failed: '失败',
};
// Formatting only at the inline layer keeps fenced source code byte-for-byte visible.
export function richText(text: string) {
  return text
    .replace(/(?<![\\/])\b[a-f0-9]{24,}\/([^\s()]+)\)/gi, '`$1`')
    .replace(
      /\[([^\]\n]+)\]\((?:file:\/\/|[a-z]:[\\/])([^)"'\n]+)\)?/gi,
      (_, label, path) => '`' + (path.split(/[\\/]/).pop() || label) + '`',
    )
    .replace(
      /(?:file:\/\/|\b[a-z]:[\\/]|\b[a-f0-9]{24,}\/)[^\s)）`"'{}]+/gi,
      (path) => '`' + path.split(/[\\/]/).pop() + '`',
    )
    .replace(/(`[^`\n]+\.[a-z0-9]+`)([)）]+)(?=\s|。|$)/gi, (match, file, suffix, index, source) => {
      // A wake summary may start midway through a link list. Preserve paired punctuation.
      const prefix = source.slice(0, index).split('\n').at(-1) ?? '';
      const depth = [...prefix].reduce(
        (n, c) => (c === '(' || c === '（' ? n + 1 : c === ')' || c === '）' ? Math.max(0, n - 1) : n),
        0,
      );
      return depth >= suffix.length ? match : file + suffix.slice(0, depth);
    });
}
export const FileLinks = createContext<((path: string) => (() => void) | undefined) | null>(null);
function inline(text: string, key: string) {
  const nested = text.search(/\n(?:[-*+] |\d+\. )/);
  if (nested < 0) return renderInline(richText(text), key);
  return (
    <>
      {renderInline(richText(text.slice(0, nested)), key)}
      <MarkdownView text={text.slice(nested + 1)} />
    </>
  );
}
export function Rich({ text, clip = false, noun = '结论' }: { text: string; clip?: boolean; noun?: string }) {
  const links = useContext(FileLinks);
  const [expanded, set] = useState(false);
  const fold = clip && (text.length > 125 || text.split('\n').length > 5);
  const body =
    fold && !expanded && noun === '汇报'
      ? text.replace(/[（(]?(?:\[[^\]\n]*\]\()?(?:file:\/\/[^\n)]*\/)?[a-f0-9]{28,}\s*$/i, '…')
      : text;
  return (
    <div className="wt-rich">
      <div className={fold && !expanded ? 'wt-fade' : ''}>
        <InlineRenderer.Provider
          value={
            links
              ? (text, key) => {
                  const formatted = richText(text);
                  // Keep unmatched spans together so bold text and inline code retain their Markdown context.
                  const nodes: ReactNode[] = [];
                  let start = 0;
                  for (const m of formatted.matchAll(/\[([^\]\n]+)\]\(([^()\n]+)\)|`([^`\n]+)`/g)) {
                    const path = m[2] ?? m[3]!;
                    const click = links(path);
                    if (!click) continue;
                    const id = key + ':' + m.index;
                    const end = m.index + m[0].length;
                    const open = formatted[m.index - 1];
                    const paired =
                      (open === '（' && formatted[end] === '）') || (open === '(' && formatted[end] === ')');
                    const from = paired ? m.index - 1 : m.index;
                    if (start < from) nodes.push(inline(formatted.slice(start, from), id + ':before'));
                    const suffix =
                      formatted.slice(end + (paired ? 1 : 0)).match(/^[，。！？；、]/)?.[0] ?? '';
                    start = end + (paired ? 1 : 0) + suffix.length;
                    nodes.push(
                      <span className="wt-reference" key={id}>
                        {paired ? open : null}
                        <button type="button" className="wt-chip" title={path} onClick={click}>
                          ▤ {m[1] ?? path}
                        </button>
                        {formatted.slice(end, start)}
                      </span>,
                    );
                  }
                  if (!start) return inline(text, key);
                  if (start < formatted.length) nodes.push(inline(formatted.slice(start), key + ':end'));
                  return nodes;
                }
              : inline
          }
        >
          {fold && !expanded && !links ? (
            richText(body)
              .replace(/^#{1,6}\s+/gm, '')
              .replace(/[`*]/g, '')
              .replace(/\n+/g, '\n')
          ) : (
            <MarkdownView text={body} />
          )}
        </InlineRenderer.Provider>
      </div>
      {fold && (
        <button type="button" className="wt-link" onClick={() => set(!expanded)}>
          {expanded ? '收起 ↑' : noun === '结论' ? '展开全文 ⌄' : '展开完整' + noun}
        </button>
      )}
    </div>
  );
}
export function TaskRow({
  desk,
  t,
  a,
  compact,
}: {
  compact?: boolean;
  desk: Desk;
  t: WishTask;
  a?: WishAction;
}) {
  if (compact)
    return (
      <article
        className="wt-card wt-task wt-compact"
        aria-current={!!desk.view?.task && wishTaskId(desk.view.task) === wishTaskId(t)}
      >
        <button
          type="button"
          className="wt-plain"
          title={t.label}
          onClick={() => desk.open({ task: t, turn: t.turn })}
        >
          <div className="wt-line">
            <b>{intent(t)}</b>
            <small>{states[t.status]}</small>
          </div>
          <small>
            第 {t.turn} 次 · {desk.metrics(t)}
            {t.tokens === undefined
              ? '未上报'
              : t.tokens >= 1e6
                ? (t.tokens / 1e6).toFixed(1) + 'M'
                : t.tokens.toLocaleString()}
            {t.partial ? '（部分）' : ''} Token · {t.files?.length ?? 0} 份文件
          </small>
        </button>
      </article>
    );
  return (
    <article
      className="wt-card wt-task"
      aria-current={desk.view?.task !== undefined && wishTaskId(desk.view.task) === wishTaskId(t)}
    >
      <button
        type="button"
        className="wt-plain"
        onClick={() => desk.open({ task: t, turn: t.turn, gate: a })}
      >
        <b>{intent(t)}</b>
        <div className="wt-line">
          <small>
            队长 → {desk.names.get(t.resource)} ·{' '}
            {a?.decision
              ? { approve: '通过', reject: '打回', reply: '回复', signoff: '签收' }[a.decision]
              : a?.type === 'cancel_task'
                ? '叫停'
                : t.workId
                  ? '子规划'
                  : t.turn > 1
                    ? '续聊 #' + t.turn
                    : '新聊'}
          </small>
          <small>{states[t.status]} ↗</small>
        </div>

        <small title={t.label}>
          {wishTaskId(t)} · {t.workId ? '子规划' : '单聊'} ·{' '}
          {t.turn === 1 ? t.label : '第 ' + t.turn + ' 次协作'}
        </small>
        <small>
          {desk.metrics(t)} {t.tokens?.toLocaleString() ?? '未上报'}
          {t.partial ? '（部分）' : ''} Token · {t.files?.length ?? 0} 份文件
        </small>
      </button>
      <details>
        <summary>{a?.decision ? '查看处理意见' : '查看派发指令'}</summary>
        <Rich text={a?.instruction || t.instruction} />
        {a?.input && <pre>{JSON.stringify(a.input, null, 2)}</pre>}
      </details>
    </article>
  );
}
export function Actions({ r, desk }: { r: WishRound; desk: Desk }) {
  return (
    <>
      {r.actions.map((a) => {
        const t = desk.index.actions.get(a);
        return t ? (
          <TaskRow desk={desk} key={JSON.stringify(a)} t={t} a={a} />
        ) : (
          <div className="wt-tag" key={JSON.stringify(a)}>
            {labels[a.type]} {a.afterSeconds ? a.afterSeconds + ' 秒后' : ''}
            {a.outcome === 'achieved' ? ' · 已达成' : a.outcome === 'unachieved' ? ' · 未达成' : ''}
            {a.deliverables?.length ? ' · 选定 ' + a.deliverables.length + ' 份交付' : ''}
          </div>
        );
      })}
    </>
  );
}
