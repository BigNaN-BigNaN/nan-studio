import { existsSync, readFileSync } from 'node:fs';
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
    // Support seeking before Chromium has buffered the whole recording.
    if (path === 'story/daybreak.mp4') {
      const bytes = readFileSync(file);
      const range = /^bytes=(\d+)-(\d*)$/.exec(route.request().headers().range ?? '');
      if (range) {
        const first = Number(range[1]);
        const last = Math.min(Number(range[2] || bytes.length - 1), bytes.length - 1);
        return route.fulfill({
          status: 206,
          contentType: 'video/mp4',
          headers: { 'Accept-Ranges': 'bytes', 'Content-Range': `bytes ${first}-${last}/${bytes.length}` },
          body: bytes.subarray(first, last + 1),
        });
      }
    }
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

it('[REL-P08] [REL-P09] install methods precede one film and only an explicit click changes the theme', async () => {
  const page = await openPage(1360, 'no-preference');
  try {
    await page.goto(base);
    const bar = page.locator('#dawn input');
    const theme = page.locator('html');
    await page.locator('#dawn .play[aria-label="暂停"]').click();
    await seek(page, 0);
    expect(await page.locator('#dawn .finale').isVisible()).toBe(false);
    const video = page.locator('#dawn video');
    expect(
      await video.evaluate((el: HTMLVideoElement) => [el.videoWidth, el.videoHeight, el.muted, el.loop]),
    ).toEqual([1920, 1080, true, false]);
    const duration = await video.evaluate((el: HTMLVideoElement) => el.duration);
    expect(duration).toBeCloseTo(45, 1);
    expect(await page.locator('#install + #dawn video').count()).toBe(1);
    expect(await page.locator('main video, main iframe').count()).toBe(1);
    expect(
      await page.locator('main .demo, main a[href*="canvas/"], main a[href*="regression/"]').count(),
    ).toBe(0);
    await seek(page, 14);
    await expect.poll(() => video.evaluate((el: HTMLVideoElement) => el.seeking)).toBe(false);
    expect(await video.evaluate((el: HTMLVideoElement) => el.currentTime)).toBeCloseTo(14);
    for (const [method, snippet] of [
      ['macOS / Linux', 'install.sh'],
      ['npm', 'npm install -g nan-studio'],
      ['Windows', 'install.ps1'],
    ] as const) {
      await page.locator('#install label').filter({ hasText: method }).click();
      expect(await page.locator('#install code:visible').innerText()).toContain(snippet);
    }
    expect(await video.evaluate((el: HTMLVideoElement) => el.paused)).toBe(true);
    expect(await bar.inputValue()).toBe('14');
    await seek(page, duration - 2);
    expect(await page.locator('.finale button').isVisible()).toBe(false);
    expect(await theme.getAttribute('data-theme')).toBe('dark');
    await page.locator('#dawn .play').click();
    await expect.poll(() => video.evaluate((el: HTMLVideoElement) => el.ended), { timeout: 7000 }).toBe(true);
    await page.getByRole('button', { name: '试试切换主题' }).click();
    await page.locator('body > .daybreak[hidden]').waitFor({ state: 'attached' });
    expect(await theme.getAttribute('data-theme')).toBe('light');
    await page.locator('#dawn .replay').click();
    await expect.poll(async () => Number(await bar.inputValue())).toBeLessThan(2);
    expect(await video.evaluate((el: HTMLVideoElement) => el.paused)).toBe(false);
  } finally {
    await page.close();
  }
});

it('[REL-P08] the regression recording still works on its own page', async () => {
  const page = await openPage(1360, 'no-preference');
  try {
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
