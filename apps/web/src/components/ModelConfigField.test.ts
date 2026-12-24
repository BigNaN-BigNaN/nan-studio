import type { ModelCatalog, ModelConfig, ModelGroup } from '@nan-studio/protocol';
import { describe, expect, it } from 'vitest';
import { catalogLabel, changeModel, describeModel, findGroup, modelPayload } from './ModelSelect.js';

const group: ModelGroup = {
  id: 'gemini',
  label: 'Gemini',
  purpose: 'general',
  variants: [
    { id: 'gemini-high', reasoningEffort: 'high' },
    { id: 'gemini-low', reasoningEffort: 'low' },
  ],
  capabilities: { reasoningEfforts: ['high', 'low'] },
};
const catalog: ModelCatalog = {
  engine: 'agy',
  source: { kind: 'cache', origin: 'dynamic' },
  groups: [group],
  effectiveDefault: { engine: 'agy', target: { kind: 'cli_default' }, sources: {} },
};
describe('模型参数表单', () => {
  it('[CHAT-E06] [WEB-N06] preserves actual catalog membership and separates cached and recommended values', () => {
    expect(findGroup(catalog, 'gemini-high')).toBe(group);
    expect(findGroup(catalog, 'gemini-high-fast')).toBeUndefined();
    expect(catalogLabel(catalog)).toContain('本地缓存');
    expect(catalogLabel(catalog)).not.toContain('gemini-high');
    expect(catalogLabel({ ...catalog, recommendedModel: 'gemini-low' })).toContain('推荐 gemini-low');
  });
  it('[CHAT-E07] [WORK-W07] only carries options reported by the target model and retains explicit off', () => {
    const base: ModelConfig = {
      model: 'legacy',
      reasoningEffort: 'high',
      contextWindow: 200000,
      fast: 'off',
      autoCompact: { kind: 'tokens', tokens: 100000 },
    };
    expect(changeModel(base, 'gemini-high', group)).toEqual({
      model: 'gemini-high',
      reasoningEffort: 'high',
    });
    const other = {
      ...group,
      capabilities: {
        fast: { modes: ['on', 'off'] },
        autoCompact: { min: 100000, max: 1000000, supportsAuto: true },
      },
    } as const;
    expect(changeModel(base, 'alternate', other)).toEqual({
      model: 'alternate',
      fast: 'off',
      autoCompact: base.autoCompact,
    });
    expect(changeModel(base, 'custom')).toEqual({ model: 'custom' });
    expect(modelPayload(base)).toEqual({ model: 'legacy', modelConfig: base });
    expect(modelPayload({ fast: 'off' })).toEqual({ modelConfig: { fast: 'off' } });
    expect(modelPayload({})).toEqual({});
    expect(describeModel({ fast: 'off' })).toContain('高速关闭');
  });
});

it('[CHAT-E07] [WEB-N06] renders cached, builtin and CLI defaults separately, including explicit compact settings', () => {
  expect(catalogLabel({ ...catalog, source: { kind: 'live', origin: 'builtin' } })).toContain('回退');
  expect(catalogLabel({ ...catalog, source: { kind: 'live', origin: 'help' } })).toContain('帮助');
  expect(describeModel(catalog.effectiveDefault)).toMatch(/自选|自行/);
  expect(modelPayload({ autoCompact: { kind: 'auto' } })).toEqual({
    modelConfig: { autoCompact: { kind: 'auto' } },
  });
});
