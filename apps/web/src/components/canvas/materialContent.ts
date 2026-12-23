import type { RemoteStudioClient } from '@nan-studio/client';
import type {
  Attachment,
  CanvasMaterialNode,
  ExtractedMaterialDraft,
  PlanId,
  PlanNodeId,
} from '@nan-studio/protocol';
import { formatMaterialSnapshotSummary } from './canvasSidecarStore.js';

export const INLINE_MATERIAL_CHARS = 12000;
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
export function fullText(m: CanvasMaterialNode) {
  const s = m.snapshot;
  if (s.kind === 'text') return s.text;
  if (s.kind === 'turn') return s.assistantText || s.userPrompt;
  if (s.kind === 'artifact') return s.text ?? '';
  if (s.kind === 'diff')
    return s.patch || s.files.map((f) => `${f.path} +${f.insertions} -${f.deletions}`).join('\n');
  return formatMaterialSnapshotSummary(m, Number.MAX_SAFE_INTEGER);
}
export function fullBlob(m: CanvasMaterialNode) {
  const s = m.snapshot;
  if (s.kind === 'turn' || s.kind === 'diff') return s.fullContent;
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
      if (blobTextCache.size >= MAX_BLOB_TEXT_CACHE) {
        const oldestKey = blobTextCache.keys().next().value;
        if (oldestKey !== undefined) {
          blobTextCache.delete(oldestKey);
        }
      }
      blobTextCache.set(sha256, decoded);
      return decoded;
    })
    .finally(() => {
      blobTextInFlight.delete(sha256);
    });

  blobTextInFlight.set(sha256, promise);
  return promise;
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
