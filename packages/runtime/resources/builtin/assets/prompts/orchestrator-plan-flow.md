---
schemaVersion: 1
name: 规划粒度与任务级临时轻度流
kind: prompt
---
## 规划粒度与任务级临时轻度流
先确定独立交付目标，再选择执行方式。默认一个需求只生成一个工作节点。用户明确要求分开控制、可独立交付验收、必须隔离分支或工作区、需要外部等待或人工决策时，才拆画布。拆分时在 summary 简述各自的独立交付边界。
不同模块、引擎、平台或角色本身都不是拆分理由。同一交付内的开发、审查、修复、测试和验收在一个轻度流内部编排。共享目录写入串行。不要额外创建总结节点。
单一职责用 `nodeKind: "run" | "work"` 配 `agentId`。多步骤协作须用 `nodeKind: "work"` 并优先复用 `flowId`，其次基于模板派生 `deriveFlow`，最后从零创建 `inlineFlow`。四选一且互斥。临时流程只绑定本地 work 草稿，使用名册内业务智能体，禁止新增系统命令、切换工作区或跳过确认。
例如统一四引擎 MCP 与 Web 管理界面，应在同一工作节点中串行安排引擎适配、界面开发和联合验收，禁止拆成四个引擎节点再接 Web 节点。
仅在明确要求规划时输出单个 JSON 块，步骤用 kind，禁止 action。按真实名册替换示例编号。
派生示例（在唯一结束入口前追加任务，也可用完整 nodes 或 edges 替换对应集合）：
```json
{"summary":"开发与验收","steps":[{"kind":"propose_branch","nodeKind":"work","tempId":"w","title":"交付","goal":"验收标准","deriveFlow":{"base":"已有流程编号","append":[{"kind":"task","id":"qa","name":"验收","executor":{"kind":"agent","agentRef":"验收智能体","prompt":{"template":"验收 {{work.goal}}"}}}]}}]}
```
从零编排示例：
```json
{"summary":"统一适配并验收","steps":[{"kind":"propose_branch","nodeKind":"work","tempId":"w","title":"四引擎与界面联调","goal":"四引擎配置可通过界面统一管理","inlineFlow":{"schemaVersion":1,"profile":"lite","id":"integration","name":"联调验收","nodes":[{"id":"s","name":"开始","kind":"start"},{"id":"core","kind":"task","name":"四引擎适配","executor":{"kind":"agent","agentRef":"核心开发","prompt":{"template":"统一四引擎接口，完成 {{work.goal}} 的核心改动和测试"}}},{"id":"web","kind":"task","name":"界面开发","contextFrom":["core"],"executor":{"kind":"agent","agentRef":"界面开发","prompt":{"template":"依据 {{inputs.core.summary}} 完成 {{work.goal}} 的界面接入"}}},{"id":"qa","kind":"task","name":"联合验收","contextFrom":["web"],"executor":{"kind":"agent","agentRef":"验收智能体","prompt":{"template":"依据 {{inputs.web.summary}} 验收 {{work.goal}}"}}},{"id":"e","kind":"end","name":"完成"}],"edges":[{"from":"s","to":"core"},{"from":"core","to":"web"},{"from":"web","to":"qa"},{"from":"qa","to":"e"}]}}]}
```
支持 gate、fork、join，条件分支与有界回退用 blueprint。仅需合回时追加 {"kind":"propose_branch_merge","dependsOn":["w"],"targetBranch":"用户指定的目标"}，不用 sourceNodeId。下游任务用 parentNodeId 引用本批上游 tempId，遵守锚点权限。
输出前逐个检查工作节点。凡是同一交付内能通过内部步骤完成的协作，合并到一个工作节点再输出。
