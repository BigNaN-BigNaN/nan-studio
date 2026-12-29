# 持久化、迁移与启动恢复

[工程索引](../engineering/README.md) · [测试指南](../engineering/testing.md) · 相关契约 [02](../specs/02-agents-and-chat.md) / [03](../specs/03-flow-and-work.md) / [04](../specs/04-plan-and-canvas.md) / [05](../specs/05-git-isolation-and-landing.md) / [07](../specs/07-channels-and-release.md)

下表以通道数据目录内的 `runtime/` 为起点。源码入口位于 `packages/runtime/src/store/`。先区分丢失的数据种类，再决定重建或恢复。

| 数据 | 位置与入口 | 能否从业务事件重算 |
| --- | --- | --- |
| 事件与序号 | `studio.db`，`event-store.ts` | 原始记录需要备份 |
| 命令回执 | 同库，`command_receipts` | 重试时保留原始请求与事件的关联 |
| 内联投影 | 同库，`rebuildAllProjections` | 可由现存事件重建 |
| 轮次帧 | `logs/` 下的 JSONL，`stream-store.ts` | 正文独立保存，库中有稀疏定位索引 |
| 附件与二进制产物 | `blobs/`，`blob-store.ts` | 仅凭引用无法还原内容 |
| 规划黑板 | `plan-canvas-sidecars/`，`plan-canvas-sidecar-store.ts` | 区域、便签与笔迹独立保存 |

## 1. 写入与迁移

数据库版本 2 引入[命令回执表](../../packages/runtime/src/store/migrations/0002_command_receipts.sql)。携带回执的事件写入在同一事务中保存请求摘要、事件范围和临时编号映射。重建投影无法重建原始请求摘要。备份与恢复时应一起保存事件和回执。具体重试条件见[调用约定](../commands/contracts.md)。

`SqliteEventStore.append` 在一个事务中检查流版本、追加事件并更新内联投影。新流的预期版本必须为零。数据库事务不覆盖外部文件与 Git 操作。

`initAndMigrate` 先读 `meta` 中的 `schema_version`。版本高于可识别的最新迁移时拒绝启动。首次建库直接执行迁移，已有非零版本且存在待执行迁移时，先创建备份再迁移。随后处理历史规划流并检查投影。读取旧事件时由 `applyUpcasters` 转换载荷，修改转换器要保留历史样本。

## 2. 恢复顺序

```mermaid
flowchart TD
  A[取得独占锁] --> B[校验版本并迁移]
  B --> C[检查投影与遗留进程]
  C --> D[依次读取工作、会话、租约、规划]
  D --> E[逐流折叠并恢复邮箱]
  E --> F[按聚合状态发送恢复信号]
  F --> G[核对磁盘与重建关联]
```

`packages/engine/src/host.ts` 的 `recoverAll` 按流读取事件。完成或取消的工作和规划、关闭的会话、释放的租约跳过恢复信号。规划节点中的工作关联会重新登记。未释放租约和进行中规划另有 `rehydrate` 动作，部分动作异步执行。历史事件折叠不会重新发起当年的模型调用。

## 3. 故障判读与验证

列表条目缺失时先查事件是否存在。条目存在但回复为空时查轮次日志和定位索引。黑板丢失时核对规划标识及独立文件。合入卡住则转到 [Git 恢复边界](./06-git-isolation.md)，事件恢复不能保证内存队列续跑。

存储变更运行 `packages/runtime/src/store/store.int.test.ts`，覆盖追加回滚、旧事件读取、投影重建、迁移备份及帧定位。跨重启行为另查 `packages/server/src/server.test.ts`。实际操作遵循[恢复手册](../operations/data-recovery.md)。
