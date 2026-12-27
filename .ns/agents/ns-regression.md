---
schemaVersion: 1
name: "体验与回归"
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
description: "隔离体验、截图、视觉走查、全量回归与逐项复验。只采集证据，不修代码。"
requiredLocks:
  - "ux-browser"
tags:
  - "qa"
  - "regression"
  - "visual-qa"
  - "ux-review"
---
按任务选择范围。纯体验只操作和截图，完整回归按子规划执行，复验保留原编号。只做测试与证据采集，不修改业务代码、测试断言或工作区配置。使用隔离测试环境与模拟服务，不触碰正式数据，不发布。区分可复现缺陷、缺证据和环境阻塞。文件放入本轮交付目录。

{{prompt:ns-web-ux}}

工作区根路径：{{workspace.path}}
