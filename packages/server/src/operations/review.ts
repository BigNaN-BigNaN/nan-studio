import { randomBytes } from 'node:crypto';
import {
  type AnyCommand,
  asLeaseId,
  asPlanId,
  asRunId,
  asWorkId,
  type CommandResult,
  type DispatchAck,
  err,
  makeError,
  ok,
  type ReviewOperation,
  reviewedCommands,
  type WorkspaceId,
} from '@nan-studio/protocol';
import type { StudioHttpDeps } from '../http.js';
import { dispatchCommandSchema } from '../schema/index.js';
import type { Receipts } from './receipts.js';

type Request = {
  id: string;
  subject: string;
  workspaceId: WorkspaceId;
  scope: string;
  operation: ReviewOperation;
  input: Record<string, unknown>;
  expires: number;
  confirmation: string;
  status: 'pending' | 'processing' | 'rejected' | 'failed' | 'approved';
  result?: CommandResult<DispatchAck>;
};
const blocked = () => err(makeError('FORBIDDEN', '该人工请求已失效或超出授权'));
const invalid = (message: string) => err(makeError('INVALID_COMMAND_PAYLOAD', message));
// A leading hyphen in either an id or a confirmation is parsed as a CLI option.
const nonce = () => 'r' + randomBytes(18).toString('base64url');

// The capability to submit a request never includes the independent operator proof.
// Unresolved requests expire on restart. A committed command keeps its normal receipt.
export class Reviews {
  private readonly items = new Map<string, Request>();
  constructor(
    private deps: StudioHttpDeps,
    private receipts: Receipts,
  ) {}
  private expire() {
    for (const [id, item] of this.items)
      if (item.status !== 'processing' && item.expires <= Date.now()) this.items.delete(id);
  }
  status(scope: string, operationId: string) {
    this.expire();
    const item = [...this.items.values()].find(
      (r) => r.scope === scope && r.input['operationId'] === operationId,
    );
    if (item)
      return ok({
        id: item.id,
        status: item.status,
        operation: item.operation,
        expires: item.expires,
        operationId,
        ...(item.result?.ok
          ? { receipt: item.result.value }
          : item.result
            ? { error: item.result.error.code }
            : {}),
      });
    const saved = this.receipts.lookup(scope, operationId);
    return ok({ operationId, status: saved?.waiting ? 'check_lease' : saved ? 'committed' : 'unknown' });
  }
  submit(
    subject: string,
    workspaceId: WorkspaceId,
    scope: string,
    operation: ReviewOperation,
    input: Record<string, unknown>,
  ): CommandResult<unknown> {
    this.expire();
    const operationId = String(input['operationId']);
    const prior = [...this.items.values()].find(
      (r) => r.scope === scope && r.input['operationId'] === operationId,
    );
    if (prior)
      return prior.operation === operation && JSON.stringify(prior.input) === JSON.stringify(input)
        ? this.status(scope, operationId)
        : err(makeError('IDEMPOTENCY_MISMATCH', '该操作编号已使用'));
    if (this.receipts.lookup(scope, operationId))
      return err(makeError('IDEMPOTENCY_MISMATCH', '操作已提交，请查询原回执'));
    if (this.items.size >= 512) return blocked();
    const item: Request = {
      id: nonce(),
      subject,
      workspaceId,
      scope,
      operation,
      input,
      expires: Date.now() + 900000,
      confirmation: nonce(),
      status: 'pending',
    };
    const check = this.prepare(item);
    if (!check.ok) return check;
    this.items.set(item.id, item);
    return this.status(scope, operationId);
  }

  private prepare(item: Request): CommandResult<AnyCommand> {
    const { workspaceId, operation, input } = item;
    const {
      engine: { host },
      configManager,
    } = this.deps;
    if (!configManager.getSnapshot().workspacesById.has(workspaceId)) return blocked();
    const type = reviewedCommands[operation];
    const { operationId: _, expectedSeq, etag: __, ...args } = input;
    const owner = (args['owner'] ?? args) as Record<string, string>;
    const plan = owner['planId'] ? host.getPlan(asPlanId(owner['planId'])) : undefined;
    const work = owner['workId'] ? host.getWork(asWorkId(owner['workId'])) : undefined;
    const run = owner['runId'] ? host.getRun(asRunId(owner['runId'])) : undefined;
    const lease = owner['leaseId'] ? host.getLease(asLeaseId(owner['leaseId'])) : undefined;
    if (
      owner['planId'] &&
      (plan?.scope.kind !== 'workspace' ||
        plan.scope.workspaceId !== workspaceId ||
        plan.importedMode === 'feedback')
    )
      return blocked();
    if (
      owner['workId'] &&
      (!work || !host.listWorks().some((w) => w.id === work.id && w.workspaceId === workspaceId))
    )
      return blocked();
    if (owner['runId'] && run?.config.workspaceId !== workspaceId) return blocked();
    if (owner['leaseId'] && lease?.workspaceId !== workspaceId) return blocked();
    if (
      args['draftWorkId'] &&
      !host.listWorks().some((w) => w.id === args['draftWorkId'] && w.workspaceId === workspaceId)
    )
      return blocked();
    if (expectedSeq !== undefined && (plan ?? work ?? run ?? lease)?.lastSeq !== expectedSeq)
      return err(makeError('STALE_VIEW', '目标已变化，请重新发起请求'));
    if (
      type === 'lease.continue_landing' &&
      args['targetBranch'] !==
        (lease?.landing?.targetBranch ?? lease?.targetBranch ?? lease?.mount?.repos[0]?.targetBranch)
    )
      return invalid('继续合入的分支与原请求不一致');
    if (
      type === 'lease.mount' ||
      type === 'work.create' ||
      type === 'run.create' ||
      type === 'plan.claim_handoff'
    )
      args['workspaceId'] = workspaceId;
    if (
      (type.startsWith('lease.') && type !== 'lease.mount') ||
      [
        'node.cowork_signoff',
        'blackboard.patch',
        'work.stage_append',
        'plan.subgraph_redraft',
        'plan.repair_confirm',
      ].includes(type)
    )
      args['seenSeq'] = expectedSeq;
    if (
      [
        'plan.completed_node_delete',
        'plan.wish_control',
        'plan.branch_confirm',
        'plan.branch_add',
        'plan.branch_patch',
        'plan.branch_remove',
        'plan.close',
      ].includes(type)
    )
      args['expectedSeq'] = expectedSeq;
    if (type === 'plan.completed_node_delete') args['by'] = 'human';
    if (type === 'plan.branch_add' || type === 'plan.branch_fork_alternative') args['draft'] = true;
    if (type === 'plan.flow_draft_resolve' && args['action'] === 'accept') {
      const draft = plan?.pendingFlowDrafts?.find((d) => d.draftId === args['draftId']);
      if (draft?.layer !== 'workspace' || !input['etag'] || !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(draft.flowId))
        return invalid('请选择项目层流程并提供目标版本');
    }
    const result = dispatchCommandSchema.safeParse({ type, ...args });
    return result.success ? ok(result.data as AnyCommand) : invalid('请求不符合指令约束');
  }
  async decide(subject: string, body: unknown): Promise<CommandResult<unknown>> {
    this.expire();
    if (!body || typeof body !== 'object') return blocked();
    const { action, id, confirmation } = body as Record<string, unknown>;
    const summary = (r: Request) => ({
      id: r.id,
      workspaceId: r.workspaceId,
      operation: r.operation,
      expires: r.expires,
      status: r.status,
      operationId: r.input['operationId'],
    });
    if (action === 'list')
      return ok(
        [...this.items.values()].filter((r) => r.subject === subject && r.status === 'pending').map(summary),
      );
    const item = this.items.get(String(id));
    if (!item || subject !== item.subject) return blocked();
    if (action === 'show') {
      const check = this.prepare(item);
      if (!check.ok && item.status === 'pending') return check;
      const { host } = this.deps.engine;
      const p = item.input;
      const plan = p['planId'] ? host.getPlan(asPlanId(String(p['planId']))) : undefined;
      const selected = p['planNodeIds'] as string[] | undefined;
      const run = p['runId'] ? host.getRun(asRunId(String(p['runId']))) : undefined;
      const lease = p['leaseId'] ? host.getLease(asLeaseId(String(p['leaseId']))) : undefined;
      return ok({
        ...summary(item),
        context: {
          title: plan?.brief.title ?? run?.title,
          nodes: plan?.nodes.filter((n) => selected?.includes(n.id) || n.id === p['planNodeId']),
          flowDraft: plan?.pendingFlowDrafts?.find((d) => d.draftId === p['draftId']),
          materials: plan?.pendingMaterialDrafts?.find((d) => d.batchId === p['batchId']),
          permission: run?.pendingPermission,
          branch: lease?.branchName,
          targetBranch: lease?.landing?.targetBranch ?? lease?.targetBranch,
        },
        input: item.input,
        command: check.ok ? check.value : undefined,
        confirmation: item.status === 'pending' ? item.confirmation : undefined,
        result: item.result,
      });
    }
    if (item.status !== 'pending') return blocked();
    if (action === 'reject') {
      item.status = 'rejected';
      this.deps.onAuditLog({
        kind: 'operation.review',
        by: subject,
        workspaceId: item.workspaceId,
        operation: item.operation,
        status: item.status,
        id,
      });
      return ok(summary(item));
    }
    if (action !== 'approve' || item.confirmation !== confirmation) return blocked();
    const { scope, operation, input, workspaceId } = item;
    item.status = 'processing';
    try {
      const landing = operation === 'git.lease.land.request' || operation === 'git.lease.continue.request';
      const result = await this.receipts.run(
        scope,
        String(input['operationId']),
        { operation, input },
        async (receipt) => {
          const prepared = this.prepare(item);
          if (!prepared.ok) return prepared;
          const cmd = prepared.value;
          if (cmd.type === 'plan.flow_draft_resolve' && cmd.action === 'accept') {
            const manager = this.deps.configManager;
            const draft = this.deps.engine.host
              .getPlan(cmd.planId)
              ?.pendingFlowDrafts?.find((d) => d.draftId === cmd.draftId);
            if (!draft) return blocked();
            const content = JSON.stringify(draft.flowJson, null, 2);
            const existing = manager
              .getSnapshot(workspaceId)
              .flowLayers?.workspace.find((f) => f.id === draft.flowId);
            if (existing?.rawJson !== content) {
              const write = manager.putConfig({
                kind: 'flows',
                id: draft.flowId,
                content,
                workspaceId,
                layer: 'workspace',
                ifMatch: String(input['etag']),
                by: subject,
              });
              if (!write.ok) return write;
            }
          }
          return this.deps.engine.host.dispatch(cmd, {
            receipt,
            ...(cmd.type === 'plan.claim_handoff' || input['expectedSeq'] === undefined
              ? {}
              : { expectedSeq: Number(input['expectedSeq']) }),
          });
        },
        landing,
      );
      item.result = result;
      item.status = result.ok ? 'approved' : 'failed';
      return result;
    } finally {
      if (item.status === 'processing') item.status = 'failed';
      this.deps.onAuditLog({
        kind: 'operation.review',
        by: subject,
        workspaceId,
        operation,
        status: item.status,
        id,
      });
    }
  }
}
