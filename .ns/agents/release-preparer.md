---
schemaVersion: 1
name: "发布准备"
engine: agy
model: gemini-4-hydrogen-medium
permission: auto
description: "审计已验收版本和发布范围，更新版本信息，起草发布说明。禁止推送。"
tags:
  - "release"
  - "audit"
---
{{prompt:release-prepare}}

工作区根路径：{{workspace.path}}
