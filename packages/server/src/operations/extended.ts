import { createHash } from 'node:crypto';
import {
  asLeaseId,
  asPlanNodeId,
  asRunId,
  asWorkId,
  type CommandResult,
  type ExtractMaterialRequest,
  err,
  makeError,
  makeStreamId,
  type Operation,
  ok,
  type PlanState,
  type WorkspaceId,
} from '@nan-studio/protocol';
import type { MaterialExtractionService } from '@nan-studio/runtime';
import type { StudioHttpDeps } from '../http.js';
import { portable } from '../portable.js';

const deny = () => err(makeError('FORBIDDEN', '操作目标超出当前项目'));
const invalid = (message: string) => err(makeError('INVALID_COMMAND_PAYLOAD', message));

export async function extendedOperation(
  deps: StudioHttpDeps,
  extractor: MaterialExtractionService,
  workspaceId: WorkspaceId,
  scope: string,
  subject: string,
  plan: PlanState | undefined,
  op: Operation,
  p: Record<string, unknown>,
): Promise<CommandResult<unknown> | undefined> {
  const {
    engine: { host, client },
    review,
    workspaceOps,
    planCanvasSidecars: store,
    configManager,
  } = deps;
  const workInScope = (id: string) =>
    host.listWorks().some((w) => w.id === id && w.workspaceId === workspaceId);
  const path = p['path'] as string | undefined;
  const relPath = p['relPath'] as string | undefined;
  const safe = (s?: string) => !s || (!s.includes('\0') && !/(^|[\\/])\.\.([\\/]|$)|^[\\/]|:/.test(s));
  switch (op) {
    case 'plan.export':
    case 'plan.import':
    case 'plan.imported.derive': {
      try {
        if (op === 'plan.import')
          return ok(
            await portable(deps, {
              action: 'import',
              workspace: workspaceId,
              data: p['data'],
              digest: p['digest'],
            }),
          );
        if (!plan) return deny();
        return ok(
          await portable(deps, {
            id: plan.id,
            action: op === 'plan.export' ? 'export' : 'derive',
            workspace: workspaceId,
          }),
        );
      } catch {
        return invalid('请检查规划、文件版本、大小和内容摘要');
      }
    }
    case 'workspace.topology':
      return workspaceOps.probeTopology(workspaceId);
    case 'git.branch.list':
      return workspaceOps.listBranches(workspaceId);
    case 'work.diff':
    case 'work.decisions':
    case 'git.lease.get':
    case 'git.lease.diff': {
      const lease = p['leaseId'] ? host.getLease(asLeaseId(String(p['leaseId']))) : undefined;
      if (p['leaseId'] && lease?.workspaceId !== workspaceId) return deny();
      if (!safe(path) || !safe(relPath)) return deny();
      if (op === 'git.lease.get' && lease) {
        const { id, lastSeq, status, branchName, targetBranch, landing, strategy, dirty } = lease;
        return ok({
          id,
          seq: lastSeq,
          status,
          branchName,
          targetBranch,
          strategy,
          dirty,
          landingTarget: landing?.targetBranch,
          conflicts: landing?.conflictFiles,
        });
      }
      if (op === 'git.lease.diff' && lease)
        return path
          ? review.getLeaseDiffFile(lease, path, relPath)
          : review.getLeaseDiffSummary(lease, relPath);
      const work = host.getWork(asWorkId(String(p['workId'])));
      if (!work || !workInScope(work.id) || Object.keys(work.workspaces).some((id) => id !== workspaceId))
        return deny();
      if (op === 'work.decisions')
        return ok(review.getDecisionChain(await deps.eventStore.read(makeStreamId('work', work.id), 0)));
      const args = { work, ...(lease ? { lease } : {}), ...(relPath ? { relPath } : {}) };
      return path ? review.getWorkDiffFile({ ...args, path }) : review.getWorkDiffSummary(args);
    }
    case 'observe.pending':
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
    case 'plan.details': {
      if (!plan) return deny();
      const {
        brief,
        settings,
        canvasIsolation,
        workTypeId,
        branchAssist,
        joinAssist,
        waits,
        repairs,
        lastSeq,
        scope: _,
        pinned,
        tags,
      } = plan;
      return ok({
        brief,
        settings,
        canvasIsolation,
        workTypeId,
        branchAssist,
        joinAssist,
        waits,
        repairs,
        seq: lastSeq,
        pinned,
        tags,
        nodes: plan.nodes.map((n) => ({
          id: n.id,
          goal: n.goal,
          proposal: n.pendingProposal,
          repairId: n.repairId,
        })),
      });
    }
    case 'plan.node.completed.preview':
    case 'plan.redraft.preview': {
      if (!plan) return deny();
      const id = asPlanNodeId(String(p['nodeId']));
      return op === 'plan.redraft.preview'
        ? client.previewPlanRedraft(plan.id, id)
        : client.previewCompletedNodeDelete(plan.id, id);
    }
    case 'assistant.flow.list':
      return ok(plan?.pendingFlowDrafts ?? []);
    case 'material.draft.list':
      return ok(plan?.pendingMaterialDrafts ?? []);
    case 'material.get':
    case 'material.extract': {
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
          !safe(req.path) ||
          (req.kind === 'diff' && !safe(req.relPath))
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
                n.status === 'completed' &&
                !n.stale &&
                n.output?.artifacts?.some((b) => b.sha256 === req.sha256),
            ))
        )
          return deny();
      }
      const id =
        'mat_' +
        createHash('sha256')
          .update(JSON.stringify([scope, plan.id, p['operationId']]))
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
    case 'asset.flow.source': {
      const flow = configManager.getSnapshot(workspaceId).flowsById.get(String(p['flowId']));
      return flow
        ? ok({ id: flow.id, content: flow.rawJson, etag: flow.etag, layer: flow.layer })
        : invalid('流程不存在');
    }
    case 'asset.definition.list': {
      const cfg = configManager.getSnapshot(workspaceId);
      return ok([
        ...(cfg.agentLayers?.workspace ?? []).map(({ id, etag, rawMarkdown }) => ({
          category: 'agents',
          id,
          etag,
          content: rawMarkdown,
        })),
        ...(cfg.assetLayers?.workspace ?? [])
          .filter((a) => a.kind !== 'mcp')
          .map((a) => ({
            category: a.kind,
            id: a.id,
            etag: a.etag ?? a.sha256,
            content: a.rawContent ?? a.content,
          })),
        ...(cfg.workTypes ?? [])
          .filter((x) => x.layer === 'workspace')
          .map(({ id, etag, rawJson }) => ({ category: 'work-types', id, etag, content: rawJson })),
        ...(cfg.promptTreeLayers?.workspace ?? []).map(({ id, etag, rawJson }) => ({
          category: 'prompt-trees',
          id,
          etag,
          content: rawJson,
        })),
      ]);
    }
    case 'asset.definition.publish':
    case 'asset.definition.delete': {
      const category = String(p['category']);
      const kind =
        category === 'agents' || category === 'work-types' || category === 'prompt-trees'
          ? category
          : 'assets';
      const opts = {
        kind,
        id: (kind === 'assets' ? category + '/' : '') + String(p['assetId']),
        workspaceId,
        layer: 'workspace',
        ifMatch: String(p['etag']),
        by: subject,
      } as const;
      return op === 'asset.definition.publish'
        ? configManager.putConfig({ ...opts, content: String(p['content']) })
        : configManager.deleteConfig(opts);
    }
  }
  return undefined;
}
