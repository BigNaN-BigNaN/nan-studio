# AGENTS.md

NaN-Studio repository instructions for humans and AI agents.
Keep this file short (≤120 lines). Details live in `docs/` — do not duplicate design prose here.

## Current milestone (M1)
- Ship: Chinese Web UI, workspace init → `<root>/.ns/`, agents/assets under `.ns`, single-chat with all four engines.
- Defer: Plan tree, work canvas, Hub federation UI/shell.
- Do not expand scope into deferred surfaces in the same change set.

## Common Commands
- `pnpm check` — Hard gate (typecheck → biome → boundaries/impact-map → test:fast). Must pass before handoff / merge.
- `pnpm format` — Format and fix safe lint issues (`biome check --write .`).
- `pnpm test:affected` — Default self-check after a change (includes uncommitted work).
- `pnpm build:release` — Single-package release bundle into `dist/`.
- `pnpm nan <args>` — CLI in **dev** channel (`~/.ns-dev`, port `47220`). **Never** touch `~/.ns`.

## 7+3 Dependency Boundaries
Enforced by `tsc -b` + Biome + AST check. Summary only:
- `packages/protocol`: zero deps (`ES2022`, `types: []`).
- `packages/core`: `protocol` only; pure sync (no `async`/`Promise`/`Date`/`Math.random`/`setTimeout`/`node:*`).
- `packages/engine`: `protocol` + `core`; no `node:*`, `Date.now`, or `setTimeout` (use ports).
- `packages/sys-ops`: zero internal package deps.
- `packages/native-loop`: standalone; no `@nan-studio/*`.
- `packages/runtime`: `protocol`, `core`, `engine`, `sys-ops`, `native-loop`.
- `packages/server`: `protocol`, `engine`, `runtime` (never import `core` directly).
- `packages/client`: `protocol` only (`ES2022` + DOM; no `node:*`).
- `apps/web`: `protocol` + `client` + React only (never `core`/`engine`/`runtime`/`server`/`node:*`).
- `apps/cli`: `protocol`, `client`, `engine`, `runtime`, `server` (never import `core`; **no business legality checks** in CLI/Web).
- `tests/e2e/**`: only `@nan-studio/test-sandbox`, `protocol`, `client` (no direct `child_process` / `fs.mkdtemp`).

## Channels, paths & product invariants
- Channels: `prod` (`~/.ns`, 47120), `dev` (`~/.ns-dev`, 47220), `test` (explicit `--home`, port 0).
- Workspace layer: `<root>/.ns/` (config, agents, assets). Product agents live here — **not** in this root `AGENTS.md`.
- `nan update` is **prod-only**. Dogfood / local work uses `pnpm nan` + `~/.ns-dev`.
- Default server is single-machine; **no** federation shell by default. Never silently execute `lease.land`.
- Web user-facing copy: **Simplified Chinese** for M1. Do not leave English chrome in primary flows.
- Automation / CI: do not call real model providers; use stubs or recorded fixtures.
- Honest acceptance: do not claim Plan / Canvas / Hub / multi-agent topology done unless covered by tests and DoD ([23](docs/design/23-reliability-and-iteration.md)).

## Authoritative specs (read, don't fork)
- Index: `docs/README.md`
- Engineering gate: `docs/design/15-engineering-standards.md`
- Merge DoD & honest acceptance: `docs/design/23-reliability-and-iteration.md`
- Dev dogfood loop: `docs/runbooks/dogfood-self-host.md`
