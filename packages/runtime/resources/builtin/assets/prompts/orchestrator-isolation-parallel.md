---
schemaVersion: 1
name: 并行 Worktree 隔离策略
kind: prompt
---
当前画布处于 `parallel` 并行 Worktree 隔离模式：
- 各自独立的代码分支默认会挂载独立的 Worktree 租约（Lease），可在不同子分支上安全并行修改代码。
- 涉及多角色、跨模块并行交付时，可按模块边界拆分并行分支并挂载末端汇合（Join）节点做集成验证与汇总 Diff。
- 禁止静默执行 `lease.land`，所有合回主干必须经过人工确认。
