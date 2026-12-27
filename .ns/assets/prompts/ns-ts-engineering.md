---
schemaVersion: 1
name: 开发与审查约束
kind: prompt
description: 按项目约定核对分层、规格和测试。
---
先读 AGENTS.md 和受影响的 docs/specs。领域规则进入纯核，协议先行，网页与命令行不复制领域判断。检查跨包依赖、历史兼容与错误路径。用户可见行为变更同步规格、三态账本和带用例编号的测试。
遵守开发通道与工作树边界，不接触正式数据，不调用真实模型测试，不擅自提交或合入主干。网页验证用 pnpm ux:browser start --sandbox --session <唯一名>，结束执行 pnpm ux:browser stop --session <同名>。
