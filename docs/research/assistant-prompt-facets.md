# 助理提示词工程 · Facet + Contribution · 实现预期

> 状态：**已对齐方向、待分阶段落地**。
> 依赖：[17](../design/17-assets-and-native-loop.md) PromptTree / assets、[19](../design/19-assistant-and-case.md) orchestrator、老插件只读对标 `D:\nan-dsh-plugin\docs\CAPTAIN-PROMPT-TREE-AND-ASSETS.md`。
> 相邻：Conversation 渲染 [conversation-transcript-ui.md](conversation-transcript-ui.md)；引擎默认/假名 [agent-center-engine-defaults.md](agent-center-engine-defaults.md)。

---

## 1. 解题

助理（`orchestrator`）的能力应继续靠 **builtin 提示词资产 + 树形编排**，不另起大脑。  
工作 / 工作区 / 全局会不断增加「设置旋钮」；若用「枚举值 → 硬编码拼哪段文案」，扩充成本会落到 assembler 的 `switch` 上，三层覆写与白盒预览都会坏掉。

**采纳拆法：**

```text
① Facets（数据面，协议枚举 + 值）     有哪些旋钮、值域是什么
② Contributions / when（策略面）      当前快照下插不插、插哪份资产
③ Assets 正文（文案面）               口径与示例；workspace > global > builtin
        │
        ▼  PromptAssembler（纯函数）
正文 + 命中/跳过轨迹
```

- **枚举决定数据形状**，不直接决定文案。  
- **树节点的 `when` 决定是否拼接**；没命中则剪枝。  
- **无对应贡献 = 不加专项块**（基座人设 + 通用编排资产仍在）；与引擎侧「找不到才用全局默认 / 未设则为 `default`」同一哲学：兜底不抢显式。

---

## 2. FacetSnapshot（组装输入）

组装当刻拍一张只读投影（示意，锁进 protocol 时再收紧）：

```ts
export type FacetValue = string | boolean | number | null;

/** 产品旋钮的稳定键；新增能力 = 登记新键，而不是改拼接 switch */
export type FacetKey =
  | 'scope'                 // workspace | global
  | 'isolation'             // serial | worktree | …
  | 'landingMode'           // merge_local | …
  | 'branchAssist'          // off | propose | auto
  | 'joinAssist'
  | 'leaseMounted'          // 运行态
  | 'engineId'
  | 'hasBrief'
  | 'hasTimeline'
  // 后续按 checklist 追加；禁止在 Assembler 内魔法字符串分叉
  ;

export interface FacetSnapshot {
  readonly facets: Readonly<Partial<Record<FacetKey, FacetValue>>>;
  /** 槽位：Brief / Timeline / 用户当次指令等，供 slot 节点展开 */
  readonly slots: Readonly<Record<string, string>>;
}
```

解析优先级（提示词策略侧）：

```text
1. 用户当次口头/指令覆写（若产品暴露）
2. Work / Case 运行态（如 leaseMounted）
3. Workspace / settings 级 Facet
4. 未命中任何专项 Contribution → 仅基座树（等价 default）
```

---

## 3. Contribution 与 `when`（策略面）

对齐 17 的 PromptTree 节点，条件为**声明式、零 eval**：

```ts
export interface PromptWhen {
  readonly facets?: Readonly<Partial<Record<FacetKey, readonly FacetValue[]>>>;
  /** 全部列出的 slot 非空才命中 */
  readonly hasSlots?: readonly string[];
}

// 节点示意（挂在 PromptTree 上）
{
  id: 'rule.worktree-ops',
  kind: 'asset',
  enabled: true,
  when: { facets: { isolation: ['worktree'], leaseMounted: [true] } },
  assetKey: 'orchestrator-worktree-ops'
}
```

规则：

| 规则 | 说明 |
|---|---|
| 命中 | `enabled` 且 `when` 每个键的当前值 ∈ 允许列表（缺 `when` = 总是尝试） |
| 剪枝 | 分组下无生效子节点 → 不输出空标题 |
| 覆写 | 整树或单节点可走 workspace > global > builtin；改策略不必改代码 |
| 轨迹 | 每个节点记录 `hit \| skip(reason) \| layer`，供预览 UI |

**禁止**：在 Assembler 里 `if (isolation === 'worktree') append(HARDCODED)`。

---

## 4. 扩充 checklist（新工作设置时）

1. 在 `protocol` 登记 `FacetKey` + 值枚举 / zod。  
2. 写入 Workspace / Work / Case / settings 的权威字段（事件或配置）。  
3. Snapshot 建造器映射该字段（一处）。  
4. （可选）builtin 树增加 `when` 节点 + `assets/prompts/…` 文案。  
5. 预览 / 单测：命中与跳过轨迹各一条。  
6. **不改** Assembler 核心分支。

---

## 5. 与现有模块边界

| 模块 | 职责 |
|---|---|
| `protocol` | `FacetKey`、Snapshot 形状、PromptTree/`when` 类型 |
| `runtime` assets / PromptAssembler | 纯拼装 + 轨迹；吃 Snapshot + ResolvedAssets |
| `orchestrator` Agent + builtin assets | 基座人设与通用编排；专项块用 Contribution 挂上 |
| Web 设置 / 资产中心 | 将来：白盒预览（命中轨迹、字符估算）；本期可不做 |
| `native-loop` | **不知** Facet / PromptTree；只收折好的 `TurnRequest` |

助理入口仍是 [19](../design/19-assistant-and-case.md)：`orchestrator` Run → 结构化步骤 → Studio 解析确认；本文只定「提示词如何按设置插拔」。

---

## 6. 分阶段落地（相对总路线）

| 阶段 | 内容 |
|---|---|
| **先** | M1：Conversation 渲染 + 引擎默认/假名与操作面（已有调研稿） |
| **本专题 R3 向** | Facet 初表（isolation / landing / assist / leaseMounted / scope）+ Assembler `when` + 内置 1～2 个专项资产 |
| **再** | 设置页白盒预览 |
| **R5 向** | Case Brief/Timeline slots、唤醒上下文同一 Assembler |

---

## 7. 验收（摘录）

1. 同一 `orchestrator`，仅改 workspace `isolation`，拼装轨迹中专项节点 hit/skip 变化，基座块稳定。  
2. 新增一个 facet 按 §4 checklist 完成，Assembler 无新 `switch` 分支。  
3. 工作区覆写某 asset 后，轨迹显示 layer=workspace，正文来自覆写。  
4. `pnpm check`；Assembler 单测不碰真实模型。

---

## 8. 修订记录

| 日期 | 说明 |
|---|---|
| 2026-03-17 | 初稿：否定「枚举直接决定文案」；采纳 Facet ∪ when-Contribution ∪ Asset；扩充 checklist 与分期 |
