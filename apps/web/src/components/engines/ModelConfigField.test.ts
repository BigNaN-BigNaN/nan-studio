import type { EngineStatus, ModelCatalog, ModelConfig, ModelGroup } from '@nan-studio/protocol';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import {
  applyEffortChange,
  applyFastChange,
  catalogLabel,
  changeModel,
  describeModel,
  findGroup,
  getFastModesForEffort,
  ModelConfigField,
  modelPayload,
  resolveGroupChange,
} from './ModelSelect.js';

vi.mock('../../studio/StudioContext.js', () => ({
  useStudio: () => ({
    client: { previewModelConfig: vi.fn(), getEngineModels: vi.fn() },
    activeWorkspaceId: undefined,
    refreshEngineModels: vi.fn(),
  }),
}));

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

describe('grouped variant resolution & Cursor fast linkage', () => {
  const cursorGroup: ModelGroup = {
    id: 'claude-4-sonnet-thinking',
    label: 'claude-4-sonnet-thinking',
    purpose: 'general',
    variants: [
      { id: 'claude-4-sonnet-thinking', fast: 'off' },
      { id: 'claude-4-sonnet-thinking-fast', fast: 'on' },
      { id: 'claude-4-sonnet-thinking-high', reasoningEffort: 'high', fast: 'off' },
    ],
    capabilities: {
      reasoningEfforts: ['high'],
      fast: { modes: ['on', 'off'] },
    },
  };

  it('[CHAT-E06] resolves AGY deduplicated group to a real variant without fabricating ids', () => {
    const res = resolveGroupChange({
      current: { model: 'old', fast: 'on', contextWindow: 128000 },
      selectedId: 'gemini',
      group,
      engine: 'agy',
    });
    expect(res.next).toEqual({ model: 'gemini-high', reasoningEffort: 'high' });
    expect(res.resetIncompatible).toBe(true);
    expect(getFastModesForEffort(group, 'high', 'agy')).toEqual([]);
  });

  it('[CHAT-E06] [CHAT-E07] links Cursor fast availability to reasoning effort and supports inherit reset', () => {
    expect(getFastModesForEffort(cursorGroup, undefined, 'cursor')).toEqual(['on', 'off']);
    expect(getFastModesForEffort(cursorGroup, 'high', 'cursor')).toEqual([]);

    const picked = resolveGroupChange({
      current: {},
      selectedId: 'claude-4-sonnet-thinking',
      group: cursorGroup,
      engine: 'cursor',
    });
    expect(picked.next).toEqual({ model: 'claude-4-sonnet-thinking' });

    const fastOn = applyFastChange({
      current: picked.next,
      nextFast: 'on',
      group: cursorGroup,
      engine: 'cursor',
    });
    expect(fastOn).toEqual({ model: 'claude-4-sonnet-thinking-fast', fast: 'on' });

    // Switching to an effort without a fast variant clears fast and flags resetIncompatible
    const toHigh = applyEffortChange({
      current: fastOn,
      nextEffort: 'high',
      group: cursorGroup,
      engine: 'cursor',
    });
    expect(toHigh.next).toEqual({ model: 'claude-4-sonnet-thinking-high', reasoningEffort: 'high' });
    expect(toHigh.resetIncompatible).toBe(true);

    // Resetting fast back to inherit reverts to non-fast variant
    const resetInherit = applyFastChange({
      current: fastOn,
      nextFast: undefined,
      group: cursorGroup,
      engine: 'cursor',
    });
    expect(resetInherit).toEqual({ model: 'claude-4-sonnet-thinking' });

    // Alias model is preserved instead of overwritten by concrete variant id
    const aliasFast = applyFastChange({
      current: { model: '@swift' },
      nextFast: 'on',
      group: cursorGroup,
      engine: 'cursor',
    });
    expect(aliasFast).toEqual({ model: '@swift', fast: 'on' });

    // Inherited model or alias clears incompatible fast when switching to an effort without fast
    const inheritedEffort = applyEffortChange({
      current: { fast: 'on' },
      nextEffort: 'high',
      group: cursorGroup,
      engine: 'cursor',
    });
    expect(inheritedEffort.next).toEqual({ reasoningEffort: 'high' });
    expect(inheritedEffort.resetIncompatible).toBe(true);

    const aliasEffort = applyEffortChange({
      current: { model: '@swift', fast: 'on' },
      nextEffort: 'high',
      group: cursorGroup,
      engine: 'cursor',
    });
    expect(aliasEffort.next).toEqual({ model: '@swift', reasoningEffort: 'high' });
    expect(aliasEffort.resetIncompatible).toBe(true);

    const aliasEffortKeepFast = applyEffortChange({
      current: { model: '@swift', reasoningEffort: 'high', fast: 'on' },
      nextEffort: undefined,
      group: cursorGroup,
      engine: 'cursor',
    });
    expect(aliasEffortKeepFast.next).toEqual({ model: '@swift', fast: 'on' });
    expect(aliasEffortKeepFast.resetIncompatible).toBe(false);
  });

  it('[CHAT-E07] resolves alias target variant for fast capability and effort fallback in ModelConfigField', () => {
    const aliasCursorGroup: ModelGroup = {
      id: 'claude-4-sonnet-thinking',
      label: 'claude-4-sonnet-thinking',
      purpose: 'general',
      variants: [
        { id: 'claude-4-sonnet-thinking', fast: 'off' },
        { id: 'claude-4-sonnet-thinking-fast', fast: 'on' },
        { id: 'claude-4-sonnet-thinking-high', reasoningEffort: 'high', fast: 'off' },
        { id: 'claude-4-sonnet-thinking-medium-fast', reasoningEffort: 'medium', fast: 'on' },
      ],
      capabilities: {
        reasoningEfforts: ['medium', 'high'],
        fast: { modes: ['on', 'off'] },
      },
    };
    const cursorCatalog: ModelCatalog = {
      engine: 'cursor',
      source: { kind: 'live', origin: 'dynamic' },
      groups: [aliasCursorGroup],
      effectiveDefault: { engine: 'cursor', target: { kind: 'cli_default' }, sources: {} },
    };
    const cursorEngine: EngineStatus = {
      id: 'cursor',
      available: true,
      models: aliasCursorGroup.variants.map((v) => v.id),
      catalog: cursorCatalog,
      capabilities: {
        resume: true,
        permissionModes: ['read_only', 'auto'],
        toolFilter: 'coarse',
        systemPrompt: 'fold_into_prompt',
        images: 'none',
        mcp: 'via_assets_sync',
      },
    };

    const renderAlias = (aliasTarget: string) =>
      renderToStaticMarkup(
        createElement(ModelConfigField, {
          engineMeta: cursorEngine,
          aliases: { swift: aliasTarget },
          value: { model: '@swift' },
          onChange: vi.fn(),
          variantMode: 'grouped',
          full: true,
          testId: 'alias-field',
        }),
      );

    // Alias pointing to an effort variant without fast must hide the fast toggle
    const highHtml = renderAlias('claude-4-sonnet-thinking-high');
    expect(highHtml).toContain('alias-field-effort');
    expect(highHtml).not.toContain('alias-field-fast');
    expect(highHtml).not.toContain('高速模式');

    // Alias pointing to a fast-only effort variant must show locked fast-only state
    const mediumFastHtml = renderAlias('claude-4-sonnet-thinking-medium-fast');
    expect(mediumFastHtml).toContain('alias-field-fast');
    expect(mediumFastHtml).toContain('仅高速变体');
    expect(mediumFastHtml).toContain('aria-checked="true"');

    // Alias pointing to a fast variant without effort must reflect inherited fast-on state
    const fastHtml = renderAlias('claude-4-sonnet-thinking-fast');
    expect(fastHtml).toContain('alias-field-fast');
    expect(fastHtml).toContain('继承（开启）');
    expect(fastHtml).toContain('aria-checked="true"');
  });
});
