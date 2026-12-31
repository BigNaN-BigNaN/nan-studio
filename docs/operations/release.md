# 单包构建与发布核对

[工程索引](../engineering/README.md) · [发布契约](../specs/07-channels-and-release.md) · [发布流水线](../../.github/workflows/release.yml)

## 1. 先确认 npm 发布渠道

NaN Studio 只把**补丁号为 9999 且无预发布后缀**的版本认作稳定版。例如 `1.3.9999` 是稳定版，`1.3.10`、`1.4.1` 和 `1.4.9999-rc.1` 都是公开预览版。Git 标签标识提交，npm 的 [dist-tag](https://docs.npmjs.com/cli/v11/commands/npm-dist-tag/) 决定按标签安装时拿到哪个版本。两者都不能单独证明版本稳定。

发布前后都从 npm 官方源只读查询，保存两次结果。

```sh
npm view nan-studio versions --json --registry=https://registry.npmjs.org/
npm view nan-studio dist-tags --json --registry=https://registry.npmjs.org/
```

先查版本列表中是否已有稳定版，再按下表填写审批摘要。示例按行演进，实际版本以查询结果和本次验收目标为准。

| 发布阶段 | 本次版本示例 | 发布后 latest（默认安装） | 发布后 preview（公开预览） |
| --- | --- | --- | --- |
| 首个稳定版之前 | `1.3.10` | `1.3.10` | `1.3.10` |
| 首个稳定版 | `1.3.9999` | `1.3.9999` | 保留 `1.3.10` |
| 分流后发布预览版 | `1.4.1` | 保留 `1.3.9999` | `1.4.1` |
| 分流后发布稳定版 | `1.4.9999` | `1.4.9999` | 保留 `1.4.1` |

每个版本只发布一次。分流后只推进目标渠道，保留另一渠道的版本。跨版本线先确认新版本号，避免把稳定版的下一次日常迭代直接升为补丁号 10000。

**首次发布稳定版前**，确认 `preview` 已指向要保留的预览版。当前 README 的 `npm preview` 是徽章文案，取值来自默认渠道。分流时在中英文 README 中用[两个徽章](https://shields.io/badges/npm-version-with-dist-tag)分别展示 `latest` 和 `preview` 的版本，并区分默认安装与预览版安装。中文 README 会随包发布，相关调整需在发版准备前合入。

## 2. 本地预检

涉及对外工具、助理或操作员参数时，在源码仓库执行 `pnpm docs:generate`，核对[指令参考](../commands/README.md)的变化。提交生成页及对应定义，运行 `pnpm check` 验证二者同步。协议和存储有变化时补齐[兼容记录](../changelog/protocol.md)。

在仓库根确认 Node 满足 `package.json` 的最低版本，使用声明的 pnpm 版本。构建会刷新发行产物目录，先确认其中没有需要保留的手工文件。

```sh
pnpm install --frozen-lockfile
pnpm release:preflight
```

`scripts/release-preflight.ts` 默认执行门禁、构建和打包冒烟。`scripts/build-release.ts` 生成 `dist/` 并将可发布包暂存于 `dist-release/`。检查发行包名称与版本、命令行入口、系统工具、服务和 Web 资源。冒烟会在临时位置安装打包产物并核对 `nan version --json`。

| 结果 | 下一步 |
| --- | --- |
| 门禁失败 | 从首条错误复现，修复后完整重跑 |
| 多余拆分文件或缺失入口 | 检查打包配置和入口清单，重新构建 |
| 包安装失败或版本不一致 | 对比根版本、发行清单与临时安装版本，暂停发布 |
| 预检全部通过 | 记录提交、目标版本与测试范围，继续核对 CI 和发布授权 |

## 3. 人工审批与流水线边界

[发布子规划](../../.ns/flows/nan-release-flow.json)经批准后运行[推送脚本](../../scripts/release-publish.ts)，只推送目标分支和本次版本标签。完整预检会记录当时的提交和 `package.json` 内容，推送脚本只接受与记录一致的提交。审批期间若有新提交或版本改动，须重新预检并审批。也可用 `--expect-sha <提交号>` 再核对一次审批时看到的提交。[发布流水线](../../.github/workflows/release.yml)读取官方版本列表并按第一节选择标签。手动发布默认使用自动选择，明确指定的主标签不符时中止。推送版本标签、手动触发发布和修改线上标签均须在明确授权范围内。

审批前在仓库根执行以下只读演练，核对验收提交、包版本、审批范围和两个标签的预期值。现有版本禁止重发。

```sh
npm view nan-studio versions dist-tags --json --registry=https://registry.npmjs.org/ | node scripts/release-tags.mjs
pnpm release:publish --dry-run
```

首个稳定版前只发包一次，先通过 `latest` 发布，再给同一版本添加 `preview`。审批前须确认 npm 可信发布配置允许 [Allow npm dist-tag](https://docs.npmjs.com/trusted-publishers/#managing-dist-tags-with-trusted-publishing)，普通发布权限不会自动授予此权限。审批人对照[发布准备提示词](../../.ns/assets/prompts/release-prepare.md)核实补标责任人。以尚未发布首个稳定版的情况为例。

| npm 标签 | 发布前 | 目标 | 流水线动作 |
| --- | --- | --- | --- |
| `latest` | `1.3.10` | `1.3.11` | 发布一次安装包 |
| `preview` | 未设置 | `1.3.11` | 指向同一个安装包 |

发布后每隔 15 秒重查两个标签，等待约 10 分钟，均符合预期后才创建发布记录。补标或核验失败时先查官方源，包可能已经发布，禁止直接重跑发包步骤。若发包已成功但官方源仍返回旧值，等待同步后复核版本、两个标签和实际安装结果。通过主分支手动触发的发布会跳过自动创建发布记录，核验通过后用已有版本标签和流水线模板补建记录。

核对 `package.json` 的 `nanStudio` 版本、[协议登记](../changelog/protocol.md)及兼容样本。核对[持续集成](../../.github/workflows/ci.yml)中实际完成的平台，本地预检不覆盖全部端到端测试。Windows 全量验证通过后，在 Ubuntu 上先执行预检和打包冒烟，再由单独的任务发布已打好的安装包。只有发布任务能使用 npm 发布身份，它不安装项目依赖。流水线只接受主分支或版本标签，且提交必须已在主分支上。独立的 Ubuntu 与 macOS 兼容性测试排队或失败均不阻塞发布，但会影响工作流整体状态。

## 4. 发布后核验与补标

1. 查看发布任务、版本与来源证明，复查第一节两个查询。对照审批摘要逐项核对本次版本、两个标签及应保持不变的版本，记录提交与工作流链接。推送成功只表示已触发流程。
2. 若包已存在且只差标签，保留发布记录，**不要重复发布同一版本**。例如尚无稳定版、`latest=1.3.11` 且缺少 `preview` 时，经明确授权的维护者可按下例补标。发布准备智能体不修改线上标签。

   ```sh
   npm dist-tag add nan-studio@1.3.11 preview --registry=https://registry.npmjs.org/
   ```

   执行前再次核实版本和标签，避免覆盖更新的预览版。如可信发布工作流缺少标签管理权限，须先核对对应配置。
3. 补标后重新读取官方源，核对中英文 README 徽章及发布说明。结果符合预期才记录渠道核验通过。仅有兼容性任务失败时，单独跟进该平台。

## 5. 安装、更新与异常处理

默认安装 `npm install -g nan-studio` 和两端安装脚本使用 `latest`。安装脚本按需下载 Node.js 时会核对官方 SHA-256，不一致则丢弃。默认 npm 源安装失败时，先询问再改用第三方镜像。无人值守安装可设置 `NAN_ALLOW_MIRROR=1` 允许切换。升级脚本内的 Node.js 版本时，须同时更新两个脚本中的校验值。确认 `preview` 标签存在后，才向用户提供 `npm install -g nan-studio@preview`。分流初期预览标签可能仍指向较早的版本，切换前先比较版本号。

命令行更新默认查询 `latest`。网页更新从版本列表筛选高于当前版本的候选。当只有更高的预览版可用时，稳定版用户不会收到自动提醒，手动检查仍可发现它。变更 npm 标签不会自动改变网页筛选逻辑。分流时分别验证默认安装、预览安装、稳定版自动检查、手动检查和禁止降级。

已发布版本异常时停止推广，保留安装版本与更新结果记录。评估数据库兼容性后决定修复版本或恢复方案。旧程序遇到高版本数据库会拒绝启动，参照[数据恢复](./data-recovery.md)。

生产自更新与本地构建分别处理。源码开发不运行生产更新。验证更新检测、缓存和替换逻辑使用 `tests/e2e/system/update.e2e.test.ts` 的隔离环境。
