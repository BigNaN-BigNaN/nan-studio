import { asPlanNodeId, planWorkflowGraph, workflowAddress, workflowNodeId } from '@nan-studio/protocol';
import { expect, it } from 'vitest';
import { normalizeSidecarState } from '../display/canvasSidecarStore.js';
import { expandWorkflows, instancePositions, placeWorkflow } from './templateGroup.js';

const id = asPlanNodeId('one');
const flow = {
  id: 'example',
  nodes: (['start', 'task', 'branch', 'gate', 'fork', 'join', 'end'] as const).map((kind) => ({
    id: kind,
    name: kind,
    kind,
  })),
  edges: [{ from: 'branch', to: 'task', exit: 'false', back: { kind: 'loop' as const, maxLoops: 2 } }],
};
it('[PLAN-B22] 编辑和执行共用原生节点、条件与回边，实例身份隔离', () => {
  const draft = planWorkflowGraph(flow);
  const templateGraph = planWorkflowGraph(flow, {
    id,
    draft: false,
    status: 'running',
    state: (key) => (key === 'task' ? { status: 'running' } : {}),
  });
  const row = {
    id,
    kind: 'work' as const,
    draft: false,
    title: '测试',
    status: 'running' as const,
    detailVersion: '1',
    templateGraph,
  };
  const runtime = expandWorkflows([row], [row]);
  expect(runtime.nodes.map((n) => workflowAddress(n.id)?.step)).toEqual(draft.nodes.map((n) => n.id));
  expect(runtime.nodes[1]?.status).toBe('running');
  expect(runtime.edges[0]?.wire).toEqual(draft.edges[0]?.wire);
  expect(runtime.entry.get(id)).toBe(workflowNodeId(id, 'start'));
  expect(runtime.exit.get(id)).toBe(workflowNodeId(id, 'end'));
});
it('[PLAN-B22] 套用原生分组一次，解散后刷新不会再生成', () => {
  const positions = { a: { x: -15, y: 50 }, b: { x: 100, y: 75 } };
  const init = normalizeSidecarState({ schemaVersion: 1, materials: [], workOverrides: {} });
  const state = placeWorkflow(init, id, '验收', ['a', 'b'], {}, positions);
  expect(state.groups?.[0]?.members[1]?.offset).toEqual({ x: 115, y: 25 });
  expect(instancePositions(state)[workflowNodeId(id, 'a')]).toEqual({ x: 70, y: 100 });
  const reloaded = normalizeSidecarState({ ...state, groups: [] });
  expect(placeWorkflow(reloaded, id, '验收', ['a', 'b'], {}, positions).groups).toEqual([]);
});
