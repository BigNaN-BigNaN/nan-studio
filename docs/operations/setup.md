# 从源码运行开发服务

在仓库根目录使用 Node.js 24.15.0 或更高版本及项目指定的 pnpm 版本。具体要求见 [package.json](../../package.json)。默认是单机模式。

只需外部程序驱动时，启动本机服务后按[无网页指南](../guides/headless.md)核对工作区和可用操作。需要让模型客户端接入时，按 [MCP 连接](../guides/mcp.md)配置标准输入输出进程。

| 通道 | 数据位置 | 端口 | 用途 |
| --- | --- | --- | --- |
| dev | `~/.ns-dev` | 47220 | 本地开发和自举 |
| test | 每次指定的临时目录 | 0，系统分配 | 自动化回归 |
| prod | `~/.ns` | 47120 | 已安装产品，开发与演练不得使用 |

## 启动与登记

```sh
pnpm install --frozen-lockfile
pnpm build:release
pnpm nan server start --channel dev
pnpm nan workspace list --channel dev --json
```

如果项目已登记，直接使用其工作区编号。首次登记前确认目标路径和工作区名称。下例将**当前目录**登记为 demo，可能初始化项目内的 `.ns/` 配置。

```sh
pnpm nan workspace register demo --path . --channel dev
pnpm nan op plan.list --channel dev --workspace demo --json
```

项目内的 `.ns/` 存放项目配置与资产。它和通道数据目录用途不同。需要隔离演练时使用[测试沙箱](../../tests/sandbox/README.md)。

## 选择入口

继续使用 [CLI](../guides/cli.md)、配置 [MCP](../guides/mcp.md) 或在开发环境中访问 [Web 工作台](../guides/web.md)。连接失败先核对当前服务与通道，见[排障](troubleshooting.md)。开发自举另见[本仓库流程](../engineering/dogfood-self-host.md)。
