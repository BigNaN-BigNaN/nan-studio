import type {
  AssistMode,
  CanvasIsolation,
  GatePolicy,
  LandingMode,
  LockPolicy,
  PlanId,
  WorkExecutionSettings,
  WorkspaceConfig,
  WorkspaceId,
  WorkTypeConfig,
} from '@nan-studio/protocol';
import { asPlanId, DEFAULT_WORK_EXECUTION_SETTINGS } from '@nan-studio/protocol';
import { useEffect, useMemo, useState } from 'react';
import { useStudio } from '../../studio/StudioContext.js';

export interface CreatePlanModalProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly onCreated: (planId: PlanId) => void;
}

const LAYER_LABELS: Record<string, string> = {
  workspace: '工作区',
  global: '全局',
  builtin: '内置',
};

export function CreatePlanModal({ open, onClose, onCreated }: CreatePlanModalProps) {
  const { config, activeWorkspaceId, plans, dispatchResult } = useStudio();

  const workTypes = useMemo<readonly WorkTypeConfig[]>(
    () =>
      (config?.workTypes ?? [])
        .filter((w) => w.status === 'valid' && w.config)
        .map((w) => w.config as WorkTypeConfig),
    [config],
  );
  const workspaces: readonly WorkspaceConfig[] = config?.workspaces ?? [];

  const [selectedWorkTypeId, setSelectedWorkTypeId] = useState<string>('code-feature');
  const [title, setTitle] = useState('');
  const [goal, setGoal] = useState('');
  const [constraints, setConstraints] = useState('');
  const [workspaceId, setWorkspaceId] = useState<string>('');
  const [settings, setSettings] = useState<WorkExecutionSettings>(DEFAULT_WORK_EXECUTION_SETTINGS);
  const [locksText, setLocksText] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    const firstWt = workTypes.find((w) => w.id === 'code-feature') ?? workTypes[0];
    const wtId = firstWt?.id ?? 'code-feature';
    const wsId = (activeWorkspaceId ?? workspaces[0]?.id ?? '') as string;
    const ws = workspaces.find((w) => w.id === wsId);
    const base = firstWt?.defaultSettings ?? DEFAULT_WORK_EXECUTION_SETTINGS;
    setSelectedWorkTypeId(wtId);
    setSettings({
      ...base,
      manualDrag: ws?.canvas?.manualDrag ?? base.manualDrag ?? false,
      topologyEditAssist: ws?.canvas?.topologyEditAssist ?? base.topologyEditAssist ?? 'off',
    });
    setLocksText(base.requiredLocks.join(', '));
    setWorkspaceId(wsId);
    setTitle('');
    setGoal('');
    setConstraints('');
    setErrorMsg(null);
  }, [open, workTypes, activeWorkspaceId, workspaces]);

  if (!open) return null;

  const handleSelectWorkType = (wt: WorkTypeConfig) => {
    setSelectedWorkTypeId(wt.id);
    const ws = workspaces.find((w) => w.id === workspaceId);
    setSettings({
      ...wt.defaultSettings,
      manualDrag: ws?.canvas?.manualDrag ?? wt.defaultSettings.manualDrag ?? false,
      topologyEditAssist: ws?.canvas?.topologyEditAssist ?? wt.defaultSettings.topologyEditAssist ?? 'off',
    });
    setLocksText(wt.defaultSettings.requiredLocks.join(', '));
  };

  const handleWorkspaceChange = (nextWsId: string) => {
    setWorkspaceId(nextWsId);
    const ws = workspaces.find((w) => w.id === nextWsId);
    if (ws) {
      setSettings((prev) => ({
        ...prev,
        manualDrag: ws.canvas?.manualDrag ?? false,
        topologyEditAssist: ws.canvas?.topologyEditAssist ?? 'off',
      }));
    }
  };

  const handleSubmit = async () => {
    const cleanTitle = title.trim() || `工作规划 ${plans.length + 1}`;
    const cleanGoal = goal.trim() || cleanTitle;
    const requiredLocks = locksText
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);

    const cid = asPlanId(`plan-${Date.now().toString(36)}`);
    setSubmitting(true);
    setErrorMsg(null);
    try {
      const ws = workspaces.find((w) => w.id === workspaceId);
      const res = await dispatchResult({
        type: 'plan.create',
        planId: cid,
        scope: ws ? { kind: 'workspace', workspaceId: ws.id as WorkspaceId } : { kind: 'global' },
        ...(ws ? { defaultWorkspaceId: ws.id as WorkspaceId } : {}),
        title: cleanTitle,
        goal: cleanGoal,
        ...(constraints.trim() ? { constraints: constraints.trim() } : {}),
        workTypeId: selectedWorkTypeId,
        settings: {
          ...settings,
          requiredLocks,
        },
      });
      if (!res.ok) {
        setErrorMsg(`${res.error.code}: ${res.error.message}`);
        return;
      }
      onCreated(cid);
      onClose();
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="modal-backdrop" data-testid="create-plan-modal">
      <button type="button" className="modal-scrim-btn" aria-label="关闭弹窗" onClick={onClose} />
      <div className="card col create-plan-modal">
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <div className="col" style={{ gap: 2 }}>
            <span className="section-title">新建工作规划图</span>
            <span className="muted" style={{ fontSize: 12 }}>
              选择工作类型以应用其执行契约预设，并自动匹配对应的助理提示词规则。
            </span>
          </div>
          <button type="button" onClick={onClose}>
            取消
          </button>
        </div>

        <div className="col" style={{ gap: 6 }}>
          <span className="muted" style={{ fontSize: 12 }}>
            1. 工作类型（对应一套执行设置 + 专项提示词）
          </span>
          <div className="work-type-grid">
            {workTypes.map((wt) => {
              const selected = wt.id === selectedWorkTypeId;
              return (
                <button
                  key={wt.id}
                  type="button"
                  className={`work-type-card ${selected ? 'selected' : ''}`}
                  data-testid={`work-type-card-${wt.id}`}
                  onClick={() => handleSelectWorkType(wt)}
                >
                  <div className="row" style={{ justifyContent: 'space-between', width: '100%' }}>
                    <strong>{wt.name}</strong>
                    <span className="pill">{LAYER_LABELS[wt.layer] ?? wt.layer}</span>
                  </div>
                  <div className="muted" style={{ fontSize: 11.5, textAlign: 'left' }}>
                    {wt.description}
                  </div>
                  <div className="row" style={{ flexWrap: 'wrap', gap: 4, marginTop: 2 }}>
                    <span className="pill mono">{wt.defaultSettings.isolation}</span>
                    <span className="pill mono">lock:{wt.defaultSettings.lockPolicy}</span>
                    <span className="pill mono">gate:{wt.defaultSettings.gatePolicy}</span>
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        <div className="create-plan-form-grid">
          <label className="col" style={{ gap: 4 }}>
            <span className="muted">工作标题</span>
            <input
              data-testid="create-plan-title-input"
              placeholder="例如：订单模块并发锁与缓存重构"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
            />
          </label>
          <label className="col" style={{ gap: 4 }}>
            <span className="muted">绑定工作区</span>
            <select value={workspaceId} onChange={(e) => handleWorkspaceChange(e.target.value)}>
              <option value="">全局（不绑定单仓）</option>
              {workspaces.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.title} ({w.isolation})
                </option>
              ))}
            </select>
          </label>
        </div>

        <label className="col" style={{ gap: 4 }}>
          <span className="muted">目标描述（将进入 Brief 槽位供助理规划）</span>
          <textarea
            rows={2}
            data-testid="create-plan-goal-input"
            placeholder="说明要达成的工程目标、交付边界与验收期望..."
            value={goal}
            onChange={(e) => setGoal(e.target.value)}
          />
        </label>

        <label className="col" style={{ gap: 4 }}>
          <span className="muted">约束条件（可选）</span>
          <input
            placeholder="例如：严禁修改公共协议字段、必须通过 pnpm check"
            value={constraints}
            onChange={(e) => setConstraints(e.target.value)}
          />
        </label>

        <div className="card-subtle col" style={{ gap: 8 }}>
          <span className="muted" style={{ fontSize: 12 }}>
            2. 本次执行契约微调（将同步约束引擎执行与助理提示词）
          </span>
          <div className="settings-form-grid">
            <label className="col" style={{ gap: 3 }}>
              <span className="muted">隔离模式</span>
              <select
                value={settings.isolation}
                onChange={(e) =>
                  setSettings((prev) => ({ ...prev, isolation: e.target.value as CanvasIsolation }))
                }
              >
                <option value="parallel">parallel（并行 Worktree）</option>
                <option value="shared">shared（共享 Worktree）</option>
                <option value="direct">direct（主目录直跑）</option>
              </select>
            </label>
            <label className="col" style={{ gap: 3 }}>
              <span className="muted">资源锁策略</span>
              <select
                value={settings.lockPolicy}
                onChange={(e) =>
                  setSettings((prev) => ({ ...prev, lockPolicy: e.target.value as LockPolicy }))
                }
              >
                <option value="advisory">advisory（建议提示）</option>
                <option value="strict">strict（严格互斥）</option>
                <option value="none">none（无锁）</option>
              </select>
            </label>
            <label className="col" style={{ gap: 3 }}>
              <span className="muted">门禁策略</span>
              <select
                value={settings.gatePolicy}
                onChange={(e) =>
                  setSettings((prev) => ({ ...prev, gatePolicy: e.target.value as GatePolicy }))
                }
              >
                <option value="required">required（强制 Gate）</option>
                <option value="optional">optional（可选 Gate）</option>
                <option value="none">none（免 Gate）</option>
              </select>
            </label>
            <label className="col" style={{ gap: 3 }}>
              <span className="muted">合并方式</span>
              <select
                value={settings.landingMode}
                onChange={(e) =>
                  setSettings((prev) => ({ ...prev, landingMode: e.target.value as LandingMode }))
                }
              >
                <option value="merge_local">merge_local（本地合并）</option>
                <option value="push_branch">push_branch（推送分支）</option>
                <option value="keep_branch">keep_branch（保留分支）</option>
              </select>
            </label>
            <label className="col" style={{ gap: 3 }}>
              <span className="muted">分支协助</span>
              <select
                value={settings.branchAssist}
                onChange={(e) =>
                  setSettings((prev) => ({ ...prev, branchAssist: e.target.value as AssistMode }))
                }
              >
                <option value="propose">propose（草稿预览建议）</option>
                <option value="auto">auto（自动拉起）</option>
                <option value="off">off（关闭）</option>
              </select>
            </label>
            <label className="col" style={{ gap: 3 }}>
              <span className="muted">汇合协助</span>
              <select
                value={settings.joinAssist}
                onChange={(e) =>
                  setSettings((prev) => ({ ...prev, joinAssist: e.target.value as AssistMode }))
                }
              >
                <option value="propose">propose（草稿预览建议）</option>
                <option value="auto">auto（自动挂载）</option>
                <option value="off">off（关闭）</option>
              </select>
            </label>
            <label className="col" style={{ gap: 3 }}>
              <span className="muted">助理删改节点</span>
              <select
                value={settings.topologyEditAssist ?? 'off'}
                onChange={(e) =>
                  setSettings((prev) => ({
                    ...prev,
                    topologyEditAssist: e.target.value as AssistMode,
                  }))
                }
              >
                <option value="off">off（仅人工删改）</option>
                <option value="propose">propose（画布提议）</option>
                <option value="auto">auto（自动改草稿）</option>
              </select>
            </label>
            <label className="row" style={{ gap: 6, cursor: 'pointer', alignSelf: 'end', paddingBottom: 6 }}>
              <input
                type="checkbox"
                checked={Boolean(settings.manualDrag)}
                onChange={(e) => setSettings((prev) => ({ ...prev, manualDrag: e.target.checked }))}
              />
              <span>开启画布全手拉模式</span>
            </label>
          </div>
          <label className="col" style={{ gap: 3 }}>
            <span className="muted">显式资源锁（逗号分隔，如 build, db-migrate）</span>
            <input
              placeholder="build, e2e-port"
              value={locksText}
              onChange={(e) => setLocksText(e.target.value)}
            />
          </label>
        </div>

        {errorMsg && <span className="pill red">{errorMsg}</span>}

        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button type="button" onClick={onClose}>
            取消
          </button>
          <button
            type="button"
            className="btn-amber-solid"
            data-testid="create-plan-submit-btn"
            disabled={submitting}
            onClick={() => void handleSubmit()}
          >
            {submitting ? '创建中...' : '创建并进入规划'}
          </button>
        </div>
      </div>
    </div>
  );
}
