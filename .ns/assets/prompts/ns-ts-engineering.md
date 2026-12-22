---
schemaVersion: 1
name: NaN-Studio TS 工程品味与质量门禁
kind: prompt
description: 独立版 NaN-Studio 的 TS(strict) 编码品味、纯核薄壳原则与强制校验门禁（依赖边界以 AGENTS.md 为唯一真相源）
---
# NaN-Studio TS 工程品味与质量门禁

> 7+3 包依赖矩阵、通道路径与里程碑范围以仓库根 `AGENTS.md` 为唯一真相源，本文件不重复抄写，开工前必读 `AGENTS.md` 及目标模块对应的 `docs/specs/` 契约和 `docs/engineering/architecture/` 架构说明。

## 一、核心工程品味
1. **纯核薄壳（Pure Core, Thin Shell）**：领域规则、状态转移与校验一律落在 `packages/core` 零 I/O 纯函数（无 `async` / `Promise` / `Date` / `Math.random` / `setTimeout` / `node:*`）；`engine` 只用端口不碰 `node:*`；`server` / `cli` / `web` 只做薄壳转发与投影。
2. **非法状态不可表达**：禁止用多个互斥布尔值拼状态，统一用判别联合（`kind` / `status`）与穷尽检查；关键实体 ID 保持 Brand 类型安全。
3. **边界净化，内部纯净**：外部输入（CLI 参数、HTTP/WS 载荷、磁盘配置、子进程输出）只在入口层校验与归一化；内部全线 `TypeScript strict` + `readonly` 优先，严禁新增 `any` / `as any`。
4. **显式优于魔法，取消与错误为一等公民**：早返回、低嵌套；参数超过 3 个收为具名 `opts` 对象；异步与订阅显式透传 `AbortSignal` 或返回清理函数；错误使用 `protocol` 结构化错误，严禁静默吞错 `catch {}`。
5. **高内聚与低噪音**：文件职责单一、避免顺手重构无关代码；注释只解释 Why / 不变量 / 权衡，不复述代码；高频事件流避免无意义全量深拷贝与多余重渲染。

6. **按改动选择回归场景**：工作区策略覆盖非仓库、空仓库和同父并行例外；锁覆盖跨工作区容量、缩容、失败与中断归还；分支用临时仓库验证根 → A → B 的父边、实际基准和默认合回目标。额度查询用夹具覆盖单引擎失败与真实零值。

## 二、强制工程门禁
- 日常局部改动自检：`pnpm test:affected`
- 交付与合并硬门禁：`pnpm check`（串联 `typecheck` → `lint` → `check:boundaries`（含影响映射与规格检查）→ `test:fast`）
- 格式化与安全修复：`pnpm format`
- 严禁带红灯交付，严禁为了过测试而注释断言或调用真实外部模型商（自动化测试只用 stub / fixture）。
