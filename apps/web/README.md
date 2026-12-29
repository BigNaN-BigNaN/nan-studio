# Web 工作台

[代码地图](../../docs/engineering/repository.md) · [分层与依赖](../../docs/architecture/01-system-architecture.md)

[视图](src/views/)组织页面，[Studio 状态](src/studio/)协调远程数据，[组件](src/components/)提供交互。仅依赖共享协议、客户端与浏览器侧库。

| 位置 | 职责 |
| --- | --- |
| [src/views/planning/](src/views/planning/) | 规划与阶段工作台、抽屉布局 |
| [src/views/overview/](src/views/overview/) | 概览、待处理和统计 |
| [src/views/settings/](src/views/settings/) | 助理与引擎设置 |
| [src/views/workspace/](src/views/workspace/) | 工作区和外部工具连接 |
| [src/components/engines/](src/components/engines/) | 引擎任务、权限和模型字段 |
| [src/components/canvas/](src/components/canvas/) | 画布顶层组合、黑板与拓扑 |
| [src/components/canvas/display/](src/components/canvas/display/) | 展示数据、查询与侧车保存队列 |
| [src/components/canvas/layout/](src/components/canvas/layout/) | 布局、分组、边线与视野 |
| [src/components/canvas/annotations/](src/components/canvas/annotations/) | 标注与笔迹 |
| [src/components/canvas/editing/](src/components/canvas/editing/) | 快速创建、引用、边菜单与模板 |
| [src/components/canvas/nodes/](src/components/canvas/nodes/) | 卡片、对话、接力与步骤 |
| [src/components/canvas/materials/](src/components/canvas/materials/) | 素材内容、文件、缩略图与确认 |
| [src/components/canvas/assistant/](src/components/canvas/assistant/) | 规划对话与锚点 |
| [src/components/canvas/recovery/](src/components/canvas/recovery/) | 故障恢复和完成节点删除 |
| [src/components/canvas/review/](src/components/canvas/review/) | 工程状态、差异和交付审核 |
| [src/components/canvas/settings/](src/components/canvas/settings/) | 执行限额、工作设置和提示 |

页面输入、业务写入与布局保存的边界见[Web 架构](../../docs/architecture/07-web-architecture.md)。交互变更用[独立无头浏览器测试](../../tests/e2e/web/)复核。
