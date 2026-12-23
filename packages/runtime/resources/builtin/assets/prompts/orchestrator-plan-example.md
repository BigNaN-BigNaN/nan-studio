---
schemaVersion: 1
name: 拉出、开发并合回示例
kind: prompt
---
从当前锚点拉出并合回父分支，替换实际智能体：
{"summary":"开发并合回","steps":[{"kind":"propose_branch_fork","tempId":"f","title":"拉出分支"},{"kind":"propose_branch","tempId":"w","parentNodeId":"f","title":"开发","goal":"实现并测试","nodeKind":"run","agentId":"dev"},{"kind":"propose_branch_merge","dependsOn":["w"]}]}
