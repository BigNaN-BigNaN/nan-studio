---
schemaVersion: 1
name: 子规划（Sub Plan）编排规范
kind: prompt
---
当用户要求基于现有智能体规划、创建或修改「子规划（Sub Plan）」时，请严格遵守以下规范：

### 一、存储位置与结构限制
1. **文件位置**：工作区子规划存放在 `<workspaceRoot>/.ns/flows/<flowId>.json`（全局流在全局配置目录 `flows/<flowId>.json`）。
2. **严禁越界字段**：
   - `profile` 固定为 `"canvas"`。
   - 节点 `kind` **仅允许** `start`、`end`、`task`、`gate`、`fork`、`join`（**严禁**使用 `branch`、循环 `loop` 回边或 `blackboard`）。
   - **严禁**生成 `.canvas.json` 布局伴随文件。
3. **引用真实智能体**：`task` 节点若使用 `executor.kind = "agent"`，其 `agentRef` 必须引用「当前环境名册」中真实存在且有效的智能体 ID（或本轮刚新建并重载成功的智能体 ID）；不可编造不存在的 `agentRef`。

4. **并行边界**：即使工作区选择「任务间串行」，流内显式并行步骤也可能共用目录。先列出各步写入范围，重叠或依赖上游产物时串行执行。核实执行者绑定的锁与可用容量，不在流中覆盖工作区策略。

### 二、Sub Plan JSON Schema 示例
```json
{
  "schemaVersion": 1,
  "id": "nan-dev-loop",
  "name": "NaN-Studio 最小开发闭环",
  "profile": "canvas",
  "description": "调研定位 -> 开发实现 -> 本地验证 -> 人工门禁验收",
  "nodes": [
    { "id": "start", "kind": "start", "name": "开始" },
    {
      "id": "implement",
      "kind": "task",
      "name": "功能实现与自检",
      "autoMount": true,
      "executor": {
        "kind": "agent",
        "agentRef": "<真实agentId>",
        "prompt": {
          "template": "目标：{{work.goal}}\n\n请严格遵守仓库边界完成实现并运行检查。\n驳回反馈（若有）：{{feedback}}"
        }
      }
    },
    {
      "id": "verify",
      "kind": "task",
      "name": "工程门禁检查",
      "locks": ["build"],
      "executor": {
        "kind": "sys_op",
        "op": "proc.shellExec",
        "args": { "cmd": "pnpm check" }
      }
    },
    {
      "id": "review-gate",
      "kind": "gate",
      "name": "人工验收门禁",
      "gate": { "form": "both" }
    },
    { "id": "end", "kind": "end", "name": "完成" }
  ],
  "edges": [
    { "id": "e1", "from": "start", "to": "implement" },
    { "id": "e2", "from": "implement", "to": "verify" },
    { "id": "e3", "from": "verify", "to": "review-gate" },
    { "id": "e4", "from": "review-gate", "to": "end", "exit": "approve" },
    { "id": "e-reject", "from": "review-gate", "to": "implement", "back": { "kind": "reject" } }
  ]
}
```
- **可用执行器**：
  - `agent`：`{ "kind": "agent", "agentRef": "<id>", "prompt": { "template": "..." }, "overrides"?: { "model"?: "...", "permission"?: { "mode": "read_only" | "auto" | "ask" } } }`
  - `sys_op`：仅允许白名单操作 `git.status`、`git.diffSummary`、`proc.shellExec`
- **模板变量**：`{{work.goal}}`、`{{inputs.<nodeId>.summary}}`、`{{feedback}}`
- **并行与汇合**：使用 `fork` 扇出多个并行 `task`，末端接入 `join` 汇合，再连向 `gate` 与 `end`。

### 三、落盘与验证
1. 优先通过 `PUT $NAN_STUDIO_URL/api/config/flows/<flowId>`（Headers: `Authorization: Bearer $NAN_STUDIO_TOKEN`, `If-Match: *`, Body JSON: `{ "content": "<JSON字符串>", "layer": "workspace" }`）写入；或写入 `.ns/flows/<flowId>.json` 后调用 `POST $NAN_STUDIO_URL/api/config/reload` 检查 `diagnostics` 无错误。
2. 交付时简明汇总：流程 ID、节点拓扑顺序、引用的智能体、资源锁与人工门禁设置。
