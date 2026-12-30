import { describe, expect, it } from 'vitest';
import { canFinish } from './PlanFinish.js';

describe('[PLAN-P16] 画布完成入口', () => {
  const completion = { completedWorks: 0, locks: [], issues: [] };
  it('保留空规划和暂停规划的收尾入口', () => {
    expect(canFinish({ status: 'active', completion })).toBe(true);
    expect(canFinish({ status: 'paused', completion })).toBe(true);
  });
  it('只读、历史和未核对的记录不显示完成操作', () => {
    expect(canFinish({ status: 'active', completion, importedMode: 'feedback' })).toBe(false);
    expect(canFinish({ status: 'active' })).toBe(false);
    for (const status of ['cancelled', 'done'] as const)
      expect(canFinish({ status, completion })).toBe(false);
  });
  it('沿用阻塞标记及旧报告语义，不按文案推断', () => {
    const issue = { reason: '待审批', attention: true };
    for (const blocksCompletion of [true, false, undefined]) {
      const issues = [blocksCompletion === undefined ? issue : { ...issue, blocksCompletion }];
      expect(canFinish({ status: 'active', completion: { ...completion, issues } })).toBe(
        blocksCompletion === false,
      );
    }
  });
});
