import { describe, expect, it } from 'vitest';
import { PROTOCOL_VERSION } from './index.js';

describe('protocol smoke', () => {
  it('exports protocol version', () => {
    expect(PROTOCOL_VERSION).toEqual({ major: 1, minor: 11 });
  });
});
