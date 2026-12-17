# NaN-Studio Web · 视觉与主界面交互规格（同步 AGY）

> 状态：已与产品对齐，供 dogfood / UI 改造对照。  
> 参考视觉：`C:\Users\jackynlin\.cursor\projects\D-nan-studio\assets\nan-studio-main-canvas-mock.jpg`（Canvas）、`nan-studio-desk-mock`（Desk）、`nan-studio-login-mock`（登录）。  
> 与 [prompt-dogfood-self-host-nan-studio.md](prompt-dogfood-self-host-nan-studio.md) §1.5 一致；冲突时以**本文件**为准。

---

## 1. 视觉方向：Graphite Instrument（石墨仪器台）

| Token | 值 |
|---|---|
| `--bg` | `#12141a`（暖石墨，忌纯蓝黑） |
| `--surface` | `#1a1d26` |
| `--surface-2` | `#22262f` |
| `--text` | `#e8eaef` |
| `--muted` | `#8b929e` |
| `--accent` | `#e6a23c`（**唯一强调色**：主 CTA / 选中脊 / 激活导航） |
| `--ok` | 苔绿系 |
| `--wait` / Gate 等待 | 深琥珀系 |
| `--ask` | 雾蓝系 |
| `--danger` | 砖红系 |
| `--draft` | 虚线 + 降透明 |
| `--border` | `#2e3340` |
| Display | Syne / Schibsted Grotesk（品牌 **NaN**） |
| UI | IBM Plex Sans |
| Mono | IBM Plex Mono（N0、buildId） |

氛围：Canvas 区极轻正交网格；顶栏可微噪点。禁止霓虹、大渐变、玻璃拟态。

动效 ≥3：进壳 fade、选中脊过渡、Drawer 切换 opacity。

### 禁止

紫配白 / 紫靛渐变、奶油陶土报排、Inter/Roboto 独苗、emoji 图标、圆胶囊海 + 多层阴影、营销贴纸。

---

## 2. 信息架构

```text
Topbar: NaN | Desk | Canvas | More…
         │
         ├─ Desk（原 Overview）— 跨实体 Inbox + 最近 Case/Work；空态 CTA → seed
         └─ Canvas（默认主舞台）— Inbox | Map | Drawer
More: Agents / Blueprints / Settings / Federation（仅 federationEnabled）
```

- **默认路由**：有活动 Case → Canvas；否则 Desk 空态。  
- Federation 仅 A1 显式联邦后出现。

---

## 3. Canvas 三栏交互

| 栏 | 宽 | 职责 |
|---|---|---|
| Inbox | ~240px | 唯一「现在需要你」；分组：**拍板 Gate / 投喂 Wait / 答复 Ask / 确认 Draft** |
| Canvas | flex | 依赖地图；正交连线；灰卡虚线；选中琥珀 2px；同时只展开一个子 Work |
| Drawer | ~400–440px | Gate→Diff+决策链；Wait→投喂；Ask→decide；draft→编辑；Land 重量级二次确认 |

### 关键交互

1. Inbox ↔ Canvas 选中双向高亮。  
2. Draft bar：「确认并开跑」琥珀实心主按钮。  
3. **Latch 徽章**独立（可切换/需确认/禁止），禁止用 isolation 模式染整卡（REVIEW B1）。  
4. Land 视觉重于普通 Approve。  
5. 空态引导 `cmd\seed.bat` 或一键 seed。

---

## 4. 三张预期表面

| 表面 | 预期 |
|---|---|
| **Login** | 一张构图：大 NaN + Studio + 一行说明 + token/Sign In；无侧栏无仪表盘 |
| **Desk** | 左全局 Inbox 分组；右最近列表；非密卡片墙 |
| **Canvas** | 见上三栏 + 底 draft bar（主视觉 mock） |

---

## 5. 落地文件

- `apps/web/src/styles.css` — token / 字体 / 网格  
- `apps/web/src/App.tsx` — Desk+Canvas 主轴 + More  
- `RuntimeCanvasShell.tsx` / `OverviewView.tsx` — 三栏与 Desk  
- 登录门 — 品牌构图  
- T4 e2e 保绿（`data-testid`）

---

## 6. 一眼验收

- [ ] 顶栏 NaN 是主信号  
- [ ] 非 Inter 独苗；强调色为琥珀  
- [ ] Canvas 为默认主舞台；Inbox 四组可见  
- [ ] 选中琥珀脊；draft ≠ 正式卡  
- [ ] 无紫渐变 / 无胶囊海 / 无 AI 套娃脸  
