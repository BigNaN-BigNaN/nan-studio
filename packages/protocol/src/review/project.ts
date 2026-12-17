import type { EventEnvelope } from '../kernel/envelope.js';
import type { WorkEvent } from '../work/events.js';
import type { DecisionChainItem } from './review.js';

export function projectDecisionChain(
  events: readonly EventEnvelope<string, unknown>[],
): readonly DecisionChainItem[] {
  const items: DecisionChainItem[] = [];
  for (const env of events) {
    const ev = { type: env.type, payload: env.payload } as WorkEvent;
    if (ev.type === 'node.awaiting') {
      items.push({
        at: env.occurredAtMs,
        kind: 'awaiting_gate',
        nodeId: ev.payload.nodeId,
        attempt: ev.payload.attempt,
      });
    } else if (ev.type === 'node.completed' && ev.payload.by === 'human') {
      items.push({
        at: env.occurredAtMs,
        kind: 'approved',
        nodeId: ev.payload.nodeId,
        attempt: ev.payload.attempt,
        ...(ev.payload.comment !== undefined ? { feedback: ev.payload.comment } : {}),
      });
    } else if (ev.type === 'flow.rewound') {
      if (ev.payload.kind === 'reject') {
        items.push({
          at: env.occurredAtMs,
          kind: 'rejected',
          nodeId: ev.payload.sourceNodeId,
          attempt: ev.payload.count,
          ...(ev.payload.reason !== undefined ? { feedback: ev.payload.reason } : {}),
          rejectTarget: ev.payload.targetNodeId,
        });
      } else if (ev.payload.kind === 'rerun') {
        items.push({
          at: env.occurredAtMs,
          kind: 'rerun',
          nodeId: ev.payload.targetNodeId,
          attempt: ev.payload.count,
          ...(ev.payload.reason !== undefined ? { feedback: ev.payload.reason } : {}),
        });
      }
    } else if (ev.type === 'node.started' && ev.payload.cause === 'retry') {
      items.push({
        at: env.occurredAtMs,
        kind: 'retried',
        nodeId: ev.payload.nodeId,
        attempt: ev.payload.attempt,
      });
    }
  }
  return items;
}
