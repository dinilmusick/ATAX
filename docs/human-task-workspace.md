# Human Task Execution Workspace

Human tasks are canonical ledger tasks with an explicit execution actor. The agent
claim/submit path is unchanged; human tasks are excluded from it and are executed by an
authenticated human through a task-scoped workspace.

## Ledger contract (Supabase)

Columns added by `20261129190000_human_task_workspace.sql`:

- `tasks.execution_actor_type` — `'agent'` (default) or `'human'`.
- `tasks.human_workspace` — task-scoped workspace configuration:
  ```json
  {
    "instructions": "What the human must do",
    "context": "Optional additional context",
    "resources": [{ "label": "Board", "url": "https://…", "description": "…" }],
    "result": { "prompt": "Final verdict", "placeholder": "…", "required": true }
  }
  ```
- `tasks.claimed_by_human_subject`, `tasks.human_claimed_at` — human claim ownership.

Service-role RPCs (see `20261129200000_human_task_agent_boundary_and_release.sql`):

- `task_ledger_claim_human(task_id, human_subject, lease_seconds)` — claims the task with a
  bounded lease (300s–7d) and a fencing claim token. Rejected while another human holds a
  valid lease or an active agent lease exists.
- `task_ledger_submit_human_result(task_id, human_subject, claim_token, result, summary)` —
  completes the task under the owned fencing token: `status='completed'`,
  `verification_status='not_required'`, `result` and `result_summary` persisted in the
  canonical ledger, and a `completed` task event with `actor_type: human`.
- `task_ledger_release_human(task_id, human_subject, claim_token)` — releases the owned lease
  and returns the task to `queued`.

Agent claim paths (`task_ledger_claim_next`, `goal_ledger_claim_task`) only select
`execution_actor_type='agent'` tasks; the agent submit/heartbeat path cannot touch human
claims because it requires `claimed_by_agent_id` ownership.

## Server API

Human identity is always derived server-side from the authenticated settings session
(`atax_settings_session` cookie → `atax_mcp_validate_instance_session_v1` →
`atax_mcp_instance_owner_subject_v1`). A client-supplied `subject` that does not match the
authenticated subject is rejected with 403; mutations additionally require same-origin.

- `GET  /api/substrate/human-tasks/:taskId/workspace` — task context, normalized workspace
  configuration, claim/lease state, prior result. 409 for agent-execution tasks.
- `POST /api/substrate/human-tasks/:taskId/claim` — `{ leaseSeconds? }` → claim token + lease
  expiry.
- `POST /api/substrate/human-tasks/:taskId/submit` — `{ claimToken, result, summary? }` →
  completed task summary (the claim token itself is never echoed back after use).
- `POST /api/substrate/human-tasks/:taskId/release` — `{ claimToken }` → release the lease.

The two human RPCs are registered in `INSTANCE_CONTROL_PLANE_RPCS` (server-only); they are
deliberately not in the MCP agent allowlist.

## UI

Goal and Task context menus provide separate **Add Agent Task** and **Add Human Task** creation entries (as do handle-drag compatible spawn menus), and the creation dialog configures each node's typed input and typed output ports alongside `Capabilities` (`in-cap:capabilities`) and `Context` (`in-ctx:context`).

On the canvas, Task nodes render distinct SVG bodies by `executionActorType`:
- **Agent Task** (`'agent'`): cobalt ticket silhouette with dog-ear corner and `AGENT` badge. Double-clicking opens `TaskWorkspace` (agent execution, capabilities/workflows, typed I/O, scoped variables, live heartbeat Sticky Note, and event log).
- **Human Task** (`'human'`): amber workbench dossier silhouette with chamfered top-right edge and `HUMAN` badge. Double-clicking opens `HumanTaskWorkspace` (instructions, context notes, scoped variables, resource links, claim/release lease controls, and final-result submission).

For canonical Supabase human tasks, claim/submit/release calls persist directly to the Supabase ledger via the server API; for newly authored custom canvas Human Tasks not yet backed by a remote ledger row, `HumanTaskWorkspace` accepts a `fallbackTask` projection with local claim/release/submit state transitions.

## Tests

- `supabase/tests/human-task-workspace.integration.sql` — rollback-only DB integration.
- `server/humanTaskWorkspace.test.ts` — API identity, claim, ownership rejection, submit.
- `src/utils/humanTaskWorkspace.test.ts` — workspace client and validation helpers.
