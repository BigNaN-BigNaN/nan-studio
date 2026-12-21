import type { CompileEnv, EventEnvelope, IdKind, IdOf, WorkEvent, WorkState } from '@nan-studio/protocol';
import { asNodeId, asWorkId, evolveWork, initialWorkState, makeError } from '@nan-studio/protocol';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { compile } from '../flow/compile.js';
import type { DecideContext } from '../kernel/decider.js';
import { type PreprocessedWorkCreate, type WorkInput, workDecider } from './decider.js';

const env: CompileEnv = { configGeneration: 1, agents: {}, workspaces: {} };

describe('workDecider property test (AC-8)', () => {
  it('fold(all emitted events) deep-equals state across arbitrary command/signal sequences', () => {
    const ir = compile(
      {
        kind: 'linear',
        steps: [
          { kind: 'task', id: asNodeId('t1'), name: 'T1', executor: { kind: 'simulated' } },
          { kind: 'gate', id: asNodeId('g1'), name: 'G1' },
        ],
      },
      'linear',
      env,
    );
    if (!ir.ok) throw new Error('compile failed');

    const opArb = fc.constantFrom(
      'start',
      'complete_t1',
      'fail_t1',
      'retry_t1',
      'approve_g1',
      'reject_g1',
      'cancel',
    );

    void fc.assert(
      fc.property(fc.array(opArb, { minLength: 1, maxLength: 20 }), (ops) => {
        let seq = 0;
        const ctx: DecideContext = {
          nowMs: 1000,
          newId: <K extends IdKind>(kind: K): IdOf<K> => `${kind}_${++seq}` as IdOf<K>,
        };

        const allEvents: EventEnvelope<WorkEvent['type'], WorkEvent['payload']>[] = [];
        let state: WorkState = initialWorkState;

        const step = (input: WorkInput): void => {
          const res = workDecider.decide(state, input, ctx);
          if (!res.ok) return;
          for (const ev of res.value) {
            allEvents.push(ev);
            state = workDecider.evolve(state, ev);
          }
        };

        const createCmd: PreprocessedWorkCreate = {
          type: 'work.create',
          workId: asWorkId('w_prop'),
          title: 'Prop',
          goal: 'Prop',
          source: { kind: 'linear', steps: [] },
          plan: ir.value,
          planSource: { kind: 'linear' },
          definitions: { configGeneration: 1, agents: {} },
        };
        step({ source: 'command', command: createCmd });

        for (const op of ops) {
          const t1 = state.nodes[asNodeId('t1')];
          const g1 = state.nodes[asNodeId('g1')];
          if (op === 'start') {
            step({ source: 'command', command: { type: 'work.start', workId: state.id } });
          } else if (op === 'complete_t1' && t1?.status === 'running') {
            step({
              source: 'signal',
              signal: {
                type: 'node.outcome_reported',
                nodeId: asNodeId('t1'),
                turnId: t1.turnId,
                runId: null,
                outcome: { kind: 'completed', output: { summary: 'ok' } },
              },
            });
          } else if (op === 'fail_t1' && t1?.status === 'running') {
            step({
              source: 'signal',
              signal: {
                type: 'node.outcome_reported',
                nodeId: asNodeId('t1'),
                turnId: t1.turnId,
                runId: null,
                outcome: { kind: 'failed', error: makeError('NODE_EXECUTION_FAILED', 'fail') },
              },
            });
          } else if (op === 'retry_t1' && t1) {
            step({
              source: 'command',
              command: { type: 'node.retry', workId: state.id, nodeId: asNodeId('t1'), attempt: t1.attempt },
            });
          } else if (op === 'approve_g1' && g1) {
            step({
              source: 'command',
              command: {
                type: 'node.approve',
                workId: state.id,
                nodeId: asNodeId('g1'),
                attempt: g1.attempt,
              },
            });
          } else if (op === 'reject_g1' && g1) {
            step({
              source: 'command',
              command: {
                type: 'node.reject',
                workId: state.id,
                nodeId: asNodeId('g1'),
                attempt: g1.attempt,
                reason: 'redo',
              },
            });
          } else if (op === 'cancel') {
            step({ source: 'command', command: { type: 'work.cancel', workId: state.id } });
          }
        }

        const folded = allEvents.reduce(evolveWork, initialWorkState);
        expect(folded).toEqual(state);
        expect(allEvents.map((e) => e.seq)).toEqual(allEvents.map((_, idx) => idx + 1));
      }),
      { numRuns: 50 },
    );
  });

  it('fold(all emitted events) deep-equals state across cowork, signoff, and stage_append sequences', () => {
    const ir = compile(
      {
        kind: 'linear',
        steps: [
          { kind: 'task', id: asNodeId('t1'), name: 'T1', mode: 'cowork', executor: { kind: 'simulated' } },
          { kind: 'gate', id: asNodeId('g1'), name: 'G1' },
        ],
      },
      'linear',
      env,
    );
    if (!ir.ok) throw new Error('compile failed');

    const opArb = fc.constantFrom(
      'start',
      'complete_t1',
      'patch_bb',
      'signoff_t1',
      'append_stage',
      'approve_g1',
      'cancel',
    );

    void fc.assert(
      fc.property(fc.array(opArb, { minLength: 1, maxLength: 18 }), (ops) => {
        let seq = 0;
        let appendIdx = 0;
        const ctx: DecideContext = {
          nowMs: 1000,
          newId: <K extends IdKind>(kind: K): IdOf<K> => `${kind}_${++seq}` as IdOf<K>,
        };

        const allEvents: EventEnvelope<WorkEvent['type'], WorkEvent['payload']>[] = [];
        let state: WorkState = initialWorkState;

        const step = (input: WorkInput): void => {
          const res = workDecider.decide(state, input, ctx);
          if (!res.ok) return;
          for (const ev of res.value) {
            allEvents.push(ev);
            state = workDecider.evolve(state, ev);
          }
        };

        step({
          source: 'command',
          command: {
            type: 'work.create',
            workId: asWorkId('w_prop_cw'),
            title: 'Prop Cowork',
            goal: 'Prop Cowork',
            source: { kind: 'linear', steps: [] },
            plan: ir.value,
            planSource: { kind: 'linear' },
            definitions: { configGeneration: 1, agents: {} },
          } satisfies PreprocessedWorkCreate,
        });

        for (const op of ops) {
          const t1 = state.nodes[asNodeId('t1')];
          const g1 = state.nodes[asNodeId('g1')];
          if (op === 'start') {
            step({ source: 'command', command: { type: 'work.start', workId: state.id } });
          } else if (op === 'complete_t1' && t1?.status === 'running') {
            step({
              source: 'signal',
              signal: {
                type: 'node.outcome_reported',
                nodeId: asNodeId('t1'),
                turnId: t1.turnId,
                runId: null,
                outcome: { kind: 'completed', output: { summary: 'cw draft' } },
              },
            });
          } else if (op === 'patch_bb') {
            step({
              source: 'command',
              command: {
                type: 'blackboard.patch',
                workId: state.id,
                name: 'vars.k',
                value: `v_${seq}`,
                seenSeq: state.lastSeq,
              },
            });
          } else if (op === 'signoff_t1' && t1) {
            step({
              source: 'command',
              command: {
                type: 'node.cowork_signoff',
                workId: state.id,
                nodeId: asNodeId('t1'),
                attempt: t1.attempt,
                seenSeq: state.lastSeq,
              },
            });
          } else if (op === 'append_stage') {
            step({
              source: 'command',
              command: {
                type: 'work.stage_append',
                workId: state.id,
                nodeId: asNodeId(`dyn_${++appendIdx}`),
                name: `Dyn ${appendIdx}`,
                executor: { kind: 'simulated' },
              },
            });
          } else if (op === 'approve_g1' && g1) {
            step({
              source: 'command',
              command: {
                type: 'node.approve',
                workId: state.id,
                nodeId: asNodeId('g1'),
                attempt: g1.attempt,
              },
            });
          } else if (op === 'cancel') {
            step({ source: 'command', command: { type: 'work.cancel', workId: state.id } });
          }
        }

        const folded = allEvents.reduce(evolveWork, initialWorkState);
        expect(folded).toEqual(state);
        expect(allEvents.map((e) => e.seq)).toEqual(allEvents.map((_, idx) => idx + 1));
      }),
      { numRuns: 50 },
    );
  });
});
