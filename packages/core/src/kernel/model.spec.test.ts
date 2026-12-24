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
