# 20 · Flow 编写面（Lite + Blueprint）与画布边界

> 依赖：[05](05-execution-model.md)（FlowIR / 编译 / 黑板运行语义）、[10](10-configuration-and-agents.md)（`flows/` 外壳）、[16](16-review-and-web.md)、[18](18-agent-center-and-chat.md)、[19](19-assistant-and-case.md)。
> 落地：**R3** Lite 源格式与模板；**R4** Blueprint 源、引脚类型、画布侧车、人工改黑板（05 已开放）。
> 范围：人 / 编排师 **怎么写可执行源**、画布信息存哪、与 IR 的切分。运行语义仍以 05 为准；本文不重写解释器。

---

## 1. 解题思路

### 1.1 矛盾

| 误区 | 正解 |
|---|---|
| Blueprint = 另一套运行时 | 仍是 `compile → FlowIR → Work`；`profile` 只是更严的检查 |
| 画布坐标进事件 / IR | 编辑器专属信息 **永不进** `work.created.plan` |
| Lite / Blueprint 两套目录 | **同一 `flows/<id>.json` 族**，用 `profile` 区分；画布另挂侧车 |
| 强类型靠运行时猜 | 编译期 schema + `PIN_TYPE_MISMATCH`；跑起来只认已解析绑定 |

05 已把运行侧写成熟（回跳、黑板、并行、阶段开放表）。本专题只补 **编写面与存储边界**——产品上「比较成熟」的部分是 IR；空的是源格式与编辑器侧车。

### 1.2 核心拆法

```text
FlowDocument（可执行源）     flows/<id>.json · profile: lite | blueprint
  nodes / edges / schema / 引脚声明
        │ compile(profile, env)
        ▼
     FlowIR → 冻结进 work.created

CanvasDocument（可选侧车）   flows/<id>.canvas.json
  坐标、连线样式、Stage 几何、视口
        │ 不参与 compile；仅校验 stageId 引用
        ▼
     Web 画布 / 导出预览
```

**一句话：可执行语义进 FlowDocument；好看进 Canvas；Work 只吃 IR。**

### 1.3 与编排师 / agent-center

| 角色 | 写什么 |
|---|---|
| `orchestrator`（19） | 产 **FlowDocument 草稿**（多为 lite）；确认后写入 `flows/`；**不**产 Canvas |
| 人 + Web 编辑器（R4） | 读写源 + 侧车；编译诊断高亮 |
| agent-center（18） | 可链到「打开该 Flow」；不内嵌蓝图引擎 |
| R2 验收 Web（16） | **不做**画布 |

---

## 2. 磁盘布局

```text
config/
  flows/
    <id>.json              FlowDocument（必有才算模板存在）
    <id>.canvas.json       CanvasDocument（可选；缺省 = 无布局，仍可 CLI 跑）
```

| 规则 | 说明 |
|---|---|
| 双文件默认 | 避免「从未开过画布的模板」被迫带空坐标；编排师 / CLI 只写 `.json` 即可 |
| 同 id | 侧车 id 必须与源 `id` 一致，否则 `FLOW_CANVAS_ORPHAN`（warning：侧车忽略） |
| 删除 | 删源文件时，加载器丢弃同 id 侧车（或启动诊断提示残留）；不自动删盘由 UI/CLI 显式清理 |
| 作用域 | 与 Agent 相同：工作区层整份覆盖全局层；内置可提供示例模板（另存覆盖） |
| 热更新 | 源变更走 10 的配置世代；**已冻结 Work 不重编译**；侧车变更只影响编辑器投影 |

内联 `work.create` 的 `source`（05 §12.1）**不落** `flows/`；若编辑会话带过 canvas，只活在客户端，**不进事件**。

---

## 3. FlowDocument

### 3.1 公共外壳

```ts
// packages/protocol/src/flow/source.ts（示意）
export interface FlowDocument {
  readonly schemaVersion: number;
  readonly id: string;
  readonly name: string;
  readonly profile: 'lite' | 'blueprint';
  readonly description?: string;
  readonly inputSchema?: InputSchema;       // blueprint 必填；lite 可选
  readonly blackboard?: BlackboardSchema;   // 仅 blueprint；lite 禁止非空
  readonly stages?: readonly StageDecl[];   // 仅 id+name（无几何）；可选
  readonly nodes: readonly FlowSourceNode[];
  readonly edges: readonly FlowSourceEdge[];
}

export interface StageDecl {
  readonly id: string;
  readonly name: string;
}
```

- `nodes` / `edges` 在语义上对齐 05 §2，但允许 **源糖**（见 §4）；`compile` 降糖为 FlowIR。
- `stages`：只提供 id→显示名；几何只在 Canvas。节点上的 `stageId` 若指向未声明 id → `STAGE_UNKNOWN`（error）。

### 3.2 `PlanSource`（写入 `work.created`）

```ts
export type PlanSource =
  | { readonly kind: 'template'; readonly flowId: string; readonly version: string; readonly profile: 'lite' | 'blueprint' }
  | { readonly kind: 'inline'; readonly profile: 'linear' | 'lite' | 'blueprint' }
  | { readonly kind: 'linear'; readonly /* R0 步进 */ };
```

`version`：取文件内容哈希短码或配置世代片段，足以回答「当时按哪版模板编译」。Canvas **不出现**在 `PlanSource`。

---

## 4. Lite 源格式（R3）

### 4.1 允许的能力

| 能力 | 写法 |
|---|---|
| 节点 | `start` / `end` / `task` / `gate` / `fork` / `join` |
| 执行器 | `agent` / `sys_op`（白名单来自 `CompileEnv`） |
| 交付标记 | `task` + `delivery: true`（仅展示，05） |
| 上下文 | 源糖 `contextFrom: NodeId[]` → 编译成 `inputs` / `nodes.*` 绑定 |
| 打回 | gate 的 reject 边（无 loop） |
| 输入 | `input.*`；隐式 `previous` 仅当未写 `contextFrom` 且串行前驱唯一 |

### 4.2 禁止（想用则升 blueprint）

- `branch` 节点、loop 回跳、`maxLoops`
- 非空 `blackboard`、`vars.*` / `files.*` 引用
- 强类型引脚声明（lite 绑定按「存在性 + Agent/sys-op 签名」检查，不做引脚表）

违反 → 编译 error：`PROFILE_FEATURE_FORBIDDEN`（`at` 指向节点/边）。

### 4.3 `contextFrom` 降糖

```json
{
  "id": "review",
  "kind": "task",
  "name": "审查",
  "executor": { "kind": "agent", "agentRef": "reviewer", "prompt": { "text": "…" } },
  "contextFrom": ["implement", "research"]
}
```

编译为显式 `inputs`，例如 `implement` → `nodes.implement.output`，缺省可选性按「是否可能未走到」由编译器判定；可能取不到则要求源写 `contextFromOptional` 或对应用 `?` 引用（与 05 §3.1 一致）。

### 4.4 编排师草稿 AC

`orchestrator` 吐出的 Lite JSON（19 职责②）必须能被 `compile(doc, 'lite', env)` 接受；失败则确认卡展示 `Diagnostic[]`，**不得**静默写入 `flows/`。

---

## 5. Blueprint 源格式（R4）

在 Lite 基础上 **追加**：

| 项 | 规则 |
|---|---|
| `inputSchema` | 必填；`work.create.input` 按 schema 校验 |
| `blackboard` | 声明 `vars` / `files` 名称、类型、默认值、文件 YAML 头 schema |
| `branch` | `condition` 可为文本（编译期解析为 `ExprAst`）或已是 AST |
| loop 边 | `back.kind = 'loop'` 且 `maxLoops ≥ 1`；支配/同作用域规则见 05 §6.2 |
| 引脚 | 见 §5.1 |
| `stageId` | 可选；须 ∈ `stages` |

### 5.1 强类型引脚

```ts
export type PinType =
  | 'string' | 'number' | 'boolean' | 'null'
  | 'json'
  | 'node_output'
  | 'file_ref'
  | 'blob_attachments';

export interface PinDecl {
  readonly name: string;
  readonly type: PinType;
  readonly optional?: boolean;
}
```

- task 的 `inputs` / `writes` 键必须在节点引脚表或执行器签名中声明。
- 数据边（可选）：源上 `edges` 可带 `data?: { fromPin, toPin }`，**仅**表达绑定糖；控制流仍靠普通边。编译后只剩 FlowIR 的 `inputs` 绑定，**不保留**独立「数据线」运行结构。
- 类型不兼容 → `PIN_TYPE_MISMATCH`；缺声明 → `PIN_UNDECLARED`（blueprint 为 error）。

### 5.2 Stage

| 做 | 不做 |
|---|---|
| 画布分组、折叠、着色、大纲导航 | 参与就绪判定 / 锁 / 租约 / 回跳作用域 |
| 源里 `StageDecl` 提供稳定 id | 把几何写入 FlowIR 或事件 |

删除 Stage = 清相关节点 `stageId` + 侧车几何；**不改**控制边。

---

## 6. CanvasDocument

```ts
export interface CanvasDocument {
  readonly schemaVersion: number;
  readonly flowId: string;
  readonly viewport?: { readonly x: number; readonly y: number; readonly zoom: number };
  readonly nodes: Readonly<Record<string, { readonly x: number; readonly y: number }>>;
  readonly edges?: Readonly<Record<string, { readonly kind?: string; readonly points?: readonly number[] }>>;
  readonly stages?: Readonly<Record<string, {
    readonly x: number; readonly y: number; readonly w: number; readonly h: number; readonly color?: string;
  }>>;
}
```

| 规则 | 说明 |
|---|---|
| 无行为 | 任何字段变化不得改变 `compile` 结果 |
| 引用完整性 | `nodes`/`edges`/`stages` 的键若在源中不存在 → warning `CANVAS_DANGLING_REF`（可清理，不挡编译） |
| 传输 | 配置 HTTP 可 `GET/PUT` 侧车；**不**进 WS 的 Work 事件流 |
| 权限 | 与写 `flows/` 相同 ACL |

---

## 7. 编译与诊断 UX

沿用 05 §11 的 `compile` / `Diagnostic`。编写面约定：

| 约定 | 含义 |
|---|---|
| `at` 必填 | 凡节点/边/引脚级错误都带 `nodeId` / `edgeId` / `pin`，供 Web 高亮与 CLI 定位 |
| profile 门禁 | lite 用了 blueprint 特性 → `PROFILE_FEATURE_FORBIDDEN` |
| 保存门禁 | 配置 `PUT` 源文件：error 级诊断 → `CONFIG_INVALID`，拒绝写入；warning 可写 |
| `work.create` | 预处理编译失败 → 指令失败返回同一 `Diagnostic[]`（09），不建聚合 |

R4 Web 画布只消费该结构，**不**另发明一套编辑器错误码。

---

## 8. 产品五幕（编写侧）

| 幕 | 谁 | 做什么 |
|---|---|---|
| 1 · CLI 跑模板 | 人 | `nan work new --flow dev-with-review` → 读源 → compile → Work（无视侧车） |
| 2 · 编排师拼 Lite | `orchestrator` | 草稿 JSON → 人确认 → 写入 `flows/<id>.json` |
| 3 · 升 Blueprint | 人 | 改 `profile`、补 schema/引脚/branch；compile 变严 |
| 4 · 画布编排 | 人 + Web | 拖节点写侧车；保存源与侧车可分开 |
| 5 · 跑中改行为 | 人 | **不**热改 IR；GM `blackboard.patch`（05）或新开 Work |

---

## 9. 验收要点

- **AC-F1 双文件**：仅有源、无侧车时，`work.create` 成功；补侧车后 IR 字节级不变（同 `configGeneration` 下重编译哈希一致）。
- **AC-F2 Lite 门禁**：源含 `branch` 或 `vars` → `PROFILE_FEATURE_FORBIDDEN`，不落盘。
- **AC-F3 contextFrom**：糖写与手写等价 IR（节点 id、绑定目标一致）。
- **AC-F4 引脚**：blueprint 类型冲突 → `PIN_TYPE_MISMATCH` 且 `at.pin` 有值；lite 不要求引脚表。
- **AC-F5 Stage**：改 Stage 几何 / 删 Stage 不影响已冻结 Work 的 `plan`；就绪判定测例与无 Stage 时一致。
- **AC-F6 编排师**：非法 Lite 草稿不可未经确认写入；确认卡含诊断 code。
- **AC-F7 Canvas 孤儿**：侧车指向已删节点 → warning，compile 仍成功。

---

## 10. 明确不做

- UE 式每帧 Tick / 事件驱动图表运行时
- core 解释 Canvas 或把坐标写入事件
- 为 Blueprint 新增事件种类（沿用 05 §12）
- 运行中热替换 FlowIR
- R2 验收页内嵌画布；agent-center 内嵌完整蓝图 IDE
- 强制单文件「源+画布」合并（若将来加 export 包格式，仍是打包层，不是运行层）

---

## 11. 文档同步

- README：D89；R3/R4 行指向本文；索引加 20
- 05：编写面外链本文；强调 Canvas ∉ IR
- 10 §3.4：双文件与 profile 门禁
- 19：职责②草稿目标 = FlowDocument（lite 为主）
- UML PROMPTS：建议 `16-flow-authoring.html` 画「源 / 侧车 / IR」三槽
