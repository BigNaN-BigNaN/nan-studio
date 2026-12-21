# Web 数据流与规划画布

[工程索引](../README.md) · [测试指南](../14-testing.md) · 相关契约 [03](../../specs/03-flow-and-work.md) / [04](../../specs/04-plan-and-canvas.md) / [05](../../specs/05-git-isolation-and-landing.md) / [06](../../specs/06-web-shell-and-auth.md)

本篇源码路径相对 `apps/web/src/`。排查画布先区分业务状态、持久化标注和当前浏览器交互。三者有不同的写入路径。

## 1. 页面数据来源

```mermaid
flowchart TD
  A[App 与 StudioContext] --> B[握手与分批快照]
  B --> C[任务列表与当前对象]
  D[订阅更新] --> C
  C --> E[RuntimeCanvasShell]
  F[独立画布标注] --> G[PlanTopologyCanvas]
  E --> G
  G --> H[选择、拖动与工具切换]
  G --> I[编辑提议或执行操作]
  I --> J[客户端提交业务命令]
  J --> D
```

`studio/snapshotSync.ts` 的 `runProgressiveSnapshot` 先验证连接，再加载核心数据。引擎探测较慢时无需阻塞主要列表。`studio/StudioContext.tsx` 负责列表、收件箱和配置订阅。侧栏分组与规划子工作去重见 `studio/taskSidebarModel.ts`。

## 2. 交互边界

| 修改目标 | 定位文件 | 回归重点 |
| --- | --- | --- |
| 节点双击和面板分派 | `views/RuntimeCanvasShell.tsx` | 工作进对话，灰卡与等待点进各自编辑面板 |
| 节点与连线 | `components/canvas/PlanTopologyCanvas.tsx`、`elkOrthogonalLayout.ts` | 展开子流、缩放与布局更新后点击对象正确 |
| 绘制与快捷键 | `components/canvas/PlanBlackboardOverlay.tsx` | Q 选择、W 抓手、E 画笔，文本输入保留原生撤销 |
| 标注与选区 | `components/canvas/canvasSidecarStore.ts` | 区域移动带动所属标注，多选生成助理输入草稿 |
| 助理浮层 | `views/assistantBubbleGeometry.ts` | 视口边界与当前卡片遮挡分别测试 |

## 3. 保存与恢复

业务拓扑经规划命令持久化。便签、区域和笔迹通过画布附属数据单独读写，服务器存储见 `packages/runtime/src/store/plan-canvas-sidecar-store.ts`（仓库根路径）。本地回退可让页面继续使用，不能据此宣布服务端保存成功。验证时要换浏览器或重启重读，并检查没有新增工作事件。

## 4. 验证与已知限制

`studio/snapshotSync.test.ts` 验证未授权短路与分批返回。`components/canvas/canvasSidecarStore.test.ts` 覆盖区域和多选。`views/assistantBubbleGeometry.test.ts` 只验证几何边界，`PLAN-B08` 的避让仍需场景验证。端到端见 `tests/e2e/web/canvas-and-review.e2e.test.ts`，若定位不到交互控件，应先核对当前入口与测试定位方式，再判断业务回归。
