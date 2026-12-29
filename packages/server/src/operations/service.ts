import { randomBytes } from 'node:crypto';
import {
  asPlanId,
  asWorkspaceId,
  type CommandResult,
  isReviewOperation,
  type Operation,
  ok,
  type ReviewOperation,
  type StreamOperation,
  streamOperation,
  visibleOperations,
} from '@nan-studio/protocol';
import type { MaterialExtractionService } from '@nan-studio/runtime';
import type { StudioHttpDeps } from '../http.js';
import { assetsHandlers } from './assets.js';
import { forbidden, type Grant, invalid, type OperationContext, operationContext } from './context.js';
import { engineeringHandlers } from './engineering.js';
import { exchangeHandlers } from './exchange.js';
import { inputSchema, requestSchema, sessionSchema } from './input.js';
import { materialsHandlers } from './materials.js';
import { planningHandlers } from './planning.js';
import { queriesHandlers } from './queries.js';
import type { Receipts } from './receipts.js';
import { Reviews } from './review.js';
import { runStreamOperation } from './streams.js';

type ResourceOperation = Exclude<Operation, StreamOperation | ReviewOperation | 'observe.review.get'>;
const handlers = {
  ...engineeringHandlers,
  ...assetsHandlers,
  ...planningHandlers,
  ...queriesHandlers,
  ...materialsHandlers,
  ...exchangeHandlers,
} satisfies Record<ResourceOperation, (context: OperationContext) => Promise<CommandResult<unknown>>>;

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
    } = this.deps;
    if (!configManager.getSnapshot().workspacesById.has(workspaceId)) return forbidden();
    const config = configManager.getSnapshot(workspaceId);
    const ws = config.workspacesById.get(workspaceId);
    if (!ws || config.activeWorkspaceId !== workspaceId) return forbidden();
    const scope = JSON.stringify(['operations', grant.subject, workspaceId]);
    const operationId = p['operationId'] as string;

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

    const context = operationContext({
      deps: this.deps,
      receipts: this.receipts,
      extractor: this.extractor,
      grant,
      scope,
      ws,
      config,
      planId,
      plan,
      p,
    });
    if (streamOperation(op)) return runStreamOperation(context, op);
    return handlers[op](context);
  }
}
