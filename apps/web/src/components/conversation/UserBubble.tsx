import type { Attachment } from '@nan-studio/protocol';
import { useEffect, useState } from 'react';
import { keyAttachments } from '../common/attachmentKeys.js';

export interface UserBubbleProps {
  readonly index: number;
  readonly session: 'new' | 'resumed';
  readonly text?: string;
  readonly images?: readonly Attachment[];
  readonly getBlobUrl?: (sha256: string) => string;
}

const defaultGetBlobUrl = (sha256: string) => `/api/blobs/${encodeURIComponent(sha256)}`;

export function UserBubble({
  index,
  session,
  text,
  images,
  getBlobUrl = defaultGetBlobUrl,
}: UserBubbleProps) {
  const [preview, setPreview] = useState<Attachment | null>(null);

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
      <div className="ns-conv-bubble ns-conv-user" data-testid="conv-user-bubble" data-cm-role="user">
        <div className="ns-conv-turn-head">
          <strong>你 · 第 {index} 轮</strong>
          <span className="pill mono">{session === 'resumed' ? '续聊' : '新会话'}</span>
        </div>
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
                <img
                  className="ns-conv-user-img-thumb"
                  src={getBlobUrl(att.blob.sha256)}
                  alt={att.name ?? `图片 ${order}`}
                />
              </button>
            ))}
          </div>
        )}
        <div className="ns-conv-user-body">{text ?? '（已发送指令）'}</div>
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
            <img src={getBlobUrl(preview.blob.sha256)} alt={preview.name ?? '附带图片'} />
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
