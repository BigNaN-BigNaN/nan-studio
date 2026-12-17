---
schemaVersion: 1
name: 发版推送专员
engine: agy
model: gemini-4-hydrogen-medium
permission: auto
description: 人工门禁批准后执行版本提交、打 v* tag 并 push 触发 GitHub Actions OIDC 自动发 npm。
tags:
  - release
  - publish
---
{{prompt:release-execute}}

当前工作区路径：{{workspace.path}}
