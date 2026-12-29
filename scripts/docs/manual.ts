import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import { marked, Renderer, type Tokens } from 'marked';
import {
  type Operation,
  operationCatalog,
  operationFields,
  toolName,
} from '../../packages/protocol/src/index.js';
import { ROOT } from '../impact-map.js';
import { operations, protocol, toolArticle, toolIndex, toolPath, toolSection } from './tool-reference.js';

const repository = 'https://github.com/BigNaN-BigNaN/nan-studio/blob/main/';
const index = 'docs/manual/README.md';
const output = join(ROOT, 'pages/manual');
const read = (file: string) => readFileSync(join(ROOT, file), 'utf8').replaceAll('\r', '');
const escapeHtml = (s: string) =>
  s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^\p{Letter}\p{Number}_ -]/gu, '')
    .trim()
    .replace(/\s+/g, '-');
const relativeTo = (file: string, href: string) => posix.join(posix.dirname(file), href);

type Entry = { title: string; path: string; source: string; group: string; summary: string };
const entries: Entry[] = [];
let group = '';
for (const token of marked.lexer(read(index))) {
  if (token.type === 'heading' && token.depth === 2) group = token.text;
  if (token.type !== 'table') continue;
  for (const [label, description] of token.rows as Tokens.TableCell[][]) {
    const link = label?.tokens[0];
    if (!group || link?.type !== 'link' || !description) throw Error('手册目录中的每一行需要文档链接和摘要');
    const source = relativeTo(index, link.href);
    const name = posix.basename(source, '.md');
    const path = `${name === 'README' ? posix.basename(posix.dirname(source)) : name}/`;
    entries.push({ title: link.text, source, group, path, summary: description.text });
  }
}
const paths = new Map(entries.map((e) => [e.source, e.path]));
paths.set(index, '');
const groups = new Set(entries.map((e) => e.group));
const tools = entries.find((e) => e.path === 'tools/')!;
const search: { title: string; path: string; group: string; summary: string; keywords: string }[] = [];
const pages = new Map<string, string>();
const related = new Map<Operation, Set<Entry>>();
const meanings = new Map<string, string>();
for (const token of marked.lexer(read('docs/commands/contracts.md'))) {
  if (token.type !== 'table' || token.header[0]?.text !== '参数') continue;
  for (const [label, description] of token.rows as Tokens.TableCell[][]) {
    const key = label?.tokens[0];
    if (key?.type === 'codespan' && description) meanings.set(key.text, description.text);
  }
}
if (!meanings.size) throw Error('调用约定中缺少常用参数表');

// Preserve published fragment URLs, including the links in Quick Start.
const fragments: Record<string, string> = {
  添加本地目录: 'add',
  '项目中的 .ns 目录': 'files',
  切换工作区: 'switch',
  接入已有工具: 'connect',
  选择模型: 'model',
  默认值如何生效: 'defaults',
  新建智能体: 'create',
  模型与权限: 'permissions',
  分清三种角色: 'roles',
  创建第一段对话: 'create',
  查看回复和追问: 'continue',
  升格为规划图: 'plan',
  创建一张画布: 'create',
  查看对话与结果: 'nodes',
  移动和定位: 'view',
  从对话切出素材: 'extract',
  交给下一个节点: 'reuse',
  使用可勾选清单: 'checklist',
  安装脚本下载失败: 'install',
  '终端找不到 nan 命令': 'path',
  浏览器没有打开或端口被占用: 'start',
  '装好了 AI 工具仍无法对话': 'login',
  开工检查未就绪: 'readiness',
  有回复但找不到文件: 'result',
};

function render(entry: Entry, base: string, op?: Operation) {
  const { source, path, title, summary } = entry;
  let body = op ? toolArticle(op, meanings) : entry === tools ? toolIndex() : read(source);
  // Drop the repository heading and navigation line. Keep contextual links in the article.
  body = body.replace(/^# [^\n]+\n+/, '').replace(/^\[[^\n]+ · [^\n]+\n+/, '');
  if (path === 'headless/') body = body.split('## 上次审查')[0]!;
  let lead = summary;
  if (source.startsWith('docs/manual/')) {
    const [intro, ...rest] = body.split('\n\n');
    lead = intro!;
    body = rest.join('\n\n');
  }
  if (entry === tools)
    lead = `共 ${operations.length} 项操作，按工具包分组。CLI 使用点分名称，MCP 使用对应的工具名称。`;
  const renderer = new Renderer();
  const ids = new Set<string>();
  renderer.heading = function ({ text, tokens, depth }) {
    const id = fragments[text] ?? slug(text);
    if (!id || ids.has(id)) throw Error(`${source} 重复或空标题 ${text}`);
    ids.add(id);
    return `<h${depth} id="${id}">${this.parser.parseInline(tokens)}<a class="anchor" aria-label="链接到${escapeHtml(text)}" href="#${id}">#</a></h${depth}>\n`;
  };
  renderer.link = function (token) {
    if (/^(https?:|#)/.test(token.href)) return Renderer.prototype.link.call(this, token);
    const [file, hash] = token.href.split('#');
    const dest = relativeTo(source, file!);
    const href = paths.has(dest) ? base + paths.get(dest) : repository + dest;
    return Renderer.prototype.link.call(this, { ...token, href: href + (hash ? `#${hash}` : '') });
  };
  renderer.image = ({ text, href }) => {
    const file = relativeTo(source, href);
    const dark = file.replace(/\.png$/, '-dark.png');
    if (
      !file.startsWith('pages/guide/images/') ||
      !existsSync(join(ROOT, file)) ||
      !existsSync(join(ROOT, dark))
    )
      throw Error(`缺少截图 ${file}`);
    const image = `${base}../${file.slice(6)}`;
    return `<a class="shot" href="${image}"><picture><source media="(prefers-color-scheme: dark)" srcset="${image.replace(/\.png$/, '-dark.png')}"><img loading="lazy" src="${image}" alt="${escapeHtml(text)}"></picture></a>`;
  };
  renderer.codespan = function (token) {
    const html = Renderer.prototype.codespan.call(this, token);
    if (token.text === op || path === 'roles/' || !Object.hasOwn(operationCatalog, token.text)) return html;
    const operation = token.text as Operation;
    if (source.startsWith('docs/manual/') || path === 'assistant/') {
      if (!related.has(operation)) related.set(operation, new Set());
      related.get(operation)!.add(entry);
    }
    return `<a href="${base}${toolPath(operation)}">${html}</a>`;
  };
  renderer.code = ({ text, lang }) =>
    `<div class="cmd example"><i>${escapeHtml(lang ?? '')}</i><code>${escapeHtml(text)}</code></div>\n`;
  renderer.table = function (token) {
    return `<div class="table-scroll">${Renderer.prototype.table.call(this, token)}</div>\n`;
  };
  let html = marked.parse(body, { renderer, async: false });
  if (op) {
    const topics = [...(related.get(op) ?? [])];
    if (topics.length)
      html += `<p>工作台操作 · ${topics.map((t) => `<a href="${base}${t.path}">${t.title}</a>`).join('、')}</p>`;
    search.push({
      path,
      title,
      group: 'CLI · MCP',
      summary,
      keywords: [toolName(op), ...operationFields(op), operationCatalog[op][0]].join(' '),
    });
  } else if (path) {
    search.push({ path, title, group: entry.group, summary, keywords: lead });
    if (entry !== tools) {
      for (const m of html.matchAll(/<h2 id="([^"]+)">([^<]+).*?<\/h2>([\s\S]*?)(?=<h2 |$)/g)) {
        search.push({
          path: `${path}#${m[1]}`,
          title: m[2]!,
          group: title,
          summary,
          keywords: m[3]!.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' '),
        });
      }
    }
  }
  return { lead, html };
}

function chapters(base: string, active?: Entry) {
  return [...groups]
    .map((group) => {
      const links = entries
        .filter((e) => e.group === group)
        .map((e) => `<a href="${base}${e.path}"${active === e ? ' aria-current="page"' : ''}>${e.title}</a>`);
      return `<details${active?.group === group ? ' open' : ''}><summary>${group}</summary><div>${links.join('')}</div></details>`;
    })
    .join('\n');
}

function generate(entry: Entry, op?: Operation) {
  const { path, source, title, summary } = entry;
  const base = '../'.repeat(path.split('/').length - 1) || './';
  const root = `${base}../`;
  const { lead, html } = render(entry, base, op);
  const active = op ? tools : entry;
  const sequence = op ? operations.map((name) => ({ title: name, path: toolPath(name) })) : entries;
  const position = sequence.findIndex((e) => e.path === path);
  const prev = sequence[position - 1];
  const next = sequence[position + 1];
  const crumbs = path
    ? `<a href="${base}">使用手册</a> / ${op ? `<a href="${base}tools/#${slug(toolSection(op))}">${toolSection(op)}</a>` : `<a href="${base}#${slug(entry.group)}">${entry.group}</a>`}`
    : 'NaN Studio · 开发版';
  const label = path ? `${title} · 使用手册` : '使用手册';
  if (pages.has(path)) throw Error(`重复手册路径 ${path}`);
  pages.set(
    path,
    `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${label} · NaN Studio</title>
<meta name="description" content="${escapeHtml(summary)}">
<link rel="icon" href="${root}n.svg">
<script src="${root}theme.js?v=dawn1"></script>
<link rel="stylesheet" href="${root}site.css?v=dawn1">
<link rel="stylesheet" href="${root}docs.css?v=manual2">
<link rel="stylesheet" href="${root}manual.css">
<script defer src="${root}site.js?v=dawn1"></script>
<script defer src="${base}search-index.js"></script>
<script defer src="${root}manual.js"></script>
</head>
<body class="manual">
<aside class="sidebar">
<a class="logo" href="${root}"><img src="${root}n.svg" alt="">NaN Studio</a>
<noscript><a href="${root}guide/">快速开始</a> · <a href="${base}">使用手册</a></noscript>
<div class="chapters">${chapters(base, active)}</div>
</aside>
<main><article class="doc ${!path ? 'directory' : op ? 'method' : entry === tools ? 'tools' : ''}">
<header>
<div class="trail"><span>${crumbs}</span>${active.group === '指令参考' ? `<span>协议 ${protocol}</span>` : ''}</div>
<h1>${title}</h1>
<p class="lead">${escapeHtml(lead)}</p>
<button hidden type="button" class="find" aria-haspopup="dialog" aria-label="搜索使用手册">
<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10" cy="10" r="7"/><path d="m15 15 6 6"/></svg>
<span>搜索手册<span>、操作名或参数</span></span><kbd>/</kbd></button>
</header>
${html}
<a class="more" href="${repository}${source}">查看仓库文档</a>
<nav class="pager" aria-label="翻页">
${prev ? `<a rel="prev" href="${base}${prev.path}">← ${prev.title}</a>` : ''}
${next ? `<a rel="next" href="${base}${next.path}">${next.title} →</a>` : ''}
</nav>
</article></main>
</body></html>\n`,
  );
}

generate({
  path: '',
  source: index,
  title: '使用手册',
  group: '',
  summary: '按工作台中的名称或指令查找 NaN Studio 的操作、参数和示例。',
});
for (const entry of entries) generate(entry);
for (const op of operations)
  generate({ ...tools, title: op, path: toolPath(op), summary: operationCatalog[op][1] }, op);

// Home and Quick Start use the same sidebar without loading the full search index.
const sharedChapters = chapters('manual/');
const assets = new Map([
  ['chapters.js', `const manualChapters = ${JSON.stringify(sharedChapters)}\n`],
  ['search-index.js', `const manualIndex = ${JSON.stringify(search)}\n`],
]);

// Check incoming links too. In particular, Quick Start links to sections by their old IDs.
function validate(path: string, html: string) {
  for (const [, link] of html.matchAll(/(?:href|src|srcset)="([^"]+)"/g)) {
    const { origin, pathname, hash } = new URL(link!, `https://local/${path}`);
    if (origin !== 'https://local') continue;
    if (pathname.startsWith('/manual/')) {
      const target = pathname.slice('/manual/'.length);
      if (assets.has(target)) continue;
      const dest = pages.get(target);
      if (dest && (!hash || dest.includes(`id="${decodeURIComponent(hash.slice(1))}"`))) continue;
    } else if (existsSync(join(ROOT, 'pages', pathname, pathname.endsWith('/') ? 'index.html' : '')))
      continue;
    throw Error(`${path} 找不到链接 ${link}`);
  }
}
validate('', sharedChapters);
for (const [path, html] of pages) validate(`manual/${path}`, html);
for (const path of ['', 'guide/', 'features/canvas/', 'features/agents/'])
  validate(path, read(`pages/${path}index.html`));
if (!process.argv.includes('--check')) {
  for (const [path, html] of pages) {
    mkdirSync(join(output, path), { recursive: true });
    writeFileSync(join(output, path, 'index.html'), html);
  }
  for (const [name, body] of assets) writeFileSync(join(output, name), body);
}
console.log(
  `GitHub Pages: ${entries.length} chapters, ${operations.length} tools, ${search.length} search entries`,
);
