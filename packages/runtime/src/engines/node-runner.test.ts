import { mkdirSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type {
  CompileEnvReader,
  EngineDriver,
  EngineRegistry,
  RunNodeRequest,
  TurnRequest,
} from '@nan-studio/engine';
import {
  InMemoryBlobStore,
  NoopTurnCredentialIssuer,
  SimplePromptAssembler,
} from '@nan-studio/engine/testing';
import type { AgentConfig, WorkspaceConfig } from '@nan-studio/protocol';
import { asAgentId, asAgentRef, asNodeId, asTurnId, asWorkId, asWorkspaceId } from '@nan-studio/protocol';
import { afterEach, describe, expect, it } from 'vitest';
import { DefaultNodeRunner } from './node-runner.js';

const tempDirs: string[] = [];
function makeTmpDir(): string {
  const dir = join(tmpdir(), `nan-runner-${process.pid}-${Math.random().toString(36).slice(2, 8)}`);
  mkdirSync(dir, { recursive: true });
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
  }
});

function createRunnerHarness(opts?: { readonly workspaceRoot?: string; readonly driver?: EngineDriver }) {
  const wsId = asWorkspaceId('ws_runner');
  const workspaceRoot = opts?.workspaceRoot ?? makeTmpDir();
  const blobStore = new InMemoryBlobStore();

  const agent: AgentConfig = {
    schemaVersion: 1,
    id: asAgentId('dev'),
    name: 'Dev',
    engine: 'native',
    model: 'fake-model',
    permission: { mode: 'auto' },
    timeouts: { idleSec: 60, hardSec: null },
    studioAccess: [],
    requiredLocks: [],
    persona: 'Dev',
    personaRef: { sha256: 'p1', size: 3, mime: 'text/plain' },
    layer: 'builtin',
  };

  const workspace: WorkspaceConfig = {
    id: wsId,
    title: 'RunnerWS',
    rootPath: workspaceRoot,
    isolation: 'direct',
  };

  const compileEnv: CompileEnvReader = {
    getCompileEnv: () => ({
      configGeneration: 1,
      defaultWorkspaceId: wsId,
      agents: {
        dev: {
          id: asAgentRef('dev'),
          status: 'valid',
          engine: 'native',
          model: 'fake-model',
        },
      },
      workspaces: {
        [wsId]: { id: wsId },
      },
    }),
    getAgent: (id) => (id === 'dev' ? agent : undefined),
    getWorkspace: (id) => (id === wsId ? workspace : undefined),
    getDefaultWorkspaceId: () => wsId,
  };

  const engines: EngineRegistry = {
    get: (id) => (id === 'native' ? opts?.driver : undefined),
    list: async () => [],
  };

  return new DefaultNodeRunner({
    engines,
    compileEnv,
    promptAssembler: new SimplePromptAssembler(blobStore),
    credentials: new NoopTurnCredentialIssuer(),
  });
}

function makeShellRequest(command: string, cwd?: string): RunNodeRequest {
  return {
    workId: asWorkId('w_test'),
    nodeId: asNodeId('n_shell'),
    turnId: asTurnId(`t_${Math.random().toString(36).slice(2, 8)}`),
    attempt: 1,
    ...(cwd !== undefined ? { cwd } : {}),
    input: {
      work: { id: asWorkId('w_test'), title: 'Test Work', goal: 'Test Goal' },
      node: {
        id: asNodeId('n_shell'),
        name: 'Shell',
        attempt: 1,
        cause: 'initial',
        turnId: asTurnId('t_shell'),
      },
      executor: { kind: 'sys_op', op: 'proc.shellExec', args: { command } },
      inputs: {},
      feedback: [],
    },
  };
}

describe('DefaultNodeRunner', () => {
  it('runs proc.shellExec in req.cwd instead of workspace rootPath and streams output once', async () => {
    const wsRoot = makeTmpDir();
    const worktreeCwd = makeTmpDir();
    const runner = createRunnerHarness({ workspaceRoot: wsRoot });
    const chunks: string[] = [];

    const cmd = `node -e "console.log(process.cwd())"`;
    const outcome = await runner.execute(makeShellRequest(cmd, worktreeCwd), new AbortController().signal, {
      write: (_kind, data) => chunks.push(data),
    });

    expect(outcome.kind).toBe('completed');
    const output = chunks.join('');
    expect(output.trim()).toBe(realpathSync.native(worktreeCwd));
    expect(output.trim().split(/\r?\n/)).toHaveLength(1);
    if (outcome.kind === 'completed') {
      expect(outcome.output?.summary?.trim()).toBe(realpathSync.native(worktreeCwd));
    }
  });

  it('falls back to workspace rootPath when req.cwd is omitted', async () => {
    const wsRoot = makeTmpDir();
    const runner = createRunnerHarness({ workspaceRoot: wsRoot });
    const chunks: string[] = [];

    const cmd = `node -e "console.log(process.cwd())"`;
    const outcome = await runner.execute(makeShellRequest(cmd), new AbortController().signal, {
      write: (_kind, data) => chunks.push(data),
    });

    expect(outcome.kind).toBe('completed');
    expect(chunks.join('').trim()).toBe(realpathSync.native(wsRoot));
  });

  it('aborts proc.shellExec via AbortSignal and returns aborted outcome', async () => {
    const worktreeCwd = makeTmpDir();
    const runner = createRunnerHarness();
    const ac = new AbortController();
    const chunks: string[] = [];

    // Abort after the nested process is running, independently of shell startup speed.
    const cmd = `node -e "console.log('running'); setTimeout(() => {}, 30000)"`;
    const outcome = await runner.execute(makeShellRequest(cmd, worktreeCwd), ac.signal, {
      write: (_kind, data) => {
        chunks.push(data);
        if (chunks.join('').includes('running')) ac.abort();
      },
    });

    expect(chunks.join('')).toContain('running');
    expect(outcome).toEqual({ kind: 'aborted' });
  });

  it('writes stdout/stderr to sink and preserves exit code and tail summary on failure', async () => {
    const worktreeCwd = makeTmpDir();
    const runner = createRunnerHarness();
    const chunks: string[] = [];

    const cmd = `node -e "console.log('stdout-before-fail'); console.error('stderr-boom-detail'); process.exit(1)"`;
    const outcome = await runner.execute(makeShellRequest(cmd, worktreeCwd), new AbortController().signal, {
      write: (_kind, data) => chunks.push(data),
    });

    expect(outcome.kind).toBe('failed');
    if (outcome.kind === 'failed') {
      expect(outcome.error.code).toBe('NODE_EXECUTION_FAILED');
      expect(outcome.error.message).toContain('code 1');
      expect(outcome.error.message).toContain('stderr-boom-detail');
    }
    const streamed = chunks.join('');
    expect(streamed).toContain('stdout-before-fail');
    expect(streamed).toContain('stderr-boom-detail');
  });

  it('passes req.cwd to agent driver.runTurn when provided', async () => {
    const wsRoot = makeTmpDir();
    const worktreeCwd = makeTmpDir();
    let observedReq: TurnRequest | undefined;
    const driver: EngineDriver = {
      id: 'native',
      probe: async () => ({
        id: 'native',
        available: true,
        models: ['fake-model'],
        capabilities: {
          resume: true,
          permissionModes: ['auto'],
          toolFilter: 'none',
          systemPrompt: 'native',
          images: 'none',
          mcp: 'native',
        },
      }),
      runTurn: async (req) => {
        observedReq = req;
        return {
          kind: 'completed',
          finalText: 'done',
          transcript: { turnId: req.turnId, parts: [{ kind: 'text', text: 'done' }] },
        };
      },
    };
    const runner = createRunnerHarness({ workspaceRoot: wsRoot, driver });

    const outcome = await runner.execute(
      {
        workId: asWorkId('w_agent'),
        nodeId: asNodeId('n_agent'),
        turnId: asTurnId('t_agent'),
        attempt: 1,
        cwd: worktreeCwd,
        input: {
          work: { id: asWorkId('w_agent'), title: 'W', goal: 'G' },
          node: {
            id: asNodeId('n_agent'),
            name: 'Agent',
            attempt: 1,
            cause: 'initial',
            turnId: asTurnId('t_agent'),
          },
          executor: { kind: 'agent', agentRef: asAgentRef('dev'), prompt: { template: 'run task' } },
          inputs: {},
          feedback: [],
        },
      },
      new AbortController().signal,
      { write: () => {} },
    );

    expect(outcome.kind).toBe('completed');
    expect(observedReq?.cwd).toBe(worktreeCwd);
  });
});
