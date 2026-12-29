import { type CommandResult, ok } from '@nan-studio/protocol';
import { portable } from '../portable.js';
import { deny, invalid, type OperationContext } from './context.js';

async function exchangePlan(
  { deps, workspaceId, plan, p }: OperationContext,
  op: 'plan.export' | 'plan.import' | 'plan.imported.derive',
): Promise<CommandResult<unknown>> {
  try {
    if (op === 'plan.import')
      return ok(
        await portable(deps, {
          action: 'import',
          workspace: workspaceId,
          data: p['data'],
          digest: p['digest'],
        }),
      );
    if (!plan) return deny();
    return ok(
      await portable(deps, {
        id: plan.id,
        action: op === 'plan.export' ? 'export' : 'derive',
        workspace: workspaceId,
      }),
    );
  } catch {
    return invalid('请检查规划、文件版本、大小和内容摘要');
  }
}

export const exchangeHandlers = {
  'plan.export': (ctx: OperationContext) => exchangePlan(ctx, 'plan.export'),
  'plan.import': (ctx: OperationContext) => exchangePlan(ctx, 'plan.import'),
  'plan.imported.derive': (ctx: OperationContext) => exchangePlan(ctx, 'plan.imported.derive'),
};
