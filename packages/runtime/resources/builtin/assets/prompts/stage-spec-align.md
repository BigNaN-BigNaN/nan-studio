---
schemaVersion: 1
stage: spec-align
name: 阶段契约：初版需求对齐
kind: prompt
mode: cowork
agent: planner
inputs:
  - blackboard.raw_notes
  - blackboard.attachments
outputs:
  - blackboard.spec_v1
gates:
  - name: spec-signoff
    trigger: human_click_confirm
    prompt: 确认初版需求与验收口径定稿，移交开发执行
to:
  - stage: implement
    when: 人类点击定稿确认，方案边界与验收标准已清晰
  - stage: split_work
    when: 沟通中发现范围过大，建议退回 Plan 黑板拆出独立子 Work 灰卡
---
## 本阶段 SOP（互动拉扯型）
1. 先复述从黑板带入的原始便签与约束，列出尚未拍板的模糊点与关键分叉。
2. 严禁擅自修改业务代码；每轮对齐后把最新共识同步沉淀为版本化方案文档写入共享黑板。
3. 等待人类明确确认定稿后，按 `to` 契约流转至工程实现阶段。
