import { describe, expect, it } from 'vitest';
import { parseStageContractMarkdown } from './stage-contract.js';

describe('parseStageContractMarkdown', () => {
  it('parses OFS-style stage frontmatter and SOP body', () => {
    const raw = `---
schemaVersion: 1
stage: spec-revise
name: 验收退回方案修订
mode: cowork
agent: planner
inputs:
  - blackboard.spec_latest
  - blackboard.human_rejection_notes
outputs:
  - blackboard.spec_next_version
gates:
  - name: spec-signoff
    trigger: human_click_confirm
    prompt: 确认方案定稿后交给开发
to:
  - stage: fix-from-review
    when: 人类确认新版本方案定稿
  - stage: split_work
    when: 讨论中发现范围过大
---

## 本阶段 SOP
1. 先复述退回原因，做最小口径修订。
`;
    const parsed = parseStageContractMarkdown(raw);
    expect(parsed).not.toBeNull();
    expect(parsed?.contract.stage).toBe('spec-revise');
    expect(parsed?.contract.mode).toBe('cowork');
    expect(parsed?.contract.inputs).toEqual(['blackboard.spec_latest', 'blackboard.human_rejection_notes']);
    expect(parsed?.contract.outputs).toEqual(['blackboard.spec_next_version']);
    expect(parsed?.contract.gates).toHaveLength(1);
    expect(parsed?.contract.gates[0]?.trigger).toBe('human_click_confirm');
    expect(parsed?.contract.to).toHaveLength(2);
    expect(parsed?.body).toContain('做最小口径修订');
  });
});
