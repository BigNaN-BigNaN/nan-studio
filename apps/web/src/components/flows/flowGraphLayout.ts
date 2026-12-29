import type {
  CanvasDocument,
  FlowDocument,
  FlowNode,
  FlowSourceEdge,
  FlowSourceNode,
} from '@nan-studio/protocol';
import { canvasDocument } from '@nan-studio/protocol';

export interface FlowPoint {
  readonly x: number;
  readonly y: number;
}

export interface FlowLayoutNode {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly layer: number;
}

export interface FlowLayoutEdge {
  readonly id: string;
  readonly from: string;
  readonly to: string;
  readonly isBack: boolean;
  readonly label?: string;
  readonly path: string;
  readonly labelX: number;
  readonly labelY: number;
}

export interface FlowLayoutResult {
  readonly nodes: Readonly<Record<string, FlowLayoutNode>>;
  readonly edges: readonly FlowLayoutEdge[];
  readonly width: number;
  readonly height: number;
}

export interface ClientFlowDiagnostic {
  readonly severity: 'error' | 'warning';
  readonly code: string;
  readonly message: string;
  readonly nodeId?: string;
  readonly edgeId?: string;
}

type NodeLike = Pick<FlowSourceNode, 'id' | 'kind' | 'name'> | Pick<FlowNode, 'id' | 'kind' | 'name'>;
type EdgeLike = {
  readonly id?: string;
  readonly from: string;
  readonly to: string;
  readonly exit?: string;
  readonly back?: { readonly kind: 'reject' | 'loop' };
};

export function nodeBoxSize(kind: string): { readonly width: number; readonly height: number } {
  if (kind === 'start' || kind === 'end') return { width: 146, height: 74 };
  if (kind === 'fork' || kind === 'join') return { width: 168, height: 82 };
  if (kind === 'gate') return { width: 204, height: 96 };
  return { width: 224, height: 104 };
}

export function getUpstreamAncestors(
  nodes: readonly NodeLike[],
  edges: readonly EdgeLike[],
  targetId: string,
): Set<string> {
  const valid = new Set(nodes.map((n) => n.id));
  const preds = new Map<string, string[]>();
  for (const e of edges) {
    if (e.back) continue;
    if (!valid.has(e.from) || !valid.has(e.to)) continue;
    const list = preds.get(e.to) ?? [];
    list.push(e.from);
    preds.set(e.to, list);
  }
  const visited = new Set<string>();
  const queue = [...(preds.get(targetId) ?? [])];
  while (queue.length > 0) {
    const cur = queue.shift()!;
    if (cur === targetId || visited.has(cur)) continue;
    visited.add(cur);
    for (const p of preds.get(cur) ?? []) {
      if (p !== targetId && !visited.has(p)) queue.push(p);
    }
  }
  return visited;
}

function roundedOrthogonalPath(pts: readonly FlowPoint[], radius = 8): string {
  if (pts.length === 0) return '';
  if (pts.length === 1) return `M ${pts[0]!.x} ${pts[0]!.y}`;
  if (pts.length === 2) return `M ${pts[0]!.x} ${pts[0]!.y} L ${pts[1]!.x} ${pts[1]!.y}`;
  const out: string[] = [`M ${pts[0]!.x} ${pts[0]!.y}`];
  for (let i = 1; i < pts.length - 1; i++) {
    const prev = pts[i - 1]!;
    const cur = pts[i]!;
    const next = pts[i + 1]!;
    const dx1 = cur.x - prev.x;
    const dy1 = cur.y - prev.y;
    const dx2 = next.x - cur.x;
    const dy2 = next.y - cur.y;
    const len1 = Math.hypot(dx1, dy1);
    const len2 = Math.hypot(dx2, dy2);
    if (len1 < 1 || len2 < 1) {
      out.push(`L ${cur.x} ${cur.y}`);
      continue;
    }
    const r = Math.min(radius, len1 / 2, len2 / 2);
    const sx = cur.x - (dx1 / len1) * r;
    const sy = cur.y - (dy1 / len1) * r;
    const ex = cur.x + (dx2 / len2) * r;
    const ey = cur.y + (dy2 / len2) * r;
    out.push(`L ${sx} ${sy} Q ${cur.x} ${cur.y} ${ex} ${ey}`);
  }
  const last = pts[pts.length - 1]!;
  out.push(`L ${last.x} ${last.y}`);
  return out.join(' ');
}

export function layoutFlowGraph(
  nodes: readonly NodeLike[],
  edges: readonly EdgeLike[],
  manualPositions?: Readonly<Record<string, FlowPoint>>,
): FlowLayoutResult {
  const nodeMap = new Map(nodes.map((n) => [n.id, n]));
  const forwardOut = new Map<string, string[]>();
  const inDegree = new Map<string, number>();

  for (const n of nodes) {
    forwardOut.set(n.id, []);
    inDegree.set(n.id, 0);
  }
  for (const e of edges) {
    if (e.back) continue;
    if (!nodeMap.has(e.from) || !nodeMap.has(e.to)) continue;
    forwardOut.get(e.from)!.push(e.to);
    inDegree.set(e.to, (inDegree.get(e.to) ?? 0) + 1);
  }

  // Kahn layered assignment
  const layerOf = new Map<string, number>();
  const queue: string[] = [];
  for (const n of nodes) {
    if ((inDegree.get(n.id) ?? 0) === 0 || n.kind === 'start') {
      if (!layerOf.has(n.id)) {
        layerOf.set(n.id, 0);
        queue.push(n.id);
      }
    }
  }
  const remIn = new Map(inDegree);
  while (queue.length > 0) {
    const u = queue.shift()!;
    const uLayer = layerOf.get(u) ?? 0;
    for (const v of forwardOut.get(u) ?? []) {
      layerOf.set(v, Math.max(layerOf.get(v) ?? 0, uLayer + 1));
      const nextDeg = (remIn.get(v) ?? 1) - 1;
      remIn.set(v, nextDeg);
      if (nextDeg <= 0) queue.push(v);
    }
  }
  // Ensure any remaining nodes (e.g., cycles or disconnected) get a layer
  let maxLayer = 0;
  for (const n of nodes) {
    if (!layerOf.has(n.id)) layerOf.set(n.id, 0);
    maxLayer = Math.max(maxLayer, layerOf.get(n.id) ?? 0);
  }
  // Place `end` nodes at the rightmost layer when possible
  for (const n of nodes) {
    if (n.kind === 'end') {
      const cur = layerOf.get(n.id) ?? maxLayer;
      layerOf.set(n.id, Math.max(cur, maxLayer));
    }
  }

  const byLayer = new Map<number, NodeLike[]>();
  for (const n of nodes) {
    const l = layerOf.get(n.id) ?? 0;
    const bucket = byLayer.get(l) ?? [];
    bucket.push(n);
    byLayer.set(l, bucket);
  }

  const GAP_X = 74;
  const GAP_Y = 44;
  const PAD_X = 36;
  const PAD_Y = 40;

  const layerNums = [...byLayer.keys()].sort((a, b) => a - b);
  const layerWidth = new Map<number, number>();
  let maxColHeight = 0;
  for (const l of layerNums) {
    const bucket = byLayer.get(l) ?? [];
    let maxW = 146;
    let totalH = 0;
    for (let i = 0; i < bucket.length; i++) {
      const sz = nodeBoxSize(bucket[i]!.kind);
      maxW = Math.max(maxW, sz.width);
      totalH += sz.height + (i > 0 ? GAP_Y : 0);
    }
    layerWidth.set(l, maxW);
    maxColHeight = Math.max(maxColHeight, totalH);
  }

  const laidOut: Record<string, FlowLayoutNode> = {};
  let cursorX = PAD_X;
  for (const l of layerNums) {
    const bucket = byLayer.get(l) ?? [];
    const colW = layerWidth.get(l) ?? 200;
    const colH = bucket.reduce((acc, n, i) => acc + nodeBoxSize(n.kind).height + (i > 0 ? GAP_Y : 0), 0);
    let cursorY = PAD_Y + Math.max(0, Math.floor((maxColHeight - colH) / 2));
    for (const n of bucket) {
      const sz = nodeBoxSize(n.kind);
      const manual = manualPositions?.[n.id];
      laidOut[n.id] = {
        id: n.id,
        x: manual ? manual.x : cursorX + Math.floor((colW - sz.width) / 2),
        y: manual ? manual.y : cursorY,
        width: sz.width,
        height: sz.height,
        layer: l,
      };
      cursorY += sz.height + GAP_Y;
    }
    cursorX += colW + GAP_X;
  }

  let maxRight = 720;
  let maxBottom = 360;
  for (const ln of Object.values(laidOut)) {
    maxRight = Math.max(maxRight, ln.x + ln.width + 64);
    maxBottom = Math.max(maxBottom, ln.y + ln.height + 96);
  }

  let backCount = 0;
  const laidEdges: FlowLayoutEdge[] = [];
  for (let i = 0; i < edges.length; i++) {
    const e = edges[i]!;
    const fromBox = laidOut[e.from];
    const toBox = laidOut[e.to];
    if (!fromBox || !toBox) continue;
    const eid = e.id ?? `e_${i}_${e.from}_${e.to}`;
    const isBack = Boolean(e.back);

    if (isBack) {
      const laneOffset = 34 + backCount * 26;
      backCount += 1;
      const sx = fromBox.x + fromBox.width;
      const sy = fromBox.y + Math.round(fromBox.height * 0.72);
      const tx = toBox.x;
      const ty = toBox.y + Math.round(toBox.height * 0.72);
      const bottomY = Math.max(fromBox.y + fromBox.height, toBox.y + toBox.height) + laneOffset;
      maxBottom = Math.max(maxBottom, bottomY + 42);
      const pts: FlowPoint[] = [
        { x: sx, y: sy },
        { x: sx + 22, y: sy },
        { x: sx + 22, y: bottomY },
        { x: tx - 22, y: bottomY },
        { x: tx - 22, y: ty },
        { x: tx, y: ty },
      ];
      laidEdges.push({
        id: eid,
        from: e.from,
        to: e.to,
        isBack: true,
        label: e.back?.kind === 'reject' ? '打回' : '循环',
        path: roundedOrthogonalPath(pts, 10),
        labelX: (sx + tx) / 2,
        labelY: bottomY,
      });
    } else {
      const fromNode = nodeMap.get(e.from);
      const hasRejectOut =
        fromNode?.kind === 'gate' && edges.some((o) => o.from === e.from && o.back?.kind === 'reject');
      const sx = fromBox.x + fromBox.width;
      const sy = hasRejectOut
        ? fromBox.y + Math.round(fromBox.height * 0.34)
        : fromBox.y + Math.round(fromBox.height / 2);
      const tx = toBox.x;
      const ty = toBox.y + Math.round(toBox.height / 2);
      let pts: FlowPoint[];
      if (tx >= sx + 20) {
        const mx = Math.round((sx + tx) / 2);
        pts = [
          { x: sx, y: sy },
          { x: mx, y: sy },
          { x: mx, y: ty },
          { x: tx, y: ty },
        ];
      } else {
        const detY = Math.min(fromBox.y, toBox.y) - 28;
        pts = [
          { x: sx, y: sy },
          { x: sx + 20, y: sy },
          { x: sx + 20, y: detY },
          { x: tx - 20, y: detY },
          { x: tx - 20, y: ty },
          { x: tx, y: ty },
        ];
      }
      const label = e.exit === 'approve' ? '通过' : e.exit ? e.exit : undefined;
      laidEdges.push({
        id: eid,
        from: e.from,
        to: e.to,
        isBack: false,
        ...(label ? { label } : {}),
        path: roundedOrthogonalPath(pts, 8),
        labelX: (sx + tx) / 2,
        labelY: (sy + ty) / 2,
      });
    }
  }

  return {
    nodes: laidOut,
    edges: laidEdges,
    width: maxRight,
    height: maxBottom,
  };
}

export function summarizeFlowDocument(doc: Pick<FlowDocument, 'nodes' | 'edges'>): string {
  const tasks = doc.nodes.filter((n) => n.kind === 'task').length;
  const gates = doc.nodes.filter((n) => n.kind === 'gate').length;
  const forks = doc.nodes.filter((n) => n.kind === 'fork').length;
  const joins = doc.nodes.filter((n) => n.kind === 'join').length;
  const parts: string[] = [];
  if (tasks > 0) parts.push(`${tasks} 任务`);
  if (gates > 0) parts.push(`${gates} 人工审批`);
  if (forks > 0 || joins > 0) parts.push('含并行/汇合');
  const rejects = doc.edges.filter((e) => e.back?.kind === 'reject').length;
  if (rejects > 0) parts.push(`${rejects} 打回边`);
  return parts.length > 0 ? parts.join(' · ') : `${doc.nodes.length} 节点`;
}

export function createBlankSubPlan(
  id: string,
  name: string,
  defaultAgentId?: string,
  decision = false,
): FlowDocument {
  const agentRef = defaultAgentId?.trim() || 'developer';
  return {
    schemaVersion: 1,
    id,
    name,
    profile: 'canvas',
    serialContext: false,
    description: '',
    nodes: [
      { id: 'start', kind: 'start', name: '入口' },
      {
        id: 'step_1',
        kind: 'task',
        name: '执行任务',
        executor: {
          kind: 'agent',
          agentRef: agentRef as never,
          prompt: { template: '请完成以下目标：\n{{input.goal}}' },
        },
        delivery: true,
      },
      decision
        ? { id: 'check_1', kind: 'branch', name: '是否通过验收？', decision: { kind: 'human' } }
        : { id: 'gate_1', kind: 'gate', name: '人工验收', gate: { form: 'both' } },
      { id: 'end', kind: 'end', name: '交付终点' },
    ],
    edges: [
      { id: 'e_start_1', from: 'start', to: 'step_1' },
      ...(decision
        ? [
            { id: 'e_1_check', from: 'step_1', to: 'check_1' },
            { id: 'e_yes', from: 'check_1', to: 'end', exit: 'true' },
            {
              id: 'e_no',
              from: 'check_1',
              to: 'step_1',
              exit: 'false',
              back: { kind: 'loop' as const, maxLoops: 1 },
            },
          ]
        : [
            { id: 'e_1_gate', from: 'step_1', to: 'gate_1' },
            { id: 'e_gate_end', from: 'gate_1', to: 'end', exit: 'approve' },
            { id: 'e_gate_reject_1', from: 'gate_1', to: 'step_1', back: { kind: 'reject' as const } },
          ]),
    ],
  };
}

export function parseFlowDocumentSafe(rawJson?: string): FlowDocument | null {
  if (!rawJson) return null;
  try {
    const obj = JSON.parse(rawJson) as Partial<FlowDocument>;
    if (!obj || typeof obj !== 'object' || !Array.isArray(obj.nodes) || !Array.isArray(obj.edges)) {
      return null;
    }
    if (
      obj.subPlan !== undefined &&
      (!Array.isArray(obj.subPlan) ||
        obj.subPlan.some(
          (item) =>
            !item ||
            typeof item.id !== 'string' ||
            !Array.isArray(item.parents) ||
            (item.relays !== undefined && !Array.isArray(item.relays)),
        ))
    )
      return null;
    if (
      obj.relays !== undefined &&
      (!Array.isArray(obj.relays) ||
        obj.relay !== undefined ||
        obj.relays.some((r) => !r || typeof r.prompt !== 'string'))
    )
      return null;
    if (
      obj.nodes.some(
        (n) => !n?.id || !['start', 'end', 'task', 'branch', 'fork', 'join', 'gate'].includes(n.kind),
      )
    )
      return null;
    return canvasDocument({
      schemaVersion: 1,
      id: 'untitled-flow',
      name: obj.id ?? '未命名规划模板',
      profile: 'lite',
      ...obj,
    } as FlowDocument);
  } catch {
    return null;
  }
}

export function parseCanvasPositionsSafe(canvasJson?: string): Record<string, FlowPoint> {
  if (!canvasJson) return {};
  try {
    const raw = JSON.parse(canvasJson) as Partial<CanvasDocument> & {
      readonly positions?: Record<string, FlowPoint>;
    };
    const source = raw?.nodes ?? raw?.positions;
    if (!source || typeof source !== 'object') return {};
    const out: Record<string, FlowPoint> = {};
    for (const [k, v] of Object.entries(source)) {
      if (v && typeof v.x === 'number' && typeof v.y === 'number') {
        out[k] = { x: v.x, y: v.y };
      }
    }
    return out;
  } catch {
    return {};
  }
}

export function serializeCanvasDocument(
  flowId: string,
  positions: Readonly<Record<string, FlowPoint>>,
): string {
  const doc: CanvasDocument = {
    schemaVersion: 1,
    flowId,
    nodes: positions,
  };
  return JSON.stringify(doc, null, 2);
}

export function validateSubPlanDraft(doc: FlowDocument): readonly ClientFlowDiagnostic[] {
  const diags: ClientFlowDiagnostic[] = [];
  if (doc.subPlan) return diags; // The server validates saved plan references and dependency order.
  if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(doc.id)) {
    diags.push({
      severity: 'error',
      code: 'CONFIG_SCHEMA_INVALID',
      message: '流程 ID 需为小写字母/数字开头，仅含小写字母、数字、- 或 _',
    });
  }
  if (!doc.name.trim()) {
    diags.push({ severity: 'error', code: 'EMPTY_NAME', message: '流程名称不能为空' });
  }
  if (
    doc.profile === 'lite' &&
    doc.blackboard &&
    (doc.blackboard.vars.length > 0 || doc.blackboard.files.length > 0)
  ) {
    diags.push({
      severity: 'error',
      code: 'PROFILE_FEATURE_FORBIDDEN',
      message: '规划模板禁止声明黑板变量/文件（请使用高级模板）',
    });
  }
  const starts = doc.nodes.filter((n) => n.kind === 'start');
  const ends = doc.nodes.filter((n) => n.kind === 'end');
  if (starts.length !== 1) {
    diags.push({
      severity: 'error',
      code: 'INVALID_START_COUNT',
      message: '规划模板必须有且仅有 1 个入口 (start) 节点',
    });
  }
  if (ends.length === 0) {
    diags.push({ severity: 'error', code: 'MISSING_END', message: '规划模板至少需要 1 个终点 (end) 节点' });
  }
  const seenIds = new Set<string>();
  const nodeMap = new Map<string, FlowSourceNode>();
  for (const n of doc.nodes) {
    if (seenIds.has(n.id)) {
      diags.push({ severity: 'error', code: 'DUPLICATE_ID', message: `节点 ID 重复：${n.id}`, nodeId: n.id });
    }
    seenIds.add(n.id);
    nodeMap.set(n.id, n);
    if (!n.name.trim()) {
      diags.push({
        severity: 'error',
        code: 'EMPTY_NAME',
        message: `节点 "${n.id}" 名称不能为空`,
        nodeId: n.id,
      });
    }
    if (doc.profile === 'lite' && n.kind === 'branch') {
      diags.push({
        severity: 'error',
        code: 'PROFILE_FEATURE_FORBIDDEN',
        message: `规划模板禁止使用 branch 条件节点 (${n.id})`,
        nodeId: n.id,
      });
    }
    if (doc.profile === 'lite' && n.executor?.kind === 'agent') {
      if (/\{\{\s*(?:vars|files)\./.test(n.executor.prompt.template)) {
        diags.push({
          severity: 'error',
          code: 'PROFILE_FEATURE_FORBIDDEN',
          message: `节点 "${n.name}" 提示词引用了黑板 vars/files（规划模板不支持）`,
          nodeId: n.id,
        });
      }
    }
  }
  for (const e of doc.edges) {
    if (doc.profile === 'lite' && e.back?.kind === 'loop') {
      diags.push({
        severity: 'error',
        code: 'PROFILE_FEATURE_FORBIDDEN',
        message: '规划模板禁止 loop 条件循环边（仅支持人工审批 打回边）',
        ...(e.id ? { edgeId: e.id } : {}),
      });
    }
    if (!nodeMap.has(e.from) || !nodeMap.has(e.to)) {
      diags.push({
        severity: 'error',
        code: 'EDGE_ENDPOINT_MISSING',
        message: `连线 ${e.from} → ${e.to} 引用了不存在的节点`,
        ...(e.id ? { edgeId: e.id } : {}),
      });
    }
  }
  // Check contextFrom ancestry
  for (const n of doc.nodes) {
    const refs = [
      ...(n.contextFrom ?? []),
      ...(n.contextFromOptional ?? []),
      ...(n.deliveryInputs ?? []).map((i) => i.from),
    ];
    if (refs.length > 0) {
      const anc = getUpstreamAncestors(doc.nodes, doc.edges, n.id);
      for (const r of refs) {
        if (!nodeMap.has(r)) {
          diags.push({
            severity: 'error',
            code: 'CONTEXT_REF_NOT_FOUND',
            message: `节点 "${n.name}" 引用了不存在的节点 "${r}"`,
            nodeId: n.id,
          });
        } else if (n.id === r || (doc.profile !== 'canvas' && !anc.has(r))) {
          diags.push({
            severity: 'error',
            code: 'CONTEXT_REF_INVALID',
            message: `节点 "${n.name}" 引用了「${nodeMap.get(r)?.name ?? r}」，请另接流程线确保来源先执行`,
            nodeId: n.id,
          });
        }
      }
    }
  }
  return diags;
}

export function nextUniqueNodeId<T extends { readonly id: string }>(
  nodes: readonly T[],
  prefix: string,
): string {
  const existing = new Set(nodes.map((n) => n.id));
  let idx = 1;
  while (existing.has(`${prefix}_${idx}`)) idx += 1;
  return `${prefix}_${idx}`;
}

export function nextUniqueEdgeId(edges: readonly FlowSourceEdge[], prefix = 'e'): string {
  const existing = new Set(edges.map((e) => e.id).filter(Boolean));
  let idx = 1;
  while (existing.has(`${prefix}_${idx}`)) idx += 1;
  return `${prefix}_${idx}`;
}
export function connectWorkflow(
  doc: FlowDocument,
  from: string,
  to: string,
  reject = false,
  port?: 'true' | 'false',
): FlowDocument {
  const source = doc.nodes.find((n) => n.id === from),
    target = doc.nodes.find((n) => n.id === to);
  if (!source || !target || from === to || target.kind === 'start' || source.kind === 'end') return doc;
  const upstream = getUpstreamAncestors(doc.nodes, doc.edges, from).has(to);
  if (reject && (source.kind !== 'gate' || !upstream || target.kind !== 'task')) return doc;
  if (upstream && !reject && (source.kind !== 'branch' || target.kind !== 'task')) return doc;
  if (port && source.kind !== 'branch') return doc;
  const existing = port ? doc.edges.find((e) => e.from === from && e.exit === port) : undefined;
  if (
    doc.edges.some(
      (e) => e.from === from && e.to === to && !!e.back === upstream && (!port || e.exit === port),
    )
  )
    return doc;
  const exit =
    source.kind === 'branch'
      ? (port ?? (doc.edges.some((e) => e.from === from && e.exit === 'true') ? 'false' : 'true'))
      : source.kind === 'gate' && !reject
        ? 'approve'
        : undefined;
  if (!port && exit && source.kind === 'branch' && doc.edges.some((e) => e.from === from && e.exit === exit))
    return doc;
  const edge: FlowSourceEdge = {
    id: existing?.id ?? nextUniqueEdgeId(doc.edges, 'e'),
    from,
    to,
    ...(exit ? { exit } : {}),
    ...(reject
      ? { back: { kind: 'reject' } }
      : upstream
        ? { back: { kind: 'loop', maxLoops: existing?.back?.maxLoops ?? 1 } }
        : {}),
  };
  return {
    ...doc,
    edges: existing ? doc.edges.map((e) => (e === existing ? edge : e)) : [...doc.edges, edge],
  };
}
