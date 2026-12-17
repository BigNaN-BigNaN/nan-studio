# UML 工程师制图规范（全量重画）

> 入口：[index.html](./index.html)。页面：`00-overview.html` … `18-hub-federation.html`（M0–M18）。
> 共享：`uml-shared.css` / `uml-shared.js` / `vendor/mermaid.min.js`（全离线）。
> **旧版「零基础故事卡 + 手绘 SVG 检查器」已废弃，禁止再画。**
> 事实来源含 `docs/research/work-canvas-and-case-tree.md`、`hub-federation-and-remote-workspace.md`（升 design 前以 research + UML 为准）。

---

## 版式（已拍板：密实工程页）

每页只允许：

1. **顶栏**：模块标题、一行 scope、design 引用 chips、主题切换  
2. **页内 TOC**（短）  
3. **若干 §**：每节 = 短标题 + 一句技术说明 + **Mermaid 图**（可展开源码）  
4. **对象清单表**：对象 | 包/刻板 | 职责 | 出处  
5. **跨模块接口**：本模块消费/提供的 Port / Command / Event / Effect / Signal  

**禁止**：primer-hero、角色故事卡、痛点/解法文案、手绘 SVG 剧场、右侧契约检查器、超过必要的装饰。

### Mermaid 约定

- 图种：`flowchart` / `classDiagram` / `sequenceDiagram` / `stateDiagram-v2`  
- 类名刻板：`<<protocol>>` `<<core>>` `<<engine>>` `<<runtime>>` `<<server>>` `<<client>>` `<<sys-ops>>` `<<cli>>` `<<port>>` `<<aggregate>>`  
- 字段只画判别字段与 ID/引用；不要全量 DTO  
- 单图 ≤ ~25 节点；超了拆图  
- 名称/标签含特殊字符时加引号；泛型写成 `~T~`；不用 HTML 标签  
- 事实来源：`docs/README.md` + `docs/design/01–23` + 上述 research；不发明文档没有的符号  

### HTML 骨架

```html
<!DOCTYPE html>
<html lang="zh-CN" data-theme="dark">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>M? · … — NaN-Studio UML</title>
<link rel="stylesheet" href="./uml-shared.css" />
</head>
<body>
<div class="app">
  <div class="topbar">…</div>
  <nav class="toc-bar">…</nav>
  <div class="refs">…</div>
  <section class="uml-section" id="sec-…">…</section>
  …
</div>
<script src="./vendor/mermaid.min.js"></script>
<script src="./uml-shared.js"></script>
<script>
  initUmlPage({
    activeModuleId: 'm?',
    sections: [ { id: 'sec-…', num: '1', label: '…' }, … ]
  });
</script>
</body>
</html>
```

图块：

```html
<div class="mermaid-wrap">
  <pre class="mermaid">…mermaid source…</pre>
  <div class="mermaid-src"><details><summary>Mermaid 源码</summary><pre></pre></details></div>
</div>
```

---

## 模块清单

| 页 | 读 | 必画 |
|---|---|---|
| M0 `00-overview` | README §2–§8；01 §1–3、§10 | 7+3 依赖；模块×包落位；`nan work new --start` 端到端 sequence |
| M1 `01-kernel` | 01；02 §8；09 §9.1 | Decider/信封/端口 class；dispatch sequence；StreamHub |
| M2 `02-workflow` | 02；05；20 | FlowIR class；NodeState state；打回/回跳 sequence |
| M3 `03-agent-run` | 06；17（EngineDriver） | Run/Turn class；Turn sequence；Run state |
| M4 `04-workspace` | 07 | Lock/Lease class；Lease state；合回 sequence |
| M5 `05-sys-ops` | 08 | 指令域 class/flowchart；调用与错误映射 |
| M6 `06-persistence` | 03 | Store class；append 事务 sequence；启动恢复 |
| M7 `07-gateway` | 04；09；21（占位） | HTTP/WS class；握手 sequence；WS 补发；ChannelAdapter 仅占位注 |
| M8 `08-config` | 10 | 载入/分层 class；热更新 sequence；内置 orchestrator |
| M9 `09-cli` | 11 | 命令树 flowchart；gate 停下 sequence |
| M10 `10-release` | 12；13 | 三通道；`nan update` paths sequence |
| M11 `11-testing-and-gates` | 14；15 | T0–T4；impact-map；`pnpm check` |
| M12 `12-review-and-web` | 16 + research 画布 | 非聚合；两段式 Diff；**运行态画布壳**（Inbox/Canvas/Drawer）；前端全量重做 |
| M13 `13-assets-native` | 17 | PromptTree；Studio 薄适配 vs native-loop 独立包 |
| M14 `14-agent-center` | 18 + research 画布 | 单拉同构；画布 1 卡；**原地升格**优先 + handoff 兼容 |
| M15 `15-assistant-case` | 19 + research 画布 | 拓扑树；`branch_*`/`join_*`；assist 开关；`canvas.isolation`；注意力三层 |
| M16 `16-flow-authoring` | 20 | FlowDocument / Canvas / FlowIR 三槽（深度蓝图，与运行态画布解耦） |
| M17 `17-channels-extensibility` | 21（收缩为 IM） | **本期不做 IM**；占位与红线 |
| M18 `18-hub-federation` | research Hub（待 22） | 真联邦 B；远端工作区；跑在 Node / 看在 Hub Web；join/同步/转发 |

> 注：`design/23-reliability-and-iteration.md` 为横切工程治理规格（DoD / CI / 兼容回归 / dogfood / 诚实验收），不单开 UML 页（相关门禁见 M11）。

分层红线（01 §10）违反时用 `.note.rose` 标出，不要画成合法依赖。
