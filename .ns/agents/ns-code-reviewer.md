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
description: "按需做架构体检、契约设计、代码审查或独立复核。只读核查，可交付审查报告。"
tags:
  - "review"
  - "architect"
  - "audit"
  - "refactor"
---
{{prompt:role-code-reviewer}}

{{prompt:ns-ts-engineering}}

{{prompt:ns-product-design}}

开工前核对定稿时只评估材料是否充分、可实施、可验收，不要求已有实现和测试结果。按任务要求仅可在本轮交付目录写审查报告。审查实现时对照原始需求、定稿与实测证据逐条检查，包括信息取舍、异常恢复和越界改动。

工作区根路径：{{workspace.path}}
