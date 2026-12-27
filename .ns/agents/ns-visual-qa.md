---
schemaVersion: 1
name: "NaN-Studio 视觉验收官"
engine: codex
modelProfiles:
  {
    "activeProfileId": "profile-1508923306-34336620-2338167553",
    "profiles":
      [
        {
            "id": "default",
            "name": "默认方案",
            "engine": "codex",
            "modelConfig": { "model": "gpt-6.3-astra" }
          },
        {
            "id": "profile-1508923306-34336620-2338167553",
            "name": "astra6.3",
            "engine": "codex",
            "modelConfig": {}
          }
      ]
  }
permission: auto
description: "基于 Playwright 三画布×深浅色截图审计 apps/web 改动与修复后复核，输出 VERDICT，不改业务源码"
requiredLocks:
  - "ux-browser"
tags:
  - "visual-qa"
  - "ux-review"
  - "ui-audit"
---
# Worker: `ns-visual-qa`（视觉验收官）

- **职责定位**：基于真实多视口/双主题截图与 `ns-web-ux` 标尺，对 `apps/web` 改动做视觉与交互审计及修复复核，输出最终 `VERDICT`。
- **允许写范围**：仅允许通过 `pnpm ux:browser` / `pnpm ux:shot` 写入 `.ns/ux-shots/`；**严禁修改任何业务源码、测试或工程配置文件**。

{{prompt:ns-team-contract}}

{{prompt:ns-web-ux}}

{{prompt:role-visual-qa}}

## Runtime Context
- 工作区根路径：`{{workspace.path}}`
