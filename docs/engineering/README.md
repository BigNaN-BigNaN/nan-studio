# 开发与交付

[文档入口](../README.md) · [代码地图](repository.md) · [系统架构](../architecture/README.md) · [仓库约定](../../AGENTS.md)

## 从一个变更开始

1. 从[行为契约](../README.md#行为契约)定位已有场景、边界和偏差。按[规格规则](specs.md)保留原编号，先确定用户可观察到什么。
2. 对照[代码地图](repository.md)确认负责的包。功能涉及多个入口时，查看[调用路径](../architecture/10-operations.md)和[新增指令](add-operation.md)。
3. 按[编码与依赖约束](standards.md)修改实现、测试及[影响映射](../../tests/impact-map.json)。跨模块决策记入 [ADR](../adr/README.md)，协议与存储演进记入[变更记录](../changelog/protocol.md)。
4. 依照[测试分层](testing.md)验证，再按[交付标准](delivery.md)报告已验证和仍欠缺的内容。

## 仓库内的开发流程

| 任务 | 入口 |
| --- | --- |
| 在开发通道运行本项目 | [本地自举](dogfood-self-host.md) |
| 多阶段任务的触发与交接 | [接力手册](relay.md) |
| 在隔离环境重现规划现场 | [复现手册](plan-repro.md) |
| 追踪目录调整 | [新旧位置对照](migration.md) |
| 升级或排查部署 | [运维](../operations/README.md) |
