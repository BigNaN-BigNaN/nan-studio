# NaN-Studio 工程手册

[文档总索引](../README.md) · [Web 使用指南](../web.md) · [仓库约定](../../AGENTS.md) · [需求契约](../specs/)

从需求编号找到可观察行为，再沿本页定位实现与验证入口。架构章节记录仓库现状，章节编号独立于需求编号。文中源码路径默认从仓库根开始，局部相对路径在相应章节说明。

## 按任务查找

| 当前任务 | 先读 | 交叉检查 |
| --- | --- | --- |
| 新增包依赖或服务能力 | [01 系统分层与服务装配](architecture/01-system-architecture.md) | [15 工程规范](15-engineering-standards.md) |
| 新增命令、事件或跨流动作 | [02 领域决策与事件流](architecture/02-domain-and-event-sourcing.md) | [决策记录](adr/README.md) |
| 修改数据库、历史读取或重启恢复 | [03 持久化与恢复](architecture/03-persistence-and-recovery.md) | [协议变更登记](changelog/protocol.md) |
| 接入模型、工具与会话 | [04 引擎适配](architecture/04-engine-adapters.md) | [智能体与单聊](../specs/02-agents-and-chat.md) |
| 调整阶段、退回或规划派发 | [05 工作流编排](architecture/05-workflow-orchestration.md) | [蓝图与工作](../specs/03-flow-and-work.md) |
| 调整工作树、合入或清理 | [06 Git 隔离](architecture/06-git-isolation.md) | [隔离与合入](../specs/05-git-isolation-and-landing.md) |
| 调整任务侧栏、引擎用量、画布或标注 | [07 Web 数据流与画布](architecture/07-web-architecture.md) | [规划与画布](../specs/04-plan-and-canvas.md) |
| 排查登录、断线或节点通信 | [08 传输与鉴权](architecture/08-communication-and-auth.md) | [Web](../specs/06-web-shell-and-auth.md) · [联邦](../specs/08-federation-and-remote.md) |
| 维护项目配置与工具同步 | [09 配置与资产](architecture/09-configuration-and-assets.md) | [工作区与资产](../specs/01-workspace-and-assets.md) |
| 无网页建图、运行规划、接入 MCP | [指令使用与权限](runbooks/headless-operations.md) | [协议变更](changelog/protocol.md) |
| 评估无网页运行、外部指令与 MCP 接入 | [10 无网页运行与外部指令驱动审查](architecture/10-headless-control.md) | [领域决策与事件流](architecture/02-domain-and-event-sourcing.md) · [传输与鉴权](architecture/08-communication-and-auth.md) |
| 规划指令分包、工具组合与授权边界 | [0002 外部指令的模块划分与工具包](adr/0002-command-modules.md) | [现有指令清单](architecture/10-headless-control.md#指令清单) |

## 开发与运维

- 开发前读 [15 工程规范](15-engineering-standards.md)，按 [14 测试指南](14-testing.md)选择测试，交付前核对 [23 完成定义与诚实验收](23-reliability-and-iteration.md)。
- 本机开发按[自举手册](runbooks/dogfood-self-host.md)启动。运行异常查看[服务排障](runbooks/troubleshooting.md)，涉及数据损坏先读[备份与恢复](runbooks/data-recovery.md)。
- 发版前对照[单包构建与发布](runbooks/release.md)和[通道契约](../specs/07-channels-and-release.md)。本地检查不授权发布。

## 维护约定

| 发生变化 | 同步位置 |
| --- | --- |
| 用户能观察到的行为、状态或允许操作 | 更新 `docs/specs/` 对应条目、偏差账本和测试 |
| 实现入口、持久化顺序或故障窗口 | 更新 `architecture/` 对应章节，保留测试路径与已知限制 |
| 重要边界取舍 | 在 `adr/` 记录备选方案、影响和重新评估条件 |
| 协议或结构版本 | 在 `changelog/protocol.md` 追加记录并准备兼容样本 |
| 操作步骤、命令或故障处置 | 更新 `runbooks/`，明确适用通道、预期结果与停止条件 |

架构文件使用两位序号和小写连字符主题，操作手册按任务命名。保留已有 14、15、23 规范编号。行为偏差引用需求编号，避免两处账本分别维护同一状态。
