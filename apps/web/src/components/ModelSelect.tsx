import type { EngineModelOption, EngineStatus, ResolvedEngineDefaults } from '@nan-studio/protocol';
import { type CSSProperties, useMemo, useState } from 'react';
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
    return '默认模型（未配置，兜底 default）';
  }
  return `默认模型（${engineMeta?.defaultModel || '兜底 default'}）`;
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
  const options: readonly EngineModelOption[] = useMemo(() => {
    if (engineMeta?.modelOptions && engineMeta.modelOptions.length > 0) {
      return engineMeta.modelOptions;
    }
    return (engineMeta?.models ?? []).map((id) => ({ id, label: id }));
  }, [engineMeta]);

  const aliasEntries = useMemo(() => Object.entries(aliases ?? {}), [aliases]);
  const [customMode, setCustomMode] = useState(false);
  const [draftValue, setDraftValue] = useState(value);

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
    <div className="row" style={{ gap: 6, minWidth: 0, ...style }}>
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
          onChange(next);
        }}
      >
        <option value="">{defaultLabel}</option>

        {aliasEntries.length > 0 && (
          <optgroup label="配置假名">
            {aliasEntries.map(([name, target]) => (
              <option key={`alias-${name}`} value={`@${name}`}>
                ✦ {name} → {target}
              </option>
            ))}
          </optgroup>
        )}

        {options.length > 0 && (
          <optgroup label="已探测模型">
            {options.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label !== m.id ? `${m.label} (${m.id})` : m.id}
              </option>
            ))}
          </optgroup>
        )}

        {!matchesKnown && value && <option value={value}>{value}</option>}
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
