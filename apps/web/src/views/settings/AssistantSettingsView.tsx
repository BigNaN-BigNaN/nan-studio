import type {
  AssistantPromptTreeConfig,
  AssistantSettings,
  AssistMode,
  EngineId,
  ModelConfig,
  PermissionMode,
  PromptContributionNode,
} from '@nan-studio/protocol';
import {
  ASSISTANT_AGENT_ID,
  appendContributionNode,
  contributionIds,
  diffMissingBuiltinNodes,
  findContributionNode,
  removeContributionNode,
  updateContributionNode,
  validateContributionTree,
} from '@nan-studio/protocol';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { LAYER_SHORT, toPromptAssetLikes } from '../../components/assets/assetFormatters.js';
import { AssistantPromptNodeEditor } from '../../components/assistant/AssistantPromptNodeEditor.js';
import { AssistantPromptOutline } from '../../components/assistant/AssistantPromptOutline.js';
import { AssistantPromptPreviewPane } from '../../components/assistant/AssistantPromptPreviewPane.js';
import {
  clearLayerTreeDraftIfRevisionMatches,
  clearSettingsDraftMeta,
  computeCombinedSavePlan,
  countTotalNodes,
  createDefaultContributionNode,
  createInitialLayerTreeDraftState,
  createInitialSettingsDraftMeta,
  type EditableLayer,
  findNodeTitle,
  forceClearLayerTreeDraft,
  formatAssistantConflictBanner,
  hasPersonaNode,
  markSettingsDraftDirty,
  promptParents,
  resolveLayerBaseEtag,
  resolveLayerBaseNodes,
  resolveSettingsSaveEtag,
  resolveTreeSaveEtag,
  runAssistantCombinedSave,
  runAssistantConflictReload,
  runAssistantLayerReset,
  type StatusNotice,
  setLayerTreeConflict,
  setLayerTreeDraft,
  setSettingsDraftConflict,
} from '../../components/assistant/assistantPromptOutlineModel.js';
import { ModelBadge } from '../../components/engines/ModelBadge.js';
import { effortName, ModelConfigField, modelPayload } from '../../components/engines/ModelSelect.js';
import {
  getAvailablePermissionModes,
  PermissionField,
  permissionLabels,
} from '../../components/engines/PermissionField.js';
import { useInteraction, useWorkspaceSwitchGuard } from '../../interaction/InteractionContext.js';
import { useNavigationGuard, useStudio } from '../../studio/StudioContext.js';

interface AssistantFormDraft {
  readonly name: string;
  readonly engine: EngineId | '';
  readonly model: ModelConfig;
  readonly permission: PermissionMode;
  readonly branchAssist: AssistMode;
  readonly joinAssist: AssistMode;
  readonly persona: string;
}

function readAssistantDraft(
  assistant: AssistantSettings | undefined,
  legacyPermission?: PermissionMode,
): AssistantFormDraft {
  return {
    name: assistant?.name ?? '统筹助理',
    permission: assistant?.permission ?? legacyPermission ?? 'read_only',
    engine: assistant?.engine ?? '',
    model: assistant?.modelConfig ?? (assistant?.model ? { model: assistant.model } : {}),
    branchAssist: assistant?.branchAssist ?? 'propose',
    joinAssist: assistant?.joinAssist ?? 'propose',
    persona: assistant?.persona ?? '',
  };
}

export function AssistantSettingsView() {
  const { client, config, engines, activeWorkspaceId, reloadConfig, refreshEngineModels } = useStudio();
  const { showToast } = useInteraction();

  const legacyPermission = config?.agents.find((a) => a.id === 'orchestrator' && a.status === 'valid')?.config
    ?.permission.mode;
  const [form, setForm] = useState<AssistantFormDraft>(() =>
    readAssistantDraft(config?.settings.assistant, legacyPermission),
  );
  const [settingsMeta, setSettingsMeta] = useState(createInitialSettingsDraftMeta);
  const settingsMetaRef = useRef(settingsMeta);
  settingsMetaRef.current = settingsMeta;
  const settingsDirty = settingsMeta.dirty;
  const [invalidModel, setInvalidModel] = useState(false);
  const [refreshingModels, setRefreshingModels] = useState(false);

  const [editLayer, setEditLayer] = useState<EditableLayer>('global');
  const [layerDraftState, setLayerDraftState] = useState(createInitialLayerTreeDraftState);
  const layerDraftStateRef = useRef(layerDraftState);
  layerDraftStateRef.current = layerDraftState;
  const settingsRevisionRef = useRef(0);
  const [saving, setSaving] = useState(false);
  const [statusNotice, setStatusNotice] = useState<StatusNotice | null>(null);

  const [uiFlags, setUiFlags] = useState({
    basicOpen: false,
    previewOpen: false,
    mobileOutlineOpen: false,
  });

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
  const globalTreeEntry = useMemo(
    () => config?.promptTreeLayers?.global?.find((t) => t.id === 'assistant') ?? null,
    [config?.promptTreeLayers],
  );
  const layerOverrideEntry = useMemo(
    () => config?.promptTreeLayers?.[editLayer]?.find((t) => t.id === 'assistant') ?? null,
    [config?.promptTreeLayers, editLayer],
  );

  const layerBaseNodes = useMemo(
    () =>
      resolveLayerBaseNodes({
        editLayer,
        layerOverrideNodes: layerOverrideEntry?.config?.nodes,
        globalNodes: globalTreeEntry?.config?.nodes,
        builtinNodes: builtinTreeEntry?.config?.nodes,
        effectiveNodes: effectiveTreeEntry?.config?.nodes,
      }),
    [builtinTreeEntry, editLayer, effectiveTreeEntry, globalTreeEntry, layerOverrideEntry],
  );
  const treeDirty = editLayer in layerDraftState.drafts;
  const otherDirtyLayers = (['global', 'workspace'] as const).filter(
    (layer) => layer !== editLayer && (layer in layerDraftState.drafts || layer in layerDraftState.conflicts),
  );
  const draftNodes = layerDraftState.drafts[editLayer] ?? layerBaseNodes;
  const [single, setSingle] = useState(false);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);

  useEffect(() => {
    if (settingsDirty) return;
    setForm(readAssistantDraft(config?.settings.assistant, legacyPermission));
  }, [config?.settings.assistant, legacyPermission, settingsDirty]);

  useEffect(() => {
    if (editLayer === 'workspace' && !hasActiveWorkspace) {
      setEditLayer('global');
    }
  }, [editLayer, hasActiveWorkspace]);

  useEffect(() => {
    setSelectedNodeId((prev) => {
      if (prev && findContributionNode(draftNodes, prev)) return prev;
      const firstChild =
        draftNodes[0]?.kind === 'group' && draftNodes[0].children[0]
          ? draftNodes[0].children[0].id
          : draftNodes[0]?.id;
      return firstChild ?? null;
    });
  }, [draftNodes]);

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
  const selectedTitle = useMemo(
    () => findNodeTitle(draftNodes, selectedNodeId),
    [draftNodes, selectedNodeId],
  );
  const totalNodeCount = useMemo(() => countTotalNodes(draftNodes), [draftNodes]);

  const builtinNodes = builtinTreeEntry?.config?.nodes ?? [];
  const builtinNode = selectedNode ? (findContributionNode(builtinNodes, selectedNode.id) ?? null) : null;
  const missingBuiltins = useMemo(
    () => diffMissingBuiltinNodes(draftNodes, builtinNodes),
    [draftNodes, builtinNodes],
  );
  const validationWarnings = useMemo(
    () => validateContributionTree(draftNodes, promptAssetIdSet),
    [draftNodes, promptAssetIdSet],
  );
  const hasTreeUpgrade = Boolean(
    layerOverrideEntry?.config &&
      builtinTreeEntry?.config &&
      layerOverrideEntry.config.baseBuiltinVersion < builtinTreeEntry.config.baseBuiltinVersion,
  );
  const treeHasPersona = useMemo(() => hasPersonaNode(draftNodes), [draftNodes]);

  const resolution = config?.assistantEngineResolution;
  const engine =
    form.engine ||
    (resolution?.kind === 'ready' && resolution.source !== 'explicit' ? resolution.engine : undefined);
  const effectiveEngineMeta = engines.find((e) => e.id === engine);
  const permissionModes = getAvailablePermissionModes(engine, effectiveEngineMeta);
  const invalidPermission = !permissionModes.includes(form.permission);
  const effectiveAliases = engine ? config?.settings.engines[engine]?.aliases : undefined;
  const effectiveEngineDefaults = engine ? config?.engineDefaults?.[engine] : undefined;

  const target = effectiveEngineMeta?.catalog?.effectiveDefault.target;
  const modelId =
    form.model.model ||
    effectiveEngineDefaults?.resolvedDefaultModel ||
    (target?.kind === 'model' ? target.id : undefined);
  const modelTitle =
    effectiveEngineMeta?.modelOptions?.find((m) => m.id === modelId)?.label || modelId || '引擎默认';
  const summary = [
    engine || '自动继承',
    permissionLabels[form.permission],
    modelTitle,
    form.model.reasoningEffort ? effortName(form.model.reasoningEffort) : '继承',
  ].join(' / ');
  const isLoading = !config;
  const controlsDisabled = isLoading || saving;
  const savePlan = computeCombinedSavePlan({ settingsDirty, treeDirty, hasTreeUpgrade });
  const hasPendingChanges = savePlan.saveSettings || savePlan.saveTree;
  useWorkspaceSwitchGuard(
    () =>
      (!settingsDirty && !treeDirty && otherDirtyLayers.length === 0) ||
      window.confirm('规划助理有未保存的修改，放弃修改并切换工作区？'),
  );
  useNavigationGuard(
    settingsDirty || treeDirty || otherDirtyLayers.length > 0
      ? () => window.confirm('规划助理有未保存的修改，放弃修改并离开？')
      : null,
  );
  const activeTreeConflict = layerDraftState.conflicts[editLayer] ?? null;
  const activeSettingsConflict = settingsMeta.conflict;
  const hasActiveConflict = Boolean(activeTreeConflict || activeSettingsConflict);
  const personaDirty = settingsDirty && form.persona !== (config?.settings.assistant?.persona ?? '');

  const updateForm = useCallback(
    (patch: Partial<AssistantFormDraft>) => {
      if (!config) return;
      settingsRevisionRef.current += 1;
      setForm((prev) => ({ ...prev, ...patch }));
      setSettingsMeta((prev) => {
        const updated = markSettingsDraftDirty(prev, config.settingsEtag);
        settingsMetaRef.current = updated;
        return updated;
      });
    },
    [config],
  );

  const mutateNodes = useCallback(
    (next: readonly PromptContributionNode[]) => {
      const baseEtag = resolveLayerBaseEtag(layerOverrideEntry?.etag);
      setLayerDraftState((prev) => {
        const updated = setLayerTreeDraft(prev, editLayer, next, baseEtag);
        layerDraftStateRef.current = updated;
        return updated;
      });
    },
    [editLayer, layerOverrideEntry?.etag],
  );

  const handleChangeNode = useCallback(
    (nodeId: string, updater: (cur: PromptContributionNode) => PromptContributionNode) => {
      mutateNodes(updateContributionNode(draftNodes, nodeId, updater));
    },
    [draftNodes, mutateNodes],
  );

  const handleAddNode = useCallback(
    (parentId: string | null, kind: PromptContributionNode['kind']) => {
      const created = createDefaultContributionNode(
        kind,
        promptAssets[0]?.id ?? '',
        Date.now().toString(36).slice(-5),
      );
      mutateNodes(appendContributionNode(draftNodes, parentId, created));
      setSelectedNodeId(created.id);
      setUiFlags((p) => ({ ...p, mobileOutlineOpen: false }));
    },
    [draftNodes, mutateNodes, promptAssets],
  );

  const handleDeleteNode = useCallback(
    (nodeId: string) => {
      const next = removeContributionNode(draftNodes, nodeId);
      mutateNodes(next);
      if (selectedNodeId === nodeId) {
        setSelectedNodeId(next[0]?.id ?? null);
      }
    },
    [draftNodes, mutateNodes, selectedNodeId],
  );

  const handleSelectNode = useCallback((nodeId: string) => {
    setSelectedNodeId(nodeId);
    setUiFlags((p) => ({ ...p, mobileOutlineOpen: false }));
  }, []);

  const handleSwitchLayer = (nextLayer: EditableLayer) => {
    if (nextLayer === editLayer || saving) return;
    setEditLayer(nextLayer);
    setStatusNotice(null);
  };

  const handleSaveAll = async (opts?: {
    readonly forceSettings?: boolean;
    readonly forceTree?: boolean;
    readonly overrideSettingsEtag?: string;
    readonly overrideTreeEtag?: string;
  }) => {
    if (!config || saving) return;
    const targetLayer = editLayer;
    const shouldSaveSettings = opts?.forceSettings ?? savePlan.saveSettings;
    const shouldSaveTree = opts?.forceTree ?? savePlan.saveTree;
    if (!shouldSaveSettings && !shouldSaveTree) return;
    if (shouldSaveTree && targetLayer === 'workspace' && !hasActiveWorkspace) {
      setStatusNotice({ message: '当前没有激活工作区，无法保存到工作区层', detail: null });
      return;
    }

    if (shouldSaveSettings && invalidPermission) return;
    const capturedSettingsRevision = settingsRevisionRef.current;
    const capturedTreeRevision = layerDraftStateRef.current.revisions[targetLayer];
    const nodesToSave = draftNodes;
    const settingsSnapshot = { ...config.settings };
    const settingsEtag = resolveSettingsSaveEtag({
      meta: settingsMetaRef.current,
      currentServerEtag: config.settingsEtag,
      overrideEtag: opts?.overrideSettingsEtag,
    });
    const treeEtag = resolveTreeSaveEtag({
      state: layerDraftStateRef.current,
      layer: targetLayer,
      currentServerEtag: resolveLayerBaseEtag(layerOverrideEntry?.etag),
      overrideEtag: opts?.overrideTreeEtag,
    });
    const baseBuiltinVersion = builtinTreeEntry?.config?.baseBuiltinVersion ?? 3;
    const baseBuiltinIds = contributionIds(builtinNodes);

    setSaving(true);
    setStatusNotice(null);
    try {
      const outcome = await runAssistantCombinedSave({
        saveSettings: shouldSaveSettings,
        saveTree: shouldSaveTree,
        layerLabel: LAYER_SHORT[targetLayer],
        settingsTargetEtag: settingsEtag,
        treeTargetEtag: treeEtag,
        saveSettingsCall: async () => {
          const nextAssistant: AssistantSettings = {
            name: form.name.trim() || '统筹助理',
            ...(form.engine ? { engine: form.engine } : {}),
            ...modelPayload(form.model),
            permission: form.permission,
            persona: form.persona,
            branchAssist: form.branchAssist,
            joinAssist: form.joinAssist,
          };
          return client.putConfig(
            'settings',
            'settings',
            JSON.stringify({ ...settingsSnapshot, assistant: nextAssistant }, null, 2),
            settingsEtag,
          );
        },
        saveTreeCall: async () => {
          const doc: AssistantPromptTreeConfig = {
            schemaVersion: 1,
            id: 'assistant',
            baseBuiltinVersion,
            baseBuiltinIds,
            nodes: nodesToSave,
            updatedAtMs: Date.now(),
          };
          return client.putConfig(
            'prompt-trees',
            'assistant',
            JSON.stringify(doc, null, 2),
            treeEtag,
            targetLayer,
          );
        },
        reloadConfig,
        isSettingsRevisionCurrent: () => settingsRevisionRef.current === capturedSettingsRevision,
        isTreeRevisionCurrent: () =>
          layerDraftStateRef.current.revisions[targetLayer] === capturedTreeRevision,
      });

      if (outcome.settingsCleared) {
        const cleared = clearSettingsDraftMeta();
        settingsMetaRef.current = cleared;
        setSettingsMeta(cleared);
      } else if (outcome.settingsConflict) {
        setSettingsMeta((prev) => {
          const updated = setSettingsDraftConflict(prev, outcome.settingsConflict!);
          settingsMetaRef.current = updated;
          return updated;
        });
      }
      if (outcome.treeCleared) {
        setLayerDraftState((prev) => {
          const updated = clearLayerTreeDraftIfRevisionMatches(prev, targetLayer, capturedTreeRevision);
          layerDraftStateRef.current = updated;
          return updated;
        });
      } else if (outcome.treeConflict) {
        setLayerDraftState((prev) => {
          const updated = setLayerTreeConflict(prev, targetLayer, outcome.treeConflict!);
          layerDraftStateRef.current = updated;
          return updated;
        });
      }
      if (outcome.errorMessage) {
        setStatusNotice({ message: outcome.errorMessage, detail: outcome.technicalDetail });
      } else if (outcome.toastMessage) {
        showToast(outcome.toastMessage);
      }
    } catch (err) {
      setStatusNotice({
        message: '保存失败，未保存草稿已保留，请重试。',
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setSaving(false);
    }
  };

  const handleResetLayerTree = async (opts?: { readonly overrideEtag?: string }) => {
    if (!layerOverrideEntry || saving) return;
    const targetLayer = editLayer;
    const capturedTreeRevision = layerDraftStateRef.current.revisions[targetLayer];
    const targetEtag =
      opts?.overrideEtag ??
      layerDraftStateRef.current.baseEtags[targetLayer] ??
      layerDraftStateRef.current.conflicts[targetLayer]?.targetEtag ??
      layerOverrideEntry.etag;
    const hasTreeDraft = targetLayer in layerDraftStateRef.current.drafts;
    setSaving(true);
    setStatusNotice(null);
    try {
      const outcome = await runAssistantLayerReset({
        layerLabel: LAYER_SHORT[targetLayer],
        targetEtag,
        hasTreeDraft,
        deleteCall: (etag) => client.deleteConfig('prompt-trees', 'assistant', etag, targetLayer),
        reloadConfig,
        isTreeRevisionCurrent: () =>
          layerDraftStateRef.current.revisions[targetLayer] === capturedTreeRevision,
      });
      if (!outcome.resetSucceeded) {
        if (outcome.conflict) {
          setLayerDraftState((prev) => {
            const updated = setLayerTreeConflict(prev, targetLayer, outcome.conflict!);
            layerDraftStateRef.current = updated;
            return updated;
          });
        }
        setStatusNotice({
          message: outcome.errorMessage ?? '重置规则覆写失败，请重试。',
          detail: outcome.technicalDetail,
        });
        return;
      }
      if (outcome.draftCleared) {
        setLayerDraftState((prev) => {
          const updated = clearLayerTreeDraftIfRevisionMatches(prev, targetLayer, capturedTreeRevision);
          layerDraftStateRef.current = updated;
          return updated;
        });
      }
      if (outcome.errorMessage) {
        setStatusNotice({ message: outcome.errorMessage, detail: outcome.technicalDetail });
      } else if (outcome.toastMessage) {
        showToast(outcome.toastMessage);
      }
    } catch (err) {
      setStatusNotice({
        message: '重置规则覆写失败，请重试。',
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setSaving(false);
    }
  };

  const handleConflictReload = async () => {
    if (saving) return;
    const targetLayer = editLayer;
    const hasSettingsConflict = Boolean(activeSettingsConflict);
    const hasTreeConflict = Boolean(activeTreeConflict);
    setSaving(true);
    setStatusNotice(null);
    try {
      const outcome = await runAssistantConflictReload({
        hasSettingsConflict,
        hasTreeConflict,
        reloadConfig,
      });
      if (!outcome.reloaded) {
        setStatusNotice({
          message: outcome.errorMessage ?? '重新加载最新配置失败，当前草稿与冲突状态已保留。',
          detail: outcome.technicalDetail,
        });
        return;
      }
      if (outcome.clearedSettings) {
        const cleared = clearSettingsDraftMeta();
        settingsMetaRef.current = cleared;
        setSettingsMeta(cleared);
      }
      if (outcome.clearedTree) {
        setLayerDraftState((prev) => {
          const updated = forceClearLayerTreeDraft(prev, targetLayer);
          layerDraftStateRef.current = updated;
          return updated;
        });
      }
      if (outcome.toastMessage) {
        showToast(outcome.toastMessage);
      }
    } finally {
      setSaving(false);
    }
  };

  const handleConflictOverwrite = async () => {
    if (!config || saving) return;
    if (activeTreeConflict?.action === 'reset') {
      if (!layerOverrideEntry) {
        setLayerDraftState((prev) => {
          if (editLayer in prev.drafts) {
            const nextConflicts = { ...prev.conflicts };
            delete nextConflicts[editLayer];
            const updated = { ...prev, conflicts: nextConflicts };
            layerDraftStateRef.current = updated;
            return updated;
          }
          const updated = forceClearLayerTreeDraft(prev, editLayer);
          layerDraftStateRef.current = updated;
          return updated;
        });
        setStatusNotice(null);
        showToast(
          editLayer in layerDraftStateRef.current.drafts
            ? '该层覆写已被移除，未保存草稿已保留'
            : '该层覆写已被移除，已同步最新状态',
        );
        return;
      }
      await handleResetLayerTree({ overrideEtag: layerOverrideEntry.etag });
      return;
    }

    const latestSettingsEtag = config.settingsEtag;
    const latestTreeEtag = resolveLayerBaseEtag(layerOverrideEntry?.etag);
    const overwriteSettings = Boolean(activeSettingsConflict);
    const overwriteTree = Boolean(activeTreeConflict);
    await handleSaveAll({
      forceSettings: overwriteSettings || savePlan.saveSettings,
      forceTree: overwriteTree || savePlan.saveTree,
      ...(overwriteSettings ? { overrideSettingsEtag: latestSettingsEtag } : {}),
      ...(overwriteTree ? { overrideTreeEtag: latestTreeEtag } : {}),
    });
  };

  return (
    <div className="assistant-settings" data-testid="assistant-settings-view">
      <div className="col" style={{ gap: 'inherit' }} inert={uiFlags.previewOpen}>
        {/* Top Toolbar */}
        <header className="assistant-topbar" data-testid="assistant-blocks-section">
          <div className="assistant-topbar-left">
            <button
              type="button"
              className={`assistant-basic-trigger ${uiFlags.basicOpen ? 'active' : ''}`}
              aria-expanded={uiFlags.basicOpen}
              data-testid="assistant-basic-toggle"
              disabled={isLoading}
              onClick={() => setUiFlags((p) => ({ ...p, basicOpen: !p.basicOpen }))}
            >
              基础配置{' '}
              {!uiFlags.basicOpen && (
                <span className="assistant-model-summary" title={summary}>
                  <ModelBadge
                    engine={engine}
                    model={modelId}
                    aliases={effectiveAliases}
                    config={form.model}
                    label={modelTitle}
                    compact
                  />{' '}
                  · {permissionLabels[form.permission]}
                </span>
              )}{' '}
              {uiFlags.basicOpen ? '▴' : '▾'}
            </button>

            <div className="assistant-topbar-layers">
              <div className="nan-seg" role="tablist" aria-label="编辑层">
                <button
                  type="button"
                  role="tab"
                  aria-selected={editLayer === 'global'}
                  data-testid="assistant-layer-global"
                  className={`nan-seg-btn ${editLayer === 'global' ? 'active' : ''}`}
                  disabled={controlsDisabled}
                  onClick={() => handleSwitchLayer('global')}
                >
                  全局层
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={editLayer === 'workspace'}
                  data-testid="assistant-layer-workspace"
                  disabled={controlsDisabled || !hasActiveWorkspace}
                  className={`nan-seg-btn ${editLayer === 'workspace' ? 'active' : ''}`}
                  onClick={() => handleSwitchLayer('workspace')}
                  title={activeWorkspace ? `当前工作区：${activeWorkspace.title}` : '请先激活一个工作区'}
                >
                  工作区层
                </button>
              </div>

              <span className="pill" data-testid="assistant-effective-layer">
                生效：{effectiveTreeEntry ? LAYER_SHORT[effectiveTreeEntry.layer] : '内置'}
              </span>

              {hasTreeUpgrade && (
                <span
                  className="muted assistant-upgrade"
                  data-testid="assistant-upgrade-banner"
                  title="保留已有修改，保存后才会写入配置文件。"
                >
                  已补充新版规则 ⓘ
                </span>
              )}
              {hasPendingChanges && (
                <span className="pill ask" data-testid="assistant-dirty-pill">
                  未保存
                </span>
              )}

              {otherDirtyLayers.length > 0 && (
                <span className="pill ask" data-testid="assistant-other-dirty-pill">
                  {otherDirtyLayers
                    .map((l) => `${LAYER_SHORT[l]}${layerDraftState.conflicts[l] ? '有冲突' : '有草稿'}`)
                    .join('、')}
                </span>
              )}

              {layerOverrideEntry && (
                <button
                  type="button"
                  className="assistant-reset-layer-btn"
                  data-testid="assistant-tree-reset-btn"
                  disabled={isLoading || saving || hasActiveConflict}
                  onClick={() => void handleResetLayerTree()}
                >
                  重置{LAYER_SHORT[editLayer]}覆写
                </button>
              )}
            </div>
          </div>

          <div className="assistant-topbar-actions">
            <button
              type="button"
              data-testid="assistant-open-preview-btn"
              disabled={isLoading}
              onClick={() => {
                setSingle(false);
                setUiFlags((p) => ({ ...p, previewOpen: true }));
              }}
            >
              完整提示词预览
            </button>
            <button
              type="button"
              className="btn-amber-solid"
              data-testid="assistant-save-btn"
              disabled={
                isLoading ||
                invalidModel ||
                invalidPermission ||
                saving ||
                !hasPendingChanges ||
                hasActiveConflict
              }
              onClick={() => void handleSaveAll()}
            >
              {saving ? '保存中...' : '保存'}
            </button>
          </div>
        </header>

        {/* Collapsible Basic Settings Drawer */}
        {uiFlags.basicOpen && (
          <section
            className="assistant-basic-panel"
            aria-label="助理基础配置"
            data-testid="assistant-basic-panel"
          >
            <div className="assistant-basic-grid">
              <label className="col" style={{ gap: 4 }}>
                <span className="muted" style={{ fontSize: 12 }}>
                  显示名称
                </span>
                <input
                  data-testid="assistant-name-input"
                  value={form.name}
                  disabled={controlsDisabled}
                  onChange={(e) => updateForm({ name: e.target.value })}
                />
              </label>

              <PermissionField
                value={form.permission}
                engine={engine}
                modes={permissionModes}
                disabled={controlsDisabled}
                testId="assistant-perm-select"
                onChange={(permission) => updateForm({ permission })}
              />
              <ModelConfigField
                engineId={engine}
                engineSelect={
                  <select
                    aria-label="默认执行引擎"
                    data-testid="assistant-engine-select"
                    value={form.engine}
                    disabled={controlsDisabled}
                    onChange={(e) => updateForm({ engine: e.target.value as EngineId | '', model: {} })}
                  >
                    <option value="">自动继承{engine && !form.engine ? ` · ${engine}` : ''}</option>
                    {(engines.length > 0
                      ? engines.map((e) => e.id)
                      : (['codex', 'cursor', 'agy', 'codebuddy', 'native'] as EngineId[])
                    ).map((eid) => (
                      <option key={eid} value={eid}>
                        {eid}
                      </option>
                    ))}
                  </select>
                }
                agentRef={ASSISTANT_AGENT_ID}
                onInvalidChange={setInvalidModel}
                showLabel
                disabled={controlsDisabled}
                testId="assistant-model-select"
                {...(effectiveEngineMeta ? { engineMeta: effectiveEngineMeta } : {})}
                {...(effectiveAliases ? { aliases: effectiveAliases } : {})}
                {...(effectiveEngineDefaults ? { configuredDefault: effectiveEngineDefaults } : {})}
                value={form.model}
                onChange={(nextModel) => updateForm({ model: nextModel })}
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
            <div className="assistant-behavior">
              {(['branchAssist', 'joinAssist'] as const).map((key) => {
                const label = key === 'branchAssist' ? '分支协助' : '汇合协助';
                return (
                  <div key={key} className="row">
                    <span>{label}</span>
                    <fieldset aria-label={label} className="nan-seg">
                      {(['off', 'propose', 'auto'] as const).map((mode) => (
                        <button
                          key={mode}
                          type="button"
                          className={form[key] === mode ? 'nan-seg-btn active' : 'nan-seg-btn'}
                          disabled={controlsDisabled}
                          aria-pressed={form[key] === mode}
                          onClick={() => updateForm({ [key]: mode })}
                        >
                          {{ off: '关闭', propose: '建议', auto: '自动' }[mode]}
                        </button>
                      ))}
                    </fieldset>
                  </div>
                );
              })}
            </div>
            <div className="assistant-basic-foot muted">
              权限用于新会话和新接力。已启动的会话沿用原权限。分支、汇合和接力的自动执行需分别设置。
            </div>
          </section>
        )}

        {/* Banners */}
        {(statusNotice || hasActiveConflict) &&
          (() => {
            const banner =
              statusNotice ??
              formatAssistantConflictBanner({
                activeSettingsConflict,
                activeTreeConflict,
                hasTreeDraft: treeDirty,
              });
            const isResetConflict = activeTreeConflict?.action === 'reset';
            return (
              <div
                className="notice-banner error assistant-status-banner"
                data-testid={hasActiveConflict ? 'assistant-conflict-banner' : 'assistant-error-banner'}
              >
                <div className="assistant-status-banner-main">
                  <span className="assistant-status-banner-text">{banner.message}</span>
                  <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                    {hasActiveConflict ? (
                      <>
                        <button
                          type="button"
                          data-testid="assistant-conflict-reload-btn"
                          disabled={saving}
                          onClick={() => void handleConflictReload()}
                        >
                          重新加载最新
                        </button>
                        <button
                          type="button"
                          className="danger"
                          data-testid="assistant-conflict-overwrite-btn"
                          disabled={saving}
                          onClick={() => void handleConflictOverwrite()}
                        >
                          {isResetConflict ? '确认继续重置' : '确认覆盖最新'}
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        onClick={() => void handleSaveAll()}
                        disabled={saving || !hasPendingChanges}
                      >
                        重试保存
                      </button>
                    )}
                  </div>
                </div>
                {banner.detail && (
                  <details className="assistant-banner-details" data-testid="assistant-banner-tech-details">
                    <summary>查看技术详情</summary>
                    <pre className="assistant-banner-detail-text mono">{banner.detail}</pre>
                  </details>
                )}
              </div>
            );
          })()}

        {missingBuiltins.length > 0 && (
          <div
            className="notice-banner ask row"
            style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}
            data-testid="assistant-missing-builtins"
          >
            <span>
              当前规则缺少 {missingBuiltins.length} 项内置规则：
              {missingBuiltins
                .map((m) => m.node.title)
                .slice(0, 3)
                .join('、')}
              {missingBuiltins.length > 3 ? '…' : ''}
            </span>
            <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
              {missingBuiltins.map((item) => (
                <button
                  key={item.node.id}
                  type="button"
                  style={{ fontSize: 12 }}
                  disabled={controlsDisabled}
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

        {validationWarnings.length > 0 && (
          <div className="col" style={{ gap: 6 }} data-testid="assistant-tree-warnings">
            {validationWarnings.map((w) => (
              <div
                key={`${w.code}-${w.nodeId ?? ''}`}
                className="notice-banner ask row"
                style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}
              >
                <span>{w.message}</span>
                {w.nodeId && (
                  <button type="button" style={{ fontSize: 12 }} onClick={() => handleSelectNode(w.nodeId!)}>
                    定位处理
                  </button>
                )}
                {w.code === 'missing_persona' && !treeHasPersona && (
                  <button
                    type="button"
                    style={{ fontSize: 12 }}
                    disabled={controlsDisabled}
                    onClick={() => handleAddNode(null, 'persona')}
                  >
                    + 补入助理人设
                  </button>
                )}
              </div>
            ))}
          </div>
        )}

        {/* Main Two-Column Workbench */}
        <div className={`assistant-workbench ${uiFlags.mobileOutlineOpen ? 'mobile-outline-open' : ''}`}>
          <button
            type="button"
            className="assistant-mobile-outline-trigger"
            aria-expanded={uiFlags.mobileOutlineOpen}
            data-testid="assistant-mobile-outline-trigger"
            onClick={() => setUiFlags((p) => ({ ...p, mobileOutlineOpen: !p.mobileOutlineOpen }))}
          >
            <span className="assistant-mobile-outline-label">功能大纲（{totalNodeCount}）</span>
            <span className="assistant-mobile-outline-current" title={selectedTitle}>
              {selectedTitle || '选择功能项'} {uiFlags.mobileOutlineOpen ? '▴' : '▾'}
            </span>
          </button>

          <div className="assistant-workbench-outline">
            <AssistantPromptOutline
              nodes={draftNodes}
              selectedNodeId={selectedNodeId}
              disabled={controlsDisabled}
              onSelectNode={handleSelectNode}
              onMutateNodes={mutateNodes}
              onAddNode={handleAddNode}
              onDeleteNode={handleDeleteNode}
              onToggleEnabled={(nodeId, enabled) => handleChangeNode(nodeId, (cur) => ({ ...cur, enabled }))}
            />
          </div>

          <div className="assistant-workbench-detail">
            <AssistantPromptNodeEditor
              parents={selectedNode ? promptParents(draftNodes, selectedNode.id) : []}
              onPreview={() => {
                setSingle(true);
                setUiFlags((p) => ({ ...p, previewOpen: true }));
              }}
              node={selectedNode}
              promptAssets={promptAssets}
              promptOptions={promptOptions}
              editLayer={editLayer}
              hasActiveWorkspace={hasActiveWorkspace}
              {...(activeWorkspace?.title ? { workspaceTitle: activeWorkspace.title } : {})}
              persona={form.persona}
              onChangePersona={(nextPersona) => updateForm({ persona: nextPersona })}
              builtinNode={builtinNode}
              {...(config?.assetLayers?.builtin ? { builtinAssets: config.assetLayers.builtin } : {})}
              disabled={controlsDisabled}
              onChangeNode={handleChangeNode}
              onAddChild={handleAddNode}
              {...(builtinNode && selectedNode
                ? {
                    onRestoreBuiltinNode: () =>
                      mutateNodes(updateContributionNode(draftNodes, selectedNode.id, () => builtinNode)),
                  }
                : {})}
              onAssetSaved={async () => {
                await reloadConfig();
              }}
            />
          </div>
        </div>
      </div>

      {/* Independent Preview Drawer */}
      <AssistantPromptPreviewPane
        {...(single && selectedNode ? { target: selectedNode } : {})}
        open={uiFlags.previewOpen}
        onClose={() => setUiFlags((p) => ({ ...p, previewOpen: false }))}
        treeNodes={draftNodes}
        config={config}
        activeWorkspaceId={activeWorkspaceId}
        persona={form.persona}
        personaDirty={personaDirty}
      />
    </div>
  );
}
