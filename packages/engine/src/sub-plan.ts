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
type Values = Readonly<Record<string, import('@nan-studio/protocol').JsonValue>>;
export function validateFlowInput(doc: FlowDocument, values?: Values) {
  for (const [name, field] of Object.entries(doc.inputSchema?.fields ?? {})) {
    const value = values?.[name] ?? field.default;
    if (value === undefined) {
      if (field.required && name !== 'goal') return '缺少子规划入参：' + name;
      continue;
    }
    if (field.type !== 'json' && typeof value !== field.type) return '入参类型不符：' + name;
  }
  return undefined;
}
export function snapshotSubPlan(
  doc: FlowDocument,
  goal: string,
  catalog: Catalog,
  stack: readonly string[] = [],
  input: Values = {},
): PlanProposal {
  if (
    ![1, 2].includes(doc.schemaVersion ?? 1) ||
    !['canvas', 'lite', 'blueprint'].includes(doc.profile ?? 'lite')
  )
    throw Error('子规划版本无效：' + doc.id);
  if (!doc.subPlan || !validSubPlan(doc.subPlan) || stack.includes(doc.id))
    throw Error('子规划结构无效或存在循环引用：' + [...stack, doc.id].join(' → '));
  const steps: AssistantStep[] = doc.subPlan.map((item) => {
    const base = { title: item.title, tempId: item.id, ...(item.relays ? { relayChain: item.relays } : {}) };
    const dependsOn = item.parents.map((id) => asPlanNodeId(id));
    const parent = dependsOn[0] ? { parentNodeId: dependsOn[0] } : {};
    if (item.kind === 'join') return { ...base, kind: 'propose_join', dependsOn };
    if (item.kind === 'branch_merge') return { ...base, kind: 'propose_branch_merge', dependsOn };
    if (item.kind === 'branch_fork') return { ...base, kind: 'propose_branch_fork', ...parent };
    const task = (item.goal || '{{work.goal}}').replace(
      /\{\{(?:work\.goal|input\.([\w-]+))\}\}/g,
      (match, key: string | undefined) => {
        if (!key) return goal;
        const value = input[key] ?? doc.inputSchema?.fields[key]?.default;
        return value === undefined ? match : typeof value === 'string' ? value : JSON.stringify(value);
      },
    );
    const child =
      item.flowId && Object.hasOwn(catalog, item.flowId) ? (catalog[item.flowId] as FlowDocument) : undefined;
    if (
      child &&
      (![1, 2].includes(child.schemaVersion ?? 1) ||
        !['canvas', 'lite', 'blueprint'].includes(child.profile ?? 'lite'))
    )
      throw Error('引用了不支持的子规划版本：' + item.id + ' → ' + item.flowId);
    if (child) {
      const invalid = validateFlowInput(child, input);
      if (invalid) throw Error(item.id + ' · ' + invalid);
    }
    if (item.flowId && !child) throw Error('引用的子规划不存在：' + item.flowId);
    const relays = item.relays ?? (item.relay ? [item.relay] : flowRelays(child));
    return {
      ...base,
      ...parent,
      kind: 'propose_branch',
      nodeKind: item.kind,
      ...(item.takeInputs ? { takeInputs: true } : {}),
      ...(item.publishOutput ? { publishOutput: true } : {}),
      goal: task,
      ...(item.agentId ? { agentId: asAgentId(item.agentId) } : {}),
      ...(item.flowId ? { flowId: item.flowId } : {}),
      ...(child && !child.subPlan ? { templateSnapshot: child, flowInput: input } : {}),
      ...(child?.subPlan
        ? { subPlan: snapshotSubPlan(child, task, catalog, [...stack, doc.id], input) }
        : {}),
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
      const {
        templateSnapshot: _unsafe,
        flowInput: _input,
        subPlan: _snapshot,
        flowRelay: _relay,
        relayChain: _chain,
        ...clean
      } = step;
      const flow =
        step.inlineFlow ??
        (step.flowId && Object.hasOwn(catalog, step.flowId)
          ? (catalog[step.flowId] as FlowDocument)
          : undefined);
      return {
        ...clean,
        ...(flow && !flow.subPlan && !step.inlineFlow ? { templateSnapshot: flow } : {}),
        ...(flow?.subPlan ? { subPlan: snapshotSubPlan(flow, step.goal, catalog) } : {}),
        ...(flowRelays(flow).length ? { relayChain: flowRelays(flow) } : {}),
      };
    }),
  };
}
