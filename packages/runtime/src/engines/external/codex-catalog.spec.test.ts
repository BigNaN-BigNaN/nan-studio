import { expect, it } from 'vitest';
import { readCodexModelOption } from './codex-models.js';

// Local catalog metadata only, normalized to model/list fields.
const models = [
  {
    model: 'gpt-6.3-astra',
    hidden: false,
    supportedReasoningEfforts: [
      { reasoningEffort: 'low' },
      { reasoningEffort: 'medium' },
      { reasoningEffort: 'high' },
      { reasoningEffort: 'xhigh' },
      { reasoningEffort: 'max' },
      { reasoningEffort: 'ultra' },
      { reasoningEffort: 'persistent' },
    ],
    additionalSpeedTiers: ['fast'],
    serviceTiers: [{ id: 'priority' }],
    contextWindow: 272000,
    maxContextWindow: 872000,
  },
  {
    model: 'gpt-6.2-astra',
    hidden: false,
    supportedReasoningEfforts: [
      { reasoningEffort: 'low' },
      { reasoningEffort: 'medium' },
      { reasoningEffort: 'high' },
      { reasoningEffort: 'xhigh' },
      { reasoningEffort: 'max' },
      { reasoningEffort: 'ultra' },
    ],
    additionalSpeedTiers: ['fast'],
    serviceTiers: [{ id: 'priority' }],
    contextWindow: 272000,
    maxContextWindow: 872000,
  },
  {
    model: 'gpt-6.2-sol',
    hidden: false,
    supportedReasoningEfforts: [
      { reasoningEffort: 'low' },
      { reasoningEffort: 'medium' },
      { reasoningEffort: 'high' },
      { reasoningEffort: 'xhigh' },
      { reasoningEffort: 'max' },
      { reasoningEffort: 'ultra' },
    ],
    additionalSpeedTiers: ['fast'],
    serviceTiers: [{ id: 'priority' }],
    contextWindow: 500000,
    maxContextWindow: 872000,
  },
  {
    model: 'gpt-reserve',
    hidden: true,
    supportedReasoningEfforts: [
      { reasoningEffort: 'low' },
      { reasoningEffort: 'medium' },
      { reasoningEffort: 'high' },
      { reasoningEffort: 'xhigh' },
      { reasoningEffort: 'max' },
    ],
    additionalSpeedTiers: ['fast'],
    serviceTiers: [{ id: 'priority' }],
    contextWindow: 272000,
    maxContextWindow: 872000,
  },
  {
    model: 'gpt-6.1-terra',
    hidden: false,
    supportedReasoningEfforts: [
      { reasoningEffort: 'low' },
      { reasoningEffort: 'medium' },
      { reasoningEffort: 'high' },
      { reasoningEffort: 'xhigh' },
      { reasoningEffort: 'max' },
      { reasoningEffort: 'ultra' },
    ],
    additionalSpeedTiers: ['fast'],
    serviceTiers: [{ id: 'priority' }],
    contextWindow: 500000,
    maxContextWindow: 872000,
  },
  {
    model: 'gpt-6.1-sol',
    hidden: false,
    supportedReasoningEfforts: [
      { reasoningEffort: 'low' },
      { reasoningEffort: 'medium' },
      { reasoningEffort: 'high' },
      { reasoningEffort: 'xhigh' },
      { reasoningEffort: 'max' },
      { reasoningEffort: 'ultra' },
    ],
    additionalSpeedTiers: ['fast'],
    serviceTiers: [{ id: 'priority' }],
    contextWindow: 500000,
    maxContextWindow: 872000,
  },
  {
    model: 'gpt-6-astra',
    hidden: false,
    supportedReasoningEfforts: [
      { reasoningEffort: 'low' },
      { reasoningEffort: 'medium' },
      { reasoningEffort: 'high' },
      { reasoningEffort: 'xhigh' },
      { reasoningEffort: 'max' },
      { reasoningEffort: 'ultra' },
    ],
    additionalSpeedTiers: ['fast'],
    serviceTiers: [{ id: 'priority' }],
    contextWindow: 272000,
    maxContextWindow: 872000,
  },
  {
    model: 'gpt-6-sol',
    hidden: false,
    supportedReasoningEfforts: [
      { reasoningEffort: 'low' },
      { reasoningEffort: 'medium' },
      { reasoningEffort: 'high' },
      { reasoningEffort: 'xhigh' },
      { reasoningEffort: 'max' },
      { reasoningEffort: 'ultra' },
    ],
    additionalSpeedTiers: ['fast'],
    serviceTiers: [{ id: 'priority' }],
    contextWindow: 272000,
    maxContextWindow: 872000,
  },
  {
    model: 'gpt-6-luna',
    hidden: false,
    supportedReasoningEfforts: [
      { reasoningEffort: 'low' },
      { reasoningEffort: 'medium' },
      { reasoningEffort: 'high' },
      { reasoningEffort: 'xhigh' },
      { reasoningEffort: 'max' },
    ],
    additionalSpeedTiers: ['fast'],
    serviceTiers: [{ id: 'priority' }],
    contextWindow: 272000,
    maxContextWindow: 872000,
  },
  {
    model: 'gpt-5.6-sol',
    hidden: true,
    supportedReasoningEfforts: [
      { reasoningEffort: 'low' },
      { reasoningEffort: 'medium' },
      { reasoningEffort: 'high' },
      { reasoningEffort: 'xhigh' },
      { reasoningEffort: 'max' },
      { reasoningEffort: 'ultra' },
    ],
    additionalSpeedTiers: ['fast'],
    serviceTiers: [{ id: 'priority' }],
    contextWindow: 272000,
    maxContextWindow: 872000,
  },
  {
    model: 'gpt-5.6-terra',
    hidden: true,
    supportedReasoningEfforts: [
      { reasoningEffort: 'low' },
      { reasoningEffort: 'medium' },
      { reasoningEffort: 'high' },
      { reasoningEffort: 'xhigh' },
      { reasoningEffort: 'max' },
      { reasoningEffort: 'ultra' },
    ],
    additionalSpeedTiers: ['fast'],
    serviceTiers: [{ id: 'priority' }],
    contextWindow: 272000,
    maxContextWindow: 872000,
  },
  {
    model: 'gpt-5.6-luna',
    hidden: false,
    supportedReasoningEfforts: [
      { reasoningEffort: 'low' },
      { reasoningEffort: 'medium' },
      { reasoningEffort: 'high' },
      { reasoningEffort: 'xhigh' },
      { reasoningEffort: 'max' },
    ],
    additionalSpeedTiers: ['fast'],
    serviceTiers: [{ id: 'priority' }],
    contextWindow: 272000,
    maxContextWindow: 872000,
  },
  {
    model: 'codex-auto-review',
    hidden: true,
    supportedReasoningEfforts: [
      { reasoningEffort: 'low' },
      { reasoningEffort: 'medium' },
      { reasoningEffort: 'high' },
      { reasoningEffort: 'xhigh' },
      { reasoningEffort: 'max' },
    ],
    additionalSpeedTiers: ['fast'],
    serviceTiers: [{ id: 'priority' }],
    contextWindow: 272000,
    maxContextWindow: 872000,
  },
];
it('[CHAT-E06] keeps the nine visible models and every advertised reasoning level', () => {
  const options = models.map(readCodexModelOption).filter((v) => v !== undefined);
  expect(options).toHaveLength(9);
  expect(options.map((v) => v.id)).toEqual(models.filter((m) => !m.hidden).map((m) => m.model));
  for (const option of options) {
    const source = models.find((m) => m.model === option.id);
    expect(option.capabilities?.reasoningEfforts).toEqual(
      source?.supportedReasoningEfforts.map((t) => t.reasoningEffort),
    );
    expect(option.capabilities?.contextWindow).toMatchObject({
      defaultValue: source?.contextWindow,
      max: source?.maxContextWindow,
    });
    expect(option.capabilities?.autoCompact?.defaultValue).toBeUndefined();
  }
});
