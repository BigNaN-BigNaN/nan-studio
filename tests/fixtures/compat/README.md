# 兼容与回归样本目录约定（`tests/fixtures/compat/`）

> 权威规格：[docs/engineering/23-reliability-and-iteration.md §6](../../../docs/engineering/23-reliability-and-iteration.md)、[03-persistence-and-recovery.md §1–3](../../../docs/engineering/architecture/03-persistence-and-recovery.md)。

## 目录结构

```text
tests/fixtures/compat/
├── README.md
├── db/
│   └── v<N>/                 # 旧版 dbSchema 样本（SQLite .db 或最小建库 + 种子 SQL）
├── events/
│   └── <agg>-v<N>.json       # 旧版 schema_v 领域事件片段 + 期望经 Upcaster 折叠的状态
└── config/
    └── <kind>-v<N>.json      # 旧版 configSchema.<kind> 配置样本（settings/workspaces/agents/flows/assets）
```

## 使用与追加规则

1. **何时必须新增样本**：每当递增 `package.json#nanStudio` 中的 `dbSchema`、`configSchema.*` 或任一领域事件的 `schema_v` 时，必须把**前一版本**的最小真实样本冻结到本目录。
2. **禁止修改历史样本**：已检入的 `v<N>` 样本不得回改，确保回归测试真实验证旧数据向前兼容。
3. **对应测试要求**：
   - `db/v<N>/`：由 `packages/runtime/src/store/*.int.test.ts` 读取并验证 `VACUUM INTO` 备份 + 增量迁移脚本可成功升级，且高于当前二进制版本时拒绝启动并提示 `--restore-backup`。
   - `events/`：由 `packages/protocol` / `packages/core` 的 `Upcaster` 单测（T0/T1）读取并断言升级结果与状态折叠深等价。
   - `config/`：由 `packages/runtime/src/config/*.int.test.ts` 读取并验证内存中迁移结果（不静默改写磁盘）。
4. **注意 Biome 约束**：`biome.json` 纳管 `tests/**` 且关闭了 `ignoreUnknown`（排除 `**/*.md`），请勿在本目录放入无后缀占位文件（如 `.gitkeep`）。
