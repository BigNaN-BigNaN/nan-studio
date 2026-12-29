import type { OperationDefinitions } from './index.js';

export const assetOperations = {
  'asset.wish.list': ['definitions', '查询各层许愿池模板及版本，按标识覆盖'],
  'asset.definition.delete': ['definitions', '按版本删除项目层资产', 'category', 'assetId', 'etag'],
  'asset.definition.publish': [
    'definitions',
    '按版本写入项目层资产',
    'category',
    'assetId',
    'content',
    'etag',
  ],
  'asset.definition.list': ['definitions', '列出项目层资产和版本'],
  'asset.flow.source': ['asset', '读取可编辑流程和版本', 'flowId'],
  'asset.flow.list': ['view', '查询可用流程和版本'],
  'asset.flow.get': ['view', '查询流程入参和输出槽位', 'flowId'],
  'asset.agent.list': ['view', '查询智能体标识和有效状态'],
  'asset.flow.publish': ['asset', '按版本发布项目流程', 'flowId', 'etag', 'document'],
  'asset.flow.delete': ['asset', '按版本移除项目流程', 'flowId', 'etag'],
} as const satisfies OperationDefinitions<'asset'>;

export const workspaceOperations = {
  'workspace.topology': ['engineering', '查询授权项目仓库拓扑'],
  'workspace.list': ['view', '查看获授权工作区'],
} as const satisfies OperationDefinitions<'workspace'>;

export const lockOperations = {
  'lock.acquire': ['engineering', '申请已配置的项目私有锁', 'lockId', 'requestId', 'ttlMs?'],
  'lock.heartbeat': ['engineering', '续期自己的项目锁', 'lockId', 'requestId', 'ttlMs?'],
  'lock.release': ['engineering', '释放自己的项目锁', 'lockId', 'requestId'],
  'lock.list': ['engineering', '查看工作区资源锁状态'],
} as const satisfies OperationDefinitions<'lock'>;

export const gitOperations = {
  'git.lease.diff': ['files', '查看工作树差异摘要或指定文件', 'leaseId', 'path?', 'relPath?'],
  'git.lease.get': ['engineering', '读取工作树版本与冲突', 'leaseId'],
  'git.branch.list': ['engineering', '查询分支'],
  'git.lease.list': ['engineering', '查看工作树租约状态'],
} as const satisfies OperationDefinitions<'git'>;
