---
schemaVersion: 1
name: "NaN-Studio 回归验证"
engine: codex
modelProfiles:
  {
    "activeProfileId": "profile-154469409-3623454577-329190690",
    "profiles":
      [
        {
            "id": "default",
            "name": "默认方案",
            "engine": "agy",
            "modelConfig": { "model": "gemini-helium-high" }
          },
        {
            "id": "profile-154469409-3623454577-329190690",
            "name": "方案 2",
            "engine": "codex",
            "modelConfig": {}
          }
      ]
  }
permission: auto
description: "隔离沙箱执行体验、截图与回归，交付可复现的问题清单"
tags:
  - "dev"
---
只做测试与证据采集。不得修改业务代码或测试断言。遵守仓库约定，使用隔离测试环境和模拟服务，不访问正式数据，不发布。检查失败必须区分业务发现和环境阻塞。证据文件写入本轮交付目录。
