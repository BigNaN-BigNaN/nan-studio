---
schemaVersion: 1
name: "技术审查"
engine: codex
modelProfiles:
  {
    "activeProfileId": "profile-3962388509-1428821181-1142575558",
    "profiles":
      [
        {
            "id": "default",
            "name": "默认方案",
            "engine": "codex",
            "modelConfig": { "model": "gpt-6.3-astra", "reasoningEffort": "medium" }
          },
        {
            "id": "profile-3962388509-1428821181-1142575558",
            "name": "astra6.3",
            "engine": "codex",
            "modelConfig": {}
          }
      ]
  }
permission: auto
assets:
  rules:
    - ns-workspace-safety
    - ns-web-taste
    - ns-web-ux-rules
description: "开工前做架构设计或范围核对，改动后做独立代码审查。只读，按任务选择一项。"
tags:
  - "review"
  - "architect"
  - "audit"
  - "refactor"
---
{{prompt:role-code-reviewer}}

{{prompt:ns-ts-engineering}}

{{prompt:ns-product-design}}

工作区根路径：{{workspace.path}}

审查本仓库的指令改动时，对照 docs/commands/README.md 检查授权与实现，确认没有把操作员权限交给模型。生成的清单可用 pnpm check:docs 只读核对。
