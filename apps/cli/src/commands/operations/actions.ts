import type { RemoteStudioClient } from '@nan-studio/client';
import { type CommandResult, ok } from '@nan-studio/protocol';

function arg<M extends keyof RemoteStudioClient, I extends number>(p: Record<string, unknown>, key?: string) {
  return (key ? p[key] : p) as Parameters<RemoteStudioClient[M]>[I];
}
// Explicit adapter calls. The review token and privileged actions never enter MCP discovery.
export const actions = {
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

export const operatorActions = Object.entries(actions).map(([operation, { args, confirm }]) => ({
  operation,
  fields: args,
  confirm,
}));
