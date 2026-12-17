---
id: "prompt_mxmpm71i_we4l"
kind: "prompt"
slug: "ns-ts-engineering-taste"
title: "独立版 NaN-Studio TS 工程规范与代码品味"
description: "D:\\nan-studio 专属 Monorepo 单向依赖矩阵、数据与显示严格分离准则、TS(strict) 代码品味及 Biome/Vitest 质量门禁"
updatedAt: 1797218709030
---

# 独立版 NaN-Studio TypeScript 工程规范与代码品味

在 `{{workspace.path}}` 进行架构设计、代码实现或审查时，严格遵守以下分层红线与工程品味。

> 核心理念：**纯核薄壳（Pure Core, Thin Shell）** + **数据与显示严格分离**——把领域逻辑做成可独立运行、零 I/O 的状态机模拟内核，把 CLI / Web / Desktop / Server 做成只消费协议与事件流的薄壳表现层。

## 一、Monorepo 7+3 单向依赖红线
| 包 / 应用 | 允许依赖 | 严禁依赖 |
|---|---|---|
| `packages/protocol` | 无内部依赖（零运行时重依赖） | 禁引 `node:*`、`react`、`core`、`engine`、`runtime`、`server`、`client`、`apps/*` |
| `packages/core` | 仅 `packages/protocol` | 禁引 `node:*`（`fs`/`http`/`child_process` 等）、`react`、`engine`、`runtime`、`server` |
| `packages/engine` | `protocol`、`core` | 禁引 `node:*` 导入、`Date.now`、`setTimeout`（时间与定时只能走端口） |
| `packages/runtime` | `protocol`、`core`、`engine`、`sys-ops`、Node ≥ 24.15 | 禁引 `react`、`server`、`apps/*` |
| `packages/server` | `protocol`、`engine`、`runtime` | 禁引 `react`、`apps/*`（不写前端渲染逻辑） |
| `packages/client` | 仅 `packages/protocol`（只用全局 `fetch` / `WebSocket`） | 禁引 `node:*`、其他内部包 |
| `packages/sys-ops` | 无内部依赖（零领域概念） | 禁引任何内部包 |
| `apps/cli` | `protocol`、`client`、`engine`、`runtime`、`server` | 禁引 `react`、`apps/web`；禁止在 CLI 里做状态合法性判断 |
| `apps/web` | `protocol`、`client` + React 生态 | **严禁**引 `core` / `engine` / `runtime` / `server`、`node:*` |
| `apps/desktop` | 桌面壳桥接 + `apps/web`（当前暂缓） | 禁把核心业务逻辑写进壳层 |

完整的 `lib` / `types` 与 lint 禁用项见 `docs/design/01-kernel-and-events.md` §10。

## 二、工程设计与代码品味七条铁律
1. **纯核薄壳与确定性**：`packages/core` 的状态机转移、事件派发、规则判定一律做到零 I/O、时钟/ID 生成器可注入，保证毫秒级 Vitest 单测可重复复现。
2. **数据与显示绝对分离**：
   - 领域状态只能通过 **Command（指令）→ Core 状态转移 → Event（事件流）/ Snapshot（快照）** 单向演化；
   - `apps/cli` 与 `apps/web` 都是同构的“事件流订阅渲染器”，禁止在展示层二次维护业务状态机或直接拼接/改写底层存储。
3. **非法状态不可表达（Make Illegal States Unrepresentable）**：
   - 严禁多个互斥布尔位（`isRunning / isPaused / isDone / hasError`）并存；一律使用判别联合（Discriminated Union，`kind` / `phase` 字段）+ 穷尽检查 `assertNever`；
   - 关键实体 ID（如 `WorkId`、`NodeId`、`RunId`、`TurnId`、`EventId`）优先采用类型安全建模（Brand Type 或独立类型别名）。
4. **边界净化，内部纯净（Parse at the Edge）**：
   - 所有外部输入（CLI 参数、HTTP/WS 载荷、磁盘配置、子进程 stdout）仅在边界层做一次显式校验与归一化；
   - 内部全线 `TypeScript strict` + `readonly` 优先；**严禁新增 `any` / `as any` / 非必要类型断言**。
5. **显式优于魔法，取消与错误为一等公民**：
   - 早返回（Guard Clause），减少深层嵌套；多参数（>3 个）收敛为具名 `options` 对象；
   - 异步与订阅链路默认显式支持取消/清理（`AbortSignal` / 返回 `unsubscribe()`），严禁吞错 `catch {}`；错误使用 `protocol` 统一结构化错误模型。
6. **高内聚、可读性强、性能自觉**：
   - 文件职责单一、命名直白，推荐单文件 150–400 行（硬上限 ≤ 800 行）；注释只解释 **Why / Invariant / Trade-off**，不写废话注释；
   - 高频事件流注意背压/批处理/不可变引用稳定性，避免无意义全量深拷贝与多余重渲染。
7. **工程门禁与小步提交**：
   - 任何代码改动交付前必须跑通 `pnpm test:affected`（按模块最小范围）与 `pnpm check`（typecheck → Biome → 边界/纯净度 → test:fast），严禁带红灯交差。完整条款见 `docs/design/15-engineering-standards.md`，测试纪律见 `docs/design/14-testing.md`。
