import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { RemoteStudioClient } from '@nan-studio/client';
import type { ServerInfo } from '@nan-studio/protocol';
import { ASSISTANT_AGENT_ID, asCaseId, asRunId, asWorkspaceId } from '@nan-studio/protocol';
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

describe('T3 E2E: Single-card Chat C0 -> in-place Case upgrade, topological branches/joins/wait/isolation/assist', () => {
  it('upgrades a Chat Run into a Case topological tree and exercises draft confirmation, wait feeds, and isolation', async () => {
    const sb = createTestSandbox({ channel: 'test', fakeEngines: true });
    sandboxes.push(sb);

    const repoDir = await sb.createGitRepo('case-repo');
    const srv = sb.spawnServer();
    const info = await waitForServer(sb.home);
    const client = new RemoteStudioClient({ baseUrl: `http://${info.host}:${info.port}`, token: info.token });

    const snap = await client.getConfigSnapshot();
    expect(snap.ok).toBe(true);
    if (!snap.ok) return;

    const wsId = asWorkspaceId('ws-case');
    await client.putConfig(
      'workspaces',
      'workspaces',
      JSON.stringify({
        schemaVersion: 1,
        workspaces: [{ id: wsId, title: 'Case Repo', rootPath: repoDir, isolation: 'worktree' }],
      }),
      snap.value.workspacesEtag,
    );

    // 1. Single-card Chat C0 (run.create -> run.handoff -> case.claim_handoff)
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

    expect((await client.dispatch({ type: 'run.handoff', runId, note: 'Upgrade to case' })).ok).toBe(true);

    const caseId = asCaseId('case-upgraded-1');
    const claimRes = await client.dispatch({
      type: 'case.claim_handoff',
      caseId,
      runId,
      workspaceId: wsId,
      title: 'Auth Refactor Case',
      goal: 'Coordinate backend & frontend auth branches',
    });
    expect(claimRes.ok).toBe(true);

    const c0 = await client.getCase(caseId);
    expect(c0.ok).toBe(true);
    if (c0.ok) {
      expect(c0.value.canvasIsolation).toBe('parallel'); // A7 default
      expect(c0.value.branchAssist).toBe('propose');
    }

    // 2. Add draft branch (gray card), patch, confirm, add wait arm & join
    expect(
      (
        await client.dispatch({
          type: 'case.branch_add',
          caseId,
          kind: 'work',
          title: 'Backend JWT Branch',
          draft: true,
        })
      ).ok,
    ).toBe(true);

    expect(
      (
        await client.dispatch({
          type: 'case.branch_add',
          caseId,
          kind: 'wait',
          title: 'Wait for API Key Spec',
          waitReason: 'Human must provide external secret',
        })
      ).ok,
    ).toBe(true);

    const cMid = await client.getCase(caseId);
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
          type: 'case.wait_feed',
          caseId,
          caseNodeId: waitNode!.id,
          note: 'Provided JWT public key',
        })
      ).ok,
    ).toBe(true);

    // Patch & confirm draft branch
    expect(
      (
        await client.dispatch({
          type: 'case.branch_patch',
          caseId,
          caseNodeId: draftBranch!.id,
          title: 'Backend EdDSA Branch',
        })
      ).ok,
    ).toBe(true);

    expect(
      (
        await client.dispatch({
          type: 'case.branch_confirm',
          caseId,
          caseNodeIds: [draftBranch!.id],
        })
      ).ok,
    ).toBe(true);

    // Join node
    expect(
      (
        await client.dispatch({
          type: 'case.join_add',
          caseId,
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
          type: 'case.set_assist',
          caseId,
          branchAssist: 'auto',
          joinAssist: 'off',
        })
      ).ok,
    ).toBe(true);

    expect(
      (
        await client.dispatch({
          type: 'case.set_isolation',
          caseId,
          isolation: 'shared',
        })
      ).ok,
    ).toBe(true);

    const cFinal = await client.getCase(caseId);
    expect(cFinal.ok).toBe(true);
    if (cFinal.ok) {
      expect(cFinal.value.canvasIsolation).toBe('shared');
      expect(cFinal.value.branchAssist).toBe('auto');
      expect(cFinal.value.joinAssist).toBe('off');
      expect(cFinal.value.nodes.some((n) => n.kind === 'join')).toBe(true);
      expect(cFinal.value.nodes.find((n) => n.id === draftBranch!.id)?.draft).toBe(false);
    }

    expect((await client.dispatch({ type: 'case.close', caseId, status: 'done' })).ok).toBe(true);

    client.dispose();
    await srv.kill();
  });

  it('creates Case from WorkType preset, updates execution settings via case.set_settings, and reflects Facets in previewAssistantPrompt', async () => {
    const sb = createTestSandbox({ channel: 'test', fakeEngines: true });
    sandboxes.push(sb);

    const repoDir = await sb.createGitRepo('case-wt-repo');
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

    const caseId = asCaseId('case-wt-1');
    const created = await client.dispatch({
      type: 'case.create',
      caseId,
      scope: { kind: 'workspace', workspaceId: wsId },
      title: 'WT E2E Case',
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

    const p1 = await client.previewAssistantPrompt({ caseId });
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
      type: 'case.set_settings',
      caseId,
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

    const p2 = await client.previewAssistantPrompt({ caseId });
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

    // Delete Case via HTTP API and confirm removal
    const delCase = await client.deleteCase(caseId);
    expect(delCase.ok).toBe(true);
    expect((await client.getCase(caseId)).ok).toBe(false);

    client.dispose();
    await srv.kill();
  });
});
