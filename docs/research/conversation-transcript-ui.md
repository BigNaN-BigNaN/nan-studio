# Conversation Transcript UI · 实现预期记录

> 状态：**已对齐、待实现**（可持续修订，冲突时以本文 + [18](../design/18-agent-center-and-chat.md) 为准）。
> 对标只读参考：`D:\nan-dsh-plugin` 的 `SwitchboardTranscript` / `MarkdownView` / `ToolCard`（禁止照搬 DSH 宿主耦合）。
> 触发：M1 单聊区正文碎裂、工具行截断糊成一团，无法作为全站统一呈现。
> 关联现状：[apps/web/src/views/ChatView.tsx](../../apps/web/src/views/ChatView.tsx)（渲染内联、无 Markdown）、协议 `Part`（[packages/protocol/src/run/state.ts](../../packages/protocol/src/run/state.ts)）。

---

## 1. 目标

在 Web 内封装**全站唯一**的 Conversation 渲染层：凡出现 `Run → Turn → Part[]`（或等价流式帧）的地方，都走同一套格式，禁止各页各自画气泡。

**M1 第一接入点**：单聊 [`ChatView`](../../apps/web/src/views/ChatView.tsx)。  
**后续复用（只预留、本期不扩 deferred 面）**：Work 节点 Turn、Case 时间线、弹窗放大态等——调用同一组件，不另起设计语言。

---

## 2. 对标取舍（老插件 → Studio）

| 老插件能力 | M1 采纳 | 本期不做 |
|---|---|---|
| 全站唯一 `SwitchboardTranscript` | ✅ `ConversationTranscript` | — |
| 轻量安全 `MarkdownView`（自实现） | ✅ 同思路，零 `react-markdown` 依赖 | Mermaid、`nan-chain` 围栏卡 |
| `ThinkingBlock` 流式展开 / 结束折叠 | ✅（映射 `Part.kind === 'reasoning'`） | — |
| 紧凑 `ToolCard` + 展开 I/O | ✅ | 文件只读预览弹窗 |
| `Edit` 行内红绿 Diff | ✅ 最小版（`category === 'edit'`） | 全屏 `DiffSheet` |
| 连续工具 `ToolGroup` | ✅ | — |
| 防抢滚动 + 「回到底部」 | ✅ | — |
| 复制回复 | ✅ | — |
| 弹窗壳 / 图片附件 / 审查链路开关 | — | ❌ 延后 |

原则：**移植已被验证的「消息呈现契约」**，不移植 Switchboard 弹窗产品壳。

---

## 3. 组件边界

```text
apps/web/src/components/conversation/
  ConversationTranscript.tsx   # 多轮列表 + 滚动策略
  UserBubble.tsx                # 用户轮
  AssistantTurn.tsx             # 助手头栏 + parts 序列
  ThinkingBlock.tsx
  ToolCard.tsx
  ToolGroupCard.tsx
  MarkdownView.tsx
  extractEditDiff.ts
  groupTurnParts.ts
  normalizeLiveParts.ts         # StreamFrame[] → 临时 Part[]
```

| 组件 | 职责 | 不负责 |
|---|---|---|
| `ConversationTranscript` | 按 turn 渲染、贴底/停抢滚、暴露「回到底部」 | 建 Run、发消息、权限卡、会话列表 |
| `AssistantTurn` | 头栏（引擎·模型·状态·Token·复制）+ 按 `groupTurnParts` 出段 | 订阅 WS |
| `MarkdownView` | 安全 Markdown → React 节点 | 工具/思考块 |
| `ToolCard` | 单行摘要 ↔ 展开 input/output；edit 时内联 Diff | Diff 全屏、打开文件 |
| `normalizeLiveParts` | 把直播 `StreamFrame` 归一成与 transcript 同构的 `Part[]` | 改协议 |

**ChatView 瘦身后只留**：侧栏会话列表、Run 头栏、权限 Ask 卡、composer、数据订阅；消息区：

```tsx
<ConversationTranscript
  turns={runDetail.turns}
  transcripts={transcripts}
  liveFrames={liveFrames}
  inputTexts={inputTexts}
  engine={runDetail.config.engine}
/>
```

样式类名：`ns-conv-*` / `ns-md-*`，变量跟现有 Studio 主题（[`styles.css`](../../apps/web/src/styles.css)），密度对标老插件 Switchboard，不另起一套视觉语言。

---

## 4. 呈现契约

### 4.1 数据归一

- 权威完成态：`Transcript.parts`（`text | reasoning | tool | log`）。
- 运行态：`StreamFrame`（`text | reasoning | tool | log`）经 `normalizeLiveParts` 合成临时 `Part[]`。
- **同一套渲染**；禁止「完成一套、流式另一套」导致版式跳变。

### 4.2 块行为

| 块 | 默认 | 交互 |
|---|---|---|
| **Thinking**（`reasoning`） | 流式：展开并跟滚；结束后折叠，摘要「N 字」 | 点击切换；无正文仅有元数据时显示「已思考」静态行 |
| **Tool** | 单行：`类别徽章 + 名 + 短摘要 + 状态` | 点击展开完整 input / output（`pre` 可滚，不截断 120 字） |
| **ToolGroup** | 连续 ≥3 个 tool 收成组 | 摘要「N 次 · ok/err」；运行中可钉住末 1～2 条 |
| **Text** | `MarkdownView` | 见 §4.3 |
| **Edit tool** | 展开优先红绿行内 Diff（`extractEditDiff`） | 无合法 diff 时退回原始 input `pre` |
| **错误 / Token** | 失败条 + usage 行 | 与现 ChatView 语义一致，挪进 `AssistantTurn` |

### 4.3 Markdown（安全子集）

支持：`#`–`####`、段落、`-/*` 与有序列表、引用、简单 pipe 表、`---`、行内 `` `code` `` / `**bold**` / `*em*` / `~~del~~`、`[text](http(s)://…)`、围栏代码块（头栏语言 + **复制**）。

硬约束：

- **不**解析/执行原始 HTML；
- `file://` 链降级为行内 code（不导航）；
- 流式未闭合围栏按「进行中代码块」渲染，不闪烁拆碎。

### 4.4 滚动

- 默认钉住底部；
- 用户上滑 → 立即停抢滚；
- 右下角轻量「↓ 回到底部」恢复钉住。

---

## 5. 验收（DoD 摘录）

1. 含标题 / 列表 / 加粗 / 代码块的助手回复，版式正确，无「字被拆开」的纯文本观感。
2. 工具默认一行；展开可见完整 output（含长命令输出）。
3. 流式过程与 transcript 落盘后，块顺序与样式一致。
4. 连续多次 shell/look 会进 `ToolGroup`，不刷屏。
5. ChatView 以外暂无第二套消息渲染实现（grep 无第二气泡逻辑）。
6. `pnpm check` 通过；**不**新增 Markdown 重依赖。

---

## 6. 非目标（诚实边界）

- 不在本变更集扩 Case 树 / Work 画布 / Hub 壳（见 [AGENTS.md](../../AGENTS.md) M1 defer）。
- 不把 Conversation 组件下沉到 `packages/client`（暂留 `apps/web`；若 CLI/多端要复用再抽）。
- 不改 `Part` 协议形状；缺字段用现有可选字段 + UI 侧推导（如 edit diff 从 `input` 解析）。

---

## 7. 周边界面规划（持续看 · 备忘）

Conversation 是「执行观测」主列的呈现核。M1 Web 仍有相邻面需单独对齐预期（**本文不锁死，只记账**）：

| 表面 | 现状入口 | 规划备注 |
|---|---|---|
| **单聊台** | `ChatView` | 消息区 → 接 `ConversationTranscript`（本文 §3–§5） |
| **智能体与提示词资产中心** | `AgentCenterView` | 消费者；引擎默认/假名真源与 CLI 同构见 [agent-center-engine-defaults.md](agent-center-engine-defaults.md)。资产预览是否复用 `MarkdownView` 随 Conversation 落地 |
| 工作区 / 设置 / 更多菜单下 deferred 面 | 各 View | 不纳入本次 Conversation 实现范围 |

**下一步讨论建议**：在 Conversation 文档锁定后，单独过一轮「资产中心」——资产正文是否也走同一 `MarkdownView`、从中心「新对话」跳进单聊后头栏信息是否与中心配置条一致。

---

## 8. 修订记录

| 日期 | 说明 |
|---|---|
| 2026-03-17 | 初稿：对标老插件 Switchboard 呈现契约；确认 M1 组件边界与验收；记账资产中心为后续界面规划项 |
