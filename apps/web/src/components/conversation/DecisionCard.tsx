import type { AssistantDecisionOption, AssistantDecisionQuestion } from '@nan-studio/protocol';
import { type KeyboardEvent, useState } from 'react';
import {
  formatDecisionReply,
  getDecisionSubmitLabel,
  isMultiOptionChosenFromReply,
  isSingleOptionChosenFromReply,
  parseDecisionReply,
} from './decisionReply.js';

export interface DecisionCardRequest {
  readonly prompt: string;
  readonly options?: readonly AssistantDecisionOption[];
  readonly questions?: readonly AssistantDecisionQuestion[];
}

export interface DecisionSubmitMeta {
  readonly selectedValues?: readonly string[];
}

export interface DecisionCardProps {
  readonly request: DecisionCardRequest;
  readonly isActive: boolean;
  readonly nextUserReply?: string | null;
  readonly onSubmit?: (replyText: string, meta?: DecisionSubmitMeta) => void | Promise<void>;
}

function getDefaultSelectedIndex(options: readonly AssistantDecisionOption[]): number | null {
  const recIdx = options.findIndex((o) => o.recommended);
  return recIdx >= 0 ? recIdx : null;
}

export function DecisionCard({ request, isActive, nextUserReply, onSubmit }: DecisionCardProps) {
  const questions = request.questions ?? [];
  const singleOptions = questions.length > 0 ? [] : (request.options ?? []);
  const isMulti = questions.length > 0;

  const [singleChoice, setSingleChoice] = useState<number | null>(null);
  const [multiChoices, setMultiChoices] = useState<Record<string, number>>({});
  const [remark, setRemark] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const effectiveSingleIdx = singleChoice !== null ? singleChoice : getDefaultSelectedIndex(singleOptions);

  const getMultiSelectedIdx = (q: AssistantDecisionQuestion): number | null => {
    const manual = multiChoices[q.id];
    if (manual !== undefined) return manual;
    return getDefaultSelectedIndex(q.options);
  };

  const hasRemark = remark.trim().length > 0;
  const disabled = !isActive || submitting || !onSubmit;

  let multiSelectedCount = 0;
  let multiHasAnyRec = false;
  let multiAllMatchRec = true;
  if (isMulti) {
    for (const q of questions) {
      const selIdx = getMultiSelectedIdx(q);
      if (selIdx === null) {
        multiAllMatchRec = false;
      } else {
        multiSelectedCount += 1;
        const recIdx = q.options.findIndex((o) => o.recommended);
        if (recIdx >= 0) {
          multiHasAnyRec = true;
          if (selIdx !== recIdx) multiAllMatchRec = false;
        } else {
          multiAllMatchRec = false;
        }
      }
    }
  }

  const singleRecIdx = singleOptions.findIndex((o) => o.recommended);
  const singleHasAnyRec = singleRecIdx >= 0;
  const singleAllMatchRec = singleHasAnyRec && effectiveSingleIdx === singleRecIdx;

  const canSubmit = isMulti
    ? hasRemark || (questions.length > 0 && multiSelectedCount === questions.length)
    : hasRemark || effectiveSingleIdx !== null;

  const submitLabel = getDecisionSubmitLabel({
    submitting,
    totalQuestions: isMulti ? questions.length : 1,
    selectedCount: isMulti ? multiSelectedCount : effectiveSingleIdx !== null ? 1 : 0,
    hasAnyRecommended: isMulti ? multiHasAnyRec : singleHasAnyRec,
    allMatchRecommended: isMulti ? multiAllMatchRec : singleAllMatchRec,
    hasRemark,
  });

  const handleConfirm = async () => {
    if (disabled || !canSubmit || !onSubmit) return;
    const replyText = isMulti
      ? formatDecisionReply({
          multiSelections: questions
            .map((q) => {
              const idx = getMultiSelectedIdx(q);
              const opt = idx !== null ? q.options[idx] : undefined;
              return opt ? { question: q, option: opt } : null;
            })
            .filter(
              (item): item is { question: AssistantDecisionQuestion; option: AssistantDecisionOption } =>
                Boolean(item),
            ),
          remark,
        })
      : formatDecisionReply({
          singleOption: effectiveSingleIdx !== null ? (singleOptions[effectiveSingleIdx] ?? null) : null,
          remark,
        });

    if (!replyText) return;
    const selectedValues = isMulti
      ? questions
          .map((q) => {
            const idx = getMultiSelectedIdx(q);
            return idx !== null ? q.options[idx]?.value : undefined;
          })
          .filter((v): v is string => typeof v === 'string' && v.length > 0)
      : effectiveSingleIdx !== null && singleOptions[effectiveSingleIdx]?.value
        ? [singleOptions[effectiveSingleIdx]!.value!]
        : [];
    setSubmitting(true);
    try {
      await onSubmit(replyText, selectedValues.length > 0 ? { selectedValues } : undefined);
    } finally {
      setSubmitting(false);
    }
  };

  const handleRemarkKeyDown = (ev: KeyboardEvent<HTMLTextAreaElement>) => {
    if (ev.key === 'Escape') {
      ev.preventDefault();
      ev.currentTarget.blur();
      return;
    }
    if (ev.key === 'Enter' && !ev.shiftKey) {
      if (ev.nativeEvent.isComposing || ev.keyCode === 229) return;
      ev.preventDefault();
      if (!disabled && canSubmit) {
        void handleConfirm();
      }
    }
  };

  const archivedRemark =
    !isActive && nextUserReply ? parseDecisionReply(nextUserReply).remarkText.trim() : '';

  return (
    <section
      className="ns-decision-card"
      data-testid="orchestrator-decision-card"
      data-active={isActive ? 'true' : 'false'}
    >
      <div className="ns-decision-head">
        <span className="ns-decision-title">
          <span aria-hidden="true">🙋</span>
          <span>{request.prompt}</span>
        </span>
        {!isActive && <span className="ns-decision-archived-tag">已回复</span>}
      </div>

      {isMulti && (
        <div className="ns-decision-questions">
          {questions.map((q, qIdx) => {
            const selectedIdx = isActive ? getMultiSelectedIdx(q) : null;
            return (
              <div key={q.id || q.title} className="ns-decision-q">
                <div className="ns-decision-q-head">
                  <span className="ns-decision-q-title">
                    {qIdx + 1}. {q.title}
                  </span>
                  {q.detail && <span className="ns-decision-q-detail">{q.detail}</span>}
                </div>
                <div className="ns-decision-options">
                  {(() => {
                    const seenOpt = new Map<string, number>();
                    return q.options.map((opt, optIdx) => {
                      const occ = (seenOpt.get(opt.label) ?? 0) + 1;
                      seenOpt.set(opt.label, occ);
                      const isSelected = isActive && selectedIdx === optIdx;
                      const isChosen = !isActive && isMultiOptionChosenFromReply(nextUserReply, q, opt);
                      return (
                        <button
                          key={`${q.id}-${opt.label}-${occ}`}
                          type="button"
                          aria-pressed={isSelected || isChosen}
                          className="ns-decision-opt"
                          data-selected={isSelected ? 'true' : 'false'}
                          data-chosen={isChosen ? 'true' : 'false'}
                          data-recommended={opt.recommended ? 'true' : 'false'}
                          disabled={disabled}
                          onClick={() => setMultiChoices((prev) => ({ ...prev, [q.id]: optIdx }))}
                        >
                          <span className="ns-decision-radio" aria-hidden="true" />
                          <span className="ns-decision-opt-body">
                            <span className="ns-decision-opt-label-row">
                              <span className="ns-decision-opt-label">{opt.label}</span>
                              {opt.recommended && <span className="ns-decision-rec-badge">推荐</span>}
                            </span>
                            {opt.description && (
                              <span className="ns-decision-opt-desc">{opt.description}</span>
                            )}
                          </span>
                          {isChosen && <span className="ns-decision-chosen-tag">已选</span>}
                        </button>
                      );
                    });
                  })()}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {!isMulti && singleOptions.length > 0 && (
        <div className="ns-decision-options">
          {(() => {
            const seenOpt = new Map<string, number>();
            return singleOptions.map((opt, optIdx) => {
              const occ = (seenOpt.get(opt.label) ?? 0) + 1;
              seenOpt.set(opt.label, occ);
              const isSelected = isActive && effectiveSingleIdx === optIdx;
              const isChosen = !isActive && isSingleOptionChosenFromReply(nextUserReply, opt);
              return (
                <button
                  key={`${opt.label}-${occ}`}
                  type="button"
                  aria-pressed={isSelected || isChosen}
                  className="ns-decision-opt"
                  data-selected={isSelected ? 'true' : 'false'}
                  data-chosen={isChosen ? 'true' : 'false'}
                  data-recommended={opt.recommended ? 'true' : 'false'}
                  disabled={disabled}
                  onClick={() => setSingleChoice(optIdx)}
                >
                  <span className="ns-decision-radio" aria-hidden="true" />
                  <span className="ns-decision-opt-body">
                    <span className="ns-decision-opt-label-row">
                      <span className="ns-decision-opt-label">{opt.label}</span>
                      {opt.recommended && <span className="ns-decision-rec-badge">推荐</span>}
                    </span>
                    {opt.description && <span className="ns-decision-opt-desc">{opt.description}</span>}
                  </span>
                  {isChosen && <span className="ns-decision-chosen-tag">已选</span>}
                </button>
              );
            });
          })()}
        </div>
      )}

      {archivedRemark && (
        <div className="ns-decision-archived-remark">
          <span className="muted">补充备注：</span>
          <span>{archivedRemark}</span>
        </div>
      )}

      {isActive && (isMulti || singleOptions.length > 0) && (
        <div className="ns-decision-footer">
          <textarea
            className="ns-decision-remark-input"
            rows={1}
            placeholder="补充备注（可选，Enter 提交）"
            aria-label="补充备注"
            value={remark}
            disabled={disabled}
            onChange={(ev) => setRemark(ev.target.value)}
            onKeyDown={handleRemarkKeyDown}
          />
          <button
            type="button"
            className="btn-amber-solid ns-decision-submit-btn"
            data-testid="decision-submit-btn"
            disabled={disabled || !canSubmit}
            onClick={() => void handleConfirm()}
          >
            {submitLabel}
          </button>
        </div>
      )}
    </section>
  );
}
