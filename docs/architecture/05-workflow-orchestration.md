# 蓝图编译、阶段调度与规划关联

[工程索引](../engineering/README.md) · [测试指南](../engineering/testing.md) · 相关契约 [03](../specs/03-flow-and-work.md) / [04](../specs/04-plan-and-canvas.md) / [05](../specs/05-git-isolation-and-landing.md)

用[两节点示例](../guides/headless.md)排查时，先读回节点和所绑定的模板版本，再分别核对前序约束和引用来源。依赖决定就绪条件，引用提供上下文。草稿已写入、确认完成和工作开始要分别核对。

蓝图保存可复用结构。工作保存一次执行中的阶段、尝试次数、审批和黑板。规划通过工作标识关联任务，规划草稿没有正式工作的执行权限。

## 1. 从蓝图进入执行

`packages/runtime/src/config/loader.ts` 的 `snapshotToCompileEnv` 提供智能体、工作区和引擎等编译上下文。`packages/core/src/flow/compile.ts` 的 `compile` 分别处理线性来源与图文档，产出 `FlowIR` 或诊断。画布附件另由 `validateCanvasSidecar` 检查。编辑器连线可见不代表蓝图可以执行。

```mermaid
flowchart TD
  A[前驱满足] --> B[执行阶段]
  B -->|协作| C[讨论与黑板修订]
  C -->|补充| B
  C -->|签收| D[判断后继]
  B -->|自动产出| D
  D --> E{后继类型}
  E -->|审批| F[等待人工裁决]
  F -->|退回指定目标| A
  F -->|批准| D
  E -->|任务或条件出口| A
  E -->|无待执行节点且满足完成条件| G[完成]
```

## 2. 关键裁决

| 输入 | 决策依据 | 不应混淆的路径 |
| --- | --- | --- |
| 自动条件 | `flow/expr.ts` 读取输入、节点结果和黑板，按出口匹配边 | 回边计数超过配置上限会产生节点失败 |
| 协作签收 | `work/decider.ts` 处理 `node.cowork_signoff` | 签收后推进依赖，不代替下一道审批 |
| 人工退回 | `node.reject` 核对可退目标并记录反馈 | 有多个目标时检查实际提交对象及按钮文案 |
| 失败重试 | `node.retry` 检查失败状态，开始新尝试 | 旧轮次迟到不得覆盖新结果 |
| 追加阶段 | `work.stage_append` 扩展本次工作 | 不应改写复用模板 |

上表路径相对 `packages/core/src/`。门禁交互见 `apps/web/src/components/work/WorkStageInteractionPane.tsx`。策划重议可能追加协作阶段，开发打回通过已有退回边。两条路径分别核对 `WORK-G02` 和 `WORK-G05`。

## 3. 规划与工作交接

`packages/core/src/plan/decider.ts` 控制草稿确认、父级关系、等待与汇合。宿主维护 `planWorkLinks`，工作结果回写对应规划节点。调查“工作已完成但规划未推进”时依次核对工作终态、关联标识、依赖与合入闸口。远端工作另查[联邦摘要](./08-communication-and-auth.md)。

## 4. 验证

编译拒绝看 `packages/core/src/flow/compile.spec.test.ts`。协作、退回和旧结果看 `packages/core/src/work/decider.spec.test.ts`。规划拓扑见 `packages/core/src/plan/decider.spec.test.ts`。端到端从 `tests/e2e/operations/workflow.e2e.test.ts` 核对审批历史与导出结果。
