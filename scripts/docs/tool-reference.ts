import {
  type Operation,
  operationCatalog,
  operationTools,
  PROTOCOL_VERSION,
  requiredPacks,
  toolName,
  toolPacks,
  visibleOperations,
} from '../../packages/protocol/src/index.js';
import { packTitles } from './catalog.js';

export const protocol = `${PROTOCOL_VERSION.major}.${PROTOCOL_VERSION.minor}`;
const code = (s: string) => `\`${s}\``;
const tools = new Map(operationTools(toolPacks).map((t) => [t.name, t]));
// Use the same reading order for the directory and the previous/next links.
export const operations = visibleOperations(toolPacks).sort(
  (a, b) => toolPacks.indexOf(operationCatalog[a][0]) - toolPacks.indexOf(operationCatalog[b][0]),
);
export const toolPath = (op: Operation) => `tools/${op}/`;
export const toolSection = (op: Operation) => {
  const pack = operationCatalog[op][0];
  return `${packTitles[pack]} · ${pack}`;
};

export function toolIndex() {
  const lines = [
    '每次连接只访问一个工作区。`view` 默认可用。其余工具包通过 `--packs` 授予，多项用逗号分隔。选择操作名查看输入、授权和调用示例。',
  ];
  for (const pack of toolPacks) {
    if (pack === 'admin' || pack === 'human') continue;
    const members = operations.filter((op) => operationCatalog[op][0] === pack);
    if (!members.length) continue;
    lines.push('', `## ${toolSection(members[0]!)}`, '', '| 操作 | 用途 | 额外授权 |', '| --- | --- | --- |');
    for (const op of members) {
      lines.push(
        `| ${code(op)} | ${operationCatalog[op][1]} | ${requiredPacks(op).slice(1).map(code).join('、') || '—'} |`,
      );
    }
  }
  return lines.join('\n');
}

type Field = {
  type?: string | string[];
  oneOf?: unknown[];
  enum?: string[];
  items?: Field;
  minimum?: number;
  maximum?: number;
  minItems?: number;
  maxItems?: number;
  minLength?: number;
  uniqueItems?: boolean;
};

function describe(field: Field): string {
  if (field.enum) return field.enum.map(code).join(' / ');
  const type = field.items
    ? `${field.items.type ?? 'object'}[]`
    : Array.isArray(field.type)
      ? field.type.join(' / ')
      : (field.type ?? (field.oneOf ? 'object' : 'JSON'));
  const rules = [
    field.minLength && '非空',
    field.minimum !== undefined && `≥ ${field.minimum}`,
    field.maximum !== undefined && `≤ ${field.maximum}`,
    field.minItems && `至少 ${field.minItems} 项`,
    field.maxItems && `至多 ${field.maxItems} 项`,
    field.uniqueItems && '不重复',
    (field.oneOf || field.items?.oneOf) && '按下方结构选择一种',
  ].filter(Boolean);
  return [code(type), ...rules].join('，');
}

const results: Partial<Record<Operation, string>> = {
  'plan.create': '保存 `target.planId` 和 `revision.seq`。再次新建时换用新的操作编号。',
  'plan.get': '核对 `seq`、`nodes` 和 `edges`。每个节点的 `sourceRefs` 记录输入来源。',
  'plan.graph.preview':
    '检查 `baseSeq` 和 `graph`。预览不写入，提交时将同一份变更和原版本交给 `plan.graph.apply`。',
  'plan.graph.apply':
    '查看 `changed` 和 `revision.seq`。用 `aliases` 将临时编号映射到正式节点，核对 `target.nodeIds` 和 `target.edgeIds`。',
  'work.results': '检查当前已完成步骤的交付摘要。`previewOnly` 表示只返回摘要，需要原件时另查交付文件。',
  'assistant.chat':
    '先用 `assistant.status` 核对请求序号、锚点和最近答复。接收请求后，助理还需要时间生成结果。',
  'observe.operation.get': '按原操作编号查看事件写入回执。未查到时，先核对工作区与原始内容，再决定是否重发。',
};
const graph = {
  planId: '替换为规划编号',
  expectedSeq: 1,
  changes: [{ operation: 'plan.node.add', tempId: 'a', title: '撰写报告' }],
};
const examples: Partial<Record<Operation, object>> = {
  'plan.create': { operationId: 'guide-create-001', title: '报告评审', goal: '形成一份可验收的报告' },
  'plan.list': { offset: 0, limit: 10 },
  'plan.get': { planId: '替换为规划编号' },
  'plan.graph.preview': graph,
  'plan.graph.apply': { ...graph, operationId: 'guide-edit-001' },
  'plan.reference.add': {
    planId: graph.planId,
    expectedSeq: 1,
    operationId: 'guide-input-001',
    targetNodeId: '评审节点编号',
    source: { kind: 'node', nodeId: '撰写节点编号' },
  },
  'work.get': { workId: '替换为工作编号' },
  'asset.flow.get': { flowId: '替换为流程标识' },
  'observe.operation.get': { operationId: 'guide-create-001' },
};

export function toolArticle(op: Operation, meanings: ReadonlyMap<string, string>) {
  const { name, inputSchema } = tools.get(toolName(op))!;
  const packs = requiredPacks(op);
  const [pack] = packs;
  const fields = Object.entries(inputSchema.properties);
  const lines = [
    '| 调用入口 | 名称或要求 |',
    '| --- | --- |',
    `| CLI 操作 | ${code(op)} |`,
    `| MCP 名称 | ${code(name)} |`,
    `| 所需工具包 | ${pack === 'view' ? '`view`（默认可用）' : packs.map(code).join(' + ')} |`,
    '',
    '## 输入参数',
    '',
  ];
  if (fields.length) {
    lines.push('| 参数 | 必填 | 类型与说明 |', '| --- | --- | --- |');
    for (const [key, field] of fields) {
      const meaning = meanings.get(key);
      lines.push(
        `| ${code(key)} | ${inputSchema.required.includes(key) ? '是' : '否'} | ${describe(field as Field)}${meaning ? `<br>${meaning}` : ''} |`,
      );
    }
    lines.push(
      '',
      '<details class="schema"><summary>查看完整输入结构（JSON Schema）</summary>',
      '',
      '```json',
      JSON.stringify(inputSchema, null, 2),
      '```',
      '',
      '</details>',
    );
  } else lines.push('无输入参数。');
  const args = [
    'pnpm nan op',
    op,
    '--channel dev --workspace demo',
    pack === 'view' ? '' : `--packs ${packs.join(',')}`,
    fields.length ? '--input-file input.json' : '',
    '--json',
  ].filter(Boolean);
  lines.push(
    '',
    '## 调用示例',
    '',
    '从仓库根目录调用[开发服务](../operations/setup.md)。将 `demo` 换成已授权的工作区编号。' +
      (fields.length ? '将参数对象保存为 UTF-8 文件 `input.json`。' : ''),
  );
  if (examples[op])
    lines.push(
      '',
      op === 'plan.list' ? '以下示例读取前十项。' : '按当前对象替换示例中的编号和版本。',
      '',
      '```json',
      JSON.stringify(examples[op], null, 2),
      '```',
    );
  lines.push(
    '',
    '```sh',
    args.join(' '),
    '```',
    '',
    `使用 [MCP](../guides/mcp.md) 时，将输入对象作为 \`arguments\` 传给 ${code(name)}。`,
    '',
    '## 返回与核对',
    '',
  );
  const check =
    results[op] ??
    (op.endsWith('.request')
      ? '请求只登记待复核事项。检查 `id`、`status` 与 `expires`，用原操作编号调用 `observe.review.get` 跟踪进度。操作员另行确认后再核对目标状态。'
      : inputSchema.required.includes('expectedSeq') && inputSchema.required.includes('operationId')
        ? '检查写入回执中的 `changed`、`target` 和 `revision.seq`。断线后先用 `observe.operation.get` 查询原操作编号。'
        : '');
  lines.push(
    `CLI 检查退出码后读取 \`data\`。MCP 先检查 \`isError\`，再解析 \`content[0].text\`。${check}`,
    '',
    '参阅[调用约定与错误](contracts.md)和[两节点建图示例](../guides/headless.md)。',
  );
  return lines.join('\n');
}
