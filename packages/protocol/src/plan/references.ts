import type { DeliverySlot, FlowDocument } from '../flow/source.js';
import type { PlanNodeId } from '../kernel/brand.js';
import type { PlanNode, PlanNodeSourceRefs, PlanProposal } from './state.js';

export function publicSlots(flow?: FlowDocument): readonly DeliverySlot[] {
  return flow?.nodes?.flatMap((n) => n.deliverySlots?.filter((slot) => slot.exposed) ?? []) ?? [];
}
// Slot identity belongs to a particular publishing step, even for two copies of the same template.
export const publishedSlotId = (step: string, id: string) => JSON.stringify([step, id]);
function expose(step: string, title: string, slots: readonly DeliverySlot[]) {
  return slots.map((slot) => ({
    ...slot,
    id: publishedSlotId(step, slot.id),
    name: title + ' · ' + slot.name,
  }));
}
export function proposalSlots(proposal?: PlanProposal): readonly DeliverySlot[] {
  return (
    proposal?.steps.flatMap((s) =>
      s.kind === 'propose_branch' && s.publishOutput && s.tempId
        ? expose(
            s.tempId,
            s.title,
            s.subPlan ? proposalSlots(s.subPlan) : publicSlots(s.inlineFlow ?? s.templateSnapshot),
          )
        : [],
    ) ?? []
  );
}
export function templateSlots(
  flow: FlowDocument | undefined,
  get: (id: string) => FlowDocument | undefined,
  stack: readonly string[] = [],
): readonly DeliverySlot[] {
  if (!flow || stack.includes(flow.id)) return [];
  if (!flow.subPlan) return publicSlots(flow);
  return flow.subPlan.flatMap((n) =>
    n.publishOutput && n.flowId
      ? expose(n.id, n.title, templateSlots(get(n.flowId), get, [...stack, flow.id]))
      : [],
  );
}
// A file choice includes the round and content identity. A later upload at the same path cannot replace it.
export function fileSlot(f: NonNullable<PlanNode['artifactRefs']>[number]) {
  return (
    f.deliverySlot ??
    (f.blob ? '@file/' + (f.deliveryRound ?? 1) + '/' + f.blob.sha256 + '/' + (f.path ?? '') : '')
  );
}
export function fileOutputs(
  n: Pick<PlanNode, 'artifactRefs' | 'previousDeliveries'>,
  round?: number,
): readonly DeliverySlot[] {
  const files =
    (round && n.previousDeliveries?.find((d) => d.round === round)?.files) || n.artifactRefs || [];
  return files
    .filter((f) => !f.deliverySlot && f.blob && (!round || (f.deliveryRound ?? 1) === round))
    .map((f) => ({
      id: fileSlot(f),
      name: f.path ?? '交付文件',
      type: 'file',
      required: 'always',
      exposed: true,
    }));
}
export function selectReference(
  refs: PlanNodeSourceRefs | undefined,
  kind: 'node' | 'material',
  id: string,
  enabled: boolean,
): PlanNodeSourceRefs {
  const ids = new Set(refs?.nodeIds),
    materials = new Set(refs?.materialIds);
  const rounds = { ...refs?.rounds },
    slots = { ...refs?.slots };
  if (kind === 'node') {
    if (enabled) ids.add(id as PlanNodeId);
    else {
      ids.delete(id as PlanNodeId);
      delete rounds[id];
      delete slots[id];
    }
  } else if (enabled) materials.add(id);
  else materials.delete(id);
  return {
    nodeIds: [...ids],
    materialIds: [...materials],
    ...(refs?.review ? { review: true } : {}),
    ...(refs?.reviewSources
      ? {
          reviewSources: Object.fromEntries(
            Object.entries(refs.reviewSources).filter(([key, src]) =>
              key === 'delivery' ? ids.has(src as PlanNodeId) : materials.has(src),
            ),
          ),
        }
      : {}),
    ...(Object.keys(rounds).length ? { rounds } : {}),
    ...(Object.keys(slots).length ? { slots } : {}),
  };
}
/** An omitted slot removes an unambiguous selection only. Replacing a pinned round requires explicit removal. */
export function editNodeReference(
  prev: PlanNodeSourceRefs | undefined,
  id: PlanNodeId,
  add: boolean,
  slot?: string,
  round?: number,
): PlanNodeSourceRefs {
  const prior = prev?.rounds?.[id];
  if (
    round !== undefined &&
    (!Number.isSafeInteger(round) || round < 1 || ((prior !== undefined || !add) && prior !== round))
  )
    throw Error('已选轮次不同，请先核对原引用');
  const selected = new Set(prev?.slots?.[id] ?? []);
  if (slot) {
    if (add) selected.add(slot);
    else if (!selected.delete(slot)) throw Error('未选中该槽位');
  } else if (!add && selected.size > 1) throw Error('已选多个输出，请指定要移除的槽位');
  const keep = add || Boolean(slot && selected.size);
  const refs = selectReference(prev, 'node', id, keep);
  return {
    ...refs,
    ...(keep && slot ? { slots: { ...refs.slots, [id]: [...selected] } } : {}),
    ...(add && round ? { rounds: { ...refs.rounds, [id]: round } } : {}),
  };
}

type RefNode = Pick<PlanNode, 'id' | 'kind' | 'draft' | 'sourceRefs' | 'inputReceipt' | 'plannerDraftOrigin'>;
export function legacySources(
  target: RefNode,
  nodes: readonly RefNode[],
  edges: readonly { from: PlanNodeId; to: PlanNodeId }[],
) {
  const nodeIds = new Set<PlanNodeId>(),
    materialIds = new Set<string>();
  if (
    target.draft &&
    !target.sourceRefs?.explicit &&
    !target.inputReceipt &&
    ['run', 'work', 'planner'].includes(target.kind)
  ) {
    const queue = new Set([target.id]);
    if (target.plannerDraftOrigin) queue.add(target.plannerDraftOrigin.anchorNodeId);
    for (const id of queue) {
      const n = nodes.find((x) => x.id === id);
      if (n && id !== target.id) {
        if (['run', 'work', 'planner', 'join'].includes(n.kind) && !target.sourceRefs?.nodeIds.includes(id))
          nodeIds.add(id);
        for (const mid of n.sourceRefs?.materialIds ?? [])
          if (!target.sourceRefs?.materialIds.includes(mid)) materialIds.add(mid);
      }
      for (const edge of edges) if (edge.to === id) queue.add(edge.from);
    }
  }
  return { nodeIds: [...nodeIds], materialIds: [...materialIds] };
}
