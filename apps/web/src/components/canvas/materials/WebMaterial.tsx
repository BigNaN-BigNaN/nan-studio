import { type Attachment, isWebFile } from '@nan-studio/protocol';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useStudio } from '../../../studio/StudioContext.js';
import { linkedFiles, previewUrl, webEntry, webPath } from './webFiles.js';
import { webThumbnail } from './webThumbnail.js';

interface WebSource {
  files: readonly Attachment[];
  entry?: Attachment | undefined;
}

function Thumbnail({ files, entry }: WebSource) {
  const { client } = useStudio();
  const [image, setImage] = useState('');
  useEffect(() => {
    setImage('');
    if (!entry) return;
    const controller = new AbortController();
    void webThumbnail(client, files, entry, controller.signal)
      .then((result) => {
        if (result && !controller.signal.aborted) setImage(result);
      })
      .catch(() => {
        /* The static title remains available for unsupported pages. */
      });
    return () => controller.abort();
  }, [client, files, entry]);
  if (image) return <img draggable={false} alt="网页缩略图" src={image} onError={() => setImage('')} />;
  return (
    <span className="web-poster">
      <span aria-hidden="true" className="web-poster-bar">
        <i />
        <i />
        <i />
      </span>
      <strong>{entry ? webPath(entry) : files.filter(isWebFile).length + ' 个网页'}</strong>
      <span>{entry ? '网页内容在打开后呈现' : '点击选择入口'}</span>
    </span>
  );
}

function PagePicker({
  files,
  choose,
  close,
}: {
  files: readonly Attachment[];
  choose: (file: Attachment) => void;
  close: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = ref.current!;
    el.showModal();
    return () => el.close();
  }, []);
  return createPortal(
    <dialog ref={ref} aria-label="选择网页入口" className="web-picker nodrag nopan" onCancel={close}>
      <header>
        <strong>选择网页入口</strong>
        <button type="button" onClick={close}>
          取消
        </button>
      </header>
      {files.filter(isWebFile).map((file) => (
        <button
          type="button"
          key={webPath(file) + file.blob.sha256}
          onClick={(ev) => {
            ev.stopPropagation();
            choose(file);
          }}
        >
          {webPath(file)}
        </button>
      ))}
    </dialog>,
    document.body,
  );
}

export function WebOpen({
  files,
  entry,
  thumbnail = false,
  delivery = false,
  label = '打开网页',
}: WebSource & {
  thumbnail?: boolean;
  delivery?: boolean;
  label?: string;
}) {
  const { client } = useStudio();
  const [choose, setChoose] = useState(false);
  const [error, setError] = useState('');
  const page = entry ?? webEntry(files);
  async function open(file: Attachment) {
    setChoose(false);
    setError('');
    // Reserve the tab in the user gesture before the asynchronous registration.
    const tab = window.open('about:blank', '_blank');
    if (!tab) {
      setError('请允许浏览器打开新标签页');
      return;
    }
    tab.opener = null;
    tab.document.title = '正在打开网页';
    tab.document.body.textContent = '正在打开网页…';
    try {
      const bundle = delivery ? [file, ...(await linkedFiles(client, files, [file]))] : files;
      const url = await previewUrl(client, bundle, file);
      if (!tab.closed) tab.location.replace(url);
    } catch (err) {
      const reason = err instanceof Error ? err.message : '打开网页失败';
      if (!tab.closed) tab.document.body.textContent = reason;
      setError(reason);
    }
  }
  return (
    <>
      <button
        type="button"
        className={'web-open nodrag nopan ' + (thumbnail ? 'web-thumbnail' : '')}
        title={page ? '在新标签页打开 ' + webPath(page) : '选择网页入口'}
        aria-label={thumbnail ? '打开网页预览图' : label}
        onDoubleClick={(ev) => ev.stopPropagation()}
        onClick={(ev) => {
          ev.stopPropagation();
          if (page) void open(page);
          else setChoose(true);
        }}
      >
        {thumbnail ? <Thumbnail files={files} entry={page} /> : label}
      </button>
      {choose && <PagePicker files={files} choose={(f) => void open(f)} close={() => setChoose(false)} />}
      {error && (
        <span role="alert" className="web-error">
          {error}
        </span>
      )}
    </>
  );
}

export function WebDocument({
  files,
  entry,
  source,
}: {
  files: readonly Attachment[];
  entry: Attachment;
  source: string;
}) {
  const { client } = useStudio();
  const [url, setUrl] = useState('');
  const [error, setError] = useState('');
  const [code, setCode] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    void previewUrl(client, files, entry, controller.signal).then(
      (result) => {
        if (!controller.signal.aborted) setUrl(result);
      },
      (err) => {
        if (!controller.signal.aborted) setError(err instanceof Error ? err.message : '网页加载失败');
      },
    );
    return () => controller.abort();
  }, [client, files, entry]);
  return (
    <div className="web-document">
      <div className="web-tools">
        {source && (
          <>
            <button type="button" aria-pressed={!code} onClick={() => setCode(false)}>
              网页预览
            </button>
            <button type="button" aria-pressed={code} onClick={() => setCode(true)}>
              查看源码
            </button>
          </>
        )}
        <WebOpen files={files} entry={entry} label="新标签页打开" />
      </div>
      {code ? (
        <pre>
          <code>{source}</code>
        </pre>
      ) : error ? (
        <p role="alert">{error}</p>
      ) : url ? (
        <iframe sandbox="allow-scripts" title="网页预览" referrerPolicy="no-referrer" src={url} />
      ) : (
        <span>正在加载网页…</span>
      )}
    </div>
  );
}
