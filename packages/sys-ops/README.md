# 系统操作

[代码地图](../../docs/engineering/repository.md) · [分层与依赖](../../docs/architecture/01-system-architecture.md)

提供独立的系统原语，无内部包依赖。此层不决定用户是否有权提交或合入。

| 位置 | 职责 |
| --- | --- |
| [src/proc.ts](src/proc.ts) | 进程、超时和终止 |
| [src/git.ts](src/git.ts) | Git 执行与工作树原语 |
| [src/fs.ts](src/fs.ts) | 文件操作 |
| [src/env.ts](src/env.ts) | 环境处理 |
| [src/sys-ops.int.test.ts](src/sys-ops.int.test.ts) | 临时目录与系统集成回归 |

合入目标与人工确认由上层维护，见[工程边界](../../docs/architecture/06-git-isolation.md)。
