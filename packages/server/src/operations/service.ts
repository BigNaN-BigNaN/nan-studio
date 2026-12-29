import { randomBytes } from 'node:crypto';
import {
  type AnyCommand,
  asAgentId,
  asPlanId,
  asPlanNodeId,
  asRunId,
  asTurnId,
  asWorkId,
  asWorkspaceId,
  type CommandResult,
  type DispatchAck,
  err,
  type FlowDocument,
  type GraphChange,
  isGraphOperation,
  isReviewOperation,
  isStandaloneChatRun,
  type JsonValue,
  makeError,
  type Operation,
  ok,
  type PlanState,
  recoverTurnText,
  streamOperation,
  type ToolPack,
  type Transcript,
  templateSlots,
  visibleOperations,
  type WorkspaceId,
} from '@nan-studio/protocol';
import type { MaterialExtractionService } from '@nan-studio/runtime';
import type { StudioHttpDeps } from '../http.js';
import { dispatchCommandSchema } from '../schema/index.js';
import { canvasOperation } from './canvas.js';
import { extendedOperation } from './extended.js';
import { inputSchema, requestSchema, sessionSchema } from './input.js';
import { lockOperation } from './locks.js';
import type { Receipts } from './receipts.js';
import { Reviews } from './review.js';

type Grant = { workspaceId: WorkspaceId; packs: readonly ToolPack[]; subject: string; expires: number };
const forbidden = () => err(makeError('FORBIDDEN', '当前授权不包含该操作或目标'));
const invalid = (message: string) => err(makeError('INVALID_COMMAND_PAYLOAD', message));
const stale = () => err(makeError('STALE_VIEW', '目标已变化，请重新读取后再操作'));

function graph(plan: PlanState) {
  return {
    planId: plan.id,
    title: plan.brief.title,
    status: plan.status,
    seq: plan.lastSeq,
    edges: plan.edges,
    nodes: plan.nodes.map((n) => ({
      id: n.id,
      title: n.title,
      kind: n.kind,
      draft: n.draft,
      status: n.status,
      ...(n.kind === 'work' ? { flowId: n.flowId, workId: n.workId } : {}),
      ...(n.kind === 'run' ? { runId: n.runId } : {}),
      ...(n.kind === 'join' ? { dependsOn: n.dependsOn } : {}),
      ...(n.sourceRefs
        ? {
            sourceRefs: {
              nodeIds: n.sourceRefs.nodeIds,
              materialIds: n.sourceRefs.materialIds,
              rounds: n.sourceRefs.rounds,
              slots: n.sourceRefs.slots,
            },
          }
        : {}),
    })),
  };
}

export class OperationService {
  private readonly sessions = new Map<string, Grant>();
  readonly reviews: Reviews;
  constructor(
    private readonly deps: StudioHttpDeps,
    private readonly receipts: Receipts,
    private readonly extractor: MaterialExtractionService,
  ) {
    this.reviews = new Reviews(deps, receipts);
  }

  open(subject: string, body: unknown): CommandResult<unknown> {
    const parsed = sessionSchema.safeParse(body);
    if (!parsed.success) return invalid('需要有效的工作区和工具包');
    const workspaceId = asWorkspaceId(parsed.data.workspaceId);
    const packs = parsed.data.packs;
    if (
      packs.includes('admin') ||
      packs.includes('human') ||
      !this.deps.configManager.getSnapshot().workspacesById.has(workspaceId)
    )
      return forbidden();
    const token = randomBytes(32).toString('base64url');
    const expires = Date.now() + 3600000;
    for (const [k, v] of this.sessions) if (v.expires <= Date.now()) this.sessions.delete(k);
    this.sessions.set(token, { subject, workspaceId, packs, expires });
    return ok({ token, workspaceId, packs, expires, operations: visibleOperations(packs) });
  }

  async call(token: string, body: unknown): Promise<CommandResult<unknown>> {
    const grant = this.sessions.get(token);
    if (!grant || grant.expires <= Date.now()) return forbidden();
    const request = requestSchema.safeParse(body);
    if (!request.success) return invalid('操作名称或请求格式无效');
    const op = request.data.operation;
    if (!visibleOperations(grant.packs).includes(op)) return forbidden();
    const parsed = inputSchema(op).safeParse(request.data.input);
    if (!parsed.success)
      return invalid(
        '请核对参数 ' +
          parsed.error.issues.map((issue) => issue.path.join('.') + ' ' + issue.code).join('，'),
      );
    const result = await this.perform(grant, op, parsed.data);
    this.deps.onAuditLog({
      kind: 'operation',
      type: op,
      by: grant.subject,
      workspaceId: grant.workspaceId,
      ok: result.ok,
      operationId: parsed.data['operationId'],
    });
    return result;
  }

  private async perform(
    grant: Grant,
    op: Operation,
    p: Record<string, unknown>,
  ): Promise<CommandResult<unknown>> {
    const { workspaceId, packs } = grant;
    const {
      configManager,
      engine: { host },
      planCanvasSidecars,
    } = this.deps;
    if (!configManager.getSnapshot().workspacesById.has(workspaceId)) return forbidden();
    const config = configManager.getSnapshot(workspaceId);
    const ws = config.workspacesById.get(workspaceId);
    if (!ws || config.activeWorkspaceId !== workspaceId) return forbidden();
    const scope = JSON.stringify(['operations', grant.subject, workspaceId]);
    const operationId = p['operationId'] as string;
    const expectedSeq = p['expectedSeq'] as number;
    const planId = asPlanId(p['planId'] as string);
    const plan = planId ? host.getPlan(planId) : undefined;
    if (planId && (plan?.scope.kind !== 'workspace' || plan.scope.workspaceId !== workspaceId))
      return forbidden();
    if (isReviewOperation(op)) {
      const owner = p['owner'] as { planId?: string } | undefined;
      const target = owner?.planId ? host.getPlan(asPlanId(owner.planId)) : plan;
      if (target?.importedMode && !packs.includes('exchange')) return forbidden();
      return this.reviews.submit(grant.subject, workspaceId, scope, op, p);
    }
    if (op === 'observe.review.get') return this.reviews.status(scope, operationId);
    const extra = await extendedOperation(
      this.deps,
      this.extractor,
      workspaceId,
      scope,
      grant.subject,
      plan,
      op,
      p,
    );
    if (extra) return extra;
    const resolveFlow = (key: string, etag?: string) => {
      const e = configManager.getSnapshot(workspaceId).flowsById.get(key);
      return e?.status === 'valid' && e.rawJson && (!etag || e.etag === etag)
        ? (JSON.parse(e.rawJson) as FlowDocument)
        : undefined;
    };
    const plans = () => host.listPlans().filter((item) => item.workspaceId === workspaceId);
    const works = () => host.listWorks().filter((item) => item.workspaceId === workspaceId);
    const runs = () =>
      host.listRuns().filter((item) => host.getRun(item.id)?.config.workspaceId === workspaceId);
    const flowId = p['flowId'] as string;
    switch (op) {
      case 'workspace.list':
        return ok([{ id: ws.id, title: ws.title, isolation: ws.isolation }]);
      case 'asset.flow.list':
        return ok(
          config.flows.flatMap(({ id, name, etag, layer }) => {
            const flow = resolveFlow(id);
            return flow ? [{ id, name, etag, layer, subPlan: !!flow.subPlan }] : [];
          }),
        );
      case 'asset.flow.get': {
        const flow = resolveFlow(flowId);
        if (!flow) return invalid('流程不可用');
        return ok({
          id: flow.id,
          name: flow.name,
          etag: config.flowsById.get(flowId)?.etag,
          subPlan: !!flow.subPlan,
          inputSchema: flow.inputSchema,
          outputs: templateSlots(flow, (id) => resolveFlow(id)),
        });
      }
      case 'plan.list': {
        const offset = Number(p['offset'] ?? 0);
        return ok(
          plans()
            .slice(offset, offset + Number(p['limit'] ?? 50))
            .map(({ id, title, status, nodeCount, draftCount }) => ({
              id,
              title,
              status,
              nodeCount,
              draftCount,
            })),
        );
      }
      case 'plan.get':
        return ok(graph(plan!));
      case 'observe.inbox':
        return ok(
          plans().flatMap(
            ({ id }) =>
              host
                .getPlan(id)
                ?.nodes.filter((n) => ['failed', 'waiting', 'awaiting_approval'].includes(n.status))
                .map((n) => ({ planId: id, nodeId: n.id, title: n.title, status: n.status })) ?? [],
          ),
        );
      case 'observe.operation.get': {
        const ack = this.receipts.lookup(scope, operationId);
        return ack ? this.describe(operationId, ack, ack.aliases) : ok({ operationId, status: 'unknown' });
      }
      case 'work.results':
      case 'work.get': {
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
      case 'run.reply.get':
      case 'run.get': {
        const id = asRunId(String(p['runId']));
        const run = host.getRun(id);
        if (!run || run.config.workspaceId !== workspaceId) return forbidden();
        if (op === 'run.reply.get') {
          if (!runs().some((r) => r.id === id && isStandaloneChatRun(r))) return forbidden();
          const turn = run.turns.find((t) => t.turnId === p['turnId']);
          if (turn?.origin.kind !== 'chat' || turn.origin.planId) return forbidden();
          if (turn.status !== 'completed') return ok({ turnId: turn.turnId, status: turn.status });
          const bytes = turn.transcriptRef && (await this.deps.blobs.get(turn.transcriptRef.sha256));
          const transcript = bytes
            ? (JSON.parse(Buffer.from(bytes).toString('utf8')) as Transcript)
            : undefined;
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
      case 'asset.agent.list':
        return ok(config.agents.map(({ id, status, layer }) => ({ id, status, layer })));
      case 'work.list':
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
      case 'run.list':
        return ok(
          runs().map(({ id, title, status, lastSeq, turnCount }) => ({
            id,
            title,
            status,
            lastSeq,
            turnCount,
          })),
        );
      case 'git.lease.list':
        return ok(
          host
            .listLeases()
            .filter((l) => l.workspaceId === workspaceId)
            .map(({ id, status, strategy, branchName, targetBranch }) => ({
              id,
              status,
              strategy,
              branchName,
              targetBranch,
            })),
        );
      case 'lock.list':
      case 'lock.acquire':
      case 'lock.heartbeat':
      case 'lock.release':
        return lockOperation(host, ws, scope, op, p);
      case 'plan.recovery.list':
        return ok(
          plan!.recoveries?.map((r) => ({
            id: r.id,
            phase: r.phase.status,
            failures: r.failures,
            attemptsUsed: r.attemptsUsed,
          })) ?? [],
        );
      case 'assistant.status':
        return ok({
          progress: plan!.plannerProgressByAnchor,
          replies: plan!.timeline
            .flatMap((entry) =>
              entry.kind === 'note' && entry.by === 'assistant'
                ? [
                    {
                      at: entry.at,
                      anchorNodeId: entry.anchorNodeId,
                      text: entry.text,
                      questions: entry.questions,
                      decisionOptions: entry.decisionOptions,
                      decisionQuestions: entry.decisionQuestions,
                    },
                  ]
                : [],
            )
            .slice(-20),
          proposals: plan!.nodes
            .filter((n) => n.pendingProposal)
            .map((n) => ({ nodeId: n.id, kind: n.pendingProposal?.kind })),
          requests: Object.values(plan!.assistantRequests ?? {}).map((r) => ({
            requestSeq: r.requestSeq,
            status: r.status,
          })),
        });
      case 'canvas.layout.get':
      case 'canvas.layout.save':
      case 'material.list':
      case 'material.text.add':
        return canvasOperation(planCanvasSidecars, plan!, scope, op, p);
      case 'asset.flow.publish':
      case 'asset.flow.delete': {
        const opts = {
          kind: 'flows' as const,
          id: flowId,
          workspaceId,
          layer: 'workspace' as const,
          ifMatch: p['etag'] as string,
          by: grant.subject,
        };
        if (op === 'asset.flow.delete') return configManager.deleteConfig(opts);
        if ((p['document'] as FlowDocument).id !== flowId) return invalid('流程标识不一致');
        return configManager.putConfig({ ...opts, content: JSON.stringify(p['document'], null, 2) });
      }
    }
    if (!streamOperation(op)) return forbidden();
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
          (c) =>
            c.operation.endsWith('.add') && !['plan.edge.add', 'plan.reference.add'].includes(c.operation),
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
      const result = await this.receipts.run(scope, operationId, input, edit);
      return result.ok ? this.describe(operationId, result.value, aliases) : result;
    }

    const nodeId = asPlanNodeId(p['nodeId'] as string);
    const anchor = p['anchorNodeId'] ? { anchorNodeId: asPlanNodeId(String(p['anchorNodeId'])) } : {};
    const result = await this.receipts.run(scope, operationId, input, async (receipt) => {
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
    return result.ok ? this.describe(operationId, result.value) : result;
  }

  private async describe(operationId: string, ack: DispatchAck, names: readonly (string | null)[] = []) {
    const { streamId, fromSeq, toSeq } = ack;
    const events = (await this.deps.eventStore.read(streamId, fromSeq - 1)).filter((e) => e.seq <= toSeq);
    const nodeIds = events.flatMap((e) =>
      e.type === 'plan.branch_added' || e.type === 'plan.join_added'
        ? [(e.payload as { node: { id: string } }).node.id]
        : [],
    );
    const edgeIds = events.flatMap((e) =>
      e.type === 'plan.edge_added' ? [(e.payload as { edge: { id: string } }).edge.id] : [],
    );
    const aliases = Object.fromEntries(
      names.flatMap((name, index) => (name ? [[name, nodeIds[index]]] : [])),
    );
    const [kind, ...key] = streamId.split(':');
    return ok({
      operationId,
      status: fromSeq > toSeq ? 'unchanged' : 'applied',
      changed: fromSeq <= toSeq,
      target: { [kind + 'Id']: key.join(':'), nodeIds, edgeIds },
      aliases,
      revision: { streamId, seq: toSeq },
    });
  }
}
