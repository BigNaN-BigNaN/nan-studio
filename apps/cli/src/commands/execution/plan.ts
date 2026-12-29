import type { AssistMode, CanvasIsolation } from '@nan-studio/protocol';
import {
  asAgentId,
  asPlanId,
  asPlanNodeId,
  asRunId,
  asTurnId,
  asWorkspaceId,
  DEFAULT_RECOVERY_POLICY,
  err,
  isRecoveryPolicy,
  makeError,
} from '@nan-studio/protocol';
import { boolFlag, type ParsedArgs, strFlag } from '../../args.js';
import { connectClient, type ResolvedTarget } from '../../connect.js';
import { emitResult } from '../../output.js';

export async function runPlanCommand(
  args: ParsedArgs,
  action: string | undefined,
  target: ResolvedTarget,
  json: boolean,
): Promise<number> {
  const conn = await connectClient(target);
  if (!conn.ok) return emitResult('plan', conn, json);
  const client = conn.value;

  try {
    if (action === 'list' || action === undefined) {
      return emitResult('plan.list', await client.listPlans(), json, (items) =>
        items.map((c) => `${c.id}\t${c.status}\t${c.canvasIsolation}\t${c.title}`).join('\n'),
      );
    }
    if (action === 'run') {
      const flowId = args.positionals[2];
      const workspace = strFlag(args, 'workspace');
      const title = strFlag(args, 'title') ?? flowId;
      const goal = strFlag(args, 'goal') ?? title;
      if (!workspace || !flowId || !title || !goal || !boolFlag(args, 'confirm'))
        return emitResult(
          'plan.run',
          err(
            makeError(
              'INVALID_COMMAND_PAYLOAD',
              '用法 nan plan run <子规划> --workspace <工作区> --confirm [--input <JSON>]',
            ),
          ),
          json,
        );
      const workspaceId = asWorkspaceId(workspace);
      const config = await client.getConfigSnapshot(workspaceId);
      if (!config.ok) return emitResult('plan.run', config, json);
      const entry = config.value.flows.find((f) => f.id === flowId);
      if (!config.value.workspaces.some((w) => w.id === workspaceId) || entry?.status !== 'valid')
        return emitResult(
          'plan.run',
          err(makeError('INVALID_COMMAND_PAYLOAD', '工作区或子规划不可用')),
          json,
        );
      let input: Record<string, import('@nan-studio/protocol').JsonValue>;
      try {
        input = JSON.parse(strFlag(args, 'input') ?? '{}');
        if (!input || typeof input !== 'object' || Array.isArray(input)) throw Error();
      } catch {
        return emitResult('plan.run', err(makeError('INVALID_COMMAND_PAYLOAD', '入参须为 JSON 对象')), json);
      }
      const created = await client.dispatch({
        type: 'plan.create',
        scope: { kind: 'workspace', workspaceId },
        title,
        goal,
      });
      if (!created.ok) return emitResult('plan.run', created, json);
      const planId = asPlanId(created.value.streamId.replace(/^plan:/, ''));
      return emitResult(
        'plan.run',
        await client.dispatch({
          type: 'plan.branch_add',
          planId,
          kind: 'work',
          workspaceId,
          flowId,
          flowInput: input,
          title,
          goal,
          draft: false,
        }),
        json,
      );
    }
    if (action === 'show') {
      const id = args.positionals[2];
      if (!id)
        return emitResult('plan.show', err(makeError('INVALID_COMMAND_PAYLOAD', 'Missing planId')), json);
      return emitResult('plan.show', await client.getPlan(asPlanId(id)), json);
    }
    if (action === 'recovery') {
      const id = args.positionals[2];
      if (!id) return emitResult(action, err(makeError('INVALID_COMMAND_PAYLOAD', '请指定规划编号')), json);
      const planId = asPlanId(id);
      const result = await client.getPlan(planId);
      if (!result.ok) return emitResult(action, result, json);
      const plan = result.value;
      const control = args.positionals[3];
      const policy = plan.settings.recovery ?? DEFAULT_RECOVERY_POLICY;
      if (!control)
        return emitResult(action, { ok: true, value: { policy, recoveries: plan.recoveries ?? [] } }, json);
      if (control === 'set') {
        const recovery = {
          mode: strFlag(args, 'mode') ?? policy.mode,
          scope: strFlag(args, 'scope') ?? policy.scope,
          maxAttempts: Number(strFlag(args, 'max') ?? policy.maxAttempts),
        };
        if (!isRecoveryPolicy(recovery))
          return emitResult(
            action,
            err(makeError('INVALID_COMMAND_PAYLOAD', '恢复策略、范围或次数无效')),
            json,
          );
        return emitResult(
          action,
          await client.dispatch({ type: 'plan.set_settings', planId, settings: { recovery } }),
          json,
        );
      }
      const record = plan.recoveries?.find((r) => r.id === args.positionals[4]);
      if (!record || !['reset', 'cancel', 'dismiss'].includes(control))
        return emitResult(
          action,
          err(makeError('INVALID_COMMAND_PAYLOAD', '请指定重置、取消或放弃操作及恢复编号')),
          json,
        );
      return emitResult(
        action,
        await client.dispatch({
          type:
            control === 'reset'
              ? 'plan.recovery_reset'
              : control === 'cancel'
                ? 'plan.recovery_cancel'
                : 'plan.recovery_dismiss',
          planId,
          recoveryId: record.id,
          seenSeq: plan.lastSeq,
        }),
        json,
      );
    }
    if (action === 'create') {
      const title = strFlag(args, 'title') ?? args.positionals[2] ?? 'Untitled Plan';
      const goal = strFlag(args, 'goal') ?? title;
      const planId = strFlag(args, 'id');
      const workspaceId = strFlag(args, 'workspace');
      const isolation = strFlag(args, 'isolation') as CanvasIsolation | undefined;
      return emitResult(
        'plan.create',
        await client.dispatch({
          type: 'plan.create',
          ...(planId ? { planId: asPlanId(planId) } : {}),
          scope: workspaceId
            ? { kind: 'workspace', workspaceId: asWorkspaceId(workspaceId) }
            : { kind: 'global' },
          title,
          goal,
          ...(isolation ? { canvasIsolation: isolation } : {}),
        }),
        json,
      );
    }
    if (action === 'claim-handoff') {
      const runId = args.positionals[2];
      if (!runId) {
        return emitResult(
          'plan.claim_handoff',
          err(makeError('INVALID_COMMAND_PAYLOAD', 'Usage: nan plan claim-handoff <runId>')),
          json,
        );
      }
      const planId = strFlag(args, 'plan-id');
      const title = strFlag(args, 'title');
      return emitResult(
        'plan.claim_handoff',
        await client.dispatch({
          type: 'plan.claim_handoff',
          runId: asRunId(runId),
          ...(planId ? { planId: asPlanId(planId) } : {}),
          ...(title ? { title } : {}),
        }),
        json,
      );
    }
    if (
      action === 'delete-completed' ||
      action === 'redraft' ||
      action === 'retry' ||
      action === 'repair-confirm' ||
      action === 'replan'
    ) {
      const id = args.positionals[2],
        target = args.positionals[3];
      if (!id || !target)
        return emitResult(
          action,
          err(makeError('INVALID_COMMAND_PAYLOAD', '请指定规划和节点或修复编号')),
          json,
        );
      const planId = asPlanId(id),
        planNodeId = asPlanNodeId(target);
      if (action === 'delete-completed') {
        const preview = await client.previewCompletedNodeDelete(planId, planNodeId);
        const confirmed = strFlag(args, 'confirm-seq');
        if (!preview.ok || confirmed === undefined) return emitResult(action, preview, json);
        if (confirmed !== String(preview.value.expectedSeq))
          return emitResult(action, err(makeError('STALE_VIEW', '规划状态已变化，请重新确认删除范围')), json);
        if (preview.value.status !== 'allowed')
          return emitResult(action, err(makeError('INVALID_STATE_TRANSITION', preview.value.message)), json);
        return emitResult(
          action,
          await client.dispatch({
            type: 'plan.completed_node_delete',
            planId,
            planNodeId,
            expectedSeq: preview.value.expectedSeq,
            by: 'human',
          }),
          json,
        );
      }
      const result = await client.getPlan(planId);
      if (!result.ok) return emitResult(action, result, json);
      const seenSeq = result.value.lastSeq;
      if (action === 'retry')
        return emitResult(
          action,
          await client.dispatch({ type: 'plan.node_retry', planId, planNodeId, seenSeq }),
          json,
        );
      if (action === 'repair-confirm')
        return emitResult(
          action,
          await client.dispatch({
            type: 'plan.repair_confirm',
            planId,
            repairId: target as import('@nan-studio/protocol').RepairId,
            seenSeq,
          }),
          json,
        );
      if (action === 'replan')
        return emitResult(
          action,
          await client.dispatch({
            type: 'assistant.chat',
            planId,
            anchorNodeId: planNodeId,
            text: args.positionals[4] ?? '根据失败原因继续规划修复节点',
          }),
          json,
        );
      const preview = await client.previewPlanRedraft(planId, planNodeId);
      if (!preview.ok || strFlag(args, 'confirm-seq') !== String(preview.value.seenSeq))
        return emitResult(action, preview, json);
      return emitResult(
        action,
        await client.dispatch({
          type: 'plan.subgraph_redraft',
          planId,
          planNodeId,
          seenSeq: preview.value.seenSeq,
          confirmedNodeIds: preview.value.nodeIds,
        }),
        json,
      );
    }
    if (action === 'chat') {
      const planId = args.positionals[2];
      const text = strFlag(args, 'text') ?? args.positionals.slice(3).join(' ');
      if (!planId || !text) {
        return emitResult(
          'plan.chat',
          err(makeError('INVALID_COMMAND_PAYLOAD', 'Usage: nan plan chat <planId> <text>')),
          json,
        );
      }
      return emitResult(
        'assistant.chat',
        await client.dispatch({ type: 'assistant.chat', planId: asPlanId(planId), text }),
        json,
      );
    }
    if (action === 'assistant-abort') {
      const planId = args.positionals[2];
      const seqRaw = strFlag(args, 'seq');
      const seqNum = seqRaw !== undefined ? Number(seqRaw) : Number.NaN;
      const anchor = strFlag(args, 'anchor');
      if (!planId || !Number.isInteger(seqNum) || seqNum <= 0) {
        return emitResult(
          'assistant.abort',
          err(
            makeError(
              'INVALID_COMMAND_PAYLOAD',
              'Usage: nan plan assistant-abort <planId> --seq <requestSeq> [--anchor <planNodeId>]',
            ),
          ),
          json,
        );
      }
      return emitResult(
        'assistant.abort',
        await client.dispatch({
          type: 'assistant.abort',
          planId: asPlanId(planId),
          requestSeq: seqNum,
          ...(anchor ? { anchorNodeId: asPlanNodeId(anchor) } : {}),
        }),
        json,
      );
    }
    if (action === 'branch-add') {
      const planId = args.positionals[2];
      const title = strFlag(args, 'title') ?? args.positionals[3];
      if (!planId || !title) {
        return emitResult(
          'plan.branch_add',
          err(makeError('INVALID_COMMAND_PAYLOAD', 'Usage: nan plan branch-add <planId> <title>')),
          json,
        );
      }
      const kind = (strFlag(args, 'kind') as 'work' | 'run' | 'wait' | 'planner' | undefined) ?? 'work';
      const parent = strFlag(args, 'parent');
      const turn = strFlag(args, 'turn');
      const supplement = strFlag(args, 'supplement');
      const extra = supplement === undefined ? {} : { supplement };
      if (turn !== undefined && (!parent || kind !== 'planner')) {
        return emitResult(
          'plan.branch_add',
          err(makeError('INVALID_COMMAND_PAYLOAD', '--turn 需要同时指定 --kind planner 与 --parent')),
          json,
        );
      }
      const agentId = strFlag(args, 'agent');
      const workspaceId = strFlag(args, 'workspace');
      return emitResult(
        'plan.branch_add',
        await client.dispatch({
          type: 'plan.branch_add',
          planId: asPlanId(planId),
          kind,
          title,
          ...(kind === 'planner'
            ? {
                plannerInput:
                  turn && parent
                    ? {
                        kind: 'conversation' as const,
                        sourceNodeId: asPlanNodeId(parent),
                        turnId: asTurnId(turn),
                        ...extra,
                      }
                    : { kind: 'manual' as const, ...extra },
              }
            : {}),
          draft: boolFlag(args, 'draft'),
          ...(parent ? { parentNodeId: asPlanNodeId(parent) } : {}),
          ...(agentId ? { agentId: asAgentId(agentId) } : {}),
          ...(workspaceId ? { workspaceId: asWorkspaceId(workspaceId) } : {}),
        }),
        json,
      );
    }
    if (action === 'branch-confirm') {
      const planId = args.positionals[2];
      const nodeId = args.positionals[3];
      if (!planId) {
        return emitResult(
          'plan.branch_confirm',
          err(makeError('INVALID_COMMAND_PAYLOAD', 'Usage: nan plan branch-confirm <planId> [planNodeId]')),
          json,
        );
      }
      return emitResult(
        'plan.branch_confirm',
        await client.dispatch({
          type: 'plan.branch_confirm',
          planId: asPlanId(planId),
          ...(nodeId ? { planNodeIds: [asPlanNodeId(nodeId)] } : {}),
        }),
        json,
      );
    }
    if (action === 'join-add') {
      const planId = args.positionals[2];
      const title = strFlag(args, 'title') ?? 'Integration Join';
      const depsRaw = strFlag(args, 'depends-on') ?? '';
      const dependsOn = depsRaw
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
        .map(asPlanNodeId);
      if (!planId) {
        return emitResult(
          'plan.join_add',
          err(makeError('INVALID_COMMAND_PAYLOAD', 'Usage: nan plan join-add <planId> --depends-on a,b')),
          json,
        );
      }
      return emitResult(
        'plan.join_add',
        await client.dispatch({
          type: 'plan.join_add',
          planId: asPlanId(planId),
          title,
          dependsOn,
          draft: boolFlag(args, 'draft'),
        }),
        json,
      );
    }
    if (action === 'wait-feed') {
      const planId = args.positionals[2];
      const nodeId = args.positionals[3];
      const note = strFlag(args, 'note') ?? args.positionals.slice(4).join(' ');
      if (!planId || !nodeId || !note) {
        return emitResult(
          'plan.wait_feed',
          err(makeError('INVALID_COMMAND_PAYLOAD', 'Usage: nan plan wait-feed <planId> <waitNodeId> <note>')),
          json,
        );
      }
      return emitResult(
        'plan.wait_feed',
        await client.dispatch({
          type: 'plan.wait_feed',
          planId: asPlanId(planId),
          planNodeId: asPlanNodeId(nodeId),
          note,
        }),
        json,
      );
    }
    if (action === 'isolation') {
      const planId = args.positionals[2];
      const isolation = args.positionals[3] as CanvasIsolation | undefined;
      if (!planId || (isolation !== 'shared' && isolation !== 'parallel' && isolation !== 'direct')) {
        return emitResult(
          'plan.set_isolation',
          err(
            makeError('INVALID_COMMAND_PAYLOAD', 'Usage: nan plan isolation <planId> shared|parallel|direct'),
          ),
          json,
        );
      }
      return emitResult(
        'plan.set_isolation',
        await client.dispatch({
          type: 'plan.set_isolation',
          planId: asPlanId(planId),
          isolation,
          confirmDiscard: boolFlag(args, 'confirm-discard'),
        }),
        json,
      );
    }
    if (action === 'assist') {
      const planId = args.positionals[2];
      if (!planId) {
        return emitResult(
          'plan.set_assist',
          err(makeError('INVALID_COMMAND_PAYLOAD', 'Missing planId')),
          json,
        );
      }
      const branch = strFlag(args, 'branch') as AssistMode | undefined;
      const join = strFlag(args, 'join') as AssistMode | undefined;
      return emitResult(
        'plan.set_assist',
        await client.dispatch({
          type: 'plan.set_assist',
          planId: asPlanId(planId),
          ...(branch ? { branchAssist: branch } : {}),
          ...(join ? { joinAssist: join } : {}),
        }),
        json,
      );
    }
    if (action === 'ask-next') {
      const planId = args.positionals[2];
      if (!planId)
        return emitResult('plan.ask_next', err(makeError('INVALID_COMMAND_PAYLOAD', 'Missing planId')), json);
      const prompt = strFlag(args, 'prompt');
      return emitResult(
        'plan.ask_next',
        await client.dispatch({
          type: 'plan.ask_next',
          planId: asPlanId(planId),
          ...(prompt ? { prompt } : {}),
        }),
        json,
      );
    }
    if (action === 'close') {
      const planId = args.positionals[2];
      if (!planId)
        return emitResult('plan.close', err(makeError('INVALID_COMMAND_PAYLOAD', 'Missing planId')), json);
      return emitResult(
        'plan.close',
        await client.dispatch({ type: 'plan.close', planId: asPlanId(planId) }),
        json,
      );
    }
    if (action === 'delete') {
      const planId = args.positionals[2];
      if (!planId)
        return emitResult('plan.delete', err(makeError('INVALID_COMMAND_PAYLOAD', 'Missing planId')), json);
      if (!client.deletePlan) {
        return emitResult('plan.delete', err(makeError('INTERNAL_ERROR', 'deletePlan unavailable')), json);
      }
      return emitResult('plan.delete', await client.deletePlan(asPlanId(planId)), json);
    }
    return emitResult(
      'plan',
      err(makeError('INVALID_COMMAND_PAYLOAD', `Unknown plan action "${action}"`)),
      json,
    );
  } finally {
    client.dispose();
  }
}
