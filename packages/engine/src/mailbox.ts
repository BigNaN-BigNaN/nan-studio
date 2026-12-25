import type { DecideContext, Decider } from '@nan-studio/core';
import type { AnyEnvelope, DispatchAck, Result, StreamId, StudioError } from '@nan-studio/protocol';
import { err, makeError, ok } from '@nan-studio/protocol';
import type { Clock, EventStore, IdGenerator } from './ports/index.js';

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
  ): Promise<Result<DispatchAck, StudioError>> {
    return new Promise((resolve) => {
      this.queue.push(async () => {
        try {
          let cmdToRun = command;
          if (preprocess) {
            const preRes = await preprocess(command);
            if (!preRes.ok) {
              resolve(preRes);
              return;
            }
            cmdToRun = preRes.value;
          }
          const res = await this.processInput({ source: 'command', command: cmdToRun });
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
          resolve(await this.processInput({ source: 'signal', signal }));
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
          await this.processInput({ source: 'signal', signal });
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

  private async processInput(
    input:
      | { readonly source: 'command'; readonly command: C }
      | { readonly source: 'signal'; readonly signal: G },
  ): Promise<Result<DispatchAck, StudioError>> {
    const ctx: DecideContext = {
      nowMs: this.deps.clock.nowMs(),
      newId: (kind) => this.deps.ids.next(kind),
    };

    const decideRes = this.decider.decide(this.state, input, ctx);
    if (!decideRes.ok) {
      return decideRes;
    }

    const envelopes = decideRes.value;
    if (envelopes.length === 0) {
      const lastSeq = (this.state as { readonly lastSeq?: number }).lastSeq ?? 0;
      return ok({ streamId: this.streamId, fromSeq: lastSeq + 1, toSeq: lastSeq });
    }

    const expectedSeq = envelopes[0]!.seq - 1;
    try {
      await this.deps.eventStore.append(this.streamId, expectedSeq, envelopes);
    } catch {
      return err(makeError('STORE_UNAVAILABLE', 'Failed to persist events'));
    }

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
