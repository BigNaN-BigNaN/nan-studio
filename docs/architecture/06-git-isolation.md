# Git 隔离、合入与恢复边界

[工程索引](../engineering/README.md) · [测试指南](../engineering/testing.md) · 相关契约 [01](../specs/01-workspace-and-assets.md) / [04](../specs/04-plan-and-canvas.md) / [05](../specs/05-git-isolation-and-landing.md)

外部程序可以提交合入复核请求。请求登记后由操作员单独核对并决定是否执行，助理只能提出建议。连接中断时同时检查租约记录、源提交和目标分支位置，再决定是否需要重新请求。见[复核与重试](../commands/contracts.md)。

排查合入先确定四个对象：租约所有者、源工作树、目标分支、目标实际检出目录。并行规划的子工作通常合向规划总分支，最终进入主干需要用户明确确认。

## 1. 调用链

```mermaid
sequenceDiagram
  participant P as 规划或人工操作
  participant H as 宿主
  participant L as 租约决策器
  participant R as 工作区操作
  P->>H: 提交合入请求
  H->>L: 检查当前状态
  L-->>H: 事件持久化后产生合入动作
  H->>R: land
  R->>R: 检查目标并在源工作树预合
  R->>R: 按配置校验并核对目标版本
  R-->>H: 成功、冲突、阻塞或失败
  H->>L: 送回结果信号
```

`packages/core/src/lease/decider.ts` 负责状态迁移。`packages/engine/src/host.ts` 传递工作上下文与仓库进度。`packages/runtime/src/workspace/ops.ts` 的 `DefaultWorkspaceOps` 负责探测、挂载、同步、合入、释放。`conflict-resolver.ts` 准备解冲突上下文，不能替代最终合入授权。

## 2. 分支来源与任务隔离

工作区决定任务的隔离策略。任务间串行下，流程内显式并行步骤、画布同父显式分叉可以共用目录并行执行，仍受资源锁约束。涉及同一文件的改动需要用户协调。配置与运行态分别见[配置与资产](./09-configuration-and-assets.md)和画布「工程状态」。

在 Git 独立工作树模式下，右键拉出分支的基准来自当前画布。根节点使用规划根分支，未挂载时使用工作区基线。其他候选来自成功拉出的分支节点，有租约时校验规划、工作区和挂载状态。选中来源后，新节点以该来源节点为父节点，以所选分支为基准和默认合回目标。合回目标的选择范围单独处理。

排查连错父节点时，依次对照画布来源选项、创建命令中的父节点、规划中新增的边和工作树的实际基准。可用 `PLAN-C05` 的临时仓库测试重现根节点拉出 A、再从 A 拉出 B 的场景。

## 3. 并发与失败窗口

| 机制 | 范围 | 限制 |
| --- | --- | --- |
| `targetBranchMergeQueues` | 进程内按工作区与目标分支串行处理画布合回及子工作自动合入 | 手动操作与恢复队列存在缺口，见 `GIT-Q02`、`GIT-Q04` |
| 仓库互斥与 `nan-landing.lock` | 运行时按仓库协调操作，合入时检查公共 Git 目录中的锁 | 不提供跨仓事务，不能替代目标版本复核 |
| 目标引用条件更新 | 以预期提交为条件更新目标，前移时阻塞 | 失败后需重新检查目标及源树，禁止强推覆盖 |

目标有未提交变更、校验失败或目标前移时先读阻塞原因。预合产生未解决文件时保留源树并查看冲突。画布可能把阻塞显示成冲突，见 `GIT-L06`。恢复时对照租约、工作树实际路径及目标提交，不凭过期卡片重复合入。

## 4. 变更检查

- 调整挂载时覆盖工作区携带改动、多仓与影子目录。`GIT-M02`、`GIT-M10` 记录尚存偏差。
- 调整清理时分别核对工作目录与本地分支，保留分支模式见 `GIT-L09`。禁止删除用户主工作区。
- 调整合入时使用临时仓库模拟目标前移、冲突、中止与重启。测试入口为 `packages/core/src/lease/decider.spec.test.ts`、`packages/runtime/src/workspace/workspace.int.test.ts` 和 `tests/e2e/server/gateway.e2e.test.ts`。
