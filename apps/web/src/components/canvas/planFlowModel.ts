import type {
  FlowCatalogEntry,
  FlowEdge,
  FlowNode,
  FlowSourceEdge,
  FlowSourceNode,
  LeaseSummary,
  PlanNode,
  PlanNodeId,
  PlanNodeMergeStatus,
  WorkId,
  WorkState,
} from '@nan-studio/protocol';
import { parseFlowDocumentSafe } from '../flows/flowGraphLayout.js';
import {
  type EdgeRoute,
  type GenericGraphEdgeInput,
  type GenericGraphNodeInput,
  type LayoutPoint,
  layoutGenericGraphSync,
} from './elkOrthogonalLayout.js';

export type SubflowNodeLike = FlowNode | FlowSourceNode;
export type SubflowEdgeLike = FlowEdge | FlowSourceEdge;

export const VIRTUAL_MERGE_NODE_ID = '__merge_stage__';

export const STEP_STATUS_LABELS: Readonly<Record<string, string>> = {
  pending: '待执行',
  queued: '排队中',
  running: '执行中',
  awaiting: '待审批',
  awaiting_approval: '待审批',
  completed: '已完成',
  failed: '失败',
  cancelled: '已取消',
  skipped: '已跳过',
};

export type PlanFlowDisplayModel =
  | {
      readonly kind: 'loading';
      readonly planNodeId: PlanNodeId;
      readonly workId: WorkId;
      readonly title: string;
      readonly isBlueprintPreview: false;
    }
  | {
      readonly kind: 'runtime';
      readonly planNodeId: PlanNodeId;
      readonly workState: WorkState;
      readonly title: string;
      readonly nodes: readonly SubflowNodeLike[];
      readonly edges: readonly SubflowEdgeLike[];
      readonly isBlueprintPreview: false;
    }
  | {
      readonly kind: 'preview';
      readonly planNodeId: PlanNodeId;
      readonly title: string;
      readonly flowName?: string;
      readonly nodes: readonly SubflowNodeLike[];
      readonly edges: readonly SubflowEdgeLike[];
      readonly isBlueprintPreview: true;
    }
  | {
      readonly kind: 'empty';
      readonly planNodeId: PlanNodeId;
      readonly title: string;
      readonly message: string;
      readonly isBlueprintPreview: boolean;
    }
  | {
      readonly kind: 'error';
      readonly planNodeId: PlanNodeId;
      readonly title: string;
      readonly message: string;
      readonly isBlueprintPreview: false;
    };

export function resolveEffectiveMergeStatus(
  node: PlanNode,
  branchSummary?: LeaseSummary,
): PlanNodeMergeStatus {
  if (node.mergeStatus === 'merged') return 'merged';
  if (branchSummary?.status === 'landing') return 'merging';
  if (branchSummary?.status === 'conflict') {
    if (branchSummary.conflictResolveStatus === 'running') return 'resolving';
    if (branchSummary.conflictResolveStatus === 'resolved') return 'resolved';
    return 'conflict';
  }
  return node.mergeStatus ?? 'idle';
}

export function shouldShowVirtualMergeNode(node: PlanNode, branchSummary?: LeaseSummary): boolean {
  if (node.kind !== 'work' || node.draft) return false;
  if (branchSummary) return true;
  return Boolean(node.mergeStatus && node.mergeStatus !== 'idle');
}

export function getSubflowNodeSize(kind: SubflowNodeLike['kind']): {
  readonly width: number;
  readonly height: number;
} {
  return { width: kind === 'start' || kind === 'end' ? 100 : kind === 'gate' ? 156 : 140, height: 44 };
}

export function resolvePlanFlowDisplayModel(opts: {
  readonly node: PlanNode;
  readonly workStatesById: Readonly<Record<string, WorkState | undefined>>;
  readonly workLoadErrorsById?: Readonly<Record<string, string | undefined>>;
  readonly flows: readonly FlowCatalogEntry[];
}): PlanFlowDisplayModel {
  const { node, workStatesById, workLoadErrorsById, flows } = opts;
  if (node.kind !== 'work') {
    return {
      kind: 'empty',
      planNodeId: node.id,
      title: node.title,
      message: '暂无可展示的流程步骤',
      isBlueprintPreview: false,
    };
  }

  if (node.workId) {
    const ws = workStatesById[node.workId];
    if (ws) {
      if (ws.plan.nodes.length === 0) {
        return {
          kind: 'empty',
          planNodeId: node.id,
          title: node.title,
          message: '暂无可展示的流程步骤',
          isBlueprintPreview: false,
        };
      }
      return {
        kind: 'runtime',
        planNodeId: node.id,
        workState: ws,
        title: node.title,
        nodes: ws.plan.nodes,
        edges: ws.plan.edges,
        isBlueprintPreview: false,
      };
    }
    const loadError = workLoadErrorsById?.[node.workId];
    if (loadError) {
      return {
        kind: 'error',
        planNodeId: node.id,
        title: node.title,
        message: loadError,
        isBlueprintPreview: false,
      };
    }
    return {
      kind: 'loading',
      planNodeId: node.id,
      workId: node.workId,
      title: node.title,
      isBlueprintPreview: false,
    };
  }

  if (node.inlineFlow) {
    if (node.inlineFlow.nodes.length === 0) {
      return {
        kind: 'empty',
        planNodeId: node.id,
        title: node.title,
        message: '暂无可展示的流程步骤',
        isBlueprintPreview: true,
      };
    }
    return {
      kind: 'preview',
      planNodeId: node.id,
      title: node.title,
      flowName: node.inlineFlow.name,
      nodes: node.inlineFlow.nodes,
      edges: node.inlineFlow.edges,
      isBlueprintPreview: true,
    };
  }

  if (node.flowId) {
    const flowEntry = flows.find((f) => f.id === node.flowId);
    if (!flowEntry) {
      return {
        kind: 'error',
        planNodeId: node.id,
        title: node.title,
        message: `未找到流程定义「${node.flowId}」`,
        isBlueprintPreview: false,
      };
    }
    if (flowEntry.status !== 'valid') {
      return {
        kind: 'error',
        planNodeId: node.id,
        title: node.title,
        message: `流程定义「${flowEntry.id}」无效或不可用`,
        isBlueprintPreview: false,
      };
    }
    const doc = parseFlowDocumentSafe(flowEntry.rawJson);
    if (!doc) {
      return {
        kind: 'error',
        planNodeId: node.id,
        title: node.title,
        message: `流程定义「${flowEntry.id}」解析失败`,
        isBlueprintPreview: false,
      };
    }
    if (doc.nodes.length === 0) {
      return {
        kind: 'empty',
        planNodeId: node.id,
        title: node.title,
        message: '暂无可展示的流程步骤',
        isBlueprintPreview: true,
      };
    }
    return {
      kind: 'preview',
      planNodeId: node.id,
      title: node.title,
      flowName: doc.name,
      nodes: doc.nodes,
      edges: doc.edges,
      isBlueprintPreview: true,
    };
  }

  return {
    kind: 'empty',
    planNodeId: node.id,
    title: node.title,
    message: '暂无可展示的流程步骤',
    isBlueprintPreview: false,
  };
}

export function buildSubflowInputs(
  nodes: readonly SubflowNodeLike[],
  edges: readonly SubflowEdgeLike[],
  includeMergeNode = false,
): {
  readonly gNodes: GenericGraphNodeInput[];
  readonly gEdges: GenericGraphEdgeInput[];
} {
  const gNodes: GenericGraphNodeInput[] = nodes.map((n) => {
    const sz = getSubflowNodeSize(n.kind);
    return {
      id: n.id,
      defaultWidth: sz.width,
      defaultHeight: sz.height,
      sourceHandleIds:
        n.kind === 'end'
          ? includeMergeNode
            ? ['out']
            : []
          : n.kind === 'gate'
            ? ['out', 'reject']
            : ['out'],
      targetHandleIds: n.kind === 'start' ? [] : ['in'],
    };
  });
  const gEdges: GenericGraphEdgeInput[] = edges.map((e, idx) => {
    const id = 'id' in e && e.id ? e.id : `se_${e.from}_${e.to}_${idx}`;
    const isBack = Boolean(e.back);
    const label = e.back
      ? e.back.kind === 'reject'
        ? '打回'
        : '循环'
      : e.exit === 'approve'
        ? '通过'
        : e.exit;
    return {
      id,
      source: e.from,
      sourceHandle: isBack ? 'reject' : 'out',
      target: e.to,
      targetHandle: 'in',
      ...(label ? { label } : {}),
      loopback: isBack,
    };
  });
  if (includeMergeNode && nodes.length > 0) {
    gNodes.push({
      id: VIRTUAL_MERGE_NODE_ID,
      defaultWidth: 236,
      defaultHeight: 112,
      sourceHandleIds: [],
      targetHandleIds: ['in'],
    });
    const endNodes = nodes.filter((n) => n.kind === 'end');
    const anchors =
      endNodes.length > 0 ? endNodes : nodes.filter((n) => !edges.some((e) => !e.back && e.from === n.id));
    for (const anchor of anchors) {
      gEdges.push({
        id: `se__to_merge_${anchor.id}`,
        source: anchor.id,
        sourceHandle: 'out',
        target: VIRTUAL_MERGE_NODE_ID,
        targetHandle: 'in',
        label: '合入',
      });
    }
  }
  return { gNodes, gEdges };
}

export function computeSubflowLayoutSync(
  nodes: readonly SubflowNodeLike[],
  edges: readonly SubflowEdgeLike[],
  includeMergeNode = false,
): {
  readonly positions: Readonly<Record<string, LayoutPoint>>;
  readonly routes: Readonly<Record<string, EdgeRoute | undefined>>;
} {
  if (nodes.length === 0) {
    return { positions: {}, routes: {} };
  }
  const { gNodes, gEdges } = buildSubflowInputs(nodes, edges, includeMergeNode);
  const res = layoutGenericGraphSync(gNodes, gEdges, undefined, 0);
  return { positions: res.positions, routes: res.routes };
}
