# Protocol & Schema Changelog

> 权威规则见 [docs/design/23-reliability-and-iteration.md §4](../../docs/design/23-reliability-and-iteration.md)。
> 每次修改根目录 `package.json#nanStudio` 中的 `protocol.{major,minor}`、`dbSchema` 或 `configSchema.*`，必须在本文件追加一条记录。

---

## Baseline（当前基线）

- **日期**：2026-12-17
- **版本**：
  - `protocol`: `1.0`（`major: 1, minor: 0`）
  - `dbSchema`: `1`（对应 `packages/runtime/src/store/migrations/0001_initial.sql`）
  - `configSchema`: `settings: 1, workspaces: 1, agents: 1, flows: 1, assets: 1`
- **说明**：初始化契约基线，后续每次 bump 按下方模板登记。

---

## 记录模板

```markdown
## YYYY-MM-DD · <protocol x.y | dbSchema N | configSchema.<kind> N>

- **变更范围**：<影响包 / 表 / 配置 / 事件>
- **旧 → 新**：<old> → <new>（兼容 / 破坏性 major）
- **Upcaster / 迁移**：<迁移脚本或 Upcaster 说明；compat 样本路径>
- **降级提示**：<是否阻断旧版运行 / 备份恢复说明>
```
