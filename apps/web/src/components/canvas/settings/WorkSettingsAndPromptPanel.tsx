import type {
  AssistantPromptPreview,
  AssistMode,
  FacetValue,
  GatePolicy,
  IsolationLatch,
  LandingMode,
  PlanState,
  WorkExecutionSettings,
  WorkTypeConfig,
} from '@nan-studio/protocol';
import {
  DEFAULT_RECOVERY_POLICY,
  DEFAULT_WORK_EXECUTION_SETTINGS,
  isWorkspaceResourceLocksEnabled,
} from '@nan-studio/protocol';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useStudio } from '../../../studio/StudioContext.js';
import { RecoverySettings } from '../recovery/RecoverySettings.js';
import { ExecutionLimits } from './ExecutionLimits.js';

export interface WorkSettingsAndPromptPanelProps {
  readonly activePlan: PlanState;
}

function parseFacetInputValue(raw: string): FacetValue {
  const t = raw.trim();
  if (t === 'true') return true;
  if (t === 'false') return false;
  if (t === 'null') return null;
  if (t !== '' && !Number.isNaN(Number(t))) return Number(t);
  return t;
}

export function WorkSettingsAndPromptPanel({ activePlan }: WorkSettingsAndPromptPanelProps) {
  const { client, config, leases, dispatchResult, refresh, reloadConfig, setView, openWorkspaceSettings } =
    useStudio();

  const workTypes = useMemo<readonly WorkTypeConfig[]>(
    () =>
      (config?.workTypes ?? [])
        .filter((w) => w.status === 'valid' && w.config)
        .map((w) => w.config as WorkTypeConfig),
    [config],
  );

  const [workTypeId, setWorkTypeId] = useState<string>(activePlan.workTypeId || 'code-feature');
  const [draftSettings, setDraftSettings] = useState<WorkExecutionSettings>(
    activePlan.settings ?? DEFAULT_WORK_EXECUTION_SETTINGS,
  );
  const [locksInput, setLocksInput] = useState<string>((activePlan.settings?.requiredLocks ?? []).join(', '));
  const [extraKey, setExtraKey] = useState('');
  const [extraVal, setExtraVal] = useState('');
  const [saving, setSaving] = useState(false);
  const [saveFeedback, setSaveFeedback] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [confirmDiscardPending, setConfirmDiscardPending] = useState(false);

  const [saveAsOpen, setSaveAsOpen] = useState(false);
  const [saveAsId, setSaveAsId] = useState('');
  const [saveAsName, setSaveAsName] = useState('');
  const [saveAsDesc, setSaveAsDesc] = useState('');

  const [preview, setPreview] = useState<AssistantPromptPreview | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [showFullPrompt, setShowFullPrompt] = useState(false);

  useEffect(() => {
    setWorkTypeId(activePlan.workTypeId || 'code-feature');
    const st = activePlan.settings ?? DEFAULT_WORK_EXECUTION_SETTINGS;
    setDraftSettings(st);
    setLocksInput(st.requiredLocks.join(', '));
    setSaveFeedback(null);
    setSaveError(null);
    setConfirmDiscardPending(false);
  }, [activePlan.workTypeId, activePlan.settings]);

  const parsedLocks = useMemo(
    () =>
      locksInput
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    [locksInput],
  );

  const effectiveDraftSettings = useMemo<WorkExecutionSettings>(
    () => ({
      ...draftSettings,
      requiredLocks: parsedLocks,
    }),
    [draftSettings, parsedLocks],
  );

  const loadPreview = useCallback(async () => {
    if (!client.previewAssistantPrompt) return;
    setPreviewLoading(true);
    setPreviewError(null);
    try {
      const res = await client.previewAssistantPrompt({
        planId: activePlan.id,
        workTypeId,
        settings: effectiveDraftSettings,
      });
      if (res.ok) {
        setPreview(res.value);
      } else {
        setPreviewError(res.error.message);
      }
    } finally {
      setPreviewLoading(false);
    }
  }, [client, activePlan.id, workTypeId, effectiveDraftSettings]);

  useEffect(() => {
    void loadPreview();
  }, [loadPreview]);

  const handleApplyWorkTypePreset = (nextId: string) => {
    setWorkTypeId(nextId);
    const found = workTypes.find((w) => w.id === nextId);
    if (found) {
      setDraftSettings((prev) => ({
        ...found.defaultSettings,
        isolation: prev.isolation,
        recovery: prev.recovery ?? DEFAULT_RECOVERY_POLICY,
      }));
      setLocksInput(found.defaultSettings.requiredLocks.join(', '));
    }
  };

  const handleAddExtraFacet = () => {
    const k = extraKey.trim();
    if (!k) return;
    const val = parseFacetInputValue(extraVal);
    setDraftSettings((prev) => ({
      ...prev,
      extraFacets: {
        ...(prev.extraFacets ?? {}),
        [k]: val,
      },
    }));
    setExtraKey('');
    setExtraVal('');
  };

  const handleRemoveExtraFacet = (key: string) => {
    setDraftSettings((prev) => {
      const next = { ...(prev.extraFacets ?? {}) };
      delete next[key];
      return { ...prev, extraFacets: next };
    });
  };

  const typeChanged = workTypeId !== (activePlan.workTypeId || 'code-feature');
  const handleSaveSettings = async (confirmDiscard = false) => {
    setSaving(true);
    setSaveError(null);
    setSaveFeedback(null);
    try {
      const activePlanWorkLeases = leases.filter(
        (l) =>
          (l.owner.kind === 'work' && activePlan.workIds.includes(l.owner.workId)) ||
          (l.owner.kind === 'plan' && l.owner.planId === activePlan.id),
      );
      const hasLandingOrConflict = activePlanWorkLeases.some(
        (l) => l.status === 'landing' || l.status === 'conflict',
      );
      const hasDirty = activePlanWorkLeases.some((l) => Boolean(l.dirty));

      const res = await dispatchResult({
        type: 'plan.set_settings',
        planId: activePlan.id,
        workTypeId,
        settings: effectiveDraftSettings,
        ...(hasLandingOrConflict
          ? { hasDirtyOrLanding: 'landing_or_conflict' as const }
          : hasDirty
            ? { hasDirtyOrLanding: 'dirty_unlanded' as const }
            : {}),
        ...(confirmDiscard ? { confirmDiscard: true } : {}),
      });

      if (!res.ok) {
        const details = res.error.details as { readonly latch?: IsolationLatch } | undefined;
        if (details?.latch === 'yellow') {
          setConfirmDiscardPending(true);
        }
        setSaveError(res.error.message);
        return;
      }

      setConfirmDiscardPending(false);
      setSaveFeedback('执行设置已保存，助理提示词已同步更新');
      await loadPreview();
    } finally {
      setSaving(false);
    }
  };

  const handleSaveAsWorkType = async () => {
    const cleanId = saveAsId.trim();
    const cleanName = saveAsName.trim();
    if (!cleanId || !cleanName) {
      setSaveError('请填写工作类型 ID（小写字母/数字/-）和名称');
      return;
    }
    const payload = {
      schemaVersion: 1,
      id: cleanId,
      name: cleanName,
      description: saveAsDesc.trim() || `基于工作 ${activePlan.brief.title} 沉淀的工作类型模板`,
      defaultSettings: effectiveDraftSettings,
      promptAssets: workTypes.find((w) => w.id === workTypeId)?.promptAssets ?? [],
    };
    const res = await client.putConfig(
      'work-types',
      cleanId,
      JSON.stringify(payload, null, 2),
      '*',
      'workspace',
    );
    if (!res.ok) {
      setSaveError(`${res.error.code}: ${res.error.message}`);
      return;
    }
    await reloadConfig();
    await refresh();
    setWorkTypeId(cleanId);
    setSaveAsOpen(false);
    setSaveFeedback(`已保存到工作区 .ns/work-types/${cleanId}.json`);
  };

  const extraFacetEntries = Object.entries(effectiveDraftSettings.extraFacets ?? {});

  return (
    <div className="col drawer-panel" style={{ gap: 12 }} data-testid="drawer-settings-panel">
      {/* Section 1: Work Type & Execution Contract */}
      <div className="card-subtle col" style={{ gap: 8 }}>
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <strong>工作类型与执行契约</strong>
          <span className="pill accent mono">{workTypeId}</span>
        </div>

        <label className="col" style={{ gap: 3 }}>
          <span className="muted">工作类型预设（选择后应用对应默认设置）</span>
          <select
            data-testid="settings-work-type-select"
            value={workTypeId}
            onChange={(e) => handleApplyWorkTypePreset(e.target.value)}
          >
            {workTypes.map((wt) => (
              <option key={wt.id} value={wt.id}>
                {wt.name}（{wt.layer === 'global' ? '全局' : wt.layer === 'workspace' ? '工作区' : '内置'}）
              </option>
            ))}
          </select>
        </label>

        {(() => {
          const boundWsId =
            activePlan.defaultWorkspaceId ??
            (activePlan.scope.kind === 'workspace' ? activePlan.scope.workspaceId : undefined);
          const boundWs = boundWsId ? config?.workspaces.find((w) => w.id === boundWsId) : undefined;
          const activePlanLeases = leases.filter(
            (l) =>
              l.status !== 'released' &&
              ((l.owner.kind === 'work' && activePlan.workIds.includes(l.owner.workId)) ||
                (l.owner.kind === 'plan' && l.owner.planId === activePlan.id)),
          );
          const isoLabel = !boundWs
            ? '未绑定工作区'
            : boundWs.isolation === 'worktree'
              ? 'Git 独立工作树'
              : boundWs.isolation === 'serial'
                ? '任务间串行'
                : boundWs.isolation === 'direct'
                  ? '不限制'
                  : boundWs.isolation;
          const locksOn = boundWs ? isWorkspaceResourceLocksEnabled(boundWs) : false;
          return (
            <div className="col" style={{ gap: 6 }}>
              <div
                className="row"
                style={{
                  justifyContent: 'space-between',
                  flexWrap: 'wrap',
                  gap: 6,
                  padding: '6px 8px',
                  borderRadius: 6,
                  border: '1px solid var(--border)',
                  fontSize: 12,
                }}
              >
                <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                  <span className="muted">工作区策略（唯一事实源）：</span>
                  <span className="pill">{isoLabel}</span>
                  <span className={`pill ${locksOn ? 'green' : ''}`}>
                    {locksOn ? '资源锁已开' : '资源锁已关'}
                  </span>
                </div>
                {boundWs && (
                  <button
                    type="button"
                    data-testid="plan-settings-goto-ws-settings"
                    onClick={() => openWorkspaceSettings(boundWs.id)}
                  >
                    前往工作区设置
                  </button>
                )}
              </div>
              {activePlanLeases.length > 0 && (
                <div className="notice-banner warn" style={{ fontSize: 11.5 }}>
                  当前规划保留了 {activePlanLeases.length}{' '}
                  个历史/活跃分支租约；隔离与并发策略已统一收口至工作区设置，画布仅通过「拉出分支 /
                  合回分支」节点控制分支。
                </div>
              )}
            </div>
          );
        })()}

        {typeChanged && <span className="muted">请先保存工作类型，再调整恢复策略。</span>}
        <fieldset disabled={typeChanged || saving} style={{ border: 0, minWidth: 0, margin: 0, padding: 0 }}>
          <RecoverySettings
            policy={draftSettings.recovery}
            onChange={(recovery) => setDraftSettings((prev) => ({ ...prev, recovery }))}
          />
        </fieldset>
        <div className="settings-form-grid">
          <label className="col" style={{ gap: 3 }}>
            <span className="muted">门禁策略</span>
            <select
              data-testid="settings-gate-policy-select"
              value={draftSettings.gatePolicy}
              onChange={(e) =>
                setDraftSettings((prev) => ({
                  ...prev,
                  gatePolicy: e.target.value as GatePolicy,
                }))
              }
            >
              <option value="required">必须通过</option>
              <option value="optional">可选</option>
              <option value="none">无需检查</option>
            </select>
          </label>

          <label className="col" style={{ gap: 3 }}>
            <span className="muted">合并方式</span>
            <select
              data-testid="settings-landing-mode-select"
              value={draftSettings.landingMode}
              onChange={(e) =>
                setDraftSettings((prev) => ({
                  ...prev,
                  landingMode: e.target.value as LandingMode,
                }))
              }
            >
              <option value="merge_local">本地合并</option>
              <option value="push_branch">推送分支</option>
              <option value="keep_branch">保留分支</option>
            </select>
          </label>

          <label className="col" style={{ gap: 3 }}>
            <span className="muted">分支协助</span>
            <select
              value={draftSettings.branchAssist}
              onChange={(e) =>
                setDraftSettings((prev) => ({
                  ...prev,
                  branchAssist: e.target.value as AssistMode,
                }))
              }
            >
              <option value="propose">生成提议</option>
              <option value="auto">自动执行</option>
              <option value="off">关闭</option>
            </select>
          </label>

          <label className="col" style={{ gap: 3 }}>
            <span className="muted">汇合协助</span>
            <select
              value={draftSettings.joinAssist}
              onChange={(e) =>
                setDraftSettings((prev) => ({
                  ...prev,
                  joinAssist: e.target.value as AssistMode,
                }))
              }
            >
              <option value="propose">生成提议</option>
              <option value="auto">自动执行</option>
              <option value="off">关闭</option>
            </select>
          </label>

          <label className="col" style={{ gap: 3 }}>
            <span className="muted">助理删改节点</span>
            <select
              data-testid="settings-topology-edit-select"
              value={draftSettings.topologyEditAssist ?? 'off'}
              onChange={(e) =>
                setDraftSettings((prev) => ({
                  ...prev,
                  topologyEditAssist: e.target.value as AssistMode,
                }))
              }
            >
              <option value="off">关闭</option>
              <option value="propose">在画布上提议</option>
              <option value="auto">自动改草稿</option>
            </select>
          </label>
        </div>

        <label className="col" style={{ gap: 3 }}>
          <span className="muted">显式资源锁（逗号分隔）</span>
          <input
            placeholder="例如：build, db-migrate"
            value={locksInput}
            onChange={(e) => setLocksInput(e.target.value)}
          />
        </label>

        <label className="row" style={{ gap: 6, cursor: 'pointer' }}>
          <input
            type="checkbox"
            data-testid="settings-manual-drag-checkbox"
            checked={Boolean(draftSettings.manualDrag)}
            onChange={(e) => setDraftSettings((prev) => ({ ...prev, manualDrag: e.target.checked }))}
          />
          <span>启用画布手动拖拽模式</span>
        </label>

        <label className="row" style={{ gap: 6, cursor: 'pointer' }}>
          <input
            type="checkbox"
            checked={draftSettings.autoConfirmDrafts}
            onChange={(e) => setDraftSettings((prev) => ({ ...prev, autoConfirmDrafts: e.target.checked }))}
          />
          <span>人工创建分支时默认跳过草稿确认</span>
        </label>

        <label className="row" style={{ gap: 6, cursor: 'pointer' }}>
          <input
            type="checkbox"
            checked={draftSettings.autoMergeToParentBranch !== false}
            onChange={(e) =>
              setDraftSettings((prev) => ({ ...prev, autoMergeToParentBranch: e.target.checked }))
            }
          />
          <span>子分支完成后自动排队合入规划图分支</span>
        </label>

        <div className="muted">
          本规划累计触发接力 {activePlan.relayRounds ?? 0} 次。
          {(activePlan.relayRounds ?? 0) >= (activePlan.settings.maxRelayRounds ?? 20)
            ? '接力已达上限，提高次数并保存即可继续。'
            : '所有子规划共享以下上限。'}
        </div>
        <ExecutionLimits
          value={draftSettings}
          onChange={(patch) => setDraftSettings((prev) => ({ ...prev, ...patch }))}
        />
        {/* Extensible Custom Facets */}
        <div className="col" style={{ gap: 6, paddingTop: 4, borderTop: '1px solid var(--border)' }}>
          <span className="muted" style={{ fontSize: 11.5 }}>
            扩展流程条件（用于匹配自定义提示词）
          </span>
          {extraFacetEntries.length > 0 && (
            <div className="row" style={{ flexWrap: 'wrap', gap: 5 }}>
              {extraFacetEntries.map(([k, v]) => (
                <span key={k} className="pill mono" style={{ gap: 6 }}>
                  {k}={String(v)}
                  <button
                    type="button"
                    style={{ padding: '0 4px', fontSize: 11, border: 'none' }}
                    onClick={() => handleRemoveExtraFacet(k)}
                  >
                    ×
                  </button>
                </span>
              ))}
            </div>
          )}
          <div className="row" style={{ gap: 6 }}>
            <input
              style={{ flex: 1 }}
              data-testid="settings-extra-facet-key"
              placeholder="条件名称（如部署方式）"
              value={extraKey}
              onChange={(e) => setExtraKey(e.target.value)}
            />
            <input
              style={{ flex: 1 }}
              data-testid="settings-extra-facet-val"
              placeholder="值（如 canary）"
              value={extraVal}
              onChange={(e) => setExtraVal(e.target.value)}
            />
            <button type="button" data-testid="settings-extra-facet-add-btn" onClick={handleAddExtraFacet}>
              + 添加
            </button>
          </div>
        </div>

        {saveError && <span className="pill red">{saveError}</span>}
        {saveFeedback && <span className="pill green">{saveFeedback}</span>}

        <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap' }}>
          <button type="button" onClick={() => setSaveAsOpen((v) => !v)}>
            另存为工作类型 (.ns)
          </button>
          <div className="row">
            {confirmDiscardPending && (
              <button
                type="button"
                className="btn-amber-outline"
                onClick={() => void handleSaveSettings(true)}
              >
                确认丢弃并切换隔离
              </button>
            )}
            <button
              type="button"
              className="btn-amber-solid"
              data-testid="settings-save-btn"
              disabled={saving}
              onClick={() => void handleSaveSettings(false)}
            >
              {saving ? '保存中...' : '保存设置'}
            </button>
          </div>
        </div>

        {saveAsOpen && (
          <div className="card col" style={{ gap: 6, marginTop: 4 }}>
            <strong style={{ fontSize: 12 }}>沉淀当前配置为工作区工作类型</strong>
            <input
              placeholder="ID（如 hotfix-release）"
              value={saveAsId}
              onChange={(e) => setSaveAsId(e.target.value)}
            />
            <input
              placeholder="名称（如 紧急热修）"
              value={saveAsName}
              onChange={(e) => setSaveAsName(e.target.value)}
            />
            <input
              placeholder="说明（可选）"
              value={saveAsDesc}
              onChange={(e) => setSaveAsDesc(e.target.value)}
            />
            <div className="row" style={{ justifyContent: 'flex-end' }}>
              <button type="button" onClick={() => setSaveAsOpen(false)}>
                取消
              </button>
              <button type="button" className="btn-amber-solid" onClick={() => void handleSaveAsWorkType()}>
                写入 .ns/work-types
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Section 2: White-box Assistant Prompt Trace */}
      <div className="card-subtle col" style={{ gap: 8 }} data-testid="prompt-preview-panel">
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <strong>助理提示词实时拼装轨迹</strong>
          <div className="row">
            {preview && <span className="pill mono">{preview.totalChars} chars</span>}
            <button
              type="button"
              data-testid="prompt-trace-goto-assistant-btn"
              onClick={() => setView('assistant')}
            >
              配置助理与积木
            </button>
            <button type="button" disabled={previewLoading} onClick={() => void loadPreview()}>
              {previewLoading ? '刷新中...' : '刷新预览'}
            </button>
          </div>
        </div>

        {previewError && <span className="pill red">{previewError}</span>}

        {preview && (
          <>
            <div className="facet-chip-grid" data-testid="prompt-facet-snapshot">
              {Object.entries(preview.snapshot.facets).map(([k, v]) => (
                <span key={k} className="pill mono">
                  {k}={String(v)}
                </span>
              ))}
            </div>

            <div className="prompt-trace-list" data-testid="prompt-trace-list">
              {preview.trace
                .filter((item) => item.kind !== 'group')
                .map((item) => (
                  <div
                    key={item.id}
                    className={`prompt-trace-item ${item.status}`}
                    data-testid={`prompt-trace-item-${item.id}`}
                    data-status={item.status}
                  >
                    <div className="row" style={{ justifyContent: 'space-between', width: '100%' }}>
                      <div className="row" style={{ gap: 6 }}>
                        <span className={`pill ${item.status === 'hit' ? 'green' : ''}`}>
                          {item.status === 'hit' ? '命中' : '跳过'}
                        </span>
                        <span style={{ fontWeight: 500 }}>{item.title}</span>
                      </div>
                      <div className="row" style={{ gap: 4 }}>
                        {item.layer && <span className="pill mono">{item.layer}</span>}
                        {item.status === 'hit' && <span className="muted mono">{item.chars}c</span>}
                      </div>
                    </div>
                    {item.assetKey && (
                      <div className="muted mono" style={{ fontSize: 11 }}>
                        asset: {item.assetKey}
                      </div>
                    )}
                    {item.status === 'skip' && item.reason && (
                      <div className="muted" style={{ fontSize: 11 }}>
                        原因：{item.reason}
                      </div>
                    )}
                  </div>
                ))}
            </div>

            <button type="button" onClick={() => setShowFullPrompt((v) => !v)}>
              {showFullPrompt ? '收起完整拼装提示词' : '查看完整拼装提示词正文'}
            </button>

            {showFullPrompt && (
              <pre className="prompt-preview-pre" data-testid="prompt-preview-text">
                {preview.systemPrompt}
              </pre>
            )}
          </>
        )}
      </div>
    </div>
  );
}
