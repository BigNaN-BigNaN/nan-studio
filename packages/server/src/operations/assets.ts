import { type CommandResult, type FlowDocument, ok, templateSlots } from '@nan-studio/protocol';
import { invalid, type OperationContext } from './context.js';

async function assetFlowList({ config, resolveFlow }: OperationContext): Promise<CommandResult<unknown>> {
  return ok(
    config.flows.flatMap(({ id, name, etag, layer }) => {
      const flow = resolveFlow(id);
      return flow ? [{ id, name, etag, layer, subPlan: !!flow.subPlan }] : [];
    }),
  );
}

async function assetFlowGet({
  config,
  resolveFlow,
  flowId,
}: OperationContext): Promise<CommandResult<unknown>> {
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

async function assetAgentList({ config }: OperationContext): Promise<CommandResult<unknown>> {
  return ok(config.agents.map(({ id, status, layer }) => ({ id, status, layer })));
}

async function changeFlow(
  { workspaceId, subject, p, configManager, flowId }: OperationContext,
  op: 'asset.flow.publish' | 'asset.flow.delete',
): Promise<CommandResult<unknown>> {
  const opts = {
    kind: 'flows' as const,
    id: flowId,
    workspaceId,
    layer: 'workspace' as const,
    ifMatch: p['etag'] as string,
    by: subject,
  };
  if (op === 'asset.flow.delete') return configManager.deleteConfig(opts);
  if ((p['document'] as FlowDocument).id !== flowId) return invalid('流程标识不一致');
  return configManager.putConfig({ ...opts, content: JSON.stringify(p['document'], null, 2) });
}

async function assetFlowSource({ config, flowId }: OperationContext): Promise<CommandResult<unknown>> {
  const flow = config.flowsById.get(flowId);
  return flow
    ? ok({ id: flow.id, content: flow.rawJson, etag: flow.etag, layer: flow.layer })
    : invalid('流程不存在');
}

async function assetDefinitionList({
  workspaceId,
  configManager,
}: OperationContext): Promise<CommandResult<unknown>> {
  const cfg = configManager.getSnapshot(workspaceId);
  return ok([
    ...(cfg.wishes ?? [])
      .filter((t) => t.layer === 'workspace')
      .map((t) => ({ category: 'wishes', id: t.id, etag: t.etag, content: JSON.stringify(t.definition) })),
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

async function changeDefinition(
  { workspaceId, subject, p, configManager }: OperationContext,
  op: 'asset.definition.publish' | 'asset.definition.delete',
): Promise<CommandResult<unknown>> {
  const category = String(p['category']);
  const kind =
    category === 'wishes' || category === 'agents' || category === 'work-types' || category === 'prompt-trees'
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

export const assetsHandlers = {
  'asset.wish.list': async ({ config }: OperationContext) => ok(config.wishes ?? []),
  'asset.flow.list': assetFlowList,
  'asset.flow.get': assetFlowGet,
  'asset.agent.list': assetAgentList,
  'asset.flow.publish': (ctx: OperationContext) => changeFlow(ctx, 'asset.flow.publish'),
  'asset.flow.delete': (ctx: OperationContext) => changeFlow(ctx, 'asset.flow.delete'),
  'asset.flow.source': assetFlowSource,
  'asset.definition.list': assetDefinitionList,
  'asset.definition.publish': (ctx: OperationContext) => changeDefinition(ctx, 'asset.definition.publish'),
  'asset.definition.delete': (ctx: OperationContext) => changeDefinition(ctx, 'asset.definition.delete'),
};
