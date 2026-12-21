---
schemaVersion: 1
stage: spec-revise
name: 阶段契约：验收退回方案修订
kind: prompt
mode: cowork
agent: planner
inputs:
  - blackboard.spec_latest
  - blackboard.last_diff_summary
  - blackboard.human_rejection_notes
outputs:
  - blackboard.spec_next_version
gates:
  - name: spec-revise-signoff
    trigger: human_click_confirm
    prompt: 确认修订版方案定稿，交由开发增量修改
to:
  - stage: fix-from-review
    when: 人类确认修订方案定稿，开发基于现有 Worktree 增量修改
  - stage: split_work
    when: 修订后发现需额外拆出独立并行任务
---
## 本阶段 SOP（验收回炉型）
1. 必须先读取上一轮 Diff 摘要与人工退回批注，复述问题根因。
2. 严禁推倒重来，只做最小口径修订并在黑板标明相对上一版本的变更点。
3. 待人类确认定稿后，流转至 `fix-from-review` 续接开发会话做增量改写。
