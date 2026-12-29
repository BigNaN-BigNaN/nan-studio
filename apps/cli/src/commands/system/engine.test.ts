import { expect, it, vi } from 'vitest';
import { parseCliArgs } from '../../args.js';
import { runEngineCommand } from './engine.js';

const client = vi.hoisted(() => ({
  getEngineModels: vi.fn(),
  previewModelConfig: vi.fn(),
  dispose: vi.fn(),
}));
vi.mock('../../connect.js', () => ({ connectClient: async () => ({ ok: true, value: client }) }));
it('[CHAT-E06] [CHAT-E07] prints catalog source, variants and structured preview errors', async () => {
  const stdout = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
  const target = { channel: 'test', homeDir: '.' } as const;
  try {
    client.getEngineModels.mockResolvedValue({
      ok: true,
      value: {
        catalog: {
          source: { kind: 'cache', origin: 'dynamic' },
          effectiveDefault: { sources: { model: 'cli_default' } },
          groups: [{ variants: [{ id: 'real' }], capabilities: { reasoningEfforts: ['high'] } }],
        },
      },
    });
    expect(await runEngineCommand(parseCliArgs(['engine', 'models', 'codex']), 'models', target, false)).toBe(
      0,
    );
    expect(stdout.mock.calls.flat().join('')).toMatch(/cache.*dynamic[\s\S]*cli_default[\s\S]*real.*high/);
    client.previewModelConfig.mockResolvedValue({
      ok: false,
      error: { code: 'MODEL_PARAMETER_UNSUPPORTED', message: 'invalid' },
    });
    expect(
      await runEngineCommand(
        parseCliArgs(['engine', 'preview', 'codex', '--model-config', '{"fast":"on"}']),
        'preview',
        target,
        true,
      ),
    ).not.toBe(0);
    expect(client.previewModelConfig).toHaveBeenCalledWith({ engine: 'codex', modelConfig: { fast: 'on' } });
    expect(stdout.mock.calls.flat().join('')).toContain('MODEL_PARAMETER_UNSUPPORTED');
  } finally {
    stdout.mockRestore();
  }
});
