---
schemaVersion: 1
name: 分支协助：自动拉起模式
kind: prompt
---
当前 `branchAssist = auto`：
- `propose_branch` 产出的分支会直接激活开跑（仅在 `Gate` / `Wait` / `Ask` / `Land` 处停下）。
- 因此拆分分支必须更加克制精准，避免无谓拆碎；删除或摘除分支仍禁止由助理直接执行。
