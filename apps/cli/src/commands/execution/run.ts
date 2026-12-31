import {
  asAgentId,
  asRequestId,
  asRunId,
  asTurnId,
  asWorkspaceId,
  err,
  makeError,
  STUDIO_GUIDE_AGENT_ID,
} from '@nan-studio/protocol';
import { type ParsedArgs, permissionDecision, strFlag } from '../../args.js';
import { connectClient, type ResolvedTarget } from '../../connect.js';
import { emitResult } from '../../output.js';

export async function runRunCommand(
  args: ParsedArgs,
  action: string | undefined,
  target: ResolvedTarget,
  json: boolean,
): Promise<number> {
  const conn = await connectClient(target);
  if (!conn.ok) return emitResult('run', conn, json);
  const client = conn.value;

  try {
    if (action === 'list' || action === undefined) {
      return emitResult('run.list', await client.listRuns(), json, (items) =>
        items.map((r) => `${r.id}\t${r.status}\t${r.engine}\t${r.title}`).join('\n'),
      );
    }
    if (action === 'show') {
      const id = args.positionals[2];
      if (!id)
        return emitResult('run.show', err(makeError('INVALID_COMMAND_PAYLOAD', 'Missing runId')), json);
      return emitResult('run.show', await client.getRun(asRunId(id)), json);
    }
    if (action === 'create' || action === 'new') {
      let agentId = strFlag(args, 'agent');
      let workspaceId = strFlag(args, 'workspace');
      if (!workspaceId || !agentId) {
        const cfg = await client.getConfigSnapshot();
        if (cfg.ok) {
          if (!workspaceId) {
            workspaceId = cfg.value.activeWorkspaceId ?? cfg.value.workspaces[0]?.id;
          }
          if (!agentId) {
            agentId = cfg.value.agents.find((a) => a.status === 'valid')?.id ?? STUDIO_GUIDE_AGENT_ID;
          }
        } else if (!agentId) {
          agentId = STUDIO_GUIDE_AGENT_ID;
        }
      }
      if (!workspaceId) {
        return emitResult(
          'run.create',
          err(makeError('WORKSPACE_NOT_FOUND', '请先添加工作区或传入 --workspace <workspaceId>')),
          json,
        );
      }
      const runId = strFlag(args, 'id');
      const title = strFlag(args, 'title');
      const engineRaw = strFlag(args, 'engine');
      const engine =
        engineRaw === 'agy' ||
        engineRaw === 'cursor' ||
        engineRaw === 'codebuddy' ||
        engineRaw === 'codex' ||
        engineRaw === 'native'
          ? engineRaw
          : undefined;
      if (engineRaw && !engine) {
        return emitResult(
          'run.create',
          err(makeError('INVALID_COMMAND_PAYLOAD', `不支持的引擎 "${engineRaw}"`)),
          json,
        );
      }
      const model = strFlag(args, 'model');
      const rawConfig = strFlag(args, 'model-config');
      let modelConfig: import('@nan-studio/protocol').ModelConfig | undefined;
      if (rawConfig !== undefined) {
        try {
          modelConfig = JSON.parse(rawConfig);
        } catch {
          return emitResult(
            'run.create',
            err(makeError('INVALID_COMMAND_PAYLOAD', '模型配置需要有效的 JSON')),
            json,
          );
        }
      }
      return emitResult(
        'run.create',
        await client.dispatch({
          type: 'run.create',
          ...(runId ? { runId: asRunId(runId) } : {}),
          agentId: asAgentId(agentId),
          workspaceId: asWorkspaceId(workspaceId),
          ...(title ? { title } : {}),
          ...(engine ? { engine } : {}),
          ...(model ? { model } : {}),
          ...(modelConfig !== undefined ? { modelConfig } : {}),
        }),
        json,
      );
    }
    if (action === 'send') {
      const id = args.positionals[2];
      const text = strFlag(args, 'text') ?? args.positionals.slice(3).join(' ');
      if (!id || !text) {
        return emitResult(
          'run.send',
          err(makeError('INVALID_COMMAND_PAYLOAD', 'Usage: nan run send <runId> <text>')),
          json,
        );
      }
      return emitResult(
        'run.send',
        await client.dispatch({ type: 'run.send', runId: asRunId(id), text }),
        json,
      );
    }
    if (action === 'decide') {
      const id = args.positionals[2];
      const reqId = args.positionals[3];
      const decision = permissionDecision(args);
      if (!id || !reqId || !decision) {
        return emitResult(
          'run.decide',
          err(
            makeError('INVALID_COMMAND_PAYLOAD', 'Usage: nan run decide <runId> <requestId> --allow|--deny'),
          ),
          json,
        );
      }
      return emitResult(
        'run.decide',
        await client.dispatch({
          type: 'permission.decide',
          runId: asRunId(id),
          requestId: asRequestId(reqId),
          decision,
        }),
        json,
      );
    }
    if (action === 'abort') {
      const id = args.positionals[2];
      if (!id)
        return emitResult('run.abort', err(makeError('INVALID_COMMAND_PAYLOAD', 'Missing runId')), json);
      const turnId = strFlag(args, 'turn');
      const reason = strFlag(args, 'reason');
      return emitResult(
        'run.abort',
        await client.dispatch({
          type: 'run.abort',
          runId: asRunId(id),
          ...(turnId ? { turnId: asTurnId(turnId) } : {}),
          ...(reason ? { reason } : {}),
        }),
        json,
      );
    }
    if (action === 'close') {
      const id = args.positionals[2];
      if (!id)
        return emitResult('run.close', err(makeError('INVALID_COMMAND_PAYLOAD', 'Missing runId')), json);
      return emitResult('run.close', await client.dispatch({ type: 'run.close', runId: asRunId(id) }), json);
    }
    if (action === 'delete') {
      const id = args.positionals[2];
      if (!id)
        return emitResult('run.delete', err(makeError('INVALID_COMMAND_PAYLOAD', 'Missing runId')), json);
      if (!client.deleteRun) {
        return emitResult('run.delete', err(makeError('INTERNAL_ERROR', 'deleteRun unavailable')), json);
      }
      return emitResult('run.delete', await client.deleteRun(asRunId(id)), json);
    }
    if (action === 'handoff') {
      const id = args.positionals[2];
      if (!id)
        return emitResult('run.handoff', err(makeError('INVALID_COMMAND_PAYLOAD', 'Missing runId')), json);
      const note = strFlag(args, 'note');
      return emitResult(
        'run.handoff',
        await client.dispatch({ type: 'run.handoff', runId: asRunId(id), ...(note ? { note } : {}) }),
        json,
      );
    }
    if (action === 'transcript') {
      const turnId = args.positionals[2];
      if (!turnId) {
        return emitResult(
          'run.transcript',
          err(makeError('INVALID_COMMAND_PAYLOAD', 'Missing turnId')),
          json,
        );
      }
      return emitResult('run.transcript', await client.getTranscript(asTurnId(turnId)), json);
    }
    return emitResult(
      'run',
      err(makeError('INVALID_COMMAND_PAYLOAD', `Unknown run action "${action}"`)),
      json,
    );
  } finally {
    client.dispose();
  }
}
