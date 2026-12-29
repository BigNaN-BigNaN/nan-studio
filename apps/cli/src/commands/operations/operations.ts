import { readFileSync } from 'node:fs';
import { clientMethodOwners } from '@nan-studio/client';
import {
  assistantProposals,
  assistantStepKinds,
  commandOwners,
  commandRoutes,
  err,
  makeError,
  type Operation,
  ok,
  operationCatalog,
  operationTools,
  type ToolPack,
  toolName,
  toolPacks,
  visibleOperations,
} from '@nan-studio/protocol';
import { type ParsedArgs, strFlag } from '../../args.js';
import { connectClient, type ResolvedTarget } from '../../connect.js';
import { serveTools } from '../../mcp/stdio.js';
import { emitResult } from '../../output.js';

export async function runOperations(args: ParsedArgs, target: ResolvedTarget, json: boolean) {
  const [domain, action] = args.positionals;
  const stdio = domain === 'mcp';
  const workspaceId = strFlag(args, 'workspace');
  const names = (strFlag(args, 'packs') ?? 'view').split(',').map((name) => name.trim());
  const fail = (message: string) =>
    emitResult('operations', err(makeError('INVALID_COMMAND_PAYLOAD', message)), !stdio && json);
  if (names.some((name) => !toolPacks.some((pack) => pack === name))) return fail('工具包无效');
  const packs = names as ToolPack[];
  if (!stdio && action === 'catalog') {
    const operations = visibleOperations(packs).map((operation) => ({
      operation,
      module: operation.split('.')[0],
      pack: operationCatalog[operation][0],
      tool: toolName(operation),
    }));
    return emitResult(
      'operations.catalog',
      ok({
        operations,
        commandOwners,
        clientMethodOwners,
        commandRoutes,
        assistantStepKinds,
        assistantProposals,
      }),
      json,
    );
  }
  if (!stdio && action === 'list') return emitResult('operations.list', ok(operationTools(packs)), json);
  if (!workspaceId) return fail('请使用 --workspace 指定工作区');
  if (stdio && action && action !== 'stdio') return fail('请使用 nan mcp stdio');
  const connected = await connectClient(target);
  if (!connected.ok) return emitResult('operations', connected, !stdio && json);
  const client = connected.value;
  try {
    const opened = await client.openOperations(workspaceId, packs);
    if (!opened.ok) return emitResult('operations', opened, !stdio && json);
    let session = opened.value;
    const call = async (op: Operation, input: Record<string, unknown>) => {
      if (session.expires <= Date.now() + 5000) {
        const fresh = await client.openOperations(workspaceId, packs);
        if (!fresh.ok) return fresh;
        session = fresh.value;
      }
      return client.operate(session.token, op, input);
    };
    if (stdio) return await serveTools(packs, call);
    const op = visibleOperations(packs).find((key) => key === action);
    if (!op) return fail('未知操作或未启用对应工具包');
    let input: unknown;
    try {
      const file = strFlag(args, 'input-file');
      input = JSON.parse(
        file ? readFileSync(file, 'utf8').replace(/^\uFEFF/, '') : (strFlag(args, 'input') ?? '{}'),
      );
    } catch {
      return fail('--input 或 --input-file 需要有效的 JSON 对象');
    }
    if (!input || typeof input !== 'object' || Array.isArray(input)) return fail('参数必须是对象');
    return emitResult(op, await call(op, input as Record<string, unknown>), json);
  } finally {
    client.dispose();
  }
}
