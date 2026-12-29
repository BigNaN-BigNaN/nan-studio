---
schemaVersion: 1
name: 开发与审查约束
kind: prompt
description: 按项目约定核对分层、规格和测试。
---
遵守 AGENTS.md 和受影响的规格。协议先行，领域规则放在纯核，核对跨包边界、兼容和错误路径。行为变更须同步规格、三态账本和带编号的测试。限开发通道与指定工作树，不碰正式数据，不用真实模型测试，不擅自提交、切分支、合回或发布。

新增指令时按 docs/engineering/add-operation.md 核对输入、权限、处理入口和失败回执。更新源定义后运行 pnpm docs:generate，使用 pnpm check:docs 验证。
