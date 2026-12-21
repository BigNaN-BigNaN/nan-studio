---
schemaVersion: 1
stage: fix-from-review
name: 阶段契约：打回增量修复
kind: prompt
mode: auto
agent: developer
inputs:
  - blackboard.spec_latest
  - blackboard.human_rejection_notes
  - workspace.worktree
outputs:
  - blackboard.diff_summary
  - blackboard.gate_check_report
gates:
  - name: fix-delivery-review
    trigger: approval_gate
    prompt: 增量修复与回归门禁已完成，请复验拍板
to:
  - stage: review
    when: 修复完成且回归测试全绿，重新进入验收
  - stage: spec-revise
    when: 修复过程中发现方案本身存在矛盾，需拉回策划重新确认
---
## 本阶段 SOP（增量修复型）
1. 续接原开发会话与现有 Worktree，精准定位退回批注或方案修订点进行增量改动。
2. 补齐对应回归测试并重新通过确定性门禁，汇报改动范围后停在验收 Gate。
