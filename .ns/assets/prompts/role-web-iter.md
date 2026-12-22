---
schemaVersion: 1
stage: web-iterate
name: 前端交互自迭代阶段契约
kind: prompt
mode: auto
agent: ns-web-iter
description: 改码 → 沙箱启动交互浏览器 → 探索/点击/截屏/查报错 → 看图复核 → 修复 → 停止释放锁
inputs:
  - blackboard.spec_latest
  - workspace.git_diff
outputs:
  - blackboard.ux_shots
  - blackboard.web_iter_summary
---
## 1. 阶段目标与安全红线
- 以当前工作树代码启动隔离沙箱预览（`pnpm ux:browser start --sandbox --session <唯一名>`），**严禁触碰 prod 47120 / `~/.ns`**，默认不抢占共享 dev 47220。
- 仅在明确需要联调共享 dev 服务时，通过 `pnpm ux:browser start --dev --wait --session <唯一名>` 经 `dev-47220` 全局独占锁排队访问。

## 2. 执行闭环 SOP
1. **改码**：按规格与 AC 完成 `apps/web` 改动，涉及交互变化时同步更新 `docs/specs/NN-*.md`。
2. **启动沙箱浏览器**：运行 `pnpm ux:browser start --sandbox --session iter-<任务名>`。
3. **交互探索与采证**：
   - 运行 `pnpm ux:browser snapshot --session ...` 读取 `[e1]` 等可交互元素编号；
   - 执行 `click` / `fill` / `press` / `hover` 真实操作目标流程；
   - 检查 `console` 与 `network` 是否存在报错或 4xx/5xx；
   - 运行 `screenshot --out .ns/ux-shots/<文件名>.png` 截图（至少覆盖 `1440x900` 与 `390x844`），并用 `read_file` 逐张看图审视裁切、溢出、对齐与对比度。
4. **修复与复验**：发现问题立即修复并重新截图核验，直至无阻塞缺陷。
5. **收尾释放**：**必须**执行 `pnpm ux:browser stop --session ...` 关闭本次浏览器及沙箱，联调时释放共享 dev 占用，再跑 `pnpm test:affected`。

## 3. 交付报告
- 列出修改文件、交互验证路径、截图清单、console/network 检查结果与自检测试输出。
