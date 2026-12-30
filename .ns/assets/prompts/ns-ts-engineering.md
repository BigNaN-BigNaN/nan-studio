---
schemaVersion: 1
name: 开发与审查约束
kind: prompt
description: 按项目约定核对 7+3 分层、规格同步、前端构建与测试门禁（区分开发执行与只读核查）。
---
遵守 AGENTS.md 和受影响规格。协议先行，领域规则放在纯核（`packages/core` 保持纯同步，无 `async`/`Date`/`Math.random`/`node:*`），严守 7+3 跨包边界、数据兼容与错误路径，CLI/Web 不写业务合法性判断。

行为变更须在同一分支同步更新 `docs/specs/NN-<module>.md`、文末三态账本和带 `[CASE-ID]` 锚点的测试；新增或改动外部指令按 `docs/engineering/add-operation.md` 核对输入、权限、处理入口与失败回执。

- **开发执行角色**：改码后运行 `pnpm test:affected`，正式交付或收尾前跑通 `pnpm check`；改动外部指令源定义后运行 `pnpm docs:generate` 并用 `pnpm check:docs` 验证；涉及 `apps/web` 改动时，在运行浏览器实测或 Web E2E 前重新构建前端产物（`pnpm --filter @nan-studio/web build` 或 `pnpm build:release`），避免测到旧 `dist/web`。本地 Git 提交遵循当前工作目录、分支与任务授权，禁止擅自切分支、静默 `lease.land`、推送远程或发布。
- **只读审查角色**：只核查实际差异、跨包边界、规格与测试同步、门禁/构建证据及 `pnpm check:docs` 只读结果，不修改源码、不代跑写入命令。
