<p align="center">
  <img src="https://bignan-bignan.github.io/nan-studio/n.svg" width="88" height="88" alt="">
</p>

<h1 align="center">NaN Studio</h1>

<p align="center">
  <strong>N Agents. N Possibilities.</strong><br>
  让每一次思考持续接力。
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/nan-studio"><img src="https://img.shields.io/npm/v/nan-studio?label=npm%20preview&amp;color=08756e" alt="npm preview version"></a>
  <a href="https://www.npmjs.com/package/nan-studio"><img src="https://img.shields.io/npm/dm/nan-studio?color=08756e" alt="Monthly npm downloads"></a>
  <a href="https://opensource.org/license/mit"><img src="https://img.shields.io/npm/l/nan-studio?color=08756e" alt="MIT license"></a>
</p>

<p align="center">
  <a href="https://bignan-bignan.github.io/nan-studio/">Website</a> ·
  <a href="https://bignan-bignan.github.io/nan-studio/guide/">Quick start</a> ·
  <a href="https://bignan-bignan.github.io/nan-studio/features/canvas/">Features</a> ·
  <a href="./README.md">简体中文</a>
</p>

**AI can take on more work every day. Your attention is still limited.**

You can run several agents at once, but keeping up with every conversation, task, and result takes time. The more you delegate, the more time you can lose switching windows, repeating requirements, and waiting to give the next instruction.

We want you to spend that attention on the decisions that matter.

- **Bring context together.** Keep discussions, designs, and deliverables on one canvas so you can see the evidence behind a decision.
- **Delegate the details.** Let AI break work that needs little supervision into smaller plans that agents can carry out independently.
- **Carry decisions forward.** Set the direction and criteria once. Agents can use the results of earlier tasks to plan, implement, and verify the next steps.
- **Stay in control.** Inspect the details, change direction, or require approval at key steps.

You can turn your attention to the next question worth solving.<br>
The decisions you've already made keep the work moving.

## Quick start

Until the first stable release, all three methods install the **public preview** by default. The Windows and macOS/Linux scripts install Node.js if needed and start NaN Studio.

### Windows

Run in PowerShell or Command Prompt.

```powershell
powershell.exe -NoProfile -Command "irm https://raw.githubusercontent.com/BigNaN-BigNaN/nan-studio/main/scripts/install.ps1 | iex"
```

### macOS / Linux

```sh
curl -fsSL https://raw.githubusercontent.com/BigNaN-BigNaN/nan-studio/main/scripts/install.sh | sh
```

### npm

If you already have Node.js 24.15.0 or later, run these commands in order.

```sh
npm install -g nan-studio
nan start
```

NaN Studio opens in your browser. Follow the [quick start guide](https://bignan-bignan.github.io/nan-studio/guide/) to sign in to an AI engine, select a project folder, and create your first task. The interface and guides are currently in Simplified Chinese.

### Update

```sh
nan update
```

## Control a workspace from a script

Use the Web workbench, CLI or MCP to edit the same plan. Scripts can add nodes, bind workflows, attach references and read results without opening a browser. The assistant can propose drafts. An operator reviews requests that require approval.

[Two-node example](https://github.com/BigNaN-BigNaN/nan-studio/blob/main/docs/guides/headless.md) · [Command reference](https://github.com/BigNaN-BigNaN/nan-studio/blob/main/docs/commands/README.md) · [Source tree](https://github.com/BigNaN-BigNaN/nan-studio/blob/main/docs/engineering/repository.md)

## Core features

| Feature | What you can do |
| --- | --- |
| [Infinite canvas](https://bignan-bignan.github.io/nan-studio/features/canvas/) | Arrange conversations, materials, and tasks together. Zoom in to inspect a detail or out to see the whole project. |
| [Multiple engines](https://bignan-bignan.github.io/nan-studio/manual/engines/) | Connect Codex, Cursor, CodeBuddy, or AGY using the CLI tools and accounts you already use on your machine. |
| [Custom agents](https://bignan-bignan.github.io/nan-studio/manual/agents/) | Choose an engine and model for each role, then set its instructions, permissions, and responsibilities. |
| [Shared materials](https://bignan-bignan.github.io/nan-studio/manual/materials/) | Give developers and testers the same brief and design by selecting them on the canvas. |
| [Task planning](https://bignan-bignan.github.io/nan-studio/manual/canvas/) | Describe your goal in plain language and review the assistant's proposed tasks and dependencies. |
| [Workflows](https://bignan-bignan.github.io/nan-studio/features/agents/) | Run independent tasks in parallel, wait for their results before starting the next task, and add approval steps as needed. |
| Agent handoffs (development build) | Set instructions in advance, such as “If tests uncover issues, group them by cause and draft a plan for fixes and retesting. Wait for my approval.” |
| Git isolation | Use branches and Git worktrees to keep parallel changes separate, review each one, and decide how to merge them. |
| Workspace assets | Store agents, prompts, and workflows in your project directory so your team can reuse them. |
| [Local workspace](https://bignan-bignan.github.io/nan-studio/manual/workspace/) | Manage projects, tasks, and execution history on your machine. Your selected engine handles model requests. |

## Built with NaN Studio

We use NaN Studio to build NaN Studio.

We work here every day, from discussing requirements and planning tasks to implementing changes, reviewing code, running regression tests, and preparing releases. Explore the [agents](https://github.com/BigNaN-BigNaN/nan-studio/tree/main/.ns/agents), [workflows](https://github.com/BigNaN-BigNaN/nan-studio/tree/main/.ns/flows), and [workspace assets](https://github.com/BigNaN-BigNaN/nan-studio/tree/main/.ns/assets) we use in this repository.

## What's next

We're still refining Git workspace isolation, compatibility across AI engines, reliability in complex workflows, and interactions on the canvas. **We plan to ship frequent updates over the next few months.**

If something goes wrong or you see a simpler way to work, please [open an issue](https://github.com/BigNaN-BigNaN/nan-studio/issues). Tell us what you wanted to do, what happened, and what you expected.

Even a moment when you thought “this could be simpler” is worth sharing.

## Documentation and feedback

[Quick start](https://bignan-bignan.github.io/nan-studio/guide/) · [User manual](https://bignan-bignan.github.io/nan-studio/manual/engines/) · [FAQ](https://bignan-bignan.github.io/nan-studio/manual/faq/) · [Developer docs](https://github.com/BigNaN-BigNaN/nan-studio/blob/main/docs/README.md) · [GitHub Issues](https://github.com/BigNaN-BigNaN/nan-studio/issues)

## License

[MIT](https://opensource.org/license/mit)
