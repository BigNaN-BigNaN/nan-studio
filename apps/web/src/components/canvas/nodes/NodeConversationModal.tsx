import type {
  Attachment,
  DecisionChainItem,
  ExtractMaterialRequest,
  LeaseId,
  LeaseSummary,
  NodeId,
  RunId,
  WorkId,
  WorkState,
  WorkspaceConfig,
} from '@nan-studio/protocol';
import { currentNodeTurn, expandDynamicPromptRefs } from '@nan-studio/protocol';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useStudio } from '../../../studio/StudioContext.js';
import { toolCategoryLabel, toolNameLabel } from '../../../studio/toolCategoryLabel.js';
import { instructionAssets } from '../../common/InstructionEditor.js';
import { ConversationPanel } from '../../conversation/ConversationPanel.js';
import { ConversationTranscript } from '../../conversation/ConversationTranscript.js';
import { InlineRenderer, MarkdownView } from '../../conversation/MarkdownView.js';
import { useConversationSession } from '../../conversation/useConversationSession.js';
import { IconCheck } from '../../Icons.js';
import type { CanvasNode } from '../display/canvasDisplayTypes.js';
import { FailureActions, hasFailure } from '../recovery/NodeRecovery.js';
import { deliveryInline, messageInput } from './ConversationFiles.js';
import { ConversationHeader, statusLabels as NODE_STATUS_LABELS, stepStatus } from './ConversationHeader.js';
import './nodeConversation.css';
import { CanvasPanel } from '../CanvasPanel.js';

import { DeliveryContext, ReviewBody } from '../review/DeliveryContext.js';
import { DiffPanelSection } from '../review/DiffPanelSection.js';
import { buildGateReviewModel, currentOutput, extractNodeRunId } from '../review/gateReviewModel.js';
export interface NodeConversationModalProps {
  readonly instructionAssets?: readonly import('@nan-studio/protocol').ResolvedAssetItem[];
  readonly references?: import('react').ReactNode;
  readonly source?: CanvasNode | null;
  readonly loading?: boolean;
  readonly loadError?: string;
  readonly onReload?: () => void;
  readonly open: boolean;
  readonly inCanvas?: boolean;
  readonly readOnlyDecisions?: boolean;
  readonly goal?: string;
  readonly title: string;
  readonly subtitle?: string;
  readonly work?: WorkState | null;
  readonly initialWorkNodeId?: string | null;
  readonly directRunId?: RunId | null;
  readonly lease?: LeaseSummary | null;
  readonly defaultMountWorkspace?: WorkspaceConfig | null;
  readonly parentBranch?: string | null;
  readonly decisionChain?: readonly DecisionChainItem[];
  readonly initialTab?: 'conversation' | 'diff';
  readonly initialShowRejectPanel?: boolean;
  readonly planNodeActions?: {
    readonly onAnchorToAssistant?: () => void;
  };
  readonly onDecisionMade?: () => void;
  readonly onLeaseMounted?: (leaseId: LeaseId) => void;
  readonly onTabContinueNext?: () => void;
  readonly onExtractMaterial?: (req: ExtractMaterialRequest) => Promise<boolean>;
  readonly onClose: () => void;
}

export function NodeConversationModal({
  instructionAssets: availablePrompts,
  source,
  references,
  loading,
  loadError,
  onReload,
  open,
  inCanvas = false,
  readOnlyDecisions = false,
  goal,
  title,
  subtitle,
  work = null,
  initialWorkNodeId = null,
  directRunId = null,
  lease = null,
  defaultMountWorkspace = null,
  parentBranch = null,
  decisionChain = [],
  initialTab = 'conversation',
  initialShowRejectPanel = false,
  planNodeActions,
  onDecisionMade,
  onLeaseMounted,
  onTabContinueNext,
  onExtractMaterial,
  onClose,
}: NodeConversationModalProps) {
  const { client, config, dispatchResult, refresh } = useStudio();
  const [activeTab, setActiveTab] = useState<'conversation' | 'diff' | 'details' | 'context'>(initialTab);
  const [selectedStepId, setSelectedStepId] = useState<string | null>(initialWorkNodeId);
  const [gateFeedback, setGateFeedback] = useState('');
  const [selectedQuickOptionId, setSelectedQuickOptionId] = useState('');
  const [showRejectPanel, setShowRejectPanel] = useState(initialShowRejectPanel);
  const [drawerExpanded, setDrawerExpanded] = useState(false);
  const [rejectTarget, setRejectTarget] = useState<string>('');
  const [gateViewMode, setGateViewMode] = useState<'summary' | 'transcript'>('summary');
  const [composerText, setComposerText] = useState('');
  const [composerImages, setComposerImages] = useState<readonly Attachment[]>([]);
  const [opError, setOpError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [sending, setSending] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [pinSignal, setPinSignal] = useState(0);
  const [extractingArtifactSha, setExtractingArtifactSha] = useState<string | null>(null);
  const [extractedArtifactShas, setExtractedArtifactShas] = useState<ReadonlySet<string>>(() => new Set());
  const preferred = work?.conversation?.preferredStep;
  const target = selectedStepId ?? preferred;
  const planNode = work
    ? ((target
        ? work.plan.nodes.find((n) => n.id === target)
        : (work.plan.nodes.find((n) => work.nodes[n.id]?.status === 'awaiting') ??
          work.plan.nodes.find((n) => n.kind === 'task'))) ?? null)
    : null;
  const hasDelivery =
    work?.status === 'completed' &&
    source?.status === 'completed' &&
    Boolean(source.deliverySummary?.trim() || source.artifactRefs?.length);
  const finalDelivery = hasDelivery && !selectedStepId;
  const nodeState = work && planNode ? work.nodes[planNode.id] : undefined;

  const isDecision = planNode?.kind === 'branch' && !!planNode.decision;
  const judgement =
    work && planNode?.kind === 'branch' ? (
      <DecisionRecord nodeId={planNode.id} work={work} origin={source} />
    ) : null;
  const gateReview = useMemo(
    () => (work && (planNode?.kind === 'gate' || isDecision) ? buildGateReviewModel(work, planNode) : null),
    [work, planNode, isDecision],
  );
  const isGateView = Boolean(
    !finalDelivery && work && (planNode?.kind === 'gate' || isDecision) && gateReview,
  );

  const linkedRunId = useMemo(() => {
    if (directRunId) return directRunId;
    if (gateReview) return gateReview.primarySourceNode?.runId ?? null;
    return extractNodeRunId(nodeState);
  }, [directRunId, gateReview, nodeState]);

  const sourceTurn = gateReview?.primarySourceNode?.turnId ?? currentNodeTurn(nodeState)?.turnId;
  const {
    runDetail,
    historical,
    transcripts,
    liveFrames,
    inputTexts,
    refreshRun,
    loadError: sessionError,
  } = useConversationSession({
    runId: linkedRunId,
    throughTurnId: directRunId ? null : sourceTurn,
    includeReplies: !isGateView,
    active: open,
  });
  const messageTexts = useMemo(
    () =>
      source
        ? Object.fromEntries(Object.entries(inputTexts).map(([sha, text]) => [sha, messageInput(text)]))
        : inputTexts,
    [inputTexts, source],
  );
  const composerRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    if (!open) return;
    setActiveTab(initialTab);
    setSelectedStepId(initialWorkNodeId);
    setShowRejectPanel(initialShowRejectPanel);
    setOpError(null);
  }, [open, initialTab, initialWorkNodeId, initialShowRejectPanel]);

  const canContinueChat = Boolean(
    onTabContinueNext &&
      directRunId &&
      runDetail?.status === 'idle' &&
      runDetail.turns.at(-1)?.status === 'completed',
  );
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (ev: KeyboardEvent) => {
      if (
        document.querySelector(
          'dialog[open],.node-conv-menu,.ns-img-lightbox,[data-testid=prompt-insert-modal],.ref-mask',
        )
      )
        return;
      if (ev.key === 'Escape') {
        if (activeTab !== 'conversation') {
          ev.preventDefault();
          ev.stopPropagation();
          setActiveTab('conversation');
          return;
        }
        ev.preventDefault();
        ev.stopPropagation();
        onClose();
        return;
      }
      if (
        ev.key === 'Tab' &&
        !ev.shiftKey &&
        !ev.ctrlKey &&
        !ev.metaKey &&
        !ev.altKey &&
        onTabContinueNext &&
        activeTab === 'conversation' &&
        canContinueChat &&
        !composerImages.length
      ) {
        const active = document.activeElement as HTMLElement | null;
        const isComposerEmpty =
          active === composerRef.current && composerRef.current?.value.trim().length === 0;
        const isNonEditable =
          !active ||
          (active.tagName !== 'INPUT' &&
            active.tagName !== 'TEXTAREA' &&
            active.tagName !== 'SELECT' &&
            !active.isContentEditable);
        if (isComposerEmpty || isNonEditable) {
          ev.preventDefault();
          ev.stopPropagation();
          onTabContinueNext();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown, { capture: true });
    return () => window.removeEventListener('keydown', onKeyDown, { capture: true });
  }, [open, onClose, onTabContinueNext, activeTab, canContinueChat, composerImages.length]);

  const nodeError = nodeState?.status === 'failed' ? nodeState.error : undefined;
  const nodeOutputSummary = currentOutput(nodeState)?.summary;

  const rejectTargets = gateReview?.rejectTargets ?? [];
  const defaultRejectTargetId = gateReview?.defaultRejectTargetId ?? '';
  const hasPrimarySummary = Boolean(gateReview?.primarySummary);

  useEffect(() => {
    // A new attempt can have the same choices and upstream conversation.
    void planNode?.id;
    void nodeState?.attempt;
    setRejectTarget(defaultRejectTargetId);
    setGateFeedback('');
    setSelectedQuickOptionId('');
    setGateViewMode(hasPrimarySummary ? 'summary' : 'transcript');
    setOpError(null);
    setShowRejectPanel(initialShowRejectPanel);
  }, [defaultRejectTargetId, hasPrimarySummary, initialShowRejectPanel, planNode?.id, nodeState?.attempt]);

  const sessionKey = JSON.stringify([linkedRunId, planNode?.id]);
  const [previousSession, setPreviousSession] = useState(sessionKey);
  if (previousSession !== sessionKey) {
    setPreviousSession(sessionKey);
    setComposerText('');
    setComposerImages([]);
    setStopping(false);
  }

  if (!open) return null;

  const runCmd = async (
    fn: () => Promise<{ readonly ok: boolean; readonly error?: { readonly message: string } }>,
  ) => {
    setBusy(true);
    setOpError(null);
    try {
      const res = await fn();
      if (!res.ok) {
        setOpError(res.error?.message ?? '操作失败');
        return;
      }
      await refresh();
      onDecisionMade?.();
    } finally {
      setBusy(false);
    }
  };

  const handleSendMessage = async () => {
    if (!linkedRunId || !runDetail) return;
    const prompt = expandDynamicPromptRefs(
      composerText.trim(),
      instructionAssets(availablePrompts ?? config?.assets ?? []),
    );
    if (!prompt.ok) {
      setOpError(prompt.error.message);
      return;
    }
    const cleanText = prompt.value;
    if (!cleanText && composerImages.length === 0) return;
    setSending(true);
    setOpError(null);
    try {
      const res = await dispatchResult({
        type: 'run.send',
        runId: linkedRunId,
        text: cleanText || '请查看附带图片',
        ...(composerImages.length > 0 ? { images: composerImages } : {}),
      });
      if (!res.ok) {
        setOpError(res.error.message);
        return;
      }
      setComposerText('');
      setComposerImages([]);
      setPinSignal((n) => n + 1);
      await refreshRun(linkedRunId);
    } finally {
      setSending(false);
    }
  };

  const handleStopTurn = async () => {
    if (!linkedRunId || !runDetail?.activeTurnId || stopping || runDetail.status === 'stopping') return;
    setStopping(true);
    setOpError(null);
    try {
      const res = await dispatchResult({
        type: 'run.abort',
        runId: linkedRunId,
        turnId: runDetail.activeTurnId,
        reason: '用户手动停止当前轮次',
      });
      if (!res.ok) {
        setOpError(`停止失败（${res.error.code}）：${res.error.message}`);
      }
      await refreshRun(linkedRunId);
    } finally {
      setStopping(false);
    }
  };

  const handlePermissionDecision = async (decision: 'allow' | 'deny', remember?: 'turn' | 'run') => {
    if (!runDetail?.pendingPermission || isStopping || busy) return;
    await runCmd(() =>
      dispatchResult({
        type: 'permission.decide',
        runId: runDetail.id,
        requestId: runDetail.pendingPermission!.requestId,
        decision,
        ...(remember ? { remember } : {}),
      }),
    );
    await refreshRun(runDetail.id);
  };

  const isStopping = stopping || runDetail?.status === 'stopping';
  const runBusy =
    !isStopping && (runDetail?.status === 'running' || runDetail?.status === 'awaiting_permission');
  const engineAliases = runDetail ? config?.settings.engines[runDetail.config.engine]?.aliases : undefined;

  const handleApproveGate = async (decision?: boolean) => {
    if (!work || !planNode || nodeState?.status !== 'awaiting' || busy) return;
    await runCmd(() =>
      dispatchResult({
        type: 'node.approve',
        workId: work.id as WorkId,
        nodeId: planNode.id as NodeId,
        attempt: nodeState.attempt,
        ...(decision !== undefined ? { decision } : {}),
        comment:
          gateFeedback.trim() ||
          (decision !== undefined ? '人工选择' + (decision ? '是' : '否') : '在门禁审批抽屉中批准'),
      }),
    );
  };

  const handleRejectGate = async () => {
    if (!rejectTargets.some((t) => t.id === rejectTarget)) return;
    if (!work || !planNode || nodeState?.status !== 'awaiting' || busy) return;
    await runCmd(() =>
      dispatchResult({
        type: 'node.reject',
        workId: work.id as WorkId,
        nodeId: planNode.id as NodeId,
        attempt: nodeState.attempt,
        reason: gateFeedback.trim() || '请按要求调整后再提交',
        ...(rejectTarget ? { targetNodeId: rejectTarget as NodeId } : {}),
      }),
    );
  };

  const handleSelectQuickOption = (optionId: string, optionValue: string) => {
    if (selectedQuickOptionId === optionId) {
      setSelectedQuickOptionId('');
      setGateFeedback('');
      return;
    }
    setSelectedQuickOptionId(optionId);
    setGateFeedback(optionValue);
  };

  const cancel = () => {
    if (!work || busy || !window.confirm('中止整个流程？所有执行中的步骤都将停止，未执行的步骤将取消。'))
      return;
    void runCmd(() => dispatchResult({ type: 'work.cancel', workId: work.id, reason: '用户中止流程' }));
  };
  const retryable = planNode && work?.conversation?.retry.includes(planNode.id);
  const failed =
    source &&
    hasFailure(source) &&
    (!planNode || nodeError || !work?.plan.nodes.some((n) => work.nodes[n.id]?.status === 'failed'));
  const focusTurn = nodeError
    ? currentNodeTurn(nodeState)?.turnId
    : source?.status === 'failed' && directRunId
      ? runDetail?.turns
          .slice()
          .reverse()
          .find((t) => t.status === 'failed')?.turnId
      : undefined;
  const failedTurn = runDetail?.turns.find((t) => t.turnId === focusTurn && t.status === 'failed');
  const actions = (
    <>
      <button type="button" onClick={() => setActiveTab('details')}>
        任务详情
      </button>
      {linkedRunId && (
        <button type="button" onClick={() => setActiveTab('context')}>
          输入上下文
        </button>
      )}
      {planNodeActions?.onAnchorToAssistant && (
        <button type="button" onClick={planNodeActions.onAnchorToAssistant}>
          与助理讨论
        </button>
      )}
      {work && (
        <button type="button" onClick={() => setActiveTab('diff')}>
          变更与门禁
        </button>
      )}
      {work &&
        planNode &&
        nodeState &&
        work.conversation?.cascade.includes(planNode.id) &&
        source?.mergeStatus !== 'conflict' && (
          <button
            type="button"
            data-testid="work-node-rerun-btn"
            disabled={busy}
            onClick={() =>
              void runCmd(() =>
                dispatchResult({
                  type: 'node.rerun',
                  workId: work.id,
                  nodeId: planNode.id,
                  attempt: nodeState.attempt,
                  mode: 'cascade',
                }),
              )
            }
          >
            从此步级联重跑
          </button>
        )}
      {work?.conversation?.cancel && (
        <button type="button" className="danger" disabled={busy || isStopping} onClick={cancel}>
          中止流程
        </button>
      )}
    </>
  );
  function displayStatus() {
    if (loadError || (source && hasFailure(source) && !planNode)) return 'failed';
    if (loading) return 'loading';
    if (finalDelivery) return 'completed';
    if (!isGateView) {
      if (isStopping) return 'stopping';
      if (runDetail?.pendingPermission) return 'awaiting_permission';
      if (nodeState?.status === 'running' && runDetail?.turns.at(-1)?.status === 'aborted' && !runBusy)
        return 'aborted';
    }
    if (work && planNode) return stepStatus(work, planNode.id);
    if (runDetail?.status === 'closed') return 'closed';
    if (runBusy) return 'running';
    return runDetail?.turns.at(-1)?.status ?? source?.status ?? 'pending';
  }
  const heading = (
    <ConversationHeader
      work={work}
      title={title}
      delivery={hasDelivery ? finalDelivery : null}
      step={finalDelivery && planNode ? { ...planNode, name: '最终交付' } : planNode}
      status={displayStatus()}
      disabled={busy || sending || isStopping}
      actions={actions}
      onStep={(id) => {
        setSelectedStepId(id);
        setActiveTab('conversation');
      }}
    />
  );
  const loadNotice =
    loadError || sessionError ? (
      <div className="notice-banner error" role="alert">
        {loadError || sessionError}
        <button type="button" onClick={() => (loadError ? onReload?.() : void refreshRun())}>
          重新加载
        </button>
      </div>
    ) : loading || (linkedRunId && !runDetail) ? (
      <div className="node-load-state" role="status">
        正在加载对话…
      </div>
    ) : null;
  const missingDelivery =
    nodeError &&
    /缺少必需交付|交付原件|交付目录|多份文件|待补齐输入|请补齐后重试|补交/.test(nodeError.message);
  const recovery =
    missingDelivery && work && planNode && nodeState && retryable ? (
      <div className="notice-banner error" role="alert">
        <strong>待补交 · {planNode.name}</strong> {nodeError.message}
        <p>重新执行该步骤，在新的交付目录补齐本轮全部文件，校验通过后继续。</p>
        <button
          type="button"
          disabled={busy}
          onClick={() =>
            void runCmd(() =>
              dispatchResult({
                type: 'node.retry',
                workId: work.id,
                nodeId: planNode.id,
                attempt: nodeState.attempt,
              }),
            )
          }
        >
          补交并重新校验
        </button>
      </div>
    ) : failed && source ? (
      <FailureActions
        node={source}
        summary={nodeError?.message}
        detail
        actionsOnly={Boolean(failedTurn?.error)}
      />
    ) : work && planNode && nodeState && retryable ? (
      <div className="row">
        <button
          type="button"
          data-testid="work-node-retry-btn"
          disabled={busy}
          onClick={() =>
            void runCmd(() =>
              dispatchResult({
                type: 'node.retry',
                workId: work.id,
                nodeId: planNode.id,
                attempt: nodeState.attempt,
              }),
            )
          }
        >
          重试此步
        </button>
      </div>
    ) : null;
  const content = (
    <div
      className="card col node-conv-modal is-drawer"
      data-expanded={drawerExpanded ? 'true' : undefined}
      role="dialog"
      aria-modal={inCanvas ? undefined : true}
      aria-label={title}
    >
      {!inCanvas && (
        <header className="node-conv-modal-head">
          {heading}
          <button
            type="button"
            data-testid="node-conv-expand-btn"
            onClick={() => setDrawerExpanded((v) => !v)}
          >
            {drawerExpanded ? '还原' : '展开'}
          </button>
          <button type="button" data-testid="node-conv-close-btn" onClick={onClose}>
            关闭
          </button>
        </header>
      )}
      {references}
      {activeTab !== 'conversation' && (
        <div className="node-return">
          <button type="button" onClick={() => setActiveTab('conversation')}>
            ‹ 返回对话
          </button>
        </div>
      )}
      {activeTab === 'conversation' &&
        hasDelivery &&
        selectedStepId &&
        work.plan.nodes.filter((n) => n.kind === 'task' || n.kind === 'gate').length === 1 && (
          <div className="node-return">
            <button type="button" onClick={() => setSelectedStepId(null)}>
              ‹ 返回最终交付
            </button>
          </div>
        )}
      {activeTab === 'context' && (loadNotice ?? <DeliveryContext run={runDetail} texts={inputTexts} />)}
      {activeTab === 'details' && (
        <div className="node-conv-modal-scroll">
          <strong>{title}</strong>
          <p style={{ whiteSpace: 'pre-wrap' }}>{goal || work?.goal || '暂无任务目标'}</p>
          {planNode && <p>当前步骤 · {planNode.name}</p>}
          {subtitle && <p>{subtitle}</p>}
        </div>
      )}
      <div
        className="node-conv-surface"
        aria-hidden={activeTab !== 'conversation'}
        inert={activeTab !== 'conversation'}
      >
        <InlineRenderer.Provider
          value={
            source
              ? (text, key, turn) => {
                  const round =
                    source.kind === 'work' && turn !== undefined
                      ? sourceTurn && runDetail?.turns[turn - 1]?.turnId === sourceTurn
                        ? 1
                        : 0
                      : turn;
                  return deliveryInline(source, text, key, round);
                }
              : null
          }
        >
          {loading || loadError ? (
            <div className="node-conv-modal-scroll">
              {loadNotice}
              {loadError && failed && recovery}
            </div>
          ) : work && selectedStepId && !planNode ? (
            <div className="node-load-state">该步骤已不存在</div>
          ) : finalDelivery && source ? (
            <div className="node-conv-modal-scroll" data-testid="final-delivery">
              <MarkdownView
                text={
                  source.deliverySummary?.trim() && !nodeOutputSummary?.startsWith(source.deliverySummary)
                    ? source.deliverySummary
                    : (nodeOutputSummary ?? source.deliverySummary ?? '')
                }
              />
              {linkedRunId && (
                <button type="button" onClick={() => setSelectedStepId(planNode?.id ?? null)}>
                  执行细节
                </button>
              )}
              {source.artifactRefs?.map((f) =>
                f.path && !source.deliverySummary?.includes(f.path) ? (
                  <div key={f.path}>{deliveryInline(source, `[文件](${f.path})`, f.path)}</div>
                ) : null,
              )}
            </div>
          ) : judgement && !isDecision ? (
            <div className="node-conv-modal-scroll">
              {judgement}
              {failed && recovery}
            </div>
          ) : isGateView && work && planNode && gateReview ? (
            <div
              key={planNode.id}
              className="node-conv-modal-body gate-review-body"
              data-testid="gate-review-view"
            >
              {opError && <div className="notice-banner error">{opError}</div>}

              {judgement}
              {/* Slim content toolbar */}
              <div className="gate-review-toolbar">
                <div className="row" style={{ gap: 8, minWidth: 0, flexWrap: 'wrap' }}>
                  <strong style={{ fontSize: 12.5 }}>
                    {gateReview.primarySourceNode
                      ? `待审产出 · ${gateReview.primarySourceNode.nodeName}`
                      : `审批内容 · ${planNode.name}`}
                  </strong>
                  {gateReview.primarySourceNode && gateReview.primarySourceNode.attempt > 0 && (
                    <span className="pill mono">第 {gateReview.primarySourceNode.attempt} 轮</span>
                  )}
                </div>
                <div className="row" style={{ gap: 6, flexShrink: 0 }}>
                  {gateReview.primarySummary && linkedRunId && (
                    <div>
                      <button
                        type="button"
                        data-testid={
                          gateViewMode === 'summary' ? 'gate-view-mode-transcript' : 'gate-view-mode-summary'
                        }
                        onClick={() => setGateViewMode((v) => (v === 'summary' ? 'transcript' : 'summary'))}
                      >
                        {gateViewMode === 'summary' ? '执行细节' : '返回正文'}
                      </button>
                    </div>
                  )}
                </div>
              </div>

              {/* Scrollable un-boxed deliverable surface */}
              <div className="gate-review-scroll">
                <div className="gate-review-markdown" data-testid="gate-review-content">
                  {gateViewMode === 'summary' && gateReview.primarySummary ? (
                    <ReviewBody
                      summary={gateReview.primarySummary}
                      transcript={transcripts[gateReview.primarySourceNode?.turnId ?? '']}
                    />
                  ) : sessionError ? (
                    loadNotice
                  ) : linkedRunId && runDetail?.turns.length ? (
                    <ConversationTranscript
                      sessionKey={linkedRunId ?? 'gate-review'}
                      compact
                      turns={runDetail.turns}
                      transcripts={transcripts}
                      liveFrames={liveFrames}
                      inputTexts={messageTexts}
                      engine={runDetail.config.engine}
                      {...(engineAliases ? { aliases: engineAliases } : {})}
                      {...(onExtractMaterial
                        ? {
                            onExtractTurnMaterial: (turn) =>
                              onExtractMaterial({
                                kind: 'turn',
                                runId: linkedRunId,
                                turnId: turn.turnId,
                              }),
                          }
                        : {})}
                      emptyHint="上游步骤暂无对话消息记录。"
                    />
                  ) : (
                    (loadNotice ?? (
                      <div className="gate-review-empty">
                        <strong>暂无产出</strong>
                        {work.goal && (
                          <p className="muted" style={{ marginTop: 6 }}>
                            任务目标：{work.goal}
                          </p>
                        )}
                        {lease && (
                          <button
                            type="button"
                            style={{ marginTop: 10 }}
                            onClick={() => setActiveTab('diff')}
                          >
                            前往「变更与门禁」查看代码变更
                          </button>
                        )}
                      </div>
                    ))
                  )}
                </div>

                {/* Additional upstream deliverables when fan-in has multiple upstream tasks */}
                {gateReview.upstreamDeliverables
                  .filter(
                    (d) => d.nodeId !== gateReview.primarySourceNode?.nodeId && Boolean(d.summary?.trim()),
                  )
                  .map((d) => (
                    <div key={d.nodeId} className="gate-review-doc-card">
                      <div className="gate-review-doc-head">
                        <strong style={{ fontSize: 12.5 }}>上游产出 · {d.nodeName}</strong>
                        <span className="pill mono">{NODE_STATUS_LABELS[d.status] ?? d.status}</span>
                      </div>
                      <div className="gate-review-doc-content">
                        <MarkdownView text={d.summary!} />
                      </div>
                    </div>
                  ))}

                {/* Blackboard / Artifacts metadata */}
                {(gateReview.blackboardWrites.length > 0 ||
                  (gateReview.primarySourceNode?.artifacts.length ?? 0) > 0) && (
                  <div className="gate-meta-card">
                    <div className="gate-meta-head">交付产物与黑板记录</div>
                    <div className="gate-meta-list">
                      {gateReview.primarySourceNode?.artifacts.map((art, index) => (
                        <div key={art.sha256} className="gate-meta-item mono">
                          <span>产物 {index + 1}</span>
                          <div className="row" style={{ gap: 8 }}>
                            <span className="muted">
                              {art.mime} · {Math.max(1, Math.round(art.size / 1024))} KB
                            </span>
                            {onExtractMaterial && (
                              <button
                                type="button"
                                className="ns-conv-compact-action-btn"
                                data-testid={`extract-artifact-material-${art.sha256.slice(0, 8)}`}
                                disabled={
                                  extractingArtifactSha === art.sha256 ||
                                  extractedArtifactShas.has(art.sha256)
                                }
                                onClick={async () => {
                                  setExtractingArtifactSha(art.sha256);
                                  try {
                                    const ok = await onExtractMaterial({
                                      kind: 'artifact',
                                      sha256: art.sha256,
                                      ...(work?.id ? { workId: work.id } : {}),
                                      ...(lease?.id ? { leaseId: lease.id } : {}),
                                      ...(gateReview.primarySourceNode?.nodeName
                                        ? { title: `${gateReview.primarySourceNode.nodeName} 产物` }
                                        : {}),
                                    });
                                    if (ok) {
                                      setExtractedArtifactShas((prev) => new Set([...prev, art.sha256]));
                                    }
                                  } finally {
                                    setExtractingArtifactSha(null);
                                  }
                                }}
                              >
                                {extractedArtifactShas.has(art.sha256)
                                  ? '已摘取'
                                  : extractingArtifactSha === art.sha256
                                    ? '摘取中…'
                                    : '摘取'}
                              </button>
                            )}
                          </div>
                        </div>
                      ))}
                      {gateReview.blackboardWrites.map((w) => {
                        const displayVal =
                          typeof w.value === 'string'
                            ? w.value
                            : w.value && typeof w.value === 'object' && 'path' in w.value
                              ? String((w.value as { path: string }).path)
                              : JSON.stringify(w.value);
                        return (
                          <div key={`${w.seq}-${w.name}`} className="gate-meta-item mono">
                            <span className="gate-meta-key">{w.name}</span>
                            <span className="muted gate-meta-val">{displayVal}</span>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* Prior gate decision history */}
                {!isDecision && gateReview.priorDecisions.length > 0 && (
                  <div className="gate-meta-card">
                    <div className="gate-meta-head">历次审批记录 ({gateReview.priorDecisions.length})</div>
                    <div className="gate-meta-list">
                      {gateReview.priorDecisions.map((rec) => {
                        const isRejected = rec.result === 'rejected' || Boolean(rec.rejection);
                        const detail = rec.rejection?.reason ?? rec.comment;
                        return (
                          <div key={`${rec.attempt}-${rec.endedAtMs}`} className="gate-meta-item">
                            <span className="mono">
                              第 {rec.attempt} 轮{detail ? ` · ${detail}` : ''}
                            </span>
                            <span className={`pill ${isRejected ? 'red' : 'green'}`}>
                              {isDecision
                                ? rec.exit === 'true'
                                  ? '是'
                                  : rec.exit === 'false'
                                    ? '否'
                                    : '达到上限'
                                : isRejected
                                  ? '已打回'
                                  : '已通过'}
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>

              {/* Sticky Gate Decision Footer (nan-dsh-plugin pattern) */}
              {!readOnlyDecisions && nodeState?.status === 'awaiting' ? (
                <div className="gate-decision-footer" data-testid="work-node-gate-panel">
                  {gateReview.quickOptions.length > 0 && (
                    <div className="gate-quick-options" data-testid="gate-quick-options">
                      {gateReview.quickOptions.map((opt) => {
                        const selected = selectedQuickOptionId === opt.id;
                        return (
                          <button
                            key={opt.id}
                            type="button"
                            className="gate-option-chip"
                            data-selected={selected ? 'true' : undefined}
                            data-recommended={opt.recommended ? 'true' : undefined}
                            disabled={busy}
                            aria-pressed={selected}
                            title={opt.value}
                            onClick={() => handleSelectQuickOption(opt.id, opt.value)}
                          >
                            {opt.label}
                          </button>
                        );
                      })}
                    </div>
                  )}

                  <input
                    className="gate-feedback-input"
                    data-testid="gate-feedback-input"
                    value={gateFeedback}
                    onChange={(e) => {
                      const nextVal = e.target.value;
                      setGateFeedback(nextVal);
                      if (selectedQuickOptionId) {
                        const matched = gateReview.quickOptions.find((o) => o.id === selectedQuickOptionId);
                        if (!matched || matched.value !== nextVal) {
                          setSelectedQuickOptionId('');
                        }
                      }
                    }}
                    disabled={busy}
                    placeholder={isDecision ? '填写判断依据（可选）' : '填写审批反馈（可选）'}
                  />

                  {isDecision && (
                    <p>
                      {planNode.name} · {nodeState.context.summary ?? '请选择下一步'}
                    </p>
                  )}
                  <div className="gate-decision-actions">
                    {isDecision ? (
                      <button type="button" disabled={busy} onClick={() => void handleApproveGate(false)}>
                        否
                      </button>
                    ) : (
                      <div className="row" style={{ gap: 8 }}>
                        <button
                          type="button"
                          className={`gate-reject-toggle-btn ${showRejectPanel ? 'active' : ''}`}
                          data-testid="gate-reject-toggle-btn"
                          disabled={busy || !rejectTargets.length}
                          title={!rejectTargets.length ? '未配置可打回的步骤' : undefined}
                          aria-expanded={showRejectPanel}
                          onClick={() => setShowRejectPanel((v) => !v)}
                        >
                          {showRejectPanel ? '收起打回 ▴' : '打回重做 ▾'}
                        </button>
                      </div>
                    )}
                    <button
                      type="button"
                      className="btn-amber-solid gate-approve-primary"
                      data-testid="node-conv-gate-approve-btn"
                      disabled={busy}
                      onClick={() => void handleApproveGate(isDecision ? true : undefined)}
                    >
                      <IconCheck />
                      <span>{busy ? '提交中…' : isDecision ? '是' : '批准通过'}</span>
                    </button>
                  </div>

                  {showRejectPanel && rejectTargets.length > 0 && (
                    <div className="gate-reject-inline" data-testid="gate-reject-inline">
                      {rejectTargets.length > 0 && (
                        <label className="gate-reject-target-row">
                          <span className="muted" style={{ fontSize: 12, flexShrink: 0 }}>
                            打回目标
                          </span>
                          <select
                            disabled={busy}
                            data-testid="work-node-reject-target-select"
                            value={rejectTarget}
                            onChange={(e) => setRejectTarget(e.target.value)}
                          >
                            {rejectTargets.map((t) => (
                              <option key={t.id} value={t.id}>
                                {t.name}
                              </option>
                            ))}
                          </select>
                        </label>
                      )}
                      <button
                        type="button"
                        className="danger"
                        data-testid="node-conv-gate-reject-btn"
                        disabled={busy || !rejectTarget}
                        onClick={() => void handleRejectGate()}
                      >
                        {busy
                          ? '提交中…'
                          : '确认打回「' +
                            (rejectTargets.find((t) => t.id === rejectTarget)?.name ?? '') +
                            '」'}
                      </button>
                    </div>
                  )}
                </div>
              ) : (
                <div className="gate-decision-footer gate-decision-settled">
                  <span className="muted" style={{ fontSize: 12 }}>
                    门禁状态：{NODE_STATUS_LABELS[nodeState?.status ?? 'pending'] ?? nodeState?.status}
                  </span>
                  {work.status === 'draft' && (
                    <button
                      type="button"
                      className="btn-amber-solid"
                      data-testid="work-start-btn"
                      disabled={busy}
                      onClick={() =>
                        void runCmd(() => dispatchResult({ type: 'work.start', workId: work.id as WorkId }))
                      }
                    >
                      启动流程
                    </button>
                  )}
                </div>
              )}
            </div>
          ) : (
            <div className="node-conv-modal-body">
              {opError && <div className="notice-banner error">{opError}</div>}

              {sessionError && runDetail && loadNotice}
              {nodeError && !failedTurn?.error && !failed && !loadNotice && (
                <div className="notice-banner error">{nodeError.message}</div>
              )}
              {(!loadNotice || sessionError) && !runDetail?.turns.length && recovery}

              <ConversationPanel
                focusFooter={failedTurn && recovery}
                transcriptFooter={
                  <>
                    {!failedTurn && recovery}
                    {runDetail?.pendingPermission && (
                      <div className="notice-banner ask" data-testid="node-conv-permission-card">
                        <div className="col" style={{ gap: 6, width: '100%' }}>
                          <div className="row" style={{ justifyContent: 'space-between' }}>
                            <strong>需要权限确认：{toolNameLabel(runDetail.pendingPermission.tool)}</strong>
                            <span className="pill ask">
                              {toolCategoryLabel[runDetail.pendingPermission.category]}
                            </span>
                          </div>
                          <div>{runDetail.pendingPermission.summary}</div>
                          <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                            <button
                              type="button"
                              className="btn-amber-solid"
                              disabled={busy || isStopping}
                              onClick={() => void handlePermissionDecision('allow', 'turn')}
                            >
                              <IconCheck /> 允许本次
                            </button>
                            <button
                              type="button"
                              disabled={busy || isStopping}
                              onClick={() => void handlePermissionDecision('allow', 'run')}
                            >
                              本会话均允许
                            </button>
                            <button
                              type="button"
                              className="danger"
                              disabled={busy || isStopping}
                              onClick={() => void handlePermissionDecision('deny')}
                            >
                              拒绝执行
                            </button>
                          </div>
                        </div>
                      </div>
                    )}
                  </>
                }
                focusTurnId={focusTurn ?? undefined}
                sessionKey={sessionKey}
                turns={runDetail?.turns ?? []}
                transcripts={transcripts}
                liveFrames={liveFrames}
                inputTexts={messageTexts}
                {...(runDetail?.config.engine ? { engine: runDetail.config.engine } : {})}
                {...(engineAliases ? { aliases: engineAliases } : {})}
                pinSignal={pinSignal}
                getBlobUrl={(sha) => client.getBlobUrl(sha)}
                {...(client.fetchBlob ? { fetchBlob: (sha) => client.fetchBlob!(sha) } : {})}
                {...(onExtractMaterial
                  ? {
                      onExtractTurnMaterial: (turn) =>
                        onExtractMaterial({
                          kind: 'turn',
                          runId: linkedRunId!,
                          turnId: turn.turnId,
                        }),
                    }
                  : {})}
                emptyFallback={
                  loadNotice ??
                  (nodeOutputSummary || (!work && source?.deliverySummary && !failed) ? (
                    <MarkdownView text={nodeOutputSummary || source?.deliverySummary || ''} />
                  ) : failed || nodeError ? null : (
                    <div className="node-load-state">
                      <strong>
                        {nodeState?.status === 'pending' || source?.status === 'pending'
                          ? '尚未执行'
                          : '暂无对话记录'}
                      </strong>
                      <p>{goal || work?.goal}</p>
                    </div>
                  ))
                }
                {...(linkedRunId && runDetail && !historical && runDetail.status !== 'closed'
                  ? {
                      composer: {
                        className: 'node-conv-composer-foot',
                        instructions: availablePrompts ?? true,
                        textareaRef: composerRef,
                        value: composerText,
                        onChange: setComposerText,
                        attachments: composerImages,
                        onChangeAttachments: setComposerImages,
                        onSubmit: handleSendMessage,
                        onStop: handleStopTurn,
                        isRunning: runBusy,
                        isStopping,
                        rows: 2,
                        disabled: isStopping,
                        submitting: sending,
                        allowImages: runDetail.config.capabilities.images !== 'none',
                        testId: 'node-conv-composer-input',
                        submitTestId: 'node-conv-composer-send-btn',
                        stopTestId: 'node-conv-composer-stop-btn',
                        submitLabel: sending ? '发送中…' : '发送',
                        placeholder: runBusy ? '正在执行，可编辑下一条消息…' : '输入消息，Ctrl + Enter 发送',
                        leftSlot: (
                          <span className="row">
                            {!readOnlyDecisions && work && planNode && nodeState?.status === 'coworking' && (
                              <button
                                type="button"
                                className="btn-amber-outline"
                                data-testid="node-cowork-signoff"
                                disabled={
                                  busy ||
                                  sending ||
                                  runBusy ||
                                  isStopping ||
                                  !!composerText.trim() ||
                                  !!composerImages.length
                                }
                                title="确认当前讨论稿并推进后续步骤。有补充意见请先发送。"
                                onClick={() =>
                                  void runCmd(() =>
                                    dispatchResult({
                                      type: 'node.cowork_signoff',
                                      workId: work.id,
                                      nodeId: planNode.id,
                                      attempt: nodeState.attempt,
                                      seenSeq: work.lastSeq,
                                    }),
                                  )
                                }
                              >
                                定稿并推进
                              </button>
                            )}
                            {onTabContinueNext && canContinueChat && (
                              <button
                                type="button"
                                className="btn-amber-outline"
                                data-testid="node-conv-tab-next-btn"
                                style={{ fontSize: 11, padding: '2px 8px' }}
                                onClick={onTabContinueNext}
                                title="关闭对话并在右侧呼出下一节点选单 (Tab)"
                              >
                                Tab 下一步
                              </button>
                            )}
                          </span>
                        ),
                      },
                    }
                  : {})}
              />
            </div>
          )}
        </InlineRenderer.Provider>
      </div>
      {activeTab === 'diff' && (
        <div className="node-conv-modal-scroll">
          <DiffPanelSection
            readOnlyDecisions
            work={work}
            lease={lease}
            defaultMountWorkspace={defaultMountWorkspace}
            parentBranch={parentBranch}
            decisionChain={decisionChain}
            onDecisionMade={() => onDecisionMade?.()}
            onLeaseMounted={(lid) => onLeaseMounted?.(lid)}
            {...(onExtractMaterial ? { onExtractDiffMaterial: onExtractMaterial } : {})}
          />
        </div>
      )}
    </div>
  );
  return inCanvas ? (
    <CanvasPanel
      testId="node-conversation-modal"
      className="node-inspector"
      label={heading}
      onClose={onClose}
    >
      {content}
    </CanvasPanel>
  ) : (
    <div className="modal-backdrop is-drawer" data-testid="node-conversation-modal">
      <button type="button" className="modal-scrim-btn" aria-label="关闭节点对话抽屉" onClick={onClose} />
      {content}
    </div>
  );
}

function DecisionRecord({
  work,
  nodeId,
  origin,
}: {
  work: WorkState;
  nodeId: NodeId;
  origin: CanvasNode | null | undefined;
}) {
  const node = work.plan.nodes.find((n) => n.id === nodeId);
  const state = work.nodes[nodeId];
  const source =
    origin?.kind === 'work'
      ? (origin.inlineFlow ?? origin.templateSnapshot)?.nodes.find((n) => n.id === nodeId)
      : undefined;
  const back = work.plan.edges.filter((e) => e.from === nodeId && e.back);
  const loops = back.reduce((total, e) => total + (work.loopCounters[e.id] ?? 0), 0);
  const max = back.reduce((total, e) => total + (e.back?.maxLoops ?? 0), 0);
  const history =
    state?.history
      .filter((item) => item.exit)
      .slice()
      .reverse() ?? [];
  const label =
    node?.decision?.kind === 'human'
      ? '人工判断'
      : node?.decision?.kind === 'agent'
        ? '智能体判断'
        : '规则判断';
  return (
    <section data-testid="decision-record" className="decision-record col">
      <div className="row">
        <strong>{label}</strong>
        {back.length > 0 && (
          <span className="pill">
            打回 {loops}
            {max ? '/' + max : ''}
          </span>
        )}
      </div>
      {source?.condition && <code>{source.condition}</code>}
      {!history.length && (
        <span className="muted">{state?.status === 'awaiting' ? '等待选择' : '暂无判断结果'}</span>
      )}
      {history.map((item, i) => (
        <div key={item.attempt} className="decision-round">
          <span>第 {history.length - i} 次</span>
          <strong>
            {item.exit === 'true'
              ? '是'
              : item.exit === 'false'
                ? '否'
                : item.exit === 'limit'
                  ? '已达上限'
                  : item.exit}
          </strong>
          {item.comment && <p>{item.comment}</p>}
        </div>
      ))}
    </section>
  );
}
