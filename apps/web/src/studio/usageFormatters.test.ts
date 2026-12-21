import { describe, expect, it } from 'vitest';
import {
  formatActiveDuration,
  formatCompactTokens,
  formatCompletenessLabel,
  formatEngineLabel,
  formatExactTokens,
  formatOriginLabel,
  formatUsageSummaryBadge,
  resolveEffectiveActiveDurationMs,
} from './usageFormatters.js';

describe('usageFormatters', () => {
  it('formats token counts cleanly in compact and exact forms', () => {
    expect(formatCompactTokens(0)).toBe('0');
    expect(formatCompactTokens(850)).toBe('850');
    expect(formatCompactTokens(1_250)).toBe('1.3k');
    expect(formatCompactTokens(15_400)).toBe('15k');
    expect(formatCompactTokens(1_250_000)).toBe('1.25M');
    expect(formatExactTokens(12_345)).toBe('12,345');
  });

  it('formats active duration across sub-second, seconds, minutes, and hours', () => {
    expect(formatActiveDuration(undefined)).toBe('0s');
    expect(formatActiveDuration(0)).toBe('0s');
    expect(formatActiveDuration(450)).toBe('<1s');
    expect(formatActiveDuration(12_300)).toBe('12s');
    expect(formatActiveDuration(125_000)).toBe('2m 5s');
    expect(formatActiveDuration(3_720_000)).toBe('1h 2m');
  });

  it('resolves active duration preferring live timing state', () => {
    expect(
      resolveEffectiveActiveDurationMs(
        {
          activeDurationMs: 1_000,
          timing: { accumulatedActiveMs: 4_000, activeSegmentStartedAtMs: 10_000 },
        },
        13_500,
      ),
    ).toBe(7_500);

    expect(resolveEffectiveActiveDurationMs({ activeDurationMs: 2_500 }, 15_000)).toBe(2_500);
  });

  it('formats usage badge for complete, partial, unreported, and empty states', () => {
    expect(formatUsageSummaryBadge(undefined, 0).visible).toBe(false);

    const complete = formatUsageSummaryBadge(
      {
        inputTokens: 1_000,
        outputTokens: 500,
        totalTokens: 1_500,
        cacheReadTokens: 200,
        cacheWriteTokens: 0,
        turnCount: 2,
        reportedTurnCount: 2,
        unreportedTurnCount: 0,
        status: 'complete',
      },
      65_000,
    );
    expect(complete.visible).toBe(true);
    expect(complete.tokenText).toBe('1.5k');
    expect(complete.durationText).toBe('1m 5s');
    expect(complete.completeness).toBe('complete');
    expect(complete.tooltip).toContain('1,500');
    expect(complete.tooltip).toContain('缓存读 200');

    const partial = formatUsageSummaryBadge(
      {
        inputTokens: 800,
        outputTokens: 200,
        totalTokens: 1_000,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        turnCount: 3,
        reportedTurnCount: 2,
        unreportedTurnCount: 1,
        status: 'partial',
      },
      30_000,
    );
    expect(partial.tokenText).toBe('1k*');
    expect(partial.completeness).toBe('partial');
    expect(partial.tooltip).toContain('部分上报：2/3 轮');

    const unreported = formatUsageSummaryBadge(
      {
        inputTokens: 0,
        outputTokens: 0,
        totalTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        turnCount: 2,
        reportedTurnCount: 0,
        unreportedTurnCount: 2,
        status: 'unreported',
      },
      15_000,
    );
    expect(unreported.tokenText).toBe('未上报');
    expect(unreported.completeness).toBe('unreported');
    expect(unreported.durationText).toBe('15s');
  });

  it('maps engine, origin, and completeness labels in Simplified Chinese', () => {
    expect(formatEngineLabel('codex')).toBe('Codex');
    expect(formatEngineLabel('codebuddy')).toBe('CodeBuddy');
    expect(formatOriginLabel('work')).toBe('轻度流');
    expect(formatOriginLabel('assistant')).toBe('规划助理');
    expect(formatCompletenessLabel('partial')).toBe('部分上报');
  });
});
