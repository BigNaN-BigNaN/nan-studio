import { asPlanNodeId, planWorkflowGraph, workflowAddress, workflowNodeId } from '@nan-studio/protocol';
import { expect, it } from 'vitest';
import { normalizeSidecarState } from '../display/canvasSidecarStore.js';
import { referenceCounts } from '../ReferenceBadge.js';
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
it('[PLAN-B17] 同源文件计数随折叠组收束，失效提示不依赖连线', () => {
  const a = asPlanNodeId('a'),
    b = asPlanNodeId('b');
  const counts = referenceCounts(
    [
      { id: 'source', from: 'files', to: a, kind: 'source_ref', dashed: true, count: 3 },
      { id: 'inner', from: a, to: b, kind: 'source_ref', dashed: true },
      { id: 'next', from: b, to: id, kind: 'source_ref', dashed: true },
    ],
    new Map([
      [a, 'group'],
      [b, 'group'],
    ]),
    new Map([[a, 1]]),
  );
  expect(counts.get('group')).toEqual({ inputs: 3, outputs: 1, missing: 1 });
  expect(counts.get('files')?.outputs).toBe(3);
});
it('[PLAN-B22] 只有返回上游才标记打回，未选出口不跟随目标状态点亮', () => {
  const graph = planWorkflowGraph(
    { ...flow, edges: [...flow.edges, { from: 'branch', to: 'gate', exit: 'true' }] },
    {
      id,
      draft: false,
      status: 'running',
      state: (key) =>
        key === 'branch' ? { status: 'completed', exit: 'true', loops: 1 } : { status: 'running' },
    },
  );
  expect(graph.edges[0]).toMatchObject({
    pattern: 'dashed',
    wire: { port: 'false', label: '否 · 打回修改', back: true },
  });
  expect(graph.edges[1]).toMatchObject({
    pattern: 'flowing',
    wire: { port: 'true', chosen: true, back: false },
  });
  expect(graph.nodes.find((n) => n.step.kind === 'branch')?.step).toMatchObject({ loops: 1, maxLoops: 2 });
});
