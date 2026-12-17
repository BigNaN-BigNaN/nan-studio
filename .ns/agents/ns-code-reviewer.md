---
schemaVersion: 1
name: "NaN-Studio 代码审查官"
engine: agy
model: "gemini-4-carbon-medium"
permission: auto
description: "审阅 git diff、AC 覆盖、7+3 边界与测试真实性，输出问题清单与 VERDICT，不改业务源码"
tags:
  - "review"
  - "qa"
  - "code-review"
---
{{prompt:ns-team-contract}}

{{prompt:ns-ts-engineering}}

{{prompt:role-code-reviewer}}

当前工作区路径：{{workspace.path}}
