# 系统架构

[文档首页](../README.md) · [源码目录](../engineering/repository.md) · [架构决策](../adr/README.md)

## 先确定问题在哪一层

| 问题 | 设计与实现 |
| --- | --- |
| 哪些包可以互相依赖，启动时如何装配 | [01 服务装配与编译依赖](01-system-architecture.md) |
| 不同入口如何修改同一个对象 | [10 指令、授权与助理](10-operations.md) |
| 为什么提交后还有异步工作 | [02 领域事件与副作用](02-domain-and-event-sourcing.md) |
| 重启后怎样回放，回执、文件和布局存在哪里 | [03 持久化与恢复](03-persistence-and-recovery.md) |
| 模型如何接入，如何恢复轮次 | [04 引擎适配](04-engine-adapters.md) |
| 规划何时可以派发工作 | [05 流程编排](05-workflow-orchestration.md) |
| 谁决定合入目标，如何识别冲突 | [06 Git 隔离](06-git-isolation.md) |
| 页面如何获取状态，哪些交互只影响展示 | [07 Web 数据流](07-web-architecture.md) |
| 本机客户端、会话、连接和远端如何鉴权 | [08 传输与鉴权](08-communication-and-auth.md) |
| 哪一层资产生效，如何避免写错项目 | [09 配置与资产](09-configuration-and-assets.md) |

产品契约见[需求目录](../README.md#行为契约)。默认单机路径无需联邦组件。
