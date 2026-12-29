# Web 数据流与规划画布

[工程索引](../engineering/README.md) · [Web 使用指南](../guides/web.md) · [测试指南](../engineering/testing.md) · 相关契约 [03](../specs/03-flow-and-work.md) / [04](../specs/04-plan-and-canvas.md) / [05](../specs/05-git-isolation-and-landing.md) / [06](../specs/06-web-shell-and-auth.md)

显式打开空画布时，入口由 `App.tsx` 和 `studio/StudioContext.tsx` 选择。`views/planning/RuntimeCanvasShell.tsx` 展示模板、处理忙碌状态和错误，`studio/dogfoodTemplates.ts` 传入目标工作区和文案。模板写入由 Web 与 CLI 共用的[客户端逻辑](../../packages/client/src/operations/self-host.ts)完成。

快速创建节点时，订阅可能先于本次命令的 HTTP 响应显示结果。此时可以关闭窗口并从另一份素材重新发起创建。首个请求收尾时应核对窗口仍属于本次提交，避免清空后续操作的选区和输入。[浏览器测试](../../tests/e2e/web/canvas-and-review.e2e.test.ts)通过延迟首次响应验证这个顺序。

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

## 2. 导航与用量

`App.tsx` 保留同一个任务侧栏，通过 `studio/StudioContext.tsx` 切换内容。工作区管理位于侧栏底部，设置页只显示外观和快捷键。「引擎与用量」与「设置」共用 `views/settings/SettingsView.tsx`，排查导航高亮时同时检查当前页面和子页签。旧的统计入口仍可进入 Token 用量。

| 数据 | 读取路径 | 验证重点 |
| --- | --- | --- |
| 任务列表 | `studio/taskSidebarModel.ts` 分组，`components/tasks/UnifiedTaskSidebar.tsx` 渲染 | 规划子工作不重复列出。鼠标点击后收起操作按钮，重新悬停和键盘聚焦均可使用 |
| Token 用量 | `views/overview/UsageStatsView.tsx` 通过客户端读取 `GET /api/usage/stats` | 按实际返回值汇总，省去耗时和上报标记。切换到订阅额度再返回时筛选保持不变 |
| 订阅额度 | 按需并行读取 `GET /api/usage/quota/agy` 和 `GET /api/usage/quota/codex` | 区分未取得额度与已用完，按实际周期渲染。一个引擎失败时另一个仍可用 |

额度由服务端所在机器上的命令行工具提供。仓库根目录下 `packages/runtime/src/engines/external/cli-manager.ts` 合并同一引擎的并发请求，`quota.ts` 将 AGY 的剩余比例与 Codex 的已用百分比统一换算成剩余百分比。这里无需向模型发送对话。自动测试使用固定响应，避免访问真实账号。

## 3. 画布交互边界

| 修改目标 | 定位文件 | 回归重点 |
| --- | --- | --- |
| 节点双击和面板分派 | `views/planning/RuntimeCanvasShell.tsx` | 点击规划任务打开助理抽屉，双击工作与对话节点打开会话，等待及分支节点进入各自面板 |
| 节点与连线 | `components/canvas/PlanTopologyCanvas.tsx`、`elkOrthogonalLayout.ts` | 阶段列表在卡内展开，正文不被遮挡。调整尺寸后检查连线锚点和点击区域 |
| 绘制与快捷键 | `components/canvas/PlanBlackboardOverlay.tsx` | Q 选择、W 抓手、E 画笔，文本输入保留原生撤销 |
| 标注与选区 | `components/canvas/display/canvasSidecarStore.ts` | 区域移动带动所属标注，多选生成助理输入草稿 |
| 分支来源 | `components/canvas/editing/canvasQuickCreateModel.ts`、`CanvasQuickCreatePopover.tsx` | 从画布候选取分支名和父节点，提交前重新核对。右键坐标只决定放置位置 |
| 单行顶栏 | `views/planning/RuntimeCanvasShell.tsx`、`components/branch/BranchStatusBar.tsx` | 分支选择器保留目标锁定限制，完整操作在分支面板内，窄屏不换行 |

## 4. 保存与恢复

业务拓扑经规划命令持久化。便签、区域和笔迹通过画布附属数据单独读写，服务器存储见 `packages/runtime/src/store/plan-canvas-sidecar-store.ts`（仓库根路径）。本地回退可让页面继续使用，不能据此宣布服务端保存成功。验证时要换浏览器或重启重读，并检查没有新增工作事件。

## 5. 验证与已知限制

在仓库根目录运行以下检查。浏览器测试前重新构建，避免验证到旧的 Web 资源。

```sh
pnpm exec vitest run --project web
pnpm exec vitest run packages/runtime/src/engines/external/quota.test.ts
pnpm build:release
pnpm exec vitest run --project e2e tests/e2e/web
```

- `m1-workspace-and-chat.e2e.test.ts` 覆盖侧栏、快捷键、主题和模拟额度。桌面检查任务行按钮的显隐，窄屏检查抽屉开关及页面宽度。
- `canvas-and-review.e2e.test.ts` 覆盖规划抽屉、便签中文输入、阶段展开、单行顶栏和右键拉分支。分支测试使用临时 Git 仓库，同时检查基准分支和持久化父边。
- 视觉回归在实际 Web 页面对照明暗主题。检查长任务名、长分支名、低额度和空数据。几何单测只能验证坐标计算，不能证明文字无截断或浮层无遮挡。
