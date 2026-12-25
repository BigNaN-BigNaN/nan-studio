import type {
  AssistantPromptTreeConfig,
  AssistantSettings,
  AssistMode,
  ConfigLayer,
  EngineId,
  PromptContributionNode,
} from '@nan-studio/protocol';
import {
  ASSISTANT_AGENT_ID,
  appendContributionNode,
  contributionIds,
  diffMissingBuiltinNodes,
  findContributionNode,
  moveContributionNodeSibling,
  removeContributionNode,
  STUDIO_GUIDE_AGENT_ID,
  updateContributionNode,
  validateContributionTree,
} from '@nan-studio/protocol';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { LAYER_SHORT, toPromptAssetLikes } from '../components/assets/assetFormatters.js';
import {
  PromptCapsuleEditor,
  type PromptCapsuleEditorHandle,
} from '../components/assets/PromptCapsuleEditor.js';
import { PromptInsertModal } from '../components/assets/PromptInsertModal.js';
import { AssistantPromptNodeEditor } from '../components/assistant/AssistantPromptNodeEditor.js';
import { AssistantPromptPreviewPane } from '../components/assistant/AssistantPromptPreviewPane.js';
import { ModelConfigField, modelPayload } from '../components/ModelSelect.js';
import { useInteraction } from '../interaction/InteractionContext.js';
import { useStudio } from '../studio/StudioContext.js';

const KIND_LABELS: Readonly<Record<PromptContributionNode['kind'], string>> = {
  group: '分组',
  persona: '人设',
  asset: '资产',
  slot: '槽位',
  inline: '内联',
};

function createNewNode(
  kind: PromptContributionNode['kind'],
  defaultAssetKey: string,
): PromptContributionNode {
  const id = `custom.${kind}.${Date.now().toString(36).slice(-5)}`;
  switch (kind) {
    case 'group':
      return { id, kind: 'group', title: '自定义分组', autoHeading: true, headingLevel: 2, children: [] };
    case 'persona':
      return { id, kind: 'persona', title: '助理人设' };
    case 'slot':
      return { id, kind: 'slot', title: '环境名册', slotKey: 'roster' };
    case 'asset':
      return {
        id,
        kind: 'asset',
        title: defaultAssetKey ? `资产：${defaultAssetKey}` : '提示词资产',
        assetKey: defaultAssetKey,
      };
    case 'inline':
      return { id, kind: 'inline', title: '自定义内联提示词', text: '' };
  }
}

export interface AssistantSettingsViewProps {
  readonly onOpenStudioGuide?: () => void;
}

export function AssistantSettingsView({ onOpenStudioGuide }: AssistantSettingsViewProps = {}) {
  const {
    client,
    config,
    engines,
    activeWorkspaceId,
    reloadConfig,
    refreshEngineModels,
    setAgentsSubTab,
    setView,
  } = useStudio();
  const { showToast } = useInteraction();

  const personaEditorRef = useRef<PromptCapsuleEditorHandle | null>(null);
  const personaCardRef = useRef<HTMLDivElement | null>(null);

  // Top card: Assistant basic settings (strictly read-only Plan orchestrator)
  const curAssistant = config?.settings.assistant;
  const [name, setName] = useState(curAssistant?.name ?? '统筹助理');
  const [selectedEngine, setEngine] = useState<EngineId | ''>(curAssistant?.engine ?? '');
  const [invalidModel, setInvalidModel] = useState(false);
  const [model, setModel] = useState<import('@nan-studio/protocol').ModelConfig>({});
  const [branchAssist, setBranchAssist] = useState<AssistMode>(curAssistant?.branchAssist ?? 'propose');
  const [joinAssist, setJoinAssist] = useState<AssistMode>(curAssistant?.joinAssist ?? 'propose');
  const [persona, setPersona] = useState(curAssistant?.persona ?? '');
  const [savingSettings, setSavingSettings] = useState(false);
  const [refreshingModels, setRefreshingModels] = useState(false);
  const [personaInsertOpen, setPersonaInsertOpen] = useState(false);
  const [statusError, setStatusError] = useState<string | null>(null);

  useEffect(() => {
    const a = config?.settings.assistant;
    setName(a?.name ?? '统筹助理');
    setEngine(a?.engine ?? '');
    setModel(a?.modelConfig ?? (a?.model ? { model: a.model } : {}));
    setBranchAssist(a?.branchAssist ?? 'propose');
    setJoinAssist(a?.joinAssist ?? 'propose');
    setPersona(a?.persona ?? '');
  }, [config?.settings.assistant]);

  // Prompt Assembly Blocks state
  const [editLayer, setEditLayer] = useState<Exclude<ConfigLayer, 'builtin'>>('global');
  const activeWorkspace = useMemo(
    () => config?.workspaces.find((w) => w.id === activeWorkspaceId) ?? config?.workspaces[0] ?? null,
    [config?.workspaces, activeWorkspaceId],
  );
  const hasActiveWorkspace = Boolean(activeWorkspace);

  const effectiveTreeEntry = useMemo(
    () => config?.promptTrees?.find((t) => t.id === 'assistant') ?? config?.promptTrees?.[0] ?? null,
    [config?.promptTrees],
  );
  const builtinTreeEntry = useMemo(
    () => config?.promptTreeLayers?.builtin?.find((t) => t.id === 'assistant') ?? null,
    [config?.promptTreeLayers],
  );
  const layerOverrideEntry = useMemo(
    () => config?.promptTreeLayers?.[editLayer]?.find((t) => t.id === 'assistant') ?? null,
    [config?.promptTreeLayers, editLayer],
  );

  const [draftNodes, setDraftNodes] = useState<readonly PromptContributionNode[]>(
    () => layerOverrideEntry?.config?.nodes ?? effectiveTreeEntry?.config?.nodes ?? [],
  );
  const [treeDirty, setTreeDirty] = useState(false);
  const [savingTree, setSavingTree] = useState(false);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});

  useEffect(() => {
    if (editLayer === 'workspace' && !hasActiveWorkspace) {
      setEditLayer('global');
    }
  }, [editLayer, hasActiveWorkspace]);

  useEffect(() => {
    if (treeDirty) return;
    const nextNodes = layerOverrideEntry?.config?.nodes ?? effectiveTreeEntry?.config?.nodes ?? [];
    setDraftNodes(nextNodes);
    setSelectedNodeId((prev) =>
      prev && findContributionNode(nextNodes, prev) ? prev : (nextNodes[0]?.id ?? null),
    );
  }, [effectiveTreeEntry, layerOverrideEntry, treeDirty]);

  const promptAssets = useMemo(
    () => (config?.assets ?? []).filter((a) => a.kind === 'prompts'),
    [config?.assets],
  );
  const promptOptions = useMemo(() => toPromptAssetLikes(config?.assets ?? []), [config?.assets]);
  const promptAssetIdSet = useMemo(() => new Set(promptAssets.map((a) => a.id)), [promptAssets]);

  const selectedNode = useMemo(
    () => (selectedNodeId ? (findContributionNode(draftNodes, selectedNodeId) ?? null) : null),
    [draftNodes, selectedNodeId],
  );

  const builtinNodes = builtinTreeEntry?.config?.nodes ?? [];
  const recoveryBlock = findContributionNode(draftNodes, 'plan.auto-recovery');
  const builtinNode = selectedNode && findContributionNode(builtinNodes, selectedNode.id);
  const missingBuiltins = useMemo(
    () => diffMissingBuiltinNodes(draftNodes, builtinNodes),
    [draftNodes, builtinNodes],
  );
  const validationWarnings = useMemo(
    () => validateContributionTree(draftNodes, promptAssetIdSet),
    [draftNodes, promptAssetIdSet],
  );

  const resolution = config?.assistantEngineResolution;
  const engine =
    selectedEngine ||
    (resolution?.kind === 'ready' && resolution.source !== 'explicit' ? resolution.engine : undefined);
  const effectiveEngineMeta = engines.find((e) => e.id === engine);
  const effectiveAliases = engine ? config?.settings.engines[engine]?.aliases : undefined;
  const effectiveEngineDefaults = engine ? config?.engineDefaults?.[engine] : undefined;

  const handleSaveAssistantSettings = async () => {
    if (!config) return;
    setSavingSettings(true);
    setStatusError(null);
    try {
      const nextAssistant: AssistantSettings = {
        name: name.trim() || '统筹助理',
        ...(selectedEngine ? { engine: selectedEngine } : {}),
        ...modelPayload(model),
        permission: 'read_only',
        persona,
        branchAssist,
        joinAssist,
      };
      const nextSettings = {
        ...config.settings,
        assistant: nextAssistant,
      };
      const res = await client.putConfig(
        'settings',
        'settings',
        JSON.stringify(nextSettings, null, 2),
        config.settingsEtag,
      );
      if (!res.ok) {
        setStatusError(`保存助理配置失败（${res.error.code}）：${res.error.message}`);
        return;
      }
      await reloadConfig();
      showToast('已保存助理配置');
    } finally {
      setSavingSettings(false);
    }
  };

  const handleSwitchLayer = (nextLayer: Exclude<ConfigLayer, 'builtin'>) => {
    if (nextLayer === editLayer) return;
    setEditLayer(nextLayer);
    setTreeDirty(false);
  };

  const mutateNodes = useCallback((next: readonly PromptContributionNode[]) => {
    setDraftNodes(next);
    setTreeDirty(true);
  }, []);

  const handleChangeNode = useCallback(
    (nodeId: string, updater: (cur: PromptContributionNode) => PromptContributionNode) => {
      mutateNodes(updateContributionNode(draftNodes, nodeId, updater));
    },
    [draftNodes, mutateNodes],
  );

  const handleAddNode = useCallback(
    (parentId: string | null, kind: PromptContributionNode['kind']) => {
      const created = createNewNode(kind, promptAssets[0]?.id ?? '');
      mutateNodes(appendContributionNode(draftNodes, parentId, created));
      setSelectedNodeId(created.id);
    },
    [draftNodes, mutateNodes, promptAssets],
  );

  const handleSaveTree = async () => {
    if (editLayer === 'workspace' && !hasActiveWorkspace) {
      setStatusError('当前没有激活工作区，无法保存到工作区层');
      return;
    }
    setSavingTree(true);
    setStatusError(null);
    try {
      const doc: AssistantPromptTreeConfig = {
        schemaVersion: 1,
        id: 'assistant',
        baseBuiltinVersion: builtinTreeEntry?.config?.baseBuiltinVersion ?? 3,
        baseBuiltinIds: contributionIds(builtinNodes),
        nodes: draftNodes,
        updatedAtMs: Date.now(),
      };
      const res = await client.putConfig(
        'prompt-trees',
        'assistant',
        JSON.stringify(doc, null, 2),
        layerOverrideEntry?.etag ?? '*',
        editLayer,
      );
      if (!res.ok) {
        setStatusError(`保存积木树失败（${res.error.code}）：${res.error.message}`);
        return;
      }
      setTreeDirty(false);
      await reloadConfig();
      showToast(`已保存提示词积木树到「${LAYER_SHORT[editLayer]}」层`);
    } finally {
      setSavingTree(false);
    }
  };

  const handleResetLayerTree = async () => {
    if (!layerOverrideEntry) return;
    setSavingTree(true);
    setStatusError(null);
    try {
      const res = await client.deleteConfig('prompt-trees', 'assistant', layerOverrideEntry.etag, editLayer);
      if (!res.ok) {
        setStatusError(`重置积木树失败（${res.error.code}）：${res.error.message}`);
        return;
      }
      setTreeDirty(false);
      await reloadConfig();
      showToast(`已移除「${LAYER_SHORT[editLayer]}」层积木树覆写`);
    } finally {
      setSavingTree(false);
    }
  };

  const renderTreeRows = (nodes: readonly PromptContributionNode[], depth: number) =>
    nodes.map((node, idx) => {
      const isGroup = node.kind === 'group';
      const isCollapsed = isGroup && Boolean(collapsedGroups[node.id]);
      const isSelected = selectedNodeId === node.id;
      const isEnabled = node.enabled !== false;
      const hasWhen = Boolean(node.when?.facets || node.when?.hasSlots);

      return (
        <div key={node.id} className="col" style={{ gap: 2 }}>
          <div
            className={`assistant-tree-row ${isSelected ? 'active' : ''} ${!isEnabled ? 'disabled' : ''}`}
            style={{ paddingLeft: 6 + depth * 14 }}
            data-testid={`assistant-tree-node-${node.id}`}
          >
            {isGroup ? (
              <button
                type="button"
                className="assistant-tree-caret"
                onClick={() => setCollapsedGroups((p) => ({ ...p, [node.id]: !p[node.id] }))}
              >
                {isCollapsed ? '▸' : '▾'}
              </button>
            ) : (
              <span style={{ width: 14, display: 'inline-block' }} />
            )}

            <input
              type="checkbox"
              aria-label={`启用 ${node.title}`}
              data-testid={`assistant-tree-toggle-${node.id}`}
              checked={isEnabled}
              onChange={(e) => handleChangeNode(node.id, (cur) => ({ ...cur, enabled: e.target.checked }))}
            />

            <button
              type="button"
              className="assistant-tree-select"
              onClick={() => setSelectedNodeId(node.id)}
            >
              <span className="pill" style={{ fontSize: 10, padding: '1px 5px' }}>
                {KIND_LABELS[node.kind]}
              </span>
              <span className="assistant-tree-title" title={node.title}>
                {node.title}
              </span>
              {hasWhen && (
                <span className="pill accent" style={{ fontSize: 10, padding: '1px 5px' }}>
                  条件
                </span>
              )}
            </button>

            <div className="row" style={{ gap: 2 }}>
              <button
                type="button"
                title="上移"
                disabled={idx === 0}
                style={{ padding: '1px 5px', fontSize: 11 }}
                onClick={() => mutateNodes(moveContributionNodeSibling(draftNodes, node.id, 'up'))}
              >
                ↑
              </button>
              <button
                type="button"
                title="下移"
                disabled={idx === nodes.length - 1}
                style={{ padding: '1px 5px', fontSize: 11 }}
                onClick={() => mutateNodes(moveContributionNodeSibling(draftNodes, node.id, 'down'))}
              >
                ↓
              </button>
              <button
                type="button"
                className="danger"
                title="删除积木"
                data-testid={`assistant-tree-del-${node.id}`}
                style={{ padding: '1px 5px', fontSize: 11 }}
                onClick={() => {
                  const next = removeContributionNode(draftNodes, node.id);
                  mutateNodes(next);
                  if (selectedNodeId === node.id) {
                    setSelectedNodeId(next[0]?.id ?? null);
                  }
                }}
              >
                ×
              </button>
            </div>
          </div>

          {isGroup && !isCollapsed && node.children.length > 0 && renderTreeRows(node.children, depth + 1)}
        </div>
      );
    });

  return (
    <div className="assistant-settings col" style={{ gap: 14 }} data-testid="assistant-settings-view">
      {statusError && <div className="notice-banner red">{statusError}</div>}

      {/* Card 1: Assistant Basic Configuration */}
      <div className="card col" style={{ gap: 12 }} ref={personaCardRef} data-testid="assistant-profile-card">
        <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
          <div className="col" style={{ gap: 2 }}>
            <div className="row" style={{ gap: 8 }}>
              <strong style={{ fontSize: 15 }}>规划统筹助理基础配置</strong>
              <span className="pill accent mono">{ASSISTANT_AGENT_ID}</span>
              <span className="pill" data-testid="assistant-readonly-badge">
                只读统筹（只拉人、不干活）
              </span>
            </div>
            <span className="muted" style={{ fontSize: 12 }}>
              统筹助理仅在「规划图（Plan）」中负责只读代码分析、需求对齐与拆分支点将指派，绝不直接修改任何文件；平台问答与智能体/轻度流/Prompt
              创建请使用内置智能体 <code className="mono">{STUDIO_GUIDE_AGENT_ID}</code>。
            </span>
          </div>
          <div className="row" style={{ gap: 8 }}>
            <button
              type="button"
              data-testid="assistant-open-studio-guide-btn"
              onClick={() => {
                if (onOpenStudioGuide) {
                  onOpenStudioGuide();
                } else {
                  setAgentsSubTab('agents');
                }
              }}
            >
              查看内置配置智能体
            </button>
            <button
              type="button"
              className="btn-amber-solid"
              data-testid="assistant-save-settings-btn"
              disabled={invalidModel || savingSettings || !config}
              onClick={() => void handleSaveAssistantSettings()}
            >
              {savingSettings ? '保存中...' : '保存助理配置'}
            </button>
          </div>
        </div>

        <div className="row" style={{ gap: 10, flexWrap: 'wrap', alignItems: 'flex-end' }}>
          <label className="col" style={{ gap: 3, minWidth: 180 }}>
            <span className="muted">显示名称</span>
            <input
              data-testid="assistant-name-input"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </label>
          <label className="col" style={{ gap: 3, minWidth: 140 }}>
            <span className="muted">默认执行引擎</span>
            <select
              data-testid="assistant-engine-select"
              value={selectedEngine}
              onChange={(e) => {
                setEngine(e.target.value as EngineId);
                setModel({});
              }}
            >
              <option value="">自动继承{engine && !selectedEngine ? ` · ${engine}` : ''}</option>
              {(engines.length > 0
                ? engines.map((e) => e.id)
                : (['codex', 'claude', 'cursor', 'agy', 'codebuddy', 'native'] as EngineId[])
              ).map((eid) => (
                <option key={eid} value={eid}>
                  {eid}
                </option>
              ))}
            </select>
          </label>
          <div className="col" style={{ gap: 3, minWidth: 230, flex: 1 }}>
            <span className="muted">默认模型 / 假名</span>
            <ModelConfigField
              agentRef={ASSISTANT_AGENT_ID}
              onInvalidChange={setInvalidModel}
              full
              testId="assistant-model-select"
              {...(effectiveEngineMeta ? { engineMeta: effectiveEngineMeta } : {})}
              {...(effectiveAliases ? { aliases: effectiveAliases } : {})}
              {...(effectiveEngineDefaults ? { configuredDefault: effectiveEngineDefaults } : {})}
              value={model}
              onChange={setModel}
              refreshing={refreshingModels}
              onRefreshModels={async () => {
                setRefreshingModels(true);
                try {
                  if (engine) await refreshEngineModels(engine);
                } finally {
                  setRefreshingModels(false);
                }
              }}
            />
          </div>
          <div className="col" style={{ gap: 3, minWidth: 140 }}>
            <span className="muted">权限策略（硬件锁定）</span>
            <span className="pill" style={{ height: 32, display: 'inline-flex', alignItems: 'center' }}>
              只读 (read_only)
            </span>
          </div>
          <label className="col" style={{ gap: 3, minWidth: 120 }}>
            <span className="muted">分支协助</span>
            <select value={branchAssist} onChange={(e) => setBranchAssist(e.target.value as AssistMode)}>
              <option value="propose">建议 (propose)</option>
              <option value="auto">自动 (auto)</option>
              <option value="off">关闭 (off)</option>
            </select>
          </label>
          <label className="col" style={{ gap: 3, minWidth: 120 }}>
            <span className="muted">汇合协助</span>
            <select value={joinAssist} onChange={(e) => setJoinAssist(e.target.value as AssistMode)}>
              <option value="propose">建议 (propose)</option>
              <option value="auto">自动 (auto)</option>
              <option value="off">关闭 (off)</option>
            </select>
          </label>
        </div>

        <div className="col" style={{ gap: 6 }}>
          <div className="row" style={{ justifyContent: 'space-between' }}>
            <span className="muted">
              助理人设（Persona，留空则使用内置自我开发规划人设；支持 {'{{prompt:<id>}}'}）
            </span>
            <button type="button" onClick={() => setPersonaInsertOpen(true)}>
              + 插入 Prompt 引用
            </button>
          </div>
          <PromptCapsuleEditor
            ref={personaEditorRef}
            mode="agent"
            testId="assistant-persona-editor"
            value={persona}
            onChange={setPersona}
            promptOptions={promptOptions}
            {...(activeWorkspace?.title ? { workspaceTitle: activeWorkspace.title } : {})}
            placeholder="留空即使用内置默认人设（负责工作规划图编排、智能体与轻度流规划）..."
            minHeight={96}
          />
          <PromptInsertModal
            open={personaInsertOpen}
            mode="insert"
            promptOptions={promptOptions}
            {...(activeWorkspace?.title ? { workspaceTitle: activeWorkspace.title } : {})}
            onClose={() => setPersonaInsertOpen(false)}
            onConfirm={(serializedRef) => {
              setPersonaInsertOpen(false);
              personaEditorRef.current?.insertToken(serializedRef);
            }}
          />
        </div>
      </div>

      {/* Card 2: Prompt Assembly Blocks Studio */}
      <div className="card col" style={{ gap: 12 }} data-testid="assistant-blocks-section">
        <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            <strong style={{ fontSize: 15 }}>助理提示词与拼装规则</strong>
            <span className="pill">
              当前生效层：{effectiveTreeEntry ? LAYER_SHORT[effectiveTreeEntry.layer] : '内置'}
            </span>
            {treeDirty && <span className="pill ask">有未保存修改</span>}
          </div>

          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            <div className="nan-seg" role="tablist" aria-label="积木树保存层级">
              <button
                type="button"
                role="tab"
                data-testid="assistant-layer-global"
                className={`nan-seg-btn ${editLayer === 'global' ? 'active' : ''}`}
                onClick={() => handleSwitchLayer('global')}
              >
                全局层 (global)
              </button>
              <button
                type="button"
                role="tab"
                data-testid="assistant-layer-workspace"
                disabled={!hasActiveWorkspace}
                className={`nan-seg-btn ${editLayer === 'workspace' ? 'active' : ''}`}
                onClick={() => handleSwitchLayer('workspace')}
                title={activeWorkspace ? `当前工作区：${activeWorkspace.title}` : '请先激活一个工作区'}
              >
                工作区层 (.ns)
              </button>
            </div>

            {layerOverrideEntry && (
              <button
                type="button"
                data-testid="assistant-tree-reset-btn"
                disabled={savingTree}
                onClick={() => void handleResetLayerTree()}
              >
                重置{LAYER_SHORT[editLayer]}覆写
              </button>
            )}

            <button
              type="button"
              className="btn-amber-solid"
              data-testid="assistant-tree-save-btn"
              disabled={savingTree}
              onClick={() => void handleSaveTree()}
            >
              {savingTree ? '保存中...' : `保存积木树到${LAYER_SHORT[editLayer]}`}
            </button>
          </div>
        </div>

        {/* Missing Builtin Blocks Banner */}
        {layerOverrideEntry?.config &&
          builtinTreeEntry?.config &&
          layerOverrideEntry.config.baseBuiltinVersion < builtinTreeEntry.config.baseBuiltinVersion && (
            <div className="pill ask">
              已自动补充新版规则，保留原有修改。保存前不会改写配置文件。失效的引用请在下方更换或移除。
            </div>
          )}
        {selectedNode && builtinNode && selectedNode.kind !== 'group' && (
          <details key={selectedNode.id}>
            <summary>对比所选规则与内置版本</summary>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
              {[
                { title: '当前设置', item: selectedNode, assets: config?.assets },
                { title: '内置设置', item: builtinNode, assets: config?.assetLayers?.builtin },
              ].map(({ title, item, assets }) => (
                <div key={title} style={{ minWidth: 0 }}>
                  <strong>
                    {title} · {item.title}（{item.enabled === false ? '停用' : '启用'}）
                  </strong>
                  <pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
                    {item.kind === 'asset'
                      ? (assets?.find((a) => a.kind === 'prompts' && a.id === item.assetKey)?.content ??
                        '引用的提示词已失效')
                      : JSON.stringify(item, null, 2)}
                  </pre>
                </div>
              ))}
            </div>
            <button
              type="button"
              onClick={() =>
                mutateNodes(updateContributionNode(draftNodes, selectedNode.id, () => builtinNode))
              }
            >
              采用内置积木设置（正文覆盖请在资产编辑区恢复）
            </button>
          </details>
        )}
        {missingBuiltins.length > 0 && (
          <div
            className="notice-banner ask row"
            style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 6 }}
          >
            <span>
              当前积木树相比最新内置模板缺少 {missingBuiltins.length} 块积木（
              {missingBuiltins
                .map((m) => m.node.title)
                .slice(0, 3)
                .join('、')}
              {missingBuiltins.length > 3 ? '…' : ''}）：
            </span>
            <div className="row" style={{ gap: 4, flexWrap: 'wrap' }}>
              {missingBuiltins.map((item) => (
                <button
                  key={item.node.id}
                  type="button"
                  style={{ fontSize: 11.5 }}
                  onClick={() => {
                    const targetParent =
                      item.parentId && findContributionNode(draftNodes, item.parentId)?.kind === 'group'
                        ? item.parentId
                        : null;
                    mutateNodes(appendContributionNode(draftNodes, targetParent, item.node));
                    setSelectedNodeId(item.node.id);
                  }}
                >
                  + 补入 {item.node.title}
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Health Warnings */}
        {validationWarnings.length > 0 && (
          <div className="col" style={{ gap: 4 }} data-testid="assistant-tree-warnings">
            {validationWarnings.map((w) => (
              <div key={`${w.code}-${w.nodeId ?? ''}`} className="notice-banner ask">
                [{w.code}] {w.message}
              </div>
            ))}
          </div>
        )}

        {!activeWorkspace && (
          <div className="notice-banner row" style={{ justifyContent: 'space-between' }}>
            <span>
              当前未绑定工作区；「工作区与配置环境」「环境名册」将在添加工作区后显示实时路径与资产列表。
            </span>
            <button type="button" onClick={() => setView('workspaces')}>
              前往配置工作区
            </button>
          </div>
        )}

        {/* 3-Column Assembly Studio */}
        <div className="assistant-blocks-grid">
          {/* Left: Tree Navigator */}
          <div className="card-subtle col" style={{ gap: 8 }} data-testid="assistant-tree-panel">
            <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 4 }}>
              <strong>积木结构树</strong>
              {recoveryBlock && (
                <button
                  type="button"
                  onClick={() => {
                    setSelectedNodeId(recoveryBlock.id);
                    requestAnimationFrame(() => document.getElementById('assistant-node-editor')?.focus());
                  }}
                >
                  自动修复规划 · {recoveryBlock.enabled === false ? '已停用' : '已启用'}
                </button>
              )}
              <div className="row" style={{ gap: 4, flexWrap: 'wrap' }}>
                <button type="button" style={{ fontSize: 11 }} onClick={() => handleAddNode(null, 'group')}>
                  +分组
                </button>
                <button type="button" style={{ fontSize: 11 }} onClick={() => handleAddNode(null, 'asset')}>
                  +资产
                </button>
                <button type="button" style={{ fontSize: 11 }} onClick={() => handleAddNode(null, 'inline')}>
                  +内联
                </button>
                <button type="button" style={{ fontSize: 11 }} onClick={() => handleAddNode(null, 'slot')}>
                  +槽位
                </button>
                <button type="button" style={{ fontSize: 11 }} onClick={() => handleAddNode(null, 'persona')}>
                  +人设
                </button>
              </div>
            </div>

            <div className="col" style={{ gap: 4, maxHeight: 560, overflow: 'auto' }}>
              {renderTreeRows(draftNodes, 0)}
            </div>
          </div>

          {/* Center: Selected Node Editor */}
          <AssistantPromptNodeEditor
            node={selectedNode}
            promptAssets={promptAssets}
            promptOptions={promptOptions}
            editLayer={editLayer}
            hasActiveWorkspace={hasActiveWorkspace}
            {...(activeWorkspace?.title ? { workspaceTitle: activeWorkspace.title } : {})}
            onChangeNode={handleChangeNode}
            onAddChild={handleAddNode}
            onJumpToPersona={() => {
              personaCardRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
              personaEditorRef.current?.focus();
            }}
            onAssetSaved={reloadConfig}
          />

          {/* Right: Live Preview Pane */}
          <AssistantPromptPreviewPane
            treeNodes={draftNodes}
            config={config}
            activeWorkspaceId={activeWorkspaceId}
          />
        </div>
      </div>
    </div>
  );
}
