import {
  type ArtifactTransferRef,
  type Attachment,
  type ExtractedMaterialDraft,
  IMAGE_LIMITS,
  isWebFile,
  type PlanNodeId,
} from '@nan-studio/protocol';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useStudio } from '../../../studio/StudioContext.js';
import { BlobImage } from '../../common/BlobImage.js';
import type { CanvasNode } from '../display/canvasDisplayTypes.js';
import { customDraft } from '../materials/materialContent.js';
import { isPicture, isSvg, pictureUrl } from '../materials/materialPreview.js';
import { WebOpen } from '../materials/WebMaterial.js';
import { linkedFiles } from '../materials/webFiles.js';
import { selectionZip } from './selectionZip.js';

export interface FileSelection {
  group: number;
  item: number;
}
export interface FilesRequest {
  node: CanvasNode;
  selection?: FileSelection;
}
interface DeliveryGroup {
  key: string;
  source: PlanNodeId;
  round: number | undefined;
  label: string;
  items: (Attachment & { name: string })[];
}

export function deliveryGroups(
  node: CanvasNode & { readonly waitAttachments?: readonly Attachment[] | undefined },
) {
  const groups = new Map<string, DeliveryGroup>();
  function add(f: ArtifactTransferRef, history?: number) {
    if (!f.blob) return;
    const source = f.deliverySource ?? node.id;
    const round = f.deliveryRound ?? history;
    const key = JSON.stringify([source, round, history]);
    const label = [
      history === undefined ? '本次交付' : '历史交付',
      source !== node.id ? f.summary?.split(' · ')[0] || source : '',
      round && !node.wishPreview && !('wish' in node && node.wish) ? `第 ${round} 轮` : '',
    ]
      .filter(Boolean)
      .join(' · ');
    const group: DeliveryGroup = groups.get(key) ?? { key, source, round, label, items: [] };
    group.items.push({ name: f.path || `交付文件 ${group.items.length + 1}`, blob: f.blob });
    groups.set(key, group);
  }
  for (const f of node.artifactRefs ?? []) add(f);
  for (const d of node.previousDeliveries ?? []) for (const f of d.files) add(f, d.round);
  function addInputs(key: string, label: string, files: readonly Attachment[] | undefined) {
    if (!files?.length) return;
    groups.set(key, {
      key,
      source: node.id,
      round: undefined,
      label,
      items: files.map((file, i) => ({ ...file, name: file.name || label + ' ' + (i + 1) })),
    });
  }
  addInputs('input', '输入附件', node.initialImages);
  addInputs(
    'wait',
    '等待节点附件',
    node.waitAttachments ?? (node.kind === 'wait' ? node.waitArm?.attachments : undefined),
  );
  return [...groups.values()];
}

export function DeliveryDialog({
  node,
  selection,
  onClose,
  onSave,
}: {
  node: CanvasNode;
  selection?: FileSelection | undefined;
  onClose: () => void;
  onSave: (drafts: readonly ExtractedMaterialDraft[], derive: boolean) => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [index, setIndex] = useState(selection?.group ?? 0);
  const groups = useMemo(() => deliveryGroups(node), [node]);
  const group = groups[index];
  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);
  if (!group) return null;
  return (
    <dialog ref={ref} className="material-dialog delivery-dialog" aria-label="交付文件" onCancel={onClose}>
      <header>
        <strong>交付文件</strong>
        <span title={node.title}>{node.title}</span>
        <button type="button" aria-label="关闭" onClick={onClose}>
          ×
        </button>
      </header>
      {['failed', 'cancelled'].includes(node.status) && <div role="alert">本轮未完成交付</div>}
      <div className="delivery-round">
        {groups.length > 1 ? (
          <select aria-label="交付轮次" value={index} onChange={(e) => setIndex(Number(e.target.value))}>
            {groups.map((g, i) => (
              <option key={g.key} value={i}>
                {g.label}（{g.items.length}）
              </option>
            ))}
          </select>
        ) : (
          group.label
        )}
      </div>
      <DeliverySelection
        key={index}
        initialItem={selection?.group === index ? selection.item : undefined}
        group={group}
        title={node.title}
        onSave={onSave}
      />
    </dialog>
  );
}

function DeliverySelection({
  initialItem,
  group,
  title,
  onSave,
}: {
  initialItem: number | undefined;
  group: DeliveryGroup;
  title: string;
  onSave: (drafts: readonly ExtractedMaterialDraft[], derive: boolean) => void;
}) {
  const { client } = useStudio();
  const { items, source, round } = group;
  const [selected, setSelected] = useState(
    () => new Set<number>(initialItem !== undefined ? [initialItem] : items.length === 1 ? [0] : []),
  );
  const [separate, setSeparate] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const all = selected.size === items.length;
  const picked = useMemo(() => items.filter((_, i) => selected.has(i)), [items, selected]);
  const inspect = !all && !(separate && picked.length > 1) && picked.some(isWebFile);
  const [include, setInclude] = useState(true);
  const [links, setLinks] = useState<{
    picked: readonly Attachment[];
    extra: readonly Attachment[];
    failed?: boolean;
  }>();
  const pending = inspect && links?.picked !== picked;
  const extra = inspect && links?.picked === picked ? links.extra : [];
  useEffect(() => {
    if (!inspect) return;
    const controller = new AbortController();
    void linkedFiles(client, items, picked, controller.signal).then(
      (extra) => {
        if (!controller.signal.aborted) setLinks({ picked, extra });
      },
      () => {
        if (!controller.signal.aborted) setLinks({ picked, extra: [], failed: true });
      },
    );
    return () => controller.abort();
  }, [client, items, inspect, picked]);
  const mounted = useRef<HTMLDivElement>(null);
  async function download() {
    setBusy(true);
    setError('');
    try {
      const entries = [];
      for (const item of include ? [...picked, ...extra] : picked) {
        const result = await client.fetchBlob?.(item.blob.sha256);
        if (!result?.ok) throw Error('文件读取失败 · ' + item.name);
        entries.push({ name: item.name || '附件', bytes: result.value.bytes });
      }
      const a = document.createElement('a');
      a.href = URL.createObjectURL(selectionZip(entries));
      a.download = '交付文件.zip';
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 30000);
    } catch (e) {
      setError(e instanceof Error ? e.message : '下载失败');
    } finally {
      setBusy(false);
    }
  }
  async function save(derive: boolean) {
    setBusy(true);
    try {
      const batches =
        separate && picked.length > 1
          ? picked.map((item) => [item])
          : [include ? [...picked, ...extra] : picked];
      const drafts = await Promise.all(
        batches.map(async (files): Promise<ExtractedMaterialDraft> => {
          // Previewable files such as SVG must remain files when they cannot be image attachments.
          const asImages =
            files.length <= IMAGE_LIMITS.MAX_IMAGES_PER_TURN &&
            files.every(
              ({ blob }) =>
                IMAGE_LIMITS.ALLOWED_MIMES.some((mime) => mime === blob.mime) &&
                blob.size <= IMAGE_LIMITS.MAX_BYTES_PER_IMAGE,
            ) &&
            files.reduce((sum, item) => sum + item.blob.size, 0) <= IMAGE_LIMITS.MAX_TOTAL_IMAGE_BYTES;
          const kind = asImages ? 'image' : 'files';
          const draft = await customDraft(
            files.length === 1 || picked.length === 1 ? files[0]!.name! : `${title} · ${files.length} 个文件`,
            { kind, items: files },
            source,
          );
          return {
            ...draft,
            source: {
              kind,
              planNodeId: source,
              snapshotHash: draft.source.snapshotHash,
              ...(round ? { deliveryRound: round } : {}),
            },
          };
        }),
      );
      if (mounted.current) onSave(drafts, derive);
    } catch (e) {
      setError(e instanceof Error ? e.message : '转为素材失败');
      setBusy(false);
    }
  }
  return (
    <>
      <div className="delivery-select" ref={mounted}>
        <label>
          <input
            type="checkbox"
            disabled={busy}
            ref={(el) => {
              if (el) el.indeterminate = !all && selected.size > 0;
            }}
            checked={all}
            onChange={() => setSelected(new Set(all ? [] : items.map((_, i) => i)))}
          />
          全选
        </label>
        <span aria-live="polite">
          已选 {selected.size} / {items.length}
          {include && extra.length > 0 && ' · 共包含 ' + (selected.size + extra.length) + ' 个文件'}
        </span>
      </div>
      {pending ? (
        <small className="delivery-links">正在查找关联资源…</small>
      ) : inspect && links?.failed ? (
        <small className="delivery-links">无法识别关联资源，请手动勾选。</small>
      ) : (
        extra.length > 0 && (
          <div className="delivery-links">
            <label>
              <input
                type="checkbox"
                disabled={busy}
                checked={include}
                onChange={(ev) => setInclude(ev.target.checked)}
              />
              同时包含关联资源（{extra.length}）
            </label>
            <small>仅包含识别到的引用，动态加载的文件可手动勾选。</small>
          </div>
        )
      )}
      <section>
        {items.map(({ blob, name }, i) => (
          <div className="delivery-file" key={name + blob.sha256}>
            <label>
              <input
                type="checkbox"
                disabled={busy}
                ref={(el) => {
                  if (el) el.indeterminate = include && extra.includes(items[i]!);
                }}
                checked={selected.has(i)}
                onChange={() => {
                  const next = new Set(selected);
                  if (next.has(i)) next.delete(i);
                  else next.add(i);
                  setSelected(next);
                }}
              />
              <span title={name}>{name}</span>
              {include && extra.includes(items[i]!) && <small>随网页包含</small>}
            </label>
            <small>{blob.size < 1024 ? `${blob.size} B` : `${(blob.size / 1024).toFixed(1)} KB`}</small>
            {isWebFile(items[i]!) && <WebOpen files={items} entry={items[i]} delivery />}
            <DeliveryActions blob={blob} name={name} client={client} />
          </div>
        ))}
      </section>
      {error && <div role="alert">{error}</div>}
      <footer>
        {selected.size > 1 && (
          <div className="delivery-mode">
            <span>生成方式</span>
            <fieldset className="material-mode-switch" aria-label="生成方式" disabled={busy}>
              <button type="button" aria-pressed={!separate} onClick={() => setSeparate(false)}>
                合为一份
              </button>
              <button type="button" aria-pressed={separate} onClick={() => setSeparate(true)}>
                分别生成
              </button>
            </fieldset>
            <small aria-live="polite">将生成 {separate ? selected.size : 1} 份素材</small>
          </div>
        )}
        <button type="button" disabled={busy || pending || !selected.size} onClick={() => void download()}>
          下载已选 ({selected.size})
        </button>
        <button type="button" disabled={busy || pending || !selected.size} onClick={() => void save(true)}>
          转为素材并创建工作
        </button>
        <button
          type="button"
          className="mat-save"
          disabled={busy || pending || !selected.size}
          onClick={() => void save(false)}
        >
          转为素材
        </button>
      </footer>
    </>
  );
}

function DeliveryActions({
  blob,
  name,
  client,
}: {
  blob: import('@nan-studio/protocol').BlobRef;
  name: string;
  client: Pick<import('@nan-studio/protocol').ExtendedStudioClient, 'fetchBlob' | 'getBlobUrl'>;
}) {
  const [preview, setPreview] = useState<string | null>(null);
  const image = isPicture({ blob, name });
  async function open(download: boolean) {
    if (image && !download) {
      setPreview('');
      return;
    }
    const result = await client.fetchBlob?.(blob.sha256)?.catch(() => null);
    if (!result?.ok) {
      setPreview('文件读取失败');
      return;
    }
    if (!download) {
      setPreview(new TextDecoder().decode(result.value.bytes));
      return;
    }
    const url = URL.createObjectURL(
      new Blob([Uint8Array.from(result.value.bytes)], { type: 'application/octet-stream' }),
    );
    const a = document.createElement('a');
    a.href = url;
    a.download = name.split('/').pop() ?? name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  }
  return (
    <>
      <button type="button" onClick={() => void open(true)}>
        下载
      </button>
      {(image || blob.mime.startsWith('text/') || blob.mime === 'application/json') && (
        <button type="button" onClick={() => (preview === null ? void open(false) : setPreview(null))}>
          {preview === null ? '预览' : '收起'}
        </button>
      )}
      {preview === '' && image ? (
        <div className="delivery-image">
          {isSvg({ blob, name }) ? (
            <img alt={name} src={pictureUrl(client.getBlobUrl(blob.sha256), { blob, name })} />
          ) : (
            <BlobImage
              sha256={blob.sha256}
              src={client.getBlobUrl(blob.sha256)}
              alt={name}
              {...(client.fetchBlob ? { fetchBlob: (sha) => client.fetchBlob!(sha) } : {})}
            />
          )}
        </div>
      ) : (
        preview !== null && (
          <pre
            style={{
              whiteSpace: 'pre-wrap',
              overflowWrap: 'anywhere',
              maxHeight: 300,
              overflow: 'auto',
              width: '100%',
            }}
          >
            {preview}
          </pre>
        )
      )}
    </>
  );
}
