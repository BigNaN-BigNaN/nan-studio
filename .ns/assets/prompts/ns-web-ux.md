---
schemaVersion: 1
name: 网页体验与视觉验收
kind: prompt
description: 隔离操作、真实截图、按路径留证并释放会话。
---
在当前工作树以 pnpm ux:browser start --sandbox --session <唯一名> 启动。使用同一会话的 snapshot 定位，实际操作后 screenshot 截图，检查 console 和 network。逐张看图并记录页面、步骤、预期、实际、截图路径及未覆盖项。成功或异常都执行 pnpm ux:browser stop --session <同名>。
体验按目标路径验证。全量视觉走查覆盖 390×844、1080×1080、1440×900 及深浅主题，检查溢出、遮挡、对比度、键盘、窄屏触控、加载与失败状态。按截图区域指出问题，区分强制要求与优化建议。复验按原编号和路径核销。不得拿旧版本证据当本轮结果。
