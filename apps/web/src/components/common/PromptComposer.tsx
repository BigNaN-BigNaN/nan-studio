import {
  type Attachment,
  expandDynamicPromptRefs,
  IMAGE_LIMITS,
  type ResolvedAssetItem,
} from '@nan-studio/protocol';
import {
  type ChangeEvent,
  type ClipboardEvent,
  type DragEvent,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
  useEffect,
  useRef,
  useState,
} from 'react';
import { useStudio } from '../../studio/StudioContext.js';
import { keyAttachments } from './attachmentKeys.js';
import { BlobImage } from './BlobImage.js';
import { InstructionEditor, type InstructionHandle, instructionAssets } from './InstructionEditor.js';
export interface PromptComposerProps {
  readonly instructions?: boolean | readonly ResolvedAssetItem[];
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly attachments: readonly Attachment[];
  readonly onChangeAttachments: (next: readonly Attachment[]) => void;
  readonly onSubmit?: () => void | Promise<void>;
  readonly onStop?: () => void | Promise<void>;
  readonly isRunning?: boolean;
  readonly isStopping?: boolean;
  readonly stopLabel?: string;
  readonly stoppingLabel?: string;
  readonly allowImages?: boolean;
  readonly imageCapabilityNote?: string;
  readonly placeholder?: string;
  readonly rows?: number;
  readonly disabled?: boolean;
  readonly submitting?: boolean;
  readonly submitLabel?: string;
  readonly submitDisabled?: boolean;
  readonly showSubmitButton?: boolean;
  readonly onUploadingChange?: (busy: boolean) => void;
  readonly allowEmptyTextWithImages?: boolean;
  readonly allowEmptySubmit?: boolean;
  readonly variant?: 'default' | 'hero' | 'compact';
  readonly topSlot?: ReactNode;
  readonly leftSlot?: ReactNode;
  readonly secondaryAction?: { label: string; onClick: () => Promise<void> } | undefined;
  readonly rightSlot?: ReactNode | ((uploading: boolean) => ReactNode);
  readonly textareaRef?: RefObject<HTMLTextAreaElement | null>;
  readonly testId?: string;
  readonly submitTestId?: string;
  readonly stopTestId?: string;
  readonly className?: string;
}

const ALLOWED_IMAGE_ACCEPT = IMAGE_LIMITS.ALLOWED_MIMES.join(',');

function formatBytesMb(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function PromptComposer({
  value,
  instructions,
  onChange,
  attachments,
  onChangeAttachments,
  onSubmit,
  onStop,
  isRunning = false,
  isStopping = false,
  stopLabel = '停止',
  stoppingLabel = '停止中…',
  allowImages = true,
  imageCapabilityNote,
  placeholder = '输入内容（Ctrl+Enter 发送，支持粘贴或拖拽图片）...',
  rows = 3,
  disabled = false,
  submitting = false,
  submitLabel = '发送',
  submitDisabled = false,
  showSubmitButton = true,
  onUploadingChange,
  allowEmptyTextWithImages = true,
  allowEmptySubmit = false,
  variant = 'default',
  topSlot,
  leftSlot,
  rightSlot,
  secondaryAction,
  textareaRef,
  testId,
  submitTestId,
  stopTestId,
  className,
}: PromptComposerProps) {
  const { client, config } = useStudio();
  const capsule = useRef<InstructionHandle>(null);
  const assets = instructions === true ? (config?.assets ?? []) : instructions || null;
  const invalidInstruction = !!(
    assets &&
    value.includes('{{prompt:') &&
    !expandDynamicPromptRefs(value, instructionAssets(assets)).ok
  );
  const internalTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const attachmentsRef = useRef(attachments);
  attachmentsRef.current = attachments;

  const [dragOver, setDragOver] = useState(false);
  const [uploadingCount, setUploadingCount] = useState(0);
  useEffect(() => {
    onUploadingChange?.(uploadingCount > 0);
  }, [uploadingCount, onUploadingChange]);
  const [imageError, setImageError] = useState<string | null>(null);
  const [previewAttachment, setPreviewAttachment] = useState<Attachment | null>(null);

  const effectiveRef = textareaRef ?? internalTextareaRef;

  useEffect(() => {
    if (!previewAttachment) return;
    const onKey = (ev: globalThis.KeyboardEvent) => {
      if (ev.key === 'Escape') setPreviewAttachment(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [previewAttachment]);

  const hasContent =
    allowEmptySubmit || value.trim().length > 0 || (allowEmptyTextWithImages && attachments.length > 0);
  const showStopAction = Boolean(onStop) && (isRunning || isStopping);
  const canSubmit =
    !invalidInstruction &&
    Boolean(onSubmit) &&
    !showStopAction &&
    !disabled &&
    !submitting &&
    uploadingCount === 0 &&
    !submitDisabled &&
    hasContent;

  const uploadFiles = async (rawFiles: readonly File[]) => {
    if (!allowImages || disabled || rawFiles.length === 0) return;
    setImageError(null);

    const existing = attachmentsRef.current;
    if (existing.length + rawFiles.length > IMAGE_LIMITS.MAX_IMAGES_PER_TURN) {
      setImageError(`单次最多附带 ${IMAGE_LIMITS.MAX_IMAGES_PER_TURN} 张图片`);
      return;
    }

    const allowedSet: ReadonlySet<string> = new Set(IMAGE_LIMITS.ALLOWED_MIMES);
    let totalBytes = existing.reduce((sum, item) => sum + item.blob.size, 0);
    const validFiles: File[] = [];

    for (const file of rawFiles) {
      if (!allowedSet.has(file.type)) {
        setImageError('仅支持 PNG、JPEG、WebP 或 GIF 格式图片');
        return;
      }
      if (file.size > IMAGE_LIMITS.MAX_BYTES_PER_IMAGE) {
        setImageError(`图片「${file.name || '未命名'}」超过 20 MB 限制`);
        return;
      }
      totalBytes += file.size;
      if (totalBytes > IMAGE_LIMITS.MAX_TOTAL_IMAGE_BYTES) {
        setImageError('附带图片总大小超过 64 MB 限制');
        return;
      }
      validFiles.push(file);
    }

    setUploadingCount((c) => c + validFiles.length);
    try {
      const uploaded: Attachment[] = [];
      let firstErr: string | null = null;

      for (const file of validFiles) {
        const bytes = new Uint8Array(await file.arrayBuffer());
        const res = await client.uploadBlob(bytes, file.type);
        if (!res.ok) {
          firstErr = res.error.message || '图片上传失败';
          continue;
        }
        uploaded.push({
          blob: res.value,
          ...(file.name ? { name: file.name } : {}),
        });
      }

      if (uploaded.length > 0) {
        const next = [...attachmentsRef.current, ...uploaded];
        attachmentsRef.current = next;
        onChangeAttachments(next);
      }
      if (firstErr) {
        setImageError(firstErr);
      }
    } catch (err) {
      setImageError(err instanceof Error ? err.message : '图片上传失败');
    } finally {
      setUploadingCount((c) => Math.max(0, c - validFiles.length));
    }
  };

  const handleFileInputChange = (e: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    e.target.value = '';
    if (files.length > 0) {
      void uploadFiles(files);
    }
  };

  const handlePaste = (e: ClipboardEvent<HTMLElement>) => {
    if (!allowImages || disabled) return;
    const items = Array.from(e.clipboardData?.items ?? []);
    const imageFiles: File[] = [];
    for (const item of items) {
      if (item.kind === 'file' && item.type.startsWith('image/')) {
        const file = item.getAsFile();
        if (file) imageFiles.push(file);
      }
    }
    if (imageFiles.length === 0) return;

    const plainText = e.clipboardData?.getData('text/plain') ?? '';
    if (!plainText) {
      e.preventDefault();
    }
    void uploadFiles(imageFiles);
  };

  const handleDragOver = (e: DragEvent<HTMLDivElement>) => {
    if (!allowImages || disabled) return;
    if (Array.from(e.dataTransfer.types).includes('Files')) {
      e.preventDefault();
      if (!dragOver) setDragOver(true);
    }
  };

  const handleDragLeave = (e: DragEvent<HTMLDivElement>) => {
    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
      setDragOver(false);
    }
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    if (!allowImages || disabled) return;
    e.preventDefault();
    setDragOver(false);
    const files = Array.from(e.dataTransfer.files ?? []).filter((f) => f.type.startsWith('image/'));
    if (files.length > 0) {
      void uploadFiles(files);
    } else if ((e.dataTransfer.files?.length ?? 0) > 0) {
      setImageError('仅支持拖入 PNG、JPEG、WebP 或 GIF 图片');
    }
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      if (canSubmit && onSubmit) {
        e.preventDefault();
        void onSubmit();
      }
    }
  };

  const removeAttachment = (index: number) => {
    setImageError(null);
    onChangeAttachments(attachments.filter((_, idx) => idx !== index));
  };

  return (
    <>
      {/* biome-ignore lint/a11y/noStaticElementInteractions: drop zone wraps interactive textarea and file picker */}
      <div
        className={`ns-composer variant-${variant}${dragOver ? ' is-drag-over' : ''}${
          disabled ? ' is-disabled' : ''
        }${className ? ` ${className}` : ''}`}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
      >
        {topSlot && <div className="ns-composer-top">{topSlot}</div>}

        {attachments.length > 0 && (
          <div className="ns-composer-attachments" data-testid="composer-attachments">
            {keyAttachments(attachments).map(({ att, key, order }) => {
              const url = client.getBlobUrl(att.blob.sha256);
              const label = att.name ?? `图片 ${order}`;
              return (
                <div key={key} className="ns-composer-thumb">
                  <button
                    type="button"
                    className="ns-composer-thumb-preview"
                    title={`${label}（${formatBytesMb(att.blob.size)}，点击查看大图）`}
                    onClick={() => setPreviewAttachment(att)}
                  >
                    <BlobImage
                      sha256={att.blob.sha256}
                      src={url}
                      alt={label}
                      {...(client.fetchBlob ? { fetchBlob: (sha) => client.fetchBlob!(sha) } : {})}
                    />
                  </button>
                  <button
                    type="button"
                    className="ns-composer-thumb-remove"
                    title="移除图片"
                    aria-label={`移除 ${label}`}
                    disabled={disabled}
                    onClick={() => removeAttachment(order - 1)}
                  >
                    ×
                  </button>
                </div>
              );
            })}
          </div>
        )}

        {assets ? (
          <InstructionEditor
            compact
            ref={capsule}
            assets={assets}
            value={value}
            onChange={onChange}
            textareaRef={effectiveRef}
            rows={rows}
            placeholder={placeholder}
            testId={testId}
            disabled={disabled}
            onPaste={handlePaste}
            onKeyDown={handleKeyDown}
          />
        ) : (
          <textarea
            ref={effectiveRef}
            className="ns-composer-textarea"
            data-testid={testId}
            rows={rows}
            placeholder={placeholder}
            disabled={disabled}
            value={value}
            onChange={(e) => onChange(e.target.value)}
            onPaste={handlePaste}
            onKeyDown={handleKeyDown}
          />
        )}

        {imageError && (
          <div className="ns-composer-error" data-testid="composer-image-error">
            {imageError}
          </div>
        )}

        <div className="ns-composer-footer">
          <div className="ns-composer-footer-left">
            {assets && (
              <button
                type="button"
                className="ns-composer-img-btn"
                onClick={() => capsule.current?.insert()}
                disabled={disabled}
              >
                ＋ 提示词
              </button>
            )}
            {allowImages && (
              <>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept={ALLOWED_IMAGE_ACCEPT}
                  multiple
                  style={{ display: 'none' }}
                  onChange={handleFileInputChange}
                />
                <button
                  type="button"
                  className="ns-composer-img-btn"
                  data-testid={testId ? `${testId}-attach-image` : 'composer-attach-image'}
                  disabled={disabled || attachments.length >= IMAGE_LIMITS.MAX_IMAGES_PER_TURN}
                  aria-label={uploadingCount > 0 ? '图片上传中' : '图片'}
                  title={imageCapabilityNote ?? '添加图片（支持粘贴 Ctrl+V 或拖拽上传）'}
                  onClick={() => fileInputRef.current?.click()}
                >
                  <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                    <rect
                      x="1.8"
                      y="2.6"
                      width="12.4"
                      height="10.8"
                      rx="1.6"
                      stroke="currentColor"
                      strokeWidth="1.3"
                    />
                    <circle cx="5.4" cy="6.1" r="1.1" fill="currentColor" />
                    <path
                      d="M2.6 11.7l3.2-3.1 2.4 2.2 2.1-1.9 3.1 2.8"
                      stroke="currentColor"
                      strokeWidth="1.25"
                      strokeLinejoin="round"
                    />
                  </svg>
                  <span>{uploadingCount > 0 ? '上传中...' : '图片'}</span>
                </button>
              </>
            )}
            {imageCapabilityNote && allowImages && (
              <span className="muted" style={{ fontSize: 11 }}>
                {imageCapabilityNote}
              </span>
            )}
            {leftSlot}
          </div>

          <div className="ns-composer-footer-right">
            {typeof rightSlot === 'function' ? rightSlot(uploadingCount > 0) : rightSlot}
            {secondaryAction && (
              <button type="button" disabled={!canSubmit} onClick={() => void secondaryAction.onClick()}>
                {secondaryAction.label}
              </button>
            )}
            {showStopAction ? (
              <button
                type="button"
                className="danger ns-composer-stop"
                data-testid={stopTestId ?? (submitTestId ? `${submitTestId}-stop` : 'composer-stop-btn')}
                disabled={isStopping}
                onClick={() => void onStop?.()}
              >
                {isStopping ? stoppingLabel : stopLabel}
              </button>
            ) : (
              showSubmitButton &&
              onSubmit && (
                <button
                  type="button"
                  className="btn-amber-solid ns-composer-submit"
                  data-testid={submitTestId}
                  disabled={!canSubmit}
                  onClick={() => void onSubmit()}
                >
                  {submitLabel}
                </button>
              )
            )}
          </div>
        </div>
      </div>

      {previewAttachment && (
        <div className="ns-img-lightbox" role="dialog" aria-modal="true" aria-label="图片预览">
          <button
            type="button"
            className="modal-scrim-btn"
            aria-label="关闭图片预览"
            onClick={() => setPreviewAttachment(null)}
          />
          <div className="ns-img-lightbox-body">
            <BlobImage
              sha256={previewAttachment.blob.sha256}
              src={client.getBlobUrl(previewAttachment.blob.sha256)}
              alt={previewAttachment.name ?? '附带图片'}
              {...(client.fetchBlob ? { fetchBlob: (sha) => client.fetchBlob!(sha) } : {})}
            />
            <div className="ns-img-lightbox-bar">
              <span className="muted">
                {previewAttachment.name ?? '附带图片'} · {formatBytesMb(previewAttachment.blob.size)}
              </span>
              <button type="button" onClick={() => setPreviewAttachment(null)}>
                关闭
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
