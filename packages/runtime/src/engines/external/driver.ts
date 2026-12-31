import { spawn } from 'node:child_process';
import { homedir } from 'node:os';
import { buildModelCatalog } from '@nan-studio/core';
import type {
  BlobStore,
  EngineDriver,
  StreamSink,
  TurnHooks,
  TurnOutcome,
  TurnRequest,
} from '@nan-studio/engine';
import type {
  EngineAuthInfo,
  EngineModelOption,
  EngineModelsResult,
  EngineStatus,
  Part,
  PermissionMode,
  StudioError,
  WorkspaceId,
} from '@nan-studio/protocol';
import { makeError } from '@nan-studio/protocol';
import { proc } from '@nan-studio/sys-ops';
import { prepareAssetsForExternalCli } from '../../assets/prompts/prompt-assembler.js';
import type { ConfigSnapshot } from '../../config/loader.js';
import { resolveAssetsForAgent } from '../../config/loader.js';
import type { ProcessRegistry } from '../../store/process-registry.js';
import { UnifiedStreamParser } from '../stream-parser.js';
import {
  clearNpmDiscoveryCache,
  type ExternalCliAdapter,
  extractCliVersion,
  formatHeadlessPermissionDeniedMessage,
  formatReadOnlyHeadlessDeniedLog,
  getCachedNpmLatestVersion,
  isHeadlessPermissionDeniedText,
  isVersionOlder,
  type LaunchSpec,
  NPM_CLI_PACKAGES,
  type ProbeExecResult,
  READ_ONLY_HEADLESS_COMMAND_DISABLED_HINT,
  stripAnsi,
} from './adapters.js';
import { materializeTurnImages } from './attachments.js';
import { listCodexModels } from './codex-models.js';

const PROBE_CACHE_TTL_MS = 10 * 60 * 1000;
const MAX_STDERR_TAIL = 4096;

const AUTH_ERROR_RE =
  /not\s+logged\s+in|unauthenticated|unauthorized|auth(?:entication)?\s+required|please\s+sign\s+in|sign\s+in\s+required|login\s+required|invalid[_\s-]?api[_\s-]?key|missing[_\s-]?api[_\s-]?key|api[_\s-]?key\s+(?:not\s+found|missing|invalid|required)|expired\s+token|\b401\b|\b403\b|未登录|请先登录|凭据已失效|缺少\s*api\s*key/i;

export function isAuthErrorText(text: string): boolean {
  return AUTH_ERROR_RE.test(text);
}

function firstDiagnosticLine(raw: string): string {
  return (
    stripAnsi(raw)
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find(Boolean)
      ?.slice(0, 260) ?? ''
  );
}

function lastDiagnosticLine(raw: string): string {
  return (
    stripAnsi(raw)
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0 && !l.startsWith('warning:'))
      .at(-1)
      ?.slice(0, 260) ?? ''
  );
}

function classifyExternalCliError(
  adapter: ExternalCliAdapter,
  exitCode: number | null,
  parsedErrorText: string | undefined,
  stderrTail: string,
  stdoutText: string,
  permissionMode: PermissionMode,
  toolErrorText: string,
): StudioError {
  const combined = stripAnsi([parsedErrorText, stderrTail, stdoutText].filter(Boolean).join('\n')).trim();
  const detailLine = firstDiagnosticLine(parsedErrorText || stderrTail || stdoutText);
  if (isAuthErrorText(combined)) {
    const why = detailLine || '未检测到有效登录态或 API Key';
    return makeError(
      'ENGINE_AUTH_REQUIRED',
      `${adapter.label} 未登录或缺少 API Key：${why}。${adapter.loginHint}`,
      {
        ...(exitCode !== null ? { exitCode } : {}),
        stderrTail,
        loginHint: adapter.loginHint,
      },
    );
  }
  const combinedDiag = [parsedErrorText, stderrTail, toolErrorText].filter(Boolean).join('\n');
  if (isHeadlessPermissionDeniedText(combinedDiag)) {
    const diagLine = lastDiagnosticLine(stderrTail || toolErrorText || parsedErrorText || '');
    return makeError(
      'ENGINE_EXIT_NONZERO',
      formatHeadlessPermissionDeniedMessage({
        adapterLabel: adapter.label,
        permissionMode,
        detailLine: diagLine || detailLine,
        emptyOutput: !stdoutText.trim(),
      }),
      {
        exitCode,
        stderrTail,
        permissionMode,
        headlessPermissionDenied: true,
        ...(permissionMode === 'read_only' ? { reasonHint: READ_ONLY_HEADLESS_COMMAND_DISABLED_HINT } : {}),
      },
    );
  }
  const reason = detailLine || `退出码 ${String(exitCode)}`;
  return makeError('ENGINE_EXIT_NONZERO', `${adapter.label} 执行失败：${reason}`, {
    exitCode,
    stderrTail,
  });
}

function execProbeCmd(
  launch: LaunchSpec,
  args: readonly string[],
  timeoutMs = 5000,
): Promise<ProbeExecResult> {
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(launch.command, [...launch.baseArgs, ...args], {
        cwd: homedir(),
        stdio: ['ignore', 'pipe', 'pipe'],
        env: {
          ...process.env,
          NO_COLOR: '1',
          ...(launch.env ?? {}),
        },
        windowsHide: true,
      });
    } catch {
      resolve({ code: null, stdout: '', stderr: '' });
      return;
    }
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      resolve({ code: null, stdout, stderr });
    }, timeoutMs);
    child.stdout?.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });
    child.on('error', () => {
      clearTimeout(timer);
      resolve({ code: null, stdout, stderr });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });
}

function foldExternalSystemPrompt(
  req: TurnRequest,
  basePrompt: string,
  rules: readonly { readonly id: string; readonly content: string }[],
): string {
  if (req.session.mode !== 'new') {
    return basePrompt;
  }
  const sections: string[] = [];
  if (req.systemPrompt?.trim() && !basePrompt.includes(req.systemPrompt.trim())) {
    sections.push(req.systemPrompt.trim());
  }
  for (const r of rules) {
    const content = r.content.trim();
    if (content && !basePrompt.includes(content) && !req.systemPrompt?.includes(content)) {
      sections.push(`## 规则：${r.id}\n${content}`);
    }
  }
  if (sections.length === 0) return basePrompt;
  return `${sections.join('\n\n')}\n\n---\n\n${basePrompt}`;
}

export class ExternalCliDriver implements EngineDriver {
  readonly id;
  private cachedProbe: { readonly status: EngineStatus; readonly atMs: number } | null = null;
  private probeRevision = 0;

  constructor(
    private readonly adapter: ExternalCliAdapter,
    private readonly opts: {
      readonly runtimeDir: string;
      readonly blobs: BlobStore;
      readonly getSnapshot: (workspaceId?: WorkspaceId) => ConfigSnapshot;
      readonly processes?: ProcessRegistry;
      readonly procOps?: {
        readonly killTree: typeof proc.killTree;
        readonly isAlive: typeof proc.isAlive;
      };
    },
  ) {
    this.id = adapter.id;
  }

  invalidateProbeCache(): void {
    this.probeRevision += 1;
    this.cachedProbe = null;
  }

  getCachedStatus(): EngineStatus | undefined {
    return this.cachedProbe?.status;
  }

  async getModels(refresh = false): Promise<EngineModelsResult> {
    const previous = this.cachedProbe?.status;
    const st = await this.probe(refresh);
    const modelOptions = st.modelOptions ?? st.models.map((id) => ({ id, label: id }));
    return {
      engine: st.id,
      ...(st.catalog
        ? {
            catalog: buildModelCatalog({
              engine: st.id,
              options: modelOptions,
              source: { ...st.catalog.source, kind: previous === st ? 'cache' : st.catalog.source.kind },
              ...(st.defaultModel ? { recommendedModel: st.defaultModel } : {}),
              settings: this.opts.getSnapshot().settings,
            }),
          }
        : {}),
      models: st.models,
      modelOptions,
      ...(st.defaultModel !== undefined ? { defaultModel: st.defaultModel } : {}),
    };
  }

  async probe(force = false): Promise<EngineStatus> {
    if (force) {
      clearNpmDiscoveryCache();
    }
    if (
      !force &&
      this.cachedProbe &&
      Date.now() - this.cachedProbe.atMs < PROBE_CACHE_TTL_MS &&
      (this.id !== 'codex' || this.cachedProbe.status.auth?.status === 'authenticated')
    ) {
      return this.cachedProbe.status;
    }
    const revision = ++this.probeRevision;
    const launch = this.adapter.resolveLaunch();
    if (!launch) {
      const status: EngineStatus = {
        id: this.id,
        available: false,
        models: [...this.adapter.fallbackModels],
        modelOptions: [...this.adapter.fallbackModelOptions],
        catalog: buildModelCatalog({
          engine: this.id,
          options: this.adapter.fallbackModelOptions,
          source: { kind: 'live', origin: 'builtin' },
          settings: this.opts.getSnapshot().settings,
        }),
        capabilities: this.adapter.capabilities,
        reason: `未在 PATH 或默认安装目录找到 ${this.adapter.label} 可执行文件`,
        auth: {
          status: 'unauthenticated',
          detail: `未安装 ${this.adapter.label}`,
          loginHint: this.adapter.loginHint,
        },
      };
      this.cachedProbe = { status, atMs: Date.now() };
      return status;
    }

    const verRes = await execProbeCmd(launch, this.adapter.probeArgs(), 10_000);
    const version = extractCliVersion(`${verRes.stdout}\n${verRes.stderr}`);
    let modelOptions: readonly EngineModelOption[] = [];
    let modelRes: ProbeExecResult | undefined;
    const modelArgs = this.adapter.modelListArgs?.();
    if (modelArgs) {
      const modelTimeout = this.adapter.id === 'codebuddy' ? 12_000 : 15_000;
      modelRes = await execProbeCmd(launch, modelArgs, modelTimeout);
      // Some CLI versions print complete help, then exit with an error during shutdown.
      const combinedModelOut = `${modelRes.stdout}\n${modelRes.stderr}`;
      const hasHelp =
        this.id === 'codebuddy' &&
        /--model\s+<model>.*?Currently supported:\s*\([\w., +:/-]+\)/is.test(combinedModelOut);
      if (modelRes.code === 0 || hasHelp) {
        if (this.adapter.parseModelOptions) {
          modelOptions = this.adapter.parseModelOptions(combinedModelOut);
        } else if (this.adapter.parseModels) {
          modelOptions = this.adapter.parseModels(combinedModelOut).map((id) => ({ id, label: id }));
        }
      }
    }
    const npmPkg = NPM_CLI_PACKAGES[this.adapter.id];
    const latestVersion = npmPkg ? getCachedNpmLatestVersion(npmPkg, force) : '';
    const hasUpdate = Boolean(version && latestVersion && isVersionOlder(version, latestVersion));

    let auth: EngineAuthInfo | undefined;
    if (verRes.code === 0 && this.adapter.probeAuth) {
      auth = await this.adapter.probeAuth(launch, execProbeCmd, modelRes);
    } else if (verRes.code !== 0) {
      auth = {
        status: 'unknown',
        detail: `CLI 版本探测退出码 ${String(verRes.code)}`,
        loginHint: this.adapter.loginHint,
      };
    }

    const catalog =
      this.id === 'codex' && auth?.status === 'authenticated' ? await listCodexModels(launch) : null;
    if (catalog?.options.length) modelOptions = catalog.options;
    const previous = this.cachedProbe?.status;
    const cached =
      !modelOptions.length && previous?.catalog && previous.catalog.source.origin !== 'builtin'
        ? previous
        : undefined;
    const origin = modelOptions.length === 0 ? 'builtin' : this.id === 'codebuddy' ? 'help' : 'dynamic';
    if (modelOptions.length === 0) modelOptions = cached?.modelOptions ?? this.adapter.fallbackModelOptions;
    const models = modelOptions.map((m) => m.id);
    const defaultModel =
      catalog?.defaultModel ??
      cached?.defaultModel ??
      (this.id === 'cursor' && modelRes
        ? modelOptions.find((option) =>
            stripAnsi(modelRes.stdout)
              .split(/\r?\n/)
              .some(
                (line) =>
                  line.trim().startsWith(`${option.id} - `) && /\([^)]*\bdefault\b[^)]*\)\s*$/i.test(line),
              ),
          )?.id
        : undefined);

    const status: EngineStatus = {
      id: this.id,
      available: verRes.code === 0,
      ...(version ? { version } : {}),
      ...(latestVersion ? { latestVersion } : {}),
      hasUpdate,
      path: launch.displayPath,
      models,
      catalog: buildModelCatalog({
        engine: this.id,
        options: modelOptions,
        source: cached?.catalog
          ? { kind: 'cache', origin: cached.catalog.source.origin }
          : { kind: 'live', origin },
        ...(defaultModel ? { recommendedModel: defaultModel } : {}),
        settings: this.opts.getSnapshot().settings,
      }),
      modelOptions,
      ...(defaultModel ? { defaultModel } : {}),
      capabilities: this.adapter.capabilities,
      ...(auth ? { auth } : {}),
      ...(verRes.code !== 0
        ? { reason: `${this.adapter.label} 探测失败（退出码 ${String(verRes.code)}）` }
        : {}),
    };
    if (revision === this.probeRevision) this.cachedProbe = { status, atMs: Date.now() };
    return status;
  }

  async runTurn(
    req: TurnRequest,
    signal: AbortSignal,
    sink: StreamSink,
    hooks: TurnHooks,
  ): Promise<TurnOutcome> {
    if (signal.aborted) return { kind: 'aborted' };

    const launch = this.adapter.resolveLaunch();
    if (!launch) {
      return {
        kind: 'failed',
        error: makeError(
          'ENGINE_NOT_FOUND',
          `未找到 ${this.adapter.label} 可执行文件，请先安装或确认 PATH 配置。`,
        ),
      };
    }

    const assets = resolveAssetsForAgent(this.opts.getSnapshot(req.workspaceId), req.agent);
    const syncRes = prepareAssetsForExternalCli(assets, req.cwd);
    if (!syncRes.ok) {
      return { kind: 'failed', error: syncRes.error };
    }

    const imgRes = await materializeTurnImages({
      images: req.images,
      mode: this.adapter.capabilities.images,
      turnId: req.turnId,
      cwd: req.cwd,
      runtimeDir: this.opts.runtimeDir,
      blobs: this.opts.blobs,
    });
    if (!imgRes.ok) {
      return { kind: 'failed', error: imgRes.error };
    }
    if (signal.aborted) {
      return { kind: 'aborted' };
    }

    const promptWithContext = foldExternalSystemPrompt(req, req.prompt, assets.rules);
    const fullPrompt = imgRes.value.promptAppend
      ? `${promptWithContext}${imgRes.value.promptAppend}`
      : promptWithContext;
    const inv = this.adapter.buildInvocation(req, fullPrompt, imgRes.value.filePaths, this.opts.runtimeDir);

    const env: NodeJS.ProcessEnv = {
      ...process.env,
      NO_COLOR: '1',
      ...(launch.env ?? {}),
      ...(inv.env ?? {}),
      ...(req.injectedEnv ?? {}),
    };

    const fullArgs = [...launch.baseArgs, ...inv.args];
    const parser = new UnifiedStreamParser(this.id, req.turnId, sink, (sid) => hooks.onSession(sid));

    return new Promise<TurnOutcome>((resolve) => {
      let child: ReturnType<typeof spawn>;
      try {
        child = spawn(launch.command, fullArgs, {
          cwd: req.cwd,
          env,
          stdio: ['pipe', 'pipe', 'pipe'],
          detached: process.platform !== 'win32',
          windowsHide: true,
        });
      } catch (cause) {
        resolve({
          kind: 'failed',
          error: makeError(
            'ENGINE_SPAWN_FAILED',
            cause instanceof Error ? cause.message : `启动 ${this.adapter.label} 失败`,
          ),
        });
        return;
      }

      let settled = false;
      let closed = false;
      let abortInFlight = false;
      let closeResolve: (() => void) | null = null;
      const closePromise = new Promise<void>((r) => {
        closeResolve = r;
      });
      const procOps = this.opts.procOps ?? proc;
      const pid = child.pid;
      if (pid && this.opts.processes) {
        void proc.processStartTime({ pid }).then((st) => {
          if (settled) return;
          try {
            this.opts.processes?.register({
              turnId: req.turnId,
              runId: req.runId,
              pid,
              procStartAt: st.ok && st.data ? st.data.startedAt : Date.now(),
              command: `${launch.command} ${fullArgs.join(' ')}`,
            });
          } catch {
            // DB may already be closed during server shutdown
          }
        });
      }

      let stderrTail = '';
      let idleTimer: ReturnType<typeof setTimeout> | null = null;
      let hardTimer: ReturnType<typeof setTimeout> | null = null;

      const cleanup = () => {
        if (idleTimer) clearTimeout(idleTimer);
        if (hardTimer) clearTimeout(hardTimer);
        signal.removeEventListener('abort', onAbort);
      };

      const finish = (outcome: TurnOutcome, stillRunning = false) => {
        if (settled) return;
        settled = true;
        cleanup();
        // A process that would not stop stays registered, so the next start can reclaim it.
        if (!stillRunning) {
          try {
            this.opts.processes?.unregister(req.turnId);
          } catch {
            // DB may already be closed during server shutdown
          }
        }
        resolve(outcome);
      };

      const killChild = async (): Promise<{ readonly exited: boolean; readonly reason?: string }> => {
        if (closed) {
          return { exited: true };
        }
        const waitForClose = async (ms: number): Promise<void> => {
          if (closed) return;
          let timer: ReturnType<typeof setTimeout> | null = null;
          await Promise.race([
            closePromise,
            new Promise<void>((r) => {
              timer = setTimeout(r, ms);
            }),
          ]);
          if (timer) clearTimeout(timer);
        };

        if (!pid) {
          try {
            child.kill('SIGKILL');
          } catch {
            // process already exited
          }
          await waitForClose(1500);
          return closed ? { exited: true } : { exited: false, reason: '未取得子进程 PID 且进程未确认退出' };
        }

        const kt = await procOps.killTree({ pid, graceMs: 250, timeoutMs: 5000 }).catch((err: unknown) => ({
          ok: false,
          status: 'error' as const,
          message: err instanceof Error ? err.message : 'killTree 执行异常',
          durationMs: 0,
        }));

        if (!kt.ok) {
          try {
            child.kill('SIGKILL');
          } catch {
            // process already exited
          }
          await waitForClose(1000);
          const aliveAfterFallback = await procOps.isAlive({ pid, timeoutMs: 1500 }).catch(() => null);
          if (closed && aliveAfterFallback?.ok && aliveAfterFallback.data && !aliveAfterFallback.data.alive) {
            return { exited: true };
          }
          const detail = kt.message || '进程树终止失败';
          return {
            exited: false,
            reason: `${detail}（PID ${String(pid)}）`,
          };
        }

        await waitForClose(2000);
        const aliveRes = await procOps.isAlive({ pid, timeoutMs: 1500 }).catch(() => null);
        if (aliveRes?.ok && aliveRes.data?.alive) {
          return {
            exited: false,
            reason: `终止进程树后主进程仍存活（PID ${String(pid)}）`,
          };
        }
        if (!closed) {
          return {
            exited: false,
            reason:
              aliveRes && !aliveRes.ok
                ? `无法确认进程退出状态：${aliveRes.message ?? aliveRes.status}（PID ${String(pid)}）`
                : `进程树（PID ${String(pid)}）标准输出通道仍未关闭，可能仍有残留子进程`,
          };
        }
        return { exited: true };
      };

      const beginStop = (): boolean => {
        if (abortInFlight || settled) return false;
        abortInFlight = true;
        if (idleTimer) clearTimeout(idleTimer);
        if (hardTimer) clearTimeout(hardTimer);
        idleTimer = null;
        hardTimer = null;
        return true;
      };

      // Report the timeout only after the process is gone. A retry would otherwise edit the same
      // worktree at the same time as the old process.
      const onTimeout = (
        code: 'ENGINE_IDLE_TIMEOUT' | 'ENGINE_HARD_TIMEOUT',
        message: string,
        details: Readonly<Record<string, string | number | null>>,
      ) => {
        if (!beginStop()) return;
        void killChild().then((killRes) => {
          const parsed = parser.buildResult({ ignorePartialJsonTail: true });
          finish(
            {
              kind: 'failed',
              error: killRes.exited
                ? makeError(code, message, details)
                : makeError(code, `${message}，且进程未能停止：${killRes.reason ?? '未确认退出'}`, {
                    ...details,
                    ...(pid !== undefined ? { pid } : {}),
                  }),
              usage: parsed.usage,
              transcript: parsed.transcript,
            },
            !killRes.exited,
          );
        });
      };

      const resetIdle = () => {
        if (abortInFlight) return;
        if (idleTimer) clearTimeout(idleTimer);
        if (req.timeouts.idleMs > 0) {
          idleTimer = setTimeout(() => {
            const activeTool = parser.getActiveTool();
            onTimeout(
              'ENGINE_IDLE_TIMEOUT',
              `${this.adapter.label} 长时间无输出超时（${Math.round(req.timeouts.idleMs / 1000)}秒）`,
              {
                idleMs: req.timeouts.idleMs,
                ...(activeTool
                  ? { activeTool: activeTool.name, elapsedMs: Date.now() - activeTool.startedAtMs }
                  : {}),
              },
            );
          }, req.timeouts.idleMs);
        }
      };

      resetIdle();
      if (req.timeouts.hardMs !== null && req.timeouts.hardMs > 0) {
        hardTimer = setTimeout(() => {
          onTimeout('ENGINE_HARD_TIMEOUT', `${this.adapter.label} 执行总时长超时`, {
            hardMs: req.timeouts.hardMs,
          });
        }, req.timeouts.hardMs);
      }

      const onAbort = () => {
        if (!beginStop()) return;
        void killChild().then((killRes) => {
          const parsed = parser.buildResult({ ignorePartialJsonTail: true });
          if (!killRes.exited) {
            finish(
              {
                kind: 'failed',
                error: makeError(
                  'RUNNER_CRASHED',
                  `停止 ${this.adapter.label} 失败：${killRes.reason ?? '进程树未能确认退出'}`,
                  {
                    stage: 'abort_kill_tree',
                    ...(pid !== undefined ? { pid } : {}),
                  },
                ),
                ...(parsed.sessionId !== undefined ? { sessionId: parsed.sessionId } : {}),
                usage: parsed.usage,
                transcript: parsed.transcript,
                preserveFailureDuringStop: true,
              },
              true,
            );
            return;
          }
          finish({
            kind: 'aborted',
            ...(parsed.sessionId !== undefined ? { sessionId: parsed.sessionId } : {}),
            transcript: parsed.transcript,
            ...(parsed.usage.source === 'reported' ? { usage: parsed.usage } : {}),
          });
        });
      };
      signal.addEventListener('abort', onAbort, { once: true });
      if (signal.aborted) {
        onAbort();
      }

      child.stdout?.on('data', (chunk: Buffer) => {
        if (!signal.aborted) resetIdle();
        parser.feedChunk(chunk.toString('utf8'));
      });

      child.stderr?.on('data', (chunk: Buffer) => {
        if (!signal.aborted) resetIdle();
        const text = chunk.toString('utf8');
        stderrTail = (stderrTail + text).slice(-MAX_STDERR_TAIL);
        for (const line of text.split(/\r?\n/)) {
          if (line.length > 0) parser.recordLog(line);
        }
      });

      child.on('error', (cause) => {
        closed = true;
        closeResolve?.();
        const parsed = parser.buildResult();
        finish({
          kind: 'failed',
          error: makeError('ENGINE_SPAWN_FAILED', `启动 ${this.adapter.label} 失败：${cause.message}`),
          usage: parsed.usage,
          transcript: parsed.transcript,
        });
      });

      child.on('close', (code) => {
        closed = true;
        closeResolve?.();
        if (settled) return;
        if (abortInFlight) return;
        if (signal.aborted) {
          onAbort();
          return;
        }
        parser.flush();
        const initialParsed = parser.buildResult();
        const toolErrorText = initialParsed.transcript.parts
          .filter((p): p is Extract<Part, { kind: 'tool' }> => p.kind === 'tool' && p.status === 'error')
          .map((p) => p.output ?? '')
          .filter(Boolean)
          .join('\n');
        const combinedDiag = [initialParsed.errorText, stderrTail, toolErrorText].filter(Boolean).join('\n');
        const hasAuthFailure =
          isAuthErrorText(initialParsed.errorText ?? '') ||
          isAuthErrorText(stderrTail) ||
          (code !== 0 && isAuthErrorText(initialParsed.finalText));
        const hasHeadlessDenied = !hasAuthFailure && isHeadlessPermissionDeniedText(combinedDiag);
        if (hasHeadlessDenied && req.permission.mode === 'read_only') {
          parser.recordLog(formatReadOnlyHeadlessDeniedLog(this.adapter.label));
        }
        const parsed =
          hasHeadlessDenied && req.permission.mode === 'read_only' ? parser.buildResult() : initialParsed;
        const emptyText = !parsed.finalText.trim();
        if (parsed.isError || code !== 0 || (hasAuthFailure && emptyText)) {
          finish({
            kind: 'failed',
            error: classifyExternalCliError(
              this.adapter,
              code,
              parsed.errorText,
              stderrTail,
              parsed.finalText,
              req.permission.mode,
              toolErrorText,
            ),
            usage: parsed.usage,
            transcript: parsed.transcript,
          });
          return;
        }
        const hasToolErrorWithEmptyText =
          emptyText && parsed.transcript.parts.some((p) => p.kind === 'tool' && p.status === 'error');
        if ((emptyText && hasHeadlessDenied) || hasToolErrorWithEmptyText) {
          const detailLine = lastDiagnosticLine(stderrTail || toolErrorText);
          const message = hasHeadlessDenied
            ? formatHeadlessPermissionDeniedMessage({
                adapterLabel: this.adapter.label,
                permissionMode: req.permission.mode,
                detailLine,
                emptyOutput: true,
              })
            : `${this.adapter.label} 在工具调用失败后提前退出且未返回文本回复，请展开工具详情查看或重试`;
          finish({
            kind: 'failed',
            error: makeError('ENGINE_EXIT_NONZERO', message, {
              exitCode: code,
              stderrTail,
              emptyOutput: true,
              permissionMode: req.permission.mode,
              ...(hasHeadlessDenied ? { headlessPermissionDenied: true } : {}),
              ...(hasHeadlessDenied && req.permission.mode === 'read_only'
                ? { reasonHint: READ_ONLY_HEADLESS_COMMAND_DISABLED_HINT }
                : {}),
            }),
            usage: parsed.usage,
            transcript: parsed.transcript,
          });
          return;
        }
        finish({
          kind: 'completed',
          finalText: parsed.finalText,
          ...(parsed.sessionId !== undefined ? { sessionId: parsed.sessionId } : {}),
          ...(parsed.usage !== undefined ? { usage: parsed.usage } : {}),
          transcript: parsed.transcript,
        });
      });

      if (child.stdin) {
        child.stdin.on('error', () => {
          // Child close/error owns settlement
        });
        if (inv.stdin !== undefined) {
          child.stdin.write(inv.stdin, 'utf8');
        }
        child.stdin.end();
      }
    });
  }
}
