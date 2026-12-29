# AGENTS.md

NaN-Studio repository instructions for humans and AI agents.
Keep this file short (≤120 lines). Details live in `docs/` — do not duplicate design prose here.

## Product & Self-Hosting Scope
- NaN-Studio self-hosts its own development via workspace `.ns/` (`agents/`, `assets/`, `flows/`).
- Active surfaces: Simplified Chinese Web UI, workspace `.ns/` config & three-layer assets, four-engine chat, blueprint/work orchestration, Plan canvas workbench, and Git branch/worktree isolation & landing.
- Default server is strictly single-machine (**no** federation UI/shell enabled by default).

## Common Commands
- Develop and commit directly on local `main` unless the user explicitly requests a separate branch or worktree.
- `pnpm check` — Hard gate (`typecheck` → `biome` → `boundaries/impact-map/specs → check:docs` → `test:fast`). Must pass before handoff / merge.
- `pnpm check:specs` — Validate `docs/specs/*.md` code-free purity, Mermaid state diagrams, unique `Case ID`s, three-state alignment ledger, and test `[CASE-ID]` anchors.
- `pnpm format` — Format and fix safe lint issues (`biome check --write .`).
- `pnpm test:affected` — Default self-check after a change (includes uncommitted work).
- `pnpm build:release` — Single-package release bundle into `dist/`.
- `pnpm nan <args>` — CLI in **dev** channel (`~/.ns-dev`, port `47220`). **Never** touch `~/.ns`.

- `pnpm docs:generate` — regenerate the command catalog after changing tools, proposal fields, routes or operator actions. `pnpm check:docs` checks generated pages, local links and navigation.
- [Source map](docs/engineering/repository.md) · [Operation lifecycle](docs/architecture/10-operations.md) · [Adding an operation](docs/engineering/add-operation.md).
- Tool sessions are scoped to one workspace. Keep operator actions and approval codes outside model tools.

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
- Workspace layer: `<root>/.ns/` (config, agents, assets, flows). Product agents live here — **not** in this root `AGENTS.md`.
- `nan update` is **prod-only**. Dogfood / local work uses `pnpm nan` + `~/.ns-dev`.
- Never silently execute `lease.land` into target main branch.
- Web user-facing copy: **Simplified Chinese**. Do not leave English chrome in primary flows; use "规划" (`Plan`), never legacy "Case/案件".
- Automation / CI: do not call real model providers; use stubs or recorded fixtures.
- Honest acceptance: do not claim features or cases done unless covered by tests and DoD ([delivery](./docs/engineering/delivery.md)).

## Spec-Code Sync Contract (`docs/specs/`)
- Every user-visible behavior is governed by `docs/specs/NN-<module>.md` (pure requirements, Mermaid state diagrams, exhaustive Case tables, **zero code/identifiers**; legacy drafts stay in gitignored `docs_old/`).
- Every Case row carries an honest alignment status (`✅ 已对齐` | `⚠️ 现状偏差` | `📋 规划待建`), enforced by `pnpm check:specs` against the bottom ledger and test `[CASE-ID]` tags.
- Any change altering user-visible behavior MUST update the matching `docs/specs/NN-<module>.md` in the same branch (`ns-dev` writes, `ns-code-reviewer` rejects unsynced diffs).

## Authoritative specs (read, don't fork)
- Index & spec rules: `docs/README.md`
- Product requirements (pure specs, no code): `docs/specs/`
- Engineering gate: `docs/engineering/standards.md`
- Merge DoD & honest acceptance: `docs/engineering/delivery.md`
- Dev dogfood loop: `docs/engineering/dogfood-self-host.md`
