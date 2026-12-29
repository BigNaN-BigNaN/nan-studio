import { expect, it } from 'vitest';
import { resolveAssistantEngine } from './assistant-engine.js';

it('[WEB-N01] distinguishes pending probes, explicit choices and external fallback order', () => {
  const statuses = [
    { id: 'native', available: true },
    { id: 'codex', available: true },
    { id: 'agy', available: true },
    { id: 'cursor', available: false },
  ] as const;
  expect(resolveAssistantEngine({ statuses: undefined })).toEqual({ kind: 'pending' });
  expect(resolveAssistantEngine({ statuses, explicit: 'cursor' })).toMatchObject({
    kind: 'unavailable',
    engine: 'cursor',
  });
  expect(resolveAssistantEngine({ statuses, explicit: 'native' })).toEqual({
    kind: 'ready',
    engine: 'native',
    source: 'explicit',
  });
  expect(resolveAssistantEngine({ statuses, orchestrator: 'cursor', defaultEngine: 'codex' })).toEqual({
    kind: 'ready',
    engine: 'codex',
    source: 'default',
  });
  expect(resolveAssistantEngine({ statuses })).toEqual({ kind: 'ready', engine: 'agy', source: 'available' });
  expect(resolveAssistantEngine({ statuses: statuses.slice(0, 1) })).toMatchObject({ kind: 'unavailable' });
});
