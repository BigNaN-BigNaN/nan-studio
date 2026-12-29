---
schemaVersion: 1
name: 网页体验与视觉验收
kind: prompt
description: 隔离操作、真实截图、按路径留证并释放会话。
---
仅网页实测时使用独立无头沙箱。确认无需桌面交互后，在当前工作树用 pnpm ux:browser start --sandbox --session <唯一名> 启动。同一会话用 snapshot 定位，操作目标路径，检查 screenshot、console 和 network，记录预期、实际与截图位置。结束或异常时执行 pnpm ux:browser stop --session <同名>。禁止唤醒、解锁或接管浏览器。
按定稿验收时，同状态对照原图、定稿与本轮实测图，核对信息取舍和失败恢复。仅明确要求全量视觉走查时覆盖 390×844、1080×1080、1440×900 及深浅主题，检查溢出、遮挡、对比度、键盘、触控、加载与失败。缺证据写明限制。
