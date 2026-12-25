import type {
  AgentCatalogEntry,
  AgentModelProfile,
  AgentModelProfiles,
  EngineId,
  EngineStatus,
  ModelProfileId,
  PermissionMode,
  PromptAssetLike,
  ResolvedAssetItem,
  ResolvedEngineDefaults,
  SettingsConfig,
} from '@nan-studio/protocol';
import { findDynamicPromptRefs } from '@nan-studio/protocol';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useStudio } from '../../studio/StudioContext.js';
import { describeModel, ModelConfigField } from '../ModelSelect.js';
import { AgentResourceLocks } from './AgentResourceLocks.js';
import {
  getAssetTitle,
  isSystemStrategyPrompt,
  LAYER_LABELS,
  LAYER_SHORT,
  serializeAgentMarkdown,
} from './assetFormatters.js';
import {
  AgentPromptPreview,
  PromptCapsuleEditor,
  type PromptCapsuleEditorHandle,
} from './PromptCapsuleEditor.js';
import { PromptInsertModal } from './PromptInsertModal.js';

const ENGINE_OPTIONS: readonly EngineId[] = ['agy', 'cursor', 'codebuddy', 'codex', 'native'];

const PERMISSION_LABELS: Readonly<Record<PermissionMode, string>> = {
  read_only: '只读',
  auto: '全自动',
  ask: '逐次询问',
};

export function getAvailablePermissionModes(
  engine: EngineId,
  engineMeta?: EngineStatus,
): readonly PermissionMode[] {
  const caps = engineMeta?.capabilities?.permissionModes;
  if (caps && caps.length > 0) return caps;
  return engine === 'native' ? ['read_only', 'ask', 'auto'] : ['read_only', 'auto'];
}

export function normalizePermissionForEngine(
  perm: PermissionMode,
  engine: EngineId,
  engineMeta?: EngineStatus,
): PermissionMode {
  const allowed = getAvailablePermissionModes(engine, engineMeta);
  return allowed.includes(perm) ? perm : (allowed[0] ?? 'read_only');
}

export function resolvePermissionAfterProfileEngineChange(opts: {
  readonly perm: PermissionMode;
  readonly isActiveProfile: boolean;
  readonly nextEngine: EngineId;
  readonly nextEngineMeta?: EngineStatus | undefined;
}): PermissionMode {
  if (!opts.isActiveProfile) return opts.perm;
  return normalizePermissionForEngine(opts.perm, opts.nextEngine, opts.nextEngineMeta);
}

export interface AgentEditModalProps {
  readonly open: boolean;
  readonly agent: AgentCatalogEntry | null; // null = create new
  readonly allAssets: readonly ResolvedAssetItem[];
  readonly promptOptions: readonly PromptAssetLike[];
  readonly engines: readonly EngineStatus[];
  readonly settings: SettingsConfig;
  readonly engineDefaults?: Readonly<Record<EngineId, ResolvedEngineDefaults>>;
  readonly hasActiveWorkspace: boolean;
  readonly workspacePath?: string;
  readonly workspaceTitle?: string;
  readonly onPreviewAsset?: ((item: ResolvedAssetItem) => void) | undefined;
  readonly onDirtyChange?: ((dirty: boolean) => void) | undefined;
  readonly onClose: () => void;
  readonly onSaved: (id: string) => void;
}

export function initialProfiles(agent: AgentCatalogEntry | null): AgentModelProfiles {
  const id = 'default' as ModelProfileId;
  return (
    agent?.config?.modelProfiles ?? {
      activeProfileId: id,
      profiles: [
        {
          id,
          name: '默认方案',
          engine: agent?.config?.engine ?? 'codex',
          modelConfig:
            agent?.config?.modelConfig ?? (agent?.config?.rawModel ? { model: agent.config.rawModel } : {}),
        },
      ],
    }
  );
}

export function AgentEditModal({
  open,
  agent,
  allAssets,
  promptOptions,
  engines,
  settings,
  engineDefaults,
  hasActiveWorkspace,
  workspacePath,
  workspaceTitle,
  onPreviewAsset,
  onDirtyChange,
  onClose,
  onSaved,
}: AgentEditModalProps) {
  const { client, config, activeWorkspaceId, reloadConfig } = useStudio();
  const isNew = agent === null;
  const activeWs = config?.workspaces.find((w) => w.id === activeWorkspaceId);

  const [layer, setLayer] = useState<'global' | 'workspace'>('global');
  const [id, setId] = useState('');
  const [name, setName] = useState('');
  const [tab, setTab] = useState(0);
  const [moreOpen, setMoreOpen] = useState(isNew);
  const scrollRoot = useRef<HTMLDivElement>(null);
  const [dirty, setDirty] = useState(false);
  useEffect(() => {
    onDirtyChange?.(dirty);
    return () => onDirtyChange?.(false);
  }, [onDirtyChange, dirty]);
  const [discard, setDiscard] = useState(false);
  const [invalid, setInvalid] = useState(false);
  const close = () => (dirty ? setDiscard(true) : onClose());
  const [plans, setPlans] = useState<AgentModelProfiles>(() => initialProfiles(agent));
  const names = plans.profiles.map((p) => p.name.trim());
  const duplicate = names.includes('') || new Set(names).size !== names.length;
  const [editing, setEditing] = useState(plans.activeProfileId);
  const profile = plans.profiles.find((p) => p.id === editing) ?? plans.profiles[0];
  const active = plans.profiles.find((p) => p.id === plans.activeProfileId) ?? plans.profiles[0];
  const engine = profile.engine;
  function patchProfile(patch: Partial<AgentModelProfile>) {
    setDirty(true);
    const update = (p: AgentModelProfile) => (p.id === profile.id ? { ...p, ...patch } : p);
    setPlans({ ...plans, profiles: [update(plans.profiles[0]), ...plans.profiles.slice(1).map(update)] });
  }
  function addProfile() {
    const newId = `profile-${crypto.getRandomValues(new Uint32Array(3)).join('-')}` as ModelProfileId;
    let number = plans.profiles.length + 1;
    while (plans.profiles.some((p) => p.name === `方案 ${number}`)) number++;
    const extra = { id: newId, name: `方案 ${number}`, engine, modelConfig: {} };
    setPlans({ ...plans, profiles: [plans.profiles[0], ...plans.profiles.slice(1), extra] });
    setEditing(newId);
    setDirty(true);
  }
  function removeProfile() {
    const [first, ...rest] = plans.profiles.filter((p) => p.id !== profile.id);
    if (!first || profile.id === active.id) return;
    setPlans({ ...plans, profiles: [first, ...rest] });
    setEditing(active.id);
    setDirty(true);
  }

  const [perm, setPerm] = useState<PermissionMode>('read_only');
  const [desc, setDesc] = useState('');
  const [persona, setPersona] = useState('');
  const [requiredLocks, setRequiredLocks] = useState<string[]>([]);
  const [mounted, setMounted] = useState<{
    rules: string[];
    skills: string[];
    mcp: string[];
    prompts: string[];
  }>({ rules: [], skills: [], mcp: [], prompts: [] });
  const [showRaw, setShowRaw] = useState(false);
  const [showExpanded, setShowExpanded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [errMsg, setErrMsg] = useState<string | null>(null);
  const [insertModal, setInsertModal] = useState<{
    mode: 'insert' | 'edit';
    initialRef?: string;
    initialArgs?: readonly string[];
    occurrenceIndex?: number;
  } | null>(null);

  const editorRef = useRef<PromptCapsuleEditorHandle | null>(null);

  useEffect(() => {
    if (!open) return;
    setDirty(false);
    setDiscard(false);
    setTab(0);
    setMoreOpen(isNew);
    const initial = initialProfiles(agent);
    setPlans(initial);
    setEditing(initial.activeProfileId);
    setInvalid(false);
    setErrMsg(null);
    setShowRaw(false);
    setShowExpanded(false);
    setInsertModal(null);
    if (agent) {
      setLayer(agent.layer === 'global' || !hasActiveWorkspace ? 'global' : 'workspace');
      setId(agent.id);
      setName(agent.config?.name ?? agent.id);
      setPerm(agent.config?.permission.mode ?? 'read_only');
      setDesc(agent.config?.description ?? '');
      setPersona(agent.config?.persona ?? '');
      setRequiredLocks([...(agent.config?.requiredLocks ?? [])]);
      setMounted({
        rules: [...(agent.config?.assets?.rules ?? [])],
        skills: [...(agent.config?.assets?.skills ?? [])],
        mcp: [...(agent.config?.assets?.mcp ?? [])],
        prompts: [...(agent.config?.assets?.prompts ?? [])],
      });
    } else {
      setLayer(hasActiveWorkspace ? 'workspace' : 'global');
      setId('');
      setName('');
      setPerm('read_only');
      setDesc('');
      setPersona('请基于工作区 {{workspace.path}} 协助我完成以下任务：\n\n{{input}}');
      setRequiredLocks([]);
      setMounted({ rules: [], skills: [], mcp: [], prompts: [] });
    }
  }, [open, agent, isNew, hasActiveWorkspace]);

  const userAssets = useMemo(() => allAssets.filter((a) => !isSystemStrategyPrompt(a)), [allAssets]);

  useEffect(() => {
    if (!open || busy || insertModal) return;
    function handleEscape(e: KeyboardEvent) {
      if (
        e.defaultPrevented ||
        document.querySelector('[role="dialog"]:not([data-testid="agent-edit-modal"])')
      )
        return;
      if (e.key !== 'Escape') return;
      e.preventDefault();
      if (discard) setDiscard(false);
      else if (dirty) setDiscard(true);
      else onClose();
    }
    window.addEventListener('keydown', handleEscape);
    return () => window.removeEventListener('keydown', handleEscape);
  }, [open, busy, discard, dirty, insertModal, onClose]);
  if (!open) return null;

  const engineMeta = engines.find((e) => e.id === engine);
  const activeEngineMeta = engines.find((e) => e.id === active.engine);
  const engineAliases = settings.engines[engine]?.aliases;
  const engDefaults = engineDefaults?.[engine];
  const allowedPerms = getAvailablePermissionModes(active.engine, activeEngineMeta);
  const effectivePerm = normalizePermissionForEngine(perm, active.engine, activeEngineMeta);

  const toggleMount = (kind: 'rules' | 'skills' | 'mcp' | 'prompts', assetId: string) => {
    setDirty(true);
    setMounted((prev) => {
      const cur = prev[kind];
      const next = cur.includes(assetId) ? cur.filter((x) => x !== assetId) : [...cur, assetId];
      return { ...prev, [kind]: next };
    });
  };

  const handleSave = async () => {
    if (busy || invalid || discard) return;
    const cleanId = id.trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(cleanId)) {
      setTab(0);
      setMoreOpen(true);
      setErrMsg('智能体标识须以小写字母或数字开头，仅支持小写字母、数字、下划线和短横线，最多 64 位。');
      return;
    }
    if (!name.trim() || !persona.trim()) {
      setTab(!name.trim() ? 0 : 1);
      setErrMsg('智能体名称与人设正文均不能为空。');
      return;
    }

    if (duplicate) {
      setErrMsg('请填写不重复的方案名称');
      setTab(0);
      return;
    }
    if (agent?.layer !== layer && config?.agentLayers?.[layer]?.some((a) => a.id === cleanId)) {
      setErrMsg('目标层已存在同名定义，请打开对应层编辑');
      return;
    }
    const activeEngineMeta = engines.find((e) => e.id === active.engine);
    const savePerm = normalizePermissionForEngine(perm, active.engine, activeEngineMeta);
    setBusy(true);
    setErrMsg(null);
    try {
      const md = serializeAgentMarkdown({
        schemaVersion: agent?.config?.schemaVersion ?? 1,
        name: name.trim(),
        engine: active.engine,
        modelProfiles: plans,
        ...(active.modelConfig.model ? { model: active.modelConfig.model } : {}),
        permission: savePerm,
        ...(desc.trim() ? { description: desc.trim() } : {}),
        ...(agent?.config?.studioAccess ? { studioAccess: agent.config.studioAccess } : {}),
        ...(requiredLocks.length > 0 ? { requiredLocks } : {}),
        assets: mounted,
        ...(agent?.config?.tags ? { tags: agent.config.tags } : {}),
        persona,
      });
      const ifMatch = agent && agent.layer === layer ? agent.etag : '*';
      const res = await client.putConfig('agents', cleanId, md, ifMatch, layer);
      if (!res.ok) {
        setErrMsg(`保存失败（${res.error.code}）：${res.error.message}`);
        return;
      }
      await reloadConfig();
      onSaved(cleanId);
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : '保存失败，请重试');
    } finally {
      setBusy(false);
    }
  };

  const renderAssetPickerGroup = (kind: 'rules' | 'skills' | 'mcp' | 'prompts', label: string) => {
    const items = userAssets.filter((a) => a.kind === kind);
    return (
      <div className="nan-asset-picker-group">
        <strong style={{ fontSize: 12 }}>{label}</strong>
        {items.length === 0 ? (
          <span className="muted">暂无可用条目</span>
        ) : (
          items.map((it) => (
            <div key={it.id} className="nan-check-row">
              <label>
                <input
                  type="checkbox"
                  checked={mounted[kind].includes(it.id)}
                  onChange={() => toggleMount(kind, it.id)}
                />
                <span>{getAssetTitle(it)}</span>
              </label>
              {onPreviewAsset ? (
                <button type="button" onClick={() => onPreviewAsset(it)}>
                  查看内容
                </button>
              ) : (
                <span className="pill mono">{it.id}</span>
              )}
            </div>
          ))
        )}
      </div>
    );
  };

  return (
    <>
      <div
        className="modal-backdrop"
        data-testid="agent-edit-modal"
        aria-label="智能体设置"
        role="dialog"
        aria-modal="true"
      >
        <button
          type="button"
          className="modal-scrim-btn"
          aria-label="关闭弹窗"
          disabled={busy}
          onClick={close}
        />
        <div className="modal-dialog agent-config-modal" data-testid="agent-detail-card">
          <div className="modal-header agent-inline-header">
            <div className="agent-inline-identity">
              <div className="row" style={{ gap: 8, alignItems: 'center', minWidth: 0 }}>
                <input
                  className={`agent-inline-title ${isNew ? 'is-new' : ''}`}
                  data-testid="agent-edit-name-input"
                  aria-label="显示名称"
                  placeholder={isNew ? '新建智能体名称' : '点击输入名称'}
                  value={name}
                  disabled={busy}
                  onChange={(e) => {
                    setName(e.target.value);
                    setDirty(true);
                  }}
                />
                {agent && <span className="pill">{LAYER_LABELS[agent.layer]}</span>}
                {dirty && <span className="pill accent">写入：{LAYER_SHORT[layer]}</span>}
              </div>
              <input
                className={`agent-inline-desc ${isNew ? 'is-new' : ''}`}
                data-testid="agent-edit-desc-input"
                aria-label="一句话描述"
                placeholder="点击添加一句话描述…"
                value={desc}
                disabled={busy}
                onChange={(e) => {
                  setDesc(e.target.value);
                  setDirty(true);
                }}
              />
            </div>
            <button type="button" aria-label="关闭智能体配置" disabled={busy} onClick={close}>
              ×
            </button>
          </div>

          <div className="profile-tabs nan-seg">
            {['基本配置', '系统提示词', '挂载资产'].map((t, i) => (
              <button
                key={t}
                data-testid={`agent-detail-tab-${['basic', 'persona', 'assets'][i]}`}
                type="button"
                className={`nan-seg-btn ${tab === i ? 'active' : ''}`}
                onClick={() => {
                  setTab(i);
                  if (scrollRoot.current) scrollRoot.current.scrollTop = 0;
                }}
              >
                {t}
              </button>
            ))}
          </div>
          <div
            className="modal-body"
            ref={scrollRoot}
            onChangeCapture={() => {
              setDirty(true);
            }}
          >
            <section hidden={tab !== 0} data-testid="agent-detail-tab-panel-basic">
              {agent?.layer === 'builtin' && (
                <div className="notice-banner warn">
                  内置智能体为只读；修改保存后将在「{LAYER_LABELS[layer]}
                  」生成同名覆写文件（删除覆写即恢复内置）。
                </div>
              )}

              <div className="profile-section agent-model-compact">
                <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
                  <strong>{plans.profiles.length > 1 ? '模型方案与权限' : '模型与权限'}</strong>
                  <button
                    type="button"
                    data-testid="agent-profile-add"
                    disabled={invalid || busy}
                    onClick={addProfile}
                  >
                    ＋ 新增方案
                  </button>
                </div>

                {plans.profiles.length > 1 && (
                  <>
                    <small className="muted">手动切换，保存后仅影响新对话和新工作。</small>
                    {plans.profiles.map((p) => (
                      <div key={p.id} className="profile-row">
                        <button
                          type="button"
                          aria-pressed={p.id === profile.id}
                          disabled={invalid && p.id !== profile.id}
                          onClick={() => setEditing(p.id)}
                        >
                          {p.name || '未命名'} · {p.engine} · {describeModel(p.modelConfig) || '继承默认'}
                        </button>
                        {p.id === active.id ? (
                          <span className="pill accent">主用</span>
                        ) : (
                          <button
                            type="button"
                            disabled={invalid}
                            onClick={() => {
                              const nextMeta = engines.find((item) => item.id === p.engine);
                              setDirty(true);
                              setPlans({ ...plans, activeProfileId: p.id });
                              setEditing(p.id);
                              setPerm((prev) => normalizePermissionForEngine(prev, p.engine, nextMeta));
                            }}
                          >
                            设为主用
                          </button>
                        )}
                      </div>
                    ))}
                    {duplicate && <span role="alert">请填写不重复的方案名称</span>}
                  </>
                )}

                <fieldset disabled={busy}>
                  {plans.profiles.length > 1 && (
                    <label className="col" style={{ gap: 4 }}>
                      <span className="muted">方案名称</span>
                      <input
                        data-testid="agent-profile-name"
                        value={profile.name}
                        onChange={(e) => patchProfile({ name: e.target.value })}
                      />
                    </label>
                  )}
                  <div className="grid-2" style={{ gap: 10 }}>
                    <label className="col" style={{ gap: 4 }}>
                      <span className="muted">执行引擎</span>
                      <select
                        data-testid="agent-edit-engine-select"
                        value={engine}
                        onChange={(e) => {
                          const nextEngine = e.target.value as EngineId;
                          const nextMeta = engines.find((item) => item.id === nextEngine);
                          patchProfile({ engine: nextEngine, modelConfig: {} });
                          setPerm((prev) =>
                            resolvePermissionAfterProfileEngineChange({
                              perm: prev,
                              isActiveProfile: profile.id === active.id,
                              nextEngine,
                              nextEngineMeta: nextMeta,
                            }),
                          );
                        }}
                      >
                        {ENGINE_OPTIONS.map((eng) => (
                          <option key={eng} value={eng}>
                            {eng}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="col" style={{ gap: 4 }}>
                      <span className="muted">权限模式</span>
                      <select
                        data-testid="agent-edit-perm-select"
                        value={effectivePerm}
                        onChange={(e) => setPerm(e.target.value as PermissionMode)}
                      >
                        {allowedPerms.map((mode) => (
                          <option key={mode} value={mode}>
                            {PERMISSION_LABELS[mode]}
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>
                  {!profile.modelConfig.model && (
                    <small data-testid="agent-engine-default-warning" className="muted">
                      未指定模型，按引擎默认、全局默认、引擎自选的顺序继承。
                    </small>
                  )}
                  <ModelConfigField
                    key={profile.id + engine}
                    full
                    variantMode="grouped"
                    onInvalidChange={setInvalid}
                    testId="agent-edit-model-input"
                    {...(engineMeta ? { engineMeta } : {})}
                    {...(engineAliases ? { aliases: engineAliases } : {})}
                    {...(engDefaults ? { configuredDefault: engDefaults } : {})}
                    value={profile.modelConfig}
                    onChange={(modelConfig) => patchProfile({ modelConfig })}
                  />
                  {plans.profiles.length > 1 && (
                    <button
                      type="button"
                      disabled={profile.id === active.id || busy}
                      onClick={() => {
                        setInvalid(false);
                        removeProfile();
                      }}
                    >
                      {profile.id === active.id ? '更换主用后可删除' : '删除此方案'}
                    </button>
                  )}
                </fieldset>
              </div>

              <details
                className="agent-more-settings"
                data-testid="agent-more-settings"
                open={moreOpen}
                onToggle={(e) => setMoreOpen(e.currentTarget.open)}
              >
                <summary data-testid="agent-more-settings-toggle">
                  更多设置 · {id ? `${id}.md · ` : ''}保存层：{LAYER_SHORT[layer]}
                  {requiredLocks.length > 0 ? ` · ${requiredLocks.length} 个资源锁` : ''}
                </summary>
                <div className="agent-more-settings-body">
                  <div className="grid-2" style={{ gap: 10 }}>
                    <label className="col" style={{ gap: 4 }}>
                      <span className="muted">智能体标识</span>
                      <input
                        className="mono"
                        data-testid="agent-edit-id-input"
                        value={id}
                        disabled={!isNew}
                        placeholder="例如 security-auditor"
                        onChange={(e) => setId(e.target.value)}
                      />
                    </label>
                    <label className="col" style={{ gap: 4 }}>
                      <span className="muted">保存配置层</span>
                      <select
                        data-testid="agent-edit-layer-select"
                        value={layer}
                        onChange={(e) => setLayer(e.target.value as 'global' | 'workspace')}
                      >
                        <option value="workspace" disabled={!hasActiveWorkspace}>
                          当前工作区层
                        </option>
                        <option value="global">全局用户层</option>
                      </select>
                    </label>
                  </div>

                  <AgentResourceLocks
                    workspace={activeWs}
                    selected={requiredLocks}
                    onChange={(ids) => {
                      setDirty(true);
                      setRequiredLocks(ids);
                    }}
                  />
                </div>
              </details>
            </section>
            <section hidden={tab !== 1}>
              <div className="col" style={{ gap: 6 }}>
                <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 6 }}>
                  <span className="muted">
                    人设正文（支持插入变量与动态提示词引用胶囊；点击胶囊编辑参数）
                  </span>
                  <div className="row" style={{ gap: 6 }}>
                    <button type="button" onClick={() => setShowExpanded((p) => !p)}>
                      {showExpanded ? '隐藏展开预览' : '展开预览'}
                    </button>
                    <button type="button" onClick={() => setShowRaw((p) => !p)}>
                      {showRaw ? '隐藏落盘原文' : '查看落盘原文'}
                    </button>
                  </div>
                </div>

                <div>
                  <div className="nan-capsule-toolbar">
                    <div className="row" style={{ gap: 6 }}>
                      <button type="button" onClick={() => editorRef.current?.insertToken('{{input}}')}>
                        + 用户输入
                      </button>
                      <button
                        type="button"
                        onClick={() => editorRef.current?.insertToken('{{workspace.path}}')}
                      >
                        + 当前工作区
                      </button>
                      <button
                        type="button"
                        className="btn-amber-outline"
                        data-testid="agent-insert-prompt-btn"
                        onClick={() => setInsertModal({ mode: 'insert' })}
                      >
                        + 插入动态提示词
                      </button>
                    </div>
                    <span className="muted">{'支持 {{prompt:<id> | [...]}}'}</span>
                  </div>
                  <PromptCapsuleEditor
                    ref={editorRef}
                    testId="agent-capsule-editor"
                    mode="agent"
                    value={persona}
                    onChange={(value) => {
                      setPersona(value);
                      setDirty(true);
                    }}
                    promptOptions={promptOptions}
                    {...(workspaceTitle ? { workspaceTitle } : {})}
                    placeholder="编写智能体人设正文…"
                    onClickPromptRef={(payload) =>
                      setInsertModal({
                        mode: 'edit',
                        initialRef: payload.ref,
                        initialArgs: payload.args,
                        occurrenceIndex: payload.occurrenceIndex,
                      })
                    }
                  />
                </div>

                {showExpanded && (
                  <AgentPromptPreview
                    template={persona}
                    promptOptions={promptOptions}
                    {...(workspacePath ? { workspacePath } : {})}
                    {...(workspaceTitle ? { workspaceTitle } : {})}
                  />
                )}

                {showRaw && <pre className="asset-pre">{persona}</pre>}
              </div>
            </section>
            <section hidden={tab !== 2} data-testid="agent-assets-panel">
              <div className="col" style={{ gap: 6 }}>
                <span className="muted">挂载资产</span>
                <div className="nan-asset-picker-grid" data-testid="asset-content-viewer">
                  {renderAssetPickerGroup('rules', '规则')}
                  {renderAssetPickerGroup('skills', '技能')}
                  {renderAssetPickerGroup('mcp', 'MCP 清单')}
                  {renderAssetPickerGroup('prompts', '提示词片段')}
                </div>
              </div>
            </section>
            {errMsg && <div className="notice-banner error">{errMsg}</div>}
          </div>

          <div className="modal-footer">
            {discard ? (
              <div className="row" data-testid="agent-discard-confirm">
                <span>放弃未保存的修改？</span>
                <button type="button" onClick={() => setDiscard(false)}>
                  继续编辑
                </button>
                <button type="button" data-testid="agent-discard-confirm-btn" onClick={onClose}>
                  放弃修改
                </button>
              </div>
            ) : (
              <span className="muted">
                {dirty || isNew ? `将保存到「${LAYER_SHORT[layer]}」` : '直接修改内容后显示保存'}
              </span>
            )}
            <div className="row">
              <button type="button" data-testid="agent-edit-cancel-btn" disabled={busy} onClick={close}>
                {dirty || isNew ? '取消' : '关闭'}
              </button>
              {(dirty || isNew) && (
                <button
                  type="button"
                  className="btn-amber-solid"
                  data-testid="agent-edit-save-btn"
                  disabled={busy || invalid || discard || duplicate}
                  onClick={() => void handleSave()}
                >
                  {busy ? '保存中…' : `保存到「${LAYER_SHORT[layer]}」`}
                </button>
              )}
            </div>
          </div>
        </div>
      </div>

      <PromptInsertModal
        open={insertModal !== null}
        mode={insertModal?.mode ?? 'insert'}
        promptOptions={promptOptions}
        {...(insertModal?.initialRef !== undefined ? { initialRef: insertModal.initialRef } : {})}
        {...(insertModal?.initialArgs !== undefined ? { initialArgs: insertModal.initialArgs } : {})}
        {...(workspacePath ? { workspacePath } : {})}
        {...(workspaceTitle ? { workspaceTitle } : {})}
        onClose={() => setInsertModal(null)}
        onConfirm={(serialized) => {
          if (insertModal?.mode === 'edit' && insertModal.occurrenceIndex !== undefined) {
            const refs = findDynamicPromptRefs(persona);
            const target = refs[insertModal.occurrenceIndex];
            if (target) {
              setDirty(true);
              setPersona(`${persona.slice(0, target.start)}${serialized}${persona.slice(target.end)}`);
            }
          } else {
            editorRef.current?.insertToken(serialized);
          }
          setInsertModal(null);
        }}
      />
    </>
  );
}
