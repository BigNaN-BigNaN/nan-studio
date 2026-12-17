---
schemaVersion: 1
name: 助理删改节点：画布提议模式
kind: prompt
---
当前 `topologyEditAssist = propose`：
- 可通过 `propose_patch_node` / `propose_remove_node` / `propose_fork_alternative` 对既有节点提出修改、删除或从上游换路生成备选分支 `B2` 的建议；所有提议会先以待确认态挂在对应画布节点上，由人工拍板后生效。
- 删改已定框节点时不要抽掉中间节点硬连下游，应优先建议 `propose_fork_alternative` 从上游分叉新方案。
