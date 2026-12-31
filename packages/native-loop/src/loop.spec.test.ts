import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  AnthropicCompatibleProvider,
  createNativeLoopDriver,
  FakeProvider,
  NATIVE_ENGINE_CAPABILITIES,
  type NativeStreamKind,
  type NativeTurnRequest,
  OpenAICompatibleProvider,
} from './index.js';
import { createBuiltinTools } from './tools.js';

function makeBaseRequest(overrides: Partial<NativeTurnRequest> = {}): NativeTurnRequest {
  return {
    runId: 'run_1',
    turnId: 'turn_1',
    cwd: process.cwd(),
    model: 'test-model',
    input: 'Hello agent',
    session: { mode: 'new' },
    permission: { mode: 'auto' },
    timeouts: { idleMs: 5000, hardMs: 15000 },
    ...overrides,
  };
}

function createRecordingSink() {
  const frames: { readonly kind: NativeStreamKind; readonly data: string }[] = [];
  return {
    frames,
    sink: {
      write(kind: NativeStreamKind, data: string) {
        frames.push({ kind, data });
      },
    },
  };
}

function sseResponseFromChunks(chunks: readonly string[], status = 200): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    },
  });
  return new Response(stream, {
    status,
    headers: { 'Content-Type': 'text/event-stream' },
  });
}

describe('native-loop', () => {
  const tempDirs: string[] = [];

  afterEach(async () => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir !== undefined) {
        await rm(dir, { recursive: true, force: true });
      }
    }
  });

  it('exposes standalone native capabilities', () => {
    const driver = createNativeLoopDriver();
    expect(driver.id).toBe('native');
    expect(driver.capabilities).toEqual(NATIVE_ENGINE_CAPABILITIES);
    expect(driver.capabilities).toEqual({
      resume: true,
      permissionModes: ['read_only', 'auto', 'ask'],
      toolFilter: 'fine',
      systemPrompt: 'native',
      images: 'native',
      mcp: 'native',
    });
  });

  it('streams text, reasoning, and multi-step tool calls into transcript', async () => {
    const executedCalls: { name: string; input: string }[] = [];
    const observedSessions: string[] = [];

    const provider = new FakeProvider([
      [
        { kind: 'reasoning', text: 'Let me ' },
        { kind: 'reasoning', text: 'check the file.' },
        { kind: 'text', text: 'Inspecting ' },
        { kind: 'text', text: 'README...' },
        {
          kind: 'tool_call',
          id: 'tc_1',
          name: 'read_file',
          category: 'look',
          input: { path: 'README.md' },
        },
        { kind: 'usage', inputTokens: 10, outputTokens: 5, totalTokens: 15 },
      ],
      [
        { kind: 'text', text: 'Done: found docs.' },
        { kind: 'usage', inputTokens: 20, outputTokens: 4, totalTokens: 24 },
        { kind: 'done', stopReason: 'end_turn', sessionId: 'sess_native_1' },
      ],
    ]);

    const driver = createNativeLoopDriver({
      provider,
      includeBuiltinTools: false,
      toolExecutor: async (call) => {
        executedCalls.push({ name: call.name, input: call.input });
        return { output: 'file-contents', status: 'ok' };
      },
    });

    const { frames, sink } = createRecordingSink();
    const outcome = await driver.runTurn(makeBaseRequest(), new AbortController().signal, sink, {
      onSession(sid) {
        observedSessions.push(sid);
      },
    });

    expect(executedCalls).toEqual([{ name: 'read_file', input: '{"path":"README.md"}' }]);
    expect(observedSessions).toEqual(['sess_native_1']);
    expect(outcome.kind).toBe('completed');
    if (outcome.kind !== 'completed') return;

    expect(outcome.finalText).toBe('Done: found docs.');
    expect(outcome.sessionId).toBe('sess_native_1');
    expect(outcome.usage).toEqual({
      inputTokens: 30,
      outputTokens: 9,
      totalTokens: 39,
    });
    expect(outcome.transcript).toEqual({
      turnId: 'turn_1',
      parts: [
        { kind: 'reasoning', text: 'Let me check the file.' },
        { kind: 'text', text: 'Inspecting README...' },
        {
          kind: 'tool',
          id: 'tc_1',
          name: 'read_file',
          category: 'look',
          input: '{"path":"README.md"}',
          output: 'file-contents',
          status: 'ok',
        },
        { kind: 'text', text: 'Done: found docs.' },
      ],
    });

    const toolFrames = frames
      .filter((f) => f.kind === 'tool')
      .map((f) => JSON.parse(f.data) as Record<string, unknown>);
    expect(toolFrames).toEqual([
      {
        phase: 'start',
        id: 'tc_1',
        name: 'read_file',
        category: 'look',
        input: '{"path":"README.md"}',
      },
      {
        phase: 'output',
        id: 'tc_1',
        name: 'read_file',
        category: 'look',
        output: 'file-contents',
      },
      {
        phase: 'end',
        id: 'tc_1',
        name: 'read_file',
        category: 'look',
        status: 'ok',
        output: 'file-contents',
      },
    ]);

    expect(provider.calls).toHaveLength(2);
    expect(provider.calls[1]?.messages).toEqual([
      { role: 'user', content: 'Hello agent' },
      {
        role: 'assistant',
        content: 'Inspecting README...',
        toolCalls: [
          {
            id: 'tc_1',
            name: 'read_file',
            input: '{"path":"README.md"}',
            category: 'look',
          },
        ],
      },
      {
        role: 'tool',
        toolCallId: 'tc_1',
        toolName: 'read_file',
        content: 'file-contents',
      },
    ]);
  });

  it('pauses on ask permission and resumes when allowed or denied (AC-A4)', async () => {
    let executed = false;
    const providerAllow = new FakeProvider([
      [{ kind: 'tool_call', id: 'tc_edit', name: 'write_file', category: 'edit', input: { path: 'a.txt' } }],
      [{ kind: 'text', text: 'Edited after approval.' }],
    ]);

    const driverAllow = createNativeLoopDriver({
      provider: providerAllow,
      includeBuiltinTools: false,
      toolExecutor: async () => {
        executed = true;
        return { output: 'wrote a.txt', status: 'ok' };
      },
    });

    let resolvePermission!: (decision: 'allow' | 'deny') => void;
    const permissionSeen: { tool: string; category: string; requestId: string }[] = [];

    const turnPromise = driverAllow.runTurn(
      makeBaseRequest({
        permission: { mode: 'ask' },
        timeouts: { idleMs: 40, hardMs: 2000 },
      }),
      new AbortController().signal,
      createRecordingSink().sink,
      {
        requestPermission(req) {
          permissionSeen.push({ tool: req.tool, category: req.category, requestId: req.requestId });
          return new Promise((resolve) => {
            resolvePermission = resolve;
          });
        },
      },
    );

    // Wait longer than idleMs (40ms) to verify idle timer is paused during ask
    await new Promise((r) => setTimeout(r, 80));
    expect(executed).toBe(false);
    expect(permissionSeen).toHaveLength(1);
    expect(permissionSeen[0]?.tool).toBe('write_file');
    expect(permissionSeen[0]?.category).toBe('edit');

    resolvePermission('allow');
    const allowOutcome = await turnPromise;
    expect(executed).toBe(true);
    expect(allowOutcome.kind).toBe('completed');
    if (allowOutcome.kind === 'completed') {
      expect(allowOutcome.finalText).toBe('Edited after approval.');
    }

    // Now test denial path
    let deniedToolRan = false;
    const providerDeny = new FakeProvider([
      [
        {
          kind: 'tool_call',
          id: 'tc_sh',
          name: 'run_shell',
          category: 'shell',
          input: { command: 'rm -rf' },
        },
      ],
      [{ kind: 'text', text: 'Skipped shell command.' }],
    ]);
    const driverDeny = createNativeLoopDriver({
      provider: providerDeny,
      includeBuiltinTools: false,
      toolExecutor: async () => {
        deniedToolRan = true;
        return { output: 'should not run', status: 'ok' };
      },
    });

    const { frames: denyFrames, sink: denySink } = createRecordingSink();
    const denyOutcome = await driverDeny.runTurn(
      makeBaseRequest({ permission: { mode: 'ask' } }),
      new AbortController().signal,
      denySink,
      {
        async requestPermission() {
          return 'deny';
        },
      },
    );

    expect(deniedToolRan).toBe(false);
    expect(denyOutcome.kind).toBe('completed');
    if (denyOutcome.kind === 'completed') {
      expect(denyOutcome.finalText).toBe('Skipped shell command.');
      const toolPart = denyOutcome.transcript.parts.find((p) => p.kind === 'tool');
      expect(toolPart?.kind === 'tool' && toolPart.status).toBe('error');
      expect(toolPart?.kind === 'tool' && toolPart.output).toContain('Permission denied by user');
    }
    const endFrame = denyFrames
      .filter((f) => f.kind === 'tool')
      .map((f) => JSON.parse(f.data) as Record<string, unknown>)
      .find((f) => f['phase'] === 'end');
    expect(endFrame?.['status']).toBe('error');
  });

  it('blocks edit and shell tools in read_only mode while allowing look tools', async () => {
    const ranTools: string[] = [];
    const provider = new FakeProvider([
      [
        { kind: 'tool_call', id: 't1', name: 'read_file', category: 'look', input: { path: 'a.txt' } },
        { kind: 'tool_call', id: 't2', name: 'write_file', category: 'edit', input: { path: 'a.txt' } },
        { kind: 'tool_call', id: 't3', name: 'run_shell', category: 'shell', input: { command: 'ls' } },
      ],
      [{ kind: 'text', text: 'Read-only report.' }],
    ]);

    const driver = createNativeLoopDriver({
      provider,
      includeBuiltinTools: false,
      toolExecutor: async (call) => {
        ranTools.push(call.name);
        return { output: `ran ${call.name}`, status: 'ok' };
      },
    });

    const outcome = await driver.runTurn(
      makeBaseRequest({
        permission: {
          mode: 'read_only',
          // Even if an allow rule exists, read_only must still block edit/shell
          rules: [{ match: { category: 'edit' }, action: 'allow' }],
        },
      }),
      new AbortController().signal,
      createRecordingSink().sink,
      {},
    );

    expect(ranTools).toEqual(['read_file']);
    expect(outcome.kind).toBe('completed');
    if (outcome.kind !== 'completed') return;

    const toolParts = outcome.transcript.parts.filter((p) => p.kind === 'tool');
    expect(toolParts).toHaveLength(3);
    expect(toolParts[0]?.status).toBe('ok');
    expect(toolParts[1]?.status).toBe('error');
    expect(toolParts[1]?.output).toContain('read_only mode blocks edit');
    expect(toolParts[2]?.status).toBe('error');
    expect(toolParts[2]?.output).toContain('read_only mode blocks shell');
  });

  it('cancels cleanly on AbortSignal mid-stream and during permission wait', async () => {
    const provider = new FakeProvider([
      [
        { kind: 'text', text: 'partial' },
        { kind: 'delay', ms: 500 },
        { kind: 'text', text: 'never' },
      ],
    ]);

    const driver = createNativeLoopDriver({ provider, includeBuiltinTools: false });
    const ac = new AbortController();
    const { frames, sink } = createRecordingSink();

    setTimeout(() => ac.abort(), 20);
    const outcome = await driver.runTurn(makeBaseRequest(), ac.signal, sink, {});
    expect(outcome).toEqual({ kind: 'aborted' });
    expect(frames).toEqual([{ kind: 'text', data: 'partial' }]);

    // Abort while awaiting permission hook
    const providerAsk = new FakeProvider([
      [{ kind: 'tool_call', id: 't1', name: 'write_file', category: 'edit', input: '{}' }],
    ]);
    const driverAsk = createNativeLoopDriver({ provider: providerAsk, includeBuiltinTools: false });
    const acAsk = new AbortController();
    setTimeout(() => acAsk.abort(), 20);
    const outcomeAsk = await driverAsk.runTurn(
      makeBaseRequest({ permission: { mode: 'ask' } }),
      acAsk.signal,
      createRecordingSink().sink,
      {
        requestPermission() {
          return new Promise(() => {
            // intentionally never resolves
          });
        },
      },
    );
    expect(outcomeAsk).toEqual({ kind: 'aborted' });
  });

  it('forwards toolSurface declarations and systemPrompt to ProviderClient', async () => {
    const provider = new FakeProvider([[{ kind: 'text', text: 'ok' }]]);
    const driver = createNativeLoopDriver({ provider, includeBuiltinTools: false });

    const toolSurface = {
      skills: [{ id: 'patch-and-test', description: 'Apply patch and run tests' }],
      mcp: [
        {
          id: 'filesystem',
          transport: { command: 'npx', args: ['-y', '@modelcontextprotocol/server-filesystem'] },
        },
      ],
    };

    const outcome = await driver.runTurn(
      makeBaseRequest({
        systemPrompt: 'You are a careful engineer.',
        toolSurface,
      }),
      new AbortController().signal,
      createRecordingSink().sink,
      {},
    );

    expect(outcome.kind).toBe('completed');
    expect(provider.calls).toHaveLength(1);
    const sent = provider.calls[0]!;
    expect(sent.toolSurface).toEqual(toolSurface);
    expect(sent.systemPrompt).toContain('You are a careful engineer.');
    expect(sent.systemPrompt).toContain('patch-and-test: Apply patch and run tests');
    expect(sent.systemPrompt).toContain('- filesystem');
    // Launch details can carry credentials and are of no use to the model.
    expect(sent.systemPrompt).not.toContain('server-filesystem');
  });

  it('enforces idle and hard timeouts with structured error codes', async () => {
    const slowProvider = new FakeProvider([[{ kind: 'delay', ms: 500 }]]);
    const driver = createNativeLoopDriver({ provider: slowProvider, includeBuiltinTools: false });

    const idleOutcome = await driver.runTurn(
      makeBaseRequest({ timeouts: { idleMs: 25, hardMs: 5000 } }),
      new AbortController().signal,
      createRecordingSink().sink,
      {},
    );
    expect(idleOutcome.kind).toBe('failed');
    if (idleOutcome.kind === 'failed') {
      expect(idleOutcome.error.code).toBe('ENGINE_IDLE_TIMEOUT');
    }

    const activeButSlowProvider = new FakeProvider([
      [
        { kind: 'text', text: 'a', delayMs: 15 },
        { kind: 'text', text: 'b', delayMs: 15 },
        { kind: 'text', text: 'c', delayMs: 15 },
        { kind: 'text', text: 'd', delayMs: 15 },
        { kind: 'text', text: 'e', delayMs: 15 },
      ],
    ]);
    const driverHard = createNativeLoopDriver({
      provider: activeButSlowProvider,
      includeBuiltinTools: false,
    });
    const hardOutcome = await driverHard.runTurn(
      makeBaseRequest({ timeouts: { idleMs: 1000, hardMs: 35 } }),
      new AbortController().signal,
      createRecordingSink().sink,
      {},
    );
    expect(hardOutcome.kind).toBe('failed');
    if (hardOutcome.kind === 'failed') {
      expect(hardOutcome.error.code).toBe('ENGINE_HARD_TIMEOUT');
    }
  });

  it('executes built-in workspace tools safely within cwd', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nan-native-loop-'));
    tempDirs.push(dir);
    await writeFile(join(dir, 'hello.txt'), 'world', 'utf8');

    const provider = new FakeProvider([
      [{ kind: 'tool_call', id: 'c1', name: 'read_file', input: { path: 'hello.txt' } }],
      [{ kind: 'tool_call', id: 'c2', name: 'write_file', input: { path: 'sub/out.txt', content: 'saved' } }],
      [{ kind: 'tool_call', id: 'c3', name: 'read_file', input: { path: '../escape.txt' } }],
      [{ kind: 'text', text: 'Finished workspace tools.' }],
    ]);

    const driver = createNativeLoopDriver({ provider });
    const outcome = await driver.runTurn(
      makeBaseRequest({ cwd: dir, permission: { mode: 'auto' } }),
      new AbortController().signal,
      createRecordingSink().sink,
      {},
    );

    expect(outcome.kind).toBe('completed');
    if (outcome.kind !== 'completed') return;
    const toolParts = outcome.transcript.parts.filter((p) => p.kind === 'tool');
    expect(toolParts[0]?.output).toBe('world');
    expect(toolParts[0]?.status).toBe('ok');
    expect(toolParts[1]?.status).toBe('ok');
    expect(toolParts[2]?.status).toBe('error');
    expect(toolParts[2]?.output).toContain('escapes working directory');
  });

  it('parses OpenAI-compatible SSE stream including split chunks and incremental tool calls', async () => {
    const capturedUrls: string[] = [];
    const capturedAuth: (string | null)[] = [];

    const openai = new OpenAICompatibleProvider({
      baseUrl: 'https://api.example.com/v1',
      apiKey: 'sk-test',
      fetchImpl: async (input, init) => {
        capturedUrls.push(String(input));
        const headers = new Headers(init?.headers);
        capturedAuth.push(headers.get('Authorization'));
        return sseResponseFromChunks([
          'data: {"choices":[{"delta":{"reasoning_content":"think"}}]}\n\n',
          'data: {"choices":[{"delta":{"content":"hi "}}]}\n\n',
          'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","function":{"name":"read_',
          'file","arguments":"{\\"path\\":"}}]}}]}\n\n',
          'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"\\"a.ts\\"}"}}]},"finish_reason":"tool_calls"}]}\n\n',
          'data: {"choices":[],"usage":{"prompt_tokens":12,"completion_tokens":8,"total_tokens":20}}\n\n',
          'data: [DONE]\n\n',
        ]);
      },
    });

    const events = [];
    for await (const evt of openai.streamTurn(
      {
        runId: 'r1',
        turnId: 't1',
        model: 'gpt-test',
        messages: [{ role: 'user', content: 'hi' }],
        tools: [],
      },
      new AbortController().signal,
    )) {
      events.push(evt);
    }

    expect(capturedUrls).toEqual(['https://api.example.com/v1/chat/completions']);
    expect(capturedAuth).toEqual(['Bearer sk-test']);
    expect(events).toEqual([
      { kind: 'reasoning', text: 'think' },
      { kind: 'text', text: 'hi ' },
      { kind: 'usage', inputTokens: 12, outputTokens: 8, totalTokens: 20 },
      { kind: 'tool_call', id: 'call_1', name: 'read_file', input: '{"path":"a.ts"}' },
      { kind: 'done', stopReason: 'tool_calls' },
    ]);
  });

  it('parses Anthropic-compatible /v1/messages SSE stream', async () => {
    const capturedUrls: string[] = [];
    const capturedKeys: (string | null)[] = [];

    const anthropic = new AnthropicCompatibleProvider({
      baseUrl: 'https://anthropic.example.com',
      apiKey: 'ak-test',
      fetchImpl: async (input, init) => {
        capturedUrls.push(String(input));
        const headers = new Headers(init?.headers);
        capturedKeys.push(headers.get('x-api-key'));
        return sseResponseFromChunks([
          'event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":15}}}\n\n',
          'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"thinking","thinking":""}}\n\n',
          'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"ponder"}}\n\n',
          'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n',
          'event: content_block_start\ndata: {"type":"content_block_start","index":1,"content_block":{"type":"text","text":""}}\n\n',
          'event: content_block_delta\ndata: {"type":"content_block_delta","index":1,"delta":{"type":"text_delta","text":"hello"}}\n\n',
          'event: content_block_stop\ndata: {"type":"content_block_stop","index":1}\n\n',
          'event: content_block_start\ndata: {"type":"content_block_start","index":2,"content_block":{"type":"tool_use","id":"toolu_1","name":"list_dir","input":{}}}\n\n',
          'event: content_block_delta\ndata: {"type":"content_block_delta","index":2,"delta":{"type":"input_json_delta","partial_json":"{\\"path\\":\\".\\"}"}}\n\n',
          'event: content_block_stop\ndata: {"type":"content_block_stop","index":2}\n\n',
          'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"tool_use"},"usage":{"output_tokens":9}}\n\n',
          'event: message_stop\ndata: {"type":"message_stop"}\n\n',
        ]);
      },
    });

    const events = [];
    for await (const evt of anthropic.streamTurn(
      {
        runId: 'r1',
        turnId: 't1',
        model: 'claude-test',
        systemPrompt: 'sys',
        messages: [{ role: 'user', content: 'hi' }],
        tools: [],
      },
      new AbortController().signal,
    )) {
      events.push(evt);
    }

    expect(capturedUrls).toEqual(['https://anthropic.example.com/v1/messages']);
    expect(capturedKeys).toEqual(['ak-test']);
    expect(events).toEqual([
      { kind: 'reasoning', text: 'ponder' },
      { kind: 'text', text: 'hello' },
      { kind: 'tool_call', id: 'toolu_1', name: 'list_dir', input: '{"path":"."}' },
      { kind: 'usage', inputTokens: 15, outputTokens: 9, totalTokens: 24 },
      { kind: 'done', stopReason: 'tool_use' },
    ]);
  });

  it('stops a shell command together with the processes it started', async () => {
    const shell = createBuiltinTools().find((t) => t.definition.category === 'shell')!;
    const abort = new AbortController();
    // The grandchild keeps the output pipe open for 30 seconds unless it is stopped too.
    const dir = await mkdtemp(join(tmpdir(), 'nan-loop-tree-'));
    await writeFile(
      join(dir, 'parent.cjs'),
      "require('child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], { stdio: 'inherit' });",
    );
    setTimeout(() => abort.abort(), 1500);
    const startedAt = Date.now();
    const result = await shell.execute(
      { command: 'node parent.cjs' },
      { cwd: dir, runId: 'r', turnId: 't', signal: abort.signal },
    );
    expect(result.status).toBe('error');
    // Reaching the give-up limit would mean the grandchild survived.
    expect(Date.now() - startedAt).toBeLessThan(6000);
    await rm(dir, { recursive: true, force: true });
  }, 20_000);
});
