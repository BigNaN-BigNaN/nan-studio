import type { AssistMode, CanvasIsolation } from '@nan-studio/protocol';
import {
  asAgentId,
  asCaseId,
  asCaseNodeId,
  asRunId,
  asWorkspaceId,
  err,
  makeError,
} from '@nan-studio/protocol';
import { boolFlag, type ParsedArgs, strFlag } from '../args.js';
import { connectClient, type ResolvedTarget } from '../connect.js';
import { emitResult } from '../output.js';

export async function runCaseCommand(
  args: ParsedArgs,
  action: string | undefined,
  target: ResolvedTarget,
  json: boolean,
): Promise<number> {
  const conn = await connectClient(target);
  if (!conn.ok) return emitResult('case', conn, json);
  const client = conn.value;

  try {
    if (action === 'list' || action === undefined) {
      return emitResult('case.list', await client.listCases(), json, (items) =>
        items.map((c) => `${c.id}\t${c.status}\t${c.canvasIsolation}\t${c.title}`).join('\n'),
      );
    }
    if (action === 'show') {
      const id = args.positionals[2];
      if (!id)
        return emitResult('case.show', err(makeError('INVALID_COMMAND_PAYLOAD', 'Missing caseId')), json);
      return emitResult('case.show', await client.getCase(asCaseId(id)), json);
    }
    if (action === 'create') {
      const title = strFlag(args, 'title') ?? args.positionals[2] ?? 'Untitled Case';
      const goal = strFlag(args, 'goal') ?? title;
      const caseId = strFlag(args, 'id');
      const workspaceId = strFlag(args, 'workspace');
      const isolation = strFlag(args, 'isolation') as CanvasIsolation | undefined;
      return emitResult(
        'case.create',
        await client.dispatch({
          type: 'case.create',
          ...(caseId ? { caseId: asCaseId(caseId) } : {}),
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
          'case.claim_handoff',
          err(makeError('INVALID_COMMAND_PAYLOAD', 'Usage: nan case claim-handoff <runId>')),
          json,
        );
      }
      const caseId = strFlag(args, 'case-id');
      const title = strFlag(args, 'title');
      return emitResult(
        'case.claim_handoff',
        await client.dispatch({
          type: 'case.claim_handoff',
          runId: asRunId(runId),
          ...(caseId ? { caseId: asCaseId(caseId) } : {}),
          ...(title ? { title } : {}),
        }),
        json,
      );
    }
    if (action === 'chat') {
      const caseId = args.positionals[2];
      const text = strFlag(args, 'text') ?? args.positionals.slice(3).join(' ');
      if (!caseId || !text) {
        return emitResult(
          'case.chat',
          err(makeError('INVALID_COMMAND_PAYLOAD', 'Usage: nan case chat <caseId> <text>')),
          json,
        );
      }
      return emitResult(
        'assistant.chat',
        await client.dispatch({ type: 'assistant.chat', caseId: asCaseId(caseId), text }),
        json,
      );
    }
    if (action === 'branch-add') {
      const caseId = args.positionals[2];
      const title = strFlag(args, 'title') ?? args.positionals[3];
      if (!caseId || !title) {
        return emitResult(
          'case.branch_add',
          err(makeError('INVALID_COMMAND_PAYLOAD', 'Usage: nan case branch-add <caseId> <title>')),
          json,
        );
      }
      const kind = (strFlag(args, 'kind') as 'work' | 'run' | 'wait' | undefined) ?? 'work';
      const parent = strFlag(args, 'parent');
      const agentId = strFlag(args, 'agent');
      const workspaceId = strFlag(args, 'workspace');
      return emitResult(
        'case.branch_add',
        await client.dispatch({
          type: 'case.branch_add',
          caseId: asCaseId(caseId),
          kind,
          title,
          draft: boolFlag(args, 'draft'),
          ...(parent ? { parentNodeId: asCaseNodeId(parent) } : {}),
          ...(agentId ? { agentId: asAgentId(agentId) } : {}),
          ...(workspaceId ? { workspaceId: asWorkspaceId(workspaceId) } : {}),
        }),
        json,
      );
    }
    if (action === 'branch-confirm') {
      const caseId = args.positionals[2];
      const nodeId = args.positionals[3];
      if (!caseId) {
        return emitResult(
          'case.branch_confirm',
          err(makeError('INVALID_COMMAND_PAYLOAD', 'Usage: nan case branch-confirm <caseId> [caseNodeId]')),
          json,
        );
      }
      return emitResult(
        'case.branch_confirm',
        await client.dispatch({
          type: 'case.branch_confirm',
          caseId: asCaseId(caseId),
          ...(nodeId ? { caseNodeIds: [asCaseNodeId(nodeId)] } : {}),
        }),
        json,
      );
    }
    if (action === 'join-add') {
      const caseId = args.positionals[2];
      const title = strFlag(args, 'title') ?? 'Integration Join';
      const depsRaw = strFlag(args, 'depends-on') ?? '';
      const dependsOn = depsRaw
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
        .map(asCaseNodeId);
      if (!caseId) {
        return emitResult(
          'case.join_add',
          err(makeError('INVALID_COMMAND_PAYLOAD', 'Usage: nan case join-add <caseId> --depends-on a,b')),
          json,
        );
      }
      return emitResult(
        'case.join_add',
        await client.dispatch({
          type: 'case.join_add',
          caseId: asCaseId(caseId),
          title,
          dependsOn,
          draft: boolFlag(args, 'draft'),
        }),
        json,
      );
    }
    if (action === 'wait-feed') {
      const caseId = args.positionals[2];
      const nodeId = args.positionals[3];
      const note = strFlag(args, 'note') ?? args.positionals.slice(4).join(' ');
      if (!caseId || !nodeId || !note) {
        return emitResult(
          'case.wait_feed',
          err(makeError('INVALID_COMMAND_PAYLOAD', 'Usage: nan case wait-feed <caseId> <waitNodeId> <note>')),
          json,
        );
      }
      return emitResult(
        'case.wait_feed',
        await client.dispatch({
          type: 'case.wait_feed',
          caseId: asCaseId(caseId),
          caseNodeId: asCaseNodeId(nodeId),
          note,
        }),
        json,
      );
    }
    if (action === 'isolation') {
      const caseId = args.positionals[2];
      const isolation = args.positionals[3] as CanvasIsolation | undefined;
      if (!caseId || (isolation !== 'shared' && isolation !== 'parallel' && isolation !== 'direct')) {
        return emitResult(
          'case.set_isolation',
          err(
            makeError('INVALID_COMMAND_PAYLOAD', 'Usage: nan case isolation <caseId> shared|parallel|direct'),
          ),
          json,
        );
      }
      return emitResult(
        'case.set_isolation',
        await client.dispatch({
          type: 'case.set_isolation',
          caseId: asCaseId(caseId),
          isolation,
          confirmDiscard: boolFlag(args, 'confirm-discard'),
        }),
        json,
      );
    }
    if (action === 'assist') {
      const caseId = args.positionals[2];
      if (!caseId) {
        return emitResult(
          'case.set_assist',
          err(makeError('INVALID_COMMAND_PAYLOAD', 'Missing caseId')),
          json,
        );
      }
      const branch = strFlag(args, 'branch') as AssistMode | undefined;
      const join = strFlag(args, 'join') as AssistMode | undefined;
      return emitResult(
        'case.set_assist',
        await client.dispatch({
          type: 'case.set_assist',
          caseId: asCaseId(caseId),
          ...(branch ? { branchAssist: branch } : {}),
          ...(join ? { joinAssist: join } : {}),
        }),
        json,
      );
    }
    if (action === 'ask-next') {
      const caseId = args.positionals[2];
      if (!caseId)
        return emitResult('case.ask_next', err(makeError('INVALID_COMMAND_PAYLOAD', 'Missing caseId')), json);
      const prompt = strFlag(args, 'prompt');
      return emitResult(
        'case.ask_next',
        await client.dispatch({
          type: 'case.ask_next',
          caseId: asCaseId(caseId),
          ...(prompt ? { prompt } : {}),
        }),
        json,
      );
    }
    if (action === 'close') {
      const caseId = args.positionals[2];
      if (!caseId)
        return emitResult('case.close', err(makeError('INVALID_COMMAND_PAYLOAD', 'Missing caseId')), json);
      return emitResult(
        'case.close',
        await client.dispatch({ type: 'case.close', caseId: asCaseId(caseId) }),
        json,
      );
    }
    if (action === 'delete') {
      const caseId = args.positionals[2];
      if (!caseId)
        return emitResult('case.delete', err(makeError('INVALID_COMMAND_PAYLOAD', 'Missing caseId')), json);
      if (!client.deleteCase) {
        return emitResult('case.delete', err(makeError('INTERNAL_ERROR', 'deleteCase unavailable')), json);
      }
      return emitResult('case.delete', await client.deleteCase(asCaseId(caseId)), json);
    }
    return emitResult(
      'case',
      err(makeError('INVALID_COMMAND_PAYLOAD', `Unknown case action "${action}"`)),
      json,
    );
  } finally {
    client.dispose();
  }
}
