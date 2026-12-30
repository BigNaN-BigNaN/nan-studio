import { type RunState, type WishTask, wishTaskId } from '@nan-studio/protocol';
import { type SyntheticEvent, useId, useLayoutEffect, useRef, useState } from 'react';
import { type Desk, labels } from './WishContent.js';
import { clock, intent, lanes, previewText } from './wishModel.js';

type Member = { id: string; name: string; color: string | undefined };
export function Swimlane({
  desk,
  members,
  runs,
}: {
  desk: Desk;
  members: Member[];
  runs: Map<string, RunState>;
}) {
  const track = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ left: false, right: false });
  useLayoutEffect(() => {
    const el = track.current;
    if (!el || !desk.w.timeline.length) return;
    el.scrollLeft = el.scrollWidth;
    const sync = () => {
      setEdges({ left: el.scrollLeft > 4, right: el.scrollWidth - el.clientWidth - el.scrollLeft > 4 });
      setTip(undefined);
    };
    const observer = new ResizeObserver(sync);
    observer.observe(el);
    el.addEventListener('scroll', sync);
    return () => {
      observer.disconnect();
      el.removeEventListener('scroll', sync);
    };
  }, [desk.w.timeline.length]);
  const marker = useId();
  const [tip, setTip] = useState<{ body: string; meta: string; text: string; x: number; above: boolean }>();
  function tooltip(text: string, body: string, meta: string) {
    function show(e: SyntheticEvent<HTMLButtonElement>) {
      const button = e.currentTarget.getBoundingClientRect();
      const card = e.currentTarget.closest('section')!.getBoundingClientRect();
      setTip({
        text,
        body,
        meta,
        x: Math.max(0, Math.min(card.width - 336, button.left - card.left - 168)),
        above: card.bottom + 165 > window.innerHeight && card.top > 330,
      });
    }
    return {
      'aria-label': [text, body, meta].filter(Boolean).join('，'),
      onMouseEnter: show,
      onFocus: show,
      onMouseLeave: () => setTip(undefined),
      onBlur: () => setTip(undefined),
      onClickCapture: () => setTip(undefined),
    };
  }
  const { w, index, open } = desk;
  const columns = lanes(w, index);
  const thinking = w.phase === 'thinking';
  const count = columns.length + Number(thinking);
  if (!count) return null;
  const rows = new Map(members.map((m, i) => [m.id, { ...m, y: 20 + i * 39 }]));
  const width = count * 76,
    height = members.length * 39;
  const x = (i: number) => 38 + i * 76;
  const left = (i: number) => (x(i) * 100) / width + '%';
  function info(t: WishTask) {
    const turn = t.runId && runs.get(t.runId)?.turns[t.turn - 1];
    return [
      wishTaskId(t),
      turn?.endedAtMs ? clock(turn.endedAtMs - turn.startedAtMs) : '',
      (t.tokens?.toLocaleString() ?? '未上报') + ' Token',
      (t.files?.length ?? 0) + ' 份文件',
    ]
      .filter(Boolean)
      .join(' · ');
  }
  return (
    <section className="wt-lanes wt-card">
      <div className="wt-line">
        <small>实线派发　┄ 回报　·　{count} 轮</small>
      </div>
      <div className="lane-frame">
        <div className="lane-roles">
          {members.map((m) => (
            <b key={m.id}>
              <span style={{ color: m.color }}>●</span>
              {m.name}
            </b>
          ))}
        </div>
        {(['left', 'right'] as const).map(
          (side) =>
            edges[side] && (
              <button
                type="button"
                className={'lane-edge ' + side}
                key={side}
                aria-label={side === 'left' ? '向左浏览' : '向右浏览'}
                onClick={() =>
                  track.current?.scrollBy({
                    left: side === 'left' ? -304 : 304,
                    behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
                  })
                }
              >
                {side === 'left' ? '‹' : '›'}
              </button>
            ),
        )}
        <div className="lane-scroll" ref={track}>
          <div className="lane-map" style={{ minWidth: count * 64, height }}>
            <svg aria-hidden="true" viewBox={'0 0 ' + width + ' ' + height} preserveAspectRatio="none">
              <defs>
                <marker id={marker} markerWidth="6" markerHeight="6" refX="5" refY="3" orient="auto">
                  <path d="M0 0L6 3L0 6Z" fill="context-stroke" />
                </marker>
              </defs>
              {[...rows.values()].map((m) => (
                <path key={m.id} d={'M0 ' + m.y + 'h' + width} stroke={m.color} opacity=".25" />
              ))}
              {columns.map(({ round, nodes, returns }, i) => (
                <g key={round.round}>
                  {returns.map(({ task, from }) => {
                    const row = rows.get(task.resource);
                    if (!row) return null;
                    return (
                      <path
                        key={wishTaskId(task)}
                        d={`M${x(from) + 15} ${row.y} C${x(i) - 23} ${row.y} ${x(i) - 31} 20 ${x(i) - 17} 20`}
                        stroke={row.color}
                        strokeDasharray="4 3"
                        markerEnd={'url(#' + marker + ')'}
                      />
                    );
                  })}
                  {nodes.map(({ task, action }) => {
                    const row = rows.get(task.resource);
                    if (!row) return null;
                    return (
                      <path
                        key={action.type + wishTaskId(task)}
                        className={task.status === 'running' ? 'lane-flow' : ''}
                        d={`M${x(i)} 31 Q${x(i) - 13} ${row.y - 17} ${x(i) - 2} ${row.y - 12}`}
                        stroke={action.decision === 'reject' ? 'var(--danger)' : row.color}
                        markerEnd={'url(#' + marker + ')'}
                      />
                    );
                  })}
                </g>
              ))}
            </svg>
            {columns.map(({ round, nodes, returns }, i) => {
              const finish = round.actions.find((a) => a.type === 'finish');
              const wait = round.actions.some((a) => a.type === 'wait');
              const turn = runs.get(w.captain)?.turns[round.turn - 1];
              const meta = [
                turn?.endedAtMs ? clock(turn.endedAtMs - turn.startedAtMs) : '',
                turn?.usage?.totalTokens?.toLocaleString() + ' Token',
                ...nodes.map((n) => '→ ' + labels[n.action.type] + ' ' + desk.names.get(n.task.resource)),
                ...returns.map((n) => '← ' + desk.names.get(n.task.resource) + ' 回报'),
              ]
                .filter((x) => x && !x.startsWith('undefined'))
                .join(' · ');
              return (
                <div key={round.round}>
                  <button
                    type="button"
                    className="lane-lead"
                    data-heart={wait && !nodes.length}
                    style={{ left: left(i), top: 20 }}
                    {...tooltip(
                      '第 ' + round.round + ' 轮 · 队长',
                      previewText(round.summary, 110) || '等待反馈',
                      meta,
                    )}
                    onClick={() => open({ turn: round.turn })}
                  >
                    {finish
                      ? finish.outcome === 'achieved'
                        ? '✦ 达成'
                        : '收口'
                      : wait
                        ? '◷ ' + round.round
                        : round.round}
                  </button>
                  {nodes.map(({ task, action }) => {
                    const title =
                      '第 ' +
                      round.round +
                      ' 轮 · ' +
                      '队长 → ' +
                      labels[action.type] +
                      ' · ' +
                      desk.names.get(task.resource);
                    return (
                      <button
                        type="button"
                        key={action.type + wishTaskId(task)}
                        className="lane-node"
                        data-live={task.status === 'running'}
                        style={{
                          left: left(i),
                          top: rows.get(task.resource)?.y,
                          color: rows.get(task.resource)?.color,
                        }}
                        {...tooltip(title, intent(task), info(task))}
                        onClick={() => open({ task, turn: task.turn, gate: action })}
                      >
                        {action.decision === 'reject'
                          ? '打回'
                          : action.type === 'cancel_task'
                            ? '停止'
                            : '#' + task.turn}
                      </button>
                    );
                  })}
                </div>
              );
            })}
            {thinking && (
              <button
                type="button"
                className="lane-lead"
                data-live="true"
                style={{ left: left(count - 1), top: 20 }}
                onClick={() => open({ turn: w.turn })}
              >
                {w.rounds} ···
              </button>
            )}
          </div>
        </div>
      </div>
      {tip && (
        <div className="lane-tip" data-above={tip.above} style={{ left: tip.x }} role="tooltip">
          <strong>{tip.text}</strong>
          <div>{tip.body}</div>
          <small>{tip.meta}</small>
        </div>
      )}
    </section>
  );
}
