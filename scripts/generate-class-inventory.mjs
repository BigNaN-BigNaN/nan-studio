import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';

const root = process.cwd();
const roots = ['packages', 'apps', 'cmd', 'tests'];
const skip = new Set(['node_modules', 'dist', '.ns', '.ns-dev', 'temp', '.git', 'coverage']);
const files = [];

function walk(dir) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    if (skip.has(e.name)) continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p);
    else if (/\.(ts|tsx|js|mjs|cjs)$/.test(e.name) && !e.name.endsWith('.d.ts')) files.push(p);
  }
}

for (const r of roots) walk(join(root, r));

const classHeaderRe =
  /^(?:export\s+)?(?:abstract\s+)?class\s+(\w+)(?:\s+extends\s+([\w.]+))?(?:\s+implements\s+([^{]+))?/;

/** @type {Array<{name:string,extends:string|null,implements:string[],file:string,line:number,package:string,isTest:boolean,exported:boolean}>} */
const classes = [];

for (const file of files) {
  const text = readFileSync(file, 'utf8');
  const rel = relative(root, file).replace(/\\/g, '/');
  const lines = text.split(/\r?\n/);

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();
    if (!/\bclass\s+\w+/.test(trimmed)) continue;
    if (trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*')) continue;

    let header = trimmed;
    if (!trimmed.includes('{')) {
      for (let j = i + 1; j < Math.min(i + 8, lines.length); j++) {
        header += ` ${lines[j].trim()}`;
        if (lines[j].includes('{')) break;
      }
    }

    const m = classHeaderRe.exec(header);
    if (!m) continue;

    const name = m[1];
    const ext = m[2] || null;
    const impl = m[3]
      ? m[3]
          .replace(/\{.*$/, '')
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
      : [];

    const pkg = rel.startsWith('packages/')
      ? rel.split('/')[1]
      : rel.startsWith('apps/')
        ? `apps/${rel.split('/')[1]}`
        : rel.split('/')[0];

    const isTest =
      /(?:^|\/)(?:testing|__tests__)(?:\/|$)/.test(rel) ||
      /\.test\./.test(rel) ||
      /\.spec\./.test(rel) ||
      /\.int\.test\./.test(rel) ||
      /\.e2e\.test\./.test(rel);

    classes.push({
      name,
      extends: ext,
      implements: impl,
      file: rel,
      line: i + 1,
      package: pkg,
      isTest,
      exported: /^\s*export\s/.test(header),
    });
  }
}

const seen = new Set();
const uniq = [];
for (const c of classes) {
  const k = `${c.file}:${c.line}:${c.name}`;
  if (seen.has(k)) continue;
  seen.add(k);
  uniq.push(c);
}
uniq.sort(
  (a, b) =>
    a.package.localeCompare(b.package) || a.name.localeCompare(b.name) || a.file.localeCompare(b.file),
);

/** @type {Record<string, typeof uniq>} */
const byPkg = {};
for (const c of uniq) {
  if (!byPkg[c.package]) byPkg[c.package] = [];
  byPkg[c.package].push(c);
}

/** @type {Record<string, Array<{name:string,file:string,line:number,isTest:boolean}>>} */
const ports = {};
for (const c of uniq) {
  for (const p of c.implements) {
    if (!ports[p]) ports[p] = [];
    ports[p].push({ name: c.name, file: c.file, line: c.line, isTest: c.isTest });
  }
}

const summary = {
  generatedAt: new Date().toISOString(),
  total: uniq.length,
  production: uniq.filter((c) => !c.isTest).length,
  test: uniq.filter((c) => c.isTest).length,
  withExtends: uniq.filter((c) => c.extends).length,
  withImplements: uniq.filter((c) => c.implements.length > 0).length,
  packages: Object.fromEntries(
    Object.entries(byPkg)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => [
        k,
        {
          total: v.length,
          production: v.filter((c) => !c.isTest).length,
          test: v.filter((c) => c.isTest).length,
        },
      ]),
  ),
};

const moduleEdges = [
  { from: 'apps/web', to: 'client', note: 'protocol + client + React' },
  { from: 'apps/web', to: 'protocol', note: '' },
  { from: 'apps/cli', to: 'client', note: '' },
  { from: 'apps/cli', to: 'protocol', note: '' },
  { from: 'apps/cli', to: 'engine', note: '' },
  { from: 'apps/cli', to: 'runtime', note: '' },
  { from: 'apps/cli', to: 'server', note: '' },
  { from: 'server', to: 'protocol', note: '' },
  { from: 'server', to: 'engine', note: '' },
  { from: 'server', to: 'runtime', note: '' },
  { from: 'runtime', to: 'protocol', note: '' },
  { from: 'runtime', to: 'core', note: '' },
  { from: 'runtime', to: 'engine', note: '' },
  { from: 'runtime', to: 'sys-ops', note: '' },
  { from: 'runtime', to: 'native-loop', note: '' },
  { from: 'engine', to: 'protocol', note: '' },
  { from: 'engine', to: 'core', note: '' },
  { from: 'core', to: 'protocol', note: 'pure sync' },
  { from: 'client', to: 'protocol', note: '' },
];

mkdirSync(join(root, 'docs', 'generated'), { recursive: true });
writeFileSync(
  join(root, 'docs', 'generated', 'class-inventory.json'),
  JSON.stringify({ summary, classes: uniq, ports, moduleEdges, byPkg }, null, 2),
  'utf8',
);

function esc(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function badge(c) {
  const bits = [];
  if (c.isTest) bits.push('<span class="pill test">test</span>');
  else bits.push('<span class="pill prod">prod</span>');
  if (!c.exported) bits.push('<span class="pill priv">internal</span>');
  if (c.extends) bits.push(`<span class="pill ext">extends ${esc(c.extends)}</span>`);
  for (const p of c.implements) bits.push(`<span class="pill impl">implements ${esc(p)}</span>`);
  return bits.join(' ');
}

const pkgOrder = Object.keys(byPkg).sort((a, b) => a.localeCompare(b));

const portRows = Object.entries(ports)
  .sort(([a], [b]) => a.localeCompare(b))
  .map(([port, impls]) => {
    const items = impls
      .map(
        (i) =>
          `<li><a href="#${esc(i.name)}-${esc(i.file)}"><code>${esc(i.name)}</code></a> <span class="muted">${esc(i.file)}:${i.line}</span>${i.isTest ? ' <span class="pill test">test</span>' : ''}</li>`,
      )
      .join('');
    return `<tr><td><code>${esc(port)}</code></td><td><ul class="compact">${items}</ul></td></tr>`;
  })
  .join('\n');

const pkgSections = pkgOrder
  .map((pkg) => {
    const list = byPkg[pkg];
    const rows = list
      .map((c) => {
        const id = `${c.name}-${c.file}`;
        return `<tr id="${esc(id)}">
  <td><code class="cls">${esc(c.name)}</code></td>
  <td>${badge(c)}</td>
  <td><a class="mono" href="../../${esc(c.file)}">${esc(c.file)}:${c.line}</a></td>
</tr>`;
      })
      .join('\n');
    const meta = summary.packages[pkg];
    return `<section class="pkg" data-pkg="${esc(pkg)}">
  <h2>${esc(pkg)} <span class="muted">(${meta.total} · prod ${meta.production} · test ${meta.test})</span></h2>
  <table>
    <thead><tr><th>类</th><th>关系</th><th>位置</th></tr></thead>
    <tbody>${rows}</tbody>
  </table>
</section>`;
  })
  .join('\n');

const pkgCards = pkgOrder
  .map((pkg) => {
    const m = summary.packages[pkg];
    return `<button type="button" class="card" data-filter-pkg="${esc(pkg)}">
  <strong>${esc(pkg)}</strong>
  <span>${m.total}</span>
  <small>prod ${m.production} · test ${m.test}</small>
</button>`;
  })
  .join('\n');

const edgeLis = moduleEdges
  .map(
    (e) =>
      `<li><code>${esc(e.from)}</code> → <code>${esc(e.to)}</code>${e.note ? ` <span class="muted">(${esc(e.note)})</span>` : ''}</li>`,
  )
  .join('\n');

const extendsList = uniq
  .filter((c) => c.extends)
  .map(
    (c) =>
      `<li><code>${esc(c.name)}</code> extends <code>${esc(c.extends)}</code> <span class="muted">${esc(c.file)}</span></li>`,
  )
  .join('\n');

const html = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>NaN-Studio 类清单</title>
  <style>
    :root {
      --bg: #0f1419;
      --panel: #171d25;
      --panel2: #1c2430;
      --border: #2a3544;
      --text: #e7eef7;
      --muted: #8b9bb0;
      --accent: #e6a23c;
      --prod: #3d9a6a;
      --test: #6b7c93;
      --impl: #4c8bfd;
      --ext: #c26bdc;
      --priv: #a67c52;
      --mono: "IBM Plex Mono", ui-monospace, Menlo, Consolas, monospace;
      --sans: "IBM Plex Sans", "Segoe UI", system-ui, sans-serif;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: var(--sans);
      background: radial-gradient(1200px 600px at 10% -10%, #243044 0%, var(--bg) 55%);
      color: var(--text);
      line-height: 1.5;
    }
    header {
      position: sticky; top: 0; z-index: 10;
      backdrop-filter: blur(10px);
      background: rgba(15,20,25,.88);
      border-bottom: 1px solid var(--border);
      padding: 14px 20px;
      display: flex; flex-wrap: wrap; gap: 12px; align-items: center; justify-content: space-between;
    }
    h1 { margin: 0; font-size: 18px; font-weight: 650; letter-spacing: .2px; }
    h1 span { color: var(--accent); }
    .controls { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
    input[type="search"], select {
      background: var(--panel); color: var(--text); border: 1px solid var(--border);
      border-radius: 8px; padding: 8px 10px; font: inherit; min-width: 180px;
    }
    main { max-width: 1200px; margin: 0 auto; padding: 20px; display: grid; gap: 18px; }
    .hero {
      display: grid; grid-template-columns: repeat(auto-fit, minmax(140px, 1fr)); gap: 10px;
    }
    .stat {
      background: var(--panel); border: 1px solid var(--border); border-radius: 12px; padding: 14px;
    }
    .stat b { display: block; font-size: 24px; color: var(--accent); }
    .stat span { color: var(--muted); font-size: 12px; }
    .grid-cards {
      display: grid; grid-template-columns: repeat(auto-fill, minmax(160px, 1fr)); gap: 8px;
    }
    .card {
      text-align: left; cursor: pointer;
      background: var(--panel2); border: 1px solid var(--border); border-radius: 10px;
      padding: 10px 12px; color: inherit; font: inherit;
    }
    .card:hover, .card.active { border-color: var(--accent); }
    .card strong { display: block; }
    .card span { font-size: 22px; color: var(--accent); }
    .card small { color: var(--muted); }
    section.pkg, .panel {
      background: var(--panel); border: 1px solid var(--border); border-radius: 14px; padding: 14px 16px;
    }
    h2 { margin: 0 0 10px; font-size: 16px; }
    h3 { margin: 0 0 8px; font-size: 14px; color: var(--muted); font-weight: 600; }
    table { width: 100%; border-collapse: collapse; font-size: 13px; }
    th, td { text-align: left; padding: 8px 6px; border-bottom: 1px solid var(--border); vertical-align: top; }
    th { color: var(--muted); font-weight: 600; font-size: 12px; }
    .pill {
      display: inline-block; margin: 1px 4px 1px 0; padding: 1px 7px; border-radius: 999px;
      font-size: 11px; border: 1px solid var(--border); background: #121820;
    }
    .pill.prod { color: #b6f0d0; border-color: #2f6b4d; }
    .pill.test { color: #c9d4e3; }
    .pill.impl { color: #b9d2ff; border-color: #355ea8; }
    .pill.ext { color: #efc7fa; border-color: #7a3f8f; }
    .pill.priv { color: #e8c9a8; border-color: #7a5a3a; }
    .muted { color: var(--muted); }
    .mono, code { font-family: var(--mono); font-size: 12px; }
    code.cls { color: #f3d39a; font-size: 13px; }
    a { color: #9ec1ff; text-decoration: none; }
    a:hover { text-decoration: underline; }
    ul.compact { margin: 0; padding-left: 18px; }
    ul.compact li { margin: 2px 0; }
    .two { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
    @media (max-width: 900px) { .two { grid-template-columns: 1fr; } }
    .hidden { display: none !important; }
    footer { color: var(--muted); font-size: 12px; padding: 8px 0 24px; }
  </style>
</head>
<body>
  <header>
    <h1>NaN-Studio <span>类清单</span> <a href="./agent-work-roadmap.html" style="font-size:13px;font-weight:500;margin-left:10px">← 先看智能体/工作规划</a></h1>
    <div class="controls">
      <input id="q" type="search" placeholder="搜索类名 / 文件 / 端口…" />
      <select id="scope">
        <option value="all">全部</option>
        <option value="prod">仅生产</option>
        <option value="test">仅测试</option>
      </select>
      <select id="pkg">
        <option value="">全部包</option>
        ${pkgOrder.map((p) => `<option value="${esc(p)}">${esc(p)}</option>`).join('')}
      </select>
    </div>
  </header>
  <main>
    <div class="hero">
      <div class="stat"><b>${summary.total}</b><span>类声明合计</span></div>
      <div class="stat"><b>${summary.production}</b><span>生产（非 test）</span></div>
      <div class="stat"><b>${summary.test}</b><span>测试 / testing</span></div>
      <div class="stat"><b>${summary.withImplements}</b><span>implements 端口</span></div>
      <div class="stat"><b>${summary.withExtends}</b><span>extends（几乎只有 Error）</span></div>
      <div class="stat"><b>${pkgOrder.length}</b><span>涉及包 / 应用</span></div>
    </div>

    <section class="panel">
      <h2>按包分布</h2>
      <div class="grid-cards" id="pkgCards">${pkgCards}</div>
    </section>

    <div class="two">
      <section class="panel">
        <h2>模块依赖（7+3）</h2>
        <ul class="compact">${edgeLis}</ul>
        <p class="muted" style="margin:10px 0 0;font-size:12px">core / apps 无 class；领域逻辑在 core 纯函数，UI 为函数组件。</p>
      </section>
      <section class="panel">
        <h2>类继承 <span class="muted">extends</span></h2>
        <ul class="compact">${extendsList || '<li class="muted">无</li>'}</ul>
        <h3 style="margin-top:14px">说明</h3>
        <p class="muted" style="margin:0;font-size:12px">业务多态走 <code>implements &lt;Port&gt;</code>，不是 class 继承树。</p>
      </section>
    </div>

    <section class="panel">
      <h2>端口 → 实现类</h2>
      <table>
        <thead><tr><th>端口 / 接口</th><th>实现</th></tr></thead>
        <tbody>${portRows}</tbody>
      </table>
    </section>

    ${pkgSections}

    <footer>
      生成于 ${esc(summary.generatedAt)} · 数据旁路
      <code>docs/generated/class-inventory.json</code> ·
      重跑 <code>node scripts/generate-class-inventory.mjs</code>
    </footer>
  </main>
  <script>
    const q = document.getElementById('q');
    const scope = document.getElementById('scope');
    const pkg = document.getElementById('pkg');
    const cards = [...document.querySelectorAll('[data-filter-pkg]')];

    function apply() {
      const query = q.value.trim().toLowerCase();
      const sc = scope.value;
      const pk = pkg.value;
      for (const section of document.querySelectorAll('section.pkg')) {
        const sectionPkg = section.getAttribute('data-pkg');
        let any = false;
        for (const tr of section.querySelectorAll('tbody tr')) {
          const text = tr.innerText.toLowerCase();
          const isTest = tr.innerHTML.includes('pill test');
          let ok = true;
          if (pk && sectionPkg !== pk) ok = false;
          if (sc === 'prod' && isTest) ok = false;
          if (sc === 'test' && !isTest) ok = false;
          if (query && !text.includes(query)) ok = false;
          tr.classList.toggle('hidden', !ok);
          if (ok) any = true;
        }
        section.classList.toggle('hidden', pk ? sectionPkg !== pk || !any : !any && !!query);
      }
      for (const c of cards) {
        c.classList.toggle('active', pk && c.getAttribute('data-filter-pkg') === pk);
      }
    }
    q.addEventListener('input', apply);
    scope.addEventListener('change', apply);
    pkg.addEventListener('change', apply);
    for (const c of cards) {
      c.addEventListener('click', () => {
        const id = c.getAttribute('data-filter-pkg');
        pkg.value = pkg.value === id ? '' : id;
        apply();
        if (pkg.value) document.querySelector('section.pkg[data-pkg="' + pkg.value + '"]')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
    }
  </script>
</body>
</html>
`;

writeFileSync(join(root, 'docs', 'generated', 'class-inventory.html'), html, 'utf8');
console.log(JSON.stringify(summary, null, 2));
console.log('Wrote docs/generated/class-inventory.html');
console.log('Wrote docs/generated/class-inventory.json');
