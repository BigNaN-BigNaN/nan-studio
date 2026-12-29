import { type DispatchAck, ok, type PlanState } from '@nan-studio/protocol';
import type { StudioHttpDeps } from '../http.js';
export function graph(plan: PlanState) {
  return {
    planId: plan.id,
    title: plan.brief.title,
    status: plan.status,
    seq: plan.lastSeq,
    edges: plan.edges,
    nodes: plan.nodes.map((n) => ({
      id: n.id,
      title: n.title,
      kind: n.kind,
      draft: n.draft,
      status: n.status,
      ...(n.kind === 'work' ? { flowId: n.flowId, workId: n.workId } : {}),
      ...(n.wish
        ? { wish: { name: n.wish.name, phase: n.well?.phase, rounds: n.well?.rounds } }
        : n.kind === 'run'
          ? { runId: n.runId }
          : {}),
      ...(n.kind === 'join' ? { dependsOn: n.dependsOn } : {}),
      ...(n.sourceRefs
        ? {
            sourceRefs: {
              nodeIds: n.sourceRefs.nodeIds,
              materialIds: n.sourceRefs.materialIds,
              rounds: n.sourceRefs.rounds,
              slots: n.sourceRefs.slots,
            },
          }
        : {}),
    })),
  };
}

export async function describeReceipt(
  deps: StudioHttpDeps,
  operationId: string,
  ack: DispatchAck,
  names: readonly (string | null)[] = [],
) {
  const { streamId, fromSeq, toSeq } = ack;
  const events = (await deps.eventStore.read(streamId, fromSeq - 1)).filter((e) => e.seq <= toSeq);
  const nodeIds = events.flatMap((e) =>
    e.type === 'plan.branch_added' || e.type === 'plan.join_added'
      ? [(e.payload as { node: { id: string } }).node.id]
      : [],
  );
  const edgeIds = events.flatMap((e) =>
    e.type === 'plan.edge_added' ? [(e.payload as { edge: { id: string } }).edge.id] : [],
  );
  const aliases = Object.fromEntries(names.flatMap((name, index) => (name ? [[name, nodeIds[index]]] : [])));
  const [kind, ...key] = streamId.split(':');
  return ok({
    operationId,
    status: fromSeq > toSeq ? 'unchanged' : 'applied',
    changed: fromSeq <= toSeq,
    target: { [kind + 'Id']: key.join(':'), nodeIds, edgeIds },
    aliases,
    revision: { streamId, seq: toSeq },
  });
}
