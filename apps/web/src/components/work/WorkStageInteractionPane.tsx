import {
  type AgentRef,
  type Attachment,
  asNodeId,
  currentNodeTurn,
  type FlowNode,
  type LeaseSummary,
  type NodeId,
  type NodeState,
  type WorkId,
  type WorkState,
} from '@nan-studio/protocol';
import { useEffect, useMemo, useState } from 'react';
import { useStudio } from '../../studio/StudioContext.js';
import { toolNameLabel } from '../../studio/toolCategoryLabel.js';
import { ReviewBody } from '../canvas/review/DeliveryContext.js';
import { buildGateReviewModel, extractNodeRunId } from '../canvas/review/gateReviewModel.js';
import { useComposerDraft } from '../common/composerDrafts.js';
import { PromptComposer } from '../common/PromptComposer.js';
import { ConversationTranscript } from '../conversation/ConversationTranscript.js';
import { MarkdownView } from '../conversation/MarkdownView.js';
import { useConversationSession } from '../conversation/useConversationSession.js';
import type { StageAppendPrefill } from './StageAppendModal.js';
import { resolveGateActionTargets, STAGE_MODE_LABELS, STEP_STATUS_LABELS } from './workWorkbenchModel.js';

export interface WorkStageInteractionPaneProps {
  readonly work: WorkState;
  readonly selectedNode: FlowNode | null;
  readonly selectedNodeState: NodeState | undefined;
  readonly lease: LeaseSummary | null;
  readonly onSelectNode: (nodeId: NodeId) => void;
  readonly onDecisionMade: () => void;
  readonly onOpenDiffTab: () => void;
  readonly onOpenAppendModal: (prefill: StageAppendPrefill) => void;
}

export function WorkStageInteractionPane({
  work,
  selectedNode,
  selectedNodeState,
  lease,
  onSelectNode,
  onDecisionMade,
  onOpenDiffTab,
  onOpenAppendModal,
}: WorkStageInteractionPaneProps) {
  const { config, dispatchResult, refresh } = useStudio();
  const [selectedAttempt, setSelectedAttempt] = useState<number | null>(null);
  const [signoffNote, setSignoffNote] = useState('');
  const [gateFeedback, setGateFeedback] = useState('');
  const [selectedQuickOptionId, setSelectedQuickOptionId] = useState('');
  const [rejectTarget, setRejectTarget] = useState('');
  const [gateViewMode, setGateViewMode] = useState<'summary' | 'transcript'>('summary');
  const [opError, setOpError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [sending, setSending] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [pinSignal, setPinSignal] = useState(0);

  const currentAttempt = selectedNodeState?.attempt ?? 0;
  const history = selectedNodeState?.history ?? [];

  const resetKey = `${selectedNode?.id ?? ''}:${currentAttempt}`;
  const [prevResetKey, setPrevResetKey] = useState(resetKey);
  if (prevResetKey !== resetKey) {
    setPrevResetKey(resetKey);
    setSelectedAttempt(null);
    setOpError(null);
    setGateFeedback('');
    setSelectedQuickOptionId('');
  }

  const historicalSnapshot = useMemo(() => {
    if (selectedAttempt === null || selectedAttempt === currentAttempt) return null;
    return history.find((h) => h.attempt === selectedAttempt) ?? null;
  }, [selectedAttempt, currentAttempt, history]);

  const gateReview = useMemo(
    () =>
      selectedNode?.kind === 'gate' && !historicalSnapshot ? buildGateReviewModel(work, selectedNode) : null,
    [work, selectedNode, historicalSnapshot],
  );
  const gateTargets = useMemo(
    () => (selectedNode?.kind === 'gate' ? resolveGateActionTargets(work, selectedNode) : null),
    [work, selectedNode],
  );

  useEffect(() => {
    setRejectTarget(gateTargets?.devTargetId ?? '');
    setGateViewMode(gateReview?.primarySummary ? 'summary' : 'transcript');
  }, [gateTargets?.devTargetId, gateReview?.primarySummary]);

  const linkedRunId = useMemo(() => {
    if (historicalSnapshot) return historicalSnapshot.runId;
    if (gateReview) return gateReview.primarySourceNode?.runId ?? null;
    return extractNodeRunId(selectedNodeState);
  }, [historicalSnapshot, gateReview, selectedNodeState]);

  const draftKey = `run:${linkedRunId ?? ''}`;
  const {
    draft: composerDraft,
    setText: setComposerText,
    setImages: setComposerImages,
    removeSent,
  } = useComposerDraft(draftKey);
  const { text: composerText, images: composerImages } = composerDraft;

  const { runDetail, historical, transcripts, liveFrames, inputTexts, refreshRun } = useConversationSession({
    runId: linkedRunId,
    throughTurnId: historicalSnapshot
      ? historicalSnapshot.turnId
      : (gateReview?.primarySourceNode?.turnId ?? currentNodeTurn(selectedNodeState)?.turnId),
    includeReplies: !gateReview && !historicalSnapshot,
  });

  const [prevLinkedRunId, setPrevLinkedRunId] = useState(linkedRunId);
  if (prevLinkedRunId !== linkedRunId) {
    setPrevLinkedRunId(linkedRunId);
    setStopping(false);
  }

  const runCmd = async (
    fn: () => Promise<{ readonly ok: boolean; readonly error?: { readonly message: string } }>,
  ) => {
    setBusy(true);
    setOpError(null);
    try {
      const res = await fn();
      if (!res.ok) {
        setOpError(res.error?.message ?? '操作失败');
        return false;
      }
      await refresh();
      onDecisionMade();
      return true;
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
      removeSent(composerDraft);
      setPinSignal((n) => n + 1);
      await refreshRun(linkedRunId);
      await refresh();
    } finally {
      setSending(false);
    }
  };

  const handleStopTurn = async () => {
    if (!linkedRunId || !runDetail) return;
    setStopping(true);
    setOpError(null);
    try {
      const res = await dispatchResult({
        type: 'run.abort',
        runId: linkedRunId,
        ...(runDetail.activeTurnId ? { turnId: runDetail.activeTurnId } : {}),
        reason: '用户手动停止当前轮次',
      });
      if (!res.ok) {
        setOpError(`停止失败（${res.error.code}）：${res.error.message}`);
      }
      await refreshRun(linkedRunId);
      await refresh();
    } finally {
      setStopping(false);
    }
  };

  const handleCoworkSignoff = async () => {
    if (!selectedNode || selectedNodeState?.status !== 'coworking' || busy) return;
    const ok = await runCmd(() =>
      dispatchResult({
        type: 'node.cowork_signoff',
        workId: work.id as WorkId,
        nodeId: selectedNode.id as NodeId,
        attempt: selectedNodeState.attempt,
        seenSeq: work.lastSeq,
        ...(signoffNote.trim() ? { comment: signoffNote.trim() } : {}),
      }),
    );
    if (ok) setSignoffNote('');
  };

  const handleApproveGate = async () => {
    if (!selectedNode || selectedNodeState?.status !== 'awaiting' || busy) return;
    await runCmd(() =>
      dispatchResult({
        type: 'node.approve',
        workId: work.id as WorkId,
        nodeId: selectedNode.id as NodeId,
        attempt: selectedNodeState.attempt,
        comment: gateFeedback.trim() || '在工作台验收通过',
      }),
    );
  };

  const rejectStep = gateTargets?.rejectTargets.find(
    (t) => t.id === (rejectTarget || gateTargets.devTargetId),
  );
  const handleRejectToDev = async () => {
    if (!selectedNode || selectedNodeState?.status !== 'awaiting' || busy) return;
    if (!rejectStep) return;
    const targetId = rejectStep.id;
    await runCmd(() =>
      dispatchResult({
        type: 'node.reject',
        workId: work.id as WorkId,
        nodeId: selectedNode.id as NodeId,
        attempt: selectedNodeState.attempt,
        reason: gateFeedback.trim() || '请按验收批注增量修改后再提交',
        ...(targetId ? { targetNodeId: targetId as NodeId } : {}),
      }),
    );
  };

  const handlePullPlanner = async () => {
    if (!selectedNode || selectedNodeState?.status !== 'awaiting' || busy) return;
    const note = gateFeedback.trim() || '验收未通过，请结合上轮 Diff 与批注重新对齐方案。';
    const diffHint = gateReview?.primarySummary
      ? `\n\n上轮产出摘要：\n${gateReview.primarySummary.slice(0, 600)}`
      : '';
    const promptText = `验收批注：${note}${diffHint}`;
    const planner = gateTargets?.plannerNode ?? null;

    if (planner && planner.executor?.kind === 'agent') {
      const newNodeId = asNodeId(`replan-${Date.now().toString(36)}`);
      const ok = await runCmd(() =>
        dispatchResult({
          type: 'work.stage_append',
          workId: work.id as WorkId,
          nodeId: newNodeId,
          name: '策划重议',
          mode: 'cowork',
          agentRef: planner.executor!.kind === 'agent' ? planner.executor!.agentRef : ('' as AgentRef),
          beforeNodeId: selectedNode.id as NodeId,
          session: { firstRun: { continueFrom: planner.id }, onRestart: 'continue' },
          prompt: promptText,
          seenSeq: work.lastSeq,
        }),
      );
      if (ok) onSelectNode(newNodeId);
      return;
    }

    onOpenAppendModal({
      name: '策划重议',
      mode: 'cowork',
      prompt: promptText,
      beforeNodeId: selectedNode.id as NodeId,
    });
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
    await refreshRun(runDetail.id);
  };

  if (!selectedNode) {
    return (
      <section className="work-pane work-pane-right" data-testid="work-interaction-pane">
        <div className="work-pane-bar">
          <span className="work-pane-title">阶段交互区</span>
        </div>
        <div className="work-pane-scroll muted">请从上方时间轴选择一个阶段。</div>
      </section>
    );
  }

  const stageMode = selectedNode.kind === 'gate' ? 'gate' : (selectedNode.mode ?? 'auto');
  const statusLabel =
    STEP_STATUS_LABELS[selectedNodeState?.status ?? 'pending'] ?? selectedNodeState?.status ?? '待执行';
  const isStopping = stopping || runDetail?.status === 'stopping';
  const runBusy =
    !isStopping && (runDetail?.status === 'running' || runDetail?.status === 'awaiting_permission');
  const hasOpenRun = Boolean(
    !historicalSnapshot && !historical && linkedRunId && runDetail && runDetail.status !== 'closed',
  );
  const engineAliases = runDetail ? config?.settings.engines[runDetail.config.engine]?.aliases : undefined;
  const nodeOutputSummary =
    selectedNodeState?.status === 'completed' || selectedNodeState?.status === 'coworking'
      ? selectedNodeState.output?.summary
      : undefined;
  const nodeError = selectedNodeState?.status === 'failed' ? selectedNodeState.error : undefined;

  return (
    <section
      className="work-pane work-pane-right"
      aria-label="阶段交互区"
      data-testid="work-interaction-pane"
    >
      <div className="work-pane-bar">
        <div className="row" style={{ gap: 8, flexWrap: 'wrap', minWidth: 0 }}>
          <strong className="work-pane-title">{selectedNode.name}</strong>
          <span
            className={`pill mono ${stageMode === 'cowork' ? 'accent' : stageMode === 'gate' ? 'gate' : ''}`}
          >
            {STAGE_MODE_LABELS[stageMode]}
          </span>
          <span className="pill">{statusLabel}</span>
          {currentAttempt > 0 && <span className="pill mono">第 {currentAttempt} 轮</span>}
        </div>
        {lease && (
          <button type="button" onClick={onOpenDiffTab}>
            查看分支 Diff
          </button>
        )}
      </div>

      {history.length > 0 && (
        <div className="work-attempt-bar" data-testid="work-attempt-bar">
          <span className="muted" style={{ fontSize: 11.5 }}>
            轮次快照：
          </span>
          <button
            type="button"
            className={`work-attempt-chip ${selectedAttempt === null ? 'active' : ''}`}
            onClick={() => setSelectedAttempt(null)}
          >
            当前（第 {currentAttempt} 轮）
          </button>
          {history.map((rec) => (
            <button
              key={rec.attempt}
              type="button"
              className={`work-attempt-chip ${selectedAttempt === rec.attempt ? 'active' : ''}`}
              onClick={() => setSelectedAttempt(rec.attempt)}
            >
              第 {rec.attempt} 轮 · {rec.result === 'rejected' ? '已退回' : rec.result}
            </button>
          ))}
        </div>
      )}

      {opError && (
        <div className="notice-banner error" style={{ margin: '8px 16px 0' }}>
          {opError}
        </div>
      )}

      <div
        className={
          runDetail && (historicalSnapshot || (gateReview ? gateViewMode === 'transcript' : true))
            ? 'work-pane-body'
            : 'work-pane-scroll'
        }
      >
        {historicalSnapshot ? (
          <div className="col" style={{ gap: 12 }} data-testid="work-historical-snapshot">
            <div className="work-bb-card col" style={{ gap: 6 }}>
              <div className="work-bb-card-head">
                <strong>历史快照 · 第 {historicalSnapshot.attempt} 轮</strong>
                <span className="pill mono">{historicalSnapshot.result}</span>
              </div>
              {historicalSnapshot.rejection && (
                <div className="notice-banner error">退回原因：{historicalSnapshot.rejection.reason}</div>
              )}
              {historicalSnapshot.comment && <div className="muted">批注：{historicalSnapshot.comment}</div>}
              {historicalSnapshot.output?.summary && (
                <MarkdownView text={historicalSnapshot.output.summary} />
              )}
              {historicalSnapshot.error && (
                <div className="notice-banner error">
                  {historicalSnapshot.error.code}: {historicalSnapshot.error.message}
                </div>
              )}
            </div>
            {runDetail && (
              <ConversationTranscript
                sessionKey={linkedRunId ?? 'work-history'}
                compact
                pinSignal={pinSignal}
                turns={runDetail.turns}
                transcripts={transcripts}
                liveFrames={liveFrames}
                inputTexts={inputTexts}
                engine={runDetail.config.engine}
                {...(engineAliases ? { aliases: engineAliases } : {})}
                emptyHint="该历史轮次暂无对话记录。"
              />
            )}
          </div>
        ) : gateReview ? (
          <div className="col" style={{ gap: 12 }} data-testid="work-gate-review">
            <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
              <strong style={{ fontSize: 13 }}>
                {gateReview.primarySourceNode
                  ? `待审产出 · ${gateReview.primarySourceNode.nodeName}`
                  : `验收审批 · ${selectedNode.name}`}
              </strong>
              {gateReview.primarySummary && linkedRunId && (
                <div className="ns-seg-bar" role="tablist" aria-label="验收内容视图">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={gateViewMode === 'summary'}
                    className={`ns-seg-btn ${gateViewMode === 'summary' ? 'active' : ''}`}
                    onClick={() => setGateViewMode('summary')}
                  >
                    产出正文
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={gateViewMode === 'transcript'}
                    className={`ns-seg-btn ${gateViewMode === 'transcript' ? 'active' : ''}`}
                    onClick={() => setGateViewMode('transcript')}
                  >
                    执行细节
                  </button>
                </div>
              )}
            </div>

            {gateViewMode === 'summary' && gateReview.primarySummary ? (
              <div className="work-bb-card">
                <ReviewBody
                  summary={gateReview.primarySummary}
                  transcript={transcripts[gateReview.primarySourceNode?.turnId ?? '']}
                />
              </div>
            ) : runDetail ? (
              <ConversationTranscript
                sessionKey={linkedRunId ?? 'work-gate'}
                compact
                pinSignal={pinSignal}
                turns={runDetail.turns}
                transcripts={transcripts}
                liveFrames={liveFrames}
                inputTexts={inputTexts}
                engine={runDetail.config.engine}
                {...(engineAliases ? { aliases: engineAliases } : {})}
                emptyHint="尚无上游执行对话记录。"
              />
            ) : (
              <div className="work-bb-card muted">
                请结合左侧「Diff 与门禁」和「黑板与方案」进行验收拍板。
              </div>
            )}
          </div>
        ) : (
          <div className="ns-conv-panel" data-testid="work-stage-transcript">
            {nodeError && (
              <div className="notice-banner error">
                <strong>{nodeError.code}</strong>: {nodeError.message}
              </div>
            )}
            {runDetail ? (
              <ConversationTranscript
                sessionKey={linkedRunId ?? 'work-stage'}
                compact
                pinSignal={pinSignal}
                turns={runDetail.turns}
                transcripts={transcripts}
                liveFrames={liveFrames}
                inputTexts={inputTexts}
                engine={runDetail.config.engine}
                {...(engineAliases ? { aliases: engineAliases } : {})}
                emptyHint="该阶段尚未产生对话轮次。"
              />
            ) : nodeOutputSummary ? (
              <div className="work-bb-card">
                <MarkdownView text={nodeOutputSummary} />
              </div>
            ) : (
              <div className="work-bb-card muted">
                {selectedNodeState?.status === 'pending'
                  ? '该阶段尚未开始执行，等待上游流转至此。'
                  : '正在同步阶段会话记录…'}
              </div>
            )}

            {runDetail?.pendingPermission && (
              <div className="card-subtle col" style={{ gap: 8 }}>
                <strong>等待权限确认 · {toolNameLabel(runDetail.pendingPermission.tool)}</strong>
                <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    className="btn-amber-solid"
                    onClick={() => void handlePermissionDecision('allow', 'turn')}
                  >
                    本轮均允许此工具
                  </button>
                  <button type="button" onClick={() => void handlePermissionDecision('allow')}>
                    仅允许本次
                  </button>
                  <button
                    type="button"
                    className="danger"
                    onClick={() => void handlePermissionDecision('deny')}
                  >
                    拒绝
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Sticky Footer */}
      {!historicalSnapshot && selectedNode.kind === 'gate' && selectedNodeState?.status === 'awaiting' ? (
        <footer className="work-stage-footer" data-testid="work-gate-footer">
          {gateReview && gateReview.quickOptions.length > 0 && (
            <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
              {gateReview.quickOptions.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  className={`work-quick-chip ${selectedQuickOptionId === opt.id ? 'active' : ''}`}
                  onClick={() => {
                    if (selectedQuickOptionId === opt.id) {
                      setSelectedQuickOptionId('');
                      setGateFeedback('');
                    } else {
                      setSelectedQuickOptionId(opt.id);
                      setGateFeedback(opt.value);
                    }
                  }}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          )}

          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            <input
              type="text"
              className="work-footer-input"
              value={gateFeedback}
              onChange={(e) => setGateFeedback(e.target.value)}
              placeholder="输入验收批注或退回修改要求…"
              data-testid="work-gate-feedback-input"
              disabled={busy}
            />
            {gateTargets && gateTargets.rejectTargets.length > 1 && (
              <select
                value={rejectTarget}
                onChange={(e) => setRejectTarget(e.target.value)}
                aria-label="打回目标节点"
                disabled={busy}
              >
                {gateTargets.rejectTargets.map((t) => (
                  <option key={t.id} value={t.id}>
                    打回：{t.name}
                  </option>
                ))}
              </select>
            )}
          </div>

          <div className="work-gate-actions">
            <button
              type="button"
              className="btn-amber-solid"
              disabled={busy}
              data-testid="work-gate-approve-btn"
              onClick={() => void handleApproveGate()}
            >
              {busy ? '提交中…' : '批准通过'}
            </button>
            <button
              type="button"
              className="danger"
              disabled={busy || !rejectStep}
              data-testid="work-gate-reject-dev-btn"
              onClick={() => void handleRejectToDev()}
            >
              {rejectStep ? `打回「${rejectStep.name}」` : '无可打回步骤'}
            </button>
            <button
              type="button"
              className="btn-amber-outline"
              disabled={busy}
              data-testid="work-gate-pull-planner-btn"
              onClick={() => void handlePullPlanner()}
            >
              拉回策划重议
            </button>
          </div>
        </footer>
      ) : !historicalSnapshot && selectedNodeState?.status === 'coworking' ? (
        <footer className="work-stage-footer" data-testid="work-cowork-footer">
          <PromptComposer
            key={draftKey}
            value={composerText}
            onChange={setComposerText}
            attachments={composerImages}
            onChangeAttachments={setComposerImages}
            onSubmit={handleSendMessage}
            onStop={handleStopTurn}
            isRunning={runBusy}
            isStopping={isStopping}
            disabled={!hasOpenRun}
            submitting={sending}
            submitLabel="发送"
            rows={2}
            variant="compact"
            placeholder={
              runBusy
                ? '智能体正在生成回复，可点击右侧「停止」结束本轮…'
                : '与当前阶段智能体多轮对齐（Ctrl+Enter 发送）…'
            }
            testId="work-cowork-composer"
            submitTestId="work-cowork-send-btn"
            stopTestId="work-cowork-stop-btn"
          />
          <div className="work-cowork-signoff-row">
            <input
              type="text"
              className="work-footer-input"
              value={signoffNote}
              onChange={(e) => setSignoffNote(e.target.value)}
              placeholder="定稿备注（可选）…"
              data-testid="work-cowork-signoff-note"
              disabled={busy || runBusy || isStopping}
            />
            <button
              type="button"
              className="btn-amber-solid"
              disabled={busy || runBusy || isStopping}
              data-testid="work-cowork-signoff-btn"
              onClick={() => void handleCoworkSignoff()}
            >
              {busy ? '定稿中…' : '定稿并推进'}
            </button>
          </div>
        </footer>
      ) : hasOpenRun ? (
        <footer className="work-stage-footer" data-testid="work-chat-footer">
          {(selectedNodeState?.status === 'failed' ||
            selectedNodeState?.status === 'cancelled' ||
            selectedNodeState?.status === 'stopped') && (
            <div className="row" style={{ justifyContent: 'flex-end' }}>
              <button
                type="button"
                className="btn-amber-outline"
                disabled={busy || runBusy || isStopping}
                data-testid="work-node-retry-btn"
                onClick={() =>
                  void runCmd(() =>
                    dispatchResult({
                      type: 'node.retry',
                      workId: work.id as WorkId,
                      nodeId: selectedNode.id as NodeId,
                      attempt: selectedNodeState.attempt,
                    }),
                  )
                }
              >
                重试此步
              </button>
            </div>
          )}
          <PromptComposer
            key={draftKey}
            value={composerText}
            onChange={setComposerText}
            attachments={composerImages}
            onChangeAttachments={setComposerImages}
            onSubmit={handleSendMessage}
            onStop={handleStopTurn}
            isRunning={runBusy}
            isStopping={isStopping}
            submitting={sending}
            submitLabel="继续对话"
            rows={2}
            variant="compact"
            placeholder={
              runBusy
                ? '当前阶段正在执行，可点击右侧「停止」结束本轮或编辑下一条草稿…'
                : '继续向该阶段智能体补充指令（Ctrl+Enter 发送）…'
            }
            testId="work-stage-composer"
            submitTestId="work-stage-send-btn"
            stopTestId="work-stage-stop-btn"
          />
        </footer>
      ) : (
        <footer className="work-stage-footer work-stage-footer-hint">
          <span className="muted" style={{ fontSize: 12 }}>
            {historicalSnapshot
              ? `当前正在查看第 ${historicalSnapshot.attempt} 轮历史快照，切换「当前」可继续操作。`
              : selectedNodeState?.status === 'running'
                ? '当前阶段正在执行中，对话流将实时更新…'
                : '当前阶段暂无可执行的交互动作。'}
          </span>
          {!historicalSnapshot &&
            (selectedNodeState?.status === 'failed' ||
              selectedNodeState?.status === 'cancelled' ||
              selectedNodeState?.status === 'stopped') && (
              <button
                type="button"
                className="btn-amber-outline"
                disabled={busy}
                data-testid="work-node-retry-btn"
                onClick={() =>
                  void runCmd(() =>
                    dispatchResult({
                      type: 'node.retry',
                      workId: work.id as WorkId,
                      nodeId: selectedNode.id as NodeId,
                      attempt: selectedNodeState.attempt,
                    }),
                  )
                }
              >
                重试此步
              </button>
            )}
        </footer>
      )}
    </section>
  );
}
