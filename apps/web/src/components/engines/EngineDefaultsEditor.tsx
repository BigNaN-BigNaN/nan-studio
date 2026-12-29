import type { RemoteStudioClient } from '@nan-studio/client';
import type {
  EngineId,
  EngineSettingsEntry,
  EngineStatus,
  ResolvedEngineDefaults,
  SettingsConfig,
} from '@nan-studio/protocol';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ModelBadge } from './ModelBadge.js';
import { ModelConfigField, sameModel } from './ModelSelect.js';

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
  readonly onDirty: (value: boolean) => void;
  readonly onVerified: () => void;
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
  onDirty,
  onVerified,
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

  const [receipt, setReceipt] = useState('');
  const [pendingRead, setPendingRead] = useState<EngineSettingsEntry>();
  const original = useRef(settingsEtag);
  const stored = engineSettings?.defaultModelConfig ?? (rawDefaultModel ? { model: rawDefaultModel } : {});
  const dirty = !!draft && !sameModel(draft, stored);
  useEffect(() => {
    onDirty(dirty || !!pendingRead);
    if (!dirty) original.current = settingsEtag;
  }, [dirty, pendingRead, settingsEtag, onDirty]);
  async function verify(next: EngineSettingsEntry) {
    const r = await client.getConfigSnapshot();
    if (!r.ok) {
      setPendingRead(next);
      setErrorMsg('无法读回配置，请在连接恢复后重新核对。');
      return false;
    }
    const got = r.value.settings.engines[engineId];
    const expected = next.defaultModelConfig ?? {};
    if (
      !sameModel(got?.defaultModelConfig ?? {}, expected) ||
      got?.defaultModel !== next.defaultModel ||
      Object.keys(got?.aliases ?? {}).length !== Object.keys(next.aliases ?? {}).length ||
      Object.entries(next.aliases ?? {}).some(([name, value]) => got?.aliases?.[name] !== value)
    ) {
      setPendingRead(undefined);
      setErrorMsg('配置已变化，请核对最新值后重新编辑');
      await onSaved();
      return false;
    }
    setPendingRead(undefined);
    setErrorMsg(null);
    await onSaved();
    return true;
  }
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
        original.current,
      );
      if (!res.ok) {
        if (res.error.code === 'CONFIG_CONFLICT') await onSaved();
        setErrorMsg(
          res.error.code === 'STORE_UNAVAILABLE'
            ? '保存失败，请检查连接后重试。'
            : res.error.code === 'CONFIG_CONFLICT'
              ? '设置已在其他位置更新，草稿已保留。请对照当前值，取消后重新填写。'
              : res.error.code === 'FORBIDDEN'
                ? '无权修改该引擎的默认配置。'
                : res.error.message,
        );
        return false;
      }
      if (!(await verify(nextEntry))) return false;
      if (!draft) onStatus?.(okMsg);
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
    if (ok) {
      setReceipt(
        '已保存 · ' +
          (trimmed || '继承') +
          (nextConfig.contextWindow ? ' · 容量 ' + nextConfig.contextWindow : ''),
      );
      setDraft(undefined);
      onVerified();
    }
  };

  const confirmAlias = (name: string) =>
    window.confirm(
      '修改或删除 @' +
        name +
        ' 将影响' +
        (rawDefaultModel === '@' + name ? '当前默认和' : '') +
        '引用它的任务，其他引用范围尚未核实。可重新添加原映射恢复。是否继续？',
    );
  const handleDeleteAlias = async (name: string) => {
    if (!confirmAlias(name)) return;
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
    if (cleanName !== editingOriginalName && Object.hasOwn(aliases, cleanName)) {
      setErrorMsg('假名已存在，请更换名称');
      return;
    }
    if (
      editingOriginalName &&
      (editingOriginalName !== cleanName || aliases[cleanName] !== cleanTarget) &&
      !confirmAlias(editingOriginalName)
    )
      return;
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
        <span style={{ fontWeight: 600, fontSize: 12 }}>当前默认</span>
        {resolvedDefaults?.error ? (
          <span className="pill red" data-testid={`engine-default-status-${engineId}`}>
            异常：{resolvedDefaults.error.code}
          </span>
        ) : resolvedDefaults && resolvedDefaults.source !== 'fallback_default' ? (
          <span data-testid={`engine-default-status-${engineId}`}>
            {resolvedDefaults.source === 'global_default'
              ? '全局兜底'
              : resolvedDefaults.aliasName
                ? '@' + resolvedDefaults.aliasName + ' →'
                : '已设'}{' '}
            <ModelBadge
              engine={engineId}
              config={resolvedDefaults.source === 'engine_default' ? stored : undefined}
              model={resolvedDefaults.resolvedDefaultModel}
            />
          </span>
        ) : (
          <span className="pill yellow" data-testid={`engine-default-status-${engineId}`}>
            未配置，由引擎选择
          </span>
        )}
      </div>

      <div className="row global-model-row" style={{ gap: 6 }}>
        <ModelConfigField
          engineId={engineId}
          onInvalidChange={setInvalid}
          testId={`engine-default-model-${engineId}`}
          {...(engineMeta ? { engineMeta } : {})}
          aliases={aliases}
          {...(resolvedDefaults ? { configuredDefault: resolvedDefaults } : {})}
          value={
            draft ?? engineSettings?.defaultModelConfig ?? (rawDefaultModel ? { model: rawDefaultModel } : {})
          }
          previewLayer="engine"
          disabled={saving || !!pendingRead}
          placeholder="继承全局默认"
          onChange={(v) => {
            setReceipt('');
            setErrorMsg(null);
            setDraft(v);
          }}
          {...(onRefreshModels ? { onRefreshModels, refreshing: refreshingModels } : {})}
        />
        <div className="model-save row">
          {dirty && stored.contextWindow !== undefined && <small>当前容量 {stored.contextWindow}</small>}
          <small role="status" style={{ flex: 1 }}>
            {saving
              ? '保存中…'
              : pendingRead
                ? '已提交，待核对'
                : dirty
                  ? '未保存 · 仅修改 ' + engineId + ' 默认值'
                  : receipt}
          </small>
          {dirty && !pendingRead && (
            <button
              type="button"
              disabled={saving || !!pendingRead}
              onClick={() => {
                setDraft(undefined);
                setErrorMsg(null);
              }}
            >
              取消
            </button>
          )}
          {pendingRead ? (
            <button
              type="button"
              disabled={saving}
              onClick={async () => {
                if (saving) return;
                setSaving(true);
                try {
                  if (await verify(pendingRead)) {
                    setDraft(undefined);
                    setReceipt(
                      '已保存 · ' +
                        (pendingRead.defaultModel ?? '继承') +
                        (pendingRead.defaultModelConfig?.contextWindow
                          ? ' · 容量 ' + pendingRead.defaultModelConfig.contextWindow
                          : ''),
                    );
                    onVerified();
                  }
                } finally {
                  setSaving(false);
                }
              }}
            >
              重新核对
            </button>
          ) : (
            <button
              type="button"
              className="primary"
              data-save-current
              disabled={saving || invalid || !dirty || !!pendingRead}
              onClick={() => draft && void handleDefaultModelChange(draft)}
            >
              保存默认
            </button>
          )}
        </div>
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
          {!!aliasEntries.length && (
            <span className="muted" style={{ fontSize: 11.5 }}>
              假名表（{aliasEntries.length}）
            </span>
          )}
          <button
            type="button"
            data-testid={`engine-alias-add-btn-${engineId}`}
            disabled={saving || !!pendingRead}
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

        {aliasEntries.length > 0 && (
          <details>
            <summary>管理假名</summary>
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
                      title={isDefault ? '当前引擎默认假名' : `将 @${name} 填入当前草稿`}
                      disabled={saving || !!pendingRead}
                      onClick={() => {
                        setDraft({ ...stored, model: '@' + name });
                        setReceipt('');
                      }}
                    >
                      {isDefault ? '当前默认' : '设为默认'}
                    </button>
                    <span className="mono engine-alias-name">@{name}</span>
                    <span className="muted">→</span>
                    <span className="mono engine-alias-target" title={target}>
                      <ModelBadge engine={engineId} model={target} compact />
                    </span>
                    <div className="row" style={{ gap: 4, flexWrap: 'nowrap' }}>
                      <button
                        type="button"
                        data-testid={`engine-alias-edit-${engineId}-${name}`}
                        disabled={saving || !!pendingRead}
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
                        disabled={saving || !!pendingRead}
                        onClick={() => void handleDeleteAlias(name)}
                      >
                        删除
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </details>
        )}

        {formOpen && (
          <div className="engine-alias-form col" data-testid={`engine-alias-form-${engineId}`}>
            <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
              假名 @
              <input
                className="mono"
                style={{ width: 110 }}
                data-testid={`engine-alias-name-input-${engineId}`}
                aria-label="假名名称"
                placeholder="假名 (如 fast)"
                value={aliasNameInput}
                disabled={saving || !!pendingRead}
                onChange={(e) => setAliasNameInput(e.target.value)}
              />
              <span className="muted">→</span>
              <input
                className="mono"
                style={{ flex: 1, minWidth: 140 }}
                list={datalistId}
                data-testid={`engine-alias-target-input-${engineId}`}
                aria-label="目标模型"
                placeholder="目标具体模型 ID"
                value={aliasTargetInput}
                disabled={saving || !!pendingRead}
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
                disabled={saving || !!pendingRead}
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
                disabled={saving || !!pendingRead}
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
