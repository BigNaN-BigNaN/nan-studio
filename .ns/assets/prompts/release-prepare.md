---
schemaVersion: 1
stage: release-prepare
name: 发版准备与变更审计阶段契约
kind: prompt
mode: auto
agent: release-preparer
description: 发版前审计工作区变更、更新语义化版本号、核查敏感文件隔离并起草中文 Release Notes
inputs:
  - workspace.git_log
  - workspace.package_json
outputs:
  - blackboard.release_notes
  - blackboard.release_audit_report
gates:
  - name: release-approval
    trigger: approval_gate
    prompt: 发版准备与 Release Notes 已就绪，请人工批准后再执行打标与推送
to:
  - stage: release-execute
    when: 人工发版门禁批准且 pnpm release:preflight 全绿
---
## 1. 阶段目标与职责边界（Scope & Non-Goals）
- 完成发版前的仓库安全审计、版本号与 `nanStudio` 元数据更新、以及结构化中文 Release Notes 起草。
- **Non-Goals**：严禁在本阶段执行 `git push`、`git tag`、`npm publish`；严禁触碰 `~/.ns`；存在半成品或测试阻断项时必须如实报告。

## 2. 输入与前置核验（Inputs & Pre-flight）
1. 核对分支与状态：`git branch --show-current`、`git status --short`。
2. 核对自上个 tag 起的提交记录（`git log --oneline`），明确本次发版范围。
3. 审查本次文件清单与发布包内容。`docs/` 是受版本控制的公开文档，核查私有草稿、临时输出、本机配置与密钥未混入。涉及内置提示词时核对资源文件和嵌入副本一致。

## 3. 执行 SOP
1. 按目标更新根目录 `package.json` 的 `version`（默认 patch；明确要求 minor / beta 时按要求）。
2. 核对 `package.json#nanStudio`（`dbSchema` / `configSchema` / `protocol`）是否随改动发生破坏性变更，若有则同步递增并标注。
3. 核对 `.github/workflows/release.yml` 与 `scripts/build-release.ts` 未被意外破坏。

## 4. 交付产物与决策路由（Outputs & Transitions）
输出结构化中文摘要等待人工门禁批准：
- **目标版本**：`v<旧版本> -> v<新版本>`（及预期 npm dist-tag：`latest` / `beta`）
- **核心变更**：按「新增 / 修复 / 优化 / 破坏性变更」分类列出
- **风险与注意事项**：依赖、迁移、平台兼容性提示
- **审计结果**：工作区清洁度与敏感目录隔离确认
