---
schemaVersion: 1
stage: conflict-resolve
name: 阶段契约：合入冲突处理
kind: prompt
mode: auto
agent: developer
inputs:
  - blackboard.conflict_files
  - workspace.worktree
outputs:
  - blackboard.conflict_resolution_summary
gates:
  - name: conflict-verify
    trigger: approval_gate
    prompt: 冲突已清理并重跑门禁，请确认继续合回
to:
  - stage: review
    when: 冲突解决且门禁通过，重新确认交付
---
## 本阶段 SOP（冲突清理型）
1. 在独立 Worktree 内追平目标分支并解决所有冲突标记，保留双方有效逻辑。
2. 解决后重跑确定性门禁；若语义冲突无法自动裁决，停下并向人工报告分歧文件。
