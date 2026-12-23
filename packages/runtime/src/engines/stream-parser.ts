import type { StreamSink } from '@nan-studio/engine';
import type { EngineId, Part, TokenUsage, ToolCategory, TurnId } from '@nan-studio/protocol';

export interface ParsedLineOutcome {
  readonly sessionId?: string;
  readonly finalText?: string;
  readonly usage?: TokenUsage;
}

function asObj(v: unknown): Record<string, unknown> | undefined {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
}

function stringifyVal(v: unknown): string {
  if (v === null || v === undefined) return '';
  if (typeof v === 'string') return v;
  if (Array.isArray(v)) {
    const texts = v
      .map((item) => {
        if (typeof item === 'string') return item;
        const o = asObj(item);
        return typeof o?.['text'] === 'string' ? o['text'] : '';
      })
      .filter(Boolean);
    if (texts.length > 0) return texts.join('\n');
  }
  try {
    return JSON.stringify(v);
  } catch {
    return String(v);
  }
}

function categorizeTool(name: string): ToolCategory {
  const n = name.toLowerCase();
  if (
    n.includes('read') ||
    n.includes('view') ||
    n.includes('search') ||
    n.includes('grep') ||
    n.includes('glob') ||
    n.includes('list') ||
    n.includes('find') ||
    n.includes('look')
  ) {
    return 'look';
  }
  if (
    n.includes('write') ||
    n.includes('edit') ||
    n.includes('patch') ||
    n.includes('replace') ||
    n.includes('create_file') ||
    n.includes('delete_file')
  ) {
    return 'edit';
  }
  if (
    n.includes('bash') ||
    n.includes('shell') ||
    n.includes('exec') ||
    n.includes('command') ||
    n.includes('terminal') ||
    n.includes('pwsh')
  ) {
    return 'shell';
  }
  if (n.includes('todo') || n.includes('task') || n.includes('subagent')) return 'todo';
  return 'other';
}

function pickFiniteNonNeg(obj: Record<string, unknown>, ...keys: readonly string[]): number | undefined {
  for (const k of keys) {
    const v = obj[k];
    if (typeof v === 'number' && Number.isFinite(v) && v >= 0) {
      return v;
    }
  }
  return undefined;
}

function extractUsageFromObject(raw: Record<string, unknown> | undefined): TokenUsage | undefined {
  if (!raw) return undefined;
  const inputTokens = pickFiniteNonNeg(raw, 'input_tokens', 'inputTokens', 'prompt_tokens', 'promptTokens');
  const outputTokens = pickFiniteNonNeg(
    raw,
    'output_tokens',
    'outputTokens',
    'completion_tokens',
    'completionTokens',
  );
  const explicitTotal = pickFiniteNonNeg(raw, 'total_tokens', 'totalTokens');
  const inputDetails = asObj(raw['input_tokens_details']) ?? asObj(raw['prompt_tokens_details']);
  const cacheReadTokens =
    pickFiniteNonNeg(
      raw,
      'cache_read_input_tokens',
      'cacheReadInputTokens',
      'cached_input_tokens',
      'cachedInputTokens',
      'cached_tokens',
      'cachedTokens',
    ) ?? (inputDetails ? pickFiniteNonNeg(inputDetails, 'cached_tokens', 'cachedTokens') : undefined);
  const cacheWriteTokens = pickFiniteNonNeg(raw, 'cache_creation_input_tokens', 'cacheCreationInputTokens');

  if (
    inputTokens === undefined &&
    outputTokens === undefined &&
    explicitTotal === undefined &&
    cacheReadTokens === undefined &&
    cacheWriteTokens === undefined
  ) {
    return undefined;
  }

  const totalTokens =
    explicitTotal ??
    (inputTokens !== undefined || outputTokens !== undefined
      ? (inputTokens ?? 0) + (outputTokens ?? 0)
      : undefined);

  return {
    ...(inputTokens !== undefined ? { inputTokens } : {}),
    ...(outputTokens !== undefined ? { outputTokens } : {}),
    ...(totalTokens !== undefined ? { totalTokens } : {}),
    ...(cacheReadTokens !== undefined ? { cacheReadTokens } : {}),
    ...(cacheWriteTokens !== undefined ? { cacheWriteTokens } : {}),
    source: 'reported',
  };
}

function extractModelUsageTotal(raw: Record<string, unknown> | undefined): TokenUsage | undefined {
  if (!raw) return undefined;
  let inputTokens = 0;
  let outputTokens = 0;
  let totalTokens = 0;
  let cacheReadTokens = 0;
  let cacheWriteTokens = 0;
  let hasInput = false;
  let hasOutput = false;
  let hasTotal = false;
  let hasCacheRead = false;
  let hasCacheWrite = false;

  for (const val of Object.values(raw)) {
    const entry = extractUsageFromObject(asObj(val));
    if (!entry) continue;
    if (entry.inputTokens !== undefined) {
      inputTokens += entry.inputTokens;
      hasInput = true;
    }
    if (entry.outputTokens !== undefined) {
      outputTokens += entry.outputTokens;
      hasOutput = true;
    }
    if (entry.totalTokens !== undefined) {
      totalTokens += entry.totalTokens;
      hasTotal = true;
    }
    if (entry.cacheReadTokens !== undefined) {
      cacheReadTokens += entry.cacheReadTokens;
      hasCacheRead = true;
    }
    if (entry.cacheWriteTokens !== undefined) {
      cacheWriteTokens += entry.cacheWriteTokens;
      hasCacheWrite = true;
    }
  }

  if (!hasInput && !hasOutput && !hasTotal && !hasCacheRead && !hasCacheWrite) {
    return undefined;
  }

  const resolvedTotal = hasTotal
    ? totalTokens
    : hasInput || hasOutput
      ? inputTokens + outputTokens
      : undefined;

  return {
    ...(hasInput ? { inputTokens } : {}),
    ...(hasOutput ? { outputTokens } : {}),
    ...(resolvedTotal !== undefined ? { totalTokens: resolvedTotal } : {}),
    ...(hasCacheRead ? { cacheReadTokens } : {}),
    ...(hasCacheWrite ? { cacheWriteTokens } : {}),
    source: 'reported',
  };
}

function mergeUsage(prev: TokenUsage | undefined, next: TokenUsage | undefined): TokenUsage | undefined {
  if (!next) return prev;
  if (!prev) return next;
  const inputTokens = next.inputTokens ?? prev.inputTokens;
  const outputTokens = next.outputTokens ?? prev.outputTokens;
  const cacheReadTokens = next.cacheReadTokens ?? prev.cacheReadTokens;
  const cacheWriteTokens = next.cacheWriteTokens ?? prev.cacheWriteTokens;
  const totalTokens =
    next.totalTokens ??
    (inputTokens !== undefined || outputTokens !== undefined
      ? (inputTokens ?? 0) + (outputTokens ?? 0)
      : prev.totalTokens);

  return {
    ...(inputTokens !== undefined ? { inputTokens } : {}),
    ...(outputTokens !== undefined ? { outputTokens } : {}),
    ...(totalTokens !== undefined ? { totalTokens } : {}),
    ...(cacheReadTokens !== undefined ? { cacheReadTokens } : {}),
    ...(cacheWriteTokens !== undefined ? { cacheWriteTokens } : {}),
    source: 'reported',
  };
}

function sumUsages(usages: readonly TokenUsage[]): TokenUsage | undefined {
  if (usages.length === 0) return undefined;
  let inputTokens = 0;
  let outputTokens = 0;
  let totalTokens = 0;
  let cacheReadTokens = 0;
  let cacheWriteTokens = 0;
  let hasInput = false;
  let hasOutput = false;
  let hasTotal = false;
  let hasCacheRead = false;
  let hasCacheWrite = false;

  for (const u of usages) {
    if (u.inputTokens !== undefined) {
      inputTokens += u.inputTokens;
      hasInput = true;
    }
    if (u.outputTokens !== undefined) {
      outputTokens += u.outputTokens;
      hasOutput = true;
    }
    if (u.totalTokens !== undefined) {
      totalTokens += u.totalTokens;
      hasTotal = true;
    }
    if (u.cacheReadTokens !== undefined) {
      cacheReadTokens += u.cacheReadTokens;
      hasCacheRead = true;
    }
    if (u.cacheWriteTokens !== undefined) {
      cacheWriteTokens += u.cacheWriteTokens;
      hasCacheWrite = true;
    }
  }

  if (!hasInput && !hasOutput && !hasTotal && !hasCacheRead && !hasCacheWrite) {
    return undefined;
  }

  return {
    ...(hasInput ? { inputTokens } : {}),
    ...(hasOutput ? { outputTokens } : {}),
    ...(hasTotal
      ? { totalTokens }
      : hasInput || hasOutput
        ? { totalTokens: inputTokens + outputTokens }
        : {}),
    ...(hasCacheRead ? { cacheReadTokens } : {}),
    ...(hasCacheWrite ? { cacheWriteTokens } : {}),
    source: 'reported',
  };
}

export class UnifiedStreamParser {
  private readonly parts: Part[] = [];
  private textChunks: string[] = [];
  private streamTextChunks: string[] = [];
  private lastSessionId: string | undefined;
  private lastResultText: string | undefined;
  private authoritativeUsage: TokenUsage | undefined;
  private stepUsage: TokenUsage | undefined;
  private readonly messageUsages = new Map<string, TokenUsage>();
  private currentStreamMessageId: string | undefined;
  private anonStreamUsage: TokenUsage | undefined;
  private activeTool: { readonly name: string; readonly startedAtMs: number } | null = null;
  private buffer = '';
  private errorFlag = false;
  private errorMessage: string | undefined;

  constructor(
    private readonly engine: EngineId,
    private readonly turnId: TurnId,
    private readonly sink: StreamSink,
    private readonly onSession?: (sessionId: string) => void,
  ) {}

  getActiveTool(): { readonly name: string; readonly startedAtMs: number } | null {
    return this.activeTool;
  }

  feedChunk(chunk: string): void {
    this.buffer += chunk;
    let nl = this.buffer.indexOf('\n');
    while (nl !== -1) {
      const line = this.buffer.slice(0, nl).trim();
      this.buffer = this.buffer.slice(nl + 1);
      if (line.length > 0) this.parseLine(line);
      nl = this.buffer.indexOf('\n');
    }
  }

  flush(ignorePartialJsonTail = false): void {
    const rest = this.buffer.trim();
    this.buffer = '';
    if (rest.length > 0) {
      if (ignorePartialJsonTail && rest.startsWith('{')) {
        try {
          JSON.parse(rest);
        } catch {
          return;
        }
      }
      this.parseLine(rest);
    }
  }

  private recordSession(candidate: unknown): void {
    if (typeof candidate === 'string' && candidate.length > 0 && candidate !== this.lastSessionId) {
      this.lastSessionId = candidate;
      this.onSession?.(candidate);
    }
  }

  parseLine(line: string): void {
    if (!line.startsWith('{')) {
      if (/^warning:/i.test(line)) return;
      this.emitText(line);
      return;
    }

    let obj: Record<string, unknown>;
    try {
      const parsed = JSON.parse(line);
      const asRecord = asObj(parsed);
      if (!asRecord) {
        this.emitText(line);
        return;
      }
      obj = asRecord;
    } catch {
      this.emitText(line);
      return;
    }

    // Session detection across dialects
    this.recordSession(obj['session_id'] ?? obj['thread_id'] ?? obj['sessionId'] ?? obj['conversation_id']);

    // ── AGY real CLI stream-json schema (`{ event: 'init' | 'step_update' | 'result', ... }`) ──
    const agyEvent = obj['event'];
    if (typeof agyEvent === 'string') {
      if (agyEvent === 'step_update') {
        const su = asObj(obj['step_update']);
        if (!su) return;
        this.recordSession(su['conversation_id']);
        const idx = typeof su['step_index'] === 'number' ? su['step_index'] : 0;
        const stepUsageExtracted = extractUsageFromObject(
          asObj(su['usage']) ?? asObj(su['token_usage']) ?? asObj(obj['usage']),
        );
        if (stepUsageExtracted) {
          this.stepUsage = mergeUsage(this.stepUsage, stepUsageExtracted);
        }

        if (su['step_type'] === 'agent_response') {
          const thinkingDelta = su['thinking_delta'];
          const thinking = su['thinking'];
          const textDelta = su['text_delta'];
          if (typeof thinkingDelta === 'string' && thinkingDelta.length > 0) {
            this.emitReasoning(thinkingDelta);
          } else if (typeof thinking === 'string' && thinking.length > 0) {
            this.emitReasoning(thinking);
          }
          if (typeof textDelta === 'string' && textDelta.length > 0) {
            this.emitText(textDelta, false);
          }
          return;
        }

        if (su['step_type'] === 'tool') {
          const toolId = `agy-step-${idx}`;
          const toolInfo = asObj(su['tool_info']);
          const name = String(su['tool_name'] ?? toolInfo?.['name'] ?? 'tool');
          const cat = categorizeTool(name);
          const existing = this.parts.find((p) => p.kind === 'tool' && p.id === toolId);
          if (!existing) {
            this.emitToolStart(toolId, name, cat, stringifyVal(toolInfo?.['parameters']));
          }
          const state = String(su['state'] ?? '').toUpperCase();
          if (state === 'DONE' || state === 'ERROR' || state === 'CANCELED' || state === 'CANCELLED') {
            const outVal = toolInfo?.['output'];
            const errObj = asObj(toolInfo?.['error']);
            const errVal = errObj?.['message'] ?? toolInfo?.['error'] ?? su['error'];
            const output =
              outVal !== undefined && outVal !== ''
                ? stringifyVal(outVal)
                : errVal !== undefined && errVal !== ''
                  ? stringifyVal(errVal)
                  : state === 'CANCELED' || state === 'CANCELLED'
                    ? '已取消（前序工具调用失败或被权限拦截）'
                    : '';
            this.emitToolEnd(toolId, name, cat, output, state === 'DONE' ? 'ok' : 'error');
          }
          return;
        }
        return;
      }

      if (agyEvent === 'result') {
        const res = asObj(obj['result']);
        if (!res) return;
        this.recordSession(res['conversation_id']);
        if (typeof res['response'] === 'string') {
          this.lastResultText = res['response'];
        }
        const resUsage =
          extractUsageFromObject(asObj(res['usage']) ?? asObj(res['token_usage']) ?? asObj(obj['usage'])) ??
          extractModelUsageTotal(asObj(res['modelUsage']) ?? asObj(obj['modelUsage']));
        if (resUsage) {
          this.authoritativeUsage = mergeUsage(this.authoritativeUsage, resUsage);
        }
        const status = res['status'];
        if (typeof status === 'string' && status !== 'SUCCESS') {
          this.errorFlag = true;
          this.errorMessage = String(res['error'] ?? res['message'] ?? `AGY status: ${status}`);
        }
        return;
      }
      return;
    }

    const type = obj['type'];

    if (type === 'error') {
      this.errorFlag = true;
      const errObj = asObj(obj['error']);
      this.errorMessage = String(errObj?.['message'] ?? obj['message'] ?? obj['error'] ?? 'CLI error');
      return;
    }

    // ── Codex dialect (`thread.started`, `item.*`, `turn.completed`, `turn.failed`, `response.completed`, `event_msg`) ──
    if (
      this.engine === 'codex' ||
      type === 'thread.started' ||
      type === 'item.started' ||
      type === 'item.updated' ||
      type === 'item.completed' ||
      type === 'turn.completed' ||
      type === 'turn.failed' ||
      type === 'response.completed' ||
      type === 'event_msg'
    ) {
      if (type === 'turn.failed') {
        this.errorFlag = true;
        const errObj = asObj(obj['error']);
        this.errorMessage = String(errObj?.['message'] ?? obj['error'] ?? 'Codex turn failed');
        const failUsage = extractUsageFromObject(asObj(obj['usage']));
        if (failUsage) this.authoritativeUsage = mergeUsage(this.authoritativeUsage, failUsage);
        return;
      }
      if (type === 'item.started') {
        const item = asObj(obj['item']);
        if (!item) return;
        const itemType = String(item['type'] ?? '');
        const id = String(item['id'] ?? `codex-${this.parts.length}`);
        if (itemType === 'command_execution') {
          const cmd = String(item['command'] ?? 'shell');
          this.emitToolStart(id, 'command_execution', 'shell', cmd);
        } else if (itemType === 'file_change' || itemType === 'mcp_tool_call' || itemType === 'web_search') {
          const name =
            itemType === 'file_change'
              ? 'apply_patch'
              : itemType === 'web_search'
                ? 'web_search'
                : `${String(item['server'] ?? 'mcp')}.${String(item['tool'] ?? 'call')}`;
          this.emitToolStart(id, name, categorizeTool(name), stringifyVal(item['arguments'] ?? item));
        }
        return;
      }
      if (type === 'item.completed') {
        const item = asObj(obj['item']);
        if (!item) return;
        const itemType = String(item['type'] ?? '');
        const id = String(item['id'] ?? `codex-${this.parts.length}`);
        if (itemType === 'command_execution') {
          const out = String(item['aggregated_output'] ?? '');
          const ok = Number(item['exit_code'] ?? 0) === 0 && item['status'] !== 'failed';
          this.emitToolEnd(id, 'command_execution', 'shell', out, ok ? 'ok' : 'error');
        } else if (itemType === 'file_change' || itemType === 'mcp_tool_call' || itemType === 'web_search') {
          const name =
            itemType === 'file_change'
              ? 'apply_patch'
              : itemType === 'web_search'
                ? 'web_search'
                : `${String(item['server'] ?? 'mcp')}.${String(item['tool'] ?? 'call')}`;
          const failed = item['status'] === 'failed' || Boolean(item['error']);
          const out = item['error']
            ? stringifyVal(item['error'])
            : stringifyVal(item['result'] ?? item['changes'] ?? 'ok');
          this.emitToolEnd(id, name, categorizeTool(name), out, failed ? 'error' : 'ok');
        } else if (itemType === 'reasoning' && typeof item['text'] === 'string') {
          this.emitReasoning(item['text']);
        } else if (itemType === 'agent_message' && typeof item['text'] === 'string') {
          this.emitText(item['text']);
        }
        return;
      }
      if (type === 'turn.completed') {
        const turnUsage = extractUsageFromObject(asObj(obj['usage']));
        if (turnUsage) this.authoritativeUsage = mergeUsage(this.authoritativeUsage, turnUsage);
        return;
      }
      if (type === 'response.completed') {
        const respUsage = extractUsageFromObject(
          asObj(asObj(obj['response'])?.['usage']) ?? asObj(obj['usage']),
        );
        if (respUsage) this.authoritativeUsage = mergeUsage(this.authoritativeUsage, respUsage);
        return;
      }
      if (type === 'event_msg') {
        const payload = asObj(obj['payload']);
        if (payload?.['type'] === 'token_count') {
          const info = asObj(payload['info']);
          const totalUsage = extractUsageFromObject(
            asObj(info?.['total_token_usage']) ?? asObj(info?.['last_token_usage']),
          );
          if (totalUsage) this.stepUsage = mergeUsage(this.stepUsage, totalUsage);
        }
        return;
      }
    }

    // ── Cursor dialect (`thinking`, `tool_call`) ──
    if (type === 'thinking') {
      if (obj['subtype'] === 'completed') return;
      const text =
        typeof obj['text'] === 'string'
          ? obj['text']
          : typeof obj['thinking'] === 'string'
            ? obj['thinking']
            : '';
      if (text) this.emitReasoning(text);
      return;
    }

    if (type === 'stream_event') {
      const ev = asObj(obj['event']);
      if (!ev) return;
      if (ev['type'] === 'message_start') {
        const msg = asObj(ev['message']);
        const msgId = typeof msg?.['id'] === 'string' && msg['id'] ? msg['id'] : undefined;
        if (msgId) this.currentStreamMessageId = msgId;
        const msgUsage = extractUsageFromObject(asObj(msg?.['usage']));
        if (msgUsage) this.recordMessageUsage(msgId, msgUsage);
      } else if (ev['type'] === 'message_delta') {
        const deltaUsage = extractUsageFromObject(
          asObj(ev['usage']) ?? asObj(asObj(ev['message'])?.['usage']),
        );
        if (deltaUsage) this.recordMessageUsage(this.currentStreamMessageId, deltaUsage);
      } else if (ev['type'] === 'message_stop') {
        this.currentStreamMessageId = undefined;
      } else if (ev['type'] === 'content_block_delta') {
        const delta = asObj(ev['delta']);
        if (!delta) return;
        if (delta['type'] === 'thinking_delta' && typeof delta['thinking'] === 'string') {
          this.emitReasoning(delta['thinking']);
        } else if (delta['type'] === 'text_delta' && typeof delta['text'] === 'string') {
          this.emitText(delta['text'], false);
        }
      }
      return;
    }

    if (type === 'tool_call') {
      const callId = String(obj['call_id'] ?? obj['id'] ?? 'c1');
      const subtype = obj['subtype'];
      const tc = asObj(obj['tool_call']);
      const toolKey = tc
        ? (Object.keys(tc).find((k) => asObj(tc[k])) ?? Object.keys(tc)[0] ?? 'tool')
        : 'tool';
      const body = tc ? asObj(tc[toolKey]) : undefined;
      const toolName = toolKey.replace(/ToolCall$/, '') || 'tool';
      const cat = categorizeTool(toolName);

      if (subtype === 'started') {
        this.emitToolStart(callId, toolName, cat, stringifyVal(body?.['args'] ?? tc ?? {}));
      } else {
        const resObj = asObj(body?.['result']) ?? body;
        const isErr = Boolean(resObj?.['error'] || resObj?.['isError'] || resObj?.['rejected']);
        const out =
          obj['result'] !== undefined
            ? stringifyVal(obj['result'])
            : stringifyVal(
                resObj?.['success'] ?? resObj?.['error'] ?? resObj?.['rejected'] ?? resObj ?? 'ok',
              );
        this.emitToolEnd(callId, toolName, cat, out, isErr ? 'error' : 'ok');
      }
      return;
    }

    // ── AGY / CodeBuddy / Cursor `assistant` & `user` dialect ──
    if (type === 'assistant') {
      const msg = asObj(obj['message']) ?? obj;
      const msgId = typeof msg['id'] === 'string' && msg['id'] ? msg['id'] : undefined;
      const msgUsage = extractUsageFromObject(asObj(msg['usage']) ?? asObj(obj['usage']));
      if (msgUsage) {
        this.recordMessageUsage(msgId, msgUsage);
      }
      const content = Array.isArray(msg['content']) ? msg['content'] : [];
      const isPartial = typeof obj['timestamp_ms'] === 'number';
      for (const block of content) {
        const b = asObj(block);
        if (!b) continue;
        if (b['type'] === 'thinking') {
          const t =
            typeof b['thinking'] === 'string'
              ? b['thinking']
              : typeof b['text'] === 'string'
                ? b['text']
                : '';
          if (t) this.emitReasoning(t);
        } else if (b['type'] === 'text' && typeof b['text'] === 'string') {
          if (isPartial) {
            this.emitText(b['text'], false);
          } else if (this.streamTextChunks.length === 0) {
            this.emitText(b['text']);
          } else {
            // Avoid duplicating text already streamed via partial deltas; keep as fallback summary
            this.lastResultText = this.lastResultText ?? b['text'];
          }
        } else if (b['type'] === 'tool_use') {
          const name = String(b['name'] ?? 'tool');
          const id = String(b['id'] ?? `t-${this.parts.length + 1}`);
          this.emitToolStart(id, name, categorizeTool(name), stringifyVal(b['input'] ?? {}));
        }
      }
      return;
    }

    if (type === 'user') {
      const msg = asObj(obj['message']) ?? obj;
      const content = Array.isArray(msg['content']) ? msg['content'] : [];
      for (const block of content) {
        const b = asObj(block);
        if (b?.['type'] !== 'tool_result') continue;
        const id = String(b['tool_use_id'] ?? b['id'] ?? '');
        if (!id) continue;
        const prev = this.parts.find(
          (p): p is Extract<Part, { kind: 'tool' }> => p.kind === 'tool' && p.id === id,
        );
        const name = prev?.name ?? 'tool';
        const cat = prev?.category ?? 'other';
        this.emitToolEnd(id, name, cat, stringifyVal(b['content']), b['is_error'] ? 'error' : 'ok');
      }
      return;
    }

    if (type === 'tool_use') {
      const name = String(obj['name'] ?? 'tool');
      const id = String(obj['id'] ?? 't1');
      this.emitToolStart(id, name, categorizeTool(name), stringifyVal(obj['input'] ?? {}));
      return;
    }
    if (type === 'tool_result') {
      const id = String(obj['id'] ?? 't1');
      const prev = this.parts.find(
        (p): p is Extract<Part, { kind: 'tool' }> => p.kind === 'tool' && p.id === id,
      );
      const isErr = Boolean(obj['is_error']);
      this.emitToolEnd(
        id,
        prev?.name ?? 'tool',
        prev?.category ?? 'other',
        stringifyVal(obj['output'] ?? ''),
        isErr ? 'error' : 'ok',
      );
      return;
    }

    if (type === 'usage' || type === 'token_usage') {
      const standaloneUsage = extractUsageFromObject(asObj(obj['usage']) ?? obj);
      if (standaloneUsage) {
        this.stepUsage = mergeUsage(this.stepUsage, standaloneUsage);
      }
      return;
    }

    if (type === 'result') {
      if (typeof obj['result'] === 'string') {
        this.lastResultText = obj['result'];
      }
      const statsObj = asObj(obj['stats']);
      const resultUsage =
        extractUsageFromObject(
          asObj(obj['usage']) ?? asObj(obj['token_usage']) ?? asObj(statsObj?.['usage']),
        ) ?? extractModelUsageTotal(asObj(obj['modelUsage']));
      if (resultUsage) {
        this.authoritativeUsage = mergeUsage(this.authoritativeUsage, resultUsage);
      }
      if (obj['is_error']) {
        this.errorFlag = true;
        const errs = Array.isArray(obj['errors']) ? obj['errors'].map(String).filter(Boolean) : [];
        this.errorMessage =
          errs.length > 0
            ? errs.join('; ')
            : typeof obj['result'] === 'string' && obj['result'].trim()
              ? obj['result']
              : 'CLI returned error result';
      }
    }
  }

  recordLog(line: string): void {
    if (line.length === 0) return;
    this.parts.push({ kind: 'log', stream: 'stderr', text: line });
    this.sink.write('log', line);
  }

  private emitText(text: string, lineSeparated = true): void {
    if (lineSeparated) {
      this.textChunks.push(text);
    } else {
      this.streamTextChunks.push(text);
    }
    this.parts.push({ kind: 'text', text });
    this.sink.write('text', text);
  }

  private emitReasoning(text: string): void {
    this.parts.push({ kind: 'reasoning', text });
    this.sink.write('reasoning', text);
  }

  private emitToolStart(id: string, name: string, category: ToolCategory, input?: string): void {
    this.activeTool = { name, startedAtMs: Date.now() };
    this.sink.write('tool', JSON.stringify({ phase: 'start', id, name, category, input }));
    this.parts.push({
      kind: 'tool',
      id,
      name,
      category,
      ...(input !== undefined ? { input } : {}),
      status: 'unknown',
    });
  }

  private emitToolEnd(
    id: string,
    name: string,
    category: ToolCategory,
    output: string,
    status: 'ok' | 'error',
  ): void {
    this.activeTool = null;
    const idx = this.parts.findIndex((p) => p.kind === 'tool' && p.id === id);
    let resolvedName = name;
    let resolvedCat = category;
    if (idx >= 0) {
      const prev = this.parts[idx] as Extract<Part, { kind: 'tool' }>;
      resolvedName = prev.name || name;
      resolvedCat = prev.category || category;
      this.parts[idx] = { ...prev, output, status };
    } else {
      this.parts.push({ kind: 'tool', id, name: resolvedName, category: resolvedCat, output, status });
    }
    this.sink.write(
      'tool',
      JSON.stringify({ phase: 'end', id, name: resolvedName, category: resolvedCat, output, status }),
    );
  }

  private recordMessageUsage(messageId: string | undefined, usage: TokenUsage): void {
    if (messageId) {
      this.messageUsages.set(messageId, mergeUsage(this.messageUsages.get(messageId), usage) ?? usage);
      return;
    }
    this.anonStreamUsage = mergeUsage(this.anonStreamUsage, usage);
  }

  private resolveFinalUsage(): TokenUsage {
    if (this.authoritativeUsage) {
      return this.authoritativeUsage;
    }
    const streamedList: TokenUsage[] = [...this.messageUsages.values()];
    if (this.anonStreamUsage) {
      streamedList.push(this.anonStreamUsage);
    }
    const summedStreamed = sumUsages(streamedList);
    if (summedStreamed) {
      return summedStreamed;
    }
    if (this.stepUsage) {
      return this.stepUsage;
    }
    return { source: 'unreported' };
  }

  buildResult(opts?: { readonly ignorePartialJsonTail?: boolean }) {
    this.flush(opts?.ignorePartialJsonTail ?? false);
    const joinedText =
      this.streamTextChunks.length > 0
        ? this.streamTextChunks.join('') +
          (this.textChunks.length > 0 ? `\n${this.textChunks.join('\n')}` : '')
        : this.textChunks.join('\n');
    const finalText = this.lastResultText ?? joinedText;
    const parts = [...this.parts];
    if (finalText.trim().length > 0 && !parts.some((p) => p.kind === 'text' && p.text.trim().length > 0)) {
      parts.push({ kind: 'text', text: finalText });
    }
    const usage = this.resolveFinalUsage();
    return {
      finalText,
      isError: this.errorFlag,
      ...(this.errorMessage !== undefined ? { errorText: this.errorMessage } : {}),
      ...(this.lastSessionId !== undefined ? { sessionId: this.lastSessionId } : {}),
      usage,
      transcript: {
        ...(this.streamTextChunks.length && finalText ? { finalText } : {}),
        turnId: this.turnId,
        parts,
      },
    };
  }
}
