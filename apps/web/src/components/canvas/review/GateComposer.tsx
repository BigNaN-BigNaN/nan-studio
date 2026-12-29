import type { Attachment, NodeId } from '@nan-studio/protocol';
import { useRef, useState } from 'react';
import { PromptComposer } from '../../common/PromptComposer.js';
import { IconCheck } from '../../Icons.js';
import type { GateReviewModel } from './gateReviewModel.js';

export type GateResponse = {
  images: readonly Attachment[];
} & (
  | { type: 'node.approve'; decision?: boolean; comment?: string }
  | { type: 'node.reject'; targetNodeId: NodeId; reason: string }
);

export function GateComposer({
  review,
  busy,
  question,
  onSubmit,
}: {
  review: GateReviewModel;
  busy: boolean;
  question?: string;
  onSubmit: (response: GateResponse) => Promise<void>;
}) {
  const [text, setText] = useState('');
  const [images, setImages] = useState<readonly Attachment[]>([]);
  const [selectedOption, setSelectedOption] = useState('');
  const [showError, setShowError] = useState(false);
  const [selectedTarget, setSelectedTarget] = useState(review.defaultRejectTargetId);
  const input = useRef<HTMLTextAreaElement>(null);
  const targets = review.rejectTargets;
  const target = targets.find((t) => t.id === selectedTarget);
  const decision = question !== undefined;
  const reason = text.trim();
  const approve = (answer?: boolean) =>
    onSubmit({
      type: 'node.approve',
      images,
      ...(answer !== undefined ? { decision: answer } : {}),
      ...(reason ? { comment: reason } : {}),
    });
  const reject = () => {
    if (!target) return;
    if (!reason) {
      setShowError(true);
      input.current?.focus();
      return;
    }
    void onSubmit({ type: 'node.reject', images, reason, targetNodeId: target.id });
  };

  return (
    <div className="gate-decision-footer" data-testid="work-node-gate-panel">
      {question && <strong>{question}</strong>}
      {review.quickOptions.length > 0 && (
        <div className="gate-quick-options" data-testid="gate-quick-options">
          {review.quickOptions.map((opt) => {
            const selected = selectedOption === opt.id;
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
                onClick={() => {
                  setSelectedOption(selected ? '' : opt.id);
                  setText(selected ? '' : opt.value);
                  setShowError(false);
                }}
              >
                {opt.label}
              </button>
            );
          })}
        </div>
      )}
      <PromptComposer
        className="gate-composer"
        variant="compact"
        rows={2}
        testId="gate-feedback-input"
        textareaRef={input}
        value={text}
        disabled={busy}
        onChange={(value) => {
          setText(value);
          setSelectedOption('');
          if (value.trim()) setShowError(false);
        }}
        placeholder={
          decision
            ? '填写判断依据（可选）'
            : targets.length
              ? '填写审批意见，打回时请说明要修改的内容…'
              : '填写审批意见（可选）'
        }
        attachments={images}
        onChangeAttachments={setImages}
        showSubmitButton={false}
        topSlot={
          showError && (
            <div className="ns-composer-error" role="alert">
              请填写打回原因，让对方知道要改哪里
            </div>
          )
        }
        rightSlot={(uploading) => {
          const disabled = busy || uploading;
          return (
            <>
              {decision ? (
                <button type="button" disabled={disabled} onClick={() => void approve(false)}>
                  否
                </button>
              ) : (
                targets.length > 0 && (
                  <div className="gate-return">
                    <button
                      type="button"
                      data-testid="node-conv-gate-reject-btn"
                      disabled={disabled || !target}
                      title={target ? '打回至「' + target.name + '」' : '请选择打回目标'}
                      onClick={reject}
                    >
                      <svg
                        width="15"
                        height="15"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        aria-hidden="true"
                      >
                        <path d="M9 5 3 11l6 6M3 11h12a6 6 0 0 1 6 6v2" />
                      </svg>
                      打回修改
                    </button>
                    {targets.length > 1 && (
                      <label className="gate-target" title={'打回至「' + (target?.name ?? '请选择') + '」'}>
                        <span>{target?.name ?? '选择目标'}</span> ▾
                        <select
                          aria-label="打回目标"
                          disabled={disabled}
                          value={selectedTarget}
                          onChange={(event) => setSelectedTarget(event.target.value)}
                        >
                          {!target && <option value="">选择目标</option>}
                          {targets.map((t) => (
                            <option key={t.id} value={t.id}>
                              {t.name}
                            </option>
                          ))}
                        </select>
                      </label>
                    )}
                  </div>
                )
              )}
              <button
                type="button"
                className="btn-amber-solid"
                data-testid="node-conv-gate-approve-btn"
                disabled={disabled}
                onClick={() => void approve(decision ? true : undefined)}
              >
                <IconCheck /> {decision ? '是' : '通过'}
              </button>
            </>
          );
        }}
      />
    </div>
  );
}
