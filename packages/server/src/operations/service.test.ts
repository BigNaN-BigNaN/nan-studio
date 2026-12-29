import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RemoteStudioClient } from '@nan-studio/client';
import {
  asPlanId,
  asWorkspaceId,
  CONFIG_IF_MATCH_ABSENT,
  type CommandResult,
  commandRoutes,
  commandTypes,
  newWish,
  type Operation,
  operationTools,
  type ReviewOperation,
  reviewedCommands,
  toolName,
  toolPacks,
  visibleOperations,
} from '@nan-studio/protocol';
import { afterEach, expect, it } from 'vitest';
import type { StudioHttpDeps } from '../http.js';
import { type StudioServerHandle, startStudioServer } from '../index.js';
import { inputSchema } from './input.js';
import type { Receipts } from './receipts.js';
import { Reviews } from './review.js';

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
it('[CMD-O10] prepares every named review request with the expected command and no dispatch', async () => {
  const ws = asWorkspaceId('project');
  const targetBranch = 'integration';
  const host = {
    getPlan: () => ({
      scope: { kind: 'workspace', workspaceId: ws },
      lastSeq: 5,
      nodes: [],
      brief: { title: 'Draft' },
    }),
    getWork: () => ({ id: 'work', lastSeq: 5 }),
    listWorks: () => [{ id: 'work', workspaceId: ws }],
    getRun: () => ({ config: { workspaceId: ws }, lastSeq: 5 }),
    getLease: () => ({ workspaceId: ws, lastSeq: 5, targetBranch }),
  };
  const queue = new Reviews(
    {
      engine: { host },
      configManager: { getSnapshot: () => ({ workspacesById: new Map([[ws, {}]]) }) },
      onAuditLog: () => {},
    } as unknown as StudioHttpDeps,
    { lookup: () => undefined } as unknown as Receipts,
  );
  const plan = { planId: 'plan', expectedSeq: 5 };
  const branch = { ...plan, planNodeId: 'branch' };
  const run = { runId: 'run', expectedSeq: 5 };
  const work = { workId: 'work', expectedSeq: 5 };
  const step = { ...work, nodeId: 'node', attempt: 1 };
  const lease = { leaseId: 'lease', expectedSeq: 5 };
  const images = [{ blob: { sha256: 'a'.repeat(64), mime: 'image/png', size: 10 } }];
  const permission = { mode: 'ask', rules: [{ match: { category: 'edit' }, action: 'deny' }] };
  const inputs: Record<ReviewOperation, Record<string, unknown>> = {
    'plan.wish.control.request': { ...branch, control: { action: 'pause' } },
    'plan.wait.feed.request': { ...branch, note: 'input', attachments: images },
    'run.send.request': { ...run, text: 'input', images },
    'assistant.chat.request': { ...plan, text: 'input', images },
    'plan.settings.set.request': { ...plan, settings: {} },
    'plan.isolation.set.request': { ...plan, isolation: 'shared' },
    'plan.assist.set.request': { ...plan, branchAssist: 'propose' },
    'plan.node.advanced.add.request': { ...plan, kind: 'run', title: 'chat' },
    'plan.node.advanced.update.request': { ...branch, relay: null },
    'plan.node.advanced.remove.request': branch,
    'plan.node.fork.request': { ...plan, targetNodeId: 'branch' },
    'plan.advanced.confirm.request': { ...plan, planNodeIds: ['branch'] },
    'plan.node.completed.delete.request': branch,
    'plan.redraft.request': { ...branch, confirmedNodeIds: ['branch'] },
    'plan.repair.confirm.request': { ...plan, repairId: 'repair' },
    'plan.join.update.request': { ...branch, title: 'join' },
    'plan.join.remove.request': branch,
    'plan.edge.advanced.add.request': { ...plan, kind: 'input', fromNodeId: 'a', toNodeId: 'b' },
    'plan.edge.advanced.remove.request': { ...plan, edgeId: 'edge' },
    'plan.lock.release.request': branch,
    'plan.close.request': { ...plan, status: 'done' },
    'plan.handoff.claim.request': run,
    'assistant.next.request': plan,
    'assistant.proposal.decide.request': { ...branch, action: 'dismiss' },
    'assistant.flow.decide.request': { ...plan, draftId: 'draft', action: 'dismiss' },
    'material.draft.decide.request': { ...plan, batchId: 'batch', action: 'dismiss' },
    'work.stage.append.request': { ...work, mode: 'cowork', name: 'report' },
    'work.step.approve.request': step,
    'work.step.reject.request': { ...step, reason: 'retry' },
    'work.step.retry.request': step,
    'work.step.rerun.request': { ...step, mode: 'single_step' },
    'work.step.signoff.request': step,
    'work.blackboard.patch.request': { ...work, name: 'report', value: 0 },
    'work.advanced.create.request': {
      title: 'task',
      goal: 'task',
      source: { kind: 'template', ref: 'demo' },
    },
    'run.handoff.request': run,
    'run.permission.decide.request': { ...run, requestId: 'permission', decision: 'deny' },
    'run.advanced.create.request': { agentId: 'guide', permission },
    'git.lease.mount.request': { owner: { kind: 'work', workId: 'work' } },
    'git.lease.sync.request': lease,
    'git.lease.commit.request': { ...lease, pull: false },
    'git.lease.target.request': { ...lease, targetBranch },
    'git.lease.land.request': { ...lease, targetBranch, style: 'no_ff' },
    'git.lease.continue.request': { ...lease, targetBranch },
    'git.lease.abort.request': lease,
    'git.lease.release.request': lease,
  };
  const tools = operationTools(['review']);
  for (const op of Object.keys(inputs) as ReviewOperation[]) {
    const args = { operationId: op, ...inputs[op] };
    const schema = tools.find((t) => t.name === toolName(op))!.inputSchema;
    expect(Object.keys(args), op).toEqual(expect.arrayContaining(schema.required));
    const input = inputSchema(op).parse(args);
    const { id } = value(queue.submit('operator', ws, 'scope', op, input)) as { id: string };
    const shown = value(await queue.decide('operator', { action: 'show', id }));
    const { operationId: _, expectedSeq: __, ...fields } = input;
    expect(shown, op).toMatchObject({
      status: 'pending',
      command: { type: reviewedCommands[op], ...fields },
    });
    expect(value(await queue.decide('operator', { action: 'reject', id }))).toMatchObject({
      status: 'rejected',
    });
  }
  const create = inputSchema('run.advanced.create.request');
  expect(create.safeParse({ operationId: 'bad', agentId: 'guide', permission: 'ask' }).success).toBe(false);
  expect(
    create.safeParse({ operationId: 'bad', agentId: 'guide', permission: { mode: 'invalid' } }).success,
  ).toBe(false);
  expect(
    inputSchema('run.send.request').safeParse({ ...run, text: 'input', operationId: 'bad', images: [] })
      .success,
  ).toBe(false);
});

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

it('[CMD-O10] binds manual requests to a concrete operation, target, version and separate operator', async () => {
  home = mkdtempSync(join(tmpdir(), 'nan-review-'));
  await start();
  const ws = asWorkspaceId('project');
  value(
    await client.registerWorkspace({
      id: ws,
      rootPath: mkdtempSync(join(home, 'project-')),
      configMode: 'repo',
    }),
  );
  const session = value(await client.openOperations(ws, ['review', 'draft']));
  const scoped = new RemoteStudioClient({ baseUrl: server.baseUrl, token: session.token });
  try {
    const execute = <T = Receipt>(op: Operation, p: Record<string, unknown>) =>
      client.operate<T>(session.token, op, p);
    const create = value(await execute('plan.create', { operationId: 'new', title: '测试', goal: '一致性' }));
    const planId = asPlanId(create.target.planId);
    const payload = { planId, operationId: 'request', expectedSeq: create.revision.seq, branchAssist: 'off' };
    const pending = value(await execute<{ id: string; status: string }>('plan.assist.set.request', payload));
    expect(pending.status).toBe('pending');
    expect(pending).not.toHaveProperty('confirmation');
    const { id } = pending;
    expect((await scoped.reviewOperation({ action: 'show', id })).ok).toBe(false);
    expect((await client.reviewOperation({ action: 'approve', id, confirmation: id })).ok).toBe(false);
    expect(value(await client.getPlan(planId)).lastSeq).toBe(payload.expectedSeq);
    const proof = async (id: string) =>
      value(await client.reviewOperation<{ confirmation: string }>({ action: 'show', id })).confirmation;
    const confirmation = await proof(id);
    value(
      await execute('plan.rename', {
        planId,
        title: '新标题',
        operationId: 'edit',
        expectedSeq: payload.expectedSeq,
      }),
    );
    expect(await client.reviewOperation({ action: 'approve', id, confirmation })).toMatchObject({
      ok: false,
      error: { code: 'STALE_VIEW' },
    });
    const current = value(await client.getPlan(planId));
    const next = {
      ...payload,
      operationId: 'request2',
      branchAssist: 'propose',
      expectedSeq: current.lastSeq,
    };
    const fresh = value(await execute<{ id: string }>('plan.assist.set.request', next));
    const approve = { action: 'approve' as const, id: fresh.id, confirmation: await proof(fresh.id) };
    value(await client.reviewOperation(approve));
    expect((await client.reviewOperation(approve)).ok).toBe(false);
    expect(value(await client.getPlan(planId)).branchAssist).toBe('propose');
    expect(value(await execute('observe.review.get', { operationId: 'request2' }))).toMatchObject({
      status: 'approved',
    });
    expect(value(await execute('observe.operation.get', { operationId: 'request2' }))).toMatchObject({
      target: { planId },
    });
    expect(
      (
        await execute('git.lease.land.request', {
          operationId: 'a',
          leaseId: 'missing',
          targetBranch: 'whatever',
          expectedSeq: 1,
        })
      ).ok,
    ).toBe(false);
    expect(
      (
        await execute('plan.isolation.set.request', {
          planId,
          operationId: 'b',
          expectedSeq: 1,
          isolation: 'parallel',
          workspaceSupportsWorktree: true,
        })
      ).ok,
    ).toBe(false);
    const all = new Set(visibleOperations(toolPacks));
    expect(commandRoutes.map((r) => r.command)).toEqual(commandTypes);
    for (const r of commandRoutes)
      expect(
        (r.direct && all.has(r.direct)) || (r.request && all.has(r.request as Operation)),
        r.command,
      ).toBe(true);
  } finally {
    scoped.dispose();
  }
});
it('[CMD-O11] [CMD-O12] creates advanced drafts and scopes versioned assets, file snapshots and references', async () => {
  home = mkdtempSync(join(tmpdir(), 'nan-files-'));
  await start();
  const ws = asWorkspaceId('project');
  const rootPath = mkdtempSync(join(home, 'project-'));
  writeFileSync(join(rootPath, 'report.txt'), 'hello local', 'utf8');
  value(await client.registerWorkspace({ id: ws, rootPath, configMode: 'repo' }));
  const { token } = value(
    await client.openOperations(ws, [
      'files',
      'canvas',
      'draft',
      'definitions',
      'results',
      'engineering',
      'recovery',
    ]),
  );
  const call = async <T = Receipt>(op: Operation, p: Record<string, unknown> = {}) =>
    value(await client.operate<T>(token, op, p));
  const request = {
    category: 'rules',
    assetId: 'sample-rule',
    content: 'hello local',
    etag: CONFIG_IF_MATCH_ABSENT,
  };
  const asset = await call<{ etag: string }>('asset.definition.publish', request);
  // [WISH-A11] Template management and instance access share the workspace operation boundary.
  const definition = newWish('studio-guide');
  const published = await call<{ etag: string }>('asset.definition.publish', {
    category: 'wishes',
    assetId: 'investigate',
    content: JSON.stringify(definition),
    etag: CONFIG_IF_MATCH_ABSENT,
  });
  expect(await call('asset.wish.list')).toEqual(
    expect.arrayContaining([expect.objectContaining({ id: 'investigate', layer: 'workspace' })]),
  );
  await call('asset.definition.delete', { category: 'wishes', assetId: 'investigate', etag: published.etag });
  const isolated = await call('plan.create', { operationId: 'wish-only', title: '许愿池', goal: '检查' });
  const pool = await call('plan.wish.add', {
    operationId: 'wish-add',
    expectedSeq: isolated.revision.seq,
    planId: isolated.target.planId,
    title: '核查',
    goal: '核查',
    wish: definition,
  });
  expect(
    await call('plan.wish.get', { planId: isolated.target.planId, nodeId: pool.target.nodeIds[0] }),
  ).toMatchObject({ status: 'draft', goal: '核查' });

  expect(await call('asset.definition.list')).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ category: 'rules', id: 'sample-rule', etag: asset.etag }),
    ]),
  );
  expect((await client.operate(token, 'asset.definition.publish', request)).ok).toBe(false);
  await call('asset.definition.delete', { category: 'rules', assetId: 'sample-rule', etag: asset.etag });
  const created = await call('plan.create', { operationId: 'new', title: '测试', goal: '尝试' });
  const planId = asPlanId(created.target.planId);
  const rev = await call<{ revision: number }>('material.list', { planId });
  const input = {
    operationId: 'extract',
    planId,
    revision: rev.revision,
    extraction: { kind: 'artifact', workspaceId: ws, path: 'report.txt' },
  };
  expect(
    (
      await client.operate(token, 'material.extract', {
        ...input,
        extraction: { ...input.extraction, workspaceId: 'other' },
      })
    ).ok,
  ).toBe(false);
  const item = await call<{ id: string }>('material.extract', input);
  expect(await call('material.extract', input)).toMatchObject({ changed: false, id: item.id });
  expect(await call('material.get', { planId, materialId: item.id })).toMatchObject({
    item: { source: { kind: 'artifact' } },
  });
  const ack = await call('plan.graph.apply', {
    operationId: 'graph',
    planId,
    expectedSeq: created.revision.seq,
    changes: [
      { operation: 'plan.node.add', title: '甲', tempId: 'a' },
      { operation: 'plan.node.add', title: '乙', tempId: 'b' },
      { operation: 'plan.join.add', title: '合流', dependsOn: ['a', 'b'], tempId: 'j' },
      { operation: 'plan.join.update', title: '新汇合', nodeId: 'j' },
      { operation: 'plan.run.add', title: '会话', agentId: 'studio-guide', tempId: 'c' },
      { operation: 'plan.branch.fork.add', title: '分支', tempId: 'fork', branchName: 'topic' },
      { operation: 'plan.branch.merge.add', title: '合回', tempId: 'merge', dependsOn: ['fork'] },
      {
        operation: 'plan.reference.add',
        targetNodeId: 'a',
        source: { kind: 'material', materialId: item.id },
      },
    ],
  });
  expect(Object.keys(ack.aliases)).toEqual(['a', 'b', 'j', 'c', 'fork', 'merge']);
  const plan = value(await client.getPlan(planId));
  expect(plan.nodes.every((n) => n.draft && !n.dispatchKey)).toBe(true);
  expect(plan.nodes.find((n) => n.id === ack.aliases['j'])?.title).toBe('新汇合');
  expect(await call('git.lease.list')).toEqual([]);
  expect(await call('plan.details', { planId })).toMatchObject({ seq: ack.revision.seq });
  expect(await call('observe.pending')).toMatchObject({ permissions: [], works: [] });
  const exchange = value(await client.openOperations(ws, ['exchange', 'draft', 'execute']));
  expect((await client.operate(token, 'plan.export', { planId })).ok).toBe(false);
  const packet = value(
    await client.operate<{ data: string; digest: string }>(exchange.token, 'plan.export', { planId }),
  );
  const imported = value(
    await client.operate<{ id: string }>(exchange.token, 'plan.import', {
      data: packet.data,
      digest: packet.digest,
    }),
  );
  const importedGraph = value(
    await client.operate<{ seq: number; nodes: unknown[] }>(exchange.token, 'plan.get', {
      planId: imported.id,
    }),
  );
  expect(importedGraph.nodes.length).toBeGreaterThanOrEqual(6);
  const edit = {
    planId: imported.id,
    expectedSeq: importedGraph.seq,
    operationId: 'after-import',
    title: '补充说明',
  };
  expect((await client.operate(token, 'plan.node.add', edit)).ok).toBe(false);
  const importedNode = value(await client.operate<Receipt>(exchange.token, 'plan.node.add', edit));
  expect(
    (
      await client.operate(exchange.token, 'plan.confirm', {
        planId: imported.id,
        operationId: 'untrusted',
        expectedSeq: importedNode.revision.seq,
        nodeIds: importedNode.target.nodeIds,
      })
    ).ok,
  ).toBe(false);
});
