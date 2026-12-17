# UI Design Notes — Graphite Instrument（石墨仪器台 · 权威规格版）

> 对齐权威：[temp/web-ui-interaction-spec.md](web-ui-interaction-spec.md) 与 Canvas / Desk / Login 三张 mock。

## 1. 视觉方向与 Palette Tokens

选定工程仪器台语言：**Graphite Instrument（暖石墨仪器台）**，杜绝紫色/靛蓝 AI SaaS 渐变、暖奶油衬线营销页或圆角胶囊堆砌。

| Token | 值 | 语义 |
|---|---|---|
| `--bg` | `#12141a` | 主台面暖石墨底（忌纯蓝黑） |
| `--surface` | `#1a1d26` | 面板、顶栏与卡片基面 |
| `--surface-2` | `#22262f` | 抬升条目与次级面板 |
| `--text` | `#e8eaef` | 高对比正文 |
| `--muted` | `#8b929e` | 辅助标签与次级信息 |
| `--accent` | `#e6a23c` | **唯一主强调色（琥珀黄）**：主 CTA、选中节点 2px 边框、激活导航底条、ID 高亮 |
| `--ok` | `#52a866` | 苔绿：已确认/完成 Work 状态脊、Stage 1 摘要条 |
| `--wait` | `#c98229` | 深琥珀：**投喂（Wait）** 与阻塞虚线 |
| `--gate` | `#e6a23c` | 琥珀：**拍板（Gate）** |
| `--ask` | `#5b8fd9` | 雾蓝：**答复（Ask）**、Join 脊、Stage 2 Patch 条 |
| `--danger` | `#c94a44` | 砖红：**Land** 危险确认框、Reject 按钮、红色门闩 |
| `--draft` | `#6e7685` | **灰卡（Draft）** 虚线 + 降透明 |
| `--border` | `#2e3340` | 1px 仪器边线 |

## 2. 本地离线字体（Bundled via `@fontsource`）

全部字体通过 Vite 打包至 `dist/web/assets/*.woff2`，无外网依赖，离线可开：

- `--font-display`: `'Syne', 'IBM Plex Sans', sans-serif` — 大号 **NaN** 字标、章节标题
- `--font-ui`: `'IBM Plex Sans', sans-serif` — Desk / Canvas / Drawer 正文与操作按钮
- `--font-mono`: `'IBM Plex Mono', ui-monospace, ...` — `N0..Nk`、buildId、Case/Work ID、Diff 补丁

## 3. 信息架构与交互对齐（Desk + Canvas 主轴）

- **Topbar**：大号 **NaN | Studio** + 通道 tag + buildId | 中央主导航 **Desk / Canvas**（激活态 2px 琥珀底条）| 右侧 **Federation**（仅 `federationEnabled` 时出现，A1）+ **More ▾**（Agent Center / Blueprints / Settings）+ Refresh。
- **默认路由**：存在活动 Case 时默认进 **Canvas**；空仓库默认进 **Desk** 展示空态引导与「灌入自研种子」CTA。
- **Canvas 三栏（`244px | 1fr | 416px`）**：
  - 左 Inbox：四动词分组（拍板 Gate / 投喂 Wait / 答复 Ask / 确认 Draft），与 Canvas 节点双向高亮。
  - 中 Map：极轻正交网格、箭头正交连线（Wait 虚线）、左状态脊、Draft 虚线卡、选中琥珀 2px 边框、底部「确认并开跑 ›」实心琥珀 Draft bar。
  - 右 Drawer：Stage 1 Summary（苔绿脊）+ Stage 2 Patch（雾蓝脊）+ Decision Chain 竖线轨迹 + 轻量 `Approve Gate` vs 重型砖红框 `Land... -> Confirm Land` 二次确认。
- **B1 Latch 独立徽章**：`isolation-mode` 与 `isolation-latch`（`idle | green | yellow | red`）分离展示，绝不把 `isolation=direct` 当红灯染色。
