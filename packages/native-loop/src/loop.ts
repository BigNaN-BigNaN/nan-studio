import { randomUUID } from 'node:crypto';
import {
  AnthropicCompatibleProvider,
  OpenAICompatibleProvider,
  type ProviderClient,
  ProviderError,
  type ProviderMessage,
  type ProviderToolCall,
  type ProviderToolDefinition,
  type ProviderTurnRequest,
} from './provider.js';
import {
  composeSystemPromptWithToolSurface,
  createBuiltinTools,
  evaluatePermissionPolicy,
  inferToolCategory,
  type NativeToolContext,
  type NativeToolExecutionResult,
  type NativeToolExecutor,
  type NativeToolHandler,
} from './tools.js';
import {
  NATIVE_ENGINE_CAPABILITIES,
  type NativeError,
  type NativeJsonValue,
  type NativeLoopDriver,
  type NativePart,
  type NativeProviderConfig,
  type NativeStreamSink,
  type NativeTokenUsage,
  type NativeToolCategory,
  type NativeTranscript,
  type NativeTurnHooks,
  type NativeTurnOutcome,
  type NativeTurnRequest,
} from './types.js';

export interface CreateNativeLoopDriverOptions {
  readonly provider?: ProviderClient;
  readonly providerFactory?: (config: NativeProviderConfig) => ProviderClient;
  readonly tools?: readonly NativeToolHandler[];
  readonly toolExecutor?: NativeToolExecutor;
  readonly includeBuiltinTools?: boolean;
  readonly maxSteps?: number;
  readonly now?: () => number;
}

const DEFAULT_MAX_STEPS = 32;

function createDefaultProvider(config: NativeProviderConfig): ProviderClient {
  if (config.protocol === 'anthropic_compatible') {
    return new AnthropicCompatibleProvider({
      baseUrl: config.baseUrl,
      ...(config.apiKey !== undefined ? { apiKey: config.apiKey } : {}),
    });
  }
  return new OpenAICompatibleProvider({
    baseUrl: config.baseUrl,
    ...(config.apiKey !== undefined ? { apiKey: config.apiKey } : {}),
  });
}

function parseJsonOrString(raw: string): NativeJsonValue {
  try {
    return JSON.parse(raw) as NativeJsonValue;
  } catch {
    return raw;
  }
}

function summarizeToolCall(name: string, input: string): string {
  const compact = input.replace(/\s+/g, ' ').trim();
  const clipped = compact.length > 160 ? `${compact.slice(0, 157)}...` : compact;
  return clipped.length > 0 ? `${name}: ${clipped}` : name;
}

function raceWithAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    return Promise.reject(new Error('Aborted'));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      reject(new Error('Aborted'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (err: unknown) => {
        signal.removeEventListener('abort', onAbort);
        reject(err);
      },
    );
  });
}

class TranscriptAccumulator {
  private readonly parts: NativePart[] = [];

  appendText(text: string): void {
    if (text.length === 0) return;
    const last = this.parts[this.parts.length - 1];
    if (last !== undefined && last.kind === 'text') {
      this.parts[this.parts.length - 1] = { kind: 'text', text: last.text + text };
      return;
    }
    this.parts.push({ kind: 'text', text });
  }

  appendReasoning(text: string): void {
    if (text.length === 0) return;
    const last = this.parts[this.parts.length - 1];
    if (last !== undefined && last.kind === 'reasoning') {
      this.parts[this.parts.length - 1] = { kind: 'reasoning', text: last.text + text };
      return;
    }
    this.parts.push({ kind: 'reasoning', text });
  }

  appendTool(part: Extract<NativePart, { readonly kind: 'tool' }>): void {
    this.parts.push(part);
  }

  build(turnId: string): NativeTranscript {
    return {
      turnId,
      parts: [...this.parts],
    };
  }
}

function emitToolFrame(sink: NativeStreamSink, payload: Record<string, unknown>): void {
  sink.write('tool', JSON.stringify(payload));
}

export function createNativeLoopDriver(options: CreateNativeLoopDriverOptions = {}): NativeLoopDriver {
  const maxSteps = options.maxSteps ?? DEFAULT_MAX_STEPS;
  const now = options.now ?? (() => Date.now());
  const includeBuiltinTools = options.includeBuiltinTools ?? true;

  const toolMap = new Map<string, NativeToolHandler>();
  if (includeBuiltinTools) {
    for (const handler of createBuiltinTools()) {
      toolMap.set(handler.definition.name, handler);
    }
  }
  if (options.tools !== undefined) {
    for (const handler of options.tools) {
      toolMap.set(handler.definition.name, handler);
    }
  }
  const toolDefinitions: readonly ProviderToolDefinition[] = [...toolMap.values()].map((h) => h.definition);
  const sessionMessages = new Map<string, ProviderMessage[]>();

  function resolveProvider(req: NativeTurnRequest): ProviderClient | undefined {
    if (req.provider !== undefined && options.providerFactory !== undefined) {
      return options.providerFactory(req.provider);
    }
    if (options.provider !== undefined) {
      return options.provider;
    }
    if (req.provider !== undefined) {
      return createDefaultProvider(req.provider);
    }
    return undefined;
  }

  async function executeAllowedTool(
    call: ProviderToolCall,
    category: NativeToolCategory,
    ctx: NativeToolContext,
  ): Promise<NativeToolExecutionResult> {
    const registered = toolMap.get(call.name);
    if (registered !== undefined) {
      return registered.execute(parseJsonOrString(call.input), ctx);
    }
    if (options.toolExecutor !== undefined) {
      return options.toolExecutor(
        {
          id: call.id,
          name: call.name,
          category,
          input: call.input,
        },
        ctx,
      );
    }
    return {
      output: `Unknown tool: ${call.name}`,
      status: 'error',
    };
  }

  return {
    id: 'native',
    capabilities: NATIVE_ENGINE_CAPABILITIES,

    async runTurn(
      req: NativeTurnRequest,
      signal: AbortSignal,
      sink: NativeStreamSink,
      hooks: NativeTurnHooks,
    ): Promise<NativeTurnOutcome> {
      if (signal.aborted) {
        return { kind: 'aborted' };
      }

      const provider = resolveProvider(req);
      if (provider === undefined) {
        return {
          kind: 'failed',
          error: {
            code: 'ENGINE_NOT_FOUND',
            message: 'No provider configured for native loop turn',
          },
        };
      }

      const turnController = new AbortController();
      let abortCause: 'external' | 'idle_timeout' | 'hard_timeout' | null = null;
      let activeTool: { readonly name: string; readonly startedAtMs: number } | null = null;
      let idleTimer: ReturnType<typeof setTimeout> | undefined;
      let hardTimer: ReturnType<typeof setTimeout> | undefined;

      const triggerAbort = (cause: 'external' | 'idle_timeout' | 'hard_timeout') => {
        if (abortCause === null) {
          abortCause = cause;
        }
        if (!turnController.signal.aborted) {
          turnController.abort(cause);
        }
      };

      const onExternalAbort = () => {
        triggerAbort('external');
      };
      signal.addEventListener('abort', onExternalAbort, { once: true });

      const pauseIdleTimer = () => {
        if (idleTimer !== undefined) {
          clearTimeout(idleTimer);
          idleTimer = undefined;
        }
      };

      const resetIdleTimer = () => {
        pauseIdleTimer();
        if (req.timeouts.idleMs > 0 && !turnController.signal.aborted) {
          idleTimer = setTimeout(() => {
            triggerAbort('idle_timeout');
          }, req.timeouts.idleMs);
        }
      };

      if (req.timeouts.hardMs !== null && req.timeouts.hardMs > 0) {
        hardTimer = setTimeout(() => {
          triggerAbort('hard_timeout');
        }, req.timeouts.hardMs);
      }
      resetIdleTimer();

      const buildAbortOrTimeoutOutcome = (): NativeTurnOutcome | undefined => {
        if (abortCause === 'external' || signal.aborted) {
          return { kind: 'aborted' };
        }
        if (abortCause === 'idle_timeout') {
          const details: Record<string, NativeJsonValue> = {
            idleMs: req.timeouts.idleMs,
            ...(activeTool !== null
              ? {
                  tool: activeTool.name,
                  toolElapsedMs: Math.max(0, now() - activeTool.startedAtMs),
                }
              : {}),
          };
          return {
            kind: 'failed',
            error: {
              code: 'ENGINE_IDLE_TIMEOUT',
              message: `Native loop idle timeout after ${req.timeouts.idleMs}ms`,
              details,
            },
            transcript: transcriptAcc.build(req.turnId),
          };
        }
        if (abortCause === 'hard_timeout') {
          return {
            kind: 'failed',
            error: {
              code: 'ENGINE_HARD_TIMEOUT',
              message: `Native loop hard timeout after ${req.timeouts.hardMs}ms`,
              details: { hardMs: req.timeouts.hardMs },
            },
            transcript: transcriptAcc.build(req.turnId),
          };
        }
        return undefined;
      };

      const transcriptAcc = new TranscriptAccumulator();
      const priorMessages =
        req.session.mode === 'resume' ? (sessionMessages.get(req.session.sessionId) ?? []) : [];
      const messages: ProviderMessage[] = [...priorMessages, { role: 'user', content: req.input }];
      const composedSystemPrompt = composeSystemPromptWithToolSurface(req.systemPrompt, req.toolSurface);

      let sessionId: string | undefined = req.session.mode === 'resume' ? req.session.sessionId : undefined;
      let lastNonEmptyText = '';
      let totalInputTokens = 0;
      let totalOutputTokens = 0;
      let totalTokens = 0;
      let hasInputTokens = false;
      let hasOutputTokens = false;
      let hasTotalTokens = false;

      try {
        for (let step = 0; step < maxSteps; step++) {
          if (turnController.signal.aborted) {
            break;
          }

          const providerReq: ProviderTurnRequest = {
            runId: req.runId,
            turnId: req.turnId,
            model: req.model,
            messages: [...messages],
            tools: toolDefinitions,
            session: req.session,
            ...(composedSystemPrompt !== undefined ? { systemPrompt: composedSystemPrompt } : {}),
            ...(req.toolSurface !== undefined ? { toolSurface: req.toolSurface } : {}),
            ...(req.images !== undefined ? { images: req.images } : {}),
            ...(req.provider !== undefined ? { provider: req.provider } : {}),
          };

          let stepText = '';
          const stepToolCalls: ProviderToolCall[] = [];

          for await (const event of provider.streamTurn(providerReq, turnController.signal)) {
            resetIdleTimer();
            if (event.kind === 'text') {
              stepText += event.text;
              sink.write('text', event.text);
              transcriptAcc.appendText(event.text);
            } else if (event.kind === 'reasoning') {
              sink.write('reasoning', event.text);
              transcriptAcc.appendReasoning(event.text);
            } else if (event.kind === 'tool_call') {
              stepToolCalls.push({
                id: event.id,
                name: event.name,
                input: event.input,
                ...(event.category !== undefined ? { category: event.category } : {}),
              });
            } else if (event.kind === 'usage') {
              if (event.inputTokens !== undefined) {
                totalInputTokens += event.inputTokens;
                hasInputTokens = true;
              }
              if (event.outputTokens !== undefined) {
                totalOutputTokens += event.outputTokens;
                hasOutputTokens = true;
              }
              if (event.totalTokens !== undefined) {
                totalTokens += event.totalTokens;
                hasTotalTokens = true;
              }
            } else if (event.kind === 'done') {
              if (event.sessionId !== undefined && event.sessionId !== sessionId) {
                sessionId = event.sessionId;
                hooks.onSession?.(sessionId);
              }
            }
          }

          const postStreamInterrupted = buildAbortOrTimeoutOutcome();
          if (postStreamInterrupted !== undefined) {
            return postStreamInterrupted;
          }

          if (stepText.length > 0) {
            lastNonEmptyText = stepText;
          }

          if (stepToolCalls.length === 0) {
            if (req.session.mode === 'new' && sessionId === undefined) {
              sessionId = randomUUID();
              hooks.onSession?.(sessionId);
            }
            if (sessionId !== undefined) {
              const historyToSave: ProviderMessage[] = [
                ...messages,
                ...(lastNonEmptyText ? [{ role: 'assistant' as const, content: lastNonEmptyText }] : []),
              ].slice(-40);
              sessionMessages.set(sessionId, historyToSave);
            }

            const usage: NativeTokenUsage | undefined =
              hasInputTokens || hasOutputTokens || hasTotalTokens
                ? {
                    ...(hasInputTokens ? { inputTokens: totalInputTokens } : {}),
                    ...(hasOutputTokens ? { outputTokens: totalOutputTokens } : {}),
                    ...(hasTotalTokens
                      ? { totalTokens }
                      : hasInputTokens && hasOutputTokens
                        ? { totalTokens: totalInputTokens + totalOutputTokens }
                        : {}),
                  }
                : undefined;

            return {
              kind: 'completed',
              finalText: lastNonEmptyText,
              ...(sessionId !== undefined ? { sessionId } : {}),
              ...(usage !== undefined ? { usage } : {}),
              transcript: transcriptAcc.build(req.turnId),
            };
          }

          messages.push({
            role: 'assistant',
            content: stepText,
            toolCalls: stepToolCalls,
          });

          for (const call of stepToolCalls) {
            if (turnController.signal.aborted) {
              break;
            }

            const category = inferToolCategory(call.name, call.category, toolMap);
            emitToolFrame(sink, {
              phase: 'start',
              id: call.id,
              name: call.name,
              category,
              input: call.input,
            });

            const action = evaluatePermissionPolicy(req.permission, call.name, category);
            let allowed = action === 'allow';
            let denialMessage: string | undefined;

            if (action === 'deny') {
              denialMessage =
                req.permission.mode === 'read_only' && (category === 'edit' || category === 'shell')
                  ? `Permission denied: read_only mode blocks ${category} tool "${call.name}"`
                  : `Permission denied by policy for tool "${call.name}"`;
            } else if (action === 'ask') {
              if (hooks.requestPermission === undefined) {
                allowed = false;
                denialMessage = `Permission denied: requestPermission hook is unavailable for "${call.name}"`;
              } else {
                pauseIdleTimer();
                const decision = await raceWithAbort(
                  hooks.requestPermission({
                    requestId: randomUUID(),
                    tool: call.name,
                    category,
                    summary: summarizeToolCall(call.name, call.input),
                  }),
                  turnController.signal,
                );
                resetIdleTimer();
                if (decision === 'allow') {
                  allowed = true;
                } else {
                  allowed = false;
                  denialMessage = `Permission denied by user for tool "${call.name}"`;
                }
              }
            }

            let output: string;
            let status: 'ok' | 'error';

            if (!allowed) {
              output = denialMessage ?? `Permission denied for tool "${call.name}"`;
              status = 'error';
            } else {
              activeTool = { name: call.name, startedAtMs: now() };
              try {
                const toolCtx: NativeToolContext = {
                  cwd: req.cwd,
                  runId: req.runId,
                  turnId: req.turnId,
                  signal: turnController.signal,
                  ...(req.injectedEnv !== undefined ? { injectedEnv: req.injectedEnv } : {}),
                };
                const result = await executeAllowedTool(call, category, toolCtx);
                output = result.output;
                status = result.status ?? 'ok';
              } catch (toolErr) {
                if (turnController.signal.aborted) {
                  throw toolErr;
                }
                output = toolErr instanceof Error ? toolErr.message : String(toolErr);
                status = 'error';
              } finally {
                activeTool = null;
                resetIdleTimer();
              }
            }

            if (output.length > 0) {
              emitToolFrame(sink, {
                phase: 'output',
                id: call.id,
                name: call.name,
                category,
                output,
              });
            }
            emitToolFrame(sink, {
              phase: 'end',
              id: call.id,
              name: call.name,
              category,
              status,
              ...(output.length > 0 ? { output } : {}),
            });

            transcriptAcc.appendTool({
              kind: 'tool',
              id: call.id,
              name: call.name,
              category,
              input: call.input,
              output,
              status,
            });

            messages.push({
              role: 'tool',
              toolCallId: call.id,
              toolName: call.name,
              content: output,
            });
          }
        }

        const interrupted = buildAbortOrTimeoutOutcome();
        if (interrupted !== undefined) {
          return interrupted;
        }

        return {
          kind: 'failed',
          error: {
            code: 'NODE_EXECUTION_FAILED',
            message: `Native loop exceeded maximum step limit (${maxSteps})`,
            details: { maxSteps },
          },
          transcript: transcriptAcc.build(req.turnId),
        };
      } catch (err) {
        const interrupted = buildAbortOrTimeoutOutcome();
        if (interrupted !== undefined) {
          return interrupted;
        }
        const transcript = transcriptAcc.build(req.turnId);

        const error: NativeError =
          err instanceof ProviderError
            ? {
                code: err.code,
                message: err.message,
                ...(err.status !== undefined ? { details: { status: err.status } } : {}),
              }
            : {
                code: 'RUNNER_CRASHED',
                message: err instanceof Error ? err.message : String(err),
              };

        return {
          kind: 'failed',
          error,
          transcript,
        };
      } finally {
        pauseIdleTimer();
        if (hardTimer !== undefined) {
          clearTimeout(hardTimer);
        }
        signal.removeEventListener('abort', onExternalAbort);
      }
    },
  };
}
