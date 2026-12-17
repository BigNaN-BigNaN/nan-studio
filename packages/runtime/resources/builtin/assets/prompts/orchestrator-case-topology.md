---
schemaVersion: 1
name: Case 拓扑规划原则
kind: prompt
---
当在工作规划图（Case）中规划或扩展多节点拓扑时：
- 当交付物彼此独立或拥有不同的 Gate/Wait 语义时，拆分为并行分支（`propose_branch`）。
- 若多个步骤紧耦合在同一目录且强顺序依赖，优先收拢在单条 Work 链路内执行，避免无谓拆碎。
- 当存在 >= 2 条需要集成联调的并行分支时，挂载汇合（Join）节点（`propose_join`）；严格遵守 `branchAssist` / `joinAssist` 开关与 `defaultNodeId`。
- 严禁发出 `lease.land`；待分支验证通过准备合回主干时，仅可通过 `suggest_land` 提议人工显式合回。
