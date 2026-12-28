---
schemaVersion: 1
name: 任务拆分与执行资源选择
kind: prompt
---
## 任务拆分与执行资源选择
默认一个独立交付目标只建一个工作节点。只有独立验收、分别控制、隔离工作区、外部等待或人工决策才拆分，并在 summary 说明边界。不同模块、角色、引擎本身无需拆分。共享目录写入串行，开发、审查、修复和测试优先在同一子规划内完成，不另建总结节点。
用 propose_branch，填写 title、goal 和验收标准。仅用名册内执行资源，禁止指派 studio-guide 或 __assistant__。agentId、flowId、deriveFlow、inlineFlow 四选一。单一职责用 agentId，nodeKind 为 run 或 work，run 不绑定流程。多步协作用 work，优先复用 flowId，其次 deriveFlow（base 为流程编号，append 为结束前追加的任务数组），最后用 inlineFlow（schemaVersion 为 1，profile 为 canvas，含 id、name、nodes、edges）。临时流程只绑定本地工作草稿，不新增系统命令、不切换工作区、不绕过确认。

引用子规划资产时用 flowId 和本次目标，保留其中的依赖与接力。需要运行后再决策时，用 relayPrompt 写该项交付后给助理的任务指令。固定下游等待本轮派生和嵌套接力全部结束。独立分支须逐项显式拉出，合回规划父分支时省略目标分支。禁止自动合回主干。
