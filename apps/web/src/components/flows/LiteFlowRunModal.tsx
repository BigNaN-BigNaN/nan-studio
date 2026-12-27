import type { FlowDocument, JsonValue } from '@nan-studio/protocol';
import { asPlanId, asWorkId } from '@nan-studio/protocol';
import { useEffect, useState } from 'react';
import { useStudio } from '../../studio/StudioContext.js';
import { summarizeFlowDocument } from './flowGraphLayout.js';

export interface LiteFlowRunModalProps {
  readonly open: boolean;
  readonly flowId: string | null;
  readonly doc: FlowDocument | null;
  readonly onClose: () => void;
}

export function LiteFlowRunModal({ open, flowId, doc, onClose }: LiteFlowRunModalProps) {
  const { dispatchResult, openInCanvas, refresh, activeWorkspaceId } = useStudio();
  const [title, setTitle] = useState('');
  const [goal, setGoal] = useState('');
  const [fieldValues, setFieldValues] = useState<Record<string, string>>({});
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!open || !doc) return;
    setTitle(`${doc.name} · ${new Date().toLocaleTimeString('zh-CN', { hour12: false })}`);
    setGoal('');
    const initFields: Record<string, string> = {};
    for (const [k, schema] of Object.entries(doc.inputSchema?.fields ?? {})) {
      initFields[k] = schema.default !== undefined ? String(schema.default) : '';
    }
    setFieldValues(initFields);
    setErrorMsg(null);
  }, [open, doc]);

  if (!open || !flowId || !doc) return null;

  const schemaFields = Object.entries(doc.inputSchema?.fields ?? {});

  const handleRun = async () => {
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
      if (doc.subPlan || doc.relay || doc.relays?.length) {
        const planId = asPlanId('plan-run-' + Date.now().toString(36));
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
        const attached = await dispatchResult({
          type: 'plan.branch_add',
          planId,
          kind: 'work',
          flowId,
          title: cleanTitle,
          goal: cleanGoal,
          draft: false,
        });
        if (!attached.ok) {
          setErrorMsg(attached.error.message);
          return;
        }
        await refresh();
        onClose();
        openInCanvas({ planId });
        return;
      }
      const workId = asWorkId(`work-${Date.now().toString(36)}`);
      const created = await dispatchResult({
        type: 'work.create',
        workId,
        title: cleanTitle,
        goal: cleanGoal,
        source: { kind: 'template', ref: flowId },
        input,
      });
      if (!created.ok) {
        setErrorMsg(`创建运行实例失败：${created.error.message}`);
        return;
      }
      const started = await dispatchResult({
        type: 'work.start',
        workId,
      });
      if (!started.ok) {
        setErrorMsg(`启动失败：${started.error.message}`);
        return;
      }
      await refresh();
      onClose();
      openInCanvas({ workId });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="modal-backdrop" data-testid="lite-flow-run-modal">
      <button type="button" className="modal-scrim-btn" aria-label="关闭运行弹窗" onClick={onClose} />
      <div className="card col" style={{ width: 'min(540px, 94vw)', gap: 12, zIndex: 1 }}>
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <div className="col" style={{ gap: 2 }}>
            <span className="section-title">运行子规划 · {doc.name}</span>
            <span className="muted" style={{ fontSize: 12 }}>
              {flowId} · {summarizeFlowDocument(doc)}
            </span>
          </div>
          <button type="button" onClick={onClose}>
            取消
          </button>
        </div>

        <label className="col" style={{ gap: 4 }}>
          <span className="muted">本次运行标题</span>
          <input data-testid="lf-run-title-input" value={title} onChange={(e) => setTitle(e.target.value)} />
        </label>

        <label className="col" style={{ gap: 4 }}>
          <span className="muted">任务目标（注入 {'{{input.goal}}'}）</span>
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

        {errorMsg && <div className="notice-banner error">{errorMsg}</div>}

        <div className="row" style={{ justifyContent: 'flex-end', gap: 8 }}>
          <button type="button" onClick={onClose} disabled={submitting}>
            取消
          </button>
          <button
            type="button"
            className="btn-amber-solid"
            data-testid="lf-run-submit-btn"
            disabled={submitting}
            onClick={() => void handleRun()}
          >
            {submitting ? '启动中...' : '创建并进入画布运行'}
          </button>
        </div>
      </div>
    </div>
  );
}
