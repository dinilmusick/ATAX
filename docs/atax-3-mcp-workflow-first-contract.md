# ATAX 3.0 MCP Client Contract — Workflow-First Discovery, Composition and Migration

Status: **Authoritative MCP Client Contract (ATAX 3.0)**

## 1. Core Execution Model

In ATAX 3.0, **Techne** owns the primary execution system, and the canonical executable artifact is **Workflow** (replacing the legacy **Capability Workflow** terminology in client-facing docs, prompts, and discovery guidance).

ATAX 3.0 exposes **exactly one public executable MCP tool** on `/mcp`: **`atax_workflow`**. All legacy consolidated (`atax_core`, `atax_brains`, `atax_work_socket`, `atax_capabilities`, `atax_deployment_proxy`), module (`atax_module_*`), and direct execution tools have been removed.

MCP clients operate through the canonical Techne Workflow lifecycle on `atax_workflow`:

1. **List Operations**: `operations.list` returns the dynamically authorization-filtered operation catalogue and schemas.
2. **Bind Session**: `session.brain.options` / `session.brain.select` / `session.context.get` manage MCP session Working Brain binding and lazy context hydration.
3. **Discover**: `discover` inspects all registered module node categories (`neura`, `ferna`, `hydra`, `terra`, `agora`, `techne`) and stock/custom capabilities.
4. **Compose & Validate**: `compose` and `validate` build and verify canonical Techne Workflow DAGs (typed ports, authorization, budgets, and transitive cycle prevention).
5. **Execute, Inspect & Persist**: `execute`, `rerun`, `resume`, `cancel`, `inspect`, `edit`, `checkpoint`, `history`, and `save` run and manage Workflows end-to-end through the canonical Techne runtime.

## 2. Prohibition on Direct Capability Invocation

Capabilities are exposed **exclusively as Techne-category `capability_endpoint` nodes** inside a Workflow. MCP clients must never directly invoke individual capability endpoints as an alternative execution path.

- **Denied direct execution tools** (`DIRECT_CAPABILITY_EXECUTION_DENIED_TOOLS` in `shared/stock-capabilities.mjs`):
  - `atax_capability_endpoint_invoke`
  - `atax_code_execution_run`
- **Connector preference**: Whenever ATAX provides a first-class capability (such as private/public GitHub repository inspection via `atax_github_repository_inspect` or file reading/directory listing via `atax_github_file_get` under `capabilityCategory: "stock"`, `capabilityId: "atax-platform"`), compose and execute it as a Techne `capability_endpoint` node with an explicit Vault `account` alias discovered via `atax_provider_accounts_list` rather than falling back to generic external connectors.

## 3. Single Public MCP Tool Surface (`atax_workflow`)

The ATAX MCP gateway (`tools/atax-mcp/workflow-entrypoint.mjs`) exposes **one** public executable tool (`atax_workflow`). Legacy `consolidated-tools.mjs` and `module-tools.mjs` façades have been removed; calling any legacy tool name fails closed with `SINGLE_MCP_WORKFLOW_INTERFACE_REQUIRED`. The historical 5-endpoint breakdown below is preserved only as a migration mapping reference (every capability is now invoked as a typed Techne Workflow node via `atax_workflow`).

| Endpoint | Role | Verified Registered Operations |
| --- | --- | --- |
| `atax_core` | Startup orientation, client system prompt, canonical skills catalogue | `atax_intro_documentation`, `atax_client_system_prompt_get`, `atax_skills_search`, `atax_skill_get`, `atax_skill_executable_spec` |
| `atax_brains` | Working Brain session selection/binding, Focal Viewport navigation, graph context, domain-space memory | `atax_session_brain_options`, `atax_session_brain_select`, `atax_context_get`, `atax_context_prompt`, `atax_query_graph`, `atax_brain_list`, `atax_brain_working_list`, `atax_brain_working_create`, `atax_brain_working_select`, `atax_brain_working_get`, `atax_brain_viewport_get`, `atax_brain_viewport_step`, `atax_brain_viewport_back`, `atax_brain_viewport_forward`, `atax_brain_viewport_jump`, `atax_brain_working_mount`, `atax_brain_working_unmount`, `atax_brain_working_promote`, `atax_brain_working_consolidate`, `atax_brain_history_list`, `atax_domain_space_memory_store`, `atax_domain_space_record_failure`, `atax_domain_space_suggest_capabilities`, `atax_domain_space_attention_get`, `atax_domain_space_consolidate` |
| `atax_work_socket` | WorkSocket discovery, atomic claim/commit, Vision/Goal/Task hierarchy, delegation & execution environments | `atax_work_socket_discover`, `atax_claim_socket`, `atax_commit_socket`, `atax_upsert_node`, `atax_query_graph`, `atax_work_socket_upsert`, `atax_work_socket_set_intelligence`, `atax_decomposition_validate`, `atax_decomposition_commit`, `atax_agent_hydrate`, `atax_agent_attach_best`, `atax_agent_quota_tick`, `atax_work_socket_delegation_inspect`, `atax_work_socket_delegation_budget_check`, `atax_work_socket_delegation_checkpoint`, `atax_work_socket_delegation_continuation`, `atax_work_socket_delegation_handoff`, `atax_work_socket_former_lease_handoff`, `atax_work_socket_agent_journal_append`, `atax_work_socket_agent_journal_get`, `atax_work_socket_agent_budget_checkpoint`, `atax_work_socket_agent_handoff`, `atax_work_socket_agent_status`, `atax_work_socket_periodic_attend`, `atax_github_codespace_exec`, `atax_remote_workers_availability`, `atax_compute_local_job_submit`, `atax_compute_local_job_status`, `atax_compute_local_job_cancel`, `atax_compute_remote_message_send`, `atax_compute_remote_messages_list`, `atax_compute_remote_android_apps_list`, `atax_compute_remote_android_app_launch`, `atax_compute_remote_android_command_inspect`, `atax_ci_run`, `atax_ci_inspect`, `atax_compute_request` |
| `atax_capabilities` | Techne Workflow discovery, composition, validation, execution, inspection, checkpoints, history, and reuse | `atax_capabilities_discover`, `atax_remote_workers_availability`, `atax_workflow_compose`, `atax_workflow_validate`, `atax_workflow_execute`, `atax_workflow_inspect`, `atax_workflow_edit`, `atax_workflow_rerun`, `atax_workflow_checkpoint_get`, `atax_workflow_history_list`, `atax_workflow_save`, `atax_workflow_instantiate_for_goal`, `atax_workflow_save_back_to_preset`, `atax_workflow_cleanup_expired`, `atax_workflow_list`, `atax_workflow_get` |
| `atax_deployment_proxy` | Cross-deployment routing and differential testing across registered ATAX workers | `operations.list`, `deployments.list`, `health`, `proxy` |

## 4. Heterogeneous Module Node Categories

Workflow graphs are heterogeneous and compose typed nodes across six ATAX module categories. Always use actual supported node kinds and registered operations discovered from the live registry; never invent operations from UI tab labels.

| Module Category | Responsibility | Verified Node Kind(s) in Live Contract | Verified Operations / Capability References |
| --- | --- | --- | --- |
| **Techne** | Primary Workflow execution, Stock/Custom capability invocation, nested Workflow invocation, remote-worker local workflow invocation, and supported control/eval nodes | `capability_endpoint`, `workflow_invoke`, `sub_workflow`, `remote_workflow`, `branch`, `script`, `eval` | Capability discovery & Workflow lifecycle via `atax_capabilities` (`atax_capabilities_discover`, `atax_workflow_compose`, `atax_workflow_validate`, `atax_workflow_execute`, `atax_workflow_inspect`, `atax_workflow_edit`, `atax_workflow_rerun`, `atax_workflow_checkpoint_get`, `atax_workflow_history_list`, `atax_workflow_save`, `atax_workflow_instantiate_for_goal`, `atax_workflow_save_back_to_preset`, `atax_workflow_cleanup_expired`, `atax_workflow_list`, `atax_workflow_get`). Remote worker operations via `remote_workflow` (`discover_remotes`, `discover_capabilities`, `discover_workflows`, `get_workflow_schema`, `execute_workflow`, `execute_global_workflow`, `automation_execute`, `inspect_run`, `cancel_run`, `admin_snapshot`). Stock capability groups: `atax-brains`, `atax-worksockets`, `atax-deployments`, `atax-intelligence`, `atax-capabilities`, `atax-workflows`, `atax-platform`. |
| **Neura** | Intelligence: Brain/context retrieval and memory, Intelligence Spec/model ranking and selection, and LLM inference (ranking and inference remain distinct operations) | `brain_context` (plus `capability_endpoint` for `atax-brains` / `atax-intelligence`) | `brain_context` operations: `get_context`, `viewport`, `search_memory`, `store_memory`. Stock capability groups: `atax-brains`, `atax-intelligence`. |
| **Hydra** | Unified Hydrive storage, repositories, and artifact replication across Git, Bucket, Database, and Physical shards | `hydra_drive`, `storage_volume` | `hydra_drive` operations: `overview`, `read`, `write`, `list`, `search`, `delete`, `restore`, `sync`. |
| **Ferna** | Furnace build, compute, CI, and script execution across local ATAX Remote workers, containers, and disposable CI | `ferna_furnace` | `ferna_furnace` operations: `run`, `build`, `attach_repo`, `exec_script`, `inspect`. |
| **Terra** | Burrow runtime, deployment lifecycle, health checks, and capability-linked app endpoints | `terra_burrow` | `terra_burrow` operations: `deploy`, `redeploy`, `health_check`, `invoke`, `restart`, `pause`, `resume`, `inspect`. |
| **Agora** | Messaging and collaboration across direct threads, group channels, mentions, polls, and questionnaires (enforces account routing, authorization, idempotency, and confirmation for external side effects) | `capability_endpoint` (dedicated Agora node adapter rolling out in parallel ATAX 3.0 workstream) | Verified `atax-platform` endpoints: `atax_compute_remote_message_send`, `atax_compute_remote_messages_list`, `atax_compute_remote_chat_groups_list`, `atax_compute_remote_chat_group_create`, `atax_compute_remote_chat_group_update`, `atax_compute_remote_chat_group_delete`, `atax_compute_remote_chat_mentions_list`, `atax_compute_remote_message_poll_vote`, `atax_compute_remote_message_questionnaire_submit`. |

## 5. Nested Workflow Composition, Cycle Prevention & Resource Budgets

Workflows may invoke other saved Workflows via `workflow_invoke` (canonical) or `sub_workflow` (legacy alias) nodes with typed input/output mapping, caller/callee provenance, cancellation, and failure propagation, subject to strict non-recursion and resource limits (`shared/capability-workflow-contract.mjs`):

- **Zero direct or indirect recursion**: Self-invocation and transitive multi-hop cycles (`A -> B -> ... -> A`) are rejected at composition, save, and publication (`atax_workflow_compose`, `atax_workflow_validate`, `atax_workflow_save`), and revalidated against current Workflow revisions at execution (`atax_workflow_execute`, `atax_workflow_rerun`).
- **Bounded nesting & graph limits** (verified constants in `shared/capability-workflow-contract.mjs`):
  - Maximum nodes per Workflow: `64` (`MAX_WORKFLOW_NODES`)
  - Maximum edges per Workflow: `192` (`MAX_WORKFLOW_EDGES`)
  - Maximum parallel fan-out: `16` (`MAX_WORKFLOW_FAN_OUT`)
  - Maximum nested Workflow depth: `4` (`MAX_SUBWORKFLOW_DEPTH`)
  - Maximum checkpoint payload size: `32768` bytes / 32 KiB (`MAX_CHECKPOINT_BYTES`)
  - Default node timeout: `30000` ms (`DEFAULT_NODE_TIMEOUT_MS`); default run timeout: `60000` ms (`DEFAULT_RUN_TIMEOUT_MS`)
  - Temporary Workflow retention: `24` hours (`TEMPORARY_WORKFLOW_RETENTION_MS`)

## 6. Goal-Scoped Workflow Nodes vs. Reusable Workflows

Use `atax_workflow_instantiate_for_goal` to instantiate an isolated `goal_instance` copy of a saved preset, and `atax_workflow_save_back_to_preset` to explicitly promote instance edits back to the originating preset.

ATAX 3.0 preserves the canonical four-level hierarchy:

`Goal -> Workflow Nodes -> Workflow Node Graph -> Graph Nodes`

- **Reusable Workflows** are saved, versioned Techne definitions (`w_...`) discoverable via `atax_workflow_history_list`, `atax_workflow_list`, and `atax_workflow_get`.
- **Goal-scoped Workflow Nodes** live inside a Goal and own or reference a Workflow Node Graph instance.
- **One canonical schema and runtime**: Reusable Workflows and Goal-scoped instances share the same canonical Workflow graph schema and Techne execution runtime.
- **Independent editability & provenance**: A Goal-scoped instance retains its source Workflow ID and revision provenance, while local edits to the Goal-scoped instance do **not** mutate the reusable preset unless explicitly saved back.

## 7. Migration Policy (`Capability Workflow` -> `Workflow`)

To coordinate cleanly across parallel ATAX 3.0 workstreams without breaking existing MCP clients:

1. **Client-visible terminology**: All MCP initialize instructions (`DUAL_MODALITY_INSTRUCTIONS`), startup orientation (`atax_intro_documentation`), client system prompt (`atax_client_system_prompt_get`), consolidated endpoint descriptions (`atax_capabilities`), and architecture docs use **Workflow** (and **Techne Workflow** where disambiguation helps) instead of **Capability Workflow**.
2. **Stable MCP operation names**: Registered MCP operation names (`atax_capabilities_discover`, `atax_workflow_compose`, `atax_workflow_validate`, `atax_workflow_execute`, `atax_workflow_inspect`, `atax_workflow_edit`, `atax_workflow_rerun`, `atax_workflow_checkpoint_get`, `atax_workflow_history_list`, `atax_workflow_save`, `atax_workflow_instantiate_for_goal`, `atax_workflow_save_back_to_preset`, `atax_workflow_cleanup_expired`, `atax_workflow_list`, `atax_workflow_get`) remain unchanged and authoritative.
3. **Legacy compatibility fields**: Existing internal compatibility identifiers (such as `entityKind: "capability_workflow"`, `workflow` alias for `definition` in `atax_workflow_compose`, and `save_capability_workflow` brainAction key) are preserved until Techne Core completes schema migration and deprecation cutover.
4. **Module adapter rollout**: As parallel ATAX 3.0 workstreams (`Neura`, `Agora`, `Hydra/Terra/Ferna`) land dedicated module node kinds in Techne Core, MCP clients should continue calling `atax_capabilities_discover` and `operations.list` to discover newly registered node kinds and schemas dynamically rather than hardcoding unverified names.
