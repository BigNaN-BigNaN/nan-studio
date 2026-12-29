import { readFileSync } from 'node:fs';
import type { RemoteStudioClient } from '@nan-studio/client';
import type { FlowDocument, FlowSource, JsonValue, NodeId, WorkId } from '@nan-studio/protocol';
import { asNodeId, asWorkId, err, makeError, ok } from '@nan-studio/protocol';
import { boolFlag, numFlag, type ParsedArgs, strFlag } from '../../args.js';
import { connectClient, type ResolvedTarget } from '../../connect.js';
import { emitResult } from '../../output.js';

async function resolveNodeAttempt(
  client: RemoteStudioClient,
  workId: WorkId,
  nodeId: NodeId,
  explicit?: number,
): Promise<number> {
  if (explicit !== undefined) return explicit;
  const w = await client.getWork(workId);
  if (!w.ok) return 1;
  return w.value.nodes[nodeId]?.attempt ?? 1;
}

export async function runWorkCommand(
  args: ParsedArgs,
  action: string | undefined,
  target: ResolvedTarget,
  json: boolean,
): Promise<number> {
  const conn = await connectClient(target);
  if (!conn.ok) return emitResult('work', conn, json);
  const client = conn.value;

  try {
    if (action === 'list' || action === undefined) {
      return emitResult('work.list', await client.listWorks(), json, (items) =>
        items.map((w) => `${w.id}\t${w.status}\t${w.title}`).join('\n'),
      );
    }

    if (action === 'show') {
      const id = args.positionals[2];
      if (!id) {
        return emitResult(
          'work.show',
          err(makeError('INVALID_COMMAND_PAYLOAD', 'Usage: nan work show <workId>')),
          json,
        );
      }
      return emitResult('work.show', await client.getWork(asWorkId(id)), json);
    }

    if (action === 'create' || action === 'new') {
      const flowRef = strFlag(args, 'flow');
      const flowFile = strFlag(args, 'flow-file');
      const title =
        strFlag(args, 'title') ?? args.positionals[2] ?? (flowRef ? `Flow: ${flowRef}` : 'Untitled Work');
      const goal = strFlag(args, 'goal') ?? title;
      const workIdFlag = strFlag(args, 'id');
      const inputRaw = strFlag(args, 'input');
      const autoStart = boolFlag(args, 'start');
      let parsedInput: Readonly<Record<string, JsonValue>> | undefined;
      if (inputRaw) {
        try {
          const obj = JSON.parse(inputRaw) as unknown;
          if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
            return emitResult(
              'work.create',
              err(makeError('INVALID_COMMAND_PAYLOAD', '--input must be a JSON object')),
              json,
            );
          }
          parsedInput = obj as Readonly<Record<string, JsonValue>>;
        } catch (cause) {
          return emitResult(
            'work.create',
            err(
              makeError(
                'INVALID_COMMAND_PAYLOAD',
                `Invalid --input JSON: ${cause instanceof Error ? cause.message : String(cause)}`,
              ),
            ),
            json,
          );
        }
      }
      let source: FlowSource;
      if (flowRef) {
        source = { kind: 'template', ref: flowRef };
      } else if (flowFile) {
        try {
          const raw = JSON.parse(readFileSync(flowFile, 'utf8')) as Record<string, unknown>;
          if (typeof raw['kind'] === 'string') {
            source = raw as unknown as FlowSource;
          } else if (
            raw['profile'] === 'canvas' ||
            raw['profile'] === 'lite' ||
            raw['profile'] === 'blueprint'
          ) {
            source = { kind: 'document', document: raw as unknown as FlowDocument };
          } else {
            return emitResult(
              'work.create',
              err(
                makeError('INVALID_COMMAND_PAYLOAD', 'Flow file must be a FlowSource or FlowDocument JSON'),
              ),
              json,
            );
          }
        } catch (cause) {
          return emitResult(
            'work.create',
            err(
              makeError(
                'INVALID_COMMAND_PAYLOAD',
                `Cannot read --flow-file: ${cause instanceof Error ? cause.message : String(cause)}`,
              ),
            ),
            json,
          );
        }
      } else {
        source = {
          kind: 'linear',
          steps: [{ kind: 'task', id: asNodeId('step_1'), name: 'Execute', executor: { kind: 'simulated' } }],
        };
      }
      const res = await client.dispatch({
        type: 'work.create',
        ...(workIdFlag ? { workId: asWorkId(workIdFlag) } : {}),
        title,
        goal,
        source,
        ...(parsedInput ? { input: parsedInput } : {}),
      });
      if (res.ok && autoStart) {
        const createdWorkId = asWorkId(res.value.streamId.replace(/^work:/, ''));
        const startRes = await client.dispatch({ type: 'work.start', workId: createdWorkId });
        if (!startRes.ok) {
          return emitResult('work.start', startRes, json);
        }
      }
      return emitResult('work.create', res, json);
    }

    if (action === 'start') {
      const id = args.positionals[2];
      if (!id) {
        return emitResult('work.start', err(makeError('INVALID_COMMAND_PAYLOAD', 'Missing workId')), json);
      }
      return emitResult(
        'work.start',
        await client.dispatch({ type: 'work.start', workId: asWorkId(id) }),
        json,
      );
    }

    if (action === 'approve') {
      const id = args.positionals[2];
      const nodeId = args.positionals[3];
      if (!id || !nodeId) {
        return emitResult(
          'work.approve',
          err(makeError('INVALID_COMMAND_PAYLOAD', 'Usage: nan work approve <workId> <nodeId>')),
          json,
        );
      }
      const wid = asWorkId(id);
      const nid = asNodeId(nodeId);
      const attempt = await resolveNodeAttempt(client, wid, nid, numFlag(args, 'attempt'));
      const comment = strFlag(args, 'comment');
      return emitResult(
        'work.approve',
        await client.dispatch({
          type: 'node.approve',
          workId: wid,
          nodeId: nid,
          attempt,
          ...(comment ? { comment } : {}),
        }),
        json,
      );
    }

    if (action === 'reject') {
      const id = args.positionals[2];
      const nodeId = args.positionals[3];
      if (!id || !nodeId) {
        return emitResult(
          'work.reject',
          err(
            makeError('INVALID_COMMAND_PAYLOAD', 'Usage: nan work reject <workId> <nodeId> --reason <text>'),
          ),
          json,
        );
      }
      const wid = asWorkId(id);
      const nid = asNodeId(nodeId);
      const attempt = await resolveNodeAttempt(client, wid, nid, numFlag(args, 'attempt'));
      const reason = strFlag(args, 'reason') ?? 'Rejected by reviewer';
      const targetNode = strFlag(args, 'target');
      return emitResult(
        'work.reject',
        await client.dispatch({
          type: 'node.reject',
          workId: wid,
          nodeId: nid,
          attempt,
          reason,
          ...(targetNode ? { targetNodeId: asNodeId(targetNode) } : {}),
        }),
        json,
      );
    }

    if (action === 'retry') {
      const id = args.positionals[2];
      const nodeId = args.positionals[3];
      if (!id || !nodeId) {
        return emitResult(
          'work.retry',
          err(makeError('INVALID_COMMAND_PAYLOAD', 'Usage: nan work retry <workId> <nodeId>')),
          json,
        );
      }
      const wid = asWorkId(id);
      const nid = asNodeId(nodeId);
      const attempt = await resolveNodeAttempt(client, wid, nid, numFlag(args, 'attempt'));
      return emitResult(
        'work.retry',
        await client.dispatch({ type: 'node.retry', workId: wid, nodeId: nid, attempt }),
        json,
      );
    }

    if (action === 'rerun') {
      const id = args.positionals[2];
      const nodeId = args.positionals[3];
      if (!id || !nodeId) {
        return emitResult(
          'work.rerun',
          err(makeError('INVALID_COMMAND_PAYLOAD', 'Usage: nan work rerun <workId> <nodeId>')),
          json,
        );
      }
      const wid = asWorkId(id);
      const nid = asNodeId(nodeId);
      const attempt = await resolveNodeAttempt(client, wid, nid, numFlag(args, 'attempt'));
      const mode = strFlag(args, 'mode') === 'single_step' ? 'single_step' : 'cascade';
      return emitResult(
        'work.rerun',
        await client.dispatch({ type: 'node.rerun', workId: wid, nodeId: nid, attempt, mode }),
        json,
      );
    }

    if (action === 'cancel') {
      const id = args.positionals[2];
      if (!id) {
        return emitResult('work.cancel', err(makeError('INVALID_COMMAND_PAYLOAD', 'Missing workId')), json);
      }
      const reason = strFlag(args, 'reason');
      return emitResult(
        'work.cancel',
        await client.dispatch({ type: 'work.cancel', workId: asWorkId(id), ...(reason ? { reason } : {}) }),
        json,
      );
    }

    if (action === 'diff') {
      const id = args.positionals[2];
      if (!id) {
        return emitResult('work.diff', err(makeError('INVALID_COMMAND_PAYLOAD', 'Missing workId')), json);
      }
      const file = strFlag(args, 'file');
      const wid = asWorkId(id);
      if (file) {
        return emitResult('work.diff', await client.getWorkDiffFile(wid, file), json);
      }
      return emitResult('work.diff', await client.getWorkDiffSummary(wid), json);
    }

    if (action === 'export') {
      const id = args.positionals[2];
      if (!id) {
        return emitResult('work.export', err(makeError('INVALID_COMMAND_PAYLOAD', 'Missing workId')), json);
      }
      const resp = await fetch(`${target.serverUrl}/api/admin/export-work/${encodeURIComponent(id)}`, {
        method: 'POST',
        headers: target.token ? { Authorization: `Bearer ${target.token}` } : {},
      });
      const data = await resp.json();
      return emitResult(
        'work.export',
        resp.ok ? ok(data) : err(makeError('WORK_NOT_FOUND', `Export failed (${resp.status})`)),
        json,
      );
    }

    return emitResult(
      'work',
      err(makeError('INVALID_COMMAND_PAYLOAD', `Unknown work action "${action}"`)),
      json,
    );
  } finally {
    client.dispose();
  }
}
