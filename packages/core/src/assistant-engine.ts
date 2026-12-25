import type {
  AssistantEngineResolution,
  EngineId,
  EngineStatus,
  ExternalCliEngineId,
} from '@nan-studio/protocol';

const cliOrder: readonly ExternalCliEngineId[] = ['agy', 'cursor', 'codebuddy', 'codex'];

export function resolveAssistantEngine(opts: {
  readonly explicit?: EngineId | undefined;
  readonly orchestrator?: EngineId | undefined;
  readonly defaultEngine?: EngineId | undefined;
  readonly statuses: readonly Pick<EngineStatus, 'id' | 'available' | 'auth'>[] | undefined;
}): AssistantEngineResolution {
  const { statuses, explicit, orchestrator, defaultEngine } = opts;
  if (!statuses) return { kind: 'pending' };
  const usable = (id: EngineId) =>
    statuses.some((s) => s.id === id && s.available && s.auth?.status !== 'unauthenticated');
  if (explicit) {
    return usable(explicit)
      ? { kind: 'ready', engine: explicit, source: 'explicit' }
      : {
          kind: 'unavailable',
          engine: explicit,
          reason: `规划助理指定的引擎“${explicit}”不可用，请检查安装及登录状态`,
        };
  }
  if (orchestrator && usable(orchestrator))
    return { kind: 'ready', engine: orchestrator, source: 'orchestrator' };
  if (defaultEngine && usable(defaultEngine))
    return { kind: 'ready', engine: defaultEngine, source: 'default' };
  const engine = cliOrder.find(usable);
  return engine
    ? { kind: 'ready', engine, source: 'available' }
    : { kind: 'unavailable', reason: '暂无可继承的命令行引擎，请检查安装及登录状态' };
}
