import { readFileSync } from 'node:fs';
import { type CommandResult, err, makeError, ok, type ReviewDecision } from '@nan-studio/protocol';
import { type ParsedArgs, strFlag } from '../../args.js';
import { connectClient, type ResolvedTarget } from '../../connect.js';
import { emitResult } from '../../output.js';
import { actions, operatorActions } from './actions.js';

function review(args: ParsedArgs): ReviewDecision | undefined {
  const [, action, id] = args.positionals;
  if (action === 'list') return { action };
  if (!id) return;
  if (action === 'show' || action === 'reject') return { action, id };
  const confirmation = strFlag(args, 'confirm');
  if (action === 'approve' && confirmation) return { action, id, confirmation };
  return;
}
export async function runOperator(args: ParsedArgs, target: ResolvedTarget, json: boolean) {
  const [domain, action] = args.positionals;
  const name = domain + '.' + action;
  const fail = (msg: string) => emitResult(name, err(makeError('INVALID_COMMAND_PAYLOAD', msg)), json);
  if (domain === 'operator' && action === 'list') return emitResult(name, ok(operatorActions), json);
  const connected = await connectClient(target);
  if (!connected.ok) return emitResult(name, connected, json);
  const client = connected.value;
  try {
    if (domain === 'review') {
      const decision = review(args);
      return decision
        ? emitResult(name, await client.reviewOperation(decision), json)
        : fail('请使用 review list、show <id>、approve <id> --confirm <确认码> 或 reject <id>');
    }
    if (!action || !Object.hasOwn(actions, action)) return fail('未知操作，请使用 operator list');
    const entry = actions[action as keyof typeof actions];
    if (entry.confirm && strFlag(args, 'confirm') !== action)
      return fail('请核对目标再传入 --confirm ' + action);
    let p: Record<string, unknown>;
    try {
      const file = strFlag(args, 'input-file');
      p = JSON.parse(
        file ? readFileSync(file, 'utf8').replace(/^\uFEFF/, '') : (strFlag(args, 'input') ?? '{}'),
      );
    } catch {
      return fail('请提供有效的 JSON 对象或文件');
    }
    if (!p || Array.isArray(p) || typeof p !== 'object') return fail('输入必须为对象');
    if (entry.args.some((k) => k !== '@' && !k.endsWith('?') && !Object.hasOwn(p, k)))
      return fail('请提供参数 ' + entry.args.join(' '));
    if (action === 'canvas.save' && (!Number.isSafeInteger(p['revision']) || Number(p['revision']) < 0))
      return fail('请提供画布版本');
    const session = await client.reviewOperation({ action: 'list' });
    if (!session.ok) return emitResult(name, session, json);
    const result: CommandResult<unknown> = await entry.run(client, p);
    return emitResult(name, result, json);
  } finally {
    client.dispose();
  }
}
