# M1 里程碑验收报告（M1-ACCEPTANCE）

对应任务规范：`D:\nan-studio\temp\prompt-m1-zh-agents-workspace-chat.md`  
默认验证通道：`dev`（`~/.ns-dev`，端口 `47220`，未触碰 `~/.ns` 生产目录）

> [!NOTE]
> **诚实口径声明**
> - 本报告严格区分 **CI/本地自动化验证（基于 Fake CLI 与本地 Mock OpenAI Server）** 与 **本机真实外部 CLI / 在线 API Key 手工实测**。
> - 无 API Key 或未执行真机在线推理的真实 CLI 场景统一标注为 ⚠️（需人工按 [M1-ENGINE-MANUAL.md](file:///D:/nan-studio/temp/M1-ENGINE-MANUAL.md) 完成终端登录/填 Key 后现场签收），绝不以 Fake 结果冒充真机在线通过。

---

## 1. 验收项逐条核对

| 编号 | 验收目标 | 状态 | 自动化与本地实证说明 |
| --- | --- | --- | --- |
| 1 | **全中文 Web 界面与主入口调整** | ✅ 已通过自动化 | 页面 `<title>`、`工作区`/`智能体`/`单聊`/`设置` 主导航、`更多` 次级入口及所有交互文案已全中文化；保留 Graphite Instrument 令牌与英文 `data-testid`。`tests/e2e/web/m1-workspace-and-chat.e2e.test.ts` 验证默认落地 `/` 为「工作区」且单机隐藏联邦。 |
| 2 | **任意本地目录工作区初始化 + `<root>/.ns/`** | ✅ 已通过自动化 | 去除 CLI 与 Server 对 `D:\nan-studio` 与 `pnpm check` 的硬编码；Web 端通过内置本地目录浏览弹窗（`GET /api/workspaces/browse`，支持盘符/快捷目录与关键字筛选）挑选任意目录后自动检测拓扑并初始化 `<root>/.ns/{agents,assets/{prompts,rules,skills,mcp},flows}/` 与 `README.md`；已移除 Pack 方案。`tests/e2e/m1-workspace-assets-chat.e2e.test.ts` 与 Web E2E 通过。 |
| 3 | **全仓 `.ns` / `~/.ns` / `~/.ns-dev` 目录体系** | ✅ 已通过自动化 | 默认 channel home 统一为 `~/.ns`（47120）与 `~/.ns-dev`（47220）；工作区配置与运行时同步统一使用 `<root>/.ns/`、`synced-assets/`、`attachments/`，并已移除 `.nan-studio` 兼容逻辑。`config.int.test.ts`、`store.int.test.ts`、`m1-workspace-assets-chat.e2e.test.ts` 验证通过。 |
| 4 | **智能体 + 提示词资产可浏览选用与热刷新** | ✅ 已通过自动化 | 内置 `researcher`/`developer`/`reviewer`/`orchestrator` 已更新中文名称与默认规则/技能资产（含 byte parity 单测）；支持 Web 只读预览资产原文、查看覆盖层级说明、手动刷新与热监听；可在智能体详情直接覆写引擎并新建单聊。 |
| 5 | **单聊五引擎打通（`agy`/`cursor`/`codebuddy`/`codex` + `native`）与无 Key 明确中文报错** | ✅（Fake/Mock 全通）<br>⚠️（真机在线待人工逐一签收） | • **已自动化验证**：`engines.int.test.ts`、`m1-workspace-assets-chat.e2e.test.ts`、`m1-workspace-and-chat.e2e.test.ts` 覆盖 4 家 fake CLI 的 `probe`、两轮 `--resume` 续聊、`auth_error` 触发中文 `ENGINE_AUTH_REQUIRED`、`abort` 中止，以及 `native` 缺配置 `ENGINE_AUTH_REQUIRED` 拦截 + Mock OpenAI 多轮与中文 `ask` 授权闭环。<br>• **真机本地非破坏性探测**：验证 `agy`（1.5.32，`models` 可列）、`cursor-agent`（`Logged in as jackynlin@tencent.com`、`--list-models` 可列）、`codebuddy`（2.179.3，npm shim 可解析）、`codex`（0.163.0，`Not logged in`）真实 CLI 发现与参数行为；真实在线多轮消耗额度测试需人工按 `M1-ENGINE-MANUAL.md` 执行。 |
| 6 | **启动脚本（`cmd/start.bat`、`cmd/web.bat`）默认 `dev` 且无强制 dogfood seed** | ✅ 已改并静态检查 | 已更新 UTF-8 编码输出、默认 `dev`（`~/.ns-dev`）、自动打开 `/` 与中文引导提示，移除强绑 `dogfood seed`。未在本会话中长期驻留人工点击 `.bat` GUI 弹窗。 |
| 7 | **不回归既有核心链路与 7+3 边界** | ✅ 已通过自动化 | `pnpm check`（含 `tsc -b`、`biome check`、`check-core-purity`、`check-impact-map`、`test:fast`）及回归 E2E（`cli`、`dogfood`、`chat-and-case`、`gateway`、`web/canvas-and-review`、`web/federation`）全部通过。 |
| 8 | **M1 文档交付物完整** | ✅ 已交付 | 已产出 [m1-workspace-and-chat.zh.md](file:///D:/nan-studio/docs/runbooks/m1-workspace-and-chat.zh.md)、[M1-ENGINE-MANUAL.md](file:///D:/nan-studio/temp/M1-ENGINE-MANUAL.md) 与本文件 [M1-ACCEPTANCE.md](file:///D:/nan-studio/temp/M1-ACCEPTANCE.md)。 |

---

## 2. 本阶段延续/后置范围确认（未越界）

按任务边界约束，以下内容保持后置或未开启：
- **未开启 IM 通道**：`settings.channels` 维持空数组与单机校验不变。
- **未静默执行 `lease.land`**：仅在显式工作流动作下触发。
- **未实施 Pack / Binding 方案**：采用清晰简洁的 `<root>/.ns/` 骨架。
- **Canvas / Case / 蓝图 / 联邦**：保留既有回归绿灯，在 Web 顶栏中收敛至「更多」菜单，不再作为默认首页抢占工作区/单聊主入口。

---

## 3. 交付清单与测试实证索引

- **中文运行手册**：[docs/runbooks/m1-workspace-and-chat.zh.md](file:///D:/nan-studio/docs/runbooks/m1-workspace-and-chat.zh.md)
- **引擎手工联调清单**：[temp/M1-ENGINE-MANUAL.md](file:///D:/nan-studio/temp/M1-ENGINE-MANUAL.md)
- **新增与改造核心实现**：
  - 协议/核心/调度：[error.ts](file:///D:/nan-studio/packages/protocol/src/kernel/error.ts)、[state.ts](file:///D:/nan-studio/packages/protocol/src/run/state.ts)、[commands.ts](file:///D:/nan-studio/packages/protocol/src/run/commands.ts)、[workspace/config.ts](file:///D:/nan-studio/packages/protocol/src/workspace/config.ts)、[decider.ts](file:///D:/nan-studio/packages/core/src/run/decider.ts)、[host.ts](file:///D:/nan-studio/packages/engine/src/host.ts)
  - 引擎/配置/工作区初始化：[adapters.ts](file:///D:/nan-studio/packages/runtime/src/engines/external/adapters.ts)、[driver.ts](file:///D:/nan-studio/packages/runtime/src/engines/external/driver.ts)、[stream-parser.ts](file:///D:/nan-studio/packages/runtime/src/engines/stream-parser.ts)、[native-adapter.ts](file:///D:/nan-studio/packages/runtime/src/engines/native-adapter.ts)、[channels/home.ts](file:///D:/nan-studio/packages/runtime/src/channels/home.ts)、[config/loader.ts](file:///D:/nan-studio/packages/runtime/src/config/loader.ts)、[workspace/ops.ts](file:///D:/nan-studio/packages/runtime/src/workspace/ops.ts)、[workspace/pick-directory.ts](file:///D:/nan-studio/packages/runtime/src/workspace/pick-directory.ts)
  - 服务/客户端/CLI/Web/启动脚本：[http.ts](file:///D:/nan-studio/packages/server/src/http.ts)、[remote-client.ts](file:///D:/nan-studio/packages/client/src/remote-client.ts)、[workspace.ts](file:///D:/nan-studio/apps/cli/src/commands/workspace.ts)、[run.ts](file:///D:/nan-studio/apps/cli/src/commands/run.ts)、[engine.ts](file:///D:/nan-studio/apps/cli/src/commands/engine.ts)、[apps/web/src/App.tsx](file:///D:/nan-studio/apps/web/src/App.tsx)、[cmd/start.bat](file:///D:/nan-studio/cmd/start.bat)、[cmd/web.bat](file:///D:/nan-studio/cmd/web.bat)
- **自动化验证套**：
  - 全量硬门禁：`pnpm check`（typecheck、biome、boundaries、test:fast）
  - 集成测试：`engines.int.test.ts`、`config.int.test.ts`、`store.int.test.ts`、`server.test.ts`
  - Node E2E：`m1-workspace-assets-chat.e2e.test.ts`、`cli.e2e.test.ts`、`dogfood.e2e.test.ts`、`chat-and-case.e2e.test.ts`、`gateway.e2e.test.ts`
  - Web Playwright E2E：`web/m1-workspace-and-chat.e2e.test.ts`、`web/canvas-and-review.e2e.test.ts`、`web/federation.e2e.test.ts`
