# 开发服务排障

[工程索引](../engineering/README.md) · [服务装配](../architecture/01-system-architecture.md) · [自举手册](../engineering/dogfood-self-host.md)

外部工具能列出名称却无法执行时，先核对运行通道、工作区和本次会话授予的工具包。服务重启后重新连接。若操作只支持人工请求，请改由操作员检查待复核记录。参见[命令路由](../commands/routes.md)和[调用约定](../commands/contracts.md)。

## 1. 确认环境

以下命令从仓库根执行，适用于开发通道。先核对环境变量和命令参数没有指向生产、远端或其他人的数据目录。开发默认端口为 47220，测试要求显式独立目录，默认端口为 0。

```sh
pnpm nan server status --channel dev
pnpm nan server logs --channel dev
```

状态命令会尝试握手。服务可连接时可补充 `pnpm nan admin diagnostics --channel dev`。对外分享前删除访问凭证、登录链接、私有路径和对话内容。

## 2. 从症状定位

| 症状 | 先核对 | 处理及验证 |
| --- | --- | --- |
| 无法启动、提示占用 | 通道根下的 `studio.lock`、现存进程与实际端口 | 复用健康实例。确认没有运行实例再启动，不手删活动锁 |
| 首页能开但数据加载失败 | 是否仅静态资源可用、当前通道及会话是否有效 | 通过 `pnpm nan web --channel dev` 重新进入，验证列表成功加载 |
| 页面停在旧状态 | 握手中的构建标识、订阅游标、是否已重新认证 | 恢复连接后核对最后一条回复与待办，无需重复提交原命令 |
| 配置修改未生效 | 当前工作区、覆盖来源、诊断和版本冲突 | 重载后确认有效条目，见[配置解析](../architecture/09-configuration-and-assets.md) |
| 订阅额度为空 | 在服务所在机器检查对应 CLI 是否安装且已登录，确认账号提供订阅额度 | 在「引擎与用量」刷新订阅额度。未返回的周期不能当作已用完，也不能用本地 Token 总量推算 |
| 拉出分支列表里找不到仓库分支 | 当前规划、工作区隔离策略、来源节点及租约状态 | 仅从当前画布有效来源拉出，首次使用根节点基线。核对[分支来源](../architecture/06-git-isolation.md) |
| 任务等待资源 | 工作区锁开关、锁所属范围、持有方和等待队列 | 从「工程状态」查看当前占用，区分资源锁、工作树槽位和合入队列 |
| 合入卡住 | 目标目录状态、源树冲突、租约及排队状态 | 分清阻塞与冲突，保留现场，见[Git 隔离](../architecture/06-git-isolation.md) |
| 数据库版本过高、历史缺失 | 当前版本、最近迁移与备份位置 | 停止反复启动，按[恢复手册](./data-recovery.md)判断 |

## 3. 重启与交接

没有活动任务且确认允许停机时才使用 `pnpm nan server stop --channel dev`。核对原实例退出后执行 `pnpm nan server start --channel dev`，再查状态与关键任务。若已安排空闲重启，可用 `pnpm nan server restart-cancel --channel dev` 撤回待执行请求。

仍有故障时记录通道、版本、时间、首个错误、关联标识及已做操作。服务日志在通道根的 `logs/`，轮次内容在 `runtime/logs/`，两者用途不同。
