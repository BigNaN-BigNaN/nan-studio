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

it('[REL-P08] [REL-P09] the original shot, review and replay share a seekable timeline without changing the site', async () => {
  const page = await openPage(1360, 'no-preference');
  try {
    await page.goto(base);
    const bar = page.locator('#dawn input');
    const theme = page.locator('html');
    await page.locator('#dawn .play[aria-label="暂停"]').click();
    await seek(page, 0);
    expect(await page.locator('#dawn .finale').isVisible()).toBe(false);
    const clock = page.frameLocator('[data-excerpt]').locator('#day');
    expect(await clock.textContent()).toBe('昨晚');
    await seek(page, 2);
    expect(await clock.textContent()).toBe('今早');
    await seek(page, 14);
    expect(await page.locator('#dawn .sources span').allTextContents()).toEqual([
      '全量回归演示',
      '官网首页',
      '设计要求',
    ]);
    expect(await page.locator('#dawn .instruction').textContent()).toContain('第 29 秒');
    await page.locator('#regression').scrollIntoViewIfNeeded();
    await page.frameLocator('#regression iframe').getByRole('button', { name: '暂停' }).waitFor();
    expect(await bar.inputValue()).toBe('14');
    await seek(page, 22);
    expect(await page.locator('.delivery.day').isVisible()).toBe(true);
    expect(await page.locator('.finale button').isVisible()).toBe(false);
    expect(await theme.getAttribute('data-theme')).toBe('dark');
    await seek(page, 24);
    await page.getByRole('button', { name: '试试切换主题' }).click();
    await page.locator('body > .daybreak[hidden]').waitFor({ state: 'attached' });
    expect(await theme.getAttribute('data-theme')).toBe('light');
    await page.locator('#dawn .replay').click();
    expect(Number(await bar.inputValue())).toBeLessThan(2);
  } finally {
    await page.close();
  }
});

it('[REL-P09] [REL-P10] respects reduced motion and carries a deliberate choice to guide images on mobile', async () => {
  const page = await openPage(360, 'reduce');
  try {
    await page.goto(base);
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
