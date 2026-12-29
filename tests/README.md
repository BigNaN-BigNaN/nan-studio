# 测试目录

包内测试与实现相邻。跨进程或需要已构建 CLI、服务和 Web 的测试按用户入口放入端到端目录。

| 位置 | 范围 |
| --- | --- |
| [e2e/operations](e2e/operations/) | CLI、MCP、工作流、对话转规划、重启 |
| [e2e/server](e2e/server/) | 服务启停、网关、资产、工作区与联邦 |
| [e2e/system](e2e/system/) | 更新与本仓库自举 |
| [e2e/web](e2e/web/) | 独立无头浏览器中的界面旅程 |
| [开发浏览器脚本](e2e/ux-browser.e2e.test.ts) | 开发工具与隔离验证 |
| [sandbox](sandbox/README.md) | 临时目录、进程生命周期和服务就绪 |
| [fakes](fakes/engines/) 与 [fixtures](fixtures/compat/README.md) | 引擎替身、录制结果与旧版本兼容样本 |

[影响映射](impact-map.json)将源码、测试和规格联在一起。移动文件时同时调整路径。查看选择结果可执行 `pnpm test:affected --module operations --dry-run --json`。完整规则见[测试指南](../docs/engineering/testing.md)。
