import { expect, it } from 'vitest';
import { buildModelCatalog, modelIdOf, resolveModelConfig } from './model.js';

it('[CHAT-E06] [CHAT-E07] keeps only listed variants and never selects the first option as default', () => {
  const ids = [
    'gpt-6.2-sol-low',
    'gpt-6.2-sol-high',
    'gpt-6.2-sol-high-fast',
    'auto',
    'unknown-preview',
    'gemini-4-neon-medium',
  ];
  for (const engine of ['cursor', 'agy'] as const) {
    const catalog = buildModelCatalog({
      engine,
      source: { kind: 'live', origin: 'dynamic' },
      options: ids.map((id) => ({ id, label: id })),
    });
    expect(catalog.groups.flatMap((g) => g.variants.map((v) => v.id)).sort()).toEqual([...ids].sort());
    for (const model of ids) {
      const raw = resolveModelConfig({ engine, catalog, explicit: { model } });
      expect(raw.ok && modelIdOf(raw.value)).toBe(model);
    }
    expect(catalog.effectiveDefault.target.kind).toBe('cli_default');
    if (engine === 'cursor') {
      const input = { engine, catalog, explicit: { model: 'gpt-6.2-sol-high', fast: 'on' } } as const;
      const result = resolveModelConfig(input);
      expect(result.ok && modelIdOf(result.value)).toBe('gpt-6.2-sol-high-fast');
      expect(
        resolveModelConfig({ ...input, explicit: { ...input.explicit, reasoningEffort: 'low' } }),
      ).toMatchObject({ ok: false, error: { code: 'MODEL_VARIANT_NOT_FOUND' } });
    }
  }
});
it('[CHAT-E07] validates the entire CodeBuddy window and separates auto and omitted', () => {
  for (const tokens of [99999, 100000, 400000, 1000000, 1000001]) {
    const actual = resolveModelConfig({
      engine: 'codebuddy',
      explicit: { model: 'm', autoCompact: { kind: 'tokens', tokens } },
    });
    if (tokens < 100000 || tokens > 1000000)
      expect(actual).toMatchObject({ ok: false, error: { code: 'MODEL_PARAMETER_OUT_OF_RANGE' } });
    else expect(actual).toMatchObject({ ok: true, value: { autoCompact: { kind: 'tokens', tokens } } });
  }
  expect(
    resolveModelConfig({ engine: 'codebuddy', explicit: { autoCompact: { kind: 'auto' } } }),
  ).toMatchObject({ ok: true, value: { autoCompact: { kind: 'auto' } } });
  expect(
    resolveModelConfig({ engine: 'codebuddy', explicit: { model: 'echo', autoCompact: { kind: 'auto' } } })
      .ok,
  ).toBe(false);
});
it('[CHAT-E07] preserves fast off, aliases, precedence and independent sources', () => {
  const engine = 'codex';
  const catalog = buildModelCatalog({
    engine,
    source: { kind: 'cache', origin: 'dynamic' },
    options: [
      {
        id: 'real',
        label: 'Real',
        capabilities: { reasoningEfforts: ['ultra', 'persistent'], fast: { modes: ['on', 'off'] } },
      },
    ],
  });
  const settings = {
    engines: { codex: { aliases: { valid: 'real' }, defaultModelConfig: { fast: 'on' as const } } },
  };
  const result = resolveModelConfig({
    engine,
    catalog,
    settings,
    profile: { engine, modelConfig: { model: '@valid', reasoningEffort: 'persistent' } },
    nodeOverride: { reasoningEffort: 'ultra' },
    explicit: { fast: 'off' },
  });
  expect(result).toMatchObject({
    ok: true,
    value: {
      target: { kind: 'model', id: 'real' },
      fast: 'off',
      reasoningEffort: 'ultra',
      sources: { fast: 'explicit', model: 'agent_profile', reasoningEffort: 'node_override' },
    },
  });
  expect(resolveModelConfig({ engine, settings, catalog, explicit: { model: '@unknown' } })).toMatchObject({
    ok: false,
    error: { code: 'MODEL_ALIAS_NOT_FOUND' },
  });
  expect(
    resolveModelConfig({ engine, catalog, legacyModel: 'old', explicit: { model: 'new' } }),
  ).toMatchObject({ ok: false, error: { code: 'CONFIG_CONFLICT' } });
  expect(resolveModelConfig({ engine, explicit: { model: 'unlisted' } }).ok).toBe(true);
  expect(resolveModelConfig({ engine, explicit: { model: 'unlisted', fast: 'on' } }).ok).toBe(false);
});

it('[CHAT-E07] inherits options through equivalent aliases in both directions', () => {
  const engine = 'codex';
  const catalog = buildModelCatalog({
    engine,
    source: { kind: 'live', origin: 'dynamic' },
    options: [{ id: 'real', label: 'real', capabilities: { fast: { modes: ['on', 'off'] } } }],
  });
  for (const [model, lower] of [
    ['@valid', 'real'],
    ['real', '@valid'],
  ] as const) {
    const resolved = resolveModelConfig({
      engine,
      catalog,
      explicit: { model },
      settings: {
        engines: { codex: { aliases: { valid: 'real' }, defaultModelConfig: { model: lower, fast: 'on' } } },
      },
    });
    expect(resolved).toMatchObject({
      ok: true,
      value: { target: { id: 'real' }, fast: 'on', sources: { fast: 'engine_default', model: 'explicit' } },
    });
  }
});

it('[CHAT-E06] deduplicates AGY variants without exposing fast mode', () => {
  const catalog = buildModelCatalog({
    engine: 'agy',
    source: { kind: 'live', origin: 'dynamic' },
    options: [
      { id: 'gemini-4-neon-low', label: 'Gemini 4 Neon (Low)' },
      { id: 'gemini-4-neon-medium', label: 'Gemini 4 Neon (Medium)' },
      { id: 'gemini-4-neon-high', label: 'Gemini 4 Neon (High)' },
      { id: 'claude-opus-5-5-high', label: 'Claude Opus 5.5 (High)' },
      { id: 'agy-turbo-fast', label: 'AGY Turbo Fast' },
    ],
  });
  expect(catalog.groups.map((g) => g.id)).toEqual(['gemini-4-neon', 'claude-opus-5-5', 'agy-turbo-fast']);
  const neon = catalog.groups.find((g) => g.id === 'gemini-4-neon');
  expect(neon?.capabilities).toEqual({ reasoningEfforts: ['low', 'medium', 'high'] });
  expect(catalog.groups.find((g) => g.id === 'claude-opus-5-5')?.capabilities).toEqual({
    reasoningEfforts: ['high'],
  });
  expect(catalog.groups.find((g) => g.id === 'agy-turbo-fast')?.capabilities).toEqual({});

  const resolved = resolveModelConfig({
    engine: 'agy',
    catalog,
    explicit: { model: 'gemini-4-neon', reasoningEffort: 'high' },
  });
  expect(resolved.ok && modelIdOf(resolved.value)).toBe('gemini-4-neon-high');
  expect(resolveModelConfig({ engine: 'agy', catalog, explicit: { model: 'gemini-4-neon' } })).toMatchObject({
    ok: false,
    error: { code: 'MODEL_VARIANT_NOT_FOUND' },
  });
  expect(
    resolveModelConfig({
      engine: 'agy',
      catalog,
      explicit: { model: 'gemini-4-neon', reasoningEffort: 'high', fast: 'on' },
    }),
  ).toMatchObject({ ok: false, error: { code: 'MODEL_PARAMETER_UNSUPPORTED' } });
});

it('[CHAT-E06] [CHAT-E07] groups Cursor thinking-fast variants, preserves product tiers, and matches exact pairs', () => {
  const catalog = buildModelCatalog({
    engine: 'cursor',
    source: { kind: 'live', origin: 'dynamic' },
    options: [
      { id: 'claude-4.6-opus-high-thinking', label: 'Claude 4.6 Opus High Thinking' },
      { id: 'claude-4.6-opus-high-thinking-fast', label: 'Claude 4.6 Opus High Thinking Fast' },
      { id: 'claude-4.6-opus-low-thinking', label: 'Claude 4.6 Opus Low Thinking' },
      { id: 'claude-4.6-opus-max-thinking', label: 'Claude 4.6 Opus Max Thinking' },
      { id: 'claude-4.6-opus-max-thinking-fast', label: 'Claude 4.6 Opus Max Thinking Fast' },
      { id: 'claude-4.5-sonnet', label: 'Claude 4.5 Sonnet' },
      { id: 'claude-4.5-sonnet-thinking', label: 'Claude 4.5 Sonnet Thinking' },
      { id: 'composer-2.5', label: 'Composer 2.5' },
      { id: 'composer-2.5-fast', label: 'Composer 2.5 Fast' },
      { id: 'composer-1-fast', label: 'Composer 1 Fast' },
      { id: 'gpt-5.4-high-fast', label: 'GPT-5.4 High Fast' },
      { id: 'gpt-5.4-xhigh-fast', label: 'GPT-5.4 XHigh Fast' },
    ],
  });
  expect(catalog.groups.map((g) => g.id)).toEqual([
    'claude-4.6-opus-thinking',
    'claude-4.6-opus-max-thinking',
    'claude-4.5-sonnet',
    'claude-4.5-sonnet-thinking',
    'composer-2.5',
    'composer-1',
    'gpt-5.4',
  ]);
  const opusThinking = catalog.groups.find((g) => g.id === 'claude-4.6-opus-thinking');
  expect(opusThinking?.capabilities).toEqual({
    reasoningEfforts: ['high', 'low'],
    fast: { modes: ['on', 'off'] },
  });
  const composer = catalog.groups.find((g) => g.id === 'composer-2.5');
  expect(composer?.variants).toEqual([
    { id: 'composer-2.5', fast: 'off' },
    { id: 'composer-2.5-fast', fast: 'on' },
  ]);
  expect(catalog.groups.find((g) => g.id === 'composer-1')?.capabilities).toEqual({
    fast: { modes: ['on'] },
  });
  expect(catalog.groups.find((g) => g.id === 'gpt-5.4')?.capabilities).toEqual({
    reasoningEfforts: ['high', 'xhigh'],
    fast: { modes: ['on'] },
  });

  const hit = resolveModelConfig({
    engine: 'cursor',
    catalog,
    explicit: { model: 'claude-4.6-opus-thinking', reasoningEffort: 'high', fast: 'on' },
  });
  expect(hit.ok && modelIdOf(hit.value)).toBe('claude-4.6-opus-high-thinking-fast');
  expect(
    resolveModelConfig({
      engine: 'cursor',
      catalog,
      explicit: { model: 'claude-4.6-opus-thinking', reasoningEffort: 'low', fast: 'on' },
    }),
  ).toMatchObject({ ok: false, error: { code: 'MODEL_VARIANT_NOT_FOUND' } });
  expect(
    resolveModelConfig({
      engine: 'cursor',
      catalog,
      explicit: { model: 'gpt-5.4', reasoningEffort: 'high', fast: 'off' },
    }),
  ).toMatchObject({ ok: false, error: { code: 'MODEL_PARAMETER_UNSUPPORTED' } });
  expect(
    resolveModelConfig({
      engine: 'cursor',
      catalog,
      explicit: { model: 'gpt-5.4', reasoningEffort: 'high' },
    }),
  ).toMatchObject({ ok: false, error: { code: 'MODEL_VARIANT_NOT_FOUND' } });

  const inheritedFast = resolveModelConfig({
    engine: 'cursor',
    catalog,
    settings: {
      engines: {
        cursor: {
          defaultModelConfig: { model: 'claude-4.6-opus-thinking', reasoningEffort: 'high', fast: 'on' },
        },
      },
    },
    explicit: { fast: 'inherit' },
  });
  expect(inheritedFast).toMatchObject({
    ok: true,
    value: {
      target: { kind: 'model', id: 'claude-4.6-opus-high-thinking-fast' },
      fast: 'on',
      sources: { fast: 'engine_default' },
    },
  });
});

it('[CHAT-E06] exposes only effort and autoCompact on non-diagnostic CodeBuddy models', () => {
  const catalog = buildModelCatalog({
    engine: 'codebuddy',
    source: { kind: 'live', origin: 'help' },
    options: [
      { id: 'claude-sonnet-5', label: 'claude-sonnet-5' },
      { id: 'echo', label: 'echo' },
    ],
  });
  const sonnet = catalog.groups.find((g) => g.id === 'claude-sonnet-5');
  expect(sonnet?.capabilities.reasoningEfforts).toEqual(['minimal', 'low', 'medium', 'high', 'xhigh', 'max']);
  expect(sonnet?.capabilities.autoCompact).toEqual({ min: 100000, max: 1000000, supportsAuto: true });
  expect(sonnet?.capabilities.contextWindow).toBeUndefined();
  expect(sonnet?.capabilities.fast).toBeUndefined();
  expect(catalog.groups.find((g) => g.id === 'echo')).toMatchObject({
    purpose: 'diagnostic',
    capabilities: {},
  });
});

it('[CHAT-E06] [CHAT-E07] groups Cursor and AGY none-effort variants and matches exact none/fast pairs', () => {
  const cursorCatalog = buildModelCatalog({
    engine: 'cursor',
    source: { kind: 'live', origin: 'dynamic' },
    options: [
      { id: 'gpt-5.4-mini', label: 'GPT-5.4 Mini' },
      { id: 'gpt-5.4-mini-none', label: 'GPT-5.4 Mini None' },
      { id: 'gpt-5.4-mini-low', label: 'GPT-5.4 Mini Low' },
      { id: 'gpt-5.4-mini-high', label: 'GPT-5.4 Mini High' },
      { id: 'gpt-5.4-mini-high-fast', label: 'GPT-5.4 Mini High Fast' },
      { id: 'gpt-5.4-nano-none', label: 'GPT-5.4 Nano None' },
      { id: 'gpt-5.4-nano-none-fast', label: 'GPT-5.4 Nano None Fast' },
      { id: 'deepseek-r1', label: 'DeepSeek R1' },
      { id: 'deepseek-r1-none', label: 'DeepSeek R1 None' },
    ],
  });
  expect(cursorCatalog.groups.map((g) => g.id)).toEqual(['gpt-5.4-mini', 'gpt-5.4-nano', 'deepseek-r1']);
  expect(cursorCatalog.groups.find((g) => g.id === 'gpt-5.4-mini')?.capabilities).toEqual({
    reasoningEfforts: ['none', 'low', 'high'],
    fast: { modes: ['on', 'off'] },
  });
  expect(cursorCatalog.groups.find((g) => g.id === 'gpt-5.4-nano')?.capabilities).toEqual({
    reasoningEfforts: ['none'],
    fast: { modes: ['on', 'off'] },
  });
  expect(cursorCatalog.groups.find((g) => g.id === 'deepseek-r1')?.capabilities).toEqual({
    reasoningEfforts: ['none'],
  });

  const miniNone = resolveModelConfig({
    engine: 'cursor',
    catalog: cursorCatalog,
    explicit: { model: 'gpt-5.4-mini', reasoningEffort: 'none' },
  });
  expect(miniNone.ok && modelIdOf(miniNone.value)).toBe('gpt-5.4-mini-none');

  const miniNoneOff = resolveModelConfig({
    engine: 'cursor',
    catalog: cursorCatalog,
    explicit: { model: 'gpt-5.4-mini', reasoningEffort: 'none', fast: 'off' },
  });
  expect(miniNoneOff.ok && modelIdOf(miniNoneOff.value)).toBe('gpt-5.4-mini-none');

  expect(
    resolveModelConfig({
      engine: 'cursor',
      catalog: cursorCatalog,
      explicit: { model: 'gpt-5.4-mini', reasoningEffort: 'none', fast: 'on' },
    }),
  ).toMatchObject({ ok: false, error: { code: 'MODEL_VARIANT_NOT_FOUND' } });

  const miniBase = resolveModelConfig({
    engine: 'cursor',
    catalog: cursorCatalog,
    explicit: { model: 'gpt-5.4-mini' },
  });
  expect(miniBase.ok && modelIdOf(miniBase.value)).toBe('gpt-5.4-mini');

  const nanoNoneFast = resolveModelConfig({
    engine: 'cursor',
    catalog: cursorCatalog,
    explicit: { model: 'gpt-5.4-nano', reasoningEffort: 'none', fast: 'on' },
  });
  expect(nanoNoneFast.ok && modelIdOf(nanoNoneFast.value)).toBe('gpt-5.4-nano-none-fast');

  const deepseekNone = resolveModelConfig({
    engine: 'cursor',
    catalog: cursorCatalog,
    explicit: { model: 'deepseek-r1', reasoningEffort: 'none' },
  });
  expect(deepseekNone.ok && modelIdOf(deepseekNone.value)).toBe('deepseek-r1-none');

  const agyCatalog = buildModelCatalog({
    engine: 'agy',
    source: { kind: 'live', origin: 'dynamic' },
    options: [
      { id: 'gemini-4-neon-none', label: 'Gemini 4 Neon (None)' },
      { id: 'gemini-4-neon-high', label: 'Gemini 4 Neon (High)' },
    ],
  });
  expect(agyCatalog.groups.map((g) => g.id)).toEqual(['gemini-4-neon']);
  expect(agyCatalog.groups[0]?.capabilities).toEqual({ reasoningEfforts: ['none', 'high'] });
  const agyNone = resolveModelConfig({
    engine: 'agy',
    catalog: agyCatalog,
    explicit: { model: 'gemini-4-neon', reasoningEffort: 'none' },
  });
  expect(agyNone.ok && modelIdOf(agyNone.value)).toBe('gemini-4-neon-none');
  expect(
    resolveModelConfig({
      engine: 'agy',
      catalog: agyCatalog,
      explicit: { model: 'gemini-4-neon', reasoningEffort: 'none', fast: 'on' },
    }),
  ).toMatchObject({ ok: false, error: { code: 'MODEL_PARAMETER_UNSUPPORTED' } });
});

it('[CHAT-E08] [WEB-N10] replaces the previewed layer without writing defaults or inheriting a cleared override', () => {
  const engine = 'codex';
  const catalog = buildModelCatalog({
    engine,
    source: { kind: 'live', origin: 'dynamic' },
    options: [
      {
        id: 'codex-fast',
        label: '快速',
        capabilities: {
          reasoningEfforts: ['xhigh'],
          contextWindow: { kind: 'configurable', defaultValue: 272000, max: 400000, min: 1 },
        },
      },
    ],
  });
  const model = 'codex-fast';
  const settings = {
    engines: { codex: { defaultModelConfig: { model, contextWindow: 320000 } } },
    defaultModelConfig: { model, contextWindow: 400000, reasoningEffort: 'xhigh' },
  };
  const options = { engine, catalog, settings } as const;
  expect(
    resolveModelConfig({ ...options, previewLayer: 'global', explicit: settings.defaultModelConfig }),
  ).toMatchObject({
    ok: true,
    value: {
      reasoningEffort: 'xhigh',
      contextWindow: 320000,
      sources: { contextWindow: 'engine_default', reasoningEffort: 'global_default' },
    },
  });
  expect(resolveModelConfig({ ...options, previewLayer: 'engine', explicit: { model } })).toMatchObject({
    ok: true,
    value: { contextWindow: 400000, sources: { contextWindow: 'global_default' } },
  });
  expect(
    resolveModelConfig({ ...options, previewLayer: 'reference', explicit: { model, contextWindow: 900000 } }),
  ).toMatchObject({ ok: false, error: { code: 'MODEL_PARAMETER_OUT_OF_RANGE' } });
  expect(settings.engines.codex.defaultModelConfig.contextWindow).toBe(320000);
});
