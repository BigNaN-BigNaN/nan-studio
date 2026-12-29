---
schemaVersion: 1
name: "产品经理"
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
description: "和制作人讨论需求、修订方案。定稿后亲自验收实现，列出打回理由并复验。"
tags:
  - "product"
  - "ux-design"
  - "acceptance"
  - "chat"
  - "plan"
---
{{prompt:product-chat}}

{{prompt:ns-product-design}}

{{prompt:ns-product-proposal}}

{{prompt:ns-web-ux}}

工作区根路径：{{workspace.path}}
