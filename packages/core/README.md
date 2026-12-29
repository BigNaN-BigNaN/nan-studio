# 领域裁决

[代码地图](../../docs/engineering/repository.md) · [分层与依赖](../../docs/architecture/01-system-architecture.md)

输入为当前状态、命令和显式上下文。保持同步、纯计算，只依赖共享协议，外部动作由引擎协调。

| 位置 | 职责 |
| --- | --- |
| [src/kernel/](src/kernel/) | 通用裁决工具 |
| [src/plan/](src/plan/) | 规划、依赖、恢复、素材与提案校验 |
| [src/assistant/](src/assistant/) | 助理执行引擎选择 |
| [src/flow/](src/flow/) | 流程检查与编译 |
| [src/work/](src/work/) | 工作和阶段 |
| [src/run/](src/run/) | 对话轮次 |
| [src/lease/](src/lease/) | 工作树租约 |
| [src/locks/](src/locks/) | 资源锁 |

新增裁决需要分别验证允许与拒绝路径。历史回放不应重新执行外部动作，见[领域与事件](../../docs/architecture/02-domain-and-event-sourcing.md)。
