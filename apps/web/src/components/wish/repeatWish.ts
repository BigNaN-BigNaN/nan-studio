import type { AnyCommand, PlanNode, PlanState } from '@nan-studio/protocol';
export function repeatWish(node: PlanNode, planId: PlanState['id']): AnyCommand {
  return {
    type: 'plan.branch_add',
    kind: 'run',
    planId,
    title: node.title,
    goal: node.goal ?? node.title,
    wish: node.frozenWish?.source ?? node.wish!,
    draft: true,
    detached: true,
    ...(node.workspaceId ? { workspaceId: node.workspaceId } : {}),
    ...(node.initialImages ? { images: node.initialImages } : {}),
    ...(node.sourceRefs ? { sourceRefs: node.sourceRefs } : {}),
    ...(node.status === 'completed' ? { repeatOf: node.id } : {}),
  };
}
