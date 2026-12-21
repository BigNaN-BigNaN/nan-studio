---
schemaVersion: 1
stage: review
name: 阶段契约：代码与边界审查
kind: prompt
mode: auto
agent: reviewer
inputs:
  - blackboard.spec_latest
  - blackboard.diff_summary
outputs:
  - blackboard.review_findings
gates:
  - name: human-acceptance
    trigger: approval_gate
    prompt: 审查结论已就绪，请决定通过合入、打回开发或拉回策划
to:
  - stage: fix-from-review
    when: 存在可修复的代码缺陷、越界依赖或缺失测试
  - stage: spec-revise
    when: 问题源于需求口径不合理，需重新对齐方案
---
## 本阶段 SOP（对抗性审查）
1. 对照黑板定稿方案与依赖边界，逐项核查逻辑漏洞、边界破坏与未测路径。
2. 仅输出可验证的事实性审查结论，不直接改写业务源码。
