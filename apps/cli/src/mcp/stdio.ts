import { createInterface } from 'node:readline';
import {
  type CommandResult,
  type Operation,
  operationTools,
  type ToolPack,
  toolName,
  visibleOperations,
} from '@nan-studio/protocol';

type Call = (op: Operation, input: Record<string, unknown>) => Promise<CommandResult<unknown>>;
const versions = ['2025-06-18', '2025-03-26', '2024-11-05'];

export async function serveTools(packs: readonly ToolPack[], call: Call) {
  const names = new Map(visibleOperations(packs).map((op) => [toolName(op), op]));
  const tools = operationTools(packs);
  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity, terminal: false });
  const send = (response: unknown) => process.stdout.write(JSON.stringify(response) + '\n');
  let ready = false;
  for await (const line of lines) {
    let id: string | number | null = null;
    const error = (code: number, message: string) => send({ jsonrpc: '2.0', id, error: { code, message } });
    try {
      const request = JSON.parse(line);
      if (request?.jsonrpc !== '2.0' || typeof request.method !== 'string') {
        error(-32600, '无效的请求');
        continue;
      }
      if (request.id === undefined) continue;
      if (!['number', 'string'].includes(typeof request.id)) {
        error(-32600, '无效的请求编号');
        continue;
      }
      id = request.id;
      const reply = (result: unknown) => send({ jsonrpc: '2.0', id, result });
      if (request.method === 'initialize') {
        const v = request.params?.protocolVersion;
        ready = true;
        reply({
          protocolVersion: versions.includes(v) ? v : versions[0],
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: 'nan-studio', version: '1.0.0' },
        });
      } else if (request.method === 'ping') reply({});
      else if (!ready) error(-32002, '请先初始化');
      else if (request.method === 'tools/list') reply({ tools });
      else if (request.method === 'tools/call') {
        const op = names.get(request.params?.name);
        const input = request.params?.arguments ?? {};
        if (!op || typeof input !== 'object' || Array.isArray(input)) {
          error(-32602, '工具或参数无效');
          continue;
        }
        const r = await call(op, input);
        reply({
          isError: !r.ok,
          content: [{ type: 'text', text: JSON.stringify(r.ok ? (r.value ?? {}) : r.error) }],
        });
      } else error(-32601, '未知方法');
    } catch (cause) {
      if (cause instanceof SyntaxError) error(-32700, '无法解析请求');
      else error(-32603, '调用失败，请用原操作编号查询结果');
    }
  }
  return 0;
}
