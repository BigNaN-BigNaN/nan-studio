# 系统分层与服务装配

[工程索引](../engineering/README.md) · [测试指南](../engineering/testing.md) · 相关契约 [01](../specs/01-workspace-and-assets.md) / [06](../specs/06-web-shell-and-auth.md) / [07](../specs/07-channels-and-release.md) / [08](../specs/08-federation-and-remote.md)

同一台机器可只启动服务，由[命令行](../guides/cli.md)或 [MCP 进程](../guides/mcp.md)连接。启动和执行均无需浏览器。诊断一个操作先在[路由表](../commands/routes.md)核对它归属的包、直接调用与复核入口，再沿[调用链](10-operations.md)定位校验和执行。

服务进程持有运行状态、存储和外部执行能力。Web 和命令行共享协议。默认服务仅在本机运行，联邦角色必须显式配置。

## 1. 编译依赖

箭头表示允许导入的内部包。运行时的回调方向可以相反。目录以仓库根为基准。

```mermaid
flowchart LR
  web[apps/web] --> client
  web --> protocol
  cli[apps/cli] --> client & protocol & engine & runtime & server
  client --> protocol
  server --> protocol & engine & runtime
  runtime --> protocol & core & engine & sys[sys-ops] & native[native-loop]
  engine --> protocol & core
  core --> protocol
```

| 位置 | 负责 | 修改时的约束 |
| --- | --- | --- |
| `packages/protocol` | 跨端命令、事件、状态与投影约定 | 保持零依赖，浏览器和服务端可共同使用 |
| `packages/core` | 同步业务裁决与状态转换 | 时间和标识由上下文提供，不发请求 |
| `packages/engine` | 按流调度、调用端口、关联聚合 | 不直接访问系统时钟、文件或进程 |
| `packages/sys-ops`、`packages/native-loop` | 系统操作、原生模型工具循环 | 分别独立构建，禁止反向引用业务包 |
| `packages/runtime` | 实现端口，装配数据库、工作目录和模型驱动 | 把系统故障转换为可处理的结果 |
| `packages/server` | 服务生命周期、鉴权、传输与联邦 | 业务命令经引擎处理 |
| `packages/client`、`apps/web`、`apps/cli` | 传输客户端、交互与命令行 | 展示可用性，最终状态裁决留给领域层 |

## 2. 从启动到接收请求

1. `packages/runtime/src/channels/home.ts` 解析通道、目录和端口。项目根的 `.ns` 与用户通道目录用途不同。
2. `packages/server/src/lifecycle.ts` 获取数据目录下的 `studio.lock`，打开 `runtime/studio.db`，初始化存储、处理遗留进程并加载配置。
3. 将时钟、标识、执行器和工作区操作等交给 `packages/engine/src/factory.ts` 的 `createStudioEngine`。宿主先执行 `recoverAll`，再建立对外服务。
4. HTTP 和 WebSocket 使用同一服务状态。启动时发布的 `server.json` 位于数据目录根部。检查活性需实际连接，文件存在不能证明进程存活。

## 3. 以新增审批命令为例

先在协议层定义输入与结果，检查 `packages/server/src/schema/index.ts` 是否接受该输入。沿 `packages/protocol/src/client.ts` 的路由定位聚合，在对应决策器处理合法性。外部动作通过 `packages/engine/src/ports/index.ts` 声明并由运行时提供。最后接入客户端与视图，分别验证允许、拒绝、重复提交和刷新后的结果。

服务启动恢复会触发异步检查。端口开始监听时，部分租约可能仍在核对磁盘。界面应保留过渡状态。

## 4. 验证

`pnpm check` 覆盖编译边界和快速测试。启动互斥与后继接管见 `tests/e2e/server/server-lifecycle.e2e.test.ts`，单机入口见 `packages/server/src/server.test.ts`。改变端口接口时同时检查内存实现与真实实现。
