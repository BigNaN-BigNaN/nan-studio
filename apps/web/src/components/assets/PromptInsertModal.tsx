import type { PromptAssetLike } from '@nan-studio/protocol';
import {
  extractPromptPlaceholders,
  resolvePromptAssetById,
  serializeDynamicPromptRef,
  validatePromptFormatArgs,
} from '@nan-studio/protocol';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { LAYER_SHORT } from './assetFormatters.js';
import { AgentPromptPreview } from './PromptCapsuleEditor.js';

export interface PromptInsertModalProps {
  readonly open: boolean;
  readonly mode: 'insert' | 'edit';
  readonly promptOptions: readonly PromptAssetLike[];
  readonly initialRef?: string;
  readonly initialArgs?: readonly string[];
  readonly workspacePath?: string;
  readonly workspaceTitle?: string;
  readonly onClose: () => void;
  readonly onEditAsset?: (key: string) => void;
  readonly onConvert?: () => void;
  readonly onConfirm: (serializedRef: string) => void;
}

export function PromptInsertModal({
  open,
  mode,
  promptOptions,
  initialRef,
  initialArgs,
  workspacePath,
  workspaceTitle,
  onClose,
  onEditAsset,
  onConvert,
  onConfirm,
}: PromptInsertModalProps) {
  const [picking, setPicking] = useState(mode === 'insert');
  const [query, setQuery] = useState('');
  const [selectedId, setSelectedId] = useState('');
  const [inputMode, setInputMode] = useState<'form' | 'list'>('form');
  const [args, setArgs] = useState<string[]>([]);
  const [listText, setListText] = useState('[]');

  const promptOptionsRef = useRef(promptOptions);
  promptOptionsRef.current = promptOptions;

  useLayoutEffect(() => {
    if (!open) return;
    const opts = promptOptionsRef.current;
    setQuery('');
    const matched = initialRef ? resolvePromptAssetById(initialRef, opts) : undefined;
    setPicking(mode === 'insert' || !matched);
    setSelectedId(matched?.id ?? '');
    const slots = matched ? extractPromptPlaceholders(matched.content) : [];
    const nextArgs = slots.map((_, idx) =>
      initialArgs && idx < initialArgs.length ? String(initialArgs[idx] ?? '') : '',
    );
    setArgs(nextArgs);
    setListText(JSON.stringify(initialArgs ?? nextArgs, null, 2));
    setInputMode(initialArgs && initialArgs.length !== slots.length ? 'list' : 'form');
  }, [open, initialRef, initialArgs, mode]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return promptOptions;
    return promptOptions.filter((o) => o.title.toLowerCase().includes(q) || o.id.toLowerCase().includes(q));
  }, [promptOptions, query]);

  const selectedOpt = useMemo(
    () => promptOptions.find((o) => o.id === selectedId) ?? null,
    [promptOptions, selectedId],
  );

  const slots = useMemo(
    () => (selectedOpt ? extractPromptPlaceholders(selectedOpt.content) : []),
    [selectedOpt],
  );

  const parsedList = useMemo<{
    readonly ok: boolean;
    readonly args: string[];
    readonly error?: string;
  }>(() => {
    if (inputMode === 'form') return { ok: true, args };
    try {
      const parsed: unknown = JSON.parse(listText);
      if (!Array.isArray(parsed)) {
        return { ok: false, args: [], error: '必须是 JSON 字符串数组，如 ["值1", ""]' };
      }
      return { ok: true, args: parsed.map((v) => (v === null || v === undefined ? '' : String(v))) };
    } catch (err) {
      return {
        ok: false,
        args: [],
        error: err instanceof Error ? `JSON 格式错误：${err.message}` : 'JSON 格式错误',
      };
    }
  }, [inputMode, args, listText]);

  const effectiveArgs = parsedList.ok ? parsedList.args : args;

  const validation = useMemo(() => {
    if (!selectedOpt) return { ok: false, expected: 0, actual: 0, error: '请选择一个提示词资产' };
    if (!parsedList.ok) {
      return { ok: false, expected: slots.length, actual: 0, error: parsedList.error };
    }
    return validatePromptFormatArgs(selectedOpt.content, effectiveArgs);
  }, [selectedOpt, parsedList, slots.length, effectiveArgs]);

  const previewToken = useMemo(() => {
    if (!selectedOpt || !validation.ok) return '';
    return serializeDynamicPromptRef(selectedOpt.id, effectiveArgs);
  }, [selectedOpt, validation.ok, effectiveArgs]);

  const choosing = picking || !selectedOpt;
  const unchanged =
    mode === 'edit' &&
    selectedOpt?.id === initialRef &&
    JSON.stringify(effectiveArgs) === JSON.stringify(initialArgs ?? []);
  useEffect(() => {
    if (!open) return;
    const close = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      if (picking && selectedId && mode === 'edit') setPicking(false);
      else onClose();
    };
    document.addEventListener('keydown', close, true);
    return () => document.removeEventListener('keydown', close, true);
  }, [open, onClose, picking, selectedId, mode]);
  if (!open) return null;

  return (
    <div
      className="modal-backdrop nested"
      data-testid="prompt-insert-modal"
      role="dialog"
      aria-label="提示词胶囊"
      aria-modal="true"
    >
      <button type="button" className="modal-scrim-btn" aria-label="关闭弹窗" onClick={onClose} />
      <div className="modal-dialog md prompt-detail">
        <div className="modal-header">
          <div className="modal-title-group">
            <strong className="section-title">
              {choosing ? (mode === 'edit' ? '更换提示词' : '选择提示词') : selectedOpt.title}
            </strong>
            {!choosing && selectedOpt.layer && <span className="pill">{LAYER_SHORT[selectedOpt.layer]}</span>}
          </div>
          <div className="row">
            {!choosing && (
              <button
                type="button"
                onClick={() => {
                  setQuery('');
                  setPicking(true);
                }}
              >
                更换
              </button>
            )}
            <button type="button" aria-label="关闭" onClick={onClose}>
              ×
            </button>
          </div>
        </div>
        <div className="modal-body">
          {promptOptions.length === 0 ? (
            <div className="empty-state-box">
              <strong>暂无可用的提示词资产</strong>
              <p className="muted">请先在「资产中心 → 基础资产」新建提示词资产后再插入。</p>
            </div>
          ) : choosing ? (
            <div className="col" style={{ gap: 10 }}>
              <input
                type="search"
                placeholder="搜索提示词名称或标识"
                aria-label="搜索提示词资产"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
              <div className="nan-prompt-pick-list">
                {!filtered.length && (
                  <span className="muted" style={{ padding: 16 }}>
                    没有匹配的提示词
                  </span>
                )}
                {filtered.map((opt) => {
                  const count = extractPromptPlaceholders(opt.content).length;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      data-testid={`prompt-pick-${opt.id}`}
                      className={`nan-prompt-pick-row ${opt.id === selectedId ? 'active' : ''}`}
                      onClick={() => {
                        setPicking(false);
                        if (opt.id === selectedId) return;
                        setInputMode('form');
                        setSelectedId(opt.id);
                        const nextSlots = extractPromptPlaceholders(opt.content);
                        const nextArgs = nextSlots.map((_, idx) =>
                          opt.id === initialRef ? (initialArgs?.[idx] ?? '') : '',
                        );
                        setArgs(nextArgs);
                        setListText(JSON.stringify(nextArgs, null, 2));
                      }}
                    >
                      <span className="prompt-item-name" title={opt.id}>
                        {opt.title}
                      </span>
                      <span className="muted">
                        {count > 0 ? `${count} 个参数 · ` : ''}
                        {opt.layer && LAYER_SHORT[opt.layer]}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          ) : (
            <div className="col" style={{ gap: 8 }}>
              {(slots.length > 0 || !validation.ok) && (
                <>
                  <div className="row" style={{ flexWrap: 'wrap', justifyContent: 'space-between' }}>
                    <div className="row">
                      <span className="muted">参数</span>
                      <span className={`pill ${validation.ok ? 'green' : 'red'}`}>
                        {slots.length === 0
                          ? '无需参数'
                          : validation.ok
                            ? `已对齐 ${validation.actual}/${validation.expected}`
                            : `需 ${validation.expected} 项 · 当前 ${parsedList.ok ? validation.actual : '?'}`}
                      </span>
                    </div>
                    {slots.length > 0 && (
                      <div className="nan-seg">
                        <button
                          type="button"
                          className={`nan-seg-btn ${inputMode === 'form' ? 'active' : ''}`}
                          onClick={() => {
                            if (parsedList.ok) {
                              setArgs(slots.map((_, i) => parsedList.args[i] ?? ''));
                            }
                            setInputMode('form');
                          }}
                        >
                          逐项填写
                        </button>
                        <button
                          type="button"
                          className={`nan-seg-btn ${inputMode === 'list' ? 'active' : ''}`}
                          onClick={() => {
                            setListText(JSON.stringify(args, null, 2));
                            setInputMode('list');
                          }}
                        >
                          JSON 列表
                        </button>
                      </div>
                    )}
                  </div>
                  {inputMode === 'form' ? (
                    <div className="nan-prompt-args-grid">
                      {slots.map((slot) => (
                        <label key={slot.index} className="nan-prompt-arg-row">
                          <span className="row" style={{ gap: 6 }}>
                            <span className="pill accent">#{slot.index + 1}</span>
                            <span>{slot.label || '空槽'}</span>
                          </span>
                          <input
                            data-testid={`prompt-arg-input-${slot.index}`}
                            placeholder='可留空（传 ""）'
                            value={args[slot.index] ?? ''}
                            onChange={(e) => {
                              const next = [...args];
                              next[slot.index] = e.target.value;
                              setArgs(next);
                              setListText(JSON.stringify(next, null, 2));
                            }}
                          />
                        </label>
                      ))}
                    </div>
                  ) : (
                    <textarea
                      rows={4}
                      className="mono"
                      value={listText}
                      onChange={(e) => setListText(e.target.value)}
                    />
                  )}
                  {!validation.ok && validation.error && (
                    <div className="notice-banner error">{validation.error}</div>
                  )}
                </>
              )}
              {validation.ok && previewToken && (
                <div className="col" style={{ gap: 4 }}>
                  {slots.length > 0 && <span className="muted">正文预览</span>}
                  <AgentPromptPreview
                    template={previewToken}
                    promptOptions={promptOptions}
                    {...(workspacePath ? { workspacePath } : {})}
                    {...(workspaceTitle ? { workspaceTitle } : {})}
                  />
                </div>
              )}
            </div>
          )}
        </div>

        <div className="modal-footer">
          {choosing ? (
            <>
              <span className="muted">{filtered.length} 项</span>
              <button
                type="button"
                onClick={() => (mode === 'edit' && selectedOpt ? setPicking(false) : onClose())}
              >
                {mode === 'edit' && selectedOpt ? '返回' : '取消'}
              </button>
            </>
          ) : (
            <>
              <div className="row">
                {onEditAsset && initialRef === selectedOpt?.id && initialRef && (
                  <button type="button" onClick={() => onEditAsset(initialRef)}>
                    编辑共享资产
                  </button>
                )}
                {onConvert && unchanged && validation.ok && (
                  <button type="button" onClick={onConvert}>
                    转为本处文本
                  </button>
                )}
              </div>
              <div className="row">
                <button type="button" onClick={onClose}>
                  {unchanged ? '关闭' : '取消'}
                </button>
                {!unchanged && (
                  <button
                    type="button"
                    className="btn-amber-solid"
                    data-testid="prompt-insert-confirm-btn"
                    disabled={!selectedOpt || !validation.ok}
                    onClick={() => {
                      if (selectedOpt && validation.ok) {
                        onConfirm(serializeDynamicPromptRef(selectedOpt.id, effectiveArgs));
                      }
                    }}
                  >
                    {mode === 'edit' ? '应用更改' : '插入胶囊'}
                  </button>
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
