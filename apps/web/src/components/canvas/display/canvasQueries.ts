import type { RemoteStudioClient } from '@nan-studio/client';
import type {
  CanvasDetailTarget,
  CanvasDetailValue,
  CanvasViewScope,
  PlanCanvasSummary,
} from '@nan-studio/protocol';
import { workflowAddress } from '@nan-studio/protocol';
import type { DisplaySidecar as PlanCanvasSidecarState } from './canvasSidecarStore.js';

export function viewScope(state: PlanCanvasSidecarState, showArchived: boolean): CanvasViewScope {
  return {
    showArchived,
    collapsedGroups: (state.groups ?? []).flatMap((g) =>
      state.groupOverrides?.[g.id]?.collapsed && !g.members.some((m) => workflowAddress(m.nodeId))
        ? [{ groupId: g.id, memberIds: g.members.map((m) => m.nodeId) }]
        : [],
    ),
  };
}

export function visibleTargets(summary: PlanCanvasSummary, state: PlanCanvasSidecarState) {
  const targets: CanvasDetailTarget[] = [];
  for (const n of summary.cards) {
    const display = state.workOverrides[n.id];
    // Legacy whole-card collapse flags must not suppress details on visible nodes.
    const base = { nodeId: n.id, detailVersion: n.detailVersion };
    targets.push({ ...base, kind: 'card' });
    // Fork previews use the same source and new branch names as the card.
    if (display?.bodyExpanded && n.kind !== 'branch_fork') targets.push({ ...base, kind: 'body' });
    if (n.workId && n.detailVersion !== '-' && display?.stagesOpen) targets.push({ ...base, kind: 'stages' });
  }
  for (const m of state.materials)
    if (!state.materialOverrides?.[m.id]?.collapsed || ('hasWebPage' in m && m.hasWebPage))
      targets.push({ kind: 'material-body', materialId: m.id });
  return targets;
}

export function areaOf(t: CanvasDetailTarget) {
  return t.kind === 'history' ? JSON.stringify([t.nodeId, t.stageId]) : t.kind;
}

export function keyOf(t: CanvasDetailTarget) {
  return t.kind === 'material-body'
    ? t.materialId
    : t.kind === 'history'
      ? JSON.stringify([t.nodeId, t.kind, t.stageId])
      : JSON.stringify([t.nodeId, t.kind]);
}

export type Region = {
  readonly owner?: string;
  readonly values: ReadonlyMap<string, CanvasDetailValue>;
  readonly pending: ReadonlyMap<
    string,
    { readonly kind: 'loading' } | { readonly kind: 'failed'; readonly retry: () => void }
  >;
};

export class DetailPool {
  private active = new Map<string, CanvasDetailValue>();
  private idle = new Map<string, { value: CanvasDetailValue; bytes: number }>();
  private bytes = 0;
  get stats() {
    return { active: this.active.size, idle: this.idle.size, bytes: this.bytes };
  }
  retain(keys: ReadonlySet<string>) {
    for (const [key, value] of this.active) {
      if (keys.has(key)) continue;
      this.active.delete(key);
      const bytes = new TextEncoder().encode(JSON.stringify(value)).byteLength;
      if (bytes > 16 * 1024 * 1024) continue;
      this.idle.set(key, { value, bytes });
      this.bytes += bytes;
      while (this.idle.size > 120 || this.bytes > 16 * 1024 * 1024) {
        const oldest = this.idle.keys().next().value;
        if (oldest === undefined) break;
        this.bytes -= this.idle.get(oldest)!.bytes;
        this.idle.delete(oldest);
      }
    }
  }
  read(key: string) {
    const entry = this.idle.get(key);
    if (entry) {
      this.bytes -= entry.bytes;
      this.idle.delete(key);
      this.active.set(key, entry.value);
    }
    return this.active.get(key);
  }
  put(key: string, value: CanvasDetailValue) {
    this.read(key);
    this.active.set(key, value);
  }
}

const cardIndexes = new WeakMap<PlanCanvasSummary, ReadonlyMap<string, PlanCanvasSummary['cards'][number]>>();
function cardFor(summary: PlanCanvasSummary, id: string) {
  let index = cardIndexes.get(summary);
  if (!index) {
    index = new Map(summary.cards.map((card) => [card.id, card]));
    cardIndexes.set(summary, index);
  }
  return index.get(id);
}

export function regionOwner(summary: PlanCanvasSummary, id: string) {
  const n = cardFor(summary, id);
  return n && JSON.stringify([summary.version.planId, n.kind, n.workId, n.runId, n.leaseId]);
}

export function detailKey(summary: PlanCanvasSummary, target: CanvasDetailTarget) {
  const card = target.kind === 'material-body' ? undefined : cardFor(summary, target.nodeId);
  return JSON.stringify([
    summary.version.planId,
    card?.workId,
    target.kind === 'material-body'
      ? summary.version.displayRevision
      : (card?.nodeRevision ??
        (target.kind === 'body' || target.detailVersion === '-'
          ? summary.version.planSeq
          : target.detailVersion)),
    target.kind,
    keyOf(target),
    'detailVersion' in target ? target.detailVersion : null,
  ]);
}
export async function readDetails(
  client: Pick<RemoteStudioClient, 'queryPlanCanvasDetails'>,
  summary: PlanCanvasSummary,
  scope: CanvasViewScope,
  targets: CanvasDetailTarget[],
  pool: DetailPool,
  signal: AbortSignal,
) {
  const failures = new Set<string>();
  const missing = Array.from(new Map(targets.map((t) => [detailKey(summary, t), t])))
    .filter(([k]) => !pool.read(k))
    .map(([, t]) => t);
  for (let i = 0; i < missing.length; i += 64) {
    if (signal.aborted) break;
    const batch = missing.slice(i, i + 64);
    const result = await client.queryPlanCanvasDetails(
      summary.plan.id,
      { version: summary.version, scope, targets: batch },
      signal,
    );
    if (signal.aborted) break;
    if (!result.ok) {
      if (result.error.code === 'STALE_VIEW') return null;
      for (const t of batch) failures.add(keyOf(t));
      continue;
    }
    const pending = new Set(batch.map((t) => detailKey(summary, t)));
    for (const row of result.value) {
      if (!pending.delete(detailKey(summary, row.target))) continue;
      if (row.kind === 'loaded') pool.put(detailKey(summary, row.target), row.value);
      else if (row.error.code === 'STALE_VIEW') return null;
      else failures.add(keyOf(row.target));
    }
    for (const t of batch) if (pending.has(detailKey(summary, t))) failures.add(keyOf(t));
  }
  return failures;
}

// A single queue per display scope lets a slow read finish during a burst of events.
export function coalesceRefresh(load: () => Promise<void>) {
  let running = false;
  let dirty = false;
  return async () => {
    dirty = true;
    if (running) return;
    running = true;
    try {
      while (dirty) {
        dirty = false;
        await load();
      }
    } finally {
      running = false;
    }
  };
}

export class SummaryCursor {
  private generation = 0;
  private committed = 0;
  private current?: PlanCanvasSummary;
  constructor(private readonly planId: PlanCanvasSummary['plan']['id']) {}
  begin() {
    return ++this.generation;
  }
  accepts(token: number, next: PlanCanvasSummary) {
    const previous = this.current?.version;
    if (this.current && previous?.planSeq === next.version.planSeq) {
      const versions = new Map(this.current.nodeIndex.map((n) => [n.id, n.detailVersion]));
      for (const entry of next.nodeIndex) {
        const known = versions.get(entry.id);
        if (known !== undefined && Number(entry.detailVersion) < Number(known)) return false;
      }
    }
    return (
      token > this.committed &&
      token <= this.generation &&
      next.plan.id === this.planId &&
      next.version.planId === this.planId &&
      (!previous ||
        (next.version.planSeq >= previous.planSeq &&
          next.version.displayRevision >= previous.displayRevision))
    );
  }
  commit(token: number, next: PlanCanvasSummary) {
    if (!this.accepts(token, next)) return false;
    this.committed = token;
    this.current = next;
    return true;
  }
}
