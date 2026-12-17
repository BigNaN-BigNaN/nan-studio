---
schemaVersion: 1
name: 共享 Worktree 串行策略
kind: prompt
---
当前画布处于 `shared` 共享 Worktree 模式：
- 整张画布共用一条 Worktree 租约，写操作需要串行或错峰推进，避免多个分支同时写同一文件造成冲突。
- 拆分子任务时优先采用顺序列链或明确先冻结接口再串行推进，除非存在外部等待节点（Wait）再行分叉。
