import {
  createEmptyCanvasSidecar,
  normalizeCanvasDisplayState,
  normalizeCanvasPoint,
} from '@nan-studio/protocol';
import { moveMembers } from '../layout/canvasGroups.js';
import type {
  DisplaySnapshot as PlanCanvasSidecarSnapshot,
  DisplaySidecar as PlanCanvasSidecarState,
} from './canvasSidecarStore.js';
import {
  loadCanvasSidecar,
  loadPlanCanvasSidecarSnapshotFromServer,
  mergeSidecarStatesOnConflict,
  type PlanCanvasSidecarClient,
  saveCanvasSidecar,
  savePlanCanvasSidecarToServer,
} from './canvasSidecarStore.js';

type State = PlanCanvasSidecarState;
const RETRY_MS = 5000;

// Persist only presentation deltas. Material content still requires server confirmation.
function points(items: readonly { id: string; x: number; y: number }[]) {
  return items.map(({ id, x, y }) => ({ id, x, y }));
}

function display(state: State) {
  return {
    ...state,
    strokes: [],
    annotations: [],
    materials: points(state.materials),
    annotationPoints: points(state.annotations ?? []),
  };
}

function readDisplay(value: unknown) {
  if (!value || typeof value !== 'object' || !('materials' in value) || !Array.isArray(value.materials))
    throw Error('invalid snapshot');
  const readPoints = (items: unknown[]) =>
    items.flatMap((item: unknown) => {
      const point = normalizeCanvasPoint(item);
      return point && item && typeof item === 'object' && 'id' in item && typeof item.id === 'string'
        ? [{ id: item.id, ...point }]
        : [];
    });
  return {
    ...display(createEmptyCanvasSidecar()),
    ...normalizeCanvasDisplayState(value),
    materials: readPoints(value.materials),
    annotationPoints:
      'annotationPoints' in value && Array.isArray(value.annotationPoints)
        ? readPoints(value.annotationPoints)
        : [],
  };
}

function replay(base: ReturnType<typeof display>, local: ReturnType<typeof display>, remote: State): State {
  function moved(before: ReturnType<typeof points>, after: ReturnType<typeof points>) {
    const oldById = new Map(before.map((m) => [m.id, m]));
    const changed = new Map<string, Point>();
    for (const { id, x, y } of after) {
      const old = oldById.get(id);
      if (old && (x !== old.x || y !== old.y)) changed.set(id, { x, y });
    }
    return changed;
  }

  const merged = mergeSidecarStatesOnConflict({
    base: { ...base, materials: [] },
    local: { ...local, materials: [] },
    remote,
  });
  return applyCanvasDrag(merged, {
    positions: {},
    materials: moved(base.materials, local.materials),
    annotations: moved(base.annotationPoints, local.annotationPoints),
  });
}

export function migrateCanvasPositions(state: State, raw: unknown, ids: ReadonlySet<string>): State {
  if (!raw || typeof raw !== 'object') return state;
  const workOverrides = { ...state.workOverrides };
  for (const [id, value] of Object.entries(raw)) {
    const position = normalizeCanvasPoint(value);
    if (ids.has(id) && position && !workOverrides[id]?.position)
      workOverrides[id] = {
        ...workOverrides[id],
        position,
      };
  }
  return { ...state, workOverrides };
}

type Point = NonNullable<State['workOverrides'][string]['position']>;
export function applyCanvasDrag(
  state: State,
  updates: {
    readonly frames?: ReadonlySet<string>;
    readonly positions: Readonly<Record<string, Point>>;
    readonly materials: ReadonlyMap<string, Point>;
    readonly annotations: ReadonlyMap<string, Point>;
  },
): State {
  const workOverrides = { ...state.workOverrides };
  for (const [id, position] of Object.entries(updates.positions)) {
    workOverrides[id] = {
      ...workOverrides[id],
      position,
      ...(updates.frames?.has(id) ? { flatPosition: true } : {}),
    };
  }
  const move = <T extends { id: string }>(items: readonly T[], positions: ReadonlyMap<string, Point>) =>
    !positions.size
      ? items
      : items.map((item) => {
          const next = positions.get(item.id);
          return next ? { ...item, ...next } : item;
        });
  return {
    ...moveMembers(state, updates.positions),
    workOverrides,
    materials: move(state.materials, updates.materials),
    ...(state.annotations ? { annotations: move(state.annotations, updates.annotations) } : {}),
  };
}

export function sidecarEdit(base: State, local: State): SidecarChange {
  const project = (remote: State) => mergeSidecarStatesOnConflict({ base, local, remote });
  if (
    base.materials.length === local.materials.length &&
    base.strokes === local.strokes &&
    base.annotations === local.annotations &&
    base.materials.every((m, i) => m.id === local.materials[i]?.id && m.title === local.materials[i]?.title)
  )
    return { displayOnly: true, project };
  // A group drag can include annotations. Only retain the presentation part
  // if the server rejects the combined edit.
  const before = display(base);
  const next = display(local);
  if (JSON.stringify(before) === JSON.stringify(next)) return { project };
  return { project, displayProject: (remote) => replay(before, next, remote) };
}

export interface SidecarChange {
  readonly displayOnly?: boolean;
  readonly displayProject?: (state: State) => State;
  readonly viewportOnly?: boolean;
  readonly migration?: boolean;
  readonly project: (state: State) => State;
  readonly prepare?: (state: State) => Promise<State>;
}

interface Pending {
  readonly change: SidecarChange;
  readonly finish: (saved: boolean) => void;
}

export function pendingDisplay(planId: string, state: State) {
  try {
    const raw = window.localStorage.getItem('nan-studio:canvas-pending:' + planId);
    if (raw) {
      const record = JSON.parse(raw);
      return replay(readDisplay(record.base), readDisplay(record.local), state);
    }
  } catch {
    return state;
  }
  return state;
}

// Confirmed snapshots are kept separate from optimistic projections.
export class SidecarSaveQueue {
  private timer: ReturnType<typeof setTimeout> | undefined;
  private retry: SidecarChange | undefined;
  private base: State | undefined;
  private legacy: string | null = null;
  private journal: string | null = null;

  private get key() {
    return `nan-studio:canvas-pending:${this.options.planId}`;
  }
  private get legacyKey() {
    return `nan-studio:canvas-pos:${this.options.planId}`;
  }

  // Without a baseline even an untouched sibling shifts on reopen when ELK
  // measures a folded or streaming neighbor. Corrections must also respect remote drags.
  rememberLayout(
    state: State,
    positions: Readonly<Record<string, { readonly x: number; readonly y: number }>>,
    mode: 'initial' | 'failure' = 'initial',
  ) {
    const writable = (point: Point | undefined) => (mode === 'initial' ? !point : point?.automatic);
    const entries = Object.entries(positions).filter(([id]) => writable(state.workOverrides[id]?.position));
    if (!entries.length) return state;
    const project = (snapshot: State) => {
      const workOverrides = { ...snapshot.workOverrides };
      for (const [id, value] of entries) {
        const point = normalizeCanvasPoint(value);
        if (point && writable(workOverrides[id]?.position))
          workOverrides[id] = { ...workOverrides[id], position: { ...point, automatic: true } };
      }
      return { ...snapshot, workOverrides };
    };
    void this.enqueue({ displayOnly: true, project });
    this.schedule();
    return project(state);
  }

  move(viewport: NonNullable<State['viewport']>) {
    const last = this.pending.at(-1);
    const change: SidecarChange = {
      viewportOnly: true,
      displayOnly: true,
      project: (state) => ({ ...state, viewport }),
    };
    if (last?.change.viewportOnly && !this.running)
      this.pending[this.pending.length - 1] = { change, finish: last.finish };
    else void this.enqueue(change);
    this.schedule();
  }

  schedule(delayMs = 300) {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.flush(), delayMs);
  }

  leave() {
    this.checkpoint();
    return this.flush();
  }

  private checkpoint() {
    if (!this.base || typeof window === 'undefined') return;
    try {
      const projected = this.pending.reduce(
        (next, { change }) =>
          change.displayOnly ? change.project(next) : (change.displayProject?.(next) ?? next),
        this.retry?.project(this.base) ?? this.base,
      );
      if (window.localStorage.getItem(this.key) !== this.journal) return;
      if (projected === this.base) {
        window.localStorage.removeItem(this.key);
        this.journal = null;
      } else {
        this.journal = JSON.stringify({ base: display(this.base), local: display(projected) });
        window.localStorage.setItem(this.key, this.journal);
      }
    } catch {
      // Storage may be disabled. The queue still flushes to the server.
    }
  }

  private pending: Pending[] = [];
  private running: Promise<PlanCanvasSidecarSnapshot | null> | undefined;

  constructor(
    private readonly options: {
      readonly nodeIds?: ReadonlySet<string>;
      readonly client: PlanCanvasSidecarClient;
      readonly planId: string;
      readonly initial: Promise<PlanCanvasSidecarSnapshot>;
      readonly publish: (state: State) => void;
      readonly report: (message: string) => void;
    },
  ) {
    this.base = loadCanvasSidecar(options.planId);
    if (typeof window !== 'undefined') {
      try {
        this.legacy = window.localStorage.getItem(this.legacyKey);
        this.journal = window.localStorage.getItem(this.key);
        if (this.journal) {
          const record: unknown = JSON.parse(this.journal);
          if (!record || typeof record !== 'object' || !('base' in record) || !('local' in record))
            throw Error('invalid journal');
          const base = readDisplay(record.base);
          const local = readDisplay(record.local);
          this.retry = { displayOnly: true, project: (remote) => replay(base, local, remote) };
        }
      } catch {
        this.journal = null;
      }
    }
    this.confirmed = options.initial.then((snapshot) => {
      this.revision = snapshot.revision;
      this.base = snapshot.state;
      if (this.legacy && options.nodeIds) {
        try {
          const raw: unknown = JSON.parse(this.legacy);
          const ids = options.nodeIds;
          this.pending.unshift({
            change: {
              migration: true,
              displayOnly: true,
              project: (state) => migrateCanvasPositions(state, raw, ids),
            },
            finish: () => {},
          });
        } catch {
          this.legacy = null;
        }
      }
      this.publish(snapshot.state);
      if (!this.running && (this.retry || this.legacy)) this.schedule();
      return snapshot;
    });
  }

  private confirmed: Promise<PlanCanvasSidecarSnapshot>;
  revision = 0;

  enqueue(change: SidecarChange): Promise<boolean> {
    return new Promise((finish) => this.pending.push({ change, finish }));
  }

  private publish(state: State) {
    const projected = this.pending.reduce((next, { change }) => {
      try {
        return change.project(next);
      } catch {
        // The pending change will report its error when it reaches persistence.
        return next;
      }
    }, this.retry?.project(state) ?? state);
    this.options.publish(projected);
  }

  async reload({ requireSaved = false } = {}) {
    if (!(await this.flush()) && requireSaved) return null;
    const snapshot = await loadPlanCanvasSidecarSnapshotFromServer(this.options.client, this.options.planId, {
      strict: true,
    });
    if (!(await this.flush()) && requireSaved) return null;
    if (this.revision > snapshot.revision) return this.confirmed;
    this.confirmed = Promise.resolve(snapshot);
    this.revision = snapshot.revision;
    saveCanvasSidecar(this.options.planId, snapshot.state);
    this.base = snapshot.state;
    this.publish(snapshot.state);
    return snapshot;
  }

  flush(): Promise<PlanCanvasSidecarSnapshot | null> {
    clearTimeout(this.timer);
    this.timer = undefined;
    if (this.running) return this.running;
    this.running = this.drain().finally(() => {
      this.running = undefined;
      return this.pending.length > 0 && this.timer === undefined ? this.flush() : undefined;
    });
    return this.running;
  }

  private async drain() {
    const { client, planId, report } = this.options;
    let confirmed = await this.confirmed;
    let failed = false;
    while (this.timer === undefined && (this.pending.length > 0 || (!failed && this.retry))) {
      if (this.retry && !this.pending[0]?.change.prepare) {
        this.pending.unshift({ change: this.retry, finish: () => {} });
        this.retry = undefined;
      }
      const first = this.pending[0]!;
      const nextPrepared = this.pending.findIndex(({ change }) => change.prepare !== undefined);
      const count = first.change.prepare ? 1 : nextPrepared < 0 ? this.pending.length : nextPrepared;
      const batch = this.pending.slice(0, count);
      const apply = (state: State) =>
        first.change.prepare?.(state) ??
        Promise.resolve(batch.reduce((next, entry) => entry.change.project(next), state));
      const save = (state: State) =>
        savePlanCanvasSidecarToServer(client, planId, state, {
          expectedRevision: confirmed.revision,
          base: confirmed.state,
          cache: false,
        });
      let saved = false;
      // An edit that cannot be applied, or that the server refuses, would fail again.
      let refused = true;
      try {
        let state = await apply(confirmed.state);
        refused = false;
        let result = await save(state);
        if (!result.ok && result.conflict) {
          const previous = confirmed.state;
          confirmed = await loadPlanCanvasSidecarSnapshotFromServer(client, planId, { strict: true });
          if (
            previous.groups?.some(
              (g) =>
                !confirmed.state.groups?.some((n) => n.id === g.id) &&
                state.groups?.some((n) => n.id === g.id && JSON.stringify(n) !== JSON.stringify(g)),
            )
          )
            this.options.report('远端已解散分组，已同步最新画布');
          refused = true;
          state = await apply(confirmed.state);
          refused = false;
          result = await save(state);
        }
        if (!result.ok) {
          refused = !result.transient;
          throw Error(result.message);
        }
        confirmed = { state, revision: result.revision ?? confirmed.revision };
        saved = true;
        if (batch.some((entry) => entry.change.migration) && this.legacy && typeof window !== 'undefined') {
          try {
            if (window.localStorage.getItem(this.legacyKey) === this.legacy)
              window.localStorage.removeItem(this.legacyKey);
            this.legacy = null;
          } catch {
            // A later migration also checks for confirmed remote positions.
          }
        }
      } catch (error) {
        failed = true;
        const keepContent = !refused;
        const edits: SidecarChange[] = batch.flatMap(({ change }) =>
          change.displayOnly || (keepContent && !change.prepare)
            ? [change]
            : change.displayProject
              ? [{ project: change.displayProject }]
              : [],
        );
        if (edits.length) {
          this.retry = {
            displayOnly: edits.every((e) => e.displayOnly),
            migration: edits.some((e) => e.migration),
            project: (state) => edits.reduce((next, edit) => edit.project(next), state),
            displayProject: (state) =>
              edits.reduce(
                (next, edit) =>
                  edit.displayOnly ? edit.project(next) : (edit.displayProject?.(next) ?? next),
                state,
              ),
          };
        }
        if (keepContent && this.retry) this.schedule(RETRY_MS);
        report(error instanceof Error ? error.message : '保存画布失败');
      }
      this.confirmed = Promise.resolve(confirmed);
      this.revision = confirmed.revision;
      this.pending.splice(0, count);
      this.base = confirmed.state;
      this.checkpoint();
      saveCanvasSidecar(planId, confirmed.state);
      this.publish(confirmed.state);
      for (const entry of batch) entry.finish(saved);
    }
    return failed ? null : confirmed;
  }
}
