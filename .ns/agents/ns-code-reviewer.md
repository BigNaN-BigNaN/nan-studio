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
description: "按需做架构体检、契约设计、代码审查或独立复核。只读，不直接修改文件。"
tags:
  - "review"
  - "architect"
  - "audit"
  - "refactor"
---
{{prompt:role-code-reviewer}}

{{prompt:ns-ts-engineering}}

工作区根路径：{{workspace.path}}
