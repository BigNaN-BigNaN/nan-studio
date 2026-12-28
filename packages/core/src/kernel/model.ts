import type {
  AgentModelProfiles,
  EngineId,
  EngineModelOption,
  ModelCatalog,
  ModelConfig,
  ModelGroup,
  ModelProfileId,
  ModelValueSource,
  ModelVariant,
  ResolvedModelConfig,
  Result,
  SettingsConfig,
  StudioError,
} from '@nan-studio/protocol';
import { err, makeError, ok } from '@nan-studio/protocol';

const EFFORT_RE =
  /^(.+?)-(none|minimal|low|medium|high|xhigh|ultra|persistent)((?:-(?:max|preview|thinking|1m))*)$/;
const FAST_RE = /^(.+?)-fast((?:-(?:max|preview|thinking|1m))*)$/;

function variantFor(engine: EngineId, id: string): { group: string; variant: ModelVariant } {
  if (engine !== 'agy' && engine !== 'cursor') return { group: id, variant: { id } };
  let rest = id;
  let isFast = false;
  if (engine === 'cursor') {
    const fastMatch = FAST_RE.exec(rest);
    if (fastMatch?.[1]) {
      isFast = true;
      rest = fastMatch[1] + (fastMatch[2] ?? '');
    }
  }
  const effortMatch = EFFORT_RE.exec(rest);
  const effort = effortMatch?.[2];
  const group = effortMatch?.[1] ? effortMatch[1] + (effortMatch[3] ?? '') : rest;
  if (!effort && !isFast) return { group: id, variant: { id } };
  return {
    group,
    variant: {
      id,
      ...(effort ? { reasoningEffort: effort } : {}),
      ...(isFast ? { fast: 'on' as const } : {}),
    },
  };
}

export function groupModelCatalog(opts: {
  engine: EngineId;
  options: readonly EngineModelOption[];
}): ModelGroup[] {
  const groups = new Map<string, { option: EngineModelOption; variants: ModelVariant[] }>();
  for (const option of opts.options) {
    const { group, variant } = variantFor(opts.engine, option.id);
    const entry = groups.get(group) ?? { option, variants: [] };
    if (!entry.variants.some((v) => v.id === option.id)) entry.variants.push(variant);
    groups.set(group, entry);
  }
  return [...groups].map(([groupId, { option, variants: rawVariants }]) => {
    const hasFastOn = opts.engine === 'cursor' && rawVariants.some((v) => v.fast === 'on');
    const hasFastOff = opts.engine === 'cursor' && rawVariants.some((v) => v.fast !== 'on');
    const variants: ModelVariant[] = hasFastOn
      ? rawVariants.map((v) => ({ ...v, fast: v.fast === 'on' ? 'on' : 'off' }))
      : rawVariants;
    const reasoningEfforts = [
      ...new Set(variants.flatMap((v) => (v.reasoningEffort ? [v.reasoningEffort] : []))),
    ];
    const fastModes: ('on' | 'off')[] = [];
    if (hasFastOn) fastModes.push('on');
    if (hasFastOn && hasFastOff) fastModes.push('off');
    const diagnostic = opts.engine === 'codebuddy' && groupId === 'echo';
    return {
      id: groupId,
      label: variants.length > 1 ? groupId : option.label,
      variants,
      purpose: diagnostic ? 'diagnostic' : 'general',
      capabilities: {
        ...option.capabilities,
        ...(reasoningEfforts.length ? { reasoningEfforts } : {}),
        ...(fastModes.length ? { fast: { modes: fastModes } } : {}),
        ...(opts.engine === 'codebuddy' && !diagnostic
          ? {
              reasoningEfforts: ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'],
              autoCompact: { min: 100000, max: 1000000, supportsAuto: true },
            }
          : {}),
      },
    };
  });
}

export function isModelConfig(v: unknown): v is ModelConfig {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  return Object.entries(v).every(([key, value]) => {
    switch (key) {
      case 'model':
      case 'reasoningEffort':
        return typeof value === 'string' && !!value.trim();
      case 'fast':
        return value === 'on' || value === 'off' || value === 'inherit';
      case 'contextWindow':
        return Number.isSafeInteger(value) && value > 0;
      case 'autoCompact':
        return (
          value &&
          typeof value === 'object' &&
          ((value.kind === 'auto' && Object.keys(value).length === 1) ||
            (value.kind === 'tokens' &&
              Object.keys(value).length === 2 &&
              Number.isSafeInteger(value.tokens) &&
              value.tokens > 0))
        );
      default:
        return false;
    }
  });
}
export function validateModelProfiles(value: unknown): Result<AgentModelProfiles, StudioError> {
  const invalid = err(makeError('MODEL_PROFILE_INVALID', '模型方案需要唯一标识、名称和有效的主用方案'));
  if (
    !value ||
    typeof value !== 'object' ||
    !('profiles' in value) ||
    !Array.isArray(value.profiles) ||
    !('activeProfileId' in value)
  )
    return invalid;
  const ids = new Set<string>(),
    names = new Set<string>();
  for (const profile of value.profiles) {
    if (
      !profile ||
      typeof profile.id !== 'string' ||
      !profile.id.trim() ||
      ids.has(profile.id) ||
      typeof profile.name !== 'string' ||
      !profile.name.trim() ||
      names.has(profile.name.trim()) ||
      !['agy', 'cursor', 'codebuddy', 'codex', 'native'].includes(profile.engine) ||
      !isModelConfig(profile.modelConfig)
    )
      return invalid;
    ids.add(profile.id);
    names.add(profile.name.trim());
  }
  if (typeof value.activeProfileId !== 'string' || !ids.has(value.activeProfileId)) return invalid;
  return ok(value as AgentModelProfiles);
}
export function activeModelProfile(value: AgentModelProfiles) {
  return value.profiles.find((p) => p.id === value.activeProfileId);
}
export function defaultModelProfiles(engine: EngineId, modelConfig: ModelConfig): AgentModelProfiles {
  const id = 'default' as ModelProfileId;
  return { activeProfileId: id, profiles: [{ id, name: '默认方案', engine, modelConfig }] };
}

export interface ModelResolutionInput {
  previewLayer?: 'engine' | 'global' | 'reference';
  engine: EngineId;
  settings?: Pick<SettingsConfig, 'engines' | 'defaultModel' | 'defaultModelConfig'>;
  catalog?: ModelCatalog;
  profile?: { engine: EngineId; id?: ModelProfileId; modelConfig: ModelConfig };
  assistant?: ModelConfig;
  explicit?: ModelConfig;
  nodeOverride?: ModelConfig;
  legacyModel?: string;
}
export function modelIdOf(config: ResolvedModelConfig) {
  return config.target.kind === 'model' ? config.target.id : 'default';
}
export function resolveModelConfig(input: ModelResolutionInput): Result<ResolvedModelConfig, StudioError> {
  const { engine, settings, catalog, nodeOverride, legacyModel, previewLayer } = input;
  const explicit = previewLayer ? undefined : input.explicit;
  const replacement = input.explicit ?? {};
  const defaults = settings?.engines[engine];
  const profile = input.profile?.engine === engine ? input.profile : undefined;
  if (nodeOverride !== undefined && !isModelConfig(nodeOverride))
    return err(makeError('MODEL_PARAMETER_UNSUPPORTED', '节点模型配置格式错误', { engine }));
  if (!['agy', 'cursor', 'codebuddy', 'codex', 'native'].includes(engine))
    return err(makeError('ENGINE_NOT_FOUND', '引擎未注册'));

  if (input.explicit !== undefined && !isModelConfig(input.explicit))
    return err(makeError('MODEL_PARAMETER_UNSUPPORTED', '模型参数格式无效'));
  if (legacyModel !== undefined && typeof legacyModel !== 'string')
    return err(makeError('MODEL_PARAMETER_UNSUPPORTED', '模型标识格式无效'));
  if (legacyModel?.trim() && explicit?.model && legacyModel.trim() !== explicit.model.trim())
    return err(makeError('CONFIG_CONFLICT', '新旧模型配置不一致'));
  const layers: [ModelValueSource, ModelConfig | undefined][] = [
    ['explicit', legacyModel ? { ...explicit, model: legacyModel } : explicit],
    ['node_override', nodeOverride],
    ['assistant', input.assistant],
    ['agent_profile', profile?.modelConfig],
    [
      'engine_default',
      previewLayer === 'engine'
        ? replacement
        : previewLayer === 'reference'
          ? undefined
          : defaults
            ? {
                ...(defaults.defaultModel ? { model: defaults.defaultModel } : {}),
                ...defaults.defaultModelConfig,
              }
            : undefined,
    ],
    [
      'global_default',
      previewLayer === 'global' || previewLayer === 'reference'
        ? replacement
        : settings
          ? {
              ...(settings.defaultModel ? { model: settings.defaultModel } : {}),
              ...settings.defaultModelConfig,
            }
          : undefined,
    ],
  ];
  const fields: Partial<Record<keyof ModelConfig, ModelValueSource>> = {};
  function expand(model: string): Result<string, StudioError> {
    let id = model.trim();
    if (id.startsWith('alias:') || (id.startsWith('@') && !/^@[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(id)))
      return err(makeError('MODEL_ALIAS_INVALID', '模型别名格式错误', { engine, model: id }));
    if (id.startsWith('@')) {
      const alias = id.slice(1);
      const targets = defaults?.aliases;
      const target = targets && Object.hasOwn(targets, alias) ? targets[alias]?.trim() : undefined;
      if (!target) return err(makeError('MODEL_ALIAS_NOT_FOUND', '模型别名不存在', { engine, model: id }));
      if (target.startsWith('@') || target.startsWith('alias:'))
        return err(makeError('MODEL_ALIAS_INVALID', '模型别名不能嵌套', { engine, model: id }));
      id = target;
    }
    return ok(id);
  }
  let selectedId: string | undefined;
  let values: ModelConfig = {};
  for (const [source, config] of layers) {
    if (config === undefined) continue;
    if (!isModelConfig(config))
      return err(makeError('MODEL_PARAMETER_UNSUPPORTED', '模型参数格式无效', { engine, source }));
    if (config.model) {
      const expanded = expand(config.model);
      if (!expanded.ok) return expanded;
      const candidate = expanded.value;
      if (selectedId && candidate !== selectedId) {
        const same = catalog?.groups.some((g) =>
          [selectedId, candidate].every((key) => key === g.id || g.variants.some((v) => v.id === key)),
        );
        if (!same) continue;
      }
      selectedId ??= candidate;
    }
    for (const field of Object.keys(config) as (keyof ModelConfig)[]) {
      if (fields[field] || config[field] === undefined || (field === 'fast' && config.fast === 'inherit'))
        continue;
      fields[field] = source;
      values = { ...values, [field]: config[field] };
    }
  }
  const rawModel = values.model?.trim();
  let id = selectedId ?? 'default';
  fields.model ??= 'cli_default';
  const group =
    catalog?.groups.find((g) => g.variants.some((v) => v.id === id)) ??
    catalog?.groups.find((g) => g.id === id);
  const caps = group?.capabilities;
  const encoded = engine === 'cursor' || engine === 'agy';
  const effort = values.reasoningEffort?.trim();
  const fast = values.fast === 'inherit' ? undefined : values.fast;
  const window = values.contextWindow;
  const compact = values.autoCompact;
  if (catalog && catalog.engine !== engine)
    return err(makeError('MODEL_CATALOG_UNAVAILABLE', '目录引擎不匹配', { engine }));
  if (compact?.kind === 'tokens' && window !== undefined && compact.tokens > window)
    return err(
      makeError('MODEL_PARAMETER_OUT_OF_RANGE', '自动压缩阈值不能超过上下文容量', {
        engine,
        field: 'autoCompact',
        max: window,
      }),
    );
  if (
    !group &&
    catalog &&
    (window || effort || fast || compact) &&
    engine !== 'native' &&
    engine !== 'codebuddy'
  )
    return err(makeError('MODEL_CATALOG_UNAVAILABLE', '模型能力目录未收录所选模型', { engine, model: id }));

  const unsupported = (field: string) =>
    err(
      makeError(
        !group && engine !== 'native' ? 'MODEL_CATALOG_UNAVAILABLE' : 'MODEL_PARAMETER_UNSUPPORTED',
        '模型不支持指定参数',
        { engine, model: id, field },
      ),
    );
  if (group?.purpose === 'diagnostic' && (effort || fast || compact || window)) return unsupported('model');
  if (effort && !caps?.reasoningEfforts?.includes(effort)) return unsupported('reasoningEffort');
  if (fast && !caps?.fast?.modes.includes(fast)) return unsupported('fast');
  if (window !== undefined) {
    const range = caps?.contextWindow;
    if (range?.kind !== 'configurable') return unsupported('contextWindow');
    if (window < (range.min ?? 1) || window > (range.max ?? Number.MAX_SAFE_INTEGER))
      return err(
        makeError('MODEL_PARAMETER_OUT_OF_RANGE', '上下文容量超出范围', {
          engine,
          field: 'contextWindow',
          max: range.max ?? null,
        }),
      );
  }
  if (compact) {
    const range =
      engine === 'codebuddy' && !catalog && id !== 'echo'
        ? { min: 100000, max: 1000000, supportsAuto: true }
        : caps?.autoCompact;
    if (!range || (compact.kind === 'auto' && !range.supportsAuto)) return unsupported('autoCompact');
    if (
      compact.kind === 'tokens' &&
      (compact.tokens < (range.min ?? 1) || compact.tokens > (range.max ?? Number.MAX_SAFE_INTEGER))
    )
      return err(
        makeError('MODEL_PARAMETER_OUT_OF_RANGE', '自动压缩阈值超出范围', {
          engine,
          field: 'autoCompact',
          min: range.min ?? 1,
          max: range.max ?? null,
        }),
      );
  }
  if (encoded && catalog?.source.origin === 'builtin' && (fast || effort))
    return err(makeError('MODEL_CATALOG_UNAVAILABLE', '参数组合需要真实引擎目录', { engine, model: id }));
  if (encoded && group && (effort || fast || !group.variants.some((v) => v.id === id))) {
    const base = group.variants.find((v) => v.id === id);
    const variant = group.variants.find(
      (v) =>
        v.reasoningEffort === (effort ?? base?.reasoningEffort) &&
        (v.fast ?? (engine === 'cursor' ? 'off' : undefined)) ===
          (fast ?? base?.fast ?? (engine === 'cursor' ? 'off' : undefined)),
    );
    if (!variant)
      return err(makeError('MODEL_VARIANT_NOT_FOUND', '目录中没有对应的模型组合', { engine, model: id }));
    id = variant.id;
  }
  return ok({
    engine,
    target: id === 'default' ? { kind: 'cli_default' } : { kind: 'model', id },
    sources: fields,
    ...(profile?.id ? { profileId: profile.id } : {}),
    ...(rawModel ? { rawModel } : {}),
    ...(effort ? { reasoningEffort: effort } : {}),
    ...(fast ? { fast } : {}),
    ...(window ? { contextWindow: window } : {}),
    ...(compact ? { autoCompact: compact } : {}),
  });
}
export function buildModelCatalog(opts: {
  engine: EngineId;
  options: readonly EngineModelOption[];
  source: ModelCatalog['source'];
  recommendedModel?: string;
  settings?: SettingsConfig;
}): ModelCatalog {
  const { engine, options, source, recommendedModel, settings } = opts;
  const groups = groupModelCatalog({ engine, options });
  const entry = settings?.engines[engine];
  const configuredDefault =
    entry?.defaultModelConfig ??
    (entry?.defaultModel
      ? { model: entry.defaultModel }
      : (settings?.defaultModelConfig ??
        (settings?.defaultModel ? { model: settings.defaultModel } : undefined)));
  const base: ModelCatalog = {
    engine,
    source,
    groups,
    ...(recommendedModel ? { recommendedModel } : {}),
    ...(configuredDefault ? { configuredDefault } : {}),
    effectiveDefault: { engine, target: { kind: 'cli_default' }, sources: { model: 'cli_default' } },
  };
  const result = resolveModelConfig({ engine, catalog: base, ...(settings ? { settings } : {}) });
  return result.ok ? { ...base, effectiveDefault: result.value } : { ...base, defaultError: result.error };
}
