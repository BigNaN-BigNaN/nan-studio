import { expect, it, vi } from 'vitest';
import { parseCliArgs } from '../../args.js';
import { runPlanCommand } from './plan.js';

const client = vi.hoisted(() => ({
  previewCompletedNodeDelete: vi.fn(),
  dispatch: vi.fn(),
  dispose: vi.fn(),
}));
vi.mock('../../connect.js', () => ({ connectClient: async () => ({ ok: true, value: client }) }));

it('[PLAN-P15] previews a completed leaf and requires confirmation of the same version', async () => {
  const stdout = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
  const invoke = (...flags: string[]) =>
    runPlanCommand(
      parseCliArgs(['plan', 'delete-completed', 'p1', 'n1', ...flags]),
      'delete-completed',
      { channel: 'test', homeDir: '.' },
      true,
    );
  try {
    client.previewCompletedNodeDelete.mockResolvedValue({
      ok: true,
      value: {
        status: 'allowed',
        expectedSeq: 7,
        downstreamCount: 0,
        planId: 'p1',
        planNodeId: 'n1',
        message: '',
      },
    });
    client.dispatch.mockResolvedValue({ ok: true, value: { toSeq: 8 } });
    expect(await invoke()).toBe(0);
    expect(client.previewCompletedNodeDelete).toHaveBeenCalledWith('p1', 'n1');
    expect(await invoke('--confirm-seq', '6')).not.toBe(0);
    expect(client.dispatch).not.toHaveBeenCalled();
    expect(await invoke('--confirm-seq', '7')).toBe(0);
    expect(client.dispatch).toHaveBeenCalledExactlyOnceWith({
      type: 'plan.completed_node_delete',
      planId: 'p1',
      planNodeId: 'n1',
      by: 'human',
      expectedSeq: 7,
    });
  } finally {
    stdout.mockRestore();
  }
});
