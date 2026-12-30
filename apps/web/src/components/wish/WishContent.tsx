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
    .replace(
      /\[([^\]]+)\]\((?:file:\/\/|\b[a-z]:[\\/])[^)\n]*$/gi,
      (_, label: string) => ' `▤ ' + label + '` ',
    )
    .replace(
      /\[([^\]]+)\]\((?:file:\/\/|\b[a-z]:[\\/])[^)]+\)/gi,
      (path, label: string) =>
        ' `▤ ' + (label.length <= 3 ? path.slice(0, -1).split('/').pop() : label.split(/[\\/]/).pop()) + '` ',
    )
    .replace(
      /(?:file:\/\/|\b[a-z]:[\\/]|\b[a-f0-9]{24,}\/)[^\s)）`]+/gi,
      (path) => ' `▤ ' + path.split(/[\\/]/).pop() + '` ',
    );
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
  const fold = clip && (text.length > 230 || text.split('\n').length > 6);
  const lead = text.split(/\n\s*(?=#{1,6}\s|\*\*|\d+[.、]\s)/, 1)[0]?.trim();
  const body = fold && !expanded && noun === '结论' && lead && lead.length >= 48 ? lead : text;
  return (
    <div className="wt-rich">
      <div className={fold && !expanded ? 'wt-fade' : ''}>
        <InlineRenderer.Provider
          value={
            links
              ? (text, key) => {
                  const parts = text.split(/(\[[^\]\n]+\]\([^()\n]+\))/g);
                  let offset = 0;
                  return parts.map((part) => {
                    const id = key + ':' + offset;
                    offset += part.length;
                    const link = part.match(/^\[([^\]]+)\]\(([^)]+)\)$/);
                    const click = link && links(link[2]!);
                    return click ? (
                      <button type="button" className="wt-chip" key={id} title={link[2]} onClick={click}>
                        ▤ {link[1]}
                      </button>
                    ) : (
                      inline(part, id)
                    );
                  });
                }
              : inline
          }
        >
          <MarkdownView text={body} />
        </InlineRenderer.Provider>
      </div>
      {fold && (
        <button type="button" className="wt-link" onClick={() => set(!expanded)}>
          {expanded ? '收起 ↑' : '展开完整' + noun + ' ↓'}
        </button>
      )}
    </div>
  );
}
export function TaskRow({ desk, t, a }: { desk: Desk; t: WishTask; a?: WishAction }) {
  return (
    <article className="wt-card wt-task">
      <button
        type="button"
        className="wt-plain"
        onClick={() => desk.open({ task: t, turn: t.turn, gate: a })}
      >
        <div className="wt-line">
          <strong>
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
          </strong>
          <small>{states[t.status]} ↗</small>
        </div>
        <b>{intent(t)}</b>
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
