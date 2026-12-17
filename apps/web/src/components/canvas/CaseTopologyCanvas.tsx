import type { CaseEdge, CaseNode, CaseNodeId, WorkState } from '@nan-studio/protocol';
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
  type OnNodesChange,
  Position,
  ReactFlow,
  type ReactFlowInstance,
  useNodesState,
} from '@xyflow/react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { buildCaseRenderEdges, type CaseRenderEdge } from '../../views/caseLayout.js';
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
} from './elkOrthogonalLayout.js';

export interface CaseTopologyCanvasProps {
  readonly nodes: readonly CaseNode[];
  readonly edges: readonly CaseEdge[];
  readonly expandedWorkNodeId: string | null;
  readonly expandedWorkState: WorkState | null;
  readonly selectedNodeId: string | null;
  readonly multiSelectedIds: readonly CaseNodeId[];
  readonly manualDrag: boolean;
  readonly showArchived: boolean;
  readonly manualPositions: Readonly<Record<string, { readonly x: number; readonly y: number }>>;
  readonly mountedWorkIds?: ReadonlySet<string>;
  readonly allChildWorksCompleted?: boolean;
  readonly onSelectNode: (nodeId: string | null) => void;
  readonly onToggleMultiSelect: (nodeId: CaseNodeId, checked: boolean) => void;
  readonly onToggleExpandWork: (nodeId: string) => void;
  readonly onOpenChildWorkStage?: (workId: WorkState['id']) => void;
  readonly onOpenWorkDiff?: (nodeId: CaseNodeId, workId: WorkState['id']) => void;
  readonly onAddChildBranch: (
    parentNodeId: CaseNodeId,
    kind: 'work' | 'wait' | 'join',
  ) => void | Promise<void>;
  readonly onConnectWire: (fromId: CaseNodeId, toId: CaseNodeId) => void | Promise<void>;
  readonly onManualPositionsChange: (
    next: Readonly<Record<string, { readonly x: number; readonly y: number }>>,
  ) => void;
  readonly onResetManualLayout: () => void;
}

const NODE_KIND_LABELS: Readonly<Record<CaseNode['kind'], string>> = {
  root: '根',
  work: '子工作',
  run: '单聊',
  wait: '等待',
  join: '汇合',
};

const NODE_STATUS_LABELS: Readonly<Record<string, string>> = {
  draft: '草稿',
  pending: '待启动',
  waiting: '等待投喂',
  running: '执行中',
  awaiting_approval: '待拍板',
  completed: '已完成',
  failed: '失败',
  cancelled: '已取消',
  archived: '已归档',
  superseded: '已替代',
};

const STEP_STATUS_LABELS: Readonly<Record<string, string>> = {
  pending: '待执行',
  queued: '排队中',
  running: '执行中',
  awaiting_approval: '待审批',
  completed: '已完成',
  failed: '失败',
  cancelled: '已取消',
  skipped: '已跳过',
};

let caseElkInstance: ElkLike | null = null;
function getCaseElk(): ElkLike {
  if (!caseElkInstance) caseElkInstance = createElkInstance();
  return caseElkInstance;
}

interface CaseRfNodeData extends Record<string, unknown> {
  readonly node: CaseNode;
  readonly isExpanded: boolean;
  readonly expandedWorkState: WorkState | null;
  readonly isChecked: boolean;
  readonly hasMountedLease: boolean;
  readonly rootSettlingHint: boolean;
  readonly onToggleMultiSelect: (nodeId: CaseNodeId, checked: boolean) => void;
  readonly onToggleExpandWork: (nodeId: string) => void;
  readonly onOpenChildWorkStage?: (workId: WorkState['id']) => void;
  readonly onOpenWorkDiff?: (nodeId: CaseNodeId, workId: WorkState['id']) => void;
  readonly onOpenAddMenu: (nodeId: CaseNodeId, anchorRect: DOMRect) => void;
}

interface CaseRfEdgeData extends Record<string, unknown> {
  readonly route?: EdgeRoute | undefined;
  readonly renderEdge: CaseRenderEdge;
}

function CaseTopologyRfNode({ data, selected }: NodeProps<Node<CaseRfNodeData>>) {
  const {
    node,
    isExpanded,
    expandedWorkState,
    isChecked,
    hasMountedLease,
    rootSettlingHint,
    onToggleMultiSelect,
    onToggleExpandWork,
    onOpenChildWorkStage,
    onOpenWorkDiff,
    onOpenAddMenu,
  } = data;

  const statusText =
    node.kind === 'root' && node.status === 'running' && rootSettlingHint
      ? '子工作已完成'
      : (NODE_STATUS_LABELS[node.status] ?? node.status);

  return (
    <div
      className={`canvas-node-card case-rf-node ${node.draft ? 'draft' : ''} ${selected ? 'selected' : ''}`}
      data-case-node-id={node.id}
      data-testid={`case-node-${node.id}`}
      data-kind={node.kind}
      data-status={node.status}
      data-draft={node.draft ? 'true' : 'false'}
      data-superseded={node.status === 'superseded' ? 'true' : 'false'}
      data-expanded={node.kind === 'work' ? (isExpanded ? 'true' : 'false') : undefined}
    >
      {node.kind !== 'root' && (
        <Handle type="target" position={Position.Left} id="in" className="case-rf-handle" />
      )}

      <div className="row" style={{ justifyContent: 'space-between', gap: 6 }}>
        <div className="row" style={{ gap: 5 }}>
          {node.kind !== 'root' && (
            <input
              type="checkbox"
              className="nodrag nopan"
              title="多选以创建 Join 汇合"
              data-testid={`node-select-${node.id}`}
              checked={isChecked}
              onClick={(e) => e.stopPropagation()}
              onChange={(e) => onToggleMultiSelect(node.id, e.target.checked)}
            />
          )}
          <span className="pill mono">{NODE_KIND_LABELS[node.kind]}</span>
          {node.draft && <span className="pill draft">草稿</span>}
          {node.status === 'superseded' && (
            <span className="pill red" data-testid={`superseded-badge-${node.id}`}>
              已替代
            </span>
          )}
          {node.pendingProposal && (
            <span className="pill ask" data-testid={`proposal-badge-${node.id}`}>
              待确认提议
            </span>
          )}
          {hasMountedLease && (
            <span className="pill wait" data-testid={`lease-mounted-badge-${node.id}`}>
              待合回/释放
            </span>
          )}
        </div>
        <div className="row" style={{ gap: 4 }}>
          <span className={`pill ${node.kind === 'root' && rootSettlingHint ? 'green' : ''}`}>
            {statusText}
          </span>
          <button
            type="button"
            className="node-add-btn nodrag nopan"
            data-testid={`node-add-btn-${node.id}`}
            title="从该节点添加后续分支/等待/汇合"
            onClick={(e) => {
              e.stopPropagation();
              onOpenAddMenu(node.id, e.currentTarget.getBoundingClientRect());
            }}
          >
            +
          </button>
        </div>
      </div>

      <div className="case-rf-node-title" title={node.title}>
        {node.title}
      </div>

      <div className="row" style={{ justifyContent: 'space-between', fontSize: 11 }}>
        <span className="muted mono">
          {node.agentId ? `@${node.agentId}` : node.nodeId ? node.nodeId : 'local'}
        </span>
        {node.kind === 'work' && (
          <span className="mono accent-text">{node.stepProgress ?? (node.workId ? '已派发' : '未启动')}</span>
        )}
        {node.kind === 'wait' && <span className="mono">{node.waitArm.status}</span>}
        {node.kind === 'join' && <span className="mono">{node.dependsOn.length} 路汇合</span>}
      </div>

      {node.kind === 'work' && !node.draft && (
        <div className="row nodrag nopan" style={{ justifyContent: 'space-between', gap: 6, marginTop: 4 }}>
          <button
            type="button"
            className="case-node-inline-btn"
            data-testid={`work-expand-${node.id}`}
            onClick={(e) => {
              e.stopPropagation();
              onToggleExpandWork(node.id);
            }}
          >
            {isExpanded ? '收起步骤 ▲' : '展开步骤 ▼'}
          </button>
          {node.workId && hasMountedLease && onOpenWorkDiff && (
            <button
              type="button"
              className="case-node-inline-btn accent"
              data-testid={`work-open-diff-${node.id}`}
              onClick={(e) => {
                e.stopPropagation();
                onOpenWorkDiff(node.id, node.workId!);
              }}
            >
              查看变更
            </button>
          )}
          {node.workId && onOpenChildWorkStage && (
            <button
              type="button"
              className="case-node-inline-btn"
              data-testid={`work-open-stage-${node.id}`}
              onClick={(e) => {
                e.stopPropagation();
                onOpenChildWorkStage(node.workId!);
              }}
            >
              独立画布 →
            </button>
          )}
        </div>
      )}

      {isExpanded && node.kind === 'work' && (
        <div className="expanded-work-steps nodrag nopan" data-testid={`expanded-work-${node.id}`}>
          {expandedWorkState ? (
            expandedWorkState.plan.nodes.map((sn) => {
              const ns = expandedWorkState.nodes[sn.id];
              const stepStatus = ns?.status ?? 'pending';
              return (
                <div key={sn.id} className="expanded-step-row">
                  <span className="mono" title={sn.name}>
                    {sn.name}
                  </span>
                  <span className="pill">{STEP_STATUS_LABELS[stepStatus] ?? stepStatus}</span>
                </div>
              );
            })
          ) : node.workId ? (
            <span className="muted">加载步骤中...</span>
          ) : (
            <span className="muted">{node.goal ?? '等待派发子任务...'}</span>
          )}
        </div>
      )}

      <Handle type="source" position={Position.Right} id="out" className="case-rf-handle" />
    </div>
  );
}

function CaseOrthogonalEdge({
  id,
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  markerEnd,
  style,
  data,
}: EdgeProps<Edge<CaseRfEdgeData>>) {
  const route = data?.route;
  const edgeKind = data?.renderEdge.kind;
  const labelText = edgeKind === 'wait_blocks' ? '阻塞' : edgeKind === 'join' ? '汇合' : undefined;

  if (routeMatches(route, sourceX, sourceY, targetX, targetY)) {
    const lb = route!.label;
    return (
      <>
        <g data-edge-kind={edgeKind ?? 'tree'}>
          <BaseEdge
            id={id}
            path={roundedOrthogonalPath(route!.points, 8)}
            {...(markerEnd !== undefined ? { markerEnd } : {})}
            {...(style !== undefined ? { style } : {})}
          />
        </g>
        {labelText && lb ? (
          <EdgeLabelRenderer>
            <div
              className="lf-edge-label lf-rf-edge-label"
              style={{
                transform: `translate(${lb.x}px, ${lb.y}px)`,
                width: lb.width,
                height: lb.height,
              }}
            >
              {labelText}
            </div>
          </EdgeLabelRenderer>
        ) : null}
      </>
    );
  }

  const [path] = getSmoothStepPath({
    sourceX,
    sourceY,
    sourcePosition,
    targetX,
    targetY,
    targetPosition,
    borderRadius: 8,
  });
  return (
    <g data-edge-kind={edgeKind ?? 'tree'}>
      <BaseEdge
        id={id}
        path={path}
        {...(markerEnd !== undefined ? { markerEnd } : {})}
        {...(style !== undefined ? { style } : {})}
      />
    </g>
  );
}

function mergeCaseNodesPreservingMeasured<T extends Record<string, unknown>>(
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

const CASE_NODE_TYPES = { caseNode: CaseTopologyRfNode };
const CASE_EDGE_TYPES = { orthogonal: CaseOrthogonalEdge };

function estimateCaseBoxSize(
  node: CaseNode,
  isExpanded: boolean,
  stepCount: number,
): { width: number; height: number } {
  if (node.kind === 'work' && isExpanded) {
    return { width: 278, height: Math.max(210, 150 + Math.max(1, stepCount) * 32) };
  }
  return { width: 248, height: node.kind === 'work' && node.workId ? 132 : 108 };
}

function collectCaseMeasured(
  instance: ReactFlowInstance<Node<CaseRfNodeData>, Edge<CaseRfEdgeData>> | null,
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

export function CaseTopologyCanvas({
  nodes,
  edges,
  expandedWorkNodeId,
  expandedWorkState,
  selectedNodeId,
  multiSelectedIds,
  manualDrag,
  showArchived,
  manualPositions,
  mountedWorkIds,
  allChildWorksCompleted = false,
  onSelectNode,
  onToggleMultiSelect,
  onToggleExpandWork,
  onOpenChildWorkStage,
  onOpenWorkDiff,
  onAddChildBranch,
  onConnectWire,
  onManualPositionsChange,
  onResetManualLayout,
}: CaseTopologyCanvasProps) {
  const rfRef = useRef<ReactFlowInstance<Node<CaseRfNodeData>, Edge<CaseRfEdgeData>> | null>(null);
  const [rfNodes, setRfNodes, onRfNodesChange] = useNodesState<Node<CaseRfNodeData>>([]);
  const [rfEdges, setRfEdges] = useState<Array<Edge<CaseRfEdgeData>>>([]);
  const [layouting, setLayouting] = useState(false);
  const [addMenu, setAddMenu] = useState<{
    readonly nodeId: CaseNodeId;
    readonly top: number;
    readonly left: number;
  } | null>(null);

  const positionsRef = useRef<Record<string, { x: number; y: number }>>({});
  const routesRef = useRef<Record<string, EdgeRoute | undefined>>({});
  const layoutSeqRef = useRef(0);
  const lastTopoKeyRef = useRef('');
  const callbacksRef = useRef({
    onToggleMultiSelect,
    onToggleExpandWork,
    onOpenChildWorkStage,
    onOpenWorkDiff,
  });
  callbacksRef.current = {
    onToggleMultiSelect,
    onToggleExpandWork,
    onOpenChildWorkStage,
    onOpenWorkDiff,
  };
  const stableToggleMultiSelect = useCallback(
    (nodeId: CaseNodeId, checked: boolean) => callbacksRef.current.onToggleMultiSelect(nodeId, checked),
    [],
  );
  const stableToggleExpandWork = useCallback(
    (nodeId: string) => callbacksRef.current.onToggleExpandWork(nodeId),
    [],
  );
  const stableOpenChildWorkStage = useCallback(
    (workId: WorkState['id']) => callbacksRef.current.onOpenChildWorkStage?.(workId),
    [],
  );
  const stableOpenWorkDiff = useCallback(
    (nodeId: CaseNodeId, workId: WorkState['id']) => callbacksRef.current.onOpenWorkDiff?.(nodeId, workId),
    [],
  );
  const canOpenChildWorkStage = Boolean(onOpenChildWorkStage);
  const canOpenWorkDiff = Boolean(onOpenWorkDiff);

  useEffect(() => {
    if (!addMenu) return;
    const onDocDown = (ev: MouseEvent) => {
      const target = ev.target as HTMLElement | null;
      if (target?.closest('[data-testid="node-add-popover"]') || target?.closest('.node-add-btn')) return;
      setAddMenu(null);
    };
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') setAddMenu(null);
    };
    document.addEventListener('mousedown', onDocDown);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDocDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [addMenu]);

  const visibleNodes = useMemo(
    () => (showArchived ? nodes : nodes.filter((n) => n.status !== 'archived')),
    [nodes, showArchived],
  );
  const visibleIds = useMemo(() => new Set(visibleNodes.map((n) => n.id)), [visibleNodes]);

  const renderEdges = useMemo(
    () =>
      buildCaseRenderEdges(visibleNodes, edges).filter((e) => visibleIds.has(e.from) && visibleIds.has(e.to)),
    [visibleNodes, edges, visibleIds],
  );

  const graphInputs = useMemo(() => {
    const gNodes: GenericGraphNodeInput[] = visibleNodes.map((n) => {
      const isExp = n.kind === 'work' && expandedWorkNodeId === n.id;
      const stepCount = isExp ? (expandedWorkState?.plan.nodes.length ?? 0) : 0;
      const sz = estimateCaseBoxSize(n, isExp, stepCount);
      return {
        id: n.id,
        defaultWidth: sz.width,
        defaultHeight: sz.height,
        sourceHandleIds: ['out'],
        targetHandleIds: n.kind === 'root' ? [] : ['in'],
      };
    });
    const gEdges: GenericGraphEdgeInput[] = renderEdges.map((e) => ({
      id: e.id,
      source: e.from,
      sourceHandle: 'out',
      target: e.to,
      targetHandle: 'in',
      ...(e.kind === 'wait_blocks' ? { label: '阻塞' } : e.kind === 'join' ? { label: '汇合' } : {}),
    }));
    return { gNodes, gEdges };
  }, [visibleNodes, renderEdges, expandedWorkNodeId, expandedWorkState]);

  const topologyKey = useMemo(() => {
    const np = graphInputs.gNodes.map((n) => `${n.id}:${n.defaultWidth}x${n.defaultHeight}`).join(',');
    const ep = graphInputs.gEdges.map((e) => `${e.id}:${e.source}->${e.target}`).join(',');
    return `${np}|${ep}`;
  }, [graphInputs]);

  const handleOpenAddMenu = useCallback((nodeId: CaseNodeId, anchorRect: DOMRect) => {
    const menuWidth = 176;
    const menuHeight = 128;
    const margin = 8;
    const left = Math.max(margin, Math.min(anchorRect.right + 6, window.innerWidth - menuWidth - margin));
    const top = Math.max(margin, Math.min(anchorRect.top, window.innerHeight - menuHeight - margin));
    setAddMenu({ nodeId, top, left });
  }, []);

  const buildRfElements = useCallback(
    (
      posMap: Readonly<Record<string, { readonly x: number; readonly y: number }>>,
      routeMap: Readonly<Record<string, EdgeRoute | undefined>>,
    ) => {
      const syncFallback = layoutGenericGraphSync(graphInputs.gNodes, graphInputs.gEdges).positions;
      const nextNodes: Array<Node<CaseRfNodeData>> = visibleNodes.map((node) => {
        const isExpanded = node.kind === 'work' && expandedWorkNodeId === node.id;
        const customPos = manualDrag ? manualPositions[node.id] : undefined;
        const pos = customPos ?? posMap[node.id] ?? syncFallback[node.id] ?? { x: 36, y: 36 };
        return {
          id: node.id,
          type: 'caseNode',
          position: { x: pos.x, y: pos.y },
          selected: selectedNodeId === node.id,
          draggable: manualDrag,
          data: {
            node,
            isExpanded,
            expandedWorkState: isExpanded ? expandedWorkState : null,
            isChecked: multiSelectedIds.includes(node.id),
            hasMountedLease: Boolean(node.kind === 'work' && node.workId && mountedWorkIds?.has(node.workId)),
            rootSettlingHint: node.kind === 'root' && allChildWorksCompleted,
            onToggleMultiSelect: stableToggleMultiSelect,
            onToggleExpandWork: stableToggleExpandWork,
            ...(canOpenChildWorkStage ? { onOpenChildWorkStage: stableOpenChildWorkStage } : {}),
            ...(canOpenWorkDiff ? { onOpenWorkDiff: stableOpenWorkDiff } : {}),
            onOpenAddMenu: handleOpenAddMenu,
          },
        };
      });

      const nextEdges: Array<Edge<CaseRfEdgeData>> = renderEdges.map((re) => {
        const isWaitEdge = re.kind === 'wait' || re.kind === 'wait_blocks';
        const isSelected =
          selectedNodeId !== null && (re.from === selectedNodeId || re.to === selectedNodeId);
        const stroke = isSelected
          ? 'var(--accent)'
          : isWaitEdge
            ? 'var(--wait)'
            : re.dashed
              ? 'var(--border-dashed)'
              : 'var(--edge-default)';
        const route = routeMap[re.id];
        return {
          id: re.id,
          source: re.from,
          sourceHandle: 'out',
          target: re.to,
          targetHandle: 'in',
          type: 'orthogonal',
          markerEnd: {
            type: MarkerType.ArrowClosed,
            width: 14,
            height: 14,
            color: stroke,
          },
          style: {
            stroke,
            strokeWidth: isSelected ? 2 : 1.6,
            ...(re.dashed ? { strokeDasharray: '6 4' } : {}),
          },
          data: {
            ...(route ? { route } : {}),
            renderEdge: re,
          },
        };
      });

      return { nextNodes, nextEdges };
    },
    [
      graphInputs,
      visibleNodes,
      renderEdges,
      expandedWorkNodeId,
      expandedWorkState,
      manualDrag,
      manualPositions,
      selectedNodeId,
      multiSelectedIds,
      mountedWorkIds,
      allChildWorksCompleted,
      stableToggleMultiSelect,
      stableToggleExpandWork,
      canOpenChildWorkStage,
      stableOpenChildWorkStage,
      canOpenWorkDiff,
      stableOpenWorkDiff,
      handleOpenAddMenu,
    ],
  );

  const runElkLayout = useCallback(
    async (fitAfter = true) => {
      const seq = ++layoutSeqRef.current;
      setLayouting(true);
      try {
        const measured = collectCaseMeasured(rfRef.current, graphInputs.gNodes);
        const laid = await layoutGenericGraphWithElk(graphInputs.gNodes, graphInputs.gEdges, getCaseElk(), {
          measured,
          measureLabel: estimateLabelSize,
        });
        if (seq !== layoutSeqRef.current) return;
        positionsRef.current = laid.positions;
        routesRef.current = laid.routes;
        const { nextNodes, nextEdges } = buildRfElements(laid.positions, laid.routes);
        setRfNodes((prev) => mergeCaseNodesPreservingMeasured(prev, nextNodes));
        setRfEdges(nextEdges);
        if (fitAfter) {
          const doFit = () => {
            try {
              rfRef.current?.fitView({ padding: 0.14, maxZoom: 1.05, duration: 150 });
            } catch {
              // ignore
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
    setRfNodes((prev) => mergeCaseNodesPreservingMeasured(prev, nextNodes));
    setRfEdges(nextEdges);
    if (topologyKey !== lastTopoKeyRef.current) {
      lastTopoKeyRef.current = topologyKey;
      const timer = window.setTimeout(() => {
        void runElkLayout(true);
      }, 35);
      return () => window.clearTimeout(timer);
    }
    return undefined;
  }, [topologyKey, buildRfElements, runElkLayout, setRfNodes]);

  const handleNodesChange: OnNodesChange<Node<CaseRfNodeData>> = useCallback(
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
    if (!manualDrag) return;
    onManualPositionsChange({ ...positionsRef.current });
  }, [manualDrag, onManualPositionsChange]);

  const handleConnect = useCallback(
    (conn: Connection) => {
      if (!conn.source || !conn.target || conn.source === conn.target) return;
      void onConnectWire(conn.source as CaseNodeId, conn.target as CaseNodeId);
    },
    [onConnectWire],
  );

  return (
    <div className="case-rf-root" data-testid="canvas-stage">
      <div className="case-rf-floating-controls">
        <button
          type="button"
          data-testid="case-auto-layout-btn"
          disabled={layouting}
          onClick={() => {
            if (manualDrag) onResetManualLayout();
            void runElkLayout(true);
          }}
        >
          {layouting ? '整理中…' : '整理布局'}
        </button>
        <button
          type="button"
          data-testid="case-fit-view-btn"
          onClick={() => rfRef.current?.fitView({ padding: 0.14, maxZoom: 1.05, duration: 160 })}
        >
          适应画布
        </button>
      </div>

      <ReactFlow<Node<CaseRfNodeData>, Edge<CaseRfEdgeData>>
        nodes={rfNodes}
        edges={rfEdges}
        nodeTypes={CASE_NODE_TYPES}
        edgeTypes={CASE_EDGE_TYPES}
        onInit={(inst) => {
          rfRef.current = inst;
          window.setTimeout(() => void runElkLayout(true), 60);
        }}
        onNodesChange={handleNodesChange}
        onConnect={handleConnect}
        onNodeClick={(_ev, node) => onSelectNode(node.id)}
        onNodeDragStop={handleNodeDragStop}
        onPaneClick={() => onSelectNode(null)}
        nodesDraggable={manualDrag}
        nodesConnectable
        elementsSelectable
        fitView
        fitViewOptions={{ padding: 0.14, maxZoom: 1.05 }}
        minZoom={0.18}
        maxZoom={1.6}
        proOptions={{ hideAttribution: true }}
      >
        <Background gap={18} size={1} color="var(--grid-dot)" />
        <Controls showInteractive={false} position="bottom-left" />
      </ReactFlow>

      {addMenu && (
        <div
          className="node-add-popover node-add-popover-fixed"
          data-testid="node-add-popover"
          style={{ top: addMenu.top, left: addMenu.left }}
        >
          <button
            type="button"
            data-testid={`node-add-work-${addMenu.nodeId}`}
            onClick={() => {
              const pid = addMenu.nodeId;
              setAddMenu(null);
              void onAddChildBranch(pid, 'work');
            }}
          >
            + 子工作分支 (Work)
          </button>
          <button
            type="button"
            data-testid={`node-add-wait-${addMenu.nodeId}`}
            onClick={() => {
              const pid = addMenu.nodeId;
              setAddMenu(null);
              void onAddChildBranch(pid, 'wait');
            }}
          >
            + 外部等待 (Wait)
          </button>
          <button
            type="button"
            data-testid={`node-add-join-${addMenu.nodeId}`}
            onClick={() => {
              const pid = addMenu.nodeId;
              setAddMenu(null);
              void onAddChildBranch(pid, 'join');
            }}
          >
            + 汇合节点 (Join)
          </button>
        </div>
      )}
    </div>
  );
}
