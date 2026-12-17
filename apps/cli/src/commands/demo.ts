import { asCaseId, asNodeId, asWorkId, ok } from '@nan-studio/protocol';
import type { ParsedArgs } from '../args.js';
import { connectClient, type ResolvedTarget } from '../connect.js';
import { emitResult } from '../output.js';

export async function runDemoCommand(
  _args: ParsedArgs,
  target: ResolvedTarget,
  json: boolean,
): Promise<number> {
  const conn = await connectClient(target);
  if (!conn.ok) return emitResult('demo', conn, json);
  const client = conn.value;

  try {
    const suffix = Date.now().toString(36);
    const workId = asWorkId(`demo-work-${suffix}`);
    const caseId = asCaseId(`demo-case-${suffix}`);

    const cRes = await client.dispatch({
      type: 'case.create',
      caseId,
      scope: { kind: 'global' },
      title: 'Demo Case Topology',
      goal: 'Demonstrate live topological Case + simulated Work',
    });
    if (!cRes.ok) return emitResult('demo', cRes, json);

    const wRes = await client.dispatch({
      type: 'work.create',
      workId,
      title: 'Demo Simulated Work',
      goal: 'Verify end-to-end execution',
      source: {
        kind: 'linear',
        steps: [
          { kind: 'task', id: asNodeId('plan'), name: 'Plan Step', executor: { kind: 'simulated' } },
          { kind: 'task', id: asNodeId('build'), name: 'Build Step', executor: { kind: 'simulated' } },
        ],
      },
    });
    if (!wRes.ok) return emitResult('demo', wRes, json);

    await client.dispatch({ type: 'work.start', workId });
    return emitResult(
      'demo',
      ok({ caseId, workId }),
      json,
      (v) => `Created demo case=${v.caseId} and started work=${v.workId}`,
    );
  } finally {
    client.dispose();
  }
}
