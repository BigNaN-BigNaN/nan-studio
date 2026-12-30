import {
  type Attachment,
  asPlanId,
  type FlowDocument,
  type JsonValue,
  type PlanId,
  type PlanNode,
} from '@nan-studio/protocol';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useStudio } from '../../studio/StudioContext.js';
import { PromptComposer } from '../common/PromptComposer.js';
import './templates.css';

export interface SubPlanConfirmationProps {
  readonly insert?:
    | {
        planId: import('@nan-studio/protocol').PlanId;
        planTitle: string;
        expectedSeq?: number;
        parent?: { id: import('@nan-studio/protocol').PlanNodeId; title: string };
        layer: string;
        etag: string;
        workspaceId?: import('@nan-studio/protocol').WorkspaceId | undefined;
      }
    | undefined;
  readonly open: boolean;
  readonly flowId: string | null;
  readonly doc: FlowDocument | null;
  readonly onClose: () => void;
}

type Input = {
  title: string;
  goal: string;
  images: readonly Attachment[];
  flowInput: Record<string, JsonValue>;
};

function Fields({
  instructionAssets,
  doc,
  initial,
  busy,
  submit,
  close,
  extra,
  context,
  insert = false,
}: {
  instructionAssets?: readonly import('@nan-studio/protocol').ResolvedAssetItem[] | undefined;
  doc: FlowDocument;
  initial: Input;
  busy: boolean;
  submit: (input: Input, start: boolean) => Promise<void>;
  close: () => void;
  extra?: React.ReactNode;
  context: string;
  insert?: boolean;
}) {
  const [title, setTitle] = useState(initial.title);
  const [goal, setGoal] = useState(initial.goal);
  const [images, setImages] = useState(initial.images);
  const [error, setError] = useState('');
  const schema = Object.entries(doc.inputSchema?.fields ?? {}).filter(([k]) => k !== 'goal');
  const [values, setValues] = useState(() =>
    Object.fromEntries(
      schema.map(([key, f]) => {
        const value = initial.flowInput[key] ?? f.default;
        return [key, value === undefined ? '' : f.type === 'json' ? JSON.stringify(value) : String(value)];
      }),
    ),
  );
  const send = async (start: boolean) => {
    setError('');
    const cleanGoal = goal.trim() || (images.length ? '请结合所附图片完成任务' : title.trim() || doc.name);
    const flowInput: Record<string, JsonValue> = { goal: cleanGoal };
    for (const [key, f] of schema) {
      const raw = values[key]?.trim() ?? '';
      if (!raw) {
        if (f.required) {
          setError('请填写 ' + key);
          return;
        }
        continue;
      }
      try {
        if (f.type === 'number' && !Number.isFinite(Number(raw))) throw Error();
        flowInput[key] =
          f.type === 'json'
            ? JSON.parse(raw)
            : f.type === 'number'
              ? Number(raw)
              : f.type === 'boolean'
                ? raw === 'true'
                : raw;
      } catch {
        setError(key + ' 的格式无效');
        return;
      }
    }
    await submit({ title: title.trim() || doc.name, goal: cleanGoal, images, flowInput }, start);
  };
  return (
    <section className="template-input" data-testid="template-input" aria-label="模板任务输入">
      <div className="template-input-head">
        <input
          aria-label="本次规划标题"
          data-testid="lf-run-title-input"
          disabled={busy}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
        />
        <small className="muted" title={context}>
          {context}
        </small>
        <button type="button" disabled={busy} onClick={close}>
          {insert ? '取消' : '收起'}
        </button>
      </div>
      {schema.length > 0 && (
        <div className="template-fields">
          {schema.map(([key, f]) => (
            <label key={key} htmlFor={'lf-run-field-' + key}>
              {key}
              {f.required ? ' *' : ''}
              {f.type === 'boolean' ? (
                <select
                  disabled={busy}
                  id={'lf-run-field-' + key}
                  value={values[key]}
                  onChange={(e) => setValues({ ...values, [key]: e.target.value })}
                >
                  <option value="">请选择</option>
                  <option value="true">是</option>
                  <option value="false">否</option>
                </select>
              ) : (
                <input
                  disabled={busy}
                  id={'lf-run-field-' + key}
                  value={values[key]}
                  onChange={(e) => setValues({ ...values, [key]: e.target.value })}
                />
              )}
            </label>
          ))}
        </div>
      )}
      {error && <div role="alert">{error}</div>}
      <PromptComposer
        instructions={instructionAssets ?? true}
        value={goal}
        onChange={setGoal}
        attachments={images}
        onChangeAttachments={setImages}
        placeholder="这次希望完成什么？可粘贴或拖入参考图片"
        testId="lf-run-goal-input"
        submitTestId="lf-run-submit-btn"
        submitting={busy}
        disabled={busy}
        allowEmptySubmit
        rows={2}
        variant="compact"
        onSubmit={() => send(!insert)}
        submitLabel={insert ? '确认插入草稿' : '开始执行'}
        leftSlot={extra}
        secondaryAction={insert ? undefined : { label: '保存草稿', onClick: () => send(false) }}
      />
    </section>
  );
}

// A composite proposal needs its inputs before the server can freeze the graph.
// For insertion, confirm the target plan before writing into the existing canvas.
export function SubPlanConfirmation(props: SubPlanConfirmationProps) {
  return props.open && props.doc && props.flowId ? (
    <CreateDraft key={props.flowId} doc={props.doc} insert={props.insert} close={props.onClose} />
  ) : null;
}
function CreateDraft({
  doc,
  insert,
  close,
}: {
  doc: FlowDocument;
  insert: SubPlanConfirmationProps['insert'];
  close: () => void;
}) {
  const { client, config, dispatchResult, openInCanvas, refresh, activeWorkspaceId } = useStudio();
  const ws = insert?.workspaceId ?? activeWorkspaceId;
  const workspace = config?.workspaces.find((w) => w.id === ws);
  const [original] = useState(() => config?.flows.find((f) => f.id === doc.id));
  const [planId] = useState(() => insert?.planId ?? asPlanId('plan-run-' + Date.now().toString(36)));
  const created = useRef(!!insert);
  const invoked = useRef(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [initial] = useState<Input>(() => ({ title: doc.name, goal: '', images: [], flowInput: {} }));
  const before = !!doc.subPlan || !!insert;
  const create = useCallback(
    async (input: Input, start: boolean) => {
      if (invoked.current) return;
      invoked.current = true;
      setError('');
      setBusy(true);
      try {
        if (!insert && (!workspace || ws !== activeWorkspaceId)) throw Error('请先选择工作区');
        const latest = await client.getConfigSnapshot(ws ?? undefined);
        const chosen = latest.ok && latest.value.flows.find((f) => f.id === doc.id);
        if (
          !chosen ||
          chosen.status !== 'valid' ||
          chosen.etag !== (insert?.etag ?? original?.etag) ||
          (!insert && chosen.layer !== original?.layer)
        )
          throw Error('模板版本已变化或未生效，请刷新后重新选择');
        if (!created.current) {
          if (!ws) throw Error('未选择工作区');
          const res = await dispatchResult({
            type: 'plan.create',
            planId,
            title: input.title,
            goal: input.goal || doc.name,
            scope: { kind: 'workspace', workspaceId: ws },
          });
          if (!res.ok) throw Error(res.error.message);
          created.current = true;
        }
        const added = await dispatchResult({
          type: 'plan.branch_add',
          kind: 'work',
          planId,
          title: input.title,
          goal: input.goal,
          flowId: doc.id,
          ...(before ? { flowInput: input.flowInput } : {}),
          images: input.images,
          draft: true,
          ...(ws ? { workspaceId: ws } : {}),
          ...(insert?.expectedSeq !== undefined ? { expectedSeq: insert.expectedSeq } : {}),
          ...(insert?.parent ? { parentNodeId: insert.parent.id } : { detached: true }),
        });
        if (!added.ok) throw Error(added.error.message);
        if (start && !insert) {
          const saved = await client.getPlan(planId);
          const node =
            saved.ok &&
            saved.value.nodes.find(
              (n) => n.draft && (n.kind === 'work' || n.kind === 'planner') && n.flowId === doc.id,
            );
          if (!saved.ok || !node) throw Error('无法核对新建草稿，请在规划中确认');
          const confirm = await dispatchResult({
            type: 'plan.branch_confirm',
            planId,
            planNodeIds: [node.id],
            expectedSeq: saved.value.lastSeq,
          });
          if (!confirm.ok) {
            setError('草稿已创建，未执行。' + confirm.error.message);
            return;
          }
        }
        await refresh();
        close();
        openInCanvas({ planId });
      } catch (e) {
        setError(e instanceof Error ? e.message : '创建失败，请检查连接');
      } finally {
        setBusy(false);
      }
    },
    [
      insert,
      workspace,
      ws,
      activeWorkspaceId,
      client,
      doc,
      original,
      dispatchResult,
      planId,
      before,
      refresh,
      close,
      openInCanvas,
    ],
  );
  useEffect(() => {
    if (!before) void create(initial, false);
  }, [before, create, initial]);
  const launch = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (insert && before)
      launch.current?.querySelector<HTMLInputElement>('input:not(:disabled)')?.focus({ preventScroll: true });
  }, [insert, before]);
  if (error)
    return (
      <div className="template-input notice-banner error" role="alert">
        {error}
        {created.current && (
          <button
            type="button"
            onClick={() => {
              close();
              openInCanvas({ planId });
            }}
          >
            返回规划
          </button>
        )}
        <button type="button" onClick={close}>
          关闭
        </button>
      </div>
    );
  if (!before)
    return (
      <div role="status" className="template-input">
        正在创建规划草稿…
      </div>
    );
  return (
    <div className="template-launch" ref={launch}>
      <Fields
        doc={doc}
        initial={initial}
        busy={busy}
        submit={create}
        close={close}
        insert={!!insert}
        context={
          insert
            ? insert.planTitle +
              (insert.parent ? ' · 接在「' + insert.parent.title + '」后' : ' · 独立放置') +
              ' · 确认只创建草稿'
            : (workspace?.title ?? '未选择工作区')
        }
      />
    </div>
  );
}

export function TemplateDraftInput({
  instructionAssets,
  planId,
  node,
  workspace,
  close,
  openRefs,
  edit,
  confirm,
  hidden,
}: {
  instructionAssets?: readonly import('@nan-studio/protocol').ResolvedAssetItem[];
  planId: PlanId;
  node: Extract<PlanNode, { kind: 'work' }>;
  workspace: string;
  close: () => void;
  openRefs: () => void;
  edit: () => void;
  confirm: (seq: number) => Promise<boolean>;
  hidden: boolean;
}) {
  const { client, dispatchResult } = useStudio();
  const doc = node.inlineFlow ?? node.templateSnapshot;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const lock = useRef(false);
  if (!doc) return null;
  const save = async (input: Input, start: boolean) => {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError('');
    setSaved(false);
    try {
      const current = await client.getPlan(planId);
      if (!current.ok) throw Error(current.error.message);
      const source = current.value.nodes.find((n) => n.id === node.id);
      if (
        !source?.draft ||
        source.kind !== 'work' ||
        JSON.stringify([
          source.title,
          source.goal,
          source.initialImages,
          source.inlineFlow,
          source.templateSnapshot,
          source.flowInput,
        ]) !==
          JSON.stringify([
            node.title,
            node.goal,
            node.initialImages,
            node.inlineFlow,
            node.templateSnapshot,
            node.flowInput,
          ])
      )
        throw Error('草稿已经变化，请重新打开并核对');
      const patched = await dispatchResult({
        type: 'plan.branch_patch',
        planId,
        planNodeId: node.id,
        ...input,
        expectedSeq: current.value.lastSeq,
      });
      if (!patched.ok) throw Error(patched.error.message);
      let seq = patched.value.toSeq;
      if (
        planId.startsWith('plan-run-') &&
        current.value.brief.title === node.title &&
        input.title !== node.title
      ) {
        const renamed = await dispatchResult({ type: 'plan.update_meta', planId, title: input.title });
        if (!renamed.ok) throw Error(renamed.error.message);
        seq = renamed.value.toSeq;
      }
      if (start) {
        if (await confirm(seq)) close();
      } else setSaved(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : '请检查连接后重试');
    } finally {
      lock.current = false;
      setBusy(false);
    }
  };
  const refs = (node.sourceRefs?.nodeIds.length ?? 0) + (node.sourceRefs?.materialIds.length ?? 0);
  return (
    <div className="template-dock" hidden={hidden} onInput={() => setSaved(false)}>
      {error && (
        <div role="alert" className="notice-banner error">
          {error}
        </div>
      )}
      <Fields
        doc={doc}
        instructionAssets={instructionAssets}
        initial={{
          title: node.title,
          goal: node.goal ?? '',
          images: node.initialImages ?? [],
          flowInput: { ...node.flowInput },
        }}
        busy={busy}
        close={close}
        submit={save}
        context={(saved ? '已保存 · ' : '') + workspace}
        extra={
          <>
            <button type="button" disabled={busy} onClick={openRefs}>
              引用素材{refs ? ' · ' + refs : ''}
            </button>
            <button type="button" disabled={busy} onClick={edit}>
              编辑分组
            </button>
          </>
        }
      />
    </div>
  );
}
