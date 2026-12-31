import { asPlanNodeId, type CommandResult, ok } from '@nan-studio/protocol';
import { deny, type OperationContext } from './context.js';
import { graph } from './results.js';

async function planList({ p, plans }: OperationContext): Promise<CommandResult<unknown>> {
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

async function planGet({ plan }: OperationContext): Promise<CommandResult<unknown>> {
  return ok(graph(plan!));
}

async function planRecoveryList({ plan }: OperationContext): Promise<CommandResult<unknown>> {
  return ok(
    plan!.recoveries?.map((r) => ({
      id: r.id,
      phase: r.phase.status,
      failures: r.failures,
      attemptsUsed: r.attemptsUsed,
    })) ?? [],
  );
}

async function assistantStatus({ plan }: OperationContext): Promise<CommandResult<unknown>> {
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
}

async function planDetails({ plan }: OperationContext): Promise<CommandResult<unknown>> {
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

async function previewPlanChange(
  { plan, p, client }: OperationContext,
  op: 'plan.node.completed.preview' | 'plan.redraft.preview',
): Promise<CommandResult<unknown>> {
  if (!plan) return deny();
  const id = asPlanNodeId(String(p['nodeId']));
  return op === 'plan.redraft.preview'
    ? client.previewPlanRedraft(plan.id, id)
    : client.previewCompletedNodeDelete(plan.id, id);
}

async function assistantFlowList({ plan }: OperationContext): Promise<CommandResult<unknown>> {
  return ok(plan?.pendingFlowDrafts ?? []);
}

export const planningHandlers = {
  'plan.list': planList,
  'plan.get': planGet,
  'plan.recovery.list': planRecoveryList,
  'assistant.status': assistantStatus,
  'plan.wish.get': async ({ plan, p }: OperationContext) => {
    const n = plan?.nodes.find((n) => n.id === p['nodeId']);
    if (plan && n?.wishTree) {
      const { treeId } = n.wishTree;
      const nodes = plan.nodes.filter((x) => x.wishTree?.treeId === treeId);
      return ok({
        id: n.id,
        title: n.title,
        status: n.status,
        ...n.wishTree,
        tree: nodes.map((x) => ({
          id: x.id,
          title: x.title,
          status: x.status,
          role: x.wishTree?.role,
          rev: x.wishTree?.rev,
        })),
      });
    }
    if (!n?.wish) return deny();
    const { context: _, ...state } = n.well ?? { context: '' };
    return ok({ id: n.id, title: n.title, goal: n.goal, wish: n.wish, status: n.status, ...state });
  },
  'plan.details': planDetails,
  'plan.node.completed.preview': (ctx: OperationContext) =>
    previewPlanChange(ctx, 'plan.node.completed.preview'),
  'plan.redraft.preview': (ctx: OperationContext) => previewPlanChange(ctx, 'plan.redraft.preview'),
  'assistant.flow.list': assistantFlowList,
};
