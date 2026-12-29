import type { OperationDefinitions } from './index.js';

export const materialOperations = {
  'material.text.add': [
    'canvas',
    '按修订号创建文本素材',
    'planId',
    'title',
    'text',
    'revision',
    'operationId',
  ],
  'material.list': ['canvas', '查看素材标识、标题及版本', 'planId'],
} as const satisfies OperationDefinitions<'material'>;

export const canvasOperations = {
  'canvas.layout.get': ['canvas', '读取画布布局', 'planId'],
  'canvas.layout.save': ['canvas', '按修订号更新画布展示', 'planId', 'display'],
} as const satisfies OperationDefinitions<'canvas'>;
