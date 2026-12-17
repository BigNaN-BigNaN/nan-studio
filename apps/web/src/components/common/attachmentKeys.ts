import type { Attachment } from '@nan-studio/protocol';

export interface KeyedAttachment {
  readonly att: Attachment;
  readonly key: string;
  readonly order: number;
}

/**
 * Generates stable unique React keys for attachments without relying on array index.
 */
export function keyAttachments(items: readonly Attachment[]): readonly KeyedAttachment[] {
  const seen = new Map<string, number>();
  return items.map((att, pos) => {
    const count = (seen.get(att.blob.sha256) ?? 0) + 1;
    seen.set(att.blob.sha256, count);
    return {
      att,
      key: `${att.blob.sha256}#${count}`,
      order: pos + 1,
    };
  });
}
