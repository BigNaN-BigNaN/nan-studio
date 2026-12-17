import type { EventId, StreamId } from './brand.js';
import { asStreamId } from './brand.js';

export type AggregateKind = 'work' | 'run' | 'lease' | 'locks' | 'case';

export interface EventEnvelope<T extends string = string, P = unknown> {
  readonly streamId: StreamId;
  readonly seq: number;
  readonly eventId: EventId;
  readonly occurredAtMs: number;
  readonly schemaV?: number;
  readonly type: T;
  readonly payload: P;
}

export type AnyEnvelope = EventEnvelope<string, unknown>;

export function makeStreamId(kind: AggregateKind, id: string): StreamId {
  return asStreamId(`${kind}:${id}`);
}

export function parseStreamId(
  streamId: StreamId,
): { readonly kind: AggregateKind; readonly id: string } | null {
  const idx = streamId.indexOf(':');
  if (idx <= 0) return null;
  const kind = streamId.slice(0, idx);
  const id = streamId.slice(idx + 1);
  if (kind === 'work' || kind === 'run' || kind === 'lease' || kind === 'locks' || kind === 'case') {
    return { kind, id };
  }
  return null;
}
