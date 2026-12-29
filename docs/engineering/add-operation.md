# 增加一种外部操作

先写出调用者、目标对象、允许的变化、版本冲突时的表现，以及一次操作是否可能启动工作。用[已有目录](../commands/tools.md)检查是否能复用现有操作。

## 选择入口

| 实际行为 | 实现位置 | 必测的反例 |
| --- | --- | --- |
| 读取摘要、工程信息或素材 | [资源处理](../../packages/server/src/operations/service.ts)中的对应模块 | 越权项目、缺失对象、泄露正文 |
| 修改事件流对象 | [事件操作](../../packages/server/src/operations/streams.ts)与所属领域 | 过期版本、重复操作编号、重启后重放 |
| 同一规划的一批编辑 | [图定义](../../packages/protocol/src/operations/graph.ts)和[图准备](../../packages/engine/src/operations/graph.ts) | 中途失败不留部分修改，预览无持久化 |
| 提交高影响请求 | [具名请求](../../packages/protocol/src/operations/review.ts)与[复核](../../packages/server/src/operations/review.ts) | 请求者不能批准、过期、目标变化、凭据复用 |
| 操作员独立维护 | [操作员动作](../../apps/cli/src/commands/operations/actions.ts) | 不在普通工具发现结果中，确认不匹配时拒绝 |
| 允许助理提出建议 | [提案定义](../../packages/protocol/src/operations/assistant.ts)与[解析器](../../packages/runtime/src/assistant/graph-operations.ts) | 越过锚点、混合格式、显式草稿自动启动 |

## 修改顺序

1. 给[产品契约](specs.md)补用户行为和回归编号。新增底层命令时同步业务归属和对外路径，新增客户端方法时同步[客户端归属](../../packages/client/src/operations/operation-modules.ts)。
2. 在 [protocol/operations](../../packages/protocol/src/operations/) 选业务文件填写名称、简介、工具包和字段。复合授权通过 `requiredPacks` 统一使用。修改字段时同时检查发现用的 [JSON Schema](../../packages/protocol/src/operations/schema.ts) 和[服务校验](../../packages/server/src/operations/input.ts)。
3. 服务先检查工作区和对象，再交给处理函数。领域合法性留在核心层。新增资源工具需要登记处理函数，遗漏时类型检查会失败。
4. 检查[兼容要求](delivery.md)和[协议记录](../changelog/protocol.md)。更新影响映射，覆盖实际变更路径。新增能力只在授权范围内开放。

```sh
pnpm docs:generate
pnpm check:docs
pnpm test:affected --module operations --dry-run --json
pnpm test:affected
pnpm check
```

生成的表由命令清单、提案字段和操作员动作导出。返回样例、重试语义和入口差异需要同步维护[调用约定](../commands/contracts.md)。
