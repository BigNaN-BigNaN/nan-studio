import {
  expandDynamicPromptRefs,
  findDynamicPromptRefs,
  type RelaySettings,
  type ResolvedAssetItem,
  serializeDynamicPromptRef,
  tokenizeAgentPrompt,
} from '@nan-studio/protocol';
import {
  type ClipboardEvent,
  forwardRef,
  type KeyboardEvent,
  type RefObject,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import {
  PromptCapsuleEditor,
  type PromptCapsuleEditorHandle,
  type PromptRefClickPayload,
} from '../assets/PromptCapsuleEditor.js';
import { PromptInsertModal } from '../assets/PromptInsertModal.js';

export function relayInstruction(value: RelaySettings) {
  return value.asset ? serializeDynamicPromptRef(value.prompt) : value.prompt;
}
export function instructionSummary(text: string) {
  if (!text.includes('{{prompt:')) return text;
  const refs = findDynamicPromptRefs(text);
  let result = '',
    last = 0;
  for (const token of refs) {
    result += text.slice(last, token.start) + '「' + (token.ref || '提示词') + '」';
    last = token.end;
  }
  return result + text.slice(last);
}
export function instructionAssets(assets: readonly ResolvedAssetItem[]) {
  return assets
    .filter((a) => a.kind === 'prompts' && a.status !== 'invalid' && a.content.trim())
    .map((a) => ({
      id: a.id,
      title: String(a.meta?.['name'] || a.meta?.['title'] || a.id),
      content: a.content,
      layer: a.layer,
    }));
}

export function invalidInstruction(value: string, assets: readonly ResolvedAssetItem[]) {
  return (
    !value.trim() ||
    (value.includes('{{prompt:') && !expandDynamicPromptRefs(value, instructionAssets(assets)).ok)
  );
}
export type InstructionHandle = { insert: () => void };
type Props = {
  assets: readonly ResolvedAssetItem[];
  value: string;
  onChange: (value: string) => void;
  placeholder?: string | undefined;
  rows?: number;
  testId?: string | undefined;
  ariaLabel?: string | undefined;
  textareaRef?: RefObject<HTMLTextAreaElement | null>;
  disabled?: boolean;
  onPaste?: (e: ClipboardEvent<HTMLElement>) => void;
  onKeyDown?: (e: KeyboardEvent<HTMLElement>) => void;
  compact?: boolean;
  flow?: boolean;
};

export const InstructionEditor = forwardRef<InstructionHandle, Props>(function InstructionEditor(
  {
    value,
    onChange,
    assets,
    placeholder = '输入任务指令，可插入提示词…',
    rows = 2,
    testId,
    ariaLabel,
    textareaRef,
    disabled = false,
    onPaste,
    onKeyDown,
    compact = false,
    flow = false,
  },
  ref,
) {
  const own = useRef<HTMLTextAreaElement>(null);
  const area = textareaRef ?? own;
  const box = useRef<HTMLDivElement>(null);
  const editor = useRef<PromptCapsuleEditorHandle>(null);
  const [picker, setPicker] = useState<PromptRefClickPayload | 'insert'>();
  const options = useMemo(() => instructionAssets(assets), [assets]);
  const tokens = findDynamicPromptRefs(value);
  const hasPills = (v: string) =>
    flow
      ? tokenizeAgentPrompt(v, 'flow').some((t) => t.kind !== 'text')
      : findDynamicPromptRefs(v).length > 0;
  const preview = tokens.length ? expandDynamicPromptRefs(value, options) : undefined;
  const open = () => setPicker('insert');
  useImperativeHandle(ref, () => ({ insert: open }));
  const editing = picker && picker !== 'insert' ? picker : undefined;
  const insertedIndex = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (picker || !value || insertedIndex.current === null) return;
    editor.current?.focusAfterToken(insertedIndex.current);
    insertedIndex.current = null;
  }, [value, picker]);
  function apply(token: string) {
    const existing = editing && tokens[editing.occurrenceIndex];
    if (!existing && editor.current) {
      editor.current.insertToken(token);
    } else {
      const el = area.current;
      const start = existing?.start ?? el?.selectionStart ?? value.length;
      const end = existing?.end ?? el?.selectionEnd ?? start;
      const before = value.slice(0, start);
      insertedIndex.current = tokenizeAgentPrompt(before, flow ? 'flow' : 'agent').filter(
        (t) => t.kind !== 'text',
      ).length;
      onChange(before + token + value.slice(end));
    }
    setPicker(undefined);
  }
  return (
    <div className={'instruction-editor' + (compact ? ' compact' : '')} ref={box}>
      {hasPills(value) ? (
        <fieldset inert={disabled} onPaste={onPaste} onKeyDown={onKeyDown}>
          <PromptCapsuleEditor
            mode={flow ? 'flow' : 'agent'}
            ref={editor}
            value={value}
            onChange={(next) => {
              onChange(next);
              if (!hasPills(next)) requestAnimationFrame(() => area.current?.focus());
            }}
            ariaLabel={ariaLabel}
            promptOptions={options}
            minHeight={rows * 22}
            placeholder={placeholder}
            {...(testId ? { testId } : {})}
            onClickPromptRef={setPicker}
          />
        </fieldset>
      ) : (
        <textarea
          className={compact ? 'ns-composer-textarea' : undefined}
          ref={area}
          data-testid={testId}
          aria-label={ariaLabel}
          rows={rows}
          style={{ minHeight: `min(${rows}lh, 40vh)` }}
          placeholder={placeholder}
          disabled={disabled}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onPaste={onPaste}
          onKeyDown={onKeyDown}
        />
      )}
      {!compact && (
        <div className="row">
          <button className="instruction-add" type="button" disabled={disabled} onClick={open}>
            ＋ 提示词
          </button>
          {flow && (
            <>
              <button type="button" className="instruction-add" onClick={() => apply('{{input.goal}}')}>
                ＋ 本次目标
              </button>
              <button type="button" className="instruction-add" onClick={() => apply('{{previous}}')}>
                ＋ 上一步结果
              </button>
            </>
          )}
        </div>
      )}
      {preview && !preview.ok && <small role="alert">{preview.error.message}</small>}
      {picker &&
        createPortal(
          <PromptInsertModal
            open
            mode={editing ? 'edit' : 'insert'}
            promptOptions={options}
            {...(editing ? { initialRef: editing.ref, initialArgs: editing.args } : {})}
            onClose={() => setPicker(undefined)}
            onConfirm={apply}
          />,
          box.current?.closest('dialog[open]') ?? document.body,
        )}
    </div>
  );
});
