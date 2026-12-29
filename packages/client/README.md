# 远程客户端

[代码地图](../../docs/engineering/repository.md) · [分层与依赖](../../docs/architecture/01-system-architecture.md)

负责连接本机服务、发送请求、处理返回值和订阅。运行环境包含浏览器，仅依赖共享协议。

| 位置 | 职责 |
| --- | --- |
| [src/index.ts](src/index.ts) | 公共导出 |
| [src/remote-client.ts](src/remote-client.ts) | 调用、连接和订阅 |
| [src/operations/operation-modules.ts](src/operations/operation-modules.ts) | 客户端方法归属，供文档与命令目录使用 |
| [src/operations/self-host.ts](src/operations/self-host.ts) | Web 与 CLI 共用自举模板、审批示例和按写入回执连接节点的逻辑 |
| [src/remote-client.test.ts](src/remote-client.test.ts) | 请求与连接行为验证 |

方法归属不授予调用权限。令牌签发、目标和权限检查在服务端完成，见[鉴权](../../docs/architecture/08-communication-and-auth.md)。
