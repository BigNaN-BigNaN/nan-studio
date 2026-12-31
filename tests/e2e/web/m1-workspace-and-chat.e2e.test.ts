import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { RemoteStudioClient } from '@nan-studio/client';
import {
  asAgentId,
  asLeaseId,
  asNodeId,
  asPlanId,
  asRunId,
  asWorkId,
  asWorkspaceId,
  type ServerInfo,
} from '@nan-studio/protocol';
import { createTestSandbox, type TestSandbox, waitForServer } from '@nan-studio/test-sandbox';
import { type Browser, chromium, type Locator } from 'playwright';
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
  const res = await fetch(`http://${info.host}:${info.port}/api/auth/ticket`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${info.token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  });
  const body = (await res.json()) as { ticket: string };
  return `http://${info.host}:${info.port}/auth/redeem?ticket=${encodeURIComponent(body.ticket)}`;
}

afterEach(async () => {
  while (sandboxes.length > 0) {
    await sandboxes.pop()!.dispose();
  }
});

afterAll(async () => {
  await browser?.close();
});

async function expectBrandSignature(container: Locator) {
  const signature = container.locator('.brand-signature');
  await signature.waitFor();
  expect(await signature.locator('span').allTextContents()).toEqual([
    '让每一次思考持续接力。',
    'N Agents. N Possibilities.',
  ]);
  expect(await signature.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
}

it('[WEB-A02] [WEB-N04] [AC-17] opens locally without a ticket and shows Chinese chat and handoff labels', async () => {
  const sb = createTestSandbox({ channel: 'test', fakeEngines: true });
  sandboxes.push(sb);
  const rootPath = sb.createPlainDir('chat', {
    '.ns/agents/helper.md': '---\nschemaVersion: 1\nname: 测试助手\nengine: codex\n---\n测试助手。\n',
  });
  sb.spawnServer();
  const info = await waitForServer(sb.home);
  const baseUrl = `http://${info.host}:${info.port}`;
  const client = new RemoteStudioClient({ baseUrl, token: info.token });
  const page = await (await getBrowser()).newPage();
  page.setDefaultTimeout(10000);
  try {
    expect((await client.registerWorkspace({ id: 'chat', rootPath, setCurrent: true })).ok).toBe(true);
    await client.dispatch({
      type: 'plan.create',
      planId: asPlanId('home-history'),
      scope: { kind: 'global' },
      title: '开工记录',
      goal: '访问主页',
    });
    await page.goto(baseUrl);
    await page.getByTestId('brand-home-btn').waitFor();
    expect((await page.request.get(`${baseUrl}/api/plans`)).status()).toBe(200);
    for (const [engine, label] of [
      ['agy', '读取文件'],
      ['codex', '执行命令'],
    ] as const) {
      await page.getByTestId('brand-home-btn').click();
      await page.getByTestId('home-workbench').getByRole('button', { name: '新建单聊' }).click();
      await page.getByTestId('launch-chat-agent-select').selectOption('helper');
      await page.getByTestId('launch-chat-engine-select').selectOption(engine);
      await page.getByTestId('launch-submit-btn').click();
      await page.getByTestId('chat-input').fill('检查文件');
      await page.getByTestId('chat-send-btn').click();
      const tool = page.getByTestId('conv-tool-card');
      await tool.getByText('成功').waitFor();
      expect(await tool.innerText()).toContain(label);
      expect(await tool.innerText()).not.toMatch(/command_execution|read_file/);
    }
    const chatId = await page
      .locator('[data-cm-kind="chat"][data-active="true"]')
      .getAttribute('data-testid');
    expect(chatId).toBeTruthy();
    await page.getByTestId('brand-home-btn').click();
    await page.getByLabel('任务类型').selectOption('chat');
    await page.getByTestId(chatId!).locator('.ns-task-hitarea').click();
    await page.getByTestId('chat-view').getByText('检查文件', { exact: true }).first().waitFor();
    await page.getByLabel('任务类型').selectOption('all');
    await page.getByRole('button', { name: '升格为规划图' }).click();
    await page.getByTestId('runtime-canvas-shell').waitFor();
    await page
      .getByTestId('unified-task-sidebar')
      .getByText(/^对话接力：/)
      .waitFor();
    await page.keyboard.press('ControlOrMeta+Shift+P');
    const palette = page.getByTestId('command-palette');
    await palette.getByRole('tab', { name: '单聊会话' }).click();
    const text = await palette.innerText();
    expect(text).toContain('推进中');
    expect(text).toContain('草稿');
    expect(text).not.toMatch(/active|draft|Handoff:/);
  } finally {
    await page.close();
    client.dispose();
  }
});

it('[WEB-N08] keeps the bilingual signature visible through connection and sign-in on narrow screens', async () => {
  const sb = createTestSandbox({ channel: 'test', fakeEngines: true });
  sandboxes.push(sb);
  sb.spawnServer();
  const info = await waitForServer(sb.home);
  const page = await (await getBrowser()).newPage({ viewport: { width: 360, height: 740 } });
  page.setDefaultTimeout(4500);
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  try {
    await page.route('**/api/hello', async (route) => {
      await pending;
      await route.fulfill({ status: 401, json: { error: { code: 'UNAUTHENTICATED', message: '请登录' } } });
    });
    await page.goto(`http://${info.host}:${info.port}/`, { waitUntil: 'domcontentloaded' });
    await expectBrandSignature(page.getByTestId('studio-boot-loading'));
    release();
    await expectBrandSignature(page.getByTestId('auth-required-gate'));
    expect(await page.getByText('Studio', { exact: true }).isVisible()).toBe(true);
    expect(await page.getByTestId('auth-signin-btn').isVisible()).toBe(true);
  } finally {
    release();
    await page.close();
  }
});

it('[WEB-N02] [WEB-N05] switches workspace in place and keeps the asset category separate from assistant settings', async () => {
  const sb = createTestSandbox({ channel: 'test', fakeEngines: true });
  sandboxes.push(sb);
  sb.spawnServer();
  const info = await waitForServer(sb.home);
  const baseUrl = `http://${info.host}:${info.port}`;
  const client = new RemoteStudioClient({ baseUrl, token: info.token });
  const page = await (await getBrowser()).newPage({ viewport: { width: 1360, height: 820 } });
  page.setDefaultTimeout(6000);
  const el = (id: string) => page.getByTestId(id);
  try {
    const snapshot = await client.getConfigSnapshot();
    if (!snapshot.ok) throw Error(snapshot.error.message);
    const saved = await client.putConfig(
      'workspaces',
      'workspaces',
      JSON.stringify({
        schemaVersion: 1,
        activeWorkspaceId: 'first',
        workspaces: [
          { id: 'first', title: '第一项目', rootPath: sb.createPlainDir('first', {}), isolation: 'serial' },
          {
            id: 'second',
            title: '第二项目',
            alias: '示例项目',
            rootPath: sb.createPlainDir('second', {}),
            isolation: 'serial',
          },
        ],
      }),
      snapshot.value.workspacesEtag,
    );
    if (!saved.ok) throw Error(saved.error.message);
    await page.goto(baseUrl + '/?view=agents');
    await el('hub-tab-wishes').click();
    await el('topbar-workspace-btn').click();
    await el('command-palette-input').fill('示例项目');
    await el('cmd-palette-row-ws:second').click();
    await el('topbar-workspace-btn').getByText('示例项目').waitFor();
    expect(await el('hub-tab-wishes').getAttribute('aria-selected')).toBe('true');
    const result = await client.getConfigSnapshot();
    expect(result.ok && result.value.activeWorkspaceId).toBe('second');
    await page.keyboard.press('Alt+6');
    await el('assistant-settings-view').waitFor();
    expect(await el('settings-tab-assistant').getAttribute('aria-selected')).toBe('true');
    await page.goto(baseUrl + '/?view=assistant');
    await el('assistant-settings-view').waitFor();
    expect(await el('nav-settings').getAttribute('aria-current')).toBe('page');
    await page.keyboard.press('Alt+2');
    await el('hub-tab-wishes').waitFor();
    expect(await el('hub-tab-wishes').getAttribute('aria-selected')).toBe('true');
    expect(await el('nav-assets').getAttribute('aria-current')).toBe('page');
    await page.setViewportSize({ width: 390, height: 844 });
    const tabs = el('agent-center-view').getByRole('tablist', { name: '资产大类' }).getByRole('tab');
    const tops = await tabs.evaluateAll((items) => items.map((item) => item.getBoundingClientRect().top));
    expect(tops[0]).toBe(tops[1]);
    expect(tops[2]).toBe(tops[3]);
    expect(tops[2]).toBeGreaterThan(tops[0]!);
    await page.getByRole('button', { name: '＋ 新建模板' }).click();
    await page.getByLabel('团队名称').fill('保留未保存的模板');
    await el('topbar-workspace-btn').click();
    const dialog = page.waitForEvent('dialog').then(async (popup) => {
      const message = popup.message();
      await popup.dismiss();
      return message;
    });
    await el('cmd-palette-row-ws:first').click();
    expect(await dialog).toContain('未保存');
    expect(await page.getByLabel('团队名称').inputValue()).toBe('保留未保存的模板');
    expect(await el('topbar-workspace-btn').textContent()).toContain('示例项目');
  } finally {
    client.dispose();
    await page.close();
  }
});

it('[CHAT-A04] [CHAT-A05] [CHAT-A06] [WS-C01] [WS-C04] keeps the compact agent directory aligned and layer-aware', async () => {
  const sb = createTestSandbox({ channel: 'test', fakeEngines: true });
  sandboxes.push(sb);
  const description = '核对工作区内的配置、权限与资源锁。'.repeat(10);
  const profiles = {
    activeProfileId: 'first',
    profiles: [
      { id: 'first', name: '标准', engine: 'codex', modelConfig: { model: 'model-a' } },
      { id: 'second', name: '快速', engine: 'codex', modelConfig: { model: 'model-b' } },
    ],
  };
  const multi = `---\nschemaVersion: 1\nname: 答疑\ndescription: ${description}\nengine: codex\nmodelProfiles: ${JSON.stringify(profiles)}\n---\n答疑\n`;
  const missing = `@missing-${'x'.repeat(60)}`;
  const rootPath = sb.createPlainDir('compact', {
    '.ns/agents/studio-guide.md': multi,
    '.ns/agents/broken.md': multi.replace('model-b', missing),
    '.ns/agents/simple.md':
      '---\nschemaVersion: 1\nname: 审查\nengine: codex\nmodel: long-model-name-for-review\n---\n审查\n',
  });
  sb.spawnServer();
  const info = await waitForServer(sb.home);
  const client = new RemoteStudioClient({ baseUrl: `http://${info.host}:${info.port}`, token: info.token });
  const page = await (await getBrowser()).newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(5000);
  try {
    for (const id of ['studio-guide', 'broken']) {
      const saved = await client.putConfig('agents', id, multi, '*', 'global');
      if (!saved.ok) throw Error(saved.error.message);
    }
    const reg = await client.registerWorkspace({
      id: 'compact',
      rootPath,
      configMode: 'repo',
      setCurrent: true,
    });
    if (!reg.ok) throw Error(reg.error.message);
    await page.goto(await mintRedeemUrl(info), { waitUntil: 'networkidle' });
    await page.getByTestId('nav-assets').click();
    const guide = page.getByTestId('agent-row-studio-guide');
    const simple = page.getByTestId('agent-row-simple');
    const broken = page.getByTestId('agent-row-broken');
    const source = page.getByTestId('agent-source-filter');
    const select = page.getByTestId('agent-profile-active-studio-guide');
    const detail = page.getByTestId('agent-edit-modal');
    const confirm = page.getByRole('alertdialog');
    const restore = guide.getByRole('button', { name: '恢复' });
    const remove = simple.getByRole('button', { name: '删除' });

    await guide.waitFor();
    expect(await guide.locator('.pill').allTextContents()).toEqual(['工作区 · 已覆盖']);
    expect(await simple.locator('select').count()).toBe(0);
    expect(await simple.locator('.directory-model strong').innerText()).toBe('codex · 默认方案');
    const columns = [];
    for (const row of [guide, simple]) {
      const layout = await row.evaluate((el) => {
        const plan = el.querySelector('.directory-model :is(strong, select)')!.getBoundingClientRect();
        const model = el.querySelector('.directory-model .muted')!.getBoundingClientRect();
        return {
          height: el.getBoundingClientRect().height,
          columns: [plan.left, model.left],
          offset: Math.abs(plan.top + plan.height / 2 - model.top - model.height / 2),
        };
      });
      expect(layout.height).toBeGreaterThanOrEqual(58);
      expect(layout.height).toBeLessThanOrEqual(64);
      expect(layout.offset).toBeLessThan(1);
      columns.push(layout.columns);
    }
    expect(columns[0]).toEqual(columns[1]);
    expect(
      await guide
        .locator('.directory-identity .muted')
        .evaluate(
          (el) => el.scrollWidth > el.clientWidth && getComputedStyle(el).textOverflow === 'ellipsis',
        ),
    ).toBe(true);
    await guide.click();
    expect(await page.getByTestId('agent-edit-desc-input').inputValue()).toBe(description);
    await page.getByTestId('agent-edit-cancel-btn').click();
    // [CHAT-A08] A rejected switch must leave the selected profile and its summary in sync.
    await page.route(
      '**/api/config/agents/studio-guide',
      (route) =>
        route.fulfill({ status: 409, json: { error: { code: 'CONFIG_CONFLICT', message: '版本冲突' } } }),
      { times: 1 },
    );
    await select.selectOption('second');
    await page.getByRole('alert').filter({ hasText: '配置已更新' }).waitFor();
    expect(await select.inputValue()).toBe('first');
    expect(await guide.locator('.directory-model .muted').innerText()).toBe('model-a');
    await select.selectOption('second');
    await guide.locator('.directory-model .muted').filter({ hasText: 'model-b' }).waitFor();
    expect(await detail.count()).toBe(0);

    await source.selectOption('global');
    expect(await guide.locator('.pill').innerText()).toBe('全局 · 被覆盖');
    expect(await select.isDisabled()).toBe(true);
    await restore.click();
    expect(await confirm.innerText()).toContain('工作区定义不受影响');
    await page.keyboard.press('Escape');
    await source.selectOption('builtin');
    expect(await guide.locator('.directory-actions button').count()).toBe(0);
    await source.selectOption('workspace');
    await restore.hover();
    expect(await restore.evaluate((el) => getComputedStyle(el, '::after').content)).toContain('恢复');
    await restore.click();
    expect(await confirm.innerText()).toContain('恢复使用全局定义');
    expect(await detail.count()).toBe(0);
    await confirm.getByText('取消').click();
    expect(await select.inputValue()).toBe('second');
    await page.getByTestId('agent-item-simple').focus();
    await page.keyboard.press('Tab');
    expect(await remove.evaluate((el) => getComputedStyle(el, '::after').content)).toContain('删除');
    await page.keyboard.press('Enter');
    expect(await confirm.innerText()).toContain('无法再选择');
    await confirm.getByText('取消').click();
    await page.reload({ waitUntil: 'networkidle' });
    await page.getByTestId('nav-assets').click();
    await simple.waitFor();
    expect(await select.inputValue()).toBe('second');

    await page.setViewportSize({ width: 390, height: 844 });
    expect(await broken.locator('.pill').innerText()).toBe('工作区 · 已覆盖');
    const issue = broken.locator('.agent-list-issue');
    expect(await issue.innerText()).toContain(missing);
    expect(
      await issue.evaluate((el) => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight),
    ).toBe(true);
    expect(
      await simple.evaluate((el) => {
        const model = el.querySelector('.directory-model .muted')!.getBoundingClientRect();
        const action = el.querySelector('.directory-actions button')!.getBoundingClientRect();
        return (
          (model.top >= action.bottom || model.right <= action.left) &&
          document.documentElement.scrollWidth <= innerWidth
        );
      }),
    ).toBe(true);
    await restore.click();
    await page.getByTestId('agent-confirm-remove').click();
    await confirm.waitFor({ state: 'hidden' });
    await guide.getByText('全局 · 已覆盖').waitFor();
    await remove.click();
    await page.getByTestId('agent-confirm-remove').click();
    await simple.waitFor({ state: 'detached' });
    expect(await confirm.count()).toBe(0);
  } finally {
    client.dispose();
    await page.close();
  }
});

describe('M1 Web E2E: Chinese UI, arbitrary workspace .ns init, agents+assets, multi-turn chat, ask & engine probe', () => {
  it('[WS-M04] completes full M1 Chinese Web journey without touching prod or defaulting to Canvas', async () => {
    const sb = createTestSandbox({ channel: 'dev', fakeEngines: true });
    sandboxes.push(sb);
    const mockLlm = await sb.startMockOpenAiServer();
    const plainDir = sb.createPlainDir('my-plain-workspace', { 'hello.txt': 'world\n' });

    const srv = sb.spawnServer({
      env: {
        OPENAI_API_KEY: 'sk-web-m1',
        CODEX_HOME: join(sb.home, 'codex'),
        HOME: sb.home,
        USERPROFILE: sb.home,
      },
    });
    const info = await waitForServer(sb.home);
    const baseUrl = `http://${info.host}:${info.port}`;
    const client = new RemoteStudioClient({ baseUrl, token: info.token });

    // Configure native provider + ask agent on server
    const snap = await client.getConfigSnapshot();
    expect(snap.ok).toBe(true);
    if (snap.ok) {
      await client.putConfig(
        'settings',
        'settings',
        JSON.stringify(
          {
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
          },
          null,
          2,
        ),
        snap.value.settingsEtag,
      );
      await client.putConfig(
        'agents',
        'native-asker',
        '---\nschemaVersion: 1\nname: 原生问答助手\nengine: native\nmodel: gpt-m1\npermission: ask\n---\n你是中文全能助手。\n',
        '*',
      );
    }

    const b = await getBrowser();
    const ctx = await b.newContext();
    const page = await ctx.newPage();

    // 1. Open root URL -> Chinese UI, slim left rail, no Federation, lands on the readiness checklist
    await page.goto(await mintRedeemUrl(info), { waitUntil: 'networkidle' });
    await page.getByTestId('studio-app').waitFor({ state: 'visible' });
    expect(await page.getByTestId('nav-work').count()).toBe(0);
    expect(await page.getByTestId('nav-workspaces').count()).toBe(1);
    expect(await page.getByTestId('nav-agents').count()).toBe(0);
    expect(await page.getByTestId('nav-assets').textContent()).toContain('资产中心');
    expect(await page.getByTestId('nav-settings').textContent()).toContain('设置');
    expect(await page.getByTestId('nav-federation').count()).toBe(0);
    expect(await page.getByTestId('runtime-canvas-shell').count()).toBe(0);

    // [WEB-N01] First use starts with the four checks, including workspace setup.
    const checklist = page.getByTestId('home-checklist');
    await checklist.waitFor();
    await expectBrandSignature(checklist);
    expect(await checklist.locator('.desk-check').count()).toBe(4);
    await checklist.locator('.desk-check').nth(1).getByRole('button').click();
    expect(await page.getByTestId('nav-workspaces').getAttribute('aria-current')).toBe('page');
    await page.getByTestId('workspaces-view').waitFor({ state: 'visible' });
    await page.getByTestId('workspaces-empty-state').waitFor({ state: 'visible' });

    // 2. Open in-app directory browser modal -> real /api/workspaces/browse -> pick -> auto-inspect -> set alias -> init <root>/.ns/
    await page.route('**/api/workspaces/browse', async (route) => {
      const reqUrl = new URL(route.request().url());
      if (!reqUrl.searchParams.has('path')) {
        reqUrl.searchParams.set('path', dirname(plainDir));
        await route.continue({ url: reqUrl.toString() });
        return;
      }
      await route.continue();
    });
    await page.getByRole('button', { name: /添加工作区/ }).click();
    await page.getByTestId('workspace-pick-dir-btn').click();
    await page.getByTestId('dir-picker-modal').waitFor({ state: 'visible' });
    await page.getByTestId('dir-picker-choose-my-plain-workspace').click();
    await page.getByTestId('dir-picker-modal').waitFor({ state: 'hidden' });
    await page.getByTestId('workspace-inspect-preview').waitFor({ state: 'visible' });
    expect(await page.getByTestId('workspace-selected-path').textContent()).toContain(plainDir);
    expect(await page.getByTestId('workspace-inspect-preview').textContent()).toContain('普通目录（非 Git）');
    await page.getByTestId('workspace-alias-input').fill('核心项目');

    await page.getByTestId('workspace-submit-btn').click();
    await page.getByTestId('workspace-card-my-plain-workspace').waitFor({ state: 'visible' });
    const wsCardText = await page.getByTestId('workspace-card-my-plain-workspace').textContent();
    expect(wsCardText).toContain('.ns 已就绪');
    expect(wsCardText).toContain('核心项目');
    const panel = page.getByTestId('workspaces-view');
    const engines: string[] = [];
    page.on('request', (request) => {
      if (request.url().endsWith('/api/workspaces/mcp')) engines.push(request.postDataJSON().engine);
    });
    await panel.getByRole('button', { name: 'MCP 连接', exact: true }).click();
    await panel.getByText('没有匹配的 MCP 服务').waitFor();
    expect([...new Set(engines)]).toEqual(['codex']);
    await panel.getByRole('button', { name: /添加 MCP/ }).click();
    await panel.getByPlaceholder('服务名称').fill('sample');
    await panel.getByPlaceholder('https://example.com/mcp').fill('https://example.invalid/mcp');
    page.once('dialog', (dialog) => void dialog.accept());
    await panel.getByRole('button', { name: '确认写入' }).click();
    const toggle = panel.getByRole('switch', { name: 'sample' });
    await toggle.waitFor();
    // Keep the test independent of installed CLIs, OAuth providers and real service endpoints.
    let authorized = false;
    let checks = 0;
    const mockMcp = async (route: import('playwright').Route) => {
      const { action } = route.request().postDataJSON();
      if (action === 'login') {
        expect(route.request().postDataJSON().name).toBe('sample');
        authorized = true;
      }
      if (action === 'check' && ++checks === 2) {
        await route.fulfill({
          status: 500,
          json: { error: { code: 'INTERNAL_ERROR', message: '模拟离线' } },
        });
        return;
      }
      const layer = { enabled: true, target: 'https://example.invalid' };
      await route.fulfill({
        json: {
          installed: true,
          revision: 'mock-v1',
          workspacePath: 'project',
          userPath: 'user',
          warning: '',
          rows: [
            {
              name: 'sample',
              workspace: layer,
              user: null,
              effective: layer,
              tools: [],
              connection: action === 'login' ? '已连接' : action === 'check' ? '待认证' : '未检测',
              auth: action === 'login' ? '已授权' : action === 'check' ? '待认证' : '未知',
            },
            {
              name: 'other',
              workspace: layer,
              user: null,
              effective: layer,
              tools: [],
              connection: action === 'check' ? '连接失败' : '未检测',
              auth: '未知',
            },
          ],
        },
      });
    };
    await page.route('**/api/workspaces/mcp', mockMcp);
    for (let visit = 0; visit < 2; visit++) {
      await panel.getByRole('button', { name: '概览', exact: true }).click();
      await panel
        .locator('nav')
        .getByRole('button', { name: /MCP 连接/ })
        .click();
      await panel.locator('.ws-dot[data-state="auth"]').waitFor();
      expect(checks).toBe(1);
      await panel.getByText('连接失败', { exact: true }).waitFor();
    }
    await panel.getByRole('button', { name: '去认证' }).click();
    await panel.locator('.ws-dot[data-state="ok"]').waitFor();
    expect(authorized).toBe(true);
    expect(checks).toBe(1);
    await panel.getByText('连接失败', { exact: true }).waitFor();
    await panel.getByRole('button', { name: '重新检测' }).click();
    await panel.getByText('模拟离线', { exact: false }).waitFor({ timeout: 4000 });
    expect(checks).toBe(2);
    await panel.locator('.ws-dot[data-state="ok"]').waitFor();

    await page.unroute('**/api/workspaces/mcp', mockMcp);
    await panel.getByRole('button', { name: '刷新配置' }).click();
    await panel.locator('.ws-dot[data-state="idle"]').waitFor();

    await toggle.click();
    await panel.getByText('已关闭', { exact: true }).waitFor();
    await panel.getByRole('button', { name: 'Cursor', exact: true }).click();
    await panel.getByText('没有匹配的 MCP 服务').waitFor();
    expect([...new Set(engines)]).toEqual(['codex', 'cursor']);
    await panel.getByRole('button', { name: '概览', exact: true }).click();
    expect(await page.getByTestId('topbar-workspace-btn').textContent()).toContain('核心项目');
    const statusBar = page.getByTestId('studio-statusbar');
    expect(await statusBar.textContent()).not.toContain('核心项目');
    await statusBar.getByText('已连接', { exact: true }).waitFor();
    await statusBar.getByRole('button', { name: /运行中 .*待处理/ }).waitFor();
    await page.getByTestId('topbar-workspace-btn').click();
    await page.getByRole('tab', { name: '工作区', exact: true, selected: true }).waitFor();
    await page.getByTestId('command-palette-input').fill('核心项目');
    await page.getByRole('option', { name: /核心项目/ }).click();
    await page.getByTestId('workspaces-view').waitFor();
    expect(existsSync(join(plainDir, '.ns', 'README.md'))).toBe(true);

    // 3. Agents Center -> verify 0 builtin agents (only pre-seeded native-asker), create custom developer agent -> unconfigured default warning + assets viewer + override guide -> click "新对话"
    await page.getByTestId('nav-assets').click();
    await page.getByTestId('agent-center-view').waitFor({ state: 'visible' });
    // [WORK-W07] Cold entry, a breakpoint change and manual fit must use the visible stage.
    const desktop = page.viewportSize();
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByTestId('hub-tab-flows').click();
    const openEditor = async () => {
      await page.getByTestId('lf-create-btn').click();
      await page.locator('.lf-rf-stage .react-flow__node').first().waitFor();
    };
    const checkFit = async () => {
      await page.waitForFunction(() => {
        const rect = document.querySelector('.lf-rf-stage')?.getBoundingClientRect();
        const nodes = [
          ...document.querySelectorAll('.lf-rf-stage .react-flow__node, .lf-rf-stage .plan-zoom-bar'),
        ];
        return (
          rect &&
          nodes.length >= 5 &&
          nodes.every((n) => {
            const r = n.getBoundingClientRect();
            return (
              r.width > 0 &&
              r.height > 0 &&
              r.left >= rect.left + 4 &&
              r.right <= rect.right - 4 &&
              r.top >= rect.top - 1 &&
              r.bottom <= rect.bottom + 1
            );
          })
        );
      });
    };
    await openEditor();
    await checkFit();
    const editor = page.getByTestId('subplan-workspace');
    await editor.getByRole('button', { name: '返回', exact: true }).click();
    await page.setViewportSize({ width: 1440, height: 900 });
    await openEditor();
    await checkFit();
    await page.setViewportSize({ width: 390, height: 844 });
    await checkFit();
    await editor.getByRole('button', { name: '适应画布', exact: true }).click();
    await page.getByTestId('lf-node-step_1').dblclick();
    await editor.getByText('模型与权限', { exact: true }).waitFor({ state: 'visible' });
    const modelInput = page.getByTestId('node-model-config');
    await modelInput.focus();
    expect(await modelInput.evaluate((e) => document.activeElement === e)).toBe(true);
    await checkFit();
    await modelInput.click();
    const modelPanel = page.locator('.mb-popover:popover-open');
    expect(
      await modelPanel.evaluate(
        (el) => el.getBoundingClientRect().right <= innerWidth && el.scrollWidth <= el.clientWidth,
      ),
    ).toBe(true);
    await modelPanel.locator('[data-choice="codex-fast"]').click();
    expect(await modelInput.innerText()).toContain('codex-fast');
    expect(await modelPanel.count()).toBe(0);
    await page.getByTestId('lf-node-step_1').locator('.model-badge[data-model="codex-fast"]').waitFor();
    await editor.getByRole('button', { name: '返回', exact: true }).click();
    await editor.getByText('放弃修改').click();
    if (desktop) await page.setViewportSize(desktop);
    await page.getByTestId('hub-tab-agents').click();
    for (const id of ['researcher', 'developer', 'reviewer', 'orchestrator']) {
      expect(await page.getByTestId(`agent-item-${id}`).count()).toBe(0);
    }
    await page.getByTestId('agent-create-btn').click();
    await page.getByTestId('agent-edit-modal').waitFor({ state: 'visible' });
    await page.getByTestId('agent-edit-id-input').fill('developer');
    await page.getByTestId('agent-edit-name-input').fill('自建工程师');
    await page.getByTestId('agent-edit-engine-select').selectOption('codex');
    await page.getByTestId('agent-edit-save-btn').click();
    await page.getByTestId('agent-edit-modal').waitFor({ state: 'hidden' });
    await page.getByTestId('agent-item-developer').waitFor({ state: 'visible' });

    // [CHAT-A05] Creation returns to the directory. Click row directly to open unified direct-edit dialog.
    await page.getByTestId('agent-item-developer').click();
    await page.getByTestId('agent-edit-modal').waitFor({ state: 'visible' });
    await expect.poll(() => page.getByTestId('agent-edit-name-input').inputValue()).toBe('自建工程师');
    expect(await page.locator('.profile-row .model-badge').count()).toBe(1);
    expect(await page.locator('.profile-row .model-badge').getAttribute('title')).toMatch(/默认|引擎选择/);
    expect(await page.getByTestId('assets-override-guide').count()).toBe(0);
    await page.getByTestId('agent-detail-tab-assets').click();
    await page.getByTestId('asset-content-viewer').waitFor({ state: 'visible' });
    await page.getByTestId('agent-detail-tab-basic').click();
    await page.getByTestId('agent-edit-cancel-btn').click();
    await page.getByTestId('agent-edit-modal').waitFor({ state: 'hidden' });

    await client.dispatch({
      type: 'plan.create',
      planId: asPlanId('home-history'),
      scope: { kind: 'global' },
      title: '开工记录',
      goal: '访问主页',
    });
    // [CHAT-A06] Directory removes chat launch & temp-options buttons; launch via unified LaunchTaskModal instead
    expect(await page.getByTestId('agent-row-developer').getByTestId('agent-chat-options-btn').count()).toBe(
      0,
    );
    expect(await page.getByTestId('agent-row-developer').getByTestId('agent-start-chat-btn').count()).toBe(0);
    await page.getByTestId('brand-home-btn').click();
    await page.getByTestId('home-workbench').getByRole('button', { name: '新建单聊' }).click();
    await page.getByTestId('launch-task-modal').waitFor({ state: 'visible' });
    await page.getByTestId('launch-chat-agent-select').selectOption('developer');
    await page.getByTestId('launch-chat-engine-select').selectOption('agy');
    await page.getByTestId('launch-submit-btn').click();
    await page.getByTestId('launch-task-modal').waitFor({ state: 'hidden' });

    // 4. Multi-turn chat in ChatView (agy) via unified ConversationTranscript
    await page.getByTestId('chat-view').waitFor({ state: 'visible' });
    await page.getByTestId('chat-input').fill('你好 AGY，第一轮');
    await page.getByTestId('chat-send-btn').click();
    await page.waitForFunction(
      () => (document.body.textContent ?? '').includes('AGY turn complete'),
      undefined,
      {
        timeout: 10_000,
      },
    );
    expect(await page.getByTestId('conv-assistant-turn').count()).toBeGreaterThan(0);

    await page.getByTestId('chat-input').fill('继续第二轮');
    await page.getByTestId('chat-send-btn').click();
    await page.waitForFunction(
      () => (document.body.textContent ?? '').includes('AGY resumed complete'),
      undefined,
      {
        timeout: 10_000,
      },
    );

    // 5. Native agent Ask permission UI flow (Allow) launched via unified LaunchTaskModal
    await page.getByTestId('unified-task-sidebar').waitFor({ state: 'visible' });
    await page.getByTestId('brand-home-btn').click();
    await page.getByTestId('home-workbench').getByRole('button', { name: '新建单聊' }).click();
    await page.getByTestId('launch-task-modal').waitFor({ state: 'visible' });
    await page.getByTestId('launch-chat-agent-select').selectOption('native-asker');
    await page.getByTestId('launch-chat-engine-select').selectOption('');
    await page.getByTestId('launch-submit-btn').click();
    await page.getByTestId('launch-task-modal').waitFor({ state: 'hidden' });
    await page.waitForTimeout(250);
    await page.getByTestId('chat-input').fill('请执行 trigger-ask 测试授权');
    await page.getByTestId('chat-send-btn').click();

    await page.getByTestId('chat-permission-card').waitFor({ state: 'visible', timeout: 10_000 });
    // [WEB-N07] A second pending permission must not steal the first chat's request.
    const firstInbox = await client.getInbox();
    if (!firstInbox.ok) throw new Error(firstInbox.error.message);
    const ask = firstInbox.value.find((item) => item.kind === 'permission');
    if (ask?.kind !== 'permission') throw new Error('缺少首次权限确认');
    const secondaryConfig = await client.getConfigSnapshot();
    if (!secondaryConfig.ok || !secondaryConfig.value.activeWorkspaceId) throw new Error('无可用工作区');
    const secondId = asRunId('ask-secondary');
    expect(
      (
        await client.dispatch({
          type: 'run.create',
          runId: secondId,
          title: '第二条授权',
          workspaceId: secondaryConfig.value.activeWorkspaceId,
          agentId: asAgentId('native-asker'),
        })
      ).ok,
    ).toBe(true);
    expect((await client.dispatch({ type: 'run.send', runId: secondId, text: 'trigger-ask' })).ok).toBe(true);
    await page.getByTestId('brand-home-btn').click();
    const requests = page.locator('.desk-row').filter({ hasText: '授权' });
    await requests.filter({ hasText: '第二条授权' }).waitFor();
    await requests.filter({ hasNotText: '第二条授权' }).first().click();
    await page.getByTestId('chat-permission-card').waitFor();
    await page.getByTestId('chat-permission-allow-btn').click();
    await expect
      .poll(async () => {
        const current = await client.getInbox();
        return current.ok ? current.value.filter((i) => i.kind === 'permission').map((i) => i.runId) : [];
      })
      .toEqual([secondId]);
    const approved = await client.getRun(ask.runId);
    expect(approved.ok && approved.value.pendingPermission === null).toBe(true);

    await page.waitForFunction(
      () => (document.body.textContent ?? '').includes('工具执行结果已处理'),
      undefined,
      {
        timeout: 10_000,
      },
    );

    // [WEB-N07] Keep the real pending run and request. Project only the branch ownership in this fixture.
    const ownerId = asPlanId('merge-approval');
    expect(
      (
        await client.dispatch({
          type: 'plan.create',
          planId: ownerId,
          scope: { kind: 'workspace', workspaceId: secondaryConfig.value.activeWorkspaceId },
          title: '合入验收',
          goal: '验证授权面板',
        })
      ).ok,
    ).toBe(true);
    const pending = await client.getInbox();
    if (!pending.ok) throw new Error(pending.error.message);
    const outstanding = pending.value.find((i) => i.kind === 'permission' && i.runId === secondId);
    if (outstanding?.kind !== 'permission') throw new Error('第二条请求已过期');
    const projected = { ...outstanding, planId: ownerId, leaseId: asLeaseId('blocked-branch') };
    await page.route('**/api/inbox', (route) => route.fulfill({ json: { items: [projected] } }));
    await page.getByTestId('brand-home-btn').click();
    await page.getByTestId('nav-refresh-btn').click();
    const branchRow = page.locator('.desk-row').filter({ hasText: '合入验收' });
    await branchRow.click({ timeout: 5000 });
    await page.getByTestId('node-conv-permission-card').waitFor({ timeout: 6000 });
    expect(await page.getByRole('dialog', { name: /解决分支冲突/ }).isVisible()).toBe(true);
    const originalPending = await client.getRun(secondId);
    expect(originalPending.ok && originalPending.value.pendingPermission?.requestId).toBe(
      outstanding.requestId,
    );
    await page.keyboard.press('Escape');
    await page.unroute('**/api/inbox');
    expect(
      (
        await client.dispatch({
          type: 'permission.decide',
          runId: secondId,
          requestId: outstanding.requestId,
          decision: 'deny',
        })
      ).ok,
    ).toBe(true);

    // 6. Settings -> Engines sub-tab -> Probe all engines, configure alias & star default, verify auth status, model list & refresh, and update modal + login job panel
    await page.getByTestId('nav-engines').click();
    await page.getByTestId('settings-view').waitFor({ state: 'visible' });
    await page.getByTestId('settings-tab-engines').click();
    await page.getByTestId('engines-probe-btn').click();
    await page.waitForTimeout(600);
    for (const engId of ['agy', 'cursor', 'codebuddy', 'codex', 'native']) {
      expect(await page.getByTestId(`engine-card-${engId}`).textContent()).toContain('已就绪');
    }
    await page.waitForFunction(
      () =>
        (document.querySelector('[data-testid="engine-auth-badge-cursor"]')?.textContent ?? '').includes(
          '已登录',
        ),
      undefined,
      { timeout: 10_000 },
    );
    await page.getByTestId('engine-default-model-agy').click();
    await page.getByTestId('engine-models-refresh-agy').click();
    await page.locator('.mb-popover:popover-open').getByLabel('搜索模型').press('Escape');
    await page.waitForFunction(
      () =>
        (document.querySelector('[data-testid="engine-card-agy"]')?.textContent ?? '').includes(
          'claude-sonnet-4-5',
        ),
      undefined,
      { timeout: 10_000 },
    );

    // Add alias fast -> claude-sonnet-4-5 on agy, star as default -> persists defaultModel: "@fast"
    await page.getByTestId('engine-alias-add-btn-agy').click();
    await page.getByTestId('engine-alias-name-input-agy').fill('fast');
    await page.getByTestId('engine-alias-target-input-agy').fill('claude-sonnet-4-5');
    await page.getByTestId('engine-alias-save-btn-agy').click();
    await page.getByTestId('engine-defaults-agy').getByText('管理假名').click();
    await page.getByTestId('engine-alias-row-agy-fast').waitFor({ state: 'visible' });
    await page.getByTestId('engine-alias-star-agy-fast').click();
    await page.getByTestId('engine-defaults-agy').getByRole('button', { name: '保存默认' }).click();
    await page.waitForFunction(
      () =>
        (document.querySelector('[data-testid="engine-default-status-agy"]')?.textContent ?? '').includes(
          'claude-sonnet-4-5',
        ),
      undefined,
      { timeout: 10_000 },
    );
    const afterSettingsSnap = await client.getConfigSnapshot();
    expect(afterSettingsSnap.ok).toBe(true);
    if (afterSettingsSnap.ok) {
      expect(afterSettingsSnap.value.settings.engines['agy']?.defaultModel).toBe('@fast');
      expect(afterSettingsSnap.value.settings.engines['agy']?.aliases?.['fast']).toBe('claude-sonnet-4-5');
    }

    // Open update confirmation modal for cursor and start update job
    await page.locator('.engine-list button').filter({ hasText: 'Cursor' }).click();
    await page.getByTestId('engine-card-cursor').locator('summary').filter({ hasText: '账号与维护' }).click();
    await page.getByTestId('engine-update-btn-cursor').click();
    await page.getByTestId('engine-confirm-modal').waitFor({ state: 'visible' });
    expect(await page.getByTestId('engine-confirm-modal').textContent()).toContain('cursor-agent update');
    await page.getByTestId('engine-confirm-submit-btn').click();
    await page.getByTestId('engine-confirm-modal').waitFor({ state: 'hidden' });
    await page.waitForFunction(
      () =>
        (document.querySelector('[data-testid="engine-card-cursor"]')?.textContent ?? '').includes('已完成'),
      undefined,
      { timeout: 10_000 },
    );

    // Verify LaunchTaskModal ModelSelect lists @fast (✦ fast → claude-sonnet-4-5) and detected CLI models, and persists @fast
    await page.getByTestId('unified-task-sidebar').waitFor({ state: 'visible' });
    await page.getByTestId('brand-home-btn').click();
    await page.getByTestId('home-workbench').getByRole('button', { name: '新建单聊' }).click();
    await page.getByTestId('launch-task-modal').waitFor({ state: 'visible' });
    await page.getByTestId('launch-chat-engine-select').selectOption('agy');
    const launchModel = page.getByTestId('launch-chat-model-input');
    await launchModel.click();
    const modelSelectText = await modelPanel.textContent();
    expect(modelSelectText).toContain('Claude Sonnet 4.5');
    expect(modelSelectText).toContain('@fast → claude-sonnet-4-5');
    await modelPanel.locator('[data-choice="@fast"]').click();
    expect(await launchModel.innerText()).toContain('@fast');
    expect(await page.locator('[data-testid=launch-panel-chat] .model-badge .mb-icon').count()).toBe(1);
    expect(await modelPanel.count()).toBe(0);
    await page.keyboard.press('Escape');
    await page.getByTestId('launch-task-modal').waitFor({ state: 'hidden' });

    // 9. Assets Center deep flow: system-strategy toggle -> create Prompt with slots -> Agent capsule ref -> CLI Unified Diff sync
    await page.getByTestId('nav-assets').click();
    await page.getByTestId('agent-center-view').waitFor({ state: 'visible' });

    await page.getByTestId('hub-tab-assets').click();
    await page.getByTestId('toggle-system-prompts').waitFor({ state: 'visible' });
    expect(await page.getByTestId('asset-row-prompts-orchestrator-qa').count()).toBe(0);
    await page.getByTestId('toggle-system-prompts').check();
    await page.getByTestId('asset-row-prompts-orchestrator-qa').waitFor({ state: 'visible' });

    // Create a parameterized Prompt asset in workspace layer
    await page.getByTestId('asset-kind-tab-prompts').click();
    await page.getByTestId('asset-create-btn').click();
    await page.getByTestId('asset-detail-modal').waitFor({ state: 'visible' });
    await page.getByTestId('asset-edit-id-input').fill('e2e-review');
    await page.getByTestId('asset-edit-title-input').fill('E2E 审查模板');
    await page.getByTestId('asset-edit-save-btn').click();
    await page.getByTestId('asset-detail-modal').waitFor({ state: 'hidden' });
    await page.getByTestId('asset-row-prompts-e2e-review').waitFor({ state: 'visible' });

    // Switch to Agents tab, edit developer in the shared modal [CHAT-A05], insert Prompt reference capsule with args, and verify expanded preview
    await page.getByTestId('hub-tab-agents').click();
    // [CHAT-A08] Seed a pre-profile definition with custom timeouts in this sandbox.
    const currentConfig = await client.getConfigSnapshot();
    if (!currentConfig.ok) throw Error(currentConfig.error.message);
    const scope = currentConfig.value.workspaces.find((w) => w.rootPath === plainDir);
    if (!scope) throw Error('missing workspace');
    const readDeveloper = async () => {
      const config = await client.getConfigSnapshot(scope.id);
      if (!config.ok) throw Error(config.error.message);
      const entry = config.value.agents.find((a) => a.id === 'developer');
      if (!entry?.config) throw Error('missing developer');
      return entry;
    };
    const original = await readDeveloper();
    const legacy = [
      '---',
      'schemaVersion: 1',
      'name: 自建工程师',
      'engine: codex',
      'permission: read_only',
      'timeouts: { idleSec: 123, hardSec: 456 }',
      '---',
      '请按要求完成 {{input}}',
      '',
    ].join('\n');
    const updated = await client.putConfig('agents', 'developer', legacy, original.etag, 'workspace');
    if (!updated.ok) throw Error(updated.error.message);
    await page.reload({ waitUntil: 'networkidle' });
    await page.getByTestId('nav-assets').click();
    await page.getByTestId('hub-tab-agents').click();
    const customTimeouts = { idleSec: 123, hardSec: 456 };
    expect((await readDeveloper()).config?.timeouts).toEqual(customTimeouts);
    await page.getByTestId('agent-item-developer').click();
    await page.getByTestId('agent-detail-tab-persona').click();
    await page.getByTestId('agent-insert-prompt-btn').click();
    await page.getByTestId('prompt-insert-modal').waitFor({ state: 'visible' });
    await page.getByTestId('prompt-pick-e2e-review').click();
    await page.getByTestId('prompt-arg-input-0').fill('安全架构师');
    await page.getByTestId('prompt-arg-input-1').fill('鉴权与边界');
    await page.getByTestId('prompt-insert-confirm-btn').click();
    await page.getByTestId('prompt-insert-modal').waitFor({ state: 'hidden' });
    // [CHAT-A05] [CHAT-A08] Preserve the prompt draft while adding a named profile.
    await page.getByTestId('agent-detail-tab-basic').click();
    await page.getByTestId('agent-profile-add').click();
    await page.getByTestId('agent-profile-name').last().fill('快速校验');
    await page.getByTestId('agent-edit-engine-select').last().selectOption('agy');
    await page.getByTestId('agent-detail-tab-assets').click();
    await page.getByTestId('agent-detail-tab-basic').click();
    expect(await page.getByTestId('agent-profile-name').last().inputValue()).toBe('快速校验');
    await page.getByTestId('agent-edit-save-btn').click();
    await page.getByTestId('agent-edit-modal').waitFor({ state: 'hidden' });
    await page.getByTestId('hub-toast').waitFor({ state: 'visible' });

    await page.getByTestId('agent-item-developer').click();
    await page.getByTestId('agent-detail-tab-persona').click();
    await page.getByRole('button', { name: '展开预览' }).click();
    const expandedPreviewText = await page.getByTestId('agent-prompt-expanded-preview').textContent();
    expect(expandedPreviewText).toContain('安全架构师');
    expect(expandedPreviewText).toContain('鉴权与边界');
    await page.getByTestId('agent-edit-cancel-btn').click();
    const devRowText = await page.getByTestId('agent-row-developer').textContent();
    expect(devRowText).toContain('工作区');

    expect((await readDeveloper()).config?.timeouts).toEqual(customTimeouts);
    const profileSelect = page.getByTestId('agent-profile-active-developer');
    const [oldId, newId] = await profileSelect
      .locator('option')
      .evaluateAll((options) => options.map((opt) => opt.getAttribute('value') ?? ''));
    if (!oldId || !newId) throw new Error('Expected two saved model profiles');
    await profileSelect.selectOption(newId);
    // [CHAT-A06] Inline profile switch must not bubble to open the detail edit modal
    expect(await page.getByTestId('agent-edit-modal').count()).toBe(0);
    await page.getByTestId('hub-toast').filter({ hasText: '快速校验' }).waitFor();
    await page.reload({ waitUntil: 'networkidle' });
    await page.getByTestId('nav-assets').click();
    await page.getByTestId('hub-tab-agents').click();
    expect(await profileSelect.inputValue()).toBe(newId);
    expect((await readDeveloper()).config?.timeouts).toEqual(customTimeouts);
    await profileSelect.selectOption(oldId);
    await page.waitForFunction(
      (original) =>
        document.querySelector<HTMLSelectElement>('[data-testid="agent-profile-active-developer"]')?.value ===
        original,
      oldId,
    );
    // Open CLI Asset Sync modal, generate Unified Diff preview, and apply
    await page.getByTestId('hub-tab-assets').click();
    await page.getByTestId('asset-kind-tab-all').click();
    await page.getByTestId('assets-cli-sync-btn').click();
    await page.getByTestId('cli-sync-modal').waitFor({ state: 'visible' });
    await page.getByTestId('cli-sync-preview-btn').click();
    await page.getByTestId('cli-sync-apply-btn').waitFor({ state: 'visible' });
    const diffText = await page
      .getByTestId('cli-sync-modal')
      .locator('.nan-diff-block')
      .first()
      .textContent();
    expect(diffText).toContain('+');
    await page.getByTestId('cli-sync-apply-btn').click();
    await page.getByTestId('cli-sync-modal').waitFor({ state: 'hidden' });
    await page.getByTestId('hub-toast').waitFor({ state: 'visible' });

    // 10. Assistant Settings (v4 Plan tree) + builtin studio-guide agent for .ns config & QA -> start chat & delete run in UI
    await page.getByTestId('nav-settings').click();
    await page.getByTestId('settings-tab-assistant').click();
    expect(await page.getByTestId('nav-settings').getAttribute('aria-current')).toBe('page');
    await page.getByTestId('assistant-settings-view').waitFor({ state: 'visible' });
    await page.getByTestId('assistant-basic-toggle').click();
    const permission = page.getByTestId('assistant-perm-select');
    await permission.waitFor({ state: 'visible' });
    const originalPermission = await permission.inputValue();
    // [CHAT-A03] Verify persisted permissions through the server, including the read-only choice.
    for (const mode of [originalPermission === 'auto' ? 'read_only' : 'auto', originalPermission]) {
      await permission.selectOption(mode);
      await page.getByTestId('assistant-save-btn').click();
      await page.getByTestId('assistant-dirty-pill').waitFor({ state: 'hidden', timeout: 5000 });
      const saved = await client.getConfigSnapshot();
      expect(saved.ok && saved.value.settings.assistant?.permission).toBe(mode);
      expect(await permission.inputValue()).toBe(mode);
    }
    const basic = page.getByTestId('assistant-basic-panel');
    await basic.getByTestId('assistant-model-select').click();
    const search = basic.getByLabel('搜索模型');
    await search.fill('missing-model-for-search');
    await search.press('Escape');
    expect(await search.isVisible()).toBe(false);
    const branch = basic.getByRole('group', { name: '分支协助' });
    const originalMode = await branch.locator('[aria-pressed=true]').innerText();
    await branch.getByText('自动').click();
    expect(await branch.getByText('自动').getAttribute('aria-pressed')).toBe('true');
    await branch.getByText(originalMode).click();
    // [WS-A01] Inherited and local conditions share a list. Open an asset before choosing a replacement.
    const rules = page.getByTestId('assistant-when-details');
    const directory = page.getByTestId('assistant-tree-panel');
    await directory.locator('button[title="可用执行资源名册"]').click();
    expect(await rules.locator('.condition-link').allTextContents()).toEqual(['当', '且', '且']);
    expect(await rules.locator('.condition-op').allTextContents()).toEqual(['或']);
    await directory.locator('button[title="多节点协作"]').click();
    expect(await rules.textContent()).toContain('继承自 特殊处理');
    expect(await rules.locator('.condition-value').last().textContent()).toContain('已选中');
    expect(await rules.locator('.assistant-rule-summary').count()).toBe(0);
    await page.getByTestId('assistant-node-inline-editor').locator('[data-token-kind="prompt_ref"]').click();
    const detail = page.getByTestId('prompt-insert-modal');
    await detail.getByTestId('agent-prompt-expanded-preview').waitFor();
    expect(await detail.locator('.nan-prompt-pick-list').count()).toBe(0);
    expect(await detail.textContent()).not.toContain('无需参数');
    await detail.getByRole('button', { name: '更换', exact: true }).click();
    await detail.getByTestId('prompt-pick-orchestrator-plan-root').click();
    await detail.getByRole('button', { name: '取消', exact: true }).click();
    expect(await page.getByTestId('assistant-node-inline-editor').textContent()).toContain('多节点协作');
    await page.getByTestId('assistant-open-preview-btn').click();
    await page.getByTestId('assistant-preview-pane').waitFor({ state: 'visible' });
    await page.getByTestId('assistant-preview-sections').waitFor({ state: 'visible', timeout: 10_000 });
    const previewSectionsText = await page.getByTestId('assistant-preview-sections').textContent();
    expect(previewSectionsText).toContain('规划对话与提案格式');
    expect(previewSectionsText).toContain('素材整理与需求澄清');
    expect(previewSectionsText).not.toContain('自动修复规划');
    expect(previewSectionsText).not.toContain('智能体与 Prompt 资产规划规范');
    await page.getByRole('navigation', { name: '章节目录' }).getByText('素材整理与需求澄清').click();
    await page.getByTestId('assistant-preview-view-raw').click();
    await page.getByTestId('assistant-preview-raw').waitFor();
    await page.getByTestId('assistant-preview-close-btn').click();
    await page.getByTestId('assistant-preview-pane').waitFor({ state: 'hidden' });

    expect(await page.getByTestId('assistant-open-studio-guide-btn').count()).toBe(0);
    // Leaving with unsaved changes asks first, and declining stays on the page.
    page.once('dialog', (d) => void d.dismiss());
    await page.getByTestId('nav-assets').click();
    expect(await page.getByTestId('assistant-settings-view').isVisible()).toBe(true);
    page.once('dialog', (d) => void d.accept());
    await page.getByTestId('nav-assets').click();
    expect(await page.getByTestId('hub-tab-assets').getAttribute('aria-selected')).toBe('true');
    await page.getByTestId('hub-tab-agents').click();
    // Builtin customize -> dirty cancel confirm -> save override -> lineage restore default [CHAT-A04][CHAT-A05]
    await page.getByTestId('agent-item-studio-guide').click();
    await page.getByTestId('agent-edit-desc-input').fill('临时自定义描述');
    await page.getByTestId('agent-edit-cancel-btn').click();
    await page.getByTestId('agent-discard-confirm').waitFor({ state: 'visible' });
    await page.getByTestId('agent-discard-confirm-btn').click();
    await page.getByTestId('agent-item-studio-guide').click();
    await page.getByTestId('agent-edit-desc-input').fill('已保存工作区自定义描述');
    await page.getByTestId('agent-edit-save-btn').click();
    await page.getByTestId('agent-edit-modal').waitFor({ state: 'hidden' });
    await page.getByTestId('hub-toast').waitFor({ state: 'visible' });
    await page.getByTestId('agent-row-studio-guide').filter({ hasText: '已保存工作区自定义描述' }).waitFor();
    expect(await page.getByTestId('agent-row-studio-guide').textContent()).toContain('工作区');
    expect(await page.getByTestId('agent-row-studio-guide').textContent()).toContain('覆盖');
    await page.getByTestId('agent-remove-studio-guide').click();
    await page.getByTestId('agent-confirm-remove').click();
    await page.waitForFunction(
      () =>
        document.querySelector('[data-testid="agent-row-studio-guide"]')?.textContent?.includes('内置') ??
        false,
    );

    await page.getByTestId('agent-item-studio-guide').click();
    await page.getByTestId('agent-detail-tab-persona').click();
    await page.getByRole('button', { name: '展开预览' }).click();
    const guideExpandedText = await page.getByTestId('agent-prompt-expanded-preview').textContent();
    expect(guideExpandedText).toContain('智能体与 Prompt 资产规划规范');
    expect(guideExpandedText).toContain('子规划');
    await page.getByTestId('agent-edit-cancel-btn').click();
    expect(await page.getByTestId('agent-row-studio-guide').getByTestId('agent-start-chat-btn').count()).toBe(
      0,
    );
    await page.getByTestId('brand-home-btn').click();
    await page.getByTestId('home-workbench').getByRole('button', { name: '新建单聊' }).click();
    await page.getByTestId('launch-task-modal').waitFor({ state: 'visible' });
    await page.getByTestId('launch-chat-agent-select').selectOption('studio-guide');
    await page.getByTestId('launch-chat-engine-select').selectOption('');
    await page.getByTestId('launch-submit-btn').click();
    await page.getByTestId('launch-task-modal').waitFor({ state: 'hidden' });
    await page.getByTestId('chat-view').waitFor({ state: 'visible' });
    const activeChatRow = page.locator('[data-testid^="sidebar-task-chat-"][data-active="true"]');
    expect(await activeChatRow.evaluate((row) => getComputedStyle(row).boxShadow)).toBe('none');
    expect(await activeChatRow.evaluate((row) => getComputedStyle(row).borderLeftWidth)).toBe('0px');
    await activeChatRow.waitFor({ state: 'visible' });
    const actionOpacity = () =>
      activeChatRow
        .locator('.ns-task-row-line2')
        .evaluateAll((nodes) => nodes.map((el) => getComputedStyle(el).opacity));
    await activeChatRow.hover();
    expect(await actionOpacity()).toEqual(['1']);
    await activeChatRow.click({ position: { x: 24, y: 14 } });
    expect(await actionOpacity()).toEqual(['0']);
    await page.getByTestId('brand-home-btn').hover();
    expect(await actionOpacity()).toEqual(['0']);
    await activeChatRow.hover();
    expect(await actionOpacity()).toEqual(['1']);
    await page.getByTestId('brand-home-btn').hover();
    expect(await actionOpacity()).toEqual(['0']);
    await page.keyboard.press('Tab');
    expect(await actionOpacity()).toEqual(['1']);
    const chatRow = page.getByTestId((await activeChatRow.getAttribute('data-testid'))!);
    const deleteModal = page.getByTestId('sidebar-delete-confirm-modal');
    const openChatDeletion = async () => {
      await chatRow.click({ button: 'right', position: { x: 24, y: 14 } });
      await page.getByTestId('cm-item-sidebar-task-delete').click();
      await deleteModal.locator('[data-testid="sidebar-delete-cancel-btn"]:focus').waitFor();
    };
    await openChatDeletion();
    await page.keyboard.press('Enter');
    await deleteModal.waitFor({ state: 'hidden' });
    expect(await chatRow.isVisible()).toBe(true);
    await openChatDeletion();
    await deleteModal.getByTestId('sidebar-delete-confirm-btn').click();
    await deleteModal.waitFor({ state: 'hidden' });
    await chatRow.waitFor({ state: 'detached' });

    await ctx.close();
    client.dispose();
    await srv.kill();
  }, 60_000);

  it('supports Rider/VS Code shortcuts, full custom context menu, command palette, status bar, and keymap customization', async () => {
    const sb = createTestSandbox({ channel: 'dev', fakeEngines: true });
    sandboxes.push(sb);
    sb.createPlainDir('keymap-ws', { 'readme.md': 'hello\n' });

    const srv = sb.spawnServer();
    const info = await waitForServer(sb.home, { pid: srv.pid });
    const b = await getBrowser();
    const ctx = await b.newContext();
    const page = await ctx.newPage();

    await page.goto(await mintRedeemUrl(info), { waitUntil: 'networkidle' });
    await page.getByTestId('studio-app').waitFor({ state: 'visible' });
    await page.getByTestId('studio-statusbar').waitFor({ state: 'visible' });

    await page.getByTestId('nav-workspaces').click();
    // 1. Right-click anywhere opens custom context menu; Escape closes it
    await page.getByTestId('workspaces-view').click({ button: 'right', position: { x: 40, y: 40 } });
    await page.getByTestId('studio-context-menu').waitFor({ state: 'visible' });
    await page.keyboard.press('Escape');
    await page.getByTestId('studio-context-menu').waitFor({ state: 'hidden' });

    // Shift + Right-Click yields to browser native menu (custom menu must remain hidden)
    await page.getByTestId('workspaces-view').click({
      button: 'right',
      modifiers: ['Shift'],
      position: { x: 40, y: 40 },
    });
    expect(await page.getByTestId('studio-context-menu').count()).toBe(0);

    // 2. Rider/VS Code view navigation shortcuts: Alt+2 -> Agents, Alt+3 -> Work, Alt+1 -> Workspaces (inside Settings)
    await page.keyboard.press('Alt+2');
    await page.getByTestId('agent-center-view').waitFor({ state: 'visible' });
    await page.keyboard.press('Alt+3');
    await page.getByTestId('work-shell').waitFor({ state: 'visible' });
    await page.keyboard.press('Alt+1');
    await page.getByTestId('workspaces-view').waitFor({ state: 'visible' });

    // 3. Ctrl+Shift+P opens Command Palette and executes command
    await page.keyboard.press('Control+Shift+P');
    await page.getByTestId('command-palette').waitFor({ state: 'visible' });
    await page.getByTestId('command-palette-input').fill('切换到资产中心');
    await page.keyboard.press('Enter');
    await page.getByTestId('command-palette').waitFor({ state: 'hidden' });
    await page.getByTestId('agent-center-view').waitFor({ state: 'visible' });

    // 4. Double Shift opens Search Everywhere
    await page.keyboard.press('Shift');
    await page.keyboard.press('Shift');
    await page.getByTestId('command-palette').waitFor({ state: 'visible' });
    await page.keyboard.press('Escape');
    await page.getByTestId('command-palette').waitFor({ state: 'hidden' });

    // 5. Two-stroke chord Ctrl+K Ctrl+S shows chord hint and jumps to Keymap settings
    await page.keyboard.press('Control+k');
    await page.getByTestId('statusbar-chord-hint').waitFor({ state: 'visible' });
    await page.keyboard.press('Control+s');
    await page.getByTestId('settings-keymap-panel').waitFor({ state: 'visible' });

    // 6. Keymap recorder: rejects browser-reserved Ctrl+W, accepts Alt+Shift+R, persists across reload
    await page.getByTestId('keymap-edit-app.refresh').click();
    await page.getByTestId('keymap-recorder').waitFor({ state: 'visible' });
    await page.keyboard.press('Control+w');
    await page.getByTestId('keymap-reserved-error').waitFor({ state: 'visible' });
    expect(await page.getByTestId('keymap-recorder-save').isDisabled()).toBe(true);

    await page.getByRole('button', { name: '重新录制' }).click();
    await page.keyboard.press('Alt+Shift+R');
    expect(await page.getByTestId('keymap-recorder-save').isDisabled()).toBe(false);
    await page.getByTestId('keymap-recorder-save').click();
    await page.getByTestId('keymap-recorder').waitFor({ state: 'hidden' });
    expect(await page.getByTestId('keymap-row-app.refresh').textContent()).toContain('Alt+Shift+R');

    // Reload page and confirm custom binding persists in localStorage
    await page.reload({ waitUntil: 'networkidle' });
    await page.keyboard.press('Alt+5');
    await page.getByTestId('settings-tab-keymap').click();
    await page.getByTestId('settings-keymap-panel').waitFor({ state: 'visible' });
    expect(await page.getByTestId('keymap-row-app.refresh').textContent()).toContain('Alt+Shift+R');

    await ctx.close();
    await srv.kill();
  }, 60_000);

  it('supports unified task sidebar (chat/work/plan stages, excludes child works), workspace alias, inline meta tracking, and sidebar settings filters', async () => {
    const sb = createTestSandbox({ channel: 'dev', fakeEngines: true });
    sandboxes.push(sb);
    const repoDir = await sb.createGitRepo('sidebar-repo', {
      initialFiles: { 'index.ts': 'export const ok = true;\n' },
    });

    const srv = sb.spawnServer();
    const info = await waitForServer(sb.home, { pid: srv.pid });
    const client = new RemoteStudioClient({
      baseUrl: `http://${info.host}:${info.port}`,
      token: info.token,
    });

    const wsId = asWorkspaceId('ws-pay');
    const snap = await client.getConfigSnapshot();
    expect(snap.ok).toBe(true);
    if (snap.ok) {
      await client.putConfig(
        'workspaces',
        'workspaces',
        JSON.stringify({
          schemaVersion: 1,
          activeWorkspaceId: wsId,
          workspaces: [
            {
              id: wsId,
              title: 'payment-gateway-repo',
              alias: '支付中台',
              rootPath: repoDir,
              isolation: 'worktree',
            },
          ],
        }),
        snap.value.workspacesEtag,
      );
      await client.putConfig(
        'agents',
        'helper',
        '---\nschemaVersion: 1\nname: 工程助手\nengine: agy\n---\n全能帮手。\n',
        '*',
      );
    }

    // Seed a completed standalone work, plus a Plan with a child work (child work must stay excluded from sidebar)
    const doneWorkId = asWorkId('work-done');
    await client.dispatch({
      type: 'work.create',
      workId: doneWorkId,
      title: '已完成子规划',
      goal: 'Completed standalone work',
      workspaceId: wsId,
      source: {
        kind: 'linear',
        steps: [
          {
            kind: 'task',
            id: asNodeId('step1'),
            name: 'DoneStep',
            executor: { kind: 'simulated' },
            workspace: wsId,
          },
        ],
      },
    });
    await client.dispatch({ type: 'work.start', workId: doneWorkId });
    for (let i = 0; i < 30; i++) {
      const w = await client.getWork(doneWorkId);
      if (w.ok && w.value.status === 'completed') break;
      await new Promise((r) => setTimeout(r, 100));
    }

    const childPlanId = asPlanId('plan-with-child');
    await client.dispatch({
      type: 'plan.create',
      planId: childPlanId,
      scope: { kind: 'workspace', workspaceId: wsId },
      title: '含子工作规划图',
      goal: 'Verify child work is excluded from sidebar',
    });
    await client.dispatch({
      type: 'plan.branch_add',
      planId: childPlanId,
      kind: 'work',
      title: '子工作不应出现在侧栏',
      goal: 'Child work inside plan',
      draft: false,
    });
    let childWorkId: ReturnType<typeof asWorkId> | undefined;
    for (let i = 0; i < 30; i++) {
      const cRes = await client.getPlan(childPlanId);
      const wn = cRes.ok ? cRes.value.nodes.find((n) => n.kind === 'work' && n.workId) : undefined;
      if (wn?.kind === 'work' && wn.workId) {
        childWorkId = wn.workId;
        break;
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    expect(childWorkId).toBeDefined();

    const b = await getBrowser();
    const ctx = await b.newContext();
    const page = await ctx.newPage();
    await page.goto(await mintRedeemUrl(info), { waitUntil: 'networkidle' });
    await page.getByTestId('studio-app').waitFor({ state: 'visible' });
    await page.getByTestId('unified-task-sidebar').waitFor({ state: 'visible' });

    // Child work inside a Plan must NEVER appear in the sidebar (even though it exists in listWorks)
    const worksRes = await client.listWorks();
    expect(worksRes.ok).toBe(true);
    if (worksRes.ok && childWorkId) {
      const childSummary = worksRes.value.find((w) => w.id === childWorkId);
      expect(childSummary?.planId).toBe(childPlanId);
      expect(await page.getByTestId(`sidebar-task-work-${childWorkId}`).count()).toBe(0);
    }
    // Completed unpinned work is hidden by default (showCompleted=false)
    expect(await page.getByTestId(`sidebar-task-work-${doneWorkId}`).count()).toBe(0);
    // The full title keeps the workspace alias even when there is no ambiguity.
    expect(
      await page
        .getByTestId(`sidebar-task-plan-${childPlanId}`)
        .locator('.ns-task-hitarea')
        .getAttribute('title'),
    ).toContain('支付中台');

    // [WEB-N05] [AC-17] The type selector opens an existing chat even when home has pending work.
    const existingChat = asRunId('sidebar-chat');
    expect(
      (
        await client.dispatch({
          type: 'run.create',
          runId: existingChat,
          workspaceId: wsId,
          agentId: asAgentId('helper'),
          title: '新单聊任务',
        })
      ).ok,
    ).toBe(true);
    await page.getByLabel('任务类型').selectOption('chat');
    await page
      .getByTestId('sidebar-task-chat-' + existingChat)
      .locator('.ns-task-hitarea')
      .click();
    await page.getByTestId('chat-view').waitFor({ state: 'visible' });
    expect(await page.getByTestId('launch-task-modal').count()).toBe(0);
    await page.getByLabel('任务类型').selectOption('all');

    // A plan opens without an independent flow creation tab.
    await page.getByTestId('brand-home-btn').click();
    await page.getByTestId('home-workbench').waitFor();
    expect(await page.getByTestId('home-workbench').getByText('已完成子规划').count()).toBe(0);
    await page.getByTestId('sidebar-new-plan-btn').click();
    expect(await page.getByTestId('launch-chat-agent-select').count()).toBe(0);
    expect(await page.getByTestId('launch-mode-work').count()).toBe(0);
    await page.getByTestId('launch-title-input').fill('新规划图任务');
    await page.getByTestId('launch-submit-btn').click();
    await page.getByTestId('launch-task-modal').waitFor({ state: 'hidden' });
    await page.getByTestId('runtime-canvas-shell').waitFor({ state: 'visible' });
    await page.getByTestId('canvas-stage').waitFor({ state: 'visible' });
    expect(await page.locator('.brand-signature').count()).toBe(0);

    // Clicking back on chat item renders ChatView; clicking Plan renders RuntimeCanvasShell
    const chatRow = page.locator('[data-testid^="sidebar-task-chat-"]').first();
    await chatRow.click();
    await page.getByTestId('chat-view').waitFor({ state: 'visible' });

    // Inline title edit + Pin + Tag on stage header and verify persistence after reload
    await page.getByTestId('stage-chat-title-edit-btn').click();
    await page.getByTestId('stage-chat-title-input').fill('已重命名对话');
    await page.getByTestId('stage-chat-title-input').press('Enter');
    await page.getByTestId('stage-chat-pin-btn').click();
    await page.getByTestId('stage-chat-tags-trigger').click();
    await page.getByTestId('tag-picker-input').fill('紧急');
    await page.getByTestId('tag-picker-create-btn').click();
    await page.keyboard.press('Escape');

    await page.reload({ waitUntil: 'networkidle' });
    await page.getByTestId('studio-app').waitFor({ state: 'visible' });
    await page.locator('[data-testid^="sidebar-task-chat-"]', { hasText: '已重命名对话' }).click();
    expect(await page.getByTestId('stage-chat-title-text').textContent()).toBe('已重命名对话');
    expect(await page.getByTestId('stage-chat-pin-btn').getAttribute('aria-pressed')).toBe('true');
    expect(await page.getByRole('button', { name: '打开任务 已重命名对话' }).getAttribute('title')).toContain(
      '#紧急',
    );

    // [WEB-N09] [AC-08] Completed work is pinned without escaping the single history group.
    await page.getByTestId('sidebar-settings-btn').click();
    await page.getByTestId('sidebar-settings-popover').waitFor({ state: 'visible' });
    expect(await page.getByTestId('sidebar-groupby-status').isChecked()).toBe(true);
    expect(await page.getByTestId('sidebar-show-completed').count()).toBe(0);
    await page.keyboard.press('Escape');
    const history = page.getByTestId('sidebar-show-history-btn');
    expect(await history.getAttribute('aria-expanded')).toBe('false');
    await history.click();
    await page.getByTestId(`sidebar-task-work-${doneWorkId}`).waitFor({ state: 'visible' });
    await page.getByTestId(`sidebar-task-work-${doneWorkId}`).hover();
    const doneRow = page.getByTestId(`sidebar-task-work-${doneWorkId}`);
    await doneRow.locator('.task-more').click();
    await page.getByTestId('cm-item-sidebar-task-pin').click();
    await doneRow.getByText('已关注').waitFor();
    await history.click();
    expect(await doneRow.count()).toBe(0);
    await page.getByTestId('sidebar-settings-btn').click();
    // Switch grouping to workspace -> workspace group card displays alias 支付中台
    await page.getByTestId('sidebar-groupby-workspace').check();
    await page.getByTestId(`sidebar-ws-group-${wsId}`).waitFor({ state: 'visible' });
    expect(await page.getByTestId(`sidebar-ws-group-${wsId}`).textContent()).toContain('支付中台');

    await ctx.close();
    client.dispose();
    await srv.kill();
  }, 60_000);
});

it('[WEB-N05] opens focused launch dialogs, routes direct links and restores the saved theme', async () => {
  const sb = createTestSandbox({ channel: 'dev', fakeEngines: true });
  sandboxes.push(sb);
  sb.spawnServer();
  const info = await waitForServer(sb.home);
  const page = await (await getBrowser()).newPage({
    viewport: { width: 1360, height: 850 },
  });
  page.setDefaultTimeout(4500);
  const el = (id: string) => page.getByTestId(id);
  try {
    await page.goto(await mintRedeemUrl(info), { waitUntil: 'networkidle' });
    // A blank planning canvas is history but contributes no task to either list.
    const client = new RemoteStudioClient({ baseUrl: `http://${info.host}:${info.port}`, token: info.token });
    try {
      const created = await client.dispatch({
        type: 'plan.create',
        planId: asPlanId('empty-home'),
        scope: { kind: 'global' },
        title: '空白规划',
        goal: '验证空状态',
      });
      expect(created.ok).toBe(true);
    } finally {
      client.dispose();
    }
    await el('brand-home-btn').click();
    const home = el('home-workbench');
    await home.waitFor();
    await expectBrandSignature(home);
    await home.getByRole('button', { name: '新建规划' }).click();
    await el('launch-no-workspace-banner').waitFor();
    await page.keyboard.press('Escape');
    await home.getByRole('button', { name: '新建单聊' }).click();
    await el('launch-no-workspace-banner').waitFor();
    await page.keyboard.press('Escape');
    // [WEB-N02] [AC-01] [AC-11] [AC-15] [AC-17] Navigation and task list stay mounted when entering and leaving work.
    const sidebar = await el('unified-task-sidebar').elementHandle();
    const nav = page.getByRole('navigation', { name: '主导航' });
    expect(await nav.locator('.rail-search').count()).toBe(0);
    expect(await nav.getByTestId('nav-home').count()).toBe(0);
    expect(await nav.getByTestId('sidebar-new-chat-btn').count()).toBe(0);
    await nav.getByLabel('任务类型').selectOption('chat');
    expect(await el('launch-task-modal').count()).toBe(0);
    await nav.getByLabel('任务类型').selectOption('all');
    const bounds = await nav.boundingBox();
    expect(bounds?.width).toBe(240);
    for (const id of ['nav-engines', 'nav-assets', 'brand-home-btn']) {
      await el(id).click();
      expect(await nav.boundingBox()).toEqual(bounds);
      expect(await sidebar?.evaluate((node) => node.isConnected)).toBe(true);
    }
    await el('toggle-task-sidebar-btn').click();
    expect((await nav.boundingBox())?.width).toBe(56);
    await page.reload({ waitUntil: 'networkidle' });
    expect((await nav.boundingBox())?.width).toBe(56);
    await el('toggle-task-sidebar-btn').click();
    await el('brand-home-btn').click();
    await page.setViewportSize({ width: 390, height: 844 });
    await el('unified-task-sidebar').waitFor({ state: 'hidden' });
    await el('nav-work').click();
    await el('unified-task-sidebar').waitFor({ state: 'visible' });
    await page.keyboard.press('Escape');
    await el('unified-task-sidebar').waitFor({ state: 'hidden' });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    expect(await el('quick-chat-input').count()).toBe(0);
    await page.setViewportSize({ width: 1360, height: 850 });
    expect(await el('sidebar-new-chat-btn').count()).toBe(0);
    await home.getByRole('button', { name: '新建单聊' }).click();
    await el('launch-no-workspace-banner').waitFor();
    expect(await page.getByRole('dialog', { name: '新建单聊' }).isVisible()).toBe(true);
    expect(await el('launch-submit-btn').isDisabled()).toBe(true);
    await page.keyboard.press('Escape');
    await el('sidebar-new-plan-btn').click();
    await el('launch-no-workspace-banner').waitFor();
    expect(await page.getByRole('dialog', { name: '新建规划' }).isVisible()).toBe(true);
    expect(await el('launch-mode-work').count()).toBe(0);
    expect(await el('launch-plan-goal-input').count()).toBe(0);
    await page.keyboard.press('Escape');
    await el('nav-assets').click();
    // [WEB-N05] One vertical management list, one active entry across all asset categories.
    const management = nav.locator('.ns-sidebar-footer button');
    expect(await management.allTextContents()).toEqual(['资产中心', '工作区', '引擎与用量', '设置']);
    const rows = await management.evaluateAll((buttons) =>
      buttons.map((b) => b.getBoundingClientRect().toJSON()),
    );
    expect(rows.every((r, i) => r.left === rows[0].left && (!i || r.top >= rows[i - 1].bottom))).toBe(true);
    expect(await el('hub-tab-agents').getAttribute('aria-selected')).toBe('true');
    expect(
      await el('agent-center-view')
        .getByRole('tablist', { name: '资产大类' })
        .getByRole('tab')
        .allTextContents()
        .then((labels) => labels.map((s) => s.replace(/\s*\d+$/, ''))),
    ).toEqual(['智能体', '规划模板', '许愿模板', '基础资产']);
    for (const id of ['assets', 'flows', 'wishes']) {
      await el('hub-tab-' + id).click();
      expect(await el('hub-tab-' + id).getAttribute('aria-selected')).toBe('true');
      expect(await el('nav-assets').getAttribute('aria-current')).toBe('page');
    }
    await page.reload({ waitUntil: 'networkidle' });
    await el('nav-assets').click();
    expect(await el('hub-tab-wishes').getAttribute('aria-selected')).toBe('true');
    await el('nav-engines').click();
    expect(await el('settings-tab-engines').getAttribute('aria-selected')).toBe('true');
    await el('nav-workspaces').click();
    await el('workspaces-view').waitFor();
    await el('nav-settings').click();
    expect(await el('settings-subtabs').getByRole('tab').allTextContents()).toEqual([
      '外观',
      '快捷键',
      '规划助理',
    ]);
    await el('settings-tab-appearance').click();
    await page.locator('html[data-theme-id="studio-teal-light"]').waitFor();
    await el('theme-mode-dark').click();
    await page.locator('html[data-theme-id="studio-teal-dark"]').waitFor();
    await page.reload({ waitUntil: 'networkidle' });
    await page.locator('html[data-theme-id="studio-teal-dark"]').waitFor();
    await el('brand-home-btn').click();
    await el('home-workbench').waitFor();
    expect(await page.locator('.desk-alert').count()).toBeGreaterThan(0);
  } finally {
    await page.close();
  }
}, 30000);

it('[WEB-N05] [PLAN-B30] 三种配色按显示模式切换，刷新保留并响应系统变化', async () => {
  const sb = createTestSandbox({ fakeEngines: true });
  sandboxes.push(sb);
  sb.spawnServer();
  const info = await waitForServer(sb.home);
  const page = await (await getBrowser()).newPage({
    viewport: { width: 1280, height: 720 },
    colorScheme: 'dark',
  });
  page.setDefaultTimeout(5000);
  const el = (id: string) => page.getByTestId(id);
  const theme = (id: string) => page.locator(`html[data-theme-id="${id}"]`).waitFor();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  try {
    await page.goto(await mintRedeemUrl(info), { waitUntil: 'networkidle' });
    await el('nav-settings').click();
    await el('settings-theme-panel').waitFor();
    await theme('studio-teal-light');
    expect(await page.locator('.theme-card').allTextContents()).toEqual(['青瓷绿默认', '星云蓝', '极简墨']);
    expect(await el('theme-import-btn').isVisible()).toBe(false);
    expect(
      await el('theme-advanced').evaluate((e) => e.getBoundingClientRect().bottom <= innerHeight - 24),
    ).toBe(true);
    const density = page.getByRole('switch', { name: '缩小时精简节点信息' });
    await density.click();
    await expect.poll(() => density.getAttribute('aria-checked')).toBe('true');
    for (const mode of ['light', 'dark']) {
      await el(`theme-mode-${mode}`).click();
      for (const key of ['indigo', 'mono', 'teal']) {
        const card = el(`theme-card-${key}`);
        await card.locator('svg.theme-preview').click();
        await theme(`studio-${key}-${mode}`);
        expect(await card.getAttribute('aria-pressed')).toBe('true');
        expect(await page.locator('.theme-check').count()).toBe(1);
        await page.reload({ waitUntil: 'networkidle' });
        await el('nav-settings').click();
        await el('settings-theme-panel').waitFor();
        await theme(`studio-${key}-${mode}`);
        expect(await card.getAttribute('aria-pressed')).toBe('true');
        expect(await el(`theme-mode-${mode}`).getAttribute('aria-pressed')).toBe('true');
      }
    }
    await el('theme-mode-system').click();
    await page.emulateMedia({ colorScheme: 'light' });
    await theme('studio-teal-light');
    await el('theme-card-mono').click();
    await theme('studio-mono-light');
    await page.emulateMedia({ colorScheme: 'dark' });
    await theme('studio-mono-dark');
    await page.reload({ waitUntil: 'networkidle' });
    await el('nav-settings').click();
    await el('theme-mode-system').waitFor();
    expect(await el('theme-mode-system').getAttribute('aria-pressed')).toBe('true');
    await page.emulateMedia({ colorScheme: 'light' });
    await theme('studio-mono-light');
    expect(await density.getAttribute('aria-checked')).toBe('true');
    await page.setViewportSize({ width: 320, height: 740 });
    await el('theme-advanced').click();
    await el('theme-editor-toggle-btn').click();
    expect(await page.locator('.main-area').evaluate((e) => e.scrollWidth <= e.clientWidth)).toBe(true);
    expect(await el('settings-theme-panel').evaluate((e) => e.scrollWidth <= e.clientWidth)).toBe(true);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
});

it('[WEB-N05] 升级沿用旧配对，高级设置导出、导入、编辑并绑定外部主题', async () => {
  const sb = createTestSandbox({ fakeEngines: true });
  sandboxes.push(sb);
  sb.spawnServer();
  const info = await waitForServer(sb.home);
  const client = new RemoteStudioClient({ baseUrl: `http://${info.host}:${info.port}`, token: info.token });
  const page = await (await getBrowser()).newPage({ colorScheme: 'light' });
  page.setDefaultTimeout(5000);
  const el = (id: string) => page.getByTestId(id);
  const theme = (id: string) => page.locator(`html[data-theme-id="${id}"]`).waitFor();
  try {
    const snapshot = await client.getConfigSnapshot();
    if (!snapshot.ok) throw Error(snapshot.error.message);
    const previous = { mode: 'system', lightId: 'studio-amber-light', darkId: 'graphite-amber' };
    const result = await client.putConfig(
      'settings',
      'settings',
      JSON.stringify({ ...snapshot.value.settings, theme: previous }),
      snapshot.value.settingsEtag,
    );
    expect(result.ok).toBe(true);
    await page.goto(await mintRedeemUrl(info), { waitUntil: 'networkidle' });
    await el('nav-settings').click();
    await theme('studio-amber-light');
    expect(await el('theme-mode-system').getAttribute('aria-pressed')).toBe('true');
    expect(await page.locator('.theme-card[aria-pressed=true]').count()).toBe(0);
    await page.emulateMedia({ colorScheme: 'dark' });
    await theme('graphite-amber');
    await el('theme-advanced').click();
    const download = page.waitForEvent('download');
    await el('theme-export-btn').click();
    const exported = JSON.parse(readFileSync(await (await download).path(), 'utf8'));
    expect(exported.id).toBe('graphite-amber');
    const custom = { ...exported, id: 'old-custom', name: '自定义主题' };
    const chooser = page.waitForEvent('filechooser');
    await el('theme-import-btn').click();
    await (await chooser).setFiles({
      name: 'custom.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(custom)),
    });
    await theme('old-custom');
    await page.setViewportSize({ width: 390, height: 844 });
    await el('theme-editor-toggle-btn').click();
    await el('theme-json-textarea').fill('{');
    await el('theme-json-save-btn').click();
    await el('theme-error-banner').waitFor();
    await expect
      .poll(() =>
        el('theme-error-banner').evaluate((e) => {
          const rect = e.getBoundingClientRect();
          const area = e.closest('.main-area')!.getBoundingClientRect();
          return rect.top >= area.top && rect.bottom <= area.bottom;
        }),
      )
      .toBe(true);
    await theme('old-custom');
    await el('theme-json-textarea').fill(JSON.stringify({ ...custom, name: '编辑后' }));
    await el('theme-json-save-btn').click();
    await expect.poll(() => el('theme-custom-old-custom').innerText()).toBe('编辑后');
    const dir = sb.createPlainDir('external', {
      'theme.json': JSON.stringify({ ...custom, id: 'external-test' }),
    });
    await el('theme-external-path-input').fill(join(dir, 'theme.json'));
    await el('theme-external-bind-btn').click();
    await theme('external-test');
    await page.reload({ waitUntil: 'networkidle' });
    await el('nav-settings').click();
    await el('theme-advanced').click();
    await el('theme-external-ok').waitFor();
    await theme('external-test');
    await el('theme-custom-old-custom').click();
    await theme('old-custom');
    await el('theme-delete-btn-old-custom').click();
    await theme('old-custom');
    await el('theme-confirm-remove').click();
    await theme('studio-teal-light');
  } finally {
    client.dispose();
    await page.close();
  }
});

it('[WEB-N06] shows reported tokens and independent subscription quotas', async () => {
  const sb = createTestSandbox({ channel: 'dev', fakeEngines: true });
  sandboxes.push(sb);
  sb.spawnServer();
  const info = await waitForServer(sb.home);
  const page = await (await getBrowser()).newPage({ viewport: { width: 1360, height: 850 } });
  page.setDefaultTimeout(5000);
  const el = (id: string) => page.getByTestId(id);
  try {
    const totals = {
      inputTokens: 120,
      outputTokens: 42,
      totalTokens: 162,
      usageStatus: 'partial',
      activeDurationMs: 9000,
      turnCount: 2,
    };
    await page.route('**/api/usage/stats*', (route) =>
      route.fulfill({
        json: { totals, byEngine: [{ ...totals, engine: 'agy', models: [{ ...totals, model: 'Gemini' }] }] },
      }),
    );
    let requests = 0;
    await page.route('**/api/usage/quota/*', (route) => {
      requests++;
      const agy = route.request().url().endsWith('/agy');
      return route.fulfill({
        json:
          !agy && requests <= 2
            ? []
            : [
                {
                  group: agy ? 'Gemini' : 'Codex',
                  windowMinutes: agy ? 300 : 10080,
                  remainingPercent: agy ? 0 : 72,
                  resetsAtMs: 1798400000000,
                },
              ],
      });
    });
    await page.goto(await mintRedeemUrl(info), { waitUntil: 'networkidle' });
    await el('nav-engines').click();
    await el('settings-tab-stats').click();
    expect(await el('stats-filter-current-ws-btn').count()).toBe(0);
    await el('stats-range-today').click();
    await el('stats-summary-grid').waitFor();
    expect(await el('stats-summary-grid').innerText()).toContain('162');
    expect(await el('usage-stats-view').innerText()).not.toMatch(/上报|耗时|轮次/);
    expect(requests).toBe(0);
    await page.getByRole('tab', { name: '订阅额度' }).click();
    await page.getByText('剩余 0%').waitFor();
    await page.getByText(/暂时无法获取额度/).waitFor();
    await el('stats-refresh-btn').click();
    await page.getByText('剩余 72%').waitFor();
    await page.getByRole('tab', { name: '令牌用量' }).click();
    expect(await el('stats-range-today').getAttribute('class')).toContain('active');
  } finally {
    await page.close();
  }
}, 30000);

it('[CHAT-T13] unifies compact transcript, single scroll layer, unread indicator, mobile 36px touch targets, and 3x2 screenshots', async () => {
  const sb = createTestSandbox({ channel: 'dev', fakeEngines: true });
  sandboxes.push(sb);
  const repoDir = await sb.createGitRepo('unified-chat-ws', {
    initialFiles: { 'README.md': '# Unified Chat\n' },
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
  if (snap.ok) {
    const wsRes = await client.putConfig(
      'workspaces',
      'workspaces',
      JSON.stringify({
        schemaVersion: 1,
        workspaces: [{ id: 'ws-unified', title: '统一对话测试工作区', rootPath: repoDir, isolation: 'none' }],
      }),
      snap.value.workspacesEtag,
    );
    expect(wsRes.ok).toBe(true);
  }

  const runId = asRunId('chat-unified-1');
  expect(
    (
      await client.dispatch({
        type: 'run.create',
        runId,
        agentId: asAgentId('studio-guide'),
        workspaceId: asWorkspaceId('ws-unified'),
        title: '统一对话测试单聊',
        engine: 'codex',
      })
    ).ok,
  ).toBe(true);

  for (let i = 1; i <= 5; i++) {
    expect(
      (
        await client.dispatch({
          type: 'run.send',
          runId,
          text: `第 ${i} 轮测试提问：请输出足够长的内容以便验证滚动容器与回到底部悬浮提示。\n${'测试内容段落\n'.repeat(8)}`,
        })
      ).ok,
    ).toBe(true);
    const deadline = Date.now() + 10_000;
    while (Date.now() < deadline) {
      const detail = await client.getRun(runId);
      if (detail.ok && detail.value.status === 'idle' && detail.value.turns.length === i) break;
      await new Promise((r) => setTimeout(r, 80));
    }
  }

  const b = await getBrowser();
  const ctx = await b.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  const pageErrors: string[] = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));

  try {
    await page.goto(await mintRedeemUrl(info), { waitUntil: 'domcontentloaded' });
    await page.getByTestId(`sidebar-task-chat-${runId}`).click();
    await page.getByTestId('chat-view').waitFor({ state: 'visible', timeout: 10_000 });
    await page.getByTestId('chat-messages').waitFor({ state: 'visible', timeout: 10_000 });

    const scrollLayerCount = await page.evaluate(() => {
      const el = document.querySelector('[data-testid="chat-messages"]');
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
    expect(scrollLayerCount).toBe(1);
    expect(await page.evaluate(() => Boolean(document.querySelector('.ns-conv-root.is-compact')))).toBe(true);
    expect(await page.locator('.stage-header-bar [data-testid="chat-abort-btn"]').count()).toBe(0);

    // Unpin by scrolling up, then receive a new turn to verify unread indicator
    await page.waitForFunction(() => {
      const el = document.querySelector('[data-testid="chat-messages"]');
      if (!el) return false;
      const scrollRange = el.scrollHeight - el.clientHeight;
      return scrollRange > 48 && scrollRange - el.scrollTop <= 16;
    });
    await page.evaluate(() => {
      const el = document.querySelector('[data-testid="chat-messages"]');
      if (el) el.scrollTop = 0;
    });
    await page.getByTestId('conv-scroll-bottom-btn').waitFor({ state: 'visible', timeout: 5_000 });
    expect(await page.getByTestId('conv-scroll-bottom-btn').textContent()).toContain('↓ 回到底部');

    await client.dispatch({
      type: 'run.send',
      runId,
      text: '第 6 轮增量测试：触发新消息提示',
    });
    await page.waitForFunction(
      () =>
        (document.querySelector('[data-testid="conv-scroll-bottom-btn"]')?.textContent ?? '').includes(
          '有新消息',
        ),
      undefined,
      { timeout: 10_000 },
    );
    await page.getByTestId('conv-scroll-bottom-btn').click();
    await page.getByTestId('conv-scroll-bottom-btn').waitFor({ state: 'hidden', timeout: 5_000 });

    // Capture 3x2 screenshots & verify mobile >= 36px touch targets
    const { mkdirSync } = await import('node:fs');
    const shotsDir = join(process.cwd(), '.ns', 'ux-shots', 'unified-chat');
    mkdirSync(shotsDir, { recursive: true });

    const viewports = [
      { name: 'wide', width: 1440, height: 900 },
      { name: 'square', width: 1080, height: 1080 },
      { name: 'mobile', width: 390, height: 844 },
    ] as const;

    for (const scheme of ['light', 'dark'] as const) {
      await page.setViewportSize({ width: 1440, height: 900 });
      if (scheme === 'dark') {
        await page.getByLabel('外观与主题').click();
        await page.getByTestId('settings-tab-appearance').click();
        await page.getByTestId('theme-mode-dark').click();
        await page.locator('html[data-theme-id="studio-teal-dark"]').waitFor({ timeout: 5_000 });
        await page.getByTestId(`sidebar-task-chat-${runId}`).click();
        await page.getByTestId('chat-view').waitFor({ state: 'visible', timeout: 5_000 });
      }
      for (const vp of viewports) {
        await page.setViewportSize({ width: vp.width, height: vp.height });
        await page.waitForTimeout(150);
        const overflow = await page.evaluate(
          () => document.documentElement.scrollWidth > window.innerWidth + 1,
        );
        expect(overflow).toBe(false);
        if (vp.name === 'mobile') {
          await page.evaluate(() => {
            const el = document.querySelector('[data-testid="chat-messages"]');
            if (el) el.scrollTop = 0;
          });
          await page.getByTestId('conv-scroll-bottom-btn').waitFor({ state: 'visible', timeout: 5_000 });
          const heights = await page.evaluate(() => {
            const sendBtn = document.querySelector('[data-testid="chat-send-btn"]');
            const imgBtn = document.querySelector('[data-testid="chat-input-attach-image"]');
            const scrollBtn = document.querySelector('[data-testid="conv-scroll-bottom-btn"]');
            return {
              send: sendBtn ? sendBtn.getBoundingClientRect().height : 0,
              img: imgBtn ? imgBtn.getBoundingClientRect().height : 0,
              scroll: scrollBtn ? scrollBtn.getBoundingClientRect().height : 0,
            };
          });
          expect(heights.send).toBeGreaterThanOrEqual(36);
          expect(heights.img).toBeGreaterThanOrEqual(36);
          expect(heights.scroll).toBeGreaterThanOrEqual(36);
        }
        await page.screenshot({ path: join(shotsDir, `chat-${vp.name}-${scheme}.png`) });
      }
    }

    expect(pageErrors).toEqual([]);
  } finally {
    await ctx.close();
    client.dispose();
  }
}, 45000);

it('[CHAT-T07] stops an active single chat turn via composer stop button, shows aborted badge, preserves context and continues chatting', async () => {
  const sb = createTestSandbox({ channel: 'dev', fakeEngines: true });
  sandboxes.push(sb);
  const mockLlm = await sb.startMockOpenAiServer();
  const repoDir = await sb.createGitRepo('chat-stop-ws', { initialFiles: { 'README.md': '# Stop Chat\n' } });
  sb.spawnServer({
    env: {
      OPENAI_API_KEY: 'sk-chat-stop',
      CODEX_HOME: join(sb.home, 'codex'),
      HOME: sb.home,
      USERPROFILE: sb.home,
    },
  });
  const info = await waitForServer(sb.home);
  const client = new RemoteStudioClient({ baseUrl: `http://${info.host}:${info.port}`, token: info.token });

  const snap = await client.getConfigSnapshot();
  expect(snap.ok).toBe(true);
  if (snap.ok) {
    await client.putConfig(
      'workspaces',
      'workspaces',
      JSON.stringify({
        workspaces: [{ id: 'ws-stop', name: '停止测试工作区', rootPath: repoDir }],
      }),
      snap.value.workspacesEtag,
    );
    const snap2 = await client.getConfigSnapshot();
    expect(snap2.ok).toBe(true);
    if (snap2.ok) {
      await client.putConfig(
        'settings',
        'settings',
        JSON.stringify({
          ...snap2.value.settings,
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
            ...snap2.value.settings.engines,
            native: { provider: 'mock', defaultModel: 'gpt-m1' },
          },
        }),
        snap2.value.settingsEtag,
      );
      await client.putConfig(
        'agents',
        'native-asker',
        '---\nschemaVersion: 1\nname: 原生停轮测试助手\nengine: native\nmodel: gpt-m1\npermission: ask\n---\n你是中文助手。\n',
        '*',
      );
    }
  }

  const runId = asRunId('chat-stop-1');
  expect(
    (
      await client.dispatch({
        type: 'run.create',
        runId,
        agentId: asAgentId('native-asker'),
        workspaceId: asWorkspaceId('ws-stop'),
        title: '单聊停轮测试',
      })
    ).ok,
  ).toBe(true);

  const b = await getBrowser();
  const ctx = await b.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();

  try {
    await page.goto(await mintRedeemUrl(info), { waitUntil: 'domcontentloaded' });
    await page.getByTestId(`sidebar-task-chat-${runId}`).click();
    await page.getByTestId('chat-view').waitFor({ state: 'visible', timeout: 10_000 });

    // Trigger ask permission pause so stop button is deterministically testable
    await page.getByTestId('chat-input').fill('请执行 trigger-ask 停轮验证');
    await page.getByTestId('chat-send-btn').click();
    await page.getByTestId('chat-permission-card').waitFor({ state: 'visible', timeout: 10_000 });
    await page.getByTestId('chat-abort-btn').waitFor({ state: 'visible', timeout: 5_000 });
    expect(await page.getByTestId('chat-abort-btn').textContent()).toContain('停止');

    await page.getByTestId('chat-abort-btn').click();
    await page.getByTestId('chat-send-btn').waitFor({ state: 'visible', timeout: 10_000 });
    await page.waitForFunction(
      () =>
        (document.querySelector('[data-testid^="conv-turn-status-"]')?.textContent ?? '').includes('已中止'),
      undefined,
      { timeout: 10_000 },
    );

    const { mkdirSync } = await import('node:fs');
    const shotsDir = join(process.cwd(), '.ns', 'ux-shots', 'unified-chat');
    mkdirSync(shotsDir, { recursive: true });
    await page.screenshot({ path: join(shotsDir, 'chat-aborted-wide-light.png') });

    // Continue chatting in the same session
    await page.getByTestId('chat-input').fill('停止后继续提问');
    await page.getByTestId('chat-send-btn').click();
    await page.waitForFunction(
      () => (document.querySelectorAll('[data-testid="conv-assistant-turn"]').length ?? 0) >= 2,
      undefined,
      { timeout: 10_000 },
    );
  } finally {
    await ctx.close();
    client.dispose();
  }
}, 45000);

it('[CHAT-A05] [CHAT-A08] [CHAT-E07] 每个智能体方案只有一个模型控件，菜单跟随触发点且搜索不修改配置', async () => {
  const sb = createTestSandbox({ channel: 'test', fakeEngines: true });
  sandboxes.push(sb);
  const profiles = {
    activeProfileId: 'first',
    profiles: [
      { id: 'first', name: 'neon', engine: 'agy', modelConfig: { model: 'gemini-4-neon-high' } },
      { id: 'second', name: 'astra6.3', engine: 'codex', modelConfig: {} },
    ],
  };
  const rootPath = sb.createPlainDir('profiles', {
    '.ns/agents/reviewer.md': `---\nschemaVersion: 1\nname: 产品经理\ndescription: 和制作人讨论需求，修订方案。定稿后验收实现，列出打回理由并复验。\nengine: agy\nmodelProfiles: ${JSON.stringify(profiles)}\n---\n产品经理\n`,
  });
  sb.spawnServer();
  const info = await waitForServer(sb.home);
  const client = new RemoteStudioClient({ baseUrl: `http://${info.host}:${info.port}`, token: info.token });
  const page = await (await getBrowser()).newPage({ viewport: { width: 1440, height: 850 } });
  page.setDefaultTimeout(5000);
  try {
    const snapshot = await client.getConfigSnapshot();
    if (!snapshot.ok) throw Error(snapshot.error.message);
    const { settings, settingsEtag } = snapshot.value;
    const updated = await client.putConfig(
      'settings',
      'settings',
      JSON.stringify({
        ...settings,
        engines: {
          ...settings.engines,
          codex: { ...settings.engines['codex'], defaultModel: 'gpt-6.3-astra' },
        },
      }),
      settingsEtag,
    );
    if (!updated.ok) throw Error(updated.error.message);
    const registered = await client.registerWorkspace({
      id: 'profiles',
      rootPath,
      configMode: 'repo',
      setCurrent: true,
    });
    if (!registered.ok) throw Error(registered.error.message);
    await page.goto(await mintRedeemUrl(info), { waitUntil: 'networkidle' });
    await page.getByTestId('nav-assets').click();
    await page.getByTestId('agent-item-reviewer').click();
    const detail = page.getByTestId('agent-edit-modal');
    const rows = detail.locator('.profile-row');
    const second = rows.nth(1);
    const trigger = second.getByTestId('agent-edit-model-input');
    await trigger.waitFor();
    expect(await detail.locator('.model-badge').count()).toBe(2);
    expect(await rows.first().locator('.model-badge .mb-icon').count()).toBe(1);
    expect(await second.locator('.model-badge .mb-icon').count()).toBe(1);
    expect(
      await second.locator('.model-badge select[data-testid=agent-edit-engine-select]').inputValue(),
    ).toBe('codex');
    const panel = page.locator('.mb-popover:popover-open');
    const shot = async (name: string) => {
      if (process.env['TEMPLATE_SHOTS'])
        await page.screenshot({ path: join(process.env['TEMPLATE_SHOTS'], name + '.png') });
    };
    const aligned = () =>
      panel.evaluate((el) => {
        const rect = el.getBoundingClientRect();
        const anchor = document.querySelector('.mb-trigger[aria-expanded=true]')!.getBoundingClientRect();
        return (
          rect.left >= 0 &&
          rect.right <= innerWidth &&
          rect.top >= 0 &&
          rect.bottom <= innerHeight &&
          rect.left <= anchor.right &&
          rect.right >= anchor.left &&
          Math.min(Math.abs(rect.top - anchor.bottom), Math.abs(rect.bottom - anchor.top)) <= 8 &&
          el.scrollWidth <= el.clientWidth
        );
      });
    await second.locator('.model-badge[title*="默认"],.model-badge[title*="引擎选择"]').waitFor();
    await expect.poll(() => trigger.innerText()).toBe('gpt-6.3-astra');
    await shot('profiles');
    await trigger.click();
    await expect.poll(aligned).toBe(true);
    await shot('profiles-menu');
    expect(await panel.locator('.mb-icon').count()).toBe(0);
    await page.setViewportSize({ width: 390, height: 844 });
    await expect.poll(aligned).toBe(true);
    await shot('profiles-narrow');
    const search = panel.getByLabel('搜索模型');
    await search.fill('custom-'.repeat(30));
    await expect.poll(aligned).toBe(true);
    await search.press('Escape');
    expect(await panel.count()).toBe(0);
    expect(await trigger.evaluate((e) => document.activeElement === e)).toBe(true);
    expect(await detail.getByTestId('agent-edit-cancel-btn').innerText()).toBe('关闭');
    await page.setViewportSize({ width: 1440, height: 850 });
    await trigger.click();
    await panel.locator('[data-choice="codex-fast"]').click();
    expect(await panel.count()).toBe(0);
    expect(await trigger.innerText()).toBe('codex-fast');
    expect(await rows.first().getByTestId('agent-edit-model-input').innerText()).toBe('gemini-4-neon-high');
    await trigger.click();
    await expect.poll(aligned).toBe(true);
    await panel.getByLabel('搜索模型').press('Escape');
    expect(await detail.getByText('放弃未保存的修改？').count()).toBe(0);
    const capacity = second.getByTestId('agent-edit-model-input-capacity');
    await capacity.click();
    await panel.getByLabel('上下文容量', { exact: true }).fill('900000');
    const save = detail.getByTestId('agent-edit-save-btn');
    await expect.poll(() => save.isDisabled()).toBe(true);
    await panel.getByLabel('上下文容量', { exact: true }).fill('256000');
    await panel.getByRole('button', { name: '完成' }).click();
    await expect.poll(() => save.isEnabled()).toBe(true);
    await second.getByRole('switch', { name: '高速模式' }).check();
    await second.getByLabel('推理等级').selectOption('ultra');
    await expect.poll(() => save.isEnabled()).toBe(true);
    expect(await second.locator('.model-badge').getAttribute('title')).toContain('高速开启');
    expect(await second.locator('.model-badge').getAttribute('title')).toContain('推理 超高');
    await shot('profiles-edited');
    await second.getByRole('button', { name: /删除方案/ }).click();
    expect(await rows.count()).toBe(1);
    expect(await detail.locator('.model-badge').count()).toBe(1);
  } finally {
    await page.close();
  }
}, 25000);

it('[CHAT-E07] 在深色主题下编辑紧凑模型、切换高速并保留精确参数', async () => {
  const sb = createTestSandbox({ channel: 'test', fakeEngines: true });
  sandboxes.push(sb);
  sb.spawnServer();
  const info = await waitForServer(sb.home);
  const page = await (await getBrowser()).newPage({ viewport: { width: 1220, height: 820 } });
  page.setDefaultTimeout(6000);
  try {
    await page.goto(await mintRedeemUrl(info));
    await page.getByTestId('nav-settings').click();
    await page.getByTestId('theme-mode-dark').click();
    await page.locator('html[data-theme-id="studio-teal-dark"]').waitFor();
    await page.getByTestId('nav-engines').click();
    await page
      .locator('.engine-list button')
      .filter({ hasText: /^Codex/ })
      .click();
    const trigger = page.getByTestId('engine-default-model-codex');
    const panel = page.locator('.mb-popover:popover-open');
    await trigger.click();
    await panel.getByLabel('搜索模型').fill('custom-gpt-model');
    await panel.getByRole('button', { name: '使用「custom-gpt-model」' }).click();
    expect(await trigger.innerText()).toContain('custom-gpt-model');
    await trigger.click();
    await panel.locator('[data-choice="codex-fast"]').click();
    expect(await panel.count()).toBe(0);
    const badge = page.locator('.model-badge[data-editable]').filter({ has: trigger });
    await badge.getByTestId('engine-default-model-codex-effort').selectOption('ultra');
    const fast = badge.getByRole('switch', { name: '高速模式' });
    await fast.check();
    await badge.getByTestId('engine-default-model-codex-capacity').click();
    await panel.getByLabel('上下文容量', { exact: true }).fill('256000');
    await panel.getByRole('button', { name: '完成', exact: true }).click();
    await badge.locator('[data-fast=on]').waitFor();
    expect(await badge.getAttribute('title')).toContain('推理 超高');
    expect(await badge.getAttribute('title')).toContain('上下文 256000');
    expect(await badge.innerText()).toContain('256K');
    expect(await badge.evaluate((el) => el.clientHeight <= 24 && el.scrollWidth <= el.clientWidth)).toBe(
      true,
    );
    const icon = badge.locator('.mb-icon');
    expect(await icon.count()).toBe(1);
    expect(await icon.getAttribute('title')).toBe('Codex');
    expect(await icon.evaluate((el) => getComputedStyle(el).maskImage)).not.toBe('none');
    if (process.env['TEMPLATE_SHOTS'])
      await page.screenshot({ path: join(process.env['TEMPLATE_SHOTS'], 'dark.png') });
    await fast.uncheck();
    await badge.locator('[data-fast=off]').waitFor();
    await trigger.click();
    await panel.getByRole('button', { name: /恢复继承/ }).click();
    await trigger.click();
    expect(await panel.getByRole('button', { name: /恢复继承/ }).count()).toBe(0);
    await panel.getByLabel('搜索模型').press('Escape');
    expect(await panel.count()).toBe(0);
    expect(await trigger.evaluate((el) => el === document.activeElement)).toBe(true);
  } finally {
    await page.close();
  }
}, 25000);

it('[WEB-N10] [CHAT-E08] only saves the selected valid engine and retries a failed read without another write', async () => {
  const sb = createTestSandbox({ channel: 'test', fakeEngines: true });
  sandboxes.push(sb);
  sb.spawnServer();
  const info = await waitForServer(sb.home);
  const page = await (await getBrowser()).newPage();
  page.setDefaultTimeout(6500);
  try {
    await page.goto(await mintRedeemUrl(info), { waitUntil: 'networkidle' });
    await page.getByTestId('nav-engines').click();
    await page
      .locator('.engine-list button')
      .filter({ hasText: /^Codex/ })
      .click();
    const save = page.getByRole('button', { name: '保存默认', exact: true });
    const cap = page.getByLabel('上下文容量', { exact: true });
    let writes = 0;
    let offline = true;
    await page.route('**/api/config/settings/settings', (route) => {
      writes++;
      return route.continue();
    });
    await page.route('**/api/config/snapshot*', (route) =>
      offline && writes ? route.abort() : route.continue(),
    );
    const modelButton = page.getByTestId('engine-default-model-codex');
    await modelButton.click();
    await page.locator('.mb-popover:popover-open [data-choice="codex-fast"]').click();
    const capacityButton = page.getByTestId('engine-default-model-codex-capacity');
    await capacityButton.click();
    await cap.fill('900000');
    await page.keyboard.press('Control+s');
    expect(await save.isDisabled()).toBe(true);
    expect(await cap.getAttribute('aria-invalid')).toBe('true');
    await page
      .locator('.engine-list button')
      .filter({ hasText: /^Cursor/ })
      .click();
    expect(await page.getByRole('button', { name: '保存后继续' }).isDisabled()).toBe(true);
    await page.keyboard.press('Escape');
    if (!(await cap.isVisible())) await capacityButton.click();
    expect(await cap.inputValue()).toBe('900000');
    expect(writes).toBe(0);
    await cap.fill('320000');
    await page.locator('[data-save-current]:enabled').waitFor();
    await page.keyboard.press('Control+s');
    await page.getByText('已提交，待核对', { exact: true }).waitFor();
    expect(writes).toBe(1);
    offline = false;
    await page.getByRole('button', { name: '重新核对' }).click();
    await page.getByText('已保存 · codex-fast · 容量 320000').waitFor();
    expect(writes).toBe(1);
    await page.reload({ waitUntil: 'networkidle' });
    await page.getByTestId('nav-engines').click();
    await page
      .locator('.engine-list button')
      .filter({ hasText: /^Codex/ })
      .click();
    expect(await capacityButton.innerText()).toContain('320K');
    await capacityButton.click();
    expect(await cap.inputValue()).toBe('320000');
  } finally {
    await page.close();
  }
}, 25000);
it('[WEB-N09] [PLAN-P16] [AC-04] [AC-07] rechecks a new wait before closing and keeps history accessible from the sidebar', async () => {
  const sb = createTestSandbox({ channel: 'test', fakeEngines: true });
  sandboxes.push(sb);
  sb.spawnServer();
  const info = await waitForServer(sb.home);
  const client = new RemoteStudioClient({
    baseUrl: 'http://' + info.host + ':' + info.port,
    token: info.token,
  });
  const page = await (await getBrowser()).newPage();
  page.setDefaultTimeout(6500);
  try {
    const planId = asPlanId('verify-finish');
    expect(
      (
        await client.dispatch({
          type: 'plan.create',
          planId,
          title: '核对售后回执',
          goal: '核对售后回执',
          scope: { kind: 'global' },
        })
      ).ok,
    ).toBe(true);
    await page.goto(await mintRedeemUrl(info), { waitUntil: 'networkidle' });
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    await button('打开任务 核对售后回执').click();
    await button('标记完成').click();
    await button('确认完成').waitFor();
    expect(await button('取消').evaluate((e) => e === document.activeElement)).toBe(true);
    expect(
      (
        await client.dispatch({
          type: 'plan.branch_add',
          kind: 'wait',
          planId,
          title: '退款回执',
          waitReason: '需要退款确认',
          detached: true,
          draft: false,
        })
      ).ok,
    ).toBe(true);
    await button('确认完成').click();
    await button('重新核对').waitFor();
    const retained = await client.getPlan(planId);
    expect(retained.ok && retained.value.status).toBe('active');
    await button('重新核对').click();
    await page.getByRole('dialog').getByText('等待交付 1 项').waitFor();
    await button('确认完成').waitFor();
    await button('取消').click();
    await button('打开任务 核对售后回执').hover();
    await button('更多 · 核对售后回执').click();
    expect(await page.getByTestId('cm-item-finish').isEnabled()).toBe(true);
    await page.keyboard.press('Escape');
    await page.getByTestId('task-attention-badge-plan-verify-finish').click();
    // [AC-13] A pending receipt cannot be sent twice. An explicit rejection keeps the input.
    // [AC-12] [AC-15] The task drawer must cover the detail panel. Escape dismisses one layer.
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByTestId('nav-work').click();
    const receiptRow = page.getByTestId('sidebar-task-plan-verify-finish');
    await receiptRow.locator('.task-more').click();
    await page.keyboard.press('Escape');
    await page.getByTestId('sidebar-settings-btn').click();
    await page.keyboard.press('Escape');
    expect(await receiptRow.isVisible()).toBe(true);
    await page.keyboard.press('Escape');
    await receiptRow.waitFor({ state: 'hidden' });
    await page.setViewportSize({ width: 1440, height: 900 });
    const input = page.getByTestId('drawer-wait-note-input');
    const send = page.getByTestId('drawer-wait-feed-btn');
    await input.fill('金额与回执相符');
    let attempts = 0;
    await page.route('**/api/commands', async (route) => {
      if (route.request().postDataJSON()?.command?.type !== 'plan.wait_feed') return route.continue();
      attempts++;
      await new Promise((resolve) => setTimeout(resolve, 300));
      await route.fulfill({
        status: 409,
        json: { error: { code: 'INVALID_STATE_TRANSITION', message: '回执未接受' } },
      });
    });
    await send.click();
    expect(await send.isDisabled()).toBe(true);
    await page.getByText('回执未接受').waitFor();
    expect(await input.inputValue()).toBe('金额与回执相符');
    expect(attempts).toBe(1);
    await page.unroute('**/api/commands');
    await page.getByTestId('drawer-wait-feed-btn').click();
    await page.getByTestId('sidebar-section-active').getByText('可完成').waitFor();
    await button('打开任务 核对售后回执').hover();
    await button('更多 · 核对售后回执').click();
    expect(
      (
        await client.dispatch({
          type: 'plan.branch_add',
          planId,
          kind: 'work',
          title: '补充检查',
          draft: true,
        })
      ).ok,
    ).toBe(true);
    await page.getByTestId('cm-item-why').filter({ hasText: '草稿待确认' }).waitFor();
    await page.getByTestId('cm-item-finish').click();
    await page.getByRole('dialog').getByText('草稿待确认 1 项').waitFor();
    await button('确认完成').click();
    await page.getByTestId('sidebar-show-history-btn').filter({ hasText: '已完成1' }).waitFor();
    await page.getByTestId('sidebar-show-history-btn').click();
    await button('打开任务 核对售后回执').waitFor();
    const done = await client.getPlan(planId);
    expect(done.ok && done.value.status).toBe('done');

    // [AC-05] [AC-14] A keyboard menu must restore the actual opener, even after a nested dialog.
    const opener = button('打开任务 核对售后回执');
    await opener.focus();
    await page.keyboard.press('Shift+F10');
    await page.getByTestId('cm-item-sidebar-task-delete').click();
    expect(
      await page.getByTestId('sidebar-delete-cancel-btn').evaluate((el) => el === document.activeElement),
    ).toBe(true);
    await page.keyboard.press('Escape');
    await page.locator('.ns-task-hitarea:focus').waitFor();
    expect(await opener.evaluate((el) => el === document.activeElement)).toBe(true);

    // [AC-13] Preserve selection on a transient failure, then handle a missing record on retry.
    let unavailable = true;
    await page.route('**/api/plans', (route) =>
      unavailable
        ? route.fulfill({
            status: 503,
            json: { error: { code: 'STORE_UNAVAILABLE', message: '暂时不可用' } },
          })
        : route.fulfill({ json: { items: [] } }),
    );
    await page.getByTestId('nav-refresh-btn').click();
    const retry = page.getByText('列表刷新失败，内容可能过期 · 重试');
    await retry.waitFor();
    expect(await opener.getAttribute('aria-current')).toBe('page');
    unavailable = false;
    await retry.click();
    await page.getByText('任务已不存在或无法访问').waitFor();
    await button('返回主页').click();
    await page.getByTestId('home-workbench').waitFor();
  } finally {
    client.dispose();
    await page.close();
  }
}, 25000);

it('[WEB-N09] [AC-06] [AC-13] keeps the next receipt open when a previous submission resolves', async () => {
  const sb = createTestSandbox({ channel: 'test', fakeEngines: true });
  sandboxes.push(sb);
  sb.spawnServer();
  const info = await waitForServer(sb.home);
  const client = new RemoteStudioClient({
    baseUrl: 'http://' + info.host + ':' + info.port,
    token: info.token,
  });
  const page = await (await getBrowser()).newPage();
  page.setDefaultTimeout(6500);
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  try {
    for (const [id, title] of [
      ['first', '发货回执'],
      ['second', '退款回执'],
    ] as const) {
      const planId = asPlanId(id);
      expect(
        (
          await client.dispatch({
            type: 'plan.create',
            planId,
            title,
            goal: title,
            scope: { kind: 'global' },
          })
        ).ok,
      ).toBe(true);
      expect(
        (
          await client.dispatch({
            type: 'plan.branch_add',
            planId,
            kind: 'wait',
            title,
            waitReason: '等待确认',
            detached: true,
            draft: false,
          })
        ).ok,
      ).toBe(true);
    }
    await page.goto(await mintRedeemUrl(info));
    const first = page.getByTestId('task-attention-badge-plan-first');
    await first.click();
    const input = page.getByTestId('drawer-wait-note-input');
    await input.fill('发货已核对');
    await page.route('**/api/commands', async (route) => {
      if (route.request().postDataJSON()?.command?.type === 'plan.wait_feed') await pending;
      await route.continue();
    });
    await page.getByTestId('drawer-wait-feed-btn').click();
    await page.getByTestId('task-attention-badge-plan-second').click();
    await page
      .getByTestId('drawer-wait-panel')
      .getByText(/退款回执/)
      .waitFor();
    await input.fill('退款待核对');
    release();
    await first.waitFor({ state: 'detached' });
    await page.getByTestId('sidebar-section-active').getByText('可完成').waitFor();
    expect(await input.inputValue()).toBe('退款待核对');
    expect(await page.getByTestId('sidebar-task-plan-second').getAttribute('data-active')).toBe('true');
  } finally {
    release();
    client.dispose();
    await page.close();
  }
}, 20000);

it('[WEB-N09] [PLAN-P16] finishes a plan from the sidebar without approving either pending gate', async () => {
  const sb = createTestSandbox({ channel: 'test', fakeEngines: true });
  sandboxes.push(sb);
  const repo = await sb.createGitRepo('finish-gates');
  sb.spawnServer();
  const info = await waitForServer(sb.home);
  const client = new RemoteStudioClient({ baseUrl: `http://${info.host}:${info.port}`, token: info.token });
  const page = await (await getBrowser()).newPage();
  page.setDefaultTimeout(6500);
  try {
    const snap = await client.getConfigSnapshot();
    if (!snap.ok) throw Error(snap.error.message);
    const workspaceId = asWorkspaceId('finish-test');
    const planId = asPlanId('finish-approvals');
    expect(
      (
        await client.putConfig(
          'workspaces',
          'workspaces',
          JSON.stringify({
            schemaVersion: 1,
            workspaces: [{ id: workspaceId, title: '验收工作区', rootPath: repo, isolation: 'serial' }],
          }),
          snap.value.workspacesEtag,
        )
      ).ok,
    ).toBe(true);
    expect(
      (
        await client.dispatch({
          type: 'plan.create',
          planId,
          title: '接力与子规划优化',
          goal: '验收',
          scope: { kind: 'workspace', workspaceId },
          canvasIsolation: 'direct',
        })
      ).ok,
    ).toBe(true);
    for (const title of ['接力验收', '子规划验收']) {
      expect(
        (
          await client.dispatch({
            type: 'plan.branch_add',
            planId,
            kind: 'work',
            title,
            goal: title,
            detached: true,
            draft: false,
            includeGate: true,
          })
        ).ok,
      ).toBe(true);
    }
    await expect
      .poll(
        async () => {
          const inbox = await client.getInbox();
          return inbox.ok && inbox.value.filter((i) => i.kind === 'gate').length;
        },
        { timeout: 8000 },
      )
      .toBe(2);
    await page.goto(await mintRedeemUrl(info), { waitUntil: 'networkidle' });
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    await button('打开任务 接力与子规划优化').click();
    await page.getByTestId('pending-gate-approve-btn').waitFor();
    expect(await button('标记完成').count()).toBe(0);
    await page.getByTestId('plan-status-btn').click();
    await page.getByTestId('canvas-close-plan-done-btn').click();
    const dialog = page.getByRole('dialog', { name: '标记规划完成' });
    await dialog.getByText('待审批 2 项').waitFor();
    expect(await dialog.textContent()).not.toContain('交付无待办');
    await page.keyboard.press('Escape');
    await button('打开任务 接力与子规划优化').hover();
    await button('更多 · 接力与子规划优化').click();
    await page.getByTestId('cm-item-why').waitFor();
    await page.getByTestId('cm-item-finish').click();
    await dialog.getByText('待审批 2 项').waitFor();
    await button('确认完成').click();
    await page.getByTestId('sidebar-show-history-btn').filter({ hasText: '已完成1' }).waitFor();
    await expect.poll(() => button('去审批').count()).toBe(0);
    const done = await client.getPlan(planId);
    expect(done.ok && done.value.status).toBe('done');
    expect(done.ok && done.value.nodes.filter((n) => n.status === 'awaiting_approval').length).toBe(2);
    const inbox = await client.getInbox();
    expect(inbox.ok && inbox.value.filter((i) => i.kind === 'gate')).toEqual([]);
  } finally {
    client.dispose();
    await page.close();
  }
}, 30000);
