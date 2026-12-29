import {
  err,
  type FlowDocument,
  makeError,
  type PlanId,
  type PlanState,
  type ToolPack,
  type WorkspaceConfig,
  type WorkspaceId,
} from '@nan-studio/protocol';
import type { MaterialExtractionService } from '@nan-studio/runtime';
import type { StudioHttpDeps } from '../http.js';
import type { Receipts } from './receipts.js';
export type Grant = {
  workspaceId: WorkspaceId;
  packs: readonly ToolPack[];
  subject: string;
  expires: number;
};
export const forbidden = () => err(makeError('FORBIDDEN', '当前授权不包含该操作或目标'));
export const invalid = (message: string) => err(makeError('INVALID_COMMAND_PAYLOAD', message));
export const stale = () => err(makeError('STALE_VIEW', '目标已变化，请重新读取后再操作'));

export const deny = () => err(makeError('FORBIDDEN', '操作目标超出当前项目'));

export const safeProjectPath = (s?: string) =>
  !s || (!s.includes('\0') && !/(^|[\\/])\.\.([\\/]|$)|^[\\/]|:/.test(s));

interface OperationInput {
  deps: StudioHttpDeps;
  receipts: Receipts;
  extractor: MaterialExtractionService;
  grant: Grant;
  scope: string;
  ws: WorkspaceConfig;
  config: ReturnType<StudioHttpDeps['configManager']['getSnapshot']>;
  planId: PlanId;
  plan: PlanState | undefined;
  p: Record<string, unknown>;
}
export function operationContext({
  deps,
  receipts,
  extractor,
  grant,
  scope,
  ws,
  config,
  planId,
  plan,
  p,
}: OperationInput) {
  const { workspaceId, subject, packs } = grant;
  const {
    configManager,
    engine: { host, client },
    planCanvasSidecars: store,
    review,
    workspaceOps,
  } = deps;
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

  const operationId = p['operationId'] as string;
  const expectedSeq = p['expectedSeq'] as number;
  const workInScope = (id: string) => works().some((w) => w.id === id);
  return {
    deps,
    receipts,
    extractor,
    workspaceId,
    subject,
    packs,
    scope,
    ws,
    config,
    planId,
    plan,
    p,
    configManager,
    host,
    client,
    store,
    review,
    workspaceOps,
    resolveFlow,
    plans,
    works,
    runs,
    flowId,
    operationId,
    expectedSeq,
    workInScope,
  };
}
export type OperationContext = ReturnType<typeof operationContext>;
