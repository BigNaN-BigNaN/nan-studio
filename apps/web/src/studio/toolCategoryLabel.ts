import type { ToolCategory } from '@nan-studio/protocol';
export const toolCategoryLabel: Readonly<Record<ToolCategory, string>> = {
  look: '查看',
  edit: '编辑',
  shell: '执行命令',
  todo: '管理待办',
  other: '其他操作',
};
