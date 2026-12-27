---
schemaVersion: 1
name: Git 分支操作
kind: prompt
---
仅按当前授权操作独立工作树。新建分支先 propose_branch_fork，开发步骤的 parentNodeId 指向拉出步骤。仅用户要求且允许合回时再 propose_branch_merge，dependsOn 指向开发末步。已有有效来源可继承或直接合回，默认回到来源父分支。独立并行开发各自拉出，普通任务与流程内部并行不拉分支。
