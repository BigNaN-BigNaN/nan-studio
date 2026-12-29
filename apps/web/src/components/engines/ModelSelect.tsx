import type {
  EngineId,
  EngineModelOption,
  EngineStatus,
  ModelCatalog,
  ModelConfig,
  ModelGroup,
  ModelVariant,
  ResolvedEngineDefaults,
  ResolvedModelConfig,
} from '@nan-studio/protocol';
import { type CSSProperties, useEffect, useMemo, useRef, useState } from 'react';
import './modelFields.css';
import { useStudio } from '../../studio/StudioContext.js';
import { IconRefresh } from '../Icons.js';

export interface ModelSelectProps {
  readonly compactPicker?: boolean;
  readonly engineMeta?: EngineStatus;
  readonly aliases?: Readonly<Record<string, string>>;
  readonly configuredDefault?: ResolvedEngineDefaults;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly commitMode?: 'change' | 'confirm';
  readonly variantMode?: 'flat' | 'grouped';
  readonly disabled?: boolean;
  readonly testId?: string;
  readonly onRefreshModels?: () => void;
  readonly refreshing?: boolean;
  readonly placeholder?: string;
  readonly style?: CSSProperties;
}

const CUSTOM_SENTINEL = '__custom__';

export function isEncodedVariantEngine(engine?: EngineId): boolean {
  return engine === 'agy' || engine === 'cursor';
}

function buildDefaultOptionLabel(
  placeholder: string | undefined,
  configuredDefault: ResolvedEngineDefaults | undefined,
  engineMeta: EngineStatus | undefined,
): string {
  if (placeholder) return placeholder;
  if (configuredDefault) {
    if (configuredDefault.error) {
      return `默认模型（配置异常：${configuredDefault.rawDefaultModel ?? ''}）`;
    }
    if (configuredDefault.source === 'engine_default') {
      return configuredDefault.aliasName
        ? `跟随引擎默认（✦ ${configuredDefault.aliasName} → ${configuredDefault.resolvedDefaultModel}）`
        : `跟随引擎默认（${configuredDefault.resolvedDefaultModel}）`;
    }
    if (configuredDefault.source === 'global_default') {
      return configuredDefault.aliasName
        ? `跟随全局兜底（✦ ${configuredDefault.aliasName} → ${configuredDefault.resolvedDefaultModel}）`
        : `跟随全局兜底（${configuredDefault.resolvedDefaultModel}）`;
    }
    return '由引擎选择';
  }
  return engineMeta?.catalog
    ? `跟随默认（${describeModel(engineMeta.catalog.effectiveDefault)}）`
    : '由引擎选择';
}

export function ModelSelect({
  engineMeta,
  aliases,
  configuredDefault,
  value,
  onChange,
  compactPicker,
  commitMode = 'change',
  variantMode = 'flat',
  disabled = false,
  testId,
  onRefreshModels,
  refreshing = false,
  placeholder,
  style,
}: ModelSelectProps) {
  const [query, setQuery] = useState('');
  const groupedCatalog = Boolean(variantMode === 'grouped' && engineMeta?.catalog?.groups.length);
  const options: readonly EngineModelOption[] = useMemo(() => {
    if (engineMeta?.catalog?.groups.length) {
      if (variantMode === 'grouped') {
        return engineMeta.catalog.groups.map((group) => ({
          id: group.id,
          label: (group.purpose === 'diagnostic' ? '诊断 · ' : '') + group.label,
        }));
      }
      const names = new Map(engineMeta.modelOptions?.map((m) => [m.id, m.label]));
      return engineMeta.catalog.groups.flatMap((group) =>
        group.variants.map((v) => ({
          id: v.id,
          label: names.get(v.id) === v.id ? group.label : (names.get(v.id) ?? group.label),
        })),
      );
    }
    if (engineMeta?.modelOptions && engineMeta.modelOptions.length > 0) {
      return engineMeta.modelOptions;
    }
    return (engineMeta?.models ?? []).map((id) => ({ id, label: id }));
  }, [engineMeta, variantMode]);

  const selectedGroupId = useMemo(() => {
    if (!groupedCatalog || !value || value.startsWith('@')) return value;
    const hit = findGroup(engineMeta?.catalog, value);
    return hit ? hit.id : value;
  }, [groupedCatalog, engineMeta?.catalog, value]);

  const selectValue = groupedCatalog ? selectedGroupId : value;

  const visible = options.filter(
    (m) => [m.id, m.label].join(' ').toLowerCase().includes(query.toLowerCase()) || m.id === selectValue,
  );
  const aliasEntries = useMemo(() => Object.entries(aliases ?? {}), [aliases]);
  const [customMode, setCustomMode] = useState(false);
  const [draftValue, setDraftValue] = useState(value);

  const visibleOptions = new Map(visible.map((m) => [m.id, m.label]));
  const matchesKnown =
    !selectValue ||
    options.some((m) => m.id === selectValue) ||
    aliasEntries.some(([name]) => `@${name}` === selectValue);

  const defaultLabel = buildDefaultOptionLabel(placeholder, configuredDefault, engineMeta);
  const selectedTitle = useMemo(() => {
    if (!selectValue) return defaultLabel;
    if (selectValue.startsWith('@')) {
      const target = aliases?.[selectValue.slice(1)];
      return target ? `${selectValue} → ${target}` : selectValue;
    }
    const found = options.find((m) => m.id === selectValue);
    if (!found) return `${selectValue}（目录未收录）`;
    return found.label !== found.id ? `${found.label} (${found.id})` : found.id;
  }, [selectValue, defaultLabel, aliases, options]);

  const menu = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    if (!compactPicker) return;
    const close = (e: Event) => {
      if (menu.current?.open && !menu.current.contains(e.target as Node)) menu.current.open = false;
    };
    document.addEventListener('pointerdown', close);
    document.addEventListener('focusin', close);
    return () => {
      document.removeEventListener('pointerdown', close);
      document.removeEventListener('focusin', close);
    };
  }, [compactPicker]);
  if (customMode) {
    const inputValue = commitMode === 'confirm' ? draftValue : value;
    const commitDraft = () => {
      onChange(draftValue.trim());
      setCustomMode(false);
    };
    return (
      <div className="row" style={{ gap: 6, flex: 1, minWidth: 0, ...style }}>
        <input
          className="mono"
          style={{ flex: 1, minWidth: 0 }}
          data-testid={testId}
          placeholder="输入具体模型 ID 或 @假名"
          disabled={disabled}
          value={inputValue}
          onChange={(e) => {
            if (commitMode === 'confirm') {
              setDraftValue(e.target.value);
            } else {
              onChange(e.target.value);
            }
          }}
          onKeyDown={(e) => {
            if (commitMode === 'confirm' && e.key === 'Enter') {
              e.preventDefault();
              commitDraft();
            }
          }}
        />
        {commitMode === 'confirm' && (
          <button type="button" className="btn-amber-outline" disabled={disabled} onClick={commitDraft}>
            应用
          </button>
        )}
        <button type="button" title="切换回模型列表" disabled={disabled} onClick={() => setCustomMode(false)}>
          列表
        </button>
      </div>
    );
  }

  if (compactPicker) {
    const matches = (title: string) => title.toLowerCase().includes(query.trim().toLowerCase());
    const items = [
      ...aliasEntries.map(([name, target]) => ({ id: '@' + name, label: '@' + name + ' → ' + target })),
      ...options,
    ].filter((m) => matches(m.label + ' ' + m.id));
    const close = () => {
      if (menu.current) {
        menu.current.open = false;
        menu.current.querySelector('summary')?.focus();
      }
    };
    const choice = (id: string, label: string) => (
      <button
        type="button"
        key={id}
        aria-pressed={id === selectValue}
        onClick={() => {
          close();
          onChange(id);
        }}
      >
        {label}
      </button>
    );
    return (
      <details
        ref={menu}
        className="compact-model-picker"
        inert={disabled}
        onToggle={(e) => {
          setQuery('');
          if (e.currentTarget.open) e.currentTarget.querySelector('input')?.focus();
        }}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.stopPropagation();
            close();
          }
        }}
      >
        <summary data-testid={testId} title={selectedTitle}>
          <span>{options.find((m) => m.id === selectValue)?.label || selectValue || defaultLabel}</span>▾
        </summary>
        <div className="compact-model-menu">
          <div className="row">
            <input
              type="search"
              placeholder="搜索模型或别名"
              aria-label="搜索模型"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            {onRefreshModels && (
              <button
                type="button"
                title="刷新模型列表"
                aria-label="刷新模型列表"
                disabled={refreshing}
                onClick={onRefreshModels}
              >
                <IconRefresh />
              </button>
            )}
          </div>
          <div className="compact-model-options">
            {!query && choice('', defaultLabel)}
            {items.map((m) => choice(m.id, m.label === m.id ? m.id : m.label + ' · ' + m.id))}
            {query && !items.length && <small>没有匹配的模型</small>}
          </div>
          <button
            type="button"
            onClick={() => {
              close();
              setCustomMode(true);
            }}
          >
            自定义输入模型 ID…
          </button>
          {engineMeta?.catalog && <small className="muted">{catalogLabel(engineMeta.catalog)}</small>}
        </div>
      </details>
    );
  }
  return (
    <div className="row model-picker-row" style={{ gap: 6, minWidth: 0, ...style }}>
      {testId?.startsWith('engine-default-model-') || testId === 'settings-global-default-model-input' ? (
        <button type="button" disabled={disabled} onClick={() => setCustomMode(true)}>
          手动输入
        </button>
      ) : null}
      {(options.length > 12 || aliasEntries.length > 12) && (
        <input
          aria-label="搜索模型"
          type="search"
          placeholder="搜索"
          style={{ width: 72, minWidth: 0 }}
          value={query}
          disabled={disabled}
          onChange={(e) => setQuery(e.target.value)}
        />
      )}
      <select
        style={{ flex: 1, minWidth: 0 }}
        data-testid={testId}
        title={selectedTitle}
        disabled={disabled}
        value={selectValue}
        onChange={(e) => {
          const next = e.target.value;
          if (next === CUSTOM_SENTINEL) {
            setDraftValue(value);
            setCustomMode(true);
            return;
          }
          setQuery('');
          onChange(next);
        }}
      >
        <option value="">{defaultLabel}</option>

        {aliasEntries.length > 0 && (
          <optgroup label="配置假名">
            {aliasEntries
              .filter(
                ([name, target]) =>
                  `@${name} ${target}`.toLowerCase().includes(query.toLowerCase()) || value === `@${name}`,
              )
              .map(([name, target]) => (
                <option key={`alias-${name}`} value={`@${name}`}>
                  ✦ {name} → {target}
                </option>
              ))}
          </optgroup>
        )}

        {groupedCatalog
          ? (() => {
              const general = visible.filter((m) => {
                const g = engineMeta?.catalog?.groups.find((item) => item.id === m.id);
                return g?.purpose !== 'diagnostic';
              });
              const diagnostic = visible.filter((m) => {
                const g = engineMeta?.catalog?.groups.find((item) => item.id === m.id);
                return g?.purpose === 'diagnostic';
              });
              return (
                <>
                  {general.length > 0 && (
                    <optgroup label="执行模型">
                      {general.map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.label !== m.id ? `${m.label} (${m.id})` : m.id}
                        </option>
                      ))}
                    </optgroup>
                  )}
                  {diagnostic.length > 0 && (
                    <optgroup label="诊断模型">
                      {diagnostic.map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.label !== m.id ? `${m.label} (${m.id})` : m.id}
                        </option>
                      ))}
                    </optgroup>
                  )}
                </>
              );
            })()
          : engineMeta?.catalog?.groups.length
            ? engineMeta.catalog.groups.map((group) => {
                const members = group.variants.filter((v) => visibleOptions.has(v.id));
                if (!members.length) return null;
                return (
                  <optgroup
                    label={(group.purpose === 'diagnostic' ? '诊断 · ' : '') + group.label}
                    key={group.id}
                  >
                    {members.map((v) => (
                      <option key={v.id} value={v.id}>
                        {visibleOptions.get(v.id) !== v.id ? `${visibleOptions.get(v.id)} · ` : ''}
                        {v.id}
                      </option>
                    ))}
                  </optgroup>
                );
              })
            : options.length > 0 && (
                <optgroup label="执行模型">
                  {visible.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.label !== m.id ? `${m.label} (${m.id})` : m.id}
                    </option>
                  ))}
                </optgroup>
              )}

        {!matchesKnown && selectValue && <option value={selectValue}>{selectValue}（目录未收录）</option>}
        <option value={CUSTOM_SENTINEL}>自定义输入模型 ID…</option>
      </select>

      {onRefreshModels && (
        <button
          type="button"
          data-testid={
            testId?.startsWith('engine-default-model-')
              ? testId.replace('engine-default-model-', 'engine-models-refresh-')
              : undefined
          }
          title="刷新该引擎模型列表"
          aria-label="刷新该引擎模型列表"
          disabled={refreshing || disabled}
          onClick={onRefreshModels}
        >
          <IconRefresh />
        </button>
      )}
    </div>
  );
}

export function effortName(id: string) {
  const labels: Readonly<Record<string, string>> = {
    minimal: '极低',
    low: '低',
    medium: '中',
    high: '高',
    xhigh: '极高',
    max: '最高',
    ultra: '超高',
    persistent: '持续',
    none: '关闭',
  };
  return labels[id] ?? id;
}
export function sameModel(a: ModelConfig, b: ModelConfig) {
  return (
    a.model === b.model &&
    a.fast === b.fast &&
    a.reasoningEffort === b.reasoningEffort &&
    a.contextWindow === b.contextWindow &&
    a.autoCompact?.kind === b.autoCompact?.kind &&
    (a.autoCompact?.kind !== 'tokens' ||
      (b.autoCompact?.kind === 'tokens' && a.autoCompact.tokens === b.autoCompact.tokens))
  );
}
export function describeModel(config: ModelConfig | ResolvedModelConfig) {
  const compact = config.autoCompact;
  return [
    'target' in config ? (config.target.kind === 'model' ? config.target.id : '引擎自选') : config.model,
    config.reasoningEffort && `推理 ${effortName(config.reasoningEffort)}`,
    config.fast === 'on' ? '高速开启' : config.fast === 'off' ? '高速关闭' : '',
    config.contextWindow && `上下文 ${config.contextWindow}`,
    compact && `压缩 ${compact.kind === 'auto' ? '自动' : compact.tokens}`,
  ]
    .filter(Boolean)
    .join(' · ');
}

export function catalogLabel(catalog: ModelCatalog, includeDefaults = true) {
  const { source, recommendedModel, configuredDefault, effectiveDefault } = catalog;
  return [
    source.kind === 'cache' ? '本地缓存' : '',
    { builtin: '内置回退目录，可刷新重试', dynamic: '动态目录', help: '帮助声明' }[source.origin],
    recommendedModel && `推荐 ${recommendedModel}`,
    includeDefaults && configuredDefault && `已配置 ${describeModel(configuredDefault)}`,
    includeDefaults && `默认使用 ${describeModel(effectiveDefault)}`,
  ]
    .filter(Boolean)
    .join(' · ');
}

export function findGroup(catalog: ModelCatalog | undefined, id: string | undefined) {
  return catalog?.groups.find((g) => g.id === id || g.variants.some((v) => v.id === id));
}

export function getFastModesForEffort(
  group: ModelGroup | undefined,
  effort: string | undefined,
  engine?: EngineId,
): readonly ('on' | 'off')[] {
  if (!group?.capabilities.fast) return [];
  if (engine !== 'cursor') return group.capabilities.fast.modes;
  const matching = group.variants.filter((v) => v.reasoningEffort === effort);
  const hasOn = matching.some((v) => v.fast === 'on');
  const hasOff = matching.some((v) => v.fast !== 'on');
  if (!hasOn) return [];
  return hasOff ? ['on', 'off'] : ['on'];
}

function findMatchingVariant(
  group: ModelGroup,
  engine: EngineId | undefined,
  effort: string | undefined,
  fast: 'on' | 'off' | undefined,
): ModelVariant | undefined {
  const byEffort = group.variants.filter((v) => v.reasoningEffort === effort);
  if (!byEffort.length) return undefined;
  if (engine === 'cursor') {
    if (fast) return byEffort.find((v) => (v.fast ?? 'off') === fast);
    return byEffort.find((v) => v.fast !== 'on') ?? byEffort[0];
  }
  return byEffort[0];
}

export function resolveGroupChange(opts: {
  readonly current: ModelConfig;
  readonly selectedId: string;
  readonly group?: ModelGroup | undefined;
  readonly engine?: EngineId | undefined;
}): { readonly next: ModelConfig; readonly resetIncompatible: boolean } {
  const { current, selectedId, group, engine } = opts;
  if (!selectedId || selectedId.startsWith('@') || !group || !isEncodedVariantEngine(engine)) {
    const next = changeModel(current, selectedId, group);
    const resetIncompatible = Object.keys(current).some((k) => k !== 'model' && !(k in next));
    return { next, resetIncompatible };
  }
  const hasBaseWithoutEffort = group.variants.some((v) => !v.reasoningEffort);
  const keptEffort =
    current.reasoningEffort && group.capabilities.reasoningEfforts?.includes(current.reasoningEffort)
      ? current.reasoningEffort
      : undefined;
  const defaultVariant = group.variants.find((v) => v.fast !== 'on') ?? group.variants[0];
  const effectiveEffort = keptEffort ?? (hasBaseWithoutEffort ? undefined : defaultVariant?.reasoningEffort);
  const fastModes = getFastModesForEffort(group, effectiveEffort, engine);
  const explicitFast = current.fast === 'on' || current.fast === 'off' ? current.fast : undefined;
  const keptFast = explicitFast && fastModes.includes(explicitFast) ? explicitFast : undefined;
  const chosen =
    findMatchingVariant(group, engine, effectiveEffort, keptFast) ??
    findMatchingVariant(group, engine, effectiveEffort, undefined) ??
    defaultVariant;
  const nextFast = keptFast ?? (chosen?.fast === 'on' && fastModes.length === 1 ? 'on' : undefined);
  const next: ModelConfig = {
    model: chosen?.id ?? selectedId,
    ...(chosen?.reasoningEffort ? { reasoningEffort: chosen.reasoningEffort } : {}),
    ...(nextFast ? { fast: nextFast } : {}),
  };
  const resetIncompatible =
    Boolean(current.reasoningEffort && current.reasoningEffort !== next.reasoningEffort) ||
    Boolean(explicitFast && explicitFast !== next.fast) ||
    current.contextWindow !== undefined ||
    current.autoCompact !== undefined;
  return { next, resetIncompatible };
}

export function applyEffortChange(opts: {
  readonly current: ModelConfig;
  readonly nextEffort: string | undefined;
  readonly group?: ModelGroup | undefined;
  readonly engine?: EngineId | undefined;
  readonly fallbackEffort?: string | undefined;
}): { readonly next: ModelConfig; readonly resetIncompatible: boolean } {
  const { current, nextEffort, group, engine, fallbackEffort } = opts;
  const model = current.model ?? '';
  if (!group || !isEncodedVariantEngine(engine)) {
    const next: ModelConfig = { ...current };
    if (nextEffort) {
      return { next: { ...next, reasoningEffort: nextEffort }, resetIncompatible: false };
    }
    const { reasoningEffort: _removed, ...rest } = next;
    return { next: rest, resetIncompatible: false };
  }
  const isInheritedOrAlias = !model || model.startsWith('@');
  const effectiveEffort = nextEffort ?? (isInheritedOrAlias ? fallbackEffort : undefined);
  const fastModes = getFastModesForEffort(group, effectiveEffort, engine);
  const explicitFast = current.fast === 'on' || current.fast === 'off' ? current.fast : undefined;
  const keptFast = explicitFast && fastModes.includes(explicitFast) ? explicitFast : undefined;
  if (isInheritedOrAlias) {
    const { reasoningEffort: _re, fast: _f, ...rest } = current;
    const next: ModelConfig = {
      ...rest,
      ...(nextEffort ? { reasoningEffort: nextEffort } : {}),
      ...(keptFast ? { fast: keptFast } : !explicitFast && current.fast ? { fast: current.fast } : {}),
    };
    return { next, resetIncompatible: Boolean(explicitFast && !keptFast) };
  }
  const chosen =
    findMatchingVariant(group, engine, nextEffort, keptFast) ??
    findMatchingVariant(group, engine, nextEffort, undefined);
  const nextFast = keptFast ?? (chosen?.fast === 'on' && fastModes.length === 1 ? 'on' : undefined);
  const next: ModelConfig = {
    ...(chosen ? { model: chosen.id } : model ? { model } : {}),
    ...(nextEffort ? { reasoningEffort: nextEffort } : {}),
    ...(nextFast ? { fast: nextFast } : {}),
  };
  const resetIncompatible = Boolean(explicitFast && !keptFast);
  return { next, resetIncompatible };
}

export function applyFastChange(opts: {
  readonly current: ModelConfig;
  readonly nextFast: 'on' | 'off' | undefined;
  readonly group?: ModelGroup | undefined;
  readonly engine?: EngineId | undefined;
}): ModelConfig {
  const { current, nextFast, group, engine } = opts;
  const model = current.model ?? '';
  if (!group || engine !== 'cursor' || !model || model.startsWith('@')) {
    if (nextFast) return { ...current, fast: nextFast };
    const { fast: _removed, ...rest } = current;
    return rest;
  }
  const currentVariant = group.variants.find((v) => v.id === model);
  const effort = current.reasoningEffort ?? currentVariant?.reasoningEffort;
  const chosen = findMatchingVariant(group, engine, effort, nextFast);
  return {
    ...(chosen ? { model: chosen.id } : model ? { model } : {}),
    ...(current.reasoningEffort ? { reasoningEffort: current.reasoningEffort } : {}),
    ...(nextFast ? { fast: nextFast } : {}),
  };
}

export function changeModel(value: ModelConfig, model: string, group?: ModelGroup): ModelConfig {
  const caps = group?.capabilities;
  return {
    ...(model ? { model } : {}),
    ...(value.reasoningEffort && caps?.reasoningEfforts?.includes(value.reasoningEffort)
      ? { reasoningEffort: value.reasoningEffort }
      : {}),
    ...(value.fast && value.fast !== 'inherit' && caps?.fast?.modes.includes(value.fast)
      ? { fast: value.fast }
      : {}),
    ...(value.contextWindow &&
    caps?.contextWindow?.kind === 'configurable' &&
    value.contextWindow >= (caps.contextWindow.min ?? 1) &&
    value.contextWindow <= (caps.contextWindow.max ?? Infinity)
      ? { contextWindow: value.contextWindow }
      : {}),
    ...(value.autoCompact &&
    caps?.autoCompact &&
    (value.autoCompact.kind === 'auto'
      ? caps.autoCompact.supportsAuto
      : value.autoCompact.tokens >= (caps.autoCompact.min ?? 1) &&
        value.autoCompact.tokens <= (caps.autoCompact.max ?? Infinity))
      ? { autoCompact: value.autoCompact }
      : {}),
  };
}

interface FieldProps extends Omit<ModelSelectProps, 'value' | 'onChange'> {
  value: ModelConfig;
  onChange: (value: ModelConfig) => void;
  full?: boolean;
  workspaceId?: string | undefined;
  agentRef?: string | undefined;
  nodeOverride?: boolean;
  previewLayer?: 'engine' | 'reference';
  onInvalidChange?: (invalid: boolean) => void;
}

export function ModelConfigField({
  value,
  onChange,
  full,
  workspaceId,
  agentRef,
  nodeOverride,
  previewLayer,
  onInvalidChange,
  ...props
}: FieldProps) {
  const { engineMeta, aliases, disabled } = props;
  const [loaded, setLoaded] = useState<ModelCatalog>();
  const catalog = engineMeta?.catalog ?? (loaded?.engine === engineMeta?.id ? loaded : undefined);
  const inherited = catalog?.effectiveDefault;
  const model = value.model ?? '';
  const [notice, setNotice] = useState('');
  const [loading, setLoading] = useState(false);
  const [preview, setPreview] = useState<ResolvedModelConfig>();
  const [validated, setValidated] = useState<ModelConfig>();
  const [error, setError] = useState('');
  const { client, activeWorkspaceId, refreshEngineModels } = useStudio();
  const engine = engineMeta?.id;
  useEffect(() => {
    if (!engine || catalog || !client.getEngineModels || engine === 'native') return;
    let stale = false;
    void client
      .getEngineModels(engine, false)
      .then((res) => {
        if (!stale && res.ok && res.value.catalog) setLoaded(res.value.catalog);
      })
      .catch(() => {
        if (!stale) setNotice('无法读取模型目录，请刷新重试');
      });
    return () => {
      stale = true;
    };
  }, [client, engine, catalog]);

  const { reasoningEffort, contextWindow, fast, autoCompact } = value;
  const requestValue = useMemo<ModelConfig>(
    () => ({
      ...(model ? { model } : {}),
      ...(reasoningEffort ? { reasoningEffort } : {}),
      ...(fast ? { fast } : {}),
      ...(contextWindow !== undefined ? { contextWindow } : {}),
      ...(autoCompact ? { autoCompact } : {}),
    }),
    [model, reasoningEffort, contextWindow, fast, autoCompact],
  );
  const resolved = preview ?? inherited;
  const target = resolved?.target.kind === 'model' ? resolved.target.id : undefined;
  const id = model.startsWith('@')
    ? (aliases?.[model.slice(1)] ?? (preview ? target : undefined))
    : model || target;
  const group = findGroup(catalog, id);
  const caps = group?.capabilities;
  const currentVariant =
    group?.variants.find((v) => v.id === id) ??
    (preview && target ? group?.variants.find((v) => v.id === target) : undefined);
  const activeEffort = value.reasoningEffort ?? currentVariant?.reasoningEffort;
  const isGrouped = props.variantMode === 'grouped';
  const fastModes = isGrouped
    ? getFastModesForEffort(group, activeEffort, engine)
    : (caps?.fast?.modes ?? []);
  const allowInheritEffort =
    !isGrouped ||
    !isEncodedVariantEngine(engine) ||
    !model ||
    model.startsWith('@') ||
    Boolean(group?.variants.some((v) => !v.reasoningEffort));
  const windowCap = caps?.contextWindow;
  const compact = caps?.autoCompact;
  const threshold = value.autoCompact?.kind === 'tokens' ? value.autoCompact.tokens : undefined;
  const localProblem =
    value.contextWindow !== undefined &&
    windowCap?.kind === 'configurable' &&
    (!Number.isSafeInteger(value.contextWindow) ||
      value.contextWindow < (windowCap.min ?? 1) ||
      value.contextWindow > (windowCap.max ?? Infinity))
      ? '上下文容量超出引擎范围'
      : threshold !== undefined &&
          compact &&
          (!Number.isSafeInteger(threshold) ||
            threshold < (compact.min ?? 1) ||
            threshold > (compact.max ?? Infinity))
        ? `自动压缩阈值越界，请输入 ${compact.min ?? 1} 至 ${compact.max ?? '引擎上限'}`
        : '';
  const problem = localProblem || error;
  const workspace = workspaceId ?? activeWorkspaceId;

  useEffect(() => {
    setPreview(undefined);
    setValidated(undefined);
    setError('');
    if (!engine || disabled || localProblem) return;
    let stale = false;
    const timer = window.setTimeout(() => {
      void client
        .previewModelConfig({
          engine,
          ...(workspace ? { workspaceId: workspace as import('@nan-studio/protocol').WorkspaceId } : {}),
          ...(agentRef ? { agentRef } : {}),
          ...(previewLayer ? { previewLayer } : {}),
          ...(nodeOverride ? { nodeOverride: requestValue } : { modelConfig: requestValue }),
        })
        .then((res) => {
          if (stale) return;
          setValidated(requestValue);
          if (res.ok) setPreview(res.value);
          else setError(res.error.message);
        })
        .catch(() => {
          if (!stale) setError('无法预览模型配置，请重试');
        });
    }, 300);
    return () => {
      stale = true;
      window.clearTimeout(timer);
    };
  }, [engine, client, workspace, agentRef, requestValue, disabled, nodeOverride, previewLayer, localProblem]);
  const pending = Boolean(
    engine &&
      !error &&
      !disabled &&
      (previewLayer || Object.keys(value).length) &&
      requestValue !== validated,
  );
  useEffect(() => {
    onInvalidChange?.(!!problem || pending);
  }, [onInvalidChange, problem, pending]);
  function update(patch: Partial<{ [K in keyof ModelConfig]: ModelConfig[K] | undefined }>) {
    const next = { ...value, ...patch };
    for (const k of Object.keys(next) as (keyof ModelConfig)[]) if (next[k] === undefined) delete next[k];
    onChange(next as ModelConfig);
  }
  const effectiveFastOn =
    value.fast === 'on' ||
    ((!value.fast || value.fast === 'inherit') &&
      (preview?.fast === 'on' || inherited?.fast === 'on' || currentVariant?.fast === 'on'));
  const fastOnlyOn = fastModes.length === 1 && fastModes[0] === 'on';
  const hasVisibleAdvanced = Boolean(
    caps?.reasoningEfforts?.length || fastModes.length > 0 || windowCap || compact,
  );
  const advanced = (
    <div className="model-fields">
      {!!caps?.reasoningEfforts?.length && (
        <label>
          推理等级
          <select
            data-testid={props.testId ? `${props.testId}-effort` : undefined}
            disabled={disabled}
            value={
              value.reasoningEffort ?? (!allowInheritEffort ? (currentVariant?.reasoningEffort ?? '') : '')
            }
            onChange={(e) => {
              const nextEffort = e.target.value || undefined;
              if (isGrouped && isEncodedVariantEngine(engine)) {
                const res = applyEffortChange({
                  current: value,
                  nextEffort,
                  group,
                  engine,
                  ...(currentVariant?.reasoningEffort
                    ? { fallbackEffort: currentVariant.reasoningEffort }
                    : {}),
                });
                setNotice(res.resetIncompatible ? '已重置不兼容参数' : '');
                onChange(res.next);
              } else {
                update({ reasoningEffort: nextEffort });
              }
            }}
          >
            {allowInheritEffort && <option value="">继承</option>}
            {caps.reasoningEfforts.map((v) => (
              <option key={v} value={v}>
                {effortName(v)}
              </option>
            ))}
          </select>
        </label>
      )}
      {fastModes.length > 0 &&
        (isGrouped ? (
          <div className="model-fast-toggle" data-testid={props.testId ? `${props.testId}-fast` : undefined}>
            <span className="model-fast-label">高速模式</span>
            <div className="model-fast-control">
              <label className="ns-toggle-switch">
                <input
                  type="checkbox"
                  role="switch"
                  aria-label="高速模式"
                  aria-checked={fastOnlyOn ? true : effectiveFastOn}
                  disabled={disabled || fastOnlyOn}
                  checked={fastOnlyOn ? true : effectiveFastOn}
                  onChange={(e) => {
                    const nextFast = e.target.checked ? 'on' : 'off';
                    setNotice('');
                    onChange(applyFastChange({ current: value, nextFast, group, engine }));
                  }}
                />
                <span className="ns-toggle-track" aria-hidden="true" />
              </label>
              <span className="muted model-fast-state">
                {fastOnlyOn
                  ? '仅高速变体'
                  : value.fast === 'on'
                    ? '已开启'
                    : value.fast === 'off'
                      ? '已关闭'
                      : `继承（${effectiveFastOn ? '开启' : '关闭'}）`}
              </span>
              {!fastOnlyOn && (value.fast === 'on' || value.fast === 'off') && (
                <button
                  type="button"
                  className="btn-link-reset"
                  data-testid={props.testId ? `${props.testId}-fast-reset` : undefined}
                  disabled={disabled}
                  onClick={() => {
                    setNotice('');
                    onChange(applyFastChange({ current: value, nextFast: undefined, group, engine }));
                  }}
                >
                  恢复继承
                </button>
              )}
            </div>
          </div>
        ) : (
          <label>
            高速模式
            <select
              disabled={disabled}
              value={value.fast ?? 'inherit'}
              onChange={(e) =>
                update({
                  fast: e.target.value === 'inherit' ? undefined : e.target.value === 'on' ? 'on' : 'off',
                })
              }
            >
              <option value="inherit">继承</option>
              {fastModes.map((m) => (
                <option key={m} value={m}>
                  {m === 'on' ? '开启' : '关闭'}
                </option>
              ))}
            </select>
          </label>
        ))}
      {windowCap && (
        <div className="col">
          上下文容量
          {previewLayer && windowCap.kind === 'configurable' && (
            <small>
              目录默认 {windowCap.defaultValue ?? '未知'} · 上限 {windowCap.max ?? '未知'}
            </small>
          )}
          {windowCap.kind === 'readonly' ? (
            <span>{windowCap.value}（只读）</span>
          ) : (
            <input
              type="number"
              aria-label="上下文容量"
              disabled={disabled}
              aria-invalid={!!problem}
              onFocus={(event) => {
                if (previewLayer && window.innerWidth <= 900)
                  event.currentTarget.scrollIntoView({ block: 'center' });
              }}
              min={windowCap.min}
              max={windowCap.max}
              placeholder={
                windowCap.defaultValue
                  ? `默认 ${windowCap.defaultValue}，最大 ${windowCap.max ?? '未知'}`
                  : '继承'
              }
              value={value.contextWindow ?? ''}
              onChange={(e) => update({ contextWindow: e.target.value ? Number(e.target.value) : undefined })}
            />
          )}
        </div>
      )}
      {compact && (
        <label>
          自动压缩阈值
          <select
            disabled={disabled}
            value={value.autoCompact?.kind ?? ''}
            onChange={(e) =>
              update({
                autoCompact:
                  e.target.value === 'auto'
                    ? { kind: 'auto' }
                    : e.target.value
                      ? { kind: 'tokens', tokens: compact.defaultValue ?? compact.min ?? 1 }
                      : undefined,
              })
            }
          >
            <option value="">继承</option>
            {compact.supportsAuto && <option value="auto">自动</option>}
            <option value="tokens">指定令牌数</option>
          </select>
          {threshold !== undefined && (
            <input
              aria-label="压缩令牌数"
              disabled={disabled}
              aria-invalid={!!problem}
              type="number"
              min={compact.min}
              max={compact.max}
              value={threshold || ''}
              onChange={(e) => update({ autoCompact: { kind: 'tokens', tokens: Number(e.target.value) } })}
            />
          )}
        </label>
      )}
    </div>
  );
  return (
    <div className="model-field" style={props.style}>
      <div
        className={props.compactPicker ? 'assistant-model-field' : undefined}
        style={props.compactPicker ? undefined : { display: 'contents' }}
      >
        {' '}
        {props.compactPicker && <span>默认模型</span>}
        <ModelSelect
          {...props}
          {...(catalog && engineMeta ? { engineMeta: { ...engineMeta, catalog } } : {})}
          {...(!props.onRefreshModels && engine
            ? {
                refreshing: loading,
                onRefreshModels: () => {
                  setLoading(true);
                  void refreshEngineModels(engine).finally(() => setLoading(false));
                },
              }
            : {})}
          value={model}
          onChange={(next) => {
            const targetGroup = findGroup(catalog, next.startsWith('@') ? aliases?.[next.slice(1)] : next);
            if (isGrouped) {
              const res = resolveGroupChange({
                current: value,
                selectedId: next,
                ...(targetGroup ? { group: targetGroup } : {}),
                ...(engine ? { engine } : {}),
              });
              setNotice(res.resetIncompatible ? '已重置不兼容参数' : '');
              onChange(res.next);
              return;
            }
            const nextValue = changeModel(value, next, targetGroup);
            setNotice(
              Object.keys(value).some((k) => k !== 'model' && !(k in nextValue)) ? '已重置不兼容参数' : '',
            );
            onChange(nextValue);
          }}
        />
      </div>
      {catalog && !props.compactPicker && (
        <small className="muted">
          {full
            ? catalogLabel(catalog, !previewLayer)
            : catalog.source.origin === 'builtin'
              ? '当前为内置回退目录，可刷新重试'
              : null}
          {model && !group ? ' · 目录未收录' : ''}
        </small>
      )}
      {preview && !props.compactPicker && (!previewLayer || describeModel(preview) !== '引擎自选') && (
        <small className="muted">
          {
            {
              explicit: '本次指定',
              agent_profile: '智能体方案',
              node_override: '节点覆盖',
              assistant: '助理设置',
              global_default: '全局默认',
              engine_default: '引擎默认',
              cli_default: '引擎自选',
            }[preview.sources.model ?? 'cli_default']
          }{' '}
          · {describeModel(preview)}
          {previewLayer && preview.contextWindow !== undefined && (
            <span>
              {' '}
              · 容量来源（
              {preview.sources.contextWindow === 'global_default'
                ? '全局默认'
                : preview.sources.contextWindow === 'engine_default'
                  ? '引擎默认'
                  : '目录默认'}
              ）
            </span>
          )}
        </small>
      )}
      {hasVisibleAdvanced &&
        (full ? (
          advanced
        ) : (
          <details>
            <summary>
              高级参数
              {Object.keys(value).some((k) => k !== 'model')
                ? ` · ${describeModel({ ...value, model: '' })}`
                : ''}
            </summary>
            {advanced}
          </details>
        ))}
      {effectiveFastOn && fastModes.length > 0 && <small>高速模式可提高响应速度，并增加额度消耗。</small>}
      {notice && <small role="status">{notice}</small>}
      {problem && (
        <small role="alert" className="notice-banner error">
          {problem}
        </small>
      )}
    </div>
  );
}

export function modelPayload(config: ModelConfig) {
  return Object.keys(config).length
    ? { modelConfig: config, ...(config.model ? { model: config.model } : {}) }
    : {};
}
