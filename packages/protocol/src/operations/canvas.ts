import type { OperationDefinitions } from './index.js';

export const materialOperations = {
  'material.draft.list': ['files', '查询素材提案', 'planId'],
  'material.get': ['files', '读取项目已固化素材', 'planId', 'materialId'],
  'material.extract': [
    'files',
    '从项目文件、交付物、对话或差异提取素材并保存',
    'planId',
    'extraction',
    'revision',
    'operationId',
  ],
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
