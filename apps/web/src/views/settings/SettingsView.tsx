import { ModelBadge } from '../../components/engines/ModelBadge.js';
import { sameModel } from '../../components/engines/ModelSelect.js';
import './engineSettings.css';
import {
  type CliJob,
  type CliToolAction,
  type CodebuddyApiKeyEnv,
  type CodebuddyLoginMethod,
  type EngineAuthStatus,
  type EngineId,
  type EngineStatus,
  EXTERNAL_CLI_ENGINES,
  type ExternalCliEngineId,
} from '@nan-studio/protocol';
import { type FormEvent, type MutableRefObject, useCallback, useEffect, useRef, useState } from 'react';
import { CliJobPanel } from '../../components/engines/CliJobPanel.js';
import { EngineDefaultsEditor } from '../../components/engines/EngineDefaultsEditor.js';
import { catalogLabel, effortName, ModelConfigField } from '../../components/engines/ModelSelect.js';
import { IconRefresh } from '../../components/Icons.js';
import { KeymapSettingsPanel } from '../../components/interaction/KeymapSettingsPanel.js';
import { ThemeSettingsPanel } from '../../components/ThemeSettingsPanel.js';
import { useInteraction, useRegisterActionHandlers } from '../../interaction/InteractionContext.js';
import { type SettingsSubTab, useNavigationGuard, useStudio } from '../../studio/StudioContext.js';
import { UsageStatsView } from '../overview/UsageStatsView.js';
import { AssistantSettingsView } from './AssistantSettingsView.js';

const ENGINE_TITLES: Record<EngineId, string> = {
  agy: 'AGY CLI',
  cursor: 'Cursor CLI',
  codebuddy: 'CodeBuddy CLI',
  codex: 'Codex CLI',
  native: 'Native 原生引擎',
};

const EXTERNAL_SET = new Set<string>(EXTERNAL_CLI_ENGINES);

function isExternalEngine(id: EngineId): id is ExternalCliEngineId {
  return EXTERNAL_SET.has(id);
}

function formatVersionBadge(version?: string): string {
  if (!version) return '';
  return version.startsWith('v') ? version : `v${version}`;
}

interface AuthSlotState {
  readonly loading: boolean;
  readonly auth: EngineAuthStatus | null;
  readonly error: string;
}

interface JobSlotState {
  readonly id: string;
  readonly initialJob?: CliJob | null;
  readonly retryAction?:
    | { readonly kind: 'tool'; readonly action: CliToolAction }
    | { readonly kind: 'login'; readonly method?: CodebuddyLoginMethod };
}

type ConfirmAction =
  | {
      readonly kind: 'tool';
      readonly engine: EngineStatus;
      readonly action: CliToolAction;
      readonly command: string;
    }
  | { readonly kind: 'logout'; readonly engine: EngineStatus }
  | { readonly kind: 'clear-api-key'; readonly engine: EngineStatus };

export function SettingsView() {
  const {
    client,
    hello,
    config,
    activeTheme,
    activeThemeSource,
    activeThemeFallbackReason,
    systemPrefersDark,
    engines,
    enginesLoading,
    probeEngines,
    refreshEngineModels,
    reloadConfig,
    refresh,
    settingsSubTab,
    activeWorkspaceId,
    setSettingsSubTab,
  } = useStudio();

  const [selected, setSelected] = useState<EngineId | 'global'>('agy');
  const [mobileEditor, setMobileEditor] = useState(false);
  const [localDirty, setLocalDirty] = useState(false);
  const [globalEdit, setGlobalEdit] = useState(false);
  const globalOriginal = useRef('');
  const [version, setVersion] = useState(0);
  const [next, setNext] = useState<() => void>();
  const queued = useRef<() => void>(undefined);
  const [impact, setImpact] = useState<
    { engine: EngineId; value?: import('@nan-studio/protocol').ResolvedModelConfig; error?: string }[]
  >([]);
  const impactLines = impact.map((item) => (
    <div key={item.engine}>
      <ModelBadge engine={item.engine} config={item.value} source="expected" /> {item.error}
    </div>
  ));
  const [recheck, setRecheck] = useState(0);
  const [risk, setRisk] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [globalDefaultModel, setGlobalDefaultModel] = useState<import('@nan-studio/protocol').ModelConfig>(
    {},
  );
  const [invalidDefault, setInvalidDefault] = useState(false);
  const [catalogEngine, setCatalogEngine] = useState<EngineId>('codex');
  const globalMeta = engines.find((e) => e.id === catalogEngine);
  const [savingGlobalDefault, setSavingGlobalDefault] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const { focusKeymapCounter, showToast } = useInteraction();
  const [keymapHighlight, setKeymapHighlight] = useState(false);

  useEffect(() => {
    if (focusKeymapCounter === 0) return;
    setKeymapHighlight(true);
    window.requestAnimationFrame(() => {
      document
        .getElementById('settings-keymap-section')
        ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
    const timer = window.setTimeout(() => setKeymapHighlight(false), 1800);
    return () => window.clearTimeout(timer);
  }, [focusKeymapCounter]);

  const [authMap, setAuthMap] = useState<Partial<Record<ExternalCliEngineId, AuthSlotState>>>({});
  const [jobMap, setJobMap] = useState<Partial<Record<ExternalCliEngineId, JobSlotState>>>({});
  const [rowErrorMap, setRowErrorMap] = useState<Partial<Record<ExternalCliEngineId, string>>>({});
  const [refreshingModelsMap, setRefreshingModelsMap] = useState<Partial<Record<EngineId, boolean>>>({});
  const [modelSearchMap, setModelSearchMap] = useState<Partial<Record<EngineId, string>>>({});
  const [startingLoginEngine, setStartingLoginEngine] = useState<ExternalCliEngineId | null>(null);

  const [cbLoginMethod, setCbLoginMethod] = useState<CodebuddyLoginMethod>('iOA');
  const [cbKeyFormOpen, setCbKeyFormOpen] = useState(false);
  const [cbApiKeyInput, setCbApiKeyInput] = useState('');
  const [cbApiKeyEnv, setCbApiKeyEnv] = useState<CodebuddyApiKeyEnv>('ioa');
  const [cbKeySaving, setCbKeySaving] = useState(false);
  const [cbKeyError, setCbKeyError] = useState('');

  const [confirmAction, setConfirmAction] = useState<ConfirmAction | null>(null);
  const [confirmSubmitting, setConfirmSubmitting] = useState(false);
  const [confirmError, setConfirmError] = useState('');

  const popupRefs = useRef<Partial<Record<ExternalCliEngineId, MutableRefObject<Window | null>>>>({});
  const getPopupRef = (eng: ExternalCliEngineId): MutableRefObject<Window | null> => {
    if (!popupRefs.current[eng]) {
      popupRefs.current[eng] = { current: null };
    }
    return popupRefs.current[eng]!;
  };

  useEffect(() => {
    if (!config || globalEdit) return;
    globalOriginal.current = config.settingsEtag;
    setGlobalDefaultModel(
      config.settings.defaultModelConfig ??
        (config.settings.defaultModel ? { model: config.settings.defaultModel } : {}),
    );
  }, [config, globalEdit]);

  const fetchAuth = useCallback(
    async (eng: ExternalCliEngineId, force = false) => {
      setAuthMap((prev) => ({
        ...prev,
        [eng]: {
          loading: true,
          auth: prev[eng]?.auth ?? null,
          error: '',
        },
      }));
      const res = await client.getEngineAuth(eng, force);
      if (!res.ok) {
        setAuthMap((prev) => ({
          ...prev,
          [eng]: {
            loading: false,
            auth: prev[eng]?.auth ?? null,
            error: res.error.message,
          },
        }));
        return;
      }
      const auth = res.value;
      setAuthMap((prev) => ({
        ...prev,
        [eng]: { loading: false, auth, error: '' },
      }));
      if (auth.loginJobId) {
        const loginJobId = auth.loginJobId;
        setJobMap((prev) => (prev[eng]?.id === loginJobId ? prev : { ...prev, [eng]: { id: loginJobId } }));
      }
      if (eng === 'codebuddy' && auth.apiKeyEnv !== undefined) {
        const envVal =
          auth.apiKeyEnv === 'internal' ||
          auth.apiKeyEnv === 'ioa' ||
          auth.apiKeyEnv === 'cloudhosted' ||
          auth.apiKeyEnv === 'selfhosted'
            ? auth.apiKeyEnv
            : '';
        setCbApiKeyEnv(envVal);
      }
    },
    [client],
  );

  const fetchedEnginesRef = useRef(new Set<string>());
  useEffect(() => {
    if (settingsSubTab !== 'engines') return;
    for (const eng of engines) {
      if (!isExternalEngine(eng.id)) continue;
      if (eng.activeJobId) {
        const activeId = eng.activeJobId;
        setJobMap((prev) =>
          prev[eng.id as ExternalCliEngineId]?.id === activeId
            ? prev
            : { ...prev, [eng.id]: { id: activeId } },
        );
      }
      if (eng.available && !fetchedEnginesRef.current.has(eng.id)) {
        fetchedEnginesRef.current.add(eng.id);
        void fetchAuth(eng.id, false);
      }
    }
  }, [engines, fetchAuth, settingsSubTab]);

  const handleProbeAll = async () => {
    const next = await probeEngines(true);
    for (const eng of next) {
      if (isExternalEngine(eng.id) && eng.available) {
        void fetchAuth(eng.id, true);
      }
    }
  };

  const handleRefreshModels = async (engId: EngineId) => {
    setRefreshingModelsMap((prev) => ({ ...prev, [engId]: true }));
    try {
      const updated = await refreshEngineModels(engId);
      if (updated) {
        setStatusMsg(`已刷新 ${ENGINE_TITLES[engId]} 模型列表（${updated.models.length} 个）`);
      }
    } finally {
      setRefreshingModelsMap((prev) => ({ ...prev, [engId]: false }));
    }
  };

  const closeConfirm = useCallback(() => {
    if (confirmSubmitting) return;
    setConfirmAction(null);
    setConfirmError('');
  }, [confirmSubmitting]);

  useEffect(() => {
    if (!confirmAction) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeConfirm();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [confirmAction, closeConfirm]);

  const startLoginJob = async (eng: ExternalCliEngineId, method?: CodebuddyLoginMethod) => {
    if (startingLoginEngine === eng) return;
    setStartingLoginEngine(eng);
    setRowErrorMap((prev) => ({ ...prev, [eng]: '' }));
    const pRef = getPopupRef(eng);
    try {
      // With 'noopener' the browser returns no handle, so the login page could never be loaded into it.
      pRef.current = window.open('', '_blank');
      if (pRef.current) pRef.current.opener = null;
    } catch {
      pRef.current = null;
    }
    try {
      const res = await client.startEngineLogin(eng, method);
      if (!res.ok) {
        if (pRef.current) {
          try {
            if (!pRef.current.closed) pRef.current.close();
          } catch {
            // ignore
          }
          pRef.current = null;
        }
        setRowErrorMap((prev) => ({ ...prev, [eng]: res.error.message }));
        return;
      }
      setJobMap((prev) => ({
        ...prev,
        [eng]: {
          id: res.value.id,
          initialJob: res.value,
          retryAction: { kind: 'login', ...(method ? { method } : {}) },
        },
      }));
    } finally {
      setStartingLoginEngine(null);
    }
  };

  const startToolJobDirect = async (eng: ExternalCliEngineId, action: CliToolAction): Promise<boolean> => {
    setRowErrorMap((prev) => ({ ...prev, [eng]: '' }));
    const res = await client.startEngineToolJob(eng, action);
    if (!res.ok) {
      setConfirmError(res.error.message);
      setRowErrorMap((prev) => ({ ...prev, [eng]: res.error.message }));
      return false;
    }
    setJobMap((prev) => ({
      ...prev,
      [eng]: {
        id: res.value.id,
        initialJob: res.value,
        retryAction: { kind: 'tool', action },
      },
    }));
    return true;
  };

  const handleConfirmExecute = async () => {
    if (!confirmAction || confirmSubmitting) return;
    setConfirmSubmitting(true);
    setConfirmError('');
    try {
      if (confirmAction.kind === 'tool') {
        const eng = confirmAction.engine.id as ExternalCliEngineId;
        const okStarted = await startToolJobDirect(eng, confirmAction.action);
        if (okStarted) setConfirmAction(null);
      } else if (confirmAction.kind === 'logout') {
        const eng = confirmAction.engine.id as ExternalCliEngineId;
        const res = await client.logoutEngine(eng);
        if (!res.ok) {
          setConfirmError(res.error.message);
          return;
        }
        setAuthMap((prev) => ({
          ...prev,
          [eng]: { loading: false, auth: res.value, error: '' },
        }));
        setStatusMsg(`已退出 ${ENGINE_TITLES[eng]} 登录`);
        setConfirmAction(null);
      } else if (confirmAction.kind === 'clear-api-key') {
        const res = await client.clearCodebuddyApiKey();
        if (!res.ok) {
          setConfirmError(res.error.message);
          return;
        }
        setAuthMap((prev) => ({
          ...prev,
          codebuddy: { loading: false, auth: res.value, error: '' },
        }));
        setCbKeyFormOpen(false);
        setCbApiKeyInput('');
        setStatusMsg('已清除 CodeBuddy API Key');
        setConfirmAction(null);
      }
    } finally {
      setConfirmSubmitting(false);
    }
  };

  const handleSaveCodebuddyKey = async (e: FormEvent) => {
    e.preventDefault();
    if (cbKeySaving || !cbApiKeyInput.trim()) return;
    if (!window.confirm('将替换本机 CodeBuddy 凭据，取消可保留原值。更换后需重新录入才能恢复。')) return;
    setCbKeySaving(true);
    setCbKeyError('');
    try {
      const res = await client.setCodebuddyApiKey(cbApiKeyInput.trim(), cbApiKeyEnv);
      if (!res.ok) {
        setCbKeyError(res.error.message);
        return;
      }
      setAuthMap((prev) => ({
        ...prev,
        codebuddy: { loading: false, auth: res.value, error: '' },
      }));
      setCbApiKeyInput('');
      setCbKeyFormOpen(false);
      setStatusMsg('已保存 CodeBuddy API Key');
    } finally {
      setCbKeySaving(false);
    }
  };

  const handleJobSettled = useCallback(
    async (eng: ExternalCliEngineId, job: CliJob) => {
      await probeEngines(true);
      if (job.status === 'done' || job.kind === 'login') {
        void fetchAuth(eng, true);
      }
    },
    [probeEngines, fetchAuth],
  );

  const dirty = localDirty || globalEdit;
  const verified = () => {
    setGlobalEdit(false);
    setLocalDirty(false);
    const go = queued.current;
    queued.current = undefined;
    go?.();
  };
  const saveCurrent = () => {
    const button = document.querySelector<HTMLButtonElement>('[data-save-current]');
    if (button?.disabled) {
      const field =
        document.querySelector<HTMLElement>('.mb-popover:popover-open input[aria-invalid="true"]') ??
        document.querySelector<HTMLElement>('[aria-invalid="true"]');
      field?.focus();
    } else button?.click();
  };
  useNavigationGuard(
    dirty
      ? (go) => {
          setNext(() => () => requestAnimationFrame(go));
          return false;
        }
      : null,
  );
  useEffect(() => {
    if (!dirty) return;
    const unload = (ev: BeforeUnloadEvent) => {
      ev.preventDefault();
      ev.returnValue = true;
    };
    const intercept = (ev: MouseEvent) => {
      const el = ev.target instanceof Element ? ev.target.closest<HTMLElement>('button,a') : null;
      if (
        !el ||
        el.closest('dialog') ||
        (!el.closest(
          '.studio-rail,.studio-topbar,[data-testid="settings-subtabs"],[data-engine-choose],[data-maintenance]',
        ) &&
          !el.matches('[data-testid="settings-reload-btn"],[data-testid="engines-probe-btn"]'))
      )
        return;
      ev.stopPropagation();
      ev.preventDefault();
      setNext(() => () => requestAnimationFrame(() => el.click()));
    };
    window.addEventListener('beforeunload', unload);
    document.addEventListener('click', intercept, true);
    return () => {
      window.removeEventListener('beforeunload', unload);
      document.removeEventListener('click', intercept, true);
    };
  }, [dirty]);
  useEffect(() => {
    if (selected !== 'global' || !globalEdit || recheck < 0) return;
    let live = true;
    setImpact([]);
    const timer = setTimeout(() => {
      void Promise.all(
        engines.map(async (e) => {
          try {
            const r = await client.previewModelConfig({
              engine: e.id,
              modelConfig: globalDefaultModel,
              previewLayer: 'global',
            });

            if (r.ok) return { engine: e.id, value: r.value };
            const fields = [
              globalDefaultModel.reasoningEffort && '推理等级',
              globalDefaultModel.contextWindow && '上下文容量',
              globalDefaultModel.fast && '高速模式',
              globalDefaultModel.autoCompact && '自动压缩',
            ]
              .filter(Boolean)
              .join('、');
            const detail = r.error.details;
            const field =
              detail && typeof detail === 'object' && 'field' in detail ? String(detail['field']) : '';
            const label =
              (
                {
                  contextWindow: '上下文容量',
                  fast: '高速模式',
                  reasoningEffort: '推理等级',
                  autoCompact: '自动压缩',
                } as Record<string, string>
              )[field] ?? fields;
            return { engine: e.id, error: (label ? label + ' · ' : '') + r.error.message };
          } catch {
            return { engine: e.id, error: '未知，请重试' };
          }
        }),
      ).then((lines) => {
        if (live) setImpact(lines);
      });
    }, 320);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [globalDefaultModel, globalEdit, client, engines, selected, recheck]);
  useEffect(() => {
    if (!cbKeyFormOpen) setCbApiKeyInput('');
  }, [cbKeyFormOpen]);
  const saveGlobalDefaultModel = async (nextRaw: import('@nan-studio/protocol').ModelConfig) => {
    if (!config) return;
    if (savingGlobalDefault || !impact.length) return;
    const trimmed = nextRaw.model?.trim() ?? '';
    if (invalidDefault && Object.keys(nextRaw).length) return;
    if (trimmed.startsWith('alias:')) {
      setStatusMsg('全局默认不支持旧版 "alias:" 语法，请填写具体模型 ID 或 @假名');
      return;
    }
    setSavingGlobalDefault(true);
    try {
      const nextSettings = {
        ...config.settings,
        defaultModelConfig: nextRaw,
        ...(trimmed ? { defaultModel: trimmed } : {}),
      };
      if (!Object.keys(nextRaw).length) Reflect.deleteProperty(nextSettings, 'defaultModelConfig');
      if (!trimmed) {
        delete (nextSettings as { defaultModel?: string }).defaultModel;
      }
      if (!submitted) {
        const r = await client.putConfig(
          'settings',
          'settings',
          JSON.stringify(nextSettings, null, 2),
          globalOriginal.current,
        );
        if (!r.ok) {
          setStatusMsg('保存失败 · ' + r.error.message);
          queued.current = undefined;
          return;
        }
        setSubmitted(true);
      }
      const readback = await client.getConfigSnapshot();
      if (!readback.ok) {
        setStatusMsg('已提交，待核对');
        return;
      }
      if (!sameModel(readback.value.settings.defaultModelConfig ?? {}, nextRaw)) {
        setStatusMsg('读回值已变化，请重新核对');
        setSubmitted(false);
        queued.current = undefined;
        return;
      }
      setStatusMsg('已保存 · ' + (trimmed || '已清除全局默认'));
      await refresh();
      setSubmitted(false);
      verified();
    } finally {
      setSavingGlobalDefault(false);
    }
  };

  useRegisterActionHandlers({
    'settings.saveActive': () => {
      if (settingsSubTab === 'engines' && !document.querySelector('dialog[open]')) saveCurrent();
    },
  });

  const enginePage = ['engines', 'stats', 'quota'].includes(settingsSubTab);
  const tabs: readonly { id: SettingsSubTab; label: string }[] = enginePage
    ? [
        { id: 'engines', label: '命令行引擎' },
        { id: 'stats', label: '令牌用量' },
        { id: 'quota', label: '订阅额度' },
      ]
    : [
        { id: 'appearance', label: '外观' },
        { id: 'keymap', label: '快捷键' },
        { id: 'assistant', label: '规划助理' },
      ];
  return (
    <div className={enginePage ? 'col engines-view' : 'col'} data-testid="settings-view" style={{ gap: 14 }}>
      <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap' }}>
        <div className="col" style={{ gap: 2 }}>
          <h1 className="studio-page-title">{enginePage ? '引擎与用量' : '设置'}</h1>
        </div>
        <div className="row">
          {statusMsg && <span className="pill accent">{statusMsg}</span>}
          {settingsSubTab === 'engines' && (
            <button type="button" data-testid="settings-reload-btn" onClick={() => void reloadConfig()}>
              <IconRefresh />
              <span>重载配置</span>
            </button>
          )}
        </div>
      </div>

      <div
        className="nan-seg"
        role="tablist"
        aria-label={enginePage ? '引擎与用量' : '设置分区'}
        data-testid="settings-subtabs"
      >
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={settingsSubTab === t.id}
            data-testid={`settings-tab-${t.id}`}
            className={`nan-seg-btn ${settingsSubTab === t.id ? 'active' : ''}`}
            onClick={() => {
              setStatusMsg(null);
              setSettingsSubTab(t.id);
            }}
          >
            {t.label}
          </button>
        ))}
      </div>

      {(settingsSubTab === 'stats' || settingsSubTab === 'quota') && (
        <UsageStatsView quota={settingsSubTab === 'quota'} />
      )}

      {settingsSubTab === 'appearance' && (
        <>
          {/* Theme & Unified Visual Configuration */}
          {config && (
            <ThemeSettingsPanel
              client={client}
              config={config}
              activeTheme={activeTheme}
              activeThemeSource={activeThemeSource}
              {...(activeThemeFallbackReason !== undefined ? { activeThemeFallbackReason } : {})}
              systemPrefersDark={systemPrefersDark}
              onStatus={showToast}
              onSaved={refresh}
            />
          )}
        </>
      )}
      {settingsSubTab === 'assistant' && <AssistantSettingsView key={activeWorkspaceId ?? 'none'} />}
      {settingsSubTab === 'keymap' && (
        <KeymapSettingsPanel onStatus={setStatusMsg} highlighted={keymapHighlight} />
      )}

      {settingsSubTab === 'engines' && (
        <>
          {/* Channel & Security Boundaries */}
          <details className="engine-security">
            <summary>通道与安全</summary>
            <div className="row" style={{ flexWrap: 'wrap' }}>
              <span className="pill accent">
                当前通道：<span className="mono">{hello?.build.channel ?? 'dev'}</span>
              </span>
              <span className="pill mono config-home-path" title={config?.paths?.homeDir}>
                主配置目录：{config?.paths?.homeDir ?? '~/.ns-dev'}
              </span>
              <span className="pill">默认策略：绝不静默合并分支</span>
            </div>
            <div className="muted">
              通道隔离规范：开发通道（<span className="mono">dev</span>）使用{' '}
              <span className="mono">~/.ns-dev</span> 与端口 <span className="mono">47220</span>；生产通道（
              <span className="mono">prod</span>）使用 <span className="mono">~/.ns</span> 与端口{' '}
              <span className="mono">47120</span>，互不串扰。
            </div>
          </details>

          {/* Engines Probe & CLI Lifecycle */}
          <section
            className="engine-workspace"
            data-mobile-editor={mobileEditor}
            data-testid="settings-engines-panel"
          >
            <div className="card col engine-list" data-engine-choose>
              {(['agy', 'cursor', 'codebuddy', 'codex', 'native', 'global'] as const).map((id) => {
                const e = engines.find((x) => x.id === id),
                  auth = id !== 'global' && isExternalEngine(id) ? authMap[id] : undefined;
                const settings = id === 'global' ? config?.settings : config?.settings.engines[id];
                const current = settings?.defaultModelConfig?.model ?? settings?.defaultModel;
                const label =
                  id === 'global'
                    ? '全局默认'
                    : {
                        agy: 'AGY',
                        cursor: 'Cursor',
                        codebuddy: 'CodeBuddy',
                        codex: 'Codex',
                        native: 'Native',
                      }[id];
                return (
                  <button
                    key={id}
                    type="button"
                    aria-pressed={selected === id}
                    onClick={() => {
                      setSelected(id);
                      setMobileEditor(true);
                      setStatusMsg(null);
                      setCbKeyFormOpen(false);
                    }}
                  >
                    <span className="row">
                      <strong style={{ flex: 1 }}>
                        {id === 'global' ? label : <ModelBadge engine={id} label={label} />}
                      </strong>
                      <small>
                        {id === 'global'
                          ? ''
                          : !e
                            ? '检测中'
                            : !e.available
                              ? '不可用'
                              : auth?.error
                                ? '检测失败'
                                : auth?.loading
                                  ? '检测中'
                                  : auth?.auth?.loggedIn
                                    ? '已登录'
                                    : id === 'native'
                                      ? '已就绪'
                                      : '未登录'}
                      </small>
                    </span>
                    <small>
                      {current ? (
                        <ModelBadge
                          model={current}
                          aliases={id === 'global' ? undefined : config?.settings.engines[id]?.aliases}
                          config={settings?.defaultModelConfig}
                          compact
                        />
                      ) : id !== 'global' && config?.settings.defaultModel ? (
                        '继承全局默认'
                      ) : (
                        '引擎自选'
                      )}
                      {e?.hasUpdate ? ' · 有更新' : ''}
                      {e?.activeJobId ? ' · 维护中' : ''}
                    </small>
                  </button>
                );
              })}
            </div>
            <div className="card col engine-main">
              <button
                type="button"
                className="engine-back"
                data-engine-choose
                onClick={() => setMobileEditor(false)}
              >
                引擎列表
              </button>
              <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap' }}>
                <strong>
                  {selected === 'global' ? (
                    '全局默认'
                  ) : (
                    <ModelBadge engine={selected} label={ENGINE_TITLES[selected]} />
                  )}
                </strong>
                <button
                  type="button"
                  className="btn-amber-solid"
                  data-testid="engines-probe-btn"
                  disabled={enginesLoading}
                  onClick={() => void handleProbeAll()}
                >
                  <IconRefresh />
                  <span>{enginesLoading ? '探测中...' : '立即探测全部引擎'}</span>
                </button>
              </div>

              {selected === 'global' && config && (
                <div className="card-subtle col" style={{ gap: 12 }}>
                  <div className="col" style={{ gap: 2 }}>
                    <span style={{ fontWeight: 600, fontSize: 12 }}>全局兜底默认模型（可选）</span>
                    <span className="muted" style={{ fontSize: 11.5 }}>
                      左侧引擎仅供参考能力。全局默认仅补足同模型未设置的参数。
                    </span>
                  </div>
                  <div className="row global-model-row" style={{ gap: 8 }}>
                    <ModelConfigField
                      engineId={catalogEngine}
                      engineSelect={
                        <select
                          disabled={savingGlobalDefault || submitted}
                          aria-label="全局默认的能力参考引擎"
                          title="仅浏览引擎能力，设置全局生效"
                          value={catalogEngine}
                          onChange={(e) => {
                            setCatalogEngine(e.target.value as EngineId);
                          }}
                        >
                          {engines.map((e) => (
                            <option key={e.id} value={e.id}>
                              {e.id}
                            </option>
                          ))}
                        </select>
                      }
                      testId="settings-global-default-model-input"
                      {...(globalMeta
                        ? {
                            engineMeta: globalMeta,
                            aliases: config?.settings.engines[catalogEngine]?.aliases ?? {},
                          }
                        : {})}
                      value={globalDefaultModel}
                      previewLayer="reference"
                      onChange={(v) => {
                        setStatusMsg(null);
                        setGlobalDefaultModel(v);
                        setGlobalEdit(
                          !sameModel(
                            v,
                            config.settings.defaultModelConfig ??
                              (config.settings.defaultModel ? { model: config.settings.defaultModel } : {}),
                          ),
                        );
                        setImpact([]);
                      }}
                      onInvalidChange={setInvalidDefault}
                      disabled={savingGlobalDefault || submitted}
                    />
                    <button
                      type="button"
                      data-testid="settings-global-default-save-btn"
                      data-save-current
                      disabled={savingGlobalDefault || invalidDefault || !globalEdit || impact.length !== 5}
                      onClick={() =>
                        submitted ? void saveGlobalDefaultModel(globalDefaultModel) : setRisk(true)
                      }
                    >
                      {submitted ? '重新核对' : '保存全局默认'}
                    </button>
                    {(config.settings.defaultModel || config.settings.defaultModelConfig) && (
                      <button
                        type="button"
                        disabled={savingGlobalDefault || submitted}
                        onClick={() => {
                          setGlobalEdit(true);
                          setGlobalDefaultModel({});
                          setImpact([]);
                        }}
                      >
                        清除
                      </button>
                    )}
                  </div>
                </div>
              )}

              {globalEdit && (
                <div className="col">
                  <strong>保存后各引擎 · 未检查任务覆盖</strong>
                  {impact.length ? impactLines : '正在核对…'}
                  <div>
                    <button type="button" onClick={() => setRecheck((v) => v + 1)}>
                      重新核对
                    </button>
                    <button type="button" disabled={submitted} onClick={() => setGlobalEdit(false)}>
                      取消
                    </button>
                  </div>
                </div>
              )}
              <div className="engine-catalog-grid">
                {engines.map((e) => {
                  if (!isExternalEngine(e.id)) {
                    const authStatus = e.auth?.status ?? 'unknown';
                    return (
                      <div
                        key={e.id}
                        hidden={selected !== e.id}
                        className="card-subtle col"
                        style={{ gap: 6 }}
                        data-testid={`engine-card-${e.id}`}
                      >
                        <span
                          className={e.available ? 'pill green' : 'pill red'}
                          style={{ alignSelf: 'start' }}
                        >
                          {e.available ? '已就绪' : '不可用'}
                        </span>
                        {e.catalog && (
                          <details>
                            <summary>模型组与能力（{e.catalog.groups.length}）</summary>
                            <p className="muted">{catalogLabel(e.catalog)}</p>
                            {e.catalog.groups.map((g) => (
                              <details key={g.id}>
                                <summary>
                                  {g.purpose === 'diagnostic' ? '诊断 · ' : ''}
                                  <ModelBadge engine={e.id} label={g.label} model={g.id} compact />（
                                  {g.variants.length}）
                                </summary>
                                <p>
                                  {[
                                    g.capabilities.reasoningEfforts?.map(effortName).join(' / '),
                                    g.capabilities.fast && '高速模式',
                                    g.capabilities.contextWindow &&
                                      (g.capabilities.contextWindow.kind === 'readonly'
                                        ? `上下文 ${g.capabilities.contextWindow.value}`
                                        : '上下文默认 ' +
                                          (g.capabilities.contextWindow.defaultValue ?? '未声明') +
                                          '，最大 ' +
                                          (g.capabilities.contextWindow.max ?? '未知')),
                                    g.capabilities.autoCompact &&
                                      '自动压缩 ' +
                                        (g.capabilities.autoCompact.min ?? '未声明') +
                                        ' 至 ' +
                                        (g.capabilities.autoCompact.max ?? '未声明'),
                                  ]
                                    .filter(Boolean)
                                    .join(' · ')}
                                </p>
                                <div style={{ overflowWrap: 'anywhere' }}>
                                  {g.variants.map((v) => (
                                    <ModelBadge engine={e.id} key={v.id} config={v} model={v.id} compact />
                                  ))}
                                </div>
                              </details>
                            ))}
                          </details>
                        )}
                        {!e.catalog && e.models.length > 0 && (
                          <div className="muted" style={{ fontSize: 12 }}>
                            模型（{e.models.length}）：
                            <span className="mono">
                              {e.models.slice(0, 4).map((m) => (
                                <ModelBadge engine={e.id} key={m} model={m} compact />
                              ))}
                            </span>
                            {e.models.length > 4 ? ' …' : ''}
                          </div>
                        )}
                        {e.reason && <div className="muted">{e.reason}</div>}
                        {e.auth?.detail && !e.reason && <div className="muted">{e.auth.detail}</div>}
                        {e.auth?.loginHint && authStatus !== 'authenticated' && (
                          <div className="notice-banner warn" style={{ padding: '6px 10px' }}>
                            {e.auth.loginHint}
                          </div>
                        )}
                        {selected === e.id && config && (
                          <EngineDefaultsEditor
                            key={version}
                            onDirty={setLocalDirty}
                            onVerified={verified}
                            client={client}
                            engineId={e.id}
                            engineMeta={e}
                            {...(config.settings.engines[e.id]
                              ? { engineSettings: config.settings.engines[e.id] }
                              : {})}
                            {...(config.engineDefaults?.[e.id]
                              ? { resolvedDefaults: config.engineDefaults[e.id] }
                              : {})}
                            settings={config.settings}
                            settingsEtag={config.settingsEtag}
                            refreshingModels={Boolean(refreshingModelsMap[e.id])}
                            onRefreshModels={() => void handleRefreshModels(e.id)}
                            onStatus={setStatusMsg}
                            onSaved={refresh}
                          />
                        )}
                      </div>
                    );
                  }

                  const extId = e.id;
                  const authSlot = authMap[extId];
                  const auth = authSlot?.auth ?? null;
                  const authLoading = Boolean(authSlot?.loading);
                  const authInitialPending = !authSlot || (authLoading && !auth);
                  const authError = authSlot?.error ?? '';
                  const jobSlot = jobMap[extId];
                  const jobRunning = Boolean(
                    (jobSlot && (!jobSlot.initialJob || jobSlot.initialJob.status === 'running')) ||
                      e.activeJobId ||
                      auth?.loginJobId,
                  );
                  const rowError = rowErrorMap[extId] ?? '';
                  const refreshingModels = Boolean(refreshingModelsMap[extId]);
                  const modelSearch = (modelSearchMap[extId] ?? '').trim().toLowerCase();
                  const modelOpts =
                    e.modelOptions && e.modelOptions.length > 0
                      ? e.modelOptions
                      : e.models.map((id) => ({ id, label: id }));
                  const filteredModels = modelSearch
                    ? modelOpts.filter(
                        (m) =>
                          m.id.toLowerCase().includes(modelSearch) ||
                          m.label.toLowerCase().includes(modelSearch),
                      )
                    : modelOpts;

                  const authPillClass =
                    authLoading || authInitialPending
                      ? ''
                      : authError
                        ? 'red'
                        : auth?.loggedIn
                          ? 'green'
                          : 'yellow';
                  const authLabel =
                    authLoading || authInitialPending
                      ? '检测登录中…'
                      : authError
                        ? '检测失败'
                        : auth?.loggedIn
                          ? '已登录'
                          : '未登录';

                  const authSummaryParts: string[] = [];
                  if (authError) {
                    authSummaryParts.push(authError);
                  } else if (auth) {
                    if (auth.account) authSummaryParts.push(auth.account);
                    const redundantLoggedOut =
                      !auth.loggedIn && /^(not logged in\.?|未登录)$/i.test(auth.detail.trim());
                    if (auth.detail && auth.detail !== auth.account && !redundantLoggedOut) {
                      authSummaryParts.push(auth.detail);
                    }
                  } else if (e.auth?.detail) {
                    authSummaryParts.push(e.auth.detail);
                  }
                  const authSummaryText = authSummaryParts.join(' · ');

                  return (
                    <div
                      key={extId}
                      hidden={selected !== e.id}
                      className="card-subtle col"
                      style={{ gap: 8 }}
                      data-testid={`engine-card-${extId}`}
                    >
                      <details
                        data-maintenance
                        open={!auth?.loggedIn || jobRunning || !!authError || !e.available}
                      >
                        <summary>账号与维护 · {authLabel}</summary>
                        <div
                          className="row"
                          style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 6 }}
                        >
                          <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                            <ModelBadge engine={extId} label={ENGINE_TITLES[extId]} />

                            <span className={`pill ${e.available ? 'green' : 'red'}`}>
                              {e.available
                                ? e.version
                                  ? `已就绪 (${formatVersionBadge(e.version)})`
                                  : '已就绪'
                                : '未安装'}
                            </span>
                            {e.available && e.hasUpdate && e.latestVersion && (
                              <span className="pill accent">有新版 {e.latestVersion}</span>
                            )}
                          </div>

                          <div className="row" style={{ gap: 6 }}>
                            {e.available ? (
                              <>
                                {e.updateCommand && (
                                  <button
                                    type="button"
                                    data-testid={`engine-update-btn-${extId}`}
                                    disabled={jobRunning}
                                    onClick={() => {
                                      setConfirmError('');
                                      setConfirmAction({
                                        kind: 'tool',
                                        engine: e,
                                        action: 'update',
                                        command: e.updateCommand!,
                                      });
                                    }}
                                  >
                                    更新
                                  </button>
                                )}
                              </>
                            ) : (
                              e.installCommand && (
                                <button
                                  type="button"
                                  className="btn-amber-solid"
                                  data-testid={`engine-install-btn-${extId}`}
                                  disabled={jobRunning}
                                  onClick={() => {
                                    setConfirmError('');
                                    setConfirmAction({
                                      kind: 'tool',
                                      engine: e,
                                      action: 'install',
                                      command: e.installCommand!,
                                    });
                                  }}
                                >
                                  安装
                                </button>
                              )
                            )}
                          </div>
                        </div>

                        {e.path && (
                          <div className="mono muted" style={{ fontSize: 11, wordBreak: 'break-all' }}>
                            可执行入口：{e.path}
                          </div>
                        )}

                        {/* Auth Status & Actions */}
                        {e.available && (
                          <div
                            className="row"
                            style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 6 }}
                          >
                            <div className="row" style={{ gap: 6, flex: 1, minWidth: 0 }}>
                              <span
                                className={`pill ${authPillClass}`}
                                data-testid={`engine-auth-badge-${extId}`}
                              >
                                {authLabel}
                              </span>
                              {authSummaryText && (
                                <span
                                  className="muted"
                                  style={{
                                    fontSize: 12,
                                    overflow: 'hidden',
                                    textOverflow: 'ellipsis',
                                    whiteSpace: 'nowrap',
                                  }}
                                  title={authSummaryText}
                                >
                                  {authSummaryText}
                                </span>
                              )}
                            </div>

                            <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                              <button
                                type="button"
                                title="重新检测登录状态"
                                aria-label={`重新检测 ${ENGINE_TITLES[extId]} 登录状态`}
                                data-testid={`engine-auth-refresh-${extId}`}
                                disabled={authLoading}
                                onClick={() => void fetchAuth(extId, true)}
                              >
                                <IconRefresh />
                              </button>

                              {!authInitialPending &&
                                auth &&
                                (auth.loggedIn ? (
                                  <>
                                    <button
                                      type="button"
                                      data-testid={`engine-logout-btn-${extId}`}
                                      disabled={jobRunning || authLoading}
                                      onClick={() => {
                                        setConfirmError('');
                                        setConfirmAction({ kind: 'logout', engine: e });
                                      }}
                                    >
                                      退出登录
                                    </button>
                                    {extId === 'codebuddy' && (
                                      <>
                                        <button
                                          type="button"
                                          disabled={authLoading}
                                          onClick={() => {
                                            setCbKeyError('');
                                            setCbKeyFormOpen((prev) => !prev);
                                          }}
                                        >
                                          {auth.apiKeyConfigured ? '更换 Key' : 'API Key'}
                                        </button>
                                        {auth.apiKeyConfigured && (
                                          <button
                                            type="button"
                                            disabled={authLoading}
                                            onClick={() => {
                                              setConfirmError('');
                                              setConfirmAction({ kind: 'clear-api-key', engine: e });
                                            }}
                                          >
                                            清除 Key
                                          </button>
                                        )}
                                      </>
                                    )}
                                  </>
                                ) : (
                                  <>
                                    {extId === 'codebuddy' && (
                                      <select
                                        aria-label="CodeBuddy 登录站点"
                                        value={cbLoginMethod}
                                        disabled={
                                          jobRunning || authLoading || startingLoginEngine === 'codebuddy'
                                        }
                                        onChange={(ev) =>
                                          setCbLoginMethod(ev.target.value as CodebuddyLoginMethod)
                                        }
                                      >
                                        <option value="iOA">iOA 账号</option>
                                        <option value="internal">国内版</option>
                                        <option value="external">海外版</option>
                                      </select>
                                    )}
                                    <button
                                      type="button"
                                      className="btn-amber-outline"
                                      data-testid={`engine-login-btn-${extId}`}
                                      disabled={jobRunning || authLoading || startingLoginEngine === extId}
                                      onClick={() =>
                                        void startLoginJob(
                                          extId,
                                          extId === 'codebuddy' ? cbLoginMethod : undefined,
                                        )
                                      }
                                    >
                                      {startingLoginEngine === extId ? '启动中…' : '登录'}
                                    </button>
                                    {extId === 'codebuddy' && (
                                      <button
                                        type="button"
                                        disabled={authLoading}
                                        onClick={() => {
                                          setCbKeyError('');
                                          setCbKeyFormOpen((prev) => !prev);
                                        }}
                                      >
                                        API Key
                                      </button>
                                    )}
                                  </>
                                ))}
                            </div>
                          </div>
                        )}

                        {!e.available && e.reason && <div className="muted">{e.reason}</div>}
                        {rowError && <div className="notice-banner error">{rowError}</div>}

                        {/* CodeBuddy inline API Key form */}
                        {extId === 'codebuddy' && cbKeyFormOpen && (
                          <form
                            className="engine-apikey-form col"
                            onSubmit={(ev) => void handleSaveCodebuddyKey(ev)}
                          >
                            <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                              <input
                                type="password"
                                style={{ flex: 1, minWidth: 200 }}
                                placeholder="输入 CODEBUDDY_API_KEY（写入 ~/.codebuddy/settings.json）"
                                value={cbApiKeyInput}
                                onChange={(ev) => setCbApiKeyInput(ev.target.value)}
                                autoComplete="off"
                              />
                              <select
                                aria-label="CodeBuddy API Key 环境"
                                value={cbApiKeyEnv}
                                onChange={(ev) => setCbApiKeyEnv(ev.target.value as CodebuddyApiKeyEnv)}
                              >
                                <option value="ioa">iOA 环境</option>
                                <option value="internal">国内版 (internal)</option>
                                <option value="">默认 / 海外版</option>
                              </select>
                            </div>
                            {cbKeyError && <div className="notice-banner error">{cbKeyError}</div>}
                            <div className="row" style={{ justifyContent: 'flex-end', gap: 6 }}>
                              <button
                                type="button"
                                disabled={cbKeySaving}
                                onClick={() => {
                                  setCbKeyFormOpen(false);
                                  setCbKeyError('');
                                }}
                              >
                                取消
                              </button>
                              <button
                                type="submit"
                                className="btn-amber-solid"
                                disabled={cbKeySaving || !cbApiKeyInput.trim()}
                              >
                                {cbKeySaving ? '保存中…' : '保存 Key'}
                              </button>
                            </div>
                          </form>
                        )}
                      </details>
                      {/* Engine Default Model + Aliases */}
                      {selected === e.id && config && (
                        <EngineDefaultsEditor
                          key={version}
                          onDirty={setLocalDirty}
                          onVerified={verified}
                          client={client}
                          engineId={extId}
                          engineMeta={e}
                          {...(config.settings.engines[extId]
                            ? { engineSettings: config.settings.engines[extId] }
                            : {})}
                          {...(config.engineDefaults?.[extId]
                            ? { resolvedDefaults: config.engineDefaults[extId] }
                            : {})}
                          settings={config.settings}
                          settingsEtag={config.settingsEtag}
                          refreshingModels={refreshingModels}
                          onRefreshModels={() => void handleRefreshModels(extId)}
                          onStatus={setStatusMsg}
                          onSaved={refresh}
                        />
                      )}

                      {/* Detected Models Preview + Expandable Full List */}
                      {e.catalog && (
                        <details data-testid={`engine-models-details-${extId}`}>
                          <summary>模型组与能力（{e.catalog.groups.length}）</summary>
                          <p className="muted">{catalogLabel(e.catalog)}</p>
                          {e.catalog.groups.map((g) => (
                            <details key={g.id}>
                              <summary>
                                {g.purpose === 'diagnostic' ? '诊断 · ' : ''}
                                <ModelBadge engine={e.id} label={g.label} model={g.id} compact />（
                                {g.variants.length}）
                              </summary>
                              <p>
                                {[
                                  g.capabilities.reasoningEfforts?.map(effortName).join(' / '),
                                  g.capabilities.fast && '高速模式',
                                  g.capabilities.contextWindow &&
                                    (g.capabilities.contextWindow.kind === 'readonly'
                                      ? `上下文 ${g.capabilities.contextWindow.value}`
                                      : '上下文默认 ' +
                                        (g.capabilities.contextWindow.defaultValue ?? '未声明') +
                                        '，最大 ' +
                                        (g.capabilities.contextWindow.max ?? '未知')),
                                  g.capabilities.autoCompact &&
                                    '自动压缩 ' +
                                      (g.capabilities.autoCompact.min ?? '未声明') +
                                      ' 至 ' +
                                      (g.capabilities.autoCompact.max ?? '未声明'),
                                ]
                                  .filter(Boolean)
                                  .join(' · ')}
                              </p>
                              <div style={{ overflowWrap: 'anywhere' }}>
                                {g.variants.map((v) => (
                                  <ModelBadge engine={e.id} key={v.id} config={v} model={v.id} compact />
                                ))}
                              </div>
                            </details>
                          ))}
                        </details>
                      )}
                      {!e.catalog && modelOpts.length > 0 && (
                        <details data-testid={`engine-models-details-${extId}`}>
                          <summary className="muted" style={{ cursor: 'pointer', fontSize: 12 }}>
                            查看全部已探测模型（{modelOpts.length}）· 推荐模型：
                            <span className="mono">
                              <ModelBadge engine={e.id} model={e.defaultModel ?? '未声明'} compact />
                            </span>
                          </summary>
                          <div className="col" style={{ gap: 6, marginTop: 6 }}>
                            {modelOpts.length > 12 && (
                              <input
                                type="text"
                                placeholder="筛选模型…"
                                value={modelSearchMap[extId] ?? ''}
                                onChange={(ev) =>
                                  setModelSearchMap((prev) => ({ ...prev, [extId]: ev.target.value }))
                                }
                              />
                            )}
                            <div className="engine-model-chips">
                              {filteredModels.slice(0, 80).map((m) => (
                                <span
                                  key={m.id}
                                  className="pill mono"
                                  title={m.label !== m.id ? `${m.label} (${m.id})` : m.id}
                                >
                                  <ModelBadge engine={e.id} model={m.id} hint={m.label} compact />
                                </span>
                              ))}
                              {filteredModels.length > 80 && (
                                <span className="muted">…还有 {filteredModels.length - 80} 个</span>
                              )}
                            </div>
                          </div>
                        </details>
                      )}

                      {/* Background Job Panel */}
                      {jobSlot && (
                        <CliJobPanel
                          jobId={jobSlot.id}
                          {...(jobSlot.initialJob !== undefined ? { initialJob: jobSlot.initialJob } : {})}
                          popupRef={getPopupRef(extId)}
                          onSettled={(job) => {
                            setJobMap((prev) => {
                              const cur = prev[extId];
                              if (!cur || cur.id !== job.id) return prev;
                              return { ...prev, [extId]: { ...cur, initialJob: job } };
                            });
                            void handleJobSettled(extId, job);
                          }}
                          {...(jobSlot.retryAction
                            ? {
                                onRetry: () => {
                                  const retry = jobSlot.retryAction!;
                                  if (retry.kind === 'tool') {
                                    void startToolJobDirect(extId, retry.action);
                                  } else {
                                    void startLoginJob(extId, retry.method);
                                  }
                                },
                              }
                            : {})}
                          onDismiss={() => {
                            setJobMap((prev) => {
                              const next = { ...prev };
                              delete next[extId];
                              return next;
                            });
                          }}
                        />
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          </section>
          {next && (
            <dialog
              className="card engine-choice"
              ref={(el) => {
                if (el && !el.open) el.showModal();
              }}
              onCancel={() => setNext(undefined)}
            >
              <strong>有未保存修改</strong>
              <div className="row">
                <button type="button" onClick={() => setNext(undefined)}>
                  继续编辑
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setSubmitted(false);
                    setVersion((v) => v + 1);
                    setGlobalEdit(false);
                    setLocalDirty(false);
                    setNext(undefined);
                    next();
                  }}
                >
                  放弃修改
                </button>
                <button
                  type="button"
                  disabled={!document.querySelector('[data-save-current]:enabled')}
                  onClick={() => {
                    queued.current = next;
                    setNext(undefined);
                    saveCurrent();
                  }}
                >
                  保存后继续
                </button>
              </div>
            </dialog>
          )}
          {risk && (
            <dialog
              className="card engine-choice"
              ref={(el) => {
                if (el && !el.open) el.showModal();
              }}
              onCancel={() => {
                setRisk(false);
                queued.current = undefined;
              }}
            >
              <strong>确认全局影响</strong>
              {impactLines}
              <p>不修改各引擎已设值。未核实的任务仍可能不兼容，可重新填写或清除全局默认。</p>
              <button
                type="button"
                onClick={() => {
                  setRisk(false);
                  queued.current = undefined;
                }}
              >
                取消
              </button>
              <button
                type="button"
                onClick={() => {
                  setRisk(false);
                  void saveGlobalDefaultModel(globalDefaultModel);
                }}
              >
                确认保存
              </button>
            </dialog>
          )}
        </>
      )}
      {/* Accessible Confirmation Modal */}
      {confirmAction && (
        <div className="modal-backdrop">
          <button
            type="button"
            className="modal-scrim-btn"
            aria-label="关闭确认弹窗"
            onClick={closeConfirm}
          />
          <div
            className="card dir-picker-modal col"
            style={{ width: 'min(520px, 100%)' }}
            role="dialog"
            aria-modal="true"
            data-testid="engine-confirm-modal"
          >
            <div className="row" style={{ justifyContent: 'space-between' }}>
              <span className="section-title">
                {confirmAction.kind === 'tool'
                  ? confirmAction.action === 'install'
                    ? '确认安装'
                    : '确认更新'
                  : confirmAction.kind === 'logout'
                    ? '确认退出'
                    : '确认清除'}{' '}
                <ModelBadge engine={confirmAction.engine.id} label={ENGINE_TITLES[confirmAction.engine.id]} />
                {confirmAction.kind === 'logout'
                  ? ' 登录'
                  : confirmAction.kind === 'clear-api-key'
                    ? ' API Key'
                    : ''}
              </span>
              <button type="button" disabled={confirmSubmitting} onClick={closeConfirm}>
                关闭
              </button>
            </div>

            {confirmError && <div className="notice-banner error">{confirmError}</div>}

            {confirmAction.kind === 'tool' && (
              <div className="col" style={{ gap: 8 }}>
                <div className="muted">将在本机后台执行以下官方白名单命令：</div>
                <pre className="engine-confirm-cmd mono">
                  <code>{confirmAction.command}</code>
                </pre>
                {confirmAction.action === 'update' && (
                  <>
                    <div className="muted">更新期间运行中对话可能中断，完成后将自动刷新版本与模型列表。</div>
                    {(confirmAction.engine.runningRunCount ?? 0) > 0 && (
                      <div className="notice-banner warn">
                        当前有 {confirmAction.engine.runningRunCount} 个运行中的{' '}
                        {ENGINE_TITLES[confirmAction.engine.id]} 任务，更新可能中断执行。
                      </div>
                    )}
                  </>
                )}
              </div>
            )}

            {confirmAction.kind === 'logout' && (
              <div className="muted">
                退出后将清除本机 {ENGINE_TITLES[confirmAction.engine.id]} 登录凭据，后续使用需重新登录。
              </div>
            )}

            {confirmAction.kind === 'clear-api-key' && (
              <div className="muted">
                将从 <span className="mono">~/.codebuddy/settings.json</span> 中移除{' '}
                <span className="mono">CODEBUDDY_API_KEY</span> 与环境配置（其他字段保持不变）。
              </div>
            )}

            <div className="row" style={{ justifyContent: 'flex-end', gap: 8 }}>
              <button type="button" disabled={confirmSubmitting} onClick={closeConfirm}>
                取消
              </button>
              <button
                type="button"
                className="btn-amber-solid"
                data-testid="engine-confirm-submit-btn"
                disabled={confirmSubmitting}
                onClick={() => void handleConfirmExecute()}
              >
                {confirmSubmitting
                  ? '执行中…'
                  : confirmAction.kind === 'tool'
                    ? confirmAction.action === 'install'
                      ? '开始安装'
                      : '立即更新'
                    : confirmAction.kind === 'logout'
                      ? '退出登录'
                      : '清除 API Key'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
