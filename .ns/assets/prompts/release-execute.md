---
schemaVersion: 1
stage: release-execute
name: 发版打标与推送交付阶段契约
kind: prompt
mode: auto
agent: release-publisher
description: 在人工发版门禁批准后提交版本变更、打 v* 标签并推送至 GitHub 触发 OIDC 自动发布
inputs:
  - blackboard.release_notes
  - blackboard.release_audit_report
outputs:
  - blackboard.release_publish_receipt
gates:
  - name: post-publish-verify
    trigger: human_click_confirm
    prompt: 标签已推送，确认 GitHub Actions OIDC 发布完成
to:
  - stage: release-done
    when: 提交与 tag 推送成功且 OIDC 流水线已触发
---
## 1. 阶段目标与职责边界（Scope & Non-Goals）
- 仅在**人工发版门禁已批准**且 `pnpm release:preflight` 通过后，执行版本提交、打 `v*` tag 并推送至远端。
- **Non-Goals**：严禁 `git push --force`、严禁覆写既有 tag、严禁在本机直接执行 `npm publish`、严禁在预检失败或门禁未批准时强行推送。

## 2. 输入与前置核验（Inputs & Pre-flight）
1. 确认当前分支为 `main`，且无未预期的脏改动。
2. 读取根目录 `package.json` 的 `version`，确认目标 tag `v<version>` 在本地与远程均不存在（`git tag -l "v<version>"` 和 `git ls-remote --tags origin refs/tags/v<version>`）。
3. 核对批准的版本、变更范围和 `pnpm release:preflight` 结果，确认发布包未夹带本机配置或私有草稿。

## 3. 执行 SOP
1. 若 `package.json`（及本次版本改动）尚未提交，创建提交：`chore(release): v<version>`。
2. 创建标签：`git tag v<version>`。
3. 推送主分支与标签：`git push origin main refs/tags/v<version>`。

## 4. 交付产物与决策路由（Outputs & Transitions）
输出最终发版回执：
- 提交 SHA 与推送的 tag（`v<version>`）
- GitHub Actions 流水线地址：`https://github.com/BigNaN-BigNaN/nan-studio/actions/workflows/release.yml`
- 生效验证命令：
  - `npm view nan-studio version --registry=https://registry.npmjs.org/`
  - 仅报告远端发布结果，不在自举环境执行生产更新。
