---
schemaVersion: 1
stage: implement
name: 阶段契约：工程实现与自检
kind: prompt
mode: auto
agent: developer
inputs:
  - blackboard.spec_latest
  - workspace.worktree
outputs:
  - blackboard.diff_summary
  - blackboard.gate_check_report
gates:
  - name: delivery-review
    trigger: approval_gate
    prompt: 代码实现与工程门禁已通过，请审阅 Diff 并拍板
to:
  - stage: review
    when: 实现完成且确定性门禁通过，进入代码与边界审查
  - stage: conflict-resolve
    when: 合回规划分支时发生 Git 冲突
---
## 本阶段 SOP（黑盒自主型）
1. 严格以黑板最新定稿方案为真源，在独立 Worktree 沙箱内实现代码与单元测试。
2. 交付前必须执行确定性工程门禁并把两段式 Diff 摘要写入共享黑板。
3. 严禁静默合回目标分支，完成后停在人工验收 Gate。
