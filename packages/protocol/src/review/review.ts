import type { BlobRef } from '../kernel/blob.js';
import type { NodeId } from '../kernel/brand.js';

export interface DecisionChainItem {
  readonly at: number;
  readonly kind: 'approved' | 'rejected' | 'retried' | 'rerun' | 'awaiting_gate';
  readonly nodeId: NodeId;
  readonly attempt: number;
  readonly feedback?: string;
  readonly rejectTarget?: NodeId;
}

export type ReviewInfoBlock =
  | { readonly kind: 'text'; readonly title: string; readonly body: string }
  | { readonly kind: 'markdown'; readonly title: string; readonly body: string }
  | { readonly kind: 'blob'; readonly title: string; readonly ref: BlobRef; readonly mime?: string };
