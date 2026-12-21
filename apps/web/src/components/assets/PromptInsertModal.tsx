import type { PromptAssetLike } from '@nan-studio/protocol';
import {
  extractPromptPlaceholders,
  resolvePromptAssetById,
  serializeDynamicPromptRef,
  validatePromptFormatArgs,
} from '@nan-studio/protocol';
import { useEffect, useMemo, useRef, useState } from 'react';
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
  onConfirm,
}: PromptInsertModalProps) {
  const [query, setQuery] = useState('');
  const [selectedId, setSelectedId] = useState('');
  const [inputMode, setInputMode] = useState<'form' | 'list'>('form');
  const [args, setArgs] = useState<string[]>([]);
  const [listText, setListText] = useState('[]');

  const promptOptionsRef = useRef(promptOptions);
  promptOptionsRef.current = promptOptions;

  useEffect(() => {
    if (!open) return;
    const opts = promptOptionsRef.current;
    setQuery('');
    const matched = initialRef ? resolvePromptAssetById(initialRef, opts) : opts[0];
    setSelectedId(matched?.id ?? opts[0]?.id ?? '');
    const slots = matched ? extractPromptPlaceholders(matched.content) : [];
    const nextArgs = slots.map((_, idx) =>
      initialArgs && idx < initialArgs.length ? String(initialArgs[idx] ?? '') : '',
    );
    setArgs(nextArgs);
    setListText(JSON.stringify(initialArgs ?? nextArgs, null, 2));
    setInputMode(initialArgs && initialArgs.length !== slots.length ? 'list' : 'form');
  }, [open, initialRef, initialArgs]);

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
    if (!selectedOpt) return { ok: false, expected: 0, actual: 0, error: '请选择一个 Prompt 资产' };
    if (!parsedList.ok) {
      return { ok: false, expected: slots.length, actual: 0, error: parsedList.error };
    }
    return validatePromptFormatArgs(selectedOpt.content, effectiveArgs);
  }, [selectedOpt, parsedList, slots.length, effectiveArgs]);

  const previewToken = useMemo(() => {
    if (!selectedOpt || !validation.ok) return '';
    return serializeDynamicPromptRef(selectedOpt.id, effectiveArgs);
  }, [selectedOpt, validation.ok, effectiveArgs]);

  if (!open) return null;

  return (
    <div className="modal-backdrop nested" data-testid="prompt-insert-modal" role="dialog" aria-modal="true">
      <button type="button" className="modal-scrim-btn" aria-label="关闭弹窗" onClick={onClose} />
      <div className="modal-dialog md">
        <div className="modal-header">
          <div className="modal-title-group">
            <strong className="section-title">
              {mode === 'edit' ? '编辑动态 Prompt 引用胶囊' : '插入动态 Prompt 引用胶囊'}
            </strong>
            <span className="pill">按三层作用域动态解析</span>
          </div>
          <button type="button" onClick={onClose}>
            ×
          </button>
        </div>

        <div className="modal-body">
          {promptOptions.length === 0 ? (
            <div className="empty-state-box">
              <strong>暂无可用的 Prompt 资产</strong>
              <p className="muted">请先在「资产库」新建 Prompt 资产后再引用。</p>
            </div>
          ) : (
            <>
              <div className="col" style={{ gap: 6 }}>
                <div className="row" style={{ justifyContent: 'space-between' }}>
                  <span className="muted">选择 Prompt 资产</span>
                  <input
                    style={{ width: 210 }}
                    placeholder="搜索名称或 ID…"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                  />
                </div>
                <div className="nan-prompt-pick-list">
                  {filtered.map((opt) => {
                    const count = extractPromptPlaceholders(opt.content).length;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        data-testid={`prompt-pick-${opt.id}`}
                        className={`nan-prompt-pick-row ${opt.id === selectedId ? 'active' : ''}`}
                        onClick={() => {
                          setSelectedId(opt.id);
                          const nextSlots = extractPromptPlaceholders(opt.content);
                          const nextArgs = nextSlots.map((_, idx) => args[idx] ?? '');
                          setArgs(nextArgs);
                          setListText(JSON.stringify(nextArgs, null, 2));
                        }}
                      >
                        <div className="row" style={{ gap: 6 }}>
                          <strong>{opt.title}</strong>
                          <span className="pill mono">{opt.id}</span>
                        </div>
                        <div className="row" style={{ gap: 6 }}>
                          {opt.layer && <span className="pill">{LAYER_SHORT[opt.layer]}</span>}
                          <span className={`pill ${count > 0 ? 'accent' : ''}`}>
                            {count > 0 ? `${count} 占位符` : '无参'}
                          </span>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>

              {selectedOpt && (
                <div className="col" style={{ gap: 8 }}>
                  <div className="row" style={{ justifyContent: 'space-between' }}>
                    <div className="row">
                      <span className="muted">Format 参数列表</span>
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

                  {slots.length === 0 ? (
                    <div className="notice-banner">该 Prompt 无占位符，运行时将直接动态插入最新正文。</div>
                  ) : inputMode === 'form' ? (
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

                  {validation.ok && previewToken && (
                    <div className="col" style={{ gap: 4 }}>
                      <span className="muted">
                        展开效果预览（<span className="mono">{previewToken}</span>）
                      </span>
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
            </>
          )}
        </div>

        <div className="modal-footer">
          <span className="muted mono">{'保存为 {{prompt:<id> | [...]}}'}</span>
          <div className="row">
            <button type="button" onClick={onClose}>
              取消
            </button>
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
              {mode === 'edit' ? '更新胶囊参数' : '插入引用胶囊'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
