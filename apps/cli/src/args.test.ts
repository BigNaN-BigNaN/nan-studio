import { describe, expect, it } from 'vitest';
import { parseCliArgs, permissionDecision } from './args.js';

describe('permissionDecision', () => {
  const decide = (...flags: string[]) =>
    permissionDecision(parseCliArgs(['run', 'decide', 'r1', 'q1', ...flags]));

  it('never turns a denial into an approval', () => {
    expect(decide('--deny')).toBe('deny');
    expect(decide('--deny', '命令有风险')).toBe('deny');
    expect(decide('--deny=命令有风险')).toBe('deny');
    expect(decide('--allow')).toBe('allow');
  });

  it('refuses to guess when the flag is missing, misspelled, negated or contradictory', () => {
    expect(decide()).toBeUndefined();
    expect(decide('--dney')).toBeUndefined();
    expect(decide('--deny=false')).toBeUndefined();
    expect(decide('--allow', '--deny')).toBeUndefined();
  });
});
