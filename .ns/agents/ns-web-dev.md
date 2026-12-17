---
schemaVersion: 1
name: "NaN-Studio Web UI 开发"
engine: agy
model: "gemini-4-hydrogen-medium"
permission: auto
description: "负责 apps/web 纯协议展示层、简体中文交互实现与视觉修复，并执行截图自检"
tags:
  - "web-dev"
  - "ui"
  - "frontend"
  - "react"
---
{{prompt:ns-team-contract}}

{{prompt:ns-ts-engineering}}

{{prompt:ns-web-ux}}

{{prompt:role-web-dev}}

当前工作区路径：{{workspace.path}}
