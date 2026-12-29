import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RemoteStudioClient } from '@nan-studio/client';
import {
  asPlanId,
  asWorkspaceId,
  CONFIG_IF_MATCH_ABSENT,
  type CommandResult,
  type Operation,
  operationTools,
  toolPacks,
} from '@nan-studio/protocol';
import { afterEach, expect, it } from 'vitest';
import { type StudioServerHandle, startStudioServer } from '../index.js';

let server: StudioServerHandle;
let client: RemoteStudioClient;
let home: string;
function value<T>(result: CommandResult<T>): T {
  if (!result.ok) throw Error(JSON.stringify(result.error));
  return result.value;
}
async function start() {
  server = value(await startStudioServer({ homeDir: home, channel: 'test', port: 0 }));
  client = new RemoteStudioClient({ baseUrl: server.baseUrl, token: server.info.token });
}
afterEach(async () => {
  client?.dispose();
  await server?.stop();
  if (home) rmSync(home, { recursive: true, force: true, maxRetries: 3 });
});
const doc = {
  schemaVersion: 1,
  id: 'demo-flow',
  name: 'demo-flow',
  profile: 'canvas',
  nodes: [
    { id: 'start', kind: 'start', name: 'start' },
    { id: 't', kind: 'task', name: 'sim', executor: { kind: 'simulated' }, delivery: true },
    { id: 'end', kind: 'end', name: 'end' },
  ],
  edges: [
    { id: 's', from: 'start', to: 't' },
    { id: 'e', from: 't', to: 'end' },
  ],
};
type Receipt = {
  target: { planId: string; nodeIds: string[]; edgeIds: string[] };
  aliases: Record<string, string>;
  revision: { seq: number };
};
it('[CMD-O09] [CMD-O08] [PLAN-R12] runs explicit templates and only dispatches ready work after restart and resume', async () => {
  home = mkdtempSync(join(tmpdir(), 'nan-execute-test-'));
  await start();
  const ws = asWorkspaceId('sample');
  value(
    await client.registerWorkspace({
      id: ws,
      rootPath: mkdtempSync(join(home, 'project-')),
      configMode: 'repo',
    }),
  );
  const open = async () =>
    value(await client.openOperations(ws, ['draft', 'execute', 'canvas', 'asset'])).token;
  let token = await open();
  const call = async <T = Receipt>(op: Operation, input: Record<string, unknown> = {}) =>
    value(await client.operate<T>(token, op, input));
  const flow = await call<{ etag: string }>('asset.flow.publish', {
    flowId: doc.id,
    etag: CONFIG_IF_MATCH_ABSENT,
    document: doc,
  });
  const template = await call<{ etag: string }>('asset.flow.publish', {
    flowId: 'sub',
    etag: CONFIG_IF_MATCH_ABSENT,
    document: {
      ...doc,
      id: 'sub',
      nodes: [],
      edges: [],
      subPlan: [{ kind: 'work', id: 'one', title: '工作', parents: [], flowId: doc.id }],
    },
  });
  const created = await call('plan.create', { operationId: 'new', title: '演示', goal: '演示' });
  const planId = asPlanId(created.target.planId);
  const status = async () => value(await client.getPlan(planId));
  const side = await call<{ revision: number }>('material.list', { planId });
  const mat = { planId, revision: side.revision, title: '说明', text: '一段文字', operationId: 'mat-1' };
  const material = await call<{ id: string }>('material.text.add', mat);
  expect(await call('material.text.add', mat)).toMatchObject({ id: material.id, changed: false });
  const graph = await call('plan.graph.apply', {
    operationId: 'batch',
    planId,
    expectedSeq: created.revision.seq,
    changes: [
      { operation: 'plan.wait.add', tempId: 'w', title: '等输入', reason: '需要补充' },
      { operation: 'plan.node.add', tempId: 'a', title: '模拟' },
      { operation: 'plan.node.bind_flow', nodeId: 'a', flowId: doc.id, etag: flow.etag },
      { operation: 'plan.edge.add', fromNodeId: 'w', toNodeId: 'a' },
      {
        operation: 'plan.reference.add',
        targetNodeId: 'a',
        source: { kind: 'material', materialId: material.id },
      },
    ],
  });
  const confirmed = await call('plan.confirm', {
    operationId: 'start-work',
    planId,
    expectedSeq: graph.revision.seq,
    nodeIds: graph.target.nodeIds,
  });
  const paused = await call('plan.pause', {
    operationId: 'pause',
    planId,
    expectedSeq: confirmed.revision.seq,
  });
  await call('plan.wait.feed', {
    operationId: 'feed',
    planId,
    expectedSeq: paused.revision.seq,
    nodeId: graph.aliases['w'],
    note: '完成',
  });
  expect((await status()).workIds).toHaveLength(0);
  client.dispose();
  await server.stop();
  await start();
  token = await open();
  expect((await status()).workIds).toHaveLength(0);
  await call('plan.resume', { operationId: 'resume', planId, expectedSeq: (await status()).lastSeq });
  const completed = async (count: number) => {
    for (let i = 0; i < 120; i++) {
      const plan = await status();
      if (plan.nodes.filter((n) => n.kind === 'work' && n.status === 'completed').length === count) return;
      await new Promise((resolve) => setTimeout(resolve, 40));
    }
    throw Error(JSON.stringify((await status()).nodes.map((n) => [n.kind, n.status, n.deliverySummary])));
  };
  await completed(1);
  expect((await status()).workIds).toHaveLength(1);
  const workId = (await status()).workIds[0]!;
  expect((await client.operate(token, 'work.results', { workId })).ok).toBe(false);
  const results = value(await client.openOperations(ws, ['results']));
  expect(value(await client.operate(results.token, 'work.results', { workId }))).toMatchObject({
    id: workId,
    results: expect.any(Array),
  });
  value(await client.dispatch({ type: 'plan.set_assist', planId, branchAssist: 'off' }));
  const added = await call('plan.template.add', {
    operationId: 'template',
    planId,
    expectedSeq: (await status()).lastSeq,
    title: '模板',
    goal: '演示',
    flowId: 'sub',
    etag: template.etag,
  });
  await call('plan.confirm', {
    operationId: 'run-template',
    planId,
    expectedSeq: added.revision.seq,
    nodeIds: added.target.nodeIds,
  });
  await completed(2);
  expect((await status()).workIds).toHaveLength(2);
});

it('[CMD-O01] [CMD-O02] [CMD-O03] [CMD-O04] [CMD-O06] [CMD-O07] scopes grants, commits batches once and restores the same receipt', async () => {
  home = mkdtempSync(join(tmpdir(), 'nan-op-test-'));
  await start();
  const ws = asWorkspaceId('scope-a');
  const second = asWorkspaceId('scope-b');
  for (const id of [ws, second]) {
    const rootPath = mkdtempSync(join(home, id));
    const result = value(
      await client.registerWorkspace({
        id,
        rootPath,
        isolation: 'worktree',
        configMode: 'repo',
        setCurrent: true,
      }),
    );
    expect(result.workspace.isolation).toBe('serial');
  }
  const tools = operationTools(toolPacks);
  expect(new Set(tools.map((t) => t.name)).size).toBe(tools.length);
  const view = value(await client.openOperations(ws));
  expect(view.operations).not.toContain('plan.create');
  expect((await client.openOperations(ws, ['human'])).ok).toBe(false);
  expect((await client.openOperations(ws, ['admin'])).ok).toBe(false);
  const assistant = value(await client.openOperations(ws, ['assistant', 'draft']));
  expect(assistant.operations).not.toContain('assistant.chat');
  expect(assistant.operations).toContain('assistant.status');
  expect(view.operations).not.toContain('run.reply.get');
  expect((await client.operate(view.token, 'plan.create', {})).ok).toBe(false);
  const stolen = new RemoteStudioClient({ baseUrl: server.baseUrl, token: view.token });
  expect((await stolen.getConfigSnapshot()).ok).toBe(false);
  expect((await stolen.openOperations(ws, ['draft'])).ok).toBe(false);
  stolen.dispose();
  let session = value(await client.openOperations(ws, ['draft', 'asset']));
  const call = <T = Receipt>(op: Operation, input: Record<string, unknown> = {}) =>
    client.operate<T>(session.token, op, input);
  const flow = value(
    await call<{ etag: string }>('asset.flow.publish', {
      flowId: doc.id,
      etag: CONFIG_IF_MATCH_ABSENT,
      document: doc,
    }),
  );
  expect(
    value(await client.getConfigSnapshot(second)).flowLayers?.workspace.some((f) => f.id === doc.id),
  ).toBe(false);
  expect(value(await client.getConfigSnapshot(ws)).flowLayers?.workspace.some((f) => f.id === doc.id)).toBe(
    true,
  );
  expect(value(await client.getConfigSnapshot()).activeWorkspaceId).toBe(second);
  const create = value(await call('plan.create', { operationId: 'start', title: '演示', goal: '演示' }));
  const planId = asPlanId(create.target.planId);
  const other = value(await client.openOperations(second, ['draft']));
  expect((await client.operate(other.token, 'plan.get', { planId })).ok).toBe(false);
  const changes = [
    { operation: 'plan.node.add', title: '同名', tempId: 'a' },
    { operation: 'plan.node.add', title: '同名', tempId: 'b' },
    ...['a', 'b'].map((nodeId) => ({
      operation: 'plan.node.bind_flow',
      nodeId,
      flowId: doc.id,
      etag: flow.etag,
    })),
    { operation: 'plan.edge.add', fromNodeId: 'a', toNodeId: 'b' },
    { operation: 'plan.reference.add', targetNodeId: 'b', source: { kind: 'node', nodeId: 'a' } },
  ];
  const edit = { planId, expectedSeq: create.revision.seq, changes };
  const request = { ...edit, operationId: 'edit' };
  expect(
    (
      await call('plan.graph.apply', {
        ...request,
        changes: [...changes, { operation: 'plan.edge.add', fromNodeId: 'b', toNodeId: 'a' }],
      })
    ).ok,
  ).toBe(false);
  expect(value(await call('plan.graph.preview', edit))).toMatchObject({ status: 'preview' });
  expect(value(await client.getPlan(planId)).nodes).toHaveLength(0);
  expect(
    (
      await call('plan.node.add', {
        planId,
        expectedSeq: 1,
        operationId: 'attack',
        title: '无效',
        draft: false,
      })
    ).ok,
  ).toBe(false);
  const apply = async () => value(await call('plan.graph.apply', request));
  const [ack, duplicate] = await Promise.all([apply(), apply()]);
  expect(ack).toEqual(duplicate);
  expect(ack.aliases['a']).toBeTruthy();
  expect(ack.aliases['b']).not.toEqual(ack.aliases['a']);
  expect(
    (
      await call('plan.confirm', {
        planId,
        operationId: 'start-work',
        nodeIds: ack.target.nodeIds,
        expectedSeq: ack.revision.seq,
      })
    ).ok,
  ).toBe(false);
  expect(await call('plan.graph.apply', { ...request, operationId: 'stale' })).toMatchObject({
    ok: false,
    error: { code: 'STALE_VIEW' },
  });
  const graph = value(await client.getPlan(planId));
  expect(graph.nodes).toHaveLength(2);
  expect(graph.nodes.every((n) => n.draft && !n.dispatchKey)).toBe(true);
  expect(graph.workIds).toEqual([]);
  expect(graph.nodes[1]?.sourceRefs?.nodeIds).toEqual([ack.aliases['a']]);
  const cut = value(
    await call('plan.edge.remove', {
      planId,
      operationId: 'cut',
      expectedSeq: ack.revision.seq,
      edgeId: ack.target.edgeIds[0],
    }),
  );
  expect(cut.revision.seq).toBeGreaterThan(ack.revision.seq);
  expect(value(await client.getPlan(planId)).nodes[1]?.sourceRefs?.nodeIds).toEqual([ack.aliases['a']]);
  client.dispose();
  await server.stop();
  await start();
  session = value(await client.openOperations(ws, ['draft']));
  expect(await apply()).toEqual(ack);
  expect(value(await call('observe.operation.get', { operationId: 'edit' }))).toEqual(ack);
  expect(value(await client.getPlan(planId)).nodes).toHaveLength(2);
});
