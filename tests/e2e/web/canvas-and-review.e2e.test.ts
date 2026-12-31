import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { RemoteStudioClient } from '@nan-studio/client';
import type {
  CanvasWorkBoxOverride,
  LeaseId,
  PlanCanvasSidecarState,
  ServerInfo,
} from '@nan-studio/protocol';
import {
  asAgentRef,
  asCanvasGroupId,
  asLeaseId,
  asNodeId,
  asPlanId,
  asRunId,
  asTurnId,
  asWorkId,
  asWorkspaceId,
  type CanvasDisplayState,
  CONFIG_IF_MATCH_ABSENT,
  makeAssistantNodeRunId,
  newWish,
} from '@nan-studio/protocol';
import { createTestSandbox, type TestSandbox, waitForServer } from '@nan-studio/test-sandbox';
import { type Browser, chromium, type Page } from 'playwright';

async function clickBlankCanvas(page: Page, button: 'left' | 'right') {
  // Independent starting cards can occupy the old root position, including after fit-to-view.
  const pane = page.locator('[data-cm-type="plan-pane"]');
  const position = await pane.evaluate((el) => {
    const rect = el.getBoundingClientRect();
    for (let y = 70; y < rect.height - 50; y += 36) {
      for (let x = 45; x < rect.width - 50; x += 36) {
        const hit = document.elementFromPoint(rect.left + x, rect.top + y);
        if (
          hit?.closest('[data-cm-type]') === el &&
          !hit.closest('button,.react-flow__node,.react-flow__edge')
        )
          return { x, y };
      }
    }
    throw new Error('找不到可操作的空白画布');
  });
  await pane.click({ button, position });
}

async function assertNoOverlappingBoxes(page: Page, selector: string) {
  const boxes = await page.locator(selector).evaluateAll((els) =>
    els
      .map((el) => {
        const r = el.getBoundingClientRect();
        return { label: el.textContent?.slice(0, 38), x: r.x, y: r.y, width: r.width, height: r.height };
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
  it('[PLAN-P18] shows a failed template write and creates the selected draft on retry', async () => {
    const sb = createTestSandbox({ channel: 'test', fakeEngines: true });
    sandboxes.push(sb);
    const srv = sb.spawnServer();
    const info = await waitForServer(sb.home, { pid: srv.pid });
    const client = new RemoteStudioClient({
      baseUrl: 'http://' + info.host + ':' + info.port,
      token: info.token,
    });
    const ctx = await (await getBrowser()).newContext();
    try {
      const wsId = asWorkspaceId('self-host-test');
      expect(
        (
          await client.registerWorkspace({
            id: wsId,
            rootPath: sb.createPlainDir('demo'),
            configMode: 'repo',
          })
        ).ok,
      ).toBe(true);
      const page = await ctx.newPage();
      await page.goto((await mintRedeemUrl(info)) + '&next=' + encodeURIComponent('/?view=canvas'), {
        waitUntil: 'networkidle',
      });
      const select = page.getByTestId('template-plan-select');
      await select.waitFor({ timeout: 5000 });
      await page.route(
        '**/api/commands',
        (route) =>
          route.fulfill({
            status: 400,
            json: { ok: false, error: { code: 'INVALID_COMMAND_PAYLOAD', message: '示例规划写入失败' } },
          }),
        { times: 1 },
      );
      await select.selectOption('self/fix-bug');
      await page
        .getByRole('alert')
        .filter({ hasText: '示例规划写入失败' })
        .first()
        .waitFor({ timeout: 5000 });
      expect(await client.listPlans()).toMatchObject({ ok: true, value: [] });
      await select.selectOption('self/fix-bug');
      await expect
        .poll(
          async () => {
            const plans = await client.listPlans();
            if (!plans.ok || plans.value.length !== 1) return [];
            const plan = await client.getPlan(plans.value[0]!.id);
            return plan.ok ? plan.value.nodes.map((n) => n.kind) : [];
          },
          { timeout: 7500 },
        )
        .toEqual(['work', 'work', 'join']);
    } finally {
      await ctx.close();
      client.dispose();
      await srv.kill();
    }
  });

  it('hides Federation in single-machine mode, upgrades Chat C0 to Plan Canvas with draft editing, reviews two-stage Diff & lands Lease, and saves Blueprint .canvas.json', async () => {
    const sb = createTestSandbox({ channel: 'test', fakeEngines: true });
    sandboxes.push(sb);

    const repoDir = await sb.createGitRepo('web-repo', {
      initialFiles: { 'src/app.ts': 'export const n = 1;\n' },
    });
    const srv = sb.spawnServer();
    const info = await waitForServer(sb.home, { pid: srv.pid });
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
    const ctx = await b.newContext({ viewport: { width: 1440, height: 900 } });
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

    await client.dispatch({
      type: 'plan.create',
      planId: asPlanId('home-history'),
      scope: { kind: 'global' },
      title: '开工记录',
      goal: '访问主页',
    });
    // Scenario 2: Launch Chat C0 -> send prompt -> upgrade to Plan Canvas -> draft branch editing
    await page.getByTestId('brand-home-btn').click();
    await page.getByTestId('home-workbench').getByRole('button', { name: '新建单聊' }).click();
    await page.getByTestId('launch-task-modal').waitFor({ state: 'visible' });
    await page.getByTestId('launch-submit-btn').click();
    await page.getByTestId('launch-task-modal').waitFor({ state: 'hidden' });
    await page.getByTestId('chat-view').waitFor({ state: 'visible' });

    await page.getByTestId('chat-input').fill('Refactor login module');
    await page.getByTestId('chat-send-btn').click();
    await page.waitForTimeout(400);
    await page.getByTestId('chat-upgrade-to-plan-btn').click();

    await page.getByTestId('runtime-canvas-shell').waitFor({ state: 'visible' });
    await page.getByTestId('canvas-stage').waitFor({ state: 'visible' });
    // Expand/full-width toggle button & removed floating assistant chrome must be gone
    expect(await page.getByTestId('canvas-drawer-expand-btn').count()).toBe(0);
    expect(await page.getByTestId('drawer-tab-diff').count()).toBe(0);
    expect(await page.getByTestId('assistant-resize-handle').count()).toBe(0);
    expect(await page.getByTestId('assistant-collapse-btn').count()).toBe(0);
    expect(await page.getByTestId('assistant-bubble-pill').count()).toBe(0);
    expect(await page.getByTestId('canvas-toggle-drawer-btn').count()).toBe(0);

    // Workspace policy is authoritative. The canvas exposes runtime status only.
    expect(await page.getByTestId('isolation-select').count()).toBe(0);
    expect(await page.getByTestId('isolation-mode').count()).toBe(0);
    expect(await page.getByTestId('branch-assist-select').count()).toBe(0);
    expect(await page.getByTestId('join-assist-select').count()).toBe(0);
    expect(await page.getByTestId('add-draft-branch-btn').count()).toBe(0);
    await page.getByTestId('canvas-engineering-status-btn').click();
    await page.getByTestId('engineering-panel-worktrees').waitFor({ state: 'visible' });
    await page.getByTestId('engineering-tab-locks').click();
    await page.getByTestId('engineering-panel-locks').waitFor({ state: 'visible' });
    await page
      .getByTestId('engineering-status-modal')
      .getByRole('button', { name: '关闭', exact: true })
      .click();

    // [PLAN-C01][PLAN-C02] Detached quick-create -> planner square -> drawer
    await page.locator('[data-cm-type="plan-pane"]').click({ button: 'right', position: { x: 120, y: 80 } });
    await page.getByRole('menuitem', { name: '新建对话' }).click();
    await page.getByTestId('canvas-quick-create-popover').waitFor({ state: 'visible' });
    await page.getByTestId('qc-item-assistant').waitFor({ state: 'visible' });
    await page.getByTestId('qc-item-assistant').click();
    await page.getByTestId('qc-prompt-input').fill('拆分登录重构与单测');
    await page.getByTestId('qc-prompt-submit-btn').click();
    const plannerCard = page.locator('[data-kind="planner"]').first();
    await plannerCard.waitFor({ state: 'visible' });
    // [PLAN-B08] A single click selects. Double-click opens the shared inspector.
    await plannerCard.click();
    expect(await page.getByTestId('planner-node-drawer').count()).toBe(0);
    await plannerCard.dblclick();
    expect(await page.getByTestId('planner-details').count()).toBe(0);
    await page.getByTestId('planner-node-drawer').waitFor({ state: 'visible' });
    await page.getByTestId('drawer-assistant-panel').waitFor({ state: 'visible' });
    const inspector = page.getByTestId('planner-node-drawer');
    expect((await inspector.boundingBox())?.width).toBe(480);
    await inspector.getByRole('button', { name: '调整面板宽度' }).press('ArrowLeft');
    expect((await inspector.boundingBox())?.width).toBe(500);
    await inspector.getByRole('button', { name: '最大化' }).click();
    expect((await inspector.boundingBox())?.width).toBeGreaterThan(640);
    await inspector.getByRole('button', { name: '还原' }).click();
    // [PLAN-B03] Extract a completed turn as a fixed material, then rename it via IME.
    const material = page.locator('[data-material-id]').first();
    const extract = page.locator('[data-testid^="extract-turn-material-"]').first();
    await page
      .locator('.ns-conv-assistant')
      .filter({ has: page.locator('[data-testid^="extract-turn-material-"]') })
      .first()
      .hover({ timeout: 7000 });
    await extract.click({ timeout: 4000 });
    await material.waitFor({ state: 'visible', timeout: 5000 });
    await page.getByTestId('planner-drawer-close-btn').click();
    await page.getByTestId('planner-node-drawer').waitFor({ state: 'hidden' });

    // [PLAN-B03] Cutting out a turn is available directly on the planner, with no conversation drawer.
    await plannerCard.click({ button: 'right' });
    const globalItems = page.getByRole('menuitem', {
      name: /命令面板|全站搜索|切换视图|刷新工作台状态|快捷键设置/,
    });
    await page.getByRole('menuitem', { name: '切出素材' }).waitFor();
    expect(await globalItems.count()).toBe(0);
    await page.getByRole('menuitem', { name: '切出素材' }).hover();
    await page.getByRole('menuitem', { name: '选择对话轮次' }).click();
    const turnDialog = page.getByRole('dialog', { name: '对话结论' });
    await turnDialog.getByLabel('选择轮次').waitFor({ state: 'visible', timeout: 5000 });
    await page.keyboard.press('Escape');
    await turnDialog.waitFor({ state: 'hidden', timeout: 2000 });
    await material.locator('.bb-material-body').dblclick();
    await page.getByRole('dialog').getByRole('button', { name: '复制为文本' }).click();
    await page.getByLabel('素材正文').fill('独立文本预览');
    await page.getByRole('dialog').getByRole('button', { name: '预览排版' }).click();
    await page.getByRole('dialog').getByText('独立文本预览').waitFor();
    await page.getByRole('dialog').getByRole('button', { name: '关闭' }).click();

    // [PLAN-C03] Right-click empty canvas shows clean detached node menu (no legacy 新建草稿分支)
    await clickBlankCanvas(page, 'right');
    await page.getByRole('menuitem', { name: '新建对话' }).waitFor({ state: 'visible' });
    expect(await globalItems.count()).toBe(0);
    expect(await page.getByRole('menuitem', { name: '在此处新建便签' }).count()).toBe(0);
    expect(await page.getByRole('menuitem', { name: '新建草稿分支' }).count()).toBe(0);
    await page.getByRole('menuitem', { name: '新建对话' }).click();
    await page.getByTestId('canvas-quick-create-popover').waitFor({ state: 'visible' });
    await page.keyboard.press('Escape');
    await page.getByTestId('canvas-quick-create-popover').waitFor({ state: 'hidden' });

    await material.getByTitle('点击重命名素材').click({ timeout: 5000 });
    const body = material.getByLabel('素材标题');
    await body.fill('');
    const ime = await page.context().newCDPSession(page);
    const compose = async (text: string) =>
      ime.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length });
    for (const text of ['s', 'sh', 'shu', "shu'c", "shu'ch", "shu'chu"]) {
      await compose(text);
      expect(await body.inputValue()).toBe(text);
    }
    await ime.send('Input.insertText', { text: '输出' });
    await compose('qu');
    await compose('');
    expect(await body.inputValue()).toBe('输出');
    await body.press('Enter');
    await material.getByTitle('点击重命名素材').filter({ hasText: '输出' }).waitFor({ timeout: 3000 });
    await ime.detach();

    // [PLAN-B06] [PLAN-B10] Select across node types, drag together, derive at release.
    await material.click({ position: { x: 6, y: 6 } });
    await plannerCard.click({ modifiers: ['Control'] });
    const menu = page.getByTestId('canvas-multiselect-bar');
    await menu.waitFor({ state: 'visible' });
    expect(await menu.textContent()).toContain('已选 2 项');
    expect(await page.getByTestId('planner-node-drawer').count()).toBe(0);
    const beforeMaterial = await material.boundingBox();
    const beforePlanner = await plannerCard.boundingBox();
    if (!beforeMaterial || !beforePlanner) throw new Error('缺少选区节点');
    const drop = { x: beforeMaterial.x + 96, y: beforeMaterial.y + 116 };
    await page.mouse.move(beforeMaterial.x + 6, beforeMaterial.y + beforeMaterial.height - 8);
    await page.mouse.down();
    await page.mouse.move(drop.x, drop.y, { steps: 16 });
    await page.mouse.up();
    await page.waitForFunction(
      ({ x, y }) => {
        const rect = document.querySelector('.plan-multiselect-floating-bar')?.getBoundingClientRect();
        return rect && Math.abs(rect.left - x - 8) < 3 && Math.abs(rect.top - y - 8) < 3;
      },
      drop,
      { timeout: 4000 },
    );
    const afterMaterial = await material.boundingBox();
    const afterPlanner = await plannerCard.boundingBox();
    if (!afterMaterial || !afterPlanner) throw new Error('拖动后节点丢失');
    expect(afterMaterial.x - beforeMaterial.x).toBeGreaterThan(70);
    expect(afterPlanner.x - afterMaterial.x).toBeCloseTo(beforePlanner.x - beforeMaterial.x, 0);
    expect(afterPlanner.y - afterMaterial.y).toBeCloseTo(beforePlanner.y - beforeMaterial.y, 0);
    // [PLAN-B01] The pen button and its key hint must fit the closed dock.
    const dock = page.getByTestId('blackboard-dock');
    expect(
      await dock.evaluate((el) => {
        const box = el.getBoundingClientRect();
        const items = el.querySelectorAll('button, .bb-dock-kbd');
        return (
          items.length === 6 &&
          Array.from(items).every((item) => {
            const r = item.getBoundingClientRect();
            return r.left >= box.left && r.right <= box.right && r.top >= box.top && r.bottom <= box.bottom;
          })
        );
      }),
    ).toBe(true);

    // [PLAN-B06] The UI itself must create the detached planner and both source references.
    await page.getByTestId('multiselect-derive-node-btn').click();
    await page.getByTestId('qc-item-assistant').click();
    await page.getByTestId('qc-prompt-input').fill('基于选区规划');
    // [PLAN-B34] Let the subscription update the canvas before the first HTTP reply.
    // A later reply must never dismiss the next quick-create dialog.
    let releaseFirst!: () => void;
    const held = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    await page.route(
      '**/api/commands',
      async (route) => {
        const response = await route.fetch();
        await held;
        await route.fulfill({ response });
      },
      { times: 1 },
    );
    try {
      await page.getByTestId('qc-prompt-submit-btn').click();
      const derived = page.locator('[data-kind="planner"]').nth(1);
      await derived.waitFor({ state: 'visible', timeout: 8500 });
      await expect.poll(() => derived.innerText(), { timeout: 6500 }).toContain('基于选区规划');
      await clickBlankCanvas(page, 'left');
      await menu.waitFor({ state: 'hidden' });
      await page.getByTestId('viewport-menu-btn').click();
      await page.getByRole('button', { name: '显示全部引用' }).click();
      await expect.poll(() => page.locator('[data-edge-kind="source_ref"]').count()).toBe(2);
      expect(await inspector.isVisible()).toBe(false);

      await expect.poll(() => derived.getAttribute('data-status'), { timeout: 10000 }).toBe('completed');
      // [PLAN-B06] The single material context menu also works without a typed prompt.
      await material.click({ button: 'right' });
      await page.getByRole('menuitem', { name: '基于此素材创建节点' }).click();
      await page.getByTestId('qc-item-assistant').click();
      const input = page.getByTestId('qc-prompt-input');
      await input.waitFor({ state: 'visible' });
      await input.fill('核对来源', { timeout: 3000 });
      const refreshed = page.waitForResponse('**/api/plans', { timeout: 8000 });
      releaseFirst();
      await refreshed;
      // Edit across the late response and verify the second form keeps its own input.
      await input.pressSequentially(' material-2', { delay: 45, timeout: 3000 });
      expect(await input.inputValue({ timeout: 3000 })).toBe('核对来源 material-2');
      await input.fill('', { timeout: 3000 });
    } finally {
      releaseFirst();
    }
    await page.getByTestId('qc-prompt-submit-btn').click({ timeout: 8000 });
    await page.locator('[data-kind="planner"]').nth(2).waitFor({ state: 'visible' });
    expect(await inspector.isVisible()).toBe(false);
    await page.locator('[data-edge-kind="source_ref"]').nth(2).waitFor({ state: 'attached' });
    await clickBlankCanvas(page, 'left');

    for (const label of ['文本', '文件', '图片']) {
      await clickBlankCanvas(page, 'right');
      await page.getByRole('menuitem', { name: '新建素材' }).hover();
      await page
        .getByRole('menuitem', { name: label === '文本' ? '文本素材' : label + '组', exact: true })
        .click();
      const create = page.getByRole('dialog', { name: label });
      await create.getByLabel('素材标题').fill(`验收${label}`);
      if (label === '文本') await create.getByLabel('素材正文').fill('跨轮次保留的结论');
      else
        await create.locator('input[type=file]').setInputFiles(
          label === '文件'
            ? ['a', 'b'].map((name) => ({
                name: `${name}.txt`,
                mimeType: 'text/plain',
                buffer: Buffer.from(name),
              }))
            : {
                name: '图.png',
                mimeType: 'image/png',
                buffer: Buffer.from(
                  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
                  'base64',
                ),
              },
        );
      await create.getByRole('button', { name: '放到画布' }).click();
      await create.waitFor({ state: 'hidden', timeout: 5000 });
      await page.getByText(`验收${label}`, { exact: true }).waitFor({ state: 'visible', timeout: 5000 });
    }
    // Create draft branch via client command and verify draft editing & confirmation flow
    const initialPlans = await client.listPlans();
    expect(initialPlans.ok).toBe(true);
    const seedCid = initialPlans.ok ? initialPlans.value[0]?.id : undefined;
    expect(seedCid).toBeDefined();
    if (seedCid) {
      await client.dispatch({
        type: 'plan.branch_add',
        planId: seedCid,
        kind: 'work',
        title: 'Draft Branch',
        draft: true,
      });
    }

    const draftNode = page.locator('[data-draft="true"]').first();
    await draftNode.waitFor({ state: 'visible' });

    // Single-clicking draft node selects it cleanly without opening draft modal
    await page.getByTestId('plan-fit-view-btn').click();
    const draftTitle = draftNode.getByText('Draft Branch', { exact: true });
    await draftTitle.click();
    expect(await page.getByTestId('canvas-selection-bar').count()).toBe(0);
    expect(await page.getByTestId('plan-draft-modal').count()).toBe(0);

    // Right-clicking draft node opens context menu -> 编辑草稿 opens Draft editor modal
    await page.waitForTimeout(200);
    await draftTitle.click({ button: 'right' });
    const editDraftItem = page.getByRole('menuitem', { name: '编辑草稿' });
    await editDraftItem.waitFor({ state: 'visible' });
    await editDraftItem.click();
    await page.getByTestId('plan-draft-modal').waitFor({ state: 'visible' });
    await page.getByTestId('drawer-draft-panel').waitFor({ state: 'visible' });
    // [PLAN-B07] Keep the draft in the same canvas and hide destructive actions.
    expect(await page.locator('.canvas-stage-viewport .canvas-panel').count()).toBe(1);
    expect(await page.getByTestId('drawer-draft-remove-btn').isVisible()).toBe(false);
    expect(await page.getByTestId('drawer-draft-parent-select').isVisible()).toBe(false);
    expect((await page.getByTestId('plan-draft-modal').boundingBox())?.width).toBe(500);
    await page.getByRole('button', { name: '与助理讨论' }).click();
    await page.getByRole('button', { name: '查看草稿' }).click();
    await page.getByTestId('drawer-draft-title-input').fill('API Harden Branch');
    await page.getByTestId('drawer-draft-confirm-btn').click();
    await page.locator('[data-draft="true"]').first().waitFor({ state: 'detached', timeout: 5000 });
    expect(await page.locator('[data-draft="true"]').count()).toBe(0);

    await page.getByTestId('node-conversation-modal').waitFor({ state: 'visible' });
    await page.keyboard.press('Escape');

    // M1 + M2(wait) + M5: Build 2 work branches + blocking wait + join on the active Plan
    const plansList = await client.listPlans();
    expect(plansList.ok).toBe(true);
    const activeCid = plansList.ok ? plansList.value[0]!.id : undefined;
    expect(activeCid).toBeDefined();
    if (activeCid) {
      await client.dispatch({
        type: 'plan.branch_add',
        planId: activeCid,
        kind: 'work',
        title: 'Secondary UI Branch',
        draft: false,
      });
      const cCur = await client.getPlan(activeCid);
      expect(cCur.ok).toBe(true);
      if (cCur.ok) {
        const workNodes = cCur.value.nodes.filter(
          (n) => n.kind === 'work' && (n.title === 'API Harden Branch' || n.title === 'Secondary UI Branch'),
        );
        expect(workNodes.length).toBe(2);
        const w1 = workNodes[0]!;
        const w2 = workNodes[1]!;

        await client.dispatch({
          type: 'plan.branch_add',
          planId: activeCid,
          kind: 'wait',
          title: 'Design Spec Wait',
          waitReason: 'Need schema spec',
          blocks: [w2.id],
          draft: false,
        });
        await client.dispatch({
          type: 'plan.join_add',
          planId: activeCid,
          title: 'Final Join Assembly',
          dependsOn: [w1.id, w2.id],
          draft: false,
        });

        for (let i = 0; i < 40; i++) {
          const checkPlan = await client.getPlan(activeCid);
          if (checkPlan.ok) {
            const cw1 = checkPlan.value.nodes.find((n) => n.id === w1.id);
            const cw2 = checkPlan.value.nodes.find((n) => n.id === w2.id);
            if (cw1?.kind === 'work' && cw1.workId && cw2?.kind === 'work' && cw2.workId) break;
          }
          await new Promise((r) => setTimeout(r, 100));
        }

        await page.getByTestId('nav-refresh-btn').click();
        await page.waitForTimeout(500);

        const cWithJoin = await client.getPlan(activeCid);
        const joinNode = cWithJoin.ok ? cWithJoin.value.nodes.find((n) => n.kind === 'join') : undefined;
        const waitNode = cWithJoin.ok ? cWithJoin.value.nodes.find((n) => n.kind === 'wait') : undefined;
        expect(joinNode).toBeDefined();
        expect(waitNode).toBeDefined();
        if (joinNode) {
          // Join node is laid out downstream (strictly to the right of upstream work branch)
          const branchBox = await page.getByTestId(`plan-node-${w1.id}`).boundingBox();
          const joinBox = await page.getByTestId(`plan-node-${joinNode.id}`).boundingBox();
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

        // No standalone-Work jump button on Plan nodes & child Works never appear in top-level sidebar
        expect(await page.locator('[data-testid^="work-open-stage-"]').count()).toBe(0);
        const cw1Final = cWithJoin.ok ? cWithJoin.value.nodes.find((n) => n.id === w1.id) : undefined;
        const cw2Final = cWithJoin.ok ? cWithJoin.value.nodes.find((n) => n.id === w2.id) : undefined;
        if (cw1Final?.kind === 'work' && cw1Final.workId) {
          expect(await page.getByTestId(`sidebar-task-work-${cw1Final.workId}`).count()).toBe(0);
        }
        if (cw2Final?.kind === 'work' && cw2Final.workId) {
          expect(await page.getByTestId(`sidebar-task-work-${cw2Final.workId}`).count()).toBe(0);
        }

        // Single-clicking wait node selects it cleanly; double-clicking opens Wait feed modal (Esc closes)
        if (waitNode) {
          await page.getByTestId(`plan-node-${waitNode.id}`).waitFor({ state: 'attached' });
          await page.waitForTimeout(350);
          await page.getByTestId('plan-fit-view-btn').click();
          await page.waitForTimeout(300);
          await page.getByTestId(`plan-node-${waitNode.id}`).click();
          // [PLAN-B11] Selecting a node must not lift edge hit areas above other work cards.
          const workLayer = await page
            .getByTestId(`plan-node-${w1.id}`)
            .evaluate((card) => Number(getComputedStyle(card.closest('.react-flow__node')!).zIndex));
          const edgeLayers = await page
            .locator('.react-flow__edges > svg:has(.react-flow__edge-interaction)')
            .evaluateAll((edges) => edges.map((edge) => Number(getComputedStyle(edge).zIndex)));
          expect(edgeLayers.length).toBeGreaterThan(0);
          expect(Math.max(...edgeLayers)).toBeLessThan(workLayer);
          expect(await page.getByTestId('plan-wait-modal').count()).toBe(0);
          await page.getByTestId(`plan-node-${waitNode.id}`).dblclick();
          await page.getByTestId('plan-wait-modal').waitFor({ state: 'visible' });
          await page.getByTestId('drawer-wait-panel').waitFor({ state: 'visible' });
          // [PLAN-B08] Switch in one click without closing the inspector.
          await page.getByTestId('plan-assistant-btn').click({ timeout: 4000 });
          await page.getByTestId('drawer-assistant-panel').waitFor({ state: 'visible', timeout: 3000 });
          expect(await page.locator('.canvas-panel').count()).toBe(1);
          await page.keyboard.press('Escape');
          await page.getByTestId('plan-wait-modal').waitFor({ state: 'hidden' });
        }

        // Compact work cards render with zero overlaps; double-clicking w1 opens NodeConversationModal and Esc returns to canvas
        // Wait for the drawer's exit transition and the resulting canvas reflow.
        await expect
          .poll(
            async () => {
              await assertNoOverlappingBoxes(page, '[data-plan-node-id]');
              return true;
            },
            { timeout: 5000 },
          )
          .toBe(true);
        await page.getByTestId('plan-fit-view-btn').click();
        await page.waitForTimeout(250);
        // [PLAN-B11] Stage details sit between work information and actions without overlapping output.
        const workCard = page.getByTestId(`plan-node-${w1.id}`);
        // Compact density intentionally hides secondary actions.
        for (
          let i = 0;
          i < 5 && (await page.getByTestId('canvas-zoom-bar').getAttribute('data-density')) === 'compact';
          i++
        ) {
          const previous = await page.getByTestId('canvas-zoom-value').innerText();
          await page.getByRole('button', { name: '放大画布', exact: true }).click();
          await expect.poll(() => page.getByTestId('canvas-zoom-value').innerText()).not.toBe(previous);
          await page.waitForTimeout(180);
        }
        const toggle = workCard.getByRole('button', { name: /步骤摘要|隐藏步骤/ });
        const top = await workCard.evaluate((el) => el.getBoundingClientRect().top);
        await toggle.click({ timeout: 3500 });
        const stageList = page.getByTestId(`work-stage-flow-${w1.id}`);
        await stageList.waitFor({ state: 'visible', timeout: 3500 });
        expect(await stageList.getByRole('button', { name: /展开并定位/ }).count()).toBeGreaterThan(0);
        expect(
          await stageList
            .locator('.canvas-stage-step > span')
            .evaluateAll(
              (labels) =>
                labels.length > 0 && labels.every((label) => getComputedStyle(label).whiteSpace === 'nowrap'),
            ),
        ).toBe(true);
        expect(await workCard.evaluate((el) => el.getBoundingClientRect().top)).toBeCloseTo(top, 0);
        const layout = await workCard.evaluate((card) => {
          const stages = card.querySelector('.canvas-stage-list')!.getBoundingClientRect();
          // A work without recorded usage or agent metadata has no second line.
          const info = (
            card.querySelector('[data-testid="canvas-node-second-line"]') ??
            card.querySelector('.plan-node-head-row')!
          ).getBoundingClientRect();
          const actions = card.querySelector('.canvas-secondary')!.getBoundingClientRect();
          const preview = card.querySelector('.canvas-preview')?.getBoundingClientRect();
          return {
            previous: info.bottom,
            top: stages.top,
            bottom: stages.bottom,
            next: Math.min(actions.top, preview?.top ?? actions.top),
          };
        });
        expect(layout.previous).toBeLessThanOrEqual(layout.top);
        expect(layout.bottom).toBeLessThanOrEqual(layout.next);
        await toggle.click();
        await stageList.waitFor({ state: 'hidden' });
        // [PLAN-B11] Ordinary work keeps its compact stage list in the main view.
        expect(await page.getByTestId('work-step-group').count()).toBe(0);
        // Stage step right-click -> "查看步骤对话" & "切出素材"
        await toggle.click();
        await stageList.waitFor({ state: 'visible' });
        const stageStep = stageList.locator('.canvas-stage-step').first();
        await stageStep.click({ button: 'right' });
        await page.getByRole('menuitem', { name: '切出素材' }).waitFor({ state: 'visible' });
        await page.getByRole('menuitem', { name: '查看步骤对话' }).click();
        await page.getByTestId('node-conversation-modal').waitFor({ state: 'visible' });
        await page.keyboard.press('Escape');
        await page.getByTestId('node-conversation-modal').waitFor({ state: 'hidden' });
        await toggle.click();
        await stageList.waitFor({ state: 'hidden' });

        await workCard.dblclick();
        await page.getByTestId('node-conversation-modal').waitFor({ state: 'visible' });
        await page.keyboard.press('Escape');
        await page.getByTestId('node-conversation-modal').waitFor({ state: 'hidden' });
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
          { kind: 'gate', id: asNodeId('gate1'), name: 'Approval Gate', form: 'both' },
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
    await page.getByTestId(`sidebar-task-work-${workId}`).locator('.ns-task-hitarea').click();
    await page.getByTestId('work-stage-view').waitFor({ state: 'visible' });
    await page.getByTestId('work-bb-tab-flow').click();
    await page.getByTestId('work-group-node-gate1').waitFor({ state: 'visible' });
    await page.waitForTimeout(400);
    await assertNoOverlappingBoxes(page, '.plan-subflow-node');
    // Standalone Work has NO permanent right sidebar
    expect(await page.getByTestId('work-stage-drawer').count()).toBe(0);
    expect(await page.getByTestId('work-toggle-drawer-btn').count()).toBe(0);

    // Branch status bar replaces legacy lease chrome
    const workBranchBar = page.getByTestId('work-stage-view').getByTestId('branch-status-bar');
    await workBranchBar.waitFor({ state: 'visible' });
    expect(await workBranchBar.getByTestId('branch-route-badge').textContent()).toContain(
      'work/web-gate→main',
    );
    const workStageText = (await page.getByTestId('work-stage-view').textContent()) ?? '';
    expect(workStageText).not.toContain('Worktree Lease');
    expect(workStageText).not.toContain('合回 Land');
    expect(workStageText).not.toContain('挂载租约');

    // Select gate1 node in flow tab and switch to Diff & Gate tab on WorkBlackboardPane
    await page.getByTestId('work-group-node-gate1').dblclick();
    await page.getByTestId('work-bb-tab-diff').click();
    await page.getByTestId('diff-file-row').first().waitFor({ state: 'visible' });

    // Assert Stage 2 /diff/file NOT requested until clicking file row
    expect(diffFileRequests.length).toBe(0);
    await page.getByTestId('diff-file-row').first().click();
    await page.getByTestId('diff-patch').waitFor({ state: 'visible' });
    expect(diffFileRequests.length).toBe(1);
    expect(await page.getByTestId('diff-patch').textContent()).toContain('export const n = 42');

    // Approve gate via WorkBlackboardPane Diff & Gate tab
    await page.getByTestId('gate-approve-btn').waitFor({ state: 'visible' });
    await page.getByTestId('gate-approve-btn').click();
    await page.getByTestId('decision-chain').filter({ hasText: '已通过' }).waitFor({ state: 'visible' });
    expect(await page.getByTestId('decision-chain').textContent()).toContain('已通过');

    // Explicit branch merge + auto cleanup (requires confirm modal, never silent)
    expect(readFileSync(join(repoDir, 'src', 'app.ts'), 'utf8')).toBe('export const n = 1;\n');
    await page.getByTestId('work-blackboard-pane').getByTestId('branch-merge-btn').click();
    await page.getByTestId('branch-merge-modal').waitFor({ state: 'visible' });
    expect(await page.getByTestId('branch-merge-policy-notice').textContent()).toContain(
      '压缩合并并自动清理工作分支',
    );
    await page.getByTestId('branch-merge-confirm-btn').click();
    for (let i = 0; i < 40; i++) {
      const l = await client.getLease(leaseId);
      if (l.ok && l.value.status === 'released') break;
      await new Promise((r) => setTimeout(r, 100));
    }
    expect(readFileSync(join(repoDir, 'src', 'app.ts'), 'utf8')).toBe('export const n = 42;\n');
    if (mountedLease.ok && mountedLease.value.mount) {
      expect(existsSync(mountedLease.value.mount.effectiveCwd)).toBe(false);
    }

    // Scenario 4: Blueprint / LiteFlow authoring inside Agent Center -> saves flow + independent .canvas.json sidecar + validates
    await page.getByTestId('nav-assets').click();
    await page.getByTestId('agent-center-view').waitFor({ state: 'visible' });
    await page.getByTestId('hub-tab-flows').click();
    await page.getByTestId('lf-create-btn').click();
    await page.getByTestId('subplan-workspace').waitFor({ state: 'visible' });
    await page.getByTestId('lf-node-step_1').dblclick();
    expect(await page.getByText('高级设置', { exact: true }).count()).toBe(0);
    await page.getByTestId('lf-node-executor-kind').selectOption('simulated');
    await page.getByRole('button', { name: '模板设置与更多操作' }).click();
    await page.getByRole('button', { name: '基本信息' }).click();
    await page.getByTestId('lf-meta-id-input').fill('feature-blueprint');
    await page.getByTestId('lf-meta-layer-select').selectOption('global');
    const editor = page.getByTestId('subplan-workspace');
    await editor.getByRole('checkbox', { name: '流程结束后接力' }).check();
    const prompts = editor.getByPlaceholder('根据本轮交付，规划后续工作…');
    await prompts.first().fill('按报告开发');
    await editor.getByRole('button', { name: '添加下一棒' }).click();
    await prompts.nth(1).fill('根据清单复验');
    const startNodeBox = await page.getByTestId('lf-node-start').boundingBox();
    expect(startNodeBox).not.toBeNull();
    if (startNodeBox) {
      await page.mouse.move(
        startNodeBox.x + startNodeBox.width / 2,
        startNodeBox.y + startNodeBox.height / 2,
      );
      await page.mouse.down();
      await page.mouse.move(
        startNodeBox.x + startNodeBox.width / 2 + 24,
        startNodeBox.y + startNodeBox.height / 2 + 16,
        { steps: 4 },
      );
      await page.mouse.up();
    }
    await page.getByRole('button', { name: '模板设置与更多操作' }).click();
    await page.getByTestId('lf-editor-validate-btn').click();
    await page.getByTestId('lf-editor-status').waitFor({ state: 'visible' });
    await page.getByTestId('lf-editor-save-btn').click();
    await page.waitForFunction(
      () =>
        (document.querySelector('[data-testid="lf-editor-status"]')?.textContent ?? '').includes('已保存'),
      undefined,
      { timeout: 10_000 },
    );

    expect(existsSync(join(sb.home, 'config', 'flows', 'feature-blueprint.json'))).toBe(true);
    expect(existsSync(join(sb.home, 'config', 'flows', 'feature-blueprint.canvas.json'))).toBe(true);

    await editor.getByRole('button', { name: '返回', exact: true }).click();
    await page.getByTestId('lf-edit-btn-feature-blueprint').click();
    await page.getByRole('button', { name: '模板设置与更多操作' }).click();
    await editor.getByRole('button', { name: '基本信息' }).click();
    expect(await prompts.first().inputValue()).toBe('按报告开发');
    expect(await prompts.nth(1).inputValue()).toBe('根据清单复验');
    await editor.getByRole('button', { name: '移除', exact: true }).first().click();
    expect(await prompts.count()).toBe(1);
    expect(await prompts.first().inputValue()).toBe('根据清单复验');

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
    const ctx = await b.newContext({ viewport: { width: 1440, height: 900 } });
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

  it('supports navigating to draft and wait panels from home, auto-routing to Canvas when active Plan exists, and Studio light design tokens', async () => {
    const sb = createTestSandbox({ channel: 'dev', fakeEngines: true });
    sandboxes.push(sb);

    const repoDir = await sb.createGitRepo('dogfood-web-repo', {
      initialFiles: { 'src/index.ts': 'export const ok = true;\n' },
    });
    const srv = sb.spawnServer();
    const info = await waitForServer(sb.home, { pid: srv.pid });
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
    const ctx = await b.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await ctx.newPage();

    await page.goto(await mintRedeemUrl(info), { waitUntil: 'networkidle' });
    await page.getByTestId('studio-app').waitFor({ state: 'visible' });

    // Slim Left Rail: Work / Agents / Settings (no Federation in single-machine mode)
    expect(await page.getByTestId('unified-task-sidebar').isVisible()).toBe(true);
    expect(await page.getByTestId('nav-assets').isVisible()).toBe(true);
    expect(await page.getByTestId('nav-settings').isVisible()).toBe(true);
    expect(await page.getByTestId('nav-federation').count()).toBe(0);

    // Default Studio theme and brand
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
    expect(tokens.bg).toBe('#fafbfd');
    expect(tokens.surface).toBe('#ffffff');
    expect(tokens.surface2).toBe('#f1f3f8');
    expect(tokens.accent).toBe('#08766e');
    expect(tokens.gate).toBeTruthy();
    expect(tokens.wait).toBeTruthy();
    expect(tokens.ask).toBeTruthy();
    expect(tokens.draft).toBeTruthy();
    expect(tokens.fontDisplay).toBe(tokens.fontUi);
    expect(tokens.fontUi).toContain('Segoe UI');
    expect(tokens.fontUi).toContain('Microsoft YaHei');
    expect(tokens.fontMono).toContain('IBM Plex Mono');

    // [WEB-N07] Create the approval fixture through the test client.
    const planId = asPlanId('self-host-boot');
    expect(
      (
        await client.dispatch({
          type: 'plan.create',
          planId,
          scope: { kind: 'global' },
          title: '检查草稿',
          goal: '检查草稿',
        })
      ).ok,
    ).toBe(true);
    expect(
      (
        await client.dispatch({
          type: 'plan.branch_add',
          planId,
          kind: 'work',
          draft: true,
          title: '检查提交',
          goal: '检查代码',
        })
      ).ok,
    ).toBe(true);
    const current = await client.getPlan(planId);
    if (!current.ok) throw new Error(current.error.message);
    const draft = current.value.nodes.find((n) => n.draft);
    if (!draft) throw new Error('缺少待确认节点');
    expect(
      (
        await client.dispatch({
          type: 'plan.branch_add',
          planId,
          kind: 'wait',
          draft: false,
          title: '等待验收',
          waitReason: '检查验收环境',
          blocks: [draft.id],
        })
      ).ok,
    ).toBe(true);
    await page.getByTestId('brand-home-btn').click();
    await page.locator('.desk-row').filter({ hasText: '检查提交' }).first().click();
    await page.getByTestId('drawer-draft-panel').waitFor();
    await page.getByTestId('brand-home-btn').click();
    await page.locator('.desk-row').filter({ hasText: '等待验收' }).click();
    await page.getByTestId('drawer-wait-panel').waitFor();
    await page.keyboard.press('Escape');
    await page.getByTestId('runtime-canvas-shell').waitFor({ state: 'visible' });
    await page.locator('[data-draft="true"]').first().waitFor({ state: 'visible' });
    expect(await page.getByTestId('isolation-latch').count()).toBe(0);
    expect(await page.locator('[data-edge-kind="wait_blocks"]').count()).toBe(1);
    await page.getByTestId('canvas-draft-bar').waitFor({ state: 'visible' });
    expect(await page.getByTestId('confirm-all-drafts-btn').isVisible()).toBe(true);

    // [WEB-N07] Open the current attempt directly from the workbench.
    const gatePlan = asPlanId('home-approval');
    expect(
      (
        await client.dispatch({
          type: 'plan.create',
          planId: gatePlan,
          scope: { kind: 'global' },
          title: '规划内审批',
          goal: '定位门禁',
        })
      ).ok,
    ).toBe(true);
    expect(
      (
        await client.dispatch({
          type: 'plan.branch_add',
          planId: gatePlan,
          kind: 'work',
          draft: false,
          title: '二次核对',
          goal: '入口复核',
          includeGate: true,
        })
      ).ok,
    ).toBe(true);
    await page.getByTestId('brand-home-btn').click();
    const row = page.locator('.desk-row').filter({ hasText: '二次核对' });
    await row.click();
    await page.getByTestId('node-conv-gate-approve-btn').waitFor({ timeout: 10000 });
    const inbox = await client.getInbox();
    if (!inbox.ok) throw new Error(inbox.error.message);
    const gate = inbox.value.find((i) => i.kind === 'gate' && i.workTitle === '二次核对');
    if (gate?.kind !== 'gate') throw new Error('缺少首次审批');
    expect(
      (
        await client.dispatch({
          type: 'node.reject',
          workId: gate.workId,
          nodeId: gate.nodeId,
          attempt: gate.attempt,
          reason: '请补充验证',
        })
      ).ok,
    ).toBe(true);
    await page.getByTestId('brand-home-btn').click();
    await expect
      .poll(async () => {
        const curr = await client.getInbox();
        return (
          curr.ok &&
          curr.value.some(
            (i) =>
              i.kind === 'gate' &&
              i.workId === gate.workId &&
              i.nodeId === gate.nodeId &&
              i.attempt === gate.attempt + 1,
          )
        );
      })
      .toBe(true);
    await row.click();
    await page.getByTestId('node-conv-gate-approve-btn').waitFor({ timeout: 10000 });
    await page
      .getByTestId('gate-review-view')
      .getByText(/第\s*2\s*轮/)
      .first()
      .waitFor();
    // Navigate to work shell (newest waiting task active + self-host-boot in sidebar)
    const autoCtx = await b.newContext();
    const autoPage = await autoCtx.newPage();
    await autoPage.goto(await mintRedeemUrl(info), { waitUntil: 'networkidle' });
    await autoPage.getByTestId('sidebar-task-plan-self-host-boot').waitFor({ state: 'visible' });
    await autoPage.getByTestId('sidebar-task-plan-self-host-boot').locator('.ns-task-hitarea').click();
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

  it('supports default plan creation via LaunchTaskModal, live settings & prompt trace inspection, and assistant planning drawer', async () => {
    const sb = createTestSandbox({ channel: 'dev', fakeEngines: true });
    sandboxes.push(sb);

    const repoDir = await sb.createGitRepo('wt-canvas-repo', {
      initialFiles: { 'README.md': '# WorkType Canvas\n' },
    });
    const srv = sb.spawnServer();
    const info = await waitForServer(sb.home, { pid: srv.pid });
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
    const ctx = await b.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await ctx.newPage();

    await page.goto(await mintRedeemUrl(info), { waitUntil: 'networkidle' });
    await page.getByTestId('studio-app').waitFor({ state: 'visible' });

    // Open LaunchTaskModal -> 规划图 -> use defaults -> create plan
    await page.getByTestId('sidebar-new-plan-btn').click();
    await page.getByTestId('launch-task-modal').waitFor({ state: 'visible' });
    await page.getByTestId('launch-title-input').fill('修复构建竞态');
    await page.getByTestId('launch-submit-btn').click();
    await page.getByTestId('launch-task-modal').waitFor({ state: 'hidden' });
    await page.getByTestId('runtime-canvas-shell').waitFor({ state: 'visible' });

    // Active Plan reflects the default work type (assistant drawer opens only via planner node)
    const header = page.getByTestId('plan-header');
    // [PLAN-P01] [PLAN-B08] [PLAN-B30] Information opens over the graph.
    await header.waitFor();
    const stage = page.getByTestId('canvas-stage');
    const initialBox = await stage.boundingBox();
    for (const id of ['plan-menu-btn', 'stage-plan-usage', 'viewport-menu-btn']) {
      await page.getByTestId(id).click();
      await page.locator('.hud-sheet').waitFor();
      expect(await stage.boundingBox()).toEqual(initialBox);
      await page.keyboard.press('Escape');
    }
    expect(
      await page
        .locator('.hud-identity,.hud-team,.hud-view,.bb-dock')
        .evaluateAll((islands) => islands.map((el) => el.clientHeight)),
    ).toEqual([40, 40, 40, 40]);
    expect(await header.getByTestId('plan-settings-btn').getAttribute('title')).toContain('功能研发');
    expect(await page.locator('.canvas-toolbar').count()).toBe(0);
    expect(await page.getByTestId('runtime-canvas-shell').getByTestId('branch-status-bar').count()).toBe(0);
    expect(await header.evaluate((el) => getComputedStyle(el).flexWrap)).toBe('nowrap');
    const initialViewport = page.viewportSize();
    if (initialViewport) {
      await page.setViewportSize({ width: 640, height: initialViewport.height });
      const centers = await header.evaluate((el) =>
        Array.from(el.children, (child) => {
          const box = child.getBoundingClientRect();
          return box.top + box.height / 2;
        }),
      );
      expect(centers[0]).toBeCloseTo(centers[1]!, 0);
      await page.setViewportSize(initialViewport);
    }
    expect(await page.getByTestId('drawer-assistant-panel').count()).toBe(0);

    // Open Settings & Prompt Trace modal via Plan badge -> verify default facets & trace hit, add extraFacet & save
    await header.getByTestId('plan-settings-btn').click();
    await page.getByTestId('plan-settings-modal').waitFor({ state: 'visible' });
    await page.getByTestId('drawer-settings-panel').waitFor({ state: 'visible' });
    await page.getByTestId('prompt-trace-list').waitFor({ state: 'visible' });
    expect(await page.getByTestId('prompt-trace-item-plan.root-protocol').getAttribute('data-status')).toBe(
      'hit',
    );
    expect(
      await page.getByTestId('prompt-trace-item-worktype.worktype-code-feature').getAttribute('data-status'),
    ).toBe('hit');

    // GIT-M08: Plan settings modal no longer exposes an isolation selector; it delegates to workspace settings.
    expect(await page.getByTestId('settings-isolation-select').count()).toBe(0);
    await page.getByTestId('settings-extra-facet-key').fill('envTier');
    await page.getByTestId('settings-extra-facet-val').fill('staging');
    await page.getByTestId('settings-extra-facet-add-btn').click();
    await page.getByTestId('settings-save-btn').click();

    await page.waitForFunction(
      () =>
        document
          .querySelector('[data-testid="prompt-facet-snapshot"]')
          ?.textContent?.includes('envTier=staging'),
      undefined,
      { timeout: 10_000 },
    );
    expect(await page.getByTestId('prompt-facet-snapshot').textContent()).toContain('envTier=staging');

    // Close Settings modal, then create an independent planner node and open its anchored Assistant drawer
    await page.getByTestId('plan-modal-close-btn').click();
    await page.getByTestId('plan-settings-modal').waitFor({ state: 'hidden' });
    await page.getByTestId('canvas-empty-guide').getByText('新建节点').click();
    await page.getByTestId('canvas-quick-create-popover').waitFor({ state: 'visible' });
    await page.getByTestId('qc-item-assistant').click();
    await page.getByTestId('qc-prompt-input').fill('请帮我拆解排查与验证分支');
    await page.getByTestId('qc-prompt-submit-btn').click();
    const bugfixPlanner = page.locator('[data-kind="planner"]').first();
    await bugfixPlanner.waitFor({ state: 'visible' });
    // The card can grow as details arrive. Select it first, then double-click its stable title.
    const plannerTitle = bugfixPlanner.locator('.plan-rf-node-title');
    await plannerTitle.click();
    await expect.poll(() => bugfixPlanner.evaluate((el) => el.classList.contains('selected'))).toBe(true);
    await plannerTitle.dblclick();
    expect(await page.getByTestId('planner-details').count()).toBe(0);
    await page.getByTestId('planner-node-drawer').waitFor({ state: 'visible' });
    await page.getByTestId('drawer-assistant-panel').waitFor({ state: 'visible' });
    await page.waitForTimeout(300);

    // The sidebar defaults to cancel. Explicitly confirm removal of the active plan.
    const bugfixCid = (await client.listPlans()).ok
      ? ((await client.listPlans()) as { ok: true; value: readonly { id: string }[] }).value.at(0)?.id
      : undefined;
    expect(bugfixCid).toBeTruthy();
    await page
      .getByTestId(`sidebar-task-plan-${bugfixCid}`)
      .click({ button: 'right', position: { x: 24, y: 14 } });
    await page.getByTestId('studio-context-menu').waitFor({ state: 'visible' });
    await page.getByTestId('cm-item-sidebar-task-delete').click();
    await page.getByTestId('sidebar-delete-confirm-modal').waitFor({ state: 'visible' });
    await page.getByTestId('sidebar-delete-confirm-btn').click();
    await page.getByTestId('sidebar-delete-confirm-modal').waitFor({ state: 'hidden' });
    const plansAfterDelete = await client.listPlans();
    expect(plansAfterDelete.ok).toBe(true);
    if (plansAfterDelete.ok && bugfixCid) {
      expect(plansAfterDelete.value.some((c) => c.id === bugfixCid)).toBe(false);
    }

    await ctx.close();
    client.dispose();
    await srv.kill();
  });
});

// [PLAN-B11] Screen deltas should follow the pointer at any canvas zoom.
function cardPorts(card: ReturnType<Page['locator']>) {
  return card.evaluate((el) =>
    Array.from(el.querySelectorAll<HTMLElement>('.react-flow__handle'), (h) => [
      h.offsetLeft,
      h.classList.contains('react-flow__handle-bottom') ? el.clientHeight - h.offsetTop : h.offsetTop,
    ]),
  );
}

async function resizeCard(page: Page, card: ReturnType<Page['locator']>, dx: number, dy: number) {
  const grip = card.getByRole('button', { name: '调整节点大小' });
  const before = (await card.boundingBox())!;
  const handle = (await grip.boundingBox())!;
  const x = handle.x + handle.width / 2,
    y = handle.y + handle.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx, y + dy, { steps: 5 });
  await page.mouse.up();
  await expect
    .poll(async () => {
      const box = (await card.boundingBox())!;
      return Math.max(
        Math.abs(box.x - before.x),
        Math.abs(box.y - before.y),
        Math.abs(box.width - before.width - dx),
        Math.abs(box.height - before.height - dy),
      );
    })
    .toBeLessThan(2);
}
it.each(['text', 'turn'] as const)('[PLAN-B03] isolates expanded %s preview scrolling', async (kind) => {
  const sb = createTestSandbox({ channel: 'test', fakeEngines: true });
  sandboxes.push(sb);
  sb.spawnServer();
  const info = await waitForServer(sb.home);
  const client = new RemoteStudioClient({ baseUrl: `http://${info.host}:${info.port}`, token: info.token });
  const page = await (await getBrowser()).newPage({ viewport: { width: 1440, height: 900 } });
  try {
    const planId = asPlanId('material-preview');
    expect(
      (
        await client.dispatch({
          type: 'plan.create',
          planId,
          title: '素材维护回归',
          goal: '验证人工维护素材',
          scope: { kind: 'global' },
        })
      ).ok,
    ).toBe(true);
    const svg = await client.uploadBlob(
      new TextEncoder().encode(
        '<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg" width="120" height="80"><rect width="120" height="80" fill="teal"/></svg>',
      ),
      'application/octet-stream',
    );
    if (!svg.ok) throw Error(svg.error.message);
    const text = '## 正文\n\n'.concat('检查预览内容。\n\n'.repeat(60), '全文末尾');
    const snapshotHash = 'a'.repeat(64);
    const content =
      kind === 'text'
        ? { source: { kind, snapshotHash }, snapshot: { kind, text } }
        : {
            source: {
              kind,
              runId: asRunId('fixture-run'),
              turnId: asTurnId('fixture-turn'),
              turnIndex: 0,
              snapshotHash,
            },
            snapshot: {
              kind,
              assistantText: text,
              userPrompt: '整理验收结果',
              partCount: 1,
              truncated: false,
            },
          };
    const saved = await client.savePlanCanvasSidecarSnapshot(
      planId,
      {
        schemaVersion: 1,
        materials: [
          {
            id: 'preview',
            title: '验收记录',
            x: 310,
            y: 10,
            width: kind === 'text' ? 560 : 298,
            height: 150,
            createdAtMs: 1,
            ...content,
          },
          {
            id: 'svg-file',
            title: 'art/01.svg',
            x: 310,
            y: 480,
            width: 300,
            height: 180,
            createdAtMs: 2,
            source: {
              kind: 'files',
              snapshotHash: 'b'.repeat(64),
              sourceRefs: { nodeIds: [], materialIds: ['preview'] },
            },
            snapshot: { kind: 'files', items: [{ name: 'art/01.svg', blob: svg.value }] },
          },
        ],
        annotations: [],
        strokes: [],
        workOverrides: {},
      },
      { expectedRevision: 0 },
    );
    expect(saved.ok).toBe(true);
    await page.goto(await mintRedeemUrl(info));
    await page.getByRole('button', { name: '打开任务 素材维护回归' }).click();
    const thumb = page.getByTestId('canvas-material-svg-file').locator('img');
    await expect.poll(() => thumb.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBe(120);
    const card = page.getByTestId('canvas-material-preview');
    const body = page.getByTestId('material-body-preview');
    const toggle = page.getByTestId('material-expand-preview');
    await toggle.waitFor();
    // Let the initial automatic canvas fit finish before measuring screen coordinates.
    await page.waitForTimeout(500);
    await page.getByTestId('viewport-menu-btn').click();
    await page.getByRole('button', { name: '显示全部引用' }).click();
    const origins = page.locator('g[data-edge-kind="origin"]');
    await expect.poll(() => origins.count()).toBe(1);
    await thumb.dblclick();
    const single = page.getByRole('dialog', { name: '文件' });
    await single.getByRole('link', { name: '下载原件' }).waitFor();
    expect(await single.locator('nav, select, input[type=range]').count()).toBe(0);
    const image = single.locator('article img');
    await expect.poll(() => image.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBe(120);
    expect(
      await image.evaluate((el) => {
        const preview = el.closest('.material-preview')!;
        return (
          getComputedStyle(el).objectFit === 'contain' &&
          el.clientWidth === preview.clientWidth &&
          el.clientHeight === preview.clientHeight
        );
      }),
    ).toBe(true);
    if (process.env['SINGLE_PREVIEW_SHOT'])
      await single.screenshot({ path: process.env['SINGLE_PREVIEW_SHOT'] });
    await single.getByRole('button', { name: '关闭' }).click();
    // Loading the full material must not duplicate the reference already in the summary.
    expect(await origins.count()).toBe(1);
    const geometry = () =>
      card.evaluate((el) => {
        const { x, y, width } = el.getBoundingClientRect();
        return { x, y, width };
      });
    const initial = await geometry();
    const initialPorts = await cardPorts(card);
    expect(initialPorts.length).toBe(2);
    await resizeCard(page, card, 36, 28);
    const resizedPorts = await cardPorts(card);
    await card.getByRole('button', { name: '收起素材' }).click();
    await card.getByRole('button', { name: '展开素材' }).waitFor();
    await expect.poll(() => cardPorts(card)).toEqual(resizedPorts);
    await card.getByRole('button', { name: '展开素材' }).click();
    await card.getByRole('button', { name: '收起素材' }).waitFor();
    await expect.poll(() => cardPorts(card)).toEqual(resizedPorts);
    await card.getByLabel('调整节点大小').dblclick();
    await expect.poll(geometry).toEqual(initial);
    // [PLAN-B11] The material type stays beside the arrow even on wide cards.
    const arrow = card.locator('.canvas-body-toggle');
    const position = () =>
      arrow.evaluate((el) => {
        const { x, y } = el.getBoundingClientRect();
        return { x, y };
      });
    const openPosition = await position();
    expect(
      await card.evaluate((el) => {
        const badge = el.querySelector('.bb-material-kind-badge')!.getBoundingClientRect();
        const button = el.querySelector('.canvas-body-toggle')!.getBoundingClientRect();
        return (badge.left - button.right) / button.width;
      }),
    ).toBeLessThan(1);
    await arrow.click();
    await expect.poll(() => arrow.getAttribute('aria-expanded')).toBe('false');
    expect(await position()).toEqual(openPosition);
    await arrow.click();
    await toggle.waitFor();
    const summaryHeight = await body.evaluate((el) => el.clientHeight);
    await toggle.click();
    await expect.poll(() => body.evaluate((el) => el.clientHeight)).toBe(400);
    expect(await body.textContent()).toContain('全文末尾');
    await body.hover();
    const top = () => body.evaluate((el) => el.scrollTop);
    await page.mouse.wheel(0, -500);
    await page.mouse.wheel(0, 10000);
    await expect.poll(top).toBe(await body.evaluate((el) => el.scrollHeight - el.clientHeight));
    await page.mouse.wheel(0, 500);
    await page.mouse.wheel(80, 20);
    const rect = await body.evaluate((el) => {
      const { right, top } = el.getBoundingClientRect();
      return { right, top };
    });
    await page.mouse.move(rect.right - 5, rect.top + 8);
    await page.mouse.down();
    await page.mouse.move(rect.right - 5, rect.top + 120, { steps: 8 });
    await page.mouse.up();
    expect(await geometry()).toEqual(initial);
    await toggle.click();
    await expect.poll(() => body.evaluate((el) => el.clientHeight)).toBe(summaryHeight);
    expect(await top()).toBe(0);
    await toggle.click();
    expect(await top()).toBe(0);
    expect(await geometry()).toEqual(initial);
    await card.locator('.bb-material-title-btn').hover();
    await page.mouse.wheel(0, -100);
    await expect.poll(async () => (await geometry()).width).not.toBe(initial.width);
    await page.reload();
    if (!(await card.isVisible())) await page.getByRole('button', { name: '打开任务 素材维护回归' }).click();
    await thumb.waitFor();
    const showAll = page.getByRole('button', { name: '显示全部引用' });
    await page.getByTestId('viewport-menu-btn').click();
    await showAll.hover();
    await expect.poll(() => origins.count()).toBe(0);
    await showAll.click();
    await expect.poll(() => origins.count()).toBe(1);
  } finally {
    await page.close();
    client.dispose();
  }
});

it('[PLAN-B19] [PLAN-B20] saves checklist changes and restores the immutable turn body from the canvas', async () => {
  const sb = createTestSandbox({ channel: 'test', fakeEngines: true });
  sandboxes.push(sb);
  sb.spawnServer();
  const info = await waitForServer(sb.home);
  const client = new RemoteStudioClient({ baseUrl: `http://${info.host}:${info.port}`, token: info.token });
  const page = await (await getBrowser()).newPage({ viewport: { width: 1440, height: 900 } });
  try {
    const planId = asPlanId('material-checklist');
    expect(
      (
        await client.dispatch({
          type: 'plan.create',
          planId,
          title: '素材维护回归',
          goal: '验证人工维护素材',
          scope: { kind: 'global' },
        })
      ).ok,
    ).toBe(true);
    const original = '- [ ] 核对正文\n* [x] 核对清单\n\n```md\n- [ ] 示例\n```\n\n'.concat(
      '补充说明。'.repeat(90),
    );
    expect(
      (
        await client.savePlanCanvasSidecarSnapshot(
          planId,
          {
            schemaVersion: 1,
            materials: [
              {
                id: 'turn-material',
                title: '轮次验收记录',
                x: 310,
                y: 10,
                width: 298,
                height: 150,
                createdAtMs: 1,
                source: {
                  kind: 'turn',
                  runId: asRunId('fixture-run'),
                  turnId: asTurnId('fixture-turn'),
                  turnIndex: 0,
                  snapshotHash: 'a'.repeat(64),
                },
                snapshot: {
                  kind: 'turn',
                  assistantText: original,
                  userPrompt: '整理验收结果',
                  partCount: 1,
                  truncated: false,
                },
              },
            ],
            annotations: [],
            strokes: [],
            workOverrides: {},
          },
          { expectedRevision: 0 },
        )
      ).ok,
    ).toBe(true);

    const card = page.getByTestId('canvas-material-turn-material');
    const progress = card.locator('.material-progress');
    const dialog = page.getByRole('dialog', { name: '轮次结论' });
    const openPlan = async () => {
      await page.getByRole('button', { name: '打开任务 素材维护回归' }).click();
      await card.waitFor();
    };
    const openMaterial = () => card.getByText('轮次结论', { exact: true }).dblclick();
    const button = (name: string) => dialog.getByRole('button', { name, exact: true });

    await page.goto(await mintRedeemUrl(info));
    await openPlan();
    await card.getByRole('button', { name: '展开预览' }).waitFor();
    expect(await progress.textContent()).toBe('1/2');
    expect(await card.getByRole('checkbox').count()).toBe(2);
    await card.getByRole('checkbox', { name: '核对正文' }).click();
    await expect.poll(() => progress.textContent()).toBe('✓ 2/2');
    expect(await dialog.isVisible()).toBe(false);
    await expect
      .poll(async () => {
        const result = await client.getPlanCanvasSidecarSnapshot(planId);
        const snapshot = result.ok ? result.value.state.materials[0]?.snapshot : undefined;
        return snapshot?.kind === 'turn' ? snapshot.editedBody : undefined;
      })
      .toEqual({ kind: 'inline', text: original.replace('- [ ] 核对正文', '- [x] 核对正文') });

    await page.reload();
    if (!(await card.isVisible())) await openPlan();
    await expect.poll(() => progress.textContent()).toBe('✓ 2/2');
    await card.locator('.material-edited').waitFor();
    expect(await card.evaluate((el) => getComputedStyle(el.closest('.plan-rf-stage')!).visibility)).toBe(
      'visible',
    );
    await openMaterial();
    await button('原始版本').click();
    const originalCheckbox = dialog.getByRole('checkbox', { name: '核对正文' });
    expect(await originalCheckbox.isDisabled()).toBe(true);
    expect(await originalCheckbox.isChecked()).toBe(false);
    await button('当前版本').click();
    await button('编辑正文').click();
    await dialog.getByRole('textbox', { name: '素材正文' }).fill('   ');
    await button('保存').click();
    await dialog.getByText('请输入正文').waitFor();
    await button('关闭').click();

    await openMaterial();
    await button('恢复原始版本').click();
    await button('保存').click();
    await dialog.waitFor({ state: 'hidden' });
    await expect.poll(() => progress.textContent()).toBe('1/2');
    expect(await card.getByText('已编辑').count()).toBe(0);
  } finally {
    await page.close();
    client.dispose();
  }
});

it('[PLAN-B19] retries full-body loading and derives from the latest server revision', async () => {
  const sb = createTestSandbox({ channel: 'test', fakeEngines: true });
  sandboxes.push(sb);
  sb.spawnServer();
  const info = await waitForServer(sb.home);
  const baseUrl = `http://${info.host}:${info.port}`;
  const remote = new RemoteStudioClient({ baseUrl, token: info.token });
  const page = await (await getBrowser()).newPage({ viewport: { width: 1440, height: 900 } });
  try {
    const planId = asPlanId('material-latest');
    expect(
      (
        await remote.dispatch({
          type: 'plan.create',
          planId,
          title: '素材引用回归',
          goal: '验证跨客户端素材引用',
          scope: { kind: 'global' },
        })
      ).ok,
    ).toBe(true);
    const original = `- [ ] 完整正文\n\n${'轮次详情。'.repeat(3000)}`;
    const uploaded = await remote.uploadBlob(new TextEncoder().encode(original), 'text/plain');
    if (!uploaded.ok) throw Error(uploaded.error.message);
    const originalRef = uploaded.value;
    expect(
      (
        await remote.savePlanCanvasSidecarSnapshot(
          planId,
          {
            schemaVersion: 1,
            annotations: [],
            strokes: [],
            workOverrides: {},
            materials: [
              {
                id: 'turn-latest',
                title: '超长结论',
                x: 310,
                y: 10,
                width: 298,
                height: 150,
                createdAtMs: 1,
                source: {
                  kind: 'turn',
                  runId: asRunId('fixture-run'),
                  turnId: asTurnId('fixture-turn'),
                  turnIndex: 0,
                  snapshotHash: 'b'.repeat(64),
                },
                snapshot: {
                  kind: 'turn',
                  assistantText: '截断预览',
                  userPrompt: '整理轮次',
                  fullContent: originalRef,
                  partCount: 1,
                  truncated: true,
                },
              },
            ],
          },
          { expectedRevision: 0 },
        )
      ).ok,
    ).toBe(true);

    const blobUrl = remote.getBlobUrl(originalRef.sha256);
    let failRead: (() => void) | undefined;
    await page.route(
      blobUrl,
      async (route) => {
        await new Promise<void>((resolve) => {
          failRead = resolve;
        });
        await route.fulfill({ status: 200, body: Buffer.from([0]), contentType: 'application/octet-stream' });
      },
      { times: 1 },
    );
    // Persist a draft planner via the real endpoint, without starting model execution.
    await page.route(`${baseUrl}/api/commands`, async (route) => {
      const body = route.request().postDataJSON() as { command: { type: string } };
      expect(body.command.type).toBe('plan.branch_add');
      await route.continue({ postData: { ...body, command: { ...body.command, draft: true } } });
    });

    const card = page.getByTestId('canvas-material-turn-latest');
    const dialog = page.getByRole('dialog', { name: '轮次结论' });
    const openMaterial = () => card.getByText('轮次结论', { exact: true }).dblclick();
    const button = (name: string) => dialog.getByRole('button', { name, exact: true });
    const derive = async (prompt: string) => {
      await openMaterial();
      await button('基于此素材创建节点').click();
      await page.getByTestId('qc-item-assistant').click();
      await page.getByTestId('qc-prompt-input').fill(prompt);
      await page.getByTestId('qc-prompt-submit-btn').click();
      await page.getByTestId('canvas-quick-create-popover').waitFor({ state: 'hidden' });
    };

    await page.goto(await mintRedeemUrl(info));
    await page.getByRole('button', { name: '打开任务 素材引用回归' }).click();
    await openMaterial();
    await dialog.getByRole('status').filter({ hasText: '正在加载完整内容' }).waitFor();
    expect(await button('编辑正文').isDisabled()).toBe(true);
    expect(await button('保存').isDisabled()).toBe(true);
    await expect.poll(() => typeof failRead).toBe('function');
    failRead?.();
    await dialog.getByRole('alert').filter({ hasText: '完整内容加载失败' }).waitFor();
    expect(await button('编辑正文').isDisabled()).toBe(true);
    expect(await button('保存').isDisabled()).toBe(true);
    await button('重试').click();
    await button('编辑正文').click();
    const editor = dialog.getByRole('textbox', { name: '素材正文' });
    expect(await editor.inputValue()).toBe(original);
    await editor.fill('- [ ] 首次人工正文');
    await button('保存').click();
    await dialog.waitFor({ state: 'hidden' });

    await derive('历史引用 A');
    const saved = await remote.getPlanCanvasSidecarSnapshot(planId);
    if (!saved.ok) throw Error(saved.error.message);
    const material = saved.value.state.materials[0]!;
    const snapshot = material.snapshot;
    if (snapshot.kind !== 'turn') throw Error('轮次素材丢失');
    expect(snapshot.fullContent).toEqual(originalRef);
    expect(snapshot.editedBody).toEqual({ kind: 'inline', text: '- [ ] 首次人工正文' });
    expect(
      (
        await remote.savePlanCanvasSidecarSnapshot(
          planId,
          {
            ...saved.value.state,
            materials: [
              {
                ...material,
                snapshot: { ...snapshot, editedBody: { kind: 'inline', text: '- [x] 另一客户端保存的正文' } },
              },
            ],
          },
          { expectedRevision: saved.value.revision },
        )
      ).ok,
    ).toBe(true);
    expect(await card.textContent()).toContain('首次人工正文');
    await derive('后续引用 B');

    const plan = await remote.getPlan(planId);
    if (!plan.ok) throw Error(plan.error.message);
    const history = plan.value.nodes.find((node) => node.goal?.includes('历史引用 A'));
    const latest = plan.value.nodes.find((node) => node.goal?.includes('后续引用 B'));
    expect(history?.goal).toBe('历史引用 A');
    expect(latest?.goal).toBe('后续引用 B');
    const oldText = await remote.getBlobText(history!.sourceRefs!.pins![0]!.blob.sha256);
    const newText = await remote.getBlobText(latest!.sourceRefs!.pins![0]!.blob.sha256);
    expect(oldText).toMatchObject({ ok: true, value: '- [ ] 首次人工正文' });
    expect(newText).toMatchObject({ ok: true, value: '- [x] 另一客户端保存的正文' });
  } finally {
    await page.close();
    remote.dispose();
  }
});

function codexReplyFixture(sb: TestSandbox, reply: string) {
  const fixture = sb.createPlainDir('planning-reply', {
    'node_modules/stream.mjs': `
      if (process.argv.includes('--version')) {
        console.log('codex-cli 1.2.0');
      } else {
        const emit = event => console.log(JSON.stringify(event));
        emit({ type: 'thread.started', thread_id: 'planning-reply' });
        emit({ type: 'turn.started' });
        emit({ type: 'item.completed', item: {id:'answer', type:'agent_message', text:${JSON.stringify(reply)} } });
        emit({ type: 'turn.completed', usage: { input_tokens: 10, output_tokens: 80 } });
      }
    `,
    'codex.cmd': '@echo off\r\nnode "%~dp0node_modules/stream.mjs" %*\n',
    codex: '#!/bin/sh\nexec node "$(dirname "$0")/node_modules/stream.mjs" "$@"\n',
  });
  const engineBin = join(fixture, process.platform === 'win32' ? 'codex.cmd' : 'codex');
  if (process.platform !== 'win32') chmodSync(engineBin, 0o755);
  return engineBin;
}

it('[PLAN-C11] 单聊三个下游入口只带顺序，选择引用后执行时读取最近完整回复', async () => {
  const sb = createTestSandbox({ channel: 'test', fakeEngines: true });
  sandboxes.push(sb);
  const longReply = `${'方案讨论。'.repeat(460)}最后的验收条件`;
  const engineBin = codexReplyFixture(sb, longReply);
  const srv = sb.spawnServer({ env: { NAN_CODEX_BIN: engineBin } });
  const info = await waitForServer(sb.home);
  const client = new RemoteStudioClient({ baseUrl: `http://${info.host}:${info.port}`, token: info.token });
  const page = await (await getBrowser()).newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(6000);
  const el = (id: string) => page.getByTestId(id);
  const register = async (id: string) => {
    const rootPath = await sb.createGitRepo(id, { initialFiles: { 'README.md': id } });
    const reg = await client.registerWorkspace({
      id,
      title: id,
      rootPath,
      configMode: 'repo',
      setCurrent: true,
    });
    if (!reg.ok) throw new Error(reg.error.message);
    const put = await client.putConfig(
      'agents',
      `${id}-worker`,
      `---\nschemaVersion: 1\nname: ${id} worker\nengine: agy\n---\n${id} agent\n`,
      '*',
      'workspace',
    );
    if (!put.ok) throw new Error(put.error.message);
  };
  try {
    const rejectNextCreation = () =>
      page.route(
        '**/api/commands',
        (route) =>
          route.fulfill({
            status: 409,
            json: { code: 'INVALID_STATE_TRANSITION', message: '请重新确认引用' },
          }),
        { times: 1 },
      );
    const unbound = asPlanId('reply-reference');
    const created = await client.dispatch({
      type: 'plan.create',
      planId: unbound,
      scope: { kind: 'global' },
      title: '空画布对话',
      goal: '验证普通对话',
    });
    if (!created.ok) throw Error(created.error.message);
    await page.goto(await mintRedeemUrl(info), { waitUntil: 'networkidle' });
    await el(`sidebar-task-plan-${unbound}`).locator('.ns-task-hitarea').click();
    await el('canvas-empty-guide').getByText('新建节点').click();
    await el('qc-item-agent-studio-guide').click();
    await el('qc-prompt-input').fill('先记录设计问题');
    await el('qc-prompt-submit-btn').click();
    await page.locator('[data-kind="run"][data-status="draft"]').waitFor();
    const unboundPlan = await client.getPlan(unbound);
    if (!unboundPlan.ok) throw Error(unboundPlan.error.message);
    expect(unboundPlan.value.nodes).toMatchObject([{ kind: 'run', draft: true, agentId: 'studio-guide' }]);
    expect(unboundPlan.value.edges).toEqual([]);
    const draft = page.locator('[data-kind="run"][data-status="draft"]');
    const submit = el('qc-prompt-submit-btn');
    const input = el('qc-prompt-input');
    await draft.click({ button: 'right' });
    await page.getByRole('menuitem', { name: /添加下游节点/ }).click();
    await el('qc-item-assistant').click();
    expect(await submit.isDisabled()).toBe(true);
    await input.fill('   ');
    await input.press('Control+Enter');
    expect(await submit.isDisabled()).toBe(true);
    await input.fill('补充步骤');
    expect(await submit.isEnabled()).toBe(true);
    await input.fill('');
    await page.locator('[data-testid="canvas-quick-create-popover"] input[type=file]').setInputFiles({
      name: '草图.png',
      mimeType: 'image/png',
      buffer: Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
        'base64',
      ),
    });
    await page.waitForFunction(
      () =>
        document.querySelector<HTMLButtonElement>('[data-testid="qc-prompt-submit-btn"]')?.disabled === false,
    );
    await rejectNextCreation();
    const imageRequest = page.waitForRequest('**/api/commands');
    await submit.click();
    expect((await imageRequest).postDataJSON()).toMatchObject({
      command: { parentNodeId: unboundPlan.value.nodes[0]!.id, images: [expect.anything()] },
    });
    await page.waitForFunction(
      () =>
        document.querySelector<HTMLButtonElement>('[data-testid="qc-prompt-submit-btn"]')?.disabled === false,
    );
    await input.fill('整理步骤');
    expect(await submit.isEnabled()).toBe(true);
    await page.locator('.qc-close-btn').click();
    await register('nan');
    const confirm = await client.dispatch({ type: 'plan.branch_confirm', planId: unbound });
    if (!confirm.ok) throw Error(confirm.error.message);
    await page.locator('[data-kind="run"][data-status="completed"]').waitFor({ timeout: 10000 });
    const completed = page.locator('[data-kind="run"][data-status="completed"]');
    await completed.dblclick();
    await el('node-conv-tab-next-btn').click();
    await el('qc-item-assistant').click();
    const refs = page.locator('.qc-references');
    expect(await refs.textContent()).toContain('暂无引用');
    // Input that was never sent is still there after closing, for this source node.
    const popover = el('canvas-quick-create-popover');
    expect(await submit.isEnabled()).toBe(true);
    expect(await popover.locator('.ns-composer-thumb-remove').count()).toBe(1);
    await input.fill('');
    await popover.locator('.ns-composer-thumb-remove').click();
    expect(await submit.isDisabled()).toBe(true);
    for (const size of [
      { width: 1080, height: 1080 },
      { width: 390, height: 844 },
    ]) {
      await page.setViewportSize(size);
      await page.waitForFunction(() => {
        const box = document
          .querySelector('[data-testid="canvas-quick-create-popover"]')
          ?.getBoundingClientRect();
        return box && box.left >= 0 && box.right <= innerWidth && box.bottom <= innerHeight;
      });
    }
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.locator('.qc-close-btn').click();
    await completed.click();
    await page.keyboard.press('Tab');
    await el('qc-item-assistant').click();
    await submit.waitFor();
    expect(await submit.isDisabled()).toBe(true);
    const pick = async () => {
      await refs.getByRole('button', { name: /添加引用/ }).click();
      await refs.getByRole('button', { name: '＋ 引用' }).click();
    };
    await pick();
    await refs.getByRole('button', { name: /移除/ }).click();
    expect(await refs.textContent()).toContain('暂无引用');
    await input.fill('保留这段要求');
    await rejectNextCreation();
    const retry = page.waitForRequest('**/api/commands');
    await submit.click();
    const wire = (await retry).postDataJSON().command;
    expect(wire).toMatchObject({
      parentNodeId: unboundPlan.value.nodes[0]!.id,
      goal: '保留这段要求',
      sourceRefs: { nodeIds: [], materialIds: [] },
    });
    expect(JSON.stringify(wire)).not.toContain('方案讨论');
    expect(await input.inputValue()).toBe('保留这段要求');
    await pick();
    await input.press('Control+Enter');
    await page.locator('[data-kind="planner"]').waitFor();
    await expect
      .poll(async () => {
        const saved = await client.getPlan(unbound);
        if (!saved.ok) throw Error(saved.error.message);
        const planner = saved.value.nodes.find((n) => n.kind === 'planner');
        return { goal: planner?.goal, reply: planner?.inputReceipt?.turns?.[0]?.reply };
      })
      .toEqual({ goal: '保留这段要求', reply: longReply });
  } finally {
    await page.close();
    client.dispose();
    await srv.kill();
  }
}, 30000);

it('[PLAN-C01] keeps the plan agent menu and execution scoped when another workspace becomes active', async () => {
  const sb = createTestSandbox({ channel: 'test', fakeEngines: true });
  sandboxes.push(sb);
  const srv = sb.spawnServer();
  const info = await waitForServer(sb.home, { pid: srv.pid });
  const client = new RemoteStudioClient({ baseUrl: `http://${info.host}:${info.port}`, token: info.token });
  const page = await (await getBrowser()).newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(6000);
  const el = (id: string) => page.getByTestId(id);
  const register = async (id: string) => {
    const rootPath = sb.createPlainDir(id, { 'README.md': id });
    const reg = await client.registerWorkspace({
      id,
      title: id,
      rootPath,
      configMode: 'repo',
      setCurrent: true,
    });
    if (!reg.ok) throw new Error(reg.error.message);
    const put = await client.putConfig(
      'agents',
      `${id}-worker`,
      `---\nschemaVersion: 1\nname: ${id} worker\nengine: agy\n---\n${id} agent\n`,
      '*',
      'workspace',
    );
    if (!put.ok) throw new Error(put.error.message);
  };
  try {
    // [PLAN-B28][PLAN-C01] A global plan does not require a worker catalog for ordinary conversations.
    const unbound = asPlanId('global-conversation');
    const created = await client.dispatch({
      type: 'plan.create',
      planId: unbound,
      scope: { kind: 'global' },
      title: '空画布对话',
      goal: '验证普通对话',
    });
    if (!created.ok) throw Error(created.error.message);
    await page.goto(await mintRedeemUrl(info), { waitUntil: 'networkidle' });
    await el(`sidebar-task-plan-${unbound}`).locator('.ns-task-hitarea').click();
    await el('canvas-empty-guide').getByText('新建节点').click();
    await el('qc-item-agent-studio-guide').click();
    await el('qc-prompt-input').fill('先记录设计问题');
    await el('qc-prompt-submit-btn').click();
    await page.locator('[data-kind="run"][data-status="draft"]').waitFor();
    const unboundPlan = await client.getPlan(unbound);
    if (!unboundPlan.ok) throw Error(unboundPlan.error.message);
    expect(unboundPlan.value.nodes).toMatchObject([{ kind: 'run', draft: true, agentId: 'studio-guide' }]);
    expect(unboundPlan.value.edges).toEqual([]);
    await register('nan');
    // [PLAN-C01] Confirm the saved conversation after a default execution directory becomes available.
    const confirm = await client.dispatch({ type: 'plan.branch_confirm', planId: unbound });
    if (!confirm.ok) throw Error(confirm.error.message);
    await page.locator('[data-kind="run"][data-status="completed"]').waitFor({ timeout: 10000 });
    await page.goto(await mintRedeemUrl(info), { waitUntil: 'networkidle' });
    await el('sidebar-new-plan-btn').click();
    await el('launch-title-input').fill('NaN');
    await el('launch-submit-btn').click();
    await el('runtime-canvas-shell').waitFor();
    const plans = await client.listPlans();
    if (!plans.ok) throw new Error(plans.error.message);
    const id = plans.value[0]!.id;
    const scoped = page.waitForResponse((r) => r.url().includes('/api/config/snapshot?workspaceId=nan'), {
      timeout: 6000,
    });
    await register('farm');
    expect((await scoped).status()).toBe(200);
    await el('canvas-empty-guide').getByText('新建节点').click();
    await el('qc-item-agent-nan-worker').waitFor();
    expect(await el('qc-item-agent-farm-worker').count()).toBe(0);
    await el('qc-item-agent-nan-worker').click();
    await el('qc-prompt-input').fill('测试');
    await el('qc-prompt-submit-btn').click();
    await page.locator('[data-kind="run"][data-status="completed"]').first().waitFor();
    const plan = await client.getPlan(id);
    if (!plan.ok) throw new Error(plan.error.message);
    const node = plan.value.nodes.find((n) => n.kind === 'run');
    if (!node?.runId) throw new Error('未生成对话');
    const run = await client.getRun(node.runId);
    if (!run.ok) throw new Error(run.error.message);
    expect(run.value.origin).toMatchObject({ agentId: 'nan-worker', workspaceId: 'nan' });
    const current = await client.getConfigSnapshot();
    expect(current.ok && current.value.activeWorkspaceId).toBe('farm');
    expect((await client.getConfigSnapshot(asWorkspaceId('missing'))).ok).toBe(false);
  } finally {
    await page.close();
    client.dispose();
    await srv.kill();
  }
}, 30000);

it('[PLAN-C13] 受限目标禁止吸附和断线，草稿支持单条断开再连接', async () => {
  const sb = createTestSandbox({ channel: 'test', fakeEngines: true });
  sandboxes.push(sb);
  const srv = sb.spawnServer();
  const info = await waitForServer(sb.home, { pid: srv.pid });
  const client = new RemoteStudioClient({ baseUrl: `http://${info.host}:${info.port}`, token: info.token });
  const page = await (await getBrowser()).newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(6500);
  const planId = asPlanId('incoming-edges');
  async function readPlan() {
    const result = await client.getPlan(planId);
    if (!result.ok) throw new Error(result.error.message);
    return result.value;
  }
  try {
    await client.dispatch({
      type: 'plan.create',
      planId,
      scope: { kind: 'global' },
      title: '检查连线',
      goal: '检查连线',
    });
    await client.dispatch({
      type: 'plan.branch_add',
      planId,
      kind: 'work',
      draft: true,
      title: '上游',
      goal: '检查',
    });
    const parentNodeId = (await readPlan()).nodes[0]?.id;
    if (!parentNodeId) throw new Error('缺少上游');
    await client.dispatch({
      type: 'plan.branch_add',
      planId,
      parentNodeId,
      kind: 'wait',
      draft: false,
      title: '等待',
      waitReason: '等待输入',
      blocks: [],
    });
    await client.dispatch({
      type: 'plan.branch_add',
      planId,
      parentNodeId,
      kind: 'work',
      draft: true,
      title: '下游',
      goal: '复核',
    });
    const { edges } = await readPlan();
    const locked = edges.find((edge) => edge.kind === 'wait');
    const editable = edges.find((edge) => edge.kind === 'branch');
    if (!locked || !editable) throw new Error('缺少待测依赖');
    await page.goto(await mintRedeemUrl(info), { waitUntil: 'networkidle' });
    await page.getByTestId(`sidebar-task-plan-${planId}`).locator('.ns-task-hitarea').click();
    const card = (id: string) => page.getByTestId(`plan-node-${id}`);
    const path = (id: string) => page.locator(`[data-cm-id="${id}"] .react-flow__edge-interaction`);
    // A horizontal dependency has a zero-height SVG box but its stroke is clickable.
    const openEdgeMenu = async (id: string) => {
      await expect
        .poll(() =>
          path(id).evaluate((el) => {
            const curve = el as SVGPathElement;
            const point = curve
              .getPointAtLength(curve.getTotalLength() / 2)
              .matrixTransform(curve.getScreenCTM()!);
            return document.elementFromPoint(point.x, point.y) === curve;
          }),
        )
        .toBe(true);
      const point = await path(id).evaluate((el) => {
        const curve = el as SVGPathElement;
        const screen = curve.getScreenCTM();
        if (!screen) throw new Error('连线尚未挂载');
        const { x, y } = curve.getPointAtLength(curve.getTotalLength() / 2).matrixTransform(screen);
        return { x, y };
      });
      await page.mouse.click(point.x, point.y, { button: 'right' });
    };
    const menu = page.getByTestId('cm-item-plan-edge-remove');
    const input = card(locked.to).locator('[data-handleid="in"]');
    await input.waitFor();
    expect(await input.getAttribute('aria-disabled')).toBe('true');
    expect(await input.evaluate((el) => el.classList.contains('connectable'))).toBe(false);
    await openEdgeMenu(locked.id);
    await menu.waitFor();
    expect(await menu.isDisabled()).toBe(true);
    expect(await menu.innerText()).toContain('等待');
    await page.keyboard.press('Escape');
    await openEdgeMenu(editable.id);
    await menu.click();
    await path(editable.id).waitFor({ state: 'detached' });
    expect((await readPlan()).edges.map((edge) => edge.id)).toEqual([locked.id]);
    await card(editable.to).click({ button: 'right' });
    await page.getByRole('menuitem', { name: '编辑草稿' }).click();
    expect(await page.getByTestId('drawer-draft-parent-select').count()).toBe(0);
    expect(await page.getByTestId('node-references').count()).toBe(0);
    const save = page.getByRole('button', { name: '保存草稿', exact: true });
    const draftPanel = page.getByTestId('drawer-draft-panel');
    await draftPanel.locator('input[type=file]').setInputFiles({
      name: 'draft.png',
      mimeType: 'image/png',
      buffer: Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAwUBAScY42YAAAAASUVORK5CYII=',
        'base64',
      ),
    });
    await draftPanel.getByTestId('composer-attachments').waitFor();
    await page.getByTestId('drawer-draft-title-input').fill('更新标题和附图');
    await save.click();
    await expect
      .poll(async () => (await readPlan()).nodes.find((node) => node.id === editable.to)?.title)
      .toBe('更新标题和附图');
    expect((await readPlan()).nodes.find((n) => n.id === editable.to)?.initialImages?.[0]?.name).toBe(
      'draft.png',
    );
    expect((await readPlan()).edges.map((edge) => edge.id)).toEqual([locked.id]);
    await page.keyboard.press('Escape');
    await card(parentNodeId)
      .locator('[data-handleid="out"]')
      .dragTo(card(editable.to).locator('[data-handleid="in"]'), { steps: 18 });
    await expect.poll(async () => (await readPlan()).edges.map((edge) => edge.to)).toContain(editable.to);
    const before = await readPlan();
    const inputs = async () =>
      (await readPlan()).nodes.find((n) => n.id === editable.to)?.sourceRefs?.nodeIds;
    expect(await inputs()).toEqual([]);
    const sourcePin = card(parentNodeId).locator('[data-handleid="ref-out"]');
    const targetPin = card(editable.to).locator('[data-handleid="ref-in"]');
    await sourcePin.dragTo(targetPin, { steps: 20 });
    await expect.poll(inputs).toEqual([parentNodeId]);
    expect((await readPlan()).edges).toEqual(before.edges);
    const reference = page.locator(
      '[data-ref-from="' +
        parentNodeId +
        '"][data-ref-to="' +
        editable.to +
        '"] .react-flow__edge-interaction',
    );
    await card(parentNodeId).locator('.canvas-ref-count').click();
    const refPoint = await reference.evaluate((el) => {
      const path = el as SVGPathElement;
      const p = path.getPointAtLength(path.getTotalLength() / 2).matrixTransform(path.getScreenCTM()!);
      return { x: p.x, y: p.y };
    });
    await page.mouse.click(refPoint.x, refPoint.y, { button: 'right' });
    await page.getByTestId('cm-item-plan-ref-remove').click();
    await expect.poll(inputs).toEqual([]);
    await sourcePin.dragTo(targetPin, { steps: 20 });
    await expect.poll(inputs).toEqual([parentNodeId]);
    await targetPin.click();
    const details = page.getByRole('dialog', { name: '节点引用' });
    await details.getByRole('button', { name: '移除引用' }).click();
    await expect.poll(inputs).toEqual([]);
    await details.getByRole('button', { name: '撤销上次引用修改' }).click();
    await expect.poll(inputs).toEqual([parentNodeId]);
    await details.getByText('关闭 ×').click();
    await sourcePin.focus();
    await page.keyboard.press('Enter');
    await expect.poll(() => details.locator('summary').first().textContent()).toContain('被引用 · 1');
    expect((await readPlan()).edges).toEqual(before.edges);
  } finally {
    await page.close();
    client.dispose();
    await srv.kill();
  }
}, 30000);

it('[PLAN-P11] [PLAN-P12] previews an unstarted join and leaves a failed parent intact on cancel', async () => {
  const sb = createTestSandbox({ channel: 'test', fakeEngines: true });
  sandboxes.push(sb);
  const srv = sb.spawnServer();
  const info = await waitForServer(sb.home, { pid: srv.pid });
  const client = new RemoteStudioClient({ baseUrl: `http://${info.host}:${info.port}`, token: info.token });
  const page = await (await getBrowser()).newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(6500);
  const planId = asPlanId('redraft-join');
  try {
    const created = await client.dispatch({
      type: 'plan.create',
      planId,
      scope: { kind: 'global' },
      title: '交付回归',
      goal: '验证接回范围',
    });
    if (!created.ok) throw Error(created.error.message);
    const plan = await client.getPlan(planId);
    if (!plan.ok) throw Error(plan.error.message);
    const fixture = {
      ...plan.value,
      nodes: [
        {
          kind: 'branch_merge',
          id: 'merge',
          title: '合回主线',
          draft: false,
          status: 'failed',
          mergeErrorMessage: '目标工作区有未提交的修改',
          targetBranch: 'main',
        },
        {
          kind: 'join',
          id: 'join',
          title: '汇合交付',
          draft: false,
          status: 'pending',
          dependsOn: ['merge'],
        },
        { kind: 'run', id: 'verify', title: '下游验收', draft: false, status: 'pending' },
      ],
      edges: [{ id: 'publish', from: 'join', to: 'verify', kind: 'branch', draft: false }],
    };
    await page.route(`**/api/plans/${planId}`, (route) => route.fulfill({ json: { state: fixture } }));
    await page.route(`**/api/plans/${planId}/canvas-summary`, async (route) => {
      const response = await route.fetch();
      const summary = await response.json();
      const entries = fixture.nodes.map((n) => ({ ...n, detailVersion: '-', pendingProposal: false }));
      await route.fulfill({
        json: {
          ...summary,
          nodeIndex: entries,
          cards: entries,
          edges: fixture.edges.map((e) => ({
            from: { kind: 'node', id: e.from },
            to: { kind: 'node', id: e.to },
            family: 'topology',
            count: 1,
            pattern: 'dashed',
            edgeId: e.id,
            edgeKind: e.kind,
          })),
        },
      });
    });
    await page.route(`**/api/plans/${planId}/redraft-preview/join`, (route) =>
      route.fulfill({
        json: {
          planId,
          planNodeId: 'join',
          seenSeq: plan.value.lastSeq,
          nodeIds: ['join', 'verify'],
          edgeIds: ['publish'],
          junctionNodeIds: ['join'],
          requiresConfirmation: true,
        },
      }),
    );
    await page.goto(await mintRedeemUrl(info), { waitUntil: 'networkidle' });
    await page.getByTestId(`sidebar-task-plan-${planId}`).locator('.ns-task-hitarea').click();
    const parent = page.getByTestId('plan-node-merge');
    await parent.getByRole('button', { name: '重试', exact: true }).waitFor();
    await page.getByTestId('plan-fit-view-btn').click();
    await page.getByTestId('plan-node-join').click({ button: 'right' });
    const menu = page.getByTestId('cm-item-plan-node-redraft');
    await menu.hover();
    await page.locator('[data-impact="affected"]').first().waitFor();
    expect(await page.locator('[data-impact="affected"]').count()).toBe(2);
    expect(await parent.getAttribute('data-impact')).toBe('other');
    expect(await page.locator('g[data-affected]').count()).toBe(1);
    await menu.click();
    const dialog = page.getByRole('dialog');
    await dialog.getByText('汇合交付', { exact: true }).waitFor();
    await dialog.getByRole('button', { name: '取消' }).click();
    expect(await page.locator('[data-impact]').count()).toBe(0);
    expect(await parent.getAttribute('data-status')).toBe('failed');
    // [PLAN-B11] [PLAN-B24] Recovery stays inside the card with a single header toggle.
    expect(await parent.locator('.canvas-body-toggle').count()).toBe(1);
    expect(await parent.locator('.canvas-state').isVisible()).toBe(true);
    expect(await parent.evaluate((el) => el.clientHeight >= el.scrollHeight)).toBe(true);
  } finally {
    await page.close();
    client.dispose();
    await srv.kill();
  }
}, 30000);

it('[PLAN-C05] [GIT-M02] [PLAN-B11] [GIT-M03] UX-06 右键拉出分支后卡面与正文保留所选来源', async () => {
  const sb = createTestSandbox({ channel: 'test', fakeEngines: true });
  sandboxes.push(sb);
  const repoDir = await sb.createGitRepo('fork-origin', { initialFiles: { 'README.md': 'test' } });
  const srv = sb.spawnServer();
  const info = await waitForServer(sb.home, { pid: srv.pid });
  const client = new RemoteStudioClient({ baseUrl: `http://${info.host}:${info.port}`, token: info.token });
  const page = await (await getBrowser()).newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(6000);
  try {
    const snap = await client.getConfigSnapshot();
    if (!snap.ok) throw new Error(snap.error.message);
    await client.putConfig(
      'workspaces',
      'workspaces',
      JSON.stringify({
        schemaVersion: 1,
        workspaces: [
          {
            id: 'ws-fork',
            title: 'Fork',
            rootPath: repoDir,
            isolation: 'worktree',
            worktree: { baseDir: sb.worktreesDir, carry: 'move', landingStyle: 'squash' },
          },
        ],
      }),
      snap.value.workspacesEtag,
    );
    await page.goto(await mintRedeemUrl(info), { waitUntil: 'networkidle' });
    const el = (id: string) => page.getByTestId(id);
    await el('sidebar-new-plan-btn').click();
    await el('launch-title-input').fill('画布分支');
    await el('launch-submit-btn').click();
    await el('runtime-canvas-shell').waitFor();
    const plans = await client.listPlans();
    if (!plans.ok) throw new Error(plans.error.message);
    const id = plans.value[0]!.id;
    for (const [index, name] of ['feature/a', 'feature/b'].entries()) {
      await page
        .locator('[data-cm-type="plan-pane"]')
        .click({ button: 'right', position: { x: 70, y: 100 + index * 130 } });
      await page.getByRole('menuitem', { name: '系统指令' }).hover();
      await page.getByRole('menuitem', { name: '拉出分支' }).click();
      const bases = el('qc-fork-base-select');
      await bases.waitFor();
      await expect.poll(() => bases.locator('option').count()).toBe(index + 1);
      if (index) await bases.selectOption({ index: 1 });
      await el('qc-fork-branch-input').fill(name);
      const pending = join(repoDir, 'pending.txt');
      if (!index) writeFileSync(pending, 'keep me');
      await el('qc-fork-submit-btn').click();
      if (!index) {
        const failed = page.locator('[data-kind="branch_fork"][data-status="failed"]');
        // [GIT-L06] The compact card must explain the failure before the drawer loads.
        expect(await failed.locator('.failure-summary').innerText()).toContain('pending.txt');
        // [PLAN-P12] Branch failures retain the original diagnostic and share recovery controls.
        await failed.getByRole('button', { name: '重试', exact: true }).waitFor();
        await failed.click({ button: 'right' });
        await el('cm-item-plan-node-retry').waitFor();
        await el('cm-item-plan-node-repair').click();
        const assistant = el('drawer-assistant-panel');
        await assistant.getByText(/基于失败节点/).waitFor();
        await page.keyboard.press('Escape');
        await assistant.waitFor({ state: 'hidden' });
        await failed.dblclick();
        const panel = el('drawer-branch-fork-panel');
        expect(await panel.getByRole('alert').innerText()).toContain('pending.txt');
        expect(readFileSync(pending, 'utf8')).toBe('keep me');
        expect((await sb.runGit(repoDir, ['branch', '--list', name])).stdout.trim()).toBe('');
        expect((await sb.runGit(repoDir, ['add', 'pending.txt'])).code).toBe(0);
        expect((await sb.runGit(repoDir, ['commit', '-m', 'local only'])).code).toBe(0);
        await panel.getByRole('button', { name: '重新检查并拉出' }).click();
        await page.keyboard.press('Escape');
      }
      await page.locator('[data-kind="branch_fork"][data-status="completed"]').nth(index).waitFor();
    }
    const plan = await client.getPlan(id);
    if (!plan.ok) throw new Error(plan.error.message);
    const [first, second] = plan.value.nodes.filter((n) => n.kind === 'branch_fork');
    await el('plan-menu-btn').click();
    const leaseButton = el('plan-open-leases-btn');
    await expect.poll(() => leaseButton.locator('small').innerText()).toBe('2');
    await leaseButton.click();
    await el('branch-diff-switcher').waitFor();
    for (const branch of ['feature/a', 'feature/b']) {
      const tab = el(`branch-switch-${branch}`);
      await tab.click();
      expect(await tab.getAttribute('class')).toContain('active');
    }
    await el('branch-diff-modal-close-btn').click();
    expect(second?.baseBranch).toBe('feature/a');
    expect(plan.value.edges.filter((e) => e.to === second?.id).map((e) => e.from)).toEqual([first?.id]);
    expect(plan.value.edges.filter((e) => e.to === first?.id)).toEqual([]);
    const child = el(`plan-node-${second!.id}`);
    const checkFork = async () => {
      await el('plan-fit-view-btn').click();
      await expect
        .poll(() => child.locator('.canvas-branch code').allTextContents())
        .toEqual(['feature/a', 'feature/b']);
      const body = child.locator('.canvas-preview');
      if (!(await body.isVisible())) await child.locator('.canvas-body-toggle').click();
      expect(await body.innerText()).toBe('拉出分支 feature/a → feature/b');
    };
    await checkFork();
    await child.locator('.canvas-branch').dblclick();
    expect(await el('drawer-branch-fork-panel').innerText()).toContain('feature/a');
    await el('drawer-branch-fork-panel').getByRole('button', { name: '复制分支名' }).waitFor();
    await page.keyboard.press('Escape');
    await page.reload({ waitUntil: 'networkidle' });
    if (!(await el('runtime-canvas-shell').isVisible()))
      await el(`sidebar-task-plan-${id}`).locator('.ns-task-hitarea').click();
    await checkFork();
  } finally {
    await page.close();
    client.dispose();
    await srv.kill();
  }
}, 30000);

// Git worktree creation on a loaded Windows runner can exceed Vitest's 1s poll default.
const worktreePoll = { timeout: 10_000, interval: 100 };

async function expectMounted(client: RemoteStudioClient, leaseId: LeaseId) {
  await expect
    .poll(async () => {
      const lease = await client.getLease(leaseId);
      return lease.ok && lease.value.status;
    }, worktreePoll)
    .toBe('mounted');
}

it('[PLAN-B31] [PLAN-B32] 刷新时保留正文，新卡片第一帧即在最终位置', async () => {
  const sb = createTestSandbox({ channel: 'test', fakeEngines: true });
  sandboxes.push(sb);
  sb.spawnServer();
  const info = await waitForServer(sb.home);
  const client = new RemoteStudioClient({ baseUrl: `http://${info.host}:${info.port}`, token: info.token });
  const page = await (await getBrowser()).newPage({ viewport: { width: 1490, height: 940 } });
  page.setDefaultTimeout(6000);
  const planId = asPlanId('stable-canvas');
  const dispatch = async (cmd: Parameters<typeof client.dispatch>[0]) => {
    const r = await client.dispatch(cmd);
    if (!r.ok) throw Error(r.error.message);
  };
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  try {
    await dispatch({
      type: 'plan.create',
      planId,
      scope: { kind: 'global' },
      title: '刷新验证',
      goal: '验收',
    });
    const add = { type: 'plan.branch_add', planId, kind: 'work', draft: true, goal: '原来的正文' } as const;
    for (const title of ['甲', '乙', '丙']) await dispatch({ ...add, title });
    const plan = await client.getPlan(planId);
    if (!plan.ok) throw Error(plan.error.message);
    const parentNodeId = plan.value.nodes[1]!.id;
    const planNodeId = plan.value.nodes[2]!.id;
    await page.goto(await mintRedeemUrl(info), { waitUntil: 'networkidle' });
    await page.getByTestId(`sidebar-task-plan-${planId}`).locator('.ns-task-hitarea').click();
    const card = page.getByTestId(`plan-node-${planNodeId}`);
    await card.locator('.canvas-body-toggle').click();
    const preview = card.locator('.canvas-preview');
    await preview.filter({ hasText: '原来的正文' }).waitFor();
    const height = await card.evaluate((el) => (el as HTMLElement).offsetHeight);
    const targets: string[] = [];
    await page.route('**/canvas-details', async (route) => {
      for (const t of route.request().postDataJSON().targets) targets.push(t.nodeId);
      await gate;
      await route.continue();
    });
    const summary = page.waitForResponse('**/canvas-summary');
    await page.getByTestId('plan-menu-btn').click();
    await page.getByTestId('stage-plan-pin-btn').click();
    await summary;
    await page.waitForTimeout(150);
    expect(targets).toEqual([]);
    await dispatch({ type: 'plan.branch_patch', planId, planNodeId, goal: '修改后的正文' });
    await expect.poll(() => targets.length, { timeout: 4000 }).toBeGreaterThan(0);
    expect(new Set(targets)).toEqual(new Set([planNodeId]));
    expect(await card.innerText()).toContain('原来的正文');
    expect(await card.evaluate((el) => (el as HTMLElement).offsetHeight)).toBe(height);
    expect(await page.locator('.canvas-region').allInnerTexts()).toEqual([]);
    release();
    await preview.filter({ hasText: '修改后的正文' }).waitFor();

    // Record visible graph coordinates on every frame, including the very first paint.
    await page.evaluate(() => {
      const positions = new Set<string>();
      const sample = () => {
        for (const node of document.querySelectorAll<HTMLElement>('.react-flow__node')) {
          if (node.textContent?.includes('自动新增') && getComputedStyle(node).visibility === 'visible')
            positions.add(node.style.transform);
        }
        document.body.dataset['positions'] = JSON.stringify([...positions]);
        requestAnimationFrame(sample);
      };
      sample();
    });
    await dispatch({ ...add, parentNodeId, title: '自动新增' });
    await page.locator('.react-flow__node').filter({ hasText: '自动新增' }).waitFor();
    // A horizontal SVG stroke has a zero-height bounding box. Check the drawn
    // path itself, including its length, instead of the enclosing group's box.
    const edge = page.locator('g[data-edge-kind="branch"] .react-flow__edge-path').first();
    await edge.waitFor({ state: 'attached' });
    expect(
      await edge.evaluate((path) => {
        const style = getComputedStyle(path);
        return (
          path instanceof SVGPathElement &&
          path.getTotalLength() > 0 &&
          style.visibility === 'visible' &&
          style.stroke !== 'none' &&
          style.opacity !== '0'
        );
      }),
    ).toBe(true);
    await page.waitForTimeout(400);
    expect(await page.evaluate(() => JSON.parse(document.body.dataset['positions']!))).toHaveLength(1);
  } finally {
    release();
    await page.close();
    client.dispose();
  }
}, 30000);

it('[PLAN-P07] [GIT-C02] [WEB-N09] 删除规划核对分支清单，变更需重确认，释放失败保留规划，窄栏状态单行', async () => {
  const sb = createTestSandbox({ channel: 'test', fakeEngines: true });
  sandboxes.push(sb);
  const rootPath = await sb.createGitRepo('review-delete', { initialFiles: { 'base.txt': 'base\n' } });
  sb.spawnServer();
  const info = await waitForServer(sb.home);
  const client = new RemoteStudioClient({ baseUrl: `http://${info.host}:${info.port}`, token: info.token });
  const page = await (await getBrowser()).newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(6500);
  const workspaceId = asWorkspaceId('ws-delete');
  const planId = asPlanId('delete-test');
  const parentId = asLeaseId('lease-parent');
  const childId = asLeaseId('lease-child');
  const ui = (key: string) => page.getByTestId(key);
  const shot = async (name: string) => {
    if (process.env['TEMPLATE_SHOTS'])
      await page.screenshot({ path: join(process.env['TEMPLATE_SHOTS'], 'tpl-' + name + '.png') });
  };
  try {
    const snap = await client.getConfigSnapshot();
    if (!snap.ok) throw Error(snap.error.message);
    const workspaces = [
      {
        id: workspaceId,
        title: '分支验收',
        rootPath,
        isolation: 'worktree',
        worktree: { baseDir: sb.worktreesDir, maxSlots: 4 },
      },
    ];
    const config = await client.putConfig(
      'workspaces',
      'workspaces',
      JSON.stringify({ schemaVersion: 1, workspaces }),
      snap.value.workspacesEtag,
    );
    if (!config.ok) throw Error(config.error.message);
    const dispatch = async (command: Parameters<typeof client.dispatch>[0]) => {
      const result = await client.dispatch(command);
      if (!result.ok) throw Error(result.error.message);
    };
    await dispatch({
      type: 'plan.create',
      planId,
      scope: { kind: 'workspace', workspaceId },
      title: '画布全能力验收',
      goal: '验收',
    });
    const mount = {
      type: 'lease.mount',
      owner: { kind: 'plan', planId },
      workspaceId,
      strategy: 'worktree',
    } as const;
    await dispatch({ ...mount, leaseId: parentId, branchName: 'plan/demo', targetBranch: 'main' });
    await expectMounted(client, parentId);
    const parent = await client.getLease(parentId);
    if (!parent.ok || !parent.value.mount) throw Error('缺少规划工作树');
    const cwd = parent.value.mount.effectiveCwd;
    await page.goto(await mintRedeemUrl(info));
    const row = ui('sidebar-task-plan-' + planId);
    const open = async () => {
      await row.click({ button: 'right', position: { x: 24, y: 14 } });
      await ui('cm-item-sidebar-task-delete').click();
      await ui('sidebar-delete-confirm-btn').click();
      await ui('sidebar-release-delete-btn').waitFor();
    };
    const list = page.locator('.delete-branch-list li');
    await open();
    expect(await list.allTextContents()).toEqual(['plan/demo']);
    await ui('sidebar-delete-cancel-btn').click();
    expect(existsSync(cwd)).toBe(true);
    await open();
    await dispatch({
      ...mount,
      leaseId: childId,
      branchName: 'feature/check',
      parent: { leaseId: parentId, branch: 'plan/demo', forkId: asNodeId('fork') },
    });
    await expectMounted(client, childId);
    writeFileSync(join(cwd, 'local.txt'), '临时内容');
    await ui('sidebar-release-delete-btn').click();
    await ui('sidebar-delete-error').waitFor();
    expect((await list.allTextContents()).sort()).toEqual(['feature/check', 'plan/demo']);
    expect((await client.getPlan(planId)).ok).toBe(true);
    const child = await client.getLease(childId);
    if (!child.ok || !child.value.mount) throw Error('缺少子分支工作树');
    const childCwd = child.value.mount.effectiveCwd;
    await ui('sidebar-delete-cancel-btn').click();
    await dispatch({
      type: 'plan.branch_add',
      planId,
      kind: 'work',
      draft: true,
      title: '待确认项',
      goal: '验收',
    });
    await page.reload();
    const badge = row.locator('.ns-task-attn-badge');
    await badge.waitFor();
    const resize = page.getByRole('button', { name: '调整导航宽度' });
    for (let i = 0; i < 2; i++) await resize.press('ArrowLeft');
    await shot('sidebar-narrow');
    expect(await badge.locator('.task-attn-count').isVisible()).toBe(false);
    expect(await badge.locator('.task-attn-reason').innerText()).toBe('草稿待确认');
    expect(await row.locator('.task-attention').getAttribute('title')).toMatch(/共 [23] 项/);
    const height = await badge.evaluate((el) => el.clientHeight);
    for (let i = 0; i < 8; i++) await resize.press('ArrowRight');
    expect(await badge.locator('.task-attn-count').isVisible()).toBe(true);
    expect(await badge.evaluate((el) => el.clientHeight)).toBe(height);
    await shot('sidebar-wide');
    await open();
    await shot('branch-review');
    expect((await sb.runGit(rootPath, ['worktree', 'lock', cwd])).code).toBe(0);
    await ui('sidebar-release-delete-btn').click();
    await ui('sidebar-delete-error').waitFor();
    expect(await list.allTextContents()).toEqual(['plan/demo']);
    expect(existsSync(childCwd)).toBe(false);
    expect(existsSync(cwd)).toBe(true);
    expect(readFileSync(join(cwd, 'local.txt'), 'utf8')).toBe('临时内容');
    expect((await client.getPlan(planId)).ok).toBe(true);
    expect((await sb.runGit(rootPath, ['worktree', 'unlock', cwd])).code).toBe(0);
    await ui('sidebar-release-delete-btn').click();
    await ui('sidebar-delete-confirm-modal').waitFor({ state: 'hidden' });
    expect((await client.getPlan(planId)).ok).toBe(false);
    expect(existsSync(cwd)).toBe(false);
    expect((await sb.runGit(rootPath, ['branch', '--list'])).stdout.trim()).toBe('* main');
    expect((await sb.runGit(rootPath, ['status', '--porcelain'])).stdout.trim()).toBe('');
  } catch (e) {
    await shot('branch-error');
    throw e;
  } finally {
    await page.close();
    client.dispose();
  }
}, 35000);

it('[GIT-S06] [GIT-S07] 分支对比页确认后只提交来源，或提交后拉取目标', async () => {
  const sb = createTestSandbox({ channel: 'test', fakeEngines: true });
  sandboxes.push(sb);
  const rootPath = await sb.createGitRepo('web-commit', { initialFiles: { 'base.txt': 'base\n' } });
  sb.spawnServer();
  const info = await waitForServer(sb.home);
  const client = new RemoteStudioClient({ baseUrl: `http://${info.host}:${info.port}`, token: info.token });
  const page = await (await getBrowser()).newPage({ viewport: { width: 1490, height: 940 } });
  page.setDefaultTimeout(8000);
  const workspaceId = asWorkspaceId('ws-commit');
  const planId = asPlanId('plan-commit');
  const leaseId = asLeaseId('lease-commit');
  const el = (id: string) => page.getByTestId(id);
  try {
    const snap = await client.getConfigSnapshot();
    if (!snap.ok) throw Error(snap.error.message);
    const workspaces = [
      {
        id: workspaceId,
        title: '提交验收',
        rootPath,
        isolation: 'worktree',
        worktree: { baseDir: sb.worktreesDir },
      },
    ];
    const config = await client.putConfig(
      'workspaces',
      'workspaces',
      JSON.stringify({ schemaVersion: 1, workspaces }),
      snap.value.workspacesEtag,
    );
    if (!config.ok) throw Error(config.error.message);
    const dispatch = async (cmd: Parameters<typeof client.dispatch>[0]) => {
      const r = await client.dispatch(cmd);
      if (!r.ok) throw Error(r.error.message);
    };
    await dispatch({
      type: 'plan.create',
      planId,
      scope: { kind: 'workspace', workspaceId },
      title: '分支提交',
      goal: '验收',
    });
    await dispatch({
      type: 'lease.mount',
      leaseId,
      owner: { kind: 'plan', planId },
      workspaceId,
      strategy: 'worktree',
      branchName: 'feat/web-commit',
      targetBranch: 'main',
    });
    await expectMounted(client, leaseId);
    const lease = await client.getLease(leaseId);
    if (!lease.ok || !lease.value.mount) throw Error('未挂载来源工作树');
    const cwd = lease.value.mount.effectiveCwd;
    writeFileSync(join(cwd, 'local.txt'), 'local');
    writeFileSync(join(rootPath, 'base.txt'), 'updated');
    expect((await sb.runGit(rootPath, ['commit', '-am', 'upstream'])).code).toBe(0);
    await page.goto(await mintRedeemUrl(info));
    await el(`sidebar-task-plan-${planId}`).locator('.ns-task-hitarea').click();
    await el('plan-menu-btn').click();
    await el('plan-open-leases-btn').click();
    await el('branch-commit-btn').click();
    await el('branch-commit-message').fill('保留工作区改动');
    expect((await sb.runGit(cwd, ['status', '--porcelain'])).stdout).toContain('?? local.txt');
    await el('branch-commit-confirm-btn').click();
    await el('branch-commit-result').filter({ hasText: '本地已提交' }).waitFor();
    expect((await sb.runGit(cwd, ['log', '-1', '--format=%s'])).stdout.trim()).toBe('保留工作区改动');
    expect(readFileSync(join(cwd, 'base.txt'), 'utf8').trim()).toBe('base');
    writeFileSync(join(cwd, 'local.txt'), 'updated');
    await el('branch-commit-pull-btn').click();
    await el('branch-commit-confirm-btn').click();
    await el('branch-commit-result').filter({ hasText: '拉取' }).waitFor();
    expect(readFileSync(join(cwd, 'base.txt'), 'utf8').trim()).toBe('updated');
    expect((await sb.runGit(cwd, ['status', '--porcelain'])).stdout.trim()).toBe('');
    expect(existsSync(join(rootPath, 'local.txt'))).toBe(false);
    expect((await sb.runGit(rootPath, ['log', '-1', '--format=%s'])).stdout.trim()).toBe('upstream');

    // A refused ordinary pull must still offer a way to commit. Continuing a
    // real conflict must finish this source merge without landing on main.
    writeFileSync(join(cwd, 'base.txt'), 'source change\n');
    writeFileSync(join(rootPath, 'base.txt'), 'main change\n');
    expect((await sb.runGit(rootPath, ['commit', '-am', 'target'])).code).toBe(0);
    await el('branch-sync-btn').click();
    await el('branch-blocked-sync-btn').waitFor();
    expect(readFileSync(join(cwd, 'base.txt'), 'utf8').trim()).toBe('source change');
    await el('branch-commit-pull-btn').click();
    await el('branch-commit-confirm-btn').click();
    await el('branch-conflict-banner').filter({ hasText: '已保留本地提交' }).waitFor();
    expect(await el('branch-commit-btn').isDisabled()).toBe(true);
    const resume = el('branch-continue-merge-btn');
    expect(await resume.innerText()).toBe('继续拉取');
    writeFileSync(join(cwd, 'base.txt'), 'resolved\n');
    expect((await sb.runGit(cwd, ['add', 'base.txt'])).code).toBe(0);
    await resume.click();
    await expectMounted(client, leaseId);
    expect((await sb.runGit(cwd, ['status', '--porcelain'])).stdout.trim()).toBe('');
    expect((await sb.runGit(cwd, ['show', 'HEAD:base.txt'])).stdout.trim()).toBe('resolved');
    expect((await sb.runGit(rootPath, ['show', 'HEAD:base.txt'])).stdout.trim()).toBe('main change');
    expect((await sb.runGit(rootPath, ['log', '-1', '--format=%s'])).stdout.trim()).toBe('target');
  } finally {
    await page.close();
    client.dispose();
  }
}, 30000);

it('[PLAN-B10] [PLAN-B11] [PLAN-P12] UX-04 并列拉出草稿失败增高后，两个失败原因与四个恢复按钮均可见可点', async () => {
  const sb = createTestSandbox({ channel: 'test', fakeEngines: true });
  sandboxes.push(sb);
  const rootPath = await sb.createGitRepo('fork-growth', { initialFiles: { 'fixture.txt': 'base\n' } });
  sb.spawnServer();
  const info = await waitForServer(sb.home);
  const client = new RemoteStudioClient({ baseUrl: `http://${info.host}:${info.port}`, token: info.token });
  const page = await (await getBrowser()).newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(8000);
  const workspaceId = asWorkspaceId('ws-growth');
  const planId = asPlanId('plan-growth');
  const leaseId = asLeaseId('lease-parent');
  const parent = 'plan/qa-parent';
  try {
    const snap = await client.getConfigSnapshot();
    if (!snap.ok) throw Error(snap.error.message);
    const workspace = {
      id: workspaceId,
      title: '验收样本',
      rootPath,
      isolation: 'worktree',
      worktree: { baseDir: sb.worktreesDir },
    };
    const configured = await client.putConfig(
      'workspaces',
      'workspaces',
      JSON.stringify({ schemaVersion: 1, workspaces: [workspace] }),
      snap.value.workspacesEtag,
    );
    if (!configured.ok) throw Error(configured.error.message);
    const dispatch = async (cmd: Parameters<typeof client.dispatch>[0]) => {
      const result = await client.dispatch(cmd);
      if (!result.ok) throw Error(result.error.message);
    };
    await dispatch({
      type: 'plan.create',
      planId,
      scope: { kind: 'workspace', workspaceId },
      title: '失败卡验证',
      goal: '验收',
    });
    const add = { type: 'plan.branch_add', planId, draft: true, kind: 'branch_fork' } as const;
    await dispatch({ ...add, title: '无效来源', branchName: 'qa/invalid', baseBranch: 'missing-base' });
    await page.goto(await mintRedeemUrl(info));
    await page.getByTestId(`sidebar-task-plan-${planId}`).locator('.ns-task-hitarea').click();
    const cards = page.locator('[data-kind="branch_fork"]');
    const lower = cards.filter({ hasText: 'qa/invalid' });
    const upper = cards.filter({ hasText: 'qa/child' });
    const confirm = () => cards.getByRole('button', { name: '确认草稿', exact: true }).click();
    const fitCanvas = async () => {
      await page.getByTestId('plan-fit-view-btn').click();
      await page.waitForTimeout(300);
    };
    await confirm();
    expect(await lower.locator('.failure-summary').innerText()).toContain('来源已失效');
    await lower.locator('.canvas-body-toggle').click();
    await lower.locator('.canvas-preview').waitFor();
    await dispatch({
      type: 'lease.mount',
      leaseId,
      owner: { kind: 'plan', planId },
      workspaceId,
      strategy: 'worktree',
      branchName: parent,
      targetBranch: 'main',
    });
    await expectMounted(client, leaseId);
    const lease = await client.getLease(leaseId);
    if (!lease.ok || !lease.value.mount) throw Error('未挂载父工作树');
    await dispatch({ ...add, title: '有效来源', branchName: 'qa/child', baseBranch: parent });
    await upper.waitFor();
    await fitCanvas();
    const gap = async () =>
      (await lower.evaluate((el) => el.getBoundingClientRect().top)) -
      (await upper.evaluate((el) => el.getBoundingClientRect().bottom));
    expect(await gap()).toBeGreaterThan(0);
    const lowerPosition = () =>
      lower.evaluate((el) => el.closest<HTMLElement>('.react-flow__node')!.style.transform);
    const original = await lowerPosition();
    const draftHeight = await upper.evaluate((el) => (el as HTMLElement).offsetHeight);
    const id = await upper.getAttribute('data-plan-node-id');
    if (!id) throw Error('缺少草稿标识');
    await expect
      .poll(async () => {
        const saved = await client.getPlanCanvasDisplaySnapshot(planId);
        return saved.ok && saved.value.state.workOverrides[id]?.position?.automatic;
      })
      .toBe(true);
    writeFileSync(join(lease.value.mount.effectiveCwd, 'fixture.txt'), 'dirty\n');
    await confirm();
    expect(await upper.locator('.failure-summary').innerText()).toContain('fixture.txt');
    await expect.poll(gap).toBeGreaterThan(0);
    expect(await upper.evaluate((el) => (el as HTMLElement).offsetHeight)).toBeGreaterThan(draftHeight);
    await fitCanvas();
    expect(await gap()).toBeGreaterThan(0);
    expect(await lowerPosition()).toBe(original);
    for (const card of [upper, lower]) {
      for (const name of ['重试', '继续规划']) {
        const button = card.getByRole('button', { name, exact: true });
        expect(await button.isEnabled()).toBe(true);
        expect(
          await button.evaluate((el) => {
            const r = el.getBoundingClientRect();
            return document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)?.closest('button') === el;
          }),
        ).toBe(true);
      }
    }
  } finally {
    await page.close();
    client.dispose();
  }
}, 30000);

it('[GIT-L06] [PLAN-P05] [PLAN-C05] UX-01 合回冲突卡、等待计数和方屏标题栏', async () => {
  const sb = createTestSandbox({ channel: 'test', fakeEngines: true });
  sandboxes.push(sb);
  const rootPath = await sb.createGitRepo('canvas-conflict', { initialFiles: { 'fixture.txt': 'base\n' } });
  sb.spawnServer();
  const info = await waitForServer(sb.home);
  const client = new RemoteStudioClient({ baseUrl: `http://${info.host}:${info.port}`, token: info.token });
  const page = await (await getBrowser()).newPage({ viewport: { width: 1080, height: 1080 } });
  page.setDefaultTimeout(8000);
  const el = (id: string) => page.getByTestId(id);
  const workspaceId = asWorkspaceId('ws-conflict');
  const planId = asPlanId('plan-conflict');
  const leaseId = asLeaseId('lease-parent');
  const parent = 'plan/qa-parent-for-canvas';
  try {
    const snap = await client.getConfigSnapshot();
    if (!snap.ok) throw new Error(snap.error.message);
    const workspace = {
      id: workspaceId,
      title: '验收样本',
      rootPath,
      isolation: 'worktree',
      worktree: { baseDir: sb.worktreesDir },
    };
    const configured = await client.putConfig(
      'workspaces',
      'workspaces',
      JSON.stringify({ schemaVersion: 1, workspaces: [workspace] }),
      snap.value.workspacesEtag,
    );
    if (!configured.ok) throw new Error(configured.error.message);
    const dispatch = async (cmd: Parameters<typeof client.dispatch>[0]) => {
      const result = await client.dispatch(cmd);
      if (!result.ok) throw new Error(result.error.message);
    };
    await dispatch({
      type: 'plan.create',
      planId,
      scope: { kind: 'workspace', workspaceId },
      title: '分支与接力验收',
      goal: '验收',
    });
    await dispatch({
      type: 'lease.mount',
      leaseId,
      owner: { kind: 'plan', planId },
      workspaceId,
      strategy: 'worktree',
      branchName: parent,
      targetBranch: 'main',
    });
    await expectMounted(client, leaseId);
    const add = { type: 'plan.branch_add', planId, draft: false } as const;
    await dispatch({
      ...add,
      kind: 'branch_fork',
      title: '子分支',
      branchName: 'qa/child',
      baseBranch: parent,
    });
    const getNode = async (kind: string) => {
      const plan = await client.getPlan(planId);
      if (!plan.ok) throw new Error(plan.error.message);
      return plan.value.nodes.find((n) => n.kind === kind);
    };
    await expect.poll(async () => (await getNode('branch_fork'))?.status, worktreePoll).toBe('completed');
    const fork = await getNode('branch_fork');
    if (fork?.kind !== 'branch_fork' || !fork.leaseId) throw Error('缺少子分支');
    for (const id of [leaseId, fork.leaseId]) {
      const lease = await client.getLease(id);
      if (!lease.ok || !lease.value.mount) throw Error('分支挂载失败');
      const cwd = lease.value.mount.effectiveCwd;
      writeFileSync(join(cwd, 'fixture.txt'), id);
      expect((await sb.runGit(cwd, ['commit', '-am', id])).code).toBe(0);
    }
    await dispatch({
      ...add,
      kind: 'branch_merge',
      title: '合回',
      parentNodeId: fork.id,
      targetBranch: parent,
      draft: true,
    });
    const merge = await getNode('branch_merge');
    if (!merge) throw Error('缺少合回草稿');
    await dispatch({ ...add, kind: 'wait', title: '等待放行', blocks: [merge.id] });
    await page.goto(await mintRedeemUrl(info));
    await el(`sidebar-task-plan-${planId}`).locator('.ns-task-hitarea').click();
    await el('confirm-all-drafts-btn').click();
    const footer = el('canvas-draft-bar');
    await el('confirm-all-drafts-btn').waitFor({ state: 'hidden' });
    const allStatuses = footer.getByTestId('plan-status-btn');
    await allStatuses.click();
    await footer.getByText('等待交付 · 1 项', { exact: true }).waitFor();
    await allStatuses.click();
    await page.locator('[data-kind="wait"]').dblclick();
    await el('drawer-wait-note-input').fill('QA-13');
    await el('drawer-wait-feed-btn').click();
    await el('drawer-wait-panel').waitFor({ state: 'hidden' });
    const summary = el(`plan-node-${merge.id}`).locator('.failure-summary');
    expect(await summary.innerText()).toContain('冲突 1 个文件 · fixture.txt');
    await expect.poll(() => footer.textContent()).not.toContain('等待交付');
    await summary.click();
    await page.locator('.failure-actions code').filter({ hasText: 'fixture.txt' }).waitFor();
    await page.keyboard.press('Escape');
    await el('nav-refresh-btn').click();
    await el('brand-home-btn').click();
    await el(`sidebar-task-plan-${planId}`).locator('.ns-task-hitarea').click();
    await summary.waitFor();
    await allStatuses.waitFor();
    expect(await footer.textContent()).not.toContain('等待交付');
    await el('plan-menu-btn').click();
    await el('branch-route-badge').waitFor();
    await page.keyboard.press('Escape');
    await assertNoOverlappingBoxes(page, '.hud-identity, .hud-team, .hud-view, .hud-status, .bb-dock');
    const titleText = el('stage-plan-title-text');
    const original = await titleText.innerText();
    await titleText.dblclick();
    await el('stage-plan-title-input').fill('取消改名测试');
    await page.keyboard.press('Escape');
    expect(await titleText.innerText()).toBe(original);
    for (const id of ['stage-plan-title-text', 'plan-menu-btn', 'plan-assistant-btn']) {
      expect(
        await el(id).evaluate((element) => {
          const r = element.getBoundingClientRect();
          return (
            r.width > 0 && element.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))
          );
        }),
        id,
      ).toBe(true);
    }
    await el('plan-menu-btn').click();
    await el('plan-open-leases-btn').click();
    await el('branch-diff-switcher').waitFor();
  } finally {
    await page.close();
    client.dispose();
  }
}, 30000);

it('[PLAN-C02] edits a temporary flow on the draft without publishing an asset', async () => {
  const sb = createTestSandbox({ channel: 'test', fakeEngines: true });
  sandboxes.push(sb);
  const repoDir = await sb.createGitRepo('inline-repo');
  sb.spawnServer();
  const info = await waitForServer(sb.home);
  const client = new RemoteStudioClient({ baseUrl: `http://${info.host}:${info.port}`, token: info.token });
  const page = await (await getBrowser()).newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(6000);
  try {
    const snap = await client.getConfigSnapshot();
    if (!snap.ok) throw new Error(snap.error.message);
    const ws = asWorkspaceId('ws-flow');
    expect(
      (
        await client.putConfig(
          'workspaces',
          'workspaces',
          JSON.stringify({
            schemaVersion: 1,
            workspaces: [{ id: ws, title: '流程测试', rootPath: repoDir, isolation: 'worktree' }],
          }),
          snap.value.workspacesEtag,
        )
      ).ok,
    ).toBe(true);
    expect(
      (
        await client.putConfig(
          'agents',
          'tester',
          '---\nschemaVersion: 1\nname: 验收员\nengine: native\nmodel: gpt-m1\npermission: ask\n---\n验收交付。\n',
          '*',
        )
      ).ok,
    ).toBe(true);
    const planId = asPlanId('inline-test');
    expect(
      (
        await client.dispatch({
          type: 'plan.create',
          planId,
          title: '临时流程测试',
          goal: '验收',
          scope: { kind: 'workspace', workspaceId: ws },
        })
      ).ok,
    ).toBe(true);
    const inlineFlow = {
      id: 'temporary-qa',
      profile: 'lite',
      schemaVersion: 1,
      name: '临时验收',
      nodes: [
        { kind: 'start', id: 's', name: '开始' },
        {
          id: 'verify',
          kind: 'task',
          name: '验收',
          executor: {
            kind: 'agent',
            agentRef: asAgentRef('tester'),
            prompt: { template: '验证 {{work.goal}}' },
          },
        },
        { kind: 'end', id: 'e', name: '结束' },
      ],
      edges: [
        { from: 's', to: 'verify' },
        { from: 'verify', to: 'e' },
      ],
    } as const;
    expect(
      await client.dispatch({ type: 'plan.branch_add', planId, kind: 'work', title: '验收流程', inlineFlow }),
    ).toMatchObject({ ok: true });
    await page.goto(await mintRedeemUrl(info));
    await page.getByTestId(`sidebar-task-plan-${planId}`).locator('.ns-task-hitarea').click();
    // Double click edits the instance on the shared canvas without opening a conversation.
    await page.locator('.plan-rf-node[data-workflow-step][data-flow-kind=task]').first().dblclick();
    await page.getByTestId('lf-node-name-input').waitFor();
    expect(await page.getByTestId('node-conversation-modal').count()).toBe(0);
    await page.getByTestId('subplan-workspace').getByRole('button', { name: '返回', exact: true }).click();

    await page.locator('.plan-rf-node[data-workflow-step]').first().click({ button: 'right' });
    await page.getByRole('menuitem', { name: '编辑草稿' }).click();
    await page.getByRole('button', { name: '编辑流程', exact: true }).click();
    await page.getByTestId('lf-editor-name-input').fill('修改后验收');
    await page.getByTestId('lf-editor-save-btn').click();
    await page.getByTestId('subplan-workspace').waitFor({ state: 'hidden' });
    await page.getByText('临时规划模板 · 修改后验收', { exact: false }).waitFor();
    const saved = await client.getPlan(planId);
    expect(saved.ok && saved.value.nodes.find((n) => n.kind === 'work')).toMatchObject({
      draft: true,
      inlineFlow: { name: '修改后验收' },
    });
    const assets = await client.getConfigSnapshot();
    expect(assets.ok && assets.value.flows.some((f) => f.id === inlineFlow.id)).toBe(false);
    await page.getByRole('button', { name: '另存为资产' }).click();
    await page.getByTestId('lf-editor-save-btn').click();
    await page.getByTestId('lf-editor-status').waitFor();
    const copied = await client.getConfigSnapshot();
    expect(copied.ok && copied.value.flows.some((f) => f.id === 'temporary-qa-copy')).toBe(true);
  } finally {
    await page.close();
    client.dispose();
  }
}, 25000);

it('[PLAN-B06] [PLAN-B13] supports layered marquee selection, additive/subtractive Shift+marquee, mixed drag + Ctrl+Z undo, Backspace confirmation, and multi-viewport screenshots', async () => {
  const sb = createTestSandbox({ channel: 'test', fakeEngines: true });
  sandboxes.push(sb);

  const repoDir = await sb.createGitRepo('canvas-ms-repo', {
    initialFiles: { 'src/index.ts': 'export const ok = true;\n' },
  });
  sb.spawnServer();
  const info = await waitForServer(sb.home);
  const baseUrl = `http://${info.host}:${info.port}`;
  const client = new RemoteStudioClient({ baseUrl, token: info.token });

  const snap = await client.getConfigSnapshot();
  expect(snap.ok).toBe(true);
  if (!snap.ok) return;
  const wsId = asWorkspaceId('ws-ms');
  const theme = { mode: 'system', lightId: 'studio-indigo-light', darkId: 'studio-indigo-dark' };
  const settings = await client.putConfig(
    'settings',
    'settings',
    JSON.stringify({ ...snap.value.settings, theme }),
    snap.value.settingsEtag,
  );
  expect(settings.ok).toBe(true);
  await client.putConfig(
    'workspaces',
    'workspaces',
    JSON.stringify({
      schemaVersion: 1,
      workspaces: [
        {
          id: wsId,
          title: 'MS Repo',
          rootPath: repoDir,
          isolation: 'none',
        },
      ],
    }),
    snap.value.workspacesEtag,
  );

  const planId = asPlanId('plan-ms-1');
  const createRes = await client.dispatch({
    type: 'plan.create',
    planId,
    scope: { kind: 'workspace', workspaceId: wsId },
    title: '多选联动测试规划',
    goal: '验证分层框选、联动拖拽撤销与统一删除',
  });
  expect(createRes.ok).toBe(true);
  const b1Res = await client.dispatch({
    type: 'plan.branch_add',
    planId,
    kind: 'work',
    title: '卡片一',
    goal: '任务一',
    draft: true,
  });
  expect(b1Res.ok).toBe(true);
  const b2Res = await client.dispatch({
    type: 'plan.branch_add',
    planId,
    kind: 'work',
    title: '卡片二',
    goal: '任务二',
    draft: true,
  });
  expect(b2Res.ok).toBe(true);

  const planDetail = await client.getPlan(planId);
  expect(planDetail.ok).toBe(true);
  if (!planDetail.ok) return;
  const workNodes = planDetail.value.nodes.filter((n) => n.kind === 'work');
  expect(workNodes.length).toBe(2);
  const n1Id = workNodes[0]!.id;
  const n2Id = workNodes[1]!.id;

  const sidecar: PlanCanvasSidecarState = {
    schemaVersion: 1,
    materials: [],
    strokes: [],
    workOverrides: {},
    // Keep the subtractive marquee clear of the two foreground work cards.
    annotations: [
      {
        id: 'anno-a',
        x: 458,
        y: 120,
        width: 260,
        height: 180,
        color: '#58a6ff',
        label: '外层注释A',
      },
      {
        id: 'anno-b',
        x: -245,
        y: 220,
        width: 180,
        height: 110,
        color: '#3fb950',
        label: '独立注释B',
      },
    ],
  };
  await client.savePlanCanvasSidecar(planId, sidecar);

  const b = await getBrowser();
  const ctx = await b.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();

  const dragBox = async (from: { x: number; y: number }, to: { x: number; y: number }) => {
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(to.x, to.y, { steps: 10 });
    await page.mouse.up();
  };

  const errors: string[] = [];
  page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`);
  });

  try {
    await page.goto(await mintRedeemUrl(info), { waitUntil: 'domcontentloaded' });
    await page.getByTestId('studio-app').waitFor({ state: 'visible' });
    const planEntry = page.getByTestId(`sidebar-task-plan-${planId}`);
    await planEntry.waitFor({ state: 'visible' });
    await planEntry.locator('.ns-task-hitarea').click();
    await page.getByTestId('canvas-stage').waitFor({ state: 'visible' });
    await page.getByTestId(`plan-node-${n1Id}`).waitFor({ state: 'visible' });
    await page.getByTestId(`plan-node-${n2Id}`).waitFor({ state: 'visible' });
    await page.getByTestId('canvas-annotation-anno-a').waitFor({ state: 'visible' });
    await page.getByTestId('canvas-annotation-anno-b').waitFor({ state: 'visible' });
    await page.getByTestId('canvas-annotation-anno-b').click({ button: 'right' });
    expect(
      await page
        .getByTestId('cm-item-bb-annotation-delete')
        .evaluate((el) => getComputedStyle(el).backgroundColor),
    ).toBe('rgba(0, 0, 0, 0)');
    await page.getByRole('menuitem', { name: '切换颜色' }).hover();
    const currentColor = page.getByRole('menuitemradio', { checked: true, name: '青绿' });
    await currentColor.waitFor();
    await expect.poll(async () => (await currentColor.locator('.cm-dot').boundingBox())?.width).toBe(12);
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');

    const n1Box = (await page.getByTestId(`plan-node-${n1Id}`).boundingBox())!;
    const n2Box = (await page.getByTestId(`plan-node-${n2Id}`).boundingBox())!;
    const paneBox = (await page.locator('.react-flow__pane').boundingBox())!;

    // AC-1: Partial-intersect marquee on edges of n1 and n2
    const minLeft = Math.min(n1Box.x, n2Box.x);
    const minTop = Math.min(n1Box.y, n2Box.y);
    const maxBottom = Math.max(n1Box.y + n1Box.height, n2Box.y + n2Box.height);
    await dragBox(
      { x: Math.max(paneBox.x + 8, minLeft - 24), y: minTop + 16 },
      { x: minLeft + 24, y: maxBottom - 16 },
    );

    await page.getByTestId('canvas-multiselect-bar').waitFor({ state: 'visible' });
    expect(await page.getByTestId('canvas-multiselect-bar').textContent()).toContain('已选 2 项');
    expect(await page.getByTestId('multiselect-delete-btn').isVisible()).toBe(true);
    expect(await page.getByTestId('multiselect-derive-node-btn').isVisible()).toBe(true);

    await page.getByTestId('canvas-multiselect-bar').getByText('清空选择').click();
    await page.getByTestId('canvas-multiselect-bar').waitFor({ state: 'hidden' });

    // AC-2 & AC-6: Single-click anno-a -> toolbar & resize handles visible; Control+click anno-b -> multi-select hides them
    await page.getByTestId('canvas-annotation-anno-a').click();
    await page.getByTestId('annotation-toolbar-anno-a').waitFor({ state: 'visible' });
    await page.getByTestId('annotation-resize-se-anno-a').waitFor({ state: 'visible' });

    await page.keyboard.down('Control');
    await page.getByTestId('canvas-annotation-anno-b').click();
    await page.keyboard.up('Control');

    await page.getByTestId('canvas-multiselect-bar').waitFor({ state: 'visible' });
    expect(await page.getByTestId('canvas-multiselect-bar').textContent()).toContain('已选 2 项');
    expect(await page.getByTestId('annotation-toolbar-anno-a').count()).toBe(0);
    expect(await page.getByTestId('annotation-resize-se-anno-a').count()).toBe(0);
    expect(await page.getByTestId('multiselect-derive-node-btn').count()).toBe(0);
    expect(await page.getByTestId('multiselect-delete-btn').isVisible()).toBe(true);

    // R-2: Shift+marquee around anno-b toggles it OFF (subtractive marquee)
    const annoBBox = (await page.getByTestId('canvas-annotation-backdrop-anno-b').boundingBox())!;
    await page.keyboard.down('Shift');
    await dragBox(
      { x: annoBBox.x - 16, y: annoBBox.y - 16 },
      { x: annoBBox.x + annoBBox.width + 16, y: annoBBox.y + annoBBox.height + 16 },
    );
    await page.keyboard.up('Shift');
    await page.getByTestId('canvas-multiselect-bar').waitFor({ state: 'hidden' });
    await page.getByTestId('annotation-toolbar-anno-a').waitFor({ state: 'visible' });

    // AC-3 & R-1: Select n1 + anno-a, drag from n1, verify both moved, then Ctrl+Z restores BOTH
    await page.getByTestId(`plan-node-${n1Id}`).click();
    await page.keyboard.down('Control');
    await page.getByTestId('canvas-annotation-anno-a').click();
    await page.keyboard.up('Control');
    await page.getByTestId('canvas-multiselect-bar').waitFor({ state: 'visible' });

    const n1Before = (await page.getByTestId(`plan-node-${n1Id}`).boundingBox())!;
    const annoABefore = (await page.getByTestId('canvas-annotation-backdrop-anno-a').boundingBox())!;

    await dragBox(
      { x: n1Before.x + n1Before.width / 2, y: n1Before.y + n1Before.height / 2 },
      { x: n1Before.x + n1Before.width / 2 + 60, y: n1Before.y + n1Before.height / 2 + 40 },
    );

    const n1AfterDrag = (await page.getByTestId(`plan-node-${n1Id}`).boundingBox())!;
    const annoAAfterDrag = (await page.getByTestId('canvas-annotation-backdrop-anno-a').boundingBox())!;
    expect(n1AfterDrag.x - n1Before.x).toBeGreaterThan(40);
    expect(annoAAfterDrag.x - annoABefore.x).toBeGreaterThan(40);

    await page.keyboard.press('Control+z');
    await page.waitForTimeout(200);
    const n1AfterUndo = (await page.getByTestId(`plan-node-${n1Id}`).boundingBox())!;
    const annoAAfterUndo = (await page.getByTestId('canvas-annotation-backdrop-anno-a').boundingBox())!;
    expect(Math.abs(n1AfterUndo.x - n1Before.x)).toBeLessThan(5);
    expect(Math.abs(annoAAfterUndo.x - annoABefore.x)).toBeLessThan(5);

    // R-3 & R-5: Backspace opens confirmation dialog WITHOUT deleting; Cancel preserves items
    await page.keyboard.press('Backspace');
    await page.getByTestId('multiselect-delete-confirm-dialog').waitFor({ state: 'visible' });
    const confirmText = await page.getByTestId('multiselect-delete-confirm-dialog').textContent();
    expect(confirmText).toContain('1 个节点');
    expect(confirmText).toContain('1 个注释区域');
    expect(confirmText).toContain('未选中的下游草稿节点可能被级联删除');

    const shotDir = resolve(process.cwd(), '.ns', 'ux-shots', 'canvas-multiselect');
    mkdirSync(shotDir, { recursive: true });
    for (const vp of [
      { name: 'wide', width: 1440, height: 900 },
      { name: 'square', width: 1080, height: 1080 },
      { name: 'mobile', width: 390, height: 844 },
    ]) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await page.waitForTimeout(100);
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
      );
      expect(overflow, `Horizontal overflow at ${vp.name}`).toBe(false);
      // UX-03: the cascade warning must remain readable over selected cards and annotations.
      for (const colorScheme of ['light', 'dark'] as const) {
        await page.emulateMedia({ colorScheme });
        await page.waitForFunction(
          (scheme) => getComputedStyle(document.documentElement).colorScheme === scheme,
          colorScheme,
        );
        const [surface, text] = await page
          .getByTestId('multiselect-delete-confirm-dialog')
          .evaluate(
            (dialog) =>
              [
                getComputedStyle(dialog).backgroundColor,
                getComputedStyle(dialog.querySelector('p')!).color,
              ] as const,
          );
        const luminance = (rgb: string) => {
          expect(rgb).toMatch(/^rgb\(/);
          const [r, g, b] = rgb
            .match(/\d+/g)!
            .map((v) => Number(v) / 255)
            .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
          return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
        };
        const bg = luminance(surface);
        const fg = luminance(text);
        expect((Math.max(bg, fg) + 0.05) / (Math.min(bg, fg) + 0.05)).toBeGreaterThanOrEqual(4.5);
        await page.screenshot({ path: join(shotDir, `${vp.name}-${colorScheme}.png`) });
      }
    }

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.getByTestId('multiselect-delete-cancel-btn').click();
    await page.getByTestId('multiselect-delete-confirm-dialog').waitFor({ state: 'hidden' });
    expect(await page.getByTestId(`plan-node-${n1Id}`).count()).toBe(1);
    expect(await page.getByTestId('canvas-annotation-anno-a').count()).toBe(1);

    await page.getByTestId('multiselect-delete-btn').click();
    await page.getByTestId('multiselect-delete-confirm-dialog').waitFor({ state: 'visible' });
    await page.getByTestId('multiselect-delete-confirm-btn').click();
    await page.getByTestId('multiselect-delete-confirm-dialog').waitFor({ state: 'hidden' });

    await page.waitForTimeout(300);
    expect(await page.getByTestId(`plan-node-${n1Id}`).count()).toBe(0);
    expect(await page.getByTestId('canvas-annotation-anno-a').count()).toBe(0);
    expect(await page.getByTestId(`plan-node-${n2Id}`).count()).toBe(1);
    expect(errors).toEqual([]);
  } finally {
    await ctx.close();
    client.dispose();
  }
}, 25000);

it('[PLAN-B11][PLAN-B07] pending gate locate opens its conversation directly without auto-approving', async () => {
  const sb = createTestSandbox({ channel: 'test', fakeEngines: true });
  sandboxes.push(sb);
  const repoDir = await sb.createGitRepo('gate-flow-repo');
  sb.spawnServer();
  const info = await waitForServer(sb.home);
  const client = new RemoteStudioClient({ baseUrl: `http://${info.host}:${info.port}`, token: info.token });
  const page = await (await getBrowser()).newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(8000);
  try {
    const snap = await client.getConfigSnapshot();
    if (!snap.ok) throw new Error(snap.error.message);
    const wsId = asWorkspaceId('ws-gate-flow');
    await client.putConfig(
      'workspaces',
      'workspaces',
      JSON.stringify({
        schemaVersion: 1,
        workspaces: [{ id: wsId, title: '门禁弹窗测试', rootPath: repoDir, isolation: 'worktree' }],
      }),
      snap.value.workspacesEtag,
    );
    await client.putConfig(
      'agents',
      'worker1',
      '---\nschemaVersion: 1\nname: 执行者\nengine: agy\n---\n执行。\n',
      '*',
    );
    const planId = asPlanId('plan-gate-flow');
    await client.dispatch({
      type: 'plan.create',
      planId,
      title: '门禁定位规划',
      goal: '验证门禁定位与审批跳转',
      scope: { kind: 'workspace', workspaceId: wsId },
    });
    const inlineFlow = {
      id: 'gate-modal-flow',
      profile: 'canvas' as const,
      schemaVersion: 1,
      name: '带门禁流程',
      nodes: [
        { kind: 'start' as const, id: 's', name: '开始' },
        {
          kind: 'task' as const,
          id: 't1',
          name: '前置任务',
          executor: {
            kind: 'agent' as const,
            agentRef: asAgentRef('worker1'),
            prompt: { template: '完成前置任务' },
          },
        },
        { kind: 'task' as const, id: 't2', name: '复核任务', executor: { kind: 'simulated' as const } },
        { kind: 'gate' as const, id: 'g1', name: '人工门禁' },
        { kind: 'end' as const, id: 'e', name: '结束' },
      ],
      edges: [
        { from: 's', to: 't1' },
        { from: 't1', to: 't2' },
        { from: 't2', to: 'g1' },
        { from: 'g1', to: 't2', back: { kind: 'reject' as const } },
        { from: 'g1', to: 't1', back: { kind: 'reject' as const } },
        { from: 'g1', to: 'e', exit: 'approve' },
      ],
    };
    const addRes = await client.dispatch({
      type: 'plan.branch_add',
      planId,
      kind: 'work',
      title: '门禁工作',
      inlineFlow,
    });
    expect(addRes).toMatchObject({ ok: true });
    const pSnap = await client.getPlan(planId);
    if (!pSnap.ok) throw new Error(pSnap.error.message);
    const workPlanNode = pSnap.value.nodes.find((n) => n.kind === 'work');
    if (!workPlanNode) throw new Error('missing work node');
    const confRes = await client.dispatch({
      type: 'plan.branch_confirm',
      planId,
      planNodeIds: [workPlanNode.id],
    });
    expect(confRes.ok).toBe(true);

    // Wait until work reaches awaiting on g1
    let workId: ReturnType<typeof asWorkId> | undefined;
    let gateReady = false;
    for (let i = 0; i < 60; i++) {
      const p2 = await client.getPlan(planId);
      const wn = p2.ok ? p2.value.nodes.find((n) => n.id === workPlanNode.id) : undefined;
      if (wn?.kind === 'work' && wn.workId) {
        workId = wn.workId;
        const wSnap = await client.getWork(wn.workId);
        if (wSnap.ok && wSnap.value.nodes[asNodeId('g1')]?.status === 'awaiting') {
          gateReady = true;
          break;
        }
      }
      await new Promise((r) => setTimeout(r, 150));
    }
    expect(gateReady).toBe(true);
    if (!workId) throw new Error('work did not start');

    await page.goto(await mintRedeemUrl(info));
    await page.getByTestId(`sidebar-task-plan-${planId}`).locator('.ns-task-hitarea').click();
    await page.getByTestId('pending-gate-locate-btn').click();

    expect(await page.getByTestId('work-step-group').count()).toBe(0);
    await page.getByTestId('node-conversation-modal').waitFor({ state: 'visible' });

    // [PLAN-B08] [PLAN-B18] [WORK-G01] [CHAT-T13] The two menus share a single title row.
    const panel = page.getByTestId('node-conversation-modal');
    const steps = panel.getByRole('button', { name: /切换步骤/ });
    const more = panel.getByRole('button', { name: '更多', exact: true });
    await panel.getByTestId('work-node-gate-panel').waitFor();
    await page.getByTestId('pending-gate-approve-btn').waitFor({ state: 'hidden' });
    expect(await steps.innerText()).toContain('人工门禁');
    expect(await panel.getByTestId('node-conv-steps-bar').count()).toBe(0);
    await steps.click();
    await panel.getByTestId('node-conv-step-t1').waitFor();
    await more.click();
    expect(await panel.getByTestId('node-conv-step-t1').count()).toBe(0);
    page.once('dialog', (dialog) => void dialog.dismiss());
    await panel.getByText('中止流程').click();
    await steps.click();
    await panel.getByTestId('node-conv-step-t1').click();
    await panel.getByTestId('chat-messages').waitFor();
    await page.getByTestId('pending-gate-approve-btn').waitFor();
    expect(await steps.innerText()).toContain('前置任务');
    await more.click();
    await panel.getByText('任务详情').click();
    await panel.getByText('‹ 返回对话').click();
    await steps.click();
    await panel.getByTestId('node-conv-step-g1').click();
    await panel.getByTestId('gate-feedback-input').fill('尚未批准');
    await panel.getByTestId('gate-feedback-input').press('Enter');
    await page.setViewportSize({ width: 390, height: 844 });
    expect(
      await panel
        .locator('.canvas-panel-head')
        .evaluate((el) => el.scrollWidth <= el.clientWidth && getComputedStyle(el).flexWrap === 'nowrap'),
    ).toBe(true);
    // [WORK-G02] Selecting a target and typing Enter must not submit a review.
    const target = panel.getByRole('combobox', { name: '打回目标' });
    await target.selectOption('t2');
    await target.selectOption('t1');
    const gatePanel = panel.getByTestId('work-node-gate-panel');
    expect(await gatePanel.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    const wAfter = await client.getWork(workId);
    expect(wAfter.ok && wAfter.value.nodes[asNodeId('g1')]?.status).toBe('awaiting');
    const feedback = panel.getByTestId('gate-feedback-input');
    await feedback.fill('修正首屏\n保留说明');
    await feedback.evaluate((el) => {
      const data = new DataTransfer();
      const png = Uint8Array.from(
        atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='),
        (c) => c.charCodeAt(0),
      );
      data.items.add(new File([png], 'feedback.png', { type: 'image/png' }));
      el.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data }));
    });
    await gatePanel.locator('.ns-composer-thumb-preview img').click();
    await panel
      .getByRole('dialog', { name: '图片预览' })
      .getByRole('button', { name: '关闭', exact: true })
      .click();
    const buttons = await gatePanel
      .locator('.ns-composer-footer button')
      .evaluateAll((btns) =>
        btns.map((btn) => btn.getBoundingClientRect().y + btn.getBoundingClientRect().height / 2),
      );
    expect(Math.max(...buttons) - Math.min(...buttons)).toBeLessThan(2);
    if (process.env['TEMPLATE_SHOTS'])
      await page.screenshot({ path: join(process.env['TEMPLATE_SHOTS'], 'approval-mobile.png') });
    await gatePanel.getByTestId('node-conv-gate-reject-btn').click();
    const getWork = async () => {
      const state = await client.getWork(workId);
      if (!state.ok) throw Error(state.error.message);
      return state.value;
    };
    await expect.poll(async () => (await getWork()).nodes[asNodeId('g1')]?.attempt).toBe(2);
    const revised = await getWork();
    const review = revised.nodes[asNodeId('g1')]?.history.at(-1);
    expect(review?.rejection).toMatchObject({ targetNodeId: 't1', reason: '修正首屏\n保留说明' });
    expect(review?.images).toHaveLength(1);
    const runId = revised.nodes[asNodeId('t1')]?.history.find((h) => h.attempt === 2 && h.runId)?.runId;
    if (!runId) throw Error('缺少返修会话');
    const run = await client.getRun(runId);
    if (!run.ok) throw Error(run.error.message);
    const turn = run.value.turns.at(-1)!;
    expect(turn.images).toEqual(review?.images);
    await panel.locator('.gate-meta-item .ns-conv-user-img-thumb').waitFor();
    expect(await gatePanel.getByTestId('composer-attachments').count()).toBe(0);
    const input = await client.fetchBlob(turn.inputRef.sha256);
    expect(input.ok && new TextDecoder().decode(input.value.bytes)).toContain('修正首屏\n保留说明');
    // [WORK-D03] Do not offer a broken download or fetch bytes just to check availability.
    const file = await client.uploadBlob(new TextEncoder().encode('report'), 'text/plain');
    if (!file.ok) throw new Error(file.error.message);
    expect(await client.blobAvailable(file.value.sha256)).toEqual({ ok: true, value: true });
    expect(await client.blobAvailable('0'.repeat(64))).toEqual({ ok: true, value: false });
  } finally {
    await page.close();
    client.dispose();
  }
}, 25000);

it('[PLAN-A10] deletes a stalled standalone planner only after confirmation and keeps it absent on reload', async () => {
  const sb = createTestSandbox({
    channel: 'test',
    fakeEngines: true,
    envOverrides: { NAN_FAKE_SCRIPT: 'stall' },
  });
  sandboxes.push(sb);
  const rootPath = await sb.createGitRepo('planner-stop');
  sb.spawnServer({ env: { CODEX_HOME: join(sb.home, 'codex') } });
  const info = await waitForServer(sb.home);
  const client = new RemoteStudioClient({ baseUrl: `http://${info.host}:${info.port}`, token: info.token });
  const config = await client.getConfigSnapshot();
  if (!config.ok) throw Error(config.error.message);
  const wsId = asWorkspaceId('planner-stop');
  const saved = await client.putConfig(
    'workspaces',
    'workspaces',
    JSON.stringify({
      schemaVersion: 1,
      workspaces: [{ id: wsId, title: '规划测试', rootPath, isolation: 'none' }],
    }),
    config.value.workspacesEtag,
  );
  expect(saved.ok).toBe(true);
  const planId = asPlanId('planner-stop');
  expect(
    (
      await client.dispatch({
        type: 'plan.create',
        planId,
        scope: { kind: 'workspace', workspaceId: wsId },
        title: '规划任务',
        goal: '只删除选中任务',
      })
    ).ok,
  ).toBe(true);
  const goal = '接力后再安排合回';
  expect(
    (
      await client.dispatch({
        type: 'plan.branch_add',
        planId,
        kind: 'planner',
        title: '规划任务',
        goal: `### 引用节点（1）\n上游说明\n\n---\n${goal}`,
        draft: false,
        detached: true,
      })
    ).ok,
  ).toBe(true);
  const read = async () => {
    const result = await client.getPlan(planId);
    if (!result.ok) throw Error(result.error.message);
    return result.value;
  };
  const node = (await read()).nodes[0]!;
  const turnStatus = async () => {
    const run = await client.getRun(makeAssistantNodeRunId(planId, node.id));
    return run.ok ? run.value.turns.at(-1)?.status : undefined;
  };
  const page = await (await getBrowser()).newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(6000);
  try {
    const url = new URL(await mintRedeemUrl(info));
    url.searchParams.set('next', '/?view=work&plan=' + planId);
    await page.goto(url.href, { waitUntil: 'networkidle' });
    const card = page.getByTestId('plan-node-' + node.id);
    const dialog = page.getByRole('dialog', { name: '确认删除规划任务？' });
    await card.click({ button: 'right' });
    await page.getByRole('menuitem', { name: '删除规划任务' }).click();
    await dialog.getByRole('button', { name: '取消' }).click();
    expect((await read()).nodes[0]?.status).toBe('running');
    await expect.poll(turnStatus, { timeout: 8000 }).toBe('running');
    await card.click();
    await page.keyboard.press('Delete');
    await dialog.waitFor();
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden' });
    await card.dblclick();
    await page.getByTestId('planner-node-drawer').locator('summary[aria-label="更多"]').click();
    await page.getByTestId('planner-node-drawer').getByRole('button', { name: '删除规划任务' }).click();
    await dialog.getByText(goal, { exact: true }).waitFor();
    await dialog.getByRole('button', { name: '确认删除' }).click();
    await card.waitFor({ state: 'hidden' });
    await page.getByTestId('planner-node-drawer').waitFor({ state: 'hidden' });
    await expect.poll(turnStatus, { timeout: 8000 }).toBe('aborted');
    await page.reload({ waitUntil: 'networkidle' });
    await page.getByTestId('canvas-empty-guide').waitFor();
    const after = await read();
    expect(after.nodes).toHaveLength(0);
    expect(Object.keys(after.assistantRequests ?? {})).toHaveLength(0);
  } finally {
    await page.close();
  }
}, 35000);

it('[PLAN-A08] [PLAN-B18] verifies assistant and node conversation single scroll layer, workspace binding, stop entry, and drawer shots', async () => {
  const sb = createTestSandbox({ channel: 'dev', fakeEngines: true });
  sandboxes.push(sb);
  const wsDir = await sb.createGitRepo('plan-unified-ws', {
    initialFiles: { 'README.md': '# Plan Unified\n' },
  });
  sb.spawnServer({
    env: {
      CODEX_HOME: join(sb.home, 'codex'),
      HOME: sb.home,
      USERPROFILE: sb.home,
    },
  });
  const info = await waitForServer(sb.home);
  const client = new RemoteStudioClient({ baseUrl: `http://${info.host}:${info.port}`, token: info.token });
  const snap = await client.getConfigSnapshot();
  expect(snap.ok).toBe(true);
  const wsId = asWorkspaceId('ws-plan-unified');
  if (snap.ok) {
    const wsRes = await client.putConfig(
      'workspaces',
      'workspaces',
      JSON.stringify({
        schemaVersion: 1,
        workspaces: [{ id: wsId, title: '规划统一对话工作区', rootPath: wsDir, isolation: 'none' }],
      }),
      snap.value.workspacesEtag,
    );
    expect(wsRes.ok).toBe(true);
    await client.putConfig(
      'agents',
      'dev-agent',
      '---\nschemaVersion: 1\nname: 开发助手\nengine: codex\n---\n你是中文开发助手。\n',
      '*',
    );
  }

  const planId = asPlanId('plan-unified-drawer');
  expect(
    (
      await client.dispatch({
        type: 'plan.create',
        planId,
        scope: { kind: 'workspace', workspaceId: wsId },
        title: '规划统一对话验收',
        goal: '验证助理抽屉与节点对话单层滚动与停止入口',
      })
    ).ok,
  ).toBe(true);

  const b = await getBrowser();
  const page = await b.newPage({ viewport: { width: 1440, height: 900 } });

  try {
    await page.goto(await mintRedeemUrl(info), { waitUntil: 'networkidle' });
    await page.getByTestId(`sidebar-task-plan-${planId}`).waitFor({ state: 'visible', timeout: 10_000 });
    await page.getByTestId(`sidebar-task-plan-${planId}`).locator('.ns-task-hitarea').click();
    // [PLAN-P01][PLAN-P10][PLAN-B28][PLAN-A01]
    const guide = page.getByTestId('canvas-empty-guide');
    await guide.waitFor({ state: 'visible', timeout: 10_000 });
    expect(await page.locator('[data-kind="root"]').count()).toBe(0);
    await guide.getByText('和助理聊聊').click();
    await page.getByTestId('drawer-assistant-panel').waitFor();
    await page.waitForFunction(() => document.activeElement?.tagName === 'TEXTAREA');
    expect(await guide.count()).toBe(0);
    await page.getByTestId('plan-assistant-btn').click();
    await guide.waitFor();
    await guide.getByText('添加素材').click();
    await page.getByLabel('素材正文').fill('讨论前先保存资料');
    const types = page.getByRole('group', { name: '素材类型' });
    await types.getByText('文件组').click();
    await page
      .getByLabel('选择文件')
      .setInputFiles({ name: 'plan.txt', mimeType: 'text/plain', buffer: Buffer.from('plan') });
    await types.getByText('图片组').click();
    await page.getByLabel('选择图片').waitFor();
    expect(await page.getByText('plan.txt ×').count()).toBe(0);
    await types.getByText('文本').click();
    expect(await page.getByLabel('素材正文').inputValue()).toBe('讨论前先保存资料');
    await types.getByText('文件组').click();
    await page.getByText('plan.txt ×').waitFor();
    await page.locator('.mat-save').click();
    const cardBody = page.locator('[data-material-id]').first();
    await cardBody.waitFor();
    expect(await guide.count()).toBe(0);
    const coords = await cardBody.boundingBox();
    expect(coords?.x).toBeGreaterThan(390);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForFunction(() => {
      const box = document.querySelector('[data-material-id]')?.getBoundingClientRect();
      return box && box.left >= 0 && box.right <= innerWidth && box.top >= 0 && box.bottom <= innerHeight;
    });
    await page.setViewportSize({ width: 1440, height: 900 });
    await cardBody.click({ button: 'right' });
    await page.getByRole('menuitem', { name: '删除素材' }).click();
    await guide.waitFor();
    await page.waitForFunction(
      () => !(document.body.textContent ?? '').includes('找不到画布所属工作区'),
      undefined,
      { timeout: 5_000 },
    );

    // Confirm no missing-workspace error banner
    expect(await page.getByText('找不到画布所属工作区').count()).toBe(0);

    // [PLAN-B28] Confirm a dropped file and restore the guide when the last card is removed.
    const files = await page.evaluateHandle(() => {
      const data = new DataTransfer();
      data.items.add(new File(['notes'], 'start.txt', { type: 'text/plain' }));
      return data;
    });
    await guide.dispatchEvent('dragover', { dataTransfer: files });
    await page.locator('.canvas-drop-hint').waitFor();
    await guide.dispatchEvent('drop', { dataTransfer: files, clientX: 720, clientY: 450 });
    await files.dispose();
    await page.locator('.mat-save').click();
    const firstMaterial = page.locator('[data-material-id]').first();
    await firstMaterial.waitFor();
    expect(await guide.count()).toBe(0);
    await firstMaterial.click({ button: 'right' });
    await page.getByRole('menuitem', { name: '删除素材' }).click();
    await guide.waitFor();

    // Open planner assistant drawer
    await guide.getByText('新建节点').click();
    await page.getByTestId('canvas-quick-create-popover').waitFor({ state: 'visible', timeout: 5_000 });
    await page.getByTestId('qc-item-assistant').click();
    await page.getByTestId('qc-prompt-input').fill('请帮我拆解测试分支');
    await page.getByTestId('qc-prompt-submit-btn').click();
    const plannerNode = page.locator('[data-kind="planner"]').first();
    await plannerNode.waitFor({ state: 'visible', timeout: 10_000 });
    await plannerNode.dblclick();
    expect(await page.getByTestId('planner-details').count()).toBe(0);
    await page.getByTestId('drawer-assistant-panel').waitFor({ state: 'visible', timeout: 10_000 });
    await page
      .getByTestId('drawer-assistant-panel')
      .getByTestId('chat-messages')
      .waitFor({ state: 'visible', timeout: 10_000 });

    // [PLAN-F07] Chinese text has no space before the mention. Picking is local until sent.
    const assistantPanel = page.getByTestId('drawer-assistant-panel');
    const composer = assistantPanel.locator('textarea').first();
    await composer.fill('请参考@');
    await assistantPanel.getByRole('searchbox', { name: '筛选引用' }).waitFor();
    expect(await composer.inputValue()).toBe('请参考');
    await assistantPanel.getByRole('button', { name: '收起', exact: true }).last().click();
    await composer.fill('mail@');
    expect(await assistantPanel.getByRole('searchbox', { name: '筛选引用' }).count()).toBe(0);
    await composer.fill('');
    const assistantScrollCount = await page.evaluate(() => {
      const el = document.querySelector(
        '[data-testid="drawer-assistant-panel"] [data-testid="chat-messages"]',
      );
      if (!el) return -1;
      let count = 0;
      let cur: HTMLElement | null = el as HTMLElement;
      while (cur && cur !== document.body) {
        const style = window.getComputedStyle(cur);
        if (style.overflowY === 'auto' || style.overflowY === 'scroll') count += 1;
        cur = cur.parentElement;
      }
      return count;
    });
    expect(assistantScrollCount).toBe(1);

    await page.waitForTimeout(350);
    const shotsDir = join(process.cwd(), '.ns', 'ux-shots', 'unified-chat');
    mkdirSync(shotsDir, { recursive: true });
    await page.screenshot({ path: join(shotsDir, 'plan-assistant-wide-light.png') });

    // Close planner drawer, create a standalone chat node on canvas, and inspect node-conversation-modal
    await page.keyboard.press('Escape');
    await page.getByTestId('planner-node-drawer').waitFor({ state: 'hidden', timeout: 5_000 });

    expect(await guide.count()).toBe(0);
    await page.getByTestId('plan-assistant-btn').click();
    await page.getByTestId('drawer-assistant-panel').waitFor();
    await page.getByTestId('plan-assistant-btn').click();
    await clickBlankCanvas(page, 'right');
    await page.getByRole('menuitem', { name: '新建对话' }).click();
    await page.getByTestId('canvas-quick-create-popover').waitFor({ state: 'visible', timeout: 5_000 });
    await page.getByTestId('qc-item-agent-dev-agent').click();
    await page.getByTestId('qc-prompt-input').fill('执行节点单层滚动与停止入口验证');
    await page.getByTestId('qc-prompt-submit-btn').click();

    const runNode = page.locator('[data-kind="run"]').first();
    await runNode.waitFor({ state: 'visible', timeout: 10_000 });
    await runNode.dblclick();
    await page.getByTestId('node-conversation-modal').waitFor({ state: 'visible', timeout: 10_000 });
    await page
      .getByTestId('node-conversation-modal')
      .getByTestId('chat-messages')
      .waitFor({ state: 'visible', timeout: 10_000 });

    const nodeScrollCount = await page.evaluate(() => {
      const el = document.querySelector(
        '[data-testid="node-conversation-modal"] [data-testid="chat-messages"]',
      );
      if (!el) return -1;
      let count = 0;
      let cur: HTMLElement | null = el as HTMLElement;
      while (cur && cur !== document.body) {
        const style = window.getComputedStyle(cur);
        if (style.overflowY === 'auto' || style.overflowY === 'scroll') count += 1;
        cur = cur.parentElement;
      }
      return count;
    });
    expect(nodeScrollCount).toBe(1);

    await page.waitForTimeout(300);
    await page.screenshot({ path: join(shotsDir, 'node-conv-wide-light.png') });
    // [PLAN-P01][PLAN-A01] A new plan starts blank and opens the global assistant on demand.
    await page.getByTestId('brand-home-btn').click();
    await page.getByTestId('sidebar-new-plan-btn').click();
    await page.getByTestId('launch-title-input').fill('先讨论验收范围');
    await page.getByTestId('launch-submit-btn').click();
    await page.getByTestId('canvas-empty-guide').getByText('和助理聊聊').click();
    await page.getByTestId('drawer-assistant-panel').waitFor({ timeout: 10000 });
    expect(await page.getByTestId('plan-assistant-btn').getAttribute('aria-expanded')).toBe('true');
    expect(await guide.count()).toBe(0);
    expect(await page.locator('[data-kind="root"]').count()).toBe(0);

    // [PLAN-P10][PLAN-A01] Replay a legacy snapshot at the Web boundary without changing stored events.
    await page.getByTestId('brand-home-btn').click();
    const saved = await client.getPlan(planId);
    if (!saved.ok) throw new Error(saved.error.message);
    const legacyId = 'original-start';
    const legacy = {
      ...saved.value,
      nodes: [
        { id: legacyId, kind: 'root', status: 'running', title: '历史规划', goal: '保留讨论', draft: false },
      ],
      edges: [],
      timeline: [{ kind: 'note', by: 'human', text: '历史讨论记录', at: 1, anchorNodeId: legacyId }],
    };
    // [PLAN-B28] Superseded-only history remains discoverable from the blank pane.
    const old = { ...legacy, nodes: [{ ...legacy.nodes[0]!, kind: 'run', status: 'superseded' }] };
    const pattern = `**/api/plans/${planId}`;
    const summaryPattern = pattern + '/canvas-summary';
    const replaySummary = async (state: typeof legacy) => {
      await page.route(summaryPattern, async (route) => {
        const response = await route.fetch();
        const entries = state.nodes.map((n) => ({ ...n, detailVersion: '-', pendingProposal: false }));
        await route.fulfill({
          json: { ...(await response.json()), nodeIndex: entries, cards: entries, edges: [] },
        });
      });
    };
    await replaySummary(old);
    await page.route(pattern, (route) => route.fulfill({ json: { state: old } }));
    await page.getByTestId(`sidebar-task-plan-${planId}`).locator('.ns-task-hitarea').click();
    await guide.waitFor();
    await clickBlankCanvas(page, 'right');
    await page.getByRole('menuitem', { name: /显示历史节点/ }).click();
    await page.locator('[data-status="superseded"]').first().waitFor();
    expect(await guide.count()).toBe(0);
    await page.getByTestId('brand-home-btn').click();
    await page.unroute(pattern);
    await page.unroute(summaryPattern);
    await replaySummary(legacy);
    await page.route(pattern, (route) => route.fulfill({ json: { state: legacy } }));
    await page.getByTestId(`sidebar-task-plan-${planId}`).locator('.ns-task-hitarea').click();
    const card = page.locator('[data-kind="root"]');
    await card.waitFor();
    await page.getByTestId('plan-fit-view-btn').click();
    await card.click({ timeout: 5000, position: { x: 8, y: 8 } });
    const history = page.getByTestId('drawer-assistant-panel').getByText('历史讨论记录', { exact: false });
    await history.waitFor({ timeout: 4000 });
    expect(await guide.count()).toBe(0);
    await page.getByTestId('plan-assistant-btn').click();
    await history.waitFor({ state: 'hidden' });
    await page.getByTestId('plan-assistant-btn').click();
    await history.waitFor({ timeout: 4000 });
  } finally {
    await page.close();
    client.dispose();
  }
}, 45000);

it('[WORK-H03] 规划模板从行尾运行进入带图草稿并在原画布内定稿', async () => {
  const sb = createTestSandbox({ channel: 'test', fakeEngines: true });
  sandboxes.push(sb);
  const repo = sb.createPlainDir('templates');
  for (const dir of ['agents', 'flows']) mkdirSync(join(repo, '.ns', dir), { recursive: true });
  for (const agent of ['ns-product-chat', 'ns-dev'])
    writeFileSync(
      join(repo, '.ns', 'agents', agent + '.md'),
      '---\nschemaVersion: 1\nname: ' +
        (agent === 'ns-dev' ? '开发' : '产品经理') +
        '\nengine: agy\npermission: auto\n---\n测试',
    );
  const file = 'ns-daily-branch.json';
  writeFileSync(join(repo, '.ns', 'flows', file), readFileSync(resolve('.ns', 'flows', file)));
  const srv = sb.spawnServer();
  const info = await waitForServer(sb.home, { pid: srv.pid });
  const client = new RemoteStudioClient({
    baseUrl: 'http://' + info.host + ':' + info.port,
    token: info.token,
  });
  const id = asWorkspaceId('templates');
  expect((await client.registerWorkspace({ id, rootPath: repo, configMode: 'repo' })).ok).toBe(true);
  expect((await client.setActiveWorkspace(id)).ok).toBe(true);
  const page = await (await getBrowser()).newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(7500);
  const ui = (key: string) => page.getByTestId(key);
  const errors: string[] = [];
  page.on('pageerror', (err) => errors.push(err.message));
  const shot = async (key: string) => {
    if (process.env['TEMPLATE_SHOTS'])
      await page.screenshot({ path: join(process.env['TEMPLATE_SHOTS'], 'tpl-' + key + '.png') });
  };
  try {
    await page.goto(await mintRedeemUrl(info));
    await ui('nav-assets').click();
    await ui('hub-tab-flows').click();
    const row = ui('lf-row-ns-daily-branch');
    await row.waitFor();
    expect(await row.getByRole('button').count()).toBe(3);
    await row.getByRole('button', { name: /更多操作/ }).click();
    expect(await row.locator('.template-popover button').allTextContents()).toEqual([
      '编辑',
      '复制',
      '历史',
      '删除',
    ]);
    await row.locator('.template-popover').waitFor();
    await shot('list');
    await row.getByRole('button', { name: /更多操作/ }).click();
    await row.locator('.template-popover').waitFor({ state: 'hidden' });
    await ui('lf-edit-btn-ns-daily-branch').click();
    await ui('lf-node-discuss').waitFor();
    await shot('editor');
    await ui('subplan-workspace').getByRole('button', { name: /返回/ }).first().click();
    await ui('lf-run-btn-ns-daily-branch').click();
    await ui('template-input').waitFor();
    const step = page.locator('.plan-rf-node[data-workflow-step=discuss]');
    await step.waitFor();
    expect(await page.locator('.plan-rf-node[data-workflow-step]').count()).toBe(16);
    expect(await page.locator('.plan-rf-node[data-flow-kind=branch]').count()).toBe(6);
    expect(await ui('work-step-group').count()).toBe(0);
    const frame = page.locator('.canvas-group');
    await frame.getByRole('button', { name: '折叠分组' }).click();
    await step.waitFor({ state: 'hidden' });
    await frame.getByRole('button', { name: '展开分组' }).click();
    await step.waitFor();
    await ui('lf-run-title-input').fill('图文需求');
    await ui('lf-run-goal-input').fill('请结合配图讨论');
    for (const mode of ['drop', 'paste']) {
      await ui('lf-run-goal-input').evaluate((element, action) => {
        const transfer = new DataTransfer();
        const png = atob(
          'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAwUBAScY42YAAAAASUVORK5CYII=',
        );
        transfer.items.add(
          new File([Uint8Array.from(png, (c) => c.charCodeAt(0))], action + '.png', { type: 'image/png' }),
        );
        const opts = { bubbles: true, cancelable: true };
        if (action === 'drop') {
          element.dispatchEvent(new DragEvent('dragover', { ...opts, dataTransfer: transfer }));
          element.dispatchEvent(new DragEvent('drop', { ...opts, dataTransfer: transfer }));
        } else {
          element.dispatchEvent(new ClipboardEvent('paste', { ...opts, clipboardData: transfer }));
        }
      }, mode);
      await ui('composer-attachments').waitFor();
      expect(await page.locator('dialog.material-dialog[open]').count()).toBe(0);
      await ui('composer-attachments').getByRole('button', { name: /移除/ }).click();
      await ui('composer-attachments').waitFor({ state: 'hidden' });
    }
    await ui('template-input')
      .locator('input[type=file]')
      .setInputFiles({
        name: 'demo.png',
        mimeType: 'image/png',
        buffer: Buffer.from(
          'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAwUBAScY42YAAAAASUVORK5CYII=',
          'base64',
        ),
      });
    await ui('composer-attachments').waitFor();
    await ui('template-input').getByRole('button', { name: '收起' }).click();
    await frame.getByRole('button', { name: '任务输入' }).click();
    expect(await ui('lf-run-goal-input').inputValue()).toBe('请结合配图讨论');
    await ui('composer-attachments').waitFor();
    const target = page.locator('[data-testid^=sidebar-task-plan-plan-run-]').first();
    const planId = asPlanId((await target.getAttribute('data-testid'))!.slice('sidebar-task-plan-'.length));
    await shot('draft');
    await ui('template-input').getByRole('button', { name: '保存草稿' }).click();
    await ui('template-input')
      .getByText(/已保存/)
      .waitFor();
    const draft = await client.getPlan(planId);
    const work = draft.ok && draft.value.nodes.find((n) => n.kind === 'work');
    expect(work).toMatchObject({
      draft: true,
      goal: '请结合配图讨论',
      flowInput: { goal: '请结合配图讨论' },
      initialImages: [{ name: 'demo.png' }],
    });
    expect(work && work.workId).toBeUndefined();
    await page.reload();
    await target.locator('.ns-task-hitarea').click();
    await ui('template-input').waitFor();
    expect(await ui('lf-run-goal-input').inputValue()).toBe('请结合配图讨论');
    await ui('composer-attachments').waitFor();
    await ui('lf-run-submit-btn').click();
    await ui('template-input').waitFor({ state: 'hidden' });
    await step.waitFor();
    await step.dblclick();
    await ui('node-cowork-signoff').waitFor({ timeout: 15000 });
    await shot('cowork');
    const running = await client.getPlan(planId);
    const started = running.ok && running.value.nodes.find((n) => n.kind === 'work');
    expect(started).toMatchObject({ draft: false, inputReceipt: { files: [{ name: 'demo.png' }] } });
    expect(await ui('work-step-group').count()).toBe(0);
    await ui('node-cowork-signoff').click();
    await ui('node-cowork-signoff').waitFor({ state: 'hidden' });
    expect(errors).toEqual([]);
  } catch (err) {
    await shot('failure');
    console.error(errors, (await page.locator('body').innerText()).slice(-800));
    throw err;
  } finally {
    await page.close();
  }
}, 45000);

it('[PLAN-B17] renders join progress, block badge, distinct reference/join edges, and dependency locate drawer', async () => {
  const sb = createTestSandbox({ channel: 'test', fakeEngines: true });
  sandboxes.push(sb);
  const repoDir = await sb.createGitRepo('repo-join-vis');
  sb.spawnServer();
  const info = await waitForServer(sb.home);
  const client = new RemoteStudioClient({ baseUrl: `http://${info.host}:${info.port}`, token: info.token });
  const page = await (await getBrowser()).newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(8000);

  try {
    const snap = await client.getConfigSnapshot();
    if (!snap.ok) throw new Error(snap.error.message);
    const workspaceId = asWorkspaceId('ws-join-vis');
    const wsRes = await client.putConfig(
      'workspaces',
      'workspaces',
      JSON.stringify({
        schemaVersion: 1,
        workspaces: [
          { id: workspaceId, title: '多节点汇合可视化', rootPath: repoDir, isolation: 'worktree' },
        ],
      }),
      snap.value.workspacesEtag,
    );
    expect(wsRes.ok).toBe(true);

    const planId = asPlanId('plan-join-vis');
    const pRes = await client.dispatch({
      type: 'plan.create',
      planId,
      scope: { kind: 'workspace', workspaceId },
      title: '多节点汇合可视化验收',
      goal: '验证汇合进度与连线区分',
    });
    expect(pRes.ok).toBe(true);

    await client.dispatch({
      type: 'plan.branch_add',
      planId,
      kind: 'work',
      title: '上游节点甲',
      draft: true,
    });
    await client.dispatch({
      type: 'plan.branch_add',
      planId,
      kind: 'work',
      title: '上游节点乙',
      draft: true,
    });
    const p1 = await client.getPlan(planId);
    expect(p1.ok).toBe(true);
    if (!p1.ok) return;
    const wA = p1.value.nodes.find((n) => n.title === '上游节点甲')!;
    const wB = p1.value.nodes.find((n) => n.title === '上游节点乙')!;

    await client.dispatch({
      type: 'plan.branch_add',
      planId,
      kind: 'planner',
      title: '多选规划',
      detached: true,
      sourceRefs: { nodeIds: [wA.id, wB.id], materialIds: [] },
      draft: true,
    });
    await client.dispatch({
      type: 'plan.join_add',
      planId,
      title: '汇合节点',
      dependsOn: [wA.id, wB.id],
      draft: false,
    });

    const p2 = await client.getPlan(planId);
    expect(p2.ok).toBe(true);
    if (!p2.ok) return;
    const joinNode = p2.value.nodes.find((n) => n.kind === 'join')!;

    await page.goto(await mintRedeemUrl(info));
    await page.getByTestId(`sidebar-task-plan-${planId}`).locator('.ns-task-hitarea').click();

    const joinCard = page.getByTestId(`plan-node-${joinNode.id}`);
    await joinCard.waitFor({ state: 'visible' });
    expect(await page.getByTestId(`join-block-badge-${joinNode.id}`).textContent()).toContain('等待上游');
    expect(await page.getByTestId(`join-progress-${joinNode.id}`).textContent()).toContain('已完成 0/2');
    await page.getByTestId('viewport-menu-btn').click();
    await page.getByRole('button', { name: '显示全部引用' }).click();
    await expect.poll(() => page.locator('[data-edge-kind="source_ref"]').count()).toBeGreaterThanOrEqual(2);
    expect(await page.locator('[data-edge-kind="join"]').count()).toBeGreaterThanOrEqual(2);

    // Independent starting nodes can move during initial layout and fit-to-view.
    await joinCard.evaluate(async (card) => {
      let previous = card.getBoundingClientRect();
      let since = performance.now();
      while (performance.now() - since < 200) {
        await new Promise(requestAnimationFrame);
        const next = card.getBoundingClientRect();
        if (next.x !== previous.x || next.y !== previous.y || next.width !== previous.width) {
          since = performance.now();
          previous = next;
        }
      }
    });
    await joinCard.dblclick();
    const joinDrawer = page.getByTestId('drawer-join-panel');
    await joinDrawer.waitFor({ state: 'visible' });
    expect(await joinDrawer.getByTestId('drawer-join-details').textContent()).toContain('已完成 0/2');
    await joinDrawer.getByTestId(`join-dep-row-${wA.id}`).waitFor({ state: 'visible' });
    await joinDrawer.getByTestId(`join-dep-row-${wB.id}`).waitFor({ state: 'visible' });

    await joinDrawer.getByTestId(`join-locate-dep-${wA.id}`).click();
    await joinDrawer.waitFor({ state: 'hidden' });
    const locatedNode = page.locator(`[data-testid="plan-node-${wA.id}"].selected`);
    await locatedNode.waitFor({ state: 'visible' });
    await page.waitForTimeout(350);
    const box = await locatedNode.boundingBox();
    expect(box).not.toBeNull();
    if (box) {
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.y).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(1440);
      expect(box.y + box.height).toBeLessThanOrEqual(900);
    }
  } finally {
    await page.close();
    client.dispose();
  }
}, 25000);

it('[WS-R05] [PLAN-C10] confirms the occupied generation and keeps the current canvas when a destination disappears', async () => {
  const sb = createTestSandbox({ channel: 'test', fakeEngines: true });
  sandboxes.push(sb);
  const rootPath = await sb.createGitRepo('lock-review');
  sb.spawnServer();
  const info = await waitForServer(sb.home);
  const client = new RemoteStudioClient({ baseUrl: `http://${info.host}:${info.port}`, token: info.token });
  const browser = await getBrowser();
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  const value = <T>(result: { ok: true; value: T } | { ok: false; error: { message: string } }): T => {
    if (!result.ok) throw new Error(result.error.message);
    return result.value;
  };

  try {
    const workspaceId = asWorkspaceId('lock-review');
    const planId = asPlanId('lock-review-plan');
    const config = value(await client.getConfigSnapshot());
    value(
      await client.putConfig(
        'workspaces',
        'workspaces',
        JSON.stringify({
          schemaVersion: 1,
          activeWorkspaceId: workspaceId,
          workspaces: [
            {
              id: workspaceId,
              title: '锁定位验证',
              rootPath,
              isolation: 'direct',
              resourceLocksEnabled: true,
              resourceLocks: [{ id: 'review-seat', label: '联调席位', capacity: 1 }],
            },
          ],
        }),
        config.workspacesEtag,
      ),
    );
    const held = value(
      await client.acquireExternalLock({ workspaceId, lockId: 'review-seat', label: '沙箱外部进程' }),
    );
    expect(held.granted).toBe(true);
    value(
      await client.dispatch({
        type: 'plan.create',
        planId,
        scope: { kind: 'workspace', workspaceId },
        title: '资源锁定位',
        goal: '验证等锁入口',
      }),
    );
    for (const title of ['第一候补节点', '第二候补节点']) {
      value(
        await client.dispatch({
          type: 'plan.branch_add',
          planId,
          kind: 'lock_acquire',
          title,
          lockIds: ['review-seat'],
          draft: false,
        }),
      );
    }
    await expect
      .poll(async () => value(await client.getLocks()).buckets[held.bucket]?.waiters.length)
      .toBe(2);
    const snapshot = value(await client.getLocks()).buckets[held.bucket]!;
    const holder = snapshot.holders[0]!;
    const nodes = value(await client.getPlan(planId)).nodes.filter((node) => node.kind === 'lock_acquire');

    const entry = new URL(await mintRedeemUrl(info));
    entry.searchParams.set('next', `/?view=work&plan=${planId}`);
    await page.goto(entry.toString());
    const mobileWaits = page.getByTestId('plan-mobile-lock-waits');
    await mobileWaits.waitFor();
    await page.getByTestId('plan-fit-view-btn').click();
    await mobileWaits.locator('summary').click();
    const firstWait = page.getByTestId(`mobile-lock-wait-${nodes[0]!.id}`);
    expect((await firstWait.boundingBox())?.height).toBeGreaterThanOrEqual(36);
    await firstWait.click();
    const drawer = page.getByTestId('drawer-lock-node-panel');
    await drawer.waitFor();
    const loadTime = await page.evaluate(() => performance.timeOrigin);
    await drawer.getByRole('button', { name: '资源锁定位 / 第二候补节点' }).click();
    await page.locator(`.react-flow__node.selected[data-id="${nodes[1]!.id}"]`).waitFor();
    expect(await page.evaluate(() => performance.timeOrigin)).toBe(loadTime);

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.getByTestId('canvas-engineering-status-btn').click();
    await page.getByTestId('engineering-tab-locks').click();
    const panel = page.getByTestId('engineering-panel-locks');
    await page.route(`**/api/plans/${planId}`, (route) =>
      route.fulfill({
        status: 404,
        json: { code: 'PLAN_NOT_FOUND', message: '目标已删除' },
      }),
    );
    await panel.getByRole('button', { name: '资源锁定位 / 第一候补节点' }).click();
    await panel.getByRole('alert').filter({ hasText: '目标任务或节点已不存在' }).waitFor();
    expect(await page.evaluate(() => performance.timeOrigin)).toBe(loadTime);
    expect(await page.locator(`.react-flow__node.selected[data-id="${nodes[1]!.id}"]`).count()).toBe(1);
    await page.unroute(`**/api/plans/${planId}`);

    const forceRequests: unknown[] = [];
    page.on('request', (request) => {
      if (new URL(request.url()).pathname === '/api/locks/force-release')
        forceRequests.push(request.postDataJSON());
    });
    await panel.getByRole('button', { name: '强行释放', exact: true }).click();
    const confirm = page.getByTestId('lock-release-confirmation');
    await confirm.waitFor();
    expect(forceRequests).toHaveLength(0);
    expect(await confirm.innerText()).toContain('沙箱外部进程');
    await confirm.getByRole('button', { name: '取消', exact: true }).click();
    expect(forceRequests).toHaveLength(0);
    await panel.getByRole('button', { name: '强行释放', exact: true }).click();
    await confirm.getByTestId('lock-release-confirm-btn').click();
    await panel.getByText('已强行释放资源锁', { exact: true }).waitFor();
    expect(forceRequests).toEqual([
      { bucket: held.bucket, ownerKey: holder.ownerKey, expectedGeneration: holder.generation },
    ]);
    const linkedHolder = panel.getByRole('button', { name: '资源锁定位 / 第一候补节点' });
    await linkedHolder.click();
    await page.locator(`.react-flow__node.selected[data-id="${nodes[0]!.id}"]`).waitFor();
  } finally {
    await context.close();
    client.dispose();
  }
});

it('[PLAN-B22] shows the blueprint alias and replays a running step when opening its conversation', async () => {
  const sb = createTestSandbox({ channel: 'test', fakeEngines: true });
  sandboxes.push(sb);
  const fixture = sb.createPlainDir('flow-stream', {
    'node_modules/stream.mjs': `
      import { existsSync, writeFileSync } from 'node:fs';
      import { fileURLToPath } from 'node:url';
      if (process.argv.includes('--version')) {
        console.log('agy 1.2.0');
      } else if (process.argv.includes('models')) {
        console.log('gemini-2.5-pro');
      } else {
        const marker = (name) => fileURLToPath(new URL('../' + name, import.meta.url));
        const waitFor = async (name) => {
          while (!existsSync(marker(name))) await new Promise((resolve) => setTimeout(resolve, 25));
        };
        const emit = (text) => console.log(JSON.stringify({
          type: 'assistant',
          timestamp_ms: Date.now(),
          message: { content: [{ type: 'text', text }] },
        }));
        emit('第一条阶段输出。');
        writeFileSync(marker('first-emitted'), '');
        await waitFor('second');
        emit('第二条阶段输出。');
        await waitFor('third');
        emit('第三条阶段输出。');
        await waitFor('finish');
        console.log(JSON.stringify({ type: 'result', subtype: 'success', result: '验收完成' }));
      }
    `,
    'agy.cmd': '@echo off\nnode "%~dp0node_modules/stream.mjs" %*\n',
    agy: '#!/bin/sh\nexec node "$(dirname "$0")/node_modules/stream.mjs" "$@"\n',
  });
  const engineBin = join(fixture, process.platform === 'win32' ? 'agy.cmd' : 'agy');
  if (process.platform !== 'win32') chmodSync(engineBin, 0o755);
  const repoDir = await sb.createGitRepo('flow-stream-repo');
  sb.spawnServer({ env: { NAN_AGY_BIN: engineBin } });
  const info = await waitForServer(sb.home);
  const client = new RemoteStudioClient({ baseUrl: `http://${info.host}:${info.port}`, token: info.token });
  const page = await (await getBrowser()).newPage({ viewport: { width: 1440, height: 900 } });
  try {
    const config = await client.getConfigSnapshot();
    if (!config.ok) throw new Error(config.error.message);
    const workspaceId = asWorkspaceId('ws-stream');
    expect(
      await client.putConfig(
        'workspaces',
        'workspaces',
        JSON.stringify({
          schemaVersion: 1,
          workspaces: [{ id: workspaceId, title: '回放验收', rootPath: repoDir, isolation: 'none' }],
        }),
        config.value.workspacesEtag,
      ),
    ).toMatchObject({ ok: true });
    expect(
      await client.putConfig(
        'agents',
        'stream-agent',
        '---\nschemaVersion: 1\nname: 回放验收员\nengine: agy\n---\n验收。\n',
        '*',
      ),
    ).toMatchObject({ ok: true });

    const planId = asPlanId('plan-stream-replay');
    expect(
      await client.dispatch({
        type: 'plan.create',
        planId,
        title: '步骤回放验收',
        goal: '核对实时输出',
        scope: { kind: 'workspace', workspaceId },
      }),
    ).toMatchObject({ ok: true });
    expect(
      await client.dispatch({
        type: 'plan.branch_add',
        planId,
        kind: 'work',
        title: '核对轮次回放',
        inlineFlow: {
          id: 'stream-replay',
          profile: 'lite',
          schemaVersion: 1,
          name: '核对轮次回放',
          nodes: [
            { id: 's', kind: 'start', name: '开始' },
            {
              id: 'step',
              kind: 'task',
              name: '回放实时输出',
              executor: {
                kind: 'agent',
                agentRef: asAgentRef('stream-agent'),
                prompt: { template: '输出验收记录' },
              },
            },
            { id: 'e', kind: 'end', name: '结束' },
          ],
          edges: [
            { from: 's', to: 'step' },
            { from: 'step', to: 'e' },
          ],
        },
      }),
    ).toMatchObject({ ok: true });
    const plan = await client.getPlan(planId);
    const work = plan.ok && plan.value.nodes.find((node) => node.kind === 'work');
    if (!work) throw new Error('未创建验收步骤');
    await page.goto(await mintRedeemUrl(info));
    await page.getByTestId(`sidebar-task-plan-${planId}`).locator('.ns-task-hitarea').click();
    const step = page.locator('.plan-rf-node[data-workflow-step=step]');
    await step.getByText('回放验收员', { exact: true }).waitFor();
    expect(
      await client.dispatch({ type: 'plan.branch_confirm', planId, planNodeIds: [work.id] }),
    ).toMatchObject({ ok: true });
    await expect.poll(() => existsSync(join(fixture, 'first-emitted')), { timeout: 8000 }).toBe(true);
    await step.getByText('第一条阶段输出。', { exact: true }).waitFor();
    writeFileSync(join(fixture, 'second'), '');
    await step.getByText('第一条阶段输出。第二条阶段输出。', { exact: true }).waitFor();

    await step.dblclick();
    expect(await page.getByTestId('work-step-group').count()).toBe(0);
    const transcript = page.getByTestId('node-conversation-modal').getByTestId('chat-messages');
    await transcript.getByText('第一条阶段输出。第二条阶段输出。', { exact: true }).waitFor();
    writeFileSync(join(fixture, 'third'), '');
    await transcript.getByText('第一条阶段输出。第二条阶段输出。第三条阶段输出。', { exact: true }).waitFor();
    const shotDir = join(process.cwd(), '.ns', 'ux-shots', 'plan-flow-review-3103');
    mkdirSync(shotDir, { recursive: true });
    await page.screenshot({ path: join(shotDir, 'step-replay-wide-light.png') });
    await page.keyboard.press('Escape');
    await step.getByText('第一条阶段输出。第二条阶段输出。第三条阶段输出。', { exact: true }).waitFor();
    // [PLAN-B07] [PLAN-B08] A one-step delivery has no step menu, so details need their own way back.
    await page.keyboard.press('Escape');
    writeFileSync(join(fixture, 'finish'), '');
    await page
      .locator('[data-workflow-step][data-flow-kind=end][data-status=completed]')
      .waitFor({ timeout: 10000 });
    await page.locator('.canvas-group').getByRole('button', { name: '详情' }).click();
    const panel = page.getByTestId('node-conversation-modal');
    const delivery = panel.getByTestId('final-delivery');
    await delivery.getByRole('button', { name: '执行细节' }).click();
    await transcript.waitFor();
    expect(await panel.getByRole('button', { name: /切换步骤/ }).count()).toBe(0);
    await panel.getByRole('button', { name: /返回最终交付/ }).click();
    await delivery.waitFor();
  } finally {
    writeFileSync(join(fixture, 'finish'), '');
    client.dispose();
    await page.close();
  }
}, 35000);

it('[PLAN-B11] [WEB-N03] 节点原地改名，搜索定位且保留执行指令', async () => {
  const sb = createTestSandbox({ channel: 'test', fakeEngines: true });
  sandboxes.push(sb);
  sb.spawnServer();
  const info = await waitForServer(sb.home);
  const client = new RemoteStudioClient({
    baseUrl: 'http://' + info.host + ':' + info.port,
    token: info.token,
  });
  const page = await (await getBrowser()).newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(5000);
  const planId = asPlanId('rename-node');
  try {
    expect(
      (
        await client.dispatch({
          type: 'plan.create',
          planId,
          scope: { kind: 'global' },
          title: '改名测试',
          goal: '改名测试',
        })
      ).ok,
    ).toBe(true);
    expect(
      (
        await client.dispatch({
          type: 'plan.branch_add',
          planId,
          kind: 'work',
          title: '初始标题',
          goal: '保留原始指令',
          draft: true,
        })
      ).ok,
    ).toBe(true);
    const plan = await client.getPlan(planId);
    if (!plan.ok) throw Error(plan.error.message);
    const work = plan.value.nodes.find((n) => n.kind === 'work')!;
    await page.goto(await mintRedeemUrl(info), { waitUntil: 'networkidle' });
    const open = page.getByTestId('sidebar-task-plan-' + planId).locator('.ns-task-hitarea');
    await open.click();
    const card = page.getByTestId('plan-node-' + work.id);
    const title = card.locator('.plan-rf-node-title');
    const input = card.getByLabel('节点标题', { exact: true });
    await title.waitFor();
    await page.waitForTimeout(450);
    await title.hover();
    await card.getByRole('button', { name: '编辑节点标题' }).click();
    await input.fill('取消编辑');
    await input.press('Escape');
    await expect.poll(() => title.textContent()).toBe('初始标题');
    await title.click();
    await page.keyboard.press('F2');
    await input.fill('键盘改名');
    await input.press('Enter');
    await card.getByText('键盘改名', { exact: true }).waitFor();
    await title.click({ button: 'right' });
    await page.getByRole('menuitem', { name: '重命名' }).click();
    await input.fill('复核交付内容');
    await input.evaluate((el) => el.blur());
    await card.getByText('复核交付内容', { exact: true }).waitFor();
    await expect
      .poll(async () => {
        const r = await client.getPlanCanvasSidecar(planId);
        return r.ok ? r.value.workOverrides[work.id]?.displayTitle : undefined;
      })
      .toBe('复核交付内容');
    const after = await client.getPlan(planId);
    expect(after.ok && after.value.nodes.find((n) => n.id === work.id)).toMatchObject({
      goal: '保留原始指令',
      title: '初始标题',
      draft: true,
    });
    await page.reload({ waitUntil: 'networkidle' });
    if (!(await card.count())) await open.click();
    await card.getByText('复核交付内容', { exact: true }).waitFor();
    await page.keyboard.press('Shift');
    await page.keyboard.press('Shift');
    await page.getByTestId('command-palette-input').fill('复核交付');
    await page.getByTestId('command-palette').getByText('复核交付内容', { exact: true }).click();
    await expect.poll(() => card.evaluate((el) => el.classList.contains('selected'))).toBe(true);
  } finally {
    client.dispose();
    await page.close();
  }
});
it('[PLAN-B30] [PLAN-B25] 跨档缩放保持实测锚点，刷新恢复正文、分组和拖动位置', async () => {
  const sb = createTestSandbox({ channel: 'test', fakeEngines: true });
  sandboxes.push(sb);
  sb.spawnServer();
  const info = await waitForServer(sb.home);
  const client = new RemoteStudioClient({ baseUrl: `http://${info.host}:${info.port}`, token: info.token });
  const page = await (await getBrowser()).newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(5000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  const planId = asPlanId('zoom-restore');
  try {
    await client.dispatch({
      type: 'plan.create',
      planId,
      scope: { kind: 'global' },
      title: '缩放恢复',
      goal: '检查视野',
    });
    const upload = await client.uploadBlob(
      Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=',
        'base64',
      ),
      'image/png',
    );
    if (!upload.ok) throw Error(upload.error.message);
    for (const title of ['上游', '下游', '甲', '乙']) {
      const result = await client.dispatch({
        type: 'plan.branch_add',
        planId,
        kind: 'work',
        draft: true,
        title: title === '上游' ? '超长任务标题'.repeat(10) : title,
        ...(title === '上游' ? { images: [{ name: '设计稿.png', blob: upload.value }] } : {}),
        goal: '正文'.repeat(150),
      });
      expect(result.ok).toBe(true);
    }
    const plan = await client.getPlan(planId);
    if (!plan.ok) throw Error(plan.error.message);
    const [first, second, ...rest] = plan.value.nodes;
    if (!first || !second) throw Error('缺少节点');
    const groupId = asCanvasGroupId('g1');
    const saved = await client.savePlanCanvasSidecar(planId, {
      schemaVersion: 1,
      materials: [],
      strokes: [],
      viewport: { x: 20, y: 20, zoom: 0.7 },
      workOverrides: {
        [first.id]: { position: { x: 40, y: 40 } },
        [second.id]: { position: { x: 500, y: 40 } },
      },
      groups: [
        {
          id: groupId,
          name: '回归组',
          anchor: { x: 40, y: 400 },
          members: rest.map((node, i) => ({ nodeId: node.id, offset: { x: i * 360, y: 0 } })),
        },
      ],
      groupOverrides: { [groupId]: { collapsed: true } },
    });
    expect(saved.ok).toBe(true);
    await page.goto(await mintRedeemUrl(info), { waitUntil: 'networkidle' });
    await page.getByTestId(`sidebar-task-plan-${planId}`).locator('.ns-task-hitarea').click();
    const card = page.getByTestId(`plan-node-${first.id}`);
    const body = card.locator('.canvas-body-toggle');
    await page
      .locator('[data-testid^="rf__node-canvas-group:"]')
      .getByRole('button', { name: '展开分组' })
      .waitFor();
    // [PLAN-B30] Unconfigured canvases retain actions and text at every scale.
    await page.getByRole('button', { name: '缩小画布' }).click();
    await expect.poll(() => page.getByTestId('canvas-zoom-value').innerText()).toBe('58%');
    expect(await page.getByTestId('canvas-zoom-bar').getAttribute('data-density')).toBe('normal');
    expect(await body.isVisible()).toBe(true);
    await page.getByRole('button', { name: '放大画布' }).click();
    await expect.poll(() => page.getByTestId('canvas-zoom-value').innerText()).toBe('70%');
    await page.getByLabel('外观与主题').click();
    await page.getByTestId('settings-tab-appearance').click();
    const simplify = page.getByRole('switch', { name: '缩小时精简节点信息' });
    expect(await simplify.getAttribute('aria-checked')).toBe('false');
    await simplify.click();
    await expect.poll(() => simplify.getAttribute('aria-checked')).toBe('true');
    await page.getByTestId(`sidebar-task-plan-${planId}`).locator('.ns-task-hitarea').click();
    await card.waitFor();
    // [PLAN-B11] An input attachment remains clickable even when the title is clipped.
    const pin = card.getByRole('button', { name: /切出素材.*附件/ });
    await resizeCard(page, card, -40, 20);
    await pin.click({ timeout: 3000 });
    const dialog = page.getByRole('dialog', { name: '交付文件' });
    await dialog.getByRole('checkbox', { name: '设计稿.png' }).waitFor();
    await dialog.getByLabel('关闭').click();
    await card.getByLabel('调整节点大小').dblclick();
    await expect.poll(() => card.evaluate((el) => (el as HTMLElement).offsetWidth)).toBe(260);
    // [PLAN-B11] Long content grows downwards, keeping the toggle at the upper left.
    const bounds = () =>
      card.evaluate((el) => {
        const box = el.getBoundingClientRect();
        const button = el.querySelector('.canvas-body-toggle')!.getBoundingClientRect();
        return {
          top: box.top,
          height: box.height,
          buttonTop: button.top,
          buttonLeft: button.left,
          topGap: button.top - box.top,
          leftGap: button.left - box.left,
        };
      });
    const initial = await bounds();
    const ports = await cardPorts(card);
    expect(ports.length).toBeGreaterThan(0);
    await body.click();
    await expect.poll(() => body.getAttribute('aria-expanded')).toBe('true');
    await card.locator('.canvas-preview').waitFor();
    await card.getByRole('button', { name: '设计稿.png' }).waitFor();
    const expanded = await bounds();
    expect(await cardPorts(card)).toEqual(ports);
    expect(expanded.top).toBeCloseTo(initial.top, 0);
    expect(expanded.height).toBeGreaterThan(initial.height);
    expect(expanded.buttonTop).toBeCloseTo(initial.buttonTop, 0);
    expect(expanded.buttonLeft).toBeCloseTo(initial.buttonLeft, 0);
    for (const box of [initial, expanded]) {
      expect(box.topGap).toBeGreaterThanOrEqual(0);
      expect(box.topGap).toBeLessThan(14);
      expect(box.leftGap).toBeGreaterThanOrEqual(0);
      expect(box.leftGap).toBeLessThan(14);
    }
    await body.click();
    await expect.poll(bounds).toEqual(initial);
    await body.click();
    await card.locator('.canvas-preview').waitFor();
    const geometry = () =>
      card.evaluate((el) => {
        const viewport = el.closest('.react-flow__viewport')!;
        const matrix = new DOMMatrix(getComputedStyle(viewport).transform);
        const origin = viewport.getBoundingClientRect();
        return [el, ...el.querySelectorAll('.react-flow__handle')].map((item) => {
          const r = item.getBoundingClientRect();
          return [
            // Odd card sizes put centered handles on a half pixel.
            Math.round((2 * (r.left - origin.x)) / matrix.a) / 2,
            Math.round((2 * (r.top - origin.y)) / matrix.a) / 2,
            (item as HTMLElement).offsetWidth,
            (item as HTMLElement).offsetHeight,
          ];
        });
      });
    await expect.poll(() => card.evaluate((el) => (el as HTMLElement).offsetHeight)).toBeGreaterThan(100);
    await resizeCard(page, card, 42, -28);
    const resizedPorts = await cardPorts(card);
    await body.click();
    await expect.poll(() => body.getAttribute('aria-expanded')).toBe('false');
    await expect.poll(() => cardPorts(card)).toEqual(resizedPorts);
    await body.click();
    await card.locator('.canvas-preview').waitFor();
    expect(await cardPorts(card)).toEqual(resizedPorts);
    await resizeCard(page, page.getByRole('group', { name: '回归组' }), 28, 21);
    const before = await geometry();
    expect(before.length).toBeGreaterThan(1);
    for (const [zoom, density] of [
      ['58%', 'compact'],
      ['70%', 'normal'],
      ['84%', 'normal'],
      ['101%', 'detail'],
    ] as const) {
      await page.getByRole('button', { name: zoom === '58%' ? '缩小画布' : '放大画布' }).click();
      await expect.poll(() => page.getByTestId('canvas-zoom-value').innerText()).toBe(zoom);
      await expect.poll(() => page.getByTestId('canvas-zoom-bar').getAttribute('data-density')).toBe(density);
      expect(await geometry()).toEqual(before);
      expect(await body.getAttribute('aria-expanded')).toBe('true');
      if (density === 'compact') {
        await pin.click({ timeout: 3000 });
        await dialog.getByLabel('关闭').click();
        const compactVisual = await card.evaluate((el) => {
          const head = el.querySelector('.plan-node-head-row');
          return {
            outerBg: getComputedStyle(el).backgroundColor,
            faceHeight: head ? Math.round(Number.parseFloat(getComputedStyle(head, '::before').height)) : 0,
            outerHeight: (el as HTMLElement).offsetHeight,
          };
        });
        expect(compactVisual.outerBg).toBe('rgba(0, 0, 0, 0)');
        expect(compactVisual.faceHeight).toBeGreaterThanOrEqual(40);
        expect(compactVisual.faceHeight).toBeLessThanOrEqual(52);
        expect(compactVisual.outerHeight).toBeGreaterThan(100);
      }
    }
    for (const zoom of ['84%', '70%']) {
      await page.locator('.plan-zoom-btn').first().click();
      await expect.poll(() => page.getByTestId('canvas-zoom-value').innerText()).toBe(zoom);
    }
    const box = (await card.boundingBox())!;
    await page.mouse.move(box.x + 70, box.y + 18);
    await page.mouse.down();
    await page.mouse.move(box.x + 120, box.y + 78, { steps: 10 });
    await page.mouse.up();
    const moved = await geometry();
    expect(moved[0]![0]).toBeGreaterThan(before[0]![0]! + 30);
    await page.getByLabel('分组更多').click();
    await page.getByText('重命名', { exact: true }).click();
    await page.getByLabel('分组名称').fill('复核组');
    await page.keyboard.press('Enter');
    await expect
      .poll(async () => {
        const result = await client.getPlanCanvasSidecar(planId);
        if (!result.ok) return undefined;
        return result.value;
      })
      .toMatchObject({ groups: [{ name: '复核组' }], workOverrides: { [first.id]: { bodyExpanded: true } } });
    await page.reload({ waitUntil: 'networkidle' });
    if (!(await card.count()))
      await page.getByTestId(`sidebar-task-plan-${planId}`).locator('.ns-task-hitarea').click();
    await page.getByRole('group', { name: '复核组' }).waitFor();
    await expect
      .poll(() =>
        page.getByRole('group', { name: '复核组' }).evaluate((el) => (el as HTMLElement).offsetWidth),
      )
      .toBe(340);
    await expect.poll(() => body.getAttribute('aria-expanded')).toBe('true');
    await expect.poll(geometry).toEqual(moved);
    await page.getByLabel('展开分组').click();
    await page.getByLabel('折叠分组').waitFor();
    await page.getByLabel('折叠分组').click();
    await page.getByLabel('展开分组').waitFor();
    expect(errors).toEqual([]);
  } finally {
    client.dispose();
    await page.close();
  }
});

it('[PLAN-B25] [PLAN-B30] 低倍率异常分组名称命中与放大定位及成员增删解散回归', async () => {
  const sb = createTestSandbox({ channel: 'test', fakeEngines: true });
  sandboxes.push(sb);
  sb.spawnServer();
  const info = await waitForServer(sb.home);
  const client = new RemoteStudioClient({ baseUrl: `http://${info.host}:${info.port}`, token: info.token });
  const page = await (await getBrowser()).newPage({ viewport: { width: 390, height: 844 } });
  page.setDefaultTimeout(5000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  const planId = asPlanId('group-hit-edit');
  try {
    await client.dispatch({
      type: 'plan.create',
      planId,
      scope: { kind: 'global' },
      title: '异常组回归',
      goal: '检查低倍率组名命中与成员编辑',
    });
    for (const title of ['候选甲', '候选乙']) {
      const result = await client.dispatch({
        type: 'plan.branch_add',
        planId,
        kind: 'work',
        draft: true,
        title,
        goal: '候选成员',
      });
      expect(result.ok).toBe(true);
    }
    const waitAdded = await client.dispatch({
      type: 'plan.branch_add',
      planId,
      kind: 'wait',
      draft: false,
      title: '待输入节点',
      waitReason: '等待人工补充',
      blocks: [],
    });
    expect(waitAdded.ok).toBe(true);
    const memberAdded = await client.dispatch({
      type: 'plan.branch_add',
      planId,
      kind: 'work',
      draft: true,
      title: '组内工作',
      goal: '组内任务',
    });
    expect(memberAdded.ok).toBe(true);

    const plan = await client.getPlan(planId);
    if (!plan.ok) throw Error(plan.error.message);
    const [candA, candB, waitNode, memberNode] = plan.value.nodes;
    if (!candA || !candB || !waitNode || !memberNode) throw Error('缺少节点');
    const groupId = asCanvasGroupId('g-alert');
    const saveViewport = async (zoom: number) => {
      const res = await client.savePlanCanvasSidecar(planId, {
        schemaVersion: 1,
        materials: [],
        strokes: [],
        viewport: { x: 40, y: 120, zoom },
        workOverrides: {
          [candA.id]: { position: { x: 40, y: 40 } },
          [candB.id]: { position: { x: 420, y: 40 } },
        },
        groups: [
          {
            id: groupId,
            name: '异常组',
            anchor: { x: 40, y: 220 },
            members: [
              { nodeId: waitNode.id, offset: { x: 0, y: 0 } },
              { nodeId: memberNode.id, offset: { x: 340, y: 0 } },
            ],
          },
        ],
        groupOverrides: { [groupId]: { collapsed: true } },
      });
      expect(res.ok).toBe(true);
    };

    const assertGroupNameHitAndZoom = async (maxZoomPercent: number, checkAlertTarget: boolean) => {
      await expect
        .poll(async () => Number.parseInt(await page.getByTestId('canvas-zoom-value').innerText(), 10))
        .toBeLessThanOrEqual(maxZoomPercent);
      const groupName = page.locator('.canvas-group .group-name');
      const alertBtn = page.locator('.canvas-group .group-alert');
      await groupName.waitFor();
      expect(
        await groupName.evaluate((el) => {
          const range = document.createRange();
          range.selectNodeContents(el);
          return Math.abs(range.getBoundingClientRect().left - el.getBoundingClientRect().left);
        }),
      ).toBeLessThan(2);
      await alertBtn.waitFor();
      const hitCheck = await page.evaluate(() => {
        const nameEl = document.querySelector('.canvas-group .group-name') as HTMLElement | null;
        const alertEl = document.querySelector('.canvas-group .group-alert') as HTMLElement | null;
        const expandEl = document.querySelector(
          '.canvas-group button[aria-label="展开分组"]',
        ) as HTMLElement | null;
        const moreEl = document.querySelector(
          '.canvas-group button[aria-label="分组更多"]',
        ) as HTMLElement | null;
        if (!nameEl || !alertEl || !expandEl || !moreEl) return null;
        const centerOf = (el: HTMLElement) => {
          const r = el.getBoundingClientRect();
          return { x: r.left + r.width / 2, y: r.top + r.height / 2, width: r.width, height: r.height };
        };
        const n = centerOf(nameEl);
        const a = centerOf(alertEl);
        const e = centerOf(expandEl);
        const m = centerOf(moreEl);
        const hitName = document.elementFromPoint(n.x, n.y);
        const hitAlert = document.elementFromPoint(a.x, a.y);
        const hitExpand = document.elementFromPoint(e.x, e.y);
        const hitMore = document.elementFromPoint(m.x, m.y);
        const alertAfterHeight = Number.parseFloat(getComputedStyle(alertEl, '::after').height);
        const viewport = alertEl.closest('.react-flow__viewport');
        const scale = viewport ? new DOMMatrix(getComputedStyle(viewport).transform).a : 1;
        return {
          nameCenter: { x: n.x, y: n.y },
          nameHitsSelf: hitName === nameEl || nameEl.contains(hitName),
          alertHitsSelf: hitAlert === alertEl || alertEl.contains(hitAlert),
          expandHitsSelf: hitExpand === expandEl || expandEl.contains(hitExpand),
          moreHitsSelf: hitMore === moreEl || moreEl.contains(hitMore),
          alertHitScreenHeight: alertAfterHeight * scale,
          alertScreenWidth: a.width,
        };
      });
      expect(hitCheck).not.toBeNull();
      expect(hitCheck!.nameHitsSelf).toBe(true);
      expect(hitCheck!.alertHitsSelf).toBe(true);
      expect(hitCheck!.expandHitsSelf).toBe(true);
      expect(hitCheck!.moreHitsSelf).toBe(true);
      if (checkAlertTarget) {
        expect(hitCheck!.alertHitScreenHeight).toBeGreaterThanOrEqual(36);
        expect(hitCheck!.alertScreenWidth).toBeGreaterThanOrEqual(36);
      }
      await page.mouse.click(hitCheck!.nameCenter.x, hitCheck!.nameCenter.y);
      await expect.poll(() => page.getByTestId('canvas-zoom-value').innerText()).toBe('94%');
      await expect
        .poll(() =>
          page
            .locator('[data-testid^="rf__node-canvas-group:"]')
            .getByRole('button', { name: '展开分组' })
            .isVisible(),
        )
        .toBe(true);
    };

    const openPlanOnMobile = async () => {
      if (await page.locator('.canvas-group .group-name').count()) return;
      const taskRow = page.getByTestId(`sidebar-task-plan-${planId}`);
      if (!(await taskRow.isVisible())) {
        await page.getByRole('button', { name: '任务列表' }).click();
      }
      await taskRow.locator('.ns-task-hitarea').click();
    };

    await saveViewport(0.58);
    await page.goto(await mintRedeemUrl(info), { waitUntil: 'networkidle' });
    await openPlanOnMobile();
    await expect.poll(() => page.getByTestId('canvas-zoom-value').innerText()).toBe('58%');
    await assertGroupNameHitAndZoom(58, true);

    for (let i = 0; i < 7; i += 1) {
      await page.getByRole('button', { name: '缩小画布' }).click();
      await page.waitForTimeout(180);
    }
    await assertGroupNameHitAndZoom(29, false);

    // Complete group member add / remove / dissolve interactive regression
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.getByLabel('分组更多').click();
    await page.getByRole('button', { name: '添加成员', exact: true }).click();
    await page.getByRole('button', { name: '候选甲', exact: true }).click();
    await expect
      .poll(async () => {
        const res = await client.getPlanCanvasSidecar(planId);
        return res.ok ? res.value.groups?.[0]?.members.map((m) => m.nodeId) : undefined;
      })
      .toEqual([waitNode.id, memberNode.id, candA.id]);

    await page.getByLabel('分组更多').click();
    await page.getByRole('button', { name: '移出分组 · 候选甲', exact: true }).click();
    await expect
      .poll(async () => {
        const res = await client.getPlanCanvasSidecar(planId);
        return res.ok ? res.value.groups?.[0]?.members.map((m) => m.nodeId) : undefined;
      })
      .toEqual([waitNode.id, memberNode.id]);
    await expect.poll(() => page.getByTestId(`plan-node-${candA.id}`).isVisible()).toBe(true);

    await page.getByLabel('分组更多').click();
    await page.getByRole('button', { name: '解散分组', exact: true }).click();
    await expect
      .poll(async () => {
        const res = await client.getPlanCanvasSidecar(planId);
        return res.ok ? res.value.groups : undefined;
      })
      .toEqual([]);
    await expect.poll(() => page.getByRole('group', { name: '异常组' }).count()).toBe(0);
    await expect.poll(() => page.getByTestId(`plan-node-${waitNode.id}`).isVisible()).toBe(true);
    await expect.poll(() => page.getByTestId(`plan-node-${memberNode.id}`).isVisible()).toBe(true);
    expect(errors).toEqual([]);
  } finally {
    client.dispose();
    await page.close();
  }
}, 40000);

it('[PLAN-R06] 等待补充信息的接力可取消删除、重试并在确认后单独移除', async () => {
  const sb = createTestSandbox({ channel: 'test', fakeEngines: true });
  sandboxes.push(sb);
  const prompt = '请确认本轮交付范围';
  const options = [
    { label: '全部', value: 'all' },
    { label: '部分', value: 'some' },
  ];
  const reply = JSON.stringify({ summary: prompt, steps: [{ kind: 'request_human', prompt, options }] });
  sb.spawnServer({ env: { NAN_CODEX_BIN: codexReplyFixture(sb, ['```json', reply, '```'].join('\n')) } });
  const info = await waitForServer(sb.home);
  const client = new RemoteStudioClient({
    baseUrl: 'http://' + info.host + ':' + info.port,
    token: info.token,
  });
  const planId = asPlanId('relay-clarification');
  const read = async () => {
    const plan = await client.getPlan(planId);
    if (!plan.ok) throw Error(plan.error.message);
    return plan.value;
  };
  const page = await (await getBrowser()).newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(6000);
  try {
    const workspaceId = asWorkspaceId('relay-test');
    const rootPath = await sb.createGitRepo(workspaceId);
    const config = await client.getConfigSnapshot();
    if (!config.ok) throw Error(config.error.message);
    const settings = await client.putConfig(
      'settings',
      'settings',
      JSON.stringify({ ...config.value.settings, assistant: { engine: 'codex' } }),
      config.value.settingsEtag,
    );
    expect(settings.ok).toBe(true);
    const saved = await client.putConfig(
      'workspaces',
      'workspaces',
      JSON.stringify({
        schemaVersion: 1,
        workspaces: [{ id: workspaceId, title: '接力验证', rootPath, isolation: 'serial' }],
      }),
      config.value.workspacesEtag,
    );
    expect(saved.ok).toBe(true);
    expect(
      (
        await client.dispatch({
          type: 'plan.create',
          planId,
          scope: { kind: 'workspace', workspaceId },
          title: '等待补充',
          goal: '接力',
        })
      ).ok,
    ).toBe(true);
    expect(
      (
        await client.dispatch({
          type: 'plan.branch_add',
          planId,
          kind: 'work',
          title: '检查交付',
          goal: '检查交付',
          draft: false,
          includeGate: false,
          relay: { prompt: '检查后续需求' },
        })
      ).ok,
    ).toBe(true);
    await expect
      .poll(
        async () => {
          const node = (await read()).nodes.find((n) => n.relay);
          return node?.status === 'failed' ? node.deliverySummary : node?.status;
        },
        { timeout: 12000 },
      )
      .toBe('awaiting_approval');
    const relay = (await read()).nodes.find((n) => n.relay)!;
    const entry = new URL(await mintRedeemUrl(info));
    entry.searchParams.set('next', '/?view=work&plan=' + planId);
    await page.goto(entry.href, { waitUntil: 'networkidle' });
    const card = page.getByTestId('plan-node-' + relay.id);
    const dialog = page.getByRole('dialog', { name: '确认删除接力？' });
    await card.click({ button: 'right' });
    await page.getByRole('menuitem', { name: '删除接力' }).click();
    await dialog.getByText(/请确认本轮交付范围/).waitFor();
    await dialog.getByText('取消').click();
    expect((await read()).nodes).toContainEqual(relay);
    await card.click();
    await page.keyboard.press('Backspace');
    await dialog.waitFor();
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden' });
    await card.dblclick();
    await page.getByTestId('planner-node-drawer').locator('summary[aria-label="更多"]').click();
    await page.getByTestId('planner-node-drawer').getByRole('button', { name: '删除接力' }).click();
    const confirm = dialog.getByRole('button', { name: '停止并删除' });
    await page.route(
      '**/api/commands',
      (route) =>
        route.fulfill({
          status: 409,
          json: { code: 'INVALID_STATE_TRANSITION', message: '请先处理引用' },
        }),
      { times: 1 },
    );
    await confirm.click();
    await dialog.getByText('请先处理引用').waitFor();
    await confirm.click();
    await card.waitFor({ state: 'detached' });
    await page.getByTestId('planner-node-drawer').waitFor({ state: 'hidden' });
    await page.reload({ waitUntil: 'networkidle' });
    await page.getByTestId('plan-node-' + relay.relay!.source).waitFor();
    expect(await card.count()).toBe(0);
    expect((await read()).nodes).toMatchObject([{ id: relay.relay!.source, status: 'completed' }]);
  } finally {
    await page.close();
    client.dispose();
  }
});

it('[PLAN-R01] [PLAN-R05] [PLAN-R06] [PLAN-R08] [PLAN-F01] [PLAN-F03] relay canvas configures one pending planner and restores the original edge', async () => {
  const sb = createTestSandbox({ channel: 'test', fakeEngines: true });
  sandboxes.push(sb);
  const dir = join(sb.home, 'config', 'assets', 'prompts');
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, 'check-relay.md'),
    '---\nschemaVersion: 1\nname: 核验接力\nkind: prompt\n---\n检查{{:内容}}',
  );
  sb.spawnServer();
  const info = await waitForServer(sb.home);
  const client = new RemoteStudioClient({
    baseUrl: 'http://' + info.host + ':' + info.port,
    token: info.token,
  });
  const planId = asPlanId('relay-canvas');
  expect(
    (
      await client.dispatch({
        type: 'plan.create',
        planId,
        scope: { kind: 'global' },
        title: '接力验收',
        goal: '接力验收',
      })
    ).ok,
  ).toBe(true);
  expect(
    (await client.dispatch({ type: 'plan.branch_add', planId, kind: 'work', title: '检查交付', draft: true }))
      .ok,
  ).toBe(true);
  const ctx = await (await getBrowser()).newContext({ viewport: { width: 1440, height: 900 } });
  try {
    const page = await ctx.newPage();
    page.setDefaultTimeout(6500);
    const entry = new URL(await mintRedeemUrl(info));
    entry.searchParams.set('next', '/?view=work&plan=' + planId);
    await page.goto(entry.href, { waitUntil: 'networkidle' });
    const sourceCard = page
      .locator('[data-plan-node-id][data-draft="true"]')
      .filter({ hasText: '检查交付' })
      .first();
    await sourceCard.click();
    await sourceCard.locator('.plan-rf-node-title').click({ button: 'right' });
    await page.getByRole('menuitem', { name: '配置接力' }).click();
    const modal = page.getByTestId('relay-editor');
    await modal.locator('textarea').fill('整理报告并生成后续工作');
    await modal.getByText('保存接力').click();
    await page
      .locator('[data-kind="planner"]')
      .getByText(/待触发/)
      .first()
      .waitFor();
    // [PLAN-B07] Edit the untriggered relay itself, without opening branch chat.
    await page.locator('[data-kind="planner"]').first().dblclick();
    const details = page.getByTestId('planner-details');
    await details.waitFor();
    expect(await page.getByTestId('drawer-assistant-panel').count()).toBe(0);
    expect(await details.locator('textarea').inputValue()).toBe('整理报告并生成后续工作');
    const removal = page.getByRole('dialog', { name: '确认删除接力？' });
    await details.locator('summary[aria-label="更多"]').click();
    await details.getByRole('button', { name: '删除接力' }).click();
    await removal.getByText('取消').click();
    expect(await details.locator('select').count()).toBe(0);
    const mode = details.getByRole('group', { name: '执行方式' });
    const help = details.getByRole('button', { name: '执行方式说明' });
    await help.focus();
    await details.getByRole('tooltip').waitFor();
    await mode.getByRole('button', { name: '自动执行' }).click();
    expect(await mode.getByRole('button', { name: '自动执行' }).getAttribute('aria-pressed')).toBe('true');
    await mode.getByRole('button', { name: '生成草稿' }).click();
    expect(await details.locator('input[type=checkbox]').count()).toBe(0);
    await page.getByTestId('plan-modal-close-btn').click();
    const pendingRelay = page.locator('[data-kind="planner"]').first();
    await pendingRelay.getByRole('button', { name: '管理输入引用' }).click();
    const refs = page.getByTestId('node-references');
    await refs.getByRole('button', { name: '移除引用' }).click();
    await refs.getByRole('button', { name: '撤销上次引用修改' }).click();
    await refs.getByRole('button', { name: '移除引用' }).waitFor();
    await page.keyboard.press('Escape');
    await pendingRelay.dblclick();
    const instruction = details.locator('textarea');
    await instruction.fill('先看清单，');
    const baseHeight = await instruction.evaluate((el) => el.clientHeight);
    expect(
      await instruction.evaluate((el) => [getComputedStyle(el).outlineStyle, getComputedStyle(el).resize]),
    ).toEqual(['none', 'none']);
    await instruction.fill('内容\n'.repeat(25));
    expect(await instruction.evaluate((el) => el.clientHeight)).toBeGreaterThan(baseHeight);
    expect(await instruction.evaluate((el) => el.clientHeight <= innerHeight * 0.4 + 1)).toBe(true);
    await instruction.fill('先看清单，。');
    await instruction.evaluate((el) => (el as HTMLTextAreaElement).setSelectionRange(5, 5));
    await details.getByRole('button', { name: '＋ 提示词' }).click();
    await page.getByTestId('prompt-pick-check-relay').click();
    await page.getByTestId('prompt-arg-input-0').fill('交付');
    await page.getByTestId('prompt-insert-confirm-btn').click();
    const pill = details.locator('.nan-capsule-pill');
    await pill.waitFor();
    await page.keyboard.insertText('再验收');
    expect(await details.locator('.nan-capsule-editor').innerText()).toMatch(/再验收。$/);
    await pill.locator('.nan-capsule-pill-text').click();
    await page.getByTestId('prompt-arg-input-0').fill('截图');
    await page.getByTestId('prompt-insert-confirm-btn').click();
    await details.getByRole('button', { name: '保存修改', exact: true }).click();
    await details.getByText(/已保存 · 等待触发/).waitFor();
    await page.getByTestId('plan-modal-close-btn').click();
    await page.locator('[data-kind="planner"]').first().dblclick();
    await pill.waitFor();
    expect(await pill.getAttribute('data-token-raw')).toContain('截图');
    expect(await pendingRelay.innerText()).not.toContain('{{prompt:');
    if (process.env['R14_SHOTS'])
      await page.screenshot({ path: join(process.env['R14_SHOTS'], 'capsule.png') });
    await pill.locator('.nan-capsule-pill-del').click();
    expect(await details.locator('textarea').inputValue()).toBe('先看清单，再验收。');
    await details.locator('textarea').fill('整理报告和清单');
    await page.keyboard.press('Delete');
    expect(await removal.count()).toBe(0);
    await details.getByRole('button', { name: '保存修改', exact: true }).click();
    await details.getByText(/已保存 · 等待触发/).waitFor();
    expect(await details.locator('textarea').inputValue()).toBe('整理报告和清单');
    await page.getByTestId('plan-modal-close-btn').click();
    await details.waitFor({ state: 'hidden' });
    await page
      .locator('[data-kind="planner"]')
      .getByText(/整理报告和清单/)
      .waitFor({ timeout: 4000 });
    if (process.env['RELAY_SHOT']) await page.screenshot({ path: process.env['RELAY_SHOT'] });
    const state = await client.getPlan(planId);
    if (!state.ok) throw Error(state.error.message);
    expect(state.value.nodes.filter((n) => n.relay)).toHaveLength(1);
    const relayCard = page.locator('[data-kind="planner"]').first();
    await relayCard.click();
    await page.keyboard.press('Delete');
    await removal.waitFor();
    await page.keyboard.press('Escape');
    await removal.waitFor({ state: 'hidden' });
    await relayCard.click({ button: 'right' });
    await page.getByRole('menuitem', { name: '删除接力' }).click();
    await removal.getByText('取消').click();
    await relayCard.click({ button: 'right' });
    await page.getByText('编辑接力', { exact: true }).click();
    expect(await modal.locator('textarea').inputValue()).toBe('整理报告和清单');
    await modal.getByText('关闭接力').click();
    await removal.getByText(/检查交付/).waitFor();
    await removal.getByRole('button', { name: '确认删除' }).click();
    await page.locator('[data-kind="planner"]').first().waitFor({ state: 'detached' });
    const owner = state.value.nodes.find((n) => n.relay)!;
    const uploaded = await client.uploadBlob(new TextEncoder().encode('本轮复验记录'), 'text/plain');
    if (!uploaded.ok) throw Error(uploaded.error.message);
    const report = uploaded.value;
    const drawing = await client.uploadBlob(
      new TextEncoder().encode(
        '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"><circle cx="10" cy="10" r="8"/></svg>',
      ),
      'application/octet-stream',
    );
    if (!drawing.ok) throw Error(drawing.error.message);
    const png = await client.uploadBlob(
      Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
        'base64',
      ),
      'image/png',
    );
    if (!png.ok) throw Error(png.error.message);
    await page.route('**/api/plans/' + planId + '/canvas-summary', async (route) => {
      const res = await route.fetch();
      const summary = await res.json();
      const nested = { ...owner, id: 'inner', title: '复验接力', status: 'waiting', relayOwner: owner.id };
      const entries = [
        {
          ...owner,
          status: 'waiting',
          artifactRefs: ['report.txt', 'art/01.svg', 'art/02.png'].map((path) => ({
            nodeId: 'local',
            blob: path.endsWith('.svg') ? drawing.value : path.endsWith('.png') ? png.value : report,
            path,
            deliveryRound: 2,
          })),
          previousDeliveries: [{ round: 1, files: [{ nodeId: 'local', blob: report, path: 'old.txt' }] }],
        },
        {
          id: 'first-task',
          title: '上棒任务',
          kind: 'work',
          status: 'failed',
          draft: false,
          relayOwner: owner.id,
        },
        { ...nested, relay: { source: owner.id, settings: { prompt: '复验' } } },
        {
          id: 'leaf',
          title: '修复任务',
          status: 'failed',
          kind: 'work',
          draft: false,
          relayOwner: nested.id,
        },
      ].map((n) => ({ ...n, detailVersion: '-', pendingProposal: false }));
      await route.fulfill({
        json: {
          ...summary,
          edges: [
            ...summary.edges,
            {
              edgeId: 'round-link',
              edgeKind: 'branch',
              from: { kind: 'node', id: owner.id },
              to: { kind: 'node', id: 'inner' },
              family: 'dependency',
              pattern: 'dashed',
              count: 1,
            },
          ],
          nodeIndex: [...summary.nodeIndex, ...entries],
          cards: [...summary.cards, ...entries],
        },
      });
    });
    await page.reload();
    const card = page.getByTestId('plan-node-' + owner.id);
    const toggle = card.getByRole('button', { name: /展开.*待处理/ });
    await toggle.waitFor();
    expect(await page.getByTestId('plan-node-inner').count()).toBe(1);
    expect(await page.getByTestId('plan-node-first-task').count()).toBe(0);
    // [PLAN-B11] Pin has its own hit area on narrow cards. Clicking a file targets its round.
    const clip = card.getByRole('button', { name: /切出素材.*附件/ });
    const picker = page.getByRole('dialog', { name: '交付文件' });
    await page.waitForTimeout(400);
    await resizeCard(page, card, -24, 30);
    expect(await card.locator('.canvas-file-tray').count()).toBe(0);
    await clip.click();
    await picker.getByText('已选 0 / 3').waitFor();
    await picker.getByLabel('关闭').click();
    const ports = await cardPorts(card);
    await card.getByRole('button', { name: '步骤摘要' }).click();
    await card.getByRole('button', { name: '隐藏步骤' }).waitFor();
    expect(await card.locator('.canvas-file-tray').count()).toBe(0);
    expect(await clip.isVisible()).toBe(true);
    await toggle.click();
    await page.getByTestId('plan-node-first-task').waitFor();
    expect(await card.locator('.canvas-file-tray').count()).toBe(0);
    const next = page.getByTestId('plan-node-inner');
    await next.getByRole('button', { name: /展开.*待处理/ }).click();
    await page.getByTestId('plan-node-leaf').waitFor();
    await expect
      .poll(async () => {
        const a = await card.boundingBox();
        const b = await next.boundingBox();
        return a && b && b.x >= a.x + a.width;
      })
      .toBe(true);
    await card.getByRole('button', { name: /收起.*待处理/ }).click();
    await page.getByTestId('plan-node-first-task').waitFor({ state: 'detached' });
    await page.getByTestId('plan-node-leaf').waitFor();
    await card.getByRole('button', { name: '步骤摘要' }).waitFor();
    expect(await clip.isVisible()).toBe(true);
    expect(await cardPorts(card)).toEqual(ports);
    await card.getByText('⚡ 接力规划').click({ button: 'right' });
    expect(await page.getByRole('menuitem', { name: /交付文件/ }).count()).toBe(0);
    await page.getByRole('menuitem', { name: '切出素材' }).hover();
    await page.getByRole('menuitem', { name: '交付文件（4）' }).click();
    const files = page.getByRole('dialog', { name: '交付文件' });
    const save = files.getByRole('button', { name: '转为素材', exact: true });
    expect(await save.isDisabled()).toBe(true);
    const separate = files.getByRole('button', { name: '分别生成' });
    expect(await separate.count()).toBe(0);
    const round = files.getByRole('combobox');
    await round.selectOption('1');
    expect(await files.getByRole('checkbox', { name: 'old.txt' }).isChecked()).toBe(true);
    expect(await separate.count()).toBe(0);
    await round.selectOption('0');
    await files.getByRole('checkbox', { name: '全选' }).check();
    await files.getByRole('checkbox', { name: 'art/02.png' }).uncheck();
    await files.getByText('已选 2 / 3').waitFor();
    await files.getByText('将生成 1 份素材').waitFor();
    await separate.click();
    await files.getByText('将生成 2 份素材').waitFor();
    if (process.env['DELIVERY_SHOT']) await files.screenshot({ path: process.env['DELIVERY_SHOT'] });
    await files.getByRole('button', { name: '合为一份' }).click();
    const row = files.locator('.delivery-file').filter({ hasText: 'report.txt' });
    await row.getByRole('button', { name: '预览' }).click();
    await files.getByText('本轮复验记录').waitFor();
    const downloading = page.waitForEvent('download');
    await row.getByRole('button', { name: '下载' }).click();
    expect((await downloading).suggestedFilename()).toBe('report.txt');
    await save.click();
    await files.waitFor({ state: 'detached' });
    await page
      .getByText(/· 2 个文件/)
      .first()
      .waitFor();
    // [PLAN-B03] The current summary predates extraction. Each attachment needs its own origin immediately.
    await page.getByTestId('viewport-menu-btn').click();
    await page.getByRole('button', { name: '显示全部引用' }).click();
    const origins = page.locator('g[data-edge-kind="origin"]');
    await expect.poll(() => origins.count()).toBe(1);
    await page.locator('.bb-material-body').dblclick();
    const preview = page.getByRole('dialog', { name: '文件' });
    const tree = preview.getByRole('navigation', { name: '文件列表' });
    await tree.waitFor();
    expect(await tree.evaluate((el) => el.clientWidth / el.parentElement!.clientWidth)).toBeLessThan(0.2);
    expect(await preview.locator('input[type=range]').count()).toBe(0);
    await tree.getByRole('button', { name: '01.svg' }).click();
    await expect
      .poll(() => preview.locator('article img').evaluate((el: HTMLImageElement) => el.naturalWidth))
      .toBe(20);
    if (process.env['MULTI_PREVIEW_SHOT'])
      await preview.screenshot({ path: process.env['MULTI_PREVIEW_SHOT'] });
    await page.setViewportSize({ width: 390, height: 844 });
    const filePicker = preview.getByRole('combobox', { name: '切换预览文件' });
    await filePicker.waitFor();
    expect(await tree.isVisible()).toBe(false);
    expect(await filePicker.locator('option:checked').textContent()).toBe('art/01.svg');
    await filePicker.selectOption({ label: 'report.txt' });
    await preview.getByText('本轮复验记录').waitFor();
    await page.setViewportSize({ width: 1440, height: 900 });
    await tree.waitFor();
    expect(await tree.getByRole('button', { name: 'report.txt' }).getAttribute('aria-pressed')).toBe('true');
    await preview.getByRole('button', { name: '关闭' }).click();
    await card.getByText('⚡ 接力规划').click({ button: 'right' });
    await page.getByRole('menuitem', { name: '切出素材' }).hover();
    await page.getByRole('menuitem', { name: '交付文件（4）' }).click();
    await files.getByRole('checkbox', { name: '全选' }).check();
    await separate.click();
    await files.getByText('将生成 3 份素材').waitFor();
    await files.getByRole('button', { name: '转为素材并创建工作' }).click();
    await files.waitFor({ state: 'detached' });
    await page.getByTestId('qc-item-assistant').click();
    await page.getByTestId('qc-review-chips').getByText('图片', { exact: true }).waitFor();
    expect(await page.locator('.qc-review-chip-title').allTextContents()).toEqual([
      'report.txt',
      'art/01.svg',
      'art/02.png',
    ]);
    expect(await page.locator('.qc-review-chip-kind').allTextContents()).toEqual(['文件', '文件', '图片']);
    await page.locator('.qc-close-btn').click();
    const materials = page.locator('.bb-material');
    await expect.poll(() => materials.count()).toBe(4);
    await expect.poll(() => origins.count()).toBe(4);
    const savedCount = async () => {
      const res = await client.getPlanCanvasSidecar(planId);
      return res.ok ? res.value.materials.length : undefined;
    };
    await expect.poll(savedCount, { timeout: 5000 }).toBe(4);
    expect(await origins.count()).toBe(4);
    const boxes = await materials.evaluateAll((cards) =>
      cards.map((el) => el.getBoundingClientRect().toJSON()),
    );
    for (const [i, box] of boxes.entries())
      for (const other of boxes.slice(i + 1)) {
        expect(
          box.right <= other.left ||
            other.right <= box.left ||
            box.bottom <= other.top ||
            other.bottom <= box.top,
        ).toBe(true);
      }
    await page.keyboard.press('Control+z');
    await expect.poll(() => materials.count()).toBe(1);
    await expect.poll(() => origins.count()).toBe(1);
    expect(await materials.innerText()).toContain('2 个文件');
    await expect.poll(savedCount, { timeout: 5000 }).toBe(1);
  } finally {
    client.dispose();
    await ctx.close();
  }
}, 40000);

it('[PLAN-X01] [PLAN-X02] [PLAN-X03] portable plan exports and drops a fresh share or frozen report', async () => {
  const sb = createTestSandbox({ channel: 'test', fakeEngines: true });
  sandboxes.push(sb);
  sb.spawnServer();
  const info = await waitForServer(sb.home);
  const client = new RemoteStudioClient({
    baseUrl: 'http://' + info.host + ':' + info.port,
    token: info.token,
  });
  const planId = asPlanId('portable-test');
  const image = await client.uploadBlob(
    Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIW2P4//8/AwAI/AL+KDvEfgAAAABJRU5ErkJggg==',
      'base64',
    ),
    'image/png',
  );
  if (!image.ok) throw Error(image.error.message);
  expect(
    (
      await client.dispatch({
        type: 'plan.create',
        planId,
        scope: { kind: 'global' },
        title: '接力验收',
        goal: '接力验收',
      })
    ).ok,
  ).toBe(true);
  expect(
    (
      await client.dispatch({
        type: 'plan.branch_add',
        planId,
        kind: 'work',
        title: '检查交付',
        sourceRefs: { nodeIds: [], materialIds: [], review: true },
        images: [{ name: '记录.png', blob: image.value }],
        draft: true,
      })
    ).ok,
  ).toBe(true);
  const ctx = await (await getBrowser()).newContext({ viewport: { width: 1440, height: 900 } });
  try {
    const page = await ctx.newPage();
    page.setDefaultTimeout(6500);
    const entry = new URL(await mintRedeemUrl(info));
    entry.searchParams.set('next', '/?view=work&plan=' + planId);
    await page.goto(entry.href, { waitUntil: 'networkidle' });

    const dialog = page.getByRole('dialog', { name: '规划文件' });
    async function download(feedback: boolean) {
      await page.getByTestId('plan-menu-btn').click();
      await page.getByRole('button', { name: '导出规划', exact: true }).click();
      if (feedback) await dialog.getByText('问题反馈', { exact: false }).first().click();
      const wait = page.waitForEvent('download');
      await dialog.getByText('导出文件').click();
      const chunks: Buffer[] = [];
      for await (const chunk of await (await wait).createReadStream()) chunks.push(chunk);
      await dialog.getByText('关闭', { exact: true }).click();
      return Buffer.concat(chunks).toString();
    }
    async function drop(text: string) {
      await page.evaluate((value) => {
        const dataTransfer = new DataTransfer();
        dataTransfer.items.add(new File([value], 'test.nsnapshot'));
        window.dispatchEvent(new DragEvent('drop', { dataTransfer, bubbles: true, cancelable: true }));
      }, text);
      const current = page.url();
      const response = page.waitForResponse((r) => r.url().endsWith('/api/portable'));
      await dialog.getByText('导入并打开').click();
      const res = await response;
      if (!res.ok()) throw Error(await res.text());
      await page.waitForURL((u) => u.href !== current);
      await page.locator('[data-plan-node-id]').first().waitFor();
      return asPlanId(new URL(page.url()).searchParams.get('plan')!);
    }
    const report = await download(true);
    expect(report).not.toContain('检查交付');
    const share = await download(false);
    expect(share).toContain('检查交付');
    expect(share).toContain(image.value.sha256);
    expect(report).not.toContain(image.value.sha256);
    const a = await drop(share);
    const b = await drop(share);
    expect(a).not.toBe(b);
    const copy = await client.getPlan(b);
    expect(copy.ok && copy.value.nodes.some((n) => n.title === '检查交付' && n.draft)).toBe(true);
    expect(copy.ok && copy.value.nodes.find((n) => n.title === '检查交付')?.sourceRefs).toMatchObject({
      explicit: true,
      review: true,
      nodeIds: [],
      materialIds: [],
    });
    const outcomes = await page.evaluate(async (raw) => {
      const pack = JSON.parse(JSON.parse(raw).data);
      const task = pack.nodes.find((n: { kind: string }) => n.kind === 'work');
      task.status = 'failed';
      pack.nodes.push({ ...task, id: 'cancelled-node', title: '已取消工作', status: 'cancelled' });
      pack.edges.push({ from: 'cancelled-node', to: task.id, kind: 'branch' });
      const data = JSON.stringify(pack);
      const digest = Array.from(
        new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(data))),
        (v) => v.toString(16).padStart(2, '0'),
      ).join('');
      return JSON.stringify({ data, digest });
    }, share);
    const imported = await client.getPlan(await drop(outcomes));
    if (!imported.ok) throw Error(imported.error.message);
    expect(imported.value.nodes.find((n) => n.title === '检查交付')).toMatchObject({
      status: 'failed',
      draft: false,
    });
    expect(imported.value.nodes.find((n) => n.id === 'cancelled-node')).toMatchObject({
      status: 'cancelled',
      draft: false,
    });
    expect(imported.value.edges.find((e) => e.from === 'cancelled-node')?.draft).toBe(false);
    const failedCard = page.locator('[data-plan-node-id]').filter({ hasText: '检查交付' }).first();
    await failedCard.waitFor();
    expect(await failedCard.innerText()).not.toContain('确认草稿');
    const frozen = await drop(report);
    expect(
      (
        await client.dispatch({
          type: 'plan.branch_add',
          planId: frozen,
          title: '禁止',
          kind: 'work',
          draft: true,
        })
      ).ok,
    ).toBe(false);
    await page.getByTestId('plan-menu-btn').click();
    await page.getByText('冻结现场 · 回放').click();
    await dialog.getByText('重置现场').waitFor();
    const transfer = (options: Record<string, unknown>) =>
      fetch('http://' + info.host + ':' + info.port + '/api/portable', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + info.token, 'Content-Type': 'application/json' },
        body: JSON.stringify(options),
      });
    expect((await transfer({ action: 'import', ...JSON.parse(share), digest: '0'.repeat(64) })).status).toBe(
      400,
    );
    expect((await transfer({ action: 'seek', id: frozen, position: 1 })).ok).toBe(true);
    const first = await client.getPlan(frozen);
    expect(first.ok && first.value.nodes.every((n) => n.kind === 'root')).toBe(true);
    const end = JSON.parse(JSON.parse(report).data).events.length;
    expect((await transfer({ action: 'seek', id: frozen, position: end })).ok).toBe(true);
    const restored = await client.getPlan(frozen);
    expect(restored.ok && restored.value.nodes.some((n) => n.kind === 'work')).toBe(true);
    const derived = await transfer({ action: 'derive', id: frozen });
    expect(derived.ok).toBe(true);
    const analysis = await client.getPlan(asPlanId(((await derived.json()) as { id: string }).id));
    expect(analysis.ok && analysis.value.nodes.some((n) => n.kind === 'planner' && n.draft)).toBe(true);
  } finally {
    await ctx.close();
    client.dispose();
  }
}, 60000);

it('[PLAN-R12] opens a saved subplan as an editable canvas with two pending relays', async () => {
  const sb = createTestSandbox({ channel: 'test', fakeEngines: true });
  sandboxes.push(sb);
  sb.spawnServer();
  const info = await waitForServer(sb.home);
  const client = new RemoteStudioClient({
    baseUrl: 'http://' + info.host + ':' + info.port,
    token: info.token,
  });
  const planId = asPlanId('preview-subplan');
  const doc = {
    schemaVersion: 1,
    id: 'experience',
    name: '体验复验',
    profile: 'lite',
    nodes: [],
    edges: [],
    subPlan: [
      {
        kind: 'work',
        id: 'experience',
        title: '功能体验',
        parents: [],
        relays: [{ prompt: '需求开发' }, { prompt: '缺陷修复' }],
      },
    ],
  };
  const saved = await client.putConfig('flows', doc.id, JSON.stringify(doc), '*', 'global');
  expect(saved.ok, JSON.stringify(saved)).toBe(true);
  await client.dispatch({
    type: 'plan.create',
    planId,
    title: '编辑子规划',
    goal: '编辑',
    scope: { kind: 'global' },
  });
  const add = await client.dispatch({
    type: 'plan.branch_add',
    planId,
    kind: 'work',
    title: doc.name,
    flowId: doc.id,
    goal: '体验',
    draft: false,
    previewSubPlan: true,
  });
  expect(add.ok, JSON.stringify(add)).toBe(true);
  const ctx = await (await getBrowser()).newContext({ viewport: { width: 1440, height: 900 } });
  try {
    const page = await ctx.newPage();
    page.setDefaultTimeout(6500);
    const entry = new URL(await mintRedeemUrl(info));
    entry.searchParams.set('next', '/?view=work&plan=' + planId);
    await page.goto(entry.href, { waitUntil: 'networkidle' });
    const snapshot = await client.getPlan(planId);
    if (!snapshot.ok) throw Error(snapshot.error.message);
    const nodes = snapshot.value.nodes;
    expect(
      nodes.filter((n) => n.relay),
      JSON.stringify(nodes),
    ).toHaveLength(2);
    expect(nodes.find((n) => n.title === '功能体验')?.draft).toBe(true);
    // The sole child is already visible. No expansion or approval is needed to inspect it.
    await page
      .locator('[data-plan-node-id][data-draft="true"]')
      .filter({ hasText: '功能体验' })
      .first()
      .waitFor({ state: 'visible' });
    // [WORK-B10] Editing the asset must not create another plan or import execution state.
    await page.getByTestId('nav-assets').click();
    await page.getByTestId('hub-tab-flows').click();
    await page.getByTestId('lf-edit-btn-experience').click();
    await page.getByTestId('lf-node-experience').dblclick();
    await page.getByTestId('lf-node-name-input').fill('体验修订');
    await page.getByTestId('lf-node-prompt-input').fill('逐项截图');
    await page.getByTestId('lf-editor-save-btn').click();
    await page.getByTestId('lf-editor-status').waitFor();
    const updated = await client.getConfigSnapshot();
    if (!updated.ok) throw Error(updated.error.message);
    const stored = JSON.parse(updated.value.flows.find((f) => f.id === doc.id)!.rawJson!);
    expect(stored.subPlan).toEqual([{ ...doc.subPlan[0], title: '体验修订', goal: '逐项截图' }]);
    expect(stored.nodes).toEqual([]);
    expect(await client.getPlan(planId)).toEqual(snapshot);
  } finally {
    await ctx.close();
  }
});

it('[PLAN-R08] [PLAN-B14] 展开接力后连线常驻，悬停仅描边当前节点和直接上下游', async () => {
  const sb = createTestSandbox({ channel: 'test', fakeEngines: true });
  sandboxes.push(sb);
  sb.spawnServer();
  const info = await waitForServer(sb.home);
  const client = new RemoteStudioClient({
    baseUrl: 'http://' + info.host + ':' + info.port,
    token: info.token,
  });
  const planId = asPlanId('relay-focus');
  await client.dispatch({
    type: 'plan.create',
    planId,
    scope: { kind: 'global' },
    title: '接力展开',
    goal: '检查接力',
  });
  const ctx = await (await getBrowser()).newContext({
    viewport: { width: 1750, height: 900 },
    colorScheme: 'dark',
    reducedMotion: 'no-preference',
  });
  try {
    const page = await ctx.newPage();
    page.setDefaultTimeout(6500);
    await page.route('**/api/plans/' + planId + '/canvas-summary', async (route) => {
      const summary = await (await route.fetch()).json();
      const entries = [
        { id: 'frame', kind: 'planner', title: '接力规划', status: 'waiting' },
        { id: 'start', title: '修复落点', status: 'running' },
        { id: 'other', title: '修复遮挡', status: 'running' },
        { id: 'gather', title: '汇合交付' },
        { id: 'check', title: '统一复验' },
        { id: 'next', title: '下一轮接力', kind: 'planner' },
      ].map((n) => ({
        kind: 'run',
        status: 'pending',
        draft: false,
        detailVersion: '-',
        pendingProposal: false,
        ...(n.id !== 'frame' ? { relayOwner: 'frame' } : {}),
        ...n,
      }));
      const edges = [
        ['start', 'gather'],
        ['other', 'gather'],
        ['gather', 'check'],
        ['check', 'next'],
      ].map(([from, to]) => ({
        from: { kind: 'node', id: from },
        to: { kind: 'node', id: to },
        family: 'topology',
        count: 1,
        pattern: 'dashed',
        edgeId: from + '-' + to,
        edgeKind: 'branch',
      }));
      await route.fulfill({ json: { ...summary, nodeIndex: entries, cards: entries, edges } });
    });
    await page.route('**/api/plans/' + planId + '/canvas-details', async (route) => {
      const { targets } = route.request().postDataJSON();
      await route.fulfill({
        json: targets.map((target: unknown) => ({
          target,
          kind: 'loaded',
          value: { kind: 'card', currentStages: [] },
        })),
      });
    });
    const entry = new URL(await mintRedeemUrl(info));
    entry.searchParams.set('next', '/?view=work&plan=' + planId);
    await page.goto(entry.href, { waitUntil: 'networkidle' });
    const card = (id: string) => page.getByTestId('plan-node-' + id);
    const frame = card('frame');
    const lines = page.locator('g[data-edge-kind="branch"] .react-flow__edge-path');
    await frame.getByRole('button', { name: /收起.*0\/5/ }).click();
    await expect.poll(() => lines.count()).toBe(0);
    await frame.getByRole('button', { name: /展开.*0\/5/ }).click();
    await expect.poll(() => lines.count()).toBe(4);
    await page.getByTestId('plan-fit-view-btn').click();
    await frame.click({ position: { x: 12, y: 90 } });
    const focus = page.locator('.react-flow__node:is(.is-focus-dimmed, .is-focus-connected)');
    await expect.poll(() => focus.count()).toBe(0);
    expect(await frame.evaluate((el) => getComputedStyle(el.closest('.react-flow')!).colorScheme)).toBe(
      await page.locator('html').getAttribute('data-color-scheme'),
    );
    const layer = await frame.evaluate((el) =>
      Number(getComputedStyle(el.closest('.react-flow__node')!).zIndex),
    );
    expect(
      await lines.evaluateAll(
        (paths, z) =>
          paths.every(
            (p) =>
              getComputedStyle(p).strokeDasharray !== 'none' &&
              Number(getComputedStyle(p.closest('svg')!).zIndex) > z,
          ),
        layer,
      ),
    ).toBe(true);
    if (process.env['RELAY_SHOT']) await frame.screenshot({ path: process.env['RELAY_SHOT'] });
    await card('check').hover();
    const connected = page.locator('.react-flow__node.is-focus-connected > .plan-rf-node');
    await expect.poll(() => connected.count()).toBe(3);
    expect(
      await connected.evaluateAll((els) => els.map((el) => el.getAttribute('data-plan-node-id')).sort()),
    ).toEqual(['check', 'gather', 'next']);
    expect(
      await connected.evaluateAll((els) =>
        els.every((el) => {
          const style = getComputedStyle(el);
          return style.outlineStyle === 'solid' && parseFloat(style.outlineOffset) > 0;
        }),
      ),
    ).toBe(true);
    const opacity = (id: string) =>
      card(id).evaluate((el) => Number(getComputedStyle(el.closest('.react-flow__node')!).opacity));
    await expect.poll(() => opacity('other')).toBe(0.6);
    expect(await opacity('frame')).toBe(1);
    if (process.env['HOVER_SHOT']) await frame.screenshot({ path: process.env['HOVER_SHOT'] });
    await card('gather').hover();
    await expect.poll(() => connected.count()).toBe(4);
    expect(
      await card('start')
        .locator('.canvas-running-outline rect')
        .evaluate((el) => {
          const [r, g, b] = getComputedStyle(el).stroke.match(/\d+/g)?.map(Number) ?? [];
          return g! > r! && g! > b!;
        }),
    ).toBe(true);
    await page.mouse.move(0, 0);
    await expect.poll(() => focus.count()).toBe(0);
    await frame.getByRole('button', { name: /收起.*0\/5/ }).click();
    await expect.poll(() => lines.count()).toBe(0);
  } finally {
    await ctx.close();
  }
});

it('[PLAN-B14] running start cards animate without incoming edges and respect reduced motion', async () => {
  const sb = createTestSandbox({ channel: 'test', fakeEngines: true });
  sandboxes.push(sb);
  sb.spawnServer();
  const info = await waitForServer(sb.home);
  const client = new RemoteStudioClient({
    baseUrl: 'http://' + info.host + ':' + info.port,
    token: info.token,
  });
  const planId = asPlanId('running-outline');
  await client.dispatch({
    type: 'plan.create',
    planId,
    scope: { kind: 'global' },
    title: '运行状态',
    goal: '检查状态',
  });
  const ctx = await (await getBrowser()).newContext({
    viewport: { width: 1440, height: 900 },
    reducedMotion: 'no-preference',
  });
  try {
    const page = await ctx.newPage();
    page.setDefaultTimeout(6500);
    await page.route('**/api/plans/' + planId + '/canvas-summary', async (route) => {
      const summary = await (await route.fetch()).json();
      const entries = ['running', 'completed', 'pending', 'awaiting_approval'].map((status) => ({
        id: 'card-' + status,
        kind: 'run',
        title: status,
        draft: false,
        status,
        detailVersion: '-',
        pendingProposal: false,
      }));
      await route.fulfill({ json: { ...summary, nodeIndex: entries, cards: entries } });
    });
    const entry = new URL(await mintRedeemUrl(info));
    entry.searchParams.set('next', '/?view=work&plan=' + planId);
    await page.goto(entry.href, { waitUntil: 'networkidle' });
    const border = page.getByTestId('plan-node-card-running').locator('.canvas-running-outline rect');
    await border.waitFor({ state: 'visible' });
    expect(await page.locator('.canvas-running-outline').count()).toBe(1);
    const style = () =>
      border.evaluate((el) => {
        const s = getComputedStyle(el);
        return {
          animation: s.animationName,
          stroke: s.stroke,
          offset: s.strokeDashoffset,
          dashes: s.strokeDasharray,
          pointer: s.pointerEvents,
        };
      });
    const first = await style();
    expect(first.animation).toBe('bbEdgeFlow');
    expect(first.stroke).not.toBe('none');
    expect(first.dashes).not.toBe('none');
    expect(first.pointer).toBe('none');
    await expect.poll(async () => (await style()).offset).not.toBe(first.offset);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await expect.poll(async () => (await style()).animation).toBe('none');
  } finally {
    await ctx.close();
  }
});

it('[PLAN-F01] [PLAN-F03] [PLAN-B03] 网页附件和素材可独立打开，关联资源按轮次保留，画布不运行脚本', async () => {
  const sb = createTestSandbox({ channel: 'test', fakeEngines: true });
  sandboxes.push(sb);
  sb.spawnServer();
  const info = await waitForServer(sb.home);
  const client = new RemoteStudioClient({
    baseUrl: 'http://' + info.host + ':' + info.port,
    token: info.token,
  });
  const planId = asPlanId('web-material');
  const ctx = await (await getBrowser()).newContext({ viewport: { width: 1440, height: 900 } });
  try {
    expect(
      (
        await client.dispatch({
          type: 'plan.create',
          planId,
          scope: { kind: 'global' },
          title: '网页交付',
          goal: '测试网页交付',
        })
      ).ok,
    ).toBe(true);
    expect(
      (
        await client.dispatch({
          type: 'plan.branch_add',
          planId,
          kind: 'work',
          title: '本轮验收',
          draft: true,
        })
      ).ok,
    ).toBe(true);
    const plan = await client.getPlan(planId);
    if (!plan.ok) throw Error(plan.error.message);
    const node = plan.value.nodes.find((n) => n.kind === 'work')!;
    async function upload(name: string, body: string) {
      const blob = await client.uploadBlob(new TextEncoder().encode(body), 'application/octet-stream');
      if (!blob.ok) throw Error(blob.error.message);
      return { name, blob: blob.value };
    }
    const items = await Promise.all([
      upload(
        '验收/index.HTML',
        '<!doctype html><title>验收</title><link rel="stylesheet" href="style.css"><main><h1>第二轮验收</h1><img src="../art/图.svg"><button>开始</button></main><script type="module" src="app.js"></script>',
      ),
      upload(
        '验收/style.css',
        'body{background:#133842;color:white;margin:8%;font:26px sans-serif}button{display:block;font-size:20px;padding:8px 24px}',
      ),
      upload(
        '验收/app.js',
        'import {label} from "./lib.js";const data=await fetch("./data.json").then(r=>r.json());const b=document.querySelector("button");b.textContent=label;b.onclick=()=>b.textContent=data.result;',
      ),
      upload('验收/lib.js', 'export const label="复验";'),
      upload('验收/data.json', '{"result":"通过"}'),
      upload(
        'art/图.svg',
        '<svg width="120" height="80" xmlns="http://www.w3.org/2000/svg"><circle cx="40" cy="40" r="40" fill="orange"/></svg>',
      ),
      upload('无关.txt', '不要带出'),
    ]);
    const page = await ctx.newPage();
    page.setDefaultTimeout(7000);
    await page.route('**/api/plans/' + planId + '/canvas-summary', async (route) => {
      const summary = await (await route.fetch()).json();
      const withFiles = (n: { id: string }) =>
        n.id === node.id
          ? {
              ...n,
              artifactRefs: items.map((f) => ({
                nodeId: node.id,
                path: f.name,
                blob: f.blob,
                deliveryRound: 2,
              })),
            }
          : n;
      await route.fulfill({
        json: {
          ...summary,
          nodeIndex: summary.nodeIndex.map(withFiles),
          cards: summary.cards.map(withFiles),
        },
      });
    });
    const entry = new URL(await mintRedeemUrl(info));
    entry.searchParams.set('next', '/?view=work&plan=' + planId);
    await page.goto(entry.href, { waitUntil: 'networkidle' });
    const work = page.getByTestId('plan-node-' + node.id);
    await work.locator('.canvas-body-toggle').click();
    const open = async (button: ReturnType<Page['locator']>) => {
      const popup = page.waitForEvent('popup');
      await button.click();
      const tab = await popup;
      tab.setDefaultTimeout(6000);
      await tab.getByRole('button', { name: '复验' }).click();
      await tab.getByText('通过').waitFor();
      expect(await tab.locator('img').evaluate((el: HTMLImageElement) => el.naturalWidth)).toBe(120);
      expect(
        await tab.evaluate(() => [
          window.origin,
          window.opener === null,
          getComputedStyle(document.body).backgroundColor,
        ]),
      ).toEqual(['null', true, 'rgb(19, 56, 66)']);
      await tab.close();
    };
    await open(work.getByRole('button', { name: '打开网页', exact: true }));
    await work.getByRole('button', { name: '验收/index.HTML' }).click();
    const files = page.getByRole('dialog', { name: '交付文件' });
    const include = files.getByRole('checkbox', { name: '同时包含关联资源（5）' });
    await include.waitFor();
    await include.uncheck();
    expect(await files.getByText('随网页包含').count()).toBe(0);
    await include.check();
    if (process.env['WEB_MATERIAL_SHOTS'])
      await files.screenshot({ path: process.env['WEB_MATERIAL_SHOTS'] + '/delivery.png' });
    await files.getByRole('button', { name: '转为素材', exact: true }).click();
    const card = page.locator('.bb-material').first();
    await card.getByText(/6 个文件/).waitFor();
    await expect
      .poll(() => card.locator('img').evaluate((el: HTMLImageElement) => el.naturalWidth))
      .toBe(1024);
    expect(await card.locator('iframe').count()).toBe(0);
    if (process.env['WEB_MATERIAL_SHOTS'])
      await card.screenshot({ path: process.env['WEB_MATERIAL_SHOTS'] + '/card.png' });
    await open(card.getByRole('button', { name: '打开网页预览图' }));
    await card.locator('.bb-material-source-meta').dblclick();
    const dialog = page.getByRole('dialog', { name: '文件' });
    const preview = dialog.frameLocator('iframe');
    await preview.getByRole('button', { name: '复验' }).click();
    await preview.getByText('通过').waitFor();
    if (process.env['WEB_MATERIAL_SHOTS'])
      await dialog.screenshot({ path: process.env['WEB_MATERIAL_SHOTS'] + '/detail.png' });
    await dialog.getByRole('button', { name: '查看源码' }).click();
    await dialog
      .locator('pre')
      .getByText(/<!doctype html>/)
      .waitFor();
    await dialog.getByRole('button', { name: '网页预览' }).click();
    await open(dialog.getByRole('button', { name: '新标签页打开' }));
    await dialog.getByRole('button', { name: '关闭' }).click();
    await card.getByRole('button', { name: '收起素材' }).click();
    await expect
      .poll(async () => {
        const view = await client.getPlanCanvasSidecar(planId);
        if (!view.ok) return false;
        const m = view.value.materials[0];
        return !!m && view.value.materialOverrides?.[m.id]?.collapsed;
      })
      .toBe(true);
    await page.reload({ waitUntil: 'networkidle' });
    await card.getByRole('button', { name: '展开素材' }).waitFor();
    await open(card.getByRole('button', { name: '打开网页', exact: true }));
  } finally {
    client.dispose();
    await ctx.close();
  }
});

it('[PLAN-B03] 单页折叠仍可打开，多入口先选择，独立预览仅使用快照文件', async () => {
  const sb = createTestSandbox({ channel: 'test', fakeEngines: true });
  sandboxes.push(sb);
  sb.spawnServer();
  const info = await waitForServer(sb.home);
  const baseUrl = 'http://' + info.host + ':' + info.port;
  const client = new RemoteStudioClient({ baseUrl, token: info.token });
  const planId = asPlanId('web-entries');
  const ctx = await (await getBrowser()).newContext({ viewport: { width: 1380, height: 850 } });
  try {
    expect(
      (
        await client.dispatch({
          type: 'plan.create',
          planId,
          scope: { kind: 'global' },
          title: '多入口预览',
          goal: '预览',
        })
      ).ok,
    ).toBe(true);
    const upload = async (name: string, title: string) => {
      const body =
        '<title>' +
        title +
        '</title><h1>' +
        title +
        '</h1><script>document.querySelector("h1").textContent+="已就绪"</script>';
      const res = await client.uploadBlob(new TextEncoder().encode(body), 'text/html; charset=utf-8');
      if (!res.ok) throw Error(res.error.message);
      return { name, blob: res.value };
    };
    const first = await upload('a.htm', '关卡一');
    const second = await upload('b.html', '关卡二');
    const saved = await client.savePlanCanvasSidecar(planId, {
      schemaVersion: 1,
      workOverrides: {},
      strokes: [],
      materials: [[first], [first, second]].map((items, i) => ({
        id: 'site-' + i,
        title: i ? '关卡合集' : '试玩',
        x: 60 + i * 380,
        y: 60,
        width: 290,
        height: 220,
        createdAtMs: i + 1,
        source: { kind: 'files', snapshotHash: items.at(-1)!.blob.sha256 },
        snapshot: { kind: 'files', items },
      })),
      materialOverrides: { 'site-0': { collapsed: true } },
    });
    expect(saved.ok).toBe(true);
    const page = await ctx.newPage();
    page.setDefaultTimeout(6000);
    const entry = new URL(await mintRedeemUrl(info));
    entry.searchParams.set('next', '/?view=work&plan=' + planId);
    await page.goto(entry.href, { waitUntil: 'networkidle' });
    const card = page.getByTestId('canvas-material-site-0');
    await card.getByRole('button', { name: '展开素材' }).waitFor();
    const open = async (button: ReturnType<Page['locator']>, text: string) => {
      const next = page.waitForEvent('popup');
      await button.click();
      const popup = await next;
      await popup.getByText(text).waitFor({ timeout: 6000 });
      const url = new URL('missing.html', popup.url());
      const response = await ctx.request.get(url.href);
      expect(response.status()).toBe(404);
      await popup.close();
    };
    await open(card.getByRole('button', { name: '打开网页', exact: true }), '关卡一已就绪');
    await card.locator('.bb-material-kind-badge').dblclick();
    const dialog = page.getByRole('dialog', { name: '网页' });
    await dialog.frameLocator('iframe').getByText('关卡一已就绪').waitFor();
    expect(await dialog.locator('nav,select').count()).toBe(0);
    await page.setViewportSize({ width: 390, height: 844 });
    const buttons = dialog.locator('.web-tools');
    await buttons.waitFor();
    expect(await buttons.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    if (process.env['WEB_MATERIAL_SHOTS'])
      await dialog.screenshot({ path: process.env['WEB_MATERIAL_SHOTS'] + '/mobile.png' });
    await dialog.getByRole('button', { name: '关闭' }).click();
    await page.setViewportSize({ width: 1380, height: 850 });
    await page.getByTestId('plan-fit-view-btn').click();
    const multi = page.getByTestId('canvas-material-site-1');
    await multi.getByRole('button', { name: '打开网页', exact: true }).click();
    const chooser = page.getByRole('dialog', { name: '选择网页入口' });
    await chooser.getByRole('button', { name: 'a.htm' }).waitFor();
    await open(chooser.getByRole('button', { name: 'b.html' }), '关卡二已就绪');
    const invalid = await client.createWebPreview('a.htm', [
      { path: 'a.htm', sha256: first.blob.sha256 },
      { path: 'a.htm', sha256: second.blob.sha256 },
    ]);
    expect(invalid.ok).toBe(false);
    const noAuth = await fetch(baseUrl + '/api/web-previews', { method: 'POST', body: '{}' });
    expect(noAuth.status).toBe(401);
  } finally {
    client.dispose();
    await ctx.close();
  }
});

it('[WORK-B10] [WORK-B20] 发布模板的流程、引用和槽位能独立编辑，另存后不再推断引用', async () => {
  const sb = createTestSandbox({ channel: 'test', fakeEngines: true });
  sandboxes.push(sb);
  const dir = join(sb.home, 'config', 'flows');
  mkdirSync(dir, { recursive: true });
  const name = 'nan-release-flow.json';
  const file = join(dir, name);
  const original = readFileSync(join(process.cwd(), '.ns', 'flows', name), 'utf8');
  writeFileSync(file, original);
  sb.spawnServer();
  const page = await (await getBrowser()).newPage({ viewport: { width: 1600, height: 860 } });
  page.setDefaultTimeout(6500);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const ui = (id: string) => page.getByTestId(id);
  const shot = async (id: string) => {
    if (process.env['R14_SHOTS'])
      await page.screenshot({ path: join(process.env['R14_SHOTS'], id + '.png') });
  };
  try {
    await page.goto(await mintRedeemUrl(await waitForServer(sb.home)));
    await ui('nav-assets').click();
    await ui('hub-tab-flows').click();
    expect(await ui('hub-tab-flows').innerText()).toContain('规划模板');
    await ui('lf-edit-btn-nan-release-flow').click();
    const task = ui('lf-node-prepare'),
      other = ui('lf-node-preflight');
    const editor = ui('subplan-workspace');
    const refs = editor.locator('[data-edge-kind="source_ref"]');
    const blue = editor.locator(
      '[data-ref-from="prepare"][data-ref-to="preflight"] .react-flow__edge-interaction',
    );
    await task.waitFor();
    await editor.getByRole('button', { name: '显示全部引用' }).hover();
    await expect.poll(() => refs.count()).toBe(0);
    await task.hover();
    await blue.waitFor({ state: 'attached' });
    await task.locator('.canvas-ref-count').click();
    await editor.getByRole('button', { name: '显示全部引用' }).hover();
    await blue.waitFor({ state: 'attached' });
    await page.keyboard.press('Escape');
    await expect.poll(() => refs.count()).toBe(0);
    await editor.getByRole('button', { name: '显示全部引用' }).click();
    await expect.poll(() => refs.count()).toBe(3);
    await blue.waitFor({ state: 'attached' });
    await task.hover();
    await shot('release-template');
    expect(await task.locator('.reference-pin').count()).toBe(2);
    expect(await ui('lf-node-release-gate').locator('.reference-pin').count()).toBe(0);
    const grey = editor.locator('[data-edge-kind]:not([data-edge-kind="source_ref"])');
    const count = await grey.count();
    const clickReference = async (button: 'right' | 'left') => {
      const point = await blue.evaluate((el) => {
        const path = el as SVGPathElement;
        const p = path.getPointAtLength(path.getTotalLength() / 2).matrixTransform(path.getScreenCTM()!);
        return { x: p.x, y: p.y };
      });
      await page.mouse.click(point.x, point.y, { button });
    };
    await clickReference('right');
    await ui('cm-item-lf-ref-remove').click();
    await expect.poll(() => refs.count()).toBe(2);
    expect(await grey.count()).toBe(count);
    const drag = () =>
      task
        .locator('[data-handleid="ref-out"]')
        .dragTo(other.locator('[data-handleid="ref-in"]'), { steps: 20 });
    await drag();
    await expect.poll(() => refs.count()).toBe(3);
    await clickReference('left');
    await page.keyboard.press('Delete');
    await expect.poll(() => refs.count()).toBe(2);
    await task.click({ button: 'right' });
    await ui('cm-item-lf-node-outputs').waitFor();
    await shot('template-menu');
    await ui('cm-item-lf-node-outputs').click();
    const section = ui('delivery-slots');
    await section.getByText(/新增槽位/).click();
    await section.locator('summary').first().click();
    await section.getByLabel('交付名称').fill('审计结果');
    await shot('template-slots');
    // Use the sandbox agent for save validation. This test never runs the release.
    await page.keyboard.press('Escape');
    await task.dblclick();
    await ui('lf-node-agent-select').selectOption({ index: 1 });
    await page.keyboard.press('Escape');
    await drag();
    await section.getByLabel('添加输入引用').selectOption({ index: 1 });
    await expect.poll(() => refs.count()).toBe(3);
    await page.keyboard.press('Escape');
    await task.click({ button: 'right' });
    await ui('cm-item-lf-node-uses').click();
    await section.getByText('审计结果').waitFor();
    expect(readFileSync(file, 'utf8')).toBe(original);
    await ui('lf-editor-save-btn').click();
    await expect.poll(() => JSON.parse(readFileSync(file, 'utf8')).serialContext).toBe(false);
    await page.reload({ waitUntil: 'networkidle' });
    await ui('nav-assets').click();
    await ui('hub-tab-flows').click();
    await ui('lf-edit-btn-nan-release-flow').click();
    await editor.getByRole('button', { name: '显示全部引用' }).click();
    await expect.poll(() => refs.count()).toBe(3);
    await other.getByRole('button', { name: '管理输入引用' }).click();
    await section.getByText('审计结果').waitFor();
    expect(errors).toEqual([]);
  } finally {
    await shot('template-last');
    await page.close();
  }
}, 45000);

it('[WORK-B10] [WORK-B11] 资产规划模板复用画布与详情，草稿跨节点保留，显式保存后重开', async () => {
  const sb = createTestSandbox({ channel: 'test', fakeEngines: true });
  sandboxes.push(sb);
  sb.spawnServer();
  const page = await (await getBrowser()).newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(6000);
  const failures: string[] = [];
  page.on('pageerror', (err) => failures.push(err.message));
  try {
    await page.goto(await mintRedeemUrl(await waitForServer(sb.home)));
    const ui = (id: string) => page.getByTestId(id);
    await ui('nav-assets').click();
    await ui('hub-tab-flows').click();
    await ui('lf-create-btn').click();
    const editor = ui('subplan-workspace');
    const task = ui('lf-node-step_1');
    await task.waitFor();
    expect(await editor.getByTestId('blackboard-dock').count()).toBe(1);
    expect(await editor.locator('.canvas-panel').count()).toBe(0);
    await ui('plan-auto-layout-btn').click();
    await editor.getByText('打回', { exact: true }).waitFor();
    const width = () => ui('canvas-stage').evaluate((el) => el.clientWidth);
    const full = await width();
    if (process.env['R14_SHOTS'])
      await page.screenshot({ path: join(process.env['R14_SHOTS'], 'assets.png') });
    await task.click();
    expect(await width()).toBe(full);
    await task.dblclick();
    expect(await width()).toBeLessThan(full);
    if (process.env['R14_SHOTS'])
      await page.screenshot({ path: join(process.env['R14_SHOTS'], 'drawer.png') });
    expect(await ui('delivery-slots').count()).toBe(0);
    await ui('lf-node-name-input').fill('检查交付');
    await ui('lf-node-prompt-input').fill('复核所有交付项');
    expect(await editor.getByText('高级设置', { exact: true }).count()).toBe(0);
    await ui('node-model-config').waitFor();
    await page.keyboard.press('Escape');
    expect(await width()).toBe(full);
    await ui('lf-node-gate_1').dblclick();
    await task.click();
    expect(await ui('lf-node-prompt-input').inputValue()).toBe('复核所有交付项');
    await page.getByRole('button', { name: '模板设置与更多操作' }).click();
    await editor.getByText('基本信息', { exact: true }).click();
    await ui('lf-meta-id-input').fill('editor-test');
    await ui('lf-meta-layer-select').selectOption('global');
    const file = join(sb.home, 'config', 'flows', 'editor-test.json');
    expect(existsSync(file)).toBe(false);
    await page.route(
      '**/api/config/flows/editor-test.canvas',
      (route) =>
        route.fulfill({
          status: 409,
          json: { code: 'INVALID_STATE_TRANSITION', message: '模拟布局写入失败' },
        }),
      { times: 1 },
    );
    await ui('lf-editor-save-btn').click();
    await ui('lf-editor-error').waitFor();
    expect(await ui('lf-editor-error').innerText()).toContain('画布保存失败');
    expect(await ui('lf-save-state').innerText()).toBe('未保存');
    await ui('lf-editor-save-btn').click();
    await ui('lf-editor-status').waitFor();
    expect(await ui('lf-save-state').innerText()).toBe('已保存');
    expect(existsSync(join(sb.home, 'config', 'flows', 'editor-test.canvas.json'))).toBe(true);
    const original = readFileSync(file, 'utf8');
    expect(original).toContain('复核所有交付项');
    expect(original).not.toContain('workOverrides');
    await editor.getByText('返回', { exact: true }).click();
    await ui('lf-edit-btn-editor-test').click();
    await task.dblclick();
    expect(await ui('lf-node-name-input').inputValue()).toBe('检查交付');
    await ui('lf-node-name-input').fill('临时改名');
    await editor.getByText('返回', { exact: true }).click();
    await editor.getByText('继续编辑').click();
    expect(await ui('lf-node-name-input').inputValue()).toBe('临时改名');
    await editor.getByText('返回', { exact: true }).click();
    await editor.getByText('放弃修改').click();
    expect(readFileSync(file, 'utf8')).toBe(original);
    await ui('lf-edit-btn-editor-test').click();
    await task.click();
    await editor.getByRole('button', { name: '+ 任务节点', exact: true }).click();
    await ui('lf-node-step_2').waitFor();
    await page.waitForFunction(() => {
      const left = (id: string) =>
        document.querySelector('[data-testid="lf-node-' + id + '"]')?.getBoundingClientRect().left ?? -1;
      return (
        left('step_1') < left('step_2') && left('step_2') < left('gate_1') && left('gate_1') < left('end')
      );
    });
    await page.keyboard.press('Escape');
    await editor.locator('[data-id=e_step_2_gate_1] .react-flow__edge-interaction').click();
    await editor.getByRole('button', { name: '删除连线' }).click();
    await expect.poll(() => editor.locator('.react-flow__edge').count()).toBe(4);
    await editor.locator('[data-nodeid=step_2][data-handleid=out]').click();
    await editor.locator('[data-nodeid=gate_1][data-handleid=in]').click();
    await expect.poll(() => editor.locator('.react-flow__edge').count()).toBe(5);
    await page.getByRole('button', { name: '模板设置与更多操作' }).click();
    await ui('lf-editor-json-toggle').click();
    const draft = JSON.parse(await editor.locator('textarea').inputValue());
    expect(draft.edges).toContainEqual(expect.objectContaining({ from: 'step_2', to: 'gate_1' }));
    expect(draft.edges).toContainEqual(
      expect.objectContaining({ from: 'gate_1', to: 'step_1', back: { kind: 'reject' } }),
    );
    expect(readFileSync(file, 'utf8')).toBe(original);
    expect(failures).toEqual([]);
  } finally {
    await page.close();
  }
}, 45000);

it('[PLAN-B33] 子规划和接力共用可滚动步骤摘要，摘要操作不展开分组', async () => {
  const sb = createTestSandbox({ channel: 'test', fakeEngines: true });
  sandboxes.push(sb);
  sb.spawnServer();
  const page = await (await getBrowser()).newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(6500);
  try {
    const steps = Array.from({ length: 12 }, (_, i) => ({
      id: 's' + i,
      name: '检查 ' + i,
      status: i < 4 ? 'completed' : i < 6 ? 'running' : 'pending',
      attempt: 1,
      historyCount: 0,
    }));
    const entries = [
      {
        id: 'preview',
        kind: 'work',
        title: '多步子规划',
        workId: 'preview-work',
        stepProgress: '4/12',
        status: 'running',
        workTiming: { accumulatedActiveMs: 81000, activeSegmentStartedAtMs: null },
      },
      {
        id: 'group',
        kind: 'planner',
        title: '接力任务',
        status: 'waiting',
        relay: { source: 'preview', settings: { prompt: '验证' } },
      },
      ...steps.map((s) => ({ ...s, kind: 'work', relayOwner: 'group', title: s.name })),
    ].map((n) => ({ ...n, draft: false, pendingProposal: false, detailVersion: '1' }));
    await page.route('**/api/works/preview-work', (r) =>
      r.fulfill({
        json: {
          id: 'preview-work',
          status: 'running',
          plan: { nodes: [], edges: [], stages: [] },
          nodes: {},
        },
      }),
    );
    await page.route('**/canvas-summary', async (route) => {
      const summary = await (await route.fetch()).json();
      await route.fulfill({
        json: {
          ...summary,
          nodeIndex: entries,
          cards: entries,
          edges: [
            {
              edgeId: 'line',
              edgeKind: 'branch',
              from: { kind: 'node', id: 'preview' },
              to: { kind: 'node', id: 'group' },
              family: 'dependency',
              pattern: 'dashed',
              count: 1,
            },
          ],
        },
      });
    });
    await page.route('**/canvas-details', async (route) => {
      const { targets } = route.request().postDataJSON();
      await route.fulfill({
        json: targets.map((t: { kind: string }) => ({
          kind: 'loaded',
          target: t,
          version: '1',
          value: { kind: t.kind, currentStages: [], stages: steps },
        })),
      });
    });
    await page.goto(await mintRedeemUrl(await waitForServer(sb.home)));
    await page.getByTestId('sidebar-new-plan-btn').click();
    await page.getByTestId('launch-submit-btn').click();
    const group = page.getByTestId('plan-node-group');
    const workCard = page.getByTestId('plan-node-preview');
    await group.getByText('第 1 棒').waitFor();
    expect(await workCard.innerText()).toContain('累计耗时 1m 21s');
    for (const card of [workCard, group]) {
      await card.getByRole('button', { name: '步骤摘要' }).click();
      const list = card.locator('.canvas-stage-list');
      await list.waitFor();
      expect(await list.locator('[data-stage="running"]').count()).toBe(2);
      expect(await list.locator('.canvas-stage-line').count()).toBe(12);
      expect(await list.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
      await page.waitForFunction(
        () => !document.querySelector('.react-flow__viewport')?.getAnimations().length,
      );
      await list.hover();
      const zoom = await page.getByTestId('canvas-zoom-value').innerText();
      await page.mouse.wheel(0, 400);
      await expect.poll(() => list.evaluate((el) => el.scrollTop)).toBeGreaterThan(100);
      expect(await page.getByTestId('canvas-zoom-value').innerText()).toBe(zoom);
    }
    if (process.env['R14_SHOTS'])
      await page.screenshot({ path: join(process.env['R14_SHOTS'], 'summary.png') });
    expect(await page.getByTestId('plan-node-s0').count()).toBe(0);
    await group.getByRole('button', { name: '展开并定位 检查 11' }).click();
    await page.getByTestId('plan-node-s0').waitFor();
    expect(await group.locator('.canvas-stage-list').count()).toBe(0);
  } finally {
    await page.close();
  }
}, 45000);

// Anonymized 31-node / 35-edge topology including old nested owners and persisted automatic positions.
it('[PLAN-R09] 四轮历史接力同级展开，收起前组不隐藏后组', async () => {
  const rows: [string, string, string, string, string, string][] = [
    ['n0', 'planner', 'completed', '', '', '全量回归与修复'],
    ['n1', 'planner', 'completed', 'n0', '', '⚡ 接力规划'],
    ['n2', 'work', 'completed', '', 'n0', '开发与回归 2'],
    ['n3', 'branch_fork', 'completed', '', 'n1', '拉出工作分支 3'],
    ['n4', 'work', 'completed', '', 'n1', '开发与回归 4'],
    ['n5', 'branch_fork', 'completed', '', 'n1', '拉出工作分支 5'],
    ['n6', 'work', 'completed', '', 'n1', '开发与回归 6'],
    ['n7', 'branch_fork', 'completed', '', 'n1', '拉出工作分支 7'],
    ['n8', 'work', 'completed', '', 'n1', '开发与回归 8'],
    ['n9', 'branch_fork', 'completed', '', 'n1', '拉出工作分支 9'],
    ['n10', 'work', 'completed', '', 'n1', '开发与回归 10'],
    ['n11', 'branch_merge', 'completed', '', 'n1', '合回已验证分支 11'],
    ['n12', 'planner', 'completed', '', 'n1', '第 2 轮全量回归与逐项复验'],
    ['n13', 'planner', 'completed', 'n12', 'n1', '⚡ 接力规划'],
    ['n14', 'work', 'completed', '', 'n12', '开发与回归 14'],
    ['n15', 'branch_fork', 'completed', '', 'n13', '拉出工作分支 15'],
    ['n16', 'work', 'completed', '', 'n13', '开发与回归 16'],
    ['n17', 'branch_fork', 'completed', '', 'n13', '拉出工作分支 17'],
    ['n18', 'work', 'completed', '', 'n13', '开发与回归 18'],
    ['n19', 'branch_merge', 'completed', '', 'n13', '合回已验证分支 19'],
    ['n20', 'planner', 'completed', '', 'n13', '第 3 轮全量回归与逐项复验'],
    ['n21', 'planner', 'completed', 'n20', 'n13', '⚡ 接力规划'],
    ['n22', 'work', 'completed', '', 'n20', '开发与回归 22'],
    ['n23', 'branch_fork', 'completed', '', 'n21', '拉出工作分支 23'],
    ['n24', 'work', 'completed', '', 'n21', '开发与回归 24'],
    ['n25', 'branch_fork', 'completed', '', 'n21', '拉出工作分支 25'],
    ['n26', 'work', 'completed', '', 'n21', '开发与回归 26'],
    ['n27', 'branch_merge', 'completed', '', 'n21', '合回已验证分支 27'],
    ['n28', 'planner', 'completed', '', 'n21', '第 4 轮全量回归与逐项复验'],
    ['n29', 'planner', 'completed', 'n28', 'n21', '⚡ 接力规划'],
    ['n30', 'work', 'completed', '', 'n28', '开发与回归 30'],
  ];
  const links = [
    ['n0', 'n1', 'branch'],
    ['n0', 'n2', 'branch'],
    ['n1', 'n3', 'sys'],
    ['n3', 'n4', 'branch'],
    ['n1', 'n5', 'sys'],
    ['n5', 'n6', 'branch'],
    ['n1', 'n7', 'sys'],
    ['n7', 'n8', 'branch'],
    ['n1', 'n9', 'sys'],
    ['n9', 'n10', 'branch'],
    ['n4', 'n11', 'sys'],
    ['n6', 'n11', 'sys'],
    ['n8', 'n11', 'sys'],
    ['n10', 'n11', 'sys'],
    ['n11', 'n12', 'branch'],
    ['n12', 'n13', 'branch'],
    ['n12', 'n14', 'branch'],
    ['n13', 'n15', 'sys'],
    ['n15', 'n16', 'branch'],
    ['n13', 'n17', 'sys'],
    ['n17', 'n18', 'branch'],
    ['n16', 'n19', 'sys'],
    ['n18', 'n19', 'sys'],
    ['n19', 'n20', 'branch'],
    ['n20', 'n21', 'branch'],
    ['n20', 'n22', 'branch'],
    ['n21', 'n23', 'sys'],
    ['n23', 'n24', 'branch'],
    ['n21', 'n25', 'sys'],
    ['n25', 'n26', 'branch'],
    ['n24', 'n27', 'sys'],
    ['n26', 'n27', 'sys'],
    ['n27', 'n28', 'branch'],
    ['n28', 'n29', 'branch'],
    ['n28', 'n30', 'branch'],
  ];
  const display: Readonly<Record<string, CanvasWorkBoxOverride>> = {
    n0: { collapsed: false, bodyExpanded: false, position: { x: 36, y: 36 } },
    n1: {
      collapsed: false,
      stagesOpen: false,
      bodyExpanded: false,
      compactSize: { width: 573, height: 374 },
      position: { x: 452, y: 57 },
    },
    n2: { position: { x: 400, y: 208 } },
    n3: { position: { x: 2116, y: 284 } },
    n4: { position: { x: 2432, y: 253 } },
    n5: { position: { x: 2116, y: 395 } },
    n6: { position: { x: 2432, y: 427 } },
    n7: { position: { x: 2116, y: 506 } },
    n8: { position: { x: 2432, y: 601 } },
    n9: { position: { x: 2116, y: 617 } },
    n10: { position: { x: 2432, y: 775 } },
    n11: { position: { x: 2748, y: 555 } },
    n12: { position: { x: 3064, y: 515 } },
    n13: { collapsed: false, stagesOpen: false, bodyExpanded: false, position: { x: 3380, y: 515 } },
    n15: { position: { x: 5044, y: 721, automatic: true } },
    n16: { position: { x: 5360, y: 699, automatic: true } },
    n17: { position: { x: 5044, y: 849, automatic: true } },
    n18: { position: { x: 5360, y: 871, automatic: true } },
    n19: { position: { x: 5676, y: 818, automatic: true } },
    n20: { position: { x: 5992, y: 782, automatic: true } },
    n21: {
      collapsed: false,
      stagesOpen: false,
      bodyExpanded: false,
      position: { x: 6308, y: 642, automatic: true },
    },
    n23: { position: { x: 7972, y: 799, automatic: true } },
    n24: { position: { x: 8288, y: 785, automatic: true } },
    n25: { position: { x: 7972, y: 943, automatic: true } },
    n26: { position: { x: 8288, y: 957, automatic: true } },
    n27: { position: { x: 8604, y: 904, automatic: true } },
    n28: { position: { x: 8920, y: 871, automatic: true } },
    n29: { bodyExpanded: true, position: { x: 9236, y: 760, automatic: true } },
  };
  const sb = createTestSandbox({ channel: 'test', fakeEngines: true });
  sandboxes.push(sb);
  sb.spawnServer();
  const info = await waitForServer(sb.home);
  const client = new RemoteStudioClient({
    baseUrl: 'http://' + info.host + ':' + info.port,
    token: info.token,
  });
  const planId = asPlanId('relay-layout-regression');
  await client.dispatch({
    type: 'plan.create',
    planId,
    scope: { kind: 'global' },
    title: '1.3版本最终测试 · 历史结构复验',
    goal: '隔离验证',
  });
  const ds = await client.getPlanCanvasDisplaySnapshot(planId);
  if (!ds.ok) throw Error(ds.error.message);
  const result = await client.savePlanCanvasDisplaySnapshot(planId, {
    revision: ds.value.revision,
    state: { ...ds.value.state, workOverrides: display },
    removeMaterialIds: [],
    upsertMaterials: [],
  });
  expect(result.ok).toBe(true);
  const page = await (await getBrowser()).newPage({ viewport: { width: 1720, height: 880 } });
  page.setDefaultTimeout(7500);
  try {
    const entries = rows.map(([id, kind, status, source, owner, title]) => ({
      id,
      kind,
      status,
      title,
      draft: false,
      pendingProposal: false,
      detailVersion: '1',
      ...(owner ? { relayOwner: owner } : {}),
      ...(source ? { relay: { source, settings: { prompt: '按结果复验' } } } : {}),
      ...(kind === 'branch_fork' ? { baseBranch: 'main', branchName: 'fix/' + id } : {}),
      ...(kind === 'branch_merge' ? { targetBranch: 'main' } : {}),
    }));
    const edges = links.map(([from, to, kind], i) => ({
      edgeId: 'edge-' + i,
      edgeKind: kind,
      from: { kind: 'node', id: from },
      to: { kind: 'node', id: to },
      family: 'dependency',
      count: 1,
      pattern: 'dashed',
    }));
    await page.route('**/api/plans/' + planId + '/canvas-summary', async (route) => {
      const s = await (await route.fetch()).json();
      await route.fulfill({ json: { ...s, nodeIndex: entries, cards: entries, edges } });
    });
    await page.route('**/api/plans/' + planId + '/canvas-details', async (route) => {
      const { targets } = route.request().postDataJSON();
      await route.fulfill({
        json: targets.map((target: { kind: string }) => ({
          target,
          kind: 'loaded',
          version: '1',
          value:
            target.kind === 'body'
              ? { kind: 'body', goal: '按回归结果决定是否继续', deliverySummary: '本轮无后续任务' }
              : target.kind === 'stages'
                ? { kind: 'stages', stages: [] }
                : { kind: 'card', currentStages: [] },
        })),
      });
    });
    const url = new URL(await mintRedeemUrl(info));
    url.searchParams.set('next', '/?view=work&plan=' + planId);
    await page.goto(url.href, { waitUntil: 'networkidle' });
    const card = (id: string) => page.getByTestId('plan-node-' + id);
    const rounds = ['n1', 'n13', 'n21', 'n29'];
    const fitCanvas = async () => {
      await page.getByTestId('plan-fit-view-btn').click();
      await page.waitForTimeout(450);
    };
    await card('n1').waitFor();
    await fitCanvas();
    const capture = async (name: string) => {
      if (process.env['R14_SHOTS'])
        await page.screenshot({ path: join(process.env['R14_SHOTS'], name + '.png') });
    };
    await capture('rounds');
    let right = 0;
    for (const id of rounds) {
      const box = await card(id).boundingBox();
      expect(box?.x, id).toBeGreaterThanOrEqual(right - 1);
      right = box!.x + box!.width;
    }
    await card('n1')
      .getByRole('button', { name: /收起分组/ })
      .click();
    await card('n3').waitFor({ state: 'hidden' });
    for (const id of rounds) await card(id).waitFor();
    await fitCanvas();
    await capture('collapsed-first');
    for (const id of ['n13', 'n21', 'n0']) {
      await card(id)
        .getByRole('button', { name: /收起分组/ })
        .click();
    }
    await fitCanvas();
    await capture('compact');
    const compact = await Promise.all(rounds.map((id) => card(id).boundingBox()));
    for (const [index, id] of rounds.entries()) {
      expect(await card(id).isVisible()).toBe(true);
      const box = compact[index]!;
      expect(box.width / compact[0]!.width).toBeCloseTo(1, 1);
      if (index) expect(box.x - compact[index - 1]!.x).toBeLessThan(box.width * 1.6);
    }
    expect(await page.getByText(/加载失败，重试/).count()).toBe(0);
    await card('n1').getByRole('button', { name: '步骤摘要' }).click();
    const steps = card('n1').locator('.canvas-stage-line');
    await expect.poll(() => steps.count()).toBe(11);
    expect((await steps.allTextContents()).join(' ')).not.toContain('开发与回归 16');
    await expect
      .poll(async () => {
        const ds = await client.getPlanCanvasDisplaySnapshot(planId);
        if (!ds.ok) return false;
        const v = ds.value.state.workOverrides;
        return v['n1']?.stagesOpen && ['n0', 'n1', 'n13', 'n21'].every((id) => v[id]?.collapsed);
      })
      .toBe(true);
    await page.reload({ waitUntil: 'networkidle' });
    await card('n1').waitFor();
    for (const id of rounds) await card(id).waitFor();
    await expect.poll(() => steps.count()).toBe(11);
    expect(await card('n3').count()).toBe(0);
    await fitCanvas();
    await capture('reopened');
  } finally {
    await page.close();
  }
}, 45000);

it('[PLAN-R12] [WORK-B10] 取消插入无残留，确认仅生成有独立入参和固定版本的草稿', async () => {
  const sb = createTestSandbox({ channel: 'test', fakeEngines: true });
  sandboxes.push(sb);
  sb.spawnServer();
  const info = await waitForServer(sb.home);
  const client = new RemoteStudioClient({
    baseUrl: 'http://' + info.host + ':' + info.port,
    token: info.token,
  });
  const planId = asPlanId('insert-isolated');
  const doc = {
    schemaVersion: 1,
    id: 'proof-draft',
    profile: 'canvas',
    name: '独立复验模板',
    inputSchema: { fields: { count: { type: 'number', required: true } } },
    nodes: [
      { kind: 'start', id: 'start', name: '开始' },
      { kind: 'task', id: 'verify', name: '验收原件', executor: { kind: 'simulated' } },
      { kind: 'end', id: 'end', name: '完成' },
    ],
    edges: [
      { from: 'start', to: 'verify' },
      { from: 'verify', to: 'end' },
    ],
  };
  const saved = await client.putConfig('flows', doc.id, JSON.stringify(doc), '*', 'global');
  if (!saved.ok) throw Error(saved.error.message);
  await client.dispatch({
    type: 'plan.create',
    planId,
    title: '验收草稿',
    goal: '版本隔离',
    scope: { kind: 'global' },
  });
  const page = await (await getBrowser()).newPage({ viewport: { width: 1450, height: 900 } });
  page.setDefaultTimeout(6500);
  try {
    const url = new URL(await mintRedeemUrl(info));
    url.searchParams.set('next', '/?view=work&plan=' + planId);
    await page.goto(url.href, { waitUntil: 'networkidle' });
    const insert = async () => {
      await page
        .locator('.react-flow__pane')
        .first()
        .click({ button: 'right', position: { x: 140, y: 160 } });
      await page.getByRole('menuitem', { name: '插入规划模板' }).hover();
      await page.getByRole('menuitem', { name: doc.name }).click();
      await page.getByText(/确认只创建草稿/).waitFor();
      await page.waitForTimeout(450);
      expect(
        await page.getByTestId('lf-run-title-input').evaluate((el) => document.activeElement === el),
      ).toBe(true);
    };
    await insert();
    await page.getByRole('button', { name: '取消', exact: true }).last().click();
    const nodes = async () => {
      const current = await client.getPlan(planId);
      if (!current.ok) throw Error(current.error.message);
      return current.value.nodes;
    };
    expect((await nodes()).filter((n) => n.kind === 'work')).toHaveLength(0);
    await insert();
    await page.locator('#lf-run-field-count').fill('3');
    await page.getByRole('button', { name: '确认插入草稿' }).click();
    await page.locator('.template-launch').waitFor({ state: 'hidden' });
    const work = (await nodes()).find((n) => n.kind === 'work');
    expect(work).toMatchObject({
      draft: true,
      flowId: doc.id,
      flowInput: { count: 3 },
      templateSnapshot: { name: doc.name },
    });
    expect(work?.workId).toBeUndefined();
    const modified = await client.putConfig(
      'flows',
      doc.id,
      JSON.stringify({ ...doc, name: '新版本' }),
      saved.value.etag,
      'global',
    );
    expect(modified.ok).toBe(true);
    expect((await nodes()).find((n) => n.kind === 'work')).toEqual(work);
  } finally {
    await page.close();
  }
}, 35000);

it('[PLAN-F04] [PLAN-F05] 节点右栏直引素材，重开后仍显示原件且不增加执行依赖', async () => {
  const sb = createTestSandbox({ channel: 'test', fakeEngines: true });
  sandboxes.push(sb);
  sb.spawnServer();
  const info = await waitForServer(sb.home);
  const client = new RemoteStudioClient({
    baseUrl: 'http://' + info.host + ':' + info.port,
    token: info.token,
  });
  const planId = asPlanId('references-ui');
  await client.dispatch({
    type: 'plan.create',
    planId,
    scope: { kind: 'global' },
    title: '节点引用复验',
    goal: '隔离验收',
  });
  const snap = await client.savePlanCanvasSidecarSnapshot(
    planId,
    {
      schemaVersion: 1,
      annotations: [],
      strokes: [],
      workOverrides: {},
      materials: [
        {
          id: 'req',
          title: '原始需求.md',
          x: 620,
          y: 100,
          width: 280,
          height: 180,
          createdAtMs: 1,
          source: { kind: 'text', snapshotHash: 'a'.repeat(64) },
          snapshot: { kind: 'text', text: '逐项复验原始目标' },
        },
      ],
    },
    { expectedRevision: 0 },
  );
  expect(snap.ok).toBe(true);
  const create = await client.dispatch({
    type: 'plan.branch_add',
    planId,
    kind: 'work',
    title: '复验节点',
    goal: '按原稿复验',
    draft: true,
  });
  expect(create.ok).toBe(true);
  const get = async () => {
    const p = await client.getPlan(planId);
    if (!p.ok) throw Error(p.error.message);
    return p.value;
  };
  const initial = await get();
  const id = initial.nodes.find((n) => n.title === '复验节点')!.id;
  const page = await (await getBrowser()).newPage({ viewport: { width: 1480, height: 900 } });
  page.setDefaultTimeout(8000);
  try {
    const url = new URL(await mintRedeemUrl(info));
    url.searchParams.set('next', '/?view=work&plan=' + planId);
    await page.goto(url.href, { waitUntil: 'networkidle' });
    const open = async () => {
      await page
        .getByTestId('plan-node-' + id)
        .getByRole('button', { name: '管理输入引用' })
        .click();
      const panel = page.getByTestId('node-references');
      await panel.getByRole('button', { name: /添加引用/ }).waitFor();
      return panel;
    };
    const refs = await open();
    await refs.getByRole('button', { name: /添加引用/ }).click();
    await refs.getByRole('searchbox').fill('原始需求');
    const read = async () => (await get()).nodes.find((n) => n.id === id)?.sourceRefs;
    await page.route(
      '**/api/commands',
      (route) =>
        route.fulfill({
          status: 409,
          json: { code: 'INVALID_STATE_TRANSITION', message: '模拟引用保存失败' },
        }),
      { times: 1 },
    );
    await refs.getByRole('button', { name: '＋ 引用' }).click();
    const retrySave = refs.getByRole('button', { name: '重试保存' });
    await retrySave.waitFor();
    expect((await read())?.materialIds ?? []).toEqual([]);
    await retrySave.click();
    await expect.poll(async () => (await read())?.pins?.length).toBe(1);
    await refs.locator('.ref-preview').waitFor();
    expect(await refs.locator('summary').innerText()).toContain('输入引用 · 1');
    await refs.getByRole('checkbox', { name: /独立验收/ }).click();
    await expect.poll(async () => (await read())?.review).toBe(true);
    expect((await read())?.materialIds).toEqual(['req']);
    await refs.getByRole('combobox', { name: '原始需求' }).selectOption('req');
    await expect.poll(async () => (await read())?.reviewSources?.requirement).toBe('req');
    await expect.poll(() => refs.locator('summary').innerText()).toContain('独立验收');
    await page.reload({ waitUntil: 'networkidle' });
    const reopened = await open();
    await expect.poll(() => reopened.innerText()).toContain('固定素材');
    expect(await reopened.innerText()).toContain('原始需求.md');
    expect(await reopened.getByRole('checkbox', { name: /独立验收/ }).isChecked()).toBe(true);
    expect((await get()).edges).toEqual(initial.edges);
    await page.keyboard.press('Escape');
    const material = page.locator('[data-material-id="req"]').first();
    await material.click({ button: 'right' });
    let impact = '';
    page.once('dialog', async (d) => {
      impact = d.message();
      await d.dismiss();
    });
    await page.getByRole('menuitem', { name: '删除素材' }).click();
    await expect.poll(() => impact).toContain('复验节点');
    expect(await material.isVisible()).toBe(true);
    expect((await read())?.materialIds).toEqual(['req']);
    await page.setViewportSize({ width: 390, height: 844 });
    await page
      .getByTestId('plan-node-' + id)
      .getByRole('button', { name: '管理输入引用' })
      .click();
    const dialog = page.getByRole('dialog', { name: '节点引用' });
    await dialog.locator('.ref-preview').click();
    await dialog.getByText('逐项复验原始目标').waitFor();
    await dialog.getByRole('button', { name: /定位/ }).click();
    await page.getByRole('button', { name: /返回引用/ }).click();
    await dialog.getByText('逐项复验原始目标').waitFor();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
    if (process.env['R14_SHOTS'])
      await page.screenshot({ path: join(process.env['R14_SHOTS'], 'references.png') });
  } finally {
    await page.close();
  }
}, 45000);

async function canvasDemoFixture(manual = false, extraTemplates = 0, real = false) {
  const sb = createTestSandbox({
    channel: 'test',
    fakeEngines: true,
  });
  sandboxes.push(sb);
  const repo = sb.createPlainDir('templates');
  for (const dir of ['agents', 'flows']) mkdirSync(join(repo, '.ns', dir), { recursive: true });
  for (const agent of ['ns-product-chat', 'ns-dev'])
    writeFileSync(
      join(repo, '.ns', 'agents', agent + '.md'),
      '---\nschemaVersion: 1\nname: ' +
        (agent === 'ns-dev' ? '开发' : '产品经理') +
        '\nengine: agy\npermission: auto\n---\n测试',
    );
  const file = 'ns-canvas-demo.json';
  const doc = JSON.parse(readFileSync(resolve('.ns', 'flows', file), 'utf8'));
  if (manual) {
    const node = doc.nodes.find((n: { id: string }) => n.id === 'reviewMode');
    delete node.condition;
    node.decision = { kind: 'human' };
  }
  writeFileSync(join(repo, '.ns', 'flows', file), JSON.stringify(doc));
  if (real)
    for (const dir of ['flows', 'agents'])
      cpSync(resolve('.ns', dir), join(repo, '.ns', dir), { recursive: true });
  for (let n = 1; n <= extraTemplates; n++) {
    const id = 'custom-' + n;
    writeFileSync(
      join(repo, '.ns', 'flows', id + '.json'),
      JSON.stringify({ ...doc, id, name: '自选模板' + n }),
    );
  }
  const reply = JSON.stringify({
    relayOutcome: { kind: 'no_followup', reason: '验收清单已全部通过' },
    steps: [],
  });
  const srv = sb.spawnServer({ env: { NAN_CODEX_BIN: codexReplyFixture(sb, reply) } });
  const info = await waitForServer(sb.home, { pid: srv.pid });
  const client = new RemoteStudioClient({
    baseUrl: 'http://' + info.host + ':' + info.port,
    token: info.token,
  });
  const config = await client.getConfigSnapshot();
  if (!config.ok) throw Error(config.error.message);
  const saved = await client.putConfig(
    'settings',
    'settings',
    JSON.stringify({ ...config.value.settings, assistant: { engine: 'codex' } }),
    config.value.settingsEtag,
  );
  expect(saved.ok).toBe(true);
  const id = asWorkspaceId('templates');
  expect((await client.registerWorkspace({ id, rootPath: repo, configMode: 'repo' })).ok).toBe(true);
  expect((await client.setActiveWorkspace(id)).ok).toBe(true);
  const page = await (await getBrowser()).newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(7500);
  const ui = (key: string) => page.getByTestId(key);
  const errors: string[] = [];
  page.on('pageerror', (err) => errors.push(err.message));
  const shot = async (key: string) => {
    if (process.env['TEMPLATE_SHOTS'])
      await page.screenshot({
        animations: 'disabled',
        path: join(process.env['TEMPLATE_SHOTS'], 'tpl-' + key + '.png'),
      });
  };
  return { page, client, ui, shot, errors, url: await mintRedeemUrl(info) };
}

it('[WORK-B10] [PLAN-B22] 空白画布直接建流程草稿、编辑条件并保存', async () => {
  const { page, url, ui, shot } = await canvasDemoFixture();
  try {
    await page.goto(url);
    await ui('sidebar-new-plan-btn').click();
    await ui('launch-title-input').fill('原生画布建立流程');
    await ui('launch-submit-btn').click();
    await ui('canvas-empty-guide').getByRole('button', { name: '新建流程草稿' }).click();
    await ui('lf-node-step_1').dblclick();
    await ui('lf-node-agent-select').selectOption('ns-product-chat');
    await page.locator('[data-cm-type=flow-pane]').click({ button: 'right', position: { x: 36, y: 80 } });
    await page.getByRole('menuitem', { name: /条件判断/ }).click();
    await page.getByLabel('判断方式').selectOption('agent');
    expect(await page.getByLabel('由哪个任务判断').inputValue()).toBe('step_1');
    await page.getByLabel('判断方式').selectOption('human');
    await page.getByLabel('判断方式').selectOption('rule');
    await page.getByLabel('按执行次数判断').selectOption('step_1');
    expect(await page.getByLabel('分流条件').inputValue()).toBe('nodes.step_1.attempt >= 2');
    await ui('lf-editor-save-btn').click();
    await ui('template-input').waitFor();
    await page.locator('.canvas-group.expanded').waitFor();
    await page.locator('.plan-rf-node[data-flow-kind=branch]').dblclick();
    expect(await page.getByLabel('分流条件').inputValue()).toBe('nodes.step_1.attempt >= 2');
  } catch (e) {
    await shot('empty-error');
    console.error((await page.locator('body').innerText()).slice(-600));
    throw e;
  } finally {
    await page.close();
  }
}, 30000);

it.each([false, true])(
  '[WORK-H03] [PLAN-B22] 验收模板可选定稿续聊，触发打回上限 %s',
  async (limit) => {
    const { page, url, ui, shot, client } = await canvasDemoFixture();
    try {
      await page.goto(url);
      await ui('nav-assets').click();
      await ui('hub-tab-flows').click();
      await ui('lf-run-btn-ns-canvas-demo').click();
      await page.getByLabel('验证定稿续聊').selectOption('true');
      if (limit) await page.getByLabel('验证打回上限').selectOption('true');
      const plan = page.locator('[data-testid^=sidebar-task-plan-plan-run-]').first();
      const id = asPlanId((await plan.getAttribute('data-testid'))!.slice('sidebar-task-plan-'.length));
      await ui('lf-run-submit-btn').click();
      const discuss = page.locator('[data-workflow-step=discuss]');
      await discuss.getByRole('button', { name: '继续讨论' }).click();
      await ui('node-cowork-signoff').click();
      await page
        .locator('[data-workflow-step=' + (limit ? 'limit' : 'audit') + '][data-stage-status=awaiting]')
        .waitFor({ timeout: 10000 });
      const current = await client.getPlan(id);
      const owner = current.ok && current.value.nodes.find((n) => n.kind === 'work');
      if (!owner || !owner.workId) throw Error('没有任务');
      const result = await client.getWork(owner.workId);
      if (!result.ok) throw Error(result.error.message);
      const nodes = result.value.nodes;
      const conversation = nodes[asNodeId('discuss')]?.history.find((h) => h.runId)?.runId;
      expect(conversation).toBeTruthy();
      expect(nodes[asNodeId('confirm')]?.history.find((h) => h.runId)?.runId).toBe(conversation);
      expect(nodes[asNodeId('a')]?.attempt).toBe(2);
      expect(nodes[asNodeId(limit ? 'audit' : 'limit')]?.status).toBe('pending');
      if (!limit) expect(nodes[asNodeId('review')]?.history.find((h) => h.runId)?.runId).toBe(conversation);
    } catch (e) {
      await shot('limit-error');
      console.error((await page.locator('body').innerText()).slice(-600));
      throw e;
    } finally {
      await page.close();
    }
  },
  30000,
);

it('[PLAN-B22] [PLAN-R12] 快速验收模板从自动打回到人工批准再接力', async () => {
  const { page, client, ui, shot, errors, url } = await canvasDemoFixture();
  // [PLAN-B29] Force a cold start. The draft must open before discovery and update without a refresh.
  let resumeDiscovery!: () => void;
  const discovery = new Promise<void>((resolve) => {
    resumeDiscovery = resolve;
  });
  try {
    await page.route(/\/api\/engines(?:\?|$)/, async (route) => {
      await discovery;
      await route.continue();
    });
    await page.goto(url);
    await ui('nav-assets').click();
    await ui('hub-tab-flows').click();
    await ui('lf-run-btn-ns-canvas-demo').click();
    await ui('template-input').waitFor();
    const plan = page.locator('[data-testid^=sidebar-task-plan-plan-run-]').first();
    const planId = asPlanId((await plan.getAttribute('data-testid'))!.slice('sidebar-task-plan-'.length));
    const state = async () => {
      const res = await client.getPlan(planId);
      if (!res.ok) throw Error(res.error.message);
      return res.value;
    };
    const draft = await state();
    const work = draft.nodes.find((n) => n.kind === 'work');
    const relay = draft.nodes.find((n) => n.relay?.source === work?.id);
    if (!work || !relay) throw Error('缺少接力');
    await page.locator('.canvas-group.expanded').first().waitFor();
    await expect
      .poll(
        async () => {
          const display = await client.getPlanCanvasDisplaySnapshot(planId);
          return display.ok ? display.value.state.groups?.[0]?.members.length : undefined;
        },
        { timeout: 5000 },
      )
      .toBe(work.templateSnapshot?.nodes.length ?? work.inlineFlow?.nodes.length);
    // [PLAN-B29] The draft and the relay use different engines. No model belongs on a rule or approval.
    await page
      .locator('[data-workflow-step=discuss] .model-badge[data-engine=agy][data-source=expected]')
      .waitFor();
    const relayCard = page.locator('[data-plan-node-id="' + relay.id + '"]');
    expect(await relayCard.locator('.model-badge[data-source=expected]').count()).toBe(0);
    resumeDiscovery();
    await relayCard.locator('.model-badge[data-engine=codex][data-source=expected]').waitFor();
    expect(
      await page
        .locator('[data-workflow-step=audit] .model-badge, [data-workflow-step=c] .model-badge')
        .count(),
    ).toBe(0);
    await shot('demo-draft');
    await ui('lf-run-submit-btn').click();
    await ui('template-input').waitFor({ state: 'hidden' });
    const gate = page.locator('[data-workflow-step=audit][data-stage-status=awaiting]');
    await page.locator('[data-workflow-step][data-stage-status=awaiting]').waitFor({ timeout: 12000 });
    const owner = (await state()).nodes.find((n) => n.id === work.id);
    if (owner?.kind !== 'work' || !owner.workId) throw Error('没有任务');
    const workId = owner.workId;
    const load = async () => {
      const current = await client.getWork(workId);
      if (!current.ok) throw Error(current.error.message);
      return current.value;
    };
    const first = await load();
    expect(first.nodes[asNodeId('audit')]?.status).toBe('awaiting');
    await expect.poll(() => page.locator('[data-workflow-step=c]').innerText()).toContain('打回 1/1');
    for (const key of ['a', 'b', 'visual', 'join', 'c']) expect(first.nodes[asNodeId(key)]?.attempt).toBe(2);
    expect(first.nodes[asNodeId('discuss')]?.status).toBe('pending');
    await page.locator('[data-workflow-step=c]').dblclick({ timeout: 4000 });
    await ui('decision-record').waitFor({ timeout: 4000 });
    expect(await ui('decision-record').innerText()).toContain('打回 1/1');
    await page.keyboard.press('Escape');
    expect((await state()).nodes.find((n) => n.id === relay.id)?.status).toBe('pending');
    // [WORK-G04] A lone return target has no selector and requires a written reason.
    await page.getByRole('button', { name: '定位审批' }).click();
    await gate.getByRole('button', { name: '处理审批' }).click();
    const reject = ui('node-conv-gate-reject-btn');
    await reject.click();
    expect(await ui('work-node-gate-panel').getByRole('alert').innerText()).toContain('打回原因');
    expect(await ui('gate-feedback-input').evaluate((el) => el === document.activeElement)).toBe(true);
    expect(await ui('work-node-gate-panel').locator('select').count()).toBe(0);
    expect((await load()).nodes[asNodeId('audit')]?.status).toBe('awaiting');
    await ui('gate-feedback-input').fill('确认原节点收到了本次反馈');
    await shot('gate-return');
    await reject.click();
    await expect
      .poll(async () => (await load()).nodes[asNodeId('audit')]?.attempt, { timeout: 7000 })
      .toBe(2);
    expect((await load()).nodes[asNodeId('a')]?.attempt).toBe(3);
    await page.reload();
    await plan.locator('.ns-task-hitarea').click();
    await gate.waitFor();
    const decision = page.locator('[data-workflow-step=c]');
    expect(await decision.getAttribute('data-decision')).toBe('true');
    // The manual return to A begins a new review and resets nested automatic limits.
    expect(await decision.innerText()).toContain('打回 0/1');
    expect(await page.locator('g[data-return=true]').count()).toBe(3);
    expect(await page.locator('[data-edge-kind=source_ref]').count()).toBe(0);
    const checkLayers = async () => {
      const group = page.locator('.canvas-group.expanded').first();
      const locate = group.locator('.group-locate[data-approval]');
      await locate.waitFor();
      const button = await locate.boundingBox();
      const header = await group.locator('header').boundingBox();
      expect(button!.y).toBeGreaterThan(header!.y);
      expect(button!.y + button!.height).toBeLessThan(header!.y + header!.height);
      expect(await group.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe('rgba(0, 0, 0, 0)');
      const backdrop = page.locator('.canvas-group-backdrop').first();
      const bounds = await group.boundingBox();
      const tint = await backdrop.boundingBox();
      expect(await backdrop.evaluate((el) => Number(getComputedStyle(el).zIndex))).toBeLessThan(0);
      for (const k of ['x', 'y', 'width', 'height'] as const)
        expect(Math.abs(bounds![k] - tint![k])).toBeLessThan(2);
    };
    await checkLayers();
    await shot('group-normal');
    await page.getByRole('button', { name: '适应画布' }).click();
    await page.waitForTimeout(350);
    await checkLayers();
    await page.getByRole('button', { name: '定位审批' }).click();
    await page.waitForTimeout(350);
    await checkLayers();
    await shot('demo-approval');
    await gate.getByRole('button', { name: '处理审批' }).click();
    await ui('gate-feedback-input').waitFor();
    expect(await ui('gate-feedback-input').inputValue()).toBe('');
    await shot('gate-approve');
    await ui('node-conv-gate-approve-btn').click();
    await expect.poll(async () => (await state()).relayRounds, { timeout: 10000 }).toBe(1);
    await expect
      .poll(async () => (await state()).nodes.find((n) => n.id === relay.id)?.status, { timeout: 10000 })
      .toMatch(/^(completed|failed)$/);

    const done = await state();
    expect(done.nodes.find((n) => n.id === relay.id)?.status).toBe('completed');
    expect(done.nodes.filter((n) => n.relay?.source === work.id)).toHaveLength(1);
    expect(done.nodes.filter((n) => n.relayOwner === relay.id)).toHaveLength(0);
    expect(done.nodes.find((n) => n.id === relay.id)?.deliverySummary).toContain('无需后续工作');
    await page.locator('[data-plan-node-id="' + relay.id + '"][data-status=completed]').waitFor();
    await ui('node-conv-close-btn').click();
    expect(await page.getByText('画布请求参数无效').count()).toBe(0);
    await page.getByRole('button', { name: '适应画布' }).click();
    await page.waitForTimeout(350);
    await relayCard.locator('.model-badge[data-engine=codex][data-source=recorded]').waitFor();
    await shot('demo-done');
    expect((await load()).nodes[asNodeId('end')]?.status).toBe('completed');
    expect(errors).toEqual([]);
  } catch (error) {
    await shot('demo-error');
    console.error(errors, (await page.locator('body').innerText()).slice(-950));
    throw error;
  } finally {
    resumeDiscovery();
    await page.close();
  }
}, 45000);
it('[WORK-B10] 人工判断选择否继续正常流程，未选路径不启动', async () => {
  const { page, ui, url, shot } = await canvasDemoFixture(true);
  try {
    await page.goto(url);
    await ui('nav-assets').click();
    await ui('hub-tab-flows').click();
    await ui('lf-run-btn-ns-canvas-demo').click();
    await ui('lf-run-submit-btn').click();
    const branch = page.locator('[data-workflow-step=reviewMode][data-stage-status=awaiting]');
    await branch.waitFor({ timeout: 10000 });
    await page.getByRole('button', { name: '定位审批' }).click();
    await branch.getByRole('button', { name: '人工判断' }).click();
    const actions = ui('work-node-gate-panel');
    await actions.getByRole('button', { name: '否', exact: true }).waitFor();
    await shot('decision');
    await actions.getByRole('button', { name: '否', exact: true }).click();
    await page.locator('[data-workflow-step=audit][data-stage-status=awaiting]').waitFor();
    await page.locator('[data-workflow-step=reviewMode][data-decision=false]').waitFor();
    expect(await page.locator('[data-workflow-step=review]').getAttribute('data-stage-status')).toBe(
      'pending',
    );
  } catch (err) {
    await shot('decision-error');
    throw err;
  } finally {
    await page.close();
  }
}, 30000);

it('[PLAN-C14] 九个工作区模板一屏展示，窄屏下钻并返回', async () => {
  const { page, url, ui, shot } = await canvasDemoFixture(false, 0, true);
  try {
    await page.goto(url);
    await ui('sidebar-new-plan-btn').click();
    await ui('launch-title-input').fill('模板菜单');
    await ui('launch-submit-btn').click();
    await ui('canvas-empty-guide').waitFor();
    const main = ui('studio-context-menu'),
      sub = ui('studio-context-submenu');
    for (const height of [720, 800]) {
      await page.setViewportSize({ width: 1280, height });
      await clickBlankCanvas(page, 'right');
      await page.getByRole('menuitem', { name: '插入规划模板' }).hover();
      await sub.waitFor();
      expect(await sub.getByRole('menuitem').count()).toBe(9);
      expect(await sub.evaluate((el) => el.scrollHeight - el.clientHeight)).toBe(0);
      expect(await sub.evaluate((el) => (el as HTMLElement).offsetHeight)).toBeLessThanOrEqual(490);
      expect(await sub.locator('svg').count()).toBe(0);
      await page.keyboard.press('End');
      expect(await sub.locator('.active').innerText()).toContain('版本发布');
      expect(await main.evaluate((el) => getComputedStyle(el).outlineStyle)).toBe('none');
      console.log(
        'template dimensions',
        height,
        await sub.evaluate((node) => {
          const el = node as HTMLElement;
          return {
            width: el.offsetWidth,
            height: el.offsetHeight,
            scroll: el.scrollHeight - el.clientHeight,
            bottom: innerHeight - el.offsetTop - el.offsetHeight,
          };
        }),
      );
      await shot('nine-' + height);
      await page.keyboard.press('Tab');
      await main.waitFor({ state: 'hidden' });
    }
    await page.setViewportSize({ width: 420, height: 700 });
    await page.evaluate(
      () => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
    );
    await page
      .locator('[data-cm-type="plan-pane"]')
      .dispatchEvent('contextmenu', { clientX: 80, clientY: 100, button: 2 });
    await page.getByRole('menuitem', { name: '插入规划模板' }).hover();
    await sub.locator('.cm-back').waitFor();
    expect(await main.isVisible()).toBe(false);
    await shot('narrow');
    await sub.locator('.cm-back').click();
    await main.waitFor();
    expect(await sub.isVisible()).toBe(false);
  } finally {
    await page.close();
  }
});
it('[PLAN-C14] 短屏长列表的滚动提示随首尾切换', async () => {
  const { page, url, ui, shot } = await canvasDemoFixture(false, 14);
  try {
    await page.setViewportSize({ width: 1024, height: 580 });
    await page.goto(url);
    await ui('sidebar-new-plan-btn').click();
    await ui('launch-title-input').fill('短屏模板');
    await ui('launch-submit-btn').click();
    await ui('canvas-empty-guide').waitFor();
    await clickBlankCanvas(page, 'right');
    await page.getByRole('menuitem', { name: '插入规划模板' }).hover();
    const sub = ui('studio-context-submenu');
    await sub.waitFor();
    expect(await sub.evaluate((el) => el.classList.contains('cm-below'))).toBe(true);
    await shot('scroll-top');
    await page.keyboard.press('End');
    await expect
      .poll(() =>
        sub.evaluate((el) => el.classList.contains('cm-above') && !el.classList.contains('cm-below')),
      )
      .toBe(true);
    expect(await sub.locator('.active').innerText()).toContain('自选模板14');
    await shot('scroll-end');
  } finally {
    await page.close();
  }
});
it('[PLAN-C14] 右拖不弹出，十二项模板可过滤并用键盘返回', async () => {
  const { page, url, shot } = await canvasDemoFixture(false, 11);
  try {
    await page.goto(url);
    await page.getByTestId('nav-settings').click();
    await page.getByTestId('settings-tab-appearance').click();
    await page.getByTestId('theme-mode-dark').click();
    await page.locator('html[data-color-scheme="dark"]').waitFor();
    await page.getByTestId('sidebar-new-plan-btn').click();
    await page.getByTestId('launch-title-input').fill('菜单验收');
    await page.getByTestId('launch-submit-btn').click();
    await page.getByTestId('canvas-empty-guide').waitFor();
    const pane = page.locator('[data-cm-type="plan-pane"]');
    await pane.hover({ position: { x: 45, y: 70 } });
    await page.mouse.down({ button: 'right' });
    const origin = await pane.boundingBox();
    if (!origin) throw Error('缺少画布');
    const transform = () =>
      pane
        .locator('.react-flow__viewport')
        .first()
        .evaluate((el) => getComputedStyle(el).transform);
    const start = await transform();
    await page.mouse.move(origin.x + 48, origin.y + 70);
    await page.mouse.up({ button: 'right' });
    await page.getByTestId('studio-context-menu').waitFor();
    expect(await transform()).toBe(start);
    await page.keyboard.press('Escape');
    await pane.hover({ position: { x: 45, y: 70 } });
    await page.mouse.down({ button: 'right' });
    await page.mouse.move(650, 360, { steps: 8 });
    await page.mouse.up({ button: 'right' });
    expect(await page.getByTestId('studio-context-menu').count()).toBe(0);
    await clickBlankCanvas(page, 'right');
    await page.getByRole('menuitem', { name: '插入规划模板' }).hover();
    const search = page.getByPlaceholder('筛选模板…');
    await search.waitFor();
    expect(await search.evaluate((el) => el === document.activeElement)).toBe(false);
    await page.keyboard.press('x');
    expect(await search.inputValue()).toBe('x');
    expect(await search.evaluate((el) => getComputedStyle(el).outlineStyle)).toBe('none');
    await shot('empty');
    await page.getByRole('button', { name: '清空筛选' }).click();
    await page.getByRole('menuitem', { name: '自选模板3' }).hover();
    await shot('templates');
    await search.press('ArrowLeft');
    await page.getByTestId('studio-context-submenu').waitFor({ state: 'hidden' });
    await page.getByRole('menuitem', { name: '流程编排' }).hover();
    await page.getByRole('menuitem', { name: '插入规划模板' }).hover();
    await search.waitFor();
    await page.keyboard.press('/');
    expect(await search.inputValue()).toBe('');
    expect(await search.evaluate((el) => el === document.activeElement)).toBe(true);
    for (const key of ['Enter', 'Escape', 'ArrowLeft']) {
      expect(
        await search.evaluate(
          (el, key) =>
            el.dispatchEvent(
              new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, isComposing: true }),
            ),
          key,
        ),
      ).toBe(true);
    }
    await search.press('ArrowLeft');
    await page.getByTestId('studio-context-submenu').waitFor({ state: 'hidden' });
    await page.keyboard.press('ArrowRight');
    await search.waitFor();
    await search.fill('模板11');
    const sub = page.getByTestId('studio-context-submenu');
    expect(await sub.getByRole('menuitem').count()).toBe(1);
    await search.press('ArrowDown');
    expect(await sub.locator('.active').innerText()).toContain('自选模板11');
    await search.press('Escape');
    await sub.waitFor({ state: 'hidden' });
    expect(await page.getByTestId('studio-context-menu').isVisible()).toBe(true);
  } finally {
    await page.close();
  }
});
it('[PLAN-B22] [PLAN-R04] 画布右键创建判断，再选择上一棒新建接力节点', async () => {
  const { page, url, ui, shot } = await canvasDemoFixture();
  try {
    await page.goto(url);
    await ui('sidebar-new-plan-btn').click();
    await ui('launch-title-input').fill('快速判断');
    await ui('launch-submit-btn').click();
    await ui('canvas-empty-guide').waitFor();
    await clickBlankCanvas(page, 'right');
    // [PLAN-C14] [WEB-N03] Keyboard traversal stays local to the menu.
    const menu = page.getByTestId('studio-context-menu');
    const sub = page.getByTestId('studio-context-submenu');
    expect(await menu.locator('.cm-section').allTextContents()).toEqual([
      '快速创建',
      '流程与指令',
      '素材与标注',
      '画布',
    ]);
    expect(await menu.locator('.cm-kbd').first().innerText()).toMatch(/Ctrl\+Z|⌘Z/);
    await page.getByRole('menuitem', { name: '系统指令' }).hover();
    await sub.waitFor();
    expect(await sub.locator('.active').count()).toBe(0);
    const target = await sub.getByRole('menuitem', { name: '释放资源锁' }).boundingBox();
    if (!target) throw Error('缺少资源锁操作');
    await page.mouse.move(target.x + 20, target.y + 16, { steps: 18 });
    expect(await sub.locator('.active').innerText()).toContain('释放资源锁');
    await shot('system-menu');
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    const surface = page.locator('[data-cm-type="plan-pane"]');
    const box = await surface.boundingBox();
    if (!box) throw Error('缺少画布');
    await surface.click({ button: 'right', position: { x: box.width - 45, y: 70 } });
    await page.getByRole('menuitem', { name: '系统指令' }).hover();
    const flipped = await sub.getByRole('menuitem', { name: '释放资源锁' }).boundingBox();
    if (!flipped) throw Error('未展开系统指令');
    expect(flipped.x + flipped.width).toBeLessThan((await menu.boundingBox())!.x);
    await page.mouse.move(flipped.x + flipped.width - 16, flipped.y + 17, { steps: 18 });
    expect(await sub.locator('.active').innerText()).toContain('释放资源锁');

    await page.keyboard.press('Delete');
    expect(await menu.isVisible()).toBe(true);

    await page.keyboard.press('End');
    expect(await sub.locator('.active').innerText()).toContain('释放资源锁');
    await page.keyboard.press('Escape');
    await sub.waitFor({ state: 'hidden' });
    expect(await menu.isVisible()).toBe(true);
    await page.keyboard.press('Escape');
    await menu.waitFor({ state: 'hidden' });
    await page.setViewportSize({ width: 1024, height: 360 });
    await clickBlankCanvas(page, 'right');
    await page.keyboard.press('End');
    await expect.poll(() => menu.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
    await page.keyboard.press('Escape');
    await page.setViewportSize({ width: 1440, height: 900 });
    await clickBlankCanvas(page, 'right');

    await page.getByRole('menuitem', { name: '流程编排' }).hover();
    expect(await page.getByRole('menuitem', { name: '添加接力节点' }).isDisabled()).toBe(true);
    await page.getByRole('menuitem', { name: '添加判断节点' }).click();
    expect(await page.getByLabel('判断方式').inputValue()).toBe('human');
    await ui('lf-node-check_1').waitFor();
    await shot('decision-editor');
    await ui('lf-editor-save-btn').click();
    await ui('template-input').waitFor();
    await page.locator('.canvas-group.expanded').waitFor();
    await clickBlankCanvas(page, 'right');
    await page.getByRole('menuitem', { name: '流程编排' }).hover();
    await page.getByRole('menuitem', { name: '添加接力节点' }).click();
    const modal = page.getByTestId('relay-editor');
    await modal.getByLabel('上一棒').waitFor();
    await modal.locator('textarea').fill('检查本轮是否还有后续工作');
    await modal.getByText('保存接力').click();
    await page
      .locator('[data-kind="planner"]')
      .getByText(/待触发/)
      .first()
      .waitFor();
  } catch (err) {
    await shot('relay-menu-error');
    throw err;
  } finally {
    await page.close();
  }
}, 30000);

it.each(['wish', 'wish-wait'])(
  '[WISH-A01] [WISH-A02] [WISH-A06] [WISH-A07] [WISH-A09] manages templates, runs and inspects a wish (%s)',
  async (scenario) => {
    const sb = createTestSandbox({
      channel: 'test',
      fakeEngines: true,
      envOverrides: { NAN_FAKE_SCRIPT: scenario },
    });
    sandboxes.push(sb);
    const server = sb.spawnServer({ env: { CODEX_HOME: join(sb.home, 'codex') } });
    const info = await waitForServer(sb.home, { pid: server.pid });
    const client = new RemoteStudioClient({
      baseUrl: 'http://' + info.host + ':' + info.port,
      token: info.token,
    });
    const page = await (await getBrowser()).newPage({ viewport: { width: 1440, height: 900 } });
    page.setDefaultTimeout(8000);
    try {
      const workspaceId = asWorkspaceId('wish-demo'),
        planId = asPlanId('wish-plan');
      expect(
        await client.registerWorkspace({
          id: workspaceId,
          rootPath: sb.createPlainDir('wish-demo'),
          configMode: 'repo',
        }),
      ).toMatchObject({ ok: true });
      expect(
        await client.putConfig(
          'agents',
          'test-wish',
          '---\nschemaVersion: 1\nname: 调研员\nengine: codex\npermission: auto\n---\n核查证据。',
          CONFIG_IF_MATCH_ABSENT,
          'workspace',
          workspaceId,
        ),
      ).toMatchObject({ ok: true });
      expect(
        await client.putConfig(
          'assets',
          'prompts/wish-proof',
          '---\nschemaVersion: 1\nname: 证据要求\nkind: prompt\n---\n查验原始出处',
          CONFIG_IF_MATCH_ABSENT,
          'workspace',
          workspaceId,
        ),
      ).toMatchObject({ ok: true });
      const template = { ...newWish('test-wish'), name: '核查小队', requirementsRef: 'wish-proof' };
      expect(
        await client.putConfig(
          'wishes',
          'test-wish',
          JSON.stringify(template),
          CONFIG_IF_MATCH_ABSENT,
          'workspace',
          workspaceId,
        ),
      ).toMatchObject({ ok: true });
      expect(
        await client.dispatch({
          type: 'plan.create',
          planId,
          title: '调研',
          scope: { kind: 'workspace', workspaceId },
          defaultWorkspaceId: workspaceId,
          goal: '核查',
        }),
      ).toMatchObject({ ok: true });
      const url = new URL(await mintRedeemUrl(info));
      url.searchParams.set('next', '/?view=work&plan=' + planId);
      await page.goto(url.href, { waitUntil: 'networkidle' });
      if (scenario === 'wish-wait') {
        const canvasUrl = page.url();
        await page.getByTestId('nav-assets').click();
        await page.getByTestId('hub-tab-wishes').click();
        const library = page.locator('.wish-library');
        await library.getByText('深度方案调研', { exact: true }).waitFor();
        const openResearch = () =>
          library.locator('.wish-tile').filter({ hasText: '深度方案调研' }).getByText('编辑与使用').click();
        await openResearch();
        expect(await library.getByText('复制覆盖').count()).toBe(0);
        const rounds = library.getByLabel('最大轮数', { exact: true });
        const minutes = library.getByLabel('最长运行时间', { exact: true });
        expect(await rounds.isVisible()).toBe(true);
        expect(await library.getByLabel('保存层').inputValue()).toBe('workspace');
        const preset = (name: string) => library.getByRole('button', { name, exact: true }).click();
        await rounds.fill('');
        expect(await library.getByRole('button', { name: '保存模板' }).isDisabled()).toBe(true);
        expect(await library.getByRole('alert').innerText()).toContain('整数');
        await library.getByLabel('超时提醒', { exact: true }).fill('12');
        await preset('深度');
        expect(await rounds.inputValue()).toBe('50');
        expect(await minutes.inputValue()).toBe('180');
        expect(await library.getByLabel('超时提醒', { exact: true }).inputValue()).toBe('12');
        await preset('撤销修改');
        expect(await rounds.inputValue()).toBe('20');
        await preset('轻量');
        await preset('增加最大轮数');
        expect(await rounds.inputValue()).toBe('11');
        expect(await minutes.inputValue()).toBe('30');
        await preset('保存模板');
        await library.getByText('已保存', { exact: true }).waitFor();
        await minutes.fill('35');
        await preset('保存模板');
        await library.getByText('已保存', { exact: true }).waitFor();
        await preset('‹ 返回模板');
        await openResearch();
        expect(await minutes.inputValue()).toBe('35');
        const afterSave = await client.getConfigSnapshot(workspaceId);
        expect(
          afterSave.ok && afterSave.value.wishes?.find((t) => t.layer === 'builtin')?.definition.maxMinutes,
        ).toBe(60);
        page.once('dialog', (dialog) => void dialog.accept());
        await preset('恢复默认');
        await library.getByText('已恢复到内置版本').waitFor();
        expect(await minutes.inputValue()).toBe('60');
        await preset('‹ 返回模板');
        await library
          .locator('.wish-tile')
          .filter({ hasText: '核查小队' })
          .getByText('复制', { exact: true })
          .click();
        expect(await library.getByLabel('本次愿望').count()).toBe(0);
        await library.getByRole('button', { name: '使用模板' }).click();
        await library.getByLabel('本次愿望').waitFor();
        await library.getByRole('button', { name: '收起愿望' }).click();
        await library.getByLabel('团队名称').fill('暂停测试队');
        await library.getByRole('button', { name: '保存模板' }).click();
        await library.getByText('已保存', { exact: true }).waitFor();
        expect(await library.getByLabel('团队名称').inputValue()).toBe('暂停测试队');
        await library.getByRole('button', { name: '‹ 返回模板' }).click();
        await library.getByText('暂停测试队', { exact: true }).waitFor();
        await openResearch();
        await preset('深度');
        await preset('使用模板');
        await library.getByLabel('本次愿望').fill('仅本次使用深度预算');
        await preset('投入画布');
        await library.waitFor({ state: 'hidden' });
        const plans = await client.listPlans();
        const applied = plans.ok && plans.value.find((p) => p.title === '仅本次使用深度预算');
        if (!applied) throw Error('未打开试用规划');
        const preview = await client.getPlan(applied.id);
        expect(preview.ok && preview.value.nodes.find((n) => n.wish)).toMatchObject({
          draft: true,
          wish: { maxRounds: 50, maxMinutes: 180 },
        });
        const unchanged = await client.getConfigSnapshot(workspaceId);
        expect(unchanged.ok && unchanged.value.wishes?.filter((t) => t.id === 'research')).toEqual([
          expect.objectContaining({
            layer: 'builtin',
            definition: expect.objectContaining({ maxRounds: 20 }),
          }),
        ]);
        await page.goto(canvasUrl, { waitUntil: 'networkidle' });
      }
      if (scenario === 'wish-wait') {
        await clickBlankCanvas(page, 'right');
        await page.getByRole('menuitem', { name: '发起许愿' }).click();
      } else {
        await page.getByTestId('canvas-empty-guide').getByText('新建节点').click();
        await page.getByTestId('qc-item-wish').click();
      }
      const composer = page.getByTestId('canvas-quick-create-popover');
      expect(await composer.locator('.wish-person').count()).toBe(2);
      expect(await composer.getByLabel('团队名称').count()).toBe(0);
      await page.getByTestId('qc-prompt-input').fill('验证本次调研');
      const panel = page.getByTestId('plan-wish-modal');
      if (scenario === 'wish-wait') {
        await page.getByLabel('许愿模板', { exact: true }).selectOption('test-wish');
        await composer.getByText('交付要求', { exact: true }).click();
        await composer.getByTestId('wish-requirements').locator('.nan-capsule-pill').waitFor();
        await page.getByTestId('qc-prompt-submit-btn').click();
        await panel.waitFor();
        await panel.getByRole('button', { name: '开始许愿' }).click();
      } else {
        await composer.getByRole('button', { name: '深度', exact: true }).click();
        await composer.getByLabel('查看执行员设置').click();
        const duty = composer.locator('.wish-duty');
        await duty.getByLabel('职责').fill('先核对，');
        await duty.getByText('＋ 提示词').click();
        await page.getByTestId('prompt-pick-wish-proof').click();
        await page.getByTestId('prompt-insert-confirm-btn').click();
        await page.keyboard.insertText('。');
        await duty.locator('.nan-capsule-pill-text').click();
        await page
          .getByTestId('prompt-insert-modal')
          .getByText('查验原始出处', { exact: false })
          .first()
          .waitFor();
        await page
          .getByTestId('prompt-insert-modal')
          .locator('.modal-footer')
          .getByText('关闭', { exact: true })
          .click();
        await composer.getByLabel('收起执行员设置').click();
        await composer.getByText('做事倾向', { exact: true }).click();
        await composer.getByLabel('做事倾向').fill('核查 {{prompt:wish-proof}} 和 {{prompt:wish-proof}}');
        expect(await composer.getByTestId('wish-playbook').locator('.nan-capsule-pill').count()).toBe(2);
        await composer.getByText('做事倾向', { exact: true }).click();
        await composer.getByLabel('队长 CLI').selectOption('codex');
        await composer.getByLabel('执行员 CLI').selectOption('codex');
        await composer.getByLabel('添加队员').selectOption('asset:test-wish');
        expect(await composer.getByLabel('角色名称').inputValue()).toBe('调研员');
        await composer.getByRole('button', { name: '移除', exact: true }).click();
        await composer.getByLabel('添加队员').selectOption('custom');
        await composer.getByLabel('角色名称').fill('复核员');
        await composer.getByLabel('工具权限').selectOption('read_only');
        await composer.getByLabel('职责').fill('查证结果');
        await composer.getByRole('button', { name: '复制角色' }).click();
        expect(await composer.getByLabel('工具权限').inputValue()).toBe('read_only');
        await composer.getByRole('button', { name: '移除', exact: true }).click();
        await composer.getByRole('button', { name: '另存为模板' }).click();
        await composer.getByLabel('模板名称').fill('临时小组');
        await composer.getByRole('button', { name: '保存模板' }).click();
        await composer.getByText('已保存', { exact: true }).waitFor();
        const snapshot = await client.getConfigSnapshot(workspaceId);
        expect(
          snapshot.ok &&
            snapshot.value.wishes?.find((t) => t.definition.name === '临时小组')?.definition.resources[1],
        ).toMatchObject({ ref: '', permission: 'read_only', name: '复核员' });
        expect(snapshot.ok && snapshot.value.agents.some((a) => a.config?.name === '复核员')).toBe(false);
        expect(await page.getByTestId('qc-prompt-input').inputValue()).toBe('验证本次调研');
        await composer.getByRole('button', { name: '开始许愿' }).click();
        await panel.waitFor();
      }
      if (scenario === 'wish-wait') {
        await panel.getByText('预约下一次复查', { exact: true }).waitFor();
        await panel.getByRole('button', { name: '暂停', exact: true }).click();
        await panel.getByRole('button', { name: '继续执行', exact: true }).waitFor();
        await panel.getByLabel('追加轮次').fill('3');
        await panel.getByLabel('追加分钟').fill('10');
        await panel.getByPlaceholder('恢复时给队长的补充意见（可选）').fill('先核对交付格式');
        await panel.getByRole('button', { name: '继续执行' }).click();
      }
      await panel.getByText('验收已通过', { exact: true }).first().waitFor({ timeout: 14000 });
      expect(await panel.getByRole('progressbar').count()).toBe(0);
      const extra = panel.getByRole('button', { name: '更多操作', exact: true });
      await extra.click();
      await panel.getByRole('button', { name: '另存为模板' }).waitFor();
      await extra.press('Escape');
      await panel.locator('.wt-popup').waitFor({ state: 'hidden' });
      await extra.click();
      await panel.locator('.wt-status').click();
      expect(await extra.getAttribute('aria-expanded')).toBe('false');
      await panel.locator('.wt nav button').nth(1).click();
      await panel.getByText('前往队长本轮对话', { exact: false }).first().click();
      await panel.getByTestId('chat-messages').waitFor();
      expect(await panel.locator('.wt-main').isVisible()).toBe(false);
      expect(await panel.locator('.wt-reader').evaluate((el) => el.clientHeight)).toBeGreaterThan(400);
      await panel.getByTitle('最大化').click();
      await panel.locator('.wt-main').waitFor();
      expect(await panel.locator('.wt-reader').isVisible()).toBe(true);
      await panel.getByTestId('chat-messages').waitFor();
      expect(await panel.locator('.wt-reader').innerText()).not.toContain('仅输出 JSON 对象');
      await panel.getByText('查看完整会话', { exact: false }).click();
      await panel.getByText('只看选中轮次').click();
      expect(await panel.getByText('‹ 返回').isVisible()).toBe(false);
      await panel.getByTitle('还原').click();
      await panel.getByText('‹ 返回').click();
      await panel.locator('.wt nav button').nth(2).click();
      await panel.locator('.wt-strip button').nth(1).click();
      if (scenario === 'wish') await panel.locator('.wt-compact button[title="独立验证"]').waitFor();
      const state = await client.getPlan(planId);
      expect(state.ok && state.value.nodes.find((n) => n.wish)?.well?.phase).toBe('achieved');
      if (scenario === 'wish') {
        const wish = state.ok ? state.value.nodes.find((n) => n.wish)?.wish : undefined;
        expect(wish?.captain).toMatchObject({ ref: '', engine: 'codex' });
        expect(wish?.maxRounds).toBe(50);
        expect(wish?.playbook).toBe('核查 查验原始出处 和 查验原始出处');
        expect(wish?.resources[0]?.usage).toBe('先核对，查验原始出处。');
        expect(wish?.resources[1]).toMatchObject({
          name: '复核员',
          ref: '',
          usage: '查证结果',
          permission: 'read_only',
        });
      }
      if (scenario === 'wish-wait') {
        const w = state.ok ? state.value.nodes.find((n) => n.wish)?.well : undefined;
        expect(w).toMatchObject({ limit: 23, budgetMs: 4200000 });
        expect(w?.timeline[1]?.reason).toContain('先核对交付格式');
      }
      expect(await client.listRuns()).toMatchObject({ ok: true, value: [] });
    } catch (e) {
      console.log((await page.locator('body').innerText()).slice(-1100));
      throw e;
    } finally {
      await page.close();
      client.dispose();
    }
  },
  40000,
);

it('[PLAN-P15] [WISH-A07] 右键已暂停和已停止的许愿节点均提供删除节点并在确认后永久移除', async () => {
  const sb = createTestSandbox({
    channel: 'test',
    fakeEngines: true,
    envOverrides: { NAN_FAKE_SCRIPT: 'wish-wait' },
  });
  sandboxes.push(sb);
  const server = sb.spawnServer({ env: { CODEX_HOME: join(sb.home, 'codex') } });
  const info = await waitForServer(sb.home, { pid: server.pid });
  const client = new RemoteStudioClient({
    baseUrl: 'http://' + info.host + ':' + info.port,
    token: info.token,
  });
  const page = await (await getBrowser()).newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(8000);
  try {
    const workspaceId = asWorkspaceId('wish-del-ws');
    const planId = asPlanId('wish-del-plan');
    expect(
      await client.registerWorkspace({
        id: workspaceId,
        rootPath: sb.createPlainDir('wish-del-ws'),
        configMode: 'repo',
      }),
    ).toMatchObject({ ok: true });
    expect(
      await client.putConfig(
        'agents',
        'wish-del-agent',
        '---\nschemaVersion: 1\nname: 执行员\nengine: codex\npermission: auto\n---\n核查。',
        CONFIG_IF_MATCH_ABSENT,
        'workspace',
        workspaceId,
      ),
    ).toMatchObject({ ok: true });
    expect(
      await client.dispatch({
        type: 'plan.create',
        planId,
        title: '许愿删除验证',
        scope: { kind: 'workspace', workspaceId },
        defaultWorkspaceId: workspaceId,
        goal: '验证暂停与停止许愿删除',
      }),
    ).toMatchObject({ ok: true });

    for (const [title, action, expectedPhase] of [
      ['已暂停许愿', 'pause', 'paused'],
      ['已停止许愿', 'stop', 'stopped'],
    ] as const) {
      expect(
        await client.dispatch({
          type: 'plan.branch_add',
          planId,
          kind: 'run',
          title,
          goal: title,
          wish: newWish('wish-del-agent'),
          detached: true,
        }),
      ).toMatchObject({ ok: true });
      const created = await client.getPlan(planId);
      const node = created.ok ? created.value.nodes.find((n) => n.title === title) : undefined;
      if (!node) throw Error(`未找到节点 ${title}`);
      expect(
        await client.dispatch({ type: 'plan.branch_confirm', planId, planNodeIds: [node.id] }),
      ).toMatchObject({ ok: true });
      await expect
        .poll(
          async () => {
            const cur = await client.getPlan(planId);
            return cur.ok ? cur.value.nodes.find((n) => n.id === node.id)?.well?.phase : undefined;
          },
          { timeout: 15_000, interval: 100 },
        )
        .toBe('waiting');
      expect(
        await client.dispatch({
          type: 'plan.wish_control',
          planId,
          planNodeId: node.id,
          control: { action },
        }),
      ).toMatchObject({ ok: true });
      await expect
        .poll(
          async () => {
            const cur = await client.getPlan(planId);
            return cur.ok ? cur.value.nodes.find((n) => n.id === node.id)?.well?.phase : undefined;
          },
          { timeout: 15_000, interval: 100 },
        )
        .toBe(expectedPhase);
    }

    const url = new URL(await mintRedeemUrl(info));
    url.searchParams.set('next', '/?view=work&plan=' + planId);
    await page.goto(url.href, { waitUntil: 'networkidle' });

    for (const title of ['已暂停许愿', '已停止许愿']) {
      const card = page.locator('[data-cm-type="plan-node"]').filter({ hasText: title }).first();
      await card.waitFor();
      await card.click({ button: 'right' });
      const menuItem = page.getByTestId('studio-context-menu').getByRole('menuitem', { name: '删除节点' });
      await menuItem.waitFor();
      await expect.poll(() => menuItem.isDisabled(), { timeout: 8_000, interval: 100 }).toBe(false);
      await menuItem.click();
      const dialog = page.locator('dialog.completed-delete-dialog');
      await dialog.waitFor();
      await dialog.getByRole('button', { name: '确认删除' }).click();
      await dialog.waitFor({ state: 'hidden' });
      await card.waitFor({ state: 'hidden' });
    }

    await page.reload({ waitUntil: 'networkidle' });
    expect(await page.locator('[data-cm-type="plan-node"]').filter({ hasText: '已暂停许愿' }).count()).toBe(
      0,
    );
    expect(await page.locator('[data-cm-type="plan-node"]').filter({ hasText: '已停止许愿' }).count()).toBe(
      0,
    );
    const finalPlan = await client.getPlan(planId);
    expect(finalPlan.ok && finalPlan.value.nodes.filter((n) => n.wish)).toEqual([]);
  } finally {
    await page.close();
    client.dispose();
  }
}, 40000);
