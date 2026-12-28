import {
  type ArtifactTransferRef,
  asNodeId,
  type DeliverySlot,
  type FlowNode,
  type WorkState,
} from '@nan-studio/protocol';
import type { BlobStore } from './ports/index.js';

function matches(file: ArtifactTransferRef, slot: DeliverySlot) {
  const path = file.path ?? '';
  if (slot.file && slot.file !== path && path.split('/').at(-1) !== slot.file) return false;
  switch (slot.type) {
    case 'image':
      return file.blob?.mime.startsWith('image/');
    case 'json':
    case 'list':
      return path.endsWith('.json');
    case 'text':
      return file.blob?.mime.startsWith('text/') || /\.(txt|log|md)$/i.test(path);
    default:
      return true;
  }
}
export async function bindDeliveries(
  slots: readonly DeliverySlot[],
  files: readonly ArtifactTransferRef[],
  blobs: BlobStore,
  ui: boolean,
) {
  const result: ArtifactTransferRef[] = [];
  for (const slot of slots) {
    const selected = files.filter((f) => matches(f, slot));
    if (!selected.length && (slot.required === 'always' || (slot.required === 'ui' && ui)))
      throw Error('缺少必需交付「' + slot.name + '」，请补交 ' + (slot.file ?? slot.type));
    if (selected.length > 1 && !slot.many) throw Error('「' + slot.name + '」匹配到多份文件，请只保留一份');
    for (const f of selected) {
      if (!f.blob || (blobs.verifyInput && !blobs.verifyInput(f.blob)))
        throw Error('交付原件不可读：' + slot.name);
      if (slot.type === 'json' || slot.type === 'list') {
        const bytes = await blobs.get(f.blob.sha256);
        try {
          if (!bytes) throw Error();
          const json = JSON.parse(new TextDecoder().decode(bytes));
          if (slot.type === 'list' && !Array.isArray(json) && !Array.isArray(json?.bugs)) throw Error();
          if (
            slot.file === 'BugList.json' &&
            !Array.isArray(json) &&
            (!Array.isArray(json?.bugs) || json.complete !== true)
          )
            throw Error();
        } catch {
          throw Error('「' + slot.name + '」格式无效或检查未完成，请补齐后重试');
        }
      }
      result.push({ ...f, deliverySlot: slot.id });
    }
  }
  return result;
}
export function deliveryInputs(work: WorkState, node: FlowNode, blobs: BlobStore) {
  const lines: string[] = [];
  for (const input of node.deliveryInputs ?? []) {
    const source = work.nodes[asNodeId(input.from)];
    const files =
      source?.status === 'completed'
        ? source.output?.deliveries?.filter((f) => f.deliverySlot === input.slot)
        : undefined;
    if (!files?.length && !input.optional) throw Error('待补齐输入「' + input.name + '」，请检查上游交付');
    for (const f of files ?? []) {
      if (!f.blob || (blobs.verifyInput && !blobs.verifyInput(f.blob)))
        throw Error('引用原件损坏：' + input.name);
      lines.push(
        JSON.stringify({
          输入: input.name,
          文件: f.path,
          只读位置: blobs.localTextPath?.(f.blob.sha256) ?? f.blob.sha256,
        }),
      );
    }
  }
  return lines.join('\n');
}
export function slotDirectory(turnId: string) {
  return JSON.stringify(['step', turnId]);
}
