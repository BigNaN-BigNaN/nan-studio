import { describe, expect, it } from 'vitest';
import { getAssistantAnchorCopy } from './assistantAnchorCopy.js';

describe('getAssistantAnchorCopy', () => {
  it('returns downward-append scope hint and placeholder when anchored on a sub-node', () => {
    const copy = getAssistantAnchorCopy('分析日志', true);
    expect(copy.placeholder).toContain('分析日志');
    expect(copy.placeholder).toContain('往下追加');
    expect(copy.bottomScopeHint).toBe(
      '已锚定「分析日志」：仅可从此节点往下追加分支、汇合或等待，不可改删既有节点。',
    );
  });

  it('returns root planning placeholder and no scope hint when not scoped to a sub-node', () => {
    const rootCopy = getAssistantAnchorCopy('根节点', false);
    expect(rootCopy.placeholder).toBe('告诉助理你想如何拆解、调整分支或评估风险...');
    expect(rootCopy.bottomScopeHint).toBeNull();

    const emptyCopy = getAssistantAnchorCopy(null, true);
    expect(emptyCopy.bottomScopeHint).toBeNull();
  });
});
