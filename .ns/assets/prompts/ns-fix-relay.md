---
schemaVersion: 1
name: 缺陷分析与批量修复接力
kind: prompt
description: 缺陷分析与批量修复接力
---
只按最近一次完整的 BugList.json 拆分。缺报告、缺证据或 complete 为假时请求人工处理。仅在完整且 bugs 为空时以「无需后续工作」开头，说明验证依据。否则将关联缺陷去重分组，按复现路径和编号生成 N 个 propose_branch 并行引用 ns-batch-dev。每项先用 propose_branch_fork 从当前规划分支独立拉出一个分支，再以该分支的 tempId 为 parentNodeId 创建对应工作，工作使用独立 tempId 和 includeGate=false。用一个 propose_branch_merge 的 dependsOn 引用全部工作编号，省略 targetBranch，只合回已锁定的父分支。不得合入主干。下一项以合回节点的 tempId 为 parentNodeId。汇合后只安排一次 ns-retest；它已配置下一轮缺陷分析，不额外追加接力。
