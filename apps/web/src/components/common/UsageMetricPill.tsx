import type { ActiveTimingState, AggregatedTokenUsage } from '@nan-studio/protocol';
import { useEffect, useState } from 'react';
import {
  formatActiveDuration,
  formatUsageSummaryBadge,
  resolveEffectiveActiveDurationMs,
} from '../../studio/usageFormatters.js';

export interface UsageMetricPillProps {
  readonly usage?: AggregatedTokenUsage | undefined;
  readonly activeDurationMs?: number | undefined;
  readonly timing?: ActiveTimingState | undefined;
  readonly testId?: string | undefined;
}

export function UsageMetricPill({ usage, activeDurationMs, timing, testId }: UsageMetricPillProps) {
  const isActivelyRunning = Boolean(timing && timing.activeSegmentStartedAtMs !== null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    if (!isActivelyRunning) return;
    setNowMs(Date.now());
    const id = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1_000);
    return () => window.clearInterval(id);
  }, [isActivelyRunning]);

  const resolvedDurationMs = resolveEffectiveActiveDurationMs(
    {
      ...(activeDurationMs !== undefined ? { activeDurationMs } : {}),
      ...(timing !== undefined ? { timing } : {}),
    },
    isActivelyRunning ? nowMs : Date.now(),
  );

  const badge = formatUsageSummaryBadge(usage, resolvedDurationMs);
  const tokenDisplay = badge.visible ? badge.tokenText : '—';
  const durationDisplay = badge.visible ? badge.durationText : formatActiveDuration(0);
  const completenessClass =
    !badge.visible || badge.completeness === 'none'
      ? 'is-empty'
      : badge.completeness === 'unreported'
        ? 'is-unreported'
        : badge.completeness === 'partial'
          ? 'is-partial'
          : 'is-complete';

  return (
    <span
      className={`pill mono ns-usage-pill ${completenessClass}`}
      title={badge.tooltip || '尚无 Token 与有效耗时记录'}
      data-testid={testId ?? 'stage-usage-pill'}
    >
      <span className="ns-usage-pill-token">Token {tokenDisplay}</span>
      <span className="ns-usage-pill-sep" aria-hidden="true">
        ·
      </span>
      <span className="ns-usage-pill-dur">有效耗时 {durationDisplay}</span>
    </span>
  );
}
