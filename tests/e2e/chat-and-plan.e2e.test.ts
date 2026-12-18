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
  it('upgrades a Chat Run into a Plan topological tree and exercises draft confirmation, wait feeds, and isolation', async () => {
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

    expect((await client.dispatch({ type: 'plan.close', planId, status: 'done' })).ok).toBe(true);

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
      expect(p1.value.trace.some((t) => t.id === 'plan.node-focus' && t.status === 'skip')).toBe(true);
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
});
