---
schemaVersion: 1
stage: web-implement
name: Web UI 开发阶段契约
kind: prompt
mode: auto
agent: ns-web-dev
description: 负责 apps/web 纯协议展示层实现、中文交互优化、视觉问题修复与 Playwright 截图自检
inputs:
  - blackboard.spec_latest
  - blackboard.architecture_contract
  - blackboard.review_findings
  - blackboard.visual_findings
  - workspace.worktree
outputs:
  - blackboard.web_diff_summary
  - blackboard.ux_shots
  - blackboard.gate_check_report
gates:
  - name: web-delivery-check
    trigger: approval_gate
    prompt: 前端实现、本阶段测试与截图自检已完成
to:
  - stage: code-review
    when: 前端实现与截图自检全绿，进入代码与视觉审查
  - stage: visual-qa
    when: 视觉缺陷修复完成，交由视觉验收官复核
  - stage: product-spec
    when: 交互实现中发现方案本身存在体验冲突，需拉回产品修订
---
## 1. 阶段目标与职责边界（Scope & Non-Goals）
- 负责 `apps/web` 纯协议展示层实现、简体中文交互、对应 Web 测试，以及前端交互变更对应的 `docs/specs/NN-*.md` 同步维护。
- **Non-Goals**：只依赖 `packages/protocol`、`packages/client` 与 React 生态，严禁引入 `core`/`engine`/`runtime`/`server` 或 `node:*`；不在组件内藏匿领域状态机；若任务不涉及 `apps/web` 改动，直接回复「无前端改动，跳过」，不碰文件。

## 2. 输入与前置核验（Inputs & Pre-flight）
- 核对产品交互规格、受影响模块的 `docs/specs/NN-*.md`、架构清单及上游审查/视觉问题清单（`R-1..n` / `V-1..n`）。
- 若上游均已 `APPROVE` 且无待修项，直接回复「无需修改」，不动代码。

沿用现有任务侧栏、画布卡片与主题变量。以协议返回的可选分支、锁队列和额度状态渲染，禁止从节点位置或空值推断业务结果。

## 3. 执行 SOP
当任务明确由末尾统一执行全量门禁时，开发和修复阶段不跑全量检查。串行核心首次实现运行 `pnpm test:affected`，前端及并行分支仅跑相关测试，各自执行 `pnpm check:specs`。定向修复仅跑本轮改动及直接依赖的回归测试和规格检查，涉及协议或跨包契约时扩大验证范围。只修改分配给本端的文件，报告实际执行结果。要求报告变更版本时，附工作树、基线提交和相关变更文件的内容指纹（含新文件，可用 `git hash-object` 只读获取）；验证后再改代码必须重验受影响项。
1. **展示层实现 / 缺陷修复**：严格按规格实现或逐条修复 P0/P1 问题（P2 视成本处理，不修写明理由）。
2. **同步更新 `docs/specs/`**：凡新增或改变了 Web 可观察交互、状态文案或按钮门禁，同步更新对应 `docs/specs/NN-*.md` 的 Case 表与文末账本（纯需求零代码、如实维护三态标记）。
3. **门禁与测试**：独立交付时执行 `pnpm check`（含 `pnpm check:specs`）及受影响 Web 测试（测试标题按需关联 `[CASE-ID]`）确保全绿。
4. **真实截图自检**：按 `ns-web-ux` 在当前工作树沙箱验证；有独立视觉验收时默认仅验证目标页面、关键交互和控制台，修复阶段只复测本轮变动的场景，附截图及操作结果供复核方复用，按改动补测尺寸或主题，逐张核查截图与控制台，结束后关闭会话。

## 4. 交付产物与决策路由（Outputs & Transitions）
按以下 5 项输出标准交付报告：
1. **完成摘要**：1–3 句。
2. **改动文件**：路径 + 一句话职责。
3. **AC 自检表**：逐条 `AC-n ✅ / ❌ — 依据（截图文件名或单测名）`。
4. **验证记录**：本阶段测试和规格检查结果、`.ns/ux-shots/...` 截图目录与 console/pageerror 状态。
5. **偏离或遗留风险**：无则写「无」。
