## Summary

<!-- 简述本次改动的目标与核心范围 -->

## Definition of Done (docs/engineering/23-reliability-and-iteration.md §3)

- [ ] `pnpm check` 绿（目标 Biome 零 warning）
- [ ] `pnpm test:affected` 绿（命中 E2E 时未跳过 `build:release`，或说明原因）
- [ ] 若改动 `protocol` / 领域事件 / `dbSchema` / `configSchema.*`：已按 `23 §4` 完成版本 bump、迁移/Upcaster 测试、compat 样本与 `docs/engineering/changelog/protocol.md` 登记
- [ ] 专题 AC 已有对应 T0–T4 测试；涉及黑盒行为已在 `tests/impact-map.json` 映射
- [ ] 新需求与行为变化已同步对应 `docs/specs/NN-<module>.md`（纯需求全 Case、三态对齐如实、`pnpm check:specs` 全绿）
- [ ] 若涉及 `apps/web` 用户可见交互：已覆盖 T4 Playwright 用例（或在此处附书面豁免理由）
- [ ] 严守不变量：无静默 `lease.land`、默认单机零联邦壳、自动化测试未触碰真实模型账号与 `~/.nan-studio`

## Honest Acceptance (`✅` / `⚠️` / `❌`)

<!-- 实事求是列出本次验证范围；任何替身、未联网或降级 UI 必须标 ⚠️ 并说明原因 -->
