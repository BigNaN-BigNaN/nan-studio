import ELKModule from 'elkjs/lib/elk.bundled.js';

export interface ElkLike {
  readonly layout: (g: unknown) => Promise<unknown>;
}

export function createElkInstance(): ElkLike {
  const ctor =
    (ELKModule as unknown as { readonly default?: new () => ElkLike }).default ??
    (ELKModule as unknown as new () => ElkLike);
  return new ctor();
}

export interface LayoutPoint {
  readonly x: number;
  readonly y: number;
}

export interface HandleBox {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface NodeGeometry {
  readonly width: number;
  readonly height: number;
  readonly source: readonly HandleBox[];
  readonly target: readonly HandleBox[];
}

export interface EdgeRoute {
  readonly points: readonly LayoutPoint[];
  readonly label?: {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  };
}

export interface GenericGraphNodeInput {
  readonly id: string;
  readonly defaultWidth?: number;
  readonly defaultHeight?: number;
  readonly sourceHandleIds?: readonly string[];
  readonly targetHandleIds?: readonly string[];
  readonly position?: LayoutPoint;
}

export interface GenericGraphEdgeInput {
  readonly id: string;
  readonly source: string;
  readonly sourceHandle?: string;
  readonly target: string;
  readonly targetHandle?: string;
  readonly label?: string;
  readonly loopback?: boolean;
}

export interface GenericLayoutResult {
  readonly positions: Readonly<Record<string, LayoutPoint>>;
  readonly routes: Readonly<Record<string, EdgeRoute | undefined>>;
  readonly bounds?: { readonly width: number; readonly height: number };
}

export const ELK_ORTHOGONAL_OPTIONS: Readonly<Record<string, string>> = {
  'elk.algorithm': 'layered',
  'elk.direction': 'RIGHT',
  'elk.edgeRouting': 'ORTHOGONAL',
  'elk.layered.feedbackEdges': 'true',
  'elk.layered.cycleBreaking.strategy': 'MODEL_ORDER',
  'elk.layered.considerModelOrder.strategy': 'NODES_AND_EDGES',
  'elk.layered.crossingMinimization.strategy': 'LAYER_SWEEP',
  'elk.layered.nodePlacement.strategy': 'NETWORK_SIMPLEX',
  'elk.edgeLabels.placement': 'CENTER',
  'elk.layered.spacing.nodeNodeBetweenLayers': '86',
  'elk.spacing.nodeNode': '48',
  'elk.layered.spacing.edgeNodeBetweenLayers': '28',
  'elk.spacing.edgeNode': '24',
  'elk.spacing.edgeEdge': '14',
  'elk.layered.spacing.edgeEdgeBetweenLayers': '14',
};

export const PLAN_SPACING = { horizontal: 56, vertical: 24 };
export const PLAN_ELK_SPACING = {
  'elk.layered.spacing.nodeNodeBetweenLayers': String(PLAN_SPACING.horizontal),
  'elk.spacing.nodeNode': String(PLAN_SPACING.vertical),
};

export const SUBFLOW_ELK_OPTIONS: Readonly<Record<string, string>> = {
  ...ELK_ORTHOGONAL_OPTIONS,
  'elk.layered.spacing.nodeNodeBetweenLayers': '58',
  'elk.spacing.nodeNode': '30',
  'elk.layered.spacing.edgeNodeBetweenLayers': '22',
  'elk.spacing.edgeNode': '18',
  'elk.spacing.edgeEdge': '12',
  'elk.layered.spacing.edgeEdgeBetweenLayers': '12',
};

const ORIGIN = 36;
const ROUTE_TOLERANCE = 3;
const EPS = 0.5;

const round1 = (v: number): number => Math.round(v * 10) / 10;

export function estimateLabelSize(text: string): { readonly width: number; readonly height: number } {
  let w = 0;
  for (const ch of String(text || '')) {
    w += /[\u2E80-\u9FFF\uFF00-\uFFEF]/.test(ch) ? 11 : 6.5;
  }
  return { width: Math.ceil(w + 14), height: 18 };
}

export function estimateNodeGeometry(node: GenericGraphNodeInput): NodeGeometry {
  const width = node.defaultWidth ?? 232;
  const height = node.defaultHeight ?? 96;
  const outs = node.sourceHandleIds ?? ['out'];
  const ins = node.targetHandleIds ?? ['in'];
  const h = 10;

  const source: HandleBox[] =
    outs.length <= 1
      ? outs.map((id) => ({ id, x: width - h / 2, y: height / 2 - h / 2, width: h, height: h }))
      : outs.map((id, i) => ({
          id,
          x: width - h / 2,
          y: (i === 0 ? height * 0.34 : height * 0.72) - h / 2,
          width: h,
          height: h,
        }));

  const target: HandleBox[] =
    ins.length <= 1
      ? ins.map((id) => ({ id, x: -h / 2, y: height / 2 - h / 2, width: h, height: h }))
      : ins.map((id, i) => ({
          id,
          x: -h / 2,
          y: ((i + 1) / (ins.length + 1)) * height - h / 2,
          width: h,
          height: h,
        }));

  return { width, height, source, target };
}

export function resolveGraphGeometry(
  nodes: readonly GenericGraphNodeInput[],
  measured?: ReadonlyMap<string, NodeGeometry>,
): Map<string, NodeGeometry> {
  const out = new Map<string, NodeGeometry>();
  for (const n of nodes) {
    const m = measured?.get(n.id);
    const est = estimateNodeGeometry(n);
    out.set(
      n.id,
      m && m.width > 0 && m.height > 0
        ? {
            width: m.width,
            height: m.height,
            source: m.source.length > 0 ? m.source : est.source,
            target: m.target.length > 0 ? m.target : est.target,
          }
        : est,
    );
  }
  return out;
}

function pickHandle(list: readonly HandleBox[], id: string): HandleBox | null {
  if (!list.length) return null;
  return list.find((h) => h.id === id) ?? list[0] ?? null;
}

function anchorOf(handle: HandleBox | null, kind: 'source' | 'target', geo: NodeGeometry): LayoutPoint {
  if (!handle) {
    return kind === 'source' ? { x: geo.width, y: geo.height / 2 } : { x: 0, y: geo.height / 2 };
  }
  return kind === 'source'
    ? { x: handle.x + handle.width, y: handle.y + handle.height / 2 }
    : { x: handle.x, y: handle.y + handle.height / 2 };
}

const portId = (nodeId: string, kind: 'source' | 'target', handleId: string) =>
  `${nodeId}::${kind}::${handleId}`;

function simplifyPoints(points: readonly LayoutPoint[]): LayoutPoint[] {
  const dedup: LayoutPoint[] = [];
  for (const p of points) {
    const last = dedup[dedup.length - 1];
    if (!last || Math.abs(last.x - p.x) > EPS || Math.abs(last.y - p.y) > EPS) {
      dedup.push(p);
    }
  }
  const out: LayoutPoint[] = [];
  for (let i = 0; i < dedup.length; i++) {
    const a = out[out.length - 1];
    const b = dedup[i]!;
    const c = dedup[i + 1];
    if (
      a &&
      c &&
      ((Math.abs(a.x - b.x) <= EPS && Math.abs(b.x - c.x) <= EPS) ||
        (Math.abs(a.y - b.y) <= EPS && Math.abs(b.y - c.y) <= EPS))
    ) {
      continue;
    }
    out.push(b);
  }
  return out;
}

export function layoutGenericGraphSync(
  nodes: readonly GenericGraphNodeInput[],
  edges: readonly GenericGraphEdgeInput[],
  measured?: ReadonlyMap<string, NodeGeometry>,
  origin = ORIGIN,
  spacing = { horizontal: 86, vertical: 48 },
): GenericLayoutResult {
  const geometry = resolveGraphGeometry(nodes, measured);
  const nodeIds = new Set(nodes.map((n) => n.id));
  const incoming = new Map<string, string[]>();
  const outgoing = new Map<string, string[]>();
  const inDegree = new Map<string, number>();

  for (const n of nodes) {
    incoming.set(n.id, []);
    outgoing.set(n.id, []);
    inDegree.set(n.id, 0);
  }
  for (const e of edges) {
    if (e.loopback) continue;
    if (!nodeIds.has(e.source) || !nodeIds.has(e.target) || e.source === e.target) continue;
    outgoing.get(e.source)!.push(e.target);
    incoming.get(e.target)!.push(e.source);
    inDegree.set(e.target, (inDegree.get(e.target) ?? 0) + 1);
  }

  const layer = new Map<string, number>();
  const queue: string[] = [];
  for (const n of nodes) {
    if ((inDegree.get(n.id) ?? 0) === 0) {
      layer.set(n.id, 0);
      queue.push(n.id);
    }
  }
  const rem = new Map(inDegree);
  while (queue.length > 0) {
    const u = queue.shift()!;
    const uL = layer.get(u) ?? 0;
    for (const v of outgoing.get(u) ?? []) {
      layer.set(v, Math.max(layer.get(v) ?? 0, uL + 1));
      const d = (rem.get(v) ?? 1) - 1;
      rem.set(v, d);
      if (d === 0) queue.push(v);
    }
  }
  let maxLayer = 0;
  for (const l of layer.values()) maxLayer = Math.max(maxLayer, l);
  for (const n of nodes) {
    if (!layer.has(n.id)) {
      maxLayer += 1;
      layer.set(n.id, maxLayer);
    }
  }

  const byLayer = new Map<number, GenericGraphNodeInput[]>();
  for (const n of nodes) {
    const l = layer.get(n.id) ?? 0;
    const list = byLayer.get(l) ?? [];
    list.push(n);
    byLayer.set(l, list);
  }

  const sortedLayers = [...byLayer.keys()].sort((a, b) => a - b);
  const colWidth = new Map<number, number>();
  for (const l of sortedLayers) {
    let w = 180;
    for (const n of byLayer.get(l) ?? []) {
      w = Math.max(w, geometry.get(n.id)?.width ?? 232);
    }
    colWidth.set(l, w);
  }

  const colX = new Map<number, number>();
  let curX = origin;
  for (const l of sortedLayers) {
    colX.set(l, curX);
    curX += (colWidth.get(l) ?? 232) + spacing.horizontal;
  }

  const positions: Record<string, LayoutPoint> = {};
  let maxX = origin;
  let maxY = origin;
  for (const l of sortedLayers) {
    let curY = origin;
    for (const n of byLayer.get(l) ?? []) {
      const w = geometry.get(n.id)?.width ?? 232;
      const h = geometry.get(n.id)?.height ?? 96;
      const x = colX.get(l) ?? origin;
      positions[n.id] = { x, y: curY };
      maxX = Math.max(maxX, x + w);
      maxY = Math.max(maxY, curY + h);
      curY += h + spacing.vertical;
    }
  }

  return {
    positions,
    routes: {},
    bounds: {
      width: Math.max(0, round1(maxX - origin)),
      height: Math.max(0, round1(maxY - origin)),
    },
  };
}

export async function layoutGenericGraphWithElk(
  nodes: readonly GenericGraphNodeInput[],
  edges: readonly GenericGraphEdgeInput[],
  elk: { readonly layout: (g: unknown) => Promise<unknown> },
  opts: {
    readonly measured?: ReadonlyMap<string, NodeGeometry>;
    readonly measureLabel?: (text: string) => { readonly width: number; readonly height: number };
    readonly layoutOptions?: Readonly<Record<string, string>>;
    readonly origin?: number;
  } = {},
): Promise<GenericLayoutResult> {
  if (nodes.length === 0) return { positions: {}, routes: {}, bounds: { width: 0, height: 0 } };

  const origin = opts.origin ?? ORIGIN;
  const geometry = resolveGraphGeometry(nodes, opts.measured);
  const nodeIds = new Set(nodes.map((n) => n.id));
  const validEdges = edges.filter(
    (e) => nodeIds.has(e.source) && nodeIds.has(e.target) && e.source !== e.target,
  );
  const measureLabel = opts.measureLabel ?? estimateLabelSize;

  const children = nodes.map((n) => {
    const geo = geometry.get(n.id)!;
    const ports: Array<Record<string, unknown>> = [];
    for (const h of geo.source) {
      const a = anchorOf(h, 'source', geo);
      ports.push({
        id: portId(n.id, 'source', h.id),
        x: geo.width,
        y: a.y,
        width: 0,
        height: 0,
        layoutOptions: { 'elk.port.side': 'EAST' },
      });
    }
    for (const h of geo.target) {
      const a = anchorOf(h, 'target', geo);
      ports.push({
        id: portId(n.id, 'target', h.id),
        x: 0,
        y: a.y,
        width: 0,
        height: 0,
        layoutOptions: { 'elk.port.side': 'WEST' },
      });
    }
    return {
      id: n.id,
      width: geo.width,
      height: geo.height,
      ports,
      layoutOptions: { 'elk.portConstraints': 'FIXED_POS' },
    };
  });

  const elkEdges = validEdges.map((e) => {
    const sg = geometry.get(e.source)!;
    const tg = geometry.get(e.target)!;
    const sh = pickHandle(sg.source, e.sourceHandle ?? 'out');
    const th = pickHandle(tg.target, e.targetHandle ?? 'in');
    const label = String(e.label ?? '').trim();
    return {
      id: e.id,
      sources: [sh ? portId(e.source, 'source', sh.id) : e.source],
      targets: [th ? portId(e.target, 'target', th.id) : e.target],
      labels: label ? [{ id: `${e.id}::label`, text: label, ...measureLabel(label) }] : [],
    };
  });

  const elkGraph = {
    id: 'root',
    layoutOptions: { ...ELK_ORTHOGONAL_OPTIONS, ...(opts.layoutOptions ?? {}) },
    children,
    edges: elkEdges,
  };

  interface ElkResultLike {
    readonly children?: readonly { readonly id: string; readonly x?: number; readonly y?: number }[];
    readonly edges?: readonly {
      readonly id: string;
      readonly sections?: readonly {
        readonly startPoint: LayoutPoint;
        readonly endPoint: LayoutPoint;
        readonly bendPoints?: readonly LayoutPoint[];
      }[];
      readonly labels?: readonly {
        readonly x: number;
        readonly y: number;
        readonly width: number;
        readonly height: number;
      }[];
    }[];
  }

  const result = (await elk.layout(elkGraph)) as ElkResultLike;
  const rawPos = new Map<string, LayoutPoint>(
    (result.children ?? []).map((c) => [c.id, { x: c.x ?? 0, y: c.y ?? 0 }]),
  );

  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  for (const p of rawPos.values()) {
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
  }
  for (const e of result.edges ?? []) {
    for (const s of e.sections ?? []) {
      for (const p of [s.startPoint, ...(s.bendPoints ?? []), s.endPoint]) {
        minX = Math.min(minX, p.x);
        minY = Math.min(minY, p.y);
      }
    }
    for (const l of e.labels ?? []) {
      minX = Math.min(minX, l.x);
      minY = Math.min(minY, l.y);
    }
  }
  const dx = Number.isFinite(minX) ? Math.round(origin - minX) : 0;
  const dy = Number.isFinite(minY) ? Math.round(origin - minY) : 0;

  const positions: Record<string, LayoutPoint> = {};
  let maxX = origin;
  let maxY = origin;
  for (const n of nodes) {
    const p = rawPos.get(n.id);
    if (p) {
      const x = round1(p.x + dx);
      const y = round1(p.y + dy);
      const geo = geometry.get(n.id)!;
      positions[n.id] = { x, y };
      maxX = Math.max(maxX, x + geo.width);
      maxY = Math.max(maxY, y + geo.height);
    }
  }

  const elkEdgeMap = new Map((result.edges ?? []).map((e) => [e.id, e]));
  const routes: Record<string, EdgeRoute | undefined> = {};

  for (const e of validEdges) {
    const r = elkEdgeMap.get(e.id);
    const section = r?.sections?.[0];
    if (!section) continue;
    const sp = positions[e.source];
    const tp = positions[e.target];
    const sg = geometry.get(e.source);
    const tg = geometry.get(e.target);
    if (!sp || !tp || !sg || !tg) continue;
    const sa = anchorOf(pickHandle(sg.source, e.sourceHandle ?? 'out'), 'source', sg);
    const ta = anchorOf(pickHandle(tg.target, e.targetHandle ?? 'in'), 'target', tg);
    const start: LayoutPoint = { x: sp.x + sa.x, y: sp.y + sa.y };
    const end: LayoutPoint = { x: tp.x + ta.x, y: tp.y + ta.y };

    const mids: LayoutPoint[] = (section.bendPoints ?? []).map((p) => ({
      x: round1(p.x + dx),
      y: round1(p.y + dy),
    }));
    if (mids.length >= 2) {
      mids[0] = { x: mids[0]!.x, y: start.y };
      mids[mids.length - 1] = { x: mids[mids.length - 1]!.x, y: end.y };
    } else if (Math.abs(start.y - end.y) > EPS) {
      const mx = mids.length === 1 ? mids[0]!.x : round1((start.x + end.x) / 2);
      mids.splice(0, mids.length, { x: mx, y: start.y }, { x: mx, y: end.y });
    }
    const points = simplifyPoints([start, ...mids, end]).map((p) => ({
      x: round1(p.x),
      y: round1(p.y),
    }));
    const lb = r.labels?.[0];
    for (const p of points) {
      maxX = Math.max(maxX, p.x);
      maxY = Math.max(maxY, p.y);
    }
    if (lb) {
      maxX = Math.max(maxX, round1(lb.x + dx + lb.width));
      maxY = Math.max(maxY, round1(lb.y + dy + lb.height));
    }
    routes[e.id] = {
      points,
      ...(lb
        ? {
            label: {
              x: round1(lb.x + dx),
              y: round1(lb.y + dy),
              width: lb.width,
              height: lb.height,
            },
          }
        : {}),
    };
  }

  return {
    positions,
    routes,
    bounds: {
      width: Math.max(0, round1(maxX - origin)),
      height: Math.max(0, round1(maxY - origin)),
    },
  };
}

export function translateEdgeRoute(
  route: EdgeRoute | undefined,
  dx: number,
  dy: number,
): EdgeRoute | undefined {
  if (!route) return undefined;
  return {
    points: route.points.map((p) => ({ x: round1(p.x + dx), y: round1(p.y + dy) })),
    ...(route.label
      ? {
          label: {
            ...route.label,
            x: round1(route.label.x + dx),
            y: round1(route.label.y + dy),
          },
        }
      : {}),
  };
}

export function routeMatches(
  route: EdgeRoute | undefined,
  sourceX: number,
  sourceY: number,
  targetX: number,
  targetY: number,
): boolean {
  const pts = route?.points;
  if (!Array.isArray(pts) || pts.length < 2) return false;
  const a = pts[0]!;
  const b = pts[pts.length - 1]!;
  return (
    Math.abs(a.x - sourceX) <= ROUTE_TOLERANCE &&
    Math.abs(a.y - sourceY) <= ROUTE_TOLERANCE &&
    Math.abs(b.x - targetX) <= ROUTE_TOLERANCE &&
    Math.abs(b.y - targetY) <= ROUTE_TOLERANCE
  );
}

export function roundedOrthogonalPath(points: readonly LayoutPoint[], radius = 8): string {
  if (!Array.isArray(points) || points.length === 0) return '';
  let d = `M ${points[0]!.x} ${points[0]!.y}`;
  for (let i = 1; i < points.length - 1; i++) {
    const p = points[i - 1]!;
    const c = points[i]!;
    const n = points[i + 1]!;
    const inLen = Math.hypot(c.x - p.x, c.y - p.y);
    const outLen = Math.hypot(n.x - c.x, n.y - c.y);
    const r = Math.min(radius, inLen / 2, outLen / 2);
    if (r <= 0) {
      d += ` L ${c.x} ${c.y}`;
      continue;
    }
    const bx = c.x - ((c.x - p.x) / inLen) * r;
    const by = c.y - ((c.y - p.y) / inLen) * r;
    const ax = c.x + ((n.x - c.x) / outLen) * r;
    const ay = c.y + ((n.y - c.y) / outLen) * r;
    d += ` L ${round1(bx)} ${round1(by)} Q ${c.x} ${c.y} ${round1(ax)} ${round1(ay)}`;
  }
  const last = points[points.length - 1]!;
  if (points.length > 1) d += ` L ${last.x} ${last.y}`;
  return d;
}

interface RectBox {
  readonly id: string;
  readonly x1: number;
  readonly y1: number;
  readonly x2: number;
  readonly y2: number;
}

function boxesOverlap(a: RectBox, b: RectBox): boolean {
  return a.x1 < b.x2 - EPS && b.x1 < a.x2 - EPS && a.y1 < b.y2 - EPS && b.y1 < a.y2 - EPS;
}

function segmentEntersBox(p: LayoutPoint, q: LayoutPoint, b: RectBox): boolean {
  const x1 = Math.min(p.x, q.x);
  const x2 = Math.max(p.x, q.x);
  const y1 = Math.min(p.y, q.y);
  const y2 = Math.max(p.y, q.y);
  if (Math.abs(p.y - q.y) <= EPS) {
    return p.y > b.y1 + EPS && p.y < b.y2 - EPS && x1 < b.x2 - EPS && x2 > b.x1 + EPS;
  }
  if (Math.abs(p.x - q.x) <= EPS) {
    return p.x > b.x1 + EPS && p.x < b.x2 - EPS && y1 < b.y2 - EPS && y2 > b.y1 + EPS;
  }
  return x1 < b.x2 && x2 > b.x1 && y1 < b.y2 && y2 > b.y1;
}

export function checkGenericLayoutOverlap(
  nodes: readonly GenericGraphNodeInput[],
  edges: readonly GenericGraphEdgeInput[],
  layout: GenericLayoutResult,
  measured?: ReadonlyMap<string, NodeGeometry>,
): { readonly issues: readonly string[]; readonly crossings: number } {
  const geometry = resolveGraphGeometry(nodes, measured);
  const issues: string[] = [];
  const boxes: RectBox[] = nodes.map((n) => {
    const g = geometry.get(n.id)!;
    const p = layout.positions[n.id] ?? { x: 0, y: 0 };
    return { id: n.id, x1: p.x, y1: p.y, x2: p.x + g.width, y2: p.y + g.height };
  });
  const boxById = new Map(boxes.map((b) => [b.id, b]));

  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length; j++) {
      if (boxesOverlap(boxes[i]!, boxes[j]!)) {
        issues.push(`节点重叠：${boxes[i]!.id} / ${boxes[j]!.id}`);
      }
    }
  }

  const segs: Array<{
    readonly id: string;
    readonly src: string;
    readonly tgt: string;
    readonly a: LayoutPoint;
    readonly b: LayoutPoint;
    readonly first: boolean;
    readonly last: boolean;
  }> = [];

  for (const e of edges) {
    const pts = layout.routes[e.id]?.points;
    if (!Array.isArray(pts) || pts.length < 2) continue;
    const src = `${e.source}::${e.sourceHandle ?? 'out'}`;
    const tgt = `${e.target}::${e.targetHandle ?? 'in'}`;
    for (let k = 0; k < pts.length - 1; k++) {
      const a = pts[k]!;
      const b = pts[k + 1]!;
      if (Math.abs(a.x - b.x) > EPS && Math.abs(a.y - b.y) > EPS) {
        issues.push(`连线非正交：${e.id}`);
      }
      segs.push({ id: e.id, src, tgt, a, b, first: k === 0, last: k === pts.length - 2 });
    }
  }

  for (const s of segs) {
    for (const b of boxes) {
      if (!segmentEntersBox(s.a, s.b, b)) continue;
      const own = (s.first && b.id === s.src.split('::')[0]) || (s.last && b.id === s.tgt.split('::')[0]);
      if (own) {
        const ownBox = boxById.get(b.id)!;
        const inner: RectBox = {
          id: b.id,
          x1: ownBox.x1 + 16,
          y1: ownBox.y1,
          x2: ownBox.x2 - 16,
          y2: ownBox.y2,
        };
        if (!segmentEntersBox(s.a, s.b, inner)) continue;
      }
      issues.push(`连线穿过节点：${s.id} → ${b.id}`);
    }
  }

  let crossings = 0;
  for (let i = 0; i < segs.length; i++) {
    for (let j = i + 1; j < segs.length; j++) {
      const p = segs[i]!;
      const q = segs[j]!;
      if (p.id === q.id) continue;
      const ph = Math.abs(p.a.y - p.b.y) <= EPS;
      const qh = Math.abs(q.a.y - q.b.y) <= EPS;
      if (ph !== qh) {
        const h = ph ? p : q;
        const v = ph ? q : p;
        const hx1 = Math.min(h.a.x, h.b.x);
        const hx2 = Math.max(h.a.x, h.b.x);
        const vy1 = Math.min(v.a.y, v.b.y);
        const vy2 = Math.max(v.a.y, v.b.y);
        if (v.a.x > hx1 + 1 && v.a.x < hx2 - 1 && h.a.y > vy1 + 1 && h.a.y < vy2 - 1) {
          crossings++;
        }
      }
    }
  }

  return { issues, crossings };
}
