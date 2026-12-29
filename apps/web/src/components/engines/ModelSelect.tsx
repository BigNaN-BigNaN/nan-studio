import { describeModel, effortName } from './modelText.js';

export { describeModel, effortName };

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
import {
  type CSSProperties,
  type ReactElement,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import './modelFields.css';
import { useStudio } from '../../studio/StudioContext.js';
import { IconRefresh } from '../Icons.js';
import { ModelBadge } from './ModelBadge.js';

export interface ModelSelectProps {
  readonly showLabel?: boolean;
  readonly engineMeta?: EngineStatus;
  readonly aliases?: Readonly<Record<string, string>>;
  readonly configuredDefault?: ResolvedEngineDefaults;
  readonly value: string;
  readonly onChange: (value: string, manual?: boolean) => void;
  readonly disabled?: boolean;
  readonly testId?: string;
  readonly onRefreshModels?: () => void;
  readonly refreshing?: boolean;
  readonly placeholder?: string;
  readonly style?: CSSProperties;
}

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
  disabled = false,
  testId,
  onRefreshModels,
  refreshing = false,
  placeholder,
}: ModelSelectProps) {
  const [query, setQuery] = useState('');
  const groupedCatalog = Boolean(engineMeta?.catalog?.groups.length);
  const options: readonly EngineModelOption[] = useMemo(() => {
    if (engineMeta?.catalog?.groups.length) {
      return engineMeta.catalog.groups.map((group) => ({
        id: group.id,
        label: (group.purpose === 'diagnostic' ? '诊断 · ' : '') + group.label,
      }));
    }
    if (engineMeta?.modelOptions && engineMeta.modelOptions.length > 0) {
      return engineMeta.modelOptions;
    }
    return (engineMeta?.models ?? []).map((id) => ({ id, label: id }));
  }, [engineMeta]);

  const selectedGroupId = useMemo(() => {
    if (!groupedCatalog || !value || value.startsWith('@')) return value;
    const hit = findGroup(engineMeta?.catalog, value);
    return hit ? hit.id : value;
  }, [groupedCatalog, engineMeta?.catalog, value]);

  const selectValue = groupedCatalog ? selectedGroupId : value;

  const typed = query.trim();
  const choices = [
    ...Object.entries(aliases ?? {}).map(([name, target]) => ({
      id: '@' + name,
      label: '@' + name + ' → ' + target,
    })),
    ...options,
  ].filter(({ id, label }) => (id + ' ' + label).toLowerCase().includes(typed.toLowerCase()));
  const defaultLabel = buildDefaultOptionLabel(placeholder, configuredDefault, engineMeta);
  const exact = choices.find(({ id }) => id === typed);
  function chooseTyped() {
    if (typed) onChange(typed, !exact);
  }
  return (
    <>
      <div className="mb-search">
        <input
          aria-label="搜索模型"
          placeholder="搜索模型、假名或输入模型 ID"
          type="search"
          disabled={disabled}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
              e.preventDefault();
              chooseTyped();
            }
          }}
        />
        {onRefreshModels && (
          <button
            type="button"
            onClick={onRefreshModels}
            aria-label="刷新该引擎模型列表"
            title="刷新该引擎模型列表"
            disabled={refreshing || disabled}
            data-testid={
              testId?.startsWith('engine-default-model-')
                ? testId.replace('engine-default-model-', 'engine-models-refresh-')
                : undefined
            }
          >
            <IconRefresh />
          </button>
        )}
      </div>
      <div className="mb-options">
        {!typed && (
          <button
            type="button"
            disabled={disabled}
            data-choice=""
            aria-pressed={!selectValue}
            onClick={() => onChange('')}
          >
            <span title={defaultLabel}>{defaultLabel}</span>
          </button>
        )}
        {choices.map(({ id, label }) => {
          const target = id.startsWith('@') ? aliases?.[id.slice(1)] : id;
          return (
            <button
              key={id}
              type="button"
              data-choice={id}
              disabled={disabled}
              title={label === id ? id : label + ' · ' + id}
              aria-pressed={selectValue === id}
              onClick={() => onChange(id)}
            >
              <ModelBadge model={target} label={label} compact />
              {!id.startsWith('@') &&
                label.toLowerCase().replace(/[^a-z0-9]/g, '') !==
                  id.toLowerCase().replace(/[^a-z0-9]/g, '') && <span className="mb-option-id">{id}</span>}
            </button>
          );
        })}
        {typed && !exact && (
          <button type="button" disabled={disabled} onClick={chooseTyped}>
            <span title={typed}>使用「{typed}」</span>
          </button>
        )}
      </div>
    </>
  );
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

interface MenuTarget {
  kind: 'model' | 'capacity';
  anchor: HTMLButtonElement;
}

function ModelMenu({
  target,
  id,
  onDismiss,
  children,
}: {
  target: MenuTarget;
  id: string;
  onDismiss: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const panel = ref.current;
    if (!panel) return;
    const { anchor } = target;
    panel.showPopover();
    const preferredHeight = panel.scrollHeight + 16;
    const place = () => {
      const rect = anchor.getBoundingClientRect();
      if (!rect.width || !rect.height || rect.top >= innerHeight || rect.bottom <= 0) {
        onDismiss();
        return;
      }
      const below = innerHeight - rect.bottom;
      const up = below < preferredHeight && rect.top > below;
      panel.style.maxHeight = Math.max(80, (up ? rect.top : below) - 14) + 'px';
      panel.style.left = Math.max(8, Math.min(rect.left, innerWidth - panel.offsetWidth - 8)) + 'px';
      panel.style.top = (up ? Math.max(8, rect.top - panel.offsetHeight - 6) : rect.bottom + 6) + 'px';
    };
    place();
    panel.querySelector<HTMLElement>('input,select')?.focus({ preventScroll: true });
    const observer = new ResizeObserver(place);
    observer.observe(panel);
    observer.observe(anchor);
    const modal = anchor.closest('.modal-dialog');
    if (modal) observer.observe(modal);
    const dismissOutside = (e: Event) => {
      if (e.target instanceof Node && !panel.contains(e.target) && !anchor.contains(e.target)) onDismiss();
    };
    const handleEscape = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.isComposing) return;
      e.preventDefault();
      e.stopPropagation();
      onDismiss();
      anchor.focus({ preventScroll: true });
    };
    document.addEventListener('pointerdown', dismissOutside, true);
    document.addEventListener('focusin', dismissOutside, true);
    document.addEventListener('keydown', handleEscape, true);
    window.addEventListener('scroll', place, true);
    window.addEventListener('resize', place);
    return () => {
      observer.disconnect();
      document.removeEventListener('pointerdown', dismissOutside, true);
      document.removeEventListener('focusin', dismissOutside, true);
      document.removeEventListener('keydown', handleEscape, true);
      window.removeEventListener('scroll', place, true);
      window.removeEventListener('resize', place);
      panel.hidePopover();
    };
  }, [target, onDismiss]);
  return (
    <div
      ref={ref}
      id={id}
      data-handles-escape=""
      popover="manual"
      className="mb-popover"
      data-kind={target.kind}
    >
      {children}
    </div>
  );
}

interface FieldProps extends Omit<ModelSelectProps, 'value' | 'onChange'> {
  engineSelect?: ReactElement;
  engineId?: EngineId | undefined;
  value: ModelConfig;
  onChange: (value: ModelConfig) => void;
  workspaceId?: string | undefined;
  agentRef?: string | undefined;
  nodeOverride?: boolean;
  previewLayer?: 'engine' | 'reference';
  onInvalidChange?: (invalid: boolean) => void;
}

export function ModelConfigField({
  value,
  onChange,
  workspaceId,
  agentRef,
  nodeOverride,
  previewLayer,
  onInvalidChange,
  ...props
}: FieldProps) {
  const { engineMeta, aliases, disabled, engineSelect } = props;
  const engine = engineMeta?.id ?? props.engineId;
  const popoverId = useId();
  const [menu, setMenu] = useState<MenuTarget>();
  const dismiss = useCallback(() => setMenu(undefined), []);
  function toggle(kind: MenuTarget['kind'], anchor: HTMLButtonElement) {
    setMenu(menu?.kind === kind ? undefined : { kind, anchor });
  }
  const [loaded, setLoaded] = useState<ModelCatalog>();
  const catalog = engineMeta?.catalog ?? (loaded?.engine === engine ? loaded : undefined);
  const inherited = catalog?.effectiveDefault;
  const model = value.model ?? '';
  const [notice, setNotice] = useState('');
  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(''), 3000);
    return () => window.clearTimeout(timer);
  }, [notice]);
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<{
    model: string;
    agent: string | undefined;
    config: ResolvedModelConfig;
  }>();
  const preview =
    result?.model === model && result.agent === agentRef && result.config.engine === engine
      ? result.config
      : undefined;
  const [validated, setValidated] = useState<ModelConfig>();
  const [error, setError] = useState('');
  const { client, activeWorkspaceId, refreshEngineModels } = useStudio();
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
  const target =
    resolved?.target.kind === 'model'
      ? resolved.target.id
      : !resolved && !props.configuredDefault?.error && props.configuredDefault?.source !== 'fallback_default'
        ? props.configuredDefault?.resolvedDefaultModel || engineMeta?.resolvedDefaultModel
        : undefined;
  const id = model.startsWith('@')
    ? (aliases?.[model.slice(1)] ?? (preview ? target : undefined))
    : model || target;
  const group = findGroup(catalog, id);
  const caps = group?.capabilities;
  const currentVariant =
    group?.variants.find((v) => v.id === id) ??
    (preview && target ? group?.variants.find((v) => v.id === target) : undefined);
  const activeEffort = value.reasoningEffort ?? currentVariant?.reasoningEffort ?? preview?.reasoningEffort;
  const fastModes = getFastModesForEffort(group, activeEffort, engine);
  const allowInheritEffort =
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
          if (res.ok) setResult({ model: requestValue.model ?? '', agent: agentRef, config: res.value });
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
  const effectiveFast =
    value.fast && value.fast !== 'inherit'
      ? value.fast
      : (preview?.fast ?? currentVariant?.fast ?? (!model ? inherited?.fast : undefined));
  const effectiveFastOn = effectiveFast === 'on';
  const fastOnlyOn = fastModes.length === 1 && fastModes[0] === 'on';
  const effortControl = caps?.reasoningEfforts?.length ? (
    <select
      aria-label="推理等级"
      title={'推理等级 · ' + (value.reasoningEffort ? effortName(value.reasoningEffort) : '继承')}
      data-testid={props.testId ? `${props.testId}-effort` : undefined}
      disabled={disabled}
      value={value.reasoningEffort ?? (!allowInheritEffort ? (currentVariant?.reasoningEffort ?? '') : '')}
      onChange={(e) => {
        const nextEffort = e.target.value || undefined;
        if (isEncodedVariantEngine(engine)) {
          const res = applyEffortChange({
            current: value,
            nextEffort,
            group,
            engine,
            ...(currentVariant?.reasoningEffort ? { fallbackEffort: currentVariant.reasoningEffort } : {}),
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
  ) : undefined;
  const fastState = fastOnlyOn
    ? '仅高速变体'
    : value.fast === 'on'
      ? '已开启'
      : value.fast === 'off'
        ? '已关闭'
        : `继承（${effectiveFastOn ? '开启' : '关闭'}）`;
  const fastControl = fastModes.length ? (
    <input
      type="checkbox"
      role="switch"
      aria-label="高速模式"
      data-testid={props.testId ? `${props.testId}-fast` : undefined}
      title={'高速模式 · ' + fastState + '，开启会增加额度消耗'}
      aria-checked={fastOnlyOn || effectiveFastOn}
      disabled={disabled || fastOnlyOn}
      checked={fastOnlyOn || effectiveFastOn}
      onChange={(e) => {
        setNotice(e.target.checked ? '高速模式会增加额度消耗' : '');
        onChange(
          applyFastChange({ current: value, nextFast: e.target.checked ? 'on' : 'off', group, engine }),
        );
      }}
    />
  ) : undefined;
  const capacityFields = (
    <div className="model-fields">
      {windowCap && (
        <div className="col">
          上下文容量
          {windowCap.kind === 'configurable' && (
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
  const effective = preview ?? (!model ? inherited : undefined);
  const effectiveCompact = value.autoCompact ?? effective?.autoCompact;
  const effort = activeEffort ?? effective?.reasoningEffort;
  const limit =
    value.contextWindow ??
    effective?.contextWindow ??
    currentVariant?.contextWindow ??
    (windowCap?.kind === 'readonly' ? windowCap.value : windowCap?.defaultValue);
  const shown: ModelConfig = {
    ...(id ? { model: id } : {}),
    ...(effort ? { reasoningEffort: effort } : {}),
    ...(effectiveCompact ? { autoCompact: effectiveCompact } : {}),
    ...(limit ? { contextWindow: limit } : {}),
    ...(fastOnlyOn ? { fast: 'on' } : effectiveFast ? { fast: effectiveFast } : {}),
  };
  return (
    <div className="model-field" style={props.style}>
      <div className={props.showLabel ? 'assistant-model-field' : 'mb-trigger-row'}>
        {props.showLabel && <span>默认模型</span>}
        <ModelBadge
          engine={engine}
          config={shown}
          label={
            model.startsWith('@')
              ? model
              : id ||
                model ||
                props.placeholder ||
                (resolved?.target.kind === 'cli_default' ? '引擎自选' : '继承默认')
          }
          hint={[
            !model && buildDefaultOptionLabel(props.placeholder, props.configuredDefault, engineMeta),
            catalog && catalogLabel(catalog, false),
            model && catalog && !group && '目录未收录',
            fastControl && '高速模式 · ' + fastState,
          ]
            .filter(Boolean)
            .join(' · ')}
          controls={{
            engine: engineSelect,
            model: (content) => (
              <button
                type="button"
                className="mb-part mb-trigger"
                data-testid={props.testId}
                disabled={disabled}
                aria-expanded={menu?.kind === 'model'}
                aria-controls={menu?.kind === 'model' ? popoverId : undefined}
                aria-invalid={!!problem && !localProblem}
                aria-label={'选择模型 · ' + (describeModel(shown) || model || '继承默认')}
                onClick={(e) => toggle('model', e.currentTarget)}
              >
                {content}
              </button>
            ),
            fast: fastControl,
            effort: effortControl,
            capacity:
              windowCap?.kind === 'configurable' || compact
                ? (content) => (
                    <button
                      type="button"
                      className="mb-part mb-capacity"
                      aria-invalid={!!localProblem}
                      aria-label="配置上下文容量与自动压缩"
                      title="上下文容量与自动压缩"
                      data-testid={props.testId ? props.testId + '-capacity' : undefined}
                      disabled={disabled}
                      aria-expanded={menu?.kind === 'capacity'}
                      aria-controls={menu?.kind === 'capacity' ? popoverId : undefined}
                      onClick={(e) => toggle('capacity', e.currentTarget)}
                    >
                      {content}
                    </button>
                  )
                : undefined,
          }}
        />
      </div>
      {menu && !disabled && (
        <ModelMenu target={menu} id={popoverId} onDismiss={dismiss}>
          {menu.kind === 'model' ? (
            <>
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
                onChange={(next, manual) => {
                  const targetGroup = findGroup(
                    catalog,
                    next.startsWith('@') ? aliases?.[next.slice(1)] : next,
                  );
                  const res = resolveGroupChange({
                    current: value,
                    selectedId: next,
                    ...(targetGroup ? { group: targetGroup } : {}),
                    ...(!manual && engine ? { engine } : {}),
                  });
                  setNotice(res.resetIncompatible ? '已重置不兼容参数' : '');
                  onChange(res.next);
                  dismiss();
                  menu.anchor.focus({ preventScroll: true });
                }}
              />
              {fastControl && !fastOnlyOn && (value.fast === 'on' || value.fast === 'off') && (
                <button
                  type="button"
                  className="mb-reset"
                  data-testid={props.testId ? props.testId + '-fast-reset' : undefined}
                  onClick={() => {
                    setNotice('');
                    onChange(applyFastChange({ current: value, nextFast: undefined, group, engine }));
                    dismiss();
                    menu.anchor.focus({ preventScroll: true });
                  }}
                >
                  高速模式 · 恢复继承
                </button>
              )}
            </>
          ) : (
            <>
              {capacityFields}
              {problem && <small className="notice-banner error">{problem}</small>}
              <button
                type="button"
                className="mb-reset"
                onClick={() => {
                  dismiss();
                  menu.anchor.focus({ preventScroll: true });
                }}
              >
                完成
              </button>
            </>
          )}
        </ModelMenu>
      )}
      {notice && !problem && <small role="status">{notice}</small>}
      {problem && menu?.kind !== 'capacity' && (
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
