import { operatorActions } from '../../apps/cli/src/commands/operations/actions.js';
import { clientMethodOwners } from '../../packages/client/src/operations/operation-modules.js';
import {
  assistantProposals,
  commandRoutes,
  operationCatalog,
  operationFields,
  operationTools,
  PROTOCOL_VERSION,
  requiredPacks,
  type ToolPack,
  toolName,
  toolPacks,
  visibleOperations,
} from '../../packages/protocol/src/index.js';

const code = (s: string) => '`' + s + '`';
const names = (items: readonly string[]) => items.map(code).join('、') || '—';
const heading = (title: string) => [
  '# ' + title,
  '',
  '[指令索引](README.md) · 协议 ' +
    PROTOCOL_VERSION.major +
    '.' +
    PROTOCOL_VERSION.minor +
    ' · 由 `pnpm docs:generate` 生成。请修改源定义后重新生成。',
  '',
];
const row = (...cells: string[]) =>
  '| ' + cells.map((s) => s.replaceAll('|', '\\|').replaceAll('\n', ' ')).join(' | ') + ' |';
export const packTitles: Record<Exclude<ToolPack, 'admin' | 'human'>, string> = {
  view: '查看摘要',
  draft: '编辑草稿',
  execute: '执行与调度',
  assistant: '规划助理',
  canvas: '画布与文本素材',
  asset: '流程管理',
  session: '工作与会话',
  recovery: '恢复与影响预览',
  results: '结果与决策',
  engineering: '工程状态与锁',
  exchange: '规划交换',
  files: '素材与文件',
  definitions: '项目资产定义',
  review: '人工请求与进度',
};
function kind(schema: unknown): string {
  const s = schema as { type?: string | string[]; enum?: string[]; oneOf?: unknown; items?: unknown };
  if (s.enum) return s.enum.join('/');
  if (s.oneOf) return '来源';
  if (s.items) return kind(s.items) + '[]';
  return Array.isArray(s.type) ? s.type.join('/') : (s.type ?? 'JSON');
}
function toolsPage() {
  const all = visibleOperations(toolPacks);
  const tools = new Map(operationTools(toolPacks).map((t) => [t.name, t]));
  if (all.length !== Object.keys(operationCatalog).length || tools.size !== all.length)
    throw Error('工具遗漏或名称重复');
  const lines = heading('CLI 与 MCP 工具目录');
  lines.push(
    '共 ' +
      all.length +
      ' 项。按主工具包分组，最后一列列出还要授予的工具包。查看摘要默认可用。问号表示可省略，方括号表示数组。具体限制和嵌套字段以 `nan op list --packs <工具包> --json` 与服务校验为准。',
    '',
    '[参数、返回值与错误处理](contracts.md) · [无网页示例](../guides/headless.md) · [工具定义](../../packages/protocol/src/operations/index.ts)',
    '',
  );
  for (const pack of toolPacks) {
    if (pack === 'human' || pack === 'admin') continue;
    const selected = all.filter((k) => operationCatalog[k][0] === pack);
    lines.push(
      '## ' + packTitles[pack] + ' · ' + code(pack) + ' · ' + selected.length,
      '',
      row('CLI 操作 / MCP 名称', '用途', '参数与类型', '额外授权'),
      row('---', '---', '---', '---'),
    );
    for (const key of selected) {
      const tool = tools.get(toolName(key))!;
      const fields = operationFields(key).map((f) =>
        code(f + ' ' + kind(tool.inputSchema.properties[f.replace(/\?$/, '')])),
      );
      lines.push(
        row(
          code(key) + '<br>' + code(tool.name),
          tool.description,
          fields.join('、') || '—',
          names(requiredPacks(key).slice(1)),
        ),
      );
    }
    lines.push('');
  }
  return lines;
}
function routesPage() {
  const lines = heading('领域命令与客户端方法');
  const direct = commandRoutes.filter((r) => r.direct).length;
  const reviews = commandRoutes.filter((r) => r.request).length;
  lines.push(
    '共 ' +
      commandRoutes.length +
      ' 种命令，其中 ' +
      direct +
      ' 种有直接工具，' +
      reviews +
      ' 种可提交人工请求。部分命令两种方式都支持。直接工具栏列出代表入口，更多编辑组合见[完整工具目录](tools.md)。',
    '',
    row('模块', '领域命令', '直接工具', '人工请求'),
    row('---', '---', '---', '---'),
  );
  for (const r of commandRoutes) {
    if (!r.direct && !r.request) throw Error('缺少可达路径 ' + r.command);
    lines.push(
      row(r.module, code(r.command), r.direct ? code(r.direct) : '—', r.request ? code(r.request) : '—'),
    );
  }
  const clients = Object.entries(clientMethodOwners);
  lines.push(
    '',
    '## 远程客户端',
    '',
    '[公开方法](../../packages/client/src/remote-client.ts)共 ' +
      clients.length +
      ' 个，包含传输与订阅。归属只说明维护责任。实际可用范围由服务授权决定。',
    '',
    row('模块', '方法'),
    row('---', '---'),
  );
  for (const domain of [...new Set(clients.map(([, m]) => m))].sort()) {
    lines.push(
      row(
        code(domain),
        names(
          clients
            .filter(([, m]) => m === domain)
            .map(([n]) => n)
            .sort(),
        ),
      ),
    );
  }
  return lines;
}
function rolesPage() {
  const lines = heading('助理提案与操作员命令');
  lines.push(
    '## 规划助理',
    '',
    '助理可提出 ' +
      assistantProposals.length +
      ' 个命名操作。带问号的参数可省略。提案仍需通过范围和策略校验。参见[助理使用指南](../guides/assistant.md)。',
    '',
    row('提案操作', '参数'),
    row('---', '---'),
  );
  for (const p of assistantProposals) lines.push(row(code(p.operation), names(p.fields)));
  lines.push(
    '',
    '## 操作员',
    '',
    '共 ' +
      operatorActions.length +
      ' 项。通过 `nan operator <操作名>` 调用。`@` 表示传入[客户端方法](../../packages/client/src/remote-client.ts)的整个请求对象。额外确认需要传 `--confirm <操作名>`。外部请求的独立复核使用 `nan review`。',
    '',
    row('操作名', '参数', '额外确认'),
    row('---', '---', '---'),
  );
  for (const action of operatorActions)
    lines.push(row(code(action.operation), names(action.fields), action.confirm ? '需要' : '—'));
  return lines;
}

export function generatedPages() {
  const pages: Record<string, string[]> = { tools: toolsPage(), routes: routesPage(), roles: rolesPage() };
  return new Map(
    Object.entries(pages).map(
      ([name, lines]) => ['docs/commands/' + name + '.md', lines.join('\n').trimEnd() + '\n'] as const,
    ),
  );
}
