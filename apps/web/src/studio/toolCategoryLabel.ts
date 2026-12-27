import type { ToolCategory } from '@nan-studio/protocol';
export const toolCategoryLabel: Readonly<Record<ToolCategory, string>> = {
  look: '查看',
  edit: '编辑',
  shell: '执行命令',
  todo: '管理待办',
  other: '其他操作',
};

const toolNames = new Map([
  ['command_execution', '执行命令'],
  ['run_shell', '执行命令'],
  ['bash', '执行命令'],
  ['read_file', '读取文件'],
  ['read', '读取文件'],
  ['list_dir', '列出目录'],
  ['write_file', '写入文件'],
  ['write', '写入文件'],
  ['edit', '编辑文件'],
  ['apply_patch', '应用补丁'],
  ['grep', '搜索内容'],
  ['glob', '查找文件'],
]);

// Preserve names supplied by custom tools, especially in permission prompts.
export function toolNameLabel(name: string): string {
  return toolNames.get(name.toLowerCase()) ?? name;
}
