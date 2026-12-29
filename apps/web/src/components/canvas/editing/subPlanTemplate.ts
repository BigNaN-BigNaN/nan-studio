import {
  type FlowDocument,
  type PlanNodeId,
  type PlanState,
  type SubPlanItem,
  validSubPlan,
} from '@nan-studio/protocol';
export function saveSubPlan(
  plan: PlanState,
  id: string,
  name: string,
  selection: readonly PlanNodeId[] = [],
): FlowDocument {
  const picked = new Set(selection);
  const owner = plan.nodes.find((n) => n.kind === 'planner' && n.previewSubPlan);
  const nodes = plan.nodes.filter(
    (n) =>
      n.kind !== 'root' &&
      n.status !== 'archived' &&
      n.status !== 'superseded' &&
      (picked.size ? picked.has(n.id) : !n.relayOwner || n.relayOwner === owner?.id) &&
      n !== owner,
  );
  const keys = new Map(nodes.filter((n) => !n.relay).map((n, i) => [n.id, 'step' + (i + 1)]));
  const pending = nodes.filter((n) => keys.has(n.id));
  const subPlan: SubPlanItem[] = [];
  const done = new Set<string>();
  while (pending.length) {
    const before = pending.length;
    for (const n of [...pending]) {
      const kind = n.kind === 'planner' && n.flowId ? 'work' : n.kind;
      if (
        kind !== 'run' &&
        kind !== 'work' &&
        kind !== 'join' &&
        kind !== 'branch_merge' &&
        kind !== 'branch_fork'
      )
        throw Error('暂不支持保存节点「' + n.title + '」，请选择可复用的工作、分支、汇合和接力');
      const parents = plan.edges
        .filter((e) => e.to === n.id)
        .flatMap((e) => {
          let id = e.from;
          for (let i = 0; i < plan.nodes.length; i++) {
            const relay = plan.nodes.find((x) => x.id === id)?.relay;
            if (!relay) break;
            id = relay.source;
          }
          const parent = keys.get(id);
          const external = plan.nodes.find((x) => x.id === id);
          if (
            !parent &&
            external &&
            external.kind !== 'root' &&
            external !== owner &&
            external.id !== n.relayOwner
          )
            throw Error('请补选必需上游「' + external.title + '」后再另存');
          return parent ? [parent] : [];
        });
      const refs = n.sourceRefs;
      const references =
        kind === 'work' || kind === 'run'
          ? (refs?.nodeIds ?? []).flatMap((id) => {
              const from = keys.get(id);
              if (!from) throw Error('请补选「' + n.title + '」引用的来源，或先移除该引用');
              const slots = refs?.slots?.[id];
              if (refs?.rounds?.[id] || slots?.some((slot) => slot.startsWith('@file/')))
                throw Error('「' + n.title + '」引用了历史交付，请先改用可复用的输出槽位');
              return slots?.length ? slots.map((slot) => ({ from, slot })) : [{ from }];
            })
          : [];
      if (!parents.every((x) => done.has(x)) || references.some((r) => !done.has(r.from))) continue;
      const relays = [];
      let source = n.id;
      for (let i = 0; i < plan.nodes.length; i++) {
        const next = plan.nodes.find((x) => x.relay?.source === source);
        if (!next?.relay) break;
        relays.push(next.relay.settings);
        source = next.id;
      }
      if (n.kind === 'work' && n.inlineFlow) throw Error('请先将临时工作保存为资产并引用');
      const key = keys.get(n.id)!;
      subPlan.push({
        id: key,
        title: n.title,
        kind,
        parents,
        ...(references.length ? { references } : {}),
        ...(refs?.materialIds.length ? { takeInputs: true } : {}),
        ...(n.goal ? { goal: n.goal } : {}),
        ...('agentId' in n && n.agentId ? { agentId: n.agentId } : {}),
        ...('flowId' in n && n.flowId ? { flowId: n.flowId } : {}),
        ...(n.kind === 'work' && n.includeGate !== undefined ? { includeGate: n.includeGate } : {}),
        ...(kind === 'work' || kind === 'run' || kind === 'join' ? { relays } : {}),
      });
      done.add(key);
      pending.splice(pending.indexOf(n), 1);
    }
    if (before === pending.length) throw Error('依赖存在循环');
  }
  if (!validSubPlan(subPlan) || subPlan.some((item) => item.flowId === id))
    throw Error('请检查规划模板引用、汇合依赖和选区范围');
  return { schemaVersion: 1, id, name, profile: 'canvas', nodes: [], edges: [], subPlan };
}
