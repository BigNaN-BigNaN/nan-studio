<p align="center">
  <img src="https://bignan-bignan.github.io/nan-studio/n.svg" width="88" height="88" alt="">
</p>

<h1 align="center">NaN Studio</h1>

<p align="center">
  <strong>让每一次思考持续接力。</strong><br>
  N Agents. N Possibilities.
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/nan-studio"><img src="https://img.shields.io/npm/v/nan-studio?label=npm%20preview&amp;color=08756e" alt="npm 预览版"></a>
  <a href="https://www.npmjs.com/package/nan-studio"><img src="https://img.shields.io/npm/dm/nan-studio?color=08756e" alt="npm 月下载量"></a>
  <a href="https://opensource.org/license/mit"><img src="https://img.shields.io/npm/l/nan-studio?color=08756e" alt="MIT 许可证"></a>
</p>

<p align="center">
  <a href="https://bignan-bignan.github.io/nan-studio/">官方网站</a> ·
  <a href="https://bignan-bignan.github.io/nan-studio/guide/">快速开始</a> ·
  <a href="https://bignan-bignan.github.io/nan-studio/features/canvas/">产品特性</a> ·
  <a href="https://github.com/BigNaN-BigNaN/nan-studio/blob/main/README.en.md">English</a>
</p>

**AI 的执行能力正在快速增长，而开发者的注意力依然有限。**

你可以让多个智能体同时工作，却很难同时关注每一段对话、每一个执行过程和每一份交付结果。任务越多，你就越容易把时间花在切换窗口、转述需求和等待下一步上。

我们希望把人的注意力留给真正值得思考的事情。

- **汇聚上下文**　把分散的讨论、方案和交付成果放在一张画布上，需要做决定时，相关信息就在眼前。
- **委托执行**　把无需持续关注的工作交给 AI，让它拆成可独立推进的子规划。
- **延续决策**　定下方向和判断标准，让后续智能体根据实际交付结果继续规划、执行与验证。
- **保留掌控**　随时展开细节、调整方向，在关键步骤停下来确认。

你可以专注于下一件值得思考的事情。<br>
而已经做出的决定，仍在推动工作前进。

## 快速开始

首个稳定版发布前，以下方式默认安装**公开预览版**。Windows 和 macOS / Linux 安装脚本会按需安装 Node.js。

### Windows

在 PowerShell 或 CMD 中运行。

```powershell
powershell.exe -NoProfile -Command "irm https://raw.githubusercontent.com/BigNaN-BigNaN/nan-studio/main/scripts/install.ps1 | iex"
```

### macOS / Linux

```sh
curl -fsSL https://raw.githubusercontent.com/BigNaN-BigNaN/nan-studio/main/scripts/install.sh | sh
```

### npm

已安装 Node.js 24.15.0 或更高版本时，依次运行以下命令。

```sh
npm install -g nan-studio
nan start
```

工作台会在浏览器中打开。首次使用时，按[快速开始](https://bignan-bignan.github.io/nan-studio/guide/)接入一个已授权的 AI 引擎，选择项目目录，创建第一个任务。

### 更新

```sh
nan update
```

## 通过指令操作工作区

同一张规划可以用 Web 编辑，也可以在没有网页的环境中通过 CLI 或 MCP 建立节点、绑定流程、添加引用和查询结果。内置助理可以提出草稿，涉及人工确认的请求由操作员单独核对。

[从空规划到两节点草稿](https://github.com/BigNaN-BigNaN/nan-studio/blob/main/docs/guides/headless.md) · [指令目录与授权](https://github.com/BigNaN-BigNaN/nan-studio/blob/main/docs/commands/README.md) · [开发与代码目录](https://github.com/BigNaN-BigNaN/nan-studio/blob/main/docs/engineering/repository.md)

## 核心能力

| 能力 | 你可以做什么 |
| --- | --- |
| [无限画布](https://bignan-bignan.github.io/nan-studio/features/canvas/) | 在一张画布上组织对话、素材和任务，放大查看细节，缩小把握全局。 |
| [多引擎支持](https://bignan-bignan.github.io/nan-studio/manual/engines/) | 接入 Codex、Cursor、CodeBuddy、AGY，复用本机已有的命令行工具和登录状态。 |
| [自定义智能体](https://bignan-bignan.github.io/nan-studio/manual/agents/) | 为不同角色选择引擎和模型，配置提示词、权限与职责。 |
| [素材与引用](https://bignan-bignan.github.io/nan-studio/manual/materials/) | 选中一份方案和一张设计稿，让开发和验收沿用同一套依据。 |
| [智能规划](https://bignan-bignan.github.io/nan-studio/manual/canvas/) | 用自然语言描述目标，检查助理提出的任务分工和依赖关系。 |
| [工作流编排](https://bignan-bignan.github.io/nan-studio/features/agents/) | 并行推进独立任务，等各路成果汇合后再启动下游工作，按需加入人工审批。 |
| 智能接力（开发版） | 提前交代下一步，例如「如果验收发现问题，按原因安排修复和复验，先把草稿交给我确认」。 |
| Git 隔离 | 使用分支和 Git worktree 隔离并行开发任务，分别审查变更并决定如何合入。 |
| 工作区资产 | 将项目常用的智能体、提示词和工作流保存在项目目录中，供团队复用。 |
| [本地运行](https://bignan-bignan.github.io/nan-studio/manual/workspace/) | 在自己的电脑上管理工作区、任务和执行记录。模型调用由所选引擎处理。 |

## Built with NaN Studio

我们用 NaN Studio 开发 NaN Studio。

从讨论需求、拆分任务，到实现、审查、回归测试和准备发布，我们每天都在使用这套工作台。你可以直接查看本仓库里的[智能体配置](https://github.com/BigNaN-BigNaN/nan-studio/tree/main/.ns/agents)、[工作流](https://github.com/BigNaN-BigNaN/nan-studio/tree/main/.ns/flows)和[工作区资产](https://github.com/BigNaN-BigNaN/nan-studio/tree/main/.ns/assets)。

## 持续演进

Git 工作区隔离、多引擎适配、复杂工作流的稳定性和画布交互体验都还在打磨。**接下来的几个月，我们会保持高频迭代。**

如果你遇到了问题，或有更顺手的工作方式，欢迎[提交 Issue](https://github.com/BigNaN-BigNaN/nan-studio/issues)。告诉我们当时想做什么、实际发生了什么，以及你希望它怎样工作。

哪怕只是一个让你觉得「这里本来可以更简单」的瞬间，也值得告诉我们。

## 文档与反馈

[快速开始](https://bignan-bignan.github.io/nan-studio/guide/) · [使用手册](https://bignan-bignan.github.io/nan-studio/manual/engines/) · [常见问题](https://bignan-bignan.github.io/nan-studio/manual/faq/) · [开发文档](https://github.com/BigNaN-BigNaN/nan-studio/blob/main/docs/README.md) · [GitHub Issues](https://github.com/BigNaN-BigNaN/nan-studio/issues)

## License

[MIT](https://opensource.org/license/mit)
