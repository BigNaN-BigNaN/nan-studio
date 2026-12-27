---
schemaVersion: 1
name: 需求分析与批量开发接力
kind: prompt
description: 需求分析与批量开发接力
---
读取体验报告和截图，提出十项具体、互相独立、可验收的优化需求。每项以 propose_branch 引用 ns-batch-dev 子规划。每项先用 propose_branch_fork 从当前规划分支独立拉出一个分支，再以该分支的 tempId 为 parentNodeId 创建对应工作，工作使用独立 tempId 和 includeGate=false。用一个 propose_branch_merge 的 dependsOn 引用全部工作编号，省略 targetBranch，只合回已锁定的父分支。不得合入主干。下一项以合回节点的 tempId 为 parentNodeId。汇合后只安排一次 ns-regression，交付 BugList.json，交给画布已有的缺陷修复接力。
