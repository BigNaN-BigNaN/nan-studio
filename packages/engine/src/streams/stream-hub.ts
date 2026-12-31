import type { LogRef, StreamFrame, TurnId, Unsubscribe } from '@nan-studio/protocol';
import type { Clock, StreamSink, StreamStore, Timer } from '../ports/index.js';

interface ActiveTurnStream {
  readonly turnId: TurnId;
  nextOffset: number;
  pending: StreamFrame[];
  cancelTimer: (() => void) | null;
  flushing: Promise<void> | null;
}

export class StreamHub {
  private stopping = false;
  private readonly turns = new Map<TurnId, ActiveTurnStream>();
  private readonly subscribers = new Map<TurnId, Set<(frames: readonly StreamFrame[]) => void>>();

  constructor(
    private readonly store: StreamStore,
    private readonly clock: Clock,
    private readonly timer: Timer,
    private readonly windowMs = 24,
  ) {}

  createSink(turnId: TurnId): StreamSink {
    if (this.stopping) return { write: () => {} };
    let entry = this.turns.get(turnId);
    if (!entry) {
      entry = { turnId, nextOffset: 0, pending: [], cancelTimer: null, flushing: null };
      this.turns.set(turnId, entry);
    }
    return {
      write: (kind, data) => {
        const current = this.turns.get(turnId);
        if (!current || this.stopping) return;
        const frame: StreamFrame = {
          turnId,
          offset: current.nextOffset++,
          atMs: this.clock.nowMs(),
          kind,
          data,
        };
        current.pending.push(frame);
        if (!current.cancelTimer) {
          current.cancelTimer = this.timer.schedule(this.windowMs, () => {
            current.cancelTimer = null;
            this.flush(turnId).catch((cause) => console.error(`[stream:${turnId}] flush failed:`, cause));
          });
        }
      },
    };
  }

  async flush(turnId: TurnId): Promise<void> {
    const entry = this.turns.get(turnId);
    if (!entry) return;
    if (entry.cancelTimer) {
      entry.cancelTimer();
      entry.cancelTimer = null;
    }
    if (entry.flushing) {
      await entry.flushing;
    }
    if (entry.pending.length === 0) return;

    const batch = entry.pending;
    entry.pending = [];
    const p = (async () => {
      await this.store.append(turnId, batch);
      const subs = this.subscribers.get(turnId);
      if (subs) {
        for (const fn of subs) fn(batch);
      }
    })();
    entry.flushing = p;
    try {
      await p;
    } finally {
      if (entry.flushing === p) entry.flushing = null;
    }
  }

  async shutdown(): Promise<void> {
    this.stopping = true;
    const flushed = await Promise.allSettled([...this.turns.keys()].map((id) => this.flush(id)));
    this.turns.clear();
    this.subscribers.clear();
    for (const result of flushed) if (result.status === 'rejected') throw result.reason;
  }

  async close(turnId: TurnId): Promise<LogRef> {
    await this.flush(turnId);
    this.turns.delete(turnId);
    return this.store.close(turnId);
  }

  subscribe(
    turnId: TurnId,
    fromOffset: number,
    listener: (frames: readonly StreamFrame[]) => void,
  ): Unsubscribe {
    let subs = this.subscribers.get(turnId);
    if (!subs) {
      subs = new Set();
      this.subscribers.set(turnId, subs);
    }

    const afterOffset = fromOffset - 1;
    let maxSent = afterOffset;
    let active = true;
    const buffer: StreamFrame[] = [];
    let backfilled = false;

    const wrapped = (frames: readonly StreamFrame[]) => {
      if (!active) return;
      if (!backfilled) {
        buffer.push(...frames);
        return;
      }
      const filtered = frames.filter((f) => f.offset > maxSent);
      if (filtered.length > 0) {
        maxSent = filtered[filtered.length - 1]!.offset;
        listener(filtered);
      }
    };

    subs.add(wrapped);

    const read = this.store.read(turnId, afterOffset).catch((cause): readonly StreamFrame[] => {
      console.error(`[stream:${turnId}] history read failed:`, cause);
      return [];
    });
    void read.then((hist) => {
      if (!active) return;
      const initial = hist.filter((f) => f.offset > maxSent);
      if (initial.length > 0) {
        maxSent = initial[initial.length - 1]!.offset;
        listener(initial);
      }
      backfilled = true;
      const buffered = buffer.filter((f) => f.offset > maxSent);
      buffer.length = 0;
      if (buffered.length > 0) {
        maxSent = buffered[buffered.length - 1]!.offset;
        listener(buffered);
      }
    });

    return () => {
      active = false;
      subs?.delete(wrapped);
      if (subs && subs.size === 0) {
        this.subscribers.delete(turnId);
      }
    };
  }
}
