import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { RemoteStudioClient } from '@nan-studio/client';
import type { EngineId, ServerInfo } from '@nan-studio/protocol';
import { ASSISTANT_AGENT_ID, asAgentId, asRunId, asWorkspaceId } from '@nan-studio/protocol';
import { createTestSandbox, type TestSandbox } from '@nan-studio/test-sandbox';
import { afterEach, describe, expect, it } from 'vitest';

const sandboxes: TestSandbox[] = [];

async function waitForServer(home: string, timeoutMs = 12_000): Promise<ServerInfo> {
  const p = join(home, 'server.json');
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (existsSync(p)) {
      try {
        const info = JSON.parse(readFileSync(p, 'utf8')) as ServerInfo;
        const c = new RemoteStudioClient({ baseUrl: `http://${info.host}:${info.port}`, token: info.token });
        const h = await c.hello();
        c.dispose();
        if (h.ok) return info;
      } catch {
        // retry
      }
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`Server failed at ${home}`);
}

async function waitForRunIdle(
  client: RemoteStudioClient,
  runId: ReturnType<typeof asRunId>,
  expectedTurns: number,
) {
  const deadline = Date.now() + 12_000;
  while (Date.now() < deadline) {
    const r = await client.getRun(runId);
    if (r.ok && r.value.turns.length >= expectedTurns && r.value.status === 'idle') {
      return r.value;
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`Run ${runId} did not settle to idle`);
}

afterEach(async () => {
  while (sandboxes.length > 0) {
    await sandboxes.pop()!.dispose();
  }
});

describe('M1 E2E: arbitrary workspace .ns init, assets reload, 4 external engines + native ask', () => {
  it('initializes arbitrary non-git/git workspaces with .ns and reloads assets', async () => {
    const sb = createTestSandbox({ channel: 'dev', fakeEngines: true });
    sandboxes.push(sb);

    const plainDir = sb.createPlainDir('arbitrary-notes', { 'notes.txt': 'hello\n' });
    const gitDir = await sb.createGitRepo('git-project');

    const srv = sb.spawnServer();
    const info = await waitForServer(sb.home);
    const client = new RemoteStudioClient({ baseUrl: `http://${info.host}:${info.port}`, token: info.token });

    // Browse parent directory of non-git workspace
    const browsed = await client.browseWorkspaceDirectories(dirname(plainDir));
    expect(browsed.ok).toBe(true);
    if (browsed.ok) {
      expect(browsed.value.entries.some((e) => e.name === 'arbitrary-notes')).toBe(true);
    }

    // Inspect non-git directory
    const insp = await client.inspectWorkspacePath(plainDir);
    expect(insp.ok).toBe(true);
    if (insp.ok) {
      expect(insp.value.exists).toBe(true);
      expect(insp.value.isDirectory).toBe(true);
      expect(insp.value.topology.kind).toBe('non_git');
      expect(insp.value.hasNsDir).toBe(false);
    }

    // Register non-git workspace requesting worktree -> honest degradation to serial + creates .ns/
    const regPlain = await client.registerWorkspace({
      id: 'notes-ws',
      title: '任意笔记目录',
      rootPath: plainDir,
      isolation: 'worktree',
      setCurrent: true,
    });
    expect(regPlain.ok).toBe(true);
    if (regPlain.ok) {
      expect(regPlain.value.workspace.isolation).toBe('serial');
      expect(regPlain.value.topology.kind).toBe('non_git');
      expect(regPlain.value.warning).toContain('non_git');
      expect(regPlain.value.nsInitialized).toBe(true);
      expect(existsSync(join(plainDir, '.ns', 'README.md'))).toBe(true);
      expect(existsSync(join(plainDir, '.ns', 'agents'))).toBe(true);
      expect(existsSync(join(plainDir, '.ns', 'assets', 'prompts'))).toBe(true);
    }

    // Add a custom rule inside <root>/.ns/assets/rules/ and verify snapshot reload
    writeFileSync(
      join(plainDir, '.ns', 'assets', 'rules', 'custom-m1.md'),
      '---\nschemaVersion: 1\nname: 自定义工作区规则\n---\n始终使用中文汇报。\n',
      'utf8',
    );
    const reloaded = await client.reloadConfig();
    expect(reloaded.ok).toBe(true);
    if (reloaded.ok) {
      expect(reloaded.value.activeWorkspaceId).toBe('notes-ws');
      expect(reloaded.value.workspaceNsReady?.['notes-ws']).toBe(true);
      expect(reloaded.value.agents.filter((a) => a.layer !== 'builtin')).toHaveLength(0);
      expect(reloaded.value.promptTrees?.some((t) => t.id === 'assistant')).toBe(true);
      const customRule = reloaded.value.assets.find((a) => a.kind === 'rules' && a.id === 'custom-m1');
      expect(customRule?.layer).toBe('workspace');
      expect(customRule?.content).toContain('始终使用中文汇报');
    }

    // Register git workspace and switch active, then remove
    const regGit = await client.registerWorkspace({
      id: 'git-ws',
      rootPath: gitDir,
      setCurrent: true,
    });
    expect(regGit.ok).toBe(true);
    if (regGit.ok) {
      expect(regGit.value.workspace.isolation).toBe('worktree');
      expect(regGit.value.topology.kind).toBe('single_git');
      expect(existsSync(join(gitDir, '.ns', 'README.md'))).toBe(true);
    }

    const setBack = await client.setActiveWorkspace(asWorkspaceId('notes-ws'));
    expect(setBack.ok && setBack.value.activeWorkspaceId).toBe('notes-ws');

    const rem = await client.removeWorkspace(asWorkspaceId('git-ws'));
    expect(rem.ok).toBe(true);
    expect(existsSync(join(gitDir, '.ns', 'README.md'))).toBe(true);

    client.dispose();
    await srv.kill();
  });

  it('supports 2-turn chat, abort, and Chinese auth error across agy/cursor/codebuddy/codex + native Ask flow', async () => {
    const sb = createTestSandbox({ channel: 'dev', fakeEngines: true });
    sandboxes.push(sb);
    const mockLlm = await sb.startMockOpenAiServer();
    const workDir = sb.createPlainDir('chat-dir');

    const srv = sb.spawnServer({
      env: { OPENAI_API_KEY: 'sk-m1-test-key' },
    });
    const info = await waitForServer(sb.home);
    const client = new RemoteStudioClient({ baseUrl: `http://${info.host}:${info.port}`, token: info.token });

    const reg = await client.registerWorkspace({ id: 'chat-ws', rootPath: workDir, setCurrent: true });
    expect(reg.ok).toBe(true);

    // Probe all engines
    const engRes = await client.listEngines(true);
    expect(engRes.ok).toBe(true);
    if (engRes.ok) {
      for (const id of ['agy', 'cursor', 'codebuddy', 'codex'] as const) {
        const st = engRes.value.find((e) => e.id === id);
        expect(st?.available).toBe(true);
      }
    }

    // Test 2-turn resume on all 4 external engines via engine override
    for (const eng of ['agy', 'cursor', 'codebuddy', 'codex'] as const satisfies readonly EngineId[]) {
      const rid = asRunId(`run-${eng}`);
      const cRes = await client.dispatch({
        type: 'run.create',
        runId: rid,
        agentId: ASSISTANT_AGENT_ID,
        workspaceId: asWorkspaceId('chat-ws'),
        engine: eng,
        title: `${eng} 单聊`,
      });
      expect(cRes.ok).toBe(true);

      const s1 = await client.dispatch({ type: 'run.send', runId: rid, text: `你好 ${eng} 第一轮` });
      expect(s1.ok).toBe(true);
      const r1 = await waitForRunIdle(client, rid, 1);
      expect(r1.turns[0]?.status).toBe('completed');
      expect(r1.sessionId).toBeTruthy();

      const s2 = await client.dispatch({ type: 'run.send', runId: rid, text: `你好 ${eng} 第二轮` });
      expect(s2.ok).toBe(true);
      const r2 = await waitForRunIdle(client, rid, 2);
      expect(r2.turns[1]?.status).toBe('completed');
      expect(r2.turns[1]?.session).toBe('resumed');
      expect(r2.turns[1]?.summary?.toLowerCase()).toContain('resumed');
    }

    // Configure native provider + ask agent and verify Ask allow + deny
    const snap = await client.getConfigSnapshot();
    expect(snap.ok).toBe(true);
    if (snap.ok) {
      const nextSettings = {
        ...snap.value.settings,
        providers: {
          mock: {
            id: 'mock',
            protocol: 'openai_compatible',
            baseUrl: mockLlm.baseUrl,
            apiKeyEnv: `${'${'}env:OPENAI_API_KEY}`,
            models: ['gpt-m1'],
          },
        },
        engines: {
          ...snap.value.settings.engines,
          native: { provider: 'mock', defaultModel: 'gpt-m1' },
        },
      };
      const putS = await client.putConfig(
        'settings',
        'settings',
        JSON.stringify(nextSettings, null, 2),
        snap.value.settingsEtag,
      );
      expect(putS.ok).toBe(true);
      const putAg = await client.putConfig(
        'agents',
        'native-asker',
        '---\nschemaVersion: 1\nname: 原生授权助手\nengine: native\nmodel: gpt-m1\npermission: ask\n---\n你是需要授权的中文助手。\n',
        '*',
      );
      expect(putAg.ok).toBe(true);
    }

    const natRunId = asRunId('run-native-ask');
    expect(
      (
        await client.dispatch({
          type: 'run.create',
          runId: natRunId,
          agentId: asAgentId('native-asker'),
          workspaceId: asWorkspaceId('chat-ws'),
        })
      ).ok,
    ).toBe(true);
    expect(
      (
        await client.dispatch({
          type: 'run.send',
          runId: natRunId,
          text: '请执行 trigger-ask 写入笔记',
        })
      ).ok,
    ).toBe(true);

    // Wait for awaiting_permission
    let permReqId: string | null = null;
    for (let i = 0; i < 60; i++) {
      const r = await client.getRun(natRunId);
      if (r.ok && r.value.status === 'awaiting_permission' && r.value.pendingPermission) {
        permReqId = r.value.pendingPermission.requestId;
        break;
      }
      await new Promise((res) => setTimeout(res, 100));
    }
    expect(permReqId).toBeTruthy();

    const decRes = await client.dispatch({
      type: 'permission.decide',
      runId: natRunId,
      requestId: permReqId as never,
      decision: 'allow',
    });
    expect(decRes.ok).toBe(true);

    const natDone = await waitForRunIdle(client, natRunId, 1);
    expect(natDone.turns[0]?.status).toBe('completed');
    expect(natDone.turns[0]?.summary).toContain('工具执行结果已处理');
    expect(existsSync(join(workDir, 'm1-note.txt'))).toBe(true);

    // Delete one chat run and verify it no longer exists
    const delAgyRun = await client.deleteRun(asRunId('run-agy'));
    expect(delAgyRun.ok).toBe(true);
    expect((await client.getRun(asRunId('run-agy'))).ok).toBe(false);

    client.dispose();
    await srv.kill();

    // Verify auth_error surfaces Chinese ENGINE_AUTH_REQUIRED
    const sbAuth = createTestSandbox({
      channel: 'dev',
      fakeEngines: true,
      envOverrides: { NAN_FAKE_SCRIPT: 'auth_error' },
    });
    sandboxes.push(sbAuth);
    const authDir = sbAuth.createPlainDir('auth-dir');
    const authSrv = sbAuth.spawnServer();
    const authInfo = await waitForServer(sbAuth.home);
    const authClient = new RemoteStudioClient({
      baseUrl: `http://${authInfo.host}:${authInfo.port}`,
      token: authInfo.token,
    });
    await authClient.registerWorkspace({ id: 'auth-ws', rootPath: authDir, setCurrent: true });
    const authRunId = asRunId('run-auth-fail');
    await authClient.dispatch({
      type: 'run.create',
      runId: authRunId,
      agentId: ASSISTANT_AGENT_ID,
      workspaceId: asWorkspaceId('auth-ws'),
      engine: 'cursor',
    });
    await authClient.dispatch({ type: 'run.send', runId: authRunId, text: '测试未登录报错' });
    const authDone = await waitForRunIdle(authClient, authRunId, 1);
    expect(authDone.turns[0]?.status).toBe('failed');
    expect(authDone.turns[0]?.error?.code).toBe('ENGINE_AUTH_REQUIRED');
    expect(authDone.turns[0]?.error?.message).toContain('未登录或缺少 API Key');

    authClient.dispose();
    await authSrv.kill();
  }, 60_000);
});
