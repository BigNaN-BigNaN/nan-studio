# 15 · 工程规范与编码约定

> 依赖：[01 §10](01-kernel-and-events.md)（包边界）、[14](14-testing.md)、[23](23-reliability-and-iteration.md)（DoD 与演进）。R0 第一行代码之前生效。
> 来源：[research/ts-standards-and-gof-practices.md](../research/ts-standards-and-gof-practices.md)。本文是收敛后的**可执行条款**，与调研不一致处以本文为准；分层口径已修正为 7+3。
> 落地形态：本文 → `tsconfig.base.json`、`biome.json`、`scripts/check-*.ts`、根目录 `AGENTS.md`、`.nan-studio/prompts/`。
> **不再**另建 `docs/coding-standards.md`：人与 Agent 只认本文 + `docs/README.md`，避免双源。

---

## 1. 日常画面与目标

人脑只记两句：

1. **提交前 / Agent 交卷前：`pnpm check` 必须绿**；
2. **改完功能自检：`pnpm test:affected`**（[14 §2](14-testing.md)）。

| 幕 | 你在做什么 | 系统怎么拦 / 怎么帮 |
|---|---|---|
| 1 · 写纯规则 | 在 `core` 改状态机 | 禁 `async` / `await` / `Math.random` / `node:*`（§4 AST）；同目录测试可写，但扫描排除；Given-When-Then（14） |
| 2 · 写壳层 | 在 `runtime` / `server` / `cli` 写 I/O | `tsc -b` 禁越层；Biome 禁浮动 Promise；CLI / Web **不做**业务合法性判断 |
| 3 · 改完自检 | 人或 Agent 改完一截 | `pnpm test:affected`；`AGENTS.md` 规定 Agent 只用这句自检 |
| 4 · 要提交 | git commit / PR 前 | `pnpm check`（§4）；CI 强制全绿 |
| 5 · 开狗粮 | 调试本仓库 | `pnpm nan`，勿碰 `~/.ns`（12）；更新用全局 `nan update`（13） |

规范的目标不是另写品味散文，而是让「写错层 / 弄脏 core / 漏测」在门禁上当场失败。GoF 落位见 §3，按表执行即可。

---

## 2. 编译器红线（`tsconfig.base.json`）

```json
{
  "compilerOptions": {
    "target": "ES2024",
    "module": "NodeNext",
    "moduleResolution": "NodeNext",
    "strict": true,
    "exactOptionalPropertyTypes": true,
    "noUncheckedIndexedAccess": true,
    "noImplicitOverride": true,
    "noImplicitReturns": true,
    "noFallthroughCasesInSwitch": true,
    "noPropertyAccessFromIndexSignature": true,
    "useUnknownInCatchVariables": true,
    "verbatimModuleSyntax": true,
    "isolatedModules": true,
    "composite": true,
    "declaration": true,
    "declarationMap": true
  }
}
```

| 选项 | 理由 |
|---|---|
| `noUncheckedIndexedAccess` | `nodes[id]` 的类型带 `undefined`，杜绝索引越界后静默拿到 `undefined` |
| `exactOptionalPropertyTypes` | 区分「属性缺省」与「显式传 `undefined`」。事件序列化进 SQLite、JSONL、WS 时，两者语义不同 |
| `verbatimModuleSyntax` | 强制 `import type`，纯类型引用不会在运行时引入副作用或循环依赖 |

各包的 `lib` / `types` 与可依赖的包**以 01 §10 的表为准**（包括 `client` 与 `apps/web` 的白名单），这里不重复。

---

## 3. 编码约定（人与 Agent 共用）

### 3.1 判别联合与穷尽检查

- 禁止多个互斥的布尔位并存（`isRunning` / `isAwaiting` / `isFailed`）。
- 判别字段：`Event` / `Command` / `Signal` 用 `type`；其余变体（`Effect`、`Node`、`ExecutorSpec`、`RunOrigin`、`LeaseOwner` 等）用 `kind`。
- 每个 `switch` 分派的末尾都调用 `assertNever(x)`。

### 3.2 Brand ID 与不可变

```ts
declare const brand: unique symbol;
export type Brand<T, Name extends string> = T & { readonly [brand]: Name };
```

- 全部领域 ID 都是 Brand 类型（`WorkId`、`NodeId`、`RunId`、`TurnId`、`LeaseId`、`CaseId`、`EventId`、`StreamId`、`WorkspaceId`、`AgentId`……）。
- `protocol` 与 `core` 中的状态、事件、载荷、集合一律使用 `readonly` / `ReadonlyArray` / `Readonly<Record<…>>`。

### 3.3 错误处理

| 类别 | 处理方式 |
|---|---|
| 预期内的领域或协议失败（非法转移、找不到对象、校验失败） | 返回 `Result<T, StudioError>`，**不 throw** |
| 不可恢复的缺陷或外部崩溃（不变量被破坏、驱动抛错、进程异常） | 可以 throw；在 `engine` / `server` 边界统一捕获，转为 `StudioError` 或失败 Signal（如 `RUNNER_CRASHED`），并保留 `cause` |
| sys-ops | 除参数错误外从不 throw，统一返回结果信封（D48） |

禁止空的 `catch {}`。

### 3.4 取消与订阅

- 所有跨边界的异步端口（`NodeRunner`、`EngineDriver`、sys-ops 函数）都显式接收 `AbortSignal`。
- 所有订阅和定时接口都返回 `Unsubscribe`（`() => void`）；需要组合清理时用轻量的 `DisposableStore`。不直接暴露 `EventEmitter`。

### 3.5 模块与语法

- 不用 `enum`，改用字符串字面量联合或 `as const` 映射表。
- 不用 `export default`，一律具名导出。
- `index.ts` 只用作包入口的公共 API；包内部全部用显式相对路径导入。
- 每个包用 `package.json#exports` 收口，禁止跨包深度导入（`@nan-studio/core/src/...`）。
- 函数参数超过 3 个时，收敛为具名的 `readonly` options 对象；用卫语句提前返回，控制嵌套层级。
- 注释只写 **Why / 不变量 / 取舍**，不复述代码字面意思。

### 3.6 测试范式

见 [14 §3.1](14-testing.md)：`core` 写同步的 Given / When / Then 表驱动用例；`engine` 注入内存端口；属性测试验证 `fold(事件)` 与内存状态深等价。

---

## 4. GoF 模式的落地方式

**原则：按层分治，不写「Java 风格的 TS」。** `protocol` / `core` 用判别联合 + 纯函数 + 数据对象表达模式意图；`engine` / `runtime` / `server` 用窄接口 + 显式组合 + 轻量 class 或工厂。

| 模式 | 对应位置 | 正确写法 | 禁止 |
|---|---|---|---|
| Command | `WorkCommand`、`Signal`、`Effect` | 纯数据判别联合，不带 `execute()` 方法；由 `decide` 校验、engine 解释 | `class ApproveCommand { execute() }` |
| State | `WorkState`、`NodeState`、`RunState`、`LeaseState` | 判别联合 + `decide` / `evolve`；只有 `running` 状态才带 `turnId` | 多态状态类树 |
| Interpreter | FlowIR 编译与求值、engine 解释 Effect | engine 里的 `switch (effect.kind)` 不含任何业务分支 | engine 里写 `if (node.kind === 'task' && …)` |
| Adapter | `EngineDriver`、`SqliteDriver`、`ChannelAdapter` | 窄接口 + 独立的适配模块；各 CLI 的参数差异、`.cmd` 拆解、resume 方式全部收在 adapter 内部 | 在 core / engine 里散落 `if (engine === 'codex')` |
| Strategy | 隔离策略、`onInterrupt`、dirty-carry、合回 | 纯计算用 `Record<Kind, Fn>` 加 `satisfies` 检查完备；带 I/O 的用接口对象，经注册表解析 | 抽象基类继承 |
| Observer | `StudioClient.subscribe*` | 只读订阅 + `Unsubscribe`；可靠通道与可丢通道分开（D13） | 裸 `EventEmitter` |
| Mediator | 跨聚合协作（Work ↔ Run ↔ Lease） | 串行邮箱 + Effect / Signal；聚合之间零直接引用 | `WorkService` 直接调用 `RunService` |
| Proxy / Facade | `InProcessStudioClient` / `RemoteStudioClient` | 位置透明；CLI 与 Web 都只面向 `StudioClient` 编程 | 各端自己手写一套同步逻辑 |
| Factory / Registry | `EngineRegistry`、端口装配 | 由 `packages/engine` 导出 `createStudioEngine(ports)` 在内部静态绑定全部 `core` 的 `Decider` 与 `compile`；在 `apps/cli` / `packages/server` 入口设显式组合根，只负责实例化并注入端口实现（不直接 import `core`，遵守 01 §10） | 全局可变单例、反射式 DI 容器 |
| Chain of Responsibility | 鉴权（Host → Origin → token / ticket）、资产三层覆写、权限规则求值 | 显式的纯函数管道或有序规则数组，命中了哪条规则可以追踪 | 隐式改写共享 `ctx` 的中间件链 |
| Composite | PromptTree、Stage、`DisposableStore` | 不可变的递归树类型 | 可变的双向父子指针 |

**明确禁用**：模块级可变单例、深层模板方法继承、装饰器式 IoC 容器（tsyringe / inversify）、双分派 Visitor 类体系。

---

## 5. 边界防退化的三道锁与总门禁

1. **包管理**：内部依赖一律声明为 `workspace:*`，靠 `exports` 收口。
2. **编译拓扑**：根目录 `tsconfig.json` 只做 solution 聚合（`files: []` + `references`）；每个包只在 `references` 里列出它被允许依赖的包，越层导入在 `tsc -b` 阶段报错。
3. **Lint 与纯净度**：
   - Biome v2 根配置 + 按包的 `overrides`：`noRestrictedImports`、`noRestrictedGlobals`，并开启类型感知的 `noFloatingPromises`；
   - Biome 拦不住 `async` / `await` 关键字和 `Math.random()` 这类成员调用，用 `scripts/check-core-purity.ts`（基于 TypeScript Compiler API 扫描 AST，不引入额外依赖）补上：扫描 `packages/core/src/**` 与 `packages/engine/src/**`，**排除**同目录测试文件 `**/*.{spec,prop,int,}test.ts`（避免 T0/T1 合法的 async 时序用例被误杀）；`packages/engine/src/testing/**`（`FakeClock` 等可被业务引用的辅助）**仍禁止** `node:*` / `Date.now` / `setTimeout`；
   - 仅私有 workspace 包 `@nan-studio/test-sandbox`（`tests/sandbox/**` 与 `tests/fakes/**`）豁免进程与临时目录限制；其余所有测试文件（`**/*.test.ts`）与 `tests/e2e/**` 禁止直接导入 `node:child_process` 与 `fs.mkdtemp`，必须通过 `TestSandbox`（12 §7），且 `tests/e2e/**` 严禁导入 `core` / `engine` / `runtime` / `server` 内部源码（01 §10、14 §3.1）。core 侧测试文件仍受 Biome 约束：禁止真实 I/O（`node:*`）。

### 5.1 总门禁与格式

**`pnpm check`**（提交 / PR / CI 硬闸，**只验不改文件**）顺序：

1. `typecheck`（`tsc -b`）
2. `lint`：`biome check`（含格式**检查**，发现不一致则失败，**不** `--write`）
3. `check:boundaries`（core 纯净度 + `impact-map` 完整性，见 14 §6.3）
4. `test:fast`（全量 T0 + T1）

另提供 **`pnpm format`** = `biome check --write`（或等价），供人 / Agent 在本地先写回格式，再跑 `pnpm check`。CI **不**自动 format，避免静默改工作区。

> **PR / 合并级 DoD 与诚实验收**：`pnpm check` 零 warning 目标、契约/Schema 演进日志、CI 阻断矩阵及诚实验收规则见 [23 · 可靠稳定与可持续迭代基建](23-reliability-and-iteration.md)（§3、§5、§8）。

### 5.2 Git hook（推荐、不强制）

- 文档**推荐**本地配置 pre-commit 或 pre-push 跑 `pnpm check`；**不**强制仓库内置 husky / lefthook——Windows 与多工具链少摩擦。
- **硬闸在 CI**：未绿不能合入。Agent 与人工仍以命令面自检为准（§1）。

---

## 6. 人机共用的规范入口

- 根目录 **`AGENTS.md`**（R0 / B0 必须落盘，≤ 120 行），只放：
  - 常用命令：`pnpm check` / `pnpm format` / `pnpm test:affected` / `pnpm nan …`
  - 7+3 依赖红线摘要
  - 编码禁区摘要（禁弄脏 core、禁 CLI 判业务合法性、禁测试直接 spawn）
  - 三通道：开发用 `pnpm nan`，勿碰 `~/.ns`；`nan update` 仅正式版
  - Agent 改完统一 `pnpm test:affected` 自检；合并前 DoD 与诚实验收扩展条款见 [23 §3、§8](23-reliability-and-iteration.md)  
  其余一律链到 `docs/README.md` 与**本文**（不要再链一份平行的 coding-standards）。
- `.nan-studio/prompts/` 与本文、README 对齐（7+3、Node ≥ 24.15、Decider 术语、文档路径）。**R0 开工前完成。**

---

## 7. 验收标准（R0）

- **AC-E1 越层**：在 `packages/core` 中 `import` `engine` → `tsc -b` 失败；在 `apps/web` 中 `import` `runtime` → 失败。
- **AC-E2 纯净度**：在 `packages/core` 中写一个 `async` 函数或 `Math.random()` → `pnpm check` 失败，并指出文件和行号。
- **AC-E3 浮动 Promise**：在 runtime 中写一个未处理的 Promise → lint 失败。
- **AC-E4 测试纪律**：测试文件直接 `spawn` 子进程 → lint 失败。
