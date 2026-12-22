import type {
  Attachment,
  DecisionChainItem,
  ExtractMaterialRequest,
  LeaseId,
  LeaseSummary,
  NodeId,
  RunId,
  RunState,
  StreamFrame,
  Transcript,
  WorkId,
  WorkState,
  WorkspaceConfig,
} from '@nan-studio/protocol';
import { makeStreamId } from '@nan-studio/protocol';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useStudio } from '../../studio/StudioContext.js';
import { PromptComposer } from '../common/PromptComposer.js';
import { ConversationTranscript } from '../conversation/ConversationTranscript.js';
import { MarkdownView } from '../conversation/MarkdownView.js';
import { IconCheck } from '../Icons.js';
import { CanvasPanel } from './CanvasPanel.js';
import { DeliveryContext, ReviewBody } from './DeliveryContext.js';
import { DiffPanelSection } from './DiffPanelSection.js';
import { buildGateReviewModel, extractNodeRunId } from './gateReviewModel.js';

export interface NodeConversationModalProps {
  readonly open: boolean;
  readonly inCanvas?: boolean;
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
    readonly onForkAlternative?: () => void;
  };
  readonly onDecisionMade?: () => void;
  readonly onLeaseMounted?: (leaseId: LeaseId) => void;
  readonly onTabContinueNext?: () => void;
  readonly onExtractMaterial?: (req: ExtractMaterialRequest) => Promise<boolean>;
  readonly onClose: () => void;
}

const NODE_STATUS_LABELS: Readonly<Record<string, string>> = {
  pending: '待执行',
  queued: '排队中',
  running: '执行中',
  awaiting: '待拍板',
  completed: '已完成',
  failed: '失败',
  cancelled: '已取消',
};

export function NodeConversationModal({
  open,
  inCanvas = false,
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
  const [loadedRun, setRunDetail] = useState<RunState | null>(null);
  const [transcripts, setTranscripts] = useState<Record<string, Transcript>>({});
  const [inputTexts, setInputTexts] = useState<Record<string, string>>({});
  const [liveFrames, setLiveFrames] = useState<Record<string, readonly StreamFrame[]>>({});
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
  const [extractingArtifactSha, setExtractingArtifactSha] = useState<string | null>(null);
  const [extractedArtifactShas, setExtractedArtifactShas] = useState<ReadonlySet<string>>(() => new Set());
  const planNode = useMemo(() => {
    if (!work) return null;
    return (
      work.plan.nodes.find((n) => n.id === selectedStepId) ??
      work.plan.nodes.find((n) => work.nodes[n.id]?.status === 'awaiting') ??
      work.plan.nodes.find((n) => work.nodes[n.id]?.status === 'running') ??
      work.plan.nodes.find((n) => n.kind === 'task') ??
      null
    );
  }, [work, selectedStepId]);

  const nodeState = work && planNode ? work.nodes[planNode.id] : undefined;

  const gateReview = useMemo(
    () => (work && planNode?.kind === 'gate' ? buildGateReviewModel(work, planNode) : null),
    [work, planNode],
  );
  const isGateView = Boolean(work && planNode?.kind === 'gate' && gateReview);

  const linkedRunId = useMemo(() => {
    if (directRunId) return directRunId;
    if (gateReview) return gateReview.primarySourceNode?.runId ?? null;
    return extractNodeRunId(nodeState);
  }, [directRunId, gateReview, nodeState]);

  const runDetail = loadedRun?.id === linkedRunId ? loadedRun : null;
  const composerRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    if (!open) return;
    setActiveTab(initialTab);
    setSelectedStepId(initialWorkNodeId);
    setShowRejectPanel(initialShowRejectPanel);
    setOpError(null);
  }, [open, initialTab, initialWorkNodeId, initialShowRejectPanel]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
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
        directRunId &&
        runDetail &&
        runDetail.status !== 'running' &&
        runDetail.status !== 'awaiting_permission'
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
  }, [open, onClose, onTabContinueNext, directRunId, runDetail]);

  const inspectableSteps = useMemo(
    () => (work ? work.plan.nodes.filter((n) => n.kind === 'task' || n.kind === 'gate') : []),
    [work],
  );

  const nodeError = nodeState?.status === 'failed' ? nodeState.error : undefined;
  const nodeOutputSummary = nodeState?.status === 'completed' ? nodeState.output?.summary : undefined;

  const rejectTargets = gateReview?.rejectTargets ?? [];
  const defaultRejectTargetId = gateReview?.defaultRejectTargetId ?? '';
  const hasPrimarySummary = Boolean(gateReview?.primarySummary);

  useEffect(() => {
    setRejectTarget(defaultRejectTargetId);
    setGateFeedback('');
    setSelectedQuickOptionId('');
    setGateViewMode(hasPrimarySummary ? 'summary' : 'transcript');
    setOpError(null);
  }, [defaultRejectTargetId, hasPrimarySummary]);

  const requestSeq = useRef(0);
  const fetchRun = useCallback(async () => {
    const seq = ++requestSeq.current;
    if (!linkedRunId) {
      setRunDetail(null);
      return;
    }
    const r = await client.getRun(linkedRunId);
    if (seq !== requestSeq.current) return;
    if (r.ok) setRunDetail(r.value);
    else setRunDetail(null);
  }, [client, linkedRunId]);

  useEffect(() => {
    if (!open || !linkedRunId) {
      setRunDetail(null);
      return;
    }
    let cancelled = false;
    void fetchRun();
    const unsub = client.subscribe(makeStreamId('run', linkedRunId), { afterSeq: 0 }, () => {
      if (!cancelled) void fetchRun();
    });
    return () => {
      cancelled = true;
      unsub();
    };
  }, [open, client, linkedRunId, fetchRun]);

  useEffect(() => {
    if (!linkedRunId || loadedRun?.id !== linkedRunId) {
      setComposerText('');
      setComposerImages([]);
    }
  }, [linkedRunId, loadedRun?.id]);
  const activeTurnId = runDetail?.activeTurnId ?? null;
  useEffect(() => {
    if (!open || !activeTurnId) return;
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
  }, [open, client, activeTurnId]);

  useEffect(() => {
    if (!open || !runDetail) return;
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
  }, [open, client, runDetail, inputTexts, transcripts]);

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
    const cleanText = composerText.trim();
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
      await fetchRun();
    } finally {
      setSending(false);
    }
  };

  const handlePermissionDecision = async (decision: 'allow' | 'deny', remember?: 'turn' | 'run') => {
    if (!runDetail?.pendingPermission) return;
    await runCmd(() =>
      dispatchResult({
        type: 'permission.decide',
        runId: runDetail.id,
        requestId: runDetail.pendingPermission!.requestId,
        decision,
        ...(remember ? { remember } : {}),
      }),
    );
    await fetchRun();
  };

  const canContinueChat = Boolean(
    linkedRunId &&
      runDetail &&
      runDetail.status !== 'closed' &&
      runDetail.status !== 'running' &&
      runDetail.status !== 'awaiting_permission',
  );
  const runBusy = runDetail?.status === 'running' || runDetail?.status === 'awaiting_permission';
  const engineAliases = runDetail ? config?.settings.engines[runDetail.config.engine]?.aliases : undefined;

  const handleApproveGate = async () => {
    if (!work || !planNode || nodeState?.status !== 'awaiting' || busy) return;
    await runCmd(() =>
      dispatchResult({
        type: 'node.approve',
        workId: work.id as WorkId,
        nodeId: planNode.id as NodeId,
        attempt: nodeState.attempt,
        comment: gateFeedback.trim() || '在门禁审批抽屉中批准',
      }),
    );
  };

  const handleRejectGate = async () => {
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

  const content = (
    <div
      className="card col node-conv-modal is-drawer"
      data-gate-focus={isGateView ? 'true' : undefined}
      data-expanded={drawerExpanded ? 'true' : undefined}
      data-diff-tab={activeTab === 'diff' ? 'true' : undefined}
      role="dialog"
      aria-modal={inCanvas ? undefined : true}
      aria-label={`${isGateView ? '门禁审批' : '节点对话'} · ${title}`}
    >
      {/* Modal Header */}
      <header className="node-conv-modal-head">
        {!inCanvas && (
          <div className="col" style={{ gap: 4, minWidth: 0, flex: 1 }}>
            <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
              <span className={`pill ${isGateView ? 'gate' : 'accent'}`}>
                {isGateView ? '门禁审批' : '节点对话'}
              </span>
              <strong className="node-conv-modal-title">{title}</strong>
              {planNode && (
                <span className="pill mono" data-testid="node-conv-step-badge">
                  {planNode.name} · {NODE_STATUS_LABELS[nodeState?.status ?? 'pending'] ?? nodeState?.status}
                </span>
              )}
              {nodeState && nodeState.attempt > 0 && (
                <span className="pill mono">第 {nodeState.attempt} 轮</span>
              )}
            </div>
            {subtitle && (
              <span className="muted mono" style={{ fontSize: 11.5 }}>
                {subtitle}
              </span>
            )}
          </div>
        )}

        <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
          {work && (
            <div className="ns-seg-bar" role="tablist" aria-label="节点浮层视图">
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'conversation'}
                data-testid="node-conv-tab-chat"
                className={`ns-seg-btn ${activeTab === 'conversation' ? 'active' : ''}`}
                onClick={() => setActiveTab('conversation')}
              >
                节点对话
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'diff'}
                data-testid="node-conv-tab-diff"
                className={`ns-seg-btn ${activeTab === 'diff' ? 'active' : ''}`}
                onClick={() => setActiveTab('diff')}
              >
                变更与门禁
              </button>
            </div>
          )}
          {linkedRunId && (
            <button
              type="button"
              className="btn"
              aria-pressed={activeTab === 'context'}
              onClick={() => setActiveTab((v) => (v === 'context' ? 'conversation' : 'context'))}
            >
              {activeTab === 'context' ? '返回对话' : '输入上下文'}
            </button>
          )}
          {inCanvas && (
            <button
              type="button"
              aria-pressed={activeTab === 'details'}
              onClick={() => setActiveTab((v) => (v === 'details' ? 'conversation' : 'details'))}
            >
              {activeTab === 'details' ? '返回对话' : '任务详情'}
            </button>
          )}
          {planNodeActions?.onAnchorToAssistant && (
            <button type="button" onClick={planNodeActions.onAnchorToAssistant}>
              与助理讨论
            </button>
          )}
          {planNodeActions?.onForkAlternative && (
            <button type="button" onClick={planNodeActions.onForkAlternative}>
              换路或归档
            </button>
          )}
          <button
            type="button"
            hidden={inCanvas}
            className="drawer-expand-btn"
            data-testid={inCanvas ? undefined : 'node-conv-expand-btn'}
            onClick={() => setDrawerExpanded((v) => !v)}
            title={drawerExpanded ? '收窄抽屉' : '加宽抽屉'}
          >
            {drawerExpanded ? '⤡ 收窄' : '⤢ 展开'}
          </button>
          <button
            hidden={inCanvas}
            type="button"
            data-testid={inCanvas ? undefined : 'node-conv-close-btn'}
            onClick={onClose}
            title="按 Esc 返回画布"
          >
            关闭 (Esc)
          </button>
        </div>
      </header>

      {/* Step selector strip when Work has multiple steps */}
      {activeTab === 'conversation' && work && inspectableSteps.length > 1 && (
        <div className="node-conv-steps-bar" data-testid="node-conv-steps-bar">
          <span className="muted" style={{ fontSize: 11.5, flexShrink: 0 }}>
            切换步骤：
          </span>
          {inspectableSteps.map((step) => {
            const st = work.nodes[step.id]?.status ?? 'pending';
            const isCurrent = planNode?.id === step.id;
            return (
              <button
                key={step.id}
                type="button"
                data-testid={`node-conv-step-${step.id}`}
                className={`node-conv-step-pill ${isCurrent ? 'active' : ''}`}
                onClick={() => setSelectedStepId(step.id)}
              >
                <span>{step.name}</span>
                <span className="muted mono">({NODE_STATUS_LABELS[st] ?? st})</span>
              </button>
            );
          })}
        </div>
      )}

      {/* Body */}
      {activeTab === 'context' ? (
        <DeliveryContext run={runDetail} texts={inputTexts} />
      ) : activeTab === 'details' ? (
        <div className="node-conv-modal-scroll">
          <strong>{title}</strong>
          <p style={{ whiteSpace: 'pre-wrap' }}>{goal || '暂无任务目标'}</p>
          {planNode && <p>当前步骤 · {planNode.name}</p>}
        </div>
      ) : activeTab === 'conversation' ? (
        isGateView && work && planNode && gateReview ? (
          <div className="node-conv-modal-body gate-review-body" data-testid="gate-review-view">
            {opError && <div className="notice-banner error">{opError}</div>}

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
                  <div className="ns-seg-bar" role="tablist" aria-label="审批内容视图">
                    <button
                      type="button"
                      role="tab"
                      aria-selected={gateViewMode === 'summary'}
                      data-testid="gate-view-mode-summary"
                      className={`ns-seg-btn ${gateViewMode === 'summary' ? 'active' : ''}`}
                      onClick={() => setGateViewMode('summary')}
                    >
                      产出正文
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={gateViewMode === 'transcript'}
                      data-testid="gate-view-mode-transcript"
                      className={`ns-seg-btn ${gateViewMode === 'transcript' ? 'active' : ''}`}
                      onClick={() => setGateViewMode('transcript')}
                    >
                      ⤢ 执行细节
                    </button>
                  </div>
                )}
                {(lease ||
                  gateReview.gateContext?.form === 'diff' ||
                  gateReview.gateContext?.form === 'both') && (
                  <button type="button" className="gate-switch-diff-btn" onClick={() => setActiveTab('diff')}>
                    查看代码变更
                  </button>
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
                ) : linkedRunId && runDetail ? (
                  <ConversationTranscript
                    turns={runDetail.turns}
                    transcripts={transcripts}
                    liveFrames={liveFrames}
                    inputTexts={inputTexts}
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
                ) : linkedRunId ? (
                  <div className="muted" style={{ padding: '20px 0', textAlign: 'center' }}>
                    正在加载上游步骤执行内容...
                  </div>
                ) : (
                  <div className="gate-review-empty">
                    <strong>上游步骤暂未提供文本产出摘要</strong>
                    {work.goal && (
                      <p className="muted" style={{ marginTop: 6 }}>
                        任务目标：{work.goal}
                      </p>
                    )}
                    {lease && (
                      <button type="button" style={{ marginTop: 10 }} onClick={() => setActiveTab('diff')}>
                        前往「变更与门禁」查看代码变更
                      </button>
                    )}
                  </div>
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
                    {gateReview.primarySourceNode?.artifacts.map((art) => (
                      <div key={art.sha256} className="gate-meta-item mono">
                        <span>blob:{art.sha256.slice(0, 12)}</span>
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
                                extractingArtifactSha === art.sha256 || extractedArtifactShas.has(art.sha256)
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
              {gateReview.priorDecisions.length > 0 && (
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
                            {isRejected ? '已打回' : '已通过'}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>

            {/* Sticky Gate Decision Footer (nan-dsh-plugin pattern) */}
            {nodeState?.status === 'awaiting' ? (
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
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && !busy) {
                      e.preventDefault();
                      void handleApproveGate();
                    }
                  }}
                  placeholder={
                    gateReview.nextStepName
                      ? `可选：补充指令（如「按推荐」），回车确认后传给「${gateReview.nextStepName}」…`
                      : '可选：补充确认指令（如「按推荐」），按 Enter 直接批准…'
                  }
                />

                <div className="gate-decision-actions">
                  <div className="row" style={{ gap: 8 }}>
                    <button
                      type="button"
                      className={`gate-reject-toggle-btn ${showRejectPanel ? 'active' : ''}`}
                      data-testid="gate-reject-toggle-btn"
                      aria-expanded={showRejectPanel}
                      onClick={() => setShowRejectPanel((v) => !v)}
                    >
                      {showRejectPanel ? '收起打回 ▴' : '打回重做 ▾'}
                    </button>
                    {(work.status === 'running' || work.status === 'awaiting_approval') && (
                      <button
                        type="button"
                        className="gate-cancel-link"
                        disabled={busy}
                        onClick={() =>
                          void runCmd(() =>
                            dispatchResult({
                              type: 'work.cancel',
                              workId: work.id as WorkId,
                              reason: '用户从门禁审批抽屉取消',
                            }),
                          )
                        }
                      >
                        中止流程
                      </button>
                    )}
                  </div>
                  <button
                    type="button"
                    className="btn-amber-solid gate-approve-primary"
                    data-testid="node-conv-gate-approve-btn"
                    disabled={busy}
                    onClick={() => void handleApproveGate()}
                  >
                    <IconCheck />
                    <span>{busy ? '提交中…' : '批准通过'}</span>
                  </button>
                </div>

                {showRejectPanel && (
                  <div className="gate-reject-inline" data-testid="gate-reject-inline">
                    {rejectTargets.length > 0 && (
                      <label className="gate-reject-target-row">
                        <span className="muted" style={{ fontSize: 12, flexShrink: 0 }}>
                          打回目标
                        </span>
                        <select
                          data-testid="work-node-reject-target-select"
                          value={rejectTarget}
                          onChange={(e) => setRejectTarget(e.target.value)}
                        >
                          {rejectTargets.map((t) => (
                            <option key={t.id} value={t.id}>
                              {t.name} ({t.id})
                            </option>
                          ))}
                        </select>
                      </label>
                    )}
                    <button
                      type="button"
                      className="danger"
                      data-testid="node-conv-gate-reject-btn"
                      disabled={busy}
                      onClick={() => void handleRejectGate()}
                    >
                      {busy ? '提交中…' : '确认打回重跑'}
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

            {/* Lifecycle controls for Work / Step */}
            {work && planNode && (
              <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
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
                {(nodeState?.status === 'failed' || nodeState?.status === 'cancelled') && (
                  <button
                    type="button"
                    className="btn-amber-outline"
                    data-testid="work-node-retry-btn"
                    disabled={busy}
                    onClick={() =>
                      void runCmd(() =>
                        dispatchResult({
                          type: 'node.retry',
                          workId: work.id as WorkId,
                          nodeId: planNode.id as NodeId,
                          attempt: nodeState.attempt,
                        }),
                      )
                    }
                  >
                    重试此步
                  </button>
                )}
                {planNode.kind === 'task' &&
                  (nodeState?.status === 'completed' || nodeState?.status === 'failed') && (
                    <button
                      type="button"
                      data-testid="work-node-rerun-btn"
                      disabled={busy}
                      onClick={() =>
                        void runCmd(() =>
                          dispatchResult({
                            type: 'node.rerun',
                            workId: work.id as WorkId,
                            nodeId: planNode.id as NodeId,
                            attempt: nodeState.attempt,
                            mode: 'cascade',
                          }),
                        )
                      }
                    >
                      从此步级联重跑
                    </button>
                  )}
                {(work.status === 'running' || work.status === 'awaiting_approval') && (
                  <button
                    type="button"
                    className="danger"
                    disabled={busy}
                    onClick={() =>
                      void runCmd(() =>
                        dispatchResult({
                          type: 'work.cancel',
                          workId: work.id as WorkId,
                          reason: '用户从节点对话浮层取消',
                        }),
                      )
                    }
                  >
                    中止流程
                  </button>
                )}
              </div>
            )}

            {/* Pending Permission card */}
            {runDetail?.pendingPermission && (
              <div className="notice-banner ask" data-testid="node-conv-permission-card">
                <div className="col" style={{ gap: 6, width: '100%' }}>
                  <div className="row" style={{ justifyContent: 'space-between' }}>
                    <strong>
                      需要权限确认（Ask）：<span className="mono">{runDetail.pendingPermission.tool}</span>
                    </strong>
                    <span className="pill ask">{runDetail.pendingPermission.category}</span>
                  </div>
                  <div>{runDetail.pendingPermission.summary}</div>
                  <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                    <button
                      type="button"
                      className="btn-amber-solid"
                      disabled={busy}
                      onClick={() => void handlePermissionDecision('allow', 'turn')}
                    >
                      <IconCheck /> 允许本次
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handlePermissionDecision('allow', 'run')}
                    >
                      本会话均允许
                    </button>
                    <button
                      type="button"
                      className="danger"
                      disabled={busy}
                      onClick={() => void handlePermissionDecision('deny')}
                    >
                      拒绝执行
                    </button>
                  </div>
                </div>
              </div>
            )}

            {nodeError && (
              <div className="notice-banner error">
                [{nodeError.code}] {nodeError.message}
              </div>
            )}

            {/* Conversation Transcript or output fallback */}
            <div className="node-conv-transcript-scroll">
              {linkedRunId && runDetail ? (
                <ConversationTranscript
                  turns={runDetail.turns}
                  transcripts={transcripts}
                  liveFrames={liveFrames}
                  inputTexts={inputTexts}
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
                  emptyHint="该节点会话已就绪，等待执行或可在下方继续发送消息。"
                />
              ) : nodeOutputSummary ? (
                <div className="gate-review-doc-card">
                  <div className="gate-review-doc-head">
                    <strong style={{ fontSize: 12.5 }}>节点输出摘要</strong>
                  </div>
                  <div className="gate-review-doc-content">
                    <MarkdownView text={nodeOutputSummary} />
                  </div>
                </div>
              ) : (
                <div className="empty-state-box" style={{ margin: '24px auto' }}>
                  <strong>暂无对话记录</strong>
                  <p className="muted">
                    {work?.status === 'draft'
                      ? '该轻度流尚处于草稿状态，点击上方「启动流程」后即可实时查看步骤执行流与对话。'
                      : '当前节点尚未产生 Run 会话记录。'}
                  </p>
                </div>
              )}
            </div>

            {/* Continue conversation footer */}
            {linkedRunId && runDetail && (
              <div className="node-conv-composer-foot">
                <PromptComposer
                  variant="compact"
                  textareaRef={composerRef}
                  value={composerText}
                  onChange={setComposerText}
                  attachments={composerImages}
                  onChangeAttachments={setComposerImages}
                  onSubmit={handleSendMessage}
                  rows={2}
                  disabled={!canContinueChat}
                  submitting={sending}
                  allowImages={runDetail.config.capabilities.images !== 'none'}
                  testId="node-conv-composer-input"
                  submitTestId="node-conv-composer-send-btn"
                  submitLabel={sending ? '发送中...' : '继续发送'}
                  placeholder={
                    runDetail.status === 'closed'
                      ? '当前节点会话已关闭，无法继续发送消息'
                      : runBusy
                        ? '节点正在执行或等待授权中...'
                        : '继续向该节点会话发送消息（Ctrl+Enter 发送）...'
                  }
                  leftSlot={
                    <span className="row" style={{ gap: 8, alignItems: 'center' }}>
                      <span className="muted mono" style={{ fontSize: 11 }}>
                        Run: {linkedRunId} · {runDetail.config.engine}
                      </span>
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
                  }
                />
              </div>
            )}
          </div>
        )
      ) : (
        <div className="node-conv-modal-scroll">
          <DiffPanelSection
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
      label={
        <>
          <span className="pill accent">{isGateView ? '人工审批' : '节点对话'}</span>
          {title}
          {planNode && (
            <small>
              {planNode.name} · {NODE_STATUS_LABELS[nodeState?.status ?? 'pending']}
            </small>
          )}
        </>
      }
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
