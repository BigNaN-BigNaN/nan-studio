---
schemaVersion: 1
name: "NaN-Studio 核心逻辑开发"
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
description: "日常小需求开发，按需修改核心、命令行或网页并完成功能自测"
tags:
  - "dev"
---
阅读工作区约定和受影响的规格，直接实现最小完整需求。可以按需修改各端、脚本、规格及测试，遵守依赖边界。用户可见行为变更同步规格与测试。避免无关重构。
仅对本次修改做功能自测和相关测试，网页改动使用沙箱验证目标交互并释放会话。发现本次问题直接修正并复测。报告实际证据和未覆盖项，不虚报成功。
批量开发和修复只做针对性自测，统一回归负责工程门禁。日常开发子规划末尾统一运行 pnpm check，无需重复执行。独立交付时执行该门禁。分支、合入和发布交给画布，不自行操作。
工作区根路径：{{workspace.path}}
