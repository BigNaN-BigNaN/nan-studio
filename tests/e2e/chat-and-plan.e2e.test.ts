import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { RemoteStudioClient } from '@nan-studio/client';
import type { ServerInfo } from '@nan-studio/protocol';
import { ASSISTANT_AGENT_ID, asPlanId, asRunId, asWorkspaceId } from '@nan-studio/protocol';
import { createTestSandbox, type TestSandbox } from '@nan-studio/test-sandbox';
import { afterEach, describe, expect, it } from 'vitest';

const sandboxes: TestSandbox[] = [];

async function waitForServer(home: string, timeoutMs = 10_000): Promise<ServerInfo> {
  const p = join(home, 'server.json');
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (existsSync(p)) {
      const info = JSON.parse(readFileSync(p, 'utf8')) as ServerInfo;
      const c = new RemoteStudioClient({ baseUrl: `http://${info.host}:${info.port}`, token: info.token });
      const h = await c.hello();
      c.dispose();
      if (h.ok) return info;
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`Server failed at ${home}`);
}

afterEach(async () => {
  while (sandboxes.length > 0) {
    await sandboxes.pop()!.dispose();
  }
});

describe('T3 E2E: Single-card Chat C0 -> in-place Plan upgrade, topological branches/joins/wait/isolation/assist', () => {
  it('[PLAN-P16] upgrades a Chat Run into a Plan topological tree and exercises draft confirmation, wait feeds, and isolation', async () => {
    const sb = createTestSandbox({ channel: 'test', fakeEngines: true });
    sandboxes.push(sb);

    const repoDir = await sb.createGitRepo('plan-repo');
    const srv = sb.spawnServer();
    const info = await waitForServer(sb.home);
    const client = new RemoteStudioClient({ baseUrl: `http://${info.host}:${info.port}`, token: info.token });

    const snap = await client.getConfigSnapshot();
    expect(snap.ok).toBe(true);
    if (!snap.ok) return;

    const wsId = asWorkspaceId('ws-plan');
    await client.putConfig(
      'workspaces',
      'workspaces',
      JSON.stringify({
        schemaVersion: 1,
        workspaces: [{ id: wsId, title: 'Plan Repo', rootPath: repoDir, isolation: 'worktree' }],
      }),
      snap.value.workspacesEtag,
    );

    // 1. Single-card Chat C0 (run.create -> run.handoff -> plan.claim_handoff)
    const runId = asRunId('chat-c0-run');
    expect(
      (
        await client.dispatch({
          type: 'run.create',
          runId,
          agentId: ASSISTANT_AGENT_ID,
          workspaceId: wsId,
          title: 'Quick Auth Question',
        })
      ).ok,
    ).toBe(true);

    expect((await client.dispatch({ type: 'run.handoff', runId, note: 'Upgrade to plan' })).ok).toBe(true);

    const planId = asPlanId('plan-upgraded-1');
    const claimRes = await client.dispatch({
      type: 'plan.claim_handoff',
      planId,
      runId,
      workspaceId: wsId,
      title: 'Auth Refactor Plan',
      goal: 'Coordinate backend & frontend auth branches',
    });
    expect(claimRes.ok).toBe(true);

    const c0 = await client.getPlan(planId);
    expect(c0.ok).toBe(true);
    if (c0.ok) {
      expect(c0.value.canvasIsolation).toBe('parallel'); // A7 default
      expect(c0.value.branchAssist).toBe('propose');
    }

    // 2. Add draft branch (gray card), patch, confirm, add wait arm & join
    expect(
      (
        await client.dispatch({
          type: 'plan.branch_add',
          planId,
          kind: 'work',
          title: 'Backend JWT Branch',
          draft: true,
        })
      ).ok,
    ).toBe(true);

    expect(
      (
        await client.dispatch({
          type: 'plan.branch_add',
          planId,
          kind: 'wait',
          title: 'Wait for API Key Spec',
          waitReason: 'Human must provide external secret',
        })
      ).ok,
    ).toBe(true);

    const cMid = await client.getPlan(planId);
    expect(cMid.ok).toBe(true);
    if (!cMid.ok) return;
    const draftBranch = cMid.value.nodes.find((n) => n.kind === 'work' && n.draft);
    const waitNode = cMid.value.nodes.find((n) => n.kind === 'wait');
    expect(draftBranch).toBeDefined();
    expect(waitNode).toBeDefined();

    // Feed wait arm
    expect(
      (
        await client.dispatch({
          type: 'plan.wait_feed',
          planId,
          planNodeId: waitNode!.id,
          note: 'Provided JWT public key',
        })
      ).ok,
    ).toBe(true);

    // Patch & confirm draft branch
    expect(
      (
        await client.dispatch({
          type: 'plan.branch_patch',
          planId,
          planNodeId: draftBranch!.id,
          title: 'Backend EdDSA Branch',
        })
      ).ok,
    ).toBe(true);

    expect(
      (
        await client.dispatch({
          type: 'plan.branch_confirm',
          planId,
          planNodeIds: [draftBranch!.id],
        })
      ).ok,
    ).toBe(true);

    // Join node
    expect(
      (
        await client.dispatch({
          type: 'plan.join_add',
          planId,
          title: 'Final Integration Join',
          dependsOn: [draftBranch!.id],
          draft: false,
        })
      ).ok,
    ).toBe(true);

    // Assist switch + isolation change
    expect(
      (
        await client.dispatch({
          type: 'plan.set_assist',
          planId,
          branchAssist: 'auto',
          joinAssist: 'off',
        })
      ).ok,
    ).toBe(true);

    expect(
      (
        await client.dispatch({
          type: 'plan.set_isolation',
          planId,
          isolation: 'shared',
        })
      ).ok,
    ).toBe(true);

    const cFinal = await client.getPlan(planId);
    expect(cFinal.ok).toBe(true);
    if (cFinal.ok) {
      expect(cFinal.value.canvasIsolation).toBe('shared');
      expect(cFinal.value.branchAssist).toBe('auto');
      expect(cFinal.value.joinAssist).toBe('off');
      expect(cFinal.value.nodes.some((n) => n.kind === 'join')).toBe(true);
      expect(cFinal.value.nodes.find((n) => n.id === draftBranch!.id)?.draft).toBe(false);
    }

    // Wait for actual execution to stop. Handoffs and idle branches are advisory.
    await expect
      .poll(
        async () => {
          const plans = await client.listPlans();
          return (
            plans.ok &&
            plans.value
              .find((p) => p.id === planId)
              ?.completion?.issues.every((i) => i.blocksCompletion === false)
          );
        },
        { timeout: 15000 },
      )
      .toBe(true);
    const report = await client.listPlans();
    expect(report.ok && report.value.find((p) => p.id === planId)?.completion?.issues.length).toBeGreaterThan(
      0,
    );
    expect((await client.dispatch({ type: 'plan.close', planId, status: 'done' })).ok).toBe(true);
    const retained = await client.getPlan(planId);
    expect(retained.ok && retained.value.status).toBe('done');

    client.dispose();
    await srv.kill();
  });

  it('creates Plan from WorkType preset, updates execution settings via plan.set_settings, and reflects Facets in previewAssistantPrompt', async () => {
    const sb = createTestSandbox({ channel: 'test', fakeEngines: true });
    sandboxes.push(sb);

    const repoDir = await sb.createGitRepo('plan-wt-repo');
    const srv = sb.spawnServer();
    const info = await waitForServer(sb.home);
    const client = new RemoteStudioClient({ baseUrl: `http://${info.host}:${info.port}`, token: info.token });

    const snap = await client.getConfigSnapshot();
    expect(snap.ok).toBe(true);
    if (!snap.ok) return;
    expect((snap.value.workTypes ?? []).length).toBeGreaterThanOrEqual(4);

    const wsId = asWorkspaceId('ws-wt-e2e');
    await client.putConfig(
      'workspaces',
      'workspaces',
      JSON.stringify({
        schemaVersion: 1,
        workspaces: [{ id: wsId, title: 'WT Repo', rootPath: repoDir, isolation: 'worktree' }],
      }),
      snap.value.workspacesEtag,
    );

    const planId = asPlanId('plan-wt-1');
    const created = await client.dispatch({
      type: 'plan.create',
      planId,
      scope: { kind: 'workspace', workspaceId: wsId },
      title: 'WT E2E Plan',
      goal: 'Verify dynamic prompt preview',
      workTypeId: 'bugfix',
      settings: {
        isolation: 'shared',
        lockPolicy: 'strict',
        requiredLocks: ['build'],
        landingMode: 'merge_local',
        gatePolicy: 'required',
        branchAssist: 'propose',
        joinAssist: 'off',
        autoConfirmDrafts: false,
      },
    });
    expect(created.ok).toBe(true);

    const p1 = await client.previewAssistantPrompt({ planId });
    expect(p1.ok).toBe(true);
    if (p1.ok) {
      expect(p1.value.workTypeId).toBe('bugfix');
      expect(p1.value.snapshot.facets['isolation']).toBe('shared');
      expect(p1.value.snapshot.facets['lockPolicy']).toBe('strict');
      expect(p1.value.trace.some((t) => t.id === 'plan.root-protocol' && t.status === 'hit')).toBe(true);
      expect(p1.value.trace.some((t) => t.id === 'worktype.worktype-bugfix' && t.status === 'hit')).toBe(
        true,
      );
      expect(p1.value.trace.some((t) => t.id === 'plan.node-focus')).toBe(false);
      const child = await client.previewAssistantPrompt({ planId, interactionMode: 'plan' });
      expect(child.ok).toBe(true);
      if (child.ok) {
        expect(child.value.sections?.find((s) => s.nodeId === 'plan.root-protocol')?.text).toEqual(
          p1.value.sections?.find((s) => s.nodeId === 'plan.root-protocol')?.text,
        );
        expect(child.value.systemPrompt).not.toContain('示例工作节点');
        expect(child.value.snapshot.facets.interactionMode).toBe('plan');
        expect(child.value.sections?.some((s) => s.nodeId === 'plan.auto-recovery')).toBe(false);
      }
      expect(p1.value.systemPrompt).toContain('build');
    }

    // Update settings to parallel + extraFacet -> preview reflects change immediately
    const updated = await client.dispatch({
      type: 'plan.set_settings',
      planId,
      workTypeId: 'code-feature',
      settings: {
        isolation: 'parallel',
        lockPolicy: 'advisory',
        requiredLocks: [],
        branchAssist: 'auto',
        extraFacets: { releaseTrack: 'canary' },
      },
    });
    expect(updated.ok).toBe(true);

    const p2 = await client.previewAssistantPrompt({ planId });
    expect(p2.ok).toBe(true);
    if (p2.ok) {
      expect(p2.value.workTypeId).toBe('code-feature');
      expect(p2.value.snapshot.facets['isolation']).toBe('parallel');
      expect(p2.value.snapshot.facets['releaseTrack']).toBe('canary');
      expect(p2.value.trace.some((t) => t.id === 'plan.root-protocol' && t.status === 'hit')).toBe(true);
      expect(
        p2.value.trace.some((t) => t.id === 'worktype.worktype-code-feature' && t.status === 'hit'),
      ).toBe(true);
      expect(p2.value.systemPrompt).toContain('parallel');
    }

    // Delete Plan via HTTP API and confirm removal
    const delPlan = await client.deletePlan(planId);
    expect(delPlan.ok).toBe(true);
    expect((await client.getPlan(planId)).ok).toBe(false);

    client.dispose();
    await srv.kill();
  });

  it('[PLAN-B06] [PLAN-P09] [PLAN-C02] injects selectedNodes in prompt preview, gates multi-node join until all upstream complete, and prevents duplicate dispatch across server restarts', async () => {
    const sb = createTestSandbox({ channel: 'test', fakeEngines: true });
    sandboxes.push(sb);

    const repoDir = await sb.createGitRepo('plan-join-e2e');
    const srv = sb.spawnServer();
    const info = await waitForServer(sb.home);
    let client = new RemoteStudioClient({ baseUrl: `http://${info.host}:${info.port}`, token: info.token });

    const snap = await client.getConfigSnapshot();
    expect(snap.ok).toBe(true);
    if (!snap.ok) return;

    const wsId = asWorkspaceId('ws-join-e2e');
    await client.putConfig(
      'workspaces',
      'workspaces',
      JSON.stringify({
        schemaVersion: 1,
        workspaces: [{ id: wsId, title: 'Join E2E Repo', rootPath: repoDir, isolation: 'serial' }],
      }),
      snap.value.workspacesEtag,
    );

    const planId = asPlanId('plan-join-e2e-1');
    expect(
      (
        await client.dispatch({
          type: 'plan.create',
          planId,
          scope: { kind: 'workspace', workspaceId: wsId },
          title: 'Multi-Node Join E2E',
          goal: 'Verify selectedNodes context, blocking, and restart recovery',
          canvasIsolation: 'direct',
        })
      ).ok,
    ).toBe(true);

    // 1. Add upstream nodes A (with gate) and B (with gate)
    expect(
      (
        await client.dispatch({
          type: 'plan.branch_add',
          planId,
          kind: 'work',
          title: 'Upstream A',
          goal: 'Build module A',
          draft: false,
          includeGate: true,
        })
      ).ok,
    ).toBe(true);
    expect(
      (
        await client.dispatch({
          type: 'plan.branch_add',
          planId,
          kind: 'work',
          title: 'Upstream B',
          goal: 'Build module B',
          draft: false,
          includeGate: true,
        })
      ).ok,
    ).toBe(true);

    // Wait for A & B to reach awaiting_approval (after their fake task completes)
    let st0 = await client.getPlan(planId);
    for (let i = 0; i < 60; i++) {
      st0 = await client.getPlan(planId);
      if (
        st0.ok &&
        st0.value.nodes.filter((n) => n.kind === 'work' && n.status === 'awaiting_approval').length === 2
      ) {
        break;
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    expect(st0.ok).toBe(true);
    if (!st0.ok) return;
    const nodeA = st0.value.nodes.find((n) => n.title === 'Upstream A')!;
    const nodeB = st0.value.nodes.find((n) => n.title === 'Upstream B')!;
    expect(nodeA.status).toBe('awaiting_approval');
    expect(nodeB.status).toBe('awaiting_approval');

    // 2. Create multi-select planner node referencing A & B and verify prompt preview injection
    expect(
      (
        await client.dispatch({
          type: 'plan.branch_add',
          planId,
          detached: true,
          kind: 'planner',
          title: '多选规划',
          goal: '等 Upstream A 和 Upstream B 全部完成后运行集成验证',
          draft: true,
          sourceRefs: { nodeIds: [nodeA.id, nodeB.id], materialIds: [] },
        })
      ).ok,
    ).toBe(true);
    const stWithPlanner = await client.getPlan(planId);
    expect(stWithPlanner.ok).toBe(true);
    if (!stWithPlanner.ok) return;
    const plannerNode = stWithPlanner.value.nodes.find((n) => n.kind === 'planner')!;

    const preview = await client.previewAssistantPrompt({
      planId,
      interactionMode: 'plan',
      anchorNodeId: plannerNode.id,
      prompt: '等 Upstream A 和 Upstream B 全部完成后运行集成验证',
    });
    expect(preview.ok).toBe(true);
    if (preview.ok) {
      expect(preview.value.systemPrompt).toContain(nodeA.id);
      expect(preview.value.systemPrompt).toContain(nodeB.id);
      expect(preview.value.systemPrompt).toContain('可接入汇合（只读依赖）');
    }

    // 3. Create Join -> Downstream Work (draft) and confirm
    expect(
      (
        await client.dispatch({
          type: 'plan.join_add',
          planId,
          title: '汇合 AB',
          dependsOn: [nodeA.id, nodeB.id],
          draft: true,
        })
      ).ok,
    ).toBe(true);
    const stWithJoin = await client.getPlan(planId);
    expect(stWithJoin.ok).toBe(true);
    if (!stWithJoin.ok) return;
    const joinNode = stWithJoin.value.nodes.find((n) => n.kind === 'join')!;
    expect(
      (
        await client.dispatch({
          type: 'plan.branch_add',
          planId,
          parentNodeId: joinNode.id,
          kind: 'work',
          title: '集成验证',
          goal: '验证 AB 汇合结果',
          draft: true,
          includeGate: false,
        })
      ).ok,
    ).toBe(true);

    const stDrafts = await client.getPlan(planId);
    expect(stDrafts.ok).toBe(true);
    if (!stDrafts.ok) return;
    const downstream = stDrafts.value.nodes.find((n) => n.title === '集成验证')!;

    expect(
      (
        await client.dispatch({
          type: 'plan.branch_confirm',
          planId,
          planNodeIds: [joinNode.id, downstream.id],
        })
      ).ok,
    ).toBe(true);

    // Approve A only -> B is still awaiting_approval, so join & downstream MUST stay blocked
    if (nodeA.kind === 'work' && nodeA.workId) {
      expect(
        (
          await client.dispatch({
            type: 'node.approve',
            workId: nodeA.workId,
            nodeId: 'g1' as never,
            attempt: 1,
          })
        ).ok,
      ).toBe(true);
    }
    for (let i = 0; i < 40; i++) {
      const p = await client.getPlan(planId);
      if (p.ok && p.value.nodes.find((n) => n.id === nodeA.id)?.status === 'completed') break;
      await new Promise((r) => setTimeout(r, 80));
    }
    const stMid = await client.getPlan(planId);
    expect(stMid.ok).toBe(true);
    if (stMid.ok) {
      expect(stMid.value.nodes.find((n) => n.id === joinNode.id)?.status).toBe('waiting');
      expect(stMid.value.nodes.find((n) => n.id === downstream.id)?.status).toBe('pending');
      expect(stMid.value.workIds).toHaveLength(2);
    }

    // 4. Restart server while Join is waiting for B
    client.dispose();
    await srv.kill();
    const srv2 = sb.spawnServer();
    const info2 = await waitForServer(sb.home);
    client = new RemoteStudioClient({ baseUrl: `http://${info2.host}:${info2.port}`, token: info2.token });

    const stAfterRestart1 = await client.getPlan(planId);
    expect(stAfterRestart1.ok).toBe(true);
    if (stAfterRestart1.ok) {
      expect(stAfterRestart1.value.nodes.find((n) => n.id === joinNode.id)?.status).toBe('waiting');
      expect(stAfterRestart1.value.workIds).toHaveLength(2);
    }

    // Approve B -> Join completes and downstream executes ONCE
    if (nodeB.kind === 'work' && nodeB.workId) {
      expect(
        (
          await client.dispatch({
            type: 'node.approve',
            workId: nodeB.workId,
            nodeId: 'g1' as never,
            attempt: 1,
          })
        ).ok,
      ).toBe(true);
    }
    let stCompleted = await client.getPlan(planId);
    for (let i = 0; i < 60; i++) {
      stCompleted = await client.getPlan(planId);
      if (
        stCompleted.ok &&
        stCompleted.value.nodes.find((n) => n.id === joinNode.id)?.status === 'completed' &&
        stCompleted.value.nodes.find((n) => n.id === downstream.id)?.status === 'completed'
      ) {
        break;
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    expect(stCompleted.ok).toBe(true);
    if (stCompleted.ok) {
      expect(stCompleted.value.nodes.find((n) => n.id === joinNode.id)?.status).toBe('completed');
      expect(stCompleted.value.nodes.find((n) => n.id === downstream.id)?.status).toBe('completed');
      expect(stCompleted.value.workIds).toHaveLength(3);
    }

    // 5. Second restart after completion -> no duplicate downstream work dispatched
    client.dispose();
    await srv2.kill();
    const srv3 = sb.spawnServer();
    const info3 = await waitForServer(sb.home);
    client = new RemoteStudioClient({ baseUrl: `http://${info3.host}:${info3.port}`, token: info3.token });
    await new Promise((r) => setTimeout(r, 300));
    const stAfterRestart2 = await client.getPlan(planId);
    expect(stAfterRestart2.ok).toBe(true);
    if (stAfterRestart2.ok) {
      expect(stAfterRestart2.value.workIds).toHaveLength(3);
    }

    client.dispose();
    await srv3.kill();
  });
});
