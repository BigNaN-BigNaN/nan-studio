import type { PromptAssetLike } from '@nan-studio/protocol';
import {
  ASSISTANT_SLOT_META,
  buildAgentPromptPreviewSegments,
  extractPromptPlaceholders,
  resolvePromptAssetById,
  tokenizeAgentPrompt,
  tokenizePromptAsset,
  validatePromptFormatArgs,
} from '@nan-studio/protocol';
import {
  Fragment,
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
} from 'react';
import { LAYER_SHORT } from './assetFormatters.js';

export interface PromptRefClickPayload {
  readonly raw: string;
  readonly ref: string;
  readonly args: readonly string[];
  readonly parseError?: string;
  readonly occurrenceIndex: number;
}

export interface PlaceholderClickPayload {
  readonly raw: string;
  readonly index: number;
  readonly label: string;
}

export interface PromptCapsuleEditorHandle {
  insertToken(rawToken: string): void;
  focus(): void;
  focusAfterToken(index: number): void;
}

export interface PromptCapsuleEditorProps {
  readonly mode: 'agent' | 'assistant' | 'prompt_asset' | 'flow';
  readonly value: string;
  readonly onChange: (nextValue: string) => void;
  readonly promptOptions?: readonly PromptAssetLike[];
  readonly workspaceTitle?: string;
  readonly placeholder?: string;
  readonly minHeight?: number;
  readonly testId?: string;
  readonly ariaLabel?: string | undefined;
  readonly onClickPromptRef?: (payload: PromptRefClickPayload) => void;
  readonly onClickPlaceholder?: (payload: PlaceholderClickPayload) => void;
}

interface PillDescriptor {
  readonly kind: 'var' | 'prompt_ref' | 'placeholder';
  readonly raw: string;
  readonly label: string;
  readonly meta?: string;
  readonly title: string;
  readonly variant: 'var' | 'prompt' | 'slot' | 'error';
  readonly clickable: boolean;
  readonly occurrenceIndex: number;
}

function buildAgentPillDescriptor(
  token: ReturnType<typeof tokenizeAgentPrompt>[number],
  promptOptions: readonly PromptAssetLike[],
  workspaceTitle: string | undefined,
  occIndex: number,
): PillDescriptor | null {
  if (token.kind === 'var') {
    const isWs = token.varKey === 'workspace.path';
    return {
      kind: 'var',
      raw: token.raw,
      label:
        ASSISTANT_SLOT_META.find((s) => `context.${s.key}` === token.varKey)?.label ??
        (isWs
          ? '当前工作区'
          : token.varKey === 'input'
            ? '用户输入'
            : token.varKey === 'input.goal'
              ? '本次目标'
              : token.varKey === 'previous'
                ? '上一步结果'
                : token.varKey),
      ...(isWs && workspaceTitle ? { meta: workspaceTitle } : {}),
      title: token.raw,
      variant: 'var',
      clickable: false,
      occurrenceIndex: occIndex,
    };
  }
  if (token.kind === 'prompt_ref') {
    if (token.parseError) {
      return {
        kind: 'prompt_ref',
        raw: token.raw,
        label: token.ref || '无效 Prompt',
        meta: '格式错误',
        title: `${token.parseError}（点击修复）`,
        variant: 'error',
        clickable: true,
        occurrenceIndex: occIndex,
      };
    }
    const found = resolvePromptAssetById(token.ref, promptOptions);
    if (!found) {
      return {
        kind: 'prompt_ref',
        raw: token.raw,
        label: token.ref,
        meta: '未找到',
        title: `找不到 Prompt 资产「${token.ref}」（点击重新绑定）`,
        variant: 'error',
        clickable: true,
        occurrenceIndex: occIndex,
      };
    }
    const check = validatePromptFormatArgs(found.content, token.args);
    if (!check.ok) {
      return {
        kind: 'prompt_ref',
        raw: token.raw,
        label: found.title,
        meta: `${check.actual}/${check.expected}`,
        title: `${check.error}（点击编辑参数）`,
        variant: 'error',
        clickable: true,
        occurrenceIndex: occIndex,
      };
    }
    const meta =
      check.expected > 0 ? `${check.expected}参` : found.layer ? LAYER_SHORT[found.layer] : undefined;
    return {
      kind: 'prompt_ref',
      raw: token.raw,
      label: found.title,
      ...(meta ? { meta } : {}),
      title: `动态引用「${found.title}」\n点击修改参数`,
      variant: 'prompt',
      clickable: true,
      occurrenceIndex: occIndex,
    };
  }
  return null;
}

function createPillDomNode(desc: PillDescriptor): HTMLSpanElement {
  const pill = document.createElement('span');
  pill.className = 'nan-capsule-pill';
  pill.setAttribute('contenteditable', 'false');
  pill.setAttribute('data-token-raw', desc.raw);
  pill.setAttribute('data-token-kind', desc.kind);
  pill.setAttribute('data-token-occ', String(desc.occurrenceIndex));
  pill.setAttribute('data-variant', desc.variant);
  if (desc.clickable) pill.setAttribute('data-clickable', 'true');
  pill.title = desc.title;

  const textEl = document.createElement('span');
  textEl.className = 'nan-capsule-pill-text';
  textEl.textContent = desc.label;
  pill.appendChild(textEl);

  if (desc.meta) {
    const metaEl = document.createElement('span');
    metaEl.className = 'nan-capsule-pill-meta';
    metaEl.textContent = desc.meta;
    pill.appendChild(metaEl);
  }

  const delBtn = document.createElement('span');
  delBtn.setAttribute('role', 'button');
  delBtn.className = 'nan-capsule-pill-del';
  delBtn.setAttribute('data-pill-del', '1');
  delBtn.setAttribute('aria-label', `移除 ${desc.label}`);
  delBtn.title = '移除';
  delBtn.textContent = '×';
  pill.appendChild(delBtn);

  return pill;
}

function appendTextLines(parent: DocumentFragment | HTMLElement, text: string): void {
  const parts = text.split('\n');
  for (let i = 0; i < parts.length; i++) {
    if (i > 0) parent.appendChild(document.createElement('br'));
    const part = parts[i];
    if (part) parent.appendChild(document.createTextNode(part));
  }
}

function buildFragmentFromValue(
  mode: 'agent' | 'assistant' | 'prompt_asset' | 'flow',
  value: string,
  promptOptions: readonly PromptAssetLike[],
  workspaceTitle: string | undefined,
): DocumentFragment {
  const frag = document.createDocumentFragment();
  if (!value) return frag;

  if (mode !== 'prompt_asset') {
    let refOcc = 0;
    for (const tok of tokenizeAgentPrompt(value, mode)) {
      if (tok.kind === 'text') {
        appendTextLines(frag, tok.text);
      } else {
        const occ = tok.kind === 'prompt_ref' ? refOcc++ : 0;
        const desc = buildAgentPillDescriptor(tok, promptOptions, workspaceTitle, occ);
        if (desc) frag.appendChild(createPillDomNode(desc));
      }
    }
  } else {
    for (const tok of tokenizePromptAsset(value)) {
      if (tok.kind === 'text') {
        appendTextLines(frag, tok.text);
      } else {
        const desc: PillDescriptor = {
          kind: 'placeholder',
          raw: tok.raw,
          label: tok.label ? `#${tok.index + 1} ${tok.label}` : `#${tok.index + 1} 空槽`,
          title: `第 ${tok.index + 1} 个占位符 (${tok.raw})，点击重命名`,
          variant: 'slot',
          clickable: true,
          occurrenceIndex: tok.index,
        };
        frag.appendChild(createPillDomNode(desc));
      }
    }
  }

  if (value.endsWith('\n')) {
    frag.appendChild(document.createElement('br'));
  }
  return frag;
}

function serializeChildNodes(container: Node): string {
  let out = '';
  const children = Array.from(container.childNodes);
  for (let i = 0; i < children.length; i++) {
    const node = children[i]!;
    if (node.nodeType === Node.TEXT_NODE) {
      out += (node.textContent || '').replace(/\u200B/g, '');
      continue;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) continue;
    const el = node as HTMLElement;
    const raw = el.getAttribute('data-token-raw');
    if (raw !== null) {
      out += raw;
      continue;
    }
    const tag = el.tagName.toLowerCase();
    if (tag === 'br') {
      const isTrailingSentinel =
        i === children.length - 1 &&
        children.length > 1 &&
        (children[i - 1] as HTMLElement | undefined)?.tagName?.toLowerCase() === 'br';
      if (!isTrailingSentinel) out += '\n';
      continue;
    }
    if (tag === 'div' || tag === 'p') {
      if (out.length > 0 && !out.endsWith('\n')) out += '\n';
      if (
        el.childNodes.length === 1 &&
        (el.firstChild as HTMLElement | null)?.tagName?.toLowerCase() === 'br'
      ) {
        out += '\n';
      } else {
        out += serializeChildNodes(el);
      }
      continue;
    }
    out += serializeChildNodes(el);
  }
  return out;
}

function hasUnconvertedRawTokens(
  container: HTMLElement,
  mode: 'agent' | 'assistant' | 'prompt_asset' | 'flow',
): boolean {
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  let node: Node | null = walker.nextNode();
  while (node !== null) {
    if (!node.parentElement?.closest('[data-token-raw]')) {
      const text = node.textContent || '';
      if (text.includes('{{')) {
        if (mode === 'prompt_asset') {
          if (extractPromptPlaceholders(text).length > 0) return true;
        } else if (tokenizeAgentPrompt(text, mode).some((t) => t.kind !== 'text')) {
          return true;
        }
      }
    }
    node = walker.nextNode();
  }
  return false;
}

export const PromptCapsuleEditor = forwardRef<PromptCapsuleEditorHandle, PromptCapsuleEditorProps>(
  function PromptCapsuleEditor(
    {
      mode,
      value,
      onChange,
      promptOptions = [],
      workspaceTitle,
      placeholder,
      minHeight = 160,
      testId,
      ariaLabel,
      onClickPromptRef,
      onClickPlaceholder,
    },
    ref,
  ) {
    const editorRef = useRef<HTMLDivElement | null>(null);
    const lastSyncedRef = useRef<string | null>(null);
    const savedRangeRef = useRef<Range | null>(null);
    const composingRef = useRef(false);

    const renderDomFromValue = useCallback(
      (nextVal: string) => {
        const el = editorRef.current;
        if (!el) return;
        el.innerHTML = '';
        el.appendChild(buildFragmentFromValue(mode, nextVal, promptOptions, workspaceTitle));
        lastSyncedRef.current = nextVal;
      },
      [mode, promptOptions, workspaceTitle],
    );

    useLayoutEffect(() => {
      if (lastSyncedRef.current !== value) {
        renderDomFromValue(value);
      }
    }, [value, renderDomFromValue]);

    const captureSelection = useCallback(() => {
      const el = editorRef.current;
      const sel = window.getSelection();
      if (!el || !sel || sel.rangeCount === 0) return;
      const range = sel.getRangeAt(0);
      if (el.contains(range.commonAncestorContainer)) {
        savedRangeRef.current = range.cloneRange();
      }
    }, []);

    const syncFromDom = useCallback(
      (reparsePills = false) => {
        const el = editorRef.current;
        if (!el) return;
        const next = serializeChildNodes(el);
        lastSyncedRef.current = next;
        if (next !== value) onChange(next);
        if (reparsePills) renderDomFromValue(next);
      },
      [value, onChange, renderDomFromValue],
    );

    const insertNodesAtSelection = useCallback(
      (frag: DocumentFragment) => {
        const el = editorRef.current;
        if (!el) return;
        const sel = window.getSelection();
        let range = savedRangeRef.current;
        if (!range || !el.contains(range.commonAncestorContainer)) {
          if (sel && sel.rangeCount > 0 && el.contains(sel.getRangeAt(0).commonAncestorContainer)) {
            range = sel.getRangeAt(0);
          } else {
            range = document.createRange();
            range.selectNodeContents(el);
            range.collapse(false);
          }
        }
        el.focus();
        range.deleteContents();
        const lastInserted = frag.lastChild;
        range.insertNode(frag);
        if (lastInserted) {
          const after = document.createRange();
          after.setStartAfter(lastInserted);
          after.collapse(true);
          sel?.removeAllRanges();
          sel?.addRange(after);
          savedRangeRef.current = after.cloneRange();
        }
        syncFromDom(mode === 'prompt_asset');
      },
      [mode, syncFromDom],
    );

    useImperativeHandle(
      ref,
      () => ({
        insertToken(rawToken: string) {
          const frag = buildFragmentFromValue(mode, rawToken, promptOptions, workspaceTitle);
          insertNodesAtSelection(frag);
        },
        focusAfterToken(index) {
          const el = editorRef.current;
          const pill = el?.querySelectorAll('[data-token-raw]')[index];
          if (!el || !pill) return;
          el.focus();
          const range = document.createRange();
          range.setStartAfter(pill);
          range.collapse(true);
          const selection = window.getSelection();
          selection?.removeAllRanges();
          selection?.addRange(range);
          savedRangeRef.current = range.cloneRange();
        },
        focus() {
          editorRef.current?.focus();
        },
      }),
      [mode, promptOptions, workspaceTitle, insertNodesAtSelection],
    );

    const handleBlur = () => {
      captureSelection();
      const el = editorRef.current;
      if (!el) return;
      const next = serializeChildNodes(el);
      lastSyncedRef.current = next;
      if (next !== value) onChange(next);
      if (hasUnconvertedRawTokens(el, mode)) {
        renderDomFromValue(next);
      }
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (composingRef.current) return;
      if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        const br = document.createElement('br');
        const frag = document.createDocumentFragment();
        frag.appendChild(br);
        const el = editorRef.current;
        const sel = window.getSelection();
        if (el && sel && sel.rangeCount > 0) {
          const range = sel.getRangeAt(0);
          const endRange = document.createRange();
          endRange.selectNodeContents(el);
          endRange.collapse(false);
          if (range.compareBoundaryPoints(Range.END_TO_END, endRange) === 0) {
            frag.appendChild(document.createElement('br'));
          }
        }
        insertNodesAtSelection(frag);
      }
    };

    const handleCopyOrCut = (e: ClipboardEvent, isCut: boolean) => {
      const sel = window.getSelection();
      if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return;
      const range = sel.getRangeAt(0);
      const plain = serializeChildNodes(range.cloneContents());
      e.preventDefault();
      e.clipboardData?.setData('text/plain', plain);
      if (isCut) {
        range.deleteContents();
        syncFromDom(mode === 'prompt_asset');
      }
    };

    const handlePaste = (e: ClipboardEvent) => {
      e.preventDefault();
      const text = (e.clipboardData?.getData('text/plain') || '').replace(/\r\n/g, '\n');
      if (!text) return;
      const frag = buildFragmentFromValue(mode, text, promptOptions, workspaceTitle);
      insertNodesAtSelection(frag);
    };

    const handleMouseDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (!target) return;
      const delBtn = target.closest<HTMLElement>('[data-pill-del="1"]');
      if (delBtn) {
        e.preventDefault();
        e.stopPropagation();
        delBtn.closest<HTMLElement>('span.nan-capsule-pill')?.remove();
        syncFromDom(mode === 'prompt_asset');
        return;
      }
      const pill = target.closest<HTMLElement>('span.nan-capsule-pill[data-clickable="true"]');
      if (!pill) return;
      e.preventDefault();
      e.stopPropagation();
      const kind = pill.getAttribute('data-token-kind');
      const raw = pill.getAttribute('data-token-raw') || '';
      const occ =
        kind === 'prompt_ref' && editorRef.current
          ? Array.from(editorRef.current.querySelectorAll('[data-token-kind="prompt_ref"]')).indexOf(pill)
          : Number(pill.getAttribute('data-token-occ') || '0');
      if (kind === 'prompt_ref' && onClickPromptRef) {
        const tok = tokenizeAgentPrompt(raw, 'agent').find((t) => t.kind === 'prompt_ref');
        if (tok && tok.kind === 'prompt_ref') {
          onClickPromptRef({
            raw: tok.raw,
            ref: tok.ref,
            args: tok.args,
            ...(tok.parseError ? { parseError: tok.parseError } : {}),
            occurrenceIndex: occ,
          });
        }
      } else if (kind === 'placeholder' && onClickPlaceholder) {
        const slot = extractPromptPlaceholders(raw)[0];
        onClickPlaceholder({ raw, index: occ, label: slot?.label ?? '' });
      }
    };

    const handlersRef = useRef({
      onInput: () => {
        if (!composingRef.current) {
          syncFromDom(false);
          captureSelection();
        }
      },
      onBlur: handleBlur,
      onCaptureSelection: captureSelection,
      onMouseDown: handleMouseDown,
      onKeyDown: handleKeyDown,
      onCopy: (e: ClipboardEvent) => handleCopyOrCut(e, false),
      onCut: (e: ClipboardEvent) => handleCopyOrCut(e, true),
      onPaste: handlePaste,
      onCompositionStart: () => {
        composingRef.current = true;
      },
      onCompositionEnd: () => {
        composingRef.current = false;
        syncFromDom(false);
      },
    });
    handlersRef.current = {
      onInput: () => {
        if (!composingRef.current) {
          syncFromDom(false);
          captureSelection();
        }
      },
      onBlur: handleBlur,
      onCaptureSelection: captureSelection,
      onMouseDown: handleMouseDown,
      onKeyDown: handleKeyDown,
      onCopy: (e: ClipboardEvent) => handleCopyOrCut(e, false),
      onCut: (e: ClipboardEvent) => handleCopyOrCut(e, true),
      onPaste: handlePaste,
      onCompositionStart: () => {
        composingRef.current = true;
      },
      onCompositionEnd: () => {
        composingRef.current = false;
        syncFromDom(false);
      },
    };

    useEffect(() => {
      const el = editorRef.current;
      if (!el) return;
      const onInput = () => handlersRef.current.onInput();
      const onBlur = () => handlersRef.current.onBlur();
      const onCapture = () => handlersRef.current.onCaptureSelection();
      const onMouseDown = (e: MouseEvent) => handlersRef.current.onMouseDown(e);
      const onKeyDown = (e: KeyboardEvent) => handlersRef.current.onKeyDown(e);
      const onCopy = (e: ClipboardEvent) => handlersRef.current.onCopy(e);
      const onCut = (e: ClipboardEvent) => handlersRef.current.onCut(e);
      const onPaste = (e: ClipboardEvent) => handlersRef.current.onPaste(e);
      const onCompStart = () => handlersRef.current.onCompositionStart();
      const onCompEnd = () => handlersRef.current.onCompositionEnd();
      el.addEventListener('input', onInput);
      el.addEventListener('blur', onBlur);
      el.addEventListener('keyup', onCapture);
      el.addEventListener('mouseup', onCapture);
      el.addEventListener('mousedown', onMouseDown);
      el.addEventListener('keydown', onKeyDown);
      el.addEventListener('copy', onCopy);
      el.addEventListener('cut', onCut);
      el.addEventListener('paste', onPaste);
      el.addEventListener('compositionstart', onCompStart);
      el.addEventListener('compositionend', onCompEnd);
      return () => {
        el.removeEventListener('input', onInput);
        el.removeEventListener('blur', onBlur);
        el.removeEventListener('keyup', onCapture);
        el.removeEventListener('mouseup', onCapture);
        el.removeEventListener('mousedown', onMouseDown);
        el.removeEventListener('keydown', onKeyDown);
        el.removeEventListener('copy', onCopy);
        el.removeEventListener('cut', onCut);
        el.removeEventListener('paste', onPaste);
        el.removeEventListener('compositionstart', onCompStart);
        el.removeEventListener('compositionend', onCompEnd);
      };
    }, []);

    return (
      <div className="nan-capsule-editor-wrap">
        {!value && placeholder && (
          <div className="nan-capsule-editor-placeholder" aria-hidden="true">
            {placeholder}
          </div>
        )}
        <div
          ref={editorRef}
          data-testid={testId}
          {...(ariaLabel
            ? { role: 'textbox', 'aria-label': ariaLabel, 'aria-multiline': true, tabIndex: 0 }
            : {})}
          className="nan-capsule-editor"
          style={{ minHeight }}
          contentEditable
          suppressContentEditableWarning
          spellCheck={false}
        />
      </div>
    );
  },
);

export function AgentPromptPreview({
  template,
  promptOptions,
  workspacePath,
  workspaceTitle,
}: {
  readonly template: string;
  readonly promptOptions: readonly PromptAssetLike[];
  readonly workspacePath?: string;
  readonly workspaceTitle?: string;
}) {
  const segments = useMemo(
    () => buildAgentPromptPreviewSegments(template || '', promptOptions, workspacePath, 'agent'),
    [template, promptOptions, workspacePath],
  );

  return (
    <div className="nan-capsule-preview" data-testid="agent-prompt-expanded-preview">
      {segments.map((seg, idx) => {
        const key = `${seg.kind}-${idx}`;
        if (seg.kind === 'text') return <Fragment key={key}>{seg.text}</Fragment>;
        if (seg.kind === 'var') {
          const isWs = seg.varKey === 'workspace.path';
          return (
            <span key={key} className="nan-capsule-pill" data-variant="var" title={seg.raw}>
              <span className="nan-capsule-pill-text">
                {isWs ? '当前工作区' : seg.varKey === 'input' ? '用户输入' : seg.varKey}
              </span>
              {isWs && (workspaceTitle || seg.resolvedValue) && (
                <span className="nan-capsule-pill-meta">{workspaceTitle || seg.resolvedValue}</span>
              )}
            </span>
          );
        }
        if (seg.kind === 'arg') {
          return (
            <span
              key={key}
              className="nan-capsule-pill"
              data-variant="arg"
              data-empty={seg.value === '' ? 'true' : 'false'}
              title={`参数 #${seg.index + 1} (${seg.label})`}
            >
              <span className="nan-capsule-pill-text">
                {seg.value === '' ? `${seg.label}: 空` : seg.value}
              </span>
            </span>
          );
        }
        return (
          <span key={key} className="nan-capsule-pill" data-variant="error" title={seg.raw}>
            <span className="nan-capsule-pill-text">⚠ {seg.message}</span>
          </span>
        );
      })}
    </div>
  );
}

export function PromptAssetPreview({ content }: { readonly content: string }) {
  const tokens = useMemo(() => tokenizePromptAsset(content || ''), [content]);
  if (!content.trim()) {
    return <div className="nan-capsule-preview muted">（空提示词）</div>;
  }
  return (
    <div className="nan-capsule-preview" data-testid="prompt-slot-preview">
      {tokens.map((tok, idx) => {
        const key = `${tok.kind}-${idx}`;
        if (tok.kind === 'text') return <Fragment key={key}>{tok.text}</Fragment>;
        return (
          <span
            key={key}
            className="nan-capsule-pill"
            data-variant="slot"
            title={`第 ${tok.index + 1} 个占位符 (${tok.raw})`}
          >
            <span className="nan-capsule-pill-text">
              {tok.label ? `#${tok.index + 1} ${tok.label}` : `#${tok.index + 1} 空槽`}
            </span>
          </span>
        );
      })}
    </div>
  );
}
