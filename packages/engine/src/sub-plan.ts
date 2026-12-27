import {
  type AssistantStep,
  asAgentId,
  asPlanNodeId,
  type FlowDocument,
  flowRelays,
  type PlanProposal,
  validSubPlan,
} from '@nan-studio/protocol';

type Catalog = Readonly<Record<string, unknown>>;
export function snapshotSubPlan(
  doc: FlowDocument,
  goal: string,
  catalog: Catalog,
  stack: readonly string[] = [],
): PlanProposal {
  if (!doc.subPlan || !validSubPlan(doc.subPlan) || stack.includes(doc.id))
    throw Error('子规划结构无效或存在循环引用：' + [...stack, doc.id].join(' → '));
  const steps: AssistantStep[] = doc.subPlan.map((item) => {
    const base = { title: item.title, tempId: item.id, ...(item.relays ? { relayChain: item.relays } : {}) };
    const dependsOn = item.parents.map((id) => asPlanNodeId(id));
    const parent = dependsOn[0] ? { parentNodeId: dependsOn[0] } : {};
    if (item.kind === 'join') return { ...base, kind: 'propose_join', dependsOn };
    if (item.kind === 'branch_merge') return { ...base, kind: 'propose_branch_merge', dependsOn };
    if (item.kind === 'branch_fork') return { ...base, kind: 'propose_branch_fork', ...parent };
    const task = (item.goal || '{{work.goal}}').replaceAll('{{work.goal}}', () => goal);
    const child =
      item.flowId && Object.hasOwn(catalog, item.flowId) ? (catalog[item.flowId] as FlowDocument) : undefined;
    if (item.flowId && !child) throw Error('引用的子规划不存在：' + item.flowId);
    const relays = item.relays ?? (item.relay ? [item.relay] : flowRelays(child));
    return {
      ...base,
      ...parent,
      kind: 'propose_branch',
      nodeKind: item.kind,
      goal: task,
      ...(item.agentId ? { agentId: asAgentId(item.agentId) } : {}),
      ...(item.flowId ? { flowId: item.flowId } : {}),
      ...(child?.subPlan ? { subPlan: snapshotSubPlan(child, task, catalog, [...stack, doc.id]) } : {}),
      ...(item.includeGate !== undefined ? { includeGate: item.includeGate } : {}),
      ...(relays.length ? { relayChain: relays } : {}),
    };
  });
  return { summary: doc.name, steps };
}
export function bindSubPlans(proposal: PlanProposal, catalog: Catalog): PlanProposal {
  return {
    ...proposal,
    steps: proposal.steps.map((step) => {
      if (step.kind !== 'propose_branch') return step;
      const { subPlan: _snapshot, flowRelay: _relay, relayChain: _chain, ...clean } = step;
      const flow =
        step.inlineFlow ??
        (step.flowId && Object.hasOwn(catalog, step.flowId)
          ? (catalog[step.flowId] as FlowDocument)
          : undefined);
      return {
        ...clean,
        ...(flow?.subPlan ? { subPlan: snapshotSubPlan(flow, step.goal, catalog) } : {}),
        ...(flowRelays(flow).length ? { relayChain: flowRelays(flow) } : {}),
      };
    }),
  };
}
