import type {
  CompileEnvReader,
  EngineRegistry,
  NodeOutcome,
  NodeRunner,
  PromptAssembler,
  RunNodeRequest,
  StreamSink,
  TurnCredentialIssuer,
} from '@nan-studio/engine';
import type { AgentConfig, PermissionPolicy, StudioScope, WorkspaceConfig } from '@nan-studio/protocol';
import { asRequestId, asRunId, asWorkspaceId, makeError } from '@nan-studio/protocol';
import { git, proc } from '@nan-studio/sys-ops';
import { DEFAULT_ENGINE_CAPABILITIES } from '../config/loader.js';

export class DefaultNodeRunner implements NodeRunner {
  constructor(
    private readonly opts: {
      readonly engines: EngineRegistry;
      readonly compileEnv: CompileEnvReader;
      readonly promptAssembler: PromptAssembler;
      readonly credentials: TurnCredentialIssuer;
    },
  ) {}

  async execute(req: RunNodeRequest, signal: AbortSignal, sink: StreamSink): Promise<NodeOutcome> {
    const exec = req.input.executor;

    if (exec.kind === 'simulated') {
      sink.write('text', `[simulated] executed node "${req.nodeId}" for work "${req.workId}"\n`);
      return {
        kind: 'completed',
        output: { summary: `Simulated node ${req.nodeId} completed` },
      };
    }

    if (exec.kind === 'sys_op') {
      const cwd = this.resolveCwd(req.cwd);
      if (exec.op === 'proc.shellExec') {
        const command = typeof exec.args['command'] === 'string' ? exec.args['command'] : '';
        let streamedStdout = '';
        let streamedStderr = '';
        const res = await proc.shellExec({
          command,
          cwd,
          signal,
          onOutput: (chunk) => {
            if (chunk.data.length === 0) return;
            if (chunk.stream === 'stdout') {
              streamedStdout += chunk.data;
            } else {
              streamedStderr += chunk.data;
            }
            sink.write('text', chunk.data);
          },
        });
        if (!res.ok) {
          writeMissingOutput(sink, streamedStdout, res.data?.stdout);
          writeMissingOutput(sink, streamedStderr, res.data?.stderr);
          if (signal.aborted || res.status === 'aborted') {
            return { kind: 'aborted' };
          }
          return {
            kind: 'failed',
            error: makeError('NODE_EXECUTION_FAILED', formatShellFailureMessage(res)),
          };
        }
        const out = res.data?.stdout ?? '';
        writeMissingOutput(sink, streamedStdout, out);
        writeMissingOutput(sink, streamedStderr, res.data?.stderr);
        return { kind: 'completed', output: { summary: out } };
      }
      if (exec.op === 'git.status') {
        const res = await git.status({ repo: cwd, signal });
        if (signal.aborted || res.status === 'aborted') {
          return { kind: 'aborted' };
        }
        if (!res.ok) {
          return {
            kind: 'failed',
            error: makeError('NODE_EXECUTION_FAILED', res.message ?? 'git.status failed'),
          };
        }
        const summary = JSON.stringify(res.data ?? {});
        sink.write('text', summary);
        return { kind: 'completed', output: { summary } };
      }
      if (exec.op === 'git.diffSummary') {
        const res = await git.diffSummary({
          repo: cwd,
          left: { kind: 'commit', sha: 'HEAD' },
          right: { kind: 'worktree', cwd },
          signal,
        });
        if (signal.aborted || res.status === 'aborted') {
          return { kind: 'aborted' };
        }
        if (!res.ok) {
          return {
            kind: 'failed',
            error: makeError('NODE_EXECUTION_FAILED', res.message ?? 'git.diffSummary failed'),
          };
        }
        const summary = JSON.stringify(res.data ?? {});
        sink.write('text', summary);
        return { kind: 'completed', output: { summary } };
      }
      return {
        kind: 'failed',
        error: makeError('INVALID_COMMAND_PAYLOAD', `Unsupported sys_op "${exec.op}"`),
      };
    }

    // exec.kind === 'agent'
    const agent: AgentConfig | undefined = this.opts.compileEnv.getAgent(exec.agentRef, req.workspaceId);
    const engineId = req.frozenAgent?.engine ?? agent?.engine ?? 'native';
    const driver = this.opts.engines.get(engineId);
    if (!driver) {
      return {
        kind: 'failed',
        error: makeError('ENGINE_NOT_FOUND', `Engine "${engineId}" is not registered`),
      };
    }

    const caps = DEFAULT_ENGINE_CAPABILITIES[engineId];
    const sessionMode = req.input.node.cause === 'initial' ? 'new' : 'resumed';
    const cwd = this.resolveCwd(req.cwd);
    const assembled = await this.opts.promptAssembler.assemble({
      input: req.input,
      ...(req.workspaceId ? { workspaceId: req.workspaceId } : {}),
      cwd,
      session: sessionMode,
      systemPromptMode: caps.systemPrompt,
      ...(agent ? { agent } : {}),
    });

    const resolvedModelConfig = req.frozenAgent?.resolvedModelConfig;
    if (!resolvedModelConfig && exec.overrides?.modelConfig)
      return {
        kind: 'failed',
        error: makeError('MODEL_CATALOG_UNAVAILABLE', '工作节点缺少已固定的模型配置'),
      };
    const model = resolvedModelConfig
      ? resolvedModelConfig.target.kind === 'model'
        ? resolvedModelConfig.target.id
        : 'default'
      : (req.frozenAgent?.model ?? exec.overrides?.model ?? agent?.model ?? 'default');
    const permission: PermissionPolicy = exec.overrides?.permission ?? agent?.permission ?? { mode: 'auto' };
    const idleSec = exec.overrides?.timeouts?.idleSec ?? agent?.timeouts.idleSec ?? 1800;
    const hardSec =
      exec.overrides?.timeouts?.hardSec !== undefined
        ? exec.overrides.timeouts.hardSec
        : (agent?.timeouts.hardSec ?? null);

    const syntheticRunId = asRunId(`work_${req.workId}_${req.nodeId}`);
    const injectedEnv = this.opts.credentials.issue({
      turnId: req.turnId,
      runId: syntheticRunId,
      origin: { kind: 'work' },
      scopes: ['read', 'config.validate', ...((agent?.studioAccess ?? []) as readonly StudioScope[])],
    });

    try {
      const outcome = await driver.runTurn(
        {
          runId: syntheticRunId,
          turnId: req.turnId,
          cwd,
          model,
          ...(resolvedModelConfig ? { resolvedModelConfig } : {}),
          prompt: assembled.prompt,
          ...(assembled.systemPrompt ? { systemPrompt: assembled.systemPrompt } : {}),
          session: { mode: 'new' },
          permission,
          timeouts: {
            idleMs: idleSec * 1000,
            hardMs: hardSec !== null ? hardSec * 1000 : null,
          },
          injectedEnv,
          ...(agent ? { agent } : {}),
        },
        signal,
        sink,
        {
          onSession: () => {},
          requestPermission: async (permReq) => {
            void asRequestId(permReq.requestId);
            return permission.mode === 'read_only' ? 'deny' : 'allow';
          },
        },
      );

      if (outcome.kind === 'completed') {
        return {
          kind: 'completed',
          output: { summary: outcome.finalText },
        };
      }
      if (outcome.kind === 'aborted') {
        return { kind: 'aborted' };
      }
      return { kind: 'failed', error: outcome.error };
    } finally {
      this.opts.credentials.revoke(req.turnId);
    }
  }

  private resolveCwd(reqCwd?: string): string {
    if (reqCwd !== undefined && reqCwd.trim().length > 0) {
      return reqCwd;
    }
    return this.resolveWorkspace()?.rootPath ?? process.cwd();
  }

  private resolveWorkspace(): WorkspaceConfig | undefined {
    const defId = this.opts.compileEnv.getDefaultWorkspaceId();
    if (defId) return this.opts.compileEnv.getWorkspace(defId);
    const env = this.opts.compileEnv.getCompileEnv();
    const firstId = Object.keys(env.workspaces)[0];
    return firstId ? this.opts.compileEnv.getWorkspace(asWorkspaceId(firstId)) : undefined;
  }
}

const SHELL_ERROR_TAIL_MAX_CHARS = 2000;

function writeMissingOutput(sink: StreamSink, streamed: string, full: string | undefined): void {
  if (!full || full.length === 0) return;
  if (streamed.length === 0) {
    sink.write('text', full);
    return;
  }
  if (full === streamed) return;
  if (full.startsWith(streamed)) {
    const rest = full.slice(streamed.length);
    if (rest.length > 0) sink.write('text', rest);
    return;
  }
  if (full.length > streamed.length) {
    sink.write('text', full);
  }
}

function formatShellFailureMessage(res: Awaited<ReturnType<typeof proc.shellExec>>): string {
  const base = res.message ?? 'shellExec failed';
  const exitCode = res.data?.exitCode ?? res.diagnostics?.exitCode;
  const header =
    exitCode !== undefined && exitCode !== null && !base.includes(String(exitCode))
      ? `${base} (exit code ${exitCode})`
      : base;
  const rawTail =
    res.diagnostics?.stderrTail?.trim() || res.data?.stderr?.trim() || res.data?.stdout?.trim() || '';
  if (!rawTail) return header;
  const tail =
    rawTail.length > SHELL_ERROR_TAIL_MAX_CHARS ? rawTail.slice(-SHELL_ERROR_TAIL_MAX_CHARS) : rawTail;
  return `${header}\n${tail}`;
}
