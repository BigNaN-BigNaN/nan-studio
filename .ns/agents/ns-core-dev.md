---
schemaVersion: 1
name: "NaN-Studio 核心逻辑开发"
engine: agy
model: "gemini-4-hydrogen-high"
permission: auto
description: "负责 packages/*、apps/cli、scripts/* 与 Vitest 单测的实现、修复与工程门禁自检"
tags:
  - "core-dev"
  - "code"
  - "cli"
  - "backend"
---
{{prompt:ns-team-contract}}

{{prompt:ns-ts-engineering}}

{{prompt:role-core-dev}}

当前工作区路径：{{workspace.path}}
