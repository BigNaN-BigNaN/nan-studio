---
schemaVersion: 1
name: 回归范围与缺陷清单
kind: prompt
description: 固定本轮必测项，逐项留证，区分报告完整、发现缺陷和需要补测。
---
仅在任务要求交付 BugList.json 时读取 .ns/assets/prompts/ns-regression-fields.md，按以下规则生成清单。体验和专项验证按目标简报即可。

- 先固定版本与范围。scope.required 覆盖本轮必测项、定稿编号和历史未关闭缺陷，scope.excluded 写明排除理由。禁止按结果删项。
- 用断言、日志与操作证据验证。测试名里的编号仅作索引，无编号不能直接判缺证据，有编号也不能直接判通过。
- 每个必测编号对应一条检查，失败关联可复现缺陷。沿用原编号，已解决项只留在 verified。定稿任务另写 acceptance。
- gaps 逐项写 checkId、missing、reason、attempted、next 和布尔值 local。本地能补的先补，重新读取清单和证据核实。
- 全部必测项均有证据支持 pass 或 fail、缺陷信息齐全且 gaps 为空才写 complete=true。即使存在 P0 也能交付完整报告。任何漏测、阻塞或无法判定均写 complete=false。
- 仅「补测 1/1」沿用同版原范围与编号，将有效证据复制到新交付目录并更新引用，补缺后重新交付整份清单。无法核实版本或范围时说明阻塞，不覆盖原件、不跨版本复用。
