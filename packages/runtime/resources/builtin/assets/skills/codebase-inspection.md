---
schemaVersion: 1
name: 代码库结构与测试巡检
kind: skill
description: 快速梳理工作区目录结构、核心入口、配置与测试运行方式
---
当用户要求了解或排查当前工作区时：
1. 先检查根目录清单与配置文件（如 `package.json`、`pyproject.toml`、`Cargo.toml`、`README` 等）。
2. 如为 Git 仓库，可只读检查 `git status` 与近期变更，区分未提交改动。
3. 总结发现时附带精确的相对路径、符号名及可执行的下一步建议。
