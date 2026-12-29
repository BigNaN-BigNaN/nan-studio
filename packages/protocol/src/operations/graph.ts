import type { JsonValue } from '../kernel/json.js';
import type { OperationDefinitions } from './index.js';

export type GraphChange =
  | {
      operation: 'plan.wish.add';
      title: string;
      goal: string;
      wish: import('../plan/wish.js').WishDefinition;
      tempId?: string;
    }
  | { operation: 'plan.join.update'; nodeId: string; title?: string; dependsOn?: string[] }
  | { operation: 'plan.join.remove'; nodeId: string }
  | { operation: 'plan.run.add'; title: string; agentId: string; goal?: string; tempId?: string }
  | {
      operation: 'plan.branch.fork.add';
      title: string;
      branchName?: string;
      parentNodeId?: string;
      tempId?: string;
    }
  | {
      operation: 'plan.branch.merge.add';
      title: string;
      dependsOn: string[];
      targetBranch?: string;
      tempId?: string;
    }
  | {
      operation: 'plan.lock.acquire.add';
      title: string;
      lockIds: string[];
      parentNodeId?: string;
      tempId?: string;
    }
  | {
      operation: 'plan.lock.release.add';
      title: string;
      parentNodeId: string;
      lockIds?: string[];
      tempId?: string;
    }
  | { operation: 'plan.planner.add'; title: string; goal: string; parentNodeId?: string; tempId?: string }
  | { operation: 'plan.wait.add'; title: string; reason: string; tempId?: string }
  | {
      operation: 'plan.template.add';
      title: string;
      goal: string;
      flowId: string;
      etag: string;
      flowInput?: Record<string, JsonValue>;
      tempId?: string;
    }
  | { operation: 'plan.node.add'; title: string; goal?: string; tempId?: string }
  | { operation: 'plan.node.update'; nodeId: string; title?: string; goal?: string }
  | { operation: 'plan.node.remove'; nodeId: string }
  | {
      operation: 'plan.node.bind_flow';
      nodeId: string;
      flowId: string;
      etag: string;
      flowInput?: Record<string, JsonValue>;
    }
  | { operation: 'plan.edge.add'; fromNodeId: string; toNodeId: string }
  | { operation: 'plan.edge.remove'; edgeId: string }
  | { operation: 'plan.join.add'; title: string; dependsOn: string[]; tempId?: string }
  | {
      operation: 'plan.reference.add' | 'plan.reference.remove';
      targetNodeId: string;
      source:
        | { kind: 'node'; nodeId: string; slot?: string; round?: number }
        | { kind: 'material'; materialId: string };
    };

export const graphDefinitions = {
  'plan.wish.add': ['draft', '创建许愿池草稿，须确认后启动', 'title', 'goal', 'wish', 'tempId?'],
  'plan.join.update': ['draft', '修改汇合草稿', 'nodeId', 'title?', 'dependsOn?'],
  'plan.join.remove': ['draft', '删除无下游汇合草稿', 'nodeId'],
  'plan.run.add': ['draft', '新建对话草稿', 'title', 'agentId', 'goal?', 'tempId?'],
  'plan.branch.fork.add': ['draft', '新建分支草稿', 'title', 'branchName?', 'parentNodeId?', 'tempId?'],
  'plan.branch.merge.add': [
    'draft',
    '新建合回草稿，执行需人工确认',
    'title',
    'dependsOn',
    'targetBranch?',
    'tempId?',
  ],
  'plan.lock.acquire.add': ['draft', '新建锁申请草稿', 'title', 'lockIds', 'parentNodeId?', 'tempId?'],
  'plan.lock.release.add': ['draft', '新建锁释放草稿', 'title', 'parentNodeId', 'lockIds?', 'tempId?'],
  'plan.planner.add': ['draft', '新建后续规划器草稿', 'title', 'goal', 'parentNodeId?', 'tempId?'],
  'plan.template.add': [
    'draft',
    '按指定版本添加固定子规划草稿',
    'title',
    'goal',
    'flowId',
    'etag',
    'flowInput?',
    'tempId?',
  ],
  'plan.wait.add': ['draft', '新增等待草稿', 'title', 'reason', 'tempId?'],
  'plan.node.add': ['draft', '新建独立工作草稿', 'title', 'goal?', 'tempId?'],
  'plan.node.remove': ['draft', '删除无关联的工作草稿', 'nodeId'],
  'plan.node.update': ['draft', '修改草稿', 'nodeId', 'title?', 'goal?'],
  'plan.node.bind_flow': ['draft', '按版本绑定普通流程', 'nodeId', 'flowId', 'etag', 'flowInput?'],
  'plan.edge.add': ['draft', '添加执行依赖', 'fromNodeId', 'toNodeId'],
  'plan.edge.remove': ['draft', '移除一条执行依赖', 'edgeId'],
  'plan.join.add': ['draft', '汇合多个前序节点', 'title', 'dependsOn', 'tempId?'],
  'plan.reference.add': ['draft', '追加节点或素材引用', 'targetNodeId', 'source'],
  'plan.reference.remove': ['draft', '精确移除所选引用或槽位', 'targetNodeId', 'source'],
} as const satisfies OperationDefinitions<'plan'> & Record<GraphChange['operation'], unknown>;

export const graphOperations = Object.keys(graphDefinitions) as (keyof typeof graphDefinitions)[];
