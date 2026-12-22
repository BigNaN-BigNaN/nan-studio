import type {
  AgentCatalogEntry,
  EngineId,
  EngineStatus,
  PermissionMode,
  PromptAssetLike,
  ResolvedAssetItem,
  ResolvedEngineDefaults,
  SettingsConfig,
} from '@nan-studio/protocol';
import {
  findDynamicPromptRefs,
  getEffectiveWorkspaceResourceLocks,
  isWorkspaceResourceLocksEnabled,
} from '@nan-studio/protocol';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useStudio } from '../../studio/StudioContext.js';
import { ModelSelect } from '../ModelSelect.js';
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

export interface AgentEditModalProps {
  readonly open: boolean;
  readonly agent: AgentCatalogEntry | null; // null = create new
  readonly initialMode: 'preview' | 'edit';
  readonly allAssets: readonly ResolvedAssetItem[];
  readonly promptOptions: readonly PromptAssetLike[];
  readonly engines: readonly EngineStatus[];
  readonly settings: SettingsConfig;
  readonly engineDefaults?: Readonly<Record<EngineId, ResolvedEngineDefaults>>;
  readonly hasActiveWorkspace: boolean;
  readonly workspacePath?: string;
  readonly workspaceTitle?: string;
  readonly onClose: () => void;
  readonly onSaved: (id: string) => void;
}

export function AgentEditModal({
  open,
  agent,
  initialMode,
  allAssets,
  promptOptions,
  engines,
  settings,
  engineDefaults,
  hasActiveWorkspace,
  workspacePath,
  workspaceTitle,
  onClose,
  onSaved,
}: AgentEditModalProps) {
  const { client, config, activeWorkspaceId, reloadConfig } = useStudio();
  const isNew = agent === null;
  const activeWs = config?.workspaces.find((w) => w.id === activeWorkspaceId);
  const availableLockRules = useMemo(
    () => getEffectiveWorkspaceResourceLocks(activeWs, { includeDisabled: true }),
    [activeWs],
  );
  const locksEnabled = isWorkspaceResourceLocksEnabled(activeWs);

  const [mode, setMode] = useState<'preview' | 'edit'>(initialMode);
  const [layer, setLayer] = useState<'global' | 'workspace'>('global');
  const [id, setId] = useState('');
  const [name, setName] = useState('');
  const [engine, setEngine] = useState<EngineId>('codex');
  const [model, setModel] = useState('');
  const [perm, setPerm] = useState<PermissionMode>('read_only');
  const [desc, setDesc] = useState('');
  const [persona, setPersona] = useState('');
  const [requiredLocks, setRequiredLocks] = useState<string[]>([]);
  const [customLockInput, setCustomLockInput] = useState('');
  const [mounted, setMounted] = useState<{
    rules: string[];
    skills: string[];
    mcp: string[];
    prompts: string[];
  }>({ rules: [], skills: [], mcp: [], prompts: [] });
  const [showRaw, setShowRaw] = useState(false);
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
    setMode(isNew ? 'edit' : initialMode);
    setErrMsg(null);
    setShowRaw(false);
    setInsertModal(null);
    if (agent) {
      setLayer(
        agent.layer === 'workspace' && hasActiveWorkspace
          ? 'workspace'
          : hasActiveWorkspace
            ? 'workspace'
            : 'global',
      );
      setId(agent.id);
      setName(agent.config?.name ?? agent.id);
      setEngine(agent.config?.engine ?? 'codex');
      setModel(agent.config?.rawModel ?? '');
      setPerm(agent.config?.permission.mode ?? 'read_only');
      setDesc(agent.config?.description ?? '');
      setPersona(agent.config?.persona ?? '');
      setRequiredLocks([...(agent.config?.requiredLocks ?? [])]);
      setCustomLockInput('');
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
      setEngine('codex');
      setModel('');
      setPerm('read_only');
      setDesc('');
      setPersona('请基于工作区 {{workspace.path}} 协助我完成以下任务：\n\n{{input}}');
      setRequiredLocks([]);
      setCustomLockInput('');
      setMounted({ rules: [], skills: [], mcp: [], prompts: [] });
    }
  }, [open, agent, isNew, initialMode, hasActiveWorkspace]);

  const userAssets = useMemo(() => allAssets.filter((a) => !isSystemStrategyPrompt(a)), [allAssets]);

  if (!open) return null;

  const engineMeta = engines.find((e) => e.id === engine);
  const engineAliases = settings.engines[engine]?.aliases;
  const engDefaults = engineDefaults?.[engine];

  const toggleMount = (kind: 'rules' | 'skills' | 'mcp' | 'prompts', assetId: string) => {
    setMounted((prev) => {
      const cur = prev[kind];
      const next = cur.includes(assetId) ? cur.filter((x) => x !== assetId) : [...cur, assetId];
      return { ...prev, [kind]: next };
    });
  };

  const handleSave = async () => {
    const cleanId = id.trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(cleanId)) {
      setErrMsg('智能体 ID 须匹配 ^[a-z0-9][a-z0-9_-]{0,63}$');
      return;
    }
    if (!name.trim() || !persona.trim()) {
      setErrMsg('智能体名称与人设正文均不能为空。');
      return;
    }
    setBusy(true);
    setErrMsg(null);
    try {
      const md = serializeAgentMarkdown({
        schemaVersion: agent?.config?.schemaVersion ?? 1,
        name: name.trim(),
        engine,
        ...(model.trim() ? { model: model.trim() } : {}),
        permission: perm,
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
                  disabled={mode !== 'edit'}
                  checked={mounted[kind].includes(it.id)}
                  onChange={() => toggleMount(kind, it.id)}
                />
                <span>{getAssetTitle(it)}</span>
              </label>
              <span className="pill mono">{it.id}</span>
            </div>
          ))
        )}
      </div>
    );
  };

  return (
    <>
      <div className="modal-backdrop" data-testid="agent-edit-modal" role="dialog" aria-modal="true">
        <button
          type="button"
          className="modal-scrim-btn"
          aria-label="关闭弹窗"
          disabled={busy}
          onClick={onClose}
        />
        <div className="modal-dialog">
          <div className="modal-header">
            <div className="modal-title-group">
              <strong className="section-title" style={{ fontSize: 15 }}>
                {isNew ? '新建智能体' : (agent.config?.name ?? agent.id)}
              </strong>
              {id && <span className="pill mono">{id}.md</span>}
              {agent && <span className="pill">{LAYER_LABELS[agent.layer]}</span>}
              {mode === 'edit' && <span className="pill accent">写入：{LAYER_SHORT[layer]}</span>}
            </div>
            <div className="row">
              {!isNew && (
                <div className="nan-seg">
                  <button
                    type="button"
                    className={`nan-seg-btn ${mode === 'preview' ? 'active' : ''}`}
                    onClick={() => setMode('preview')}
                  >
                    展开预览
                  </button>
                  <button
                    type="button"
                    className={`nan-seg-btn ${mode === 'edit' ? 'active' : ''}`}
                    onClick={() => setMode('edit')}
                  >
                    {agent.layer === 'builtin' ? '派生编辑' : '编辑'}
                  </button>
                </div>
              )}
              <button type="button" disabled={busy} onClick={onClose}>
                ×
              </button>
            </div>
          </div>

          <div className="modal-body">
            {agent?.layer === 'builtin' && mode === 'edit' && (
              <div className="notice-banner warn">
                内置智能体为只读；保存后将在「{LAYER_LABELS[layer]}」生成同 ID
                覆写文件（删除覆写即恢复内置）。
              </div>
            )}

            <div className="grid-2" style={{ gap: 10 }}>
              <label className="col" style={{ gap: 4 }}>
                <span className="muted">智能体 ID（文件名 &lt;id&gt;.md）</span>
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
                  disabled={mode !== 'edit'}
                  value={layer}
                  onChange={(e) => setLayer(e.target.value as 'global' | 'workspace')}
                >
                  <option value="workspace" disabled={!hasActiveWorkspace}>
                    当前工作区层 (.ns/agents)
                  </option>
                  <option value="global">全局用户层 (config/agents)</option>
                </select>
              </label>
              <label className="col" style={{ gap: 4 }}>
                <span className="muted">显示名称</span>
                <input
                  data-testid="agent-edit-name-input"
                  disabled={mode !== 'edit'}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
              </label>
              <label className="col" style={{ gap: 4 }}>
                <span className="muted">权限模式</span>
                <select
                  data-testid="agent-edit-perm-select"
                  disabled={mode !== 'edit'}
                  value={perm}
                  onChange={(e) => setPerm(e.target.value as PermissionMode)}
                >
                  <option value="read_only">只读（read_only）</option>
                  <option value="auto">全自动（auto）</option>
                  <option value="ask">逐次询问（ask）</option>
                </select>
              </label>
              <label className="col" style={{ gap: 4 }}>
                <span className="muted">执行引擎</span>
                <select
                  data-testid="agent-edit-engine-select"
                  disabled={mode !== 'edit'}
                  value={engine}
                  onChange={(e) => {
                    setEngine(e.target.value as EngineId);
                    setModel('');
                  }}
                >
                  {ENGINE_OPTIONS.map((eng) => (
                    <option key={eng} value={eng}>
                      {eng}
                    </option>
                  ))}
                </select>
              </label>
              <div className="col" style={{ gap: 4 }}>
                <span className="muted">模型（留空跟随引擎默认，选假名持久化 @name）</span>
                <ModelSelect
                  testId="agent-edit-model-input"
                  {...(engineMeta ? { engineMeta } : {})}
                  {...(engineAliases ? { aliases: engineAliases } : {})}
                  {...(engDefaults ? { configuredDefault: engDefaults } : {})}
                  value={model}
                  onChange={setModel}
                />
              </div>
            </div>

            <label className="col" style={{ gap: 4 }}>
              <span className="muted">一句话描述</span>
              <input disabled={mode !== 'edit'} value={desc} onChange={(e) => setDesc(e.target.value)} />
            </label>

            {/* Persona with Reference Capsules */}
            <div className="col" style={{ gap: 6 }}>
              <div className="row" style={{ justifyContent: 'space-between' }}>
                <span className="muted">
                  {mode === 'edit'
                    ? '人设正文（支持插入变量与动态 Prompt 引用胶囊；点击胶囊编辑参数）'
                    : '人设展开预览（动态引用实时展开 + 参数高亮）'}
                </span>
                <button type="button" onClick={() => setShowRaw((p) => !p)}>
                  {showRaw ? '隐藏落盘原文' : '查看落盘原文'}
                </button>
              </div>

              {mode === 'edit' ? (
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
                        + 插入动态 Prompt
                      </button>
                    </div>
                    <span className="muted">{'支持 {{prompt:<id> | [...]}}'}</span>
                  </div>
                  <PromptCapsuleEditor
                    ref={editorRef}
                    testId="agent-capsule-editor"
                    mode="agent"
                    value={persona}
                    onChange={setPersona}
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
              ) : (
                <AgentPromptPreview
                  template={persona}
                  promptOptions={promptOptions}
                  {...(workspacePath ? { workspacePath } : {})}
                  {...(workspaceTitle ? { workspaceTitle } : {})}
                />
              )}

              {showRaw && <pre className="asset-pre">{persona}</pre>}
            </div>

            <div className="col" style={{ gap: 6 }}>
              <span className="muted">挂载资产（写入 frontmatter.assets）</span>
              <div className="nan-asset-picker-grid">
                {renderAssetPickerGroup('rules', 'Rules 规则')}
                {renderAssetPickerGroup('skills', 'Skills 技能')}
                {renderAssetPickerGroup('mcp', 'MCP 清单')}
                {renderAssetPickerGroup('prompts', 'Prompts 片段')}
              </div>
            </div>

            <div className="col" style={{ gap: 6 }} data-testid="agent-required-locks-section">
              <div className="row" style={{ justifyContent: 'space-between' }}>
                <span className="muted">执行前所需资源锁（写入 frontmatter.requiredLocks）</span>
                <span className={`pill ${locksEnabled ? 'green' : ''}`}>
                  {locksEnabled ? '工作区已开启锁' : '工作区未开启锁'}
                </span>
              </div>
              <div className="row" style={{ flexWrap: 'wrap', gap: 8 }}>
                {availableLockRules.map((rule) => {
                  const checked = requiredLocks.includes(rule.id);
                  return (
                    <label key={rule.id} className="row" style={{ gap: 4, fontSize: 12, cursor: 'pointer' }}>
                      <input
                        type="checkbox"
                        disabled={mode !== 'edit'}
                        data-testid={`agent-lock-check-${rule.id}`}
                        checked={checked}
                        onChange={() =>
                          setRequiredLocks((prev) =>
                            checked ? prev.filter((x) => x !== rule.id) : [...prev, rule.id],
                          )
                        }
                      />
                      <span>{rule.label ?? rule.id}</span>
                      <span className="pill mono">{rule.id}</span>
                    </label>
                  );
                })}
                {requiredLocks
                  .filter((rid) => !availableLockRules.some((r) => r.id === rid))
                  .map((rid) => (
                    <span key={rid} className="pill mono">
                      {rid}
                      {mode === 'edit' && (
                        <button
                          type="button"
                          style={{ marginLeft: 4, padding: '0 4px', fontSize: 10 }}
                          onClick={() => setRequiredLocks((prev) => prev.filter((x) => x !== rid))}
                        >
                          ×
                        </button>
                      )}
                    </span>
                  ))}
              </div>
              {mode === 'edit' && (
                <div className="row" style={{ gap: 6 }}>
                  <input
                    data-testid="agent-custom-lock-input"
                    placeholder="添加自定义锁标识（如 db-migrate）"
                    value={customLockInput}
                    onChange={(e) => setCustomLockInput(e.target.value)}
                    style={{ maxWidth: 240 }}
                  />
                  <button
                    type="button"
                    data-testid="agent-custom-lock-add-btn"
                    onClick={() => {
                      const clean = customLockInput.trim();
                      if (!clean) return;
                      setRequiredLocks((prev) => (prev.includes(clean) ? prev : [...prev, clean]));
                      setCustomLockInput('');
                    }}
                  >
                    添加
                  </button>
                </div>
              )}
            </div>

            {errMsg && <div className="notice-banner error">{errMsg}</div>}
          </div>

          <div className="modal-footer">
            <span className="muted">保存后立即触发 ConfigSnapshot 热更新</span>
            <div className="row">
              <button type="button" disabled={busy} onClick={onClose}>
                关闭
              </button>
              {mode === 'edit' && (
                <button
                  type="button"
                  className="btn-amber-solid"
                  data-testid="agent-edit-save-btn"
                  disabled={busy}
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
