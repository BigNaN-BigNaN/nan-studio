import type { NodeId, RunState, StreamFrame, Transcript, WorkId, WorkState } from '@nan-studio/protocol';
import { makeStreamId } from '@nan-studio/protocol';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useStudio } from '../../studio/StudioContext.js';
import { ConversationTranscript } from '../conversation/ConversationTranscript.js';
import { IconCheck } from '../Icons.js';

export interface WorkNodeInspectorProps {
  readonly work: WorkState;
  readonly selectedNodeId: string | null;
  readonly onDecisionMade?: () => void;
}

export function WorkNodeInspector({ work, selectedNodeId, onDecisionMade }: WorkNodeInspectorProps) {
  const { client, dispatchResult, refresh } = useStudio();
  const [runDetail, setRunDetail] = useState<RunState | null>(null);
  const [transcripts, setTranscripts] = useState<Record<string, Transcript>>({});
  const [inputTexts, setInputTexts] = useState<Record<string, string>>({});
  const [liveFrames, setLiveFrames] = useState<Record<string, readonly StreamFrame[]>>({});
  const [rejectReason, setRejectReason] = useState('请按要求调整后再提交');
  const [rejectTarget, setRejectTarget] = useState<string>('');
  const [opError, setOpError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const planNode = useMemo(
    () =>
      work.plan.nodes.find((n) => n.id === selectedNodeId) ??
      work.plan.nodes.find((n) => work.nodes[n.id]?.status === 'awaiting') ??
      work.plan.nodes.find((n) => work.nodes[n.id]?.status === 'running') ??
      work.plan.nodes.find((n) => n.kind === 'task') ??
      null,
    [work, selectedNodeId],
  );

  const nodeState = planNode ? work.nodes[planNode.id] : undefined;
  const linkedRunId = useMemo(() => {
    if (!nodeState) return null;
    if (nodeState.status === 'running' || nodeState.status === 'failed') {
      if (nodeState.runId) return nodeState.runId;
    }
    for (let i = nodeState.history.length - 1; i >= 0; i--) {
      const rid = nodeState.history[i]?.runId;
      if (rid) return rid;
    }
    return null;
  }, [nodeState]);
  const nodeError = nodeState?.status === 'failed' ? nodeState.error : undefined;
  const nodeOutputSummary = nodeState?.status === 'completed' ? nodeState.output?.summary : undefined;

  const rejectTargets = useMemo(() => {
    if (planNode?.kind !== 'gate') return [];
    const targetIds = work.plan.edges
      .filter((e) => e.from === planNode.id && e.back?.kind === 'reject')
      .map((e) => e.to);
    return targetIds
      .map((tid) => work.plan.nodes.find((n) => n.id === tid))
      .filter((n): n is NonNullable<typeof n> => Boolean(n));
  }, [work.plan, planNode]);

  useEffect(() => {
    setRejectTarget(rejectTargets[0]?.id ?? '');
    setOpError(null);
  }, [rejectTargets]);

  const fetchRun = useCallback(async () => {
    if (!linkedRunId) {
      setRunDetail(null);
      return;
    }
    const r = await client.getRun(linkedRunId);
    if (r.ok) setRunDetail(r.value);
    else setRunDetail(null);
  }, [client, linkedRunId]);

  useEffect(() => {
    if (!linkedRunId) {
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
  }, [client, linkedRunId, fetchRun]);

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

  if (!planNode) {
    return <div className="muted">点击左侧轻度流画布中的步骤节点查看执行详情。</div>;
  }

  return (
    <div className="card-subtle col" style={{ gap: 8 }} data-testid="work-node-inspector">
      <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 6 }}>
        <div className="row" style={{ gap: 6 }}>
          <strong>{planNode.name}</strong>
          <span className="pill mono">{planNode.id}</span>
          <span className="pill">{planNode.kind}</span>
        </div>
        <div className="row" style={{ gap: 6 }}>
          <span
            className={`pill ${
              nodeState?.status === 'completed'
                ? 'green'
                : nodeState?.status === 'failed'
                  ? 'red'
                  : nodeState?.status === 'awaiting' || nodeState?.status === 'running'
                    ? 'accent'
                    : ''
            }`}
          >
            {nodeState?.status ?? 'pending'}
          </span>
          {nodeState && nodeState.attempt > 0 && <span className="pill mono">第 {nodeState.attempt} 轮</span>}
        </div>
      </div>

      {opError && <div className="notice-banner error">{opError}</div>}

      {/* Work / Node lifecycle actions */}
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
                  reason: '用户从画布取消',
                }),
              )
            }
          >
            中止流程
          </button>
        )}
      </div>

      {/* Gate review inline panel when selected node is awaiting */}
      {planNode.kind === 'gate' && nodeState?.status === 'awaiting' && (
        <div className="card col" style={{ gap: 6, padding: 10 }} data-testid="work-node-gate-panel">
          <strong style={{ fontSize: 12.5 }}>Gate 拍板 · {planNode.name}</strong>
          {rejectTargets.length > 0 && (
            <label className="col" style={{ gap: 2 }}>
              <span className="muted" style={{ fontSize: 11.5 }}>
                打回目标步骤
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
          <input
            value={rejectReason}
            onChange={(e) => setRejectReason(e.target.value)}
            placeholder="打回修改意见..."
          />
          <div className="row" style={{ gap: 6 }}>
            <button
              type="button"
              className="btn-amber-solid"
              style={{ flex: 1 }}
              disabled={busy}
              onClick={() =>
                void runCmd(() =>
                  dispatchResult({
                    type: 'node.approve',
                    workId: work.id as WorkId,
                    nodeId: planNode.id as NodeId,
                    attempt: nodeState.attempt,
                    comment: '在轻度流画布中批准',
                  }),
                )
              }
            >
              <IconCheck />
              <span>批准通过</span>
            </button>
            <button
              type="button"
              className="danger"
              disabled={busy}
              onClick={() =>
                void runCmd(() =>
                  dispatchResult({
                    type: 'node.reject',
                    workId: work.id as WorkId,
                    nodeId: planNode.id as NodeId,
                    attempt: nodeState.attempt,
                    reason: rejectReason,
                    ...(rejectTarget ? { targetNodeId: rejectTarget as NodeId } : {}),
                  }),
                )
              }
            >
              打回重做
            </button>
          </div>
        </div>
      )}

      {nodeError && (
        <div className="notice-banner error">
          [{nodeError.code}] {nodeError.message}
        </div>
      )}

      {/* Agent Run live transcript */}
      {linkedRunId && runDetail && (
        <div className="col" style={{ gap: 4 }}>
          <span className="muted" style={{ fontSize: 11.5 }}>
            节点会话输出（Run: <span className="mono">{linkedRunId}</span>）
          </span>
          <div style={{ maxHeight: 340, overflow: 'auto' }}>
            <ConversationTranscript
              turns={runDetail.turns}
              transcripts={transcripts}
              liveFrames={liveFrames}
              inputTexts={inputTexts}
              engine={runDetail.config.engine}
              emptyHint="等待智能体开始吐字..."
            />
          </div>
        </div>
      )}

      {/* Non-Run output fallback (e.g. simulated or sys_op output) */}
      {!linkedRunId && nodeOutputSummary && (
        <div className="col" style={{ gap: 4 }}>
          <span className="muted" style={{ fontSize: 11.5 }}>
            节点输出摘要
          </span>
          <pre className="asset-pre" style={{ maxHeight: 220, overflow: 'auto' }}>
            {nodeOutputSummary}
          </pre>
        </div>
      )}
    </div>
  );
}
