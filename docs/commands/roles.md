# 助理提案与操作员命令

[指令索引](README.md) · 协议 1.11 · 由 `pnpm docs:generate` 生成。请修改源定义后重新生成。

## 规划助理

助理可提出 23 个命名操作。带问号的参数可省略。提案仍需通过范围和策略校验。参见[助理使用指南](../guides/assistant.md)。

| 提案操作 | 参数 |
| --- | --- |
| `assistant.reply` | `markdown` |
| `assistant.clarify` | `prompt`、`options?`、`questions?` |
| `asset.flow.propose` | `id`、`layer`、`flowJson` |
| `material.draft.propose` | `items` |
| `work.propose` | `title`、`goal`、`workspaceId`、`source`、`agentId?` |
| `plan.wait.add` | `title`、`reason`、`tempId?`、`parentNodeId?`、`wakeAtMs?` |
| `plan.node.add` | `title`、`goal?`、`tempId`、`parentNodeId?`、`agentId?`、`sourceRefs?`、`inlineFlow?`、`deriveFlow?`、`relayPrompt?`、`includeGate?` |
| `plan.wish.add` | `title`、`goal`、`wish`、`tempId`、`parentNodeId?` |
| `plan.run.add` | `title`、`agentId`、`goal?`、`tempId`、`parentNodeId?` |
| `plan.template.add` | `title`、`goal`、`flowId`、`flowInput?`、`tempId`、`parentNodeId?` |
| `plan.branch.fork.add` | `title`、`branchName?`、`parentNodeId?`、`tempId?` |
| `plan.branch.merge.add` | `title`、`dependsOn`、`targetBranch?`、`tempId?`、`landingStyle?`、`releaseAfter?` |
| `plan.lock.acquire.add` | `title`、`lockIds`、`parentNodeId?`、`tempId?` |
| `plan.lock.release.add` | `title`、`parentNodeId`、`lockIds?`、`tempId?`、`dependsOn?` |
| `plan.join.add` | `title`、`dependsOn`、`tempId?` |
| `plan.node.update` | `nodeId`、`title?`、`goal?`、`agentId?`、`sourceRefs?`、`reason?`、`includeGate?` |
| `plan.node.remove` | `nodeId`、`reason?` |
| `plan.node.alternative` | `nodeId`、`title`、`goal?`、`reason?` |
| `git.lease.suggest` | `leaseId?`、`planNodeId?`、`reason?` |
| `plan.reference.add` | `targetNodeId`、`source` |
| `plan.reference.remove` | `targetNodeId`、`source` |
| `plan.edge.add` | `fromNodeId`、`toNodeId` |
| `plan.node.bind_flow` | `nodeId`、`flowId`、`flowInput?` |

## 操作员

共 52 项。通过 `nan operator <操作名>` 调用。`@` 表示传入[客户端方法](../../packages/client/src/remote-client.ts)的整个请求对象。额外确认需要传 `--confirm <操作名>`。外部请求的独立复核使用 `nan review`。

| 操作名 | 参数 | 额外确认 |
| --- | --- | --- |
| `workspace.inspect` | `rootPath` | — |
| `workspace.browse` | `path?` | — |
| `workspace.register` | `@` | — |
| `workspace.remove` | `workspaceId` | 需要 |
| `workspace.activate` | `workspaceId` | 需要 |
| `workspace.orphans` | `workspaceId?` | — |
| `workspace.orphan.clean` | `path`、`mode` | 需要 |
| `asset.mcp` | `@` | 需要 |
| `asset.sync.inspect` | `@` | — |
| `asset.sync.preview` | `@` | — |
| `asset.sync.apply` | `@` | 需要 |
| `asset.scan` | `@` | — |
| `asset.import` | `@` | 需要 |
| `asset.validate` | `kind`、`content?` | — |
| `asset.snapshot` | `workspaceId?` | — |
| `asset.reload` | — | — |
| `plan.delete` | `planId` | 需要 |
| `work.delete` | `workId` | 需要 |
| `run.delete` | `runId` | 需要 |
| `plan.inspect` | `planId` | — |
| `work.inspect` | `workId` | — |
| `run.inspect` | `runId` | — |
| `git.lease.inspect` | `leaseId` | — |
| `git.diff.summary` | `@` | — |
| `lock.force_release` | `@` | 需要 |
| `assistant.prompt.preview` | `@` | — |
| `canvas.summary` | `planId`、`scope` | — |
| `canvas.details` | `planId`、`query` | — |
| `canvas.snapshot` | `planId` | — |
| `canvas.save` | `planId`、`state`、`revision` | 需要 |
| `canvas.display.save` | `planId`、`display` | 需要 |
| `material.reference` | `planId`、`hash` | — |
| `material.preview` | `planId`、`extraction` | — |
| `material.web.preview` | `entry`、`files` | — |
| `material.blob.available` | `sha256` | — |
| `run.transcript` | `turnId` | — |
| `observe.inbox` | — | — |
| `observe.usage` | `@` | — |
| `observe.quota` | `engine` | — |
| `engine.model.preview` | `@` | — |
| `engine.job.get` | `jobId` | — |
| `engine.job.input` | `jobId`、`text` | 需要 |
| `engine.job.cancel` | `jobId` | 需要 |
| `plan.export` | `@` | — |
| `plan.import` | `@` | 需要 |
| `plan.imported.read` | `@` | — |
| `plan.imported.seek` | `@` | — |
| `plan.imported.derive` | `@` | 需要 |
| `plan.imported.apply` | `@` | 需要 |
| `plan.imported.discuss` | `@` | 需要 |
| `material.blob.upload` | `base64`、`mime` | — |
| `material.blob.read` | `sha256` | — |
