# AGY 任务：按规格升级 NaN-Studio Web 视觉与主界面交互

> 全文丢给 AGY orchestrator。仓库：`D:\nan-studio`。  
> **只做 Web UI / 主壳交互**，对齐已拍规格；不改协议语义、不做 IM、不静默 land。

---

## 权威（必须按此落地）

1. **[temp/web-ui-interaction-spec.md](web-ui-interaction-spec.md)** — 视觉 token、IA、三栏交互、验收清单（**主权威**）  
2. 预期图（对照气质，不必像素级临摹）：  
   - Canvas：`C:\Users\jackynlin\.cursor\projects\D-nan-studio\assets\nan-studio-main-canvas-mock.jpg`  
   - Desk：`...\assets\nan-studio-desk-mock.jpg`  
   - Login：`...\assets\nan-studio-login-mock.jpg`  
3. Dogfood 总规划中的 UI 段：[temp/prompt-dogfood-self-host-nan-studio.md](prompt-dogfood-self-host-nan-studio.md) §1.5（与上者冲突时以 **web-ui-interaction-spec** 为准）  
4. REVIEW B1：latch 勿用 isolation 模式冒充红黄绿 — [docs/REVIEW-OVERNIGHT.md](../docs/REVIEW-OVERNIGHT.md)

---

## 目标

把现有「Inter + 蓝黑 AI 后台」升级为 **Graphite Instrument（石墨仪器台）**，主界面改为 **Desk + Canvas 主轴**，Canvas 为默认驾驶舱（Inbox | Map | Drawer）。

成功一眼：顶栏大号 **NaN**、琥珀强调色、非 Inter 独苗、无紫渐变套娃脸；Inbox 四组；选中琥珀脊；Land 比 Approve 更重。

---

## 必做清单

### A. 设计系统
- 重写 `apps/web/src/styles.css`：完整 CSS 变量（见规格表）；`--accent: #e6a23c`  
- 接入字体：Display（Syne 或 Schibsted Grotesk）+ IBM Plex Sans + IBM Plex Mono（`@fontsource` 或等价，构建进 `dist/web`）  
- Canvas 区极轻正交网格；禁止紫渐变 / 圆胶囊海 / 多层阴影 / emoji 图标  

### B. 壳与导航（`App.tsx`）
- 顶栏：品牌 NaN 主信号 + Desk / Canvas 主导航 + More（Agents、Blueprints、Settings、Federation 仅启用时）  
- 默认进 Canvas（有活动 Case 时）；否则 Desk  
- 登录门：一张构图（大 NaN + 短说明 + token），对照 login mock  

### C. Desk（`OverviewView`）
- 左：全局 Inbox，分组 拍板/投喂/答复/确认  
- 右：最近 Case/Work 列表（轻行，非卡片墙）  
- 空态 CTA → seed / 说明 `cmd\seed.bat`  

### D. Canvas（`RuntimeCanvasShell`）
- 三栏比例：Inbox ~240 / Map flex / Drawer ~400–440  
- Inbox 四组 + 点击联动选中与 Drawer 首屏（Gate→Diff；Wait→投喂；Ask→decide；draft→编辑）  
- 节点状态脊；draft 虚线可分；选中琥珀 2px  
- Draft bar：「确认并开跑」琥珀实心  
- Latch **独立徽章**（B1）；禁止 isolation=direct 整卡当红灯  
- Land 二次确认，视觉重于 Approve  
- 尽量按 edges 画连线（有则做；至少 wait/join 关系可见）  

### E. 其它页
- Agents / Blueprints / Settings / Federation：**同一 token**，禁止另起皮肤  

### F. 质量
- 重跑 `tests/e2e/web/**` 全绿；选择器靠 `data-testid`  
- `pnpm check` 绿；`pnpm build:release` 后静态资源含字体  
- 在 `temp/DOGFOOD-ACCEPTANCE.md` 或 `temp/ui-notes.md` 勾选规格 §6 一眼验收  

---

## 不做

- 重写后端 / 联邦协议大改  
- IM、营销落地页式英雄区  
- 像素级复制 mock（气质与结构对齐即可）  

---

## 粘贴头

```text
按 D:\nan-studio\temp\prompt-web-ui-graphite-instrument.md 执行。
权威：temp/web-ui-interaction-spec.md + assets 下三张 mock（Canvas/Desk/Login）。
升级 Web 为石墨仪器台：琥珀强调色、NaN 品牌、Desk+Canvas 主轴、Canvas 三栏 Inbox/Map/Drawer；修 REVIEW B1 latch；T4 web e2e 与 pnpm check 保绿。
不做 IM、不改协议大语义、禁止紫渐变 AI 套娃脸。
```
