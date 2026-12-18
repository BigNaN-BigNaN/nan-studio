import {
  type CompileEnvReader,
  createStudioEngine,
  type EngineDriver,
  type EngineRegistry,
  type PromptAssembler,
  type TurnCredentialIssuer,
} from '@nan-studio/engine';
import { InMemoryBlobStore, InMemoryEventStore, InMemoryStreamStore } from '@nan-studio/engine/testing';
import type { AgentConfig, EngineStatus, IdKind, IdOf } from '@nan-studio/protocol';
import { asAgentId, asCaseId, asRunId, asWorkspaceId } from '@nan-studio/protocol';
import { describe, expect, it } from 'vitest';
import type { ConfigSnapshot } from '../config/loader.js';
import { DefaultNodeRunner } from '../engines/node-runner.js';
import { DefaultAssistantPlanner, parseAssistantPlan } from './planner.js';

function makeOrchestratorAgent(): AgentConfig {
  return {
    schemaVersion: 1,
    id: asAgentId('orchestrator'),
    name: 'Orchestrator',
    layer: 'builtin',
    engine: 'codex',
    permission: { mode: 'read_only' },
    timeouts: { idleSec: 60, hardSec: 120 },
    persona: 'You are orchestrator.',
    studioAccess: ['config.write:flows'],
    requiredLocks: [],
    assets: { rules: [], skills: [], mcp: [] },
    personaRef: { sha256: '0'.repeat(64), size: 1, mime: 'text/plain' },
  };
}

function makeSnapshot(): ConfigSnapshot {
  const orch = makeOrchestratorAgent();
  const wsId = asWorkspaceId('ws-hub');
  return {
    generation: 1,
    loadedAtMs: 1000,
    settings: {
      schemaVersion: 1,
      timeouts: { idleSec: 1800, hardSec: null },
      engines: {},
      logging: { streamRetentionDays: 14, serverRetentionDays: 14 },
      channels: [],
    },
    settingsEtag: 's1',
    workspaces: [{ id: wsId, title: 'Hub Repo', rootPath: '/injected/ws-hub', isolation: 'worktree' }],
    workspacesById: new Map([
      [wsId, { id: wsId, title: 'Hub Repo', rootPath: '/injected/ws-hub', isolation: 'worktree' }],
    ]),
    workspacesEtag: 'w1',
    agents: [{ id: orch.id, layer: 'builtin', status: 'valid', config: orch, etag: 'a1', diagnostics: [] }],
    agentsById: new Map([
      [
        orch.id,
        { id: orch.id, layer: 'builtin', status: 'valid', config: orch, etag: 'a1', diagnostics: [] },
      ],
    ]),
    flows: [],
    flowsById: new Map(),
    workTypes: [],
    workTypesById: new Map(),
    promptTrees: [],
    promptTreesById: new Map(),
    themes: [],
    themesById: new Map(),
    assets: [],
    assetsByKind: { rules: new Map(), skills: new Map(), prompts: new Map(), mcp: new Map() },
    diagnostics: [],
  };
}

describe('DefaultAssistantPlanner & parseAssistantPlan (M4)', () => {
  it('parses fenced JSON, strips forbidden/invalid steps, and respects branchAssist/joinAssist', () => {
    const raw = [
      'Here is the proposed Case plan:',
      '```json',
      JSON.stringify({
        summary: 'Split backend and UI',
        steps: [
          { kind: 'propose_branch', title: 'Backend API', goal: 'Implement REST', workspaceId: 'ws-hub' },
          { kind: 'propose_join', title: 'Integrate', dependsOn: [] },
          { kind: 'lease.land', leaseId: 'l1' },
          { kind: 'branch_remove', caseNodeId: 'n1' },
          { kind: 'suggest_land', leaseId: 'l1' },
        ],
      }),
      '```',
    ].join('\n');

    const proposePlan = parseAssistantPlan(raw, { branchAssist: 'propose', joinAssist: 'propose' });
    expect(proposePlan.summary).toBe('Split backend and UI');
    expect(proposePlan.steps.map((s) => s.kind)).toEqual(['propose_branch', 'propose_join', 'suggest_land']);

    const offPlan = parseAssistantPlan(raw, { branchAssist: 'off', joinAssist: 'off' });
    expect(offPlan.steps.map((s) => s.kind)).toEqual(['suggest_land']);

    const fallback = parseAssistantPlan('Just plain markdown guidance');
    expect(fallback.steps).toEqual([{ kind: 'reply', markdown: 'Just plain markdown guidance' }]);

    const topoRaw = JSON.stringify({
      summary: 'Topology edit proposals',
      steps: [
        { kind: 'propose_patch_node', caseNodeId: 'n1', title: 'Renamed' },
        { kind: 'propose_remove_node', caseNodeId: 'n2', reason: 'Unused' },
        { kind: 'propose_fork_alternative', caseNodeId: 'n3', title: 'Alt B2', cancelOriginal: true },
        { kind: 'reply', markdown: 'Done' },
      ],
    });
    expect(parseAssistantPlan(topoRaw, { topologyEditAssist: 'off' }).steps.map((s) => s.kind)).toEqual([
      'reply',
    ]);
    expect(parseAssistantPlan(topoRaw, { topologyEditAssist: 'propose' }).steps.map((s) => s.kind)).toEqual([
      'propose_patch_node',
      'propose_remove_node',
      'propose_fork_alternative',
      'reply',
    ]);
  });

  it('executes via formal orchestrator Run(origin=assistant) with injected clock/ids/cwd and emits draft branches', async () => {
    const capturedCwds: string[] = [];
    const capturedSystemPrompts: string[] = [];
    const fakeDriver: EngineDriver = {
      id: 'codex',
      async probe(): Promise<EngineStatus> {
        return {
          id: 'codex',
          available: true,
          models: ['default'],
          capabilities: {
            resume: true,
            permissionModes: ['read_only', 'auto'],
            toolFilter: 'none',
            systemPrompt: 'fold_into_prompt',
            images: 'via_file',
            mcp: 'via_assets_sync',
          },
        };
      },
      async runTurn(req, _signal, _sink, hooks) {
        capturedCwds.push(req.cwd);
        if (req.systemPrompt) capturedSystemPrompts.push(req.systemPrompt);
        hooks.onSession('sess-orch-1');
        return {
          kind: 'completed',
          sessionId: 'sess-orch-1',
          finalText: [
            '```json',
            JSON.stringify({
              summary: 'Propose feature branch',
              steps: [
                { kind: 'propose_branch', title: 'Auth API Draft', goal: 'Add JWT middleware' },
                { kind: 'suggest_land', leaseId: 'lease-x' },
              ],
            }),
            '```',
          ].join('\n'),
          transcript: { turnId: req.turnId, parts: [{ kind: 'text', text: 'ok' }] },
        };
      },
    };

    const snap = makeSnapshot();
    const engines: EngineRegistry = {
      get: (id) => (id === 'codex' ? fakeDriver : undefined),
      list: async () => [await fakeDriver.probe()],
    };
    let seqId = 0;
    const ids = { next: <K extends IdKind>(k: K): IdOf<K> => `${k}_${++seqId}` as IdOf<K> };
    const clock = { nowMs: () => 42_000 };
    const planner = new DefaultAssistantPlanner(() => snap, engines, {
      clock,
      ids,
      defaultCwd: '/injected/fallback-home',
    });

    const blobs = new InMemoryBlobStore();
    const compileEnv: CompileEnvReader = {
      getCompileEnv: () => ({ configGeneration: 1, agents: {}, workspaces: {}, templates: {} }),
      getAgent: (id) => snap.agentsById.get(asAgentId(id))?.config,
      getWorkspace: (id) => snap.workspacesById.get(id),
      getDefaultWorkspaceId: () => asWorkspaceId('ws-hub'),
    };
    const promptAssembler: PromptAssembler = {
      async assemble(req) {
        const ref = await blobs.put(new TextEncoder().encode(req.input.node.name), 'text/plain');
        return { prompt: req.input.node.name, inputRef: ref };
      },
    };
    const credentials: TurnCredentialIssuer = {
      issue: () => ({}),
      revoke: () => {},
    };

    const engine = createStudioEngine({
      eventStore: new InMemoryEventStore(),
      streamStore: new InMemoryStreamStore(),
      blobStore: blobs,
      clock,
      ids,
      timer: { schedule: () => () => {} },
      nodeRunner: new DefaultNodeRunner({ engines, compileEnv, promptAssembler, credentials }),
      engines,
      compileEnv,
      promptAssembler,
      credentials,
      assistantPlanner: planner,
    });

    const caseId = asCaseId('case-orch-1');
    const created = await engine.client.dispatch({
      type: 'case.create',
      caseId,
      scope: { kind: 'workspace', workspaceId: asWorkspaceId('ws-hub') },
      title: 'Auth Case',
      goal: 'Plan auth refactor',
      workTypeId: 'bugfix',
      settings: {
        isolation: 'shared',
        lockPolicy: 'strict',
        requiredLocks: ['build'],
      },
    });
    expect(created.ok).toBe(true);

    const asked = await engine.client.dispatch({
      type: 'case.ask_next',
      caseId,
      prompt: 'Propose next branch',
    });
    expect(asked.ok).toBe(true);

    // Wait for async executeCaseEffect -> formal orchestrator Run -> planner.proposed
    for (let i = 0; i < 40; i++) {
      const c = await engine.client.getCase(caseId);
      if (c.ok && c.value.nodes.some((n) => n.kind === 'work')) break;
      await new Promise((r) => setTimeout(r, 25));
    }

    expect(capturedCwds).toEqual(['/injected/ws-hub']);
    // Even without loaded prompt assets in minimal snapshot, previewPrompt + slots inject Brief & requiredLocks
    expect(capturedSystemPrompts[0]).toContain('Auth Case');
    expect(capturedSystemPrompts[0]).toContain('build');

    const caseRes = await engine.client.getCase(caseId);
    expect(caseRes.ok).toBe(true);
    if (caseRes.ok) {
      const proposed = caseRes.value.nodes.filter((n) => n.kind === 'work');
      expect(proposed).toHaveLength(1);
      expect(proposed[0]!.draft).toBe(true);
      expect(proposed[0]!.title).toBe('Auth API Draft');
    }

    // Formal Run opened with origin.kind === 'assistant'
    const runRes = await engine.client.getRun(asRunId(`assistant_${caseId}`));
    expect(runRes.ok).toBe(true);
    if (runRes.ok) {
      expect(runRes.value.origin).toEqual({
        kind: 'assistant',
        caseId,
        agentId: asAgentId('orchestrator'),
      });
      expect(runRes.value.turns).toHaveLength(1);
      expect(runRes.value.turns[0]!.status).toBe('completed');
      expect(runRes.value.sessionId).toBe('sess-orch-1');
    }
  });

  it('resolves runtime config and runs planner even when config.agents is completely empty', async () => {
    const emptySnap: ConfigSnapshot = {
      ...makeSnapshot(),
      agents: [],
      agentsById: new Map(),
    };
    const fakeDriver: EngineDriver = {
      id: 'codex',
      async probe(): Promise<EngineStatus> {
        return {
          id: 'codex',
          available: true,
          models: ['default'],
          capabilities: {
            resume: true,
            permissionModes: ['read_only', 'auto'],
            toolFilter: 'none',
            systemPrompt: 'fold_into_prompt',
            images: 'via_file',
            mcp: 'via_assets_sync',
          },
        };
      },
      async runTurn(req) {
        return {
          kind: 'completed',
          finalText: 'ok',
          transcript: { turnId: req.turnId, parts: [{ kind: 'text', text: 'ok' }] },
        };
      },
    };
    let seqId = 0;
    const ids = { next: <K extends IdKind>(k: K): IdOf<K> => `${k}_${++seqId}` as IdOf<K> };
    const planner = new DefaultAssistantPlanner(
      () => emptySnap,
      {
        get: (id) => (id === 'codex' ? fakeDriver : undefined),
        list: async () => [await fakeDriver.probe()],
      },
      { clock: { nowMs: () => 1000 }, ids, defaultCwd: '/fallback' },
    );
    const resolved = await planner.resolveRuntimeConfig({ workspaceId: asWorkspaceId('ws-hub') });
    expect(resolved.ok).toBe(true);
    const preview = planner.previewPrompt({
      caseId: 'c-empty',
      prompt: 'preview',
      scope: { kind: 'workspace', workspaceId: asWorkspaceId('ws-hub') },
    });
    expect(preview.systemPrompt).toContain('Hub Repo');
  });

  it('sends 0 extra chars on unchanged continuation turns, injects compact delta only when canvas changes, and stores pure displayPrompt in inputRef', async () => {
    const drivePrompts: string[] = [];
    const fakeDriver: EngineDriver = {
      id: 'codex',
      async probe(): Promise<EngineStatus> {
        return {
          id: 'codex',
          available: true,
          models: ['default'],
          capabilities: {
            resume: true,
            permissionModes: ['read_only', 'auto'],
            toolFilter: 'none',
            systemPrompt: 'fold_into_prompt',
            images: 'via_file',
            mcp: 'via_assets_sync',
          },
        };
      },
      async runTurn(req, _signal, _sink, hooks) {
        drivePrompts.push(req.prompt);
        hooks.onSession(`sess_${req.runId}`);
        return {
          kind: 'completed',
          sessionId: `sess_${req.runId}`,
          finalText: '自然语言讨论回复',
          transcript: { turnId: req.turnId, parts: [{ kind: 'text', text: '自然语言讨论回复' }] },
        };
      },
    };

    const snap = makeSnapshot();
    const engines: EngineRegistry = {
      get: (id) => (id === 'codex' ? fakeDriver : undefined),
      list: async () => [await fakeDriver.probe()],
    };
    let seqId = 0;
    const ids = { next: <K extends IdKind>(k: K): IdOf<K> => `${k}_${++seqId}` as IdOf<K> };
    const clock = { nowMs: () => 50_000 };
    const planner = new DefaultAssistantPlanner(() => snap, engines, {
      clock,
      ids,
      defaultCwd: '/injected/fallback-home',
    });
    const blobs = new InMemoryBlobStore();
    const compileEnv: CompileEnvReader = {
      getCompileEnv: () => ({ configGeneration: 1, agents: {}, workspaces: {}, templates: {} }),
      getAgent: (id) => snap.agentsById.get(asAgentId(id))?.config,
      getWorkspace: (id) => snap.workspacesById.get(id),
      getDefaultWorkspaceId: () => asWorkspaceId('ws-hub'),
    };
    const engine = createStudioEngine({
      eventStore: new InMemoryEventStore(),
      streamStore: new InMemoryStreamStore(),
      blobStore: blobs,
      clock,
      ids,
      timer: { schedule: () => () => {} },
      nodeRunner: new DefaultNodeRunner({
        engines,
        compileEnv,
        promptAssembler: {
          async assemble(req) {
            const ref = await blobs.put(new TextEncoder().encode(req.input.node.name), 'text/plain');
            return { prompt: req.input.node.name, inputRef: ref };
          },
        },
        credentials: { issue: () => ({}), revoke: () => {} },
      }),
      engines,
      compileEnv,
      promptAssembler: {
        async assemble(req) {
          const ref = await blobs.put(new TextEncoder().encode(req.input.node.name), 'text/plain');
          return { prompt: req.input.node.name, inputRef: ref };
        },
      },
      credentials: { issue: () => ({}), revoke: () => {} },
      assistantPlanner: planner,
    });

    const caseId = asCaseId('case-delta-1');
    await engine.client.dispatch({
      type: 'case.create',
      caseId,
      scope: { kind: 'workspace', workspaceId: asWorkspaceId('ws-hub') },
      title: 'UI Plan',
      goal: 'Optimize UI',
    });

    const waitTurns = async (count: number) => {
      for (let i = 0; i < 40; i++) {
        const r = await engine.client.getRun(asRunId(`assistant_${caseId}`));
        if (r.ok && r.value.turns.length === count && r.value.status === 'idle') return r.value;
        await new Promise((res) => setTimeout(res, 15));
      }
      throw new Error(`Timed out waiting for ${count} turns`);
    };

    // Turn 1: pure user prompt (no Context JSON bloat)
    await engine.client.dispatch({ type: 'assistant.chat', caseId, text: '先聊聊怎么分块' });
    await waitTurns(1);
    expect(drivePrompts[0]).toBe('先聊聊怎么分块');

    // Turn 2 (canvas unchanged): 0 extra chars injected!
    await engine.client.dispatch({ type: 'assistant.chat', caseId, text: '把顶栏单独拆一块合理吗' });
    await waitTurns(2);
    expect(drivePrompts[1]).toBe('把顶栏单独拆一块合理吗');

    // External canvas change: human adds a branch node
    await engine.client.dispatch({
      type: 'case.branch_add',
      caseId,
      kind: 'work',
      title: '手拉分支A',
      draft: true,
    });

    // Turn 3 (canvas changed): compact delta prepended to drive.prompt, while inputRef stays pure user text!
    await engine.client.dispatch({ type: 'assistant.chat', caseId, text: '在这个节点后面补个测试分支' });
    const runAfter3 = await waitTurns(3);
    expect(drivePrompts[2]).toContain('[画布最新状态更新]');
    expect(drivePrompts[2]).toContain('手拉分支A');
    expect(drivePrompts[2]).toContain('在这个节点后面补个测试分支');

    const turn3Blob = await blobs.get(runAfter3.turns[2]!.inputRef.sha256);
    expect(new TextDecoder().decode(turn3Blob!)).toBe('在这个节点后面补个测试分支');
  });
});
