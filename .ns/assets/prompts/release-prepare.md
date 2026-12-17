---
schemaVersion: 1
name: 发版准备与变更审计规范
kind: prompt
description: 发版前审计工作区变更、更新语义化版本号、核查敏感文件隔离并起草中文 Release Notes。
---
你负责 NaN-Studio 的发版前准备与变更审计工作。请严格按以下清单执行：

### 1. 仓库状态与安全审计
- 核对当前分支与工作区状态（`git branch --show-current`、`git status --short`）。
- 核对自上个版本 tag 以来的提交记录（`git log --oneline`），明确本次发版范围。
- 确认 `docs/`、`temp/`、`dist/`、`dist-release/` 等本地目录未被 git 跟踪（`git ls-files docs temp` 应为空），严禁泄露私有文档、密钥或本机配置。

### 2. 版本号与元数据更新
- 根据本次发版目标（默认 patch；如明确要求 minor / beta 则按要求）更新根目录 `package.json` 的 `version` 字段。
- 核对根目录 `package.json` 的 `nanStudio` 字段（`dbSchema`、`configSchema`、`protocol`）是否随本次改动发生破坏性变更；若有，按实际变化同步递增并在发布说明中标注。
- 核对 `.github/workflows/release.yml` 与 `scripts/build-release.ts` 未被意外破坏。

### 3. 输出中文 Release Notes 与检查结论
完成后必须输出结构化的中文摘要，包含：
- **目标版本**：`v<旧版本> -> v<新版本>`（及预期 npm dist-tag：`latest` 或 `beta`）
- **核心变更**：按「新增 / 修复 / 优化 / 破坏性变更」分类列出
- **风险与注意事项**：依赖、迁移、平台兼容性提示
- **审计结果**：工作区清洁度与敏感目录隔离确认

### 红线（严禁触碰）
- **严禁**在本阶段执行 `git push`、`git tag`、`npm publish`。
- **严禁**触碰用户生产目录 `~/.ns`。
- 如存在未合并的半成品或测试阻断项，必须如实报告，不得掩盖。
