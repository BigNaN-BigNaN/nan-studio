import {
  type ActiveTimingState,
  type AggregatedTokenUsage,
  type EngineId,
  type RunOrigin,
  resolveActiveTimingMs,
  type UsageCompleteness,
} from '@nan-studio/protocol';

export function formatExactTokens(value: number): string {
  if (!Number.isFinite(value) || value < 0) return '0';
  return Math.round(value).toLocaleString('en-US');
}

export function formatCompactTokens(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '0';
  if (value < 1_000) return String(Math.round(value));
  if (value < 10_000) return `${(value / 1_000).toFixed(1).replace(/\.0$/, '')}k`;
  if (value < 1_000_000) return `${Math.round(value / 1_000)}k`;
  return `${(value / 1_000_000).toFixed(2).replace(/\.?0+$/, '')}M`;
}

export function formatActiveDuration(ms: number | undefined): string {
  if (ms === undefined || !Number.isFinite(ms) || ms <= 0) return '0s';
  if (ms < 1_000) return '<1s';
  const totalSec = Math.floor(ms / 1_000);
  const hours = Math.floor(totalSec / 3_600);
  const mins = Math.floor((totalSec % 3_600) / 60);
  const secs = totalSec % 60;
  if (hours > 0) {
    return mins > 0 ? `${hours}h ${mins}m` : `${hours}h`;
  }
  if (mins > 0) {
    return secs > 0 ? `${mins}m ${secs}s` : `${mins}m`;
  }
  return `${secs}s`;
}

export function resolveEffectiveActiveDurationMs(
  opts: {
    readonly activeDurationMs?: number;
    readonly timing?: ActiveTimingState;
  },
  nowMs: number,
): number {
  if (opts.timing) {
    return resolveActiveTimingMs(opts.timing, nowMs);
  }
  if (
    typeof opts.activeDurationMs === 'number' &&
    Number.isFinite(opts.activeDurationMs) &&
    opts.activeDurationMs >= 0
  ) {
    return opts.activeDurationMs;
  }
  return 0;
}

export interface UsageBadgeDisplay {
  readonly visible: boolean;
  readonly tokenText: string;
  readonly durationText: string;
  readonly completeness: UsageCompleteness | 'none';
  readonly tooltip: string;
}

export function formatUsageSummaryBadge(
  usage: AggregatedTokenUsage | undefined,
  activeDurationMs: number | undefined,
): UsageBadgeDisplay {
  const safeDuration =
    typeof activeDurationMs === 'number' && Number.isFinite(activeDurationMs) && activeDurationMs > 0
      ? activeDurationMs
      : 0;
  const durationText = safeDuration > 0 ? formatActiveDuration(safeDuration) : '';

  if (!usage || usage.turnCount === 0) {
    if (safeDuration <= 0) {
      return {
        visible: false,
        tokenText: '',
        durationText: '',
        completeness: 'none',
        tooltip: '',
      };
    }
    return {
      visible: true,
      tokenText: '—',
      durationText,
      completeness: 'none',
      tooltip: `有效执行耗时 ${durationText}`,
    };
  }

  const completeness = usage.status;
  const parts: string[] = [];

  if (completeness === 'unreported') {
    parts.push(`Token 未上报（${usage.turnCount} 轮）`);
  } else {
    parts.push(
      `总计 ${formatExactTokens(usage.totalTokens)} Token（输入 ${formatExactTokens(usage.inputTokens)} / 输出 ${formatExactTokens(usage.outputTokens)}）`,
    );
    if (usage.cacheReadTokens > 0 || usage.cacheWriteTokens > 0) {
      parts.push(
        `缓存读 ${formatExactTokens(usage.cacheReadTokens)} / 缓存写 ${formatExactTokens(usage.cacheWriteTokens)}`,
      );
    }
    if (completeness === 'partial') {
      parts.push(`部分上报：${usage.reportedTurnCount}/${usage.turnCount} 轮`);
    } else {
      parts.push(`已统计 ${usage.reportedTurnCount} 轮`);
    }
  }

  if (durationText) {
    parts.push(`有效耗时 ${durationText}`);
  }

  const tokenText =
    completeness === 'unreported'
      ? '未上报'
      : completeness === 'partial'
        ? `${formatCompactTokens(usage.totalTokens)}*`
        : formatCompactTokens(usage.totalTokens);

  return {
    visible: true,
    tokenText,
    durationText: durationText || '0s',
    completeness,
    tooltip: parts.join(' · '),
  };
}

const ENGINE_LABELS: Readonly<Record<EngineId, string>> = {
  agy: 'AGY',
  codex: 'Codex',
  codebuddy: 'CodeBuddy',
  cursor: 'Cursor',
  native: 'Native',
};

export function formatEngineLabel(engine: EngineId): string {
  return ENGINE_LABELS[engine] ?? engine;
}

const ORIGIN_LABELS: Readonly<Record<RunOrigin['kind'], string>> = {
  chat: '对话',
  work: '轻度流',
  assistant: '规划助理',
  lease: '分支修复',
};

export function formatOriginLabel(kind: RunOrigin['kind']): string {
  return ORIGIN_LABELS[kind] ?? kind;
}

const COMPLETENESS_LABELS: Readonly<Record<UsageCompleteness, string>> = {
  complete: '完整上报',
  partial: '部分上报',
  unreported: '未上报',
};

export function formatCompletenessLabel(status: UsageCompleteness): string {
  return COMPLETENESS_LABELS[status];
}
