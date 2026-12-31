import { type ChildProcess, spawn } from 'node:child_process';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, relative, resolve } from 'node:path';
import type { ProviderToolDefinition } from './provider.js';
import type {
  NativeJsonValue,
  NativePermissionPolicy,
  NativeToolCategory,
  NativeToolSurface,
} from './types.js';

export interface NativeToolContext {
  readonly cwd: string;
  readonly runId: string;
  readonly turnId: string;
  readonly signal: AbortSignal;
  readonly injectedEnv?: Readonly<Record<string, string>>;
}

export interface NativeToolExecutionResult {
  readonly output: string;
  readonly status?: 'ok' | 'error';
}

export interface NativeToolHandler {
  readonly definition: ProviderToolDefinition;
  execute(input: NativeJsonValue, ctx: NativeToolContext): Promise<NativeToolExecutionResult>;
}

export type NativeToolExecutor = (
  call: {
    readonly id: string;
    readonly name: string;
    readonly category: NativeToolCategory;
    readonly input: string;
  },
  ctx: NativeToolContext,
) => Promise<NativeToolExecutionResult>;

function resolveWithinCwd(cwd: string, targetPath: string): string {
  const root = resolve(cwd);
  const candidate = resolve(root, targetPath);
  const rel = relative(root, candidate);
  if (rel === '..' || rel.startsWith(`..${'/'}`) || rel.startsWith(`..${'\\'}`) || isAbsolute(rel)) {
    throw new Error(`Path escapes working directory: ${targetPath}`);
  }
  return candidate;
}

function asInputObject(input: NativeJsonValue): Record<string, NativeJsonValue> {
  if (typeof input === 'object' && input !== null && !Array.isArray(input)) {
    return input as Record<string, NativeJsonValue>;
  }
  return {};
}

function getStringField(obj: Record<string, NativeJsonValue>, key: string): string | undefined {
  const val = obj[key];
  return typeof val === 'string' ? val : undefined;
}

const MAX_SHELL_OUTPUT_BYTES = 64 * 1024;
const KILL_GRACE_MS = 1000;
const KILL_GIVE_UP_MS = 5000;

/** Stop the shell and everything it started. Killing only the shell leaves the real work running. */
function killProcessTree(child: ChildProcess, force: boolean): void {
  const { pid } = child;
  if (pid === undefined) return;
  if (process.platform === 'win32') {
    const killer = spawn('taskkill', ['/pid', String(pid), '/t', '/f'], {
      stdio: 'ignore',
      windowsHide: true,
    });
    killer.on('error', () => child.kill());
    return;
  }
  try {
    process.kill(-pid, force ? 'SIGKILL' : 'SIGTERM');
  } catch {
    // The group has already exited.
  }
}

function runShellCommand(
  command: string,
  cwd: string,
  env: Readonly<Record<string, string>> | undefined,
  signal: AbortSignal,
): Promise<NativeToolExecutionResult> {
  return new Promise((resolvePromise) => {
    if (signal.aborted) {
      resolvePromise({ output: 'Command aborted', status: 'error' });
      return;
    }

    const isWindows = process.platform === 'win32';
    const shellBin = isWindows ? (process.env['COMSPEC'] ?? 'cmd.exe') : 'sh';
    const shellArgs = isWindows ? ['/d', '/s', '/c', command] : ['-c', command];
    const mergedEnv: NodeJS.ProcessEnv = { ...process.env, ...env };

    const child = spawn(shellBin, shellArgs, {
      cwd,
      env: mergedEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      // Makes the shell a group leader on POSIX, so the whole group can be signalled.
      detached: !isWindows,
    });

    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let truncated = false;

    const appendChunk = (chunk: Buffer) => {
      if (totalBytes >= MAX_SHELL_OUTPUT_BYTES) {
        truncated = true;
        return;
      }
      const remaining = MAX_SHELL_OUTPUT_BYTES - totalBytes;
      if (chunk.length > remaining) {
        chunks.push(chunk.subarray(0, remaining));
        totalBytes += remaining;
        truncated = true;
      } else {
        chunks.push(chunk);
        totalBytes += chunk.length;
      }
    };

    child.stdout?.on('data', appendChunk);
    child.stderr?.on('data', appendChunk);

    const timers: ReturnType<typeof setTimeout>[] = [];
    const settle = () => {
      signal.removeEventListener('abort', onAbort);
      for (const timer of timers) clearTimeout(timer);
    };
    const onAbort = () => {
      killProcessTree(child, false);
      timers.push(
        setTimeout(() => killProcessTree(child, true), KILL_GRACE_MS),
        // A process that escaped the tree can hold the pipes open. Stopping must not wait for it.
        setTimeout(() => {
          child.stdout?.destroy();
          child.stderr?.destroy();
          settle();
          resolvePromise({
            output: 'Command aborted, but some of its processes may still run',
            status: 'error',
          });
        }, KILL_GIVE_UP_MS),
      );
    };
    signal.addEventListener('abort', onAbort, { once: true });

    child.on('error', (err) => {
      settle();
      resolvePromise({ output: err.message, status: 'error' });
    });

    child.on('close', (code) => {
      settle();
      const rawOutput = Buffer.concat(chunks).toString('utf8');
      const output = truncated ? `${rawOutput}\n[output truncated]` : rawOutput;
      if (signal.aborted) {
        resolvePromise({ output: output || 'Command aborted', status: 'error' });
        return;
      }
      if (code === 0) {
        resolvePromise({ output, status: 'ok' });
      } else {
        const prefix = output.length > 0 ? `${output}\n` : '';
        resolvePromise({ output: `${prefix}Exit code: ${code ?? 'unknown'}`, status: 'error' });
      }
    });
  });
}

export function createBuiltinTools(): readonly NativeToolHandler[] {
  return [
    {
      definition: {
        name: 'read_file',
        description: 'Read a UTF-8 text file relative to the working directory.',
        category: 'look',
        inputSchema: {
          type: 'object',
          properties: {
            path: { type: 'string', description: 'Relative path to the file.' },
          },
          required: ['path'],
        },
      },
      async execute(input, ctx) {
        const obj = asInputObject(input);
        const pathArg = getStringField(obj, 'path');
        if (!pathArg) {
          return { output: 'Missing required parameter: path', status: 'error' };
        }
        const fullPath = resolveWithinCwd(ctx.cwd, pathArg);
        const content = await readFile(fullPath, 'utf8');
        return { output: content, status: 'ok' };
      },
    },
    {
      definition: {
        name: 'list_dir',
        description: 'List files and directories relative to the working directory.',
        category: 'look',
        inputSchema: {
          type: 'object',
          properties: {
            path: { type: 'string', description: 'Relative directory path (defaults to ".").' },
          },
        },
      },
      async execute(input, ctx) {
        const obj = asInputObject(input);
        const pathArg = getStringField(obj, 'path') ?? '.';
        const fullPath = resolveWithinCwd(ctx.cwd, pathArg);
        const entries = await readdir(fullPath, { withFileTypes: true });
        const lines = entries
          .map((e) => (e.isDirectory() ? `${e.name}/` : e.name))
          .sort((a, b) => a.localeCompare(b));
        return { output: lines.join('\n'), status: 'ok' };
      },
    },
    {
      definition: {
        name: 'write_file',
        description: 'Write UTF-8 text content to a file relative to the working directory.',
        category: 'edit',
        inputSchema: {
          type: 'object',
          properties: {
            path: { type: 'string', description: 'Relative path to the file.' },
            content: { type: 'string', description: 'File contents to write.' },
          },
          required: ['path', 'content'],
        },
      },
      async execute(input, ctx) {
        const obj = asInputObject(input);
        const pathArg = getStringField(obj, 'path');
        const content = getStringField(obj, 'content');
        if (!pathArg || content === undefined) {
          return { output: 'Missing required parameters: path, content', status: 'error' };
        }
        const fullPath = resolveWithinCwd(ctx.cwd, pathArg);
        await mkdir(dirname(fullPath), { recursive: true });
        await writeFile(fullPath, content, 'utf8');
        return { output: `Wrote ${content.length} chars to ${pathArg}`, status: 'ok' };
      },
    },
    {
      definition: {
        name: 'run_shell',
        description: 'Run a shell command in the working directory.',
        category: 'shell',
        inputSchema: {
          type: 'object',
          properties: {
            command: { type: 'string', description: 'Shell command to execute.' },
          },
          required: ['command'],
        },
      },
      async execute(input, ctx) {
        const obj = asInputObject(input);
        const command = getStringField(obj, 'command');
        if (!command) {
          return { output: 'Missing required parameter: command', status: 'error' };
        }
        return runShellCommand(command, ctx.cwd, ctx.injectedEnv, ctx.signal);
      },
    },
  ];
}

export function inferToolCategory(
  toolName: string,
  explicitCategory: NativeToolCategory | undefined,
  registry: ReadonlyMap<string, NativeToolHandler>,
): NativeToolCategory {
  if (explicitCategory !== undefined) {
    return explicitCategory;
  }
  const registered = registry.get(toolName);
  if (registered !== undefined) {
    return registered.definition.category;
  }

  const lower = toolName.toLowerCase();
  if (
    lower === 'run_shell' ||
    lower === 'bash' ||
    lower === 'sh' ||
    lower === 'shell' ||
    lower === 'exec' ||
    lower === 'run_command'
  ) {
    return 'shell';
  }
  if (
    lower.includes('write') ||
    lower.includes('edit') ||
    lower.includes('patch') ||
    lower.includes('delete') ||
    lower.includes('remove')
  ) {
    return 'edit';
  }
  if (
    lower.includes('read') ||
    lower.includes('list') ||
    lower.includes('grep') ||
    lower.includes('glob') ||
    lower.includes('find') ||
    lower.includes('search') ||
    lower === 'ls'
  ) {
    return 'look';
  }
  if (lower.includes('todo')) {
    return 'todo';
  }
  return 'other';
}

export function evaluatePermissionPolicy(
  policy: NativePermissionPolicy,
  toolName: string,
  category: NativeToolCategory,
): 'allow' | 'deny' | 'ask' {
  if (policy.mode === 'read_only' && (category === 'edit' || category === 'shell')) {
    return 'deny';
  }

  if (policy.rules !== undefined) {
    for (const rule of policy.rules) {
      const toolMatches = rule.match.tool === undefined || rule.match.tool === toolName;
      const categoryMatches = rule.match.category === undefined || rule.match.category === category;
      if (toolMatches && categoryMatches) {
        return rule.action;
      }
    }
  }

  if (policy.mode === 'ask') {
    return 'ask';
  }
  return 'allow';
}

export function composeSystemPromptWithToolSurface(
  systemPrompt: string | undefined,
  toolSurface: NativeToolSurface | undefined,
): string | undefined {
  if (toolSurface === undefined) {
    return systemPrompt;
  }
  const hasSkills = toolSurface.skills.length > 0;
  const hasMcp = toolSurface.mcp.length > 0;
  if (!hasSkills && !hasMcp) {
    return systemPrompt;
  }

  const sections: string[] = [];
  if (systemPrompt !== undefined && systemPrompt.length > 0) {
    sections.push(systemPrompt);
  }

  if (hasSkills) {
    const skillLines = toolSurface.skills.map((s) => `- ${s.id}: ${s.description}`);
    sections.push(`Available Skills:\n${skillLines.join('\n')}`);
  }

  if (hasMcp) {
    const mcpLines = toolSurface.mcp.map((m) => `- ${m.id}`);
    sections.push(`Declared MCP Servers:\n${mcpLines.join('\n')}`);
  }

  return sections.join('\n\n');
}
