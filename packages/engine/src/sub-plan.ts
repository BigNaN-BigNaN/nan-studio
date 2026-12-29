import {
  type AssistantStep,
  asAgentId,
  asPlanNodeId,
  type FlowDocument,
  flowRelays,
  type PlanProposal,
  templateSlots,
  validSubPlan,
} from '@nan-studio/protocol';

type Catalog = Readonly<Record<string, unknown>>;
type Values = Readonly<Record<string, import('@nan-studio/protocol').JsonValue>>;
export function validateFlowInput(doc: FlowDocument, values?: Values) {
  for (const [name, field] of Object.entries(doc.inputSchema?.fields ?? {})) {
    const value = values?.[name] ?? field.default;
    if (value === undefined) {
      if (field.required && name !== 'goal') return '缺少规划模板入参：' + name;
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
    throw Error('规划模板版本无效：' + doc.id);
  if (!doc.subPlan || !validSubPlan(doc.subPlan) || stack.includes(doc.id))
    throw Error('规划模板结构无效或存在循环引用：' + [...stack, doc.id].join(' → '));
  const steps: AssistantStep[] = doc.subPlan.map((item) => {
    for (const ref of item.references ?? []) {
      if (!ref.slot) continue;
      const from = doc.subPlan?.find((n) => n.id === ref.from);
      const template =
        from?.flowId && Object.hasOwn(catalog, from.flowId)
          ? (catalog[from.flowId] as FlowDocument)
          : undefined;
      if (
        !templateSlots(template, (key) =>
          Object.hasOwn(catalog, key) ? (catalog[key] as FlowDocument) : undefined,
        ).some((slot) => slot.id === ref.slot)
      )
        throw Error(item.title + ' 绑定的输出槽位已删除或不再公开，请重新选择来源');
    }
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
      throw Error('引用了不支持的规划模板版本：' + item.id + ' → ' + item.flowId);
    if (child) {
      const invalid = validateFlowInput(child, input);
      if (invalid) throw Error(item.id + ' · ' + invalid);
    }
    if (item.flowId && !child) throw Error('引用的规划模板不存在：' + item.flowId);
    const relays = item.relays ?? (item.relay ? [item.relay] : flowRelays(child));
    return {
      ...base,
      ...parent,
      kind: 'propose_branch',
      nodeKind: item.kind,
      ...(item.references?.length
        ? {
            sourceRefs: {
              explicit: true,
              nodeIds: [...new Set(item.references.map((r) => asPlanNodeId(r.from)))],
              materialIds: [],
              slots: Object.fromEntries(
                item.references
                  .filter((r) => r.slot)
                  .map((r) => [
                    r.from,
                    item.references?.flatMap((v) => (v.from === r.from && v.slot ? [v.slot] : [])) ?? [],
                  ]),
              ),
            },
          }
        : {}),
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
      if (proposal.draftOnly && flow) {
        const problem = validateFlowInput(flow, step.flowInput);
        if (problem) throw Error(problem);
      }
      return {
        ...clean,
        ...(proposal.draftOnly && flow && step.flowInput ? { flowInput: step.flowInput } : {}),
        ...(flow && !flow.subPlan && !step.inlineFlow ? { templateSnapshot: flow } : {}),
        ...(flow?.subPlan
          ? {
              subPlan: snapshotSubPlan(
                flow,
                step.goal,
                catalog,
                [],
                proposal.draftOnly ? step.flowInput : undefined,
              ),
            }
          : {}),
        ...(flowRelays(flow).length ? { relayChain: flowRelays(flow) } : {}),
      };
    }),
  };
}
