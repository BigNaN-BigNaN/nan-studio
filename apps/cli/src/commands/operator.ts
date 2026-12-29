import { readFileSync } from 'node:fs';
import type { RemoteStudioClient } from '@nan-studio/client';
import { type CommandResult, err, makeError, ok, type ReviewDecision } from '@nan-studio/protocol';
import { type ParsedArgs, strFlag } from '../args.js';
import { connectClient, type ResolvedTarget } from '../connect.js';
import { emitResult } from '../output.js';

function arg<M extends keyof RemoteStudioClient, I extends number>(p: Record<string, unknown>, key?: string) {
  return (key ? p[key] : p) as Parameters<RemoteStudioClient[M]>[I];
}
// Explicit adapter calls. The review token and privileged actions never enter MCP discovery.
const actions = {
  'workspace.inspect': {
    args: ['rootPath'],
    confirm: false,
    run: (c, p) => c.inspectWorkspacePath(arg<'inspectWorkspacePath', 0>(p, 'rootPath')),
  },
  'workspace.browse': {
    args: ['path?'],
    confirm: false,
    run: (c, p) => c.browseWorkspaceDirectories(arg<'browseWorkspaceDirectories', 0>(p, 'path')),
  },
  'workspace.register': {
    args: ['@'],
    confirm: false,
    run: (c, p) => c.registerWorkspace(arg<'registerWorkspace', 0>(p)),
  },
  'workspace.remove': {
    args: ['workspaceId'],
    confirm: true,
    run: (c, p) => c.removeWorkspace(arg<'removeWorkspace', 0>(p, 'workspaceId')),
  },
  'workspace.activate': {
    args: ['workspaceId'],
    confirm: true,
    run: (c, p) => c.setActiveWorkspace(arg<'setActiveWorkspace', 0>(p, 'workspaceId')),
  },
  'workspace.orphans': {
    args: ['workspaceId?'],
    confirm: false,
    run: (c, p) => c.getWorkspaceOrphans(arg<'getWorkspaceOrphans', 0>(p, 'workspaceId')),
  },
  'workspace.orphan.clean': {
    args: ['path', 'mode'],
    confirm: true,
    run: (c, p) =>
      c.gcWorkspaceOrphan(arg<'gcWorkspaceOrphan', 0>(p, 'path'), arg<'gcWorkspaceOrphan', 1>(p, 'mode')),
  },
  'asset.mcp': { args: ['@'], confirm: true, run: (c, p) => c.workspaceMcp(arg<'workspaceMcp', 0>(p)) },
  'asset.sync.inspect': {
    args: ['@'],
    confirm: false,
    run: (c, p) => c.inspectCliAssetSync(arg<'inspectCliAssetSync', 0>(p)),
  },
  'asset.sync.preview': {
    args: ['@'],
    confirm: false,
    run: (c, p) => c.previewCliAssetSync(arg<'previewCliAssetSync', 0>(p)),
  },
  'asset.sync.apply': {
    args: ['@'],
    confirm: true,
    run: (c, p) => c.applyCliAssetSync(arg<'applyCliAssetSync', 0>(p)),
  },
  'asset.scan': { args: ['@'], confirm: false, run: (c, p) => c.scanCliAssets(arg<'scanCliAssets', 0>(p)) },
  'asset.import': {
    args: ['@'],
    confirm: true,
    run: (c, p) => c.importCliAssets(arg<'importCliAssets', 0>(p)),
  },
  'asset.validate': {
    args: ['kind', 'content?'],
    confirm: false,
    run: (c, p) =>
      c.validateConfig(arg<'validateConfig', 0>(p, 'kind'), arg<'validateConfig', 1>(p, 'content')),
  },
  'asset.snapshot': {
    args: ['workspaceId?'],
    confirm: false,
    run: (c, p) => c.getConfigSnapshot(arg<'getConfigSnapshot', 0>(p, 'workspaceId')),
  },
  'asset.reload': { args: [], confirm: false, run: (c, _p) => c.reloadConfig() },
  'plan.delete': {
    args: ['planId'],
    confirm: true,
    run: (c, p) => c.deletePlan(arg<'deletePlan', 0>(p, 'planId')),
  },
  'work.delete': {
    args: ['workId'],
    confirm: true,
    run: (c, p) => c.deleteWork(arg<'deleteWork', 0>(p, 'workId')),
  },
  'run.delete': {
    args: ['runId'],
    confirm: true,
    run: (c, p) => c.deleteRun(arg<'deleteRun', 0>(p, 'runId')),
  },
  'plan.inspect': {
    args: ['planId'],
    confirm: false,
    run: (c, p) => c.getPlan(arg<'getPlan', 0>(p, 'planId')),
  },
  'work.inspect': {
    args: ['workId'],
    confirm: false,
    run: (c, p) => c.getWork(arg<'getWork', 0>(p, 'workId')),
  },
  'run.inspect': { args: ['runId'], confirm: false, run: (c, p) => c.getRun(arg<'getRun', 0>(p, 'runId')) },
  'git.lease.inspect': {
    args: ['leaseId'],
    confirm: false,
    run: (c, p) => c.getLease(arg<'getLease', 0>(p, 'leaseId')),
  },
  'git.diff.summary': {
    args: ['@'],
    confirm: false,
    run: (c, p) => c.queryDiffSummary(arg<'queryDiffSummary', 0>(p)),
  },
  'lock.force_release': {
    args: ['@'],
    confirm: true,
    run: (c, p) => c.forceReleaseLock(arg<'forceReleaseLock', 0>(p)),
  },
  'assistant.prompt.preview': {
    args: ['@'],
    confirm: false,
    run: (c, p) => c.previewAssistantPrompt(arg<'previewAssistantPrompt', 0>(p)),
  },
  'canvas.summary': {
    args: ['planId', 'scope'],
    confirm: false,
    run: (c, p) =>
      c.queryPlanCanvasSummary(
        arg<'queryPlanCanvasSummary', 0>(p, 'planId'),
        arg<'queryPlanCanvasSummary', 1>(p, 'scope'),
      ),
  },
  'canvas.details': {
    args: ['planId', 'query'],
    confirm: false,
    run: (c, p) =>
      c.queryPlanCanvasDetails(
        arg<'queryPlanCanvasDetails', 0>(p, 'planId'),
        arg<'queryPlanCanvasDetails', 1>(p, 'query'),
      ),
  },
  'canvas.snapshot': {
    args: ['planId'],
    confirm: false,
    run: (c, p) => c.getPlanCanvasSidecarSnapshot(arg<'getPlanCanvasSidecarSnapshot', 0>(p, 'planId')),
  },
  'canvas.save': {
    args: ['planId', 'state', 'revision'],
    confirm: true,
    run: (c, p) =>
      c.savePlanCanvasSidecarSnapshot(
        arg<'savePlanCanvasSidecarSnapshot', 0>(p, 'planId'),
        arg<'savePlanCanvasSidecarSnapshot', 1>(p, 'state'),
        { expectedRevision: Number(p['revision']) },
      ),
  },
  'canvas.display.save': {
    args: ['planId', 'display'],
    confirm: true,
    run: (c, p) =>
      c.savePlanCanvasDisplaySnapshot(
        arg<'savePlanCanvasDisplaySnapshot', 0>(p, 'planId'),
        arg<'savePlanCanvasDisplaySnapshot', 1>(p, 'display'),
      ),
  },
  'material.reference': {
    args: ['planId', 'hash'],
    confirm: false,
    run: (c, p) =>
      c.materialReference(arg<'materialReference', 0>(p, 'planId'), arg<'materialReference', 1>(p, 'hash')),
  },
  'material.preview': {
    args: ['planId', 'extraction'],
    confirm: false,
    run: (c, p) =>
      c.extractPlanMaterial(
        arg<'extractPlanMaterial', 0>(p, 'planId'),
        arg<'extractPlanMaterial', 1>(p, 'extraction'),
      ),
  },
  'material.web.preview': {
    args: ['entry', 'files'],
    confirm: false,
    run: (c, p) =>
      c.createWebPreview(arg<'createWebPreview', 0>(p, 'entry'), arg<'createWebPreview', 1>(p, 'files')),
  },
  'material.blob.available': {
    args: ['sha256'],
    confirm: false,
    run: (c, p) => c.blobAvailable(arg<'blobAvailable', 0>(p, 'sha256')),
  },
  'run.transcript': {
    args: ['turnId'],
    confirm: false,
    run: (c, p) => c.getTranscript(arg<'getTranscript', 0>(p, 'turnId')),
  },
  'observe.inbox': { args: [], confirm: false, run: (c, _p) => c.getInbox() },
  'observe.usage': {
    args: ['@'],
    confirm: false,
    run: (c, p) => c.getUsageStats(arg<'getUsageStats', 0>(p)),
  },
  'observe.quota': {
    args: ['engine'],
    confirm: false,
    run: (c, p) => c.getSubscriptionQuota(arg<'getSubscriptionQuota', 0>(p, 'engine')),
  },
  'engine.model.preview': {
    args: ['@'],
    confirm: false,
    run: (c, p) => c.previewModelConfig(arg<'previewModelConfig', 0>(p)),
  },
  'engine.job.get': {
    args: ['jobId'],
    confirm: false,
    run: (c, p) => c.getCliJob(arg<'getCliJob', 0>(p, 'jobId')),
  },
  'engine.job.input': {
    args: ['jobId', 'text'],
    confirm: true,
    run: (c, p) =>
      c.sendCliJobInput(arg<'sendCliJobInput', 0>(p, 'jobId'), arg<'sendCliJobInput', 1>(p, 'text')),
  },
  'engine.job.cancel': {
    args: ['jobId'],
    confirm: true,
    run: (c, p) => c.cancelCliJob(arg<'cancelCliJob', 0>(p, 'jobId')),
  },
  'plan.export': { args: ['@'], confirm: false, run: (c, p) => c.portablePlan({ ...p, action: 'export' }) },
  'plan.import': { args: ['@'], confirm: true, run: (c, p) => c.portablePlan({ ...p, action: 'import' }) },
  'plan.imported.read': {
    args: ['@'],
    confirm: false,
    run: (c, p) => c.portablePlan({ ...p, action: 'read' }),
  },
  'plan.imported.seek': {
    args: ['@'],
    confirm: false,
    run: (c, p) => c.portablePlan({ ...p, action: 'seek' }),
  },
  'plan.imported.derive': {
    args: ['@'],
    confirm: true,
    run: (c, p) => c.portablePlan({ ...p, action: 'derive' }),
  },
  'plan.imported.apply': {
    args: ['@'],
    confirm: true,
    run: (c, p) => c.portablePlan({ ...p, action: 'apply' }),
  },
  'plan.imported.discuss': {
    args: ['@'],
    confirm: true,
    run: (c, p) => c.portablePlan({ ...p, action: 'discuss' }),
  },
  'material.blob.upload': {
    args: ['base64', 'mime'],
    confirm: false,
    run: (c, p) => c.uploadBlob(Buffer.from(String(p['base64']), 'base64'), String(p['mime'])),
  },
  'material.blob.read': {
    args: ['sha256'],
    confirm: false,
    run: (c, p) =>
      c
        .fetchBlob(arg<'fetchBlob', 0>(p, 'sha256'))
        .then((r) =>
          r.ok ? ok({ mime: r.value.mime, base64: Buffer.from(r.value.bytes).toString('base64') }) : r,
        ),
  },
} satisfies Record<
  string,
  {
    args: string[];
    confirm: boolean;
    run: (c: RemoteStudioClient, p: Record<string, unknown>) => Promise<CommandResult<unknown>>;
  }
>;

function review(args: ParsedArgs): ReviewDecision | undefined {
  const [, action, id] = args.positionals;
  if (action === 'list') return { action };
  if (!id) return;
  if (action === 'show' || action === 'reject') return { action, id };
  const confirmation = strFlag(args, 'confirm');
  if (action === 'approve' && confirmation) return { action, id, confirmation };
  return;
}
export async function runOperator(args: ParsedArgs, target: ResolvedTarget, json: boolean) {
  const [domain, action] = args.positionals;
  const name = domain + '.' + action;
  const fail = (msg: string) => emitResult(name, err(makeError('INVALID_COMMAND_PAYLOAD', msg)), json);
  if (domain === 'operator' && action === 'list')
    return emitResult(
      name,
      ok(
        Object.entries(actions).map(([operation, { args, confirm }]) => ({
          operation,
          fields: args,
          confirm,
        })),
      ),
      json,
    );
  const connected = await connectClient(target);
  if (!connected.ok) return emitResult(name, connected, json);
  const client = connected.value;
  try {
    if (domain === 'review') {
      const decision = review(args);
      return decision
        ? emitResult(name, await client.reviewOperation(decision), json)
        : fail('请使用 review list、show <id>、approve <id> --confirm <确认码> 或 reject <id>');
    }
    if (!action || !Object.hasOwn(actions, action)) return fail('未知操作，请使用 operator list');
    const entry = actions[action as keyof typeof actions];
    if (entry.confirm && strFlag(args, 'confirm') !== action)
      return fail('请核对目标再传入 --confirm ' + action);
    let p: Record<string, unknown>;
    try {
      const file = strFlag(args, 'input-file');
      p = JSON.parse(
        file ? readFileSync(file, 'utf8').replace(/^\uFEFF/, '') : (strFlag(args, 'input') ?? '{}'),
      );
    } catch {
      return fail('请提供有效的 JSON 对象或文件');
    }
    if (!p || Array.isArray(p) || typeof p !== 'object') return fail('输入必须为对象');
    if (entry.args.some((k) => k !== '@' && !k.endsWith('?') && !Object.hasOwn(p, k)))
      return fail('请提供参数 ' + entry.args.join(' '));
    if (action === 'canvas.save' && (!Number.isSafeInteger(p['revision']) || Number(p['revision']) < 0))
      return fail('请提供画布版本');
    const session = await client.reviewOperation({ action: 'list' });
    if (!session.ok) return emitResult(name, session, json);
    const result: CommandResult<unknown> = await entry.run(client, p);
    return emitResult(name, result, json);
  } finally {
    client.dispose();
  }
}
