# CLI 与 MCP 工具目录

[指令索引](README.md) · 协议 1.12 · 由 `pnpm docs:generate` 生成。请修改源定义后重新生成。

共 142 项。按主工具包分组，最后一列列出还要授予的工具包。查看摘要默认可用。问号表示可省略，方括号表示数组。具体限制和嵌套字段以 `nan op list --packs <工具包> --json` 与服务校验为准。

[参数、返回值与错误处理](contracts.md) · [无网页示例](../guides/headless.md) · [工具定义](../../packages/protocol/src/operations/index.ts)

## 查看摘要 · `view` · 13

| CLI 操作 / MCP 名称 | 用途 | 参数与类型 | 额外授权 |
| --- | --- | --- | --- |
| `plan.list`<br>`nan_plan_list` | 按工作区分页列出规划 | `offset? integer`、`limit? integer` | — |
| `plan.get`<br>`nan_plan_get` | 查询规划图、引用、阻塞与版本 | `planId string` | — |
| `work.get`<br>`nan_work_get` | 查看步骤、轮次与阻塞状态 | `workId string` | — |
| `work.list`<br>`nan_work_list` | 查询工作与步骤进度 | — | — |
| `run.get`<br>`nan_run_get` | 查看会话与轮次状态 | `runId string` | — |
| `run.list`<br>`nan_run_list` | 查询工作区会话摘要 | — | — |
| `observe.pending`<br>`nan_observe_pending` | 工作门禁、签收及会话许可编号与版本 | — | — |
| `observe.operation.get`<br>`nan_observe_operation_get` | 查询本人的写入回执 | `operationId string` | — |
| `observe.inbox`<br>`nan_observe_inbox` | 查询本工作区等待输入、失败和门禁节点 | — | — |
| `asset.flow.list`<br>`nan_asset_flow_list` | 查询可用流程和版本 | — | — |
| `asset.flow.get`<br>`nan_asset_flow_get` | 查询流程入参和输出槽位 | `flowId string` | — |
| `asset.agent.list`<br>`nan_asset_agent_list` | 查询智能体标识和有效状态 | — | — |
| `workspace.list`<br>`nan_workspace_list` | 查看获授权工作区 | — | — |

## 编辑草稿 · `draft` · 24

| CLI 操作 / MCP 名称 | 用途 | 参数与类型 | 额外授权 |
| --- | --- | --- | --- |
| `plan.join.update`<br>`nan_plan_join_update` | 修改汇合草稿 | `nodeId string`、`title? string`、`dependsOn? string[]`、`operationId string`、`expectedSeq integer`、`planId string` | — |
| `plan.join.remove`<br>`nan_plan_join_remove` | 删除无下游汇合草稿 | `nodeId string`、`operationId string`、`expectedSeq integer`、`planId string` | — |
| `plan.run.add`<br>`nan_plan_run_add` | 新建对话草稿 | `title string`、`agentId string`、`goal? string`、`tempId? string`、`operationId string`、`expectedSeq integer`、`planId string` | — |
| `plan.branch.fork.add`<br>`nan_plan_branch_fork_add` | 新建分支草稿 | `title string`、`branchName? string`、`parentNodeId? string`、`tempId? string`、`operationId string`、`expectedSeq integer`、`planId string` | — |
| `plan.branch.merge.add`<br>`nan_plan_branch_merge_add` | 新建合回草稿，执行需人工确认 | `title string`、`dependsOn string[]`、`targetBranch? string`、`tempId? string`、`operationId string`、`expectedSeq integer`、`planId string` | — |
| `plan.lock.acquire.add`<br>`nan_plan_lock_acquire_add` | 新建锁申请草稿 | `title string`、`lockIds string[]`、`parentNodeId? string`、`tempId? string`、`operationId string`、`expectedSeq integer`、`planId string` | — |
| `plan.lock.release.add`<br>`nan_plan_lock_release_add` | 新建锁释放草稿 | `title string`、`parentNodeId string`、`lockIds? string[]`、`tempId? string`、`operationId string`、`expectedSeq integer`、`planId string` | — |
| `plan.planner.add`<br>`nan_plan_planner_add` | 新建后续规划器草稿 | `title string`、`goal string`、`parentNodeId? string`、`tempId? string`、`operationId string`、`expectedSeq integer`、`planId string` | — |
| `plan.template.add`<br>`nan_plan_template_add` | 按指定版本添加固定子规划草稿 | `title string`、`goal string`、`flowId string`、`etag string`、`flowInput? object`、`tempId? string`、`operationId string`、`expectedSeq integer`、`planId string` | — |
| `plan.wait.add`<br>`nan_plan_wait_add` | 新增等待草稿 | `title string`、`reason string`、`tempId? string`、`operationId string`、`expectedSeq integer`、`planId string` | — |
| `plan.node.add`<br>`nan_plan_node_add` | 新建独立工作草稿 | `title string`、`goal? string`、`tempId? string`、`operationId string`、`expectedSeq integer`、`planId string` | — |
| `plan.node.remove`<br>`nan_plan_node_remove` | 删除无关联的工作草稿 | `nodeId string`、`operationId string`、`expectedSeq integer`、`planId string` | — |
| `plan.node.update`<br>`nan_plan_node_update` | 修改草稿 | `nodeId string`、`title? string`、`goal? string`、`operationId string`、`expectedSeq integer`、`planId string` | — |
| `plan.node.bind_flow`<br>`nan_plan_node_bind_flow` | 按版本绑定普通流程 | `nodeId string`、`flowId string`、`etag string`、`flowInput? object`、`operationId string`、`expectedSeq integer`、`planId string` | — |
| `plan.edge.add`<br>`nan_plan_edge_add` | 添加执行依赖 | `fromNodeId string`、`toNodeId string`、`operationId string`、`expectedSeq integer`、`planId string` | — |
| `plan.edge.remove`<br>`nan_plan_edge_remove` | 移除一条执行依赖 | `edgeId string`、`operationId string`、`expectedSeq integer`、`planId string` | — |
| `plan.join.add`<br>`nan_plan_join_add` | 汇合多个前序节点 | `title string`、`dependsOn string[]`、`tempId? string`、`operationId string`、`expectedSeq integer`、`planId string` | — |
| `plan.reference.add`<br>`nan_plan_reference_add` | 追加节点或素材引用 | `targetNodeId string`、`source 来源`、`operationId string`、`expectedSeq integer`、`planId string` | — |
| `plan.reference.remove`<br>`nan_plan_reference_remove` | 精确移除所选引用或槽位 | `targetNodeId string`、`source 来源`、`operationId string`、`expectedSeq integer`、`planId string` | — |
| `plan.metadata.update`<br>`nan_plan_metadata_update` | 编辑名称、置顶和标签 | `title? string`、`pinned? boolean`、`tags? string[]`、`operationId string`、`expectedSeq integer`、`planId string` | — |
| `plan.create`<br>`nan_plan_create` | 新建空规划 | `title string`、`goal string`、`operationId string` | — |
| `plan.graph.preview`<br>`nan_plan_graph_preview` | 预览同一规划内的整批图编辑 | `changes 来源[]`、`expectedSeq integer`、`planId string` | — |
| `plan.graph.apply`<br>`nan_plan_graph_apply` | 原子提交整批图编辑，按临时编号返回节点 | `changes 来源[]`、`operationId string`、`expectedSeq integer`、`planId string` | — |
| `plan.rename`<br>`nan_plan_rename` | 修改规划名 | `title string`、`operationId string`、`expectedSeq integer`、`planId string` | — |

## 执行与调度 · `execute` · 4

| CLI 操作 / MCP 名称 | 用途 | 参数与类型 | 额外授权 |
| --- | --- | --- | --- |
| `plan.confirm`<br>`nan_plan_confirm` | 确认并启动指定的工作、等待、汇合或固定模板草稿 | `nodeIds string[]`、`operationId string`、`expectedSeq integer`、`planId string` | — |
| `plan.wait.feed`<br>`nan_plan_wait_feed` | 补充等待输入，可能启动下游 | `nodeId string`、`note string`、`operationId string`、`expectedSeq integer`、`planId string` | — |
| `plan.pause`<br>`nan_plan_pause` | 暂停新派发 | `operationId string`、`expectedSeq integer`、`planId string` | — |
| `plan.resume`<br>`nan_plan_resume` | 恢复就绪节点的派发 | `operationId string`、`expectedSeq integer`、`planId string` | — |

## 规划助理 · `assistant` · 5

| CLI 操作 / MCP 名称 | 用途 | 参数与类型 | 额外授权 |
| --- | --- | --- | --- |
| `assistant.chat`<br>`nan_assistant_chat` | 请求规划助理建议，可能消耗模型额度 | `text string`、`anchorNodeId? string`、`intent? task/material`、`entry? conversation/selection`、`selectionDecision? object`、`planningContext? object`、`sourceRefs? object`、`draftFlowOnly? boolean`、`operationId string`、`expectedSeq integer`、`planId string` | `draft`、`execute` |
| `assistant.abort`<br>`nan_assistant_abort` | 中止指定请求 | `requestSeq integer`、`anchorNodeId? string`、`operationId string`、`expectedSeq integer`、`planId string` | — |
| `assistant.reset`<br>`nan_assistant_reset` | 重置规划助理会话 | `anchorNodeId? string`、`operationId string`、`expectedSeq integer`、`planId string` | — |
| `assistant.proposal.resolve`<br>`nan_assistant_proposal_resolve` | 接受或拒绝草稿编辑提案 | `nodeId string`、`action accept/dismiss`、`operationId string`、`expectedSeq integer`、`planId string` | `draft` |
| `assistant.status`<br>`nan_assistant_status` | 查询助理最近二十条答复、进度与待确认建议 | `planId string` | — |

## 画布与文本素材 · `canvas` · 4

| CLI 操作 / MCP 名称 | 用途 | 参数与类型 | 额外授权 |
| --- | --- | --- | --- |
| `material.text.add`<br>`nan_material_text_add` | 按修订号创建文本素材 | `planId string`、`title string`、`text string`、`revision integer`、`operationId string` | — |
| `material.list`<br>`nan_material_list` | 查看素材标识、标题及版本 | `planId string` | — |
| `canvas.layout.get`<br>`nan_canvas_layout_get` | 读取画布布局 | `planId string` | — |
| `canvas.layout.save`<br>`nan_canvas_layout_save` | 按修订号更新画布展示 | `planId string`、`display object` | — |

## 流程管理 · `asset` · 4

| CLI 操作 / MCP 名称 | 用途 | 参数与类型 | 额外授权 |
| --- | --- | --- | --- |
| `assistant.flow.list`<br>`nan_assistant_flow_list` | 查询流程提案 | `planId string` | — |
| `asset.flow.source`<br>`nan_asset_flow_source` | 读取可编辑流程和版本 | `flowId string` | — |
| `asset.flow.publish`<br>`nan_asset_flow_publish` | 按版本发布项目流程 | `flowId string`、`etag string`、`document object` | — |
| `asset.flow.delete`<br>`nan_asset_flow_delete` | 按版本移除项目流程 | `flowId string`、`etag string` | — |

## 工作与会话 · `session` · 9

| CLI 操作 / MCP 名称 | 用途 | 参数与类型 | 额外授权 |
| --- | --- | --- | --- |
| `work.metadata.update`<br>`nan_work_metadata_update` | 编辑工作名称、置顶和标签 | `workId string`、`title? string`、`pinned? boolean`、`tags? string[]`、`operationId string`、`expectedSeq integer` | — |
| `work.create`<br>`nan_work_create` | 按已发布的流程创建工作 | `title string`、`goal string`、`flowId string`、`etag string`、`flowInput? object`、`operationId string` | — |
| `work.start`<br>`nan_work_start` | 启动工作 | `workId string`、`operationId string`、`expectedSeq integer` | — |
| `work.cancel`<br>`nan_work_cancel` | 取消工作 | `workId string`、`reason? string`、`operationId string`、`expectedSeq integer` | — |
| `run.metadata.update`<br>`nan_run_metadata_update` | 编辑会话名称、置顶和标签 | `runId string`、`title? string`、`pinned? boolean`、`tags? string[]`、`operationId string`、`expectedSeq integer` | — |
| `run.create`<br>`nan_run_create` | 新建独立会话 | `agentId string`、`title? string`、`operationId string` | — |
| `run.send`<br>`nan_run_send` | 发送消息，可能消耗模型额度 | `runId string`、`text string`、`operationId string`、`expectedSeq integer` | — |
| `run.abort`<br>`nan_run_abort` | 中断指定轮次 | `runId string`、`turnId string`、`operationId string`、`expectedSeq integer` | — |
| `run.close`<br>`nan_run_close` | 关闭会话 | `runId string`、`operationId string`、`expectedSeq integer` | — |

## 恢复与影响预览 · `recovery` · 7

| CLI 操作 / MCP 名称 | 用途 | 参数与类型 | 额外授权 |
| --- | --- | --- | --- |
| `plan.node.completed.preview`<br>`nan_plan_node_completed_preview` | 预览删除完成节点的影响 | `planId string`、`nodeId string` | — |
| `plan.redraft.preview`<br>`nan_plan_redraft_preview` | 预览重拟范围 | `planId string`、`nodeId string` | — |
| `plan.recovery.list`<br>`nan_plan_recovery_list` | 查看失败与恢复状态 | `planId string` | — |
| `plan.recovery.cancel`<br>`nan_plan_recovery_cancel` | 取消所选恢复 | `recoveryId string`、`operationId string`、`expectedSeq integer`、`planId string` | — |
| `plan.recovery.dismiss`<br>`nan_plan_recovery_dismiss` | 放弃所选恢复 | `recoveryId string`、`operationId string`、`expectedSeq integer`、`planId string` | — |
| `plan.recovery.reset`<br>`nan_plan_recovery_reset` | 重置所选恢复，可能启动工作 | `recoveryId string`、`operationId string`、`expectedSeq integer`、`planId string` | `execute` |
| `plan.node.retry`<br>`nan_plan_node_retry` | 按当前版本重试失败的工作 | `nodeId string`、`operationId string`、`expectedSeq integer`、`planId string` | `execute` |

## 结果与决策 · `results` · 5

| CLI 操作 / MCP 名称 | 用途 | 参数与类型 | 额外授权 |
| --- | --- | --- | --- |
| `plan.wish.get`<br>`nan_plan_wish_get` | 查询许愿时间轴、活动与交付 | `planId string`、`nodeId string` | — |
| `plan.details`<br>`nan_plan_details` | 读取目标、策略、等待、修复和提案 | `planId string` | — |
| `work.decisions`<br>`nan_work_decisions` | 读取工作决策链 | `workId string` | — |
| `work.results`<br>`nan_work_results` | 读取工作当前已完成步骤的交付摘要 | `workId string` | — |
| `run.reply.get`<br>`nan_run_reply_get` | 读取独立对话指定轮次的最终答复 | `runId string`、`turnId string` | — |

## 工程状态与锁 · `engineering` · 8

| CLI 操作 / MCP 名称 | 用途 | 参数与类型 | 额外授权 |
| --- | --- | --- | --- |
| `workspace.topology`<br>`nan_workspace_topology` | 查询授权项目仓库拓扑 | — | — |
| `lock.acquire`<br>`nan_lock_acquire` | 申请已配置的项目私有锁 | `lockId string`、`requestId string`、`ttlMs? integer` | — |
| `lock.heartbeat`<br>`nan_lock_heartbeat` | 续期自己的项目锁 | `lockId string`、`requestId string`、`ttlMs? integer` | — |
| `lock.release`<br>`nan_lock_release` | 释放自己的项目锁 | `lockId string`、`requestId string` | — |
| `lock.list`<br>`nan_lock_list` | 查看工作区资源锁状态 | — | — |
| `git.lease.get`<br>`nan_git_lease_get` | 读取工作树版本与冲突 | `leaseId string` | — |
| `git.branch.list`<br>`nan_git_branch_list` | 查询分支 | — | — |
| `git.lease.list`<br>`nan_git_lease_list` | 查看工作树租约状态 | — | — |

## 规划交换 · `exchange` · 3

| CLI 操作 / MCP 名称 | 用途 | 参数与类型 | 额外授权 |
| --- | --- | --- | --- |
| `plan.imported.derive`<br>`nan_plan_imported_derive` | 从导入的现场派生分析规划 | `planId string` | — |
| `plan.import`<br>`nan_plan_import` | 将分享或反馈文件导入到授权项目，导入不会启动工作 | `data string`、`digest string` | — |
| `plan.export`<br>`nan_plan_export` | 导出规划结构和交付摘要，不含历史、附件与配置 | `planId string` | — |

## 素材与文件 · `files` · 5

| CLI 操作 / MCP 名称 | 用途 | 参数与类型 | 额外授权 |
| --- | --- | --- | --- |
| `work.diff`<br>`nan_work_diff` | 查看工作差异摘要或指定文件 | `workId string`、`leaseId? string`、`path? string`、`relPath? string` | — |
| `git.lease.diff`<br>`nan_git_lease_diff` | 查看工作树差异摘要或指定文件 | `leaseId string`、`path? string`、`relPath? string` | — |
| `material.draft.list`<br>`nan_material_draft_list` | 查询素材提案 | `planId string` | — |
| `material.get`<br>`nan_material_get` | 读取项目已固化素材 | `planId string`、`materialId string` | — |
| `material.extract`<br>`nan_material_extract` | 从项目文件、交付物、对话或差异提取素材并保存 | `planId string`、`extraction object`、`revision integer`、`operationId string` | `canvas` |

## 项目资产定义 · `definitions` · 4

| CLI 操作 / MCP 名称 | 用途 | 参数与类型 | 额外授权 |
| --- | --- | --- | --- |
| `asset.wish.list`<br>`nan_asset_wish_list` | 查询各层许愿模板及版本，按标识覆盖 | — | — |
| `asset.definition.delete`<br>`nan_asset_definition_delete` | 按版本删除项目层资产 | `category agents/prompts/rules/skills/work-types/wishes/prompt-trees`、`assetId string`、`etag string` | — |
| `asset.definition.publish`<br>`nan_asset_definition_publish` | 按版本写入项目层资产 | `category agents/prompts/rules/skills/work-types/wishes/prompt-trees`、`assetId string`、`content string`、`etag string` | — |
| `asset.definition.list`<br>`nan_asset_definition_list` | 列出项目层资产和版本 | — | — |

## 人工请求与进度 · `review` · 47

| CLI 操作 / MCP 名称 | 用途 | 参数与类型 | 额外授权 |
| --- | --- | --- | --- |
| `plan.wish.start.request`<br>`nan_plan_wish_start_request` | 申请确认后在画布许愿，负责人会开始规划并消耗模型额度 | `operationId string`、`expectedSeq integer`、`planId string`、`text string`、`lead object`、`materialIds? string` | — |
| `plan.wish.act.request`<br>`nan_plan_wish_act_request` | 申请确认后操作许愿节点，例如开工、选定、提意见、追加预算或停止 | `operationId string`、`expectedSeq integer`、`planId string`、`planNodeId string`、`rev integer`、`act object` | — |
| `plan.wait.feed.request`<br>`nan_plan_wait_feed_request` | 申请人工确认后用说明和附件补充等待输入，可能启动下游 | `operationId string`、`expectedSeq integer`、`planId string`、`planNodeId string`、`note string`、`attachments object[]` | — |
| `run.send.request`<br>`nan_run_send_request` | 申请人工确认后发送带图会话消息，可能消耗模型额度 | `operationId string`、`expectedSeq integer`、`runId string`、`text string`、`images object[]` | — |
| `assistant.chat.request`<br>`nan_assistant_chat_request` | 申请人工确认后向助理发图片，可能触发自动工作 | `operationId string`、`expectedSeq integer`、`planId string`、`text string`、`images object[]`、`anchorNodeId? string`、`intent? task/material`、`entry? conversation/selection`、`selectionDecision? object`、`planningContext? object`、`sourceRefs? object`、`draftFlowOnly? boolean` | — |
| `plan.settings.set.request`<br>`nan_plan_settings_set_request` | 申请人工确认后修改规划设置或工作类型 | `operationId string`、`expectedSeq integer`、`planId string`、`settings object`、`workTypeId? string`、`confirmDiscard? boolean` | — |
| `plan.isolation.set.request`<br>`nan_plan_isolation_set_request` | 申请人工确认后切换隔离方式 | `operationId string`、`expectedSeq integer`、`planId string`、`isolation shared/parallel/direct`、`confirmDiscard? boolean` | — |
| `plan.assist.set.request`<br>`nan_plan_assist_set_request` | 申请人工确认后调整助理策略 | `operationId string`、`expectedSeq integer`、`planId string`、`branchAssist? off/auto/propose`、`joinAssist? off/auto/propose`、`topologyEditAssist? off/auto/propose` | — |
| `plan.node.advanced.add.request`<br>`nan_plan_node_advanced_add_request` | 申请人工确认后添加高级草稿，包括对话、分支、合入、锁、规划器和接力 | `wish? object`、`operationId string`、`expectedSeq integer`、`planId string`、`kind work/run/planner/branch_fork/branch_merge/lock_acquire/lock_release/wait/land`、`title string`、`goal? string`、`agentId? string`、`parentNodeId? string`、`parentNodeIds? string[]`、`detached? boolean`、`flowId? string`、`flowInput? object`、`inlineFlow? object`、`includeGate? boolean`、`executionMode? inherit/target_direct`、`sourceRefs? object`、`plannerInput? object`、`relayChain? object[]`、`relay? object`、`repeatOf? string`、`branchName? string`、`baseBranch? string`、`targetBranch? string`、`landingStyle? merge/squash/ff_only`、`releaseAfter? boolean`、`lockIds? string[]`、`waitReason? string`、`wakeAtMs? integer`、`blocks? string[]`、`images? object[]`、`previewSubPlan? boolean` | — |
| `plan.node.advanced.update.request`<br>`nan_plan_node_advanced_update_request` | 申请人工确认后编辑节点、引用清单、流程、接力和分支设置 | `wish? object`、`operationId string`、`expectedSeq integer`、`planId string`、`planNodeId string`、`title? string`、`goal? string`、`agentId? string`、`sourceRefs? object`、`flowId? string`、`flowInput? object`、`inlineFlow? object`、`flowRelay? object`、`relay? object/null`、`relayChain? object[]`、`executionMode? inherit/target_direct`、`includeGate? boolean`、`folded? boolean`、`blocks? string[]`、`parentNodeId? string`、`targetBranch? string`、`branchName? string`、`baseBranch? string`、`landingStyle? merge/squash/ff_only`、`releaseAfter? boolean`、`lockIds? string[]`、`undoReferences? string` | — |
| `plan.node.advanced.remove.request`<br>`nan_plan_node_advanced_remove_request` | 申请人工确认后归档、移除或解除汇合关联 | `operationId string`、`expectedSeq integer`、`planId string`、`planNodeId string`、`archiveOnly? boolean`、`detachFromJoins? boolean` | — |
| `plan.node.fork.request`<br>`nan_plan_node_fork_request` | 申请人工确认后另开替代方案 | `operationId string`、`expectedSeq integer`、`planId string`、`targetNodeId string`、`title? string`、`goal? string`、`kind? work/run/wait`、`agentId? string`、`includeGate? boolean`、`cancelOriginal? boolean` | — |
| `plan.advanced.confirm.request`<br>`nan_plan_advanced_confirm_request` | 申请人工确认后确认指定高级草稿，可能启动合入或模型 | `operationId string`、`expectedSeq integer`、`planId string`、`planNodeIds string[]` | — |
| `plan.node.completed.delete.request`<br>`nan_plan_node_completed_delete_request` | 申请人工确认后删除完成节点 | `operationId string`、`expectedSeq integer`、`planId string`、`planNodeId string` | — |
| `plan.redraft.request`<br>`nan_plan_redraft_request` | 申请人工确认后按预览范围重拟子图 | `operationId string`、`expectedSeq integer`、`planId string`、`planNodeId string`、`confirmedNodeIds string[]` | — |
| `plan.repair.confirm.request`<br>`nan_plan_repair_confirm_request` | 申请人工确认后确认失败修复 | `operationId string`、`expectedSeq integer`、`planId string`、`repairId string` | — |
| `plan.join.update.request`<br>`nan_plan_join_update_request` | 申请人工确认后调整汇合依赖或名称 | `operationId string`、`expectedSeq integer`、`planId string`、`planNodeId string`、`title? string`、`dependsOn? string[]` | — |
| `plan.join.remove.request`<br>`nan_plan_join_remove_request` | 申请人工确认后移除汇合 | `operationId string`、`expectedSeq integer`、`planId string`、`planNodeId string` | — |
| `plan.edge.advanced.add.request`<br>`nan_plan_edge_advanced_add_request` | 申请人工确认后添加分支或系统依赖 | `operationId string`、`expectedSeq integer`、`planId string`、`fromNodeId string`、`toNodeId string`、`kind input/branch/sys` | — |
| `plan.edge.advanced.remove.request`<br>`nan_plan_edge_advanced_remove_request` | 申请人工确认后移除高级依赖 | `operationId string`、`expectedSeq integer`、`planId string`、`edgeId string` | — |
| `plan.lock.release.request`<br>`nan_plan_lock_release_request` | 申请人工确认后手动释放规划锁 | `operationId string`、`expectedSeq integer`、`planId string`、`planNodeId string` | — |
| `plan.close.request`<br>`nan_plan_close_request` | 申请人工确认后完成或取消规划 | `operationId string`、`expectedSeq integer`、`planId string`、`status done/cancelled`、`reason? string` | — |
| `plan.handoff.claim.request`<br>`nan_plan_handoff_claim_request` | 申请人工确认后从指定会话建立规划 | `operationId string`、`expectedSeq integer`、`runId string`、`title? string`、`goal? string`、`draftWorkId? string` | — |
| `assistant.next.request`<br>`nan_assistant_next_request` | 申请人工确认后请助理接续规划 | `operationId string`、`expectedSeq integer`、`planId string`、`prompt? string` | — |
| `assistant.proposal.decide.request`<br>`nan_assistant_proposal_decide_request` | 申请人工确认后接受或忽略节点编辑、删除或替代建议 | `operationId string`、`expectedSeq integer`、`planId string`、`planNodeId string`、`action accept/dismiss` | — |
| `assistant.flow.decide.request`<br>`nan_assistant_flow_decide_request` | 申请人工确认后保存或忽略工作区流程草稿，接受时需目标层版本 | `operationId string`、`expectedSeq integer`、`planId string`、`draftId string`、`action accept/dismiss`、`etag? string` | — |
| `material.draft.decide.request`<br>`nan_material_draft_decide_request` | 申请人工确认后确认或忽略素材草稿，确认时需布局版本和位置 | `operationId string`、`expectedSeq integer`、`planId string`、`batchId string`、`anchorNodeId? string`、`action confirm/dismiss`、`expectedSidecarRevision? integer`、`items? object[]` | — |
| `work.stage.append.request`<br>`nan_work_stage_append_request` | 申请人工确认后追加工作阶段 | `operationId string`、`expectedSeq integer`、`workId string`、`nodeId? string`、`name string`、`stageId? string`、`mode? cowork/auto`、`agentRef? string`、`prompt? string`、`executor? object`、`afterNodeId? string`、`beforeNodeId? string`、`session? object`、`autoMount? boolean`、`locks? string[]` | — |
| `work.step.approve.request`<br>`nan_work_step_approve_request` | 申请人工确认后批准指定轮次 | `operationId string`、`expectedSeq integer`、`workId string`、`nodeId string`、`attempt integer`、`comment? string` | — |
| `work.step.reject.request`<br>`nan_work_step_reject_request` | 申请人工确认后退回指定轮次 | `operationId string`、`expectedSeq integer`、`workId string`、`nodeId string`、`attempt integer`、`reason string`、`targetNodeId? string` | — |
| `work.step.retry.request`<br>`nan_work_step_retry_request` | 申请人工确认后重试指定轮次 | `operationId string`、`expectedSeq integer`、`workId string`、`nodeId string`、`attempt integer` | — |
| `work.step.rerun.request`<br>`nan_work_step_rerun_request` | 申请人工确认后重跑步骤或级联下游 | `operationId string`、`expectedSeq integer`、`workId string`、`nodeId string`、`attempt integer`、`mode cascade/single_step` | — |
| `work.step.signoff.request`<br>`nan_work_step_signoff_request` | 申请人工确认后签收协作交付 | `operationId string`、`expectedSeq integer`、`workId string`、`nodeId string`、`attempt integer`、`comment? string`、`summary? string`、`writes? object[]` | — |
| `work.blackboard.patch.request`<br>`nan_work_blackboard_patch_request` | 申请人工确认后更新黑板条目 | `operationId string`、`expectedSeq integer`、`workId string`、`name string`、`value JSON`、`note? string` | — |
| `work.advanced.create.request`<br>`nan_work_advanced_create_request` | 申请人工确认后以指定来源创建工作 | `operationId string`、`source object`、`title string`、`goal string`、`input? object` | — |
| `run.handoff.request`<br>`nan_run_handoff_request` | 申请人工确认后发起会话转交 | `operationId string`、`expectedSeq integer`、`runId string`、`note? string` | — |
| `run.permission.decide.request`<br>`nan_run_permission_decide_request` | 申请人工确认后处理指定工具许可 | `operationId string`、`expectedSeq integer`、`runId string`、`requestId string`、`decision allow/deny`、`remember? turn/run` | — |
| `run.advanced.create.request`<br>`nan_run_advanced_create_request` | 申请人工确认后按指定引擎、模型和权限创建会话 | `operationId string`、`agentId string`、`title? string`、`engine? agy/cursor/codebuddy/codex/native`、`model? string`、`modelConfig? object`、`permission? object` | — |
| `git.lease.mount.request`<br>`nan_git_lease_mount_request` | 申请人工确认后为指定规划、会话或工作挂载隔离目录 | `operationId string`、`owner object`、`strategy? worktree/shadow`、`branchName? string`、`targetBranch? string` | — |
| `git.lease.sync.request`<br>`nan_git_lease_sync_request` | 申请人工确认后同步分支或继续处理冲突 | `operationId string`、`expectedSeq integer`、`leaseId string`、`continueConflict? boolean` | — |
| `git.lease.commit.request`<br>`nan_git_lease_commit_request` | 申请人工确认后提交指定工作分支 | `operationId string`、`expectedSeq integer`、`leaseId string`、`pull boolean`、`commitMessage? string` | — |
| `git.lease.target.request`<br>`nan_git_lease_target_request` | 申请人工确认后切换合入目标 | `operationId string`、`expectedSeq integer`、`leaseId string`、`targetBranch string` | — |
| `git.lease.land.request`<br>`nan_git_lease_land_request` | 申请人工确认后合入明确指定的目标分支 | `operationId string`、`expectedSeq integer`、`leaseId string`、`targetBranch string`、`style? merge/squash/no_ff/ff_only`、`repos? string[]`、`releaseAfter? boolean`、`commitMessage? string` | — |
| `git.lease.continue.request`<br>`nan_git_lease_continue_request` | 申请人工确认后继续指定目标的合入 | `operationId string`、`expectedSeq integer`、`leaseId string`、`targetBranch string`、`style? merge/squash/no_ff/ff_only`、`releaseAfter? boolean` | — |
| `git.lease.abort.request`<br>`nan_git_lease_abort_request` | 申请人工确认后中止合入 | `operationId string`、`expectedSeq integer`、`leaseId string` | — |
| `git.lease.release.request`<br>`nan_git_lease_release_request` | 申请人工确认后释放工作树，可能丢弃修改 | `operationId string`、`expectedSeq integer`、`leaseId string`、`dirty? discard/snapshot`、`deleteBranch? boolean` | — |
| `observe.review.get`<br>`nan_observe_review_get` | 查询本项目人工处理状态 | `operationId string` | — |
