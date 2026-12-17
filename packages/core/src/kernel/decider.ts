import type { IdKind, IdOf, Result, StudioError } from '@nan-studio/protocol';

export interface DecideContext {
  readonly nowMs: number;
  readonly newId: <K extends IdKind>(kind: K) => IdOf<K>;
}

export type AggregateInput<C, G> =
  { readonly source: 'command'; readonly command: C } | { readonly source: 'signal'; readonly signal: G };

export interface Decider<S, I, E, F> {
  readonly initial: S;
  decide(state: S, input: I, ctx: DecideContext): Result<readonly E[], StudioError>;
  evolve(state: S, event: E): S;
  react(stateAfter: S, event: E): readonly F[];
  rehydrate?(state: S): readonly F[];
}
