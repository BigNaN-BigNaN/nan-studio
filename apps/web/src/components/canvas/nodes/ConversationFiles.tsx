import type { BlobRef } from '@nan-studio/protocol';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { useStudio } from '../../../studio/StudioContext.js';
import { renderInline } from '../../conversation/MarkdownView.js';
import type { CanvasNode } from '../display/canvasDisplayTypes.js';
import { isPicture, isSvg } from '../materials/materialPreview.js';

function deliveryPath(raw: string) {
  let path = raw.trim().replace(/^<|>$/g, '');
  try {
    path = decodeURIComponent(path);
  } catch {
    return '';
  }
  path = path.replaceAll('\\', '/').replace(/^(?:file:\/\/|sandbox:)/i, '');
  if (path.split('/').includes('..') || /^\w{2,}:/.test(path)) return '';
  return path.replace(/^.*?\/deliveries\/[^/]+\//i, '').replace(/^\.\//, '');
}

// The complete prompt stays available through 输入上下文. Hide platform-injected
// local directories in the conversation only, without rewriting saved inputs.
export function messageInput(text: string) {
  const directory = /(?:如有成果文件，请放入本轮独立交付目录|本轮交付目录)：[^\n]+/;
  if (!directory.test(text)) return text;
  const stripped = text.replace(/^[\s\S]*?如有成果文件，请放入本轮独立交付目录：[^\n]+\n\n---\n/, '');
  return stripped.split('\n\n[执行环境与 Git 上下文]')[0]!.replace(directory, '').trimEnd();
}

// Only a manifest entry can supply a blob. Never use the message as a URL or a filesystem path.
export function matchDelivery(source: CanvasNode, raw: string, turn?: number) {
  const path = deliveryPath(raw);
  if (!path || path.startsWith('/') || path.includes(':')) return;
  const current = source.kind === 'run' ? (source.turnCount ?? 1) : 1;
  const round = turn ?? current;
  if (round < 1) return;
  const expected = round + (source.failedAttempts?.length ?? 0);
  const matches: BlobRef[] = [];
  for (const group of [
    ...(source.previousDeliveries ?? []),
    { round: current, files: source.artifactRefs ?? [] },
  ]) {
    for (const f of group.files) {
      if ((f.deliverySource ?? source.id) !== source.id || (f.deliveryRound ?? group.round) !== expected)
        continue;
      if (f.path?.replaceAll('\\', '/') !== path || !f.blob || !/^[a-f0-9]{64}$/i.test(f.blob.sha256))
        continue;
      matches.push(f.blob);
    }
  }
  return matches.every((b) => b.sha256 === matches[0]?.sha256) ? matches[0] : undefined;
}

const linkPattern =
  /!?\[[^\]\n]*\]\(([^()\n]*(?:\([^()\n]*\)[^()\n]*)*)\)|`([^`\n]+)`|(?:https?:\/\/[^\s]+)|(?:file:\/\/|sandbox:|[a-z]:[\\/]|\\\\|\/(?:[^/\s]+\/)+)[^\s，。；、）)]+|(?<![\w\u4e00-\u9fff./\\-])(?:[\w\u4e00-\u9fff.-]+[\\/])*[\w\u4e00-\u9fff-]+\.[a-z0-9]{1,10}\b/gi;

export function deliveryInline(source: CanvasNode, text: string, key: string, turn?: number) {
  const result: ReactNode[] = [];
  let cursor = 0;
  for (const m of text.matchAll(linkPattern)) {
    const raw = m[1] ?? m[2] ?? m[0];
    if (/^https?:\/\//i.test(raw)) continue;
    const blob = matchDelivery(source, raw, turn);
    const path = deliveryPath(raw);
    if (
      !blob &&
      !m[1] &&
      !/^(?:[a-z]:[\\/]|file:|sandbox:|\/|\\\\)/i.test(raw) &&
      !/\.(?:png|jpe?g|webp|svg|gif|txt|md|pdf|zip|docx?|xlsx?|csv|json|html?)$/i.test(path)
    )
      continue;
    const name = (path || raw).split(/[\\/]/).pop() || '交付文件';
    const id = `${key}-${m.index}`;
    result.push(...renderInline(text.slice(cursor, m.index), id));
    result.push(<DeliveryLink key={`${id}-${blob?.sha256 ?? 'missing'}`} name={name} blob={blob} />);
    cursor = m.index + m[0].length;
  }
  return cursor ? [...result, ...renderInline(text.slice(cursor), `${key}-end`)] : renderInline(text, key);
}

function DeliveryLink({ name, blob }: { name: string; blob: BlobRef | undefined }) {
  const { client } = useStudio();
  const [available, setAvailable] = useState<boolean | undefined>();
  const [preview, setPreview] = useState<{ url?: string; text?: string }>();
  const [busy, setBusy] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const sha = blob?.sha256;
  useEffect(() => {
    if (!sha) return;
    let live = true;
    void client.blobAvailable(sha).then((res) => {
      if (live) setAvailable(res.ok && res.value === true);
    });
    return () => {
      live = false;
    };
  }, [client, sha]);
  useEffect(() => {
    if (!preview) return;
    dialog.current?.showModal();
    return () => {
      if (preview.url) URL.revokeObjectURL(preview.url);
    };
  }, [preview]);
  if (!blob || !available)
    return (
      <span className="node-file muted">
        {name} · {blob && available === undefined ? '检查中…' : '文件已失效'}
      </span>
    );
  const image = isPicture({ name, blob });
  const readable =
    image ||
    blob.mime.startsWith('text/') ||
    blob.mime === 'application/json' ||
    /\.(?:txt|md|csv|log|json)$/i.test(name);
  async function open(file: BlobRef, download: boolean) {
    setBusy(true);
    const result = await client.fetchBlob(file.sha256).catch(() => null);
    setBusy(false);
    if (!result?.ok) {
      setAvailable(false);
      return;
    }
    const bytes = Uint8Array.from(result.value.bytes);
    if (!download && !image) {
      setPreview({ text: new TextDecoder().decode(bytes) });
      return;
    }
    const type = download
      ? 'application/octet-stream'
      : isSvg({ name, blob: file })
        ? 'image/svg+xml'
        : file.mime;
    const url = URL.createObjectURL(new Blob([bytes], { type }));
    if (!download) {
      setPreview({ url });
      return;
    }
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  }
  return (
    <span className="node-file">
      <button
        type="button"
        disabled={busy}
        title={image ? '查看大图' : readable ? '预览' : '下载'}
        onClick={() => void open(blob, !readable)}
      >
        {name}
      </button>
      {readable && (
        <button
          type="button"
          disabled={busy}
          aria-label={`下载 ${name}`}
          onClick={() => void open(blob, true)}
        >
          下载
        </button>
      )}
      {preview && (
        <dialog
          aria-label={name}
          className="node-file-preview"
          ref={dialog}
          onClose={() => setPreview(undefined)}
        >
          <header>
            <strong>{name}</strong>
            <button type="button" disabled={busy} onClick={() => void open(blob, true)}>
              下载
            </button>
            <button type="button" onClick={() => dialog.current?.close()}>
              关闭
            </button>
          </header>
          {preview.url ? (
            <img src={preview.url} alt={name} onError={() => setAvailable(false)} />
          ) : (
            <pre>{preview.text}</pre>
          )}
        </dialog>
      )}
    </span>
  );
}
