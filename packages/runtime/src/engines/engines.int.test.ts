import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import type { TurnRequest } from '@nan-studio/engine';
import { InMemoryBlobStore } from '@nan-studio/engine/testing';
import { FakeProvider } from '@nan-studio/native-loop';
import type { AgentConfig, EngineId } from '@nan-studio/protocol';
import { asAgentId, asRunId, asTurnId, asWorkspaceId } from '@nan-studio/protocol';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadConfigSnapshot } from '../config/loader.js';
import {
  agyAdapter,
  codebuddyAdapter,
  codexAdapter,
  cursorAdapter,
  resolveWorktreeGitDirs,
} from '../engines/external/adapters.js';
import { ExternalCliDriver } from '../engines/external/driver.js';
import { NativeDriverAdapter } from '../engines/native-adapter.js';
import { UnifiedStreamParser } from '../engines/stream-parser.js';

const tempDirs: string[] = [];
function makeTmpDir(): string {
  const dir = join(tmpdir(), `nan-eng-int-${process.pid}-${Math.random().toString(36).slice(2, 8)}`);
  mkdirSync(dir, { recursive: true });
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    try {
      rmSync(tempDirs.pop()!, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 });
    } catch {
      // Windows may briefly hold handles on aborted child process temp dirs
    }
  }
});

describe('engine stream parser fixtures & external dialects (T2)', () => {
  it('parses recorded fixtures for all 4 external CLI dialects (AC-R11)', () => {
    const root = resolve(import.meta.dirname, '../../../..');
    const dialects: readonly {
      readonly id: EngineId;
      readonly expectedText: string;
      readonly expectedSession: string;
    }[] = [
      { id: 'agy', expectedText: 'AGY completed analysis', expectedSession: 'agy-fix-1' },
      { id: 'cursor', expectedText: 'Cursor completed analysis', expectedSession: 'cur-fix-1' },
      { id: 'codebuddy', expectedText: 'CodeBuddy completed analysis', expectedSession: 'cb-fix-1' },
      { id: 'codex', expectedText: 'Codex completed analysis', expectedSession: 'codex-fix-1' },
    ];

    for (const d of dialects) {
      const sample = readFileSync(
        join(root, 'tests', 'fixtures', 'engines', d.id, 'v1', 'sample.ndjson'),
        'utf8',
      );
      const frames: { kind: string; data: string }[] = [];
      let observedSession: string | undefined;
      const parser = new UnifiedStreamParser(
        d.id,
        asTurnId(`t_${d.id}`),
        { write: (kind, data) => frames.push({ kind, data }) },
        (sid) => {
          observedSession = sid;
        },
      );
      parser.feedChunk(sample);
      const res = parser.buildResult();
      expect(observedSession).toBe(d.expectedSession);
      expect(res.finalText).toBe(d.expectedText);
      expect(res.transcript.parts.length).toBeGreaterThan(0);
    }
  });

  it('parses real AGY event protocol, Cursor partial deltas, and error results', () => {
    const frames: { kind: string; data: string }[] = [];
    let sessionObserved = '';
    const parser = new UnifiedStreamParser(
      'agy',
      asTurnId('t_agy_real'),
      { write: (kind, data) => frames.push({ kind, data }) },
      (sid) => {
        sessionObserved = sid;
      },
    );
    parser.feedChunk(
      [
        JSON.stringify({ event: 'init', conversation_id: 'agy-conv-99' }),
        JSON.stringify({
          event: 'step_update',
          step_update: { step_index: 0, step_type: 'agent_response', thinking_delta: '思考中' },
        }),
        JSON.stringify({
          event: 'step_update',
          step_update: { step_index: 0, step_type: 'agent_response', text_delta: '你好，这是真实格式输出' },
        }),
        JSON.stringify({
          event: 'result',
          result: {
            conversation_id: 'agy-conv-99',
            status: 'SUCCESS',
            response: '你好，这是真实格式输出',
            usage: { input_tokens: 10, output_tokens: 20 },
          },
        }),
      ].join('\n'),
    );
    const res = parser.buildResult();
    expect(sessionObserved).toBe('agy-conv-99');
    expect(res.isError).toBe(false);
    expect(res.finalText).toBe('你好，这是真实格式输出');
    expect(res.usage?.totalTokens).toBe(30);

    const errParser = new UnifiedStreamParser('codebuddy', asTurnId('t_cb_err'), {
      write: () => {},
    });
    errParser.feedChunk(
      JSON.stringify({ type: 'result', is_error: true, errors: ['401 Unauthorized: missing API key'] }),
    );
    const errRes = errParser.buildResult();
    expect(errRes.isError).toBe(true);
    expect(errRes.errorText).toContain('401 Unauthorized');
  });
});

describe('M1 external 4 engines & native driver integration', () => {
  it('[CHAT-E06] [CHAT-E04] discovers the Codex model catalog after CLI login and supports refresh', async () => {
    const home = makeTmpDir();
    const cli = resolve(import.meta.dirname, '../../../../tests/fakes/engines/codex.mjs');
    const snap = loadConfigSnapshot({ homeDir: home, channel: 'test', generation: 1, nowMs: 1000 });
    const driver = new ExternalCliDriver(
      {
        ...codexAdapter,
        resolveLaunch: () => ({ command: process.execPath, baseArgs: [cli], displayPath: cli }),
      },
      { runtimeDir: home, blobs: new InMemoryBlobStore(), getSnapshot: () => snap },
    );
    try {
      vi.stubEnv('OPENAI_API_KEY', '');
      vi.stubEnv('NAN_FAKE_SCRIPT', 'auth_error');
      expect((await driver.probe()).auth?.status).toBe('unauthenticated');
      expect((await driver.getModels()).models).toEqual(codexAdapter.fallbackModels);

      vi.stubEnv('NAN_FAKE_SCRIPT', 'happy');
      expect(await driver.getModels()).toEqual({
        engine: 'codex',
        catalog: expect.objectContaining({
          engine: 'codex',
          source: { kind: 'live', origin: 'dynamic' },
          recommendedModel: 'codex-default',
          effectiveDefault: expect.objectContaining({ target: { kind: 'cli_default' } }),
        }),
        models: ['codex-fast', 'codex-default'],
        modelOptions: [
          {
            id: 'codex-fast',
            label: '快速模型',
            capabilities: {
              reasoningEfforts: ['ultra', 'persistent'],
              fast: { modes: ['on', 'off'] },
              contextWindow: { kind: 'configurable', defaultValue: 272000, max: 872000, min: 1 },
              autoCompact: { supportsAuto: false, min: 1, max: 872000, defaultValue: 240000 },
            },
          },
          { id: 'codex-default', label: '默认模型' },
        ],
        defaultModel: 'codex-default',
      });

      vi.stubEnv('NAN_FAKE_SCRIPT', 'models_changed');
      expect((await driver.getModels(true)).defaultModel).toBe('codex-new');

      vi.stubEnv('NAN_FAKE_SCRIPT', 'models_error');
      expect(await driver.getModels(true)).toMatchObject({
        models: ['codex-fast', 'codex-new'],
        catalog: { source: { kind: 'cache', origin: 'dynamic' } },
      });
      driver.invalidateProbeCache();
      expect(await driver.getModels(true)).toMatchObject({
        models: codexAdapter.fallbackModels,
        catalog: { source: { origin: 'builtin' } },
      });
      expect((await driver.probe()).auth?.status).toBe('authenticated');
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('[CHAT-E07] runs probe, 2-turn resume, auth_error (zh), crash, and abort across agy/cursor/codebuddy/codex fakes', async () => {
    const root = resolve(import.meta.dirname, '../../../..');
    const fakesDir = join(root, 'tests', 'fakes', 'engines');
    const origPath = process.env['PATH'] ?? '';
    process.env['PATH'] = `${fakesDir}${delimiter}${origPath}`;
    const origFakeScript = process.env['NAN_FAKE_SCRIPT'];

    try {
      const home = makeTmpDir();
      const cwd = makeTmpDir();
      const snap = loadConfigSnapshot({ homeDir: home, channel: 'test', generation: 1, nowMs: 1000 });
      const blobs = new InMemoryBlobStore();

      const adapters = [agyAdapter, cursorAdapter, codebuddyAdapter, codexAdapter] as const;
      for (const adapter of adapters) {
        delete process.env['NAN_FAKE_SCRIPT'];
        const driver = new ExternalCliDriver(adapter, {
          runtimeDir: home,
          blobs,
          getSnapshot: () => snap,
        });

        const probeRes = await driver.probe(true);
        expect(probeRes.available).toBe(true);
        expect(probeRes.models.length).toBeGreaterThan(0);

        const trace = join(cwd, `${adapter.id}-args.jsonl`);
        process.env['NAN_ARGV_TRACE'] = trace;
        const baseReq: TurnRequest = {
          runId: asRunId(`run_${adapter.id}`),
          turnId: asTurnId(`turn_${adapter.id}_1`),
          cwd,
          model: 'real-model',
          resolvedModelConfig: {
            engine: adapter.id,
            target: { kind: 'model', id: 'real-model' },
            sources: { model: 'explicit' },
            ...(adapter.id === 'codex'
              ? { fast: 'off' as const, reasoningEffort: 'high', contextWindow: 500000 }
              : {}),
            ...(adapter.id === 'codebuddy'
              ? { reasoningEffort: 'high', autoCompact: { kind: 'tokens' as const, tokens: 400000 } }
              : {}),
          },

          prompt: '第一轮测试指令',
          systemPrompt: '你是中文助手',
          session: { mode: 'new' },
          permission: { mode: 'read_only' },
          timeouts: { idleMs: 10_000, hardMs: 20_000 },
        };

        let sid = '';
        const out1 = await driver.runTurn(
          baseReq,
          new AbortController().signal,
          { write: () => {} },
          {
            onSession: (s) => {
              sid = s;
            },
          },
        );
        expect(out1.kind).toBe('completed');
        if (out1.kind === 'completed') {
          expect(sid.length).toBeGreaterThan(0);
          expect(out1.transcript.parts.some((p) => p.kind === 'text')).toBe(true);
        }

        const out2 = await driver.runTurn(
          {
            ...baseReq,
            turnId: asTurnId(`turn_${adapter.id}_2`),
            prompt: '第二轮续聊',
            session: { mode: 'resume', sessionId: sid },
          },
          new AbortController().signal,
          { write: () => {} },
          { onSession: () => {} },
        );
        delete process.env['NAN_ARGV_TRACE'];
        const calls = readFileSync(trace, 'utf8')
          .trim()
          .split(/\r?\n/)
          .map((line): string[] => JSON.parse(line));
        expect(calls).toHaveLength(2);
        if (adapter.id === 'codex') {
          // Codex 0.179.0, isolated home with service_tier=priority, loopback Responses stub.
          // exec -c service_tier="default" and exec resume with the same setting both
          // omitted service_tier from POST /v1/responses. Control with priority sent priority.
          expect(calls[0]).not.toContain('resume');
          expect(calls[1]).toContain('resume');
        }

        for (const argv of calls) {
          expect(argv).toEqual(
            expect.arrayContaining([adapter.id === 'codex' ? '-m' : '--model', 'real-model']),
          );
          if (adapter.id === 'codebuddy')
            expect(argv).toEqual(expect.arrayContaining(['--effort', 'high', '--autocompact', '400000']));
          if (adapter.id === 'codex')
            expect(argv).toEqual(
              expect.arrayContaining([
                'model_context_window=500000',
                'model_reasoning_effort="high"',
                'service_tier="default"',
              ]),
            );
        }
        expect(out2.kind).toBe('completed');
        if (out2.kind === 'completed') {
          expect(out2.finalText.toLowerCase()).toContain('resumed');
        }

        // Auth error must surface clear Chinese ENGINE_AUTH_REQUIRED
        process.env['NAN_FAKE_SCRIPT'] = 'auth_error';
        const authOut = await driver.runTurn(
          { ...baseReq, turnId: asTurnId(`turn_${adapter.id}_auth`) },
          new AbortController().signal,
          { write: () => {} },
          { onSession: () => {} },
        );
        expect(authOut.kind).toBe('failed');
        if (authOut.kind === 'failed') {
          expect(authOut.error.code).toBe('ENGINE_AUTH_REQUIRED');
          expect(authOut.error.message).toMatch(/未登录|缺少 API Key/);
        }

        // Abort during stall
        process.env['NAN_FAKE_SCRIPT'] = 'stall';
        const ac = new AbortController();
        setTimeout(() => ac.abort(), 150);
        const abortOut = await driver.runTurn(
          { ...baseReq, turnId: asTurnId(`turn_${adapter.id}_abort`) },
          ac.signal,
          { write: () => {} },
          { onSession: () => {} },
        );
        expect(abortOut.kind).toBe('aborted');
      }
    } finally {
      process.env['PATH'] = origPath;
      delete process.env['NAN_ARGV_TRACE'];
      if (origFakeScript === undefined) {
        delete process.env['NAN_FAKE_SCRIPT'];
      } else {
        process.env['NAN_FAKE_SCRIPT'] = origFakeScript;
      }
    }
  }, 30_000);

  it('rejects unconfigured native provider with ENGINE_AUTH_REQUIRED (never fake success) and supports ask with FakeProvider', async () => {
    const home = makeTmpDir();
    const snap = loadConfigSnapshot({ homeDir: home, channel: 'test', generation: 1, nowMs: 1000 });
    const unconfigured = new NativeDriverAdapter(() => snap);
    const probeUnconf = await unconfigured.probe();
    expect(probeUnconf.available).toBe(false);
    expect(probeUnconf.auth?.status).toBe('unauthenticated');

    const failTurn = await unconfigured.runTurn(
      {
        runId: asRunId('run_nat_fail'),
        turnId: asTurnId('turn_nat_fail'),
        cwd: home,
        model: 'default',
        prompt: 'hello',
        session: { mode: 'new' },
        permission: { mode: 'read_only' },
        timeouts: { idleMs: 5000, hardMs: 10000 },
      },
      new AbortController().signal,
      { write: () => {} },
      { onSession: () => {} },
    );
    expect(failTurn.kind).toBe('failed');
    if (failTurn.kind === 'failed') {
      expect(failTurn.error.code).toBe('ENGINE_AUTH_REQUIRED');
    }

    const fakeProv = new FakeProvider([
      [
        {
          kind: 'tool_call',
          id: 'tc1',
          name: 'write_file',
          category: 'edit',
          input: '{"path":"a.txt","content":"hi"}',
        },
      ],
      [{ kind: 'text', text: '授权后已完成写入' }],
    ]);
    const configured = new NativeDriverAdapter(() => snap, fakeProv);
    let askedTool = '';
    const askOut = await configured.runTurn(
      {
        runId: asRunId('run_nat_ok'),
        turnId: asTurnId('turn_nat_ok'),
        cwd: home,
        model: 'default',
        prompt: '请写文件',
        session: { mode: 'new' },
        permission: { mode: 'ask' },
        timeouts: { idleMs: 5000, hardMs: 10000 },
      },
      new AbortController().signal,
      { write: () => {} },
      {
        onSession: () => {},
        requestPermission: async (req) => {
          askedTool = req.tool;
          return 'allow';
        },
      },
    );
    expect(askedTool).toBe('write_file');
    expect(askOut.kind).toBe('completed');
    if (askOut.kind === 'completed') {
      expect(askOut.finalText).toBe('授权后已完成写入');
    }
  });

  it('[CHAT-E07] enforces read-only CLI flags (--mode plan / -s read-only) when permission.mode is read_only', () => {
    const mkReq = (
      mode: 'read_only' | 'auto',
      session: TurnRequest['session'] = { mode: 'new' },
    ): TurnRequest => ({
      runId: asRunId('r1'),
      turnId: asTurnId('t1'),
      cwd: '/repo',
      model: 'default',
      prompt: 'analyze bug',
      session,
      permission: { mode },
      timeouts: { idleMs: 5000, hardMs: 10000 },
    });

    for (const session of [{ mode: 'new' }, { mode: 'resume', sessionId: 'saved' }] as const) {
      const request = mkReq('read_only', session);
      for (const adapter of [agyAdapter, cursorAdapter]) {
        const id = adapter.id === 'agy' ? 'gemini-4-neon-medium' : 'gpt-6.2-sol-high-fast';
        const invocation = adapter.buildInvocation({ ...request, model: id }, 'test', [], '/runtime');
        expect(invocation.args).toEqual(expect.arrayContaining(['--model', id]));
      }
      const common = {
        target: { kind: 'model', id: 'gpt-6.2-sol' },
        sources: {},
        reasoningEffort: 'high',
        autoCompact: { kind: 'tokens', tokens: 400000 },
      } as const;
      const buddy = codebuddyAdapter.buildInvocation(
        { ...request, model: common.target.id, resolvedModelConfig: { engine: 'codebuddy', ...common } },
        'test',
        [],
        '/runtime',
      );
      expect(buddy.args).toEqual(expect.arrayContaining(['--effort', 'high', '--autocompact', '400000']));
      for (const fast of ['on', 'off'] as const) {
        const codex = codexAdapter.buildInvocation(
          {
            ...request,
            model: common.target.id,
            resolvedModelConfig: { engine: 'codex', ...common, fast, contextWindow: 500000 },
          },
          'test',
          [],
          '/runtime',
        );
        expect(codex.args).toEqual(
          expect.arrayContaining([
            'model_reasoning_effort="high"',
            'model_context_window=500000',
            'model_auto_compact_token_limit=400000',
            `service_tier=${JSON.stringify(fast === 'on' ? 'priority' : 'default')}`,
          ]),
        );
      }
    }

    const agyRo = agyAdapter.buildInvocation(mkReq('read_only'), 'analyze bug', [], '/runtime');
    expect(agyRo.args).toContain('--settings');
    const agyRoSettings = JSON.parse(agyRo.args[agyRo.args.indexOf('--settings') + 1]!) as {
      permissions: { allow: string[] };
    };
    expect(agyRoSettings.permissions.allow).toContain('command(git status*)');
    expect(agyRoSettings.permissions.allow).toContain('command(git tag*)');
    expect(agyRoSettings.permissions.allow).toContain('command(git describe*)');
    expect(agyRo.args).not.toContain('--mode');
    expect(agyRo.args).not.toContain('--dangerously-skip-permissions');

    const agyRoResume = agyAdapter.buildInvocation(
      mkReq('read_only', { mode: 'resume', sessionId: 'conv-1' }),
      'follow up',
      [],
      '/runtime',
    );
    expect(agyRoResume.args).toContain('--settings');
    expect(agyRoResume.args).not.toContain('--mode');
    expect(agyRoResume.args).toContain('--resume');
    expect(agyRoResume.args).not.toContain('--dangerously-skip-permissions');

    const agyAuto = agyAdapter.buildInvocation(mkReq('auto'), 'fix bug', [], '/runtime');
    expect(agyAuto.args).toContain('--dangerously-skip-permissions');
    expect(agyAuto.args).not.toContain('--mode');

    const cursorRo = cursorAdapter.buildInvocation(mkReq('read_only'), 'analyze bug', [], '/runtime');
    expect(cursorRo.args).toContain('--mode');
    expect(cursorRo.args[cursorRo.args.indexOf('--mode') + 1]).toBe('plan');
    expect(cursorRo.args).not.toContain('--force');

    const cbRo = codebuddyAdapter.buildInvocation(mkReq('read_only'), 'analyze bug', [], '/runtime');
    expect(cbRo.args).toContain('--permission-mode');
    expect(cbRo.args).not.toContain('-y');

    const codexRo = codexAdapter.buildInvocation(mkReq('read_only'), 'analyze bug', [], '/runtime');
    expect(codexRo.args).toContain('read-only');
    expect(codexRo.args).not.toContain('--dangerously-bypass-approvals-and-sandbox');
  });

  it('[CHAT-T06] keeps fresh and resumed Codex worktree turns read-only without unsupported overrides', () => {
    const tmp = makeTmpDir();
    const mainGitDir = join(tmp, 'main-repo', '.git');
    const wtGitDir = join(mainGitDir, 'worktrees', 'lease_1');
    const wtCwd = join(tmp, 'wt-lease-1');
    mkdirSync(wtGitDir, { recursive: true });
    mkdirSync(wtCwd, { recursive: true });
    writeFileSync(join(wtGitDir, 'commondir'), '../..\n', 'utf8');
    writeFileSync(join(wtCwd, '.git'), `gitdir: ${wtGitDir}\n`, 'utf8');

    const resolved = resolveWorktreeGitDirs(wtCwd);
    expect(resolved).toEqual({ gitDir: wtGitDir, commonDir: mainGitDir });

    const req: TurnRequest = {
      runId: asRunId('r_wt'),
      turnId: asTurnId('t_wt'),
      cwd: wtCwd,
      model: 'default',
      prompt: 'check git status',
      session: { mode: 'new' },
      permission: { mode: 'read_only' },
      timeouts: { idleMs: 5000, hardMs: 10000 },
    };

    const agyInv = agyAdapter.buildInvocation(req, 'check git status', [], '/runtime');
    expect(agyInv.args).toContain('--add-dir');
    expect(agyInv.args).toContain(mainGitDir);

    const cbInv = codebuddyAdapter.buildInvocation(req, 'check git status', [], '/runtime');
    expect(cbInv.args).toContain('--add-dir');
    expect(cbInv.args).toContain(mainGitDir);

    for (const session of [{ mode: 'new' }, { mode: 'resume', sessionId: 'saved' }] as const) {
      const { args } = codexAdapter.buildInvocation({ ...req, session }, req.prompt, [], '/runtime');
      expect(args).toEqual([
        'exec',
        '-s',
        'read-only',
        ...(session.mode === 'resume' ? ['resume'] : []),
        '--json',
        '--skip-git-repo-check',
        ...(session.mode === 'resume' ? ['saved'] : []),
        '-',
      ]);
    }
    const auto = codexAdapter.buildInvocation(
      { ...req, permission: { mode: 'auto' } },
      req.prompt,
      [],
      '/runtime',
    );
    expect(auto.args).toContain('--add-dir');
    expect(auto.args).toContain(mainGitDir);
  });

  it('fails instead of silently completing when CLI exits 0 with empty text after headless permission auto-deny', async () => {
    const home = makeTmpDir();
    const cwd = makeTmpDir();
    const snap = loadConfigSnapshot({ homeDir: home, channel: 'test', generation: 1, nowMs: 1000 });
    const blobs = new InMemoryBlobStore();

    const script = [
      `console.log(JSON.stringify({ event: 'init', conversation_id: 'agy-denied-1' }));`,
      `console.log(JSON.stringify({ event: 'step_update', step_update: { step_index: 1, step_type: 'tool_call', tool_name: 'run_command', tool_args: { CommandLine: 'rg -n foo bar' }, tool_result: 'permission check failed', status: 'ERROR' } }));`,
      `console.error('jetski: no output produced — a tool required the "command" permission that headless mode cannot prompt for, so it was auto-denied.');`,
      `console.log(JSON.stringify({ event: 'result', result: { conversation_id: 'agy-denied-1', status: 'SUCCESS', response: '', usage: { input_tokens: 100, output_tokens: 10 } } }));`,
    ].join('\n');

    const driver = new ExternalCliDriver(
      {
        ...agyAdapter,
        resolveLaunch: () => ({
          command: process.execPath,
          baseArgs: ['-e', script],
          displayPath: process.execPath,
        }),
        buildInvocation: () => ({ args: [] }),
      },
      {
        runtimeDir: home,
        blobs,
        getSnapshot: () => snap,
      },
    );

    const out = await driver.runTurn(
      {
        runId: asRunId('run_denied'),
        turnId: asTurnId('turn_denied'),
        cwd,
        model: 'default',
        prompt: 'check lease',
        session: { mode: 'new' },
        permission: { mode: 'read_only' },
        timeouts: { idleMs: 10_000, hardMs: 20_000 },
      },
      new AbortController().signal,
      { write: () => {} },
      { onSession: () => {} },
    );

    expect(out.kind).toBe('failed');
    if (out.kind === 'failed') {
      expect(out.error.code).toBe('ENGINE_EXIT_NONZERO');
      expect(out.error.message).toContain('权限被自动拦截');
      expect(out.error.message).toContain('当前为只读模式，平台已禁用命令执行（无审批弹窗）');
      expect(
        out.transcript?.parts.some((p) => p.kind === 'log' && p.text.includes('no output produced')),
      ).toBe(true);
      expect(
        out.transcript?.parts.some(
          (p) => p.kind === 'log' && p.text.includes('当前为只读模式，平台已禁用命令执行（无审批弹窗）'),
        ),
      ).toBe(true);
    }

    // Distinguishes non-read_only headless denial vs read_only non-zero exit denial
    const autoOut = await driver.runTurn(
      {
        runId: asRunId('run_denied_auto'),
        turnId: asTurnId('turn_denied_auto'),
        cwd,
        model: 'default',
        prompt: 'check lease',
        session: { mode: 'new' },
        permission: { mode: 'auto' },
        timeouts: { idleMs: 10_000, hardMs: 20_000 },
      },
      new AbortController().signal,
      { write: () => {} },
      { onSession: () => {} },
    );
    expect(autoOut.kind).toBe('failed');
    if (autoOut.kind === 'failed') {
      expect(autoOut.error.message).toContain('权限被自动拦截');
      expect(autoOut.error.message).not.toContain('当前为只读模式');
    }

    const nonZeroDriver = new ExternalCliDriver(
      {
        ...agyAdapter,
        resolveLaunch: () => ({
          command: process.execPath,
          baseArgs: ['-e', `${script}\nprocess.exitCode = 1;`],
          displayPath: process.execPath,
        }),
        buildInvocation: () => ({ args: [] }),
      },
      {
        runtimeDir: home,
        blobs,
        getSnapshot: () => snap,
      },
    );
    const nonZeroOut = await nonZeroDriver.runTurn(
      {
        runId: asRunId('run_denied_nz'),
        turnId: asTurnId('turn_denied_nz'),
        cwd,
        model: 'default',
        prompt: 'check lease',
        session: { mode: 'new' },
        permission: { mode: 'read_only' },
        timeouts: { idleMs: 10_000, hardMs: 20_000 },
      },
      new AbortController().signal,
      { write: () => {} },
      { onSession: () => {} },
    );
    expect(nonZeroOut.kind).toBe('failed');
    if (nonZeroOut.kind === 'failed') {
      expect(nonZeroOut.error.code).toBe('ENGINE_EXIT_NONZERO');
      expect(nonZeroOut.error.message).toContain('当前为只读模式，平台已禁用命令执行（无审批弹窗）');
      expect(
        nonZeroOut.transcript?.parts.some(
          (p) => p.kind === 'log' && p.text.includes('当前为只读模式，平台已禁用命令执行（无审批弹窗）'),
        ),
      ).toBe(true);
    }
  });

  it('collects CLI usage across stream_event/assistant/modelUsage/codex/agy and degrades cleanly when unreported', async () => {
    const noopSink = { write: () => {} };

    // 1. CodeBuddy stream_event (message_start + message_delta) + assistant dedup by message.id
    const cbStream = new UnifiedStreamParser('codebuddy', asTurnId('t_cb_stream'), noopSink);
    cbStream.feedChunk(
      [
        JSON.stringify({
          type: 'stream_event',
          event: {
            type: 'message_start',
            message: {
              id: 'msg_1',
              usage: { input_tokens: 100, cache_read_input_tokens: 40, cache_creation_input_tokens: 10 },
            },
          },
        }),
        JSON.stringify({
          type: 'stream_event',
          event: { type: 'message_delta', usage: { output_tokens: 25 } },
        }),
        JSON.stringify({
          type: 'assistant',
          message: {
            id: 'msg_1',
            usage: {
              input_tokens: 100,
              output_tokens: 25,
              cache_read_input_tokens: 40,
              cache_creation_input_tokens: 10,
            },
            content: [{ type: 'text', text: 'first step' }],
          },
        }),
        JSON.stringify({
          type: 'assistant',
          message: {
            id: 'msg_2',
            usage: { input_tokens: 50, output_tokens: 15 },
            content: [{ type: 'text', text: 'second step' }],
          },
        }),
      ].join('\n'),
    );
    const cbStreamRes = cbStream.buildResult();
    expect(cbStreamRes.usage).toEqual({
      inputTokens: 150,
      outputTokens: 40,
      totalTokens: 190,
      cacheReadTokens: 40,
      cacheWriteTokens: 10,
      source: 'reported',
    });

    // 2. CodeBuddy result.modelUsage authoritative override
    const cbResult = new UnifiedStreamParser('codebuddy', asTurnId('t_cb_res'), noopSink);
    cbResult.feedChunk(
      [
        JSON.stringify({
          type: 'assistant',
          message: {
            id: 'm1',
            usage: { input_tokens: 10, output_tokens: 5 },
            content: [{ type: 'text', text: 'hi' }],
          },
        }),
        JSON.stringify({
          type: 'result',
          result: 'hi',
          modelUsage: {
            'claude-sonnet-5': { inputTokens: 200, outputTokens: 80, cacheReadInputTokens: 30 },
          },
        }),
      ].join('\n'),
    );
    expect(cbResult.buildResult().usage).toEqual({
      inputTokens: 200,
      outputTokens: 80,
      totalTokens: 280,
      cacheReadTokens: 30,
      source: 'reported',
    });

    // 3. Codex cached_input_tokens
    const codexParser = new UnifiedStreamParser('codex', asTurnId('t_codex_u'), noopSink);
    codexParser.feedChunk(
      [
        JSON.stringify({ type: 'thread.started', thread_id: 'th_1' }),
        JSON.stringify({
          type: 'turn.completed',
          usage: { input_tokens: 120, cached_input_tokens: 35, output_tokens: 45 },
        }),
      ].join('\n'),
    );
    expect(codexParser.buildResult().usage).toEqual({
      inputTokens: 120,
      outputTokens: 45,
      totalTokens: 165,
      cacheReadTokens: 35,
      source: 'reported',
    });

    // 4. AGY step_update fallback when result omits usage
    const agyParser = new UnifiedStreamParser('agy', asTurnId('t_agy_u'), noopSink);
    agyParser.feedChunk(
      [
        JSON.stringify({
          event: 'step_update',
          step_update: {
            step_index: 0,
            step_type: 'agent_response',
            text_delta: 'ok',
            usage: { input_tokens: 60, output_tokens: 20 },
          },
        }),
        JSON.stringify({
          event: 'result',
          result: { conversation_id: 'agy_1', status: 'SUCCESS', response: 'ok' },
        }),
      ].join('\n'),
    );
    expect(agyParser.buildResult().usage).toEqual({
      inputTokens: 60,
      outputTokens: 20,
      totalTokens: 80,
      source: 'reported',
    });

    // 5. Cursor / unreported CLI degrades to { source: 'unreported' }
    const cursorParser = new UnifiedStreamParser('cursor', asTurnId('t_cur_u'), noopSink);
    cursorParser.feedChunk(
      [
        JSON.stringify({ type: 'system', subtype: 'init', session_id: 'cur_1' }),
        JSON.stringify({ type: 'result', subtype: 'success', result: 'done' }),
      ].join('\n'),
    );
    expect(cursorParser.buildResult().usage).toEqual({ source: 'unreported' });

    // 6. NativeDriverAdapter unreported fallback when provider emits no usage
    const home = makeTmpDir();
    const cwd = makeTmpDir();
    const snap = loadConfigSnapshot({ homeDir: home, channel: 'test', generation: 1, nowMs: 1000 });
    const nativeNoUsage = new NativeDriverAdapter(
      () => snap,
      new FakeProvider([
        [
          { kind: 'text', text: 'no usage emitted' },
          { kind: 'done', sessionId: 'n_1' },
        ],
      ]),
    );
    const nativeOut = await nativeNoUsage.runTurn(
      {
        runId: asRunId('r_native_nou'),
        turnId: asTurnId('t_native_nou'),
        cwd,
        model: 'test-model',
        prompt: 'hello',
        session: { mode: 'new' },
        permission: { mode: 'read_only' },
        timeouts: { idleMs: 5000, hardMs: 10_000 },
      },
      new AbortController().signal,
      noopSink,
      { onSession: () => {} },
    );
    expect(nativeOut.kind).toBe('completed');
    if (nativeOut.kind === 'completed') {
      expect(nativeOut.usage).toEqual({ source: 'unreported' });
    }
  });

  it('[CHAT-T07] [PLAN-A08] [PLAN-B18] stops all 4 external engines (agy/cursor/codebuddy/codex) across thinking, stall, and tool execution with partial transcript & session resume (AC-6)', async () => {
    const home = makeTmpDir();
    const cwd = makeTmpDir();
    const snap = loadConfigSnapshot({ homeDir: home, channel: 'test', generation: 1, nowMs: 1000 });
    const blobs = new InMemoryBlobStore();

    type StopMode = 'thinking' | 'stall' | 'tool';
    const adapters = [agyAdapter, cursorAdapter, codebuddyAdapter, codexAdapter] as const;

    const buildFakeCliScript = (engineId: string, mode: StopMode): string => {
      const sid = `${engineId}-stop-sess`;
      const emit = (obj: unknown) => `console.log(JSON.stringify(${JSON.stringify(obj)}));`;
      const lines: string[] = [
        `const args = process.argv.slice(2);`,
        `if (args.includes('--resume') || args.includes('resume')) {`,
      ];
      if (engineId === 'agy') {
        lines.push(
          emit({ event: 'init', conversation_id: sid }),
          emit({
            event: 'result',
            result: { conversation_id: sid, status: 'SUCCESS', response: 'resumed ok' },
          }),
        );
      } else if (engineId === 'codex') {
        lines.push(
          emit({ type: 'thread.started', thread_id: sid }),
          emit({ type: 'item.completed', item: { id: 'm_r', type: 'agent_message', text: 'resumed ok' } }),
          emit({ type: 'turn.completed', usage: { input_tokens: 5, output_tokens: 5 } }),
        );
      } else {
        lines.push(
          emit({ type: 'system', subtype: 'init', session_id: sid }),
          emit({ type: 'result', subtype: 'success', session_id: sid, result: 'resumed ok' }),
        );
      }
      lines.push(`  process.exit(0);`, `}`);

      if (mode === 'stall') {
        lines.push(`setTimeout(() => {}, 60000);`);
        return lines.join('\n');
      }

      if (engineId === 'agy') {
        lines.push(
          emit({ event: 'init', conversation_id: sid }),
          emit({
            event: 'step_update',
            step_update: {
              step_index: 0,
              step_type: 'agent_response',
              thinking_delta: '思考中...',
              text_delta: '部分输出',
            },
          }),
        );
        if (mode === 'tool') {
          lines.push(
            emit({
              event: 'step_update',
              step_update: {
                step_index: 1,
                step_type: 'tool',
                tool_name: 'read_file',
                state: 'RUNNING',
                tool_info: { parameters: { path: 'a.ts' } },
              },
            }),
          );
        }
      } else if (engineId === 'cursor') {
        lines.push(
          emit({ type: 'system', subtype: 'init', session_id: sid }),
          emit({ type: 'thinking', text: '思考中...' }),
          emit({
            type: 'stream_event',
            event: { type: 'content_block_delta', delta: { type: 'text_delta', text: '部分输出' } },
          }),
        );
        if (mode === 'tool') {
          lines.push(
            emit({
              type: 'tool_call',
              subtype: 'started',
              call_id: 'c_stop',
              tool_call: { readToolCall: { args: { path: 'a.ts' } } },
            }),
          );
        }
      } else if (engineId === 'codebuddy') {
        lines.push(
          emit({ type: 'system', subtype: 'init', session_id: sid }),
          emit({
            type: 'assistant',
            timestamp_ms: 1,
            message: {
              content: [
                { type: 'thinking', thinking: '思考中...' },
                { type: 'text', text: '部分输出' },
              ],
            },
          }),
        );
        if (mode === 'tool') {
          lines.push(emit({ type: 'tool_use', id: 'cb_t1', name: 'read_file', input: { path: 'a.ts' } }));
        }
      } else {
        // codex
        lines.push(
          emit({ type: 'thread.started', thread_id: sid }),
          emit({ type: 'item.completed', item: { id: 'r1', type: 'reasoning', text: '思考中...' } }),
          emit({ type: 'item.completed', item: { id: 'm1', type: 'agent_message', text: '部分输出' } }),
        );
        if (mode === 'tool') {
          lines.push(
            emit({
              type: 'item.started',
              item: { id: 'cmd1', type: 'command_execution', command: 'sleep 60' },
            }),
          );
        }
      }

      lines.push(`setTimeout(() => {}, 60000);`);
      return lines.join('\n');
    };

    const modes: readonly StopMode[] = ['thinking', 'stall', 'tool'];
    for (const adapter of adapters) {
      for (const mode of modes) {
        const script = buildFakeCliScript(adapter.id, mode);
        const scriptPath = join(home, `fake-${adapter.id}-${mode}.mjs`);
        writeFileSync(scriptPath, script, 'utf8');
        const driver = new ExternalCliDriver(
          {
            ...adapter,
            resolveLaunch: () => ({
              command: process.execPath,
              baseArgs: [scriptPath],
              displayPath: scriptPath,
            }),
          },
          { runtimeDir: home, blobs, getSnapshot: () => snap },
        );

        const ac = new AbortController();
        const frames: { kind: string; data: string }[] = [];
        let observedSid = '';
        if (mode === 'stall') {
          setTimeout(() => ac.abort(), 120);
        }

        const out = await driver.runTurn(
          {
            runId: asRunId(`r_${adapter.id}_${mode}`),
            turnId: asTurnId(`t_${adapter.id}_${mode}`),
            cwd,
            model: 'default',
            prompt: 'test stop',
            session: { mode: 'new' },
            permission: { mode: 'read_only' },
            timeouts: { idleMs: 10_000, hardMs: 20_000 },
          },
          ac.signal,
          {
            write: (kind, data) => {
              frames.push({ kind, data });
              if (mode !== 'stall' && !ac.signal.aborted) {
                if (mode === 'thinking' && kind === 'text') setTimeout(() => ac.abort(), 30);
                if (mode === 'tool' && kind === 'tool') setTimeout(() => ac.abort(), 30);
              }
            },
          },
          {
            onSession: (sid) => {
              observedSid = sid;
            },
          },
        );

        expect(out.kind).toBe('aborted');
        if (out.kind !== 'aborted') continue;

        if (mode !== 'stall') {
          const expectedSid = `${adapter.id}-stop-sess`;
          expect(observedSid).toBe(expectedSid);
          expect(out.sessionId).toBe(expectedSid);
          expect(out.transcript).toBeDefined();
          expect(out.transcript!.parts.some((p) => p.kind === 'reasoning')).toBe(true);
          expect(out.transcript!.parts.some((p) => p.kind === 'text' && p.text.includes('部分输出'))).toBe(
            true,
          );
          if (mode === 'tool') {
            expect(out.transcript!.parts.some((p) => p.kind === 'tool')).toBe(true);
          }

          // Resume with preserved sessionId must succeed
          const resumed = await driver.runTurn(
            {
              runId: asRunId(`r_${adapter.id}_${mode}`),
              turnId: asTurnId(`t_${adapter.id}_${mode}_resumed`),
              cwd,
              model: 'default',
              prompt: 'continue',
              session: { mode: 'resume', sessionId: out.sessionId! },
              permission: { mode: 'read_only' },
              timeouts: { idleMs: 10_000, hardMs: 20_000 },
            },
            new AbortController().signal,
            { write: () => {} },
            { onSession: () => {} },
          );
          expect(resumed.kind).toBe('completed');
          if (resumed.kind === 'completed') {
            expect(resumed.finalText).toContain('resumed ok');
          }
        } else {
          expect(out.transcript).toBeDefined();
        }
      }
    }
  }, 60_000);

  it('[CHAT-T07] terminates child and grandchild process tree cleanly and surfaces failure if killTree fails', async () => {
    const home = makeTmpDir();
    const cwd = makeTmpDir();
    const snap = loadConfigSnapshot({ homeDir: home, channel: 'test', generation: 1, nowMs: 1000 });
    const blobs = new InMemoryBlobStore();

    // 1. Real child + grandchild verification
    const pidFile = join(home, 'pids.json');
    const grandScript = join(home, 'grandchild.mjs');
    const childScript = join(home, 'child.mjs');
    writeFileSync(grandScript, `setTimeout(() => {}, 60000);\n`, 'utf8');
    writeFileSync(
      childScript,
      `
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
const gc = spawn(process.execPath, [${JSON.stringify(grandScript)}], { stdio: 'ignore' });
writeFileSync(${JSON.stringify(pidFile)}, JSON.stringify({ childPid: process.pid, grandchildPid: gc.pid }), 'utf8');
console.log(JSON.stringify({ type: 'thread.started', thread_id: 'tree-sess' }));
console.log(JSON.stringify({ type: 'item.completed', item: { id: 'm1', type: 'agent_message', text: 'partial tree' } }));
setTimeout(() => {}, 60000);
`,
      'utf8',
    );

    let recordedPids: { childPid: number; grandchildPid: number } | undefined;
    try {
      const driver = new ExternalCliDriver(
        {
          ...codexAdapter,
          resolveLaunch: () => ({
            command: process.execPath,
            baseArgs: [childScript],
            displayPath: childScript,
          }),
        },
        { runtimeDir: home, blobs, getSnapshot: () => snap },
      );

      const ac = new AbortController();
      const out = await driver.runTurn(
        {
          runId: asRunId('r_tree_kill'),
          turnId: asTurnId('t_tree_kill'),
          cwd,
          model: 'default',
          prompt: 'tree',
          session: { mode: 'new' },
          permission: { mode: 'read_only' },
          timeouts: { idleMs: 10_000, hardMs: 20_000 },
        },
        ac.signal,
        {
          write: (kind) => {
            if (kind === 'text' && !ac.signal.aborted) {
              setTimeout(() => ac.abort(), 60);
            }
          },
        },
        { onSession: () => {} },
      );

      expect(out.kind).toBe('aborted');
      recordedPids = JSON.parse(readFileSync(pidFile, 'utf8')) as {
        childPid: number;
        grandchildPid: number;
      };
      // Wait briefly for OS process table teardown, then verify both parent & grandchild are dead
      for (const pid of [recordedPids.childPid, recordedPids.grandchildPid]) {
        let alive = true;
        for (let i = 0; i < 20; i += 1) {
          try {
            process.kill(pid, 0);
            await new Promise((r) => setTimeout(r, 50));
          } catch {
            alive = false;
            break;
          }
        }
        expect(alive).toBe(false);
      }
    } finally {
      if (recordedPids) {
        for (const pid of [recordedPids.grandchildPid, recordedPids.childPid]) {
          try {
            process.kill(pid, 'SIGKILL');
          } catch {
            // already dead
          }
        }
      }
    }

    // 2. When killTree fails & process reports still alive, driver surfaces RUNNER_CRASHED (not fake aborted)
    const stallScript = join(home, 'stall-fail-kill.mjs');
    writeFileSync(
      stallScript,
      `
console.log(JSON.stringify({ type: 'thread.started', thread_id: 'fail-kill-sess' }));
console.log(JSON.stringify({ type: 'item.completed', item: { id: 'm1', type: 'agent_message', text: 'kept output' } }));
setTimeout(() => {}, 60000);
`,
      'utf8',
    );
    const seenPidHolder: { pid?: number } = {};
    const mockProcOps = {
      killTree: async ({ pid }: { readonly pid: number }) => {
        seenPidHolder.pid = pid;
        return { ok: false, status: 'timeout' as const, message: '模拟终止进程树超时', durationMs: 10 };
      },
      isAlive: async () => ({
        ok: true,
        status: 'ok' as const,
        data: { alive: true },
        durationMs: 1,
      }),
    };
    try {
      const failDriver = new ExternalCliDriver(
        {
          ...codexAdapter,
          resolveLaunch: () => ({
            command: process.execPath,
            baseArgs: [stallScript],
            displayPath: stallScript,
          }),
        },
        { runtimeDir: home, blobs, getSnapshot: () => snap, procOps: mockProcOps },
      );
      const ac2 = new AbortController();
      const out2 = await failDriver.runTurn(
        {
          runId: asRunId('r_kill_fail'),
          turnId: asTurnId('t_kill_fail'),
          cwd,
          model: 'default',
          prompt: 'fail kill',
          session: { mode: 'new' },
          permission: { mode: 'read_only' },
          timeouts: { idleMs: 10_000, hardMs: 20_000 },
        },
        ac2.signal,
        {
          write: (kind) => {
            if (kind === 'text' && !ac2.signal.aborted) {
              setTimeout(() => ac2.abort(), 40);
            }
          },
        },
        { onSession: () => {} },
      );
      expect(out2.kind).toBe('failed');
      if (out2.kind === 'failed') {
        expect(out2.error.code).toBe('RUNNER_CRASHED');
        expect(out2.preserveFailureDuringStop).toBe(true);
        expect(out2.sessionId).toBe('fail-kill-sess');
        expect(out2.transcript?.parts.some((p) => p.kind === 'text' && p.text.includes('kept output'))).toBe(
          true,
        );
      }
    } finally {
      if (seenPidHolder.pid) {
        try {
          process.kill(seenPidHolder.pid, 'SIGKILL');
        } catch {
          // already dead
        }
      }
    }
  }, 30_000);
});

it('[CHAT-E06] reads the offline CLI help catalog without dropping product suffixes', () => {
  const help = readFileSync(resolve(import.meta.dirname, 'external/codebuddy-help.fixture.txt'), 'utf8');
  const ids = codebuddyAdapter.parseModels?.(help);
  expect(ids).toHaveLength(42);
  expect(ids).toEqual(
    help
      .slice(help.indexOf('(') + 1, help.indexOf(')'))
      .split(',')
      .map((id) => id.trim()),
  );
  expect(codebuddyAdapter.parseModels?.('Error: --model failed (invalid input)')).toEqual([]);
});

it('[WS-C04] resolves workspace-only rules via req.workspaceId even when another workspace is active', async () => {
  const home = makeTmpDir();
  const wsARoot = makeTmpDir();
  const wsBRoot = makeTmpDir();
  mkdirSync(join(home, 'config'), { recursive: true });
  mkdirSync(join(wsBRoot, '.ns', 'assets', 'rules'), { recursive: true });
  writeFileSync(
    join(wsBRoot, '.ns', 'assets', 'rules', 'ws-b-only.md'),
    '---\nschemaVersion: 1\nname: Workspace B Rule\nkind: rule\n---\nONLY_FROM_WORKSPACE_B_RULE\n',
    'utf8',
  );
  writeFileSync(
    join(home, 'config', 'workspaces.json'),
    JSON.stringify(
      {
        schemaVersion: 2,
        activeWorkspaceId: 'ws-a',
        workspaces: [
          { id: 'ws-a', title: 'Workspace A', rootPath: wsARoot, configMode: 'repo' },
          { id: 'ws-b', title: 'Workspace B', rootPath: wsBRoot, configMode: 'repo' },
        ],
      },
      null,
      2,
    ),
    'utf8',
  );

  const captureScript = join(home, 'capture-codex.mjs');
  const captureLog = join(home, 'captured.json');
  writeFileSync(
    captureScript,
    [
      'import { readFileSync, writeFileSync } from "node:fs";',
      'const stdin = readFileSync(0, "utf8");',
      `const logPath = ${JSON.stringify(captureLog)};`,
      'let prev = [];',
      'try { prev = JSON.parse(readFileSync(logPath, "utf8")); } catch {}',
      'prev.push(stdin);',
      'writeFileSync(logPath, JSON.stringify(prev), "utf8");',
      'console.log(JSON.stringify({ type: "thread.started", thread_id: "sess-ws-b" }));',
      'console.log(JSON.stringify({ type: "item.completed", item: { id: "m1", type: "agent_message", text: "ok" } }));',
      'console.log(JSON.stringify({ type: "turn.completed", usage: { input_tokens: 5, output_tokens: 2 } }));',
    ].join('\n'),
    'utf8',
  );

  const blobs = new InMemoryBlobStore();
  const driver = new ExternalCliDriver(
    {
      ...codexAdapter,
      resolveLaunch: () => ({
        command: process.execPath,
        baseArgs: [captureScript],
        displayPath: captureScript,
      }),
    },
    {
      runtimeDir: home,
      blobs,
      getSnapshot: (workspaceId) =>
        loadConfigSnapshot({
          homeDir: home,
          channel: 'test',
          generation: 1,
          nowMs: 1000,
          ...(workspaceId ? { activeWorkspaceId: workspaceId } : {}),
        }),
    },
  );

  const agent: AgentConfig = {
    schemaVersion: 1,
    id: asAgentId('custom-ws-b'),
    name: 'Workspace B Worker',
    engine: 'codex',
    permission: { mode: 'read_only' },
    timeouts: { idleSec: 60, hardSec: null },
    studioAccess: [],
    requiredLocks: [],
    assets: { rules: ['ws-b-only'] },
    persona: 'Worker',
    personaRef: await blobs.put(new TextEncoder().encode('Worker'), 'text/markdown'),
    layer: 'workspace',
  };

  const out1 = await driver.runTurn(
    {
      runId: asRunId('r-ws-b'),
      turnId: asTurnId('t-ws-b-1'),
      workspaceId: asWorkspaceId('ws-b'),
      cwd: wsBRoot,
      model: 'default',
      prompt: 'turn-1-body',
      session: { mode: 'new' },
      permission: { mode: 'read_only' },
      timeouts: { idleMs: 10_000, hardMs: 20_000 },
      agent,
    },
    new AbortController().signal,
    { write: () => {} },
    { onSession: () => {} },
  );
  expect(out1.kind).toBe('completed');

  const out2 = await driver.runTurn(
    {
      runId: asRunId('r-ws-b'),
      turnId: asTurnId('t-ws-b-2'),
      workspaceId: asWorkspaceId('ws-b'),
      cwd: wsBRoot,
      model: 'default',
      prompt: 'turn-2-body',
      session: { mode: 'resume', sessionId: 'sess-ws-b' },
      permission: { mode: 'read_only' },
      timeouts: { idleMs: 10_000, hardMs: 20_000 },
      agent,
    },
    new AbortController().signal,
    { write: () => {} },
    { onSession: () => {} },
  );
  expect(out2.kind).toBe('completed');

  const captured = JSON.parse(readFileSync(captureLog, 'utf8')) as string[];
  expect(captured).toHaveLength(2);
  expect(captured[0]).toContain('ONLY_FROM_WORKSPACE_B_RULE');
  expect(captured[0]).toContain('turn-1-body');
  expect(captured[1]).not.toContain('ONLY_FROM_WORKSPACE_B_RULE');
  expect(captured[1]).toContain('turn-2-body');
}, 20_000);

it('[WISH-A03] materializes labeled PNG attachments and passes -i on resumed Codex turns', async () => {
  const home = makeTmpDir();
  const cwd = makeTmpDir();
  const captureLog = join(home, 'codex-resume-images.json');
  const captureScript = join(home, 'capture-codex-img.mjs');
  writeFileSync(
    captureScript,
    [
      'import { existsSync, readFileSync, writeFileSync } from "node:fs";',
      'const stdin = readFileSync(0, "utf8");',
      'const args = process.argv.slice(2);',
      'const imgIdx = args.indexOf("-i");',
      'const imgPath = imgIdx >= 0 ? args[imgIdx + 1] : null;',
      `writeFileSync(${JSON.stringify(captureLog)}, JSON.stringify({ args, stdin, imgPath, exists: imgPath ? existsSync(imgPath) : false }), "utf8");`,
      'console.log(JSON.stringify({ type: "thread.started", thread_id: "cap-sess-1" }));',
      'console.log(JSON.stringify({ type: "item.completed", item: { id: "m1", type: "agent_message", text: "ok" } }));',
      'console.log(JSON.stringify({ type: "turn.completed", usage: { input_tokens: 8, output_tokens: 4 } }));',
    ].join('\n'),
    'utf8',
  );

  const blobs = new InMemoryBlobStore();
  const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const blob = await blobs.put(pngBytes, 'image/png');
  const snap = loadConfigSnapshot({ homeDir: home, channel: 'test', generation: 1, nowMs: 1000 });
  const driver = new ExternalCliDriver(
    {
      ...codexAdapter,
      resolveLaunch: () => ({
        command: process.execPath,
        baseArgs: [captureScript],
        displayPath: captureScript,
      }),
    },
    { runtimeDir: home, blobs, getSnapshot: () => snap },
  );

  const out = await driver.runTurn(
    {
      runId: asRunId('cap-run'),
      turnId: asTurnId('cap-turn-2'),
      cwd,
      model: 'gpt-6.3-astra',
      prompt: '请审阅本轮新图',
      images: [{ name: 's1#1:1 before-1440x900-dark.png', blob }],
      session: { mode: 'resume', sessionId: 'cap-sess-1' },
      permission: { mode: 'auto' },
      timeouts: { idleMs: 10_000, hardMs: 20_000 },
    },
    new AbortController().signal,
    { write: () => {} },
    { onSession: () => {} },
  );
  expect(out.kind).toBe('completed');

  const captured = JSON.parse(readFileSync(captureLog, 'utf8')) as {
    args: string[];
    stdin: string;
    imgPath: string | null;
    exists: boolean;
  };
  expect(captured.args).toContain('resume');
  expect(captured.args).toContain('-i');
  expect(captured.imgPath).toMatch(/01-[^\\/]+\.png$/);
  expect(captured.exists).toBe(true);
  expect(captured.stdin).toContain('Attached image files:');
  expect(captured.stdin).toContain('Image 1 (s1#1:1 before-1440x900-dark.png):');
}, 20_000);
