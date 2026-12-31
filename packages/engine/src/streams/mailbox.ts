import type { DecideContext, Decider } from '@nan-studio/core';
import type { AnyEnvelope, DispatchAck, Result, StreamId, StudioError } from '@nan-studio/protocol';
import { err, makeError, ok } from '@nan-studio/protocol';
import type { Clock, DispatchOptions, EventStore, IdGenerator, Timer } from '../ports/index.js';

// A lost signal leaves its turn or lock stuck for good, so a busy or full disk gets time to recover.
const SIGNAL_RETRY_MS = [100, 1000, 5000] as const;

export interface MailboxHooks<E, F> {
  onEventsPersisted?(streamId: StreamId, envelopes: readonly E[], stateAfter: unknown): void;
  onEffects?(effects: readonly F[]): void;
}

export class Mailbox<S, C, G, E extends AnyEnvelope, F> {
  private state: S;
  private readonly queue: (() => Promise<void>)[] = [];
  private processing = false;
  private readonly listeners = new Set<(env: E) => void>();

  constructor(
    readonly streamId: StreamId,
    private readonly decider: Decider<
      S,
      { readonly source: 'command'; readonly command: C } | { readonly source: 'signal'; readonly signal: G },
      E,
      F
    >,
    private readonly deps: {
      readonly eventStore: EventStore;
      readonly clock: Clock;
      readonly ids: IdGenerator;
      readonly timer?: Timer;
      readonly hooks?: MailboxHooks<E, F>;
    },
    initialState?: S,
  ) {
    this.state = initialState ?? decider.initial;
  }

  getState(): S {
    return this.state;
  }

  setState(next: S): void {
    this.state = next;
  }

  subscribe(listener: (env: E) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  enqueueCommand(
    command: C,
    preprocess?: (cmd: C) => Promise<Result<C, StudioError>>,
    options?: DispatchOptions,
  ): Promise<Result<DispatchAck, StudioError>> {
    return new Promise((resolve) => {
      this.queue.push(async () => {
        try {
          const currentSeq = (this.state as { readonly lastSeq?: number }).lastSeq ?? 0;
          if (options?.expectedSeq !== undefined && options.expectedSeq !== currentSeq) {
            resolve(err(makeError('STALE_VIEW', '对象版本已变化，请重新读取后提交', { currentSeq })));
            return;
          }
          let cmdToRun = command;
          if (preprocess) {
            const preRes = await preprocess(command);
            if (!preRes.ok) {
              resolve(preRes);
              return;
            }
            cmdToRun = preRes.value;
          }
          const res = await this.processInput({ source: 'command', command: cmdToRun }, options);
          resolve(res);
        } catch (cause) {
          resolve(
            err(
              makeError('INTERNAL_ERROR', cause instanceof Error ? cause.message : 'Mailbox command failed'),
            ),
          );
        }
      });
      this.drain();
    });
  }

  async enqueueSignal(signal: G): Promise<void> {
    await this.enqueueSignalWithResult(signal);
  }

  enqueueSignalWithResult(signal: G): Promise<Result<DispatchAck, StudioError>> {
    return new Promise((resolve) => {
      this.queue.push(async () => {
        try {
          resolve(await this.processSignal(signal));
        } catch (cause) {
          resolve(
            err(
              makeError('INTERNAL_ERROR', cause instanceof Error ? cause.message : 'Mailbox signal failed'),
            ),
          );
        }
      });
      this.drain();
    });
  }

  /** Used during startup recovery so host.recovered sits before any incoming signals. */
  enqueueSignalFront(signal: G): Promise<void> {
    return new Promise((resolve) => {
      this.queue.unshift(async () => {
        try {
          await this.processSignal(signal);
        } catch (cause) {
          console.error(`[${this.streamId}] recovery signal failed:`, cause);
        } finally {
          resolve();
        }
      });
      this.drain();
    });
  }

  private drain(): void {
    if (this.processing) return;
    this.processing = true;
    void this.runQueue();
  }

  private async runQueue(): Promise<void> {
    try {
      while (this.queue.length > 0) {
        const task = this.queue.shift()!;
        await task();
      }
    } finally {
      this.processing = false;
      if (this.queue.length > 0) {
        this.drain();
      }
    }
  }

  /** Later signals wait behind the retry, so ordering is unchanged. */
  private async processSignal(signal: G): Promise<Result<DispatchAck, StudioError>> {
    const { timer } = this.deps;
    let res = await this.processInput({ source: 'signal', signal });
    for (const delayMs of timer ? SIGNAL_RETRY_MS : []) {
      if (res.ok || res.error.code !== 'STORE_UNAVAILABLE') return res;
      await new Promise<void>((resolve) => timer?.schedule(delayMs, resolve));
      res = await this.processInput({ source: 'signal', signal });
    }
    if (!res.ok && res.error.code === 'STORE_UNAVAILABLE') {
      const type = (signal as { readonly type?: string }).type ?? 'unknown';
      console.error(`[${this.streamId}] signal "${type}" could not be saved:`, res.error.message);
    }
    return res;
  }

  private async processInput(
    input:
      | { readonly source: 'command'; readonly command: C }
      | { readonly source: 'signal'; readonly signal: G },
    options?: DispatchOptions,
  ): Promise<Result<DispatchAck, StudioError>> {
    const ctx: DecideContext = {
      nowMs: this.deps.clock.nowMs(),
      newId: (kind) => this.deps.ids.next(kind),
    };

    const decideRes = this.decider.decide(this.state, input, ctx);
    if (!decideRes.ok) {
      return decideRes;
    }

    return this.commit(decideRes.value, options);
  }

  // Simulate against a private projection in the normal queue. Delay persistence and effects until all decisions succeed.
  enqueueBatch(
    count: number,
    next: (index: number, state: S, previous: readonly E[]) => Promise<Result<C, StudioError>>,
    options: DispatchOptions & { expectedSeq: number },
    inspect: (state: S, events: readonly E[]) => void,
  ): Promise<Result<DispatchAck, StudioError>> {
    return new Promise((resolve) => {
      this.queue.push(async () => {
        try {
          let state = this.state;
          const currentSeq = (state as { lastSeq?: number }).lastSeq ?? 0;
          if (currentSeq !== options.expectedSeq)
            return resolve(err(makeError('STALE_VIEW', '对象版本已变化，请重新读取后提交', { currentSeq })));
          const ctx: DecideContext = {
            nowMs: this.deps.clock.nowMs(),
            newId: (kind) => this.deps.ids.next(kind),
          };
          const events: E[] = [];
          for (let i = 0; i < count; i++) {
            const prepared = await next(i, state, events);
            if (!prepared.ok) return resolve(prepared);
            const result = this.decider.decide(state, { source: 'command', command: prepared.value }, ctx);
            if (!result.ok) return resolve(result);
            for (const event of result.value) {
              events.push(event);
              state = this.decider.evolve(state, event);
            }
          }
          inspect(state, events);
          resolve(await this.commit(events, options));
        } catch (cause) {
          resolve(
            err(
              makeError('INVALID_COMMAND_PAYLOAD', cause instanceof Error ? cause.message : '批量编辑失败'),
            ),
          );
        }
      });
      this.drain();
    });
  }

  private async commit(
    envelopes: readonly E[],
    options?: DispatchOptions,
  ): Promise<Result<DispatchAck, StudioError>> {
    const expectedSeq = envelopes[0]
      ? envelopes[0].seq - 1
      : ((this.state as { readonly lastSeq?: number }).lastSeq ?? 0);
    if (!options?.preview && (envelopes.length || options?.receipt)) {
      try {
        await this.deps.eventStore.append(this.streamId, expectedSeq, envelopes, options?.receipt);
      } catch {
        return err(makeError('STORE_UNAVAILABLE', 'Failed to persist events'));
      }
    }
    if (!envelopes.length || options?.preview)
      return ok({ streamId: this.streamId, fromSeq: expectedSeq + 1, toSeq: expectedSeq + envelopes.length });

    let cur = this.state;
    const allEffects: F[] = [];
    for (const env of envelopes) {
      cur = this.decider.evolve(cur, env);
      const effs = this.decider.react(cur, env);
      allEffects.push(...effs);
    }
    this.state = cur;

    this.deps.hooks?.onEventsPersisted?.(this.streamId, envelopes, cur);
    for (const env of envelopes) {
      for (const listener of this.listeners) {
        listener(env);
      }
    }

    if (allEffects.length > 0) {
      this.deps.hooks?.onEffects?.(allEffects);
    }

    return ok({
      streamId: this.streamId,
      fromSeq: envelopes[0]!.seq,
      toSeq: envelopes[envelopes.length - 1]!.seq,
    });
  }
}
