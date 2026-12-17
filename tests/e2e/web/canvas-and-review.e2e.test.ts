import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { RemoteStudioClient } from '@nan-studio/client';
import type { ServerInfo } from '@nan-studio/protocol';
import { asLeaseId, asNodeId, asWorkId, asWorkspaceId } from '@nan-studio/protocol';
import { createTestSandbox, type TestSandbox } from '@nan-studio/test-sandbox';
import { type Browser, chromium, type Page } from 'playwright';

async function assertNoOverlappingBoxes(page: Page, selector: string) {
  const boxes = await page.locator(selector).evaluateAll((els) =>
    els
      .map((el) => {
        const r = el.getBoundingClientRect();
        return { x: r.x, y: r.y, width: r.width, height: r.height };
      })
      .filter((b) => b.width > 0 && b.height > 0),
  );
  expect(boxes.length).toBeGreaterThanOrEqual(2);
  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length; j++) {
      const a = boxes[i]!;
      const b = boxes[j]!;
      const overlaps =
        a.x < b.x + b.width - 2 &&
        b.x < a.x + a.width - 2 &&
        a.y < b.y + b.height - 2 &&
        b.y < a.y + a.height - 2;
      expect(overlaps, `Nodes ${i} and ${j} overlap: ${JSON.stringify(a)} vs ${JSON.stringify(b)}`).toBe(
        false,
      );
    }
  }
}

import { afterAll, afterEach, describe, expect, it } from 'vitest';

const sandboxes: TestSandbox[] = [];
let browser: Browser | null = null;

async function getBrowser(): Promise<Browser> {
  if (browser) return browser;
  for (const ch of ['chrome', 'msedge'] as const) {
    try {
      browser = await chromium.launch({ channel: ch, headless: true });
      return browser;
    } catch {
      // try next channel
    }
  }
  browser = await chromium.launch({ headless: true });
  return browser;
}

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
  throw new Error(`Server not ready at ${home}`);
}

async function mintRedeemUrl(info: ServerInfo): Promise<string> {
  const baseUrl = `http://${info.host}:${info.port}`;
  const res = await fetch(`${baseUrl}/api/auth/ticket`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${info.token}` },
  });
  const { ticket } = (await res.json()) as { ticket: string };
  return `${baseUrl}/auth/redeem?ticket=${encodeURIComponent(ticket)}`;
}

afterEach(async () => {
  while (sandboxes.length > 0) {
    await sandboxes.pop()!.dispose();
  }
});

afterAll(async () => {
  if (browser) {
    await browser.close();
    browser = null;
  }
});

describe('T4 Web Playwright: Canvas, Chat C0 upgrade, Two-stage Diff, Blueprint sidecar, Cookie isolation', () => {
  it('hides Federation in single-machine mode, upgrades Chat C0 to Case Canvas with draft editing, reviews two-stage Diff & lands Lease, and saves Blueprint .canvas.json', async () => {
    const sb = createTestSandbox({ channel: 'test', fakeEngines: true });
    sandboxes.push(sb);

    const repoDir = await sb.createGitRepo('web-repo', {
      initialFiles: { 'src/app.ts': 'export const n = 1;\n' },
    });
    const srv = sb.spawnServer();
    const info = await waitForServer(sb.home);
    const baseUrl = `http://${info.host}:${info.port}`;
    const client = new RemoteStudioClient({ baseUrl, token: info.token });

    // Configure workspace
    const snap = await client.getConfigSnapshot();
    expect(snap.ok).toBe(true);
    if (!snap.ok) return;
    const wsId = asWorkspaceId('ws-web');
    await client.putConfig(
      'workspaces',
      'workspaces',
      JSON.stringify({
        schemaVersion: 1,
        workspaces: [
          {
            id: wsId,
            title: 'Web Repo',
            rootPath: repoDir,
            isolation: 'worktree',
            worktree: { baseDir: sb.worktreesDir, landingStyle: 'squash' },
          },
        ],
      }),
      snap.value.workspacesEtag,
    );

    const b = await getBrowser();
    const ctx = await b.newContext();
    const page = await ctx.newPage();

    const diffFileRequests: string[] = [];
    page.on('request', (req) => {
      if (req.url().includes('/diff/file')) {
        diffFileRequests.push(req.url());
      }
    });

    await page.goto(await mintRedeemUrl(info), { waitUntil: 'networkidle' });
    await page.getByTestId('studio-app').waitFor({ state: 'visible' });

    // Scenario 1: Single-machine default hides Federation nav
    expect(await page.getByTestId('nav-federation').count()).toBe(0);

    // Scenario 2: Launch Chat C0 -> send prompt -> upgrade to Case Canvas -> draft branch editing
    await page.getByTestId('sidebar-new-task-btn').click();
    await page.getByTestId('launch-task-modal').waitFor({ state: 'visible' });
    await page.getByTestId('launch-mode-chat').click();
    await page.getByTestId('launch-submit-btn').click();
    await page.getByTestId('launch-task-modal').waitFor({ state: 'hidden' });
    await page.getByTestId('chat-view').waitFor({ state: 'visible' });

    await page.getByTestId('chat-input').fill('Refactor login module');
    await page.getByTestId('chat-send-btn').click();
    await page.waitForTimeout(400);
    await page.getByTestId('chat-upgrade-to-case-btn').click();

    await page.getByTestId('runtime-canvas-shell').waitFor({ state: 'visible' });
    await page.getByTestId('canvas-stage').waitFor({ state: 'visible' });
    await page.getByTestId('canvas-drawer').waitFor({ state: 'visible' });

    // B1: Before any isolation switch, isolation=parallel and switchLatch=idle (never fake red/green)
    expect(await page.getByTestId('isolation-select').inputValue()).toBe('parallel');
    expect(await page.getByTestId('isolation-mode').textContent()).toContain('parallel');
    expect(await page.getByTestId('isolation-latch').getAttribute('data-latch')).toBe('idle');
    expect(await page.getByTestId('isolation-latch').textContent()).toContain('idle');

    // Switching to direct must show direct mode with green latch (proving direct != red)
    await page.getByTestId('isolation-select').selectOption('direct');
    await page.waitForTimeout(250);
    expect(await page.getByTestId('isolation-select').inputValue()).toBe('direct');
    expect(await page.getByTestId('isolation-latch').getAttribute('data-latch')).toBe('green');
    await page.getByTestId('isolation-select').selectOption('parallel');
    await page.waitForTimeout(250);
    expect(await page.getByTestId('isolation-select').inputValue()).toBe('parallel');

    await page.getByTestId('branch-assist-select').selectOption('auto');
    await page.getByTestId('add-draft-branch-btn').click();

    const draftNode = page.locator('[data-draft="true"]').first();
    await draftNode.waitFor({ state: 'visible' });

    // Selecting draft node opens Drawer draft editor
    await draftNode.click();
    expect(await page.getByTestId('canvas-drawer').getAttribute('data-drawer-mode')).toBe('draft');
    await page.getByTestId('drawer-draft-panel').waitFor({ state: 'visible' });
    await page.getByTestId('drawer-draft-title-input').fill('API Harden Branch');
    await page.getByTestId('drawer-draft-confirm-btn').click();
    await page.waitForTimeout(300);
    expect(await page.locator('[data-draft="true"]').count()).toBe(0);

    // M1 + M2(wait) + M5: Build 2 work branches + blocking wait + join on the active Case
    const casesList = await client.listCases();
    expect(casesList.ok).toBe(true);
    const activeCid = casesList.ok ? casesList.value[0]!.id : undefined;
    expect(activeCid).toBeDefined();
    if (activeCid) {
      await client.dispatch({
        type: 'case.branch_add',
        caseId: activeCid,
        kind: 'work',
        title: 'Secondary UI Branch',
        draft: false,
      });
      const cCur = await client.getCase(activeCid);
      expect(cCur.ok).toBe(true);
      if (cCur.ok) {
        const workNodes = cCur.value.nodes.filter((n) => n.kind === 'work');
        expect(workNodes.length).toBeGreaterThanOrEqual(2);
        const w1 = workNodes[0]!;
        const w2 = workNodes[1]!;

        await client.dispatch({
          type: 'case.branch_add',
          caseId: activeCid,
          kind: 'wait',
          title: 'Design Spec Wait',
          waitReason: 'Need schema spec',
          blocks: [w2.id],
          draft: false,
        });
        await client.dispatch({
          type: 'case.join_add',
          caseId: activeCid,
          title: 'Final Join Assembly',
          dependsOn: [w1.id, w2.id],
          draft: false,
        });

        for (let i = 0; i < 40; i++) {
          const checkCase = await client.getCase(activeCid);
          if (checkCase.ok) {
            const cw1 = checkCase.value.nodes.find((n) => n.id === w1.id);
            const cw2 = checkCase.value.nodes.find((n) => n.id === w2.id);
            if (cw1?.workId && cw2?.workId) break;
          }
          await new Promise((r) => setTimeout(r, 100));
        }

        await page.getByTestId('nav-refresh-btn').click();
        await page.waitForTimeout(500);

        const cWithJoin = await client.getCase(activeCid);
        const joinNode = cWithJoin.ok ? cWithJoin.value.nodes.find((n) => n.kind === 'join') : undefined;
        const waitNode = cWithJoin.ok ? cWithJoin.value.nodes.find((n) => n.kind === 'wait') : undefined;
        expect(joinNode).toBeDefined();
        expect(waitNode).toBeDefined();
        if (joinNode) {
          // Join node is laid out downstream (strictly to the right of upstream work branch)
          const branchBox = await page.getByTestId(`case-node-${w1.id}`).boundingBox();
          const joinBox = await page.getByTestId(`case-node-${joinNode.id}`).boundingBox();
          expect(branchBox).not.toBeNull();
          expect(joinBox).not.toBeNull();
          if (branchBox && joinBox) {
            expect(joinBox.x).toBeGreaterThan(branchBox.x);
          }
          // Wait blocks edge rendered as dashed SVG path inside wait_blocks group
          const waitBlockPath = page
            .locator('[data-edge-kind="wait_blocks"] path.react-flow__edge-path')
            .first();
          await waitBlockPath.waitFor({ state: 'attached' });
          expect(await waitBlockPath.getAttribute('style')).toContain('stroke-dasharray');
        }

        // Clicking wait node opens Drawer Wait feed panel
        if (waitNode) {
          await page.getByTestId(`case-node-${waitNode.id}`).click();
          expect(await page.getByTestId('canvas-drawer').getAttribute('data-drawer-mode')).toBe('wait');
          await page.getByTestId('drawer-wait-panel').waitFor({ state: 'visible' });
        }

        // Expanding w1 then expanding w2 keeps at most 1 work card expanded AND preserves non-overlapping ELK layout
        await assertNoOverlappingBoxes(page, '[data-case-node-id]');
        await page.getByTestId(`work-expand-${w1.id}`).click();
        await page.waitForTimeout(350);
        expect(await page.locator('[data-expanded="true"]').count()).toBe(1);
        expect(await page.getByTestId(`case-node-${w1.id}`).getAttribute('data-expanded')).toBe('true');
        await assertNoOverlappingBoxes(page, '[data-case-node-id]');

        await page.getByTestId(`work-expand-${w2.id}`).click();
        await page.waitForTimeout(350);
        expect(await page.locator('[data-expanded="true"]').count()).toBe(1);
        expect(await page.getByTestId(`case-node-${w1.id}`).getAttribute('data-expanded')).toBe('false');
        expect(await page.getByTestId(`case-node-${w2.id}`).getAttribute('data-expanded')).toBe('true');
        await assertNoOverlappingBoxes(page, '[data-case-node-id]');
      }
    }

    // Scenario 3: Gated standalone Work + Lease -> WorkStageView -> Two-Stage Diff -> Approve -> Explicit Land
    const workId = asWorkId('work-web-gate');
    await client.dispatch({
      type: 'work.create',
      workId,
      title: 'Web Gated Release',
      goal: 'Ship app.ts update',
      workspaceId: wsId,
      source: {
        kind: 'linear',
        steps: [
          {
            kind: 'task',
            id: asNodeId('prep'),
            name: 'Prep',
            executor: { kind: 'simulated' },
            workspace: wsId,
          },
          { kind: 'gate', id: asNodeId('gate1'), name: 'Approval Gate', gate: { form: 'both' } },
        ],
      },
    });
    await client.dispatch({ type: 'work.start', workId });

    const leaseId = asLeaseId('lease-web-1');
    await client.dispatch({
      type: 'lease.mount',
      leaseId,
      owner: { kind: 'work', workId },
      workspaceId: wsId,
      strategy: 'worktree',
    });

    for (let i = 0; i < 40; i++) {
      const w = await client.getWork(workId);
      const l = await client.getLease(leaseId);
      if (w.ok && w.value.status === 'awaiting_approval' && l.ok && l.value.status === 'mounted') break;
      await new Promise((r) => setTimeout(r, 100));
    }
    const mountedLease = await client.getLease(leaseId);
    expect(mountedLease.ok).toBe(true);
    if (mountedLease.ok && mountedLease.value.mount) {
      writeFileSync(
        join(mountedLease.value.mount.effectiveCwd, 'src', 'app.ts'),
        'export const n = 42;\n',
        'utf8',
      );
    }

    await page.getByTestId('nav-refresh-btn').click();
    await page.getByTestId(`sidebar-task-work-${workId}`).waitFor({ state: 'visible' });
    await page.getByTestId(`sidebar-task-work-${workId}`).click();
    await page.getByTestId('work-stage-view').waitFor({ state: 'visible' });
    await page.getByTestId('lite-flow-canvas').waitFor({ state: 'visible' });
    await page.waitForTimeout(400);
    await assertNoOverlappingBoxes(page, '.lf-rf-card');
    await page.getByTestId('diff-file-row').first().waitFor({ state: 'visible' });

    // Assert Stage 2 /diff/file NOT requested until clicking file row
    expect(diffFileRequests.length).toBe(0);
    await page.getByTestId('diff-file-row').first().click();
    await page.getByTestId('diff-patch').waitFor({ state: 'visible' });
    expect(diffFileRequests.length).toBe(1);
    expect(await page.getByTestId('diff-patch').textContent()).toContain('export const n = 42');

    // Approve gate via WorkStageView Drawer
    await page.getByTestId('gate-approve-btn').waitFor({ state: 'visible' });
    await page.getByTestId('gate-approve-btn').click();
    await page.waitForTimeout(300);
    expect(await page.getByTestId('decision-chain').textContent()).toContain('approved');

    // Explicit Lease Land (requires confirm button, never silent)
    expect(readFileSync(join(repoDir, 'src', 'app.ts'), 'utf8')).toBe('export const n = 1;\n');
    await page.getByTestId('lease-land-btn').click();
    await page.getByTestId('lease-land-confirm-btn').click();
    for (let i = 0; i < 40; i++) {
      const l = await client.getLease(leaseId);
      if (l.ok && l.value.status === 'released') break;
      await new Promise((r) => setTimeout(r, 100));
    }
    expect(readFileSync(join(repoDir, 'src', 'app.ts'), 'utf8')).toBe('export const n = 42;\n');

    // Scenario 4: Blueprint authoring inside Agent Center -> saves flow + independent .canvas.json sidecar + validates
    await page.getByTestId('nav-agents').click();
    await page.getByTestId('agent-center-view').waitFor({ state: 'visible' });
    await page.getByTestId('hub-tab-blueprints').click();
    await page.getByTestId('nudge-plan').click();
    await page.getByTestId('blueprint-save-btn').click();
    await page.getByTestId('blueprint-status').waitFor({ state: 'visible' });
    await page.getByTestId('blueprint-validate-btn').click();
    await page.getByTestId('blueprint-diagnostics').waitFor({ state: 'visible' });

    expect(existsSync(join(sb.home, 'config', 'flows', 'feature-blueprint.json'))).toBe(true);
    expect(existsSync(join(sb.home, 'config', 'flows', 'feature-blueprint.canvas.json'))).toBe(true);

    await ctx.close();
    client.dispose();
    await srv.kill();
  });

  it('isolates HttpOnly cookies across prod and dev channels (AC-I4)', async () => {
    const prodSb = createTestSandbox({ channel: 'prod' });
    const devSb = createTestSandbox({ channel: 'dev' });
    sandboxes.push(prodSb, devSb);

    const prodSrv = prodSb.spawnServer();
    const devSrv = devSb.spawnServer();
    const prodInfo = await waitForServer(prodSb.home);
    const devInfo = await waitForServer(devSb.home);

    const b = await getBrowser();
    const ctx = await b.newContext();
    const page = await ctx.newPage();

    await page.goto(await mintRedeemUrl(prodInfo), { waitUntil: 'networkidle' });
    expect(await page.getByTestId('channel-badge').textContent()).toBe('prod');

    await page.goto(await mintRedeemUrl(devInfo), { waitUntil: 'networkidle' });
    expect(await page.getByTestId('channel-badge').textContent()).toBe('dev');

    const cookies = await ctx.cookies();
    const prodCookie = cookies.find((c) => c.name === `nan_sid_prod_${prodInfo.port}`);
    const devCookie = cookies.find((c) => c.name === `nan_sid_dev_${devInfo.port}`);
    expect(prodCookie).toBeDefined();
    expect(devCookie).toBeDefined();
    expect(prodCookie?.httpOnly).toBe(true);
    expect(devCookie?.httpOnly).toBe(true);

    await ctx.close();
    await prodSrv.kill();
    await devSrv.kill();
  });

  it('supports empty-state Web Seed CTA, auto-routing to Canvas when active Case exists, and Graphite Instrument design tokens', async () => {
    const sb = createTestSandbox({ channel: 'dev', fakeEngines: true });
    sandboxes.push(sb);

    const repoDir = await sb.createGitRepo('dogfood-web-repo', {
      initialFiles: { 'src/index.ts': 'export const ok = true;\n' },
    });
    const srv = sb.spawnServer();
    const info = await waitForServer(sb.home);
    const baseUrl = `http://${info.host}:${info.port}`;
    const client = new RemoteStudioClient({ baseUrl, token: info.token });

    const snap = await client.getConfigSnapshot();
    expect(snap.ok).toBe(true);
    if (snap.ok) {
      await client.putConfig(
        'workspaces',
        'workspaces',
        JSON.stringify({
          schemaVersion: 1,
          workspaces: [
            {
              id: asWorkspaceId('nan-studio-self'),
              title: 'NaN-Studio (self-host)',
              rootPath: repoDir,
              isolation: 'worktree',
            },
          ],
        }),
        snap.value.workspacesEtag,
      );
    }

    const b = await getBrowser();
    const ctx = await b.newContext();
    const page = await ctx.newPage();

    await page.goto(await mintRedeemUrl(info), { waitUntil: 'networkidle' });
    await page.getByTestId('studio-app').waitFor({ state: 'visible' });

    // Slim Left Rail: Work / Agents / Settings (no Federation in single-machine mode)
    expect(await page.getByTestId('nav-work').isVisible()).toBe(true);
    expect(await page.getByTestId('nav-agents').isVisible()).toBe(true);
    expect(await page.getByTestId('nav-settings').isVisible()).toBe(true);
    expect(await page.getByTestId('nav-federation').count()).toBe(0);

    // Graphite Instrument brand & CSS variables check (temp/web-ui-interaction-spec.md)
    expect(await page.getByTestId('brand-mark').isVisible()).toBe(true);
    const tokens = await page.evaluate(() => {
      const s = getComputedStyle(document.documentElement);
      return {
        bg: s.getPropertyValue('--bg').trim(),
        surface: s.getPropertyValue('--surface').trim(),
        surface2: s.getPropertyValue('--surface-2').trim(),
        accent: s.getPropertyValue('--accent').trim(),
        gate: s.getPropertyValue('--gate').trim(),
        wait: s.getPropertyValue('--wait').trim(),
        ask: s.getPropertyValue('--ask').trim(),
        draft: s.getPropertyValue('--draft').trim(),
        fontDisplay: s.getPropertyValue('--font-display').trim(),
        fontUi: s.getPropertyValue('--font-ui').trim(),
        fontMono: s.getPropertyValue('--font-mono').trim(),
      };
    });
    expect(tokens.bg).toBe('#12141a');
    expect(tokens.surface).toBe('#1a1d26');
    expect(tokens.surface2).toBe('#22262f');
    expect(tokens.accent).toBe('#e6a23c');
    expect(tokens.gate).toBeTruthy();
    expect(tokens.wait).toBeTruthy();
    expect(tokens.ask).toBeTruthy();
    expect(tokens.draft).toBeTruthy();
    expect(tokens.fontDisplay).toContain('Syne');
    expect(tokens.fontUi).toContain('IBM Plex Sans');
    expect(tokens.fontMono).toContain('IBM Plex Mono');

    // Launch self-host-boot seed via LaunchTaskModal -> jumps straight to RuntimeCanvasShell
    await page.getByTestId('sidebar-new-task-btn').click();
    await page.getByTestId('launch-task-modal').waitFor({ state: 'visible' });
    await page.getByTestId('launch-mode-case').click();
    await page.getByTestId('launch-seed-self-host-btn').click();

    await page.getByTestId('runtime-canvas-shell').waitFor({ state: 'visible' });
    await page.locator('[data-draft="true"]').first().waitFor({ state: 'visible' });
    expect(await page.getByTestId('isolation-latch').getAttribute('data-latch')).toBe('idle');
    expect(await page.locator('[data-edge-kind="wait_blocks"]').count()).toBe(1);
    await page.getByTestId('canvas-draft-bar').waitFor({ state: 'visible' });
    expect(await page.getByTestId('confirm-all-drafts-btn').isVisible()).toBe(true);

    // Seeded waiting items make root `/` land directly in work shell (newest waiting task active + self-host-boot in sidebar)
    const autoCtx = await b.newContext();
    const autoPage = await autoCtx.newPage();
    await autoPage.goto(await mintRedeemUrl(info), { waitUntil: 'networkidle' });
    await autoPage.getByTestId('work-shell').waitFor({ state: 'visible' });
    await autoPage.getByTestId('sidebar-task-case-self-host-boot').waitFor({ state: 'visible' });
    await autoPage.getByTestId('sidebar-task-case-self-host-boot').click();
    await autoPage.getByTestId('runtime-canvas-shell').waitFor({ state: 'visible' });

    // Explicit ?view=canvas opens Canvas directly
    await autoPage.goto(`${await mintRedeemUrl(info)}&next=${encodeURIComponent('/?view=canvas')}`, {
      waitUntil: 'networkidle',
    });
    await autoPage.getByTestId('runtime-canvas-shell').waitFor({ state: 'visible' });

    await autoCtx.close();
    await ctx.close();
    client.dispose();
    await srv.kill();
  });

  it('supports WorkType creation via LaunchTaskModal, live settings & prompt trace inspection, and assistant planning drawer', async () => {
    const sb = createTestSandbox({ channel: 'dev', fakeEngines: true });
    sandboxes.push(sb);

    const repoDir = await sb.createGitRepo('wt-canvas-repo', {
      initialFiles: { 'README.md': '# WorkType Canvas\n' },
    });
    const srv = sb.spawnServer();
    const info = await waitForServer(sb.home);
    const baseUrl = `http://${info.host}:${info.port}`;
    const client = new RemoteStudioClient({ baseUrl, token: info.token });

    const snap = await client.getConfigSnapshot();
    expect(snap.ok).toBe(true);
    if (snap.ok) {
      await client.putConfig(
        'workspaces',
        'workspaces',
        JSON.stringify({
          schemaVersion: 1,
          activeWorkspaceId: 'ws-wt-web',
          workspaces: [
            {
              id: asWorkspaceId('ws-wt-web'),
              title: 'WT Web Repo',
              rootPath: repoDir,
              isolation: 'worktree',
            },
          ],
        }),
        snap.value.workspacesEtag,
      );
    }

    const b = await getBrowser();
    const ctx = await b.newContext();
    const page = await ctx.newPage();

    await page.goto(await mintRedeemUrl(info), { waitUntil: 'networkidle' });
    await page.getByTestId('studio-app').waitFor({ state: 'visible' });

    // Open LaunchTaskModal -> 规划图 -> choose bugfix preset -> create case
    await page.getByTestId('sidebar-new-task-btn').click();
    await page.getByTestId('launch-task-modal').waitFor({ state: 'visible' });
    await page.getByTestId('launch-mode-case').click();
    await page.getByTestId('launch-worktype-bugfix').click();
    await page.getByTestId('launch-title-input').fill('修复构建竞态');
    await page.getByTestId('launch-case-goal-input').fill('修复多任务构建锁冲突并补充回归测试');
    await page.getByTestId('launch-submit-btn').click();
    await page.getByTestId('launch-task-modal').waitFor({ state: 'hidden' });
    await page.getByTestId('runtime-canvas-shell').waitFor({ state: 'visible' });

    // Active Case reflects bugfix work type and Assistant drawer opens
    await page.getByTestId('active-work-type-badge').waitFor({ state: 'visible' });
    expect(await page.getByTestId('active-work-type-badge').textContent()).toContain('缺陷排查与修复');
    await page.getByTestId('drawer-assistant-panel').waitFor({ state: 'visible' });

    // Switch to Settings & Prompt Trace tab -> verify bugfix facets & trace hit, add extraFacet & save
    await page.getByTestId('drawer-tab-settings').click();
    await page.getByTestId('drawer-settings-panel').waitFor({ state: 'visible' });
    await page.getByTestId('prompt-trace-list').waitFor({ state: 'visible' });
    expect(await page.getByTestId('prompt-trace-item-rule.locks-strict').getAttribute('data-status')).toBe(
      'hit',
    );
    expect(
      await page.getByTestId('prompt-trace-item-worktype.worktype-bugfix').getAttribute('data-status'),
    ).toBe('hit');

    await page.getByTestId('settings-isolation-select').selectOption('parallel');
    await page.getByTestId('settings-extra-facet-key').fill('envTier');
    await page.getByTestId('settings-extra-facet-val').fill('staging');
    await page.getByTestId('settings-extra-facet-add-btn').click();
    await page.getByTestId('settings-save-btn').click();

    await page.waitForFunction(
      () =>
        document
          .querySelector('[data-testid="prompt-trace-item-rule.isolation-parallel"]')
          ?.getAttribute('data-status') === 'hit',
      undefined,
      { timeout: 10_000 },
    );
    expect(await page.getByTestId('prompt-facet-snapshot').textContent()).toContain('envTier=staging');

    // Switch back to Assistant tab and send a planning message
    await page.getByTestId('drawer-tab-assistant').click();
    await page.getByTestId('assistant-chat-input').fill('请帮我拆解排查与验证分支');
    await page.getByTestId('assistant-chat-send-btn').click();
    await page.waitForTimeout(500);

    // Delete active Case via left sidebar right-click menu + Enter confirmation and verify removal
    const bugfixCid = (await client.listCases()).ok
      ? ((await client.listCases()) as { ok: true; value: readonly { id: string }[] }).value.at(0)?.id
      : undefined;
    expect(bugfixCid).toBeTruthy();
    await page
      .getByTestId(`sidebar-task-case-${bugfixCid}`)
      .click({ button: 'right', position: { x: 24, y: 14 } });
    await page.getByTestId('studio-context-menu').waitFor({ state: 'visible' });
    await page.getByTestId('cm-item-sidebar-task-delete').click();
    await page.getByTestId('sidebar-delete-confirm-modal').waitFor({ state: 'visible' });
    await page.keyboard.press('Enter');
    await page.getByTestId('sidebar-delete-confirm-modal').waitFor({ state: 'hidden' });
    const casesAfterDelete = await client.listCases();
    expect(casesAfterDelete.ok).toBe(true);
    if (casesAfterDelete.ok && bugfixCid) {
      expect(casesAfterDelete.value.some((c) => c.id === bugfixCid)).toBe(false);
    }

    await ctx.close();
    client.dispose();
    await srv.kill();
  });
});
