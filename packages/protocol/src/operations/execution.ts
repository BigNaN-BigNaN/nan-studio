import type { OperationDefinitions } from './index.js';

export const workOperations = {
  'work.metadata.update': ['session', '编辑工作名称、置顶和标签', 'workId', 'title?', 'pinned?', 'tags?'],
  'work.decisions': ['results', '读取工作决策链', 'workId'],
  'work.diff': ['files', '查看工作差异摘要或指定文件', 'workId', 'leaseId?', 'path?', 'relPath?'],
  'work.get': ['view', '查看步骤、轮次与阻塞状态', 'workId'],
  'work.list': ['view', '查询工作与步骤进度'],
  'work.create': ['session', '按已发布的流程创建工作', 'title', 'goal', 'flowId', 'etag', 'flowInput?'],
  'work.start': ['session', '启动工作', 'workId'],
  'work.cancel': ['session', '取消工作', 'workId', 'reason?'],
  'work.results': ['results', '读取工作当前已完成步骤的交付摘要', 'workId'],
} as const satisfies OperationDefinitions<'work'>;

export const runOperations = {
  'run.metadata.update': ['session', '编辑会话名称、置顶和标签', 'runId', 'title?', 'pinned?', 'tags?'],
  'run.get': ['view', '查看会话与轮次状态', 'runId'],
  'run.list': ['view', '查询工作区会话摘要'],
  'run.create': ['session', '新建独立会话', 'agentId', 'title?'],
  'run.send': ['session', '发送消息，可能消耗模型额度', 'runId', 'text'],
  'run.abort': ['session', '中断指定轮次', 'runId', 'turnId'],
  'run.close': ['session', '关闭会话', 'runId'],
  'run.reply.get': ['results', '读取独立对话指定轮次的最终答复', 'runId', 'turnId'],
} as const satisfies OperationDefinitions<'run'>;

export const observeOperations = {
  'observe.pending': ['view', '工作门禁、签收及会话许可编号与版本'],
  'observe.review.get': ['review', '查询本项目人工处理状态', 'operationId'],
  'observe.operation.get': ['view', '查询本人的写入回执', 'operationId'],
  'observe.inbox': ['view', '查询本工作区等待输入、失败和门禁节点'],
} as const satisfies OperationDefinitions<'observe'>;
