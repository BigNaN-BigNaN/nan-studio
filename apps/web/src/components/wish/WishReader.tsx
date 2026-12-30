import {
  makeStreamId,
  type RunId,
  type WishTask,
  type WorkId,
  type WorkState,
  wishTaskId,
} from '@nan-studio/protocol';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useStudio } from '../../studio/StudioContext.js';
import { normalizeLiveParts } from '../conversation/normalizeLiveParts.js';
import { ToolCard } from '../conversation/ToolCard.js';
import { useConversationSession } from '../conversation/useConversationSession.js';
import { splitReport } from './splitReport.js';
import { Actions, type Desk, Rich, type Target } from './WishContent.js';
import { ReaderLinks } from './WishGallery.js';
import { captainReply, intent } from './wishModel.js';

function WorkView({ id, view }: { id: WorkId; view: Target }) {
  const { client } = useStudio();
  const [work, set] = useState<WorkState>();
  const [error, fail] = useState(false);
  const gate = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let alive = true,
      seq = 0;
    const load = async () => {
      const version = ++seq;
      const res = await client.getWork(id).catch(() => null);
      if (!alive || version !== seq) return;
      fail(!res?.ok);
      if (res?.ok) set(res.value);
    };
    void load();
    const off = client.subscribe(makeStreamId('work', id), { afterSeq: 0 }, () => void load());
    return () => {
      alive = false;
      off();
    };
  }, [client, id]);
  const ready = !!work;
  useLayoutEffect(() => {
    if (ready) gate.current?.scrollIntoView({ block: 'center' });
  }, [ready]);
  return (
    <div className="wt-scroll">
      {error && '子规划加载失败'}
      {work?.plan.nodes.map((n) => {
        const s = work.nodes[n.id];
        return (
          <article key={n.id} className="wt-card">
            <h3>{n.name}</h3>
            {s?.status === 'awaiting' && <p>{s.context.summary ?? '等待队长代批'}</p>}
            {s?.history.map((h) => (
              <div
                key={h.attempt}
                ref={view.gate?.gateId === n.id && view.gate.attempt === h.attempt ? gate : null}
                className={view.gate?.gateId === n.id && view.gate.attempt === h.attempt ? 'wish-focus' : ''}
              >
                <strong>
                  第 {h.attempt} 次 ·{' '}
                  {
                    {
                      completed: '完成',
                      failed: '失败',
                      rejected: '打回',
                      aborted: '中止',
                      reset: '重置',
                      cancelled: '取消',
                    }[h.result]
                  }
                </strong>
                <p>
                  {h.comment} {h.rejection?.reason} {h.error?.message}
                </p>
                {h.output?.summary && <Rich text={h.output.summary} />}
              </div>
            ))}
            {s?.status === 'failed' && s.error.message}
          </article>
        );
      }) ?? '读取子规划…'}
    </div>
  );
}
type Props = { view: Target; desk: Desk; back: () => void; files: (t: WishTask) => void };
export function Reader(props: Props) {
  const { view, desk, back, files } = props;
  const id = view.task?.workId;
  return (
    <aside className="wt-reader">
      <button type="button" className="wt-dismiss" onClick={back} title="收起阅读器" aria-label="收起阅读器">
        ×
      </button>
      <ReaderLinks desk={desk}>
        {(id || (view.task && !view.task.runId)) && (
          <header className="wt-line">
            <button type="button" className="wt-back" onClick={back}>
              ‹ 返回
            </button>
            <b>
              {view.task ? desk.names.get(view.task.resource) : '队长'} · {id ? '子规划' : '对话'}
            </b>
            {id && view.task?.files?.length ? (
              <button type="button" onClick={() => files(view.task!)}>
                查看交付
              </button>
            ) : null}
          </header>
        )}
        {id ? (
          <WorkView id={id} view={view} />
        ) : view.task && !view.task.runId ? (
          <div className="wt-scroll">
            <Rich text={view.task.summary || view.task.instruction} />
            <p>尚无可用会话</p>
          </div>
        ) : (
          <Chat {...props} runId={view.task?.runId ?? desk.w.captain} />
        )}
      </ReaderLinks>
    </aside>
  );
}
function Chat({ runId, view, desk, files, back }: Props & { runId: RunId }) {
  const { client } = useStudio();
  const [all, whole] = useState(false);
  const [copied, markCopy] = useState<{ turn: number; text: string }>();
  const k = view.turn || 1;
  function step(turn: number) {
    const task = view.task && desk.index.tasks.get(view.task.key + '#' + turn);
    desk.open(task ? { task, turn } : { turn });
  }
  const {
    runDetail: run,
    transcripts,
    inputTexts,
    liveFrames,
    loadError,
  } = useConversationSession({ runId, bodyTurn: all ? undefined : k });
  const scroll = useRef<HTMLDivElement>(null),
    follow = useRef(true);
  const [unread, mark] = useState(false);
  const active = run?.activeTurnId;
  const frames = active && (all || run?.turns[k - 1]?.turnId === active) ? liveFrames[active] : undefined;
  useLayoutEffect(() => {
    follow.current = true;
    mark(false);
    const el = scroll.current;
    if (el)
      el.scrollTop = all ? (el.querySelector<HTMLElement>('[data-turn="' + k + '"]')?.offsetTop ?? 0) : 0;
  }, [k, all]);
  useLayoutEffect(() => {
    const el = scroll.current;
    if (!el || !frames?.length) return;
    if (follow.current) el.scrollTop = el.scrollHeight;
    else mark(true);
  }, [frames]);
  if (!run)
    return (
      <p>
        <button type="button" className="wt-back" onClick={back}>
          ‹ 返回
        </button>
        {loadError ?? '读取会话…'}
      </p>
    );
  const count = run.turns.length;
  const current = view.task ? desk.index.tasks.get(view.task.key + '#' + k) : undefined;
  return (
    <>
      <div className="wt-line wt-step">
        <button type="button" className="wt-back" onClick={back}>
          ‹ 返回
        </button>
        <strong title={current ? intent(current) : ''}>
          {view.task ? desk.names.get(view.task.resource) : '队长'} {current ? '· ' + intent(current) : ''}
        </strong>
        <button
          type="button"
          aria-label="上一轮"
          disabled={k <= 1}
          onClick={() => {
            whole(false);
            step(k - 1);
          }}
        >
          ‹
        </button>
        <b>
          {k}/{count} 轮
        </b>
        <button
          type="button"
          aria-label="下一轮"
          disabled={k >= count}
          onClick={() => {
            whole(false);
            step(k + 1);
          }}
        >
          ›
        </button>
        {count > 1 && (
          <button type="button" onClick={() => whole(!all)}>
            {all ? '只看选中轮次' : '查看完整会话'}
          </button>
        )}
        {current?.files?.length ? (
          <button type="button" onClick={() => files(current)}>
            交付 {current.files.length}
          </button>
        ) : null}
      </div>
      <div
        ref={scroll}
        className="wt-scroll"
        data-testid="chat-messages"
        onScroll={(e) => {
          const el = e.currentTarget;
          follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
          if (follow.current) mark(false);
        }}
      >
        {(all ? run.turns : run.turns.slice(k - 1, k)).map((turn, i) => {
          const num = all ? i + 1 : k;
          const r = view.task ? undefined : desk.index.rounds.get(num);
          const input = inputTexts[turn.inputRef.sha256];
          const transcript = transcripts[turn.turnId];
          const parts = transcript?.parts ?? normalizeLiveParts(liveFrames[turn.turnId] ?? []);
          const report = splitReport(parts.flatMap((p) => (p.kind === 'text' ? [p.text] : [])));
          const text =
            (transcript?.finalText && splitReport([transcript.finalText]).text) ||
            report.text ||
            (turn.summary && splitReport([turn.summary]).text) ||
            '';
          const parsed = !view.task ? captainReply(text) : undefined;
          const tools = [...parts.filter((p) => p.kind === 'tool'), ...report.tools];
          const analysis = parts.filter((p) => p.kind === 'reasoning' || p.kind === 'log');
          const task = view.task ? desk.index.tasks.get(view.task.key + '#' + num) : undefined;
          const output = view.task ? text : (parsed?.summary ?? r?.summary);
          return (
            <article key={turn.turnId} data-turn={num} className="wt-message">
              <small className="wt-meta">
                <span>第 {num} 轮</span> ·
                <span>
                  {run.config.engine} · {turn.model}
                </span>
                · <span>{turn.usage?.totalTokens?.toLocaleString() ?? '未上报'} Token</span>
              </small>
              <section className="wt-card">
                <strong>{view.task ? '派发指令' : '唤醒原因与团队回报'}</strong>
                <Rich
                  text={
                    task?.instruction ?? r?.reason ?? (num === desk.w.turn ? desk.w.reason : '决策纠正或恢复')
                  }
                  noun={view.task ? '指令' : '汇报'}
                  clip
                />
                {turn.images?.map((img) => (
                  <img key={img.blob.sha256} alt="输入图片" src={client.getBlobUrl(img.blob.sha256)} />
                ))}
                <details>
                  <summary>{view.task ? '查看完整输入' : '查看原始系统提示词'}</summary>
                  <pre>{input ?? '暂无原始输入'}</pre>
                </details>
              </section>
              {analysis.length > 0 && (
                <details>
                  <summary>分析与日志 · {analysis.length}</summary>
                  <pre>{analysis.map((p) => ('text' in p ? p.text : '')).join('\n')}</pre>
                </details>
              )}
              {tools.length > 0 && (
                <details>
                  <summary>工具调用 · {tools.length}</summary>
                  {tools.map((t) => (
                    <ToolCard key={t.id} tool={t} />
                  ))}
                </details>
              )}
              <h3>{view.task ? '成员汇报' : '队长分析与结论'}</h3>
              {output ? (
                <Rich text={output} />
              ) : (
                (turn.error?.message ?? (turn.status === 'running' ? '正在组织回复…' : '暂无结构化结论'))
              )}
              {parsed?.wait && <p>等待策略 · {parsed.wait}</p>}
              {r && <Actions r={r} desk={desk} />}
              {!view.task && (
                <details>
                  <summary>查看原始 JSON</summary>
                  <pre>{text}</pre>
                </details>
              )}
              {output && (
                <button
                  type="button"
                  onClick={async () => {
                    try {
                      await navigator.clipboard.writeText(output);
                      markCopy({ turn: num, text: '已复制' });
                    } catch {
                      markCopy({ turn: num, text: '无法复制，请手动选择正文' });
                    }
                    setTimeout(() => markCopy(undefined), 2000);
                  }}
                >
                  {copied?.turn === num ? copied.text : '复制'}
                </button>
              )}
            </article>
          );
        })}
      </div>
      {unread && (
        <button
          type="button"
          className="wt-new"
          onClick={() => {
            const el = scroll.current;
            if (el) el.scrollTop = el.scrollHeight;
            mark(false);
          }}
        >
          新动态 ↓
        </button>
      )}
    </>
  );
}
