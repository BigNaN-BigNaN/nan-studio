import type { Attachment, EngineId, StreamFrame, Transcript, TurnRecord } from '@nan-studio/protocol';
import type { ReactNode, RefObject } from 'react';
import type { FetchBlobFn } from '../common/BlobImage.js';
import { PromptComposer } from '../common/PromptComposer.js';
import type { OrchestratorTurnOutcome } from './AssistantTurn.js';
import { ConversationTranscript } from './ConversationTranscript.js';
import type { DecisionSubmitMeta } from './DecisionCard.js';

export interface ConversationPanelProps {
  readonly sessionKey: string;
  readonly turns: readonly TurnRecord[];
  readonly waitingTurnId?: TurnRecord['turnId'] | null | undefined;
  readonly transcripts: Readonly<Record<string, Transcript>>;
  readonly liveFrames: Readonly<Record<string, readonly StreamFrame[]>>;
  readonly inputTexts: Readonly<Record<string, string>>;
  readonly engine?: EngineId;
  readonly aliases?: Readonly<Record<string, string>>;
  readonly emptyHint?: string;
  readonly emptyFallback?: ReactNode;
  readonly parseOrchestratorOutput?: boolean;
  readonly orchestratorTurnErrors?: Readonly<Record<string, string>>;
  readonly orchestratorTurnOutcomes?: Readonly<Record<string, OrchestratorTurnOutcome>>;
  readonly pinSignal?: number;
  readonly getBlobUrl?: (sha256: string) => string;
  readonly fetchBlob?: FetchBlobFn;
  readonly onQuickReply?: (text: string, meta?: DecisionSubmitMeta) => void | Promise<void>;
  readonly onExtractTurnMaterial?: (turn: TurnRecord) => Promise<boolean> | boolean;

  readonly transcriptFooter?: ReactNode;
  readonly focusFooter?: ReactNode;
  readonly focusTurnId?: string | undefined;
  readonly topSlot?: ReactNode;
  readonly statusSlot?: ReactNode;
  readonly bottomSlot?: ReactNode;

  readonly composer?: {
    readonly instructions?: boolean | readonly import('@nan-studio/protocol').ResolvedAssetItem[];
    /** Identifies the conversation, so an upload still running after a switch lands in the right one. */
    readonly draftKey?: string;
    readonly value: string;
    readonly onChange: (value: string) => void;
    readonly attachments: readonly Attachment[];
    readonly onChangeAttachments: (next: readonly Attachment[]) => void;
    readonly onSubmit?: () => void | Promise<void>;
    readonly onStop?: () => void | Promise<void>;
    readonly isRunning?: boolean;
    readonly isStopping?: boolean;
    readonly allowImages?: boolean;
    readonly imageCapabilityNote?: string;
    readonly placeholder?: string;
    readonly rows?: number;
    readonly disabled?: boolean;
    readonly submitting?: boolean;
    readonly submitLabel?: string;
    readonly submitDisabled?: boolean;
    readonly stopLabel?: string;
    readonly stoppingLabel?: string;
    readonly leftSlot?: ReactNode;
    readonly rightSlot?: ReactNode;
    readonly textareaRef?: RefObject<HTMLTextAreaElement | null>;
    readonly testId?: string;
    readonly submitTestId?: string;
    readonly stopTestId?: string;
    readonly className?: string;
  };
  readonly className?: string;
}

/**
 * Unified conversation panel unifying compact transcript, single scroll container,
 * status/banner slots, and run-aware PromptComposer (Send <-> Stop).
 */
export function ConversationPanel({
  sessionKey,
  turns,
  waitingTurnId,
  transcripts,
  liveFrames,
  inputTexts,
  engine,
  aliases,
  emptyHint,
  emptyFallback,
  parseOrchestratorOutput = false,
  orchestratorTurnErrors,
  orchestratorTurnOutcomes,
  pinSignal = 0,
  getBlobUrl,
  fetchBlob,
  onQuickReply,
  onExtractTurnMaterial,
  transcriptFooter,
  focusFooter,
  focusTurnId,
  topSlot,
  statusSlot,
  bottomSlot,
  composer,
  className,
}: ConversationPanelProps) {
  const showTranscript = turns.length > 0 || !emptyFallback;

  return (
    <div className={`ns-conv-panel${className ? ` ${className}` : ''}`}>
      {topSlot}

      <div className="ns-conv-panel-body">
        {showTranscript && engine ? (
          <ConversationTranscript
            footer={transcriptFooter}
            focusFooter={focusFooter}
            focusTurnId={focusTurnId}
            sessionKey={sessionKey}
            turns={turns}
            waitingTurnId={waitingTurnId}
            transcripts={transcripts}
            liveFrames={liveFrames}
            inputTexts={inputTexts}
            engine={engine}
            compact
            pinSignal={pinSignal}
            {...(aliases ? { aliases } : {})}
            {...(emptyHint ? { emptyHint } : {})}
            {...(parseOrchestratorOutput ? { parseOrchestratorOutput: true } : {})}
            {...(orchestratorTurnErrors ? { orchestratorTurnErrors } : {})}
            {...(orchestratorTurnOutcomes ? { orchestratorTurnOutcomes } : {})}
            {...(getBlobUrl ? { getBlobUrl } : {})}
            {...(fetchBlob ? { fetchBlob } : {})}
            {...(onQuickReply ? { onQuickReply } : {})}
            {...(onExtractTurnMaterial ? { onExtractTurnMaterial } : {})}
          />
        ) : (
          <div className="ns-conv-root is-compact">
            <div className="ns-conv-scroll">{emptyFallback}</div>
          </div>
        )}
      </div>

      {statusSlot}

      {composer && (
        <PromptComposer
          key={composer.draftKey}
          instructions={composer.instructions ?? false}
          variant="compact"
          value={composer.value}
          onChange={composer.onChange}
          attachments={composer.attachments}
          onChangeAttachments={composer.onChangeAttachments}
          {...(composer.onSubmit ? { onSubmit: composer.onSubmit } : {})}
          {...(composer.onStop ? { onStop: composer.onStop } : {})}
          {...(composer.isRunning !== undefined ? { isRunning: composer.isRunning } : {})}
          {...(composer.isStopping !== undefined ? { isStopping: composer.isStopping } : {})}
          {...(composer.allowImages !== undefined ? { allowImages: composer.allowImages } : {})}
          {...(composer.imageCapabilityNote !== undefined
            ? { imageCapabilityNote: composer.imageCapabilityNote }
            : {})}
          {...(composer.placeholder !== undefined ? { placeholder: composer.placeholder } : {})}
          {...(composer.rows !== undefined ? { rows: composer.rows } : {})}
          {...(composer.disabled !== undefined ? { disabled: composer.disabled } : {})}
          {...(composer.submitting !== undefined ? { submitting: composer.submitting } : {})}
          {...(composer.submitLabel !== undefined ? { submitLabel: composer.submitLabel } : {})}
          {...(composer.submitDisabled !== undefined ? { submitDisabled: composer.submitDisabled } : {})}
          {...(composer.stopLabel !== undefined ? { stopLabel: composer.stopLabel } : {})}
          {...(composer.stoppingLabel !== undefined ? { stoppingLabel: composer.stoppingLabel } : {})}
          {...(composer.leftSlot !== undefined ? { leftSlot: composer.leftSlot } : {})}
          {...(composer.rightSlot !== undefined ? { rightSlot: composer.rightSlot } : {})}
          {...(composer.textareaRef !== undefined ? { textareaRef: composer.textareaRef } : {})}
          {...(composer.testId !== undefined ? { testId: composer.testId } : {})}
          {...(composer.submitTestId !== undefined ? { submitTestId: composer.submitTestId } : {})}
          {...(composer.stopTestId !== undefined ? { stopTestId: composer.stopTestId } : {})}
          {...(composer.className !== undefined ? { className: composer.className } : {})}
        />
      )}

      {bottomSlot}
    </div>
  );
}
