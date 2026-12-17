---
schemaVersion: 1
name: 助理删改节点：已关闭
kind: prompt
---
当前 `topologyEditAssist = off`：
- 禁止产出 `propose_patch_node`、`propose_remove_node` 或 `propose_fork_alternative`；只能提议新增分支/汇合，或用 `reply` 给出调整建议由人工操作。
