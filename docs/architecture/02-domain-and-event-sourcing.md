# 领域决策、事件流与副作用

[工程索引](../engineering/README.md) · [测试指南](../engineering/testing.md) · 相关契约 [02](../specs/02-agents-and-chat.md) / [03](../specs/03-flow-and-work.md) / [04](../specs/04-plan-and-canvas.md) / [05](../specs/05-git-isolation-and-landing.md)

例如两人同时给一个规划添加节点，读取最新快照的最后一个节点可能拿到对方的结果。[模板创建](../../packages/client/src/operations/self-host.ts)按本次回执给出的流和序号区间查找新增事件，再用得到的节点编号连接等待和汇合。找不到对应事件就中止后续步骤，保留已写入内容供核对。

一次业务命令可能产生多个事件。客户端收到的序号范围表示这批事件已被接受，外部作业的成败需要看后续事件。

## 1. 归属和顺序

| 流前缀 | 所有者 | 决策入口（相对 `packages/core/src/`） |
| --- | --- | --- |
| `plan:` | 规划拓扑、提议、等待与工作关联 | `plan/decider.ts` |
| `work:` | 节点尝试、黑板、退回与审批 | `work/decider.ts` |
| `run:` | 会话、轮次、工具许可与中断 | `run/decider.ts` |
| `lease:` | 挂载、同步、合入、释放 | `lease/decider.ts` |

聚合的邮箱逐条处理输入。命令来自调用方，信号来自执行结果或恢复过程。不同流拥有独立序号，不能比较两个流的局部序号推断因果。

## 2. 提交顺序

```mermaid
sequenceDiagram
  participant H as AggregateHost
  participant M as 聚合邮箱
  participant D as 决策器
  participant S as 事件存储
  H->>M: 路由命令或信号
  M->>D: decide(当前状态, 输入, 上下文)
  D-->>M: 拒绝、空结果或事件批次
  opt 有事件
    M->>S: append(流, 预期序号, 事件批次)
    alt 写入成功
      M->>D: 逐条 evolve 后 react
      M-->>H: 更新内存、通知订阅、提交副作用
    else 写入失败
      M-->>H: 返回存储错误
    end
  end
```

`packages/engine/src/streams/mailbox.ts` 的 `processInput` 以首事件序号减一作为预期版本。空结果不会写库。追加异常统一返回 `STORE_UNAVAILABLE`，排查时还需区分版本冲突与存储故障。成功后先替换内存状态，再通知监听者和副作用处理器。

## 3. 跨流边界

工作启动智能体时，工作流记录节点尝试，会话流承接轮次。宿主在 `packages/engine/src/host.ts` 中调用执行端口，将结果作为信号送回。节点已取消或已进入下一轮时，旧结果不能推进新尝试。调试时同时保留工作、节点、尝试次数、会话及轮次标识。

重放只折叠历史事件。若在 `evolve` 中直接执行工具，读历史就会再次触发工具。恢复中的必要补偿由专门信号或 `rehydrate` 生成。进程在写入后、外部动作完成前退出仍有中间窗口，跨流操作没有全局原子提交保证。

## 4. 扩展与回归

新增事件时同时检查协议、决策、折叠、反应、持久化兼容和订阅显示。用 `packages/core/src/work/decider.prop.test.ts` 验证事件折叠等价性，用 `packages/engine/src/engine.test.ts` 验证跨流结果。失败分支应断言既无错误推进，也没有多余外部调用。
