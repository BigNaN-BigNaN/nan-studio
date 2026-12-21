import { parseStageContractMarkdown } from '@nan-studio/protocol';
import { describe, expect, it } from 'vitest';
import { EMBEDDED_BUILTIN_ASSETS } from './builtin-defaults.js';

const EXPECTED_STAGE_KEYS = [
  'stage-spec-align',
  'stage-spec-revise',
  'stage-implement',
  'stage-fix-from-review',
  'stage-review',
  'stage-conflict-resolve',
] as const;

describe('embedded OFS-style stage prompt contracts', () => {
  it('parses all builtin stage contracts with valid mode, inputs, outputs and transitions', () => {
    for (const key of EXPECTED_STAGE_KEYS) {
      const raw = EMBEDDED_BUILTIN_ASSETS.prompts[key];
      expect(raw, `missing builtin prompt ${key}`).toBeDefined();
      const parsed = parseStageContractMarkdown(raw!);
      expect(parsed, `failed to parse stage contract ${key}`).not.toBeNull();
      expect(parsed?.contract.inputs.length).toBeGreaterThan(0);
      expect(parsed?.contract.outputs.length).toBeGreaterThan(0);
      expect(parsed?.contract.to.length).toBeGreaterThan(0);
      expect(parsed?.body.length).toBeGreaterThan(10);
    }

    const align = parseStageContractMarkdown(EMBEDDED_BUILTIN_ASSETS.prompts['stage-spec-align']!);
    const revise = parseStageContractMarkdown(EMBEDDED_BUILTIN_ASSETS.prompts['stage-spec-revise']!);
    const impl = parseStageContractMarkdown(EMBEDDED_BUILTIN_ASSETS.prompts['stage-implement']!);
    expect(align?.contract.mode).toBe('cowork');
    expect(revise?.contract.mode).toBe('cowork');
    expect(impl?.contract.mode).toBe('auto');
  });
});
