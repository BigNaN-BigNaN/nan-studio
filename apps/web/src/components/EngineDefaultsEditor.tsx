import type { RemoteStudioClient } from '@nan-studio/client';
import type {
  EngineId,
  EngineSettingsEntry,
  EngineStatus,
  ResolvedEngineDefaults,
  SettingsConfig,
} from '@nan-studio/protocol';
import { useMemo, useState } from 'react';
import { ModelConfigField } from './ModelSelect.js';

export interface EngineDefaultsEditorProps {
  readonly client: RemoteStudioClient;
  readonly engineId: EngineId;
  readonly engineMeta?: EngineStatus;
  readonly engineSettings?: EngineSettingsEntry;
  readonly resolvedDefaults?: ResolvedEngineDefaults;
  readonly settings: SettingsConfig;
  readonly settingsEtag: string;
  readonly refreshingModels?: boolean;
  readonly onRefreshModels?: () => void;
  readonly onStatus?: (msg: string) => void;
  readonly onSaved: () => Promise<void>;
}

const VALID_ALIAS_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

export function EngineDefaultsEditor({
  client,
  engineId,
  engineMeta,
  engineSettings,
  resolvedDefaults,
  settings,
  settingsEtag,
  refreshingModels = false,
  onRefreshModels,
  onStatus,
  onSaved,
}: EngineDefaultsEditorProps) {
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [editingOriginalName, setEditingOriginalName] = useState<string | null>(null);
  const [aliasNameInput, setAliasNameInput] = useState('');
  const [aliasTargetInput, setAliasTargetInput] = useState('');

  const aliases = useMemo(() => engineSettings?.aliases ?? {}, [engineSettings]);
  const aliasEntries = useMemo(() => Object.entries(aliases), [aliases]);
  const modelOptions = useMemo(() => {
    if (engineMeta?.modelOptions && engineMeta.modelOptions.length > 0) {
      return engineMeta.modelOptions;
    }
    return (engineMeta?.models ?? []).map((id) => ({ id, label: id }));
  }, [engineMeta]);

  const [draft, setDraft] = useState<import('@nan-studio/protocol').ModelConfig>();
  const [invalid, setInvalid] = useState(false);
  const rawDefaultModel = engineSettings?.defaultModelConfig?.model ?? engineSettings?.defaultModel ?? '';

  const persistSettings = async (nextEntry: EngineSettingsEntry, okMsg: string): Promise<boolean> => {
    setSaving(true);
    setErrorMsg(null);
    try {
      const nextSettings: SettingsConfig = {
        ...settings,
        engines: {
          ...settings.engines,
          [engineId]: nextEntry,
        },
      };
      const res = await client.putConfig(
        'settings',
        'settings',
        JSON.stringify(nextSettings, null, 2),
        settingsEtag,
      );
      if (!res.ok) {
        setErrorMsg(`保存失败（${res.error.code}）：${res.error.message}`);
        return false;
      }
      onStatus?.(okMsg);
      await onSaved();
      return true;
    } finally {
      setSaving(false);
    }
  };

  const handleDefaultModelChange = async (nextConfig: import('@nan-studio/protocol').ModelConfig) => {
    const nextVal = nextConfig.model ?? '';
    const trimmed = nextVal.trim();
    if (trimmed.startsWith('alias:')) {
      setErrorMsg('不支持旧版 "alias:" 语法，请使用 "@假名" 或具体模型 ID。');
      return;
    }
    if (trimmed.startsWith('@')) {
      const name = trimmed.slice(1).trim();
      if (!name || !aliases[name]) {
        setErrorMsg(`假名 "${trimmed}" 未在当前引擎假名表中定义，请先添加假名后再设为默认。`);
        return;
      }
    }
    const nextEntry: EngineSettingsEntry = {
      ...(engineSettings?.aliases ? { aliases: engineSettings.aliases } : {}),
      ...(engineSettings?.provider ? { provider: engineSettings.provider } : {}),
      ...(trimmed ? { defaultModel: trimmed } : {}),
      ...(Object.keys(nextConfig).length ? { defaultModelConfig: nextConfig } : {}),
    };
    const ok = await persistSettings(
      nextEntry,
      trimmed ? `已更新 ${engineId} 默认模型为 ${trimmed}` : `已清除 ${engineId} 引擎默认模型`,
    );
    if (ok) setDraft(undefined);
  };

  const handleStarAlias = async (name: string) => {
    const nextDefault = `@${name}`;
    const nextEntry: EngineSettingsEntry = {
      ...(engineSettings?.aliases ? { aliases: engineSettings.aliases } : {}),
      ...(engineSettings?.provider ? { provider: engineSettings.provider } : {}),
      defaultModel: nextDefault,
      defaultModelConfig: { model: nextDefault },
    };
    await persistSettings(nextEntry, `已将 ${engineId} 默认模型设为 ${nextDefault}`);
  };

  const handleDeleteAlias = async (name: string) => {
    const nextAliases: Record<string, string> = { ...aliases };
    delete nextAliases[name];
    // Never silently rewrite defaultModel when deleting an alias
    const nextEntry: EngineSettingsEntry = {
      ...(engineSettings?.defaultModelConfig
        ? { defaultModelConfig: engineSettings.defaultModelConfig }
        : {}),
      ...(engineSettings?.defaultModel !== undefined ? { defaultModel: engineSettings.defaultModel } : {}),
      ...(engineSettings?.provider ? { provider: engineSettings.provider } : {}),
      aliases: nextAliases,
    };
    await persistSettings(nextEntry, `已删除 ${engineId} 假名 @${name}`);
  };

  const handleSaveAlias = async () => {
    const cleanName = aliasNameInput.trim();
    const cleanTarget = aliasTargetInput.trim();
    if (!cleanName) {
      setErrorMsg('假名名称不能为空。');
      return;
    }
    if (cleanName.startsWith('alias:')) {
      setErrorMsg('假名名称不能使用旧版 "alias:" 前缀。');
      return;
    }
    if (cleanName.startsWith('@') || !VALID_ALIAS_RE.test(cleanName)) {
      setErrorMsg('假名名称不要包含 "@"，仅支持字母、数字、点、下划线与连字符。');
      return;
    }
    if (!cleanTarget) {
      setErrorMsg('目标模型 ID 不能为空。');
      return;
    }
    if (cleanTarget.startsWith('@')) {
      setErrorMsg('假名目标不能再指向 "@假名"（仅支持一跳解析）。');
      return;
    }
    if (cleanTarget.startsWith('alias:')) {
      setErrorMsg('假名目标不能使用旧版 "alias:" 语法。');
      return;
    }

    const nextAliases: Record<string, string> = { ...aliases };
    if (editingOriginalName && editingOriginalName !== cleanName) {
      delete nextAliases[editingOriginalName];
    }
    nextAliases[cleanName] = cleanTarget;

    const nextEntry: EngineSettingsEntry = {
      ...(engineSettings?.defaultModelConfig
        ? { defaultModelConfig: engineSettings.defaultModelConfig }
        : {}),
      ...(engineSettings?.defaultModel !== undefined ? { defaultModel: engineSettings.defaultModel } : {}),
      ...(engineSettings?.provider ? { provider: engineSettings.provider } : {}),
      aliases: nextAliases,
    };
    const ok = await persistSettings(nextEntry, `已保存 ${engineId} 假名 @${cleanName} → ${cleanTarget}`);
    if (ok) {
      setFormOpen(false);
      setEditingOriginalName(null);
      setAliasNameInput('');
      setAliasTargetInput('');
    }
  };

  const datalistId = `engine-models-datalist-${engineId}`;

  return (
    <div className="engine-defaults-box col" data-testid={`engine-defaults-${engineId}`}>
      <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 6 }}>
        <span style={{ fontWeight: 600, fontSize: 12 }}>默认模型与假名表</span>
        {resolvedDefaults?.error ? (
          <span className="pill red" data-testid={`engine-default-status-${engineId}`}>
            异常：{resolvedDefaults.error.code}
          </span>
        ) : resolvedDefaults?.source === 'engine_default' ? (
          <span className="pill green" data-testid={`engine-default-status-${engineId}`}>
            {resolvedDefaults.aliasName
              ? `✦ ${resolvedDefaults.aliasName} → ${resolvedDefaults.resolvedDefaultModel}`
              : `已设：${resolvedDefaults.resolvedDefaultModel}`}
          </span>
        ) : resolvedDefaults?.source === 'global_default' ? (
          <span className="pill accent" data-testid={`engine-default-status-${engineId}`}>
            全局兜底：{resolvedDefaults.resolvedDefaultModel}
          </span>
        ) : (
          <span className="pill yellow" data-testid={`engine-default-status-${engineId}`}>
            未配置，由引擎选择
          </span>
        )}
      </div>

      <div className="row global-model-row" style={{ gap: 6 }}>
        <ModelConfigField
          full
          variantMode="grouped"
          onInvalidChange={setInvalid}
          testId={`engine-default-model-${engineId}`}
          style={{ flex: 1 }}
          {...(engineMeta ? { engineMeta } : {})}
          aliases={aliases}
          {...(resolvedDefaults ? { configuredDefault: resolvedDefaults } : {})}
          value={
            draft ?? engineSettings?.defaultModelConfig ?? (rawDefaultModel ? { model: rawDefaultModel } : {})
          }
          commitMode="confirm"
          disabled={saving}
          placeholder="继承全局默认"
          onChange={setDraft}
          {...(onRefreshModels ? { onRefreshModels, refreshing: refreshingModels } : {})}
        />
        {draft && (
          <button
            type="button"
            disabled={saving || invalid}
            onClick={() => void handleDefaultModelChange(draft)}
          >
            保存默认
          </button>
        )}
      </div>

      {resolvedDefaults?.error && (
        <div className="notice-banner error" style={{ padding: '6px 9px', fontSize: 12 }}>
          默认模型解析失败（{resolvedDefaults.error.code}）：{resolvedDefaults.error.message}
        </div>
      )}

      {errorMsg && (
        <div className="notice-banner error" style={{ padding: '6px 9px', fontSize: 12 }}>
          {errorMsg}
        </div>
      )}

      {/* Aliases Table */}
      <div className="col" style={{ gap: 6 }}>
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <span className="muted" style={{ fontSize: 11.5 }}>
            假名表（{aliasEntries.length}）
          </span>
          <button
            type="button"
            data-testid={`engine-alias-add-btn-${engineId}`}
            disabled={saving}
            onClick={() => {
              setErrorMsg(null);
              setEditingOriginalName(null);
              setAliasNameInput('');
              setAliasTargetInput(modelOptions[0]?.id ?? '');
              setFormOpen((p) => (editingOriginalName ? true : !p));
            }}
          >
            + 新增假名
          </button>
        </div>

        {aliasEntries.length === 0 ? (
          <div className="muted" style={{ fontSize: 11.5 }}>
            暂无假名。建议先登录并刷新模型，再点击「+ 新增假名」（如 <span className="mono">fast</span> /{' '}
            <span className="mono">deep</span>）。
          </div>
        ) : (
          <div className="engine-alias-list col" style={{ gap: 4 }}>
            {aliasEntries.map(([name, target]) => {
              const isDefault = rawDefaultModel === `@${name}`;
              return (
                <div
                  key={name}
                  className={`engine-alias-row ${isDefault ? 'is-default' : ''}`}
                  data-testid={`engine-alias-row-${engineId}-${name}`}
                >
                  <button
                    type="button"
                    className={`engine-alias-star ${isDefault ? 'active' : ''}`}
                    data-testid={`engine-alias-star-${engineId}-${name}`}
                    title={isDefault ? '当前引擎默认假名' : `设为默认（defaultModel=@${name}）`}
                    disabled={saving}
                    onClick={() => void handleStarAlias(name)}
                  >
                    {isDefault ? '★' : '☆'}
                  </button>
                  <span className="mono engine-alias-name">@{name}</span>
                  <span className="muted">→</span>
                  <span className="mono engine-alias-target" title={target}>
                    {target}
                  </span>
                  <div className="row" style={{ gap: 4, flexWrap: 'nowrap' }}>
                    <button
                      type="button"
                      data-testid={`engine-alias-edit-${engineId}-${name}`}
                      disabled={saving}
                      onClick={() => {
                        setErrorMsg(null);
                        setEditingOriginalName(name);
                        setAliasNameInput(name);
                        setAliasTargetInput(target);
                        setFormOpen(true);
                      }}
                    >
                      编辑
                    </button>
                    <button
                      type="button"
                      className="danger"
                      data-testid={`engine-alias-rm-${engineId}-${name}`}
                      disabled={saving}
                      onClick={() => void handleDeleteAlias(name)}
                    >
                      删除
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {formOpen && (
          <div className="engine-alias-form col" data-testid={`engine-alias-form-${engineId}`}>
            <div className="row" style={{ gap: 6 }}>
              <input
                className="mono"
                style={{ width: 110 }}
                data-testid={`engine-alias-name-input-${engineId}`}
                placeholder="假名 (如 fast)"
                value={aliasNameInput}
                disabled={saving}
                onChange={(e) => setAliasNameInput(e.target.value)}
              />
              <span className="muted">→</span>
              <input
                className="mono"
                style={{ flex: 1, minWidth: 140 }}
                list={datalistId}
                data-testid={`engine-alias-target-input-${engineId}`}
                placeholder="目标具体模型 ID"
                value={aliasTargetInput}
                disabled={saving}
                onChange={(e) => setAliasTargetInput(e.target.value)}
              />
              <datalist id={datalistId}>
                {modelOptions.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label !== m.id ? m.label : m.id}
                  </option>
                ))}
              </datalist>
            </div>
            <div className="row" style={{ justifyContent: 'flex-end', gap: 6 }}>
              <button
                type="button"
                disabled={saving}
                onClick={() => {
                  setFormOpen(false);
                  setEditingOriginalName(null);
                  setErrorMsg(null);
                }}
              >
                取消
              </button>
              <button
                type="button"
                className="btn-amber-solid"
                data-testid={`engine-alias-save-btn-${engineId}`}
                disabled={saving}
                onClick={() => void handleSaveAlias()}
              >
                {saving ? '保存中…' : editingOriginalName ? '保存修改' : '添加假名'}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
