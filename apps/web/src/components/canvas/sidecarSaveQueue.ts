import type { PlanCanvasSidecarSnapshot, PlanCanvasSidecarState } from '@nan-studio/protocol';
import {
  loadPlanCanvasSidecarSnapshotFromServer,
  type PlanCanvasSidecarClient,
  saveCanvasSidecar,
  savePlanCanvasSidecarToServer,
} from './canvasSidecarStore.js';

type State = PlanCanvasSidecarState;

export interface SidecarChange {
  readonly project: (state: State) => State;
  readonly prepare?: (state: State) => Promise<State>;
}

interface Pending {
  readonly change: SidecarChange;
  readonly finish: (saved: boolean) => void;
}

// Confirmed snapshots are kept separate from optimistic projections.
export class SidecarSaveQueue {
  private pending: Pending[] = [];
  private running: Promise<PlanCanvasSidecarSnapshot | null> | undefined;

  constructor(
    private readonly options: {
      readonly client: PlanCanvasSidecarClient;
      readonly planId: string;
      readonly initial: Promise<PlanCanvasSidecarSnapshot>;
      readonly publish: (state: State) => void;
      readonly report: (message: string) => void;
    },
  ) {
    this.confirmed = options.initial.then((snapshot) => {
      this.revision = snapshot.revision;
      this.publish(snapshot.state);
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
    }, state);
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
    this.publish(snapshot.state);
    return snapshot;
  }

  flush(): Promise<PlanCanvasSidecarSnapshot | null> {
    if (this.running) return this.running;
    this.running = this.drain().finally(() => {
      this.running = undefined;
      return this.pending.length > 0 ? this.flush() : undefined;
    });
    return this.running;
  }

  private async drain() {
    const { client, planId, report } = this.options;
    let confirmed = await this.confirmed;
    let failed = false;
    while (this.pending.length > 0) {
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
          cache: false,
        });
      let saved = false;
      try {
        let state = await apply(confirmed.state);
        let result = await save(state);
        if (!result.ok && result.conflict) {
          confirmed = await loadPlanCanvasSidecarSnapshotFromServer(client, planId, { strict: true });
          state = await apply(confirmed.state);
          result = await save(state);
        }
        if (!result.ok) throw Error(result.message);
        confirmed = { state, revision: result.revision ?? confirmed.revision };
        saved = true;
      } catch (error) {
        failed = true;
        report(error instanceof Error ? error.message : '保存画布失败');
      }
      this.confirmed = Promise.resolve(confirmed);
      this.revision = confirmed.revision;
      this.pending.splice(0, count);
      saveCanvasSidecar(planId, confirmed.state);
      this.publish(confirmed.state);
      for (const entry of batch) entry.finish(saved);
    }
    return failed ? null : confirmed;
  }
}
