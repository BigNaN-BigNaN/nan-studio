import type { FlowSourceEdge, FlowSourceNode } from '../flow/source.js';
import {
  asAgentId,
  asPlanEdgeId,
  asPlanNodeId,
  type PlanNodeId,
  type TurnId,
  type WorkId,
} from '../kernel/brand.js';
import type { NodeState } from '../work/state.js';
import { canvasEdgePattern } from './canvas-query.js';
import type { PlanEdge, PlanNodeStatus } from './state.js';

const kinds = {
  start: ['开始', 'root'],
  end: ['结束', 'land'],
  task: ['任务', 'run'],
  gate: ['人工确认', 'wait'],
  fork: ['并行', 'branch_fork'],
  join: ['汇合', 'join'],
  branch: ['规则判断', 'planner'],
} as const;
const statusMap = {
  pending: 'pending',
  queued: 'waiting',
  running: 'running',
  awaiting: 'awaiting_approval',
  coworking: 'waiting',
  completed: 'completed',
  failed: 'failed',
  stopped: 'cancelled',
  cancelled: 'cancelled',
} as const satisfies Record<NodeState['status'], PlanNodeStatus>;
export const workflowNodeId = (owner: string, step: string) =>
  asPlanNodeId(owner ? owner + '::sub::' + step : step);
export function workflowAddress(id: string) {
  const split = id.indexOf('::sub::');
  return split < 0 ? undefined : { owner: asPlanNodeId(id.slice(0, split)), step: id.slice(split + 7) };
}
interface StepState {
  status?: NodeState['status'];
  alias?: string;
  attempt?: number;
  runtime?: import('../work/state.js').NodeRuntimeDetails;
  liveTurn?: TurnId;
  exit?: string;
  previousExit?: string;
  basis?: string;
  loops?: number;
}
interface Execution {
  id: PlanNodeId;
  draft: boolean;
  status: PlanNodeStatus;
  workId?: WorkId;
  state: (id: string) => StepState;
}
// The same node/edge identities survive confirmation, retries and resume. The
// work owns scheduling and sessions, never geometry or visual group membership.
export function planWorkflowGraph(
  flow: {
    id: string;
    nodes: readonly Pick<
      FlowSourceNode,
      | 'id'
      | 'kind'
      | 'name'
      | 'executor'
      | 'mode'
      | 'decision'
      | 'inputs'
      | 'contextFrom'
      | 'contextFromOptional'
      | 'deliveryInputs'
    >[];
    edges: readonly Pick<FlowSourceEdge, 'id' | 'from' | 'to' | 'exit' | 'back'>[];
  },
  execution?: Execution,
) {
  const owner = execution?.id ?? '';
  const draft = execution?.draft ?? true;
  const key = (id: string) => workflowNodeId(owner, id);
  const nodes = flow.nodes.map((n) => {
    const live = execution?.state(n.id);
    const [label, icon] = kinds[n.kind];
    const status: PlanNodeStatus = draft ? 'draft' : live?.status ? statusMap[live.status] : 'pending';
    const overrides = !execution?.workId && n.executor?.kind === 'agent' ? n.executor.overrides : undefined;
    const modelOverride =
      overrides?.modelConfig ?? (overrides?.model ? { model: overrides.model } : undefined);
    const loops = flow.edges.filter((e) => e.from === n.id && e.back?.kind === 'loop');
    const limits = loops.map((e) => e.back?.maxLoops ?? 0);
    return {
      id: key(n.id),
      kind: 'run' as const,
      title: n.name || n.id,
      status,
      draft,
      ...(n.executor?.kind === 'agent'
        ? {
            agentId: asAgentId(n.executor.agentRef),
            ...(!execution
              ? { goal: n.executor.prompt.template.replaceAll('{{input.goal}}', '本次目标') }
              : {}),
          }
        : {}),
      sourceRefs: {
        explicit: true,
        materialIds: [],
        slots: Object.fromEntries(
          [...new Set(n.deliveryInputs?.map((r) => r.from))].map((id) => [
            key(id),
            [...new Set(n.deliveryInputs?.filter((r) => r.from === id).map((r) => r.slot))],
          ]),
        ),
        nodeIds: [
          ...new Set([
            ...(n.contextFrom ?? []),
            ...(n.contextFromOptional ?? []),
            ...(n.deliveryInputs ?? []).map((r) => r.from),
            ...Object.values(n.inputs ?? {}).flatMap(
              (value) => /^nodes\.(.+)\.output\??$/.exec(value.trim())?.[1] ?? [],
            ),
          ]),
        ].map(key),
      },
      step: {
        ...(modelOverride ? { modelOverride } : {}),
        id: n.id,
        kind: n.kind,
        label:
          n.mode === 'cowork'
            ? '协作定稿'
            : n.decision?.kind === 'agent'
              ? '智能体判断'
              : n.decision?.kind === 'human'
                ? '人工判断'
                : label,
        ...(limits.length ? { maxLoops: limits.reduce((a, b) => a + b, 0) } : {}),
        icon,
        ...(execution
          ? { owner: execution.id, workId: execution.workId, finished: execution.status === 'completed' }
          : {}),
        ...live,
      },
    };
  });
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const edges = flow.edges.map((e, i) => {
    const edge: PlanEdge = {
      id: asPlanEdgeId((owner ? owner + '::wire::' : '') + (e.id ?? 'e_' + i + '_' + e.from + '_' + e.to)),
      from: key(e.from),
      to: key(e.to),
      kind: e.back ? 'repair' : 'branch',
      draft,
    };
    const step = byId.get(edge.from)?.step;
    const port = step?.kind === 'branch' && (e.exit === 'true' || e.exit === 'false') ? e.exit : undefined;
    const exit = step?.exit ?? (e.back ? step?.previousExit : undefined);
    const chosen = !!(exit && e.exit && exit === e.exit);
    const inactive =
      step?.status === 'pending' ||
      !!(step?.kind === 'branch' && !chosen) ||
      (step?.kind === 'gate' && (e.back ? !step.loops : !step.exit));
    const pattern = inactive ? 'dashed' : canvasEdgePattern(edge.kind, byId.get(edge.to));
    return {
      ...edge,
      pattern,
      wire: {
        back: !!e.back,
        port: port ?? (step?.kind === 'branch' ? 'limit' : undefined),
        ...(chosen ? { chosen: true } : {}),
        label: e.back
          ? port
            ? (port === 'true' ? '是' : '否') + ' · 打回修改'
            : '打回'
          : e.exit === 'limit'
            ? '达到上限'
            : e.exit === 'approve'
              ? '通过'
              : port
                ? undefined
                : e.exit,
      },
    };
  });
  return { id: flow.id, nodes, edges };
}
export type PlanWorkflowGraph = ReturnType<typeof planWorkflowGraph>;
export type CanvasStep = PlanWorkflowGraph['nodes'][number]['step'];
