import {
  type AnyCommand,
  asAgentId,
  asPlanNodeId,
  asRunId,
  asTurnId,
  asWorkId,
  type CommandResult,
  type GraphChange,
  isGraphOperation,
  isStandaloneChatRun,
  type JsonValue,
  ok,
  type StreamOperation,
} from '@nan-studio/protocol';
import { dispatchCommandSchema } from '../schema/index.js';
import { forbidden, invalid, type OperationContext, stale } from './context.js';
import { describeReceipt, graph } from './results.js';

export async function runStreamOperation(
  ctx: OperationContext,
  op: StreamOperation,
): Promise<CommandResult<unknown>> {
  const {
    workspaceId,
    packs,
    p,
    planId,
    plan,
    scope,
    host,
    receipts,
    operationId,
    expectedSeq,
    deps,
    resolveFlow,
    flowId,
    works,
    runs,
  } = ctx;
  if (
    plan?.importedMode &&
    !(plan.importedMode === 'share' && packs.includes('exchange') && isGraphOperation(op))
  )
    return forbidden();
  const workId = asWorkId(p['workId'] as string);
  const runId = asRunId(p['runId'] as string);
  if (workId && !works().some((w) => w.id === workId && !w.planId)) return forbidden();
  if (runId && !runs().some((r) => r.id === runId && isStandaloneChatRun(r))) return forbidden();
  const input = { operation: op, input: p };
  if (isGraphOperation(op)) {
    const changes = (p['changes'] ?? [{ ...p, operation: op }]) as GraphChange[];
    let preview: ReturnType<typeof graph> | undefined;
    const aliases = changes
      .filter(
        (c) => c.operation.endsWith('.add') && !['plan.edge.add', 'plan.reference.add'].includes(c.operation),
      )
      .map((c) => ('tempId' in c ? (c.tempId ?? null) : null));
    const edit = (receipt?: import('@nan-studio/engine').CommandReceipt) =>
      host.editGraph(
        planId,
        workspaceId,
        changes,
        { expectedSeq, ...(receipt ? { receipt: { ...receipt, aliases } } : { preview: true }) },
        resolveFlow,
        (state) => {
          preview = graph(state);
        },
      );
    if (op === 'plan.graph.preview') {
      const result = await edit();
      return result.ok ? ok({ status: 'preview', baseSeq: expectedSeq, graph: preview }) : result;
    }
    const result = await receipts.run(scope, operationId, input, edit);
    return result.ok ? describeReceipt(deps, operationId, result.value, aliases) : result;
  }

  const nodeId = asPlanNodeId(p['nodeId'] as string);
  const anchor = p['anchorNodeId'] ? { anchorNodeId: asPlanNodeId(String(p['anchorNodeId'])) } : {};
  const result = await receipts.run(scope, operationId, input, async (receipt) => {
    let cmd: AnyCommand;
    const meta = {
      ...(p['title'] ? { title: String(p['title']) } : {}),
      ...(typeof p['pinned'] === 'boolean' ? { pinned: p['pinned'] } : {}),
      ...(p['tags'] ? { tags: p['tags'] as string[] } : {}),
    };
    switch (op) {
      case 'plan.metadata.update':
        cmd = { type: 'plan.update_meta', planId, ...meta };
        break;
      case 'work.metadata.update':
        cmd = { type: 'work.update_meta', workId, ...meta };
        break;
      case 'run.metadata.update':
        cmd = { type: 'run.update_meta', runId, ...meta };
        break;
      case 'plan.create':
        cmd = {
          type: 'plan.create',
          scope: { kind: 'workspace', workspaceId },
          title: String(p['title']),
          goal: String(p['goal']),
        };
        break;
      case 'plan.rename':
        cmd = { type: 'plan.update_meta', planId, title: String(p['title']) };
        break;
      case 'plan.recovery.cancel':
      case 'plan.recovery.reset':
      case 'plan.recovery.dismiss':
        cmd = {
          type:
            op === 'plan.recovery.cancel'
              ? 'plan.recovery_cancel'
              : op === 'plan.recovery.dismiss'
                ? 'plan.recovery_dismiss'
                : 'plan.recovery_reset',
          planId,
          recoveryId: p['recoveryId'] as import('@nan-studio/protocol').RecoveryId,
          seenSeq: expectedSeq,
        };
        break;
      case 'assistant.proposal.resolve': {
        const node = plan!.nodes.find((n) => n.id === nodeId);
        if (!node?.draft || node.kind !== 'work' || node.pendingProposal?.kind !== 'patch')
          return forbidden();
        cmd = {
          type: 'plan.proposal_resolve',
          planId,
          planNodeId: nodeId,
          action: p['action'] as 'accept' | 'dismiss',
        };
        break;
      }
      case 'plan.pause':
      case 'plan.resume':
        cmd = { type: op, planId };
        break;
      case 'plan.wait.feed':
        cmd = { type: 'plan.wait_feed', planId, planNodeId: nodeId, note: String(p['note']) };
        break;
      case 'plan.confirm': {
        const ids = (p['nodeIds'] as string[]).map(asPlanNodeId);
        if (
          !ids.every((id) =>
            plan!.nodes.some(
              (n) =>
                n.id === id &&
                n.draft &&
                !n.repairId &&
                !n.pendingProposal &&
                (n.kind === 'work' ||
                  n.kind === 'join' ||
                  n.kind === 'wait' ||
                  (n.kind === 'planner' && !!n.subPlan)) &&
                (!n.workspaceId || n.workspaceId === workspaceId),
            ),
          )
        )
          return forbidden();
        cmd = { type: 'plan.branch_confirm', planId, planNodeIds: ids, expectedSeq };
        break;
      }
      case 'plan.node.retry':
        if (
          !packs.includes('execute') ||
          !plan!.nodes.some((n) => n.kind === 'work' && n.status === 'failed' && n.id === nodeId)
        )
          return forbidden();
        cmd = { type: 'plan.node_retry', planId, planNodeId: nodeId, seenSeq: expectedSeq };
        break;
      case 'assistant.chat':
        if (!packs.includes('draft') || !packs.includes('execute')) return forbidden();
        {
          const { expectedSeq: _, operationId: __, ...payload } = p;
          const checked = dispatchCommandSchema.safeParse({ ...payload, type: 'assistant.chat' });
          if (!checked.success) return invalid('助理请求参数不合法');
          cmd = checked.data as AnyCommand;
        }
        break;
      case 'assistant.abort':
        cmd = { type: 'assistant.abort', planId, requestSeq: Number(p['requestSeq']), ...anchor };
        break;
      case 'assistant.reset':
        cmd = { type: 'assistant.reset', planId, ...anchor };
        break;
      case 'work.create': {
        const flow = resolveFlow(flowId, String(p['etag']));
        if (!flow || flow.subPlan) return stale();
        cmd = {
          type: 'work.create',
          workspaceId,
          title: String(p['title']),
          goal: String(p['goal']),
          source: { kind: 'template', ref: flowId },
          ...(p['flowInput'] ? { input: p['flowInput'] as Record<string, JsonValue> } : {}),
        };
        break;
      }
      case 'work.start':
        cmd = { type: op, workId };
        break;
      case 'work.cancel':
        cmd = { type: op, workId, ...(p['reason'] ? { reason: String(p['reason']) } : {}) };
        break;
      case 'run.create':
        cmd = {
          type: op,
          workspaceId,
          agentId: asAgentId(String(p['agentId'])),
          ...(p['title'] ? { title: String(p['title']) } : {}),
        };
        break;
      case 'run.send':
        cmd = { type: op, runId, text: String(p['text']) };
        break;
      case 'run.abort':
        cmd = { type: op, runId, turnId: asTurnId(String(p['turnId'])) };
        break;
      case 'run.close':
        cmd = { type: op, runId };
        break;
      default:
        return forbidden();
    }
    return host.dispatch(cmd, { receipt, ...(expectedSeq !== undefined ? { expectedSeq } : {}) });
  });
  return result.ok ? describeReceipt(deps, operationId, result.value) : result;
}
