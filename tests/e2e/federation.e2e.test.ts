import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { RemoteStudioClient } from '@nan-studio/client';
import type { FederatedNodeSummaryDto, FederatedSummaryEnvelope, ServerInfo } from '@nan-studio/protocol';
import { asFederatedNodeId, asNodeId, asPlanId, asWorkId, asWorkspaceId } from '@nan-studio/protocol';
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

describe('T3 E2E: 1-Hub + 2-Node Federation (join, A3 summary pull, command forward, H6 diff proxy, A4 blob, offline block)', () => {
  it('coordinates Hub and two remote Nodes end-to-end', async () => {
    const sbSingle = createTestSandbox({ channel: 'test' });
    const sbHub = createTestSandbox({ channel: 'test' });
    const sbNodeA = createTestSandbox({ channel: 'test' });
    const sbNodeB = createTestSandbox({ channel: 'test' });
    sandboxes.push(sbSingle, sbHub, sbNodeA, sbNodeB);

    // 0. Default single-machine server has NO federation shell (A1)
    const singleSrv = sbSingle.spawnServer();
    const singleInfo = await waitForServer(sbSingle.home);
    const singleClient = new RemoteStudioClient({
      baseUrl: `http://${singleInfo.host}:${singleInfo.port}`,
      token: singleInfo.token,
    });
    const singleHello = await singleClient.hello();
    expect(singleHello.ok).toBe(true);
    if (singleHello.ok) {
      expect(singleHello.value.federationEnabled).toBe(false);
    }
    const singleFed = await singleClient.listFederatedMembers();
    expect(singleFed.ok).toBe(false);
    singleClient.dispose();
    await singleSrv.kill();

    // 1. Start Hub
    const repoA = await sbNodeA.createGitRepo('repo-node-a', {
      initialFiles: { 'app.ts': 'export const v = 1;\n' },
    });
    const repoB = await sbNodeB.createGitRepo('repo-node-b', {
      initialFiles: { 'lib.ts': 'export const b = 1;\n' },
    });

    const hubSrv = sbHub.spawnServer({
      args: ['--federated-bind', '--roles', 'hub', '--node-id', 'hub-main', '--join-token', 'tok-e2e-99'],
    });
    const hubInfo = await waitForServer(sbHub.home);
    const hubBase = `http://${hubInfo.host}:${hubInfo.port}`;
    const hubClient = new RemoteStudioClient({ baseUrl: hubBase, token: hubInfo.token });

    // 2. Start Node A & Node B joined to Hub
    const nodeASrv = sbNodeA.spawnServer({
      args: [
        '--federated-bind',
        '--roles',
        'node',
        '--node-id',
        'node-a',
        '--hub-url',
        hubBase,
        '--join-token',
        'tok-e2e-99',
      ],
    });
    const nodeAInfo = await waitForServer(sbNodeA.home);
    const nodeAClient = new RemoteStudioClient({
      baseUrl: `http://${nodeAInfo.host}:${nodeAInfo.port}`,
      token: nodeAInfo.token,
    });

    const nodeBSrv = sbNodeB.spawnServer({
      args: [
        '--federated-bind',
        '--roles',
        'node',
        '--node-id',
        'node-b',
        '--hub-url',
        hubBase,
        '--join-token',
        'tok-e2e-99',
      ],
    });
    const nodeBInfo = await waitForServer(sbNodeB.home);
    const nodeBClient = new RemoteStudioClient({
      baseUrl: `http://${nodeBInfo.host}:${nodeBInfo.port}`,
      token: nodeBInfo.token,
    });

    // Register workspaces on Node A and Node B
    const snapA = await nodeAClient.getConfigSnapshot();
    if (snapA.ok) {
      await nodeAClient.putConfig(
        'workspaces',
        'workspaces',
        JSON.stringify({
          schemaVersion: 1,
          workspaces: [
            { id: asWorkspaceId('ws-a'), title: 'Node A Repo', rootPath: repoA, isolation: 'direct' },
          ],
        }),
        snapA.value.workspacesEtag,
      );
    }
    const snapB = await nodeBClient.getConfigSnapshot();
    if (snapB.ok) {
      await nodeBClient.putConfig(
        'workspaces',
        'workspaces',
        JSON.stringify({
          schemaVersion: 1,
          workspaces: [
            { id: asWorkspaceId('ws-b'), title: 'Node B Repo', rootPath: repoB, isolation: 'direct' },
          ],
        }),
        snapB.value.workspacesEtag,
      );
    }

    // Wrong join token rejected
    const badJoinRes = await fetch(`${hubBase}/api/federation/join`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        nodeId: 'rogue',
        displayName: 'Rogue',
        baseUrl: 'http://127.0.0.1:9999',
        joinToken: 'bad-token',
        channel: 'test',
        protocolMajor: 1,
        buildId: '0.1.0',
        roles: 'node',
        workspaces: [],
      }),
    });
    expect(badJoinRes.status).toBe(403);

    // Hub members list has hub-main, node-a, node-b
    const members = await hubClient.listFederatedMembers();
    expect(members.ok).toBe(true);
    if (members.ok) {
      expect(members.value.some((m) => m.nodeId === 'node-a' && m.status === 'online')).toBe(true);
      expect(members.value.some((m) => m.nodeId === 'node-b' && m.status === 'online')).toBe(true);
    }

    // 3. Dispatch work on Node A and Node B via Hub
    const workA = asWorkId('fed-work-a');
    const workB = asWorkId('fed-work-b');
    expect(
      (
        await hubClient.dispatchFederated({
          targetNodeId: asFederatedNodeId('node-a'),
          idempotencyKey: 'fed-idem-a',
          command: {
            type: 'work.create',
            workId: workA,
            title: 'Remote Work A',
            goal: 'Build on A',
            source: {
              kind: 'linear',
              steps: [
                {
                  kind: 'task',
                  id: asNodeId('s1'),
                  name: 'Sim A',
                  executor: { kind: 'simulated' },
                  workspace: 'ws-a',
                },
              ],
            },
          },
        })
      ).ok,
    ).toBe(true);

    expect(
      (
        await hubClient.dispatchFederated({
          targetNodeId: asFederatedNodeId('node-b'),
          idempotencyKey: 'fed-idem-b',
          command: {
            type: 'work.create',
            workId: workB,
            title: 'Remote Work B',
            goal: 'Build on B',
            source: {
              kind: 'linear',
              steps: [
                {
                  kind: 'task',
                  id: asNodeId('s1'),
                  name: 'Sim B',
                  executor: { kind: 'simulated' },
                  workspace: 'ws-b',
                },
              ],
            },
          },
        })
      ).ok,
    ).toBe(true);

    // Pull summary events to Hub
    const syncCli = await sbHub.spawnCli(['hub', 'sync', '--json']).wait();
    expect(syncCli.code).toBe(0);

    const status = await hubClient.getFederationStatus();
    expect(status.ok).toBe(true);
    if (status.ok) {
      expect(status.value.works.some((w) => w.nodeId === 'node-a' && w.summary.id === workA)).toBe(true);
      expect(status.value.works.some((w) => w.nodeId === 'node-b' && w.summary.id === workB)).toBe(true);
    }

    // 4. Modify file in Node A repo -> H6 two-stage remote Diff via Hub proxy
    writeFileSync(join(repoA, 'app.ts'), 'export const v = 2;\n', 'utf8');
    const diffSum = await hubClient.getFederatedDiffSummary(asFederatedNodeId('node-a'), workA);
    expect(diffSum.ok).toBe(true);
    if (diffSum.ok) {
      expect(diffSum.value.files.some((f) => f.path === 'app.ts')).toBe(true);
    }
    const diffFile = await hubClient.getFederatedDiffFile(asFederatedNodeId('node-a'), workA, 'app.ts');
    expect(diffFile.ok).toBe(true);
    if (diffFile.ok) {
      expect(diffFile.value.patch).toContain('export const v = 2');
    }

    // 5. A4 Blob pull via Hub proxy
    const blobRef = await nodeAClient.uploadBlob(
      new TextEncoder().encode('deliverable-from-node-a'),
      'text/plain',
    );
    expect(blobRef.ok).toBe(true);
    if (blobRef.ok) {
      const pulled = await fetch(`${hubBase}/api/federation/nodes/node-a/blobs/${blobRef.value.sha256}`, {
        headers: { Authorization: `Bearer ${hubInfo.token}` },
      });
      expect(pulled.status).toBe(200);
      expect(await pulled.text()).toBe('deliverable-from-node-a');
    }

    // 6. Offline Node B blocks new Work on Hub
    nodeBClient.dispose();
    await nodeBSrv.kill();
    await sbHub.spawnCli(['hub', 'sync', '--json']).wait();
    await sbHub.spawnCli(['hub', 'sync', '--json']).wait();

    const blocked = await hubClient.dispatchFederated({
      targetNodeId: asFederatedNodeId('node-b'),
      idempotencyKey: 'fed-idem-offline',
      command: {
        type: 'work.create',
        workId: asWorkId('fed-work-b-blocked'),
        title: 'Blocked',
        goal: 'Offline',
        source: { kind: 'linear', steps: [] },
      },
    });
    expect(blocked.ok).toBe(false);
    if (!blocked.ok) {
      expect(blocked.error.code).toBe('FEDERATED_NODE_OFFLINE');
    }

    nodeAClient.dispose();
    hubClient.dispose();
    await nodeASrv.kill();
    await hubSrv.kill();
  });

  it('coordinates Hub Plan -> remote Node B branch_confirm -> Work/Lease on B -> Hub Gate approval & B3 summary checks (M6/B3)', async () => {
    const sbHub = createTestSandbox({ channel: 'test', fakeEngines: true });
    const sbNodeB = createTestSandbox({ channel: 'test', fakeEngines: true });
    sandboxes.push(sbHub, sbNodeB);

    const repoB = await sbNodeB.createGitRepo('plan-repo-b', {
      initialFiles: { 'feature.ts': 'export const ok = true;\n' },
    });

    const hubSrv = sbHub.spawnServer({
      args: ['--federated-bind', '--roles', 'hub', '--node-id', 'hub-main', '--join-token', 'tok-plan-m6'],
    });
    const hubInfo = await waitForServer(sbHub.home);
    const hubBase = `http://${hubInfo.host}:${hubInfo.port}`;
    const hubClient = new RemoteStudioClient({ baseUrl: hubBase, token: hubInfo.token });

    const nodeBSrv = sbNodeB.spawnServer({
      args: [
        '--federated-bind',
        '--roles',
        'node',
        '--node-id',
        'node-b',
        '--hub-url',
        hubBase,
        '--join-token',
        'tok-plan-m6',
      ],
    });
    const nodeBInfo = await waitForServer(sbNodeB.home);
    const nodeBBase = `http://${nodeBInfo.host}:${nodeBInfo.port}`;
    const nodeBClient = new RemoteStudioClient({ baseUrl: nodeBBase, token: nodeBInfo.token });

    const snapB = await nodeBClient.getConfigSnapshot();
    expect(snapB.ok).toBe(true);
    if (!snapB.ok) return;
    const wsB = asWorkspaceId('ws-b');
    await nodeBClient.putConfig(
      'workspaces',
      'workspaces',
      JSON.stringify({
        schemaVersion: 1,
        workspaces: [
          {
            id: wsB,
            title: 'Node B Worktree Repo',
            rootPath: repoB,
            isolation: 'worktree',
            worktree: { baseDir: sbNodeB.worktreesDir, landingStyle: 'squash' },
          },
        ],
      }),
      snapB.value.workspacesEtag,
    );

    // 1. Hub creates Plan and adds a draft branch targeted at node-b
    const planId = asPlanId('plan-m6-cross');
    expect(
      (
        await hubClient.dispatch({
          type: 'plan.create',
          planId,
          scope: { kind: 'global' },
          title: 'Cross-Machine Plan',
          goal: 'Execute branch on Node B only',
          canvasIsolation: 'parallel',
        })
      ).ok,
    ).toBe(true);

    expect(
      (
        await hubClient.dispatch({
          type: 'plan.branch_add',
          planId,
          kind: 'work',
          title: 'Remote Feature Arm',
          goal: 'Run simulated task + gate on Node B',
          nodeId: asFederatedNodeId('node-b'),
          workspaceId: wsB,
          includeGate: true,
          draft: true,
        })
      ).ok,
    ).toBe(true);

    // Before confirm: Node B has 0 works & 0 leases
    const worksBefore = await nodeBClient.listWorks();
    const leasesBefore = await nodeBClient.listLeases();
    expect(worksBefore.ok && worksBefore.value.length).toBe(0);
    expect(leasesBefore.ok && leasesBefore.value.length).toBe(0);

    // 2. Confirm draft branch on Hub -> federationRouter dispatches Work to Node B
    expect((await hubClient.dispatch({ type: 'plan.branch_confirm', planId })).ok).toBe(true);

    let remoteWorkId: ReturnType<typeof asWorkId> | undefined;
    for (let i = 0; i < 60; i++) {
      const cRes = await hubClient.getPlan(planId);
      const wRes = await nodeBClient.listWorks();
      const lRes = await nodeBClient.listLeases();
      if (cRes.ok) {
        const wNode = cRes.value.nodes.find((n) => n.kind === 'work');
        if (wNode?.kind === 'work' && wNode.workId) {
          remoteWorkId = wNode.workId;
        }
      }
      if (
        remoteWorkId &&
        wRes.ok &&
        wRes.value.some((w) => w.id === remoteWorkId && w.status === 'awaiting_approval') &&
        lRes.ok &&
        lRes.value.some((l) => l.status === 'mounted')
      ) {
        break;
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    expect(remoteWorkId).toBeDefined();
    if (!remoteWorkId) return;

    // Hub itself must NOT have local Work or Lease
    const hubWorks = await hubClient.listWorks();
    const hubLeases = await hubClient.listLeases();
    expect(hubWorks.ok && hubWorks.value.length).toBe(0);
    expect(hubLeases.ok && hubLeases.value.length).toBe(0);

    // Node B has Work in awaiting_approval and mounted Lease
    const nodeWork = await nodeBClient.getWork(remoteWorkId);
    expect(nodeWork.ok).toBe(true);
    if (nodeWork.ok) expect(nodeWork.value.status).toBe('awaiting_approval');
    const nodeLeases = await nodeBClient.listLeases();
    expect(nodeLeases.ok && nodeLeases.value.some((l) => l.status === 'mounted')).toBe(true);

    // 3. Sync Hub -> verify FederationStatus & B3 DTO / summary-events constraints
    const syncRes1 = await sbHub.spawnCli(['hub', 'sync', '--json']).wait();
    expect(syncRes1.code).toBe(0);

    const fedStatus = await hubClient.getFederationStatus();
    expect(fedStatus.ok).toBe(true);
    if (fedStatus.ok) {
      expect(
        fedStatus.value.works.some(
          (w) =>
            w.nodeId === 'node-b' &&
            w.summary.id === remoteWorkId &&
            w.summary.status === 'awaiting_approval',
        ),
      ).toBe(true);
      expect(
        fedStatus.value.inbox.some(
          (it) => it.nodeId === 'node-b' && it.item.kind === 'gate' && it.item.workId === remoteWorkId,
        ),
      ).toBe(true);
      expect(fedStatus.value.leases.some((l) => l.status === 'mounted' && l.landing === false)).toBe(true);
      expect(fedStatus.value.plans.some((c) => c.id === planId)).toBe(true);
    }

    // B3: Verify Node B /api/federation/summary & /api/federation/summary-events never leak transcript/frame/patch/blob or plan.*
    const dtoRes = await fetch(`${nodeBBase}/api/federation/summary`, {
      headers: { Authorization: `Bearer ${nodeBInfo.token}` },
    });
    expect(dtoRes.status).toBe(200);
    const dto = (await dtoRes.json()) as FederatedNodeSummaryDto;
    expect(dto.plans).toEqual([]);
    expect(
      dto.leases.some(
        (l) => l.status === 'mounted' && typeof l.dirty === 'boolean' && typeof l.landing === 'boolean',
      ),
    ).toBe(true);

    const evRes = await fetch(`${nodeBBase}/api/federation/summary-events?afterGlobalPos=0`, {
      headers: { Authorization: `Bearer ${nodeBInfo.token}` },
    });
    expect(evRes.status).toBe(200);
    const evText = await evRes.text();
    const evList = JSON.parse(evText) as readonly FederatedSummaryEnvelope[];
    expect(evList.length).toBeGreaterThanOrEqual(1);
    for (const item of evList) {
      expect(item.event.type.startsWith('plan.')).toBe(false);
    }
    expect(evText).not.toContain('turn.frame');
    expect(evText).not.toContain('transcript');
    expect(evText).not.toContain('"patch"');
    expect(evText).not.toContain('"bytes"');

    // 4. Hub forwards Gate approval via FederatedCommand -> Work completes on Node B -> sync updates Hub Plan
    const gateItem = fedStatus.ok
      ? fedStatus.value.inbox.find(
          (it) => it.nodeId === 'node-b' && it.item.kind === 'gate' && it.item.workId === remoteWorkId,
        )
      : undefined;
    expect(gateItem).toBeDefined();
    if (gateItem && gateItem.item.kind === 'gate') {
      const approveRes = await hubClient.dispatchFederated({
        targetNodeId: asFederatedNodeId('node-b'),
        idempotencyKey: 'm6-approve-gate-1',
        command: {
          type: 'node.approve',
          workId: remoteWorkId,
          nodeId: gateItem.item.nodeId,
          attempt: gateItem.item.attempt,
          comment: 'Approved from Hub for Node B work',
        },
      });
      expect(approveRes.ok).toBe(true);
    }

    for (let i = 0; i < 40; i++) {
      const w = await nodeBClient.getWork(remoteWorkId);
      if (w.ok && w.value.status === 'completed') break;
      await new Promise((r) => setTimeout(r, 100));
    }
    const completedWork = await nodeBClient.getWork(remoteWorkId);
    expect(completedWork.ok && completedWork.value.status).toBe('completed');

    // Sync Hub again -> Hub Plan branch synced to completed
    const syncRes2 = await sbHub.spawnCli(['hub', 'sync', '--json']).wait();
    expect(syncRes2.code).toBe(0);
    for (let i = 0; i < 20; i++) {
      const c = await hubClient.getPlan(planId);
      if (c.ok && c.value.nodes.some((n) => n.kind === 'work' && n.status === 'completed')) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    const hubPlanAfter = await hubClient.getPlan(planId);
    expect(hubPlanAfter.ok).toBe(true);
    if (hubPlanAfter.ok) {
      expect(hubPlanAfter.value.nodes.some((n) => n.kind === 'work' && n.status === 'completed')).toBe(true);
    }

    // Never silently landed: Lease on Node B remains mounted
    const leasesAfter = await nodeBClient.listLeases();
    expect(leasesAfter.ok && leasesAfter.value.some((l) => l.status === 'mounted')).toBe(true);

    nodeBClient.dispose();
    hubClient.dispose();
    await nodeBSrv.kill();
    await hubSrv.kill();
  });
});
