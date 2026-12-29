import {
  asPlanNodeId,
  editNodeReference,
  type Operation,
  operationCatalog,
  type PlanNodeSourceRefs,
  selectReference,
} from '@nan-studio/protocol';

const supported = [
  'plan.node.add',
  'plan.node.update',
  'plan.node.remove',
  'plan.join.add',
  'plan.reference.add',
  'plan.edge.add',
  'plan.node.bind_flow',
] as const satisfies readonly Operation[];

export const assistantGraphInstructions = [
  '普通工作草稿可在提案 steps 中用 operation 表达，整批使用同一种格式，保留 summary。只提议草稿，不能自行确认执行。',
  ...supported.map(
    (op) =>
      op +
      ' ' +
      operationCatalog[op][1] +
      ' ' +
      operationCatalog[op]
        .slice(2)
        .filter((k) => k !== 'etag')
        .join(' '),
  ),
  '新增节点用唯一 tempId。用本批新工作编号作为绑定、连线和引用的目标。每个目标最多一条前序依赖，多路先汇合。绑定按当前目录解析版本。',
  '引用 source 为 {kind:"node",nodeId,slot?,round?} 或 {kind:"material",materialId}。引用与依赖相互独立。修改既有节点只提议改名或目标，删除与修改仍需通过编辑协助策略。复杂操作沿用原有提案格式。',
].join('\n');

type Row = Record<string, unknown>;
const record = (v: unknown): v is Row => !!v && typeof v === 'object' && !Array.isArray(v);
const text = (v: unknown): v is string => typeof v === 'string' && !!v.trim();

// Resolve local aliases as a single proposal. Legacy steps continue through the same
// validation, scope checks, correction loop and approval policy.
export function normalizeAssistantGraph(items: unknown[], templates?: Readonly<Record<string, unknown>>) {
  if (!items.some((item) => record(item) && 'operation' in item)) return items;
  if (items.length > 100) throw Error('单次图编辑最多一百步');
  const steps: Row[] = [];
  const fresh = new Map<string, Row>();
  for (const item of items) {
    const op = supported.find((key) => record(item) && key === item['operation']);
    if (!op || !record(item)) throw Error('只允许单一格式的规划草稿操作');
    const keys = operationCatalog[op].slice(2).map((k) => k.replace(/\?$/, ''));
    if (Object.keys(item).some((k) => k !== 'operation' && !keys.includes(k)))
      throw Error('草稿操作包含不支持的字段');
    const { tempId, title, goal, nodeId, source, flowId, flowInput } = item;
    if (op === 'plan.node.add') {
      if (!text(tempId) || fresh.has(tempId) || !text(title)) throw Error('工作草稿需要标题与唯一临时编号');
      const step: Row = { kind: 'propose_branch', tempId, title, goal: goal ?? title };
      steps.push(step);
      fresh.set(tempId, step);
    } else if (op === 'plan.join.add') {
      steps.push({ kind: 'propose_join', title, tempId, dependsOn: item['dependsOn'] });
    } else if (op === 'plan.node.update' || op === 'plan.node.remove') {
      if (!text(nodeId) || fresh.has(nodeId)) throw Error('编辑提案需要已有节点编号');
      if (op === 'plan.node.update' && !text(title) && !text(goal)) throw Error('需要新的标题或目标');
      steps.push(
        op === 'plan.node.update'
          ? { kind: 'propose_patch_node', planNodeId: nodeId, title, goal }
          : { kind: 'propose_remove_node', planNodeId: nodeId },
      );
    } else {
      const targetId =
        op === 'plan.edge.add'
          ? item['toNodeId']
          : op === 'plan.reference.add'
            ? item['targetNodeId']
            : nodeId;
      const target = text(targetId) ? fresh.get(targetId) : undefined;
      if (!target) throw Error('此操作须指向本批前序创建的工作草稿');
      if (op === 'plan.node.bind_flow') {
        if (
          !text(flowId) ||
          !templates ||
          !Object.hasOwn(templates, flowId) ||
          target['flowId'] ||
          (flowInput !== undefined && !record(flowInput))
        )
          throw Error('请选择一个有效流程');
        target['flowId'] = flowId;
        if (flowInput !== undefined) target['flowInput'] = flowInput;
      } else if (op === 'plan.edge.add') {
        if (!text(item['fromNodeId']) || target['parentNodeId'])
          throw Error('请指定一个前序节点，多路依赖请先汇合');
        target['parentNodeId'] = item['fromNodeId'];
      } else {
        if (!record(source)) throw Error('引用来源无效');
        const prev = target['sourceRefs'] as PlanNodeSourceRefs | undefined;
        if (
          source['kind'] === 'material' &&
          text(source['materialId']) &&
          Object.keys(source).every((k) => ['kind', 'materialId'].includes(k))
        ) {
          target['sourceRefs'] = selectReference(prev, 'material', source['materialId'], true);
        } else if (
          source['kind'] === 'node' &&
          text(source['nodeId']) &&
          Object.keys(source).every((k) => ['kind', 'nodeId', 'round', 'slot'].includes(k))
        ) {
          const id = asPlanNodeId(source['nodeId']);
          const { slot, round } = source;
          if ((slot !== undefined && !text(slot)) || (round !== undefined && typeof round !== 'number'))
            throw Error('输出槽位或轮次无效');
          target['sourceRefs'] = editNodeReference(prev, id, true, slot, round);
        } else throw Error('引用仅支持可见的素材与节点');
      }
    }
  }
  return steps;
}
