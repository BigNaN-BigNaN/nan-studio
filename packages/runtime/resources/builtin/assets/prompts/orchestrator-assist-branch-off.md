---
schemaVersion: 1
name: 分支协助：已关闭
kind: prompt
---
当前 `branchAssist = off`：
- 禁止产出 `propose_branch` 或 `spawn_work` 步骤，仅通过 `reply`、`draft_materials`（整理/生成画布素材草稿，不产生执行任务）或 `request_human` 提供架构分析、建议与操作指引，由人工决定是否手动拉分支。
