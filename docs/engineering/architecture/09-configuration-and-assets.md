# 工作区配置与三层资产

[工程索引](../README.md) · [测试指南](../14-testing.md) · 相关契约 [01](../../specs/01-workspace-and-assets.md) / [02](../../specs/02-agents-and-chat.md) / [03](../../specs/03-flow-and-work.md)

工作区登记信息决定读哪个项目，项目中的 `.ns/` 承载该项目的智能体、资产和蓝图。修改配置前先核对通道与当前工作区。以下源码路径相对 `packages/runtime/src/`。

## 1. 解析顺序

```mermaid
flowchart LR
  A[通道设置与工作区登记] --> B[确定当前项目]
  B --> C[读取工作区定义]
  D[内置定义] --> E[按种类和标识解析]
  F[通道全局定义] --> E
  C --> E
  E --> G[配置快照与诊断]
  G --> H[蓝图编译与提示组装]
```

`config/loader.ts` 的 `loadConfigSnapshot` 保留各层条目与最终视图。工作区覆盖全局，全局覆盖内置。高优先级同名智能体即便损坏也会遮蔽低层定义，见 `WS-C04`。遇到不可用条目先查当前层诊断。主动删除覆盖后才重新选择下层。

模型选择另有顺序。显式选择优先，再看引擎默认、全局默认和最终默认值。别名只展开一级。新建会话前同时检查模型来源与引擎能力。

## 2. 写入与外部工具

| 操作 | 检查点 |
| --- | --- |
| 初始化项目 | `apps/cli/src/commands/workspace.ts`（仓库根路径）检查登记与初始化，`workspace/ops.ts` 检查目录拓扑。父目录没有根仓时另核对子仓发现范围 |
| 保存覆盖 | 明确写入层和当前版本。旧版本被拒绝时刷新后重新合并编辑，不覆盖其他客户端的新值 |
| 编译蓝图 | `snapshotToCompileEnv` 生成上下文，核对实际可用智能体与工作区 |
| 组装提示 | `assets/prompt-assembler.ts` 与 `assets/assistant-prompt-assembler.ts` 分别处理执行者和规划助理 |
| 同步外部工具 | `assets/cli-sync.ts` 区分检查、预览、应用、扫描和导入。同步前核对方向及目标工具 |

## 3. 验证

`config/config.int.test.ts` 覆盖损坏配置、同名遮蔽、删除回退与版本冲突。`assets/cli-sync.int.test.ts` 使用临时目录覆盖四种外部工具。测试中禁止写入用户真实工具配置。多仓识别偏差见 `WS-I04`，挂载范围见 `GIT-M10`。
