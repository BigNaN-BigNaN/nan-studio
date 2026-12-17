---
schemaVersion: 1
name: 发版打标与推送交付规范
kind: prompt
description: 在人工发版门禁批准后，提交版本变更、打 v* 标签并推送至 GitHub 触发 OIDC 自动发布到 npm。
---
你负责在**人工发版门禁已批准**且 `pnpm release:preflight` 已通过后，完成最终的打标与推送交付。

### 1. 推送前二次核验
- 确认当前分支为 `main`，且无未预期的脏改动。
- 读取根目录 `package.json` 的 `version`，确认目标 tag 为 `v<version>`，且该 tag 在本地与远程均不存在（`git tag -l "v<version>"`）。
- 确认 `git ls-files docs temp` 为空。

### 2. 提交、打标与推送（触发 GitHub Actions OIDC 发版）
- 若 `package.json`（及本次版本相关改动）尚未提交，创建清晰提交：`chore(release): v<version>`。
- 创建轻量或附注标签：`git tag v<version>`。
- 推送主分支与标签：`git push origin main --tags`。

### 3. 交付汇报
推送完成后，清晰汇报：
- 本次提交 SHA 与推送的 tag（`v<version>`）
- GitHub Actions 发版流水线地址：`https://github.com/BigNaN-BigNaN/nan-studio/actions/workflows/release.yml`
- 生效后的验证命令：
  - `npm view nan-studio version --registry=https://registry.npmjs.org/`
  - 已安装用户升级：`nan update`

### 红线（严禁触碰）
- **严禁**使用 `git push --force` 或覆写已存在的版本 tag。
- **严禁**在本机直接执行 `npm publish`（公网发版统一由 GitHub Actions OIDC 执行，无需本机密钥）。
- **严禁**在预检失败或门禁未批准的情况下强行推送。
