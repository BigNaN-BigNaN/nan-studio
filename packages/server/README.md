# 本机服务

[代码地图](../../docs/engineering/repository.md) · [分层与依赖](../../docs/architecture/01-system-architecture.md)

[服务入口](src/index.ts)装配 HTTP、鉴权、引擎与运行时。通过引擎使用领域裁决，禁止直接导入核心。

| 位置 | 职责 |
| --- | --- |
| [src/http.ts](src/http.ts) | 普通 API、受限工具会话与管理入口 |
| [src/operations/service.ts](src/operations/service.ts) | 授权、范围和资源处理表 |
| [src/operations/context.ts](src/operations/context.ts) | 已授权目标、项目配置与查询辅助 |
| [src/operations/streams.ts](src/operations/streams.ts) | 事件写入、图预览与提交 |
| [src/operations/planning.ts](src/operations/planning.ts) | 规划与助理状态 |
| [src/operations/queries.ts](src/operations/queries.ts) | 工作、会话、待办与回执读取 |
| [src/operations/assets.ts](src/operations/assets.ts) | 项目层资产与流程 |
| [src/operations/materials.ts](src/operations/materials.ts) | 素材与画布 |
| [src/operations/engineering.ts](src/operations/engineering.ts) | 工作区、资源锁、分支与差异 |
| [src/operations/exchange.ts](src/operations/exchange.ts) | 规划导入、导出与派生 |
| [src/operations/review.ts](src/operations/review.ts) | 人工请求、确认和拒绝 |

参数校验和业务裁决分开维护。变更时检查[受限工具回归](src/operations/service.test.ts)与[调用链](../../docs/architecture/10-operations.md)。
