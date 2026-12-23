import type { EngineId, Part, StreamFrame, Transcript, TurnRecord } from '@nan-studio/protocol';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { FetchBlobFn } from '../common/BlobImage.js';
import { AssistantTurn, type OrchestratorTurnOutcome } from './AssistantTurn.js';
import type { DecisionSubmitMeta } from './DecisionCard.js';
import { unwrapUserReplyText } from './decisionReply.js';
import { normalizeLiveParts } from './normalizeLiveParts.js';
import { UserBubble } from './UserBubble.js';

export interface ConversationTranscriptProps {
  readonly turns: readonly TurnRecord[];
  readonly transcripts: Readonly<Record<string, Transcript>>;
  readonly liveFrames: Readonly<Record<string, readonly StreamFrame[]>>;
  readonly inputTexts: Readonly<Record<string, string>>;
  readonly engine: EngineId;
  readonly aliases?: Readonly<Record<string, string>>;
  readonly emptyHint?: string;
  readonly parseOrchestratorOutput?: boolean;
  readonly orchestratorTurnOutcomes?: Readonly<Record<string, OrchestratorTurnOutcome>>;
  readonly compact?: boolean;
  readonly getBlobUrl?: (sha256: string) => string;
  readonly fetchBlob?: FetchBlobFn;
  readonly onQuickReply?: (text: string, meta?: DecisionSubmitMeta) => void | Promise<void>;
  readonly onExtractTurnMaterial?: (turn: TurnRecord) => Promise<boolean> | boolean;
}

const PIN_RELEASE_THRESHOLD_PX = 48;
const PIN_REATTACH_THRESHOLD_PX = 16;

export function ConversationTranscript({
  turns,
  transcripts,
  liveFrames,
  inputTexts,
  engine,
  aliases,
  emptyHint = '会话已就绪，请在下方输入问题或指令开始第一轮对话（同会话后续轮次将自动续聊）。',
  parseOrchestratorOutput = false,
  orchestratorTurnOutcomes,
  compact = false,
  getBlobUrl,
  fetchBlob,
  onQuickReply,
  onExtractTurnMaterial,
}: ConversationTranscriptProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const pinnedRef = useRef(true);
  const [showScrollBottom, setShowScrollBottom] = useState(false);

  const lastTurn = turns[turns.length - 1];
  const lastTurnFramesLen = lastTurn ? (liveFrames[lastTurn.turnId]?.length ?? 0) : 0;
  const lastTurnStatus = lastTurn?.status ?? '';
  const hasLastTranscript = lastTurn ? Boolean(transcripts[lastTurn.turnId]?.parts.length) : false;

  const scrollToBottom = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    pinnedRef.current = true;
    setShowScrollBottom(false);
    el.scrollTop = el.scrollHeight;
  }, []);

  const handleScroll = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
    if (distance > PIN_RELEASE_THRESHOLD_PX) {
      pinnedRef.current = false;
      setShowScrollBottom(true);
    } else if (distance <= PIN_REATTACH_THRESHOLD_PX) {
      pinnedRef.current = true;
      setShowScrollBottom(false);
    }
  }, []);

  const scrollSignal = `${turns.length}:${lastTurnFramesLen}:${lastTurnStatus}:${hasLastTranscript ? 1 : 0}`;
  useEffect(() => {
    if (!pinnedRef.current || !scrollSignal) return;
    if (turns.length === 0 && lastTurnFramesLen === 0) return;
    const el = scrollRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, [turns.length, lastTurnFramesLen, scrollSignal]);

  return (
    <div className={`ns-conv-root${compact ? ' is-compact' : ''}`}>
      <div ref={scrollRef} className="ns-conv-scroll" data-testid="chat-messages" onScroll={handleScroll}>
        {turns.length === 0 && (
          <div className="muted" style={{ padding: 12 }}>
            {emptyHint}
          </div>
        )}

        {turns.map((turn, idx) => {
          const userText = inputTexts[turn.inputRef.sha256];
          const tr = transcripts[turn.turnId];
          const frames = liveFrames[turn.turnId] ?? [];
          const parts: readonly Part[] = tr && tr.parts.length > 0 ? tr.parts : normalizeLiveParts(frames);
          const nextTurn = idx < turns.length - 1 ? turns[idx + 1] : undefined;
          const nextUserRaw = nextTurn ? inputTexts[nextTurn.inputRef.sha256] : undefined;
          const nextUserReply = nextUserRaw !== undefined ? unwrapUserReplyText(nextUserRaw) : undefined;
          const isLatestTurn = idx === turns.length - 1;

          return (
            <div
              key={turn.turnId}
              className="ns-conv-turn"
              data-testid={`chat-turn-${turn.turnId}`}
              data-cm-type="chat-turn"
              data-cm-turn-id={turn.turnId}
            >
              <UserBubble
                index={turn.index}
                session={turn.session}
                compact={compact}
                {...(getBlobUrl ? { getBlobUrl } : {})}
                {...(fetchBlob ? { fetchBlob } : {})}
                {...(userText !== undefined ? { text: userText } : {})}
                {...(turn.images && turn.images.length > 0 ? { images: turn.images } : {})}
              />
              <AssistantTurn
                turn={turn}
                engine={engine}
                parts={parts}
                compact={compact}
                isLatestTurn={isLatestTurn}
                {...(nextUserReply !== undefined ? { nextUserReply } : {})}
                {...(onQuickReply ? { onQuickReply } : {})}
                {...(onExtractTurnMaterial ? { onExtractTurnMaterial } : {})}
                {...(aliases ? { aliases } : {})}
                {...(parseOrchestratorOutput ? { parseOrchestratorOutput: true } : {})}
                {...(orchestratorTurnOutcomes?.[turn.turnId]
                  ? { orchestratorTurnOutcome: orchestratorTurnOutcomes[turn.turnId] }
                  : {})}
              />
            </div>
          );
        })}
      </div>

      {showScrollBottom && (
        <button
          type="button"
          className="ns-conv-scroll-bottom-btn"
          data-testid="conv-scroll-bottom-btn"
          onClick={scrollToBottom}
        >
          回到底部
        </button>
      )}
    </div>
  );
}
