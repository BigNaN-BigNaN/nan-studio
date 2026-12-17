import type {
  NativeAttachment,
  NativeErrorCode,
  NativeJsonObject,
  NativeJsonValue,
  NativeProviderConfig,
  NativeToolCategory,
  NativeToolSurface,
  NativeTurnSession,
} from './types.js';

export interface ProviderToolCall {
  readonly id: string;
  readonly name: string;
  readonly input: string;
  readonly category?: NativeToolCategory;
}

export interface ProviderMessage {
  readonly role: 'system' | 'user' | 'assistant' | 'tool';
  readonly content: string;
  readonly toolCallId?: string;
  readonly toolName?: string;
  readonly toolCalls?: readonly ProviderToolCall[];
}

export interface ProviderToolDefinition {
  readonly name: string;
  readonly description: string;
  readonly category: NativeToolCategory;
  readonly inputSchema: NativeJsonObject;
}

export interface ProviderTurnRequest {
  readonly runId: string;
  readonly turnId: string;
  readonly model: string;
  readonly systemPrompt?: string;
  readonly messages: readonly ProviderMessage[];
  readonly tools: readonly ProviderToolDefinition[];
  readonly toolSurface?: NativeToolSurface;
  readonly images?: readonly NativeAttachment[];
  readonly session?: NativeTurnSession;
  readonly provider?: NativeProviderConfig;
}

export type ProviderStreamEvent =
  | { readonly kind: 'text'; readonly text: string }
  | { readonly kind: 'reasoning'; readonly text: string }
  | {
      readonly kind: 'tool_call';
      readonly id: string;
      readonly name: string;
      readonly input: string;
      readonly category?: NativeToolCategory;
    }
  | {
      readonly kind: 'usage';
      readonly inputTokens?: number;
      readonly outputTokens?: number;
      readonly totalTokens?: number;
    }
  | {
      readonly kind: 'done';
      readonly stopReason?: string;
      readonly sessionId?: string;
    };

export interface ProviderClient {
  streamTurn(req: ProviderTurnRequest, signal: AbortSignal): AsyncIterable<ProviderStreamEvent>;
}

export class ProviderError extends Error {
  readonly code: NativeErrorCode;
  readonly status?: number;

  constructor(message: string, code: NativeErrorCode = 'NODE_EXECUTION_FAILED', status?: number) {
    super(message);
    this.name = 'ProviderError';
    this.code = code;
    if (status !== undefined) {
      this.status = status;
    }
  }
}

export type FetchLike = typeof fetch;

interface SseEvent {
  readonly event?: string;
  readonly data: string;
}

type JsonRecord = Record<string, unknown>;

function asRecord(value: unknown): JsonRecord | undefined {
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    return value as JsonRecord;
  }
  return undefined;
}

function asArray(value: unknown): readonly unknown[] | undefined {
  return Array.isArray(value) ? value : undefined;
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function asNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function createAbortError(signal: AbortSignal): Error {
  if (signal.reason instanceof Error) {
    return signal.reason;
  }
  const err = new Error(typeof signal.reason === 'string' ? signal.reason : 'Aborted');
  err.name = 'AbortError';
  return err;
}

function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) {
    throw createAbortError(signal);
  }
}

function delayWithSignal(ms: number, signal: AbortSignal): Promise<void> {
  if (ms <= 0) {
    throwIfAborted(signal);
    return Promise.resolve();
  }
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(createAbortError(signal));
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(createAbortError(signal));
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

async function* parseSseStream(
  body: ReadableStream<Uint8Array>,
  signal: AbortSignal,
): AsyncGenerator<SseEvent> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let eventName: string | undefined;
  let dataLines: string[] = [];

  const flushEvent = (): SseEvent | undefined => {
    if (dataLines.length === 0) {
      eventName = undefined;
      return undefined;
    }
    const event: SseEvent = {
      ...(eventName !== undefined ? { event: eventName } : {}),
      data: dataLines.join('\n'),
    };
    eventName = undefined;
    dataLines = [];
    return event;
  };

  const processLine = (rawLine: string): SseEvent | undefined => {
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
    if (line === '') {
      return flushEvent();
    }
    if (line.startsWith(':')) {
      return undefined;
    }
    const colonIdx = line.indexOf(':');
    const field = colonIdx === -1 ? line : line.slice(0, colonIdx);
    let value = colonIdx === -1 ? '' : line.slice(colonIdx + 1);
    if (value.startsWith(' ')) {
      value = value.slice(1);
    }
    if (field === 'event') {
      eventName = value;
    } else if (field === 'data') {
      dataLines.push(value);
    }
    return undefined;
  };

  try {
    while (true) {
      throwIfAborted(signal);
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      buffer += decoder.decode(value, { stream: true });
      let newlineIdx = buffer.indexOf('\n');
      while (newlineIdx !== -1) {
        const line = buffer.slice(0, newlineIdx);
        buffer = buffer.slice(newlineIdx + 1);
        const evt = processLine(line);
        if (evt !== undefined) {
          yield evt;
        }
        newlineIdx = buffer.indexOf('\n');
      }
    }

    buffer += decoder.decode();
    if (buffer.length > 0) {
      for (const line of buffer.split('\n')) {
        const evt = processLine(line);
        if (evt !== undefined) {
          yield evt;
        }
      }
    }
    const tail = flushEvent();
    if (tail !== undefined) {
      yield tail;
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}

async function openSseResponse(
  fetchImpl: FetchLike,
  url: string,
  headers: Record<string, string>,
  body: unknown,
  signal: AbortSignal,
): Promise<ReadableStream<Uint8Array>> {
  throwIfAborted(signal);
  const response = await fetchImpl(url, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    signal,
  });

  if (!response.ok) {
    const errText = await response.text().catch(() => '');
    const detail = errText.trim().slice(0, 1000);
    throw new ProviderError(
      `Provider HTTP ${response.status}${detail ? `: ${detail}` : ''}`,
      'NODE_EXECUTION_FAILED',
      response.status,
    );
  }

  if (response.body === null) {
    throw new ProviderError('Provider returned an empty response body', 'NODE_EXECUTION_FAILED');
  }
  return response.body;
}

export interface OpenAICompatibleProviderOptions {
  readonly baseUrl: string;
  readonly apiKey?: string;
  readonly fetchImpl?: FetchLike;
  readonly includeUsage?: boolean;
}

function buildOpenAIEndpoint(baseUrl: string): string {
  const trimmed = baseUrl.replace(/\/+$/, '');
  if (trimmed.endsWith('/chat/completions')) {
    return trimmed;
  }
  return `${trimmed}/chat/completions`;
}

function buildOpenAIMessages(req: ProviderTurnRequest): readonly Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  if (req.systemPrompt !== undefined && req.systemPrompt.length > 0) {
    out.push({ role: 'system', content: req.systemPrompt });
  }

  const lastUserIndex = req.messages.reduce((acc, msg, idx) => (msg.role === 'user' ? idx : acc), -1);

  for (let i = 0; i < req.messages.length; i++) {
    const msg = req.messages[i]!;
    if (msg.role === 'tool') {
      out.push({
        role: 'tool',
        tool_call_id: msg.toolCallId ?? '',
        content: msg.content,
      });
      continue;
    }

    if (msg.role === 'assistant') {
      const entry: Record<string, unknown> = {
        role: 'assistant',
        content: msg.content.length > 0 ? msg.content : null,
      };
      if (msg.toolCalls !== undefined && msg.toolCalls.length > 0) {
        entry['tool_calls'] = msg.toolCalls.map((tc) => ({
          id: tc.id,
          type: 'function',
          function: {
            name: tc.name,
            arguments: tc.input,
          },
        }));
      }
      out.push(entry);
      continue;
    }

    if (msg.role === 'user' && i === lastUserIndex && req.images !== undefined && req.images.length > 0) {
      const imageParts = req.images
        .filter((img) => img.dataBase64 !== undefined)
        .map((img) => ({
          type: 'image_url',
          image_url: {
            url: `data:${img.blob.mime};base64,${img.dataBase64}`,
          },
        }));
      if (imageParts.length > 0) {
        out.push({
          role: 'user',
          content: [{ type: 'text', text: msg.content }, ...imageParts],
        });
        continue;
      }
    }

    out.push({ role: msg.role, content: msg.content });
  }

  return out;
}

export class OpenAICompatibleProvider implements ProviderClient {
  private readonly baseUrl: string;
  private readonly apiKey: string | undefined;
  private readonly fetchImpl: FetchLike;
  private readonly includeUsage: boolean;

  constructor(options: OpenAICompatibleProviderOptions) {
    this.baseUrl = options.baseUrl;
    this.apiKey = options.apiKey;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.includeUsage = options.includeUsage ?? true;
  }

  async *streamTurn(req: ProviderTurnRequest, signal: AbortSignal): AsyncIterable<ProviderStreamEvent> {
    const baseUrl = req.provider?.baseUrl ?? this.baseUrl;
    const apiKey = req.provider?.apiKey ?? this.apiKey;
    const model = req.provider?.model ?? req.model;
    const url = buildOpenAIEndpoint(baseUrl);

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
    };
    if (apiKey !== undefined && apiKey.length > 0) {
      headers['Authorization'] = `Bearer ${apiKey}`;
    }

    const body: Record<string, unknown> = {
      model,
      messages: buildOpenAIMessages(req),
      stream: true,
    };
    if (this.includeUsage) {
      body['stream_options'] = { include_usage: true };
    }
    if (req.tools.length > 0) {
      body['tools'] = req.tools.map((tool) => ({
        type: 'function',
        function: {
          name: tool.name,
          description: tool.description,
          parameters: tool.inputSchema,
        },
      }));
    }

    const stream = await openSseResponse(this.fetchImpl, url, headers, body, signal);
    const pendingToolCalls = new Map<number, { id: string; name: string; input: string }>();
    let stopReason: string | undefined;

    for await (const evt of parseSseStream(stream, signal)) {
      const payload = evt.data.trim();
      if (payload.length === 0) {
        continue;
      }
      if (payload === '[DONE]') {
        break;
      }

      let parsed: unknown;
      try {
        parsed = JSON.parse(payload);
      } catch (err) {
        throw new ProviderError(
          `Failed to parse OpenAI SSE chunk: ${err instanceof Error ? err.message : String(err)}`,
        );
      }

      const root = asRecord(parsed);
      if (root === undefined) {
        continue;
      }

      const errObj = asRecord(root['error']);
      if (errObj !== undefined) {
        const errMsg = asString(errObj['message']) ?? 'Provider stream error';
        throw new ProviderError(errMsg);
      }

      const choices = asArray(root['choices']);
      const firstChoice = choices !== undefined ? asRecord(choices[0]) : undefined;
      if (firstChoice !== undefined) {
        const finishReason = asString(firstChoice['finish_reason']);
        if (finishReason !== undefined) {
          stopReason = finishReason;
        }

        const delta = asRecord(firstChoice['delta']);
        if (delta !== undefined) {
          const reasoning = asString(delta['reasoning_content']) ?? asString(delta['reasoning']);
          if (reasoning !== undefined && reasoning.length > 0) {
            yield { kind: 'reasoning', text: reasoning };
          }

          const content = asString(delta['content']);
          if (content !== undefined && content.length > 0) {
            yield { kind: 'text', text: content };
          }

          const toolCalls = asArray(delta['tool_calls']);
          if (toolCalls !== undefined) {
            for (const rawTc of toolCalls) {
              const tc = asRecord(rawTc);
              if (tc === undefined) continue;
              const index = asNumber(tc['index']) ?? 0;
              const existing = pendingToolCalls.get(index) ?? {
                id: `call_${index}`,
                name: '',
                input: '',
              };
              const tcId = asString(tc['id']);
              if (tcId !== undefined && tcId.length > 0) {
                existing.id = tcId;
              }
              const fn = asRecord(tc['function']);
              if (fn !== undefined) {
                const fnName = asString(fn['name']);
                if (fnName !== undefined && fnName.length > 0) {
                  existing.name += fnName;
                }
                const fnArgs = asString(fn['arguments']);
                if (fnArgs !== undefined && fnArgs.length > 0) {
                  existing.input += fnArgs;
                }
              }
              pendingToolCalls.set(index, existing);
            }
          }
        }
      }

      const usage = asRecord(root['usage']);
      if (usage !== undefined) {
        const inputTokens = asNumber(usage['prompt_tokens']);
        const outputTokens = asNumber(usage['completion_tokens']);
        const totalTokens = asNumber(usage['total_tokens']);
        yield {
          kind: 'usage',
          ...(inputTokens !== undefined ? { inputTokens } : {}),
          ...(outputTokens !== undefined ? { outputTokens } : {}),
          ...(totalTokens !== undefined ? { totalTokens } : {}),
        };
      }
    }

    const sortedToolIndices = [...pendingToolCalls.keys()].sort((a, b) => a - b);
    for (const idx of sortedToolIndices) {
      const tc = pendingToolCalls.get(idx);
      if (tc !== undefined && tc.name.length > 0) {
        yield {
          kind: 'tool_call',
          id: tc.id,
          name: tc.name,
          input: tc.input.length > 0 ? tc.input : '{}',
        };
      }
    }

    yield {
      kind: 'done',
      ...(stopReason !== undefined ? { stopReason } : {}),
    };
  }
}

export interface AnthropicCompatibleProviderOptions {
  readonly baseUrl: string;
  readonly apiKey?: string;
  readonly anthropicVersion?: string;
  readonly maxTokens?: number;
  readonly fetchImpl?: FetchLike;
}

function buildAnthropicEndpoint(baseUrl: string): string {
  const trimmed = baseUrl.replace(/\/+$/, '');
  if (trimmed.endsWith('/v1/messages')) {
    return trimmed;
  }
  if (trimmed.endsWith('/v1')) {
    return `${trimmed}/messages`;
  }
  return `${trimmed}/v1/messages`;
}

function parseJsonObjectOrEmpty(raw: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(raw);
    const rec = asRecord(parsed);
    return rec ?? { raw };
  } catch {
    return { raw };
  }
}

function buildAnthropicPayload(
  req: ProviderTurnRequest,
  model: string,
  maxTokens: number,
): Record<string, unknown> {
  const systemParts: string[] = [];
  if (req.systemPrompt !== undefined && req.systemPrompt.length > 0) {
    systemParts.push(req.systemPrompt);
  }

  const messages: Record<string, unknown>[] = [];
  const lastUserIndex = req.messages.reduce((acc, msg, idx) => (msg.role === 'user' ? idx : acc), -1);

  let pendingToolResults: Record<string, unknown>[] = [];
  const flushToolResults = () => {
    if (pendingToolResults.length > 0) {
      messages.push({ role: 'user', content: pendingToolResults });
      pendingToolResults = [];
    }
  };

  for (let i = 0; i < req.messages.length; i++) {
    const msg = req.messages[i]!;
    if (msg.role === 'system') {
      if (msg.content.length > 0) {
        systemParts.push(msg.content);
      }
      continue;
    }

    if (msg.role === 'tool') {
      pendingToolResults.push({
        type: 'tool_result',
        tool_use_id: msg.toolCallId ?? '',
        content: msg.content,
      });
      continue;
    }

    flushToolResults();

    if (msg.role === 'assistant') {
      const blocks: Record<string, unknown>[] = [];
      if (msg.content.length > 0) {
        blocks.push({ type: 'text', text: msg.content });
      }
      if (msg.toolCalls !== undefined) {
        for (const tc of msg.toolCalls) {
          blocks.push({
            type: 'tool_use',
            id: tc.id,
            name: tc.name,
            input: parseJsonObjectOrEmpty(tc.input),
          });
        }
      }
      messages.push({
        role: 'assistant',
        content: blocks.length > 0 ? blocks : msg.content,
      });
      continue;
    }

    if (msg.role === 'user' && i === lastUserIndex && req.images !== undefined && req.images.length > 0) {
      const imageBlocks = req.images
        .filter((img) => img.dataBase64 !== undefined)
        .map((img) => ({
          type: 'image',
          source: {
            type: 'base64',
            media_type: img.blob.mime,
            data: img.dataBase64,
          },
        }));
      if (imageBlocks.length > 0) {
        messages.push({
          role: 'user',
          content: [...imageBlocks, { type: 'text', text: msg.content }],
        });
        continue;
      }
    }

    messages.push({ role: 'user', content: msg.content });
  }
  flushToolResults();

  const body: Record<string, unknown> = {
    model,
    max_tokens: maxTokens,
    stream: true,
    messages,
  };
  if (systemParts.length > 0) {
    body['system'] = systemParts.join('\n\n');
  }
  if (req.tools.length > 0) {
    body['tools'] = req.tools.map((tool) => ({
      name: tool.name,
      description: tool.description,
      input_schema: tool.inputSchema,
    }));
  }
  return body;
}

export class AnthropicCompatibleProvider implements ProviderClient {
  private readonly baseUrl: string;
  private readonly apiKey: string | undefined;
  private readonly anthropicVersion: string;
  private readonly maxTokens: number;
  private readonly fetchImpl: FetchLike;

  constructor(options: AnthropicCompatibleProviderOptions) {
    this.baseUrl = options.baseUrl;
    this.apiKey = options.apiKey;
    this.anthropicVersion = options.anthropicVersion ?? '2023-06-01';
    this.maxTokens = options.maxTokens ?? 4096;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  async *streamTurn(req: ProviderTurnRequest, signal: AbortSignal): AsyncIterable<ProviderStreamEvent> {
    const baseUrl = req.provider?.baseUrl ?? this.baseUrl;
    const apiKey = req.provider?.apiKey ?? this.apiKey;
    const model = req.provider?.model ?? req.model;
    const url = buildAnthropicEndpoint(baseUrl);

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
      'anthropic-version': this.anthropicVersion,
    };
    if (apiKey !== undefined && apiKey.length > 0) {
      headers['x-api-key'] = apiKey;
    }

    const body = buildAnthropicPayload(req, model, this.maxTokens);
    const stream = await openSseResponse(this.fetchImpl, url, headers, body, signal);

    const activeToolBlocks = new Map<number, { id: string; name: string; inputJson: string }>();
    let inputTokens: number | undefined;
    let outputTokens: number | undefined;
    let stopReason: string | undefined;

    for await (const evt of parseSseStream(stream, signal)) {
      const payload = evt.data.trim();
      if (payload.length === 0) {
        continue;
      }

      let parsed: unknown;
      try {
        parsed = JSON.parse(payload);
      } catch (err) {
        throw new ProviderError(
          `Failed to parse Anthropic SSE chunk: ${err instanceof Error ? err.message : String(err)}`,
        );
      }

      const root = asRecord(parsed);
      if (root === undefined) {
        continue;
      }

      const eventType = evt.event ?? asString(root['type']);
      if (eventType === 'error') {
        const errRec = asRecord(root['error']);
        const msg = asString(errRec?.['message']) ?? 'Anthropic provider stream error';
        throw new ProviderError(msg);
      }

      if (eventType === 'message_start') {
        const msg = asRecord(root['message']);
        const usage = asRecord(msg?.['usage']);
        const inTok = asNumber(usage?.['input_tokens']);
        if (inTok !== undefined) {
          inputTokens = inTok;
        }
        continue;
      }

      if (eventType === 'content_block_start') {
        const index = asNumber(root['index']) ?? 0;
        const block = asRecord(root['content_block']);
        const blockType = asString(block?.['type']);
        if (blockType === 'tool_use') {
          const id = asString(block?.['id']) ?? `tool_${index}`;
          const name = asString(block?.['name']) ?? '';
          const initialInput = asRecord(block?.['input']);
          const hasInitialKeys = initialInput !== undefined && Object.keys(initialInput).length > 0;
          activeToolBlocks.set(index, {
            id,
            name,
            inputJson: hasInitialKeys ? JSON.stringify(initialInput) : '',
          });
        }
        continue;
      }

      if (eventType === 'content_block_delta') {
        const index = asNumber(root['index']) ?? 0;
        const delta = asRecord(root['delta']);
        const deltaType = asString(delta?.['type']);
        if (deltaType === 'text_delta') {
          const text = asString(delta?.['text']);
          if (text !== undefined && text.length > 0) {
            yield { kind: 'text', text };
          }
        } else if (deltaType === 'thinking_delta') {
          const thinking = asString(delta?.['thinking']);
          if (thinking !== undefined && thinking.length > 0) {
            yield { kind: 'reasoning', text: thinking };
          }
        } else if (deltaType === 'input_json_delta') {
          const partialJson = asString(delta?.['partial_json']);
          const active = activeToolBlocks.get(index);
          if (active !== undefined && partialJson !== undefined) {
            active.inputJson += partialJson;
          }
        }
        continue;
      }

      if (eventType === 'content_block_stop') {
        const index = asNumber(root['index']) ?? 0;
        const active = activeToolBlocks.get(index);
        if (active !== undefined) {
          activeToolBlocks.delete(index);
          yield {
            kind: 'tool_call',
            id: active.id,
            name: active.name,
            input: active.inputJson.length > 0 ? active.inputJson : '{}',
          };
        }
        continue;
      }

      if (eventType === 'message_delta') {
        const delta = asRecord(root['delta']);
        const sr = asString(delta?.['stop_reason']);
        if (sr !== undefined) {
          stopReason = sr;
        }
        const usage = asRecord(root['usage']);
        const outTok = asNumber(usage?.['output_tokens']);
        if (outTok !== undefined) {
          outputTokens = outTok;
        }
        continue;
      }

      if (eventType === 'message_stop') {
        break;
      }
    }

    for (const active of activeToolBlocks.values()) {
      yield {
        kind: 'tool_call',
        id: active.id,
        name: active.name,
        input: active.inputJson.length > 0 ? active.inputJson : '{}',
      };
    }

    if (inputTokens !== undefined || outputTokens !== undefined) {
      const totalTokens =
        inputTokens !== undefined && outputTokens !== undefined ? inputTokens + outputTokens : undefined;
      yield {
        kind: 'usage',
        ...(inputTokens !== undefined ? { inputTokens } : {}),
        ...(outputTokens !== undefined ? { outputTokens } : {}),
        ...(totalTokens !== undefined ? { totalTokens } : {}),
      };
    }

    yield {
      kind: 'done',
      ...(stopReason !== undefined ? { stopReason } : {}),
    };
  }
}

export type FakeProviderAction =
  | { readonly kind: 'text'; readonly text: string; readonly delayMs?: number }
  | { readonly kind: 'reasoning'; readonly text: string; readonly delayMs?: number }
  | {
      readonly kind: 'tool_call';
      readonly id: string;
      readonly name: string;
      readonly input: string | NativeJsonValue;
      readonly category?: NativeToolCategory;
      readonly delayMs?: number;
    }
  | {
      readonly kind: 'usage';
      readonly inputTokens?: number;
      readonly outputTokens?: number;
      readonly totalTokens?: number;
    }
  | { readonly kind: 'delay'; readonly ms: number }
  | { readonly kind: 'error'; readonly message: string; readonly code?: NativeErrorCode }
  | { readonly kind: 'done'; readonly stopReason?: string; readonly sessionId?: string };

export type FakeProviderStep =
  readonly FakeProviderAction[] | { readonly actions: readonly FakeProviderAction[] };

export type FakeProviderScript =
  readonly FakeProviderStep[] | ((req: ProviderTurnRequest, stepIndex: number) => FakeProviderStep);

export class FakeProvider implements ProviderClient {
  private readonly script: FakeProviderScript;
  readonly calls: ProviderTurnRequest[] = [];
  private stepCursor = 0;

  constructor(script: FakeProviderScript) {
    this.script = script;
  }

  async *streamTurn(req: ProviderTurnRequest, signal: AbortSignal): AsyncIterable<ProviderStreamEvent> {
    throwIfAborted(signal);
    this.calls.push(req);

    const stepIndex = this.stepCursor++;
    const step = typeof this.script === 'function' ? this.script(req, stepIndex) : this.script[stepIndex];

    if (step === undefined) {
      yield { kind: 'done', stopReason: 'end_turn' };
      return;
    }

    const actions = Array.isArray(step)
      ? step
      : (step as { readonly actions: readonly FakeProviderAction[] }).actions;
    let emittedDone = false;

    for (const action of actions) {
      throwIfAborted(signal);

      if (action.kind === 'delay') {
        await delayWithSignal(action.ms, signal);
        continue;
      }

      if (
        (action.kind === 'text' || action.kind === 'reasoning' || action.kind === 'tool_call') &&
        action.delayMs !== undefined &&
        action.delayMs > 0
      ) {
        await delayWithSignal(action.delayMs, signal);
      }

      if (action.kind === 'error') {
        throw new ProviderError(action.message, action.code ?? 'NODE_EXECUTION_FAILED');
      }

      if (action.kind === 'text') {
        yield { kind: 'text', text: action.text };
      } else if (action.kind === 'reasoning') {
        yield { kind: 'reasoning', text: action.text };
      } else if (action.kind === 'tool_call') {
        const serializedInput =
          typeof action.input === 'string' ? action.input : JSON.stringify(action.input);
        yield {
          kind: 'tool_call',
          id: action.id,
          name: action.name,
          input: serializedInput,
          ...(action.category !== undefined ? { category: action.category } : {}),
        };
      } else if (action.kind === 'usage') {
        yield {
          kind: 'usage',
          ...(action.inputTokens !== undefined ? { inputTokens: action.inputTokens } : {}),
          ...(action.outputTokens !== undefined ? { outputTokens: action.outputTokens } : {}),
          ...(action.totalTokens !== undefined ? { totalTokens: action.totalTokens } : {}),
        };
      } else if (action.kind === 'done') {
        emittedDone = true;
        yield {
          kind: 'done',
          ...(action.stopReason !== undefined ? { stopReason: action.stopReason } : {}),
          ...(action.sessionId !== undefined ? { sessionId: action.sessionId } : {}),
        };
        break;
      }
    }

    if (!emittedDone) {
      yield { kind: 'done', stopReason: 'end_turn' };
    }
  }
}
