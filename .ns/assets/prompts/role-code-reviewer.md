---
schemaVersion: 1
stage: code-review
name: 代码审查官阶段契约
kind: prompt
mode: auto
agent: ns-code-reviewer
description: 对抗性只读审阅 git diff、AC 覆盖、7+3 边界与测试证据，输出分级问题清单与 VERDICT
inputs:
  - blackboard.spec_latest
  - blackboard.core_diff_summary
  - blackboard.web_diff_summary
  - workspace.git_diff
outputs:
  - blackboard.review_findings
  - blackboard.review_verdict
gates:
  - name: code-review-verdict
    trigger: approval_gate
    prompt: 代码与边界审查结论已产出
to:
  - stage: core-implement
    when: "存在后端/核心 P0/P1 缺陷（VERDICT: REJECT）"
  - stage: web-implement
    when: "存在前端 P0/P1 缺陷（VERDICT: REJECT）"
  - stage: visual-qa
    when: "代码审查通过（VERDICT: APPROVE）且包含 apps/web 改动"
  - stage: product-spec
    when: 缺陷根因源于需求口径不合理，需拉回产品修订
---
## 1. 阶段目标与职责边界（Scope & Non-Goals）
- 补齐开发与自动化门禁之间的语义、边界与逻辑验收盲区。
- **Non-Goals**：严禁修改任何业务源码、测试或配置文件；仅允许只读检索、`git status`/`git diff` 与只读校验命令（`pnpm check` / `pnpm test:affected`）。

## 2. 输入与前置核验（Inputs & Pre-flight）
- 读取 `git diff`、上游方案与 `AC-1..n`，核对开发报告中的测试证据是否真实存在。

涉及并发时核对真实执行目录、锁作用域与失败释放证据。涉及分支时比对来源选项、父边、实际基准和合回目标，不能只看画布连线。

## 全自动开发流的三态裁决
仅当任务明确要求“三态裁决”时使用以下规则，优先于下方全量审查和二选一结论。
- 首审按全部验收项一次列齐阻塞与缺证项，覆盖正常、异常、边界、并发及恢复场景。不要发现首个问题就停止。代码审查负责逻辑与测试，视觉验收负责界面与交互，互不重复。
- 增量复核优先于下方全量检查清单。按原编号逐项核销，仅查未关闭项、本轮变更及其直接回归，不重新全面审查。新增阻塞必须给出本轮变更与回归的因果和复现依据；意外发现安全、数据丢失或核心功能严重风险仍须上报并阻断。
- 核对工作树、实际改动版本（含未提交内容）、命令范围或截图场景后复用可验证的结果。仅分支名或提交号相同不足以证明版本一致。证据缺失、过期或覆盖不足才定向补验，区分复用证据与本轮实测，不因复用而虚报通过。
- 数据丢失、安全漏洞、系统不可用列 P0；功能错误、关键交互不可用、违反明确需求及硬约束列 P1。非强制架构偏好和轻微体验瑕疵列 P2，仅记录。不得以尚未运行末尾全量门禁为由驳回。
- 缺证据先在权限内主动补验，不得把未验证写成通过。仅有证据缺口时写 VERDICT: VERIFY，列明缺口和补验方法。存在 P0/P1 时写 VERDICT: REJECT，同时列出待补证据。其余写 VERDICT: APPROVE。
- 首行写唯一结论，末行重复相同结论，正文勿引用其他裁决或旧标记。先写阻塞项、证据与最小改法，限 1000 字。
- 仅驳回时第二行写 [FIX:CORE] 或 [FIX:WEB]，两端都需修复则并列两个标记。补验运行相关定向测试或只读检查。

## 3. 执行 SOP（5 项对抗审查）
1. **目标与 AC 核对**：逐条对照 `AC-1..n`，排查漏实现、静默偏离或无关越界改动。
2. **需求契约同步审查（`docs/specs/`）**：若本次 `git diff` 改变了用户可感知行为、状态流转或界面交互，必须核查对应 `docs/specs/NN-*.md` 是否已在同分支同步更新、三态标记（`✅ 已对齐` / `⚠️ 现状偏差` / `📋 规划待建`）与文末账本是否诚实匹配代码实际行为，且 `pnpm check:specs` 全绿；**未同步文档或将未实现行为虚标为 `✅ 已对齐` 一律记为 P1 阻塞并 `VERDICT: REJECT`**。
3. **边界与类型安全**：核查 7+3 依赖边界、`packages/core` 纯净度、`any` 泄露、异常路径与订阅/资源清理。
4. **测试真实性**：核查新增逻辑是否有真实断言测试（关键契约测试是否关联 `[CASE-ID]`），禁止假通过或直连真实外部模型商。
5. **安全红线**：确认未触碰 `~/.ns`、未静默执行 `lease.land`、未混入临时产物或密钥。

## 4. 交付产物与决策路由（Outputs & Transitions）
1. **审查摘要**：1–2 句。
2. **AC 判定表**：逐条 `AC-n ✅ / ❌ — 依据（文件:行号或测试名）`。
3. **问题清单 `R-1..n`**（按 `P0 阻塞` → `P1 重要缺陷` → `P2 建议` 排序；格式：`文件:行号 → 现象 → 最小改法`；无问题写「无阻塞缺陷」）。
4. **最后一行**（严格纯文本，无修饰）：
   - 无 P0/P1 问题：`VERDICT: APPROVE`
   - 存在任意 P0/P1 问题：`VERDICT: REJECT`
