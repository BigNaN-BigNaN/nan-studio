---
schemaVersion: 1
name: 全量回归 · 范围与清单字段
kind: prompt
description: 完整回归和同版补测时使用，固定受测版本、证据与缺陷清单格式。
---
从任务目标、原始需求、固定素材和上轮清单列出必测项，逐项编号并写下预期。全量回归覆盖工程检查、发布构建、隔离沙箱冒烟截图和全量自动化测试。冒烟覆盖指定路径和改动的关键行为。涉及接力时在隔离环境用模拟引擎实际操作网页，记录上游完成、接力派生、自动执行到结果回传。

只有明确要求全规格验收时才逐条核对整个规格库。真实跨平台流水线、主干操作、线上发布与标签、真机触屏默认列为专项。明确要求的专项仍属必测，缺环境、记录或授权写明阻塞。模拟注明设备和方式，不冒充真机，不为补证推送、发布或调用真实模型。

只交付一份可解析的 BugList.json 及其引用的日志和截图。列表无项写空数组。

- version 记录 name、commit、branch、changes，包含未提交变更清单及内容指纹。scope.required 每项写 id、target、expected。scope.excluded 每项写 target、reason。
- supplement 为数字，首轮及修复后复验写 0，接力任务目标首行为「补测 1/1」写 1。规则、示例或交付内容中的同名文字不触发补测。
- checks 每项写 id、steps、expected、actual、result、evidence、bugIds。result 取 pass、fail、missing、blocked。已证实偏差用 fail，未测完或缺证据用 missing，受环境或授权限制用 blocked。所有 evidence 均为数组，每条含本轮交付目录内可读文件的相对路径 path 及步骤或日志位置 location。
- bugs 只列未关闭缺陷，每项写 id、severity、issue、environment、steps、expected、actual、checkIds、evidence。verified 按上轮待复验编号写 id、原路径 steps、actual、result、evidence。每个原编号都要有一条，未能复验的 result 写 missing 或 blocked，并在 gaps 用同一编号说明，不得省略。按定稿验收时另写 acceptance 并关联失败编号。
- gaps 列出检查编号 checkId、缺口 missing、原因 reason、已尝试动作 attempted、下一步 next 和本地能否补齐 local。blockedReason 汇总缺口，无缺口写空字符串。范围外事项不计入 gaps。complete=false 的清单仍可交付，但没有有效结论的必测项和原编号须逐一列入 gaps，缺 checkId 或 missing 会被退回。

交付前核对版本未漂移、证据可读且支持结论、复验和定稿编号齐全。摘要列出版本、清单位置、完整性、未关闭编号、复验结论、缺口及下一步。
