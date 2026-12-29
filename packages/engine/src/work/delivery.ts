import type { BlobStore } from '../ports/index.js';

// Shared allowance for all upstream content in one prompt. Count UTF-16
// units when the provider does not publish a tokenizer.
export function deliveryBudget(blobs: BlobStore, reserved: number, limit = 64000) {
  let remaining = Math.max(0, limit - reserved);
  return async (text: string, copies = 1): Promise<string> => {
    const cost = text.length * copies;
    if (cost <= remaining || !blobs.localTextPath) {
      remaining -= cost;
      return text;
    }
    const ref = await blobs.put(new TextEncoder().encode(text), 'text/plain');
    const path = blobs.localTextPath(ref.sha256);
    const note = `[上下文预算不足，已转为摘录；请读取全文文件：${path}]`;
    const available = Math.max(0, Math.floor(remaining / copies) - note.length - 2);
    const part = text.slice(0, Math.min(600, available)).replace(/[\uD800-\uDBFF]$/, '');
    const result = `${part}…\n${note}`;
    remaining -= result.length * copies;
    return result;
  };
}
