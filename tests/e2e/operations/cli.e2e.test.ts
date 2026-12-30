import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { RemoteStudioClient } from '@nan-studio/client';
import { inlineWish, newWish } from '@nan-studio/protocol';
import { createTestSandbox, type TestSandbox, waitForServer } from '@nan-studio/test-sandbox';
import { afterEach, describe, expect, it } from 'vitest';

const sandboxes: TestSandbox[] = [];

afterEach(async () => {
  while (sandboxes.length > 0) {
    await sandboxes.pop()!.dispose();
  }
});

describe('T3 E2E: CLI --json envelopes, exit codes, Doc 21 IM channels error, engine probe, agent cred guard', () => {
  it('[CMD-O01] [CMD-O02] [WS-I05] drives the scoped tool server using stdio alone', async () => {
    const sb = createTestSandbox({ channel: 'test', fakeEngines: true });
    sandboxes.push(sb);
    sb.spawnServer();
    const info = await waitForServer(sb.home);
    const plain = join(sb.root, 'plain');
    mkdirSync(plain);
    const reg = await sb
      .spawnCli(['workspace', 'register', 'plain', '--path', plain, '--isolation', 'worktree', '--json'])
      .wait();
    expect(reg.code, reg.stderr).toBe(0);
    expect(JSON.parse(reg.stdout).data.workspace.isolation).toBe('serial');
    const catalog = await sb.spawnCli(['op', 'catalog', '--packs', 'draft', '--json']).wait();
    expect(JSON.parse(catalog.stdout).data).toMatchObject({
      commandOwners: { 'plan.create': 'plan' },
      assistantProposals: expect.arrayContaining([
        expect.objectContaining({
          operation: 'plan.node.add',
          fields: expect.arrayContaining(['tempId', 'title']),
        }),
        { operation: 'plan.edge.add', fields: ['fromNodeId', 'toNodeId'] },
        { operation: 'plan.reference.add', fields: ['targetNodeId', 'source'] },
      ]),
      clientMethodOwners: { getPlan: 'plan', openOperations: 'transport' },
      operations: expect.arrayContaining([
        expect.objectContaining({ operation: 'plan.create', module: 'plan', pack: 'draft' }),
      ]),
    });
    const messages = [
      { id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } },
      { method: 'notifications/initialized' },
      { id: 2, method: 'tools/list' },
      {
        id: 3,
        method: 'tools/call',
        params: {
          name: 'nan_plan_create',
          arguments: { operationId: 'tool-plan', title: '规划', goal: '演示' },
        },
      },
      { id: 4, method: 'tools/call', params: { name: 'nan_plan_list', arguments: {} } },
      { id: 5, method: 'tools/call', params: { name: 'nan_plan_confirm', arguments: {} } },
    ];
    const run = await sb
      .spawnCli(['mcp', 'stdio', '--workspace', 'plain', '--packs', 'draft'], {
        stdin: messages.map((msg) => JSON.stringify({ jsonrpc: '2.0', ...msg })).join('\n') + '\n',
      })
      .wait();
    expect(run.code, run.stderr).toBe(0);
    expect(run.stdout).not.toContain(info.token);
    const responses = run.stdout
      .trim()
      .split(/\r?\n/)
      .map((line) => JSON.parse(line));
    expect(responses).toHaveLength(5);
    expect(responses[1].result.tools.some((t: { name: string }) => t.name === 'nan_plan_node_add')).toBe(
      true,
    );
    const planId = JSON.parse(responses[2].result.content[0].text).target.planId;
    expect(JSON.parse(responses[3].result.content[0].text)[0].id).toBe(planId);
    expect(responses[4].error.code).toBe(-32602);
    const read = await sb
      .spawnCli(['op', 'plan.get', '--workspace', 'plain', '--input', JSON.stringify({ planId }), '--json'])
      .wait();
    expect(JSON.parse(read.stdout).data.nodes).toEqual([]);
  });
  it.each(['asset', 'inline'])(
    '[WISH-A11] creates a draft over MCP and starts and pauses only after operator confirmation (%s)',
    async (source) => {
      const sb = createTestSandbox({
        channel: 'test',
        fakeEngines: true,
        envOverrides: { NAN_FAKE_SCRIPT: 'wish-wait' },
      });
      sandboxes.push(sb);
      if (source === 'asset') {
        mkdirSync(join(sb.home, 'config', 'agents'), { recursive: true });
        writeFileSync(
          join(sb.home, 'config', 'agents', 'captain.md'),
          '---\nschemaVersion: 1\nname: 负责人\nengine: codex\npermission: auto\n---\n查证。\n',
          'utf8',
        );
      }
      sb.spawnServer({ env: { CODEX_HOME: join(sb.home, 'codex') } });
      await waitForServer(sb.home);
      const cli = async (...args: string[]) => {
        const r = await sb.spawnCli([...args, '--json']).wait();
        expect(r.code, r.stdout + r.stderr).toBe(0);
        return JSON.parse(r.stdout).data;
      };
      await cli('workspace', 'register', 'wish', '--path', sb.createPlainDir('wish'));
      const op = (name: string, p: Record<string, unknown>) =>
        cli(
          'op',
          name,
          '--workspace',
          'wish',
          '--packs',
          'draft,review,definitions,results',
          '--input',
          JSON.stringify(p),
        );
      const templates = await op('asset.wish.list', {});
      expect(templates).toEqual(expect.arrayContaining([expect.objectContaining({ id: 'research' })]));
      const created = await op('plan.create', { operationId: 'new', title: '许愿验证', goal: '核查' });
      const planId = created.target.planId;
      const messages = [
        { id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } },
        { method: 'notifications/initialized' },
        {
          id: 2,
          method: 'tools/call',
          params: {
            name: 'nan_plan_wish_add',
            arguments: {
              operationId: 'draft',
              planId,
              expectedSeq: created.revision.seq,
              title: '研究',
              goal: '核查',
              wish: source === 'asset' ? newWish('captain') : inlineWish('codex'),
            },
          },
        },
      ];
      const result = await sb
        .spawnCli(['mcp', 'stdio', '--workspace', 'wish', '--packs', 'draft'], {
          stdin: messages.map((msg) => JSON.stringify({ jsonrpc: '2.0', ...msg })).join('\n') + '\n',
        })
        .wait();
      const reply = JSON.parse(result.stdout.trim().split(/\r?\n/).at(-1)!);
      expect(reply.result.isError, result.stdout).not.toBe(true);
      const draft = JSON.parse(reply.result.content[0].text);
      const nodeId = draft.target.nodeIds[0];
      const read = () => op('plan.wish.get', { planId, nodeId });
      const approve = async (req: { id: string; status: string }) => {
        expect(req.status).toBe('pending');
        expect(req.id).not.toMatch(/^-/);
        const review = await cli('review', 'show', req.id);
        expect(review.confirmation).not.toMatch(/^-/);
        await cli('review', 'approve', req.id, '--confirm', review.confirmation);
      };
      const start = await op('plan.advanced.confirm.request', {
        planId,
        planNodeIds: [nodeId],
        expectedSeq: draft.revision.seq,
        operationId: 'start',
      });
      expect((await read()).status).toBe('draft');
      await approve(start);
      await expect.poll(async () => (await read()).phase, { timeout: 10000 }).toBe('waiting');
      const { seq } = await op('plan.get', { planId });
      await approve(
        await op('plan.wish.control.request', {
          operationId: 'pause',
          planId,
          planNodeId: nodeId,
          expectedSeq: seq,
          control: { action: 'pause' },
        }),
      );
      expect((await read()).phase).toBe('paused');
    },
    45000,
  );
  it('[CMD-O10] [CMD-O14] reviews a request independently and exports a plan without Web', async () => {
    const sb = createTestSandbox({ channel: 'test', fakeEngines: true });
    sandboxes.push(sb);
    sb.spawnServer();
    await waitForServer(sb.home);
    const cli = async (...args: string[]) => {
      const r = await sb.spawnCli([...args, '--json']).wait();
      expect(r.code, r.stdout + r.stderr).toBe(0);
      return JSON.parse(r.stdout).data;
    };
    await cli('workspace', 'register', 'demo', '--path', sb.createPlainDir('demo'));
    const op = (name: string, p: Record<string, unknown>) =>
      cli('op', name, '--workspace', 'demo', '--packs', 'draft,review', '--input', JSON.stringify(p));
    const created = await op('plan.create', { operationId: 'new', title: '评审', goal: '演示' });
    const planId = created.target.planId;
    const req = await op('plan.assist.set.request', {
      operationId: 'change',
      planId,
      expectedSeq: created.revision.seq,
      branchAssist: 'off',
    });
    expect(req.status).toBe('pending');
    expect(req.confirmation).toBeUndefined();
    const review = await cli('review', 'show', req.id);
    expect(review.command.type).toBe('plan.set_assist');
    await cli('review', 'approve', req.id, '--confirm', review.confirmation);
    expect(await op('observe.review.get', { operationId: 'change' })).toMatchObject({ status: 'approved' });
    expect(await cli('operator', 'plan.inspect', '--input', JSON.stringify({ planId }))).toMatchObject({
      branchAssist: 'off',
    });
    const file = await cli('operator', 'plan.export', '--input', JSON.stringify({ id: planId }));
    expect(file.data).toBeTruthy();
    const imported = await cli(
      'operator',
      'plan.import',
      '--input',
      JSON.stringify({ data: file.data, digest: file.digest }),
      '--confirm',
      'plan.import',
    );
    expect(imported.id).toBeTruthy();
  }, 45000);
  it('[CMD-O09] scopes session creation, sending and final reply access to a standalone chat', async () => {
    const sb = createTestSandbox({ channel: 'test', fakeEngines: true });
    sandboxes.push(sb);
    mkdirSync(join(sb.home, 'config', 'agents'), { recursive: true });
    writeFileSync(
      join(sb.home, 'config', 'agents', 'coder.md'),
      '---\nschemaVersion: 1\nname: Custom Coder\nengine: codex\npermission: auto\n---\nWrite clean code.\n',
      'utf8',
    );
    sb.spawnServer();
    const info = await waitForServer(sb.home);
    const client = new RemoteStudioClient({ baseUrl: `http://${info.host}:${info.port}`, token: info.token });
    try {
      const path = sb.createPlainDir('chat-project');
      const reg = await sb.spawnCli(['workspace', 'register', 'chat', '--path', path, '--json']).wait();
      expect(reg.code, reg.stderr).toBe(0);
      const session = await client.openOperations('chat', ['session']);
      const results = await client.openOperations('chat', ['results']);
      if (!session.ok || !results.ok) throw Error('未能授权');
      const created = await client.operate<{ target: { runId: string }; revision: { seq: number } }>(
        session.value.token,
        'run.create',
        { operationId: 'chat', agentId: 'coder' },
      );
      if (!created.ok) throw Error(JSON.stringify(created.error));
      const { runId } = created.value.target;
      const sent = await client.operate(session.value.token, 'run.send', {
        operationId: 'hello',
        runId,
        text: 'hello',
        expectedSeq: created.value.revision.seq,
      });
      expect(sent).toMatchObject({ ok: true });
      await expect
        .poll(
          async () => {
            const state = await client.operate<{ turns: { turnId: string; status: string }[] }>(
              session.value.token,
              'run.get',
              { runId },
            );
            if (!state.ok || state.value.turns[0]?.status !== 'completed') return undefined;
            const input = { runId, turnId: state.value.turns[0].turnId };
            const denied = await client.operate(session.value.token, 'run.reply.get', input);
            const reply = await client.operate(results.value.token, 'run.reply.get', input);
            return { denied: !denied.ok, reply };
          },
          { timeout: 10000, interval: 100 },
        )
        .toMatchObject({
          denied: true,
          reply: { ok: true, value: { status: 'completed', text: expect.stringMatching(/./) } },
        });
    } finally {
      client.dispose();
    }
  });
  it('[GIT-Q06] enforces exit codes, external lease lifetime, config optimistic lock, IM channels diagnostic, and credential guardrails', async () => {
    const sb = createTestSandbox({ channel: 'test', fakeEngines: true });
    sandboxes.push(sb);

    const noSrv = await sb.spawnCli(['work', 'list', '--json']).wait();
    expect(noSrv.code).toBe(3);

    const badCmd = await sb.spawnCli(['unknown-cmd', '--json']).wait();
    expect(badCmd.code).toBe(2);

    const srv = sb.spawnServer();
    await waitForServer(sb.home);

    const lease = await sb.spawnCli(['locks', 'acquire', 'cli-lifetime', '--ttl', '10000', '--json']).wait();
    expect(lease.code).toBe(0);
    const acquired = JSON.parse(lease.stdout).data as {
      granted: boolean;
      leaseToken: string;
      bucket: string;
    };
    expect(acquired.granted).toBe(true);
    // The acquiring CLI has exited. Let the periodic sweep observe that before checking the holder.
    await new Promise((resolve) => setTimeout(resolve, 1200));
    const listed = await sb.spawnCli(['locks', 'list', '--json']).wait();
    expect(listed.code).toBe(0);
    expect(JSON.parse(listed.stdout).data.buckets[acquired.bucket].holders).toHaveLength(1);
    expect((await sb.spawnCli(['locks', 'release', acquired.leaseToken, '--json']).wait()).code).toBe(0);

    const engRes = await sb.spawnCli(['engine', 'probe', '--json']).wait();
    expect(engRes.code).toBe(0);
    const engines = (
      JSON.parse(engRes.stdout) as { ok: boolean; data: readonly { id: string; available: boolean }[] }
    ).data;
    expect(engines.some((e) => e.id === 'codex' && e.available)).toBe(true);
    expect(engines.some((e) => e.id === 'agy' && e.available)).toBe(true);

    const agyModelsRes = await sb.spawnCli(['engine', 'models', 'agy', '--refresh', '--json']).wait();
    expect(agyModelsRes.code).toBe(0);
    const agyModelsPayload = JSON.parse(agyModelsRes.stdout) as {
      ok: boolean;
      data: {
        readonly engine: string;
        readonly models: readonly string[];
        readonly modelOptions: readonly { readonly id: string; readonly label: string }[];
      };
    };
    expect(agyModelsPayload.data.engine).toBe('agy');
    expect(agyModelsPayload.data.models).toContain('claude-sonnet-4-5');
    expect(agyModelsPayload.data.modelOptions.some((m) => m.label === 'Claude Sonnet 4.5')).toBe(true);

    const codexModelsRes = await sb.spawnCli(['engine', 'models', 'codex', '--refresh', '--json']).wait();
    expect(codexModelsRes.code).toBe(0);
    expect(JSON.parse(codexModelsRes.stdout)).toMatchObject({
      ok: true,
      data: {
        engine: 'codex',
        models: ['codex-fast', 'codex-default'],
        defaultModel: 'codex-default',
      },
    });

    const cursorAuthRes = await sb.spawnCli(['engine', 'auth', 'cursor', '--refresh', '--json']).wait();
    expect(cursorAuthRes.code).toBe(0);
    const cursorAuth = JSON.parse(cursorAuthRes.stdout) as {
      ok: boolean;
      data: { readonly loggedIn: boolean; readonly account: string };
    };
    expect(cursorAuth.data.loggedIn).toBe(true);
    expect(cursorAuth.data.account).toBe('fake@cursor.test');

    const codexLogoutRes = await sb.spawnCli(['engine', 'logout', 'codex', '--json']).wait();
    expect(codexLogoutRes.code).toBe(0);

    const conflictRes = await sb
      .spawnCli([
        'config',
        'put',
        'settings',
        'settings',
        '--content',
        '{}',
        '--if-match',
        'stale-etag',
        '--json',
      ])
      .wait();
    expect(conflictRes.code).toBe(4);
    expect(JSON.parse(conflictRes.stdout).error.code).toBe('CONFIG_CONFLICT');

    const imSettingsFile = join(sb.root, 'settings-im.json');
    writeFileSync(
      imSettingsFile,
      JSON.stringify({ schemaVersion: 1, channels: [{ kind: 'feishu', appId: 'x' }] }),
      'utf8',
    );
    const putIm = await sb
      .spawnCli([
        'config',
        'put',
        'settings',
        'settings',
        '--file',
        imSettingsFile,
        '--if-match',
        '*',
        '--json',
      ])
      .wait();
    expect(putIm.code).toBe(0);

    const valIm = await sb.spawnCli(['config', 'validate', 'settings', '--json']).wait();
    expect(valIm.code).toBe(0);
    const diags = (JSON.parse(valIm.stdout) as { data: readonly { code: string }[] }).data;
    expect(diags.some((d) => d.code === 'CONFIG_FEATURE_UNAVAILABLE')).toBe(true);

    const escalated = await sb
      .spawnCli(['server', 'stop', '--json'], {
        env: {
          NAN_STUDIO_TOKEN: 'agent-turn-token',
          NAN_STUDIO_CRED_CHANNEL: 'dev',
        },
      })
      .wait();
    expect(escalated.code).toBe(3);

    const webRes = await sb.spawnCli(['web', '--json']).wait();
    expect(webRes.code).toBe(0);
    expect(JSON.parse(webRes.stdout).data.url).toContain('/auth/redeem?ticket=');

    // Engine alias & default isomorphic CLI + config show agents/<id> + run new --model @fast
    const aliasSet = await sb
      .spawnCli(['engine', 'alias', 'set', 'codex', 'fast', 'gpt-5.4', '--json'])
      .wait();
    expect(aliasSet.code).toBe(0);
    const aliasSetData = JSON.parse(aliasSet.stdout).data as {
      aliases: Record<string, string>;
      resolved: string;
    };
    expect(aliasSetData.aliases['fast']).toBe('gpt-5.4');

    // Reject @a -> @b chaining
    const chainedAlias = await sb
      .spawnCli(['engine', 'alias', 'set', 'codex', 'chain', '@fast', '--json'])
      .wait();
    expect(chainedAlias.code).not.toBe(0);
    expect(JSON.parse(chainedAlias.stdout).error.code).toBe('MODEL_ALIAS_INVALID');

    const defSet = await sb.spawnCli(['engine', 'default', 'codex', '--model', '@fast', '--json']).wait();
    expect(defSet.code).toBe(0);
    const defData = JSON.parse(defSet.stdout).data as {
      raw: string | null;
      resolved: string;
      aliases: Record<string, string>;
    };
    expect(defData.raw).toBe('@fast');
    expect(defData.resolved).toBe('gpt-5.4');
    expect(defData.aliases['fast']).toBe('gpt-5.4');

    // Reject setting default to missing alias
    const badDef = await sb.spawnCli(['engine', 'default', 'codex', '--model', '@missing', '--json']).wait();
    expect(badDef.code).not.toBe(0);
    expect(JSON.parse(badDef.stdout).error.code).toBe('MODEL_ALIAS_NOT_FOUND');

    // Register a custom global agent `coder` (0 builtin agents ship by default)
    mkdirSync(join(sb.home, 'config', 'agents'), { recursive: true });
    writeFileSync(
      join(sb.home, 'config', 'agents', 'coder.md'),
      '---\nschemaVersion: 1\nname: Custom Coder\nengine: codex\npermission: auto\n---\nWrite clean code.\n',
      'utf8',
    );
    await sb.spawnCli(['config', 'reload', '--json']).wait();

    // config show agents/coder answers layer, rawModel, resolvedModel, engineDefault
    const cfgShow = await sb.spawnCli(['config', 'show', 'agents/coder', '--json']).wait();
    expect(cfgShow.code).toBe(0);
    const showData = JSON.parse(cfgShow.stdout).data as {
      layer: string;
      rawModel: string | null;
      resolvedModel: string | null;
      modelAlias: string | null;
      engineDefault: { rawDefaultModel?: string; resolvedDefaultModel: string };
    };
    expect(showData.layer).toBe('global');
    expect(showData.rawModel).toBeNull();
    expect(showData.resolvedModel).toBe('gpt-5.4');
    expect(showData.modelAlias).toBe('fast');
    expect(showData.engineDefault.rawDefaultModel).toBe('@fast');
    expect(showData.engineDefault.resolvedDefaultModel).toBe('gpt-5.4');

    // run new --model @fast resolves Turn.model to concrete id
    const wsDir = sb.createPlainDir('cli-run-ws');
    const regWs = await sb.spawnCli(['workspace', 'register', 'cli-ws', '--path', wsDir, '--json']).wait();
    expect(regWs.code).toBe(0);

    const runNew = await sb
      .spawnCli(['run', 'new', '--agent', 'coder', '--workspace', 'cli-ws', '--model', '@fast', '--json'])
      .wait();
    expect(runNew.code).toBe(0);
    const runStreamId = (JSON.parse(runNew.stdout).data as { streamId: string }).streamId;
    const createdRunId = runStreamId.replace(/^run:/, '');

    const runSend = await sb
      .spawnCli(['run', 'send', createdRunId, '--text', 'hello alias', '--json'])
      .wait();
    expect(runSend.code).toBe(0);

    const runShow = await sb.spawnCli(['run', 'show', createdRunId, '--json']).wait();
    expect(runShow.code).toBe(0);
    const runState = JSON.parse(runShow.stdout).data as {
      config: { model?: string };
      turns: readonly { model: string }[];
    };
    expect(runState.config.model).toBe('gpt-5.4');
    expect(runState.turns[0]?.model).toBe('gpt-5.4');

    // Engine with no configured defaultModel and no global default falls back to literal "default"
    const runFallback = await sb
      .spawnCli(['run', 'new', '--agent', 'coder', '--workspace', 'cli-ws', '--engine', 'agy', '--json'])
      .wait();
    expect(runFallback.code).toBe(0);
    const fallbackRunId = (JSON.parse(runFallback.stdout).data as { streamId: string }).streamId.replace(
      /^run:/,
      '',
    );
    const sendFallback = await sb
      .spawnCli(['run', 'send', fallbackRunId, '--text', 'hello fallback', '--json'])
      .wait();
    expect(sendFallback.code).toBe(0);
    const showFallback = await sb.spawnCli(['run', 'show', fallbackRunId, '--json']).wait();
    expect(showFallback.code).toBe(0);
    const fallbackState = JSON.parse(showFallback.stdout).data as {
      config: { model?: string };
      turns: readonly { model: string }[];
    };
    expect(fallbackState.config.model).toBe('default');
    expect(fallbackState.turns[0]?.model).toBe('default');

    // CLI run delete removes fallbackRunId
    const runDel = await sb.spawnCli(['run', 'delete', fallbackRunId, '--json']).wait();
    expect(runDel.code).toBe(0);
    const showAfterDel = await sb.spawnCli(['run', 'show', fallbackRunId, '--json']).wait();
    expect(showAfterDel.code).not.toBe(0);

    // Delete alias -> defaultModel stays @fast and reports MODEL_ALIAS_NOT_FOUND
    const aliasRm = await sb.spawnCli(['engine', 'alias', 'rm', 'codex', 'fast', '--json']).wait();
    expect(aliasRm.code).toBe(0);
    const rmData = JSON.parse(aliasRm.stdout).data as {
      raw: string | null;
      error?: { code: string };
    };
    expect(rmData.raw).toBe('@fast');
    expect(rmData.error?.code).toBe('MODEL_ALIAS_NOT_FOUND');

    await srv.kill();
  });
});
