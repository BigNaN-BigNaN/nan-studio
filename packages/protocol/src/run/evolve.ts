import { asAgentId, asRunId, asWorkspaceId } from '../kernel/brand.js';
import type { EventEnvelope } from '../kernel/envelope.js';
import { assertNever } from '../kernel/result.js';
import type { RunEvent } from './events.js';
import type { RunState, TurnRecord } from './state.js';

export const initialRunState: RunState = {
  id: asRunId(''),
  title: '',
  origin: { kind: 'chat', agentId: asAgentId(''), workspaceId: asWorkspaceId('') },
  config: {
    engine: 'codex',
    cwd: '',
    capabilities: {
      resume: false,
      permissionModes: ['read_only'],
      toolFilter: 'none',
      systemPrompt: 'fold_into_prompt',
      images: 'none',
      mcp: 'via_assets_sync',
    },
  },
  sessionId: null,
  status: 'idle',
  turns: [],
  activeTurnId: null,
  redirects: {},
  pendingPermission: null,
  lastSeq: 0,
  createdAtMs: 0,
  updatedAtMs: 0,
};

export function evolveRun(
  state: RunState,
  envelope: EventEnvelope<RunEvent['type'], RunEvent['payload']>,
): RunState {
  const ev = { type: envelope.type, payload: envelope.payload } as RunEvent;
  const now = envelope.occurredAtMs;

  switch (ev.type) {
    case 'run.opened': {
      const p = ev.payload;
      return {
        id: p.runId,
        title: p.title,
        origin: p.origin,
        config: p.config,
        sessionId: null,
        status: 'idle',
        turns: [],
        activeTurnId: null,
        redirects: {},
        pendingPermission: null,
        lastSeq: envelope.seq,
        createdAtMs: now,
        updatedAtMs: now,
      };
    }

    case 'run.session_bound': {
      return {
        ...state,
        sessionId: ev.payload.sessionId,
        lastSeq: envelope.seq,
        updatedAtMs: now,
      };
    }

    case 'turn.started': {
      const p = ev.payload;
      const rec: TurnRecord = {
        turnId: p.turnId,
        index: p.index,
        origin: p.origin,
        status: 'running',
        session: p.session,
        model: p.model,
        permission: p.permission,
        inputRef: p.inputRef,
        ...(p.images !== undefined ? { images: p.images } : {}),
        startedAtMs: now,
      };
      return {
        ...state,
        status: 'running',
        turns: [...state.turns, rec],
        activeTurnId: p.turnId,
        pendingPermission: null,
        lastSeq: envelope.seq,
        updatedAtMs: now,
      };
    }

    case 'turn.redirected': {
      const p = ev.payload;
      return {
        ...state,
        redirects: { ...state.redirects, [p.turnId]: p.toRunId },
        lastSeq: envelope.seq,
        updatedAtMs: now,
      };
    }

    case 'turn.completed': {
      const p = ev.payload;
      return {
        ...state,
        status: state.status === 'closed' ? 'closed' : 'idle',
        activeTurnId: state.activeTurnId === p.turnId ? null : state.activeTurnId,
        pendingPermission: null,
        turns: state.turns.map((t) =>
          t.turnId === p.turnId
            ? {
                ...t,
                status: 'completed',
                endedAtMs: now,
                summary: p.summary,
                ...(p.usage !== undefined ? { usage: p.usage } : {}),
                logRef: p.logRef,
                transcriptRef: p.transcriptRef,
              }
            : t,
        ),
        lastSeq: envelope.seq,
        updatedAtMs: now,
      };
    }

    case 'turn.failed': {
      const p = ev.payload;
      return {
        ...state,
        status: state.status === 'closed' ? 'closed' : 'idle',
        activeTurnId: state.activeTurnId === p.turnId ? null : state.activeTurnId,
        pendingPermission: null,
        turns: state.turns.map((t) =>
          t.turnId === p.turnId
            ? {
                ...t,
                status: 'failed',
                endedAtMs: now,
                error: p.error,
                ...(p.logRef !== undefined ? { logRef: p.logRef } : {}),
                ...(p.transcriptRef !== undefined ? { transcriptRef: p.transcriptRef } : {}),
              }
            : t,
        ),
        lastSeq: envelope.seq,
        updatedAtMs: now,
      };
    }

    case 'turn.aborted': {
      const p = ev.payload;
      return {
        ...state,
        status: state.status === 'closed' ? 'closed' : 'idle',
        activeTurnId: state.activeTurnId === p.turnId ? null : state.activeTurnId,
        pendingPermission: null,
        turns: state.turns.map((t) =>
          t.turnId === p.turnId ? { ...t, status: 'aborted', endedAtMs: now } : t,
        ),
        lastSeq: envelope.seq,
        updatedAtMs: now,
      };
    }

    case 'turn.interrupted': {
      const p = ev.payload;
      return {
        ...state,
        status: state.status === 'closed' ? 'closed' : 'idle',
        activeTurnId: state.activeTurnId === p.turnId ? null : state.activeTurnId,
        pendingPermission: null,
        turns: state.turns.map((t) =>
          t.turnId === p.turnId ? { ...t, status: 'interrupted', endedAtMs: now } : t,
        ),
        lastSeq: envelope.seq,
        updatedAtMs: now,
      };
    }

    case 'turn.resumed': {
      const p = ev.payload;
      return {
        ...state,
        status: 'running',
        activeTurnId: p.turnId,
        pendingPermission: null,
        turns: state.turns.map((t) => (t.turnId === p.turnId ? { ...t, status: 'running' } : t)),
        lastSeq: envelope.seq,
        updatedAtMs: now,
      };
    }

    case 'permission.requested': {
      const p = ev.payload;
      return {
        ...state,
        status: 'awaiting_permission',
        pendingPermission: {
          requestId: p.requestId,
          turnId: p.turnId,
          tool: p.tool,
          category: p.category,
          summary: p.summary,
        },
        lastSeq: envelope.seq,
        updatedAtMs: now,
      };
    }

    case 'permission.decided': {
      return {
        ...state,
        status: state.activeTurnId ? 'running' : 'idle',
        pendingPermission: null,
        lastSeq: envelope.seq,
        updatedAtMs: now,
      };
    }

    case 'run.handoff_requested': {
      return {
        ...state,
        lastSeq: envelope.seq,
        updatedAtMs: now,
      };
    }

    case 'run.meta_updated': {
      const p = ev.payload;
      const { pinnedAtMs: _dropPinnedAt, ...base } = state;
      const nextPinnedAt = p.pinnedAtMs === null ? undefined : (p.pinnedAtMs ?? state.pinnedAtMs);
      return {
        ...base,
        ...(p.title !== undefined ? { title: p.title } : {}),
        ...(p.pinned !== undefined ? { pinned: p.pinned } : {}),
        ...(nextPinnedAt !== undefined ? { pinnedAtMs: nextPinnedAt } : {}),
        ...(p.tags !== undefined ? { tags: p.tags } : {}),
        lastSeq: envelope.seq,
      };
    }

    case 'run.closed': {
      return {
        ...state,
        status: 'closed',
        activeTurnId: null,
        pendingPermission: null,
        lastSeq: envelope.seq,
        updatedAtMs: now,
      };
    }

    default:
      return assertNever(ev);
  }
}
