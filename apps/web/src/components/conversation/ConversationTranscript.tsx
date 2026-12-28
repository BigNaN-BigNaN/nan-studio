import type { EngineId, Part, StreamFrame, Transcript, TurnRecord } from '@nan-studio/protocol';
import type { ReactNode } from 'react';
import type { FetchBlobFn } from '../common/BlobImage.js';
import { AssistantTurn, type OrchestratorTurnOutcome } from './AssistantTurn.js';
import type { DecisionSubmitMeta } from './DecisionCard.js';
import { unwrapUserReplyText } from './decisionReply.js';
import { TranscriptRound } from './MarkdownView.js';
import { normalizeLiveParts } from './normalizeLiveParts.js';
import { UserBubble } from './UserBubble.js';
import { useConversationScroll } from './useConversationScroll.js';

export interface ConversationTranscriptProps {
  readonly footer?: ReactNode;
  readonly focusFooter?: ReactNode;
  readonly focusTurnId?: string | undefined;
  readonly sessionKey?: string;
  readonly pinSignal?: number;
  readonly turns: readonly TurnRecord[];
  readonly waitingTurnId?: TurnRecord['turnId'] | null | undefined;
  readonly transcripts: Readonly<Record<string, Transcript>>;
  readonly liveFrames: Readonly<Record<string, readonly StreamFrame[]>>;
  readonly inputTexts: Readonly<Record<string, string>>;
  readonly engine: EngineId;
  readonly aliases?: Readonly<Record<string, string>>;
  readonly emptyHint?: string;
  readonly parseOrchestratorOutput?: boolean;
  readonly orchestratorTurnErrors?: Readonly<Record<string, string>>;
  readonly orchestratorTurnOutcomes?: Readonly<Record<string, OrchestratorTurnOutcome>>;
  readonly compact?: boolean;
  readonly getBlobUrl?: (sha256: string) => string;
  readonly fetchBlob?: FetchBlobFn;
  readonly onQuickReply?: (text: string, meta?: DecisionSubmitMeta) => void | Promise<void>;
  readonly onExtractTurnMaterial?: (turn: TurnRecord) => Promise<boolean> | boolean;
}

export function ConversationTranscript({
  footer,
  focusFooter,
  focusTurnId,
  sessionKey = 'default',
  pinSignal = 0,
  turns,
  waitingTurnId,
  transcripts,
  liveFrames,
  inputTexts,
  engine,
  aliases,
  emptyHint = '会话已就绪，请在下方输入问题或指令开始第一轮对话（同会话后续轮次将自动续聊）。',
  parseOrchestratorOutput = false,
  orchestratorTurnErrors,
  orchestratorTurnOutcomes,
  compact = false,
  getBlobUrl,
  fetchBlob,
  onQuickReply,
  onExtractTurnMaterial,
}: ConversationTranscriptProps) {
  const { scrollRef, contentRef, showScrollBottom, hasUnread, handleScroll, scrollToBottom } =
    useConversationScroll({
      sessionKey,
      turns,
      transcripts,
      liveFrames,
      pinSignal,
      focusTurnId,
    });

  return (
    <div className={`ns-conv-root${compact ? ' is-compact' : ''}`}>
      <div ref={scrollRef} className="ns-conv-scroll" data-testid="chat-messages" onScroll={handleScroll}>
        <div ref={contentRef} className="ns-conv-content">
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
                {waitingTurnId !== turn.turnId && (
                  <TranscriptRound.Provider value={idx + 1}>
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
                      {...(orchestratorTurnErrors?.[turn.turnId]
                        ? { orchestratorError: orchestratorTurnErrors[turn.turnId] }
                        : {})}
                      {...(orchestratorTurnOutcomes?.[turn.turnId]
                        ? { orchestratorTurnOutcome: orchestratorTurnOutcomes[turn.turnId] }
                        : {})}
                    />
                  </TranscriptRound.Provider>
                )}
                {turn.turnId === focusTurnId && focusFooter}
              </div>
            );
          })}
          {footer}
        </div>
      </div>

      {showScrollBottom && (
        <button
          type="button"
          className={`ns-conv-scroll-bottom-btn${hasUnread ? ' has-unread' : ''}`}
          data-testid="conv-scroll-bottom-btn"
          onClick={scrollToBottom}
        >
          {hasUnread ? '↓ 有新消息 · 回到底部' : '↓ 回到底部'}
        </button>
      )}
    </div>
  );
}
