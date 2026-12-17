# GitHub 对标调研：TypeScript 工程规范与 GoF 设计模式优秀实践

> [!NOTE]
> **状态：已收敛进 [design/15-engineering-standards.md](../design/15-engineering-standards.md)，纳入第一版（R1）。** 本文保留为调研记录，不再维护；口径（分层 7+3、模块数、行号锚点、命令名等）以 design 文档为准。

> 本文为 NaN-Studio R0 开工前的工程规范调研结论，对标对象为 [设计总纲](../README.md)（7+3 分层、Node ≥ 24.15、pnpm workspace、TypeScript strict、Biome、Vitest、SQLite、Decider 事件溯源与双通道事件模型）。
> 用途：作为后续落盘 `docs/coding-standards.md`、根目录 `AGENTS.md`、`tsconfig.base.json`、`biome.json` 及边界检查脚本的基准依据。

---

## 1. GitHub 标杆项目对标矩阵

没有单一开源仓库能完整覆盖 NaN-Studio 的全部架构切片，按关注点拆成 5 组标杆对标：

| 对标维度 | GitHub 标杆项目 | 对应 NaN-Studio 切片 | 值得吸收的实践 | 不应照搬的部分 |
|---|---|---|---|---|
| **多端分层 + 编译/Lint 强红线** | [`microsoft/vscode`](https://github.com/microsoft/vscode) | 7+3 分层、`protocol/core/engine/runtime` 边界 | 纵向分层（`base/platform/editor/workbench/server`）+ 横向运行时隔离（`common/node/browser`）；自定义 import 边界检查；`IDisposable` / `DisposableStore`；只读 `Event<T>` + 私有 `Emitter<T>` | 庞大的自定义 DI 装饰器容器与重型 OOP Service 继承体系 |
| **Decider + 事件溯源 + 纯核测试** | [`event-driven-io/emmett`](https://github.com/event-driven-io/emmett)<br>[`fraktalio/fmodel-ts`](https://github.com/fraktalio/fmodel-ts) | `protocol` 的 `evolve`、`core` 的 `decide / react` 与单测 | 判别联合表达 Command / Event / State；零基础设施依赖的纯领域建模；Emmett 的 `DeciderSpecification`（Given 历史事件 → When 指令 → Then 事件/错误）单测范式 | 过重的函数式代数抽象（保持直白可读，不引入范畴论术语） |
| **本地 Daemon + CLI + 多 Agent 工程工具** | [`anomalyco/opencode`](https://github.com/anomalyco/opencode) | `apps/cli`、`packages/server`、人机协作规范 | TS Monorepo 的 `server` + `cli` 架构；根目录 `AGENTS.md` + `STYLE_GUIDE.md` 作为人机共用规范；Biome 快速格式化与保存后自动检查闭环 | 运行时绑死 Bun（NaN-Studio 固定 Node ≥ 24.15 + 原生 `node:sqlite`） |
| **状态机 / Actor 邮箱 / 持久执行** | [`statelyai/xstate`](https://github.com/statelyai/xstate)<br>[`temporalio/samples-typescript`](https://github.com/temporalio/samples-typescript)<br>[`Effect-TS/effect`](https://github.com/Effect-TS/effect) | `engine` 串行邮箱、Effect-as-Data、中断与恢复 | XState 的严格类型状态机与 Actor 模型；Temporal 的「确定性 Workflow vs 副作用 Activity」隔离、Signal 模型与补偿思想；Effect 的类型化错误通道与结构化并发 | 引入 Effect 全家桶或 XState 运行时重依赖（NaN-Studio 自建极简 `Decider` 内核更可控） |
| **多引擎适配 + 本地优先事件同步** | [`vercel/ai`](https://github.com/vercel/ai)<br>[`mastra-ai/mastra`](https://github.com/mastra-ai/mastra)<br>[`livestorejs/livestore`](https://github.com/livestorejs/livestore) | `EngineDriver`、`UnifiedStreamParser`、SQLite + 事件折叠同步 | Vercel AI SDK 的 Provider/Adapter 契约与统一流式块协议；Mastra 的工作流图与边界 Zod 校验；LiveStore 的不可变事件日志 + 本地 SQLite 物化与客户端同步 | 过度通用的云端框架封装（NaN-Studio 面向个人/小团队本地常驻架构） |

---

## 2. TypeScript 工程与代码规范基准

### 2.1 编译器红线（`tsconfig.base.json`）

仅开启 `"strict": true` 仍有明显类型漏洞。对标 `vscode`、`effect`、`emmett`，推荐基础配置：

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

关键选项理由：
- **`noUncheckedIndexedAccess`**：数组和字典索引访问结果含 `undefined`，杜绝 `nodes[id]` 静默越界。
- **`exactOptionalPropertyTypes`**：区分「属性缺省」与「显式传 `undefined`」，避免事件/快照序列化进 SQLite、JSONL、WS 时语义漂移。
- **`verbatimModuleSyntax`**：强制 `import type` 与值导入分离，防止纯类型引用在运行时引入副作用或循环依赖。
- **包级 `lib` / `types` 隔离**（对应 [01-kernel-and-events.md §10](../design/01-kernel-and-events.md#L296-L310)）：
  - `packages/protocol`、`packages/core`：`"lib": ["ES2022"]`、`"types": []`（编译期彻底屏蔽 `node:*` 和 DOM 全局符号）。
  - `packages/engine`：`"lib": ["ES2022"]`、`"types": ["node"]`（仅放行 `AbortController`/`AbortSignal`，配合 lint 禁止 `node:*` 导入）。
  - `packages/runtime`、`packages/server`、`packages/sys-ops`、`apps/cli`：Node ≥ 24.15 类型。
  - `packages/client`：`"lib": ["ES2022", "DOM"]`（只用全局 `fetch` / `WebSocket`），禁引 `node:*` 与其他内部包。
  - `apps/web`：DOM + ES2022，禁引 `node:*` 及 `core`/`engine`/`runtime`/`server`。

### 2.2 Monorepo 7+3 边界防退化（三道锁）

分层红线全部由工具链强制，不依赖人工记忆：

1. **包管理锁（pnpm + `package.json#exports`）**
   - 内部依赖全部通过 `"workspace:*"` 显式声明，消除幽灵依赖。
   - 每个包用 `exports` 字段收口公共 API，禁止跨包深度导入（如 `@nan-studio/core/src/internal/...`）。
2. **编译拓扑锁（TS Project References + `tsc -b`）**
   - 根 `tsconfig.json` 为 solution 聚合文件（`"files": []` + `references`）。
   - 每个包的 `tsconfig.json` 仅在 `references` 中声明其允许依赖的下层包，越层导入在 `tsc -b` 阶段直接报错。
3. **Lint 与纯净度锁（Biome v2 + 纯净度规则）**
   - 使用 Biome 根配置 + `overrides` 按包施加 `noRestrictedImports` 与 `noRestrictedGlobals`。
   - 开启 Biome v2 类型感知规则 `noFloatingPromises`，防止遗漏 `await` 或未处理的异步错误。
   - **关键补丁（`core` 纯净度缺口）**：Biome 的 `noRestrictedGlobals` 可禁止 `Date`、`Promise`、`setTimeout`、`setInterval`，但**无法拦截 `async`/`await` 关键字和 `Math.random()` 成员调用**。需二选一补齐：
     - 方案 A：使用 **Biome v2 GritQL 插件**（`.grit` 规则）匹配 `packages/core/src/**` 中的 `async` 函数、`await` 表达式与 `Math.random()`；
     - 方案 B：编写轻量 `scripts/check-core-purity.ts`（基于 `typescript` 自带 Compiler API 扫 AST），接入 `pnpm check`，零外部依赖且 100% 精确。

### 2.3 编码品味铁律（人 + AI 共用）

1. **判别联合与穷尽检查**
   - 严禁多个互斥布尔位并存（如 `isRunning` / `isAwaiting` / `isFailed`）。
   - 判别字段全仓统一约定：**`Event` / `Command` / `Signal` 用 `type`，其余领域结构变体（`Effect`、`Node`、`ExecutorSpec`、`RunOrigin` 等）统一用 `kind`**，与现有设计文档 `01–07` 保持一致。
   - 所有 `switch` 分派末尾必须调用 `assertNever(x)` 做编译期穷尽检查。
2. **Brand ID 与不可变数据**
   - 领域 ID（`WorkId`、`NodeId`、`RunId`、`TurnId`、`EventId`、`StreamId`、`LeaseId`）统一使用 `unique symbol` 品牌类型：
     ```ts
     declare const brandSymbol: unique symbol;
     export type Brand<T, Name extends string> = T & { readonly [brandSymbol]: Name };
     ```
   - `protocol` 与 `core` 中的状态、事件、载荷、集合全部默认 `readonly` / `ReadonlyArray` / `Readonly<Record<...>>`。
3. **错误处理二分法**
   - **预期领域/协议失败**（非法状态转移、节点不存在、校验不通过）：一律返回 `Result<T, StudioError>`，**不 `throw`**。
   - **不可恢复缺陷 / 外部崩溃**（不变量破坏、进程异常退出、驱动抛错）：允许 `throw`，但在 `engine` / `server` 边界统一捕获并转换为结构化 `StudioError` 或失败 `Signal`（如 `RUNNER_CRASHED`），保留 `cause`。
   - 严禁空 `catch {}` 吞错。
4. **取消与订阅为一等公民（对标 VS Code）**
   - 所有跨边界异步端口（`NodeRunner`、`EngineDriver`、`sys-ops`）显式接受 `AbortSignal`。
   - 所有订阅与定时接口统一返回 `Unsubscribe`（`() => void`），组合清理采用轻量 `DisposableStore`，避免裸用 `EventEmitter`。
5. **模块与语法纪律**
   - **禁用 `enum`**：改用字符串字面量联合或 `as const` 映射表。
   - **禁用 `export default`**：统一 Named Export，提升重构、搜索和 AI 定位准确度。
   - **禁止滥用 barrel（`index.ts`）**：仅在包入口暴露公共 API 时使用 `index.ts`，包内部一律显式相对路径导入，避免循环依赖并加速编译/测试。
   - 参数超过 3 个时收敛为具名 `readonly` options 对象；早返回（Guard Clause）控制嵌套层级。
   - 注释只写 **Why / Invariant / Trade-off**，不复述代码字面意思。
6. **测试范式（对标 Emmett）**
   - `core`：同步表驱动的 **Given（历史事件序列）→ When（Command/Signal）→ Then（新事件 / Error / Effect）**，零 Mock、零 I/O。
   - `engine`：注入 `InMemoryEventStore` / `FakeClock` / `SequentialIds` 验证串行邮箱、落盘先于广播、过期 `turnId` 忽略与故障回流。
   - 一致性：属性测试验证 `events.reduce(evolve, initial)` 与内存状态深度一致。
7. **人机共用规范文档（对标 OpenCode）**
   - 仓库根目录维护精简 `AGENTS.md`（≤ 120 行）：放常用验证命令、7+3 依赖红线、核心编码禁区，并指向 `docs/README.md` 与 `docs/coding-standards.md`。

---

## 3. GoF 设计模式的现代 TypeScript 工程落地

### 3.1 核心判断：按层分治，拒绝“Java-in-TS”

经典 GoF（23 种模式）诞生于缺乏一等函数、代数数据类型（ADT）和结构化类型的 OOP 时代。NaN-Studio 是 **Functional Core + Imperative Shell** 架构，若在 `protocol` / `core` 中套用 Java 式类继承，会直接破坏不可变性、JSON 序列化和编译期穷尽检查。

正确原则是**按层分治**：
- **`protocol` / `core`（纯核）**：用 **判别联合（ADT）+ 纯函数 + 数据对象（Data-as-Pattern）** 表达 GoF 意图。
- **`engine` / `runtime` / `server`（薄壳与适配层）**：用 **窄接口 + 显式组合 + 轻量 Class/Factory** 落地经典 GoF。

### 3.2 高价值 GoF 模式映射表（对应设计文档 `01–07`）

| GoF 模式 | NaN-Studio 对应模块 | 现代 TS 优秀实践 | 反模式（禁止） | 对标项目 |
|---|---|---|---|---|
| **Command（命令）** | `WorkCommand`、`Signal`、`WorkEffect` | **纯数据判别联合（Data-as-Command）**，不含执行方法；由 `core.decide` 校验，由 `engine` 解释。天然支持序列化、落盘、WS 传输与重放 | `class ApproveCommand implements ICommand { execute() }` 把业务规则与 I/O 混进命令实例 | `emmett`、`fmodel-ts` |
| **State（状态）** | `WorkState`、`NodeState`、`RunState`、`LeaseState` | **判别联合 + 纯函数转移（`decide` / `evolve`）**，让非法状态在类型层无法表达（如仅 `running` 态持有 `turnId`） | `class RunningState extends NodeState` 多态状态类树（破坏序列化与事件折叠） | `xstate`、`emmett` |
| **Interpreter（解释器）** | `FlowIR` 编译器/求值器、`engine` 对 `Effect` 的解释 | `protocol` 定义不可变 `FlowIR`；`core` 纯函数做静态编译检查与就绪/回跳求值；`engine` 做无业务分支的 `switch (effect.kind)` 分派 | 在 `engine` 写入 `if (event.type === 'node.started' && node.kind === 'task')` 等业务判断 | `temporal`、`xstate` |
| **Adapter（适配器）** | `EngineDriver`（AGY / Cursor / CodeBuddy / Codex / NativeLoop）、`SqliteDriver`、`ChannelAdapter` | **窄接口 + 独立适配模块**，将各外部 CLI 的启动参数、Windows `.cmd` 拆解、stdin 协议、resume 参数差异全部隔离在 adapter 内，统一输出 `StreamFrame` 与 `TurnOutcome` | 在 `core` 或 `engine` 中散落 `if (engine === 'codex') ...` 分支 | `vercel/ai` |
| **Strategy（策略）** | `WorkspaceIsolation`（direct / serial / worktree / shadow）、`onInterrupt`、`dirty-carry`、`MergeStrategy` | 纯计算策略用 `Record<Kind, StrategyFn>` + `satisfies` 检查完备性；含 I/O 策略用轻量接口对象经 Registry 解析 | 深层抽象基类继承（`AbstractIsolationStrategy`） | `vercel/ai`、`mastra` |
| **Observer / Pub-Sub（观察者）** | `StudioClient.subscribe` / `subscribeStream`、事件广播 | **只读订阅 + `Unsubscribe` 返回值**；显式隔离有序可靠通道（`DomainEvent` + `afterSeq` 补齐）与可丢合并通道（`StreamFrame` + 16–50ms 批窗口） | 裸露 Node `EventEmitter`（弱类型、难防泄漏、无断线补齐） | `microsoft/vscode` |
| **Mediator（中介者）** | `engine` 聚合宿主与跨聚合协作（`Work` ↔ `AgentRun` ↔ `Lease`） | **串行 Mailbox + Effect/Signal 异步中介**：聚合之间零直接引用、零跨聚合锁，全部通过投递目标邮箱与回流 Signal 协作 | `WorkService` 直接持有并同步调用 `RunService` / `LeaseService` | `xstate` Actor System |
| **Proxy / Facade（代理与外观）** | `StudioClient`（`InProcessStudioClient` vs `RemoteStudioClient`） | **位置透明代理**：CLI（memory/attach）与 Web 均只面向 `StudioClient` 编程，屏蔽内存直调与 HTTP+WS 远程通信差异 | CLI 与 Web 各自手写一套状态同步与请求封装 | `microsoft/vscode` IPC |
| **Factory / Registry（工厂与注册表）** | `EngineRegistry`、`NodeRunnerRegistry`、端口装配 | **显式组合根（Composition Root）**：在 `apps/cli` 或 `packages/server` 入口一次性实例化并注入所有端口，便于测试替换为内存实现 | 全局可变单例（`Registry.getInstance()`）或反射式 DI 容器 | 手动显式 DI、`Effect` Layer |
| **Chain of Responsibility（责任链）** | `server` 鉴权管道（Host/Origin/Token/Ticket）、`assets` 三层覆写、权限规则求值 | **显式类型的纯函数管道 / 有序规则数组**，每步输入输出可见，方便追踪命中规则与单元测试 | 隐式修改共享 `ctx` 的黑盒中间件链 | `mastra` |
| **Composite（组合）** | `PromptTree`、蓝图 `Stage` 分组、资源释放 `DisposableStore` | 数据层用不可变递归树类型；资源层用 `DisposableStore` 将子进程、定时器、流句柄组合为单一释放单元 | 可变双向父子指针树（难以结构共享与回放） | `microsoft/vscode` |

### 3.3 示例：现代 TS 的「Strategy + Registry + Exhaustive Check」写法

```ts
// 1. 判别联合定义契约（protocol）
export type IsolationMode = 'direct' | 'serial' | 'worktree' | 'shadow';

// 2. 窄接口定义策略（engine）
export interface IsolationStrategy {
  readonly mode: IsolationMode;
  prepare(ctx: PrepareContext, signal: AbortSignal): Promise<Result<WorkspaceBinding, StudioError>>;
}

// 3. satisfies 保证新增枚举变体时编译期强制补齐实现（runtime）
export const isolationStrategies = {
  direct: createDirectIsolation(),
  serial: createSerialIsolation(),
  worktree: createWorktreeIsolation(),
  shadow: createShadowIsolation(),
} satisfies Record<IsolationMode, IsolationStrategy>;
```

### 3.4 明确禁用的经典 GoF / OOP 惯例

1. **Singleton（全局单例）**：破坏确定性与并行测试，禁止任何模块级可变单例；统一经由 Composition Root 显式注入。
2. **深度 Template Method 类继承**：用「通用执行骨架函数 + 策略回调/配置对象」替代 `abstract class BaseXxx`（如 `UnifiedStreamParser` 封装通用按行/NDJSON 缓冲骨架，各 CLI 仅注入纯函数解析策略）。
3. **装饰器 IoC 容器（`tsyringe` / `inversify`）**：依赖反射元数据、报错不透明，NaN-Studio 的 7+3 分层用构造函数/工厂参数手动注入已足够清晰。
4. **双分派 Visitor 类体系**：TypeScript 的判别联合 + `switch (node.kind)` + `assertNever` 原生具备静态穷尽检查，无需 `accept(visitor)` 样板代码。

---

## 4. 开工前待对齐事项与落地清单

### 4.1 已发现的仓库规范漂移（需先收敛）
- [docs/README.md](../README.md) 与 [01-kernel-and-events.md](../design/01-kernel-and-events.md) 已确立 **7+3 分层（`engine`、`sys-ops`、`client`）+ Node ≥ 24.15**；
- [.nan-studio/prompts/](../../.nan-studio/prompts/) 下的四个角色提示词已同步到 7+3 与 Node ≥ 24.15（`ns-ts-engineering-taste`、`ns-team-contract`、`ns-role-architect`、`ns-role-core-dev`）。

### 4.2 R0 编码前的最小规范闭环
1. **落盘权威规范文档**：基于本文收敛出 `docs/coding-standards.md`（可执行条款，非调研叙述）。
2. **建立根目录 `AGENTS.md`**：精简提炼目录红线、命令清单与编码铁律，服务所有 AI 编码代理。
3. **同步 `.nan-studio/prompts/`**：对齐 7+3 分层、Node ≥ 24.15 与 `Decider` 术语。
4. **初始化工具链门禁**：落盘 `pnpm-workspace.yaml`、`tsconfig.base.json`、各包 `tsconfig.json`（含 `references` 与 `lib`/`types` 隔离）、`biome.json`（含分包 `overrides` + `noFloatingPromises`）及 `core` 纯净度检查（Biome GritQL 插件或 `scripts/check-core-purity.ts`）。
5. **固化统一总门禁命令**：`pnpm check` 串联 `typecheck` → `lint` → `check:boundaries` → `test`，后续所有提交以绿灯为前提。
