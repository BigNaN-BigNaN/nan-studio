import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { type Browser, chromium, type Page } from 'playwright';
import { afterAll, beforeAll, expect, it } from 'vitest';

const base = 'https://pages.test/nan-studio/';
let browser: Browser;

beforeAll(async () => {
  browser = await chromium.launch({ headless: true });
});
afterAll(async () => browser?.close());

async function openPage(width: number, reducedMotion: 'reduce' | 'no-preference') {
  const page = await browser.newPage({
    viewport: { width, height: 900 },
    colorScheme: 'dark',
    reducedMotion,
  });
  page.setDefaultTimeout(8000);
  await page.route('**/*', (route) => {
    const url = route.request().url();
    if (!url.startsWith(base)) return route.abort();
    const path = new URL(url).pathname.slice('/nan-studio/'.length);
    const file = resolve('pages', !path || path.endsWith('/') ? `${path}index.html` : path);
    // The manual is generated independently in the Pages workflow.
    if (path === 'manual/chapters.js' && !existsSync(file))
      return route.fulfill({ body: '', contentType: 'text/javascript' });
    return route.fulfill({ path: file });
  });
  return page;
}

async function seek(page: Page, time: number) {
  await page.locator('#dawn input').evaluate((input: HTMLInputElement, t) => {
    input.value = String(t);
    input.dispatchEvent(new Event('input'));
  }, time);
}

it('[REL-P08] [REL-P09] install methods precede one 72s interactive canvas story and never hijack site theme', async () => {
  const page = await openPage(1360, 'no-preference');
  try {
    await page.goto(base);
    const bar = page.locator('#dawn input');
    const theme = page.locator('html');
    const frame = page.frameLocator('#dawn iframe');

    await page.locator('#dawn .play[aria-label="暂停"]').click();
    await seek(page, 0);
    expect(await page.locator('#install + #dawn iframe').count()).toBe(1);
    expect(await page.locator('main video, main iframe').count()).toBe(1);
    expect(
      await page.locator('main .demo, main a[href*="canvas/"], main a[href*="regression/"]').count(),
    ).toBe(0);
    expect(await bar.getAttribute('max')).toBe('72');

    await seek(page, 14);
    expect(await page.locator('#dawn output').innerText()).toBe('00:14 / 01:12');
    for (const [method, snippet] of [
      ['macOS / Linux', 'install.sh'],
      ['npm', 'npm install -g nan-studio'],
      ['Windows', 'install.ps1'],
    ] as const) {
      await page.locator('#install label').filter({ hasText: method }).click();
      expect(await page.locator('#install code:visible').innerText()).toContain(snippet);
    }
    expect(await page.locator('#dawn .play').getAttribute('aria-label')).toBe('播放');
    expect(Number(await bar.inputValue())).toBeCloseTo(14, 1);

    await seek(page, 71.6);
    expect(await theme.getAttribute('data-theme')).toBe('dark');
    await page.locator('#dawn .play').click();
    await expect.poll(() => page.locator('#dawn .play').getAttribute('aria-label')).toBe('播放');
    expect(await frame.locator('#brand').innerText()).toBe('NaN Studio');
    expect(await frame.locator('#slogan').innerText()).toBe('让每一次思考持续接力。');
    expect(await frame.locator('#finish').innerText()).not.toContain('N Agents');
    expect(await theme.getAttribute('data-theme')).toBe('dark');

    await page.locator('.theme-switch').click();
    await page.locator('body > .daybreak[hidden]').waitFor({ state: 'attached' });
    expect(await theme.getAttribute('data-theme')).toBe('light');

    await page.locator('#dawn .replay').click();
    await expect.poll(async () => Number(await bar.inputValue())).toBeLessThan(2);
    expect(await page.locator('#dawn .play').getAttribute('aria-label')).toBe('暂停');
  } finally {
    await page.close();
  }
});

it('[REL-P08] standalone story and regression pages still work independently', async () => {
  const page = await openPage(1360, 'no-preference');
  try {
    await page.goto(`${base}story/`);
    await page.getByRole('button', { name: '暂停' }).click();
    expect(await page.getByRole('button', { name: '播放' }).isVisible()).toBe(true);

    await page.goto(`${base}regression/`);
    await page.getByRole('button', { name: '暂停' }).click();
    expect(await page.getByRole('button', { name: '播放' }).isVisible()).toBe(true);
  } finally {
    await page.close();
  }
});

it('[REL-P09] [REL-P10] respects reduced motion and carries a deliberate choice to guide images on mobile', async () => {
  const page = await openPage(360, 'reduce');
  try {
    await page.goto(base);
    await page.locator('#dawn .play').waitFor();
    expect(await page.locator('#dawn .play').getAttribute('aria-label')).toBe('播放');
    await page.locator('.theme-switch').click();
    expect(await page.locator('body > .daybreak').count()).toBe(0);
    await page.goto(`${base}guide/`);
    await page.reload();
    expect(await page.locator('html').getAttribute('data-theme')).toBe('light');
    const image = page.locator('img[src$="/cut.png"]');
    await image.scrollIntoViewIfNeeded();
    await expect.poll(() => image.evaluate((el: HTMLImageElement) => el.currentSrc)).toMatch(/\/cut\.png$/);
    await page.locator('.theme-switch').click();
    await expect
      .poll(() => image.evaluate((el: HTMLImageElement) => el.currentSrc))
      .toMatch(/\/cut-dark\.png$/);
    await page.addInitScript(() =>
      Object.defineProperty(window, 'localStorage', {
        get() {
          throw Error('blocked');
        },
      }),
    );
    await page.goto(base);
    await page.locator('.theme-switch').click();
    expect(await page.locator('html').getAttribute('data-theme')).toBe('light');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(360);
  } finally {
    await page.close();
  }
});
