import type {
  AssistantIntent,
  Attachment,
  CanvasMaterialNode,
  CommandResult,
  ExtractMaterialRequest,
  MaterialBatchId,
  PlanNode,
  PlanNodeId,
  PlanState,
  SelectionDecision,
  SelectionIntent,
} from '@nan-studio/protocol';
import { makeAssistantNodeRunId, type PlanNodeSourceRefs, selectReference } from '@nan-studio/protocol';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useStudio } from '../../../studio/StudioContext.js';
import { keyAttachments } from '../../common/attachmentKeys.js';
import { BlobImage } from '../../common/BlobImage.js';
import { ConversationPanel } from '../../conversation/ConversationPanel.js';
import { DecisionCard } from '../../conversation/DecisionCard.js';
import { useConversationSession } from '../../conversation/useConversationSession.js';
import { FlowDraftConfirmList } from '../../flows/FlowDraftConfirmList.js';
import { formatMaterialDisplayTitle } from '../display/canvasSidecarStore.js';
import { addReference, ReferenceDiff, RefPicker } from '../editing/NodeReferences.js';
import {
  type ConfirmMaterialDraftSelection,
  MaterialDraftConfirmList,
} from '../materials/MaterialDraftConfirmList.js';
import { hasFailure } from '../recovery/NodeRecovery.js';
import { getAssistantAnchorCopy } from './assistantAnchorCopy.js';
import {
  deriveAssistantPlannerViewState,
  formatValidationIssue,
  resolveClarificationOptionIntent,
} from './assistantPlannerViewModel.js';

export interface AssistantChatPanelProps {
  readonly instructionAssets?: readonly import('@nan-studio/protocol').ResolvedAssetItem[];
  readonly activePlan: PlanState;
  readonly onOpenSettings?: () => void;
  readonly anchorNode?: PlanNode | null;
  readonly onClearAnchor?: () => void;
  readonly autoFocusSignal?: number;
  readonly prefillDraft?: { readonly text: string; readonly seq: number } | null;
  readonly onExtractMaterial?: (req: ExtractMaterialRequest) => Promise<boolean>;
  readonly referenceMaterials?: readonly { id: string; title: string }[] | undefined;
  readonly materials?: readonly CanvasMaterialNode[];
  readonly beforeMaterialRequest?: () => Promise<boolean>;
  readonly onConfirmMaterialBatch?: (input: {
    readonly batchId: MaterialBatchId;
    readonly anchorNodeId?: PlanNodeId;
    readonly items: readonly ConfirmMaterialDraftSelection[];
  }) => Promise<CommandResult<unknown>>;
  readonly onDismissMaterialBatch?: (
    batchId: MaterialBatchId,
    anchorNodeId?: PlanNodeId,
  ) => Promise<CommandResult<unknown>>;
}

export function AssistantChatPanel({
  instructionAssets,
  activePlan,
  anchorNode,
  autoFocusSignal,
  prefillDraft,
  onExtractMaterial,
  materials = [],
  referenceMaterials = materials,
  beforeMaterialRequest,
  onConfirmMaterialBatch,
  onDismissMaterialBatch,
}: AssistantChatPanelProps) {
  const { client, runs, dispatchResult } = useStudio();
  const rootNodeId = activePlan.nodes.find((n) => n.kind === 'root')?.id ?? null;
  const assistantRunId = makeAssistantNodeRunId(activePlan.id, anchorNode?.id ?? null, rootNodeId);
  const isScopedSubNode = Boolean(anchorNode && anchorNode.id !== rootNodeId);
  const anchorCopy = getAssistantAnchorCopy(anchorNode?.title, isScopedSubNode);
  const hasAssistantRun = runs.some((r) => r.id === assistantRunId);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    if (!autoFocusSignal) return;
    const raf = window.requestAnimationFrame(() => {
      inputRef.current?.focus();
    });
    return () => window.cancelAnimationFrame(raf);
  }, [autoFocusSignal]);

  const { runDetail, transcripts, liveFrames, inputTexts, refreshRun, resetSessionCache } =
    useConversationSession({
      runId: assistantRunId,
      enabled: hasAssistantRun,
    });
  const [text, setText] = useState('');
  const [refs, setRefs] = useState<PlanNodeSourceRefs>({ nodeIds: [], materialIds: [] });
  const [pick, setPick] = useState(false);
  const [pickSource, setPickSource] = useState<string>();
  useEffect(() => {
    const target = inputRef.current?.closest('.drawer-assistant-panel');
    if (!target) return;
    const drop = (event: Event) => {
      const id = (event as CustomEvent<string>).detail;
      if (!id) return;
      if (referenceMaterials.some((m) => m.id === id))
        setRefs((r) => selectReference(r, 'material', id, true));
      else if (activePlan.nodes.some((n) => n.id === id && n.status === 'completed')) {
        setPickSource(id);
        setPick(true);
      } else setSendError('请拖入已交付的节点或可用素材');
    };
    target.addEventListener('canvas-reference', drop);
    return () => target.removeEventListener('canvas-reference', drop);
  }, [referenceMaterials, activePlan]);
  const hasRefs = !!(refs.nodeIds.length || refs.materialIds.length);
  const batches = activePlan.nodes.filter(
    (n) =>
      n.pendingProposal?.kind === 'patch' &&
      n.pendingProposal.sourceRefs &&
      (!isScopedSubNode || anchorNode?.id === n.id),
  );
  const decideRefs = async (id: PlanNodeId, action: 'accept' | 'dismiss') => {
    const r = await dispatchResult({
      type: 'plan.proposal_resolve',
      planId: activePlan.id,
      planNodeId: id,
      action,
    });
    setSendError(r.ok ? null : r.error.message);
  };
  const lastPrefillSeqRef = useRef(0);

  useEffect(() => {
    if (!prefillDraft || prefillDraft.seq <= lastPrefillSeqRef.current) return;
    lastPrefillSeqRef.current = prefillDraft.seq;
    setText(prefillDraft.text);
    const raf = window.requestAnimationFrame(() => {
      inputRef.current?.focus();
    });
    return () => window.cancelAnimationFrame(raf);
  }, [prefillDraft]);
  const [images, setImages] = useState<readonly Attachment[]>([]);
  const [sending, setSending] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [pinSignal, setPinSignal] = useState(0);
  const [confirmedBatchNotice, setConfirmedBatchNotice] = useState<{
    readonly scopeRunId: string;
    readonly count: number;
  } | null>(null);

  const [prevAssistantRunId, setPrevAssistantRunId] = useState(assistantRunId);
  if (prevAssistantRunId !== assistantRunId) {
    setPrevAssistantRunId(assistantRunId);
    setImages([]);
    setSendError(null);
    setConfirmReset(false);
    setStopping(false);
  }

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const scopedTimeline = activePlan.timeline.filter((entry) => {
    if (entry.kind !== 'note') return !isScopedSubNode;
    if (isScopedSubNode && anchorNode) return entry.anchorNodeId === anchorNode.id;
    return !entry.anchorNodeId || entry.anchorNodeId === rootNodeId;
  });

  const pendingMaterialBatch = useMemo(
    () => (activePlan.pendingMaterialDrafts ?? []).find((b) => b.scopeRunId === assistantRunId) ?? null,
    [activePlan.pendingMaterialDrafts, assistantRunId],
  );

  useEffect(() => {
    if (pendingMaterialBatch) {
      setConfirmedBatchNotice(null);
    }
  }, [pendingMaterialBatch]);

  const materialSourceSummary = useMemo(() => {
    if (!pendingMaterialBatch) return undefined;
    const { nodeIds, materialIds } = pendingMaterialBatch.sourceRefs;
    const labels: string[] = [];
    for (const mid of materialIds) {
      const m = materials.find((item) => item.id === mid);
      labels.push(m ? formatMaterialDisplayTitle(m) : '已选素材');
    }
    for (const nid of nodeIds) {
      const n = activePlan.nodes.find((item) => item.id === nid);
      if (n && n.kind !== 'root') labels.push(n.title);
    }
    if (labels.length === 0) return undefined;
    return labels.slice(0, 3).join('、') + (labels.length > 3 ? ` 等 ${labels.length} 项` : '');
  }, [pendingMaterialBatch, materials, activePlan.nodes]);

  const handleSend = async (
    overrideText?: string,
    retryImages?: readonly Attachment[],
    opts?: {
      readonly selectedValues?: readonly string[];
      readonly selectionDecision?: SelectionDecision;
    },
  ) => {
    const content = (overrideText ?? text).trim();
    const attached = retryImages ?? (overrideText ? [] : images);
    const selectionDecision = opts?.selectionDecision;
    if (!content && attached.length === 0 && !selectionDecision) return;
    const intent = opts?.selectedValues?.find((v): v is AssistantIntent => v === 'material' || v === 'task');
    let pendingSelectionRefs = hasRefs ? refs : pendingMaterialBatch?.sourceRefs;
    if (!pendingSelectionRefs && intent) {
      for (let i = scopedTimeline.length - 1; i >= 0; i -= 1) {
        const entry = scopedTimeline[i]!;
        if (entry.kind === 'decision') break;
        if (
          entry.kind === 'note' &&
          entry.by === 'human' &&
          entry.entry === 'selection' &&
          entry.sourceRefs
        ) {
          pendingSelectionRefs = entry.sourceRefs;
          break;
        }
      }
    }
    setSending(true);
    setSendError(null);
    try {
      if (
        pendingSelectionRefs?.materialIds.length &&
        beforeMaterialRequest &&
        !(await beforeMaterialRequest())
      ) {
        setSendError('画布保存失败，请重试后再引用素材。');
        return;
      }
      const res = await dispatchResult({
        type: 'assistant.chat',
        ...(anchorNode && hasFailure(anchorNode)
          ? {
              planningContext: {
                kind: 'failure_repair' as const,
                failedNodeId: anchorNode.id,
                failedAttemptId: (anchorNode.dispatchKey ??
                  `${anchorNode.id}-${anchorNode.failedAttempts?.length ?? 0}`) as import('@nan-studio/protocol').AttemptId,
              },
            }
          : {}),
        planId: activePlan.id,
        text: content || '请结合附带图片进行规划',
        ...(anchorNode ? { anchorNodeId: anchorNode.id } : {}),
        ...(attached.length > 0 ? { images: attached } : {}),
        ...(selectionDecision ? { selectionDecision } : {}),
        ...(intent ? { intent } : {}),
        ...(pendingSelectionRefs &&
        (pendingSelectionRefs.nodeIds.length > 0 || pendingSelectionRefs.materialIds.length > 0)
          ? { sourceRefs: pendingSelectionRefs }
          : {}),
      });
      if (!res.ok) {
        setSendError(`${res.error.code}: ${res.error.message}`);
        return;
      }
      if (!overrideText) {
        setText('');
        setRefs({ nodeIds: [], materialIds: [] });
        setPick(false);
        setImages([]);
      }
      setPinSignal((n) => n + 1);
      await refreshRun(assistantRunId);
    } catch (error) {
      setSendError(error instanceof Error ? error.message : '无法发送助理请求，请重试。');
    } finally {
      setSending(false);
    }
  };

  const assistantRequest = activePlan.assistantRequests?.[assistantRunId];

  const handleStopAssistant = async () => {
    setStopping(true);
    setSendError(null);
    try {
      if (
        assistantRequest &&
        (assistantRequest.status === 'running' || assistantRequest.status === 'stopping')
      ) {
        const res = await dispatchResult({
          type: 'assistant.abort',
          planId: activePlan.id,
          ...(anchorNode ? { anchorNodeId: anchorNode.id } : {}),
          requestSeq: assistantRequest.requestSeq,
        });
        if (!res.ok) {
          setSendError(`停止失败（${res.error.code}）：${res.error.message}`);
        }
      } else if (
        runDetail &&
        (runDetail.status === 'running' || runDetail.status === 'awaiting_permission')
      ) {
        const res = await dispatchResult({
          type: 'run.abort',
          runId: assistantRunId,
          ...(runDetail.activeTurnId ? { turnId: runDetail.activeTurnId } : {}),
          reason: '用户手动停止助理',
        });
        if (!res.ok) {
          setSendError(`停止失败（${res.error.code}）：${res.error.message}`);
        }
      }
      await refreshRun(assistantRunId);
    } finally {
      setStopping(false);
    }
  };

  const handleResetChat = async () => {
    setResetting(true);
    setSendError(null);
    try {
      const res = await dispatchResult({
        type: 'assistant.reset',
        planId: activePlan.id,
        ...(anchorNode ? { anchorNodeId: anchorNode.id } : {}),
      });
      if (!res.ok) {
        setSendError(`${res.error.code}: ${res.error.message}`);
        return;
      }
      setConfirmReset(false);
      resetSessionCache();
      setImages([]);
      setText('');
      setConfirmedBatchNotice(null);
      await refreshRun(assistantRunId);
    } finally {
      setResetting(false);
    }
  };

  const anchorProgress = anchorNode
    ? (activePlan.plannerProgressByAnchor?.[anchorNode.id] ??
      (anchorNode.kind === 'planner' ? anchorNode.plannerProgress : undefined))
    : activePlan.plannerProgressByAnchor?.[rootNodeId ?? 'root'];

  const handleConfirmBatch = async (input: {
    readonly batchId: MaterialBatchId;
    readonly anchorNodeId?: PlanNodeId;
    readonly items: readonly ConfirmMaterialDraftSelection[];
  }): Promise<CommandResult<unknown>> => {
    if (!onConfirmMaterialBatch) {
      return {
        ok: false,
        error: { code: 'STORE_UNAVAILABLE', message: '画布尚未就绪，请稍后重试' },
      };
    }
    const res = await onConfirmMaterialBatch(input);
    if (res.ok) {
      setConfirmedBatchNotice({ scopeRunId: assistantRunId, count: input.items.length });
    }
    return res;
  };

  const handleDismissBatch = async (
    batchId: MaterialBatchId,
    targetAnchorNodeId?: PlanNodeId,
  ): Promise<CommandResult<unknown>> => {
    if (onDismissMaterialBatch) {
      return onDismissMaterialBatch(batchId, targetAnchorNodeId);
    }
    return dispatchResult({
      type: 'plan.material_draft_resolve',
      planId: activePlan.id,
      batchId,
      ...(targetAnchorNodeId ? { anchorNodeId: targetAnchorNodeId } : {}),
      action: 'dismiss',
    });
  };
  const plannerView = deriveAssistantPlannerViewState({
    scopedTimeline,
    turns: runDetail?.turns ?? [],
    inputTexts,
    anchorNode,
    assistantRequest,
    plannerProgress: anchorProgress,
    sending,
  });
  const isAssistantStopping =
    stopping || assistantRequest?.status === 'stopping' || runDetail?.status === 'stopping';
  const isAssistantRunning =
    !isAssistantStopping &&
    (assistantRequest?.status === 'running' ||
      plannerView.phase === 'planning' ||
      plannerView.phase === 'correcting' ||
      runDetail?.status === 'running' ||
      runDetail?.status === 'awaiting_permission');
  const isPlannerBusy = sending || resetting || isAssistantStopping || isAssistantRunning;
  const hasHistory =
    hasAssistantRun ||
    (runDetail?.turns.length ?? 0) > 0 ||
    scopedTimeline.some((entry) => entry.kind === 'note' || entry.kind === 'decision');

  const topSlot = (
    <>
      {anchorNode && hasFailure(anchorNode) && (
        <div className="card-subtle" style={{ overflowWrap: 'anywhere', fontSize: 12 }}>
          基于失败节点：{anchorNode.title} · 同一次失败的后续追问沿用已有诊断
        </div>
      )}
      {(activePlan.pendingFlowDrafts?.length ?? 0) > 0 && (
        <FlowDraftConfirmList planId={activePlan.id} drafts={activePlan.pendingFlowDrafts ?? []} />
      )}
      {batches.map((n) => {
        const p = n.pendingProposal;
        if (p?.kind !== 'patch' || !p.sourceRefs) return null;
        const first = batches.find(
          (t) => t.pendingProposal?.kind === 'patch' && t.pendingProposal.referenceBatch === p.referenceBatch,
        );
        if (first !== n) return null;
        return (
          <div key={n.id} className="ref-picker">
            <strong>引用变更预览 · 流程无变化</strong>
            {batches.map((t) => {
              const m = t.pendingProposal;
              return m?.kind === 'patch' && m.referenceBatch === p.referenceBatch && m.sourceRefs ? (
                <div key={t.id}>
                  <b>{t.title}</b>
                  <ReferenceDiff
                    before={t.sourceRefs}
                    after={m.sourceRefs}
                    nodes={activePlan.nodes}
                    materials={referenceMaterials}
                  />
                  {m.title && <div>新标题 · {m.title}</div>}
                  {m.goal && <div>新目标 · {m.goal}</div>}
                  {m.agentId && <div>执行智能体 · {m.agentId}</div>}
                  {m.includeGate !== undefined && <div>人工确认 · {m.includeGate ? '开启' : '关闭'}</div>}
                </div>
              ) : null;
            })}
            <div className="ref-line">
              <span>仅更新以上草稿</span>
              <button type="button" onClick={() => void decideRefs(n.id, 'dismiss')}>
                取消
              </button>
              <button type="button" onClick={() => void decideRefs(n.id, 'accept')}>
                应用整批变更
              </button>
            </div>
          </div>
        );
      })}
      <MaterialDraftConfirmList
        batch={pendingMaterialBatch}
        {...(anchorNode ? { anchorNodeId: anchorNode.id } : {})}
        {...(materialSourceSummary ? { sourceSummary: materialSourceSummary } : {})}
        confirmedNoticeCount={
          confirmedBatchNotice?.scopeRunId === assistantRunId ? confirmedBatchNotice.count : null
        }
        onConfirmBatch={handleConfirmBatch}
        onDismissBatch={handleDismissBatch}
      />
    </>
  );

  const timelineFallback = (
    <div className="col" style={{ gap: 6, padding: 8 }}>
      <div className="muted" style={{ fontSize: 12 }}>
        可在这里讨论目标和执行方案。发送消息不会自动批准草稿。
      </div>
      {anchorNode?.deliverySummary &&
        !scopedTimeline.some(
          (entry) => entry.kind === 'note' && entry.text === anchorNode.deliverySummary,
        ) && (
          <div className="card-subtle" style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
            {anchorNode.deliverySummary}
          </div>
        )}
      {scopedTimeline.slice(-6).map((entry) => {
        const entryKey = `${entry.at}-${entry.kind}-${
          entry.kind === 'note'
            ? entry.text.slice(0, 24)
            : entry.kind === 'decision'
              ? entry.summary.slice(0, 24)
              : entry.kind === 'settings_changed'
                ? entry.changedKeys.join(',')
                : entry.kind === 'isolation_changed'
                  ? entry.to
                  : ''
        }`;
        return (
          <div key={entryKey} className="card-subtle" style={{ padding: '6px 8px', fontSize: 12 }}>
            {entry.kind === 'note' && (
              <div className="col" style={{ gap: 4 }}>
                <span>
                  <span className="pill mono" style={{ marginRight: 6 }}>
                    {entry.by === 'human' ? '我' : '助理'}
                  </span>
                  {entry.text === `Plan created: ${activePlan.brief.title}`
                    ? `已创建规划「${activePlan.brief.title}」`
                    : entry.text}
                </span>
                {entry.images && entry.images.length > 0 && (
                  <div className="ns-conv-user-images">
                    {keyAttachments(entry.images).map(({ att, key, order }) => (
                      <BlobImage
                        key={key}
                        className="ns-conv-user-img-thumb"
                        sha256={att.blob.sha256}
                        src={client.getBlobUrl(att.blob.sha256)}
                        alt={att.name ?? `图片 ${order}`}
                        {...(client.fetchBlob ? { fetchBlob: (sha) => client.fetchBlob!(sha) } : {})}
                      />
                    ))}
                  </div>
                )}
                {entry.by === 'assistant' &&
                  ((entry.decisionOptions && entry.decisionOptions.length > 0) ||
                    (entry.decisionQuestions && entry.decisionQuestions.length > 0)) && (
                    <DecisionCard
                      request={{
                        prompt: entry.text,
                        ...(entry.decisionOptions ? { options: entry.decisionOptions } : {}),
                        ...(entry.decisionQuestions ? { questions: entry.decisionQuestions } : {}),
                      }}
                      isActive={
                        !scopedTimeline
                          .slice(scopedTimeline.indexOf(entry) + 1)
                          .some((later) => later.kind === 'note' && later.by === 'human')
                      }
                      onSubmit={(reply, meta) =>
                        handleSend(
                          reply,
                          undefined,
                          meta?.selectedValues ? { selectedValues: meta.selectedValues } : undefined,
                        )
                      }
                    />
                  )}
              </div>
            )}
            {entry.kind === 'decision' && (
              <span>
                <span className="pill accent" style={{ marginRight: 6 }}>
                  规划提议
                </span>
                {entry.summary}
              </span>
            )}
            {entry.kind === 'settings_changed' && (
              <span className="muted">执行设置更新：{entry.changedKeys.join(', ') || '已保存'}</span>
            )}
            {entry.kind === 'isolation_changed' && (
              <span className="muted">
                隔离模式切换：{entry.from} → {entry.to} ({entry.latch})
              </span>
            )}
          </div>
        );
      })}
    </div>
  );

  const statusSlot = (
    <>
      {plannerView.phase === 'planning' && (
        <div
          role="status"
          className="assistant-status-banner is-planning"
          data-testid="assistant-status-planning"
        >
          <span className="pill accent">规划中</span>
          <span>正在生成规划方案…</span>
        </div>
      )}

      {plannerView.phase === 'correcting' && (
        <div
          role="status"
          className="assistant-status-banner is-correcting"
          data-testid="assistant-status-correcting"
        >
          <span className="pill yellow">纠错中</span>
          <span>{plannerView.correctionLabel ?? '正在纠正规划…'}</span>
        </div>
      )}

      {plannerView.phase === 'clarifying' && plannerView.clarification && (
        <section
          aria-label="需要确认执行意图"
          className="assistant-plan-clarify card-subtle col"
          data-testid="assistant-clarification-card"
          style={{ gap: 8, padding: '10px 12px' }}
        >
          <div className="row" style={{ gap: 6, alignItems: 'center' }}>
            <span className="pill wait">待澄清</span>
            <strong style={{ fontSize: 13 }}>{plannerView.clarification.title}</strong>
          </div>
          {plannerView.clarification.detail && (
            <div className="muted" style={{ fontSize: 12, lineHeight: 1.5 }}>
              {plannerView.clarification.detail}
            </div>
          )}
          <div className="col" style={{ gap: 6 }}>
            {(() => {
              const validOptions = plannerView.clarification.options
                .map((opt) => ({
                  opt,
                  intent: resolveClarificationOptionIntent(opt.value),
                }))
                .filter(
                  (
                    item,
                  ): item is {
                    readonly opt: (typeof plannerView.clarification.options)[number];
                    readonly intent: SelectionIntent;
                  } => item.intent !== null,
                );
              if (validOptions.length === 0) {
                return (
                  <div className="col" style={{ gap: 6 }} data-testid="assistant-clarification-invalid">
                    <span className="pill red">澄清选项缺少有效意图标识，请重新生成规划</span>
                    {plannerView.clarificationRetryText && (
                      <button
                        type="button"
                        data-testid="assistant-clarify-retry-btn"
                        disabled={isPlannerBusy}
                        onClick={() => void handleSend(plannerView.clarificationRetryText)}
                      >
                        重新生成澄清
                      </button>
                    )}
                  </div>
                );
              }
              return validOptions.map(({ opt, intent }) => (
                <button
                  key={`${intent}-${opt.label}`}
                  type="button"
                  className={opt.recommended ? 'primary' : ''}
                  data-testid={`assistant-clarify-option-${intent}`}
                  disabled={isPlannerBusy}
                  style={{ textAlign: 'left', minHeight: 36, justifyContent: 'flex-start' }}
                  onClick={() => {
                    const qId = plannerView.clarification!.id;
                    void handleSend(plannerView.clarificationRetryText || opt.label, undefined, {
                      selectionDecision: { questionId: qId, intent },
                    });
                  }}
                >
                  {opt.label}
                </button>
              ));
            })()}
          </div>
        </section>
      )}

      {plannerView.phase === 'succeeded' && (
        <div
          role="status"
          className="assistant-status-banner is-succeeded"
          data-testid="assistant-status-succeeded"
        >
          <span className="pill green">规划成功</span>
          <span>已就绪，可继续补充或确认草稿。</span>
        </div>
      )}

      {plannerView.phase === 'failed' && plannerView.failure && (
        <div role="alert" className="assistant-plan-error" data-testid="assistant-plan-error">
          <div className="row" style={{ gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
            <span className="pill red">规划失败</span>
            <span>未创建任何节点：{plannerView.failure.error}</span>
          </div>
          {plannerView.failure.issues.length > 0 && (
            <ul className="assistant-plan-error-issues" data-testid="assistant-plan-error-issues">
              {plannerView.failure.issues.map((issue) => (
                <li key={`${issue.stepIndex ?? 'global'}-${issue.field ?? 'all'}-${issue.reason}`}>
                  {formatValidationIssue(issue)}
                </li>
              ))}
            </ul>
          )}
          {plannerView.failure.retryText && (
            <div className="assistant-plan-error-footer">
              <span className="muted assistant-plan-error-req" title={plannerView.failure.retryText}>
                原需求：{plannerView.failure.retryText}
              </span>
              <button
                type="button"
                className="ns-composer-img-btn"
                data-testid="assistant-retry-btn"
                disabled={sending || resetting}
                onClick={() =>
                  void handleSend(plannerView.failure!.retryText!, plannerView.failure!.retryImages)
                }
              >
                重新生成规划
              </button>
            </div>
          )}
          {plannerView.failure.rawResponse && (
            <details className="ns-orch-raw-fold" data-testid="assistant-error-raw-fold">
              <summary className="ns-orch-branch-fold-summary">查看原始输出</summary>
              <pre className="ns-conv-context-pre">{plannerView.failure.rawResponse}</pre>
            </details>
          )}
        </div>
      )}
      <div className="ref-line">
        <button
          type="button"
          disabled={isPlannerBusy}
          onClick={() => {
            setPickSource(undefined);
            setPick(!pick);
          }}
        >
          {pick ? '收起' : '＋ 本轮引用'}
        </button>
        <small>{hasRefs ? '只给助理本轮使用' : '仅本轮使用，不改变任务输入'}</small>
        {refs.nodeIds.map((id) => (
          <button type="button" key={id} onClick={() => setRefs(selectReference(refs, 'node', id, false))}>
            {activePlan.nodes.find((n) => n.id === id)?.title} ×
          </button>
        ))}
        {refs.materialIds.map((id) => (
          <button
            type="button"
            key={id}
            onClick={() => setRefs(selectReference(refs, 'material', id, false))}
          >
            {referenceMaterials.find((n) => n.id === id)?.title} ×
          </button>
        ))}
      </div>
      {pick && (
        <RefPicker
          refs={refs}
          initial={pickSource}
          nodes={activePlan.nodes.filter((n) => n.status === 'completed')}
          materials={referenceMaterials}
          onPick={(t, k) => {
            setPickSource(undefined);
            setRefs(addReference(refs, t, k));
            setPick(false);
          }}
        />
      )}
      {sendError && <span className="pill red">{sendError}</span>}
    </>
  );

  return (
    <div className="col drawer-panel assistant-drawer-panel" data-testid="drawer-assistant-panel">
      <ConversationPanel
        sessionKey={assistantRunId}
        turns={runDetail?.turns ?? []}
        transcripts={transcripts}
        liveFrames={liveFrames}
        inputTexts={inputTexts}
        {...(runDetail?.config.engine ? { engine: runDetail.config.engine } : {})}
        parseOrchestratorOutput
        orchestratorTurnErrors={plannerView.turnErrors}
        orchestratorTurnOutcomes={plannerView.orchestratorTurnOutcomes}
        pinSignal={pinSignal}
        getBlobUrl={(sha) => client.getBlobUrl(sha)}
        {...(client.fetchBlob ? { fetchBlob: (sha) => client.fetchBlob!(sha) } : {})}
        onQuickReply={(reply, meta) =>
          handleSend(
            reply,
            undefined,
            meta?.selectedValues ? { selectedValues: meta.selectedValues } : undefined,
          )
        }
        {...(onExtractMaterial
          ? {
              onExtractTurnMaterial: (turn) =>
                onExtractMaterial({
                  kind: 'turn',
                  runId: assistantRunId,
                  turnId: turn.turnId,
                  ...(anchorNode?.id ? { planNodeId: anchorNode.id } : {}),
                }),
            }
          : {})}
        emptyHint="向流程编排师描述需求，助理会结合当前工作类型与设置给出规划建议或草稿预览分支。"
        emptyFallback={!runDetail || runDetail.turns.length === 0 ? timelineFallback : undefined}
        topSlot={topSlot}
        statusSlot={statusSlot}
        composer={{
          className: 'assistant-composer',
          instructions: instructionAssets ?? true,
          textareaRef: inputRef,
          value: text,
          onChange: (value) => {
            if (value.endsWith('@') && !text.endsWith('@') && /(^|[^a-zA-Z0-9_.])@$/.test(value)) {
              setPickSource(undefined);
              setPick(true);
              setText(value.slice(0, -1));
              return;
            }
            setText(value);
          },
          attachments: images,
          onChangeAttachments: setImages,
          onSubmit: () => handleSend(),
          onStop: handleStopAssistant,
          isRunning: isAssistantRunning,
          isStopping: isAssistantStopping,
          rows: 1,
          disabled: resetting,
          submitting: isPlannerBusy,
          testId: 'assistant-chat-input',
          submitTestId: 'assistant-chat-send-btn',
          stopTestId: 'assistant-chat-stop-btn',
          submitLabel: sending ? '规划中...' : '发送',
          placeholder: anchorCopy.placeholder + ' · 输入 @ 或拖入下方引用线',
          leftSlot: hasHistory ? (
            confirmReset ? (
              <span className="row assistant-reset-confirm" style={{ gap: 4 }}>
                <button
                  type="button"
                  className="ns-composer-img-btn danger"
                  data-testid="assistant-reset-confirm-btn"
                  disabled={resetting || isAssistantRunning || isAssistantStopping}
                  onClick={() => void handleResetChat()}
                >
                  {resetting ? '重置中...' : '确认重置'}
                </button>
                <button
                  type="button"
                  className="ns-composer-img-btn"
                  data-testid="assistant-reset-cancel-btn"
                  disabled={resetting}
                  onClick={() => setConfirmReset(false)}
                >
                  取消
                </button>
              </span>
            ) : (
              <button
                type="button"
                className="ns-composer-img-btn"
                data-testid="assistant-reset-btn"
                disabled={resetting || isAssistantRunning || isAssistantStopping}
                title="清除当前锚点聊天记录并重启新会话"
                onClick={() => setConfirmReset(true)}
              >
                重新开聊
              </button>
            )
          ) : null,
        }}
        bottomSlot={
          anchorCopy.bottomScopeHint ? (
            <div
              className="muted"
              data-testid="assistant-anchor-scope-hint"
              style={{ fontSize: 11, lineHeight: 1.4, padding: '0 2px', flexShrink: 0 }}
            >
              {anchorCopy.bottomScopeHint}
            </div>
          ) : undefined
        }
      />
    </div>
  );
}
