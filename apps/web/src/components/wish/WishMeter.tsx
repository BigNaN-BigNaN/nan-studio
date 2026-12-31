import { WISH_LOW_BUDGET, type WishMilestonePhase } from '@nan-studio/protocol';

export type WishTone = 'run' | 'wait' | 'ok' | 'danger' | 'idle';

export const phaseTone: Record<WishMilestonePhase, WishTone> = {
  draft: 'idle',
  making: 'run',
  checking: 'run',
  deciding: 'wait',
  choosing: 'wait',
  pausing: 'idle',
  paused: 'idle',
  achieved: 'ok',
  stopped: 'idle',
};

export function WishPill({ tone, children, testId }: { tone: WishTone; children: string; testId?: string }) {
  return (
    <span className="wm-pill" data-tone={tone} data-testid={testId}>
      {children}
    </span>
  );
}

/** What is left of a budget that starts full. */
export function WishMeter({ left, total, unit }: { left: number; total: number; unit: string }) {
  const share = total > 0 ? Math.min(1, left / total) : 0;
  return (
    <span className="wm-meter" data-low={share <= WISH_LOW_BUDGET}>
      <span>
        剩 <b>{Math.ceil(left)}</b> / {total} {unit}
      </span>
      <span className="wm-track" aria-hidden="true">
        <i style={{ width: share * 100 + '%' }} />
      </span>
    </span>
  );
}
