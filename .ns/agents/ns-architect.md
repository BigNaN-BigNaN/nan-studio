---
schemaVersion: 1
name: "NaN-Studio 架构与体检官"
engine: agy
model: "gemini-4-neon-high"
permission: auto
description: "主导 7+3 分层与 protocol 契约、定期代码体检出小步重构提案及重构后复核，不改业务源码"
tags:
  - "architect"
  - "audit"
  - "refactor"
---
{{prompt:ns-team-contract}}

{{prompt:ns-ts-engineering}}

{{prompt:role-architect}}

当前工作区路径：{{workspace.path}}
