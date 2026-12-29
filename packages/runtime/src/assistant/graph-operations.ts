import {
  asPlanNodeId,
  assistantProposals,
  assistantStepKinds,
  editNodeReference,
  type PlanNodeSourceRefs,
  selectReference,
} from '@nan-studio/protocol';

type Row = Record<string, unknown>;
const record = (v: unknown): v is Row => !!v && typeof v === 'object' && !Array.isArray(v);
const text = (v: unknown): v is string => typeof v === 'string' && !!v.trim();
export const assistantGraphInstructions = [
  '使用已授权的操作提出建议。规划草稿优先在 steps 中使用 operation 与下列同级参数，保留 summary。整批使用同一格式，不能自行执行或批准。问号表示可选。',
  ...assistantProposals.map(({ operation, fields }) => [operation, ...fields].join(' ')),
  '新工作使用唯一 tempId。绑定与连线指向本批新建工作，每项一个前序，多路先汇合。按当前目录绑定模板。资料引用与执行依赖相互独立。',
  '引用 source 使用 {kind:"node",nodeId,slot?,round?} 或 {kind:"material",materialId}。按编号修改已有节点的引用时保留其余来源。节点编辑、素材、模板和合入建议均受原有授权约束。',
].join('\n');

// Assemble a proposal once. The same policy, validation, repair and correction
// stages consume both the named format and existing recorded proposals.
export function normalizeAssistantGraph(
  items: unknown[],
  templates?: Readonly<Record<string, unknown>>,
  nodes?: readonly { id: string; sourceRefs?: PlanNodeSourceRefs }[],
) {
  if (!items.some((item) => record(item) && 'operation' in item)) return items;
  if (items.length > 100) throw Error('单次图编辑最多一百步');
  const steps: Row[] = [];
  const fresh = new Map<string, Row>();
  const patches = new Map<string, Row>();
  for (const item of items) {
    if (!record(item)) throw Error('提案步骤无效');
    const proposal = assistantProposals.find(({ operation }) => operation === item['operation']);
    if (!proposal) throw Error('只允许单一格式的规划提案操作');
    const op = proposal.operation;
    const keys = proposal.fields.map((k) => k.replace(/\?$/, ''));
    if (Object.keys(item).some((k) => k !== 'operation' && !keys.includes(k)))
      throw Error('提案包含不支持的字段');
    const { operation: _, ...params } = item;
    const { tempId, title, goal, nodeId, source, flowId, flowInput } = params;
    if (tempId !== undefined && !text(tempId)) throw Error('临时编号无效');
    if (
      op === 'plan.wish.add' ||
      op === 'plan.node.add' ||
      op === 'plan.run.add' ||
      op === 'plan.template.add'
    ) {
      if (!text(tempId) || fresh.has(tempId) || !text(title)) throw Error('工作草稿需要标题与唯一临时编号');
      if (
        op === 'plan.template.add' &&
        (!text(flowId) ||
          !templates ||
          !Object.hasOwn(templates, flowId) ||
          !record(templates[flowId]) ||
          !templates[flowId]['subPlan'])
      )
        throw Error('请选择固定模板');
      if (op === 'plan.wish.add' && !record(params['wish'])) throw Error('请提供完整的许愿池定义');
      const step: Row = {
        kind: 'propose_branch',
        ...params,
        goal: goal ?? title,
        ...(op === 'plan.wish.add' || op === 'plan.run.add' ? { nodeKind: 'run' } : {}),
      };
      steps.push(step);
      fresh.set(tempId, step);
    } else if (op === 'plan.wait.add') {
      if (
        !text(title) ||
        !text(params['reason']) ||
        (params['wakeAtMs'] !== undefined && !Number.isSafeInteger(params['wakeAtMs']))
      )
        throw Error('等待需要标题、原因和有效时间');
      steps.push({
        kind: 'arm_wait',
        tempId,
        parentNodeId: params['parentNodeId'],
        wait: {
          label: title,
          reason: params['reason'],
          waitId: tempId ?? 'wait_' + steps.length,
          status: 'armed',
          wakeAtMs: params['wakeAtMs'],
        },
      });
    } else if (op === 'plan.node.update' || op === 'plan.node.remove' || op === 'plan.node.alternative') {
      if (!text(nodeId) || fresh.has(nodeId)) throw Error('编辑提案需要已有节点编号');
      const { nodeId: __, ...rest } = params;
      if (
        op === 'plan.node.update' &&
        !['title', 'goal', 'agentId', 'sourceRefs', 'includeGate'].some((k) => Object.hasOwn(rest, k))
      )
        throw Error('缺少修改内容');
      const step = { kind: assistantStepKinds[op], planNodeId: nodeId, ...rest };
      if (op === 'plan.node.update' && patches.has(nodeId)) Object.assign(patches.get(nodeId)!, step);
      else {
        steps.push(step);
        if (op === 'plan.node.update') patches.set(nodeId, step);
      }
    } else if (
      op === 'plan.edge.add' ||
      op === 'plan.node.bind_flow' ||
      op === 'plan.reference.add' ||
      op === 'plan.reference.remove'
    ) {
      const targetId =
        op === 'plan.edge.add'
          ? params['toNodeId']
          : op === 'plan.node.bind_flow'
            ? nodeId
            : params['targetNodeId'];
      if (!text(targetId)) throw Error('请指定目标节点');
      let target = fresh.get(targetId);
      if (op === 'plan.edge.add') {
        if (!target || !text(params['fromNodeId']) || target['parentNodeId'])
          throw Error('请指定一个前序节点和本批新建目标，多路先汇合');
        target['parentNodeId'] = params['fromNodeId'];
      } else if (op === 'plan.node.bind_flow') {
        if (
          !target ||
          !text(flowId) ||
          !templates ||
          !Object.hasOwn(templates, flowId) ||
          target['flowId'] ||
          (flowInput !== undefined && !record(flowInput))
        )
          throw Error('请选择一个有效流程及本批新建目标');
        target['flowId'] = flowId;
        if (flowInput !== undefined) target['flowInput'] = flowInput;
      } else {
        if (!target) {
          const existing = nodes?.find((n) => n.id === targetId);
          if (!existing) throw Error('请指定已有节点或本批前序创建的工作草稿');
          target = patches.get(targetId);
          if (!target) {
            target = { kind: 'propose_patch_node', planNodeId: targetId };
            steps.push(target);
            patches.set(targetId, target);
          }
          target['sourceRefs'] ??= existing.sourceRefs;
        }
        const add = op === 'plan.reference.add';
        if (!record(source)) throw Error('引用来源无效');
        const prev = target['sourceRefs'] as PlanNodeSourceRefs | undefined;
        if (
          source['kind'] === 'material' &&
          text(source['materialId']) &&
          Object.keys(source).every((k) => ['kind', 'materialId'].includes(k))
        ) {
          target['sourceRefs'] = selectReference(prev, 'material', source['materialId'], add);
        } else if (
          source['kind'] === 'node' &&
          text(source['nodeId']) &&
          Object.keys(source).every((k) => ['kind', 'nodeId', 'round', 'slot'].includes(k))
        ) {
          const id = asPlanNodeId(source['nodeId']);
          const { slot, round } = source;
          if ((slot !== undefined && !text(slot)) || (round !== undefined && typeof round !== 'number'))
            throw Error('输出槽位或轮次无效');
          target['sourceRefs'] = editNodeReference(prev, id, add, slot, round);
        } else throw Error('引用仅支持可见的素材与节点');
      }
    } else {
      steps.push({ kind: assistantStepKinds[op], ...params });
    }
  }
  return steps;
}
