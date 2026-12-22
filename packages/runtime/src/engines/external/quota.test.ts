import { expect, it } from 'vitest';
import { parseAgyQuota, parseCodexQuota } from './quota.js';

it('reads AGY remaining fractions without inventing missing buckets', () => {
  expect(
    parseAgyQuota({
      command: {
        data: {
          groups: [
            {
              name: 'Gemini',
              buckets: [
                { window: 'weekly', remaining_fraction: 0, reset_time: '2026-12-27T13:04:23Z' },
                { window: '5h', remaining_fraction: 0.81 },
                { window: '5h' },
              ],
            },
          ],
        },
      },
    }),
  ).toEqual([
    {
      group: 'Gemini',
      windowMinutes: 10080,
      remainingPercent: 0,
      resetsAtMs: Date.parse('2026-12-27T13:04:23Z'),
    },
    { group: 'Gemini', windowMinutes: 300, remainingPercent: 81, resetsAtMs: null },
  ]);
});
it('converts Codex usage and epoch seconds once per limit', () => {
  const snapshot = {
    primary: { usedPercent: 28, windowDurationMins: 300, resetsAt: 1798400000 },
    secondary: null,
  };
  const expected = [{ group: 'Codex', windowMinutes: 300, remainingPercent: 72, resetsAtMs: 1798400000000 }];
  expect(parseCodexQuota({ rateLimits: snapshot })).toEqual(expected);
  expect(parseCodexQuota({ rateLimits: snapshot, rateLimitsByLimitId: { codex: snapshot } })).toEqual(
    expected,
  );
  expect(parseCodexQuota({ rateLimits: { primary: {} } })).toEqual([]);
});
