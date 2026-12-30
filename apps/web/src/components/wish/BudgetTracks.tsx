import type { WishPhase } from '@nan-studio/protocol';
import { useEffect, useState } from 'react';
import { alarmVisible, budgetValues, clock } from './wishModel.js';

function useClock(since: number | null) {
  const [now, tick] = useState(Date.now);
  useEffect(() => {
    if (since === null) return;
    const update = () => tick(Date.now());
    update();
    const timer = setInterval(update, 1000);
    document.addEventListener('visibilitychange', update);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', update);
    };
  }, [since]);
  return now;
}
export function Alarm({ phase, alarm }: { phase: WishPhase; alarm: number }) {
  const now = useClock(phase === 'waiting' ? alarm : null);
  return alarmVisible(phase, alarm, now) ? <small>预约检查 · {clock(alarm - now)}</small> : null;
}
export function Duration({
  start,
  end,
  until,
}: {
  start: number;
  end?: number | undefined;
  until?: boolean;
}) {
  const now = useClock(end === undefined ? start : null);
  return <>{clock(until ? start - now : (end ?? now) - start)}</>;
}
export function BudgetTracks({
  rounds,
  limit,
  usedMs,
  since,
  budgetMs,
  phase,
  mini,
}: {
  rounds: number;
  limit: number;
  usedMs: number;
  since: number | null;
  budgetMs: number;
  phase?: WishPhase | undefined;
  mini?: boolean;
}) {
  const now = useClock(since);

  if (mini && !phase)
    return (
      <span>
        上限 {limit} 轮 · {budgetMs / 60000} 分钟
      </span>
    );
  const settled = phase === 'achieved' || phase === 'failed' || phase === 'stopped';
  return (
    <div className="wt-budget" data-mini={mini}>
      {budgetValues(rounds, limit, usedMs + (since === null ? 0 : Math.max(0, now - since)), budgetMs).map(
        (b, i) => {
          const remaining = settled ? '' : ' · 剩 ' + b.left;
          const value = (settled ? (i ? '耗时 ' : '已用 ') : '') + b.value;
          return (
            <div
              key={b.label}
              title={b.label + ' · ' + b.percent + remaining}
              data-tone={
                phase === 'achieved' ? 'review' : b.ratio >= 1 ? 'danger' : b.ratio >= 0.8 ? 'warn' : 'normal'
              }
            >
              {!mini && (
                <div>
                  <strong>{b.label}</strong>
                  <b>{b.percent}</b>
                </div>
              )}
              <progress
                max={1}
                value={b.ratio}
                aria-label={b.label + '预算'}
                aria-valuetext={value + remaining + ' · ' + b.percent}
              />
              <div>
                {value}
                {!mini && !settled && <small>剩 {b.left}</small>}
              </div>
            </div>
          );
        },
      )}
    </div>
  );
}
