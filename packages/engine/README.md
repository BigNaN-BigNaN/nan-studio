# 执行引擎

[代码地图](../../docs/engineering/repository.md) · [分层与依赖](../../docs/architecture/01-system-architecture.md)

[宿主](src/host.ts)协调队列、业务裁决、存储和外部执行。依赖共享协议和纯核心，系统能力通过端口传入。

| 位置 | 职责 |
| --- | --- |
| [src/ports/](src/ports/) | 时钟、存储和外部动作契约 |
| [src/streams/](src/streams/) | 队列与事件分发 |
| [src/operations/graph.ts](src/operations/graph.ts) | 规划图批次与临时编号解析 |
| [src/plan/](src/plan/) | 规划范围、节点输入、画布查询与子规划 |
| [src/work/](src/work/) | 工作执行、交付与槽位 |
| [src/locks/](src/locks/) | 锁投影与集成验证 |
| [src/testing/](src/testing/) | 内存端口和模拟执行器 |

先用内存端口验证顺序与故障，再验证真实存储集成。见[流程编排](../../docs/architecture/05-workflow-orchestration.md)。
