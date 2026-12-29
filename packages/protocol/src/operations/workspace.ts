import type { OperationDefinitions } from './index.js';

export const assetOperations = {
  'asset.flow.list': ['view', '查询可用流程和版本'],
  'asset.flow.get': ['view', '查询流程入参和输出槽位', 'flowId'],
  'asset.agent.list': ['view', '查询智能体标识和有效状态'],
  'asset.flow.publish': ['asset', '按版本发布项目流程', 'flowId', 'etag', 'document'],
  'asset.flow.delete': ['asset', '按版本移除项目流程', 'flowId', 'etag'],
} as const satisfies OperationDefinitions<'asset'>;

export const workspaceOperations = {
  'workspace.list': ['view', '查看获授权工作区'],
} as const satisfies OperationDefinitions<'workspace'>;

export const lockOperations = {
  'lock.acquire': ['engineering', '申请已配置的项目私有锁', 'lockId', 'requestId', 'ttlMs?'],
  'lock.heartbeat': ['engineering', '续期自己的项目锁', 'lockId', 'requestId', 'ttlMs?'],
  'lock.release': ['engineering', '释放自己的项目锁', 'lockId', 'requestId'],
  'lock.list': ['engineering', '查看工作区资源锁状态'],
} as const satisfies OperationDefinitions<'lock'>;

export const gitOperations = {
  'git.lease.list': ['engineering', '查看工作树租约状态'],
} as const satisfies OperationDefinitions<'git'>;
