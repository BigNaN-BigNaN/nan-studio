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
  RunState,
  SelectionDecision,
  SelectionIntent,
  StreamFrame,
  Transcript,
} from '@nan-studio/protocol';
import { makeAssistantNodeRunId, makeStreamId } from '@nan-studio/protocol';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useStudio } from '../../studio/StudioContext.js';
import { keyAttachments } from '../common/attachmentKeys.js';
import { BlobImage } from '../common/BlobImage.js';
import { PromptComposer } from '../common/PromptComposer.js';
import { ConversationTranscript } from '../conversation/ConversationTranscript.js';
import { DecisionCard } from '../conversation/DecisionCard.js';
import { FlowDraftConfirmList } from '../flows/FlowDraftConfirmList.js';
import { getAssistantAnchorCopy } from './assistantAnchorCopy.js';
import {
  deriveAssistantPlannerViewState,
  formatValidationIssue,
  resolveClarificationOptionIntent,
} from './assistantPlannerViewModel.js';
import { formatMaterialDisplayTitle } from './canvasSidecarStore.js';
import { type ConfirmMaterialDraftSelection, MaterialDraftConfirmList } from './MaterialDraftConfirmList.js';

export interface AssistantChatPanelProps {
  readonly activePlan: PlanState;
  readonly onOpenSettings?: () => void;
  readonly anchorNode?: PlanNode | null;
  readonly onClearAnchor?: () => void;
  readonly autoFocusSignal?: number;
  readonly prefillDraft?: { readonly text: string; readonly seq: number } | null;
  readonly onExtractMaterial?: (req: ExtractMaterialRequest) => Promise<boolean>;
  readonly materials?: readonly CanvasMaterialNode[];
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
  activePlan,
  anchorNode,
  autoFocusSignal,
  prefillDraft,
  onExtractMaterial,
  materials = [],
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

  const [runDetail, setRunDetail] = useState<RunState | null>(null);
  const [transcripts, setTranscripts] = useState<Record<string, Transcript>>({});
  const [inputTexts, setInputTexts] = useState<Record<string, string>>({});
  const [liveFrames, setLiveFrames] = useState<Record<string, readonly StreamFrame[]>>({});
  const [text, setText] = useState('');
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
  const [resetting, setResetting] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [confirmedBatchNotice, setConfirmedBatchNotice] = useState<{
    readonly scopeRunId: string;
    readonly count: number;
  } | null>(null);

  const fetchAssistantRun = useCallback(async () => {
    const r = await client.getRun(assistantRunId);
    if (r.ok) {
      setRunDetail(r.value);
    } else {
      setRunDetail(null);
    }
  }, [client, assistantRunId]);

  useEffect(() => {
    setImages([]);
    setSendError(null);
    setConfirmReset(false);
    setRunDetail(null);
    if (!hasAssistantRun) {
      setTranscripts({});
      setInputTexts({});
      setLiveFrames({});
      return;
    }
    let cancelled = false;
    void fetchAssistantRun();
    const unsub = client.subscribe(makeStreamId('run', assistantRunId), { afterSeq: 0 }, () => {
      if (!cancelled) void fetchAssistantRun();
    });
    return () => {
      cancelled = true;
      unsub();
    };
  }, [client, assistantRunId, hasAssistantRun, fetchAssistantRun]);

  const activeTurnId = runDetail?.activeTurnId ?? null;
  useEffect(() => {
    if (!activeTurnId) return;
    let cancelled = false;
    const unsub = client.subscribeStream(activeTurnId, { fromOffset: 0 }, (frames) => {
      if (cancelled || frames.length === 0) return;
      setLiveFrames((prev) => {
        const existing = prev[activeTurnId] ?? [];
        const seen = new Set(existing.map((f) => f.offset));
        const merged = [...existing];
        for (const f of frames) {
          if (!seen.has(f.offset)) {
            seen.add(f.offset);
            merged.push(f);
          }
        }
        merged.sort((a, b) => a.offset - b.offset);
        return { ...prev, [activeTurnId]: merged };
      });
    });
    return () => {
      cancelled = true;
      unsub();
    };
  }, [client, activeTurnId]);

  useEffect(() => {
    if (!runDetail) return;
    for (const turn of runDetail.turns) {
      const sha = turn.inputRef.sha256;
      if (sha && sha !== 'inline' && inputTexts[sha] === undefined && client.getBlobText) {
        void client.getBlobText(sha).then((res) => {
          if (res.ok) {
            setInputTexts((prev) => (prev[sha] !== undefined ? prev : { ...prev, [sha]: res.value }));
          }
        });
      }
      if (turn.status !== 'running' && turn.transcriptRef && !transcripts[turn.turnId]) {
        void client.getTranscript(turn.turnId).then((res) => {
          if (res.ok) {
            setTranscripts((prev) => (prev[turn.turnId] ? prev : { ...prev, [turn.turnId]: res.value }));
          }
        });
      }
    }
  }, [client, runDetail, inputTexts, transcripts]);

  useEffect(() => {
    if (anchorNode?.id) {
      inputRef.current?.focus();
    }
  }, [anchorNode?.id]);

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
    let pendingSelectionRefs = pendingMaterialBatch?.sourceRefs;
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
      const res = await dispatchResult({
        type: 'assistant.chat',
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
        setImages([]);
      }
      await fetchAssistantRun();
    } finally {
      setSending(false);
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
      setRunDetail(null);
      setTranscripts({});
      setInputTexts({});
      setLiveFrames({});
      setImages([]);
      setText('');
      setConfirmedBatchNotice(null);
      await fetchAssistantRun();
    } finally {
      setResetting(false);
    }
  };

  const anchorProgress = anchorNode
    ? (activePlan.plannerProgressByAnchor?.[anchorNode.id] ??
      (anchorNode.kind === 'planner' ? anchorNode.plannerProgress : undefined))
    : rootNodeId
      ? activePlan.plannerProgressByAnchor?.[rootNodeId]
      : undefined;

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
    plannerProgress: anchorProgress,
    sending,
  });
  const isPlannerBusy =
    sending || resetting || plannerView.phase === 'planning' || plannerView.phase === 'correcting';
  const hasHistory =
    hasAssistantRun ||
    (runDetail?.turns.length ?? 0) > 0 ||
    scopedTimeline.some((entry) => entry.kind === 'note' || entry.kind === 'decision');

  return (
    <div className="col drawer-panel assistant-drawer-panel" data-testid="drawer-assistant-panel">
      {/* Pending Lite Flow drafts proposed by orchestrator (AC-F6) */}
      {(activePlan.pendingFlowDrafts?.length ?? 0) > 0 && (
        <FlowDraftConfirmList planId={activePlan.id} drafts={activePlan.pendingFlowDrafts ?? []} />
      )}

      {/* Pending material drafts proposed by orchestrator (PLAN-A06 / PLAN-A07) */}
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

      {/* Transcript or timeline fallback */}
      <div className="assistant-transcript-box">
        {runDetail && runDetail.turns.length > 0 ? (
          <ConversationTranscript
            turns={runDetail.turns}
            transcripts={transcripts}
            liveFrames={liveFrames}
            inputTexts={inputTexts}
            engine={runDetail.config.engine}
            parseOrchestratorOutput
            orchestratorTurnOutcomes={plannerView.orchestratorTurnOutcomes}
            compact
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
          />
        ) : (
          <div className="col" style={{ gap: 6, padding: 8 }}>
            <div className="muted" style={{ fontSize: 12 }}>
              向助理（编排师）发送规划指令。当前设置会自动拼接为专项提示词并驱动分支/汇合提议。
            </div>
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
                          {entry.by}
                        </span>
                        {entry.text}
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
        )}
      </div>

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
      {sendError && <span className="pill red">{sendError}</span>}

      {/* Composer */}
      <PromptComposer
        variant="compact"
        className="assistant-composer"
        textareaRef={inputRef}
        value={text}
        onChange={setText}
        attachments={images}
        onChangeAttachments={setImages}
        onSubmit={() => handleSend()}
        rows={1}
        submitting={isPlannerBusy}
        testId="assistant-chat-input"
        submitTestId="assistant-chat-send-btn"
        submitLabel={
          plannerView.phase === 'correcting'
            ? '纠错中...'
            : plannerView.phase === 'planning' || sending
              ? '规划中...'
              : '发送'
        }
        placeholder={anchorCopy.placeholder}
        leftSlot={
          hasHistory ? (
            confirmReset ? (
              <span className="row assistant-reset-confirm" style={{ gap: 4 }}>
                <button
                  type="button"
                  className="ns-composer-img-btn danger"
                  data-testid="assistant-reset-confirm-btn"
                  disabled={resetting || sending}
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
                disabled={resetting || sending}
                title="清除当前锚点聊天记录并重启新会话"
                onClick={() => setConfirmReset(true)}
              >
                重新开聊
              </button>
            )
          ) : null
        }
      />

      {anchorCopy.bottomScopeHint && (
        <div
          className="muted"
          data-testid="assistant-anchor-scope-hint"
          style={{ fontSize: 11, lineHeight: 1.4, padding: '0 2px', flexShrink: 0 }}
        >
          {anchorCopy.bottomScopeHint}
        </div>
      )}
    </div>
  );
}
