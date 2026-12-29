import {
  asAgentId,
  asAgentRef,
  asNodeId,
  asPlanId,
  asRunId,
  asWorkId,
  asWorkspaceId,
  makeAssistantNodeRunId,
  makeError,
  type RunState,
  type WorkState,
  type WorkspaceConfig,
  type WorkspaceId,
} from '@nan-studio/protocol';
import { describe, expect, it } from 'vitest';
import { createStudioEngine } from './factory.js';
import type { BlobStore, EngineDriver, TurnOutcome } from './ports/index.js';
import {
  FakeClock,
  FakeTimer,
  InMemoryBlobStore,
  type InMemoryCompileEnvReader,
  InMemoryEngineRegistry,
  InMemoryEventStore,
  InMemoryStreamStore,
  NoopTurnCredentialIssuer,
  SequentialIds,
  SimplePromptAssembler,
  SimulatedNodeRunner,
} from './testing/index.js';

async function waitUntil<T>(fn: () => Promise<T | undefined>, timeoutMs = 4000): Promise<T> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const val = await fn();
    if (val !== undefined) return val;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error(`waitUntil timed out after ${timeoutMs}ms`);
}

function makeBaseAgent(
  id: string,
  extra?: { readonly requiredLocks?: readonly string[]; readonly mode?: 'auto' | 'ask' },
) {
  return {
    schemaVersion: 1,
    id: asAgentId(id),
    name: id,
    engine: 'codex' as const,
    model: 'gpt-5',
    permission: { mode: extra?.mode ?? ('auto' as const) },
    timeouts: { idleSec: 60, hardSec: null },
    studioAccess: [],
    requiredLocks: extra?.requiredLocks ?? [],
    persona: 'Helpful dev',
    personaRef: { sha256: `p_${id}`, size: 11, mime: 'text/plain' },
    layer: 'builtin' as const,
  };
}

function makeWorkspace(id: string, lockIds: readonly string[] = []): WorkspaceConfig {
  return {
    id: asWorkspaceId(id),
    title: id,
    rootPath: '/repo',
    isolation: 'direct',
    resourceLocksEnabled: lockIds.length > 0,
    resourceLocks: lockIds.map((lid) => ({ id: lid, scope: 'workspace', capacity: 1, enabled: true })),
  };
}

describe('StudioEngineHost stop-turn integration', () => {
  it('[CHAT-T07] stops chat during thinking/stall/tool/permission/lock-wait, preserves partial transcript & sessionId, releases locks, and resumes', async () => {
    const eventStore = new InMemoryEventStore();
    const streamStore = new InMemoryStreamStore();
    const blobStore = new InMemoryBlobStore();
    const clock = new FakeClock(1000);
    const timer = new FakeTimer(true);
    const ids = new SequentialIds();
    const registry = new InMemoryEngineRegistry();

    let callIndex = 0;
    const seenSessions: (string | undefined)[] = [];
    const permissionDecisions: string[] = [];

    const driver: EngineDriver = {
      id: 'codex',
      probe: async () => ({
        id: 'codex',
        available: true,
        models: ['gpt-5'],
        capabilities: {
          resume: true,
          permissionModes: ['read_only', 'auto', 'ask'],
          toolFilter: 'none',
          systemPrompt: 'fold_into_prompt',
          images: 'via_file',
          mcp: 'via_assets_sync',
        },
      }),
      async runTurn(req, signal, sink, hooks): Promise<TurnOutcome> {
        callIndex += 1;
        seenSessions.push(req.session.mode === 'resume' ? req.session.sessionId : undefined);
        const idx = callIndex;
        if (idx === 1) {
          // Thinking + tool execution in-flight + partial text -> aborted
          hooks.onSession('sess_chat_1');
          sink.write('reasoning', '正在分析上下文');
          sink.write('text', '部分回答内容');
          sink.write(
            'tool',
            JSON.stringify({ phase: 'start', id: 't1', name: 'read_file', category: 'look' }),
          );
          return new Promise((resolve) => {
            signal.addEventListener(
              'abort',
              () => {
                resolve({
                  kind: 'aborted',
                  sessionId: 'sess_chat_1',
                  usage: { inputTokens: 10, outputTokens: 4, totalTokens: 14, source: 'reported' },
                  transcript: {
                    turnId: req.turnId,
                    finalText: '部分回答内容',
                    parts: [
                      { kind: 'reasoning', text: '正在分析上下文' },
                      { kind: 'text', text: '部分回答内容' },
                      { kind: 'tool', id: 't1', name: 'read_file', category: 'look', status: 'unknown' },
                    ],
                  },
                });
              },
              { once: true },
            );
          });
        }
        if (idx === 2) {
          // Stall (zero output) -> aborted
          return new Promise((resolve) => {
            signal.addEventListener('abort', () => resolve({ kind: 'aborted' }), { once: true });
          });
        }
        if (idx === 3) {
          // Waiting for permission -> aborted
          const perm = hooks.requestPermission!({
            requestId: 'perm_req_1' as never,
            tool: 'edit_file',
            category: 'edit',
            summary: '修改 foo.ts',
          });
          const decision = await perm;
          permissionDecisions.push(decision);
          return {
            kind: 'aborted',
            transcript: {
              turnId: req.turnId,
              parts: [{ kind: 'reasoning', text: '准备修改文件' }],
            },
          };
        }
        if (idx === 4) {
          // Resume succeeds after stops
          return {
            kind: 'completed',
            finalText: '续聊成功完成',
            sessionId: 'sess_chat_1',
            transcript: { turnId: req.turnId, parts: [{ kind: 'text', text: '续聊成功完成' }] },
          };
        }
        // idx === 5: Lock holder
        return new Promise((resolve) => {
          signal.addEventListener('abort', () => resolve({ kind: 'aborted' }), { once: true });
        });
      },
    };
    registry.register(driver);

    const devAgent = makeBaseAgent('developer', { mode: 'ask' });
    const lockAgent = makeBaseAgent('locked_dev', { requiredLocks: ['db_mig'], mode: 'ask' });
    const ws = makeWorkspace('ws1', ['db_mig']);
    const compileEnv: InMemoryCompileEnvReader = {
      getCompileEnv: () => ({
        configGeneration: 1,
        agents: {
          developer: { id: asAgentRef('developer'), status: 'valid', engine: 'codex', model: 'gpt-5' },
          locked_dev: { id: asAgentRef('locked_dev'), status: 'valid', engine: 'codex', model: 'gpt-5' },
        },
        workspaces: { [ws.id]: ws },
      }),
      getAgent: (id: string) => (id === 'developer' ? devAgent : id === 'locked_dev' ? lockAgent : undefined),
      getWorkspace: (id: WorkspaceId) => (id === ws.id ? ws : undefined),
      getDefaultWorkspaceId: () => ws.id,
    } as unknown as InMemoryCompileEnvReader;

    const engine = createStudioEngine({
      eventStore,
      streamStore,
      blobStore,
      clock,
      ids,
      timer,
      nodeRunner: new SimulatedNodeRunner(timer, {}),
      engines: registry,
      compileEnv,
      promptAssembler: new SimplePromptAssembler(blobStore),
      credentials: new NoopTurnCredentialIssuer(),
    });

    {
      const runId = asRunId('r_chat_stop');
      expect(
        (
          await engine.client.dispatch({
            type: 'run.create',
            runId,
            agentId: asAgentId('developer'),
            workspaceId: ws.id,
          })
        ).ok,
      ).toBe(true);

      // Turn 1: thinking + partial text + tool in-flight -> stop
      expect((await engine.client.dispatch({ type: 'run.send', runId, text: '第一轮' })).ok).toBe(true);
      try {
        await waitUntil(async () => {
          const r = await engine.client.getRun!(runId);
          return r.ok && r.value.sessionId === 'sess_chat_1' ? r.value : undefined;
        });
      } catch (e) {
        const r = await engine.client.getRun!(runId);
        throw new Error(`${String(e)} | run=${JSON.stringify(r)} | calls=${callIndex}`);
      }
      const t1 = (await engine.client.getRun!(runId)).ok
        ? ((await engine.client.getRun!(runId)) as { ok: true; value: RunState }).value.activeTurnId!
        : ('' as never);
      expect(
        (await engine.client.dispatch({ type: 'run.abort', runId, turnId: t1, reason: '停止第一轮' })).ok,
      ).toBe(true);
      const after1 = await waitUntil(async () => {
        const r = await engine.client.getRun!(runId);
        return r.ok && r.value.status === 'idle' && r.value.turns[0]?.status === 'aborted'
          ? r.value
          : undefined;
      });
      expect(after1.sessionId).toBe('sess_chat_1');
      expect(after1.turns[0]?.transcriptRef).toBeDefined();
      const trBytes = await blobStore.get(after1.turns[0]!.transcriptRef!.sha256);
      expect(trBytes).not.toBeNull();
      const tr1 = JSON.parse(new TextDecoder().decode(trBytes!)) as import('@nan-studio/protocol').Transcript;
      expect(tr1.parts.some((p) => p.kind === 'reasoning')).toBe(true);
      expect(tr1.parts.some((p) => p.kind === 'text' && p.text.includes('部分回答内容'))).toBe(true);
      expect(tr1.parts.some((p) => p.kind === 'tool' && p.name === 'read_file')).toBe(true);

      // Turn 2: stall with zero output -> stop
      expect((await engine.client.dispatch({ type: 'run.send', runId, text: '第二轮卡死' })).ok).toBe(true);
      const run2 = await waitUntil(async () => {
        const r = await engine.client.getRun!(runId);
        return r.ok && r.value.status === 'running' && r.value.turns.length === 2 ? r.value : undefined;
      });
      expect(
        (await engine.client.dispatch({ type: 'run.abort', runId, turnId: run2.activeTurnId! })).ok,
      ).toBe(true);
      const after2 = await waitUntil(async () => {
        const r = await engine.client.getRun!(runId);
        return r.ok && r.value.status === 'idle' && r.value.turns[1]?.status === 'aborted'
          ? r.value
          : undefined;
      });
      expect(after2.sessionId).toBe('sess_chat_1');

      // Turn 3: awaiting permission -> stop unblocks permission and rejects stale permission.decide
      expect((await engine.client.dispatch({ type: 'run.send', runId, text: '第三轮审批' })).ok).toBe(true);
      const run3 = await waitUntil(async () => {
        const r = await engine.client.getRun!(runId);
        return r.ok && r.value.status === 'awaiting_permission' ? r.value : undefined;
      });
      const reqId3 = run3.pendingPermission!.requestId;
      expect(
        (await engine.client.dispatch({ type: 'run.abort', runId, turnId: run3.activeTurnId! })).ok,
      ).toBe(true);
      const staleDecide = await engine.client.dispatch({
        type: 'permission.decide',
        runId,
        requestId: reqId3,
        decision: 'allow',
      });
      expect(staleDecide.ok).toBe(false);
      await waitUntil(async () => {
        const r = await engine.client.getRun!(runId);
        return r.ok && r.value.status === 'idle' && r.value.turns[2]?.status === 'aborted'
          ? r.value
          : undefined;
      });
      expect(permissionDecisions).toEqual(['deny']);

      // Turn 4: follow-up chat resumes sess_chat_1 cleanly
      expect((await engine.client.dispatch({ type: 'run.send', runId, text: '第四轮续聊' })).ok).toBe(true);
      const after4 = await waitUntil(async () => {
        const r = await engine.client.getRun!(runId);
        return r.ok && r.value.status === 'idle' && r.value.turns[3]?.status === 'completed'
          ? r.value
          : undefined;
      });
      expect(seenSessions[3]).toBe('sess_chat_1');
      expect(after4.turns[3]?.summary).toBe('续聊成功完成');

      // Turn 5 + Lock Wait: stop queued run waiting for lock and stop holder -> lock snapshot clean
      const lockHolderRun = asRunId('r_lock_holder');
      const lockWaiterRun = asRunId('r_lock_waiter');
      await engine.client.dispatch({
        type: 'run.create',
        runId: lockHolderRun,
        agentId: asAgentId('locked_dev'),
        workspaceId: ws.id,
      });
      await engine.client.dispatch({
        type: 'run.create',
        runId: lockWaiterRun,
        agentId: asAgentId('locked_dev'),
        workspaceId: ws.id,
      });
      await engine.client.dispatch({ type: 'run.send', runId: lockHolderRun, text: 'hold lock' });
      await waitUntil(async () => {
        const snap = engine.host.getLocks();
        return Object.values(snap.buckets).some((b) => b.holders.length > 0) ? snap : undefined;
      });
      await engine.client.dispatch({ type: 'run.send', runId: lockWaiterRun, text: 'wait lock' });
      const waitingState = await waitUntil(async () => {
        const r = await engine.client.getRun!(lockWaiterRun);
        return r.ok && r.value.lockWait ? r.value : undefined;
      });
      expect(
        (
          await engine.client.dispatch({
            type: 'run.abort',
            runId: lockWaiterRun,
            turnId: waitingState.activeTurnId!,
          })
        ).ok,
      ).toBe(true);
      await waitUntil(async () => {
        const r = await engine.client.getRun!(lockWaiterRun);
        return r.ok && r.value.status === 'idle' && r.value.turns[0]?.status === 'aborted'
          ? r.value
          : undefined;
      });
      await engine.client.dispatch({ type: 'run.abort', runId: lockHolderRun });
      await waitUntil(async () => {
        const snap = engine.host.getLocks();
        return Object.values(snap.buckets).every((b) => b.holders.length === 0 && b.waiters.length === 0)
          ? snap
          : undefined;
      });
    }
  });

  it('[PLAN-A08] stops root assistant, node assistant, and retry-gap assistant without cancelling plan or creating drafts, and continues with preserved session', async () => {
    const eventStore = new InMemoryEventStore();
    const streamStore = new InMemoryStreamStore();
    const blobStore = new InMemoryBlobStore();
    const clock = new FakeClock(1000);
    const timer = new FakeTimer(true);
    const ids = new SequentialIds();
    const registry = new InMemoryEngineRegistry();

    let turnCounter = 0;
    const seenResumes: (string | undefined)[] = [];
    registry.register({
      id: 'codex',
      probe: async () => ({
        id: 'codex',
        available: true,
        models: ['gpt-5'],
        capabilities: {
          resume: true,
          permissionModes: ['read_only', 'auto'],
          toolFilter: 'none',
          systemPrompt: 'fold_into_prompt',
          images: 'via_file',
          mcp: 'via_assets_sync',
        },
      }),
      async runTurn(req, signal, sink, hooks): Promise<TurnOutcome> {
        turnCounter += 1;
        seenResumes.push(req.session.mode === 'resume' ? req.session.sessionId : undefined);
        if (turnCounter === 1) {
          hooks.onSession('asst_sess_root');
          sink.write('text', '部分思考与规划输出');
          return new Promise((resolve) => {
            signal.addEventListener(
              'abort',
              () =>
                resolve({
                  kind: 'aborted',
                  sessionId: 'asst_sess_root',
                  transcript: {
                    turnId: req.turnId,
                    finalText: '部分思考与规划输出',
                    parts: [{ kind: 'text', text: '部分思考与规划输出' }],
                  },
                }),
              { once: true },
            );
          });
        }
        return {
          kind: 'completed',
          finalText: JSON.stringify({
            summary: '回复',
            steps: [{ kind: 'reply', markdown: '续聊回复成功' }],
          }),
          sessionId: 'asst_sess_root',
          transcript: { turnId: req.turnId, parts: [{ kind: 'text', text: '续聊回复成功' }] },
        };
      },
    });

    const devAgent = makeBaseAgent('developer');
    const ws = makeWorkspace('ws1');
    const compileEnv: InMemoryCompileEnvReader = {
      getCompileEnv: () => ({
        configGeneration: 1,
        agents: {
          developer: { id: asAgentRef('developer'), status: 'valid', engine: 'codex', model: 'gpt-5' },
        },
        workspaces: { [ws.id]: ws },
      }),
      getAgent: (id: string) => (id === 'developer' ? devAgent : undefined),
      getWorkspace: (id: WorkspaceId) => (id === ws.id ? ws : undefined),
      getDefaultWorkspaceId: () => ws.id,
    } as unknown as InMemoryCompileEnvReader;

    let proposeCount = 0;
    const engine = createStudioEngine({
      eventStore,
      streamStore,
      blobStore,
      clock,
      ids,
      timer,
      nodeRunner: new SimulatedNodeRunner(timer, {}),
      engines: registry,
      compileEnv,
      promptAssembler: new SimplePromptAssembler(blobStore),
      credentials: new NoopTurnCredentialIssuer(),
      assistantPlanner: {
        async propose(ctx, sig) {
          proposeCount += 1;
          const callNo = proposeCount;
          if (callNo === 1) {
            const out = await ctx.executeFormalTurn!(
              {
                cwd: '/repo',
                engine: 'codex',
                model: 'gpt-5',
                prompt: ctx.prompt,
                permission: { mode: 'read_only' },
                timeouts: { idleMs: 10000, hardMs: null },
                studioAccess: [],
              },
              sig,
            );
            if (out.kind === 'aborted') {
              return { ok: false, error: makeError('NODE_ABORTED', '规划已中止') };
            }
            return {
              ok: true,
              value: { summary: 'unexpected', steps: [{ kind: 'reply', markdown: 'unexpected' }] },
            };
          }
          if (callNo === 2) {
            // Simulate retry/correction gap or stall before formal turn finishes
            await new Promise((resolve) => {
              sig.addEventListener('abort', () => resolve(undefined), { once: true });
            });
            return { ok: false, error: makeError('NODE_ABORTED', '规划已中止') };
          }
          const out = await ctx.executeFormalTurn!(
            {
              cwd: '/repo',
              engine: 'codex',
              model: 'gpt-5',
              prompt: ctx.prompt,
              permission: { mode: 'read_only' },
              timeouts: { idleMs: 10000, hardMs: null },
              studioAccess: [],
            },
            sig,
          );
          if (out.kind !== 'completed') {
            return { ok: false, error: makeError('NODE_ABORTED', 'aborted') };
          }
          return {
            ok: true,
            value: { summary: '继续回复', steps: [{ kind: 'reply', markdown: '继续回复成功' }] },
          };
        },
      },
    });

    {
      const planId = asPlanId('plan_asst_stop');
      expect(
        (
          await engine.client.dispatch({
            type: 'plan.create',
            planId,
            scope: { kind: 'workspace', workspaceId: ws.id },
            title: 'Stop Assistant',
            goal: 'Verify assistant.abort',
          })
        ).ok,
      ).toBe(true);
      const initPlan = (
        (await engine.client.getPlan!(planId)) as {
          ok: true;
          value: import('@nan-studio/protocol').PlanState;
        }
      ).value;
      expect(initPlan.nodes).toEqual([]);
      await engine.client.dispatch({
        type: 'plan.branch_add',
        planId,
        kind: 'planner',
        title: '规划子节点',
        agentId: devAgent.id,
        draft: false,
      });
      const withPlanner = (
        (await engine.client.getPlan!(planId)) as {
          ok: true;
          value: import('@nan-studio/protocol').PlanState;
        }
      ).value;
      const plannerNode = withPlanner.nodes.find((n) => n.kind === 'planner')!;

      // 1. Root assistant running formal turn -> stop via assistant.abort
      await engine.client.dispatch({ type: 'assistant.chat', planId, text: '先拆分三个分支' });
      const rootRunId = makeAssistantNodeRunId(planId, undefined, undefined);
      const rootRunningPlan = await waitUntil(async () => {
        const p = await engine.client.getPlan!(planId);
        const r = await engine.client.getRun!(rootRunId);
        if (
          p.ok &&
          p.value.assistantRequests?.[rootRunId]?.status === 'running' &&
          r.ok &&
          r.value.sessionId === 'asst_sess_root'
        ) {
          return p.value;
        }
        return undefined;
      });
      const rootSeq = rootRunningPlan.assistantRequests![rootRunId]!.requestSeq;
      expect(rootRunningPlan.plannerProgressByAnchor?.['root']?.kind).toBe('planning');
      expect(
        (await engine.client.dispatch({ type: 'assistant.abort', planId, requestSeq: rootSeq })).ok,
      ).toBe(true);
      const rootAbortedPlan = await waitUntil(async () => {
        const p = await engine.client.getPlan!(planId);
        return p.ok && p.value.assistantRequests?.[rootRunId]?.status === 'aborted' ? p.value : undefined;
      });
      expect(rootAbortedPlan.status).toBe('active');
      expect(rootAbortedPlan.nodes.length).toBe(1);
      expect(rootAbortedPlan.pendingMaterialDrafts ?? []).toEqual([]);
      expect(rootAbortedPlan.plannerProgressByAnchor?.['root']).toBeUndefined();
      expect(rootAbortedPlan.timeline.some((e) => e.kind === 'note' && e.validationError)).toBe(false);

      // Verify assistant run preserved partial transcript & sessionId
      const rootRun = await waitUntil(async () => {
        const r = await engine.client.getRun!(rootRunId);
        return r.ok && r.value.status === 'idle' && r.value.turns[0]?.status === 'aborted'
          ? r.value
          : undefined;
      });
      expect(rootRun.sessionId).toBe('asst_sess_root');

      // 2. Anchored planner node running -> stop via assistant.abort -> planner node restored from running to pending
      await engine.client.dispatch({
        type: 'assistant.chat',
        planId,
        anchorNodeId: plannerNode.id,
        intent: 'task',
        text: '细化子节点',
      });
      const nodeRunId = makeAssistantNodeRunId(planId, plannerNode.id, undefined);
      const nodeRunningPlan = await waitUntil(async () => {
        const p = await engine.client.getPlan!(planId);
        return p.ok &&
          p.value.assistantRequests?.[nodeRunId]?.status === 'running' &&
          p.value.nodes.find((n) => n.id === plannerNode.id)?.status === 'running'
          ? p.value
          : undefined;
      });
      const nodeSeq = nodeRunningPlan.assistantRequests![nodeRunId]!.requestSeq;
      expect(
        (
          await engine.client.dispatch({
            type: 'assistant.abort',
            planId,
            anchorNodeId: plannerNode.id,
            requestSeq: nodeSeq,
          })
        ).ok,
      ).toBe(true);
      const nodeAbortedPlan = await waitUntil(async () => {
        const p = await engine.client.getPlan!(planId);
        return p.ok && p.value.assistantRequests?.[nodeRunId]?.status === 'aborted' ? p.value : undefined;
      });
      expect(nodeAbortedPlan.nodes.find((n) => n.id === plannerNode.id)?.status).toBe('pending');
      expect(nodeAbortedPlan.plannerProgressByAnchor?.[plannerNode.id]).toBeUndefined();
      expect(nodeAbortedPlan.nodes.length).toBe(1);

      // 3. Follow-up root assistant.chat continues cleanly and resumes session
      await engine.client.dispatch({ type: 'assistant.chat', planId, text: '继续刚才的问题' });
      const rootDonePlan = await waitUntil(async () => {
        const p = await engine.client.getPlan!(planId);
        return p.ok &&
          p.value.timeline.some((e) => e.kind === 'note' && e.by === 'assistant' && e.text === '继续回复成功')
          ? p.value
          : undefined;
      });
      expect(rootDonePlan.assistantRequests?.[rootRunId]).toBeUndefined();
      expect(rootDonePlan.plannerProgressByAnchor?.['root']).toBeUndefined();
      expect(seenResumes[1]).toBe('asst_sess_root');
    }
  });

  it('[PLAN-B18] stops lite-flow work node via run.abort, preserves context for continuation, does not cancel work/plan or trigger downstream', async () => {
    const eventStore = new InMemoryEventStore();
    const streamStore = new InMemoryStreamStore();
    const blobStore = new InMemoryBlobStore();
    const clock = new FakeClock(1000);
    const timer = new FakeTimer(true);
    const ids = new SequentialIds();
    const registry = new InMemoryEngineRegistry();

    let workTurnCount = 0;
    registry.register({
      id: 'codex',
      probe: async () => ({
        id: 'codex',
        available: true,
        models: ['gpt-5'],
        capabilities: {
          resume: true,
          permissionModes: ['read_only', 'auto'],
          toolFilter: 'none',
          systemPrompt: 'fold_into_prompt',
          images: 'via_file',
          mcp: 'via_assets_sync',
        },
      }),
      async runTurn(req, signal, sink, hooks): Promise<TurnOutcome> {
        workTurnCount += 1;
        if (workTurnCount === 1) {
          hooks.onSession('work_sess_1');
          sink.write('text', '工作阶段部分输出');
          return new Promise((resolve) => {
            signal.addEventListener(
              'abort',
              () =>
                resolve({
                  kind: 'aborted',
                  sessionId: 'work_sess_1',
                  transcript: {
                    turnId: req.turnId,
                    finalText: '工作阶段部分输出',
                    parts: [{ kind: 'text', text: '工作阶段部分输出' }],
                  },
                }),
              { once: true },
            );
          });
        }
        return {
          kind: 'completed',
          finalText: '续聊后阶段交付完成',
          sessionId: 'work_sess_1',
          transcript: { turnId: req.turnId, parts: [{ kind: 'text', text: '续聊后阶段交付完成' }] },
        };
      },
    });

    const devAgent = makeBaseAgent('developer');
    const ws = makeWorkspace('ws1');
    const compileEnv: InMemoryCompileEnvReader = {
      getCompileEnv: () => ({
        configGeneration: 1,
        agents: {
          developer: { id: asAgentRef('developer'), status: 'valid', engine: 'codex', model: 'gpt-5' },
        },
        workspaces: { [ws.id]: ws },
      }),
      getAgent: (id: string) => (id === 'developer' ? devAgent : undefined),
      getWorkspace: (id: WorkspaceId) => (id === ws.id ? ws : undefined),
      getDefaultWorkspaceId: () => ws.id,
    } as unknown as InMemoryCompileEnvReader;

    const engine = createStudioEngine({
      eventStore,
      streamStore,
      blobStore,
      clock,
      ids,
      timer,
      nodeRunner: new SimulatedNodeRunner(timer, {}),
      engines: registry,
      compileEnv,
      promptAssembler: new SimplePromptAssembler(blobStore),
      credentials: new NoopTurnCredentialIssuer(),
    });

    {
      const workId = asWorkId('w_stop_flow');
      const createWorkRes = await engine.client.dispatch({
        type: 'work.create',
        workId,
        title: 'Stop Work Turn',
        goal: 'Verify work node stop',
        workspaceId: ws.id,
        source: {
          kind: 'linear',
          steps: [
            {
              kind: 'task',
              id: asNodeId('step_1'),
              name: 'Step 1',
              mode: 'auto',
              executor: { kind: 'agent', agentRef: asAgentRef('developer'), prompt: { template: 'run' } },
            },
            {
              kind: 'task',
              id: asNodeId('step_2'),
              name: 'Step 2',
              mode: 'auto',
              executor: { kind: 'simulated' },
            },
          ],
        },
      });
      expect(createWorkRes).toEqual({ ok: true, value: expect.anything() });
      expect((await engine.client.dispatch({ type: 'work.start', workId })).ok).toBe(true);

      const runningWork: WorkState = await waitUntil(async () => {
        const w = await engine.client.getWork(workId);
        const s1 = w.ok ? w.value.nodes[asNodeId('step_1')] : undefined;
        if (w.ok && s1?.status === 'running' && s1.runId) {
          const r = await engine.client.getRun!(s1.runId);
          if (r.ok && r.value.sessionId === 'work_sess_1') return w.value;
        }
        return undefined;
      });
      const step1Running = runningWork.nodes[asNodeId('step_1')]!;
      if (step1Running.status !== 'running' || !step1Running.runId) return;

      // Stop current turn of step_1 (NOT work.cancel)
      expect(
        (
          await engine.client.dispatch({
            type: 'run.abort',
            runId: step1Running.runId,
            turnId: step1Running.turnId,
          })
        ).ok,
      ).toBe(true);

      const stoppedWork = await waitUntil(async () => {
        const w = await engine.client.getWork(workId);
        return w.ok && w.value.nodes[asNodeId('step_1')]?.status === 'stopped' ? w.value : undefined;
      });
      expect(stoppedWork.status).toBe('running');
      expect(stoppedWork.nodes[asNodeId('step_2')]?.status).toBe('pending');

      // Run stays idle and preserved partial transcript + sessionId
      const stepRun = ((await engine.client.getRun!(step1Running.runId)) as { ok: true; value: RunState })
        .value;
      expect(stepRun.status).toBe('idle');
      expect(stepRun.sessionId).toBe('work_sess_1');
      expect(stepRun.turns[0]?.status).toBe('aborted');

      // Continue in the same runId via run.send -> step_1 completes -> step_2 advances & completes work
      expect(
        (
          await engine.client.dispatch({
            type: 'run.send',
            runId: step1Running.runId,
            text: '请继续完成这一步',
          })
        ).ok,
      ).toBe(true);

      const completedWork = await waitUntil(async () => {
        const w = await engine.client.getWork(workId);
        return w.ok && w.value.status === 'completed' ? w.value : undefined;
      });
      expect(completedWork.nodes[asNodeId('step_1')]?.status).toBe('completed');
      expect(completedWork.nodes[asNodeId('step_2')]?.status).toBe('completed');
    }
  });

  it('[PLAN-B18] re-acquires work node locks when continuing a stopped node, releases lock if aborted while queued, and surfaces persistence failure (R-2/R-4)', async () => {
    const eventStore = new InMemoryEventStore();
    const streamStore = new InMemoryStreamStore();
    const baseBlobStore = new InMemoryBlobStore();
    let failBlobPut = false;
    const blobStore: BlobStore = {
      put: async (bytes: Uint8Array, mime: string) => {
        if (failBlobPut) {
          throw new Error('simulated blob store unavailable');
        }
        return baseBlobStore.put(bytes, mime);
      },
      get: (ref) => baseBlobStore.get(ref),
    };
    const clock = new FakeClock(1000);
    const timer = new FakeTimer(true);
    const ids = new SequentialIds();
    const registry = new InMemoryEngineRegistry();

    let driverRunCount = 0;
    registry.register({
      id: 'codex',
      probe: async () => ({
        id: 'codex',
        available: true,
        models: ['gpt-5'],
        capabilities: {
          resume: true,
          permissionModes: ['read_only', 'auto'],
          toolFilter: 'none',
          systemPrompt: 'fold_into_prompt',
          images: 'via_file',
          mcp: 'via_assets_sync',
        },
      }),
      async runTurn(req, signal, sink, hooks): Promise<TurnOutcome> {
        driverRunCount += 1;
        hooks.onSession(`sess_lock_${req.runId}`);
        sink.write('text', `output-${req.prompt}`);
        const shouldHold =
          (req.prompt.includes('Node: Step A') && req.session.mode === 'new') ||
          req.prompt.includes('Node: Step B') ||
          req.prompt.includes('hold');
        if (shouldHold) {
          return new Promise((resolve) => {
            signal.addEventListener(
              'abort',
              () =>
                resolve({
                  kind: 'aborted',
                  sessionId: `sess_lock_${req.runId}`,
                  transcript: { turnId: req.turnId, parts: [{ kind: 'text', text: 'stopped part' }] },
                }),
              { once: true },
            );
          });
        }
        return {
          kind: 'completed',
          finalText: 'resumed done',
          sessionId: `sess_lock_${req.runId}`,
          transcript: { turnId: req.turnId, parts: [{ kind: 'text', text: 'resumed done' }] },
        };
      },
    });

    const devAgent = makeBaseAgent('developer');
    const ws = makeWorkspace('ws1', ['db']);
    const compileEnv: InMemoryCompileEnvReader = {
      getCompileEnv: () => ({
        configGeneration: 1,
        agents: {
          developer: { id: asAgentRef('developer'), status: 'valid', engine: 'codex', model: 'gpt-5' },
        },
        workspaces: { [ws.id]: ws },
      }),
      getAgent: (id: string) => (id === 'developer' ? devAgent : undefined),
      getWorkspace: (id: WorkspaceId) => (id === ws.id ? ws : undefined),
      getDefaultWorkspaceId: () => ws.id,
    } as unknown as InMemoryCompileEnvReader;

    const engine = createStudioEngine({
      eventStore,
      streamStore,
      blobStore,
      clock,
      ids,
      timer,
      nodeRunner: new SimulatedNodeRunner(timer, {}),
      engines: registry,
      compileEnv,
      promptAssembler: new SimplePromptAssembler(blobStore),
      credentials: new NoopTurnCredentialIssuer(),
    });

    // Work A starts step_a requiring lock 'db', then stops -> releases 'db'
    const workA = asWorkId('w_lock_a');
    expect(
      (
        await engine.client.dispatch({
          type: 'work.create',
          workId: workA,
          title: 'Work A',
          goal: 'A',
          workspaceId: ws.id,
          source: {
            kind: 'linear',
            steps: [
              {
                kind: 'task',
                id: asNodeId('step_a'),
                name: 'Step A',
                workspace: ws.id,
                locks: ['db'],
                executor: {
                  kind: 'agent',
                  agentRef: asAgentRef('developer'),
                  prompt: { template: 'first-stop' },
                },
              },
            ],
          },
        })
      ).ok,
    ).toBe(true);
    expect((await engine.client.dispatch({ type: 'work.start', workId: workA })).ok).toBe(true);
    const aRunning = await waitUntil(async () => {
      const w = await engine.client.getWork(workA);
      if (!w.ok) return undefined;
      const n = w.value.nodes[asNodeId('step_a')];
      if (n?.status !== 'running' || !n.runId || !w.value.heldLocks.length) return undefined;
      // Work marks a step running before the run mailbox has persisted its first turn.
      return engine.host.getRun(n.runId)?.turns.length ? n : undefined;
    });
    if (aRunning.status !== 'running' || !aRunning.runId) return;

    expect(
      (await engine.client.dispatch({ type: 'run.abort', runId: aRunning.runId, turnId: aRunning.turnId }))
        .ok,
    ).toBe(true);
    await waitUntil(async () => {
      const w = await engine.client.getWork(workA);
      return w.ok && w.value.nodes[asNodeId('step_a')]?.status === 'stopped' && w.value.heldLocks.length === 0
        ? w.value
        : undefined;
    });

    // Work B acquires 'db' lock
    const workB = asWorkId('w_lock_b');
    expect(
      (
        await engine.client.dispatch({
          type: 'work.create',
          workId: workB,
          title: 'Work B',
          goal: 'B',
          workspaceId: ws.id,
          source: {
            kind: 'linear',
            steps: [
              {
                kind: 'task',
                id: asNodeId('step_b'),
                name: 'Step B',
                workspace: ws.id,
                locks: ['db'],
                executor: { kind: 'agent', agentRef: asAgentRef('developer'), prompt: { template: 'hold' } },
              },
            ],
          },
        })
      ).ok,
    ).toBe(true);
    expect((await engine.client.dispatch({ type: 'work.start', workId: workB })).ok).toBe(true);
    const bRunning = await waitUntil(async () => {
      const w = await engine.client.getWork(workB);
      if (!w.ok) return undefined;
      const n = w.value.nodes[asNodeId('step_b')];
      if (n?.status !== 'running' || !n.runId || !w.value.heldLocks.length) return undefined;
      return engine.host.getRun(n.runId)?.turns.length ? n : undefined;
    });
    if (bRunning.status !== 'running' || !bRunning.runId) return;

    // Continuing Work A while B holds 'db' queues A without invoking driver yet
    const runsBeforeQueue = driverRunCount;
    expect(
      (await engine.client.dispatch({ type: 'run.send', runId: aRunning.runId, text: 'wait-turn' })).ok,
    ).toBe(true);
    const aQueued = await waitUntil(async () => {
      const w = await engine.client.getWork(workA);
      const n = w.ok ? w.value.nodes[asNodeId('step_a')] : undefined;
      return n?.status === 'queued' ? n : undefined;
    });
    expect(driverRunCount).toBe(runsBeforeQueue);
    expect(aQueued.waitingFor).toEqual([{ kind: 'lock', bucket: 'res:ws1:db' }]);

    // Aborting queued continuation returns A to stopped and cancels queued lock waiter cleanly
    const aWaitRun = ((await engine.client.getRun!(aRunning.runId)) as { ok: true; value: RunState }).value;
    expect(
      (
        await engine.client.dispatch({
          type: 'run.abort',
          runId: aRunning.runId,
          turnId: aWaitRun.activeTurnId!,
        })
      ).ok,
    ).toBe(true);
    await waitUntil(async () => {
      const w = await engine.client.getWork(workA);
      const snap = engine.host.getLocks();
      const dbBucket = snap.buckets['res:ws1:db' as never];
      return w.ok &&
        w.value.nodes[asNodeId('step_a')]?.status === 'stopped' &&
        (dbBucket?.waiters.length ?? 0) === 0
        ? w.value
        : undefined;
    });

    // Re-send continuation on A, then stop B -> A gets lock and completes cleanly
    expect(
      (await engine.client.dispatch({ type: 'run.send', runId: aRunning.runId, text: 'continue-now' })).ok,
    ).toBe(true);
    await waitUntil(async () => {
      const w = await engine.client.getWork(workA);
      return w.ok && w.value.nodes[asNodeId('step_a')]?.status === 'queued' ? w.value : undefined;
    });
    await engine.client.dispatch({ type: 'run.abort', runId: bRunning.runId, turnId: bRunning.turnId });
    await waitUntil(async () => {
      const w = await engine.client.getWork(workA);
      return w.ok && w.value.status === 'completed' ? w.value : undefined;
    });

    // R-4: blobStore.put failure during run.abort surfaces STORE_UNAVAILABLE (not fake aborted)
    const rFailPersist = asRunId('r_persist_fail_int');
    await engine.client.dispatch({
      type: 'run.create',
      runId: rFailPersist,
      agentId: devAgent.id,
      workspaceId: ws.id,
    });
    await engine.client.dispatch({ type: 'run.send', runId: rFailPersist, text: 'hold persist fail' });
    const activeFailRun = await waitUntil(async () => {
      const r = await engine.client.getRun!(rFailPersist);
      return r.ok && r.value.status === 'running' && r.value.sessionId ? r.value : undefined;
    });
    failBlobPut = true;
    await engine.client.dispatch({
      type: 'run.abort',
      runId: rFailPersist,
      turnId: activeFailRun.activeTurnId!,
    });
    const failedPersistRun = await waitUntil(async () => {
      const r = await engine.client.getRun!(rFailPersist);
      return r.ok && r.value.status === 'idle' && r.value.turns[0]?.status !== 'stopping'
        ? r.value
        : undefined;
    });
    const firstTurn = failedPersistRun.turns[0];
    expect(firstTurn?.status).toBe('failed');
    if (firstTurn?.status === 'failed') {
      expect(firstTurn.error?.code).toBe('STORE_UNAVAILABLE');
      expect(firstTurn.logRef).toBeDefined();
    }
  });
});
