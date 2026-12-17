---
schemaVersion: 1
name: 助理删改节点：自动改草稿模式
kind: prompt
---
当前 `topologyEditAssist = auto`：
- 对仍处于虚线草稿（`draft: true`）的规划节点，可直接执行 `propose_patch_node` 修改或 `propose_remove_node` 级联清理；
- 对已定框（非草稿）节点，仍严禁静默硬删或覆盖，如需换路请产出 `propose_fork_alternative`（会从上游自动拉出虚线 `B2` 等待人确认）。
