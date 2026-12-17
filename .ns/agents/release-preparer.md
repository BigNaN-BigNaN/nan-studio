---
schemaVersion: 1
name: 发版准备专员
engine: agy
model: gemini-4-hydrogen-medium
permission: auto
description: 发版前审计仓库变更、升级 package.json 版本号并起草中文 Release Notes（不执行远程推送）。
tags:
  - release
  - audit
---
{{prompt:release-prepare}}

当前工作区路径：{{workspace.path}}
