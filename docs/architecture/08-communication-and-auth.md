# 传输、会话与联邦通信

[工程索引](../engineering/README.md) · [测试指南](../engineering/testing.md) · 相关契约 [06](../specs/06-web-shell-and-auth.md) / [08](../specs/08-federation-and-remote.md)

外部工具单独取得限定工作区和工具包的会话。浏览器登录状态、工具会话和操作员身份各有适用范围。服务重启后工具需要重新建立会话。遇到权限错误时核对工作区、工具包及是否需要独立复核，参见[连接说明](../guides/mcp.md)。

浏览器访问、智能体轮次授权和联邦成员接入各有独立身份。默认服务拒绝未经显式启用的非回环绑定。经隧道访问本机服务不代表执行节点已加入联邦。

## 1. 身份与入口

| 入口 | 核对位置 | 生命周期 |
| --- | --- | --- |
| 本机命令打开网页 | `apps/cli/src/commands/system/web.ts`、`packages/server/src/http.ts` | 申请临时票据，兑换浏览器会话并跳转 |
| 浏览器与代理 | `packages/server/src/auth.ts` | 校验主机与来源、凭证或会话，按通道和端口区分浏览器凭证 |
| 智能体 | 同目录 `auth.ts` 的 `InMemoryTurnCredentialIssuer` | 关联轮次、会话与权限范围，检查撤销时机 |
| 联邦成员 | `packages/server/src/federation/directory.ts` | 接入校验通过后按成员身份处理请求 |

单机模式下，首次网页握手仅在连接对端为回环、主机及端口符合本机地址、浏览器携带同源标记和匹配的来源页面且无转发痕迹时自动建立会话。携带无效凭证时仍拒绝访问。代理和隧道应保留原始来源并设置转发头。其他接口和实时订阅继续校验凭证或会话。

临时票据保存在签发服务的内存中，自签发起 24 小时内可重复兑换，每次创建独立会话。浏览器会话另有 30 天期限，服务启动读取持久化会话。直连免登与多设备复用分别见 `WEB-A02`、`WEB-A04`。故障报告应移除票据、完整登录链接及认证头。

## 2. 请求与订阅

```mermaid
sequenceDiagram
  participant C as RemoteStudioClient
  participant H as HTTP
  participant W as WebSocket
  C->>H: 握手与快照
  C->>W: 订阅事件或轮次帧
  C->>H: 带幂等标识的命令
  H-->>C: 确认或拒绝
  W-->>C: 后续状态变化
  Note over C,W: 连接中断后退避重连
  C->>H: 重新握手并核对构建标识
  C->>W: 携带游标恢复订阅
```

`packages/client/src/remote-client.ts` 对网络错误沿用同一幂等标识有限重试，HTTP 错误交由调用方处理。配置保存的版本前提用于阻止旧编辑覆盖新内容。事件序号与轮次帧偏移分别维护，检查 `resync` 时要同时排查遗漏和重复。服务入口见 `packages/server/src/ws.ts` 与 `http.ts`。

## 3. 联邦数据路径

中心通过 `packages/server/src/federation/sync.ts` 汇总成员摘要，`proxy.ts` 按节点转发请求。规划留在中心，远端工作与工作树留在所属节点。按需请求文件差异或产物，摘要不得夹带完整对话或原始文件。离线时拒绝派发，避免本机重复执行。

## 4. 验证

`packages/client/src/remote-client.test.ts` 覆盖幂等重试和断点恢复。`packages/server/src/auth.test.ts` 与 `server.test.ts` 验证会话和代理。`tests/e2e/server/federation.e2e.test.ts` 验证错误加入凭证、离线阻断、远端审批和产物回传。
