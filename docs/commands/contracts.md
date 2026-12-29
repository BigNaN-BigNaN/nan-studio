# 调用约定与故障处理

[工具清单](tools.md) · [输入校验](../../packages/server/src/operations/input.ts) · [实际返回结构](../../packages/server/src/operations/results.ts)

## 输入与输出

CLI 使用 `--json`，成功时从 `data` 读取值，脚本先检查退出码。MCP 客户端先区分协议错误和工具错误，检查工具结果的 `isError`，再解析 `content[0].text`。批量预览和正式提交使用同一份 `changes` 数组。

| 场景 | 传入 | 成功后先检查什么 |
| --- | --- | --- |
| 新建规划 | 新的 `operationId`、标题、目标 | `target.planId` 和 `revision.seq` |
| 读取规划 | `planId` | `seq`、节点、依赖和引用 |
| 图预览 | `expectedSeq` 与变更数组 | `baseSeq` 和 `graph`。预览编号不用于正式提交 |
| 图提交 | 同一目标、原始版本与变更，另加新操作编号 | `changed`、`aliases`、`target.nodeIds`、`target.edgeIds`、`revision` |
| 工作与对话 | 目标编号，必要时指定轮次 | 步骤状态、尝试轮次或最终答复。只有摘要时检查 `previewOnly` |
| 画布和素材 | 独立的 `revision` 与目标内容 | 返回的新修订，必要时重新读取素材编号 |
| 配置和流程 | 指定目标层的 `etag`，新建使用 `__absent__` | 回读目标层，确认版本和内容 |
| 人工请求 | 目标、操作编号及适用的版本 | `id`、`status`、`expires`。登记成功时操作尚未执行 |

## 发生冲突或断线

| 信号 | 处理 |
| --- | --- |
| `INVALID_COMMAND_PAYLOAD` | 先查本次连接的工具定义。检查必填项、枚举值以及多余字段 |
| `FORBIDDEN` | 核对工作区、对象归属、工具包、令牌有效期和导入模式。需要复核时提交相应请求 |
| `STALE_VIEW` | 重读目标，基于当前版本重做预览，再决定是否提交 |
| `IDEMPOTENCY_MISMATCH` | 同一编号被用于不同内容。先查原结果，另一次意图使用新编号 |
| 提交后断线 | 事件写入先用 `observe.operation.get` 查原编号。未知时只重发同一入口的相同载荷 |
| 人工请求未知或 `check_lease` | 用 `observe.review.get` 查状态，核对实际租约与分支。不要猜测合入结果 |
| 导入或派生后断线 | 先用 `plan.list` 核对是否已有副本。重复调用可能再次创建 |
| 文件或配置保存成功，图操作冲突 | 保留已保存内容的编号和版本，刷新规划后只补缺少的步骤 |

## 谁批准

受限会话可以提交具体请求。管理员在独立终端使用 `review show` 检查真实目标、参数和影响，通过单次确认码批准，或直接拒绝。未处理请求保存在进程内，15 分钟过期，重启后失效。已经提交的事件回执可以跨重启查询。详见[示例与命令](../guides/headless.md)。
