import {
  asNodeId,
  asRunId,
  asTurnId,
  asWorkId,
  initialRunState,
  initialWorkState,
  type NodeState,
  type TurnRecord,
} from '@nan-studio/protocol';
import { expect, it } from 'vitest';
import { projectWorkRuntime } from './work-runtime.js';

it('[WORK-W07] [WORK-W06] keeps reported zero and leaves missing or previous-turn details absent', () => {
  const workId = asWorkId('work');
  const nodeId = asNodeId('step');
  const runId = asRunId('run');
  const turnId = asTurnId('turn');
  const otherTurn: TurnRecord = {
    turnId: asTurnId('old'),
    index: 0,
    origin: { kind: 'work', workId, nodeId, attempt: 1 },
    status: 'completed',
    session: 'new',
    model: 'old-model',
    permission: { mode: 'auto' },
    inputRef: { sha256: '', size: 0, mime: 'text/plain' },
    startedAtMs: 1,
    endedAtMs: 2,
    usage: { totalTokens: 500 },
  };
  const currentTurn: TurnRecord = {
    ...otherTurn,
    turnId,
    index: 1,
    origin: { kind: 'work', workId, nodeId, attempt: 2 },
    model: 'default',
    usage: { totalTokens: 0, source: 'reported' },
  };
  const node: NodeState = {
    id: nodeId,
    attempt: 2,
    history: [],
    stale: false,
    status: 'failed',
    turnId,
    runId,
    error: { code: 'NODE_EXECUTION_FAILED', message: 'stage failed' },
  };
  const work = { ...initialWorkState, id: workId, nodes: { [nodeId]: node } };
  const project = (...turns: TurnRecord[]) =>
    projectWorkRuntime(work, () => ({ ...initialRunState, id: runId, turns })).nodes[nodeId];

  const frozen = {
    engine: 'codex',
    target: { kind: 'model', id: 'frozen' },
    sources: { model: 'node_override' },
  } as const;
  expect(project({ ...currentTurn, resolvedModelConfig: frozen })?.runtime?.modelProjection).toEqual({
    kind: 'recorded',
    config: frozen,
  });
  expect(project({ ...currentTurn, model: 'legacy' })?.runtime?.modelProjection).toEqual({
    kind: 'unknown',
    legacyModel: 'legacy',
  });
  expect(project(otherTurn)).toBe(node);
  expect(project(otherTurn, { ...currentTurn, usage: { source: 'unreported' } })).toBe(node);
  expect(project(otherTurn, currentTurn)).toEqual({
    ...node,
    runtime: { usage: { totalTokens: 0, source: 'reported' } },
  });
});
