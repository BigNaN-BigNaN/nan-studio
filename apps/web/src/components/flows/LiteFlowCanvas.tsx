import type {
  AgentCatalogEntry,
  FlowEdge,
  FlowNode,
  FlowSourceEdge,
  FlowSourceNode,
  WorkState,
} from '@nan-studio/protocol';
import {
  Background,
  BaseEdge,
  type Connection,
  Controls,
  type Edge,
  EdgeLabelRenderer,
  type EdgeProps,
  getSmoothStepPath,
  Handle,
  MarkerType,
  type Node,
  type NodeProps,
  type OnEdgesChange,
  type OnNodesChange,
  Position,
  ReactFlow,
  type ReactFlowInstance,
  useNodesState,
} from '@xyflow/react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ContextMenuItem } from '../../interaction/contextMenuModel.js';
import { useRegisterContextMenuProvider } from '../../interaction/InteractionContext.js';
import {
  createElkInstance,
  type EdgeRoute,
  type ElkLike,
  estimateLabelSize,
  type GenericGraphEdgeInput,
  type GenericGraphNodeInput,
  layoutGenericGraphSync,
  layoutGenericGraphWithElk,
  type NodeGeometry,
  roundedOrthogonalPath,
  routeMatches,
} from '../canvas/elkOrthogonalLayout.js';
import type { ClientFlowDiagnostic, FlowPoint } from './flowGraphLayout.js';

export type FlowCanvasNodeLike = FlowSourceNode | FlowNode;
export type FlowCanvasEdgeLike = FlowSourceEdge | FlowEdge;

export interface LiteFlowCanvasProps {
  readonly nodes: readonly FlowCanvasNodeLike[];
  readonly edges: readonly FlowCanvasEdgeLike[];
  readonly agents?: readonly AgentCatalogEntry[];
  readonly positions?: Readonly<Record<string, FlowPoint>>;
  readonly editable?: boolean;
  readonly workState?: WorkState | null;
  readonly selectedNodeId?: string | null;
  readonly selectedEdgeId?: string | null;
  readonly diagnostics?: readonly ClientFlowDiagnostic[];
  readonly onSelectNode?: (nodeId: string | null) => void;
  readonly onDoubleClickNode?: (nodeId: string) => void;
  readonly onSelectEdge?: (edgeId: string | null) => void;
  readonly onPositionsChange?: (next: Readonly<Record<string, FlowPoint>>) => void;
  readonly onConnect?: (fromId: string, toId: string, kind: 'forward' | 'reject') => void;
  readonly onDeleteNode?: (nodeId: string) => void;
  readonly onDeleteEdge?: (edgeId: string) => void;
  readonly onQuickAdd?: (kind: 'task' | 'parallel' | 'fork' | 'join' | 'gate') => void;
  readonly onAutoLayout?: () => void;
}

const NODE_STATUS_LABELS: Readonly<Record<string, string>> = {
  pending: '待执行',
  queued: '排队中',
  running: '执行中',
  awaiting: '待拍板',
  completed: '已完成',
  failed: '失败',
  cancelled: '已取消',
};

const GATE_FORM_LABELS: Readonly<Record<string, string>> = {
  both: '报告 + Diff',
  diff: '仅 Diff',
  report: '仅报告',
  plain: '纯文本确认',
};

const EMPTY_AGENTS: readonly AgentCatalogEntry[] = [];
const EMPTY_DIAGNOSTICS: readonly ClientFlowDiagnostic[] = [];

function mergeNodesPreservingMeasured<T extends Record<string, unknown>>(
  prev: readonly Node<T>[],
  next: readonly Node<T>[],
): Array<Node<T>> {
  const prevById = new Map(prev.map((n) => [n.id, n]));
  return next.map((n) => {
    const old = prevById.get(n.id);
    if (!old) return n;
    return {
      ...n,
      ...(old.measured !== undefined ? { measured: old.measured } : {}),
      ...(old.width !== undefined ? { width: old.width } : {}),
      ...(old.height !== undefined ? { height: old.height } : {}),
    };
  });
}

let elkInstance: ElkLike | null = null;
function getElk(): ElkLike {
  if (!elkInstance) elkInstance = createElkInstance();
  return elkInstance;
}

interface LfRfNodeData extends Record<string, unknown> {
  readonly node: FlowCanvasNodeLike;
  readonly editable: boolean;
  readonly status?: string;
  readonly attempt?: number;
  readonly agentLabel: string;
  readonly continueFrom?: string;
  readonly ctxCount: number;
  readonly hasError: boolean;
  readonly hasWarning: boolean;
}

interface LfRfEdgeData extends Record<string, unknown> {
  readonly route?: EdgeRoute | undefined;
  readonly isBack: boolean;
}

function getBoxDefaults(kind: string): { readonly width: number; readonly height: number } {
  if (kind === 'start' || kind === 'end') return { width: 156, height: 78 };
  if (kind === 'fork' || kind === 'join') return { width: 180, height: 86 };
  if (kind === 'gate') return { width: 214, height: 98 };
  return { width: 232, height: 104 };
}

function LiteFlowRfNode({ data, selected }: NodeProps<Node<LfRfNodeData>>) {
  const { node, editable, status, attempt, agentLabel, continueFrom, ctxCount, hasError, hasWarning } = data;
  const isGate = node.kind === 'gate';

  return (
    <div
      data-lf-node-id={node.id}
      data-testid={`lf-node-${node.id}`}
      data-kind={node.kind}
      data-status={status ?? 'idle'}
      data-cm-type="flow-node"
      data-cm-node-id={node.id}
      data-cm-editable={editable ? 'true' : 'false'}
      className={`lf-node-card lf-rf-card ${selected ? 'selected' : ''} ${hasError ? 'has-error' : hasWarning ? 'has-warn' : ''}`}
    >
      {node.kind !== 'start' && (
        <Handle
          type="target"
          position={Position.Left}
          id="in"
          isConnectable={editable}
          className="lf-rf-handle"
        />
      )}

      <div className="lf-node-head">
        <span className={`lf-kind-dot kind-${node.kind}`} />
        <strong className="lf-node-title" title={node.name}>
          {node.name}
        </strong>
        {status ? (
          <span className={`lf-status-pill st-${status}`}>{NODE_STATUS_LABELS[status] ?? status}</span>
        ) : (
          <span className="lf-kind-badge">
            {node.kind === 'start'
              ? '入口'
              : node.kind === 'end'
                ? '终点'
                : node.kind === 'task'
                  ? node.executor?.kind === 'sys_op'
                    ? '系统指令'
                    : '任务'
                  : node.kind === 'gate'
                    ? 'Gate'
                    : node.kind === 'fork'
                      ? '扇出'
                      : node.kind === 'join'
                        ? '汇合'
                        : node.kind}
          </span>
        )}
      </div>

      <div className="lf-node-sub">{agentLabel}</div>

      <div className="lf-node-tags">
        <span className="lf-tag mono">{node.id}</span>
        {node.delivery && <span className="lf-tag accent">⚑ 交付</span>}
        {continueFrom && <span className="lf-tag info">↩ 续接:{continueFrom}</span>}
        {ctxCount > 0 && <span className="lf-tag">上下文:{ctxCount}</span>}
        {attempt !== undefined && attempt > 0 && <span className="lf-tag">第 {attempt} 轮</span>}
        {hasError && <span className="lf-tag err">有错误</span>}
      </div>

      {node.kind !== 'end' && !isGate && (
        <Handle
          type="source"
          position={Position.Right}
          id="out"
          data-testid={`lf-handle-out-${node.id}`}
          isConnectable={editable}
          className="lf-rf-handle"
        />
      )}
      {isGate && (
        <>
          <Handle
            type="source"
            position={Position.Right}
            id="out"
            data-testid={`lf-handle-out-${node.id}`}
            style={{ top: '34%' }}
            isConnectable={editable}
            className="lf-rf-handle lf-handle-approve"
          />
          <Handle
            type="source"
            position={Position.Right}
            id="reject"
            data-testid={`lf-handle-reject-${node.id}`}
            style={{ top: '72%' }}
            isConnectable={editable}
            className="lf-rf-handle lf-handle-reject"
          />
        </>
      )}
    </div>
  );
}

function LiteFlowOrthogonalEdge({
  id,
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  markerEnd,
  style,
  label,
  data,
  selected,
}: EdgeProps<Edge<LfRfEdgeData>>) {
  const route = data?.route;
  const isBack = Boolean(data?.isBack);

  if (routeMatches(route, sourceX, sourceY, targetX, targetY)) {
    const lb = route!.label;
    return (
      <>
        <BaseEdge
          id={id}
          path={roundedOrthogonalPath(route!.points, 8)}
          {...(markerEnd !== undefined ? { markerEnd } : {})}
          {...(style !== undefined ? { style } : {})}
        />
        {label ? (
          <EdgeLabelRenderer>
            <div
              data-cm-type="flow-edge"
              data-cm-edge-id={id}
              className={`lf-edge-label lf-rf-edge-label ${isBack ? 'reject' : ''} ${selected ? 'selected' : ''}`}
              style={
                lb
                  ? {
                      transform: `translate(${lb.x}px, ${lb.y}px)`,
                      width: lb.width,
                      height: lb.height,
                    }
                  : {
                      transform: `translate(-50%, -100%) translate(${route!.points[0]!.x}px, ${route!.points[0]!.y}px)`,
                    }
              }
            >
              {label}
            </div>
          </EdgeLabelRenderer>
        ) : null}
      </>
    );
  }

  const [path, midX, midY] = getSmoothStepPath({
    sourceX,
    sourceY,
    sourcePosition,
    targetX,
    targetY,
    targetPosition,
    borderRadius: 8,
  });

  return (
    <>
      <BaseEdge
        id={id}
        path={path}
        {...(markerEnd !== undefined ? { markerEnd } : {})}
        {...(style !== undefined ? { style } : {})}
      />
      {label ? (
        <EdgeLabelRenderer>
          <div
            data-cm-type="flow-edge"
            data-cm-edge-id={id}
            className={`lf-edge-label lf-rf-edge-label ${isBack ? 'reject' : ''} ${selected ? 'selected' : ''}`}
            style={{ transform: `translate(-50%, -50%) translate(${midX}px, ${midY}px)` }}
          >
            {label}
          </div>
        </EdgeLabelRenderer>
      ) : null}
    </>
  );
}

const NODE_TYPES = { lfNode: LiteFlowRfNode };
const EDGE_TYPES = { orthogonal: LiteFlowOrthogonalEdge };

function collectMeasured(
  instance: ReactFlowInstance<Node<LfRfNodeData>, Edge<LfRfEdgeData>> | null,
  nodeInputs: readonly GenericGraphNodeInput[],
): Map<string, NodeGeometry> {
  const map = new Map<string, NodeGeometry>();
  if (!instance) return map;
  for (const n of nodeInputs) {
    const internal = instance.getInternalNode(n.id);
    const m = internal?.measured;
    if (!internal || !m?.width || !m?.height) continue;
    const hb = internal.internals?.handleBounds;
    const toBox = (
      list?: readonly { id?: string | null; x: number; y: number; width: number; height: number }[] | null,
    ) => (list ?? []).map((h) => ({ id: h.id ?? '', x: h.x, y: h.y, width: h.width, height: h.height }));
    map.set(n.id, {
      width: m.width,
      height: m.height,
      source: toBox(hb?.source),
      target: toBox(hb?.target),
    });
  }
  return map;
}

// The viewport API measures numeric padding in CSS pixels.
const fitOptions = { padding: 12, maxZoom: 1.05 };

export function LiteFlowCanvas({
  nodes,
  edges,
  agents = EMPTY_AGENTS,
  positions,
  editable = false,
  workState,
  selectedNodeId,
  selectedEdgeId,
  diagnostics = EMPTY_DIAGNOSTICS,
  onSelectNode,
  onDoubleClickNode,
  onSelectEdge,
  onPositionsChange,
  onConnect,
  onDeleteNode,
  onDeleteEdge,
  onQuickAdd,
  onAutoLayout,
}: LiteFlowCanvasProps) {
  const rfRef = useRef<ReactFlowInstance<Node<LfRfNodeData>, Edge<LfRfEdgeData>> | null>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    let frame = 0;
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        if (stage.clientWidth && stage.clientHeight) void rfRef.current?.fitView(fitOptions);
      });
    });
    observer.observe(stage);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, []);
  const [rfNodes, setRfNodes, onRfNodesChange] = useNodesState<Node<LfRfNodeData>>([]);
  const [rfEdges, setRfEdges] = useState<Array<Edge<LfRfEdgeData>>>([]);
  const [layouting, setLayouting] = useState(false);

  const positionsRef = useRef<Record<string, FlowPoint>>({});
  const routesRef = useRef<Record<string, EdgeRoute | undefined>>({});
  const layoutSeqRef = useRef(0);
  const lastTopoRef = useRef('');

  const agentById = useMemo(() => new Map(agents.map((a) => [a.id as string, a])), [agents]);

  const diagByNode = useMemo(() => {
    const map = new Map<string, ClientFlowDiagnostic[]>();
    for (const d of diagnostics) {
      if (!d.nodeId) continue;
      const list = map.get(d.nodeId) ?? [];
      list.push(d);
      map.set(d.nodeId, list);
    }
    return map;
  }, [diagnostics]);

  const diagByEdge = useMemo(() => {
    const map = new Map<string, ClientFlowDiagnostic[]>();
    for (const d of diagnostics) {
      if (!d.edgeId) continue;
      const list = map.get(d.edgeId) ?? [];
      list.push(d);
      map.set(d.edgeId, list);
    }
    return map;
  }, [diagnostics]);

  const graphInputs = useMemo(() => {
    const gNodes: GenericGraphNodeInput[] = nodes.map((n) => {
      const box = getBoxDefaults(n.kind);
      return {
        id: n.id,
        defaultWidth: box.width,
        defaultHeight: box.height,
        sourceHandleIds: n.kind === 'end' ? [] : n.kind === 'gate' ? ['out', 'reject'] : ['out'],
        targetHandleIds: n.kind === 'start' ? [] : ['in'],
      };
    });
    const gEdges: GenericGraphEdgeInput[] = edges.map((e, idx) => {
      const id = 'id' in e && e.id ? e.id : `e_${e.from}_${e.to}_${idx}`;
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
    return { gNodes, gEdges };
  }, [nodes, edges]);

  const topologyKey = useMemo(() => {
    const np = graphInputs.gNodes.map((n) => `${n.id}:${n.defaultWidth}x${n.defaultHeight}`).join(',');
    const ep = graphInputs.gEdges.map((e) => `${e.id}:${e.source}:${e.sourceHandle}->${e.target}`).join(',');
    return `${np}|${ep}`;
  }, [graphInputs]);

  const buildRfElements = useCallback(
    (
      posMap: Readonly<Record<string, FlowPoint>>,
      routeMap: Readonly<Record<string, EdgeRoute | undefined>>,
    ) => {
      const syncFallback = layoutGenericGraphSync(graphInputs.gNodes, graphInputs.gEdges).positions;
      const nextNodes: Array<Node<LfRfNodeData>> = nodes.map((node) => {
        const customPos = positions?.[node.id];
        const pos = customPos ?? posMap[node.id] ?? syncFallback[node.id] ?? { x: 36, y: 36 };
        const rt = workState?.nodes[node.id as never];
        const status = rt?.status;
        const nodeDiags = diagByNode.get(node.id) ?? [];
        const hasError = nodeDiags.some((d) => d.severity === 'error');
        const hasWarning = !hasError && nodeDiags.some((d) => d.severity === 'warning');
        const agentRef = node.executor?.kind === 'agent' ? node.executor.agentRef : undefined;
        const agentEntry = agentRef ? agentById.get(agentRef) : undefined;
        const continueFrom =
          node.session?.firstRun && typeof node.session.firstRun === 'object'
            ? node.session.firstRun.continueFrom
            : undefined;
        const ctxCount =
          ('contextFrom' in node ? (node.contextFrom?.length ?? 0) : 0) +
          ('contextFromOptional' in node ? (node.contextFromOptional?.length ?? 0) : 0);

        let agentLabel = '模拟执行器';
        if (node.kind === 'start') agentLabel = '工作流启动入口';
        else if (node.kind === 'end') agentLabel = '流程交付终点';
        else if (node.kind === 'fork') agentLabel = node.failFast ? '并行扇出 · failFast' : '并行扇出';
        else if (node.kind === 'join') agentLabel = '等待全部上游分支汇合';
        else if (node.kind === 'gate') agentLabel = GATE_FORM_LABELS[node.gate?.form ?? 'both'] ?? '人工验收';
        else if (node.kind === 'task') {
          agentLabel =
            node.executor?.kind === 'agent'
              ? `${agentEntry?.config?.name ?? agentRef ?? '未选智能体'}${agentEntry?.config?.engine ? ` · ${agentEntry.config.engine}` : ''}`
              : node.executor?.kind === 'sys_op'
                ? `sys_op: ${node.executor.op}`
                : '模拟执行器';
        }

        return {
          id: node.id,
          type: 'lfNode',
          position: { x: pos.x, y: pos.y },
          selected: selectedNodeId === node.id,
          draggable: editable,
          data: {
            node,
            editable,
            ...(status !== undefined ? { status } : {}),
            ...(rt && rt.attempt > 0 ? { attempt: rt.attempt } : {}),
            agentLabel,
            ...(continueFrom !== undefined ? { continueFrom } : {}),
            ctxCount,
            hasError,
            hasWarning,
          },
        };
      });

      const nextEdges: Array<Edge<LfRfEdgeData>> = graphInputs.gEdges.map((ge) => {
        const isSelected = selectedEdgeId === ge.id;
        const edgeDiags = diagByEdge.get(ge.id) ?? [];
        const hasError = edgeDiags.some((d) => d.severity === 'error');
        const srcRt = workState?.nodes[ge.source as never];
        const isWalked = Boolean(srcRt && (srcRt.status === 'completed' || srcRt.status === 'running'));
        const stroke =
          hasError || ge.loopback
            ? 'var(--danger)'
            : isSelected
              ? 'var(--accent)'
              : isWalked
                ? 'var(--ok)'
                : 'var(--edge-default)';
        const route = routeMap[ge.id];
        return {
          id: ge.id,
          source: ge.source,
          sourceHandle: ge.sourceHandle ?? 'out',
          target: ge.target,
          targetHandle: ge.targetHandle ?? 'in',
          type: 'orthogonal',
          ...(ge.label ? { label: ge.label } : {}),
          selected: isSelected,
          animated: Boolean(srcRt?.status === 'running' && !ge.loopback),
          selectable: editable,
          deletable: editable,
          markerEnd: {
            type: MarkerType.ArrowClosed,
            width: 15,
            height: 15,
            color: stroke,
          },
          style: {
            stroke,
            strokeWidth: isSelected || isWalked ? 2.2 : 1.7,
            ...(ge.loopback ? { strokeDasharray: '5 4' } : {}),
          },
          data: {
            ...(route ? { route } : {}),
            isBack: Boolean(ge.loopback),
          },
        };
      });

      return { nextNodes, nextEdges };
    },
    [
      nodes,
      graphInputs,
      positions,
      workState,
      diagByNode,
      diagByEdge,
      agentById,
      selectedNodeId,
      selectedEdgeId,
      editable,
    ],
  );

  const runElkLayout = useCallback(
    async (fitAfter = true) => {
      const seq = ++layoutSeqRef.current;
      setLayouting(true);
      try {
        const measured = collectMeasured(rfRef.current, graphInputs.gNodes);
        const laid = await layoutGenericGraphWithElk(graphInputs.gNodes, graphInputs.gEdges, getElk(), {
          measured,
          measureLabel: estimateLabelSize,
        });
        if (seq !== layoutSeqRef.current) return;
        positionsRef.current = laid.positions;
        routesRef.current = laid.routes;
        const { nextNodes, nextEdges } = buildRfElements(laid.positions, laid.routes);
        setRfNodes((prev) => mergeNodesPreservingMeasured(prev, nextNodes));
        setRfEdges(nextEdges);
        if (fitAfter) {
          const doFit = () => {
            try {
              rfRef.current?.fitView({ ...fitOptions, duration: 150 });
            } catch {
              // ignore in headless/unmounted
            }
          };
          window.requestAnimationFrame(doFit);
          window.setTimeout(doFit, 100);
        }
      } finally {
        if (seq === layoutSeqRef.current) setLayouting(false);
      }
    },
    [graphInputs, buildRfElements, setRfNodes],
  );

  useEffect(() => {
    const { nextNodes, nextEdges } = buildRfElements(positionsRef.current, routesRef.current);
    setRfNodes((prev) => mergeNodesPreservingMeasured(prev, nextNodes));
    setRfEdges(nextEdges);
    if (topologyKey !== lastTopoRef.current) {
      lastTopoRef.current = topologyKey;
      const timer = window.setTimeout(() => {
        void runElkLayout(true);
      }, 35);
      return () => window.clearTimeout(timer);
    }
    return undefined;
  }, [topologyKey, buildRfElements, runElkLayout, setRfNodes]);

  const handleNodesChange: OnNodesChange<Node<LfRfNodeData>> = useCallback(
    (changes) => {
      for (const ch of changes) {
        if (ch.type === 'position' && ch.position) {
          positionsRef.current = { ...positionsRef.current, [ch.id]: ch.position };
          const cleaned: Record<string, EdgeRoute | undefined> = { ...routesRef.current };
          for (const key of Object.keys(cleaned)) {
            if (key.includes(ch.id)) delete cleaned[key];
          }
          routesRef.current = cleaned;
        }
      }
      onRfNodesChange(changes);
    },
    [onRfNodesChange],
  );

  const handleNodeDragStop = useCallback(() => {
    if (!editable || !onPositionsChange) return;
    onPositionsChange({ ...positionsRef.current });
  }, [editable, onPositionsChange]);

  const handleEdgesChange: OnEdgesChange<Edge<LfRfEdgeData>> = useCallback(
    (changes) => {
      if (!editable || !onDeleteEdge) return;
      for (const ch of changes) {
        if (ch.type === 'remove') {
          onDeleteEdge(ch.id);
        }
      }
    },
    [editable, onDeleteEdge],
  );

  const handleConnect = useCallback(
    (conn: Connection) => {
      if (!editable || !onConnect) return;
      if (!conn.source || !conn.target || conn.source === conn.target) return;
      onConnect(conn.source, conn.target, conn.sourceHandle === 'reject' ? 'reject' : 'forward');
    },
    [editable, onConnect],
  );

  useRegisterContextMenuProvider('lite-flow-canvas', (req) => {
    if (req.target.kind === 'flow-pane') {
      const items: ContextMenuItem[] = [];
      if (editable && req.target.editable) {
        items.push(
          {
            kind: 'item',
            id: 'lf-add-task',
            label: '+ 任务节点',
            onSelect: () => onQuickAdd?.('task'),
          },
          {
            kind: 'item',
            id: 'lf-add-parallel',
            label: '+ 并行分支',
            onSelect: () => onQuickAdd?.('parallel'),
          },
          {
            kind: 'item',
            id: 'lf-add-join',
            label: '+ 汇合收口',
            onSelect: () => onQuickAdd?.('join'),
          },
          {
            kind: 'item',
            id: 'lf-add-gate',
            label: '+ 人工 Gate',
            onSelect: () => onQuickAdd?.('gate'),
          },
          { kind: 'separator', id: 'lf-pane-sep' },
        );
      }
      items.push(
        {
          kind: 'item',
          id: 'lf-auto-layout',
          label: '自动整理布局',
          onSelect: () => {
            onAutoLayout?.();
            void runElkLayout(true);
          },
        },
        {
          kind: 'item',
          id: 'lf-fit-view',
          label: '适应画布',
          onSelect: () => {
            rfRef.current?.fitView({ ...fitOptions, duration: 160 });
          },
        },
      );
      return items;
    }

    if (req.target.kind === 'flow-node') {
      const { nodeId, editable: targetEditable } = req.target;
      const targetNode = nodes.find((n) => n.id === nodeId);
      if (!targetNode) return null;
      if (editable && targetEditable) {
        const items: ContextMenuItem[] = [
          {
            kind: 'item',
            id: 'lf-node-edit',
            label: '编辑节点属性',
            onSelect: () => {
              onSelectEdge?.(null);
              onSelectNode?.(targetNode.id);
            },
          },
        ];
        if (targetNode.kind !== 'start' && targetNode.kind !== 'end' && onDeleteNode) {
          items.push({
            kind: 'item',
            id: 'lf-node-delete',
            label: '删除节点',
            danger: true,
            onSelect: () => onDeleteNode(targetNode.id),
          });
        }
        return items;
      }
      if ((targetNode.kind === 'task' || targetNode.kind === 'gate') && onDoubleClickNode) {
        return [
          {
            kind: 'item',
            id: 'lf-node-view-conv',
            label: '查看步骤对话',
            onSelect: () => onDoubleClickNode(targetNode.id),
          },
        ];
      }
      return null;
    }

    if (req.target.kind === 'flow-edge') {
      if (editable && req.target.editable && onDeleteEdge) {
        const edgeId = req.target.edgeId;
        return [
          {
            kind: 'item',
            id: 'lf-edge-delete',
            label: '删除此连线',
            danger: true,
            onSelect: () => onDeleteEdge(edgeId),
          },
        ];
      }
      return null;
    }

    return null;
  });

  return (
    <div className="lf-canvas-root" data-testid="lite-flow-canvas">
      <div className="lf-canvas-toolbar" data-testid="lite-flow-toolbar">
        <div className="row" style={{ gap: 6, flexWrap: 'wrap' }} />
        <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
          <button
            type="button"
            data-testid="lf-auto-layout-btn"
            disabled={layouting}
            onClick={() => {
              onAutoLayout?.();
              void runElkLayout(true);
            }}
          >
            {layouting ? '整理中…' : '自动整理布局'}
          </button>
          <button type="button" onClick={() => rfRef.current?.fitView({ ...fitOptions, duration: 160 })}>
            适应画布
          </button>
        </div>
      </div>

      <div
        ref={stageRef}
        className="lf-rf-stage"
        data-cm-type="flow-pane"
        data-cm-editable={editable ? 'true' : 'false'}
      >
        <ReactFlow<Node<LfRfNodeData>, Edge<LfRfEdgeData>>
          nodes={rfNodes}
          edges={rfEdges}
          nodeTypes={NODE_TYPES}
          edgeTypes={EDGE_TYPES}
          onInit={(inst) => {
            rfRef.current = inst;
            window.setTimeout(() => void runElkLayout(true), 60);
          }}
          onNodesChange={handleNodesChange}
          onEdgesChange={handleEdgesChange}
          onConnect={handleConnect}
          onNodeClick={(_ev, node) => {
            onSelectEdge?.(null);
            onSelectNode?.(node.id);
          }}
          onNodeDoubleClick={(ev, node) => {
            if ((ev.target as HTMLElement | null)?.closest('button, input, select, textarea, label')) {
              return;
            }
            onDoubleClickNode?.(node.id);
          }}
          onEdgeClick={(_ev, edge) => {
            if (!editable) return;
            onSelectNode?.(null);
            onSelectEdge?.(edge.id);
          }}
          onNodeDragStop={handleNodeDragStop}
          onPaneClick={() => {
            onSelectNode?.(null);
            onSelectEdge?.(null);
          }}
          nodesDraggable={editable}
          nodesConnectable={editable}
          elementsSelectable
          zoomOnDoubleClick={false}
          deleteKeyCode={editable ? ['Backspace', 'Delete'] : null}
          fitView
          fitViewOptions={fitOptions}
          minZoom={0.12}
          maxZoom={1.6}
          proOptions={{ hideAttribution: true }}
        >
          <Background gap={18} size={1} color="var(--grid-dot)" />
          <Controls showInteractive={false} position="bottom-left" />
        </ReactFlow>
      </div>
    </div>
  );
}
