import type { PlanCommand, PlanEdge, PlanEvent, PlanNode, PlanNodeId, PlanState } from '@nan-studio/protocol';
import type { DecideContext } from '../kernel/decider.js';

type Branch = Extract<PlanCommand, { type: 'plan.branch_add' }>;
type Patch = Extract<PlanCommand, { type: 'plan.branch_patch' }>;
type Join = Extract<PlanCommand, { type: 'plan.join_add' }>;

export function editableFields(input: Pick<Patch, 'goal' | 'title' | 'agentId' | 'includeGate'>) {
  return {
    ...(input.title !== undefined ? { title: input.title } : {}),
    ...(input.goal !== undefined ? { goal: input.goal } : {}),
    ...(input.agentId !== undefined ? { agentId: input.agentId } : {}),
    ...(input.includeGate !== undefined ? { includeGate: input.includeGate } : {}),
  };
}

export function taskNode(
  state: PlanState,
  id: PlanNodeId,
  kind: 'work' | 'run',
  draft: boolean,
  input: Omit<Branch, 'planId' | 'kind' | 'type'>,
): Extract<PlanNode, { kind: 'work' | 'run' }> {
  const workspaceId = input.workspaceId ?? state.defaultWorkspaceId;
  const nodeId = input.nodeId ?? state.defaultNodeId;
  const base = {
    id,
    title: input.title,
    draft,
    status: draft ? ('draft' as const) : ('pending' as const),
    ...(input.goal !== undefined ? { goal: input.goal } : {}),
    ...(nodeId ? { nodeId } : {}),
    ...(workspaceId ? { workspaceId } : {}),
    ...(input.agentId ? { agentId: input.agentId } : {}),
  };
  if (kind === 'run') return { ...base, kind, ...(input.wish ? { wish: input.wish } : {}) };
  return {
    ...base,
    kind,
    folded: true,
    ...(input.inlineFlow ? { inlineFlow: input.inlineFlow } : {}),
    ...(input.templateSnapshot ? { templateSnapshot: input.templateSnapshot } : {}),
    ...(input.flowInput ? { flowInput: input.flowInput } : {}),
    ...(input.flowId?.trim() ? { flowId: input.flowId.trim() } : {}),
    ...(input.executionMode ? { executionMode: input.executionMode } : {}),
    includeGate: input.includeGate ?? state.settings.gatePolicy === 'required',
  };
}

export function incomingEdges(
  ctx: DecideContext,
  to: PlanNodeId,
  parents: readonly PlanNodeId[],
  kind: PlanEdge['kind'],
  draft: boolean,
): PlanEdge[] {
  return parents.map((from) => ({ id: ctx.newId('plan_edge'), from, to, kind, draft }));
}

export function joinPayload(
  ctx: DecideContext,
  state: PlanState,
  id: PlanNodeId,
  draft: boolean,
  input: Pick<Join, 'title' | 'goal' | 'integrateNodeId' | 'integrateWorkspaceId' | 'dependsOn'>,
  by: 'human' | 'assistant',
  origin?: Pick<PlanNode, 'plannerDraftOrigin' | 'relayOwner'>,
): Extract<PlanEvent, { type: 'plan.join_added' }>['payload'] {
  const integrateNodeId = input.integrateNodeId ?? state.defaultNodeId;
  const integrateWorkspaceId = input.integrateWorkspaceId ?? state.defaultWorkspaceId;
  return {
    by,
    node: {
      id,
      kind: 'join',
      title: input.title,
      draft,
      status: draft ? 'draft' : 'pending',
      dependsOn: input.dependsOn,
      ...(input.goal !== undefined ? { goal: input.goal } : {}),
      ...(integrateNodeId ? { integrateNodeId } : {}),
      ...(integrateWorkspaceId ? { integrateWorkspaceId } : {}),
      ...origin,
    },
    edges: incomingEdges(ctx, id, input.dependsOn, 'join', draft),
  };
}
