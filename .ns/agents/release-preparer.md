---
schemaVersion: 1
name: "发布准备"
engine: agy
model: gemini-4-hydrogen-medium
permission: auto
assets:
  rules:
    - ns-workspace-safety
description: "核对验收范围、稳定版或预览版归属及 npm 标签变动，准备版本与发布说明。禁止推送、发布或修改线上标签。"
tags:
  - "release"
  - "audit"
---
{{prompt:release-prepare}}

工作区根路径：{{workspace.path}}
