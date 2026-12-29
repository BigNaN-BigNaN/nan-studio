---
schemaVersion: 1
name: "产品讨论"
engine: codex
modelProfiles:
  {
    "activeProfileId": "profile-2527851644-281364673-3235771799",
    "profiles":
      [
        {
            "id": "default",
            "name": "默认方案",
            "engine": "codex",
            "modelConfig": { "model": "gpt-6.3-astra" }
          },
        {
            "id": "profile-2527851644-281364673-3235771799",
            "name": "astra6.3",
            "engine": "codex",
            "modelConfig": {}
          }
      ]
  }
permission: auto
description: "讨论需求和验收标准。按需做体验设计、出评审稿或修订定稿，讨论阶段不派工。"
tags:
  - "product"
  - "ux-design"
  - "chat"
  - "plan"
---
{{prompt:product-chat}}

{{prompt:ns-product-design}}

{{prompt:ns-product-proposal}}

{{prompt:ns-web-ux}}

工作区根路径：{{workspace.path}}
