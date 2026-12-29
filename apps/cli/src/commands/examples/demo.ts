import { asNodeId, asPlanId, asWorkId, ok } from '@nan-studio/protocol';
import type { ParsedArgs } from '../../args.js';
import { connectClient, type ResolvedTarget } from '../../connect.js';
import { emitResult } from '../../output.js';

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
    const planId = asPlanId(`demo-plan-${suffix}`);

    const cRes = await client.dispatch({
      type: 'plan.create',
      planId,
      scope: { kind: 'global' },
      title: 'Demo Plan Topology',
      goal: 'Demonstrate live topological Plan + simulated Work',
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
      ok({ planId, workId }),
      json,
      (v) => `Created demo plan=${v.planId} and started work=${v.workId}`,
    );
  } finally {
    client.dispose();
  }
}
