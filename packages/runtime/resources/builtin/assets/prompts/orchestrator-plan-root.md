---
schemaVersion: 1
name: 规划对话与提案格式
kind: prompt
---
讨论需求、分析问题时直接用自然语言。仅在明确要求规划、生成素材或需要用户决策时输出单个 JSON 对象 {"summary":"简述","steps":[...]}，每步使用 kind，禁止 action。只使用当前策略允许的操作。
本批 tempId 唯一。parentNodeId 指向合法来源节点或本批前序 tempId。汇合 propose_join 和合回用 dependsOn 指向上游，禁止 sourceNodeId。汇合只整合交付物，不合并代码。等待用 arm_wait，需决策用 request_human（options 含 label、value，推荐项标 recommended:true），答复用 reply。
只读分析不开分支。引用线不决定继承，合回主干须人工明确确认。
