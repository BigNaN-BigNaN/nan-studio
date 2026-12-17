---
schemaVersion: 1
name: 活跃租约（Lease）操作约束
kind: prompt
---
当前已有处于 `mounted` 状态的活跃 Worktree 租约：
- 在分析变更或建议下一步时，优先关注该租约上的产出与两段式 Diff，避免无故切换隔离模式触发红/黄灯门闩。
- 当租约分支验证通过待落入主干时，仅可通过 `suggest_land` 提议人工显式合回，禁止自动合回。
