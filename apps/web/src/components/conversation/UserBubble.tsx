import type { Attachment } from '@nan-studio/protocol';
import { useEffect, useState } from 'react';
import { keyAttachments } from '../common/attachmentKeys.js';
import { BlobImage, type FetchBlobFn } from '../common/BlobImage.js';

export interface UserBubbleProps {
  readonly index: number;
  readonly session: 'new' | 'resumed';
  readonly text?: string;
  readonly images?: readonly Attachment[];
  readonly getBlobUrl?: (sha256: string) => string;
  readonly fetchBlob?: FetchBlobFn;
  readonly compact?: boolean;
}

const defaultGetBlobUrl = (sha256: string) => `/api/blobs/${encodeURIComponent(sha256)}`;

const PLAN_PROMPT_WRAPPER_RE = /^Plan\s+[^\n]+\s+prompt:\n([\s\S]*?)\nContext:\n(\{[\s\S]*\})\s*$/;

function parsePlanPromptText(raw?: string): { readonly body: string; readonly contextJson?: string } {
  const fallback = raw ?? '（已发送指令）';
  if (!raw) return { body: fallback };
  const m = PLAN_PROMPT_WRAPPER_RE.exec(raw);
  if (!m) return { body: fallback };
  const body = (m[1] ?? '').trim() || fallback;
  const rawJson = m[2] ?? '';
  try {
    return { body, contextJson: JSON.stringify(JSON.parse(rawJson), null, 2) };
  } catch {
    return { body, contextJson: rawJson };
  }
}

export function UserBubble({
  index,
  session,
  text,
  images,
  getBlobUrl = defaultGetBlobUrl,
  fetchBlob,
  compact = false,
}: UserBubbleProps) {
  const [preview, setPreview] = useState<Attachment | null>(null);
  const parsed = parsePlanPromptText(text);

  useEffect(() => {
    if (!preview) return;
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') setPreview(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [preview]);

  return (
    <>
      <div
        className={`ns-conv-bubble ns-conv-user${compact ? ' is-compact' : ''}`}
        data-testid="conv-user-bubble"
        data-cm-role="user"
      >
        {!compact && (
          <div className="ns-conv-turn-head">
            <strong>你 · 第 {index} 轮</strong>
            <span className="pill mono">{session === 'resumed' ? '续聊' : '新会话'}</span>
          </div>
        )}
        {images && images.length > 0 && (
          <div className="ns-conv-user-images" data-testid="conv-user-images">
            {keyAttachments(images).map(({ att, key, order }) => (
              <button
                key={key}
                type="button"
                className="ns-conv-user-img-btn"
                title={att.name ?? `图片 ${order}（点击查看大图）`}
                onClick={() => setPreview(att)}
              >
                <BlobImage
                  className="ns-conv-user-img-thumb"
                  sha256={att.blob.sha256}
                  src={getBlobUrl(att.blob.sha256)}
                  alt={att.name ?? `图片 ${order}`}
                  {...(fetchBlob ? { fetchBlob } : {})}
                />
              </button>
            ))}
          </div>
        )}
        <div className="ns-conv-user-body">{parsed.body}</div>
        {parsed.contextJson && (
          <details className="ns-conv-context-fold">
            <summary>上下文快照</summary>
            <pre className="ns-conv-context-pre">{parsed.contextJson}</pre>
          </details>
        )}
      </div>

      {preview && (
        <div className="ns-img-lightbox" role="dialog" aria-modal="true" aria-label="图片预览">
          <button
            type="button"
            className="modal-scrim-btn"
            aria-label="关闭图片预览"
            onClick={() => setPreview(null)}
          />
          <div className="ns-img-lightbox-body">
            <BlobImage
              sha256={preview.blob.sha256}
              src={getBlobUrl(preview.blob.sha256)}
              alt={preview.name ?? '附带图片'}
              {...(fetchBlob ? { fetchBlob } : {})}
            />
            <div className="ns-img-lightbox-bar">
              <span className="muted">{preview.name ?? '附带图片'}</span>
              <button type="button" onClick={() => setPreview(null)}>
                关闭
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
