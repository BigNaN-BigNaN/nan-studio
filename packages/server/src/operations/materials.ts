import { createHash } from 'node:crypto';
import {
  asRunId,
  type CommandResult,
  type ExtractMaterialRequest,
  err,
  makeError,
  ok,
} from '@nan-studio/protocol';
import { canvasOperation } from './canvas.js';
import { deny, type OperationContext, safeProjectPath } from './context.js';

async function accessCanvas(
  { scope, plan, p, store }: OperationContext,
  op: 'canvas.layout.get' | 'canvas.layout.save' | 'material.list' | 'material.text.add',
): Promise<CommandResult<unknown>> {
  return canvasOperation(store, plan!, scope, op, p);
}

async function materialDraftList({ plan }: OperationContext): Promise<CommandResult<unknown>> {
  return ok(plan?.pendingMaterialDrafts ?? []);
}

async function accessMaterial(
  {
    extractor,
    workspaceId,
    scope,
    plan,
    p,
    configManager,
    host,
    store,
    operationId,
    workInScope,
  }: OperationContext,
  op: 'material.get' | 'material.extract',
): Promise<CommandResult<unknown>> {
  if (!plan || plan.importedMode) return deny();
  const side = store.readWithRevision(plan.id);
  if (!side.ok) return side;
  const { revision, state } = side.value;
  if (op === 'material.get') {
    const item = state.materials.find((m) => m.id === p['materialId']);
    return item ? ok({ item, revision }) : deny();
  }
  const req = p['extraction'] as ExtractMaterialRequest;
  if (req.planNodeId && !plan.nodes.some((n) => n.id === req.planNodeId)) return deny();
  if (
    req.kind === 'diff' &&
    [req.left, req.right].some(
      (s) =>
        s?.kind === 'worktree' &&
        s.cwd !== configManager.getSnapshot(workspaceId).workspacesById.get(workspaceId)?.rootPath,
    )
  )
    return deny();
  if (req.kind === 'turn') {
    const run = host.getRun(asRunId(req.runId));
    if (
      run?.config.workspaceId !== workspaceId ||
      run.origin.kind !== 'chat' ||
      !run.turns.some((t) => t.turnId === req.turnId)
    )
      return deny();
  } else {
    if (
      (req.workspaceId && req.workspaceId !== workspaceId) ||
      !safeProjectPath(req.path) ||
      (req.kind === 'diff' && !safeProjectPath(req.relPath))
    )
      return deny();
    if (req.leaseId && host.getLease(req.leaseId)?.workspaceId !== workspaceId) return deny();
    const work = req.workId ? host.getWork(req.workId) : undefined;
    if (
      req.workId &&
      (!work || !workInScope(work.id) || Object.keys(work.workspaces).some((w) => w !== workspaceId))
    )
      return deny();
    if (
      req.kind === 'artifact' &&
      req.sha256 &&
      (!work ||
        !Object.values(work.nodes).some(
          (n) =>
            n.status === 'completed' && !n.stale && n.output?.artifacts?.some((b) => b.sha256 === req.sha256),
        ))
    )
      return deny();
  }
  const id =
    'mat_' +
    createHash('sha256')
      .update(JSON.stringify([scope, plan.id, operationId]))
      .digest('hex')
      .slice(0, 32);
  const key = createHash('sha256').update(JSON.stringify(req)).digest('hex').slice(0, 32);
  const previous = state.materials.find((m) => m.id.startsWith(id));
  if (previous)
    return previous.id === id + '_' + key
      ? ok({ id: previous.id, changed: false, revision })
      : err(makeError('IDEMPOTENCY_MISMATCH', '素材操作编号已使用'));
  if (revision !== p['revision']) return err(makeError('STALE_VIEW', '画布已变化'));
  const result = await extractor.extract(req);
  if (!result.ok) return result;
  const item = {
    ...result.value,
    id: id + '_' + key,
    x: 0,
    y: state.materials.length * 200,
    width: 300,
    height: 180,
  };
  if (!host.getPlan(plan.id)) return deny();
  const next = store.writeChecked(plan.id, { ...state, materials: [...state.materials, item] }, revision);
  return next.ok ? ok({ id: item.id, revision: next.value.revision, changed: true }) : next;
}

export const materialsHandlers = {
  'canvas.layout.get': (ctx: OperationContext) => accessCanvas(ctx, 'canvas.layout.get'),
  'canvas.layout.save': (ctx: OperationContext) => accessCanvas(ctx, 'canvas.layout.save'),
  'material.list': (ctx: OperationContext) => accessCanvas(ctx, 'material.list'),
  'material.text.add': (ctx: OperationContext) => accessCanvas(ctx, 'material.text.add'),
  'material.draft.list': materialDraftList,
  'material.get': (ctx: OperationContext) => accessMaterial(ctx, 'material.get'),
  'material.extract': (ctx: OperationContext) => accessMaterial(ctx, 'material.extract'),
};
