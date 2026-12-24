import { describe, expect, it } from 'vitest';
import { canvasMaterialNodeSchema } from './index.js';

const turn = {
  id: 'turn',
  title: 'Turn',
  x: 0,
  y: 0,
  width: 200,
  height: 100,
  createdAtMs: 0,
  source: {
    kind: 'turn',
    runId: 'run',
    turnId: 'turn',
    turnIndex: 1,
    snapshotHash: 'a'.repeat(64),
  },
  snapshot: {
    kind: 'turn',
    userPrompt: 'Question',
    assistantText: 'Original',
    partCount: 1,
    truncated: false,
  },
};

describe('turn material schema', () => {
  it('[PLAN-B19] preserves both supported edit forms and the legacy original', () => {
    expect(canvasMaterialNodeSchema.parse(turn)).toEqual(turn);
    for (const editedBody of [
      { kind: 'inline', text: '  - [x] Updated\n' },
      { kind: 'blob', ref: { sha256: 'a'.repeat(64), size: 12_001, mime: 'text/plain' } },
    ]) {
      const input = { ...turn, snapshot: { ...turn.snapshot, editedBody } };
      expect(canvasMaterialNodeSchema.parse(input)).toEqual(input);
    }
  });

  it('[PLAN-B19] rejects blank text, oversized inline text, invalid references, and ambiguous edits', () => {
    for (const editedBody of [
      { kind: 'inline', text: '  \n' },
      { kind: 'inline', text: 'a'.repeat(12_001) },
      { kind: 'blob', ref: { sha256: 'wrong', size: 100, mime: 'text/plain' } },
      { kind: 'blob', ref: { sha256: 'a'.repeat(64), size: 100, mime: 'image/png' } },
      { kind: 'inline', text: 'Updated', ref: {} },
      null,
    ]) {
      expect(
        canvasMaterialNodeSchema.safeParse({ ...turn, snapshot: { ...turn.snapshot, editedBody } }).success,
      ).toBe(false);
    }
  });
});
