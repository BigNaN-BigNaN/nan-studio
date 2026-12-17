# NaN-Studio 过夜全量交付验收报告（ACCEPTANCE-OVERNIGHT）

> 依据权威：[`docs/README.md`](README.md)、[`docs/design/01–22`](design/22-hub-federation-and-remote-workspace.md)、`docs/uml/M0–M18`、[`docs/research/work-canvas-and-case-tree.md`](research/work-canvas-and-case-tree.md)、[`docs/research/hub-federation-and-remote-workspace.md`](research/hub-federation-and-remote-workspace.md)。
> 口径承诺：**只陈述本次实测运行通过的能力，真实标出占位/未联网/次日优化项**；严禁静默 `lease.land`、严禁默认开启联邦壳、严禁实现 IM SDK。

---

# 1. 启动说明书

> **日常 Dogfood 自研**：请优先使用 [`docs/runbooks/dogfood-self-host.md`](runbooks/dogfood-self-host.md) 与 [`temp/DOGFOOD-ACCEPTANCE.md`](../temp/DOGFOOD-ACCEPTANCE.md)。  
> **瘦 Demo 与富 Seed 区别**：`pnpm nan demo` 仅创建最小随机 `demo-case-*` + `demo-work-*` 供旧测试兼容；`pnpm nan dogfood seed`（或 `cmd\start.bat` / `cmd\seed.bat`）会幂等登记本仓 Workspace `nan-studio-self`、灌入含草稿灰卡/阻塞 Wait/Join 的 `self-host-boot` Case 与带 Gate 的 `work-self-host-gate`。

### 1.1 单机默认模式（默认零联邦壳，`127.0.0.1` 回环）

```powershell
# 开发通道（~/.ns-dev，端口 47220；绝不触碰 ~/.ns）
pnpm nan server start
pnpm nan web              # 签发一次性登录 ticket URL 并在浏览器打开
pnpm nan demo             # 创建示例 Case 与 Work 并跑通模拟执行

# 或使用打包产物运行（需先执行 pnpm build:release）
node dist/server.js --channel dev
node dist/cli.js web --channel dev
```

### 1.2 显式 Hub 联邦 + 双 Node 启动步骤（H8 显式启用）

```powershell
# 1. 启动 Hub（独立 home，显式 --federated-bind，角色 hub 或 both）
node dist/cli.js hub init --home D:\tmp\nan-hub --port 47300 --roles hub --node-id hub-main --join-token my-secret-token

# 2. 启动 Node A 并加入 Hub
node dist/cli.js hub join http://127.0.0.1:47300 --token my-secret-token --home D:\tmp\nan-node-a --port 47301 --node-id node-a --roles node

# 3. 启动 Node B 并加入 Hub
node dist/cli.js hub join http://127.0.0.1:47300 --token my-secret-token --home D:\tmp\nan-node-b --port 47302 --node-id node-b --roles node

# 4. 在 Hub 侧查看成员、同步摘要、签发 Web 控制台或转发指令/看 Diff
node dist/cli.js hub members --home D:\tmp\nan-hub
node dist/cli.js hub workspaces --home D:\tmp\nan-hub
node dist/cli.js hub sync --home D:\tmp\nan-hub
node dist/cli.js web --home D:\tmp\nan-hub
```

---

## 2. 模块逐项验收表（对照 Prompt §2 19 行）

| 域 | 规格 | 状态 | 实现落点与实测证据 | 说明 / 限制 |
|---|---|---|---|---|
| **工程骨架** | 15、README 7+3 | ✅ | `pnpm-workspace.yaml`、`tsconfig.json`、`biome.json`、`scripts/check-{core-purity,impact-map}.ts`、`AGENTS.md`；`pnpm check` 全绿 | AST 边界扫描 + impact-map 校验已纳入硬门禁 |
| **内核** | 01、UML M1 | ✅ | `packages/protocol/src/**`、`packages/core/src/kernel/decider.ts`、`packages/engine/src/{host,mailbox,stream-hub,factory}.ts` | `core` 纯同步零异步/零 `Date`/零 `node:*` 已由 `check-core-purity` 验证 |
| **Work/FlowIR** | 02、05、UML M2 | ✅ | `packages/core/src/flow/{expr,dominance,compile}.ts`、`packages/core/src/work/decider.ts`、`tests/e2e/workflow.e2e.test.ts` | `compile.spec.test.ts`(6)、`work/decider.spec.test.ts`(4)、`prop.test.ts`(1) 与 T3 workflow E2E 全过 |
| **AgentRun/引擎** | 06、UML M3 | ⚠️ | `packages/core/src/run/decider.ts`、`packages/runtime/src/engines/{stream-parser,native-adapter,registry,node-runner}.ts`、`external/{adapters,driver}.ts` | 四家 CLI（agy/cursor/codebuddy/codex）已由 `tests/fakes/engines/*` + `tests/fixtures/*` + `engines.int.test.ts` + `gateway.e2e.test.ts` 验证；未在测试中调用联网真实付费外部 CLI |
| **工作区/租约** | 07、22、UML M4 | ✅ | `packages/core/src/{lease,locks}/decider.ts`、`packages/runtime/src/workspace/ops.ts`、`packages/runtime/src/review/service.ts` | direct/worktree/shadow、资源锁、dirty-carry、显式 `lease.land`、孤儿扫描、`canvas.isolation`、`FederatedWorkspace`；`workspace.int.test.ts` + `gateway.e2e.test.ts` 全过 |
| **sys-ops** | 08、UML M5 | ✅ | `packages/sys-ops/src/{envelope,git,proc,env,fs,cli}.ts` (`dist/sys.js`) | `sys-ops.int.test.ts` **11/11** 全过（含 PS 5.1 短路改写、进程树回收、git worktree/CAS update-ref） |
| **持久化** | 03、UML M6 | ✅ | `packages/runtime/src/store/{migrations/0001_initial.sql,event-store,stream-store,blob-store,lock,process-registry}.ts` | SQLite WAL + `global_pos` + 内联投影 + `ExclusiveFileLock studio.lock`；`store.int.test.ts` **4/4** 全过 |
| **server/网关** | 04、09、22、UML M7 | ✅ | `packages/server/src/**`、`packages/client/src/remote-client.ts` | 10 步启动、`--successor-of`、idle 重启、Idempotency-Key + 422、`If-Match` 412、WS `nan.v1`、`FederatedCommand`；`client`(9) + `server`(3) + `server-lifecycle`/`gateway` E2E 全过 |
| **配置/Agent** | 10、UML M8 | ✅ | `packages/runtime/src/config/{frontmatter,loader,watcher,migrate/index,builtin-defaults}.ts`、`resources/builtin/**` | 三层覆写、300ms 热更新防抖（已修复 Windows `8.3` 短路径 `realpathSync.native` 崩溃问题）、builtin `orchestrator`；`config.int.test.ts` 全过 |
| **CLI** | 11、UML M9 | ✅ | `apps/cli/src/**` (`dist/cli.js`) | `work/run/case/config/workspace/engine/server/admin/hub/web/update/demo`、`--json`、退出码 0/2/3/4、凭证通道护栏；`cli.e2e.test.ts` 全过 |
| **本机通道** | 12、UML M10 | ✅ | `packages/runtime/src/channels/home.ts`、`packages/server/src/auth.ts`、`tests/sandbox/src/index.ts` | prod/dev/test home/port/cookie `nan_sid_<channel>_<port>` 隔离与凭证通道校验；T4 cookie 隔离用例实测通过 |
| **发布更新** | 13 | ⚠️ | `tsdown.config.ts`、`scripts/build-release.ts`、`apps/cli/src/commands/update/{update,detached}.ts` | `pnpm build:release` 产出 `dist/{cli,sys,server}.js` + `dist/web/` 且零 `.node`；`update.e2e.test.ts` 验证 prod-only 守卫/24h 缓存/Windows 分离换包；未执行真实公网 `npm publish --provenance` |
| **测试** | 14、UML M11 | ✅ | `tests/sandbox/src/index.ts`、`tests/impact-map.json`、`scripts/test-affected.ts`、T0–T4 全套件 | `pnpm test:all` **27/27 文件、78/78 用例全过**；`check-impact-map` 零 warning；`pnpm test:affected --dry-run` 正常 |
| **Review/Web** | 16 + research、UML M12 | ✅ | `apps/web/src/{App,studio/StudioContext,views/{RuntimeCanvasShell,caseLayout,OverviewView,FederationView}}.tsx` | Inbox 按动词分组（`拍板(gate) / 投喂(wait) / 答复(permission) / 确认规划(draft)`）+ Drawer 首屏随节点类型联动 + `isolation` 与 `switchLatch` 分离（默认 `idle`，仅切换或预检回显真实门闩）+ 边驱动正交分层布局 + Wait 虚线 + 子 Work 单卡互斥展开 + 两段式 Diff + `decision_chain` + 显式 Land 确认；T4 Playwright 实测全过 |
| **assets/native-loop** | 17、UML M13 | ⚠️ | `packages/native-loop/src/**`、`packages/runtime/src/assets/prompt-assembler.ts` | `native-loop` 硬解耦（0 `@nan-studio/*` 依赖），`loop.spec.test.ts` **10/10** 通过；PromptTree 与外部 CLI `synced-assets` 已接通，未接真实付费 API Key 跑联网对话 |
| **Agent 中心/单拉** | 18、UML M14 | ✅ | `apps/web/src/views/{OverviewView,AgentCenterView}.tsx`、`packages/engine/src/host.ts` | 同构 Run+Lease；C0 单聊卡通过 `run.handoff` + `case.claim_handoff` 原地升格进 Case 画布 |
| **助理/Case** | 19 + research、UML M15 | ✅ | `packages/core/src/case/decider.ts`、`packages/runtime/src/assistant/planner.ts`、`apps/web/src/views/RuntimeCanvasShell.tsx` | 拓扑活树、`branch_*`/`join_*`（助理默认禁止 `branch_remove`/`join_remove`）、灰卡 draft 事件、Wait 投喂、`canvas.isolation` 默认 `parallel` + 锁闩、assist 开关、`DefaultAssistantPlanner` 走正式 `Run(origin=assistant)` 与注入 ports；`case/decider.spec.test.ts`(3) + `planner.spec.test.ts`(2) + `chat-and-case.e2e.test.ts` + T4 全过 |
| **Flow 编写** | 20、UML M16 | ⚠️ | `apps/web/src/views/BlueprintView.tsx`、`packages/runtime/src/config/loader.ts` | JSON 源码编辑 + 节点位置微调 + 独立 `.canvas.json` 侧车落盘与校验；**非 design 20 引脚/连线编辑器（留作编写面 M2）**；T4 Playwright 实测落盘通过 |
| **IM** | 21、UML M17 | ✅ | `packages/server/src/channels/index.ts`、`apps/web/src/views/SettingsView.tsx` | 按要求**仅占位无 SDK**，`settings.channels` 非空触发 `CONFIG_FEATURE_UNAVAILABLE`（`cli.e2e.test.ts` 验证） |
| **Hub 联邦** | 22、research H*/A*、UML M18 | ✅ | `packages/server/src/federation/{directory,sync,proxy,index}.ts`、`apps/cli/src/commands/hub.ts`、`apps/web/src/views/FederationView.tsx` | H7 join + 显式 `FederatedNodeSummaryDto`（`/api/federation/summary`）与严格事件枚举白名单（永不含 `case.*`/`turn.frame`/transcript/patch/blob）+ `FederatedCommand` 转发 + Hub Case 跨机在 Node B 落 Work/Lease 与远程 Gate 转发 + H6 两段式 Diff 代理 + A4 blob 按需取 + offline 拦截；`server.test.ts`(3) + `federation.e2e.test.ts`(2) + T4 web `federation.e2e.test.ts` 全过 |

---

## 3. Web Playwright 自动化验收证据（T4，Chrome 159 headless）

| 测试文件 | 覆盖场景 | 结果 |
|---|---|---|
| [`tests/e2e/web/canvas-and-review.e2e.test.ts`](../tests/e2e/web/canvas-and-review.e2e.test.ts) | 1. 默认单机模式隐藏 `nav-federation`（A1）<br>2. C0 单聊卡发送并在原地升格进入 `Inbox / Canvas / Drawer` 三栏画布；验证 `isolation=parallel` 与 `switchLatch=idle` 分离（切至 `direct` 后 latch 为 `green`）、Inbox 4 动词分组与 Drawer 首屏联动、按边/Wait/Join 分层布局与 Wait 虚线、子 Work 单卡互斥展开、灰卡编辑与 `Confirm`<br>3. 带 Gate 的 Work + Worktree Lease 挂载：拦截网络请求证实点击文件行前**未请求** `/diff/file`，点击后加载 Stage 2 patch；审批后 `decision_chain` 显示 `approved`；显式点击 `Land...` → `Confirm Land` 后主分支文件内容才更新<br>4. Blueprint 页面移动节点并保存 `flows/feature-blueprint.json` 与独立侧车 `flows/feature-blueprint.canvas.json`<br>5. AC-I4：`prod` 与 `dev` 双通道登录各自写入 `nan_sid_prod_<port>` 与 `nan_sid_dev_<port>` `HttpOnly` Cookie | ✅ 2/2 通过 |
| [`tests/e2e/web/federation.e2e.test.ts`](../tests/e2e/web/federation.e2e.test.ts) | 6. 1-Hub + 2-Node（`node-a` / `node-b`）：Hub Web 显示 `Federation` 导航并列出在线成员与远端 Work；点击远端 Work 通过 Hub 代理拉起两段式 Diff 补丁；停掉 `node-b` 并同步两次后 UI 状态更新为 `offline` | ✅ 1/1 通过 |

---

## 4. 全量门禁执行记录（Review 整改后实测）

- `pnpm check`（`tsc -b` + `biome check .` **0 warnings** + `check-core-purity` + `check-impact-map` **0 warnings** + `test:fast` 11 files / 41 tests）→ **exit 0**
- `pnpm build:release`（Vite 构建 `dist/web` + tsdown 打包 `dist/{cli,sys,server}.js`，零 `.node`）→ **exit 0**
- `pnpm test:all`（`protocol`, `core`, `engine`, `sys-ops`, `native-loop`, `runtime`, `server`, `client`, `e2e` + T4 Web）→ **27/27 文件、78/78 用例全部通过**
- `pnpm test:affected --dry-run` → **exit 0**

---

## 5. 次日补丁优先级（建议）

1. **真实模型 / 外部 CLI 手工冒烟（高）**：在本机有 API Key / 已登录的 `agy`/`codex`/`cursor`/`codebuddy` 环境下跑一次真实 `nan run send`，补录非替身场景表现。
2. **蓝图拖拽交互增强（中）**：`BlueprintView` 当前支持节点增量位移调节、JSON 编辑与 `.canvas.json` 侧车落盘；次日可加鼠标指针自由拖拽画布连线编辑。
3. **tsdown `define` 选项清理（低）**：`tsdown` 构建时打印 `For the "define". Invalid key` 警告（功能因 `typeof __NAN_BUILD_*__` 运行时回落不受影响），可在 `tsdown.config.ts` 按当前 `tsdown@0.12` schema 调整为 `env` 或移除警告项。
4. **CI 流水线与 npm Provenance 发布验证（中）**：在 GitHub Actions 三平台 runner 上接通 `npm publish --provenance` 与带缓存的 `playwright install chromium`。
