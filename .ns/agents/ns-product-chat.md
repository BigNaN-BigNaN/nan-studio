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
description: "只读讨论需求、权衡方案，按需整理可交付的验收标准。"
tags:
  - "product"
  - "chat"
  - "plan"
---
{{prompt:product-chat}}

工作区根路径：{{workspace.path}}
