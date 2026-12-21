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
      readonly isDefault?: boolean;
    }>;
    readonly nextCursor?: unknown;
  };
}

export function listCodexModels(launch: LaunchSpec): Promise<CodexModelCatalog | null> {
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
    const options = new Map<string, EngineModelOption>();
    const cursors = new Set<string>();
    let defaultModel: string | undefined;
    let requestId = 1;
    let finished = false;
    const timer = setTimeout(() => {
      finish(null);
      if (child.pid) void proc.killTree({ pid: child.pid });
    }, 15_000);
    timer.unref();

    function finish(catalog: CodexModelCatalog | null): void {
      if (finished) return;
      finished = true;
      lines.close();
      stdin?.end();
      resolve(catalog);
    }

    function send(message: object): void {
      stdin?.write(`${JSON.stringify(message)}\n`);
    }

    function requestPage(cursor?: string): void {
      requestId += 1;
      send({ id: requestId, method: 'model/list', params: { includeHidden: false, cursor } });
    }

    lines.on('line', (line) => {
      if (finished) return;
      let response: CatalogResponse | null;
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
        requestPage();
        return;
      }
      if (!Array.isArray(result.data)) {
        finish(null);
        return;
      }
      for (const model of result.data) {
        if (typeof model?.model !== 'string' || !model.model.trim() || model.hidden === true) continue;
        const id = model.model;
        const label = typeof model.displayName === 'string' ? model.displayName.trim() || id : id;
        options.set(id, { id, label });
        if (model.isDefault === true) defaultModel = id;
      }
      const cursor = result.nextCursor;
      if (typeof cursor === 'string' && cursor) {
        if (cursors.has(cursor)) {
          finish(null);
          return;
        }
        cursors.add(cursor);
        requestPage(cursor);
        return;
      }
      finish({ options: [...options.values()], ...(defaultModel ? { defaultModel } : {}) });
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
