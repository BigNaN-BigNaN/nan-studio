import {
  asRunId,
  asWorkId,
  type CommandResult,
  isStandaloneChatRun,
  ok,
  recoverTurnText,
  type Transcript,
} from '@nan-studio/protocol';
import { forbidden, type OperationContext } from './context.js';
import { describeReceipt } from './results.js';

async function observeInbox({ host, plans }: OperationContext): Promise<CommandResult<unknown>> {
  return ok(
    plans().flatMap(
      ({ id }) =>
        host
          .getPlan(id)
          ?.nodes.filter((n) => ['failed', 'waiting', 'awaiting_approval'].includes(n.status))
          .map((n) => ({ planId: id, nodeId: n.id, title: n.title, status: n.status })) ?? [],
    ),
  );
}

async function observeOperationGet({
  deps,
  receipts,
  scope,
  operationId,
}: OperationContext): Promise<CommandResult<unknown>> {
  const ack = receipts.lookup(scope, operationId);
  return ack ? describeReceipt(deps, operationId, ack, ack.aliases) : ok({ operationId, status: 'unknown' });
}

async function readWork(
  { p, host, works }: OperationContext,
  op: 'work.results' | 'work.get',
): Promise<CommandResult<unknown>> {
  const id = asWorkId(String(p['workId']));
  const work = host.getWork(id);
  if (!work || !works().some((w) => w.id === id)) return forbidden();
  if (op === 'work.results') {
    return ok({
      id,
      seq: work.lastSeq,
      results: Object.values(work.nodes).flatMap((n) =>
        !n.stale && n.status === 'completed' && n.output?.summary
          ? [{ nodeId: n.id, attempt: n.attempt, summary: n.output.summary }]
          : [],
      ),
    });
  }
  return ok({
    id,
    status: work.status,
    seq: work.lastSeq,
    nodes: Object.values(work.nodes).map(({ id, status, attempt }) => ({ id, status, attempt })),
  });
}

async function readRun(
  { deps, workspaceId, p, host, runs }: OperationContext,
  op: 'run.reply.get' | 'run.get',
): Promise<CommandResult<unknown>> {
  const id = asRunId(String(p['runId']));
  const run = host.getRun(id);
  if (!run || run.config.workspaceId !== workspaceId) return forbidden();
  if (op === 'run.reply.get') {
    if (!runs().some((r) => r.id === id && isStandaloneChatRun(r))) return forbidden();
    const turn = run.turns.find((t) => t.turnId === p['turnId']);
    if (turn?.origin.kind !== 'chat' || turn.origin.planId) return forbidden();
    if (turn.status !== 'completed') return ok({ turnId: turn.turnId, status: turn.status });
    const bytes = turn.transcriptRef && (await deps.blobs.get(turn.transcriptRef.sha256));
    const transcript = bytes ? (JSON.parse(Buffer.from(bytes).toString('utf8')) as Transcript) : undefined;
    const full =
      transcript?.turnId === turn.turnId ? recoverTurnText(turn.summary ?? '', transcript) : undefined;
    return ok({
      turnId: turn.turnId,
      status: turn.status,
      text: full ?? turn.summary ?? '',
      previewOnly: full === undefined,
    });
  }
  return ok({
    id,
    status: run.status,
    seq: run.lastSeq,
    turns: run.turns.map(({ turnId, index, status }) => ({ turnId, index, status })),
  });
}

async function workList({ works }: OperationContext): Promise<CommandResult<unknown>> {
  return ok(
    works().map(({ id, title, status, lastSeq, planId, planNodeId, activeNodeNames }) => ({
      id,
      title,
      status,
      lastSeq,
      planId,
      planNodeId,
      activeNodeNames,
    })),
  );
}

async function runList({ runs }: OperationContext): Promise<CommandResult<unknown>> {
  return ok(
    runs().map(({ id, title, status, lastSeq, turnCount }) => ({
      id,
      title,
      status,
      lastSeq,
      turnCount,
    })),
  );
}

async function observePending({ workspaceId, host }: OperationContext): Promise<CommandResult<unknown>> {
  return ok({
    works: host
      .listWorks()
      .filter((w) => w.workspaceId === workspaceId)
      .flatMap((w) =>
        Object.values(host.getWork(w.id)?.nodes ?? {}).flatMap((n) =>
          n.status === 'awaiting' || n.status === 'coworking'
            ? [{ workId: w.id, seq: w.lastSeq, nodeId: n.id, status: n.status, attempt: n.attempt }]
            : [],
        ),
      ),
    permissions: host.listRuns().flatMap((r) => {
      const run = host.getRun(r.id);
      const req = run?.pendingPermission;
      return run?.config.workspaceId === workspaceId && req
        ? [
            {
              runId: r.id,
              seq: run.lastSeq,
              requestId: req.requestId,
              turnId: req.turnId,
              tool: req.tool,
              category: req.category,
            },
          ]
        : [];
    }),
  });
}

export const queriesHandlers = {
  'observe.inbox': observeInbox,
  'observe.operation.get': observeOperationGet,
  'work.results': (ctx: OperationContext) => readWork(ctx, 'work.results'),
  'work.get': (ctx: OperationContext) => readWork(ctx, 'work.get'),
  'run.reply.get': (ctx: OperationContext) => readRun(ctx, 'run.reply.get'),
  'run.get': (ctx: OperationContext) => readRun(ctx, 'run.get'),
  'work.list': workList,
  'run.list': runList,
  'observe.pending': observePending,
};
