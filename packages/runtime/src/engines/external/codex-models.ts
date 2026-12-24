import { spawn } from 'node:child_process';
import { homedir } from 'node:os';
import { createInterface } from 'node:readline';
import type { EngineModelOption } from '@nan-studio/protocol';
import { proc } from '@nan-studio/sys-ops';
import type { LaunchSpec } from './adapters.js';

interface CodexModelCatalog {
  readonly options: readonly EngineModelOption[];
  readonly defaultModel?: string;
}

interface CatalogResponse {
  readonly id?: number;
  readonly error?: unknown;
  readonly result?: {
    readonly data?: Array<{
      readonly model?: unknown;
      readonly displayName?: unknown;
      readonly hidden?: boolean;
      readonly supportedReasoningEfforts?: readonly { readonly reasoningEffort?: string }[];
      readonly additionalSpeedTiers?: readonly string[];
      readonly serviceTiers?: readonly { readonly id: string }[];
      readonly contextWindow?: number;
      readonly maxContextWindow?: number;
      readonly autoCompactTokenLimit?: number;
      readonly isDefault?: boolean;
    }>;
    readonly nextCursor?: unknown;
  };
}

type ModelEntry = NonNullable<NonNullable<CatalogResponse['result']>['data']>[number];
export function readCodexModelOption(model: ModelEntry): EngineModelOption | undefined {
  if (typeof model?.model !== 'string' || !model.model.trim() || model.hidden === true) return undefined;
  const id = model.model;
  const label = typeof model.displayName === 'string' ? model.displayName.trim() || id : id;
  const reasoningEfforts = Array.isArray(model.supportedReasoningEfforts)
    ? model.supportedReasoningEfforts.flatMap((v) =>
        typeof v?.reasoningEffort === 'string' ? [v.reasoningEffort] : [],
      )
    : [];
  const fast =
    (Array.isArray(model.serviceTiers) && model.serviceTiers.some((t) => t?.id === 'priority')) ||
    (Array.isArray(model.additionalSpeedTiers) && model.additionalSpeedTiers.includes('fast'));
  const size = model.contextWindow;
  const max =
    typeof model.maxContextWindow === 'number' && Number.isSafeInteger(model.maxContextWindow)
      ? model.maxContextWindow
      : undefined;
  const limit =
    typeof model.autoCompactTokenLimit === 'number' &&
    Number.isSafeInteger(model.autoCompactTokenLimit) &&
    model.autoCompactTokenLimit > 0
      ? model.autoCompactTokenLimit
      : undefined;
  const capabilities: import('@nan-studio/protocol').ModelCapabilities = {
    ...(reasoningEfforts.length ? { reasoningEfforts } : {}),
    ...(fast ? { fast: { modes: ['on', 'off'] } } : {}),
    ...(typeof size === 'number' && Number.isSafeInteger(size) && size > 0
      ? {
          contextWindow:
            max && max > size
              ? { kind: 'configurable', defaultValue: size, max, min: 1 }
              : { kind: 'readonly', value: size },
        }
      : {}),
    ...(typeof size === 'number' && Number.isSafeInteger(size) && size > 0
      ? {
          autoCompact: {
            supportsAuto: false,
            min: 1,
            max: max ?? size,
            ...(limit ? { defaultValue: limit } : {}),
          },
        }
      : {}),
  };
  return { id, label, ...(Object.keys(capabilities).length ? { capabilities } : {}) };
}
export function listCodexModels(launch: LaunchSpec): Promise<CodexModelCatalog | null> {
  const options = new Map<string, EngineModelOption>();
  const cursors = new Set<string>();
  let defaultModel: string | undefined;
  return queryCodex<CatalogResponse['result'], CodexModelCatalog>(
    launch,
    'model/list',
    { includeHidden: false },
    (result, finish, next) => {
      if (!Array.isArray(result?.data)) {
        finish(null);
        return;
      }
      for (const model of result.data) {
        const option = readCodexModelOption(model);
        if (!option) continue;
        const id = option.id;
        options.set(id, option);
        if (model.isDefault === true) defaultModel = id;
      }
      const cursor = result.nextCursor;
      if (typeof cursor === 'string' && cursor) {
        if (cursors.has(cursor)) {
          finish(null);
          return;
        }
        cursors.add(cursor);
        next({ includeHidden: false, cursor });
        return;
      }
      finish({ options: [...options.values()], ...(defaultModel ? { defaultModel } : {}) });
    },
  );
}

export function queryCodex<R, T>(
  launch: LaunchSpec,
  method: string,
  params: object,
  consume: (result: R, finish: (value: T | null) => void, next: (params: object) => void) => void,
): Promise<T | null> {
  return new Promise((resolve) => {
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(launch.command, [...launch.baseArgs, 'app-server'], {
        cwd: homedir(),
        env: { ...process.env, NO_COLOR: '1', ...launch.env },
        stdio: ['pipe', 'pipe', 'ignore'],
        windowsHide: true,
      });
    } catch {
      resolve(null);
      return;
    }
    const { stdin, stdout } = child;
    if (!stdin || !stdout) {
      resolve(null);
      return;
    }
    const lines = createInterface({ input: stdout, crlfDelay: Infinity });
    let requestId = 1;
    let finished = false;
    const timer = setTimeout(() => {
      finish(null);
      if (child.pid) void proc.killTree({ pid: child.pid });
    }, 15_000);
    timer.unref();

    function finish(catalog: T | null): void {
      if (finished) return;
      finished = true;
      lines.close();
      stdin?.end();
      resolve(catalog);
    }

    function send(message: object): void {
      stdin?.write(`${JSON.stringify(message)}\n`);
    }

    function next(params: object) {
      requestId += 1;
      send({ id: requestId, method, params });
    }

    lines.on('line', (line) => {
      if (finished) return;
      let response: { id?: number; result?: R; error?: unknown } | null;
      try {
        response = JSON.parse(line);
      } catch {
        return;
      }
      if (response?.id !== requestId) return;
      const result = response.result;
      if (!result || response.error) {
        finish(null);
        return;
      }
      if (requestId === 1) {
        send({ method: 'initialized' });
        next(params);
        return;
      }
      consume(result, finish, next);
    });
    lines.on('error', () => finish(null));
    stdin.on('error', () => finish(null));
    child.on('error', () => finish(null));
    child.on('close', () => {
      clearTimeout(timer);
      finish(null);
    });
    send({
      id: requestId,
      method: 'initialize',
      params: { clientInfo: { name: 'nan_studio', title: 'NaN-Studio', version: '1.0' } },
    });
  });
}
