import {
  type AnyEnvelope,
  asAgentId,
  asPlanEdgeId,
  asPlanNodeId,
  type CommandResult,
  editNodeReference,
  err,
  type FlowDocument,
  flowRelays,
  type GraphChange,
  makeError,
  ok,
  type PlanCommand,
  type PlanNodeId,
  type PlanState,
  publicSlots,
  selectReference,
  type WorkspaceId,
} from '@nan-studio/protocol';
import { validateFlowInput } from '../plan/sub-plan.js';

const invalid = (message: string) => err(makeError('INVALID_COMMAND_PAYLOAD', message));

export class GraphBatch {
  private readonly aliases = new Map<string, PlanNodeId>();
  private prior = 0;
  constructor(
    private readonly changes: readonly GraphChange[],
    private readonly workspaceId: WorkspaceId,
    private readonly resolveFlow: (id: string, etag: string) => FlowDocument | undefined,
  ) {}

  prepare(index: number, state: PlanState, events: readonly AnyEnvelope[]): CommandResult<PlanCommand> {
    if (
      state.scope.kind !== 'workspace' ||
      state.scope.workspaceId !== this.workspaceId ||
      state.importedMode === 'feedback'
    )
      return err(makeError('FORBIDDEN', '该规划不允许通过草稿工具修改'));
    const last = this.changes[index - 1];
    if (last && 'tempId' in last && last.tempId) {
      const event = events
        .slice(this.prior)
        .find((e) => e.type === 'plan.branch_added' || e.type === 'plan.join_added');
      if (!event) return invalid('无法解析临时编号');
      this.aliases.set(last.tempId, (event.payload as { node: { id: PlanNodeId } }).node.id);
    }
    this.prior = events.length;
    const change = this.changes[index]!;
    const planId = state.id;
    const resolve = (id: string) => this.aliases.get(id) ?? asPlanNodeId(id);
    const get = (id: string) => state.nodes.find((n) => n.id === resolve(id));
    if ('tempId' in change && change.tempId && (this.aliases.has(change.tempId) || get(change.tempId)))
      return invalid('临时编号重复');
    const base = { type: 'plan.branch_add' as const, planId, draft: true, detached: true };
    switch (change.operation) {
      case 'plan.wish.add':
        return ok({
          ...base,
          kind: 'run',
          title: change.title,
          goal: change.goal,
          wish: change.wish,
          sourceRefs: { explicit: true, nodeIds: [], materialIds: [] },
        });
      case 'plan.run.add':
        return ok({
          ...base,
          kind: 'run',
          title: change.title,
          goal: change.goal ?? change.title,
          agentId: asAgentId(change.agentId),
          sourceRefs: { explicit: true, nodeIds: [], materialIds: [] },
        });
      case 'plan.branch.merge.add':
        return ok({
          ...base,
          kind: 'branch_merge',
          title: change.title,
          parentNodeIds: change.dependsOn.map(resolve),
          detached: false,
          ...(change.targetBranch ? { targetBranch: change.targetBranch } : {}),
        });
      case 'plan.branch.fork.add':
      case 'plan.planner.add':
      case 'plan.lock.acquire.add':
      case 'plan.lock.release.add': {
        const parentNodeId = change.parentNodeId ? resolve(change.parentNodeId) : undefined;
        const props = {
          ...base,
          title: change.title,
          ...(parentNodeId ? { parentNodeId } : {}),
          detached: !parentNodeId,
        };
        if (change.operation === 'plan.planner.add')
          return ok({ ...props, kind: 'planner', goal: change.goal });
        if (change.operation === 'plan.branch.fork.add')
          return ok({
            ...props,
            kind: 'branch_fork',
            ...(change.branchName ? { branchName: change.branchName } : {}),
          });
        return ok({
          ...props,
          kind: change.operation === 'plan.lock.acquire.add' ? 'lock_acquire' : 'lock_release',
          ...(change.lockIds ? { lockIds: change.lockIds } : {}),
        });
      }
      case 'plan.join.update':
      case 'plan.join.remove': {
        const join = get(change.nodeId);
        if (join?.kind !== 'join' || !join.draft || join.repairId || join.relayOwner || join.pendingProposal)
          return invalid('请选择未执行的普通汇合草稿');
        const planNodeId = join.id;
        if (change.operation === 'plan.join.remove') {
          if (
            state.edges.some((e) => e.from === join.id) ||
            state.nodes.some((n) => n.sourceRefs?.nodeIds.includes(join.id))
          )
            return invalid('请先解除下游引用和依赖');
          return ok({ type: 'plan.join_remove', planId, planNodeId });
        }
        if (!change.title && !change.dependsOn) return invalid('缺少修改内容');
        return ok({
          type: 'plan.join_patch',
          planId,
          planNodeId,
          ...(change.title ? { title: change.title } : {}),
          ...(change.dependsOn ? { dependsOn: change.dependsOn.map(resolve) } : {}),
        });
      }
    }
    if (change.operation === 'plan.wait.add')
      return ok({
        type: 'plan.branch_add',
        planId,
        kind: 'wait',
        title: change.title,
        waitReason: change.reason,
        draft: true,
        detached: true,
      });
    if (change.operation === 'plan.template.add') {
      const flow = this.resolveFlow(change.flowId, change.etag);
      if (!flow?.subPlan || flowRelays(flow).length) return invalid('请选择版本匹配且无额外接力的固定子规划');
      const problem = validateFlowInput(flow, change.flowInput);
      if (problem) return invalid(problem);
      return ok({
        type: 'plan.branch_add',
        planId,
        kind: 'work',
        title: change.title,
        goal: change.goal,
        flowId: change.flowId,
        flowInput: change.flowInput ?? {},
        draft: true,
        detached: true,
      });
    }
    if (change.operation === 'plan.node.add')
      return ok({
        type: 'plan.branch_add',
        planId,
        kind: 'work',
        draft: true,
        detached: true,
        title: change.title,
        goal: change.goal ?? change.title,
        sourceRefs: { explicit: true, nodeIds: [], materialIds: [] },
      });
    if (change.operation === 'plan.join.add') {
      const dependsOn = change.dependsOn.map(resolve);
      if (new Set(dependsOn).size !== dependsOn.length || dependsOn.some((id) => !get(id)))
        return invalid('汇合需要不同的前序节点');
      return ok({ type: 'plan.join_add', planId, dependsOn, title: change.title, draft: true });
    }
    const edge =
      change.operation === 'plan.edge.remove' ? state.edges.find((e) => e.id === change.edgeId) : undefined;
    const target = get(
      'nodeId' in change
        ? change.nodeId
        : 'targetNodeId' in change
          ? change.targetNodeId
          : 'toNodeId' in change
            ? change.toNodeId
            : (edge?.to ?? ''),
    );
    if (
      target?.kind !== 'work' ||
      !target.draft ||
      target.workId ||
      target.dispatchKey ||
      target.inputReceipt ||
      target.pendingProposal ||
      target.repairId ||
      target.relayOwner ||
      (target.workspaceId && target.workspaceId !== this.workspaceId)
    )
      return err(makeError('FORBIDDEN', '仅允许编辑当前工作区未执行的普通工作草稿'));
    const planNodeId = target.id;
    const patch = { type: 'plan.branch_patch' as const, planId, planNodeId };
    switch (change.operation) {
      case 'plan.node.update':
        if (change.title === undefined && change.goal === undefined) return invalid('缺少修改内容');
        return ok({
          ...patch,
          ...(change.title !== undefined ? { title: change.title } : {}),
          ...(change.goal !== undefined ? { goal: change.goal } : {}),
        });
      case 'plan.node.remove':
        if (
          state.edges.some((e) => e.from === planNodeId || e.to === planNodeId) ||
          state.nodes.some(
            (n) =>
              n.sourceRefs?.nodeIds.includes(planNodeId) ||
              n.relay?.source === planNodeId ||
              (n.kind === 'wait' && n.blocks.includes(planNodeId)) ||
              (n.kind === 'join' && n.dependsOn.includes(planNodeId)) ||
              (n.pendingProposal?.kind === 'patch' &&
                n.pendingProposal.sourceRefs?.nodeIds.includes(planNodeId)),
          )
        )
          return invalid('请先解除节点关联');
        return ok({ type: 'plan.branch_remove', planId, planNodeId });
      case 'plan.node.bind_flow': {
        const flow = this.resolveFlow(change.flowId, change.etag);
        if (!flow) return err(makeError('STALE_VIEW', '流程版本已变化，请刷新'));
        if (flow.subPlan || flowRelays(flow).length || target.inlineFlow)
          return invalid('该入口仅支持普通流程');
        const problem = validateFlowInput(flow, change.flowInput);
        if (problem) return invalid(problem);
        const slots = new Set(publicSlots(flow).map((s) => s.id));
        if (state.nodes.some((n) => n.sourceRefs?.slots?.[planNodeId]?.some((slot) => !slots.has(slot))))
          return invalid('新流程不包含下游已引用的输出槽位');
        return ok({ ...patch, flowId: change.flowId, flowInput: change.flowInput ?? {} });
      }
      case 'plan.edge.add':
        return ok({
          type: 'plan.edge_add',
          planId,
          kind: 'input',
          fromNodeId: resolve(change.fromNodeId),
          toNodeId: planNodeId,
        });
      case 'plan.edge.remove':
        if (!edge || !['input', 'branch'].includes(edge.kind)) return invalid('请选择普通依赖');
        return ok({ type: 'plan.edge_remove', planId, edgeId: asPlanEdgeId(change.edgeId) });
      case 'plan.reference.add':
      case 'plan.reference.remove': {
        const src = change.source;
        const add = change.operation === 'plan.reference.add';
        const prev = target.sourceRefs;
        if (src.kind === 'material')
          return ok({ ...patch, sourceRefs: selectReference(prev, 'material', src.materialId, add) });
        const id = resolve(src.nodeId);
        const from = get(src.nodeId);
        if (!from || !['work', 'run', 'planner', 'join'].includes(from.kind) || from.id === planNodeId)
          return invalid('请选择有效来源');
        return ok({ ...patch, sourceRefs: editNodeReference(prev, id, add, src.slot, src.round) });
      }
    }
  }
}
