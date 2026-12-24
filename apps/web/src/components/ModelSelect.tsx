import type { ModelCatalog, ModelConfig, ModelGroup, ResolvedModelConfig } from '@nan-studio/protocol';
import { useEffect } from 'react';
import './modelFields.css';
import type { EngineModelOption, EngineStatus, ResolvedEngineDefaults } from '@nan-studio/protocol';
import { type CSSProperties, useMemo, useState } from 'react';
import { useStudio } from '../studio/StudioContext.js';
import { IconRefresh } from './Icons.js';

export interface ModelSelectProps {
  readonly engineMeta?: EngineStatus;
  readonly aliases?: Readonly<Record<string, string>>;
  readonly configuredDefault?: ResolvedEngineDefaults;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly commitMode?: 'change' | 'confirm';
  readonly disabled?: boolean;
  readonly testId?: string;
  readonly onRefreshModels?: () => void;
  readonly refreshing?: boolean;
  readonly placeholder?: string;
  readonly style?: CSSProperties;
}

const CUSTOM_SENTINEL = '__custom__';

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
  commitMode = 'change',
  disabled = false,
  testId,
  onRefreshModels,
  refreshing = false,
  placeholder,
  style,
}: ModelSelectProps) {
  const [query, setQuery] = useState('');
  const options: readonly EngineModelOption[] = useMemo(() => {
    if (engineMeta?.catalog?.groups.length) {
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
  }, [engineMeta]);

  const visible = options.filter(
    (m) => [m.id, m.label].join(' ').toLowerCase().includes(query.toLowerCase()) || m.id === value,
  );
  const aliasEntries = useMemo(() => Object.entries(aliases ?? {}), [aliases]);
  const [customMode, setCustomMode] = useState(false);
  const [draftValue, setDraftValue] = useState(value);

  const visibleOptions = new Map(visible.map((m) => [m.id, m.label]));
  const matchesKnown =
    !value || options.some((m) => m.id === value) || aliasEntries.some(([name]) => `@${name}` === value);

  const defaultLabel = buildDefaultOptionLabel(placeholder, configuredDefault, engineMeta);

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

  return (
    <div className="row model-picker-row" style={{ gap: 6, minWidth: 0, ...style }}>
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
        disabled={disabled}
        value={value}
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

        {engineMeta?.catalog?.groups.length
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

        {!matchesKnown && value && <option value={value}>{value}（目录未收录）</option>}
        <option value={CUSTOM_SENTINEL}>自定义输入模型 ID…</option>
      </select>

      {onRefreshModels && (
        <button
          type="button"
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

export function catalogLabel(catalog: ModelCatalog) {
  const { source, recommendedModel, configuredDefault, effectiveDefault } = catalog;
  return [
    source.kind === 'cache' ? '本地缓存' : '',
    { builtin: '内置回退目录，可刷新重试', dynamic: '动态目录', help: '帮助声明' }[source.origin],
    recommendedModel && `推荐 ${recommendedModel}`,
    configuredDefault && `已配置 ${describeModel(configuredDefault)}`,
    `默认使用 ${describeModel(effectiveDefault)}`,
  ]
    .filter(Boolean)
    .join(' · ');
}

export function findGroup(catalog: ModelCatalog | undefined, id: string | undefined) {
  return catalog?.groups.find((g) => g.id === id || g.variants.some((v) => v.id === id));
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
  onInvalidChange?: (invalid: boolean) => void;
}

export function ModelConfigField({
  value,
  onChange,
  full,
  workspaceId,
  agentRef,
  nodeOverride,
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
  const workspace = workspaceId ?? activeWorkspaceId;

  useEffect(() => {
    setPreview(undefined);
    setValidated(undefined);
    setError('');
    if (!engine || disabled) return;
    let stale = false;
    const timer = window.setTimeout(() => {
      void client
        .previewModelConfig({
          engine,
          ...(workspace ? { workspaceId: workspace as import('@nan-studio/protocol').WorkspaceId } : {}),
          ...(agentRef ? { agentRef } : {}),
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
  }, [engine, client, workspace, agentRef, requestValue, disabled, nodeOverride]);
  const pending = Boolean(
    engine && !error && !disabled && Object.keys(value).length && requestValue !== validated,
  );
  const resolved = preview ?? inherited;
  const target = resolved?.target.kind === 'model' ? resolved.target.id : undefined;
  const id = model.startsWith('@')
    ? (aliases?.[model.slice(1)] ?? (preview ? target : undefined))
    : model || target;
  const group = findGroup(catalog, id);
  const caps = group?.capabilities;
  const windowCap = caps?.contextWindow;
  const compact = caps?.autoCompact;
  const threshold = value.autoCompact?.kind === 'tokens' ? value.autoCompact.tokens : undefined;
  const problem =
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
        : error;
  useEffect(() => {
    onInvalidChange?.(!!problem || pending);
  }, [onInvalidChange, problem, pending]);
  function update(patch: Partial<{ [K in keyof ModelConfig]: ModelConfig[K] | undefined }>) {
    const next = { ...value, ...patch };
    for (const k of Object.keys(next) as (keyof ModelConfig)[]) if (next[k] === undefined) delete next[k];
    onChange(next as ModelConfig);
  }
  const advanced = (
    <div className="model-fields">
      {!!caps?.reasoningEfforts?.length && (
        <label>
          推理等级
          <select
            value={value.reasoningEffort ?? ''}
            onChange={(e) => update({ reasoningEffort: e.target.value || undefined })}
          >
            <option value="">继承</option>
            {caps.reasoningEfforts.map((v) => (
              <option key={v} value={v}>
                {effortName(v)}
              </option>
            ))}
          </select>
        </label>
      )}
      {caps?.fast && (
        <label>
          高速模式
          <select
            value={value.fast ?? 'inherit'}
            onChange={(e) =>
              update({
                fast: e.target.value === 'inherit' ? undefined : e.target.value === 'on' ? 'on' : 'off',
              })
            }
          >
            <option value="inherit">继承</option>
            {caps.fast.modes.map((m) => (
              <option key={m} value={m}>
                {m === 'on' ? '开启' : '关闭'}
              </option>
            ))}
          </select>
        </label>
      )}
      {windowCap && (
        <div className="col">
          上下文容量
          {windowCap.kind === 'readonly' ? (
            <span>{windowCap.value}（只读）</span>
          ) : (
            <input
              type="number"
              aria-label="上下文容量"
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
          const nextValue = changeModel(
            value,
            next,
            findGroup(catalog, next.startsWith('@') ? aliases?.[next.slice(1)] : next),
          );
          setNotice(
            Object.keys(value).some((k) => k !== 'model' && !(k in nextValue)) ? '已重置不兼容参数' : '',
          );
          onChange(nextValue);
        }}
      />
      {catalog && (
        <small className="muted">
          {full
            ? catalogLabel(catalog)
            : catalog.source.origin === 'builtin'
              ? '当前为内置回退目录，可刷新重试'
              : null}
          {model && !group ? ' · 目录未收录' : ''}
        </small>
      )}
      {preview && (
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
        </small>
      )}
      {caps &&
        Object.keys(caps).length > 0 &&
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
      {(value.fast === 'on' || ((!value.fast || value.fast === 'inherit') && preview?.fast === 'on')) && (
        <small>高速模式可提高响应速度，并增加额度消耗。</small>
      )}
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
