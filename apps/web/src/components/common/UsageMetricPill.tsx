import type { ActiveTimingState, AggregatedTokenUsage } from '@nan-studio/protocol';
import { useEffect, useState } from 'react';
import {
  formatActiveDuration,
  formatExactTokens,
  formatUsageSummaryBadge,
  resolveEffectiveActiveDurationMs,
} from '../../studio/usageFormatters.js';
import { HudIcon, HudMenu } from '../canvas/CanvasHud.js';

export interface UsageMetricPillProps {
  hud?: boolean;
  readonly usage?: AggregatedTokenUsage | undefined;
  readonly activeDurationMs?: number | undefined;
  readonly timing?: ActiveTimingState | undefined;
  readonly testId?: string | undefined;
}

export function UsageMetricPill({ hud, usage, activeDurationMs, timing, testId }: UsageMetricPillProps) {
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
  if (hud)
    return (
      <HudMenu
        testId={testId}
        className="hud-usage"
        label="用量与耗时"
        trigger={
          <>
            <HudIcon name="usage" />
            <span>
              {badge.visible
                ? tokenDisplay === '—'
                  ? '耗时 ' + durationDisplay
                  : tokenDisplay + ' · ' + durationDisplay
                : '用量'}
            </span>
          </>
        }
      >
        <strong>用量与耗时</strong>
        <div>
          有效耗时 <b>{durationDisplay}</b>
        </div>
        {usage?.turnCount ? (
          <>
            {usage.status !== 'unreported' && (
              <>
                <div>
                  总用量 <b>{formatExactTokens(usage.totalTokens)}</b>
                </div>
                <div>
                  输入 / 输出{' '}
                  <b>
                    {formatExactTokens(usage.inputTokens)} / {formatExactTokens(usage.outputTokens)}
                  </b>
                </div>
                <div>
                  缓存读 / 写{' '}
                  <b>
                    {formatExactTokens(usage.cacheReadTokens)} / {formatExactTokens(usage.cacheWriteTokens)}
                  </b>
                </div>
              </>
            )}
            <div>
              {usage.status === 'partial'
                ? '* 部分上报'
                : usage.status === 'unreported'
                  ? '未上报'
                  : '已上报'}{' '}
              <b>
                {usage.reportedTurnCount} / {usage.turnCount} 轮
              </b>
            </div>
          </>
        ) : (
          <span>暂无用量记录</span>
        )}
      </HudMenu>
    );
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
