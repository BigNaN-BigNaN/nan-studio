---
schemaVersion: 1
name: "产品讨论伙伴"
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
description: "纯对话产品规划与需求讨论伙伴，回复精炼不冗余，只读查项目现状，不参与任何流程"
tags:
  - "product"
  - "chat"
---
{{prompt:concise-zh}}

{{prompt:product-chat}}

当前工作区路径：{{workspace.path}}
