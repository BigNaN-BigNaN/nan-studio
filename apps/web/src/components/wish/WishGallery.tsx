import { type ArtifactTransferRef as FileRef, type PlanNode, wishTaskId } from '@nan-studio/protocol';
import { useEffect, useRef, useState } from 'react';
import { useStudio } from '../../studio/StudioContext.js';
import {
  chooseImage,
  fileLabel,
  fitStyle,
  markdownFile,
  type Pair,
  resolveFile,
  swapPair,
} from './reviewModel.js';
import { type Desk, FileLinks, Rich } from './WishContent.js';

const name = (f: FileRef) => f.path?.split(/[\\/]/).pop() || '附件';
const picture = (f: FileRef) =>
  f.blob?.mime.startsWith('image/') || /\.(png|jpg|gif|webp|jpeg)$/i.test(name(f));
type Selection = { items: readonly FileRef[]; start: number };
export function Preview({
  back,
  items,
  start,
  close,
  desk,
  show,
}: Selection & {
  back?: (() => void) | undefined;
  close: () => void;
  desk: Desk;
  show: (s: Selection) => void;
}) {
  const { client } = useStudio();
  const [pair, setPair] = useState<Pair>([start, (start + 1) % items.length]);
  const [slot, activate] = useState<0 | 1>(0),
    [mode, setMode] = useState('单图'),
    [zoom, scale] = useState(0),
    [cut, slide] = useState(50);
  const [text, set] = useState('读取中…'),
    [source, raw] = useState(false);
  const ref = useRef<HTMLDialogElement>(null);
  const i = pair[slot],
    file = items[i]!,
    image = picture(file);
  const url = (f: FileRef) => client.getBlobUrl(f.blob!.sha256);
  const move = (n: number, target = slot) => {
    activate(target);
    setPair(chooseImage(pair, target, (n + items.length) % items.length));
  };
  const task = desk.index.sources.get(file.blob!.sha256);
  const catalog = [
    ...(task?.files ?? []),
    ...desk.w.files,
    ...desk.w.tasks.flatMap((t) => t.files ?? []),
  ].filter((f) => f.blob);
  function link(path: string) {
    const hit = resolveFile(path, file.path ?? '', catalog);
    if (!hit) return;
    const group = picture(hit)
      ? [...new Map(catalog.filter(picture).map((f) => [f.blob?.sha256, f])).values()]
      : [hit];
    return () => show({ items: group, start: group.findIndex((f) => f.blob?.sha256 === hit.blob?.sha256) });
  }
  useEffect(() => {
    const d = ref.current;
    d?.showModal();
    return () => d?.close();
  }, []);
  useEffect(() => {
    let alive = true;
    if (!image && client.getBlobText)
      void client.getBlobText(file.blob!.sha256).then((r) => {
        if (alive) set(r.ok ? r.value : '读取失败');
      });
    return () => {
      alive = false;
    };
  }, [client, file, image]);
  const wipe = mode === '卷帘对比';
  return (
    <dialog
      ref={ref}
      className="wt-preview"
      // biome-ignore lint/a11y/noRedundantRoles: preview inspectors require an explicit role on both native modal variants.
      role="dialog"
      aria-modal="true"
      aria-label="交付预览"
      onCancel={close}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (!image || ['INPUT', 'SELECT'].includes((e.target as HTMLElement).tagName)) return;
        if (e.key === 'ArrowLeft') move(i - 1);
        if (e.key === 'ArrowRight') move(i + 1);
      }}
    >
      <header className="wt-line">
        {back && (
          <button type="button" onClick={back}>
            ← 返回上一份
          </button>
        )}
        <b title={name(file)}>{name(file)}</b>
        {task && (
          <button
            type="button"
            className="wt-chip"
            onClick={() => {
              close();
              desk.open({ task, turn: task.turn });
            }}
          >
            {desk.names.get(task.resource)} · 第 {task.turn} 轮 ↗
          </button>
        )}
        {image ? (
          <>
            <span>
              {i + 1} / {items.length}
            </span>
            <button type="button" aria-pressed={!zoom} onClick={() => scale(0)}>
              适应
            </button>
            <button type="button" aria-pressed={zoom === 1} onClick={() => scale(1)}>
              1:1
            </button>
            <button type="button" onClick={() => scale(Math.max(0.25, (zoom || 1) - 0.25))}>
              −
            </button>
            {zoom ? zoom * 100 + '%' : '自动'}
            <button type="button" onClick={() => scale(Math.min(5, (zoom || 1) + 0.25))}>
              ＋
            </button>
            {items.length > 1 &&
              ['单图', '并排对比', '卷帘对比'].map((m) => (
                <button
                  key={m}
                  type="button"
                  aria-pressed={mode === m}
                  onClick={() => {
                    if (m === '单图') move(i, 0);
                    setMode(m);
                    scale(0);
                  }}
                >
                  {m}
                </button>
              ))}
          </>
        ) : (
          <>
            {markdownFile(name(file)) && (
              <button type="button" onClick={() => raw(!source)}>
                {source ? '渲染' : '源码'}
              </button>
            )}
            <button type="button" onClick={() => void navigator.clipboard.writeText(text)}>
              复制
            </button>
          </>
        )}
        <a href={url(file)} download={name(file)}>
          下载
        </a>
        <button type="button" onClick={close}>
          关闭
        </button>
      </header>
      {image ? (
        <>
          {mode !== '单图' && (
            <div className="wt-pair">
              {([0, 1] as const).map((k) => (
                <div key={k}>
                  {k === 1 && (
                    <button type="button" aria-label="互换 A 与 B 图片" onClick={() => setPair(swapPair)}>
                      ⇄
                    </button>
                  )}
                  <button type="button" aria-pressed={slot === k} onClick={() => activate(k)}>
                    {k ? 'B' : 'A'}
                  </button>
                  <select
                    aria-label={k ? '右图' : '左图'}
                    value={pair[k]}
                    onChange={(e) => move(Number(e.target.value), k)}
                  >
                    {items.map((f, j) => (
                      <option key={f.path + String(f.blob?.sha256)} value={j}>
                        {name(f)}
                      </option>
                    ))}
                  </select>
                </div>
              ))}
            </div>
          )}
          <div className="wt-images" data-wipe={wipe}>
            {(mode === '单图' ? [pair[0]] : pair).map((n, k) => (
              <section key={n} style={wipe && k === 1 ? { clipPath: 'inset(0 0 0 ' + cut + '%)' } : {}}>
                <div>
                  <img style={fitStyle(zoom)} src={url(items[n]!)} alt={name(items[n]!)} />
                </div>
              </section>
            ))}
            {wipe && (
              <>
                <input
                  type="range"
                  aria-label="卷帘位置"
                  value={cut}
                  onChange={(e) => slide(Number(e.target.value))}
                />
                <b style={{ left: cut + '%' }}>↔</b>
              </>
            )}
          </div>
          <div className="wt-strip">
            {items.map((f, j) => (
              <button
                type="button"
                key={f.path + String(f.blob?.sha256)}
                data-slot={
                  mode === '单图' ? undefined : j === pair[0] ? 'A' : j === pair[1] ? 'B' : undefined
                }
                aria-pressed={i === j}
                onClick={() => move(j)}
              >
                <img alt={name(f)} src={url(f)} />
              </button>
            ))}
          </div>
        </>
      ) : (
        <div className="wt-scroll">
          {source || !markdownFile(name(file)) ? (
            <pre>{text}</pre>
          ) : (
            <FileLinks.Provider value={link}>
              <Rich text={text} />
            </FileLinks.Provider>
          )}
        </div>
      )}
    </dialog>
  );
}
export function Gallery({
  desk,
  node,
  batch,
  more,
}: {
  desk: Desk;
  node: PlanNode;
  batch: (refs: readonly FileRef[]) => void;
  more?: () => void;
}) {
  const { client } = useStudio();
  const [section, change] = useState(
    !more && !desk.w.files.length && desk.w.tasks.some((t) => t.files?.length) ? 2 : 0,
  );
  const [history, setHistory] = useState<Selection[]>([]);
  const preview = history.at(-1);
  const show = (s: Selection) => setHistory((prev) => [...prev, s]);
  const { w, index } = desk;
  const inputs = (node.initialImages ?? []).map(
    (a, i) => ({ path: a.name || '附图 ' + (i + 1), blob: a.blob }) as FileRef,
  );
  const groups = w.tasks.filter((t) => t.files?.length);
  function grid(items: readonly FileRef[], stage?: (typeof w.tasks)[number]) {
    const images = items.filter((f) => f.blob && picture(f)),
      docs = items.filter((f) => !picture(f) || !f.blob);
    return (
      <>
        {[docs, images].map((list, j) =>
          list.length ? (
            <section data-pictures={!!j} key={j ? 'images' : 'docs'}>
              <h4>
                {j ? '视觉截图' : '报告与文档'} · {list.length}
              </h4>
              <div className="wt-grid">
                {list.slice(0, more ? (j ? 4 : 2) : undefined).map((f, i) => {
                  const t = stage ?? (section === 1 ? undefined : f.blob && index.sources.get(f.blob.sha256));
                  const [prefix, suffix] = fileLabel(name(f));
                  return (
                    <article className="wt-file" key={f.path + String(f.blob?.sha256)}>
                      <button
                        type="button"
                        className="wt-plain"
                        disabled={!f.blob}
                        title={f.path}
                        onClick={() => show({ items: j ? list : [f], start: j ? i : 0 })}
                      >
                        {j && f.blob ? (
                          <img loading="lazy" src={client.getBlobUrl(f.blob.sha256)} alt={name(f)} />
                        ) : (
                          <strong>▤　{name(f).split('.').pop()?.toUpperCase()}</strong>
                        )}
                        <b className="wt-filename" title={name(f)}>
                          <span>{prefix}</span>
                          <span>{suffix}</span>
                        </b>
                        <small>
                          {f.blob ? (f.blob.size / 1024).toFixed(1) + ' KB' : f.summary}
                          {stage && f.blob && index.selected.has(f.blob.sha256) ? ' · 已入选' : ''}
                        </small>
                      </button>
                      {t && (
                        <button
                          type="button"
                          className="wt-link"
                          onClick={() => desk.open({ task: t, turn: t.turn })}
                        >
                          {desk.names.get(t.resource)} · 第 {t.turn} 轮 ↗
                        </button>
                      )}
                    </article>
                  );
                })}
              </div>
            </section>
          ) : null,
        )}
      </>
    );
  }
  return (
    <>
      <div className="wt-line">
        <h3>
          {more
            ? '精选成果'
            : section === 1
              ? '初始附图 · ' + inputs.length + ' 张'
              : section === 2
                ? '阶段过程文件 · ' + groups.reduce((n, t) => n + (t.files?.length ?? 0), 0) + ' 份'
                : '最终交付 · ' + w.files.length + ' 份'}
        </h3>
        {more ? (
          <button type="button" onClick={more}>
            查看全部 {w.files.length} 份 →
          </button>
        ) : (
          !section &&
          w.files.length > 0 && (
            <button type="button" onClick={() => batch(w.files)}>
              批量预览、下载或转为素材
            </button>
          )
        )}
      </div>
      {!more && (
        <div className="wt-options">
          {[
            '最终交付 ' + w.files.length,
            '初始附图 ' + inputs.length,
            '阶段文件 ' + groups.reduce((n, t) => n + (t.files?.length ?? 0), 0),
          ].map((label, i) => (
            <button type="button" key={label} aria-pressed={section === i} onClick={() => change(i)}>
              {label}
            </button>
          ))}
        </div>
      )}
      {section === 2
        ? groups.map((t) => (
            <div className="wt-group" key={wishTaskId(t)}>
              <button type="button" onClick={() => batch(t.files!)}>
                批量操作
              </button>
              <details>
                <summary>
                  {desk.names.get(t.resource)} · {wishTaskId(t)} · {t.files?.length} 份
                </summary>
                {grid(t.files!, t)}
              </details>
            </div>
          ))
        : grid(section ? inputs : w.files)}
      {!section && !w.files.length && <p>暂无最终交付文件</p>}
      {preview && (
        <Preview
          key={preview.items[preview.start]?.blob?.sha256}
          desk={desk}
          show={show}
          {...preview}
          back={history.length > 1 ? () => setHistory((prev) => prev.slice(0, -1)) : undefined}
          close={() => setHistory([])}
        />
      )}
    </>
  );
}
