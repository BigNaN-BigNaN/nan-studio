import type { RemoteStudioClient } from '@nan-studio/client';
import {
  type Attachment,
  type CanvasMaterialNode,
  type ExtractedMaterialDraft,
  INLINE_MATERIAL_CHARS,
  type PlanId,
  type PlanNodeId,
  resolveCanvasMaterialBody,
} from '@nan-studio/protocol';
import {
  type MarkdownChecklistItem,
  parseMarkdownChecklist,
  setMarkdownChecklistItem,
} from '../../conversation/MarkdownView.js';
import { formatMaterialSnapshotSummary } from '../display/canvasSidecarStore.js';
import type { SidecarChange } from '../display/sidecarSaveQueue.js';

export { INLINE_MATERIAL_CHARS };
export type MaterialBodyVersion = 'current' | 'original';
export async function customDraft(
  title: string,
  snapshot:
    | { kind: 'text'; text: string }
    | { kind: 'files'; items: readonly Attachment[] }
    | { kind: 'image'; items: readonly Attachment[] },
  planNodeId?: PlanNodeId,
): Promise<ExtractedMaterialDraft> {
  const bytes = new TextEncoder().encode(JSON.stringify(snapshot));
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  const snapshotHash = Array.from(new Uint8Array(hash), (n) => n.toString(16).padStart(2, '0')).join('');
  return {
    title,
    createdAtMs: Date.now(),
    snapshot,
    source: { kind: snapshot.kind, snapshotHash, ...(planNodeId ? { planNodeId } : {}) },
  };
}
export function fullText(m: CanvasMaterialNode, version: MaterialBodyVersion = 'current') {
  const s = m.snapshot;
  const body = resolveCanvasMaterialBody(s, version);
  if (body) return body.kind === 'inline' ? body.text : '';
  if (s.kind === 'artifact') return s.text ?? '';
  if (s.kind === 'diff')
    return s.patch || s.files.map((f) => `${f.path} +${f.insertions} -${f.deletions}`).join('\n');
  return formatMaterialSnapshotSummary(m, Number.MAX_SAFE_INTEGER);
}
export function fullBlob(m: CanvasMaterialNode, version: MaterialBodyVersion = 'current') {
  const s = m.snapshot;
  const body = resolveCanvasMaterialBody(s, version);
  if (body?.kind === 'blob') return body.ref;
  if (s.kind === 'diff') return s.fullContent;
  if (s.kind === 'artifact' && m.source.kind === 'artifact' && (s.binary || s.truncated))
    return m.source.blobRef;
  return undefined;
}

const MAX_BLOB_TEXT_CACHE = 40;
const blobTextCache = new Map<string, string>();
const blobTextInFlight = new Map<string, Promise<string>>();

/**
 * Fetch and UTF-8 decode a material's full content blob, deduplicated by sha256.
 */
export async function fetchMaterialBlobText(client: RemoteStudioClient, sha256: string): Promise<string> {
  const cached = blobTextCache.get(sha256);
  if (cached !== undefined) {
    // Refresh insertion order for LRU eviction.
    blobTextCache.delete(sha256);
    blobTextCache.set(sha256, cached);
    return cached;
  }

  const existing = blobTextInFlight.get(sha256);
  if (existing) return existing;

  const promise = client
    .fetchBlob(sha256)
    .then((res) => {
      if (!res.ok) {
        throw new Error(res.error.message);
      }
      if (res.value.bytes.slice(0, 4096).includes(0)) {
        throw new Error('二进制文件不支持文本预览');
      }
      const decoded = new TextDecoder('utf8', { fatal: true }).decode(res.value.bytes);
      rememberMaterialText(sha256, decoded);
      return decoded;
    })
    .finally(() => {
      blobTextInFlight.delete(sha256);
    });

  blobTextInFlight.set(sha256, promise);
  return promise;
}
function rememberMaterialText(sha256: string, text: string) {
  if (blobTextCache.size >= MAX_BLOB_TEXT_CACHE) {
    const oldestKey = blobTextCache.keys().next().value;
    if (oldestKey !== undefined) blobTextCache.delete(oldestKey);
  }
  blobTextCache.set(sha256, text);
}

export type MaterialBodyEdit =
  | { readonly kind: 'text'; readonly text: string }
  | { readonly kind: 'restore' }
  | {
      readonly kind: 'check';
      readonly source: string;
      readonly sourceBlobSha?: string;
      readonly item: MarkdownChecklistItem;
      readonly checked: boolean;
    };

function checklistShape(source: string) {
  const parts: string[] = [];
  let start = 0;
  for (const { markerOffset } of parseMarkdownChecklist(source)) {
    parts.push(source.slice(start, markerOffset));
    start = markerOffset + 1;
  }
  parts.push(source.slice(start));
  return parts.join('\0');
}

export function changeMaterialBody(
  material: CanvasMaterialNode,
  edit: MaterialBodyEdit,
  loadedText?: string,
): CanvasMaterialNode {
  const { snapshot } = material;
  if (snapshot.kind !== 'turn' && snapshot.kind !== 'text') throw Error('此素材无法编辑正文');
  if (edit.kind === 'restore') {
    if (snapshot.kind !== 'turn') return material;
    const { editedBody: _editedBody, ...original } = snapshot;
    return { ...material, snapshot: original };
  }
  let text = edit.kind === 'text' ? edit.text : (loadedText ?? cachedMaterialText(material));
  if (edit.kind === 'check') {
    if (text === undefined) throw Error('完整内容尚未就绪');
    if (checklistShape(text) !== checklistShape(edit.source)) throw Error('清单内容已变更，请重新选择。');
    text = setMarkdownChecklistItem(text, edit.item, edit.checked);
  }
  if (!text?.trim()) throw Error('请输入正文');
  return {
    ...material,
    snapshot:
      snapshot.kind === 'text'
        ? { ...snapshot, text }
        : { ...snapshot, editedBody: { kind: 'inline', text } },
  };
}

export function materialSidecarChange(
  client: RemoteStudioClient,
  id: string,
  options: {
    readonly original?: CanvasMaterialNode | undefined;
    readonly edit?: MaterialBodyEdit;
    readonly title?: string;
    readonly width?: number;
  },
): SidecarChange {
  const { edit, title, width } = options;
  const find = (state: Parameters<SidecarChange['project']>[0]) => {
    const material = state.materials.find((item) => item.id === id);
    if (!material) throw Error('素材已移除');
    if (!('snapshot' in material)) {
      if (!options.original || options.original.id !== id) throw Error('请先展开素材');
      return { ...options.original, ...material };
    }
    return material;
  };
  const checklistText = (material: CanvasMaterialNode) => {
    const blob = fullBlob(material);
    return blob && edit?.kind === 'check' && blob.sha256 === edit.sourceBlobSha
      ? edit.source
      : cachedMaterialText(material);
  };
  const update = (material: CanvasMaterialNode, loadedText?: string) => {
    const updated = { ...material, title: title ?? material.title, width: width ?? material.width };
    return edit ? changeMaterialBody(updated, edit, loadedText) : updated;
  };
  const replace = (state: Parameters<SidecarChange['project']>[0], material: CanvasMaterialNode) => ({
    ...state,
    materials: state.materials.map((item) => (item.id === id ? material : item)),
  });
  return {
    project: (state) => {
      const material = find(state);
      const loadedText = edit?.kind === 'check' ? checklistText(material) : undefined;
      // An intervening write can point at another blob. Resolve it when replaying the intent.
      if (edit?.kind === 'check' && loadedText === undefined) return state;
      return replace(state, update(material, loadedText));
    },
    prepare: async (state) => {
      const material = find(state);
      let loadedText = edit?.kind === 'check' ? checklistText(material) : undefined;
      const blob = edit?.kind === 'check' ? fullBlob(material) : undefined;
      if (blob && loadedText === undefined) loadedText = await fetchMaterialBlobText(client, blob.sha256);
      const next = update(material, loadedText);
      return replace(state, edit ? await saveMaterialBody(client, next) : next);
    },
  };
}

export function cachedMaterialText(material: CanvasMaterialNode): string | undefined {
  const blob = fullBlob(material);
  return blob ? blobTextCache.get(blob.sha256) : fullText(material);
}

export async function saveMaterialBody(client: RemoteStudioClient, material: CanvasMaterialNode) {
  const { snapshot } = material;
  if (snapshot.kind === 'text') {
    const draft = await customDraft(material.title, snapshot);
    return { ...material, source: { ...material.source, snapshotHash: draft.source.snapshotHash } };
  }
  const body = snapshot.kind === 'turn' ? snapshot.editedBody : undefined;
  if (snapshot.kind !== 'turn' || body?.kind !== 'inline' || body.text.length <= INLINE_MATERIAL_CHARS) {
    return material;
  }
  const result = await client.uploadBlob(new TextEncoder().encode(body.text), 'text/plain');
  if (!result.ok) throw Error(result.error.message);
  rememberMaterialText(result.value.sha256, body.text);
  return {
    ...material,
    snapshot: { ...snapshot, editedBody: { kind: 'blob' as const, ref: result.value } },
  };
}

export function materialImages(materials: readonly CanvasMaterialNode[]) {
  return materials.flatMap((m) => (m.snapshot.kind === 'image' ? m.snapshot.items : []));
}
export async function prepareMaterialContext(
  client: RemoteStudioClient,
  id: PlanId,
  materials: readonly CanvasMaterialNode[],
) {
  const refs = new Map<string, string>();
  async function path(hash: string) {
    const result = await client.materialReference(id, hash);
    if (!result.ok) throw new Error(result.error.message);
    return result.value.path;
  }
  let available = INLINE_MATERIAL_CHARS;
  for (const m of materials) {
    const s = m.snapshot;
    if (s.kind === 'files') {
      const list = [];
      for (const item of s.items)
        list.push(`${item.name ?? '文件'}（只读快照） · ${await path(item.blob.sha256)}`);
      refs.set(m.id, list.join('\n'));
      continue;
    }
    if (s.kind === 'image') continue;
    const blob = fullBlob(m);
    if (blob) {
      refs.set(m.id, `完整内容请读取只读快照文件 ${await path(blob.sha256)}`);
      continue;
    }
    const text = fullText(m);
    if (text.length > available) {
      const saved = await client.uploadBlob(new TextEncoder().encode(text), 'text/plain');
      if (!saved.ok) throw new Error(saved.error.message);
      refs.set(m.id, `完整内容请读取只读快照文件 ${await path(saved.value.sha256)}`);
    } else available -= text.length;
  }
  return refs;
}
