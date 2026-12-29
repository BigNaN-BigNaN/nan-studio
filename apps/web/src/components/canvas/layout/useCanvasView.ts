import type { RemoteStudioClient } from '@nan-studio/client';
import type {
  CanvasDetailTarget,
  LockSnapshot,
  PlanCanvasSummary,
  PlanId,
  PlanNode,
  PlanNodeId,
  PlanState,
  PlanSummary,
} from '@nan-studio/protocol';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CanvasNode } from '../display/canvasDisplayTypes.js';
import {
  areaOf,
  coalesceRefresh,
  DetailPool,
  detailKey,
  keyOf,
  type Region,
  readDetails,
  regionOwner,
  SummaryCursor,
  viewScope,
  visibleTargets,
} from '../display/canvasQueries.js';
import type {
  DisplaySnapshot as PlanCanvasSidecarSnapshot,
  DisplaySidecar as PlanCanvasSidecarState,
} from '../display/canvasSidecarStore.js';
import { loadCanvasSidecar, loadPlanCanvasSidecarSnapshotFromServer } from '../display/canvasSidecarStore.js';
import { pendingDisplay } from '../display/sidecarSaveQueue.js';

type Details = ReadonlyMap<string, Region>;
export function projectCanvasPlan(
  summary: PlanCanvasSummary,
  details: Details,
  meta: PlanSummary | undefined,
  locks: LockSnapshot | null,
) {
  const waits = new Map<PlanNodeId, Pick<PlanNode, 'lockWaitBucket' | 'lockWaitOwnerKey'>>();
  for (const queue of Object.values(locks?.buckets ?? {})) {
    for (const row of queue.waiters) {
      const part = row.participant?.target;
      if (part?.kind === 'plan_node' && part.planId === summary.plan.id)
        waits.set(part.planNodeId, { lockWaitBucket: queue.bucket, lockWaitOwnerKey: row.ownerKey });
    }
  }
  const cards = new Map(summary.cards.map((n) => [n.id, n]));
  const nodes = summary.nodeIndex.map((entry): CanvasNode => {
    const card = cards.get(entry.id);
    const data = details.get(entry.id)?.values;
    const body = data?.get('body');
    const extra = data?.get('card');
    return {
      ...entry,
      ...waits.get(entry.id),
      ...(card?.mergeStatus !== undefined && { mergeStatus: card.mergeStatus }),
      ...(card?.workStatus !== undefined && { workStatus: card.workStatus }),
      ...(card?.stepProgress !== undefined && { stepProgress: card.stepProgress }),
      ...(body?.kind === 'body' ? body : {}),
      kind: entry.kind,
      ...(extra?.kind === 'card'
        ? { branchName: extra.branchName, baseBranch: extra.baseBranch, targetBranch: extra.targetBranch }
        : {}),
    };
  });
  return {
    ...meta,
    ...summary.plan,
    lastSeq: summary.version.planSeq,
    repairs: summary.plan.repairs ?? [],
    workIds: summary.nodeIndex.flatMap((n) => (n.workId ? [n.workId] : [])),
    brief: { title: summary.plan.title },
    nodes,
    edges: summary.edges.flatMap((e) =>
      e.edgeId && e.edgeKind && e.from.kind === 'node' && e.to.kind === 'node'
        ? [{ id: e.edgeId, kind: e.edgeKind, from: e.from.id, to: e.to.id, draft: e.pattern === 'dashed' }]
        : [],
    ),
  };
}

// Keep user-facing aliases out of the execution plan and its historical records.
function withCanvasTitles<T extends { readonly nodes: readonly { id: string; title: string }[] }>(
  plan: T,
  titles: ReadonlyMap<string, string>,
): T {
  if (!titles.size) return plan;
  return {
    ...plan,
    nodes: plan.nodes.map((node) => {
      const title = titles.get(node.id);
      return title ? { ...node, title } : node;
    }),
  };
}

export function useCanvasView(
  client: RemoteStudioClient,
  id: PlanId | null,
  archived: boolean,
  meta: PlanSummary | undefined,
  inspect: boolean,
  locks: LockSnapshot | null,
) {
  const [boot, setBoot] = useState<{
    initial: PlanCanvasSidecarSnapshot;
    pool: DetailPool;
    cursor: SummaryCursor;
    id: PlanId;
  }>();
  const [local, setLocal] = useState<PlanCanvasSidecarState>();
  const [view, setView] = useState<{ summary: PlanCanvasSummary; scopeKey: string }>();
  const [inspectError, setInspectError] = useState(false);
  const [error, setError] = useState(false);
  const [epoch, refresh] = useState(0);
  const [restart, reset] = useState(0);
  const [ready, setReady] = useState<DetailPool>();
  const requestRefresh = useRef<(() => void) | undefined>(undefined);
  const failedKeys = useRef(new Set<string>());
  const [loadedRegions, setRegions] = useState<Details>(new Map());
  const [full, setFull] = useState<PlanState>();
  const stale = useRef(0);
  const preparedView = useRef<string | null>(null);
  const repeat = useCallback(() => {
    stale.current = 0;

    refresh((n) => n + 1);
  }, []);
  useEffect(() => {
    void restart;
    preparedView.current = null;
    stale.current = 0;
    setBoot(undefined);
    setLocal(undefined);
    setView(undefined);
    failedKeys.current.clear();
    setRegions(new Map());
    setError(false);
    if (!id) return;
    let live = true;
    void loadPlanCanvasSidecarSnapshotFromServer(client, id, { strict: true })
      .then((initial) => {
        if (!live) return;
        setLocal(pendingDisplay(id, initial.state));
        setBoot({ initial, id, cursor: new SummaryCursor(id), pool: new DetailPool() });
      })
      .catch(() => {
        if (!live) return;
        const fallback = loadCanvasSidecar(id);
        if (
          fallback.viewport ||
          fallback.groups?.length ||
          Object.keys(fallback.workOverrides).length ||
          fallback.materials.length
        ) {
          setLocal(pendingDisplay(id, fallback));
          setBoot({
            initial: { state: fallback, revision: 0 },
            id,
            cursor: new SummaryCursor(id),
            pool: new DetailPool(),
          });
        } else setError(true);
      });
    return () => {
      live = false;
    };
  }, [client, id, restart]);
  useEffect(() => {
    if (!id) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const changed = () => {
      timer ??= setTimeout(() => {
        timer = undefined;
        refresh((n) => n + 1);
      }, 80);
    };
    const off = (['plans', 'works', 'runs', 'leases'] as const).map((k) => client.subscribeList(k, changed));
    return () => {
      clearTimeout(timer);
      for (const stop of off) stop();
    };
  }, [client, id]);
  // Never replace the new undo revision with an older in-flight inspection.
  const inspectVersion = useRef(0);
  const refreshDetails = useCallback(async () => {
    if (!id || !inspect) return;
    const version = ++inspectVersion.current;
    const result = await client.getPlan(id);
    if (version !== inspectVersion.current) return;
    if (result.ok) {
      setFull((existing) =>
        existing?.id === id && existing.lastSeq > result.value.lastSeq ? existing : result.value,
      );
      setInspectError(false);
    } else setInspectError(true);
  }, [client, id, inspect]);
  useEffect(() => {
    setInspectError(false);
    void epoch;
    void refreshDetails();
    return () => {
      inspectVersion.current++;
    };
  }, [epoch, refreshDetails]);
  useEffect(() => {
    if (!inspect) setFull(undefined);
  }, [inspect]);
  const scopeKey = local ? JSON.stringify(viewScope(local, archived)) : '';
  const preparing = useRef<AbortController | undefined>(undefined);
  useEffect(() => {
    if (!id || !scopeKey || boot?.id !== id) return;
    const controller = new AbortController();
    const scope = JSON.parse(scopeKey);
    const load = coalesceRefresh(async () => {
      if (controller.signal.aborted) return;
      const token = boot.cursor.begin();
      try {
        const result = await client.queryPlanCanvasSummary(id, scope, controller.signal);
        if (controller.signal.aborted) return;
        if (!result.ok) {
          setError(true);
          return;
        }
        if (!boot.cursor.commit(token, result.value)) return;
        setError(false);
        setView({ summary: result.value, scopeKey });
      } catch {
        if (!controller.signal.aborted) setError(true);
      }
    });
    requestRefresh.current = load;
    if (preparedView.current !== scopeKey) void load();
    preparedView.current = null;
    return () => {
      requestRefresh.current = undefined;
      controller.abort();
      preparing.current?.abort();
    };
  }, [client, id, scopeKey, boot]);
  useEffect(() => {
    if (epoch) requestRefresh.current?.();
  }, [epoch]);
  const summary = view?.summary;
  // The new summary renders once before its detail effect runs. Do not show
  // another work's last result on that frame when a node is retried.
  const regions = useMemo(() => {
    if (!summary) return loadedRegions;
    let filtered: Map<string, Region> | undefined;
    for (const [id, region] of loadedRegions) {
      if (region.owner && region.owner !== regionOwner(summary, id)) {
        filtered ??= new Map(loadedRegions);
        filtered.delete(id);
      }
    }
    return filtered ?? loadedRegions;
  }, [summary, loadedRegions]);
  const demand = useMemo(
    () => (summary && local ? JSON.stringify(visibleTargets(summary, local)) : ''),
    [summary, local],
  );
  useEffect(() => {
    if (!summary || !boot || boot.id !== id || view?.scopeKey !== scopeKey) return;
    const pool = boot.pool;
    const snapshot = summary;
    const controller = new AbortController();
    const targets: CanvasDetailTarget[] = JSON.parse(demand);
    const keys = new Set<string>();
    const failures = new Set<string>();
    const cacheFailures = failedKeys.current;
    for (const target of targets) {
      const key = detailKey(summary, target);
      keys.add(key);
      if (cacheFailures.has(key)) failures.add(keyOf(target));
    }
    for (const key of cacheFailures) if (!keys.has(key)) cacheFailures.delete(key);
    const publish = () => {
      const next = new Map<string, Region>();
      for (const target of targets) {
        const key = detailKey(summary, target);
        keys.add(key);
        const value = pool.read(key);
        const id = target.kind === 'material-body' ? target.materialId : target.nodeId;
        const prev = next.get(id);
        const values = new Map(prev?.values);
        const pending = new Map(prev?.pending);
        const area = areaOf(target);
        if (value) values.set(area, value);
        else if (failures.has(keyOf(target)))
          pending.set(area, {
            kind: 'failed',
            retry: () => {
              if (controller.signal.aborted || !failures.delete(keyOf(target))) return;
              cacheFailures.delete(key);
              publish();
              void load([target]);
            },
          });
        else pending.set(area, { kind: 'loading' });
        const owner = target.kind === 'material-body' ? undefined : regionOwner(snapshot, id);
        next.set(id, { values, pending, ...(owner ? { owner } : {}) });
      }
      pool.retain(keys);
      // Display the last successful content during revalidation only. Never
      // cache it under the new revision, or carry it into a retry's new work.
      setRegions((previous) => {
        const displayed = new Map(next);
        for (const [id, region] of next) {
          const old = previous.get(id);
          if (!region.pending.size || !region.owner || old?.owner !== region.owner) continue;
          const values = new Map(region.values);
          const pending = new Map(region.pending);
          for (const [area, state] of region.pending) {
            const value = old.values.get(area);
            if (state.kind !== 'loading' || !value) continue;
            values.set(area, value);
            pending.delete(area);
          }
          displayed.set(id, { ...region, values, pending });
        }
        return displayed;
      });
    };
    async function load(batch: CanvasDetailTarget[]) {
      const failed = await readDetails(
        client,
        snapshot,
        JSON.parse(scopeKey),
        batch,
        pool,
        controller.signal,
      ).catch(() => new Set(batch.map(keyOf)));
      if (controller.signal.aborted) return;
      if (!failed && stale.current++ < 2) {
        refresh((n) => n + 1);
        return;
      }
      if (failed) stale.current = 0;
      for (const k of failed ?? batch.map(keyOf)) failures.add(k);
      for (const target of batch) {
        if (failures.has(keyOf(target))) cacheFailures.add(detailKey(snapshot, target));
      }
      publish();
      setReady(pool);
    }
    const missing = targets.filter((t) => !failures.has(keyOf(t)) && !pool.read(detailKey(summary, t)));
    publish();
    if (missing.length) void load(missing);
    else setReady(pool);
    return () => controller.abort();
  }, [client, id, summary, boot, scopeKey, demand, view?.scopeKey]);
  const titles = useMemo(
    () =>
      new Map(
        Object.entries(local?.workOverrides ?? {}).flatMap(([key, entry]) =>
          entry.displayTitle ? [[key, entry.displayTitle] as const] : [],
        ),
      ),
    [local?.workOverrides],
  );
  const projected = useMemo(
    () =>
      summary && summary.plan.id === id
        ? withCanvasTitles(projectCanvasPlan(summary, regions, meta, locks), titles)
        : null,
    [summary, regions, meta, id, locks, titles],
  );
  const inspected = useMemo(
    () => (inspect && full?.id === id && full ? withCanvasTitles(full, titles) : undefined),
    [inspect, full, id, titles],
  );

  const prepareGroup = useCallback(
    async (next: PlanCanvasSidecarState) => {
      if (!id || !boot || !local) return false;
      preparing.current?.abort();
      const request = new AbortController();
      preparing.current = request;
      const scope = viewScope(next, archived);
      const token = boot.cursor.begin();
      const retained = new Set(scope.collapsedGroups.map((g) => g.groupId));
      const members = viewScope(local, archived)
        .collapsedGroups.filter((g) => !retained.has(g.groupId))
        .flatMap((g) => g.memberIds);
      try {
        const response = await client.queryPlanCanvasSummary(id, scope, request.signal);
        if (request.signal.aborted || !response.ok) return false;
        const fresh = response.value;
        const live = new Set(fresh.cards.map((n) => n.id));
        const indexed = new Set(fresh.nodeIndex.map((n) => n.id));
        const previous = new Set(summary?.nodeIndex.map((n) => n.id));
        if (
          !boot.cursor.accepts(token, fresh) ||
          !members.some((m) => live.has(m)) ||
          members.some((m) => !indexed.has(m) && previous.has(m))
        )
          return false;
        const existing = new Set(summary?.cards.map((n) => n.id));
        const targets = visibleTargets(fresh, next).filter((t) => 'nodeId' in t && !existing.has(t.nodeId));
        const prepared = new DetailPool();
        const failed = await readDetails(client, fresh, scope, targets, prepared, request.signal);
        if (request.signal.aborted || !failed || failed.size || !boot.cursor.accepts(token, fresh))
          return false;
        return () => {
          if (request.signal.aborted || !boot.cursor.commit(token, fresh)) return false;
          for (const t of targets) {
            const k = detailKey(fresh, t);
            const data = prepared.read(k);
            if (data) boot.pool.put(k, data);
          }
          preparedView.current = JSON.stringify(scope);
          setView({ summary: fresh, scopeKey: JSON.stringify(scope) });
          return true;
        };
      } catch {
        return false;
      }
    },
    [client, id, archived, boot, summary, local],
  );
  // Refresh selected material versions before a command takes its immutable reference.
  const readMaterials = useCallback(
    async (state: PlanCanvasSidecarState, revision: number, ids: readonly string[]) => {
      if (!id || !summary || !boot || !ids.length) return state;
      const scope = viewScope(state, archived);
      const current = { ...summary, version: { ...summary.version, displayRevision: revision } };
      const requested = new Set(ids);
      const targets = state.materials.flatMap((m) =>
        requested.has(m.id) ? [{ kind: 'material-body' as const, materialId: m.id }] : [],
      );
      const pool = new DetailPool();
      const failures = await readDetails(client, current, scope, targets, pool, new AbortController().signal);
      if (!failures || failures.size) throw Error('素材已更新，请重试');
      const materials = state.materials.map((m) => {
        if (!requested.has(m.id)) return m;
        const key = detailKey(current, { kind: 'material-body', materialId: m.id });
        const content = pool.read(key);
        if (content?.kind !== 'material-body') throw Error('素材读取失败，请重试');
        return content.material;
      });
      setView((view) => (view?.summary === summary ? { ...view, summary: current } : view));
      for (const target of targets) {
        const key = detailKey(current, target);
        const data = pool.read(key);
        if (data) boot.pool.put(key, data);
      }
      return { ...state, materials };
    },
    [client, id, archived, summary, boot],
  );
  const session = useMemo(
    () =>
      boot && summary
        ? {
            initial: boot.initial,
            readMaterials,
            prepareGroup,
            summary,
            regions,
            update: setLocal,
            pending: scopeKey !== view?.scopeKey,
            error,
            retry: repeat,
          }
        : undefined,
    [prepareGroup, readMaterials, boot, summary, regions, scopeKey, view, error, repeat],
  );
  return {
    inspectError,
    full: inspected,
    refreshDetails,
    materials: local?.materials,
    titles,
    projected,
    plan: boot && ready === boot.pool ? (inspected ?? projected) : null,
    session,
    error,
    retry: () => (boot ? repeat() : reset((n) => n + 1)),
  };
}
export type CanvasSession = NonNullable<ReturnType<typeof useCanvasView>['session']>;
