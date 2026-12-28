import type {
  DeliverySlot,
  FlowCatalogEntry,
  FlowDocument,
  FlowSourceNode,
  SubPlanItem,
} from '@nan-studio/protocol';
import { templateSlots } from '@nan-studio/protocol';
import { parseFlowDocumentSafe } from './flowGraphLayout.js';

export type ReferenceTab = 'inputs' | 'outputs' | 'uses';
export type ReferenceFocus = { id: string; tab: ReferenceTab; from?: string };

// Freeze legacy serial bindings in the editor draft before moving any flow line.
// "previous" is a prompt variable and must keep its original name.
export function templateDraft(doc: FlowDocument): FlowDocument {
  if (!doc.serialContext || doc.subPlan) return doc;
  const nodes = doc.nodes.map((n) => {
    if (
      n.kind !== 'task' ||
      n.contextFrom?.length ||
      n.contextFromOptional?.length ||
      n.deliveryInputs?.length ||
      n.inputs?.['previous'] !== undefined
    )
      return n;
    const seen = new Set([n.id]);
    let current = n.id;
    while (true) {
      const preds = doc.edges.filter((e) => !e.back && e.to === current);
      if (preds.length !== 1) return n;
      current = preds[0]!.from;
      if (seen.has(current)) return n;
      seen.add(current);
      const source = doc.nodes.find((x) => x.id === current);
      if (source?.kind === 'task')
        return { ...n, inputs: { ...n.inputs, previous: 'nodes.' + current + '.output' } };
      if (source?.kind !== 'gate') return n;
    }
  });
  return { ...doc, serialContext: false, nodes };
}

export function templateTasks(
  doc: FlowDocument,
  catalog: readonly FlowCatalogEntry[] = [],
): readonly FlowSourceNode[] {
  if (!doc.subPlan) return doc.nodes.filter((n) => n.kind === 'task');
  const items = doc.subPlan.filter((n) => n.kind === 'work' || n.kind === 'run');
  const get = (id: string) => parseFlowDocumentSafe(catalog.find((f) => f.id === id)?.rawJson) ?? undefined;
  const outputs = new Map(items.map((n) => [n.id, n.flowId ? templateSlots(get(n.flowId), get) : []]));
  return items.map((n) => ({
    id: n.id,
    kind: 'task',
    name: n.title,
    deliverySlots: outputs.get(n.id) ?? [],
    contextFrom: n.references?.flatMap((r) => (r.slot ? [] : [r.from])) ?? [],
    deliveryInputs:
      n.references?.flatMap(({ from, slot }) => {
        if (!slot) return [];
        const def = outputs.get(from)?.find((s) => s.id === slot);
        return [{ name: def?.name ?? '槽位失效', from, slot, type: def?.type ?? 'file', many: !!def?.many }];
      }) ?? [],
  }));
}
export function itemReferences(node: FlowSourceNode): SubPlanItem['references'] {
  return [
    ...(node.contextFrom ?? []).map((from) => ({ from })),
    ...(node.deliveryInputs ?? []).map(({ from, slot }) => ({ from, slot })),
  ];
}

export function inputRows(n: FlowSourceNode) {
  return [
    ...Object.entries(n.inputs ?? {}).flatMap(([key, value]) => {
      const match = /^nodes\.(.+)\.output(\?)?$/.exec(value.trim());
      return match ? [{ from: match[1]!, key, optional: !!match[2] }] : [];
    }),
    ...(n.contextFrom ?? []).map((from) => ({ from, optional: false })),
    ...(n.contextFromOptional ?? []).map((from) => ({ from, optional: true })),
    ...(n.deliveryInputs ?? []).map(({ from, slot, optional, name }) => ({
      from,
      slot,
      optional: !!optional,
      name,
    })),
  ] as { from: string; key?: string; slot?: string; optional: boolean; name?: string }[];
}
export type ReferenceRow = ReturnType<typeof inputRows>[number];
export function removeInput(node: FlowSourceNode, row: ReferenceRow): FlowSourceNode {
  if (row.slot)
    return {
      ...node,
      deliveryInputs: node.deliveryInputs?.filter((v) => v.from !== row.from || v.slot !== row.slot) ?? [],
    };
  if (row.key) {
    const inputs = { ...node.inputs };
    delete inputs[row.key];
    return { ...node, inputs };
  }
  const field = row.optional ? 'contextFromOptional' : 'contextFrom';
  return { ...node, [field]: node[field]?.filter((id) => id !== row.from) };
}
export function addInput(node: FlowSourceNode, from: string, slot?: DeliverySlot): FlowSourceNode {
  if (inputRows(node).some((v) => v.from === from && v.slot === slot?.id)) return node;
  if (!slot) {
    if (
      node.executor?.kind === 'agent' &&
      node.executor.prompt.template.includes('{{previous}}') &&
      node.inputs?.['previous'] === undefined
    )
      return { ...node, inputs: { ...node.inputs, previous: 'nodes.' + from + '.output' } };
    return { ...node, contextFrom: [...(node.contextFrom ?? []), from] };
  }
  const inputs = node.deliveryInputs ?? [];
  let name = slot.name;
  for (let i = 2; inputs.some((v) => v.name === name); i++) name = slot.name + ' ' + i;
  return {
    ...node,
    deliveryInputs: [...inputs, { from, slot: slot.id, name, type: slot.type, many: !!slot.many }],
  };
}
export function setOptional(n: FlowSourceNode, row: ReferenceRow, optional: boolean): FlowSourceNode {
  if (row.slot)
    return {
      ...n,
      deliveryInputs: (n.deliveryInputs ?? []).map((v) =>
        v.from === row.from && v.slot === row.slot ? { ...v, optional } : v,
      ),
    };
  if (row.key)
    return {
      ...n,
      inputs: { ...n.inputs, [row.key]: 'nodes.' + row.from + '.output' + (optional ? '?' : '') },
    };
  const field = optional ? 'contextFromOptional' : 'contextFrom';
  return { ...removeInput(n, row), [field]: [...(n[field] ?? []), row.from] };
}
