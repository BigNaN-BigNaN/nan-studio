export interface AssistantAnchorCopy {
  readonly placeholder: string;
  readonly bottomScopeHint: string | null;
}

/**
 * Derive Simplified Chinese composer placeholder and bottom scope hint
 * for the orchestrator chat panel based on whether a non-root node is anchored.
 */
export function getAssistantAnchorCopy(
  anchorTitle: string | null | undefined,
  isScopedSubNode: boolean,
): AssistantAnchorCopy {
  if (isScopedSubNode && anchorTitle) {
    return {
      placeholder: `基于「${anchorTitle}」往下追加分支、并行或等待规划...`,
      bottomScopeHint: `已锚定「${anchorTitle}」：仅可从此节点往下追加分支、汇合或等待，不可改删既有节点。`,
    };
  }
  return {
    placeholder: '告诉助理你想如何拆解、调整分支或评估风险...',
    bottomScopeHint: null,
  };
}
