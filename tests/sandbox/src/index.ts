import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import type { RuntimeChannel } from '@nan-studio/protocol';
import { git, proc } from '@nan-studio/sys-ops';

export { waitForServer } from './readiness.js';

export interface CreateTestSandboxOptions {
  readonly channel?: RuntimeChannel;
  readonly envOverrides?: Readonly<Record<string, string>>;
  readonly fakeEngines?: boolean;
}

export interface SpawnResult {
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

export interface ChildHandle {
  readonly pid: number;
  readonly procStartAt: number;
  readonly stdout: string[];
  readonly stderr: string[];
  wait(): Promise<SpawnResult>;
  kill(): Promise<void>;
}

export interface TestSandbox {
  readonly root: string;
  readonly home: string;
  readonly worktreesDir: string;
  readonly reposDir: string;
  readonly npmGlobalDir: string;
  readonly env: Readonly<Record<string, string>>;
  spawnCli(
    args: readonly string[],
    opts?: {
      readonly cwd?: string;
      readonly env?: Readonly<Record<string, string>>;
      readonly stdin?: string;
    },
  ): ChildHandle;
  spawnServer(opts?: {
    readonly args?: readonly string[];
    readonly cwd?: string;
    readonly env?: Readonly<Record<string, string>>;
  }): ChildHandle;
  spawnNode(
    scriptPath: string,
    args?: readonly string[],
    opts?: {
      readonly cwd?: string;
      readonly env?: Readonly<Record<string, string>>;
      readonly stdin?: string;
    },
  ): ChildHandle;
  createGitRepo(
    name: string,
    opts?: { readonly initialFiles?: Readonly<Record<string, string>> },
  ): Promise<string>;
  runGit(cwd: string, args: readonly string[]): Promise<SpawnResult>;
  createPlainDir(name: string, files?: Readonly<Record<string, string>>): string;
  startMockOpenAiServer(): Promise<{ readonly baseUrl: string; close(): Promise<void> }>;
  dispose(): Promise<void>;
}

const ALLOWED_OVERRIDE_KEYS = new Set([
  'NAN_FAKE_SCRIPT',
  'NPM_CONFIG_REGISTRY',
  'NPM_CONFIG_PREFIX',
  'NAN_STUDIO_NO_UPDATE_CHECK',
  'NAN_AGY_BIN',
  'NAN_STUDIO_PORT',
  'NAN_STUDIO_CRED_CHANNEL',
  'NAN_STUDIO_URL',
  'NAN_STUDIO_TOKEN',
  'NAN_TURN_ID',
  'OPENAI_API_KEY',
]);

const REPO_ROOT = resolve(import.meta.dirname, '../../..');
const FAKES_DIR = join(REPO_ROOT, 'tests', 'fakes', 'engines');
const DIST_CLI = join(REPO_ROOT, 'dist', 'cli.js');
const DIST_SERVER = join(REPO_ROOT, 'dist', 'server.js');

export function createTestSandbox(opts: CreateTestSandboxOptions = {}): TestSandbox {
  const channel: RuntimeChannel = opts.channel ?? 'test';
  const root = mkdtempSync(join(tmpdir(), `nan-test-${process.pid}-`));
  const home = join(root, 'home');
  const reposDir = join(root, 'repos');
  const worktreesDir = join(root, 'worktrees');
  const npmGlobalDir = join(root, 'npm-global');
  mkdirSync(home, { recursive: true });
  mkdirSync(reposDir, { recursive: true });
  mkdirSync(worktreesDir, { recursive: true });
  mkdirSync(npmGlobalDir, { recursive: true });

  const baseEnv: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v === undefined) continue;
    if (k.startsWith('NAN_') || k.startsWith('GIT_CONFIG_')) continue;
    baseEnv[k] = v;
  }

  const origPath = baseEnv['PATH'] ?? baseEnv['Path'] ?? '';
  const pathWithFakes = opts.fakeEngines !== false ? `${FAKES_DIR}${delimiter}${origPath}` : origPath;

  const env: Record<string, string> = {
    ...baseEnv,
    PATH: pathWithFakes,
    ...(process.platform === 'win32' ? { Path: pathWithFakes } : {}),
    HOME: home,
    USERPROFILE: home,
    NAN_STUDIO_HOME: home,
    NAN_STUDIO_CHANNEL: channel,
    NAN_STUDIO_PORT: '0',
    NAN_STUDIO_NO_UPDATE_CHECK: '1',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
    GIT_CONFIG_SYSTEM: process.platform === 'win32' ? 'NUL' : '/dev/null',
  };

  if (opts.envOverrides) {
    for (const [k, v] of Object.entries(opts.envOverrides)) {
      if (!ALLOWED_OVERRIDE_KEYS.has(k)) {
        throw new Error(`Disallowed TestSandbox env override key: ${k}`);
      }
      env[k] = v;
    }
  }

  const activeChildren = new Set<ChildHandle>();
  const activeServers = new Set<Server>();
  let disposed = false;

  const spawnNodeInternal = (
    scriptPath: string,
    args: readonly string[] = [],
    spawnOpts?: {
      readonly cwd?: string;
      readonly env?: Readonly<Record<string, string>>;
      readonly stdin?: string;
    },
  ): ChildHandle => {
    const childEnv: Record<string, string> = { ...env };
    if (spawnOpts?.env) {
      for (const [k, v] of Object.entries(spawnOpts.env)) {
        childEnv[k] = v;
      }
    }

    const child = spawn(process.execPath, [scriptPath, ...args], {
      cwd: spawnOpts?.cwd ?? root,
      env: childEnv,
      stdio: ['pipe', 'pipe', 'pipe'],
      detached: process.platform !== 'win32',
      windowsHide: true,
    });

    const stdoutChunks: string[] = [];
    const stderrChunks: string[] = [];
    child.stdout?.on('data', (b: Buffer) => stdoutChunks.push(b.toString('utf8')));
    child.stderr?.on('data', (b: Buffer) => stderrChunks.push(b.toString('utf8')));

    if (spawnOpts?.stdin !== undefined) {
      child.stdin?.write(spawnOpts.stdin, 'utf8');
    }
    child.stdin?.end();

    const pid = child.pid ?? 0;
    const procStartAt = Date.now();
    const waitPromise = new Promise<SpawnResult>((resolveWait) => {
      child.on('close', (code) => {
        activeChildren.delete(handle);
        resolveWait({
          code,
          stdout: stdoutChunks.join(''),
          stderr: stderrChunks.join(''),
        });
      });
      child.on('error', (err) => {
        activeChildren.delete(handle);
        stderrChunks.push(err.message);
        resolveWait({
          code: 1,
          stdout: stdoutChunks.join(''),
          stderr: stderrChunks.join(''),
        });
      });
    });

    const handle: ChildHandle = {
      pid,
      procStartAt,
      stdout: stdoutChunks,
      stderr: stderrChunks,
      wait: () => waitPromise,
      kill: async () => {
        if (pid > 0) {
          await proc.killTree({ pid });
        }
        await waitPromise.catch(() => {});
      },
    };

    activeChildren.add(handle);
    return handle;
  };

  const onProcessExit = () => {
    if (!disposed && existsSync(root)) {
      try {
        rmSync(root, { recursive: true, force: true });
      } catch {
        // best-effort exit cleanup
      }
    }
  };
  process.once('exit', onProcessExit);

  return {
    root,
    home,
    worktreesDir,
    reposDir,
    npmGlobalDir,
    env,

    spawnCli(args, spawnOpts) {
      const entry = existsSync(DIST_CLI) ? DIST_CLI : join(REPO_ROOT, 'apps', 'cli', 'src', 'main.ts');
      return spawnNodeInternal(entry, args, spawnOpts);
    },

    spawnServer(spawnOpts) {
      const entry = existsSync(DIST_SERVER)
        ? DIST_SERVER
        : join(REPO_ROOT, 'packages', 'server', 'src', 'bin.ts');
      return spawnNodeInternal(entry, spawnOpts?.args ?? [], spawnOpts);
    },

    spawnNode: spawnNodeInternal,

    async createGitRepo(name, repoOpts) {
      const repoPath = join(reposDir, name);
      mkdirSync(repoPath, { recursive: true });
      const runGit = (gitArgs: readonly string[]) =>
        new Promise<void>((res, rej) => {
          const c = spawn('git', [...gitArgs], { cwd: repoPath, env, windowsHide: true });
          c.on('close', (code) =>
            code === 0 ? res() : rej(new Error(`git ${gitArgs.join(' ')} failed (${code})`)),
          );
        });
      await runGit(['init', '-b', 'main']);
      await runGit(['config', 'user.name', 'Test User']);
      await runGit(['config', 'user.email', 'test@example.com']);
      const files = repoOpts?.initialFiles ?? { 'README.md': `# ${name}\n` };
      for (const [rel, content] of Object.entries(files)) {
        const full = join(repoPath, rel);
        mkdirSync(join(full, '..'), { recursive: true });
        writeFileSync(full, content, 'utf8');
      }
      await runGit(['add', '-A']);
      await runGit(['commit', '-m', 'init']);
      void git;
      return repoPath;
    },

    runGit(cwd, gitArgs) {
      return new Promise<SpawnResult>((res) => {
        const stdoutChunks: string[] = [];
        const stderrChunks: string[] = [];
        const c = spawn('git', [...gitArgs], { cwd, env, windowsHide: true });
        c.stdout?.on('data', (d) => stdoutChunks.push(String(d)));
        c.stderr?.on('data', (d) => stderrChunks.push(String(d)));
        c.on('close', (code) => {
          res({ code, stdout: stdoutChunks.join(''), stderr: stderrChunks.join('') });
        });
        c.on('error', (err) => {
          stderrChunks.push(err.message);
          res({ code: 1, stdout: stdoutChunks.join(''), stderr: stderrChunks.join('') });
        });
      });
    },

    createPlainDir(name, files) {
      const dirPath = join(reposDir, name);
      mkdirSync(dirPath, { recursive: true });
      if (files) {
        for (const [rel, content] of Object.entries(files)) {
          const full = join(dirPath, rel);
          mkdirSync(join(full, '..'), { recursive: true });
          writeFileSync(full, content, 'utf8');
        }
      }
      return dirPath;
    },

    async startMockOpenAiServer() {
      const srv = createServer((req, res) => {
        const chunks: Buffer[] = [];
        req.on('data', (c: Buffer) => chunks.push(c));
        req.on('end', () => {
          const bodyStr = Buffer.concat(chunks).toString('utf8');
          let messages: { role?: string; content?: unknown }[] = [];
          try {
            const parsed = JSON.parse(bodyStr) as { messages?: { role?: string; content?: unknown }[] };
            messages = Array.isArray(parsed.messages) ? parsed.messages : [];
          } catch {
            // ignore
          }
          const lastMsg = messages[messages.length - 1];
          const userCount = messages.filter((m) => m.role === 'user').length;
          const lastUserText = [...messages].reverse().find((m) => m.role === 'user')?.content;
          const textStr = typeof lastUserText === 'string' ? lastUserText : '';

          res.writeHead(200, {
            'Content-Type': 'text/event-stream; charset=utf-8',
            'Cache-Control': 'no-cache',
            Connection: 'keep-alive',
          });

          const emitChunk = (obj: unknown) => {
            res.write(`data: ${JSON.stringify(obj)}\n\n`);
          };

          if (lastMsg?.role === 'tool') {
            const toolOut = typeof lastMsg.content === 'string' ? lastMsg.content : '';
            emitChunk({
              choices: [
                {
                  index: 0,
                  delta: { content: `工具执行结果已处理：${toolOut.slice(0, 60)}` },
                  finish_reason: 'stop',
                },
              ],
            });
          } else if (textStr.includes('trigger-ask')) {
            emitChunk({
              choices: [
                {
                  index: 0,
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: 'tc_ask_1',
                        type: 'function',
                        function: {
                          name: 'write_file',
                          arguments: JSON.stringify({ path: 'm1-note.txt', content: 'ok\n' }),
                        },
                      },
                    ],
                  },
                  finish_reason: 'tool_calls',
                },
              ],
            });
          } else {
            emitChunk({
              choices: [
                {
                  index: 0,
                  delta: { content: `Native 第 ${userCount} 轮回复：${textStr.slice(0, 40)}` },
                  finish_reason: 'stop',
                },
              ],
            });
          }
          res.write('data: [DONE]\n\n');
          res.end();
        });
      });

      await new Promise<void>((resolveListen, rejectListen) => {
        srv.once('error', rejectListen);
        srv.listen(0, '127.0.0.1', () => {
          srv.off('error', rejectListen);
          resolveListen();
        });
      });
      activeServers.add(srv);
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      const close = () =>
        new Promise<void>((resClose) => {
          activeServers.delete(srv);
          srv.close(() => resClose());
        });
      return { baseUrl: `http://127.0.0.1:${port}/v1`, close };
    },

    async dispose() {
      if (disposed) return;
      disposed = true;
      process.off('exit', onProcessExit);
      for (const s of [...activeServers]) {
        s.close();
      }
      activeServers.clear();
      for (const h of [...activeChildren]) {
        await h.kill();
      }
      for (let attempt = 0; attempt < 15 && existsSync(root); attempt++) {
        try {
          rmSync(root, { recursive: true, force: true });
          break;
        } catch (cause) {
          const code = (cause as { readonly code?: string }).code;
          if (code !== 'EPERM' && code !== 'EBUSY' && code !== 'ENOTEMPTY') {
            throw cause;
          }
          if (attempt < 14) {
            await new Promise((r) => setTimeout(r, 200));
          }
        }
      }
    },
  };
}
