# 模型引擎接入与轮次执行

[工程索引](../engineering/README.md) · [测试指南](../engineering/testing.md) · 相关契约 [01](../specs/01-workspace-and-assets.md) / [02](../specs/02-agents-and-chat.md) / [03](../specs/03-flow-and-work.md)

排查助理输出时分两步。先检查引擎是否完整返回本轮结果，再查看[提案解析](../../packages/runtime/src/assistant/graph-operations.ts)和[领域校验](../../packages/core/src/plan/proposal-validation.ts)。模型生成了一条有效提案，仍要按当前规划的策略提交或等待确认。可提议的操作见[角色清单](../commands/roles.md)。

模型执行与工作编排分开。`packages/engine` 负责调度，外部 CLI 与原生工具循环在 `packages/runtime/src/engines/` 接入。下表使用该目录下的相对路径。

## 1. 入口与职责

| 文件 | 入口职责 | 变更时关注 |
| --- | --- | --- |
| `registry.ts` | `DefaultEngineRegistry` 组织可用驱动 | 引擎标识、能力与调用方选择一致 |
| `external/adapters.ts` | AGY、Cursor、CodeBuddy、Codex 的探测与启动参数 | 模型、权限、续聊和图片参数按工具分别验证 |
| `external/cli-manager.ts`、`external/cli-jobs.ts` | 管理安装、登录等交互作业 | 重复启动、取消及日志边界 |
| `external/driver.ts` | `ExternalCliDriver` 管理单次进程 | 工作目录、退出原因、超时、取消 |
| `stream-parser.ts` | `UnifiedStreamParser` 归一化外部输出 | 增量文本、工具事件、会话标识、用量 |
| `native-adapter.ts` | 对接独立的 `packages/native-loop` | 工具权限、审批等待和停止 |

## 2. 一轮执行

```mermaid
flowchart LR
  A[轮次请求] --> B{驱动}
  B -->|外部| C[准备图片和启动参数]
  C --> D[启动进程并解析流]
  B -->|原生| E[模型与工具循环]
  E --> F[归集帧及终态]
  D --> F
  F --> G[宿主回送轮次结果]
```

工作节点入口 `node-runner.ts` 优先使用指定工作目录。提示词由 `packages/runtime/src/assets/prompts/prompt-assembler.ts` 按新会话、续接、退回、重试组织。兼容会话可沿用原标识。引擎或工作目录改变时检查 `packages/core/src/run/decider.ts` 的重定向条件。涉及 `CHAT-E04` 时另查 `external/codex-models.ts`，分别验证登录状态与模型目录刷新。

## 3. 异常和验证

- 长时间无输出与总时长超限分别由空闲计时和硬时限处理。诊断前先确认是否在等待用户许可。
- 进程退出码为零时仍可能发生无界面权限拒绝且没有正文。驱动会检查这类空结果，测试应断言失败原因。
- 图片输入先看驱动能力和 `external/attachments.ts` 的准备结果。原生审批按请求关联，停止后不得沿用旧许可。

改动解析时使用 `tests/fixtures/engines/` 的脱敏样本。`tests/fakes/engines/` 提供外部替身，配合 `engines.int.test.ts` 验证两轮续接、授权失败、崩溃和中止。原生行为见 `packages/native-loop/src/loop.spec.test.ts`。自动化不接真实模型。
