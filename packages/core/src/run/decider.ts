import type {
  AgentId,
  Attachment,
  BlobRef,
  EventEnvelope,
  LogRef,
  PermissionPolicy,
  PermissionRequest,
  PlanId,
  PlanNodeId,
  RequestId,
  Result,
  RunCommand,
  RunConfig,
  RunEvent,
  RunId,
  RunLockWaitInfo,
  RunOrigin,
  RunRedirectReason,
  RunState,
  StudioError,
  TokenUsage,
  Transcript,
  TurnId,
  TurnOrigin,
  WorkId,
} from '@nan-studio/protocol';
import {
  err,
  evolveRun,
  initialRunState,
  makeError,
  makeStreamId,
  normalizeTaskTags,
  normalizeTaskTitle,
  ok,
} from '@nan-studio/protocol';
import type { AggregateInput, DecideContext, Decider } from '../kernel/decider.js';

export type TurnOutcomePayload =
  | {
      readonly kind: 'completed';
      readonly finalText: string;
      readonly sessionId?: string;
      readonly usage?: TokenUsage;
      readonly transcript: Transcript;
      readonly logRef: LogRef;
      readonly transcriptRef: BlobRef;
    }
  | {
      readonly kind: 'failed';
      readonly error: StudioError;
      readonly sessionId?: string;
      readonly usage?: TokenUsage;
      readonly logRef?: LogRef;
      readonly transcriptRef?: BlobRef;
      readonly preserveFailureDuringStop?: boolean;
    }
  | {
      readonly kind: 'aborted';
      readonly sessionId?: string;
      readonly usage?: TokenUsage;
      readonly transcript?: Transcript;
      readonly logRef?: LogRef;
      readonly transcriptRef?: BlobRef;
      readonly cause?: 'user_stop' | 'execution_abort';
    };

export interface TurnDriveSpec {
  readonly runId: RunId;
  readonly turnId: TurnId;
  readonly agentId?: AgentId;
  readonly cwd: string;
  readonly engine: RunConfig['engine'];
  readonly resolvedModelConfig?: import('@nan-studio/protocol').ResolvedModelConfig;
  readonly model: string;
  readonly prompt: string;
  readonly systemPrompt?: string;
  readonly images?: readonly Attachment[];
  readonly session: { readonly mode: 'new' } | { readonly mode: 'resume'; readonly sessionId: string };
  readonly permission: PermissionPolicy;
  readonly timeouts: { readonly idleMs: number; readonly hardMs: number | null };
  readonly origin: RunOrigin;
  readonly studioAccess: readonly string[];
}

export interface PreprocessedRunCreate {
  readonly type: 'run.create';
  readonly runId?: RunId;
  readonly agentId: Extract<RunCommand, { type: 'run.create' }>['agentId'];
  readonly workspaceId: Extract<RunCommand, { type: 'run.create' }>['workspaceId'];
  readonly title?: string;
  readonly engine?: RunConfig['engine'];
  readonly model?: string;
  readonly permission?: PermissionPolicy;
  readonly planId?: PlanId;
  readonly planNodeId?: PlanNodeId;
  readonly dispatchKey?: string;
  readonly openConfig: RunConfig;
}

export interface PreprocessedRunSend {
  readonly type: 'run.send';
  readonly runId: RunId;
  readonly text: string;
  readonly images?: readonly Attachment[];
  readonly inputRef?: BlobRef;
  readonly model?: string;
  readonly permission?: PermissionPolicy;
  readonly turnOrigin?: TurnOrigin;
  readonly drive?: Omit<TurnDriveSpec, 'runId' | 'turnId' | 'session'>;
}

export type RunCommandInput =
  PreprocessedRunCreate | PreprocessedRunSend | Exclude<RunCommand, { type: 'run.create' | 'run.send' }>;

export type RunSignal =
  | {
      readonly type: 'turn.requested';
      readonly targetRunId?: RunId;
      readonly turnId: TurnId;
      readonly title: string;
      readonly origin: TurnOrigin;
      readonly runOrigin: RunOrigin;
      readonly open: RunConfig;
      readonly resolvedModelConfig?: import('@nan-studio/protocol').ResolvedModelConfig;
      readonly model: string;
      readonly permission: PermissionPolicy;
      readonly inputRef: BlobRef;
      readonly images?: readonly Attachment[];
      readonly mode: 'new' | 'continue';
      readonly drive: Omit<TurnDriveSpec, 'runId' | 'turnId' | 'session'>;
    }
  | {
      readonly type: 'session.observed';
      readonly turnId: TurnId;
      readonly sessionId: string;
    }
  | {
      readonly type: 'turn.outcome';
      readonly turnId: TurnId;
      readonly outcome: TurnOutcomePayload;
    }
  | {
      readonly type: 'turn.abort';
      readonly turnId: TurnId;
      readonly reason: string;
    }
  | {
      readonly type: 'turn.resume';
      readonly turnId: TurnId;
    }
  | {
      readonly type: 'permission.asked';
      readonly turnId: TurnId;
      readonly request: Omit<PermissionRequest, 'turnId'>;
    }
  | {
      readonly type: 'host.recovered';
    }
  | {
      readonly type: 'run.lock_wait_updated';
      readonly lockWait: RunLockWaitInfo | null;
    }
  | {
      readonly type: 'run.close';
      readonly reason: string;
    };

export type RunInput = AggregateInput<RunCommandInput, RunSignal>;

export type RunEffect =
  | { readonly kind: 'drive_turn'; readonly runId: RunId; readonly turnId: TurnId }
  | { readonly kind: 'abort_drive'; readonly turnId: TurnId; readonly reason: string }
  | { readonly kind: 'forward_turn'; readonly toRunId: RunId; readonly turnId: TurnId }
  | {
      readonly kind: 'report_outcome';
      readonly origin: TurnOrigin;
      readonly turnId: TurnId;
      readonly runId: RunId;
      readonly outcome: TurnOutcomePayload;
    }
  | {
      readonly kind: 'permission_reply';
      readonly turnId: TurnId;
      readonly requestId: RequestId;
      readonly decision: 'allow' | 'deny';
    }
  | {
      readonly kind: 'report_permission_state';
      readonly origin: TurnOrigin;
      readonly turnId: TurnId;
      readonly runId: RunId;
      readonly requestId: RequestId;
      readonly waiting: boolean;
    };

function makeEnv<E extends RunEvent>(
  runId: RunId,
  seq: number,
  ev: E,
  ctx: DecideContext,
): EventEnvelope<E['type'], E['payload']> {
  return {
    streamId: makeStreamId('run', runId),
    seq,
    eventId: ctx.newId('event'),
    occurredAtMs: ctx.nowMs,
    type: ev.type,
    payload: ev.payload,
  };
}

function detectRedirectReason(
  state: RunState,
  sig: Extract<RunSignal, { type: 'turn.requested' }>,
): RunRedirectReason | null {
  if (state.status === 'closed') return 'run_closed';
  if (state.activeTurnId !== null) return 'run_busy';
  if (sig.mode === 'continue') {
    if (!state.config.capabilities.resume) return 'engine_no_resume';
    if (sig.open.engine !== state.config.engine) return 'engine_mismatch';
    if (sig.open.cwd !== state.config.cwd) return 'cwd_changed';
    const frozen = state.config.resolvedModelConfig;
    const requested = sig.drive.resolvedModelConfig;
    // Continuing the same agent is safe only while both stages use the same CLI settings.
    if (
      frozen &&
      requested &&
      (state.config.model !== sig.model ||
        frozen.reasoningEffort !== requested.reasoningEffort ||
        frozen.fast !== requested.fast ||
        frozen.contextWindow !== requested.contextWindow ||
        frozen.autoCompact?.kind !== requested.autoCompact?.kind ||
        (frozen.autoCompact?.kind === 'tokens' &&
          requested.autoCompact?.kind === 'tokens' &&
          frozen.autoCompact.tokens !== requested.autoCompact.tokens))
    )
      return 'model_mismatch';
    if (!state.sessionId) return 'no_session';
  }
  return null;
}

export const runDecider: Decider<
  RunState,
  RunInput,
  EventEnvelope<RunEvent['type'], RunEvent['payload']>,
  RunEffect
> & {
  /** Cache of pending drive specs keyed by turnId is handled in react/host via signal payload. */
} = {
  initial: initialRunState,

  decide(
    state,
    input,
    ctx,
  ): Result<readonly EventEnvelope<RunEvent['type'], RunEvent['payload']>[], StudioError> {
    if (input.source === 'command') {
      const cmd = input.command;
      if (cmd.type === 'run.create') {
        if (state.lastSeq > 0) {
          return err(makeError('INVALID_STATE_TRANSITION', `Run "${state.id}" already exists`));
        }
        const runId = cmd.runId ?? ctx.newId('run');
        const pre = cmd as PreprocessedRunCreate;
        const openConfig: RunConfig = pre.openConfig ?? {
          engine: 'codex',
          cwd: '.',
          capabilities: {
            resume: true,
            permissionModes: ['read_only', 'auto'],
            toolFilter: 'none',
            systemPrompt: 'fold_into_prompt',
            images: 'via_file',
            mcp: 'via_assets_sync',
          },
          workspaceId: cmd.workspaceId,
        };
        return ok([
          makeEnv(
            runId,
            1,
            {
              type: 'run.opened',
              payload: {
                runId,
                title: cmd.title ?? `Chat (${cmd.agentId})`,
                origin: {
                  kind: 'chat',
                  agentId: cmd.agentId,
                  workspaceId: cmd.workspaceId,
                  ...(cmd.planId !== undefined ? { planId: cmd.planId } : {}),
                  ...(cmd.planNodeId !== undefined ? { planNodeId: cmd.planNodeId } : {}),
                },
                config: openConfig,
                ...(cmd.dispatchKey !== undefined ? { dispatchKey: cmd.dispatchKey } : {}),
              },
            },
            ctx,
          ),
        ]);
      }

      if (state.lastSeq === 0) {
        return err(makeError('RUN_NOT_FOUND', 'Run not found'));
      }

      switch (cmd.type) {
        case 'run.send': {
          if (state.status === 'closed') {
            return err(makeError('RUN_CLOSED', `Run "${state.id}" is closed`));
          }
          if (state.status === 'stopping') {
            return err(makeError('INVALID_STATE_TRANSITION', `Run "${state.id}" is stopping`));
          }
          if (state.activeTurnId !== null) {
            return err(makeError('RUN_BUSY', `Run "${state.id}" already has an active turn`));
          }
          const pre = cmd as PreprocessedRunSend;
          const turnId = ctx.newId('turn');
          const session = state.sessionId && state.config.capabilities.resume ? 'resumed' : 'new';
          const inputRef: BlobRef = pre.inputRef ?? {
            sha256: 'inline',
            size: cmd.text.length,
            mime: 'text/plain',
          };
          const defaultTurnOrigin: TurnOrigin =
            state.origin.kind === 'chat' && state.origin.planId !== undefined
              ? {
                  kind: 'chat',
                  planId: state.origin.planId,
                  ...(state.origin.planNodeId !== undefined ? { planNodeId: state.origin.planNodeId } : {}),
                }
              : { kind: 'chat' };
          return ok([
            makeEnv(
              state.id,
              state.lastSeq + 1,
              {
                type: 'turn.started',
                payload: {
                  turnId,
                  index: state.turns.length + 1,
                  origin: pre.turnOrigin ?? defaultTurnOrigin,
                  session,
                  ...(state.config.resolvedModelConfig
                    ? { resolvedModelConfig: state.config.resolvedModelConfig }
                    : {}),
                  model: pre.model ?? 'default',
                  permission: pre.permission ?? { mode: 'read_only' },
                  inputRef,
                  ...(cmd.images ? { images: cmd.images } : {}),
                },
              },
              ctx,
            ),
          ]);
        }

        case 'run.abort': {
          if (cmd.turnId !== undefined && (typeof cmd.turnId !== 'string' || !cmd.turnId.trim())) {
            return err(makeError('INVALID_COMMAND_PAYLOAD', 'turnId must be a non-empty string'));
          }
          if (cmd.turnId !== undefined) {
            const targetTurn = state.turns.find((t) => t.turnId === cmd.turnId);
            if (!targetTurn) {
              return err(makeError('INVALID_STATE_TRANSITION', `Turn "${cmd.turnId}" not found`));
            }
            if (targetTurn.status === 'stopping' || targetTurn.status === 'aborted') {
              return ok([]);
            }
            if (
              state.activeTurnId !== cmd.turnId ||
              (targetTurn.status !== 'running' && state.status !== 'awaiting_permission')
            ) {
              return err(makeError('INVALID_STATE_TRANSITION', 'Turn is no longer active'));
            }
          } else {
            if (!state.activeTurnId) {
              return err(makeError('INVALID_STATE_TRANSITION', 'No active turn to abort'));
            }
            if (state.status === 'stopping') {
              return ok([]);
            }
          }
          const targetTurnId = cmd.turnId ?? state.activeTurnId!;
          return ok([
            makeEnv(
              state.id,
              state.lastSeq + 1,
              {
                type: 'turn.abort_requested',
                payload: { turnId: targetTurnId, reason: cmd.reason ?? 'user_abort' },
              },
              ctx,
            ),
          ]);
        }

        case 'run.close': {
          if (state.status === 'closed') {
            return ok([]);
          }
          const events: EventEnvelope<RunEvent['type'], RunEvent['payload']>[] = [];
          let seq = state.lastSeq + 1;
          if (state.activeTurnId) {
            events.push(
              makeEnv(
                state.id,
                seq++,
                { type: 'turn.aborted', payload: { turnId: state.activeTurnId, reason: 'run_closed' } },
                ctx,
              ),
            );
          }
          events.push(
            makeEnv(
              state.id,
              seq++,
              { type: 'run.closed', payload: { reason: cmd.reason ?? 'closed' } },
              ctx,
            ),
          );
          return ok(events);
        }

        case 'run.handoff': {
          if (state.status === 'closed') {
            return err(makeError('RUN_CLOSED', `Run "${state.id}" is already closed`));
          }
          const draftWorkId: WorkId = ctx.newId('work');
          const events: EventEnvelope<RunEvent['type'], RunEvent['payload']>[] = [];
          let seq = state.lastSeq + 1;
          // A closed run can no longer be stopped, so its engine must not keep editing files.
          if (state.activeTurnId) {
            events.push(
              makeEnv(
                state.id,
                seq++,
                { type: 'turn.aborted', payload: { turnId: state.activeTurnId, reason: 'run_closed' } },
                ctx,
              ),
            );
          }
          events.push(
            makeEnv(
              state.id,
              seq++,
              {
                type: 'run.handoff_requested',
                payload: { draftWorkId, ...(cmd.note !== undefined ? { note: cmd.note } : {}) },
              },
              ctx,
            ),
            makeEnv(state.id, seq++, { type: 'run.closed', payload: { reason: 'handoff' } }, ctx),
          );
          return ok(events);
        }

        case 'run.update_meta': {
          let nextTitle: string | undefined;
          if (cmd.title !== undefined) {
            const norm = normalizeTaskTitle(cmd.title);
            if (norm === null) {
              return err(makeError('INVALID_COMMAND_PAYLOAD', 'Run title cannot be empty'));
            }
            nextTitle = norm;
          }
          const nextTags = cmd.tags !== undefined ? normalizeTaskTags(cmd.tags) : undefined;
          const nextPinnedAt =
            cmd.pinned === true ? (state.pinnedAtMs ?? ctx.nowMs) : cmd.pinned === false ? null : undefined;
          return ok([
            makeEnv(
              state.id,
              state.lastSeq + 1,
              {
                type: 'run.meta_updated',
                payload: {
                  ...(nextTitle !== undefined ? { title: nextTitle } : {}),
                  ...(cmd.pinned !== undefined ? { pinned: cmd.pinned } : {}),
                  ...(nextPinnedAt !== undefined ? { pinnedAtMs: nextPinnedAt } : {}),
                  ...(nextTags !== undefined ? { tags: nextTags } : {}),
                },
              },
              ctx,
            ),
          ]);
        }

        case 'permission.decide': {
          if (state.status !== 'awaiting_permission' || !state.pendingPermission) {
            return err(makeError('INVALID_STATE_TRANSITION', 'Run is not awaiting permission'));
          }
          if (state.pendingPermission.requestId !== cmd.requestId) {
            return err(
              makeError('STALE_VIEW', 'Permission request mismatch', {
                requestId: state.pendingPermission.requestId,
              }),
            );
          }
          return ok([
            makeEnv(
              state.id,
              state.lastSeq + 1,
              {
                type: 'permission.decided',
                payload: {
                  requestId: cmd.requestId,
                  decision: cmd.decision,
                  ...(cmd.remember !== undefined ? { remember: cmd.remember } : {}),
                  by: 'human',
                },
              },
              ctx,
            ),
          ]);
        }
      }
    }

    // Signals
    const sig = input.signal;
    switch (sig.type) {
      case 'turn.requested': {
        if (state.lastSeq === 0) {
          const runId = sig.targetRunId ?? ctx.newId('run');
          const openEv = makeEnv(
            runId,
            1,
            {
              type: 'run.opened',
              payload: {
                runId,
                title: sig.title,
                origin: sig.runOrigin,
                config: { ...sig.open, permission: sig.permission },
              },
            },
            ctx,
          );
          const turnEv = makeEnv(
            runId,
            2,
            {
              type: 'turn.started',
              payload: {
                turnId: sig.turnId,
                index: 1,
                origin: sig.origin,
                session: 'new',
                ...(sig.drive.resolvedModelConfig
                  ? { resolvedModelConfig: sig.drive.resolvedModelConfig }
                  : {}),
                model: sig.model,
                permission: sig.permission,
                inputRef: sig.inputRef,
                ...(sig.images ? { images: sig.images } : {}),
              },
            },
            ctx,
          );
          return ok([openEv, turnEv]);
        }

        const redirectReason = detectRedirectReason(state, sig);
        if (redirectReason !== null) {
          const toRunId = ctx.newId('run');
          return ok([
            makeEnv(
              state.id,
              state.lastSeq + 1,
              {
                type: 'turn.redirected',
                payload: { turnId: sig.turnId, reason: redirectReason, toRunId },
              },
              ctx,
            ),
          ]);
        }

        const session = sig.mode === 'continue' && state.sessionId ? 'resumed' : 'new';
        return ok([
          makeEnv(
            state.id,
            state.lastSeq + 1,
            {
              type: 'turn.started',
              payload: {
                turnId: sig.turnId,
                index: state.turns.length + 1,
                origin: sig.origin,
                session,
                ...(sig.drive.resolvedModelConfig
                  ? { resolvedModelConfig: sig.drive.resolvedModelConfig }
                  : {}),
                model: sig.model,
                permission: sig.permission,
                inputRef: sig.inputRef,
                ...(sig.images ? { images: sig.images } : {}),
              },
            },
            ctx,
          ),
        ]);
      }

      case 'session.observed': {
        if (state.lastSeq === 0 || state.status === 'closed') return ok([]);
        if (state.sessionId === sig.sessionId) return ok([]);
        return ok([
          makeEnv(
            state.id,
            state.lastSeq + 1,
            { type: 'run.session_bound', payload: { turnId: sig.turnId, sessionId: sig.sessionId } },
            ctx,
          ),
        ]);
      }

      case 'turn.outcome': {
        if (state.lastSeq === 0 || state.activeTurnId !== sig.turnId) return ok([]);
        const events: EventEnvelope<RunEvent['type'], RunEvent['payload']>[] = [];
        let seq = state.lastSeq + 1;
        const currentTurn = state.turns.find((t) => t.turnId === sig.turnId);
        const wasStopping = state.status === 'stopping' || currentTurn?.status === 'stopping';
        const preserveFailureDuringStop =
          sig.outcome.kind === 'failed' && sig.outcome.preserveFailureDuringStop === true;

        if (!preserveFailureDuringStop && (wasStopping || sig.outcome.kind === 'aborted')) {
          if (
            'sessionId' in sig.outcome &&
            sig.outcome.sessionId &&
            sig.outcome.sessionId !== state.sessionId
          ) {
            events.push(
              makeEnv(
                state.id,
                seq++,
                {
                  type: 'run.session_bound',
                  payload: { turnId: sig.turnId, sessionId: sig.outcome.sessionId },
                },
                ctx,
              ),
            );
          }
          const abortCause = wasStopping
            ? 'user_stop'
            : sig.outcome.kind === 'aborted'
              ? (sig.outcome.cause ?? 'execution_abort')
              : 'execution_abort';
          events.push(
            makeEnv(
              state.id,
              seq++,
              {
                type: 'turn.aborted',
                payload: {
                  turnId: sig.turnId,
                  reason: currentTurn?.abortReason ?? (wasStopping ? 'user_abort' : 'aborted'),
                  cause: abortCause,
                  ...(sig.outcome.usage !== undefined ? { usage: sig.outcome.usage } : {}),
                  ...('logRef' in sig.outcome && sig.outcome.logRef !== undefined
                    ? { logRef: sig.outcome.logRef }
                    : {}),
                  ...('transcriptRef' in sig.outcome && sig.outcome.transcriptRef !== undefined
                    ? { transcriptRef: sig.outcome.transcriptRef }
                    : {}),
                },
              },
              ctx,
            ),
          );
          return ok(events);
        }

        if (sig.outcome.kind === 'completed') {
          if (sig.outcome.sessionId && sig.outcome.sessionId !== state.sessionId) {
            events.push(
              makeEnv(
                state.id,
                seq++,
                {
                  type: 'run.session_bound',
                  payload: { turnId: sig.turnId, sessionId: sig.outcome.sessionId },
                },
                ctx,
              ),
            );
          }
          events.push(
            makeEnv(
              state.id,
              seq++,
              {
                type: 'turn.completed',
                payload: {
                  turnId: sig.turnId,
                  summary: sig.outcome.finalText.slice(0, 2000),
                  ...(sig.outcome.finalText.length > 2000 &&
                  state.turns.find((t) => t.turnId === sig.turnId)?.origin.kind === 'work'
                    ? { finalText: sig.outcome.finalText }
                    : {}),
                  ...(sig.outcome.usage !== undefined ? { usage: sig.outcome.usage } : {}),
                  logRef: sig.outcome.logRef,
                  transcriptRef: sig.outcome.transcriptRef,
                },
              },
              ctx,
            ),
          );
        } else {
          if (sig.outcome.sessionId && sig.outcome.sessionId !== state.sessionId) {
            events.push(
              makeEnv(
                state.id,
                seq++,
                {
                  type: 'run.session_bound',
                  payload: { turnId: sig.turnId, sessionId: sig.outcome.sessionId },
                },
                ctx,
              ),
            );
          }
          events.push(
            makeEnv(
              state.id,
              seq++,
              {
                type: 'turn.failed',
                payload: {
                  turnId: sig.turnId,
                  error: sig.outcome.error,
                  ...(sig.outcome.usage !== undefined ? { usage: sig.outcome.usage } : {}),
                  ...(sig.outcome.logRef !== undefined ? { logRef: sig.outcome.logRef } : {}),
                  ...(sig.outcome.transcriptRef !== undefined
                    ? { transcriptRef: sig.outcome.transcriptRef }
                    : {}),
                },
              },
              ctx,
            ),
          );
        }
        return ok(events);
      }

      case 'turn.abort': {
        if (state.lastSeq === 0) return ok([]);
        if (state.activeTurnId === sig.turnId) {
          return ok([
            makeEnv(
              state.id,
              state.lastSeq + 1,
              {
                type: 'turn.aborted',
                payload: { turnId: sig.turnId, reason: sig.reason, cause: 'execution_abort' },
              },
              ctx,
            ),
          ]);
        }
        return ok([]);
      }

      case 'turn.resume': {
        if (state.lastSeq === 0 || state.status === 'closed') return ok([]);
        const t = state.turns.find((x) => x.turnId === sig.turnId);
        if (t?.status !== 'interrupted') return ok([]);
        if (!state.config.capabilities.resume || !state.sessionId) {
          return ok([
            makeEnv(
              state.id,
              state.lastSeq + 1,
              {
                type: 'turn.failed',
                payload: {
                  turnId: sig.turnId,
                  error: makeError('NODE_INTERRUPTED', 'Cannot resume session after restart'),
                },
              },
              ctx,
            ),
          ]);
        }
        return ok([
          makeEnv(
            state.id,
            state.lastSeq + 1,
            { type: 'turn.resumed', payload: { turnId: sig.turnId } },
            ctx,
          ),
        ]);
      }

      case 'permission.asked': {
        if (state.lastSeq === 0 || state.activeTurnId !== sig.turnId || state.status === 'stopping') {
          return ok([]);
        }
        const granted = state.permissionGrants?.some(
          (g) => g.tool === sig.request.tool && (g.turnId === null || g.turnId === sig.turnId),
        );
        return ok([
          makeEnv(
            state.id,
            state.lastSeq + 1,
            {
              type: 'permission.requested',
              payload: {
                turnId: sig.turnId,
                requestId: sig.request.requestId,
                tool: sig.request.tool,
                category: sig.request.category,
                summary: sig.request.summary,
              },
            },
            ctx,
          ),
          ...(granted
            ? [
                makeEnv(
                  state.id,
                  state.lastSeq + 2,
                  {
                    type: 'permission.decided',
                    payload: { requestId: sig.request.requestId, decision: 'allow', by: 'grant' },
                  },
                  ctx,
                ),
              ]
            : []),
        ]);
      }

      case 'host.recovered': {
        if (state.lastSeq === 0 || !state.activeTurnId) return ok([]);
        return ok([
          makeEnv(
            state.id,
            state.lastSeq + 1,
            { type: 'turn.interrupted', payload: { turnId: state.activeTurnId } },
            ctx,
          ),
        ]);
      }

      case 'run.lock_wait_updated': {
        if (state.lastSeq === 0 || state.status === 'closed') return ok([]);
        return ok([
          makeEnv(
            state.id,
            state.lastSeq + 1,
            { type: 'run.lock_wait_updated', payload: { lockWait: sig.lockWait } },
            ctx,
          ),
        ]);
      }

      case 'run.close': {
        if (state.lastSeq === 0 || state.status === 'closed') return ok([]);
        const events: EventEnvelope<RunEvent['type'], RunEvent['payload']>[] = [];
        let seq = state.lastSeq + 1;
        if (state.activeTurnId) {
          events.push(
            makeEnv(
              state.id,
              seq++,
              { type: 'turn.aborted', payload: { turnId: state.activeTurnId, reason: sig.reason } },
              ctx,
            ),
          );
        }
        events.push(makeEnv(state.id, seq++, { type: 'run.closed', payload: { reason: sig.reason } }, ctx));
        return ok(events);
      }
    }
  },

  evolve: evolveRun,

  react(stateAfter, envelope): readonly RunEffect[] {
    const ev = { type: envelope.type, payload: envelope.payload } as RunEvent;
    const effects: RunEffect[] = [];

    if (ev.type === 'turn.started' || ev.type === 'turn.resumed') {
      effects.push({ kind: 'drive_turn', runId: stateAfter.id, turnId: ev.payload.turnId });
    } else if (ev.type === 'turn.abort_requested') {
      effects.push({ kind: 'abort_drive', turnId: ev.payload.turnId, reason: ev.payload.reason });
    } else if (ev.type === 'turn.redirected') {
      effects.push({
        kind: 'forward_turn',
        toRunId: ev.payload.toRunId,
        turnId: ev.payload.turnId,
      });
    } else if (ev.type === 'turn.aborted') {
      const redirectTo = stateAfter.redirects[ev.payload.turnId];
      if (redirectTo) {
        effects.push({ kind: 'forward_turn', toRunId: redirectTo, turnId: ev.payload.turnId });
      } else {
        effects.push({ kind: 'abort_drive', turnId: ev.payload.turnId, reason: ev.payload.reason });
        const turn = stateAfter.turns.find((t) => t.turnId === ev.payload.turnId);
        if (turn && (turn.origin.kind === 'lease' || turn.origin.kind === 'work')) {
          effects.push({
            kind: 'report_outcome',
            origin: turn.origin,
            turnId: ev.payload.turnId,
            runId: stateAfter.id,
            outcome: {
              kind: 'aborted',
              ...(ev.payload.cause !== undefined ? { cause: ev.payload.cause } : {}),
              ...(ev.payload.usage !== undefined ? { usage: ev.payload.usage } : {}),
              ...(ev.payload.logRef !== undefined ? { logRef: ev.payload.logRef } : {}),
              ...(ev.payload.transcriptRef !== undefined ? { transcriptRef: ev.payload.transcriptRef } : {}),
            },
          });
        }
      }
    } else if (ev.type === 'permission.requested') {
      const turn = stateAfter.turns.find((t) => t.turnId === ev.payload.turnId);
      if (turn && turn.origin.kind === 'work') {
        effects.push({
          kind: 'report_permission_state',
          origin: turn.origin,
          turnId: ev.payload.turnId,
          runId: stateAfter.id,
          requestId: ev.payload.requestId,
          waiting: true,
        });
      }
    } else if (ev.type === 'permission.decided') {
      const tId = stateAfter.activeTurnId;
      if (tId) {
        effects.push({
          kind: 'permission_reply',
          turnId: tId,
          requestId: ev.payload.requestId,
          decision: ev.payload.decision,
        });
        const turn = stateAfter.turns.find((t) => t.turnId === tId);
        if (turn && turn.origin.kind === 'work') {
          effects.push({
            kind: 'report_permission_state',
            origin: turn.origin,
            turnId: tId,
            runId: stateAfter.id,
            requestId: ev.payload.requestId,
            waiting: false,
          });
        }
      }
    } else if (ev.type === 'turn.failed' || ev.type === 'turn.completed') {
      const turn = stateAfter.turns.find((t) => t.turnId === ev.payload.turnId);
      if (turn && (turn.origin.kind === 'work' || turn.origin.kind === 'lease')) {
        if (ev.type === 'turn.completed') {
          effects.push({
            kind: 'report_outcome',
            origin: turn.origin,
            turnId: ev.payload.turnId,
            runId: stateAfter.id,
            outcome: {
              kind: 'completed',
              finalText: ev.payload.finalText ?? ev.payload.summary,
              ...(stateAfter.sessionId ? { sessionId: stateAfter.sessionId } : {}),
              ...(ev.payload.usage ? { usage: ev.payload.usage } : {}),
              transcript: { turnId: ev.payload.turnId, parts: [] },
              logRef: ev.payload.logRef,
              transcriptRef: ev.payload.transcriptRef,
            },
          });
        } else {
          effects.push({
            kind: 'report_outcome',
            origin: turn.origin,
            turnId: ev.payload.turnId,
            runId: stateAfter.id,
            outcome: {
              kind: 'failed',
              error: ev.payload.error,
              ...(ev.payload.usage ? { usage: ev.payload.usage } : {}),
              ...(ev.payload.logRef ? { logRef: ev.payload.logRef } : {}),
              ...(ev.payload.transcriptRef ? { transcriptRef: ev.payload.transcriptRef } : {}),
            },
          });
        }
      }
    }
    return effects;
  },
};
