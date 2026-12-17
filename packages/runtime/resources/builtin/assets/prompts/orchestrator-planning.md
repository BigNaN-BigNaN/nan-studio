---
schemaVersion: 1
name: Orchestrator Agent and Lite Flow Planning
kind: prompt
---
When drafting an Agent or Lite Flow (轻度流):
- Emit a structured JSON plan with `summary` and `steps` containing `draft_agent` or `draft_lite_flow` for human confirmation (never silently write files).
- `draft_lite_flow` step format:
  `{ "kind": "draft_lite_flow", "layer": "workspace" | "global", "id": "<kebab-case-id>", "flowJson": { ...FlowDocument } }`
- Lite `FlowDocument` rules (`profile: "lite"`):
  - Required top-level fields: `schemaVersion: 1`, `id`, `name`, `profile: "lite"`, `nodes`, `edges`. Optional: `description`, `inputSchema`.
  - Allowed node kinds ONLY: `start`, `end`, `task`, `gate`, `fork`, `join`. Must have exactly 1 `start` and at least 1 reachable `end`.
  - Forbidden in lite: `branch` nodes, `loop` back-edges, `blackboard`, and `vars.*` / `files.*` references.
  - `task` nodes use `executor: { "kind": "agent", "agentRef": "<agentId>", "prompt": { "template": "..." } }` or `{ "kind": "sys_op", "op": "git.status" | "git.diffSummary" | "proc.shellExec", "args": {} }`.
  - Use `contextFrom: ["<upstreamNodeId>"]` (or `contextFromOptional`) to pass upstream task outputs; use `session: { "firstRun": { "continueFrom": "<dominatingTaskId>" }, "onRestart": "continue" }` for session continuity; mark final delivery tasks with `delivery: true`.
  - `gate` nodes support `gate: { "form": "both" | "diff" | "report" | "plain" }`, forward edge `exit: "approve"`, and reject back-edge `{ "from": "<gateId>", "to": "<dominatingTaskId>", "back": { "kind": "reject" } }`.
- Never generate `.canvas.json` layout sidecars.
