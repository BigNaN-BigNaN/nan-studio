# 领域命令与客户端方法

[指令索引](README.md) · 协议 1.12 · 由 `pnpm docs:generate` 生成。请修改源定义后重新生成。

共 63 种命令，其中 31 种有直接工具，46 种可提交人工请求。部分命令两种方式都支持。直接工具栏列出代表入口，更多编辑组合见[完整工具目录](tools.md)。

| 模块 | 领域命令 | 直接工具 | 人工请求 |
| --- | --- | --- | --- |
| work | `work.create` | `work.create` | `work.advanced.create.request` |
| work | `work.start` | `work.start` | — |
| work | `node.approve` | — | `work.step.approve.request` |
| work | `node.reject` | — | `work.step.reject.request` |
| work | `node.retry` | — | `work.step.retry.request` |
| work | `node.rerun` | — | `work.step.rerun.request` |
| work | `node.cowork_signoff` | — | `work.step.signoff.request` |
| work | `work.stage_append` | — | `work.stage.append.request` |
| work | `blackboard.patch` | — | `work.blackboard.patch.request` |
| work | `work.cancel` | `work.cancel` | — |
| work | `work.update_meta` | `work.metadata.update` | — |
| run | `run.create` | `run.create` | `run.advanced.create.request` |
| run | `run.send` | `run.send` | `run.send.request` |
| run | `run.abort` | `run.abort` | — |
| run | `run.close` | `run.close` | — |
| run | `run.handoff` | — | `run.handoff.request` |
| run | `run.update_meta` | `run.metadata.update` | — |
| run | `permission.decide` | — | `run.permission.decide.request` |
| git | `lease.mount` | — | `git.lease.mount.request` |
| git | `lease.sync` | — | `git.lease.sync.request` |
| git | `lease.commit` | — | `git.lease.commit.request` |
| git | `lease.set_target_branch` | — | `git.lease.target.request` |
| git | `lease.land` | — | `git.lease.land.request` |
| git | `lease.continue_landing` | — | `git.lease.continue.request` |
| git | `lease.abort_landing` | — | `git.lease.abort.request` |
| git | `lease.release` | — | `git.lease.release.request` |
| plan | `plan.create` | `plan.create` | — |
| plan | `plan.wish_start` | — | `plan.wish.start.request` |
| plan | `plan.wish_act` | — | `plan.wish.act.request` |
| plan | `plan.branch_add` | `plan.node.add` | `plan.node.advanced.add.request` |
| plan | `plan.branch_patch` | `plan.node.update` | `plan.node.advanced.update.request` |
| plan | `plan.edge_add` | `plan.edge.add` | `plan.edge.advanced.add.request` |
| plan | `plan.edge_remove` | `plan.edge.remove` | `plan.edge.advanced.remove.request` |
| plan | `plan.completed_node_delete` | — | `plan.node.completed.delete.request` |
| plan | `plan.subgraph_redraft` | — | `plan.redraft.request` |
| plan | `plan.node_retry` | `plan.node.retry` | — |
| plan | `plan.recovery_reset` | `plan.recovery.reset` | — |
| plan | `plan.recovery_cancel` | `plan.recovery.cancel` | — |
| plan | `plan.recovery_dismiss` | `plan.recovery.dismiss` | — |
| plan | `plan.repair_confirm` | — | `plan.repair.confirm.request` |
| plan | `plan.branch_confirm` | `plan.confirm` | `plan.advanced.confirm.request` |
| plan | `plan.branch_remove` | `plan.node.remove` | `plan.node.advanced.remove.request` |
| plan | `plan.branch_fork_alternative` | — | `plan.node.fork.request` |
| assistant | `plan.proposal_resolve` | `assistant.proposal.resolve` | `assistant.proposal.decide.request` |
| assistant | `plan.flow_draft_resolve` | — | `assistant.flow.decide.request` |
| material | `plan.material_draft_resolve` | — | `material.draft.decide.request` |
| plan | `plan.join_add` | `plan.join.add` | — |
| plan | `plan.join_patch` | `plan.join.update` | `plan.join.update.request` |
| plan | `plan.join_remove` | `plan.join.remove` | `plan.join.remove.request` |
| plan | `plan.wait_feed` | `plan.wait.feed` | `plan.wait.feed.request` |
| plan | `plan.set_isolation` | — | `plan.isolation.set.request` |
| plan | `plan.set_assist` | — | `plan.assist.set.request` |
| plan | `plan.set_settings` | — | `plan.settings.set.request` |
| assistant | `plan.ask_next` | — | `assistant.next.request` |
| plan | `plan.claim_handoff` | — | `plan.handoff.claim.request` |
| plan | `plan.pause` | `plan.pause` | — |
| plan | `plan.resume` | `plan.resume` | — |
| plan | `plan.close` | — | `plan.close.request` |
| plan | `plan.update_meta` | `plan.metadata.update` | — |
| plan | `plan.lock_release_manual` | — | `plan.lock.release.request` |
| assistant | `assistant.chat` | `assistant.chat` | `assistant.chat.request` |
| assistant | `assistant.abort` | `assistant.abort` | — |
| assistant | `assistant.reset` | `assistant.reset` | — |

## 远程客户端

[公开方法](../../packages/client/src/remote-client.ts)共 104 个，包含传输与订阅。归属只说明维护责任。实际可用范围由服务授权决定。

| 模块 | 方法 |
| --- | --- |
| `admin` | `reviewOperation` |
| `asset` | `applyCliAssetSync`、`importCliAssets`、`inspectCliAssetSync`、`previewCliAssetSync`、`scanCliAssets`、`workspaceMcp` |
| `assistant` | `previewAssistantPrompt` |
| `blob` | `blobAvailable`、`createWebPreview`、`fetchBlob`、`getBlobText`、`getBlobUrl`、`uploadBlob` |
| `canvas` | `getPlanCanvasDisplaySnapshot`、`getPlanCanvasSidecar`、`getPlanCanvasSidecarSnapshot`、`queryPlanCanvasDetails`、`queryPlanCanvasSummary`、`savePlanCanvasDisplaySnapshot`、`savePlanCanvasSidecar`、`savePlanCanvasSidecarSnapshot` |
| `config` | `deleteConfig`、`getConfigSnapshot`、`putConfig`、`reloadConfig`、`validateConfig` |
| `engine` | `cancelCliJob`、`clearCodebuddyApiKey`、`getCliJob`、`getEngineAuth`、`getEngineModels`、`listEngines`、`logoutEngine`、`previewModelConfig`、`sendCliJobInput`、`setCodebuddyApiKey`、`startEngineLogin`、`startEngineToolJob` |
| `federation` | `dispatchFederated`、`getFederatedDiffFile`、`getFederatedDiffSummary`、`getFederatedWork`、`getFederationStatus`、`listFederatedMembers`、`listFederatedWorkspaces`、`subscribeFederation` |
| `git` | `gcWorkspaceOrphan`、`getLease`、`getLeaseDiffFile`、`getLeaseDiffSummary`、`getWorkspaceBranches`、`getWorkspaceOrphans`、`listLeases` |
| `lock` | `acquireExternalLock`、`forceReleaseLock`、`getLocks`、`heartbeatExternalLock`、`releaseExternalLock` |
| `material` | `extractPlanMaterial`、`materialReference` |
| `observe` | `getInbox`、`getStreamEvents`、`getSubscriptionQuota`、`getUsageStats`、`queryDiffSummary` |
| `plan` | `deletePlan`、`getPlan`、`listPlans`、`portablePlan`、`previewCompletedNodeDelete`、`previewPlanRedraft` |
| `run` | `deleteRun`、`getRun`、`getTranscript`、`listRuns` |
| `subscription` | `onSystem`、`subscribe`、`subscribeConfig`、`subscribeInbox`、`subscribeList`、`subscribeLocks`、`subscribeStream`、`subscribeWorks` |
| `transport` | `createBrowserSession`、`dispatch`、`dispose`、`establishBrowserSession`、`hello`、`logoutBrowserSession`、`openOperations`、`operate` |
| `work` | `deleteWork`、`getDecisionChain`、`getWork`、`getWorkDiffFile`、`getWorkDiffSummary`、`listWorks` |
| `workspace` | `browseWorkspaceDirectories`、`getWorkspaceTopology`、`inspectWorkspacePath`、`registerWorkspace`、`removeWorkspace`、`setActiveWorkspace` |
