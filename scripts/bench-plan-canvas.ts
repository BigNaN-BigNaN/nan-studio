import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { chromium } from 'playwright';
import type {
  CanvasViewScope,
  PlanCanvasSidecarState,
  PlanState,
  WorkState,
} from '../packages/protocol/dist/index.js';
import { canvas500 } from './fixtures/plan-canvas-500.js';

// Local HTTP fixtures carry wire IDs, so apply the same JSON boundary as the remote client.
const { plan, works, state }: { plan: PlanState; works: WorkState[]; state: PlanCanvasSidecarState } =
  JSON.parse(JSON.stringify(canvas500()));
const api = new Map<string, unknown>([
  ['/api/locks', { buckets: {} }],
  [
    '/api/hello',
    { build: { buildId: 'fixture', version: '1' }, busy: {}, instanceId: 'test', federationEnabled: false },
  ],
  [
    '/api/config/snapshot',
    { settings: {}, workspaces: [], agents: [], flows: [], workTypes: [], assets: [], generation: 1 },
  ],
  [
    '/api/plans',
    {
      items: [
        {
          id: plan.id,
          title: plan.brief.title,
          status: plan.status,
          nodeCount: 500,
          draftCount: 0,
          lastSeq: 1,
          updatedAtMs: 10,
        },
      ],
    },
  ],
  ['/api/plans/bench', { state: plan }],
  ['/api/plans/bench/canvas-sidecar', state],
  ...works.map((w) => [`/api/works/${w.id}`, { state: w }] as const),
]);
// Only the local transport is simulated. Use the same read projections as the HTTP handlers.
const projected = process.argv.includes('--projected');
const buildRoot = process.env['CANVAS_BENCH_DIST'] ?? 'dist/web';
const expectedCards = plan.nodes
  .slice(0, 50)
  .filter((n) => !state.workOverrides[n.id]?.collapsed)
  .map((n) => n.id);
// Only links whose projected endpoints and family coincide require multiplicity labels.
const expectedCounts = (state.groups ?? [])
  .flatMap((g) => {
    const members = new Set(g.members.map((m) => m.nodeId));
    return [
      plan.edges.filter((e) => members.has(e.to) && !members.has(e.from) && e.kind === 'wait').length,
      plan.nodes.filter((n) => members.has(n.id) && n.sourceRefs?.nodeIds.length).length,
    ];
  })
  .sort();

const runs = Number(process.argv.slice(2).find((v) => !v.startsWith('--')) ?? 10);
if (!Number.isSafeInteger(runs) || runs < 1) throw Error('运行次数必须为正整数');
const workById = new Map<string, WorkState>(works.map((w) => [w.id, w]));
const snapshot = { state, revision: 1 };
const server = createServer(async (req, res) => {
  const path = new URL(req.url ?? '/', 'http://localhost').pathname;
  if (path.startsWith('/api/')) {
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('X-Sidecar-Revision', '1');
    if (projected && path.startsWith('/api/plans/bench/canvas-')) {
      const { canvasDisplay } = await import('../packages/runtime/src/store/plan-canvas-display.js');
      const { canvasSummary, canvasDetails } = await import(
        '../packages/engine/src/plan/plan-canvas-query.js'
      );
      if (path.endsWith('/canvas-display')) {
        res.end(JSON.stringify(canvasDisplay(snapshot)));
        return;
      }
      const input: Buffer[] = [];
      for await (const chunk of req) input.push(chunk);
      const query = JSON.parse(Buffer.concat(input).toString());
      const work = (id: string) => workById.get(id);
      const result = path.endsWith('/canvas-summary')
        ? canvasSummary(plan, snapshot, query, work)
        : canvasDetails(plan, snapshot, query, work);
      res.statusCode = result.ok ? 200 : 400;
      res.end(JSON.stringify(result.ok ? result.value : { error: result.error }));
      return;
    }
    res.end(JSON.stringify(api.get(path) ?? { items: [], enabled: false }));
    return;
  }
  const file = path === '/' ? '/index.html' : path;
  if (!/^\/(index.html|assets\/[\w.-]+)$/.test(file)) {
    res.writeHead(404).end();
    return;
  }
  res.setHeader(
    'Content-Type',
    file.endsWith('.js')
      ? 'application/javascript'
      : file.endsWith('.css')
        ? 'text/css'
        : file.endsWith('.html')
          ? 'text/html'
          : 'font/woff2',
  );
  res.end(readFileSync(`${buildRoot}${file}`));
});
async function main() {
  if (process.argv.includes('--check-fixture')) {
    const { canvasSummary } = await import('../packages/engine/src/plan/plan-canvas-query.js');
    const scope: CanvasViewScope = {
      showArchived: false,
      collapsedGroups: (state.groups ?? []).map((g) => ({
        groupId: g.id,
        memberIds: g.members.map((m) => m.nodeId),
      })),
    };
    const result = canvasSummary(plan, snapshot, scope, (id) => workById.get(id));
    if (!result.ok) throw Error(result.error.message);
    const { canvasDetails } = await import('../packages/engine/src/plan/plan-canvas-query.js');
    const { canvasDisplay } = await import('../packages/runtime/src/store/plan-canvas-display.js');
    const payload = JSON.stringify(result.value);
    const targets = result.value.cards
      .filter((c) => !state.workOverrides[c.id]?.collapsed)
      .map((c) => ({ kind: 'card' as const, nodeId: c.id, detailVersion: c.detailVersion }));
    const details = canvasDetails(plan, snapshot, { scope, version: result.value.version, targets }, (id) =>
      workById.get(id),
    );
    if (!details.ok || details.value.some((d) => d.kind !== 'loaded')) throw Error('可见卡片读取失败');
    const visible = JSON.stringify(details.value);
    const display = JSON.stringify(canvasDisplay(snapshot));
    const size = (input: unknown) => Buffer.byteLength(JSON.stringify(input));
    const fullBytes =
      size({ state: plan }) + size(state) + works.reduce((sum, w) => sum + size({ state: w }), 0);
    const { cards, groups, nodeIndex, edges } = result.value;
    if (
      cards.length !== 50 ||
      groups.length !== 5 ||
      nodeIndex.length !== 500 ||
      groups.some((g) => g.total !== 90) ||
      edges.length !== 64 ||
      /BODY_|HISTORY_|INTERNAL_/.test(payload + visible + display)
    )
      throw Error('画布夹具校验失败');
    console.log({
      cards: cards.length,
      groups: groups.length,
      edges: edges.length,
      legacyFixtureBytes: fullBytes,
      visibleCardDetails: targets.length,
      displayBytes: Buffer.byteLength(display),
      summaryBytes: Buffer.byteLength(payload),
      cardBytes: Buffer.byteLength(visible),
      projectedFixtureBytes: Buffer.byteLength(display + payload + visible),
      fixture: createHash('sha256').update(JSON.stringify({ plan, works, state })).digest('hex'),
    });
    return;
  }

  if (projected) {
    await import('../packages/engine/src/plan/plan-canvas-query.js');
    await import('../packages/runtime/src/store/plan-canvas-display.js');
  }
  const browser = await chromium.launch({ channel: 'chrome' });
  try {
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw Error('port');
    const url = `http://127.0.0.1:${address.port}/?view=canvas&plan=bench`;
    const hash = (v: string) => createHash('sha256').update(v).digest('hex');
    console.log(
      JSON.stringify({
        chrome: browser.version(),
        fixture: hash(JSON.stringify({ plan, works, state })),
        build: hash(readFileSync(`${buildRoot}/index.html`, 'utf8')),
        platform: process.platform,
      }),
    );
    for (let i = -2; i < runs; i++) {
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
      page.on('pageerror', (e) => console.error(e.stack));
      const cdp = await page.context().newCDPSession(page);
      await cdp.send('Network.enable');
      await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
      let bytes = 0,
        business = 0,
        ws = 0,
        requests = 0;
      const urls = new Set<string>();
      cdp.on('Network.responseReceived', (e) => {
        if (e.response.url.includes('/api/')) urls.add(e.requestId);
      });
      cdp.on('Network.loadingFinished', (e) => {
        bytes += e.encodedDataLength;
        if (urls.has(e.requestId)) {
          business += e.encodedDataLength;
          requests++;
        }
      });
      cdp.on('Network.webSocketFrameReceived', (e) => {
        ws += Buffer.byteLength(e.response.payloadData);
      });
      await page.addInitScript(() => performance.setResourceTimingBufferSize(3000));
      let hiddenRequests = 0;
      page.on('response', (response) => {
        const path = new URL(response.url()).pathname;
        if (
          path === '/api/plans/bench' ||
          Number(path.split('/api/works/w')[1]) >= 50 ||
          path.endsWith('/canvas-sidecar')
        )
          hiddenRequests++;
        if (path.endsWith('/canvas-details')) {
          const { targets } = response.request().postDataJSON();
          hiddenRequests += targets.filter(
            (t: { nodeId?: string }) => t.nodeId && Number(t.nodeId.slice(1)) >= 50,
          ).length;
        }
      });
      const loaded = new Set<string>();
      let pending = 0;
      let failed = false;
      const initial = new Set<import('playwright').Request>();
      page.on('request', (req) => {
        const path = new URL(req.url()).pathname;
        if (req.method() === 'PUT' || !/^\/api\/(plans\/bench|works\/w\d+)/.test(path)) return;
        initial.add(req);
        pending++;
      });
      page.on('requestfinished', async (req) => {
        if (!initial.has(req) || req.method() === 'PUT') return;
        try {
          const response = await req.response();
          if (!response?.ok()) {
            failed = true;
            return;
          }
          if (req.url().endsWith('/canvas-details')) {
            const items = await response.json();
            for (const row of items) {
              if (row.kind !== 'loaded' || row.value.kind !== row.target.kind) failed = true;
              else if (row.value.kind === 'card') loaded.add(row.target.nodeId);
            }
          }
        } catch {
          failed = true;
        } finally {
          pending--;
        }
      });
      page.on('requestfailed', (req) => {
        if (initial.has(req)) failed = true;
      });
      await page.goto(url);

      await page
        .waitForFunction(
          () =>
            document.querySelectorAll('.react-flow__node').length === 55 &&
            document.querySelectorAll('.canvas-group.compact').length === 5 &&
            document.querySelector('.react-flow__viewport')?.getAttribute('style')?.includes('scale(0.32)') &&
            document.querySelector('.react-flow__edge'),
          null,
          { timeout: 15000 },
        )
        .catch(async (e) => {
          console.error(
            await page
              .locator('body')
              .innerText()
              .then((t) => t.slice(0, 200)),
            requests,
            await page.locator('.react-flow__node').count(),
            await page
              .locator('.react-flow__viewport')
              .evaluateAll((es) => es.map((e) => e.getAttribute('style'))),
          );
          throw e;
        });
      if (!projected)
        await page.waitForFunction(
          () =>
            performance.getEntriesByType('resource').filter((e) => e.name.includes('/api/works/w')).length >=
            499,
        );
      else
        await page.waitForFunction(() =>
          performance.getEntriesByType('resource').some((e) => e.name.endsWith('/canvas-summary')),
        );
      let stable = 0;
      let prior = '';
      const deadline = Date.now() + 15000;
      let ms = 0;
      while (stable < 2) {
        if (failed) throw Error('必需请求失败');
        const frame = await page.evaluate(async () => {
          await new Promise((r) => requestAnimationFrame(r));
          const viewport = document.querySelector<HTMLElement>('.react-flow__viewport');
          const nodes = [...document.querySelectorAll('.react-flow__node')];
          const wires = [
            ...document.querySelectorAll<SVGPathElement>('.react-flow__edge path.react-flow__edge-path'),
          ];
          const bundles = [...document.querySelectorAll('.react-flow__edge title')]
            .flatMap((e) => {
              const count = Number(e.textContent?.match(/·\s*(\d+)/)?.[1]);
              return count > 1 ? [count] : [];
            })
            .sort();
          const badges = [...document.querySelectorAll('.lf-rf-edge-label')]
            .filter((el) => el.getBoundingClientRect().width > 0)
            .flatMap(
              (el) =>
                el.textContent
                  ?.match(/×(\d+)/)
                  ?.slice(1)
                  .map(Number) ?? [],
            )
            .sort();
          const badgeBoxes = [...document.querySelectorAll('.lf-rf-edge-label')].map((el) =>
            el.getBoundingClientRect().toJSON(),
          );
          const rects = nodes.map((n) => {
            const { x, y, width, height } = n.getBoundingClientRect();
            return [x, y, width, height];
          });
          const paths = wires.map((p) => p.getAttribute('d'));
          return {
            ms: performance.now(),
            viewportTransform: viewport?.style.transform,
            badges,
            bundles,
            edgeCount: wires.length,
            ready:
              nodes.length === 55 &&
              document.querySelectorAll('.canvas-group.compact').length === 5 &&
              viewport?.getAttribute('style')?.includes('scale(0.32)') &&
              rects.every((r) => r[2]! > 0 && r[3]! > 0) &&
              paths.every((p) => p && !p.includes('NaN')) &&
              !document.querySelector('.canvas-group-notice'),
            geometry: JSON.stringify([rects, paths, badgeBoxes, viewport?.getAttribute('style')]),
          };
        });
        const ready =
          pending === 0 &&
          (!projected || expectedCards.every((id) => loaded.has(id))) &&
          frame.ready &&
          frame.viewportTransform ===
            `translate(${state.viewport?.x}px, ${state.viewport?.y}px) scale(${state.viewport?.zoom})` &&
          frame.edgeCount === 64 &&
          JSON.stringify(frame.bundles) === JSON.stringify(expectedCounts) &&
          JSON.stringify(frame.badges) === JSON.stringify(expectedCounts);
        stable = ready && frame.geometry === prior ? stable + 1 : 0;
        prior = ready ? frame.geometry : '';
        ms = frame.ms;
        if (Date.now() > deadline)
          throw Error(
            JSON.stringify({ ...frame, geometry: undefined, pending, loaded: loaded.size, expectedCounts }),
          );
      }

      await page.waitForLoadState('networkidle');
      const heap = (await cdp.send('Runtime.getHeapUsage')).usedSize;
      const dom = await cdp.send('Memory.getDOMCounters');
      if (projected && hiddenRequests > 0) throw Error('首屏出现隐藏详情或全量请求');
      const sample = {
        ms,
        bytes,
        business,
        ws,
        requests,
        heap,
        dom,
        projected,
        hiddenRequests,
        visibleDetails: loaded.size,
        stableFrames: stable,
      };
      await page.evaluate(
        'window.framesList=[];requestAnimationFrame(function tick(t){framesList.push(t);if(framesList.length<400)requestAnimationFrame(tick)})',
      );
      await page.mouse.move(850, 730);
      await page.mouse.down({ button: 'middle' });
      await page.mouse.move(910, 780, { steps: 20 });
      await page.mouse.move(850, 730, { steps: 20 });
      await page.mouse.up({ button: 'middle' });
      for (const delta of [20, -20]) for (let j = 0; j < 20; j++) await page.mouse.wheel(delta, delta);
      for (const selector of ['.react-flow__node:has(.plan-node-head-row)', '.canvas-group.compact']) {
        const box = await page.locator(selector).first().boundingBox();
        if (!box) throw Error(selector);
        await page.mouse.move(box.x + 12, box.y + 10);
        await page.mouse.down();
        await page.mouse.move(box.x + 90, box.y + 70, { steps: 20 });
        await page.mouse.up();
      }
      const frames = await page.evaluate(() => Reflect.get(window, 'framesList') as number[]);
      const gaps = frames
        .slice(1)
        .map((v, j) => v - frames[j]!)
        .sort((a, b) => a - b);
      console.log(
        JSON.stringify({
          i,
          ...sample,
          frameP95: gaps[Math.ceil(0.95 * gaps.length) - 1],
          longFrames: gaps.filter((t) => t > 50).length,
          frames: gaps.length,
        }),
      );
      await page.close();
    }
  } finally {
    await browser.close();
    server.close();
  }
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
