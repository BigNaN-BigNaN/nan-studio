# NaN-Studio 文档索引与契约规范

本目录纳入 Git 版本管理，是产品需求契约与工程纪律的唯一事实源（SSOT）。
历史设计草稿与阶段报告已归档至本机 `docs_old/`（不入 Git）。

## 一、目录结构

- `docs/specs/` — **产品需求与全场景行为契约**（8 个正交模块，纯需求原始形态，**零代码**，与代码现状强绑定）
- `docs/engineering/` — **工程纪律与运维手册**（7+3 边界、验收 DoD、本地自举手册、协议变更登记）

---

## 二、需求规格文档（`docs/specs/`）五段标准结构与铁律

为确保文档既保持**纯需求无代码腐烂**，又能**100% 诚实匹配代码现状**并直接驱动 `.ns/` 自举迭代，所有 `docs/specs/NN-*.md` 必须严格遵循以下规则（由 `pnpm check:specs` 在 `pnpm check` 中自动强制校验）：

1. **纯需求原始形态，严禁带代码**：
   - 正文与表格严禁出现代码块（仅允许 `mermaid` 状态图/流程图）、源码路径、源码文件名、类名、函数名、接口类型语法或内部模块名；
   - 统一使用产品与用户视角的中文业务语言（例如统一称「规划」，禁用历史遗留词「Case / 案件」）。
2. **五段固定结构**：
   - **第 1 段：核心概念与顶层安全底线**（任何迭代不可违背的不变量）；
   - **第 2 段：业务状态全枚举与状态流转图**（必须包含至少 1 张 `mermaid` 状态机或流转图，暴露全部跃迁与终态）；
   - **第 3 段：模式 / 配置组合矩阵**（穷举策略开关交叉组合，拒绝只写单一默认配置）；
   - **第 4 段：全 Case 行为契约表**（全局唯一加粗编号，如 `**GIT-L04**`），固定包含：
     `Case ID` | `前置状态与触发条件` | `系统预期行为与后置状态` | `Web / CLI 可观察表现` | `允许操作 vs 禁止操作` | `代码对齐状态`
   - **第 5 段：现状偏差与待建账本**（双向绑定正文所有非 `✅ 已对齐` 的条目）。
3. **代码对齐三态标记（严禁虚标）**：
   - `✅ 已对齐`：当前仓库代码真实行为与本条完全一致（回归底线，不可改坏；不得残留在文末偏差账本中）。
   - `⚠️ 现状偏差`：当前代码实现存在缺口、状态错配或体验死胡同（**必须**在文末《现状偏差与待建账本》写明「当前实际表现 → 目标契约」，作为自举修复任务源；修复落地后同步翻转为 `✅ 已对齐` 并移出账本）。
   - `📋 规划待建`：已拍板定稿、尚未排期开发的新需求（**必须**登记在文末账本；未改状态前测试不得声称已验收该 Case ID）。
4. **自举与测试双向锚定**：
   - `tests/impact-map.json` 将每个源码模块映射到对应 `docs/specs/NN-*.md`；
   - 自动化测试标题可通过 `[CASE-ID]`（如 `[GIT-L04]`）锚定具体需求条目，`pnpm check:specs` 自动拦截悬空或状态矛盾的引用；
   - `.ns/` 自举流中，`ns-product` 按 `Case ID` 输出变更清单，`ns-core-dev` / `ns-web-dev` 在同分支同步更新 `docs/specs/`，`ns-code-reviewer` 对未同步文档的行为变更直接执行 `VERDICT: REJECT`。

---

## 三、产品需求模块清单（`docs/specs/`）

| 序号 | Case 前缀 | 模块名称 | 文档路径 | 状态 | 覆盖范围 |
| --- | --- | --- | --- | --- | --- |
| 01 | `WS-*` | 工作区与资产管理 | [01-workspace-and-assets.md](./specs/01-workspace-and-assets.md) | 生效 | 工作区初始化（`.ns`）、单仓/多仓/非 Git 识别、配置层级、三层资产（内置/全局/工作区）覆盖与外部 CLI 同步 |
| 02 | `CHAT-*` | 智能体中心与单聊 | [02-agents-and-chat.md](./specs/02-agents-and-chat.md) | 生效 | 智能体名册、四引擎接入与模型切换、单聊全生命周期（流式、图片附件、工具审批、中断/重试/重启恢复） |
| 03 | `WORK-*` | 蓝图与工作流编排 | [03-flow-and-work.md](./specs/03-flow-and-work.md) | 生效 | 蓝图/轻度流编排、工作生命周期、多阶段 `cowork/auto` 往返与裁决路由、审批门禁排版、节点重跑与交付物 |
| 04 | `PLAN-*` | 规划与黑板画布交互 | [04-plan-and-canvas.md](./specs/04-plan-and-canvas.md) | 生效 | 规划生命周期、规划助理会话归属、AI 提议审批、黑板工作台交互（`Q/W/E`、涂鸦撤回、便签与可折叠 `Area`、多选交助理、双击进工位、零遮挡） |
| 05 | `GIT-*` | 规划 × 工作 × Git 隔离与合入 | [05-git-isolation-and-landing.md](./specs/05-git-isolation-and-landing.md) | 生效 | 4 种工作区隔离策略、3×2 规划隔离矩阵、脏工作区处理、同步、串行合入队列、冲突态 vs 阻塞态分界、AI 一键解冲突、语义化提交、中止与孤儿清理 |
| 06 | `WEB-*` | Web 驾驶舱与访问鉴权 | [06-web-shell-and-auth.md](./specs/06-web-shell-and-auth.md) | 生效 | 简体中文驾驶舱与全局导航、本机免登、远端/隧道令牌鉴权（24 小时多设备复用）、断线重连与多端实时同步 |
| 07 | `REL-*` | 通道隔离、发布与自更新 | [07-channels-and-release.md](./specs/07-channels-and-release.md) | 生效 | `prod`/`dev`/`test` 三通道严格隔离、服务启停与健康检查、单包构建、生产自更新检测与发布流水线边界 |
| 08 | `FED-*` | 联邦与远程工作区 | [08-federation-and-remote.md](./specs/08-federation-and-remote.md) | 生效 | 默认单机零联邦壳红线、远端节点接入与认证、跨机工作区挂载与产物回传 |

---

## 四、工程规范与运维手册（`docs/engineering/`）

从[工程手册索引](./engineering/README.md)按任务进入九篇架构说明、[测试指南](./engineering/14-testing.md)、[架构决策](./engineering/adr/README.md)与[发布](./engineering/runbooks/release.md)、[排障](./engineering/runbooks/troubleshooting.md)、[恢复](./engineering/runbooks/data-recovery.md)手册。

- 工程标准与 7+3 边界：[15-engineering-standards.md](./engineering/15-engineering-standards.md)
- 合并 DoD 与诚实验收：[23-reliability-and-iteration.md](./engineering/23-reliability-and-iteration.md)
- 本地 Dogfood 自举手册：[dogfood-self-host.md](./engineering/runbooks/dogfood-self-host.md)
- 协议变更登记：[protocol.md](./engineering/changelog/protocol.md)
