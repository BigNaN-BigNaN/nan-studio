import { type RunState, type WishTask, wishTaskId } from '@nan-studio/protocol';
import { type SyntheticEvent, useId, useState } from 'react';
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
  const marker = useId();
  const [tip, setTip] = useState<{ text: string; x: number; y: number }>();
  function tooltip(text: string) {
    function show(e: SyntheticEvent<HTMLButtonElement>) {
      const button = e.currentTarget.getBoundingClientRect();
      const card = e.currentTarget.closest('section')!.getBoundingClientRect();
      setTip({
        text,
        x: Math.max(8, Math.min(card.width - 282, button.left - card.left - 115)),
        y: button.top - card.top - 6,
      });
    }
    return {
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
      desk.names.get(t.resource),
      intent(t),
      turn && turn.endedAtMs ? clock(turn.endedAtMs - turn.startedAtMs) : '',
      (t.tokens?.toLocaleString() ?? '未上报') + ' Token',
      (t.files?.length ?? 0) + ' 份文件',
    ]
      .filter(Boolean)
      .join(' · ');
  }
  return (
    <section className="wt-lanes wt-card">
      {tip && (
        <div className="lane-tip" style={{ left: tip.x, top: tip.y }}>
          {tip.text}
        </div>
      )}
      <div className="wt-line">
        <h3>协同泳道</h3>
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
        <div className="lane-scroll">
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
              const title = [
                '第 ' + round.round + ' 轮 · 队长',
                previewText(round.summary, 52),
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
                    style={{ left: left(i), top: 20 }}
                    {...tooltip(title)}
                    aria-label={title}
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
                      '第 ' + round.round + ' 轮 · ' + '队长 → ' + labels[action.type] + ' · ' + info(task);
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
                        {...tooltip(title)}
                        aria-label={title}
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
    </section>
  );
}
