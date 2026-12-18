import type {
  Attachment,
  CaseNode,
  CaseState,
  RunState,
  StreamFrame,
  Transcript,
} from '@nan-studio/protocol';
import { makeAssistantNodeRunId, makeStreamId } from '@nan-studio/protocol';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useStudio } from '../../studio/StudioContext.js';
import { keyAttachments } from '../common/attachmentKeys.js';
import { PromptComposer } from '../common/PromptComposer.js';
import { ConversationTranscript } from '../conversation/ConversationTranscript.js';
import { FlowDraftConfirmList } from '../flows/FlowDraftConfirmList.js';

export interface AssistantChatPanelProps {
  readonly activeCase: CaseState;
  readonly onOpenSettings: () => void;
  readonly anchorNode?: CaseNode | null;
  readonly onClearAnchor?: () => void;
  readonly autoFocusSignal?: number;
}

const QUICK_PROMPTS = [
  '请根据当前工作类型和执行设置，拆分可并行执行的分支草稿并说明锁边界',
  '检查当前拓扑结构，如有必要请补充末端联调汇合（Join）节点',
  '梳理当前阻塞点、等待项与下一步验收建议',
];

export function AssistantChatPanel({
  activeCase,
  onOpenSettings,
  anchorNode,
  onClearAnchor,
  autoFocusSignal,
}: AssistantChatPanelProps) {
  const { client, config, runs, dispatchResult, setView } = useStudio();
  const rootNodeId = activeCase.nodes.find((n) => n.kind === 'root')?.id ?? null;
  const assistantRunId = makeAssistantNodeRunId(activeCase.id, anchorNode?.id ?? null, rootNodeId);
  const isScopedSubNode = Boolean(anchorNode && anchorNode.id !== rootNodeId);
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
  const [images, setImages] = useState<readonly Attachment[]>([]);
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);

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
    setRunDetail(null);
    if (!hasAssistantRun) {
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

  const workTypeEntry = config?.workTypes?.find((w) => w.id === activeCase.workTypeId);
  const workTypeLabel = workTypeEntry?.config?.name ?? activeCase.workTypeId;

  useEffect(() => {
    if (anchorNode?.id) {
      inputRef.current?.focus();
    }
  }, [anchorNode?.id]);

  const handleSend = async (overrideText?: string) => {
    const content = (overrideText ?? text).trim();
    const attached = overrideText ? [] : images;
    if (!content && attached.length === 0) return;
    setSending(true);
    setSendError(null);
    try {
      const res = await dispatchResult({
        type: 'assistant.chat',
        caseId: activeCase.id,
        text: content || '请结合附带图片进行规划',
        ...(anchorNode ? { anchorNodeId: anchorNode.id } : {}),
        ...(attached.length > 0 ? { images: attached } : {}),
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

  return (
    <div className="col drawer-panel assistant-drawer-panel" data-testid="drawer-assistant-panel">
      {/* Context strip showing bound WorkType + key Facets */}
      <div className="card-subtle col" style={{ gap: 6 }} data-testid="assistant-active-facets">
        <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 6 }}>
          <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
            <span className="pill accent">{workTypeLabel}</span>
            <span className="pill mono">{activeCase.canvasIsolation}</span>
            <span className="pill mono">lock:{activeCase.settings.lockPolicy}</span>
            <span className="pill mono" data-testid="assistant-session-pill">
              独立会话 · {isScopedSubNode && anchorNode ? anchorNode.title : '根节点'}
            </span>
          </div>
          <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
            <button
              type="button"
              data-testid="goto-assistant-settings-btn"
              onClick={() => setView('assistant')}
            >
              配置助理与积木
            </button>
            <button type="button" onClick={onOpenSettings}>
              调整设置 / 看提示词
            </button>
          </div>
        </div>
        <div className="muted" style={{ fontSize: 11.5 }}>
          目标：{activeCase.brief.goal}
        </div>
      </div>

      {anchorNode && (
        <div
          className="row card-subtle"
          data-testid="assistant-anchor-chip"
          style={{
            justifyContent: 'space-between',
            borderColor: 'var(--accent)',
            background: 'var(--accent-dim)',
            padding: '6px 9px',
          }}
        >
          <span style={{ fontSize: 12 }}>
            当前锚点：<strong>{anchorNode.title}</strong>（新增规划将挂在此节点之后）
          </span>
          {onClearAnchor && (
            <button type="button" onClick={onClearAnchor}>
              清除锚点
            </button>
          )}
        </div>
      )}

      {/* Pending Lite Flow drafts proposed by orchestrator (AC-F6) */}
      {(activeCase.pendingFlowDrafts?.length ?? 0) > 0 && (
        <FlowDraftConfirmList caseId={activeCase.id} drafts={activeCase.pendingFlowDrafts ?? []} />
      )}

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
            emptyHint="向流程编排师描述需求，助理会结合当前工作类型与设置给出规划建议或灰卡分支。"
          />
        ) : (
          <div className="col" style={{ gap: 6, padding: 8 }}>
            <div className="muted" style={{ fontSize: 12 }}>
              向助理（编排师）发送规划指令。当前设置会自动拼接为专项提示词并驱动分支/汇合提议。
            </div>
            {activeCase.timeline
              .filter((entry) => {
                if (entry.kind !== 'note') return !isScopedSubNode;
                if (isScopedSubNode && anchorNode) return entry.anchorNodeId === anchorNode.id;
                return !entry.anchorNodeId || entry.anchorNodeId === rootNodeId;
              })
              .slice(-6)
              .map((entry) => {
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
                              <img
                                key={key}
                                className="ns-conv-user-img-thumb"
                                src={client.getBlobUrl(att.blob.sha256)}
                                alt={att.name ?? `图片 ${order}`}
                              />
                            ))}
                          </div>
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

      {/* Quick prompts */}
      <div className="row" style={{ flexWrap: 'wrap', gap: 5 }}>
        {QUICK_PROMPTS.map((qp) => (
          <button
            key={qp}
            type="button"
            style={{ fontSize: 11, padding: '3px 7px' }}
            disabled={sending}
            onClick={() => void handleSend(qp)}
          >
            {qp.slice(0, 14)}…
          </button>
        ))}
      </div>

      {sendError && <span className="pill red">{sendError}</span>}

      {/* Composer */}
      <PromptComposer
        variant="compact"
        textareaRef={inputRef}
        value={text}
        onChange={setText}
        attachments={images}
        onChangeAttachments={setImages}
        onSubmit={() => handleSend()}
        rows={3}
        submitting={sending}
        testId="assistant-chat-input"
        submitTestId="assistant-chat-send-btn"
        submitLabel={sending ? '规划中...' : '发送给助理'}
        placeholder={
          anchorNode
            ? `基于「${anchorNode.title}」描述下一步分支、并行或等待规划...`
            : '告诉助理你想如何拆解、调整分支或评估风险...'
        }
        leftSlot={
          <span className="muted" style={{ fontSize: 11 }}>
            branchAssist={activeCase.branchAssist} · 删改={activeCase.settings.topologyEditAssist ?? 'off'}
          </span>
        }
      />
    </div>
  );
}
