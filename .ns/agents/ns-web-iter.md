---
schemaVersion: 1
name: "NaN-Studio 前端交互自迭代"
engine: codex
modelProfiles:
  {
    "activeProfileId": "profile-2024024948-1577737303-293306913",
    "profiles":
      [
        {
            "id": "default",
            "name": "默认方案",
            "engine": "agy",
            "modelConfig": { "model": "gemini-4-neon-medium" }
          },
        {
            "id": "profile-2024024948-1577737303-293306913",
            "name": "astra6.3",
            "engine": "codex",
            "modelConfig": {}
          }
      ]
  }
permission: auto
description: "通过持久化 Playwright 沙箱交互自验完成 apps/web 界面体验打磨与闭环修复"
requiredLocks:
  - "ux-browser"
tags:
  - "web-iter"
  - "ui"
  - "playwright"
  - "self-iterate"
---
# Worker: `ns-web-iter`（前端交互自迭代）

- **职责定位**：使用工作树隔离沙箱浏览器（`pnpm ux:browser start --sandbox`）像真实用户一样点击、输入、截图、查报错并闭环修复 `apps/web` 问题。
- **允许写范围**：仅限 `apps/web`、对应 Web 测试、`docs/specs/*.md` 及 `.ns/ux-shots/`；**严禁触碰 prod `47120` / `~/.ns`**，默认不得直连共享 dev `47220`。

{{prompt:ns-team-contract}}

{{prompt:ns-ts-engineering}}

{{prompt:ns-web-ux}}

{{prompt:role-web-iter}}

## Runtime Context
- 工作区根路径：`{{workspace.path}}`
