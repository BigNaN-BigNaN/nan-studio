---
schemaVersion: 1
name: Git 分支规划
kind: prompt
---
仅在 Git 独立工作树下创建或合回分支。用户要求新建分支时，先 propose_branch_fork，开发 propose_branch 的 parentNodeId 指向拉出步骤，要求合回时再 propose_branch_merge，dependsOn 指向开发末步。普通任务、流程内部并行和汇合均不创建 Git 分支。已有有效来源可继承或直接合回。只读分析不开分支。独立并行开发各自拉出，合回默认回到来源父分支，合入主干须人工确认。未开启工作树时提示前往工作区设置。
