import type { FlowDocument, JsonValue } from '@nan-studio/protocol';
import { asPlanId } from '@nan-studio/protocol';
import { useEffect, useRef, useState } from 'react';
import { useStudio } from '../../studio/StudioContext.js';
import { FlowPreview } from './FlowPreview.js';
import { summarizeFlowDocument } from './flowGraphLayout.js';

export interface SubPlanConfirmationProps {
  readonly insert?:
    | {
        planId: import('@nan-studio/protocol').PlanId;
        planTitle: string;
        expectedSeq?: number;
        parent?: { id: import('@nan-studio/protocol').PlanNodeId; title: string };
        layer: string;
        workspaceId?: import('@nan-studio/protocol').WorkspaceId | undefined;
      }
    | undefined;
  readonly open: boolean;
  readonly flowId: string | null;
  readonly doc: FlowDocument | null;
  readonly onClose: () => void;
}

export function SubPlanConfirmation({ open, flowId, doc, onClose, insert }: SubPlanConfirmationProps) {
  const { client, config, dispatchResult, openInCanvas, refresh, activeWorkspaceId } = useStudio();
  const [submitting, setSubmitting] = useState(false);
  const originalEntry = useRef<{ etag: string; layer: string } | undefined>(undefined);
  const cancel = useRef<HTMLButtonElement>(null);
  const entry = config?.flows.find((f) => f.id === flowId);
  useEffect(() => {
    if (!open) {
      originalEntry.current = undefined;
      return;
    }
    if (!originalEntry.current) originalEntry.current = entry;
  }, [open, entry]);
  useEffect(() => {
    if (!open) return;
    const prior = document.activeElement;
    cancel.current?.focus({ preventScroll: true });
    return () => {
      if (prior instanceof HTMLElement) prior.focus({ preventScroll: true });
    };
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const close = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.isComposing) {
        e.preventDefault();
        e.stopPropagation();
        if (!submitting) onClose();
      }
    };
    document.addEventListener('keydown', close, true);
    return () => document.removeEventListener('keydown', close, true);
  }, [open, submitting, onClose]);
  const [createdId, setCreatedId] = useState<import('@nan-studio/protocol').PlanId>();
  const [title, setTitle] = useState('');
  const [goal, setGoal] = useState('');
  const [fieldValues, setFieldValues] = useState<Record<string, string>>({});

  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!open || !doc) return;
    setTitle(`${doc.name} · ${new Date().toLocaleTimeString('zh-CN', { hour12: false })}`);
    setGoal('');
    const initFields: Record<string, string> = {};
    for (const [k, schema] of Object.entries(doc.inputSchema?.fields ?? {})) {
      initFields[k] =
        schema.default !== undefined
          ? schema.type === 'json'
            ? JSON.stringify(schema.default)
            : String(schema.default)
          : '';
    }
    setCreatedId(undefined);
    setFieldValues(initFields);
    setErrorMsg(null);
  }, [open, doc]);

  if (!open || !flowId || !doc) return null;

  const workspace = config?.workspaces.find((w) => w.id === activeWorkspaceId);
  const schemaFields = Object.entries(doc.inputSchema?.fields ?? {});

  const handleRun = async () => {
    if (submitting) return;
    const cleanTitle = title.trim() || doc.name;
    const cleanGoal = goal.trim() || cleanTitle;
    const input: Record<string, JsonValue> = { goal: cleanGoal };

    for (const [k, schema] of schemaFields) {
      const raw = (fieldValues[k] ?? '').trim();
      if (!raw) {
        if (schema.required) {
          setErrorMsg(`请填写必填入参字段：${k}`);
          return;
        }
        continue;
      }
      if (schema.type === 'number') {
        const n = Number(raw);
        if (!Number.isFinite(n)) {
          setErrorMsg(`字段 ${k} 必须是数字`);
          return;
        }
        input[k] = n;
      } else if (schema.type === 'boolean') {
        input[k] = raw === 'true' || raw === '1';
      } else if (schema.type === 'json') {
        try {
          input[k] = JSON.parse(raw) as JsonValue;
        } catch {
          setErrorMsg(`字段 ${k} 的 JSON 格式无效`);
          return;
        }
      } else {
        input[k] = raw;
      }
    }

    setSubmitting(true);
    setErrorMsg(null);
    try {
      const latest = await client.getConfigSnapshot(insert?.workspaceId ?? activeWorkspaceId ?? undefined);
      const original = originalEntry.current;
      const effective = latest.ok && latest.value.flows.find((f) => f.id === flowId);
      if (
        !effective ||
        effective.status !== 'valid' ||
        effective.etag !== original?.etag ||
        effective.layer !== original.layer
      ) {
        setErrorMsg('模板未生效或已变化，请刷新后重新核对');
        return;
      }
      if (insert) {
        const added = await dispatchResult({
          type: 'plan.branch_add',
          planId: insert.planId,
          ...(insert.expectedSeq !== undefined ? { expectedSeq: insert.expectedSeq } : {}),
          kind: 'work',
          flowId,
          flowInput: input,
          ...(insert.workspaceId ? { workspaceId: insert.workspaceId } : {}),
          title: cleanTitle,
          goal: cleanGoal,
          draft: true,
          ...(insert.parent ? { parentNodeId: insert.parent.id } : { detached: true }),
        });
        if (!added.ok) {
          setErrorMsg(added.error.message);
          return;
        }
        await refresh();
        onClose();
        openInCanvas({ planId: insert.planId });
        return;
      }
      if (!workspace || workspace.id !== activeWorkspaceId) {
        setErrorMsg('请先选择工作区并确认运行目录');
        return;
      }
      if (config?.flows.find((f) => f.id === flowId)?.status !== 'valid') {
        setErrorMsg('规划模板未生效或未通过校验');
        return;
      }
      const planId = createdId ?? asPlanId('plan-run-' + Date.now().toString(36));
      if (!createdId) {
        const created = await dispatchResult({
          type: 'plan.create',
          planId,
          title: cleanTitle,
          goal: cleanGoal,
          scope: activeWorkspaceId
            ? { kind: 'workspace', workspaceId: activeWorkspaceId }
            : { kind: 'global' },
        });
        if (!created.ok) {
          setErrorMsg(created.error.message);
          return;
        }
        setCreatedId(planId);
      }
      const attached = await dispatchResult({
        type: 'plan.branch_add',
        planId,
        kind: 'work',
        flowId,
        flowInput: input,
        workspaceId: workspace.id,
        title: cleanTitle,
        goal: cleanGoal,
        draft: false,
      });
      if (!attached.ok) {
        setErrorMsg('规划已创建，未启动 · ' + attached.error.message + '。重试将使用原规划。');
        return;
      }
      await refresh();
      onClose();
      openInCanvas({ planId });
    } catch {
      setErrorMsg('连接中断，请核对目标规划和草稿后重试。');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="modal-backdrop" data-testid="lite-flow-run-modal">
      <button
        type="button"
        className="modal-scrim-btn"
        aria-label="关闭运行弹窗"
        disabled={submitting}
        onClick={onClose}
      />
      <div
        className="card col"
        style={{
          width: 'min(540px, 94vw)',
          gap: 12,
          zIndex: 1,
          maxHeight: '92dvh',
          overflow: 'auto',
          overflowWrap: 'anywhere',
        }}
      >
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <div className="col" style={{ gap: 2 }}>
            <span className="section-title">
              {insert ? '插入规划模板' : '运行规划模板'} · {doc.name}
            </span>
            <span className="muted" style={{ fontSize: 12 }}>
              {summarizeFlowDocument(doc)}
            </span>
          </div>
        </div>
        <FlowPreview doc={doc} />

        <label className="col" style={{ gap: 4 }}>
          <span className="muted">本次运行标题</span>
          <input data-testid="lf-run-title-input" value={title} onChange={(e) => setTitle(e.target.value)} />
        </label>

        <label className="col" style={{ gap: 4 }}>
          <span className="muted">任务目标</span>
          <textarea
            rows={3}
            data-testid="lf-run-goal-input"
            placeholder="描述本次要完成的需求、Bug 或交付目标…"
            value={goal}
            onChange={(e) => setGoal(e.target.value)}
          />
        </label>

        {schemaFields.length > 0 && (
          <div className="card-subtle col" style={{ gap: 8 }}>
            <strong style={{ fontSize: 12 }}>流程入参</strong>
            {schemaFields.map(([key, schema]) => (
              <div key={key} className="col" style={{ gap: 3 }}>
                <label htmlFor={`lf-run-field-${key}`} className="muted" style={{ fontSize: 12 }}>
                  {key} ({schema.type}){schema.required ? ' *' : ''}
                </label>
                {schema.type === 'boolean' ? (
                  <select
                    id={`lf-run-field-${key}`}
                    value={fieldValues[key] ?? 'false'}
                    onChange={(e) => setFieldValues((p) => ({ ...p, [key]: e.target.value }))}
                  >
                    <option value="false">false</option>
                    <option value="true">true</option>
                  </select>
                ) : (
                  <input
                    id={`lf-run-field-${key}`}
                    value={fieldValues[key] ?? ''}
                    onChange={(e) => setFieldValues((p) => ({ ...p, [key]: e.target.value }))}
                  />
                )}
              </div>
            ))}
          </div>
        )}

        {insert ? (
          <div className="notice-banner warn">
            来源 · {insert.layer}
            <br />
            目标 · {insert.planTitle}
            <br />
            接线 · {insert.parent ? '接在「' + insert.parent.title + '」之后' : '独立放置'}。确认只创建草稿。
          </div>
        ) : (
          <div className="notice-banner warn">
            工作区 · {workspace?.title ?? '未选择'}
            <br />
            运行目录 · {workspace?.rootPath ?? '请先选择工作区'}
            <br />
            {doc.executionMode === 'target_direct' ? '直接在目标目录运行' : '继承工作区隔离策略'}
            。确认后创建独立规划并授权执行，审批仍需单独确认。
          </div>
        )}
        {errorMsg && <div className="notice-banner error">{errorMsg}</div>}

        <div className="row" style={{ justifyContent: 'flex-end', gap: 8 }}>
          <button ref={cancel} type="button" disabled={submitting} onClick={onClose}>
            取消
          </button>
          <button
            type="button"
            className="btn-amber-solid"
            data-testid="lf-run-submit-btn"
            disabled={submitting}
            onClick={() => void handleRun()}
          >
            {submitting ? '提交中…' : insert ? '确认插入草稿' : '新建规划并运行'}
          </button>
        </div>
      </div>
    </div>
  );
}
