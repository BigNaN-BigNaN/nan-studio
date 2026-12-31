# 14 · 测试分层与选测指南

[工程索引](./README.md) · [合并与验收要求](./delivery.md) · [影响映射](../../tests/impact-map.json)

## 1. 按失败位置选择测试

| 层次 | 主要验证对象 | 仓库中的例子 |
| --- | --- | --- |
| T0 纯逻辑 | 编译诊断、状态转换与不变量 | `packages/core/src/work/decider.prop.test.ts` |
| T1 组件协作 | 内存端口、调度与客户端行为 | `packages/engine/src/engine.test.ts` |
| T2 集成 | 临时文件、SQLite、Git、外部进程替身 | `packages/runtime/src/store/store.int.test.ts` |
| T3 黑盒 | 打包后的命令行、服务生命周期与跨机路由 | `tests/e2e/server/server-lifecycle.e2e.test.ts` |
| T4 浏览器 | 实际交互和可观察结果 | `tests/e2e/web/canvas-and-review.e2e.test.ts` |

层次用于描述验证范围，Vitest 项目按包划分。测试文件能定位问题的最小范围与完整验收范围可以不同。

## 2. 本地执行

在仓库根运行。初次安装按根 `package.json` 选择 Node 和 pnpm，执行 `pnpm install --frozen-lockfile`。

```sh
pnpm test:affected --dry-run
pnpm exec vitest run packages/core/src/work/decider.spec.test.ts
pnpm test:affected
pnpm check
```

`scripts/test-affected.ts` 根据变更和影响映射选择项目及端到端文件，命中全量触发项可能扩大范围。变更包含未提交的内容，以及尚未推送到 `origin/main` 的提交，可用 `--base <提交或分支>` 改为与其他位置比较。某个包的源码有变动时，依赖它的包也会一起测试。`scripts/` 有变动时会运行 `pnpm test:scripts`。预览只展示计划。`pnpm check` 执行类型检查、Biome、边界与文档校验、快速测试。单独复现打包后的浏览器场景前需构建并准备 Chromium。

```sh
pnpm build:release
pnpm exec playwright install chromium
pnpm exec vitest run tests/e2e/web/canvas-and-review.e2e.test.ts
```

全量运行使用 `pnpm test:all`。记录首个失败断言、预期、实际、构建及复现步骤。单测通过但浏览器超时时先核对打包版本、数据前提、定位器及可见性，保留首次失败记录。

用 `pnpm test:affected --module self-host --dry-run --json` 可以核对自举模块关联的项目和端到端文件。移除 `--dry-run` 执行。指定模块时同时选择其源码、测试所在的项目和关联的端到端文件。未指定模块时还会匹配规格路径、增删和未跟踪文件。影响映射或全局构建设置变动可能要求全量回归。

## 3. 样本与契约

- 多进程测试统一用[沙箱就绪检查](../../tests/sandbox/src/readiness.ts)。启动或重启后向 `waitForServer` 传入新进程编号，等连接文件与进程匹配且握手成功，避免误连旧服务。

- 自动化使用 `tests/fakes/engines/` 与 `tests/fixtures/engines/`。端到端环境经 `@nan-studio/test-sandbox` 创建，使用隔离目录与临时端口，不接真实模型。
- 新增或移动源码时核对 `tests/impact-map.json` 的源码、测试和规格关联。测试标题可带 `[CASE-ID]`。`pnpm check:specs` 校验引用及账本一致性，并要求标为「✅ 已对齐」的 Case 至少有一条带标签的测试。此前没有测试的 Case 记在 `tests/spec-coverage-baseline.json`，这份名单只能减少，补上测试后须移除对应编号。验收还需具体断言和执行结果。
- 协议或存储结构变化按[兼容样本约定](../../tests/fixtures/compat/README.md)补旧版本样本。Web 可见改动遵守合并规范中的 T4 要求。
- 提交证据写明运行范围、环境、通过与失败数量、未验证项和替身限制。对照[持续集成配置](../../.github/workflows/ci.yml)区分本机结果与多平台结果。
