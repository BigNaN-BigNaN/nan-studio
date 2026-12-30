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
  return (
    <div className="wt-budget" data-mini={mini}>
      {budgetValues(rounds, limit, usedMs + (since === null ? 0 : Math.max(0, now - since)), budgetMs).map(
        (b) => (
          <div
            key={b.label}
            data-tone={
              phase === 'achieved'
                ? b.label === '运行时间' && b.ratio >= 0.85
                  ? 'review-warn'
                  : 'review'
                : b.ratio >= 1
                  ? 'danger'
                  : b.ratio >= 0.8
                    ? 'warn'
                    : 'normal'
            }
          >
            <div>
              {!mini && <strong>{b.label}</strong>}
              <b>
                {!mini && phase === 'achieved' && b.label === '运行时间' && b.ratio >= 0.85
                  ? '接近上限 · '
                  : ''}
                {b.percent}
              </b>
            </div>
            <progress
              max={1}
              value={b.ratio}
              aria-label={b.label + '预算'}
              aria-valuetext={b.value + '，剩 ' + b.left + '，' + b.percent}
            />
            <div>
              {b.value}
              {!mini && <small>剩 {b.left}</small>}
            </div>
          </div>
        ),
      )}
    </div>
  );
}
