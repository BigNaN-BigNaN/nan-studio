import type { SubscriptionQuota } from '@nan-studio/protocol';

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function timestamp(ms: number) {
  return Number.isFinite(ms) && ms > 0 && ms <= 8.64e15 ? ms : null;
}

export function parseAgyQuota(value: unknown): SubscriptionQuota[] {
  const groups = record(record(record(value)['command'])['data'])['groups'];
  const rows: SubscriptionQuota[] = [];
  if (!Array.isArray(groups)) return rows;
  for (const item of groups) {
    const { name, buckets } = record(item);
    if (typeof name !== 'string' || !Array.isArray(buckets)) continue;
    for (const bucket of buckets) {
      const { window, remaining_fraction: remaining, reset_time: reset } = record(bucket);
      if (typeof remaining !== 'number' || !Number.isFinite(remaining) || remaining < 0 || remaining > 1)
        continue;
      rows.push({
        group: name,
        windowMinutes: window === 'weekly' ? 10080 : window === '5h' ? 300 : null,
        remainingPercent: remaining * 100,
        resetsAtMs: typeof reset === 'string' ? timestamp(Date.parse(reset)) : null,
      });
    }
  }
  return rows;
}

export function parseCodexQuota(value: unknown): SubscriptionQuota[] {
  const { rateLimits, rateLimitsByLimitId } = record(value);
  const limits = Object.entries(record(rateLimitsByLimitId));
  if (!limits.length) limits.push(['codex', rateLimits]);
  const rows: SubscriptionQuota[] = [];
  for (const [id, item] of limits) {
    const { limitName, primary, secondary } = record(item);
    for (const entry of [primary, secondary]) {
      const { usedPercent, windowDurationMins, resetsAt } = record(entry);
      if (
        typeof usedPercent !== 'number' ||
        !Number.isFinite(usedPercent) ||
        usedPercent < 0 ||
        usedPercent > 100
      )
        continue;
      rows.push({
        group: typeof limitName === 'string' && limitName ? limitName : id === 'codex' ? 'Codex' : id,
        windowMinutes:
          typeof windowDurationMins === 'number' && windowDurationMins > 0 ? windowDurationMins : null,
        remainingPercent: 100 - usedPercent,
        resetsAtMs: typeof resetsAt === 'number' ? timestamp(resetsAt * 1000) : null,
      });
    }
  }
  return rows;
}
