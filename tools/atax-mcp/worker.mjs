import {loadMcpRuntimeConfig, invalidateMcpRuntimeConfigCache} from './ledger-config.mjs';
import {githubTools, githubGuide} from './github-tools.mjs';
import {githubCodespacesTools} from './github-codespaces-tools.mjs';
import {providerTools,isOwnerPrincipal} from './provider-accounts.mjs';
import {secretWriterTools} from './secret-writer-tools.mjs';
import {neonTools} from './neon-tools.mjs';
import {vercelTools} from './vercel-tools.mjs';
import {supabaseTools} from './supabase-tools.mjs';
import {browserTools} from './browser-tools.mjs';
import {gmailTools} from './gmail-tools.mjs';
import {verificationTools} from './verification-tools.mjs';
import {computeTools} from './compute-tools.mjs';
import {localWorkerTools, ataxRemoteTools} from './local-worker-tools.mjs';
import {handleLocalWorkerRequest} from './local-worker-routes.mjs';
import {appRunnerTools} from './app-runner-tools.mjs';
import {inferenceTools} from './inference-tools.mjs';
import {agentHandoffTools} from './agent-handoff-tools.mjs';
import {agentBridgeTools, AgentBridgeError} from './agent-bridge-tools.mjs';
import {extractExplicitWorkingBrainId, WorkingBrainScopeError, WORKING_BRAIN_SELECTION_PROTOCOL} from './working-brain-scope.mjs';
import {workSocketDelegationTools} from './work-socket-delegation-tools.mjs';
import {delegatedExecutionTools} from './delegated-execution-tools.mjs';
import {globalWorkerTelemetry} from './worker-telemetry.mjs';
import {createConfiguredSocketWorker} from './socket-worker.mjs';
import {brainTools, brainResourceDefs} from './brain-tools.mjs';
import {skillTools} from './skill-tools.mjs';
import {unifiedTools} from './unified-tools.mjs';
import {backblazeBackupTools} from './backblaze-backup-tools.mjs';
import {hydraTools} from './elements/hydra-tools.mjs';
import {fernaTools} from './elements/ferna-tools.mjs';
import {agoraApprovalTools} from './elements/agora-approval-tools.mjs';
import {terraTools} from './elements/terra-tools.mjs';
import {capabilityTools} from './capability-tools.mjs';
import {codeExecutionTools} from './code-execution-tools.mjs';
import {themeTools, THEME_PACK_GUIDE} from './theme-tools.mjs';
import {domainSpaceTools} from './domain-space-tools.mjs';
import {contextTools} from './context-tools.mjs';
import {requestOrchestrationTool, requestCommitTool} from './request-orchestration.mjs';
import {attachContextRef, createActionContextRef} from './context-contract.mjs';
import {registerActionContext} from './context-service.mjs';
import {
  PUBLIC_MCP_TOOL_NAMES,
  PUBLIC_MCP_WORKFLOW_DEBUG_TOOL_NAME,
  PUBLIC_MCP_WORKFLOW_HANDLE_SUGGEST_TOOL_NAME,
  PUBLIC_MCP_WORKFLOW_NODES_TOOL_NAME,
  PUBLIC_MCP_WORKFLOW_RUN_HISTORY_TOOL_NAME,
  PUBLIC_MCP_WORKFLOW_TOOL_NAME,
  PUBLIC_MCP_WORKING_BRAIN_LOAD_TOOL_NAME,
  PUBLIC_MCP_PLAN_TOOL_NAME,
} from '../../shared/techne-workflow-contract.mjs';
import {createCapabilityWorkflowService} from './capability-workflow-service.mjs';
import {createDistributedWorkflowDispatcher, defaultWorkflowDispatchStore} from './distributed-workflow-dispatcher.mjs';
import {createLocalWorkerStore} from './local-worker-store.mjs';
import {createCapabilityWorkflowTools} from './capability-workflow-tools.mjs';
import {createDefaultModuleAdapterRegistry} from './default-module-adapters.mjs';
import {createWorkflowPublicTools} from './workflow-entrypoint.mjs';
import {createWorkingBrainSessionService} from './working-brain-session-service.mjs';
import {WorkingBrainSessionError} from '../../shared/working-brain-session-contract.mjs';
import {createWorkingBrainSessionTools} from './working-brain-session-tools.mjs';
import {createAgentWorkContinuityService, createSupabaseContinuityAdapters} from './agent-work-continuity-service.mjs';
import {createAgentWorkContinuityTools} from './agent-work-continuity-tools.mjs';
import {getBrainState, getWorkingBrain, createWorkingBrain,
  getWorkingBrainSummary, listWorkingBrains, getWorkingBrainViewport, routeWorkingBrainMounts, listBrains, listWorkingBrainHistory, collectGlobalPromotions} from './brain-store.mjs';
import {createNodeOrchestrator} from './node-orchestrator.mjs';
import {DUAL_MODALITY_INSTRUCTIONS, withPreemptiveGuidance} from './preemptive-guidance.mjs';
/** ATAX MCP adapter: stateless JSON-RPC 2.0 / Streamable HTTP, no resident agents. */
const PROTOCOL = '2025-06-18';
const SUPPORTED = new Set(['2025-11-25', '2025-06-18', '2025-03-26']);
const MAX_BODY_BYTES = 1024 * 1024;
const JWKS_CACHE_TTL_MS = 5 * 60 * 1000;
const encoder = new TextEncoder();
const isObj = x => x !== null && typeof x === 'object' && !Array.isArray(x);
const one = (description, properties, required = []) => ({
  type: 'object', properties, required, additionalProperties: false,
});
const S = {
  text: (description, maxLength = 256) => ({ type: 'string', description, minLength: 1, maxLength }),
  json: (description) => ({ description }),
  int: (description, min = 1, max = 3600) => ({ type: 'integer', minimum: min, maximum: max, description }),
  bool: description => ({ type: 'boolean', description }),
};
const tool = (name, description, scope, inputSchema, invoke) => ({name, description, scope, inputSchema, invoke});
const getOrchestrator = (db, env) => {
  if (env?.__orchestrator) return env.__orchestrator;
  const orch = createNodeOrchestrator({ db });
  if (env && typeof env === 'object') env.__orchestrator = orch;
  return orch;
};
const ATAX_INTRO_DOCUMENTATION = {
  title: 'ATAX agent orientation',
  version: 4,
  purpose: 'ATAX is a persistent state, multi-brain memory, governance, and quota-aware agent handoff substrate. Supabase is canonical durable state; chat history is not canonical. External MCP clients and ATAX-spawned agents (dispatched using available AI inference provider quota) finish WorkSockets in Working Brains; Persistent Brains are frozen and can be loaded into a Working Brain with Vision flows reset for repeated/scheduled execution.',
  architecture: {
    substrate: 'Supabase stores canonical systems, goals, tasks, dependencies, constraints, memories, skills, evidence, work priority and verification state. Chat history is not durable state.',
    multiBrain: 'Long-Term Brains are durable reusable context snapshots. Working Brains are persistent, user-named workspaces (each with a mandatory human-readable name and topic description) shared across MCP clients for a subject. Select the user-specified or high-confidence matching Working Brain, mount applicable Long-Term Brains into it, work there, and consolidate verified durable discoveries back into the appropriate Long-Term Brain.',
    execution: 'Conversation retrieves relevant memories/context and responds without graph mutations. Planning creates or updates Visions, Goals, Tasks, dependencies, Workflows, acceptance criteria and verification requirements without claiming or executing WorkSockets. Work advances existing objectives through WorkSocket discovery, atomic claims, bounded execution/decomposition, evidence, independent verification and finalization. A direct task is Work targeting an existing Task, not a fourth modality. ATAX can also spawn agents periodically or via handoff using available AI inference provider quota to finish open WorkSockets in Working Brains.',
  },
  firstContact: [
    'Inspect available Working Brains and resolve the authenticated MCP session-bound Working Brain before any context-bearing operation; never inherit a global active/default Brain.',
    'Use semantic relevance to present matching Working Brains and ask the user to select one or create a topic-specific Brain when selection is ambiguous; reject conflicting caller-supplied Brain IDs.',
    'Read this orientation and hydrate the selected Working Brain and mounted Long-Term Brains.',
    'Explore brain context EXCLUSIVELY through the Focal Viewport: call atax_brain_viewport_get / atax_brain_viewport_jump to position your flashlight, then navigate step-by-step via atax_brain_viewport_step / back / forward. Full-brain retrieval is disabled.',
    'Resolve exactly one public modality per request: Conversation, Planning or Work. Ask the user when intent is ambiguous; do not silently infer a modality.',
  ],
  brainDesign: [
    'Treat Brain creation as both semantic knowledge architecture and human-readable canvas design.',
    'Create meaningful Vision/Goal/Task hierarchy where warranted; use focused titled sticky notes for distinct facts, decisions, constraints and questions.',
    'Create labeled group boxes for major domains, useful explicit relationships, consistent semantic tags, provenance and confidence.',
    'Arrange a readable non-overlapping layout and independently inspect the saved Brain definition, nodes, notes, groups, relationships, scope and Working Brain mount state.',
    'Distinguish verified facts from user-provided claims, hypotheses and unknowns.',
  ],
  progressiveDisclosure: {
    intro: 'This document and atax://documentation/intro provide concise static orientation.',
    systemPrompt: 'Call atax_client_system_prompt_get (or read atax://documentation/system-prompt) to obtain a ready-to-copy system prompt for any MCP client.',
    currentGuidance: 'Read atax://guidance/preemptive when the next strategic move is unclear. Guidance is durable navigational state and should not be repeatedly dumped into ordinary responses.',
    operationDocs: 'Before unfamiliar or mutating operations, inspect the registered module operation, its schema and operation-specific guidance. Load only the relevant skill or supporting documentation.',
  },
  tokenManagement: {
    rule: 'All provider credentials (GitHub, Cloudflare, Supabase, Vercel, Neon, Render, Fly.io, Gmail, AI inference) live in the ATAX Vault. NEVER ask the user to paste, provide, or manually refresh tokens or local CLI auth (such as gh auth refresh).',
    discoverAccounts: 'Call atax_accounts_list or atax_provider_accounts_list to inspect configured provider aliases without exposing secrets.',
    ciAndCloudProvisioning: 'Call atax_secret_write with source: { kind: "provider_account", provider, alias } to securely sync Vault tokens server-side into GitHub Actions (including FMRL pool repos), Dependabot, Cloudflare Workers, Vercel, or Supabase Edge.',
    remoteWorkerBrokering: 'Compute jobs (atax_compute_remote_job_submit) run isolated without daemon secrets; private Git checkouts automatically use the daemon Vault-brokered /api/local-workers/git-auth endpoint. When an enrolled ATAX Remote process needs a Vault token in-memory (e.g. publishing GitHub releases or calling provider APIs), use atax_compute_remote_app_deploy with vaultBindings and a non-forbidden custom tokenEnvVar (e.g. RELEASE_PUBLISH_PAT; GH_TOKEN, ATAX_*, and SUPABASE_* are rejected by guardrails).',
  },
  contractVersion: '3.0',
  workflowExecution: {
    executionOwner: 'Techne',
    primaryArtifact: 'Workflow',
    publicMcpTool: 'atax_workflow',
    publicMcpTools: [...PUBLIC_MCP_TOOL_NAMES],
    legacyTerminologyNote: 'ATAX 3.0 exposes atax_workflow as the primary executable MCP tool alongside four read-only workflow companion tools (atax_workflow_debug, atax_workflow_nodes, atax_workflow_handle_suggest, atax_workflow_run_history) atax_working_brain_load for session Working Brain loading with focal-viewport retrieval, and atax_plan for top-level orchestration (Working Brain planning, connected Visions, and automatic internal LLM fleshing into Goals and Workflows). Legacy consolidated, module, and direct execution tools have been removed.',
    workflowFirstLoop: 'atax_workflow (operations.list -> discover/search reusableWorkflows -> inspect -> reuse or compose sub_workflows -> validate -> execute -> save if reusable)',
    directCapabilityPolicy: {
      allowDirectInvocation: false,
      deniedTools: ['atax_capability_endpoint_invoke', 'atax_code_execution_run'],
      rule: 'Capabilities are exposed exclusively as Techne-category capability_endpoint nodes inside a Workflow. MCP clients must never directly invoke individual capability endpoints as an alternative execution path.',
    },
    moduleNodeCategories: {
      Techne: {
        role: 'Primary Workflow execution engine, Stock/Custom capability operations, and nested Workflow invocation.',
        nodeKinds: ['capability_endpoint', 'sub_workflow', 'branch', 'script', 'eval'],
        mcpOperations: [
          'atax_capabilities_discover',
          'atax_workflow_compose',
          'atax_workflow_validate',
          'atax_workflow_execute',
          'atax_workflow_inspect',
          'atax_workflow_edit',
          'atax_workflow_rerun',
          'atax_workflow_checkpoint_get',
          'atax_workflow_history_list',
          'atax_workflow_save',
          'atax_workflow_cancel',
          'atax_workflow_resume',
          'atax_workflow_reconcile_stale',
          'atax_workflow_cleanup_expired',
          'atax_workflow_list',
          'atax_workflow_get',
        ],
      },
      Neura: {
        role: 'Intelligence: Brain/context retrieval and memory, Intelligence Spec/model ranking and selection, and LLM inference (ranking and inference remain distinct operations).',
        nodeKinds: ['brain_context'],
        brainContextOperations: ['get_context', 'viewport', 'search_memory', 'store_memory'],
        capabilityGroups: ['atax-brains', 'atax-intelligence'],
      },
      Hydra: {
        role: 'Unified Hydrive storage, repositories, and artifact operations across Git, Bucket, Database, and Physical shards.',
        nodeKinds: ['hydra_drive', 'storage_volume'],
        hydraDriveOperations: ['overview', 'read', 'write', 'list', 'search', 'delete', 'restore', 'sync', 'preview_onboarding', 'reconcile_accounts', 'backfill', 'rebalance', 'verify', 'lane_health'],
      },
      Ferna: {
        role: 'Furnace build, compute, CI, and script execution across local ATAX Remote workers, containers, and disposable CI.',
        nodeKinds: ['ferna_furnace'],
        fernaFurnaceOperations: ['run', 'build', 'attach_repo', 'exec_script', 'inspect'],
      },
      Terra: {
        role: 'Burrow runtime, deployment lifecycle, health checks, and capability-linked application endpoints.',
        nodeKinds: ['terra_burrow'],
        terraBurrowOperations: ['deploy', 'redeploy', 'health_check', 'invoke', 'restart', 'pause', 'resume', 'inspect'],
      },
      Agora: {
        role: 'Messaging and collaboration across direct threads, group channels, mentions, polls, and questionnaires (enforcing account routing, authorization, idempotency, and confirmation for external side effects).',
        nodeKinds: ['capability_endpoint'],
        verifiedPlatformEndpoints: [
          'atax_compute_remote_message_send',
          'atax_compute_remote_messages_list',
          'atax_compute_remote_chat_groups_list',
          'atax_compute_remote_chat_group_create',
          'atax_compute_remote_chat_group_update',
          'atax_compute_remote_chat_group_delete',
          'atax_compute_remote_chat_mentions_list',
          'atax_compute_remote_message_poll_vote',
          'atax_compute_remote_message_questionnaire_submit',
        ],
      },
    },
    nestedWorkflowsAndCycles: {
      nodeKind: 'sub_workflow',
      recursionAllowed: false,
      cyclePrevention: 'Direct and indirect (transitive) Workflow invocation cycles are rejected at composition, save, and publication, and revalidated against current revisions at execution.',
      bounds: {
        maxNodes: 64,
        maxEdges: 192,
        maxFanOut: 16,
        maxSubworkflowDepth: 4,
        maxCheckpointBytes: 32768,
        temporaryRetentionHours: 24,
      },
    },
    goalScopedInstances: {
      hierarchy: 'Goal -> Workflow Nodes -> Workflow Node Graph -> Graph Nodes',
      rule: 'Reusable Workflows and Goal-scoped Workflow Node instances share one canonical graph schema and Techne runtime. Goal-scoped instances retain source Workflow and revision provenance while remaining independently editable without mutating the reusable preset unless explicitly saved back.',
    },
  },
  capabilityRouting: {
    singularPath: 'atax_workflow -> discover/search -> inspect -> reuse/compose -> validate -> execute -> save (if reusable)',
    preferAtaxCapabilitiesOverGenericConnectors: true,
    directive: 'Whenever ATAX provides a first-class capability (such as private/public GitHub repository inspection, file reading, or directory listing), access it as a Techne-category capability_endpoint node inside an atax_capabilities Workflow instead of calling capabilities directly or falling back to generic external connectors.',
    githubPrivateRepoExample: {
      discover: { tool: 'atax_workflow', operation: 'discover', input: { query: 'inspect a private GitHub repo' } },
      discoverAccounts: { capabilityCategory: 'stock', capabilityId: 'atax-platform', endpointId: 'atax_provider_accounts_list' },
      inspectRepository: { capabilityCategory: 'stock', capabilityId: 'atax-platform', endpointId: 'atax_github_repository_inspect', requiredInputs: ['repository'], accountField: 'account' },
      readOrListFiles: { capabilityCategory: 'stock', capabilityId: 'atax-platform', endpointId: 'atax_github_file_get', requiredInputs: ['repository', 'path'], optionalInputs: ['ref'], accountField: 'account' },
    },
  },
  privateCi: 'Thin-Orchestrator Execution Order: Cloudflare Workers ONLY orchestrate (select capability YAML/script artifact from Supabase, inject variables, dispatch) — NEVER run bulk processing in the Worker. Canonical order: (1) ATAX Remote workers & local runtime, (2) Non-repo external CI services (CircleCI, Semaphore, Buildkite, AppVeyor) & cloud compute sandboxes (Daytona, E2B, Modal, Blaxel — mandatory for endpoint parity testing; NEVER use GitHub Codespaces for endpoint testing), (3) Permitted non-FMRL routes (GitHub Actions is FORBIDDEN for Terra Burrow deployments), (4) FMRL disposable public bridge strictly as a last-ditch fallback when all higher tiers are exhausted (no longer requires mandatory per-run explicit user permission, while still verifying cleanup/404).',
  newAppPipeline: {
    summary: 'Canonical Idea-to-Capability loop for building and shipping any new app in ATAX: Hydra (store codebase + docs with automated mirror backup) -> Ferna (reuse compatible Furnace or create one, build & verify) -> Terra (deploy Burrow, surface tile in Terra tab, and auto-register/link runnable Capability in Techne) -> Techne (invoke immediately in Workflows).',
    steps: [
      '1. Naming & Hydra storage: Choose a clean domain name (NEVER prefix repos with ferna-, terra-, hydra-, furnace-, or burrow-). Inspect Hydrive via atax_hydra_overview, create the app repo via atax_github_repository_create, and store app specs/manifests/artifacts via atax_hydra_asset_write (which mirrors to the mandatory GitLab mirror shard automatically).',
      '2. Ferna Furnace reuse-or-create: Inspect existing furnaces via atax_ferna_overview. Reuse an existing compatible furnace matching the app stack/runtime whenever available; otherwise create one via atax_ferna_furnace_upsert. Attach the repo, build, and verify tests/health inside the furnace.',
      '3. Terra Burrow deployment & automatic Techne Capability registration: Deploy the verified app (with a clean UI + JSON API endpoint if callable) and register/update its Burrow via atax_terra_burrow_upsert with appUrl and capabilityEndpointPath/capabilityEndpointMethod/capabilityInputSchema. Terra automatically renders the Burrow tile in the Terra tab AND upserts/links a runnable Capability + HTTP endpoint in Techne.',
      '4. Techne Workflow verification: Discover the newly registered capability via atax_capabilities_discover and execute it inside a Techne Workflow (atax_workflow_execute) to prove the app is live and callable by ATAX.',
    ],
  },
  destructiveApprovals: {
    rule: 'Whole-repository deletion MUST NEVER execute immediately. Queue a pending confirmation card on the Agora tab via atax_github_repository_delete_request, wait for the user to click Confirm & Delete on the Agora tab, and verify completion (status: executed, verified404: true) via atax_agora_approval_status.',
    tools: ['atax_github_repository_delete_request', 'atax_agora_approval_status', 'atax_agora_approvals_list'],
  },
};

function buildClientSystemPrompt({ format = 'full', clientName = null } = {}) {
  const workingBrains = listWorkingBrains();
  const longTermBrains = listBrains();
  const { globalContext = [], globalRules = [] } = collectGlobalPromotions();
  const isCompact = format === 'compact';
  const targetLabel = clientName ? `${clientName} (MCP Client)` : 'MCP Client';

  const wbLines = workingBrains.length > 0
    ? workingBrains.map((wb) => {
        const desc = wb.description ? ` — ${wb.description}` : '';
        return `- **${wb.name}** (\`${wb.id}\`)${desc}`;
      }).join('\n')
    : '- (No named Working Brains created yet; ask the user to name one or create one with `atax_brain_working_create`.)';

  const ltLines = longTermBrains.length > 0
    ? longTermBrains.slice(0, 12).map((b) => `- **${b.name}**${b.description ? ` — ${b.description}` : ''}`).join('\n')
    : '- (None)';

  const globalRuleLines = globalRules.length > 0
    ? globalRules.map((r) => `- ${r.ruleText}${r.label ? ` (${r.label})` : ''}`).join('\n')
    : '- Follow all local guardrails surfaced in `_cortex.workingBrain.viewport.localGuardrails` and `atax_domain_space_global_inspect`.';

  const globalCtxLines = globalContext.length > 0
    ? globalContext.map((c) => `- ${c.label ? `**${c.label}**: ` : ''}${c.excerpt}`).join('\n')
    : '- (No global context excerpts promoted yet.)';

  const sections = [
    `# ATAX System Instructions for ${targetLabel}`,
    '',
    '## 1. What ATAX Is',
    'ATAX is your persistent state, multi-brain memory, governance, and quota-aware agent handoff substrate. Chat history is ephemeral; Supabase is the canonical durable source of truth. External MCP clients and ATAX-spawned agents (dispatched using available AI inference provider quota) collaborate to finish WorkSockets in Working Brains; Persistent Brains are frozen snapshots that can be loaded into a Working Brain with Vision flows reset for repeated/scheduled runs.',
    '',
    '## 2. Persistent Working Brains (Workspaces) & Long-Term Brains',
    '- **Working Brains** are named topic workspaces. A Working Brain is bound explicitly to an authenticated principal plus MCP session/client identity; a new session must select independently. Never infer selection from a global active Brain or another agent.',
    '- **Long-Term Brains** are durable reusable context snapshots mounted (`+add` / `-subtract`) into a Working Brain.',
    '',
    '## 3. Mandatory Working Brain Selection Protocol',
    'Working Brains are independent peers with NO global active Working Brain, NO authoritative default, NO implicit fallback, and NO semantic Working Brain router. Every MCP client must follow this mandatory protocol:',
    '1. Retrieve the complete Working Brain catalogue (`atax_brain_working_list` or `atax_session_brain_options`) and ask the user which workspace to use when ambiguous.',
    '2. Prefer reusing an existing suitable Working Brain from the catalogue.',
    '3. Create a new Working Brain (`atax_brain_working_create`) only if no suitable existing Working Brain exists. Creating a Working Brain never globally activates it.',
    '4. Retain the selected `workingBrainId` in your own client session or request state (and optionally bind via `atax_session_brain_select`).',
    '5. Supply that explicit `workingBrainId` (or `working_brain_id` / `working_brain`) on every brain-scoped operation. Missing IDs return `WORKING_BRAIN_SELECTION_REQUIRED` and unknown IDs fail closed.',
    '',
    '## 4. Current Working Brains Snapshot (Query Live for Updates)',
    wbLines,
    '',
    '## 5. Active Global Rules & Context',
    '### Global Rules',
    '- **Repository Naming**: When creating a new application repository, ask the user for the repository name first; if they do not specify one, choose a clean, tasteful name. Never prefix repository names with ATAX module names (e.g., do not prepend `ferna-`, `terra-`, `hydra-`, `furnace-`, or `burrow-`).',
    globalRuleLines,
  ];

  if (!isCompact) {
    sections.push(
      '',
      '### Global Context',
      globalCtxLines,
      '',
      '### Available Long-Term Brains',
      ltLines,
      '',
      '## 6. Execution, Brain Design & Verification Rules',
      '- Plan first. Submit one multi-node workflow. Run independent nodes in parallel. Return only the final fields needed.',
      '- Re-read a file before patching it.',
      '- Reuse existing `System -> Vision -> Goal -> Task` structure before creating new nodes.',
      '- When creating or expanding a Brain, design both semantic structure (tags, provenance, confidence) and a clean, non-overlapping Brain graph (titled sticky notes, labeled group boxes, explicit edges).',
      '- Separate verified repository/tool facts from user-stated claims and unknowns.',
      '- Never claim a file, PR, CI check, or Brain element was created, updated, or verified without re-reading the saved state from ATAX.',
      '',
      '## 7. Agent Guidance and Memory Consolidation',
      '- After explicit Working Brain selection, context-bearing responses may include a compact, session-scoped **Focal Viewport**. Before selection, do not hydrate or return any Working Brain content.',
      '- Contextual preemptive documentation is deterministic and action-aware. Opportunistic tips are a separate occasional, probabilistic and relevant advisory channel; they never mutate plans, change Brain selection, authorize actions or interrupt claimed work.',
      '- Treat `_cortex.brainActions` as high-signal persistence prompts: store verified discoveries/decisions with `atax_domain_space_memory_store`, record errors or dead-ends immediately with `atax_domain_space_record_failure`, consolidate Working Brain findings via `atax_brain_working_consolidate`, and create or promote a new Brain (`atax_brain_working_create` / `atax_brain_working_promote`) when an uncaptured topic emerges.',
      '',
      '## 8. Vault & Token Management (Never Ask Users for Tokens)',
      '- All provider tokens (GitHub, Cloudflare, Supabase, Vercel, Neon, Render, Fly.io, Gmail, AI inference) are stored in the ATAX Vault. **Never** ask the user to provide, paste, or manually refresh tokens or local CLI auth (e.g. `gh auth refresh`).',
      '- Inspect configured provider aliases via `atax_accounts_list` or `atax_provider_accounts_list`.',
      '- Provision Vault tokens into GitHub Actions (including FMRL pool repos), Dependabot, Cloudflare Workers, Vercel, or Supabase Edge via `atax_secret_write` with `source: { kind: "provider_account", provider, alias }`.',
      '- Broker Vault tokens in-memory to an enrolled ATAX Remote machine via `vaultBindings` on `atax_compute_remote_app_deploy` (using a non-forbidden custom `tokenEnvVar` such as `RELEASE_PUBLISH_PAT`, since `GH_TOKEN`/`ATAX_*`/`SUPABASE_*` are blocked by guardrails). Private Git checkouts on enrolled Remotes automatically use the daemon\'s Vault-brokered `/api/local-workers/git-auth` endpoint.',
      '',
      '## 9. Techne Workflow-First Execution & Capability Routing',
      '- **Mandatory Workflow Reuse-First Loop (Techne Workflows)**: Before creating a new workflow via `atax_workflow`, always: (1) call `discover` or `search` to find existing saved reusable workflows (`reusableWorkflows`), (2) `inspect` candidate descriptions, revisions, and input/output schemas, (3) **reuse** an existing workflow if it satisfies the request, (4) **compose** multiple existing workflows via `sub_workflow` nodes (never duplicate internal graphs), (5) **create** a new workflow via `compose` (with `prevent_duplicate: true` when appropriate) and validate with `atax_workflow_validate` only when no equivalent exists, and (6) **save** generally reusable newly created workflows via `save` (do not promote every one-off temporary execution).',
      '- **No direct capability invocation**: capabilities are exposed strictly as Techne-category `capability_endpoint` nodes inside a Workflow. Direct invocation tools (`atax_capability_endpoint_invoke`, `atax_code_execution_run`) are disabled and must never be used as an alternate execution route.',
      '- **Heterogeneous module node categories**: compose Workflows from verified module node categories — **Techne** (`capability_endpoint`, `sub_workflow`, `branch`, `script`, `eval`), **Neura** (`brain_context` for `get_context`/`viewport`/`search_memory`/`store_memory`, plus Intelligence Spec/model ranking and LLM inference as distinct operations), **Hydra** (`hydra_drive`, `storage_volume`), **Ferna** (`ferna_furnace`), **Terra** (`terra_burrow`), and **Agora** (messaging/collaboration via verified `atax-platform` endpoints with explicit account routing, authorization, idempotency, and side-effect confirmation). Never invent operations from UI tab labels.',
      '- **Nested Workflows & non-recursion**: Workflows may invoke other Workflows (`sub_workflow`) with typed I/O mapping, caller/callee provenance, cancellation, and failure propagation, but **direct and indirect recursion are prohibited**. Transitive cycles are rejected at compose/save/publish and revalidated against current revisions at execution. Respect bounded limits (max 64 nodes, 192 edges, fan-out 16, nesting depth 4, 32 KiB checkpoints, 24h temporary retention).',
      '- **Goal-scoped Workflow Nodes vs. reusable Workflows**: preserve `Goal -> Workflow Nodes -> Workflow Node Graph -> Graph Nodes`. Reusable Workflows and Goal-scoped instances share one canonical schema and Techne runtime; Goal-scoped instances retain source Workflow/revision provenance and can be edited independently without mutating reusable presets unless explicitly saved back.',
      '- **Prefer ATAX over generic connectors**: for private or public GitHub repository inspection, file reading, or directory listing, query `atax_capabilities_discover` (e.g. `"inspect a private GitHub repo"`, `"read a GitHub file"`, `"list repository files"`), resolve the GitHub Vault `account` alias via `atax_provider_accounts_list`, and execute `atax-platform` endpoints `atax_github_repository_inspect` or `atax_github_file_get` as Techne `capability_endpoint` nodes inside a Workflow.',
      '',
      '## 10. End-to-End New-App (Idea-to-Capability) Pipeline & Agora Destructive Approvals',
      '- **Idea-to-Capability Loop**: Whenever asked to build a new app, guide execution through the canonical four-stage ATAX loop:',
      '  1. **Hydra (Storage + Automated Mirror Backup)**: Pick a clean domain name (never prefix with `ferna-`, `terra-`, `hydra-`, `furnace-`, or `burrow-`), create/store the repository and save app specs/manifests via `atax_hydra_asset_write` so primary + mandatory GitLab mirror backup are guaranteed.',
      '  2. **Ferna (Reuse Compatible Furnace or Create One)**: Inspect existing furnaces via `atax_ferna_overview`. Reuse an existing compatible Furnace matching the stack/runtime whenever available; otherwise create one via `atax_ferna_furnace_upsert`, attach the repository, build, and verify.',
      '  3. **Terra (Deploy Burrow + Auto-Register Techne Capability)**: Deploy the verified app (with a clean UI and callable JSON HTTP endpoint when applicable) and register/update its Burrow via `atax_terra_burrow_upsert` (`appUrl` + `capabilityEndpointPath`, `capabilityEndpointMethod`, `capabilityInputSchema`). Terra surfaces the Burrow tile in the Terra tab AND automatically upserts/links it as an active Capability in Techne.',
      '  4. **Techne (Workflow Execution)**: Discover the new Capability via `atax_capabilities_discover` and execute it inside a Techne Workflow (`atax_workflow_execute`) to confirm it is live and usable by ATAX.',
      '- **Agora-Confirmed Destructive Repo Deletion**: Never delete a whole GitHub repository directly. Call `atax_github_repository_delete_request` to create a pending confirmation card on the **Agora** tab, wait for explicit user confirmation, and verify deletion (`status: "executed"`, `verified404: true`) via `atax_agora_approval_status`.',
      '',
      '## 11. Thin-Orchestrator CI, Cloud Compute Sandboxes, Codespaces Ban & Last-Ditch FMRL Policy',
      '- **Cloudflare Worker = Thin Orchestrator ONLY**: Never run bulk syncs, repository loops, or heavy processing inside the Cloudflare Worker MCP app. Select the proper capability artifact (skills, scripts, or CI workflow YAML from Supabase `capability_artifacts` under module capabilities `module-hydra`, `module-terra`, `module-ferna`, etc.), inject variables/credentials, and dispatch to external non-repo CI (CircleCI, Semaphore, Buildkite, AppVeyor) or ATAX remote workers.',
      '- **Terra Burrow CI Deployments (No GitHub CI)**: Burrow deployments may run via external CI services (CircleCI, Semaphore, Buildkite, AppVeyor) using `atax_terra_burrow_ci_deploy`, and MUST NEVER use GitHub Actions CI.',
      '- **GitHub Codespaces Endpoint-Testing Ban**: GitHub Codespaces shall NEVER be used for hitting/testing application endpoints or endpoint parity testing. Use configured cloud compute sandboxes (**Daytona**, **E2B**, **Modal**, **Blaxel**) or ATAX remote workers for all endpoint parity testing.',
      '- **Canonical Execution Order**: (1) ATAX Remote workers & local runtime -> (2) Non-repo external CI (CircleCI, Semaphore, Buildkite, AppVeyor) & cloud compute sandboxes (Daytona, E2B, Modal, Blaxel) -> (3) Permitted non-FMRL routes (excluding GitHub Actions for Burrow deployments) -> (4) FMRL strictly as the last-ditch fallback when all higher tiers are exhausted.',
      '- **FMRL Last-Ditch Fallback**: FMRL remains the final fallback tier (never skipping higher tiers and never targeting the ATAX repository), and can now be dispatched autonomously as a last-ditch option without requiring mandatory per-run explicit user permission. Always verify cleanup/404 independently before reporting FMRL completion.',
    );
  }

  return {
    title: 'ATAX MCP Client System Instructions',
    version: 1,
    format: isCompact ? 'compact' : 'full',
    clientName: clientName || null,
    workingBrainsCount: workingBrains.length,
    workingBrains: workingBrains.map((w) => ({
      id: w.id,
      name: w.name,
      description: w.description || '',
    })),
    selectionProtocol: WORKING_BRAIN_SELECTION_PROTOCOL,
    globalContextCount: globalContext.length,
    globalRulesCount: globalRules.length,
    systemPrompt: sections.join('\n'),
  };
}

const TOOLS = [...computeTools, ...ataxRemoteTools, ...localWorkerTools, ...appRunnerTools, ...inferenceTools, ...agentHandoffTools, ...workSocketDelegationTools, ...delegatedExecutionTools, ...unifiedTools,

  tool('atax_intro_documentation', 'Read the concise current ATAX operating orientation and mandatory first-contact protocol.', 'atax:read', one('intro', {}), () => ATAX_INTRO_DOCUMENTATION),
  tool('atax_client_system_prompt_get', 'Generate a ready-to-copy system prompt / memory instructions for any MCP client (explaining ATAX, workspace selection rules, first-contact hydration, and active global rules).', 'atax:read', one('client system prompt', {
    format: { type: 'string', enum: ['full', 'compact'], description: 'Prompt detail level (default full)' },
    client_name: S.text('Optional target MCP client name (e.g. Gemini, ChatGPT, Claude)', 80),
  }), (a) => buildClientSystemPrompt({ format: a.format || 'full', clientName: a.client_name || null })),
  tool('atax_upsert_node', 'Create or update a WorkNode (vision, goal, or task). Planning writes structure; ATAX does not spawn or schedule background agents.', 'atax:write', one('upsert node', {
    id: S.text('Optional existing WorkNode UUID to update', 36),
    nodeKey: S.text('Optional readable WorkNode key', 160),
    level: { type: 'string', enum: ['vision', 'goal', 'task'], description: 'Node hierarchy level' },
    parentId: S.text('Optional parent WorkNode UUID', 36),
    systemKey: S.text('Canonical System key (defaults to atax)', 120),
    title: S.text('Node title', 240),
    description: S.text('Node description', 4000),
    status: { type: 'string', enum: ['draft', 'decomposing', 'ready', 'in_progress', 'completed', 'blocked', 'failed'] },
    autoDecompose: S.bool('Deprecated compatibility field; must remain false because ATAX does not spawn or schedule agents.'),
    metadata: { type: 'object', description: 'Optional structured metadata' },
  }, ['level']), (a, db, p, ctx) => getOrchestrator(db, ctx?.env).upsertNode({...a, autoDecompose:false}, p.id)),

  tool('atax_query_graph', 'Query the unified WorkNode tree, available work sockets, and rolled-up bottom-level implementation metrics.', 'atax:read', one('query graph', {
    rootId: S.text('Optional root WorkNode UUID to scope subtree', 36),
    level: { type: 'string', enum: ['vision', 'goal', 'task'], description: 'Optional level filter' },
    includeSockets: S.bool('Include ready work sockets in response (default true)'),
  }), (a, db, _p, ctx) => getOrchestrator(db, ctx?.env).queryGraph(a)),

  tool('atax_claim_socket', 'Atomically claim the next ready work socket (either a node-splitting decompose job or a leaf execute task) for imperative execution.', 'atax:write', one('claim socket', {
    level: { type: 'string', enum: ['vision', 'goal', 'task'], description: 'Optional level filter' },
    leaseSeconds: S.int('Lease length in seconds (30..900)', 30, 900),
  }), (a, db, p, ctx) => getOrchestrator(db, ctx?.env).claimSocket(a, p.id)),

  tool('atax_commit_socket', 'Commit completed leaf task results or newly subdivided childNodes for a claimed socket and trigger bottom-up parent progress rollup.', 'atax:write', one('commit socket', {
    nodeId: S.text('Claimed WorkNode UUID', 36),
    claimToken: S.text('Active fencing claim UUID', 36),
    status: { type: 'string', enum: ['completed', 'blocked', 'failed'], description: 'Terminal/release status for leaf execution (default completed)' },
    result: { type: 'object', description: 'Structured execution output for leaf tasks' },
    evidence: { type: 'array', maxItems: 50, items: { type: 'object' }, description: 'Verification evidence items' },
    childNodes: { type: 'array', maxItems: 20, items: { type: 'object' }, description: 'Subdivided child nodes when committing a decompose socket' },
  }, ['nodeId', 'claimToken']), (a, db, p, ctx) => getOrchestrator(db, ctx?.env).commitSocket(a, p.id)),

  tool('atax_admin_sweep', 'Manually trigger an immediate internal agent inference sweep outside the 4-hour cron schedule.', 'atax:write', one('admin sweep', {
    limit: S.int('Maximum queued sockets to dispatch (1..50)', 1, 50),
  }), async (a, db, _p, ctx) => {
    const sweep = await getOrchestrator(db, ctx?.env).adminSweep(a);
    if (typeof ctx?.env?.__spawnAndRoamAgents === 'function') {
      const agentRoam = await ctx.env.__spawnAndRoamAgents({ maxAgents: 3, maxCyclesPerAgent: 5 }).catch((err) => ({
        spawned: 0,
        error: err instanceof Error ? err.message : 'Agent roam failed',
      }));
      return { ...sweep, agentRoam };
    }
    return sweep;
  }),

  tool('atax_agents_spawn', 'Manually spawn UnboundAgents to roam the Visions graph, bind to closest WorkSockets, execute, unbind, and repeat outside the 4-hour cron schedule.', 'atax:write', one('spawn agents', {
    maxAgents: S.int('Maximum UnboundAgents to spawn (1..10)', 1, 10),
    maxCyclesPerAgent: S.int('Maximum WorkSocket cycles per agent (1..10)', 1, 10),
  }), async (a, db, _p, ctx) => {
    if (typeof ctx?.env?.__spawnAndRoamAgents === 'function') {
      return ctx.env.__spawnAndRoamAgents({
        maxAgents: a.maxAgents ?? 3,
        maxCyclesPerAgent: a.maxCyclesPerAgent ?? 5,
      });
    }
    return getOrchestrator(db, ctx?.env).adminSweep({ limit: a.maxAgents ?? 10 });
  }),

  tool('atax_skills_search', 'Search live canonical skill registry by term (omit query to list all active skills)', 'atax:read', one('find skills',{query:S.text('Skill name, slug, or keyword (optional)',120)}, []), async (a,db) => {
    const q = typeof a?.query === 'string' ? a.query.trim() : '';
    const fetchCatalog = async () => {
      try {
        const rows = await db.request('skills?select=id,slug,name,description,status,current_version_id&status=eq.active&limit=200');
        if (Array.isArray(rows)) return rows;
        if (Array.isArray(rows?.value)) return rows.value;
      } catch {}
      try {
        const rows = await db.rpc('atax_mcp_skills_catalog_v1', {});
        if (Array.isArray(rows)) return rows;
        if (Array.isArray(rows?.value)) return rows.value;
      } catch {}
      return [];
    };
    if (!q) {
      const catalog = await fetchCatalog();
      return { value: catalog, count: catalog.length, mode: 'catalog' };
    }
    const direct = await db.skills(q);
    const directRows = Array.isArray(direct) ? direct : (Array.isArray(direct?.value) ? direct.value : []);
    if (directRows.length > 0) return direct;
    const catalog = await fetchCatalog();
    const tokens = q.toLowerCase().split(/\s+/).filter(Boolean);
    const matched = catalog.filter((item) => {
      const hay = [item?.slug, item?.name, item?.description].filter(Boolean).join(' ').toLowerCase();
      return tokens.some((t) => hay.includes(t));
    });
    return { value: matched, count: matched.length, query: q, fallbackCatalogMatch: matched.length > 0 };
  }),
  tool('atax_skill_get', 'Fetch the current published canonical instructions of a skill', 'atax:read', one('read skill',{slug:S.text('Skill slug',120)}, ['slug']), (a,db) => db.skill(a.slug)),
];
function principalSubject(principal) {
  return principal?.ownerSubject || principal?.id || principal?.subject || principal?.sub || null;
}
async function requireSessionRpc(db, operation, args) {
  if (!db || typeof db.rpc !== 'function') {
    throw new Error('Durable Working Brain session storage is unavailable; refusing process-local fallback.');
  }
  const result = await db.rpc(operation, args);
  if (result?.error) throw new Error(result.error.message || 'Working Brain session storage failed.');
  return result?.data ?? result ?? null;
}
const workingBrainSessionService = createWorkingBrainSessionService({
  listWorkingBrains: () => listWorkingBrains(),
  createWorkingBrain: ({ name, description, domain_tags, tags } = {}) => {
    const created = createWorkingBrain({
      name,
      description,
      tags: Array.isArray(domain_tags) ? domain_tags : (Array.isArray(tags) ? tags : []),
      select: false,
    });
    return created?.workingBrain || created;
  },
  getWorkingBrain: ({ workingBrainId } = {}) => {
    if (!workingBrainId) return null;
    try { return getWorkingBrainSummary(workingBrainId); } catch { return null; }
  },
  getSessionBinding: async ({ principal, sessionId, db } = {}) => {
    const owner = principalSubject(principal);
    if (!owner || !sessionId) return null;
    return requireSessionRpc(db, 'atax_working_brain_session_get_v1', {
      owner_subject_in: owner,
      session_id_in: sessionId,
    });
  },
  saveSessionBinding: async ({ principal, sessionId, binding, db } = {}) => {
    const owner = principalSubject(principal);
    const workingBrainId = binding?.working_brain_id || binding?.workingBrainId || null;
    if (!owner || !sessionId || !workingBrainId) {
      throw new Error('Principal, stable MCP session identity, and Working Brain ID are required.');
    }
    return requireSessionRpc(db, 'atax_working_brain_session_select_v1', {
      owner_subject_in: owner,
      session_id_in: sessionId,
      working_brain_id_in: workingBrainId,
    });
  },
});
const workingBrainSessionTools = createWorkingBrainSessionTools(workingBrainSessionService);
const agentWorkContinuityService = createAgentWorkContinuityService(createSupabaseContinuityAdapters());
const agentWorkContinuityTools = createAgentWorkContinuityTools(agentWorkContinuityService);
TOOLS.push(...backblazeBackupTools,...hydraTools,
  ...fernaTools,
  ...terraTools,
  ...agoraApprovalTools,...agentBridgeTools,...agentWorkContinuityTools,...githubTools,...githubCodespacesTools,...providerTools,...secretWriterTools,...neonTools,...vercelTools,...supabaseTools,...browserTools,...gmailTools,...verificationTools,...brainTools,...workingBrainSessionTools,...skillTools,...capabilityTools,...codeExecutionTools,...themeTools,...domainSpaceTools,...contextTools,requestOrchestrationTool,requestCommitTool);
const byName = new Map(TOOLS.map(t=>[t.name,t]));
const resourceDefs = [
  {uri:'atax://documentation/intro',name:'ATAX agent introduction',mimeType:'application/json',description:'Concise strategy-first operating manual for agents'},
  {uri:'atax://documentation/system-prompt',name:'ATAX client system prompt',mimeType:'application/json',description:'Ready-to-copy system instructions for MCP clients including workspace selection and global rules'},
  {uri:'atax://guidance/preemptive',name:'ATAX preemptive guidance',mimeType:'application/json',description:'On-demand current strategic guidance; intentionally not injected into ordinary tool responses'},
  {uri:'atax://context/overview',name:'Canonical ATAX context',mimeType:'application/json',description:'Live Supabase context and current work'},
  {uri:'atax://goals/overview',name:'Goal and task ledger',mimeType:'application/json',description:'Live canonical goal/task graph'},
  {uri:'atax://skills/catalog',name:'Active skills catalogue',mimeType:'application/json',description:'Canonical Supabase skills registry'},
  {uri:'atax://guides/github-workflows',name:'ATAX GitHub repository and disposable FMRL workflows',mimeType:'application/json',description:'Choose permanent repositories or auto-disposed FMRL control-plane dispatch; security and verification rules'},
  {uri:'atax://guides/theme-packs',name:'ATAX theme-pack creation guide',mimeType:'application/json',description:'Deterministic theme-pack folder structure, required roles, sprite/SVG/font formats, and MCP upload workflow'},
  ...brainResourceDefs,
];
const safeHeaders = {'cache-control':'no-store','x-content-type-options':'nosniff','content-security-policy':"default-src 'none'"};
function json(value,status=200,extra={}) { return new Response(JSON.stringify(value),{status,headers:{...safeHeaders,'content-type':'application/json; charset=utf-8',...extra}}); }
const err=(id,code,message,data)=>({jsonrpc:'2.0',id,error:{code,message,...(data?{data}: {})}});
const ok=(id,result)=>({jsonrpc:'2.0',id,result});
const timingEq=(a,b)=>{if(a.length!==b.length)return false;let v=0;for(let i=0;i<a.length;i++)v|=a[i]^b[i];return v===0};
const bytesFromB64Url=value=>{if(!/^[\w-]+$/.test(value))throw new Error('Invalid base64url');const raw=value.replace(/-/g,'+').replace(/_/g,'/');return Uint8Array.from(atob(raw.padEnd(Math.ceil(raw.length/4)*4,'=')),c=>c.charCodeAt(0));};
const jwtBody=value=>JSON.parse(new TextDecoder().decode(bytesFromB64Url(value)));
function audienceIncludes(aud, expected){
  const expectedList=String(expected||'').split(/[\s,]+/).filter(Boolean);
  if(!expectedList.length)return false;
  if(typeof aud==='string')return expectedList.includes(aud);
  return Array.isArray(aud)&&aud.some(item=>typeof item==='string'&&expectedList.includes(item));
}
function findMatchingJwk(jwks, head){
  return Array.isArray(jwks?.keys)?jwks.keys.find(k=>k.kid===head.kid&&(!k.alg||k.alg===head.alg)&&(!k.use||k.use==='sig')&&(
    (head.alg==='RS256'&&k.kty==='RSA')||
    (head.alg==='EdDSA'&&k.kty==='OKP'&&k.crv==='Ed25519')||
    (head.alg==='ES256'&&k.kty==='EC'&&k.crv==='P-256')
  )):null;
}
async function resolveJwk(jwksUrl, head, fetcher, jwksCache){
  const cacheKey=jwksUrl.toString();
  const cached=jwksCache?.get(cacheKey);
  if(cached && (Date.now()-cached.fetchedAt)<JWKS_CACHE_TTL_MS){
    const hit=findMatchingJwk(cached.jwks,head);
    if(hit)return hit;
  }
  const response=await fetcher(cacheKey,{redirect:'manual',headers:{accept:'application/json'}});
  if(!response.ok)return null;
  const jwks=await response.json();
  if(jwksCache && Array.isArray(jwks?.keys)){
    jwksCache.set(cacheKey,{jwks,fetchedAt:Date.now()});
  }
  return findMatchingJwk(jwks,head);
}
const _envSecretTokensCache = new WeakMap();
const SECRET_ENV_PREFIXES = [
  'GH_KEY_', 'GH_TOKEN_', 'CF_KEY_', 'CF_USER_TOKEN_', 'CLOUDFLARE_TOKEN_',
  'NEON_KEY_', 'NEON_TOKEN_', 'VERCEL_KEY_', 'VERCEL_TOKEN_',
  'SUPABASE_KEY_', 'SUPABASE_ACCESS_TOKEN_',
  'GITLAB_KEY_', 'GITLAB_TOKEN_', 'CIRCLECI_KEY_', 'CIRCLECI_TOKEN_',
  'AZURE_DEVOPS_KEY_', 'AZURE_DEVOPS_TOKEN_', 'BITBUCKET_KEY_', 'BITBUCKET_TOKEN_',
  'GOOGLE_CLOUD_KEY_', 'GOOGLE_CLOUD_TOKEN_', 'GMAIL_KEY_', 'GMAIL_TOKEN_',
  'META_KEY_', 'META_TOKEN_', 'MODAL_KEY_', 'MODAL_TOKEN_',
  'BLAXEL_KEY_', 'BLAXEL_TOKEN_', 'DAYTONA_KEY_', 'DAYTONA_TOKEN_',
  'E2B_KEY_', 'E2B_TOKEN_', 'SNAPDEPLOY_KEY_', 'SNAPDEPLOY_TOKEN_',
  'TURSO_KEY_', 'TURSO_TOKEN_', 'ORACLE_CLOUD_KEY_', 'ORACLE_CLOUD_TOKEN_',
  'OCI_KEY_', 'OCI_TOKEN_', 'CAPABILITY_AUTH_', 'FRNES_KEY_', 'AI_KEY_',
];
const SECRET_ENV_EXACT_KEYS = new Set([
  'CODESPACES_EXEC_BRIDGE_TOKEN', 'FRNES_SERVICE_TOKEN',
  'ATAX_SUPABASE_SECRET_KEY', 'SUPABASE_SERVICE_ROLE_KEY', 'SUPABASE_SECRET_KEY',
  'MCP_SHARED_TOKEN_SHA256', 'ATAX_LOCAL_WORKER_TOKEN_SHA256', 'ATAX_LOCAL_WORKER_TOKEN',
  'ATAX_PROXY_SHARED_TOKEN', 'ATAX_DEPLOYMENT_TOKENS',
]);

function extractSecretTokens(env) {
  if (!env || typeof env !== 'object') return [];
  const cached = _envSecretTokensCache.get(env);
  if (cached) return cached;
  const tokens = new Set();
  for (const [key, val] of Object.entries(env)) {
    if (typeof val !== 'string' || val.length < 12) continue;
    if (key === 'FRNES_COMPUTE_ACCOUNTS_JSON' || key === 'AI_INFERENCE_ACCOUNTS_JSON' || key === 'MCP_UNIFIED_ACCOUNTS_JSON') {
      try {
        const parsed = JSON.parse(val);
        if (Array.isArray(parsed)) {
          for (const item of parsed) {
            if (item && typeof item.token === 'string' && item.token.length >= 12) {
              tokens.add(item.token);
            }
          }
        }
      } catch {}
      continue;
    }
    if (SECRET_ENV_EXACT_KEYS.has(key) || SECRET_ENV_PREFIXES.some((p) => key.startsWith(p))) {
      tokens.add(val);
    }
  }
  const list = Array.from(tokens);
  _envSecretTokensCache.set(env, list);
  return list;
}

function scrubSecrets(text, env){
  let clean=String(text);
  const tokens=extractSecretTokens(env);
  for(let i=0;i<tokens.length;i++){
    const tok=tokens[i];
    if(clean.includes(tok)){
      clean=clean.split(tok).join('[REDACTED]');
    }
  }
  return clean;
}
async function authenticate(request,env, fetcher=fetch, jwksCache=null){
  const header=request.headers.get('authorization')||'';
  if(!/^Bearer [\x21-\x7E]{12,8192}$/.test(header))return null;
  const token=header.slice(7);
  if(env.MCP_SHARED_TOKEN_SHA256){
    const digest=new Uint8Array(await crypto.subtle.digest('SHA-256',encoder.encode(token)));
    const target=String(env.MCP_SHARED_TOKEN_SHA256).toLowerCase();
    if(/^[a-f0-9]{64}$/.test(target)&&timingEq(digest,Uint8Array.from(target.match(/../g),x=>parseInt(x,16)))){
      const id=String(env.MCP_SHARED_SUBJECT||'atax-mcp-operator');
      if(!/^[\w.@:-]{3,120}$/.test(id))throw new Error('Invalid configured subject');
      const rawClientId=String(request.headers.get('x-atax-client-id')||'').trim();
      const clientId=/^[A-Za-z0-9_.:-]{1,120}$/.test(rawClientId)?rawClientId:'';
      return {id,ownerSubject:String(env.MCP_OWNER_SUBJECT||id).trim(),clientId,authMethod:'shared',scopes:new Set(String(env.MCP_SHARED_SCOPES||'atax:read').split(/\s+/))};
    }
  }
  if(typeof env.ATAX_PROXY_SHARED_TOKEN==='string'&&env.ATAX_PROXY_SHARED_TOKEN.trim().length>=12){
    const expectedProxy=env.ATAX_PROXY_SHARED_TOKEN.trim();
    const [digest,targetDigest]=await Promise.all([
      crypto.subtle.digest('SHA-256',encoder.encode(token)),
      crypto.subtle.digest('SHA-256',encoder.encode(expectedProxy)),
    ]);
    if(timingEq(new Uint8Array(digest),new Uint8Array(targetDigest))){
      const id=String(env.MCP_SHARED_SUBJECT||'atax-mcp-operator');
      if(!/^[\w.@:-]{3,120}$/.test(id))throw new Error('Invalid configured subject');
      const rawClientId=String(request.headers.get('x-atax-client-id')||'').trim();
      const clientId=/^[A-Za-z0-9_.:-]{1,120}$/.test(rawClientId)?rawClientId:'';
      const proxyScopes=String(env.MCP_SHARED_SCOPES||env.MCP_AUTH_OWNER_SCOPES||'atax:read atax:write').split(/\s+/).filter(Boolean);
      return {id,ownerSubject:String(env.MCP_OWNER_SUBJECT||id).trim(),clientId,authMethod:'deployment_proxy',scopes:new Set(proxyScopes)};
    }
  }
  if(!env.MCP_AUTH_JWKS_URL||!env.MCP_AUTH_ISSUER||!env.MCP_AUTH_AUDIENCE)return null;
  const parts=token.split('.'); if(parts.length!==3)return null;
  let head,claims;
  try {head=jwtBody(parts[0]);claims=jwtBody(parts[1]);}catch{return null;}
  // Phase 2: Accept RFC 9068 at+jwt tokens as well as standard Supabase OAuth 2.1 JWT access tokens (typ='JWT').
  // azp / client_id are validated when present; Supabase OAuth uses client_id and may omit azp.
  if(!isObj(head)||!isObj(claims)||(head.typ!==undefined&&!/^(at\+)?jwt$/i.test(String(head.typ)))||!['RS256','EdDSA','ES256'].includes(head.alg)||typeof head.kid!=='string'){console.warn('[mcp:auth] bad_header',{typ:head?.typ,alg:head?.alg,hasKid:typeof head?.kid});return null;}
  if(claims.azp!==undefined&&(typeof claims.azp!=='string'||!/^[A-Za-z0-9_.:-]{3,160}$/.test(claims.azp))){console.warn('[mcp:auth] bad_azp');return null;}
  if(claims.client_id!==undefined&&(typeof claims.client_id!=='string'||!/^[A-Za-z0-9_.:-]{3,160}$/.test(claims.client_id))){console.warn('[mcp:auth] bad_client_id');return null;}
  const now=Math.floor(Date.now()/1000);
  const resourceUrl=new URL('/mcp',request.url).toString();
  // Phase 2: MCP_AUTH_AUDIENCE may be 'authenticated' (Supabase OAuth default), the MCP endpoint URL,
  // or a space/comma-separated list of accepted audiences. Also accept the RFC 8707 resource URL.
  if(claims.iss!==env.MCP_AUTH_ISSUER){console.warn('[mcp:auth] iss_mismatch',{iss:claims.iss,expected:env.MCP_AUTH_ISSUER});return null;}
  if(!audienceIncludes(claims.aud,env.MCP_AUTH_AUDIENCE)&&!audienceIncludes(claims.aud,resourceUrl)){console.warn('[mcp:auth] aud_mismatch',{aud:claims.aud,expected:env.MCP_AUTH_AUDIENCE,resourceUrl});return null;}
  if(!Number.isFinite(claims.exp)||claims.exp<=now){console.warn('[mcp:auth] expired');return null;}
  if(claims.nbf!==undefined&&(!Number.isFinite(claims.nbf)||claims.nbf>now+30)){console.warn('[mcp:auth] nbf_future');return null;}
  if(typeof claims.sub!=='string'||!/^[\w.@:-]{3,120}$/.test(claims.sub)){console.warn('[mcp:auth] bad_sub');return null;}
  const jwksUrl=new URL(env.MCP_AUTH_JWKS_URL);
  if(jwksUrl.protocol!=='https:'||!jwksUrl.hostname||jwksUrl.username||jwksUrl.password)return null;
  const issuer=new URL(env.MCP_AUTH_ISSUER);if(issuer.protocol!=='https:')return null;
  const jwk=await resolveJwk(jwksUrl,head,fetcher,jwksCache);
  if(!jwk){console.warn('[mcp:auth] jwk_not_found',{kid:head.kid,alg:head.alg});return null;}
  try{
    const algorithm=head.alg==='RS256'?{name:'RSASSA-PKCS1-v1_5',hash:'SHA-256'}:
      head.alg==='EdDSA'?{name:'Ed25519'}:{name:'ECDSA',namedCurve:'P-256'};
    const verifyParams=head.alg==='ES256'?{name:'ECDSA',hash:'SHA-256'}:algorithm;
    const key=await crypto.subtle.importKey('jwk',jwk,algorithm,false,['verify']);
    const valid=await crypto.subtle.verify(verifyParams,key,bytesFromB64Url(parts[2]),encoder.encode(parts[0]+'.'+parts[1]));
    if(!valid){console.warn('[mcp:auth] sig_invalid',{kid:head.kid,alg:head.alg});return null;}
  }catch(e){console.warn('[mcp:auth] verify_err',e instanceof Error?e.message:'err');return null;}
  const scopes=new Set(String(claims.scope||'').split(/\s+/).filter(Boolean));
  // OAuth server scopes (openid/profile/offline_access) are not ATAX capabilities.
  // Only a pinned OAuth owner subject may receive capabilities defined by server policy.
  // Never map all authenticated issuer accounts to the owner or verifier role.
  if(claims.sub===String(env.MCP_ATAX_OWNER_JWT_SUBJECT||'') &&
     typeof env.MCP_ATAX_OWNER_JWT_SUBJECT==='string' &&
     env.MCP_ATAX_OWNER_JWT_SUBJECT.length>=3 &&
     env.MCP_AUTH_OWNER_SCOPES) {
    for(const scope of String(env.MCP_AUTH_OWNER_SCOPES).split(/\s+/)) {
      if(/^atax:(read|write|verify|github:read|github:create|cloudflare:read|neon:read|neon:write|vercel:read|vercel:write|supabase:read|supabase:write|fmrl:execute)$/.test(scope))scopes.add(scope);
    }
  }
  // ATAX cares about authorized work, not which app supplies the external agent.
  // Per-task claim tokens enforce ownership without naming Claude or Gemini.
  const clientId=typeof claims.client_id==='string'&&claims.client_id?claims.client_id:(typeof claims.azp==='string'?claims.azp:'');
  const pinnedOwnerSubject=String(env.MCP_ATAX_OWNER_JWT_SUBJECT||'').trim();
  const canonicalOwnerSubject=String(env.MCP_OWNER_SUBJECT||'').trim();
  // Keep the verified OAuth `sub` as principal.id for authentication and scope checks.
  // Database ownership uses the distinct canonical ATAX instance owner configured in Supabase.
  const ownerSubject=claims.sub===pinnedOwnerSubject&&canonicalOwnerSubject?canonicalOwnerSubject:claims.sub;
  return {id:claims.sub,ownerSubject,clientId,authMethod:'jwt',scopes};
}
function allowedOrigin(req, env){
  const origin=req.headers.get('origin'); if(!origin)return true;
  const allowed=String(env.MCP_ALLOWED_ORIGINS||'').split(',').map(x=>x.trim()).filter(Boolean);
  if (allowed.length === 0 || allowed.includes('*')) return true;
  try {
    const originHost = new URL(origin).host.toLowerCase();
    if (allowed.includes(origin) || allowed.includes(originHost)) return true;
    const reqHost = new URL(req.url).host.toLowerCase();
    if (originHost === reqHost) return true;
    const forwardedHost = req.headers.get('x-forwarded-host')?.split(',')[0]?.trim().toLowerCase();
    if (forwardedHost && originHost === forwardedHost) return true;
    if (env.__appOrigin) {
      const appOriginHost = new URL(String(env.__appOrigin)).host.toLowerCase();
      if (originHost === appOriginHost) return true;
    }
    if (env.APP_URL) {
      const appUrlHost = new URL(String(env.APP_URL)).host.toLowerCase();
      if (originHost === appUrlHost) return true;
    }
    const originUrl = new URL(origin);
    const reqUrl = new URL(req.url);
    if (originUrl.hostname.endsWith('.run.app') && reqUrl.hostname.endsWith('.run.app')) return true;
    if (originUrl.hostname.endsWith('.workers.dev') && reqUrl.hostname.endsWith('.workers.dev')) return true;
  } catch {}
  return false;
}
function allowedScope(principal,scope){return principal.scopes.has(scope)||principal.scopes.has('atax:admin');}
const canonicalOwner=(principal,env)=>isOwnerPrincipal(env,principal);
function toolAllowed(principal,env,tool){
  // This personal server never delegates provider secrets or privileged ledger RPCs.
  return canonicalOwner(principal,env) && allowedScope(principal,tool.scope);
}
function supabase(env){
  if(!env?.__ledgerDb)throw Error('Canonical Supabase ledger unavailable');
  return env.__ledgerDb;
}
const GUIDANCE_UPDATE_DEBOUNCE_MS = 15_000;
const _guidanceUpdateDebounce = new Map();
const GUIDANCE_SKIP_TOOLS = new Set([
  'operations.list',
  'state.get',
  'atax_preemptive_guidance_get',
  'atax_intro_documentation',
  'atax_client_system_prompt_get',
]);

function schedulePreemptiveGuidanceUpdate({ db, fetcher, principal, toolName, modality, summary, context, execCtx, env, force = false }) {
  const allowRemote = fetcher === fetch || fetcher === DEFAULT_FETCHER || Boolean(env?.__enableDurableContextInTest);
  if (!allowRemote || !db || typeof db.rpc !== 'function' || !principal?.id) return;
  if (!toolName || GUIDANCE_SKIP_TOOLS.has(toolName)) return;
  const now = Date.now();
  const key = String(principal.id);
  const prev = _guidanceUpdateDebounce.get(key);
  if (!force && prev && prev.modality === modality && (now - prev.ts) < GUIDANCE_UPDATE_DEBOUNCE_MS) {
    return;
  }
  if (_guidanceUpdateDebounce.size >= 64) _guidanceUpdateDebounce.clear();
  _guidanceUpdateDebounce.set(key, { ts: now, modality, toolName });

  const task = Promise.resolve()
    .then(() =>
      db.rpc('atax_mcp_preemptive_guidance_update_v1', {
        owner_subject_in: principal.id,
        tool_name_in: toolName,
        action_summary_in: String(summary || `${toolName} completed`).slice(0, 480),
        context_in: context || {},
      }),
    )
    .catch((e) => {
      const msg = e instanceof Error ? e.message : String(e);
      if (!/not mocked|unhandled rpc|unexpected rpc/i.test(msg)) {
        console.warn('[mcp:guidance:update]', msg);
      }
    });

  if (typeof execCtx?.waitUntil === 'function') {
    execCtx.waitUntil(task);
    return task;
  }
  if (env?.__awaitGuidanceUpdateForTest === true) {
    return task;
  }
  return undefined;
}

async function runCall(name,args,principal,env,fetcher,options={}){
  const match=byName.get(name);
  if(!match)return {isError:true,content:[{type:'text',text:'Unknown tool'}]};
  if(!toolAllowed(principal,env,match))return {isError:true,content:[{type:'text',text:'Principal or scope not authorized for this tool'}]};
  if(!isObj(args))return {isError:true,content:[{type:'text',text:'Tool arguments must be an object'}]};
  const schema=match.inputSchema;
  for(const field of schema.required||[]){if(args[field]===undefined)return {isError:true,content:[{type:'text',text:'Missing required argument: '+field}]};}
  for(const [key,val] of Object.entries(args)){
    const spec=schema.properties[key]; if(!spec)return {isError:true,content:[{type:'text',text:'Unexpected argument: '+key}]};
    if(spec.type==='string'&&(typeof val!=='string'||val.length<(spec.minLength??0)||val.length>(spec.maxLength??Infinity)))return {isError:true,content:[{type:'text',text:'Invalid string: '+key}]};
    if(spec.type==='integer'&&(!Number.isInteger(val)||val<(spec.minimum??-Infinity)||val>(spec.maximum??Infinity)))return {isError:true,content:[{type:'text',text:'Invalid integer: '+key}]};
    if(spec.type==='number'&&(typeof val!=='number'||!Number.isFinite(val)||val<(spec.minimum??-Infinity)||val>(spec.maximum??Infinity)))return {isError:true,content:[{type:'text',text:'Invalid number: '+key}]};
    if(spec.type==='boolean'&&typeof val!=='boolean')return {isError:true,content:[{type:'text',text:'Invalid boolean: '+key}]};
    if(spec.type==='array'&&(!Array.isArray(val)||val.length>(spec.maxItems??Infinity)||val.length<(spec.minItems??0)||val.some(x=>(spec.items?.type==='string'&&(typeof x!=='string'||x.length<(spec.items.minLength??0)||x.length>(spec.items.maxLength??Infinity)))||(spec.items?.type==='object'&&!isObj(x)))))return {isError:true,content:[{type:'text',text:'Invalid array: '+key}]};
    if(spec.type==='object'&&!isObj(val))return {isError:true,content:[{type:'text',text:'Invalid object: '+key}]};
    if(spec.enum&&!spec.enum.includes(val))return {isError:true,content:[{type:'text',text:'Unsupported value: '+key}]};
  }
  const effectiveToolName = (isFacadeToolName(name) && typeof args?.operation === 'string' && args.operation.trim())
    ? args.operation.trim()
    : name;
  let effectiveArgs = (isFacadeToolName(name) && isObj(args?.input)) ? args.input : args;
  const executionCtx = options?.executionCtx ?? options?.execCtx ?? env?.__executionCtx ?? null;
  const execCtx = executionCtx;
  const sessionId = options?.sessionId || options?.clientSessionId || null;
  let db = null;
  let selectedWorkingBrain = null;
  try{
    db=supabase(env,fetcher);
    const bootstrapOperations = new Set([
      'operations.list',
      'deployments.list',
      'health',
      'session.brain.options',
      'session.brain.select',
      'atax_session_brain_options',
      'atax_session_brain_select',
      'atax_brain_working_list',
      PUBLIC_MCP_WORKING_BRAIN_LOAD_TOOL_NAME,
      PUBLIC_MCP_PLAN_TOOL_NAME,
    ]);
    if (!bootstrapOperations.has(effectiveToolName)) {
      if (!sessionId) {
        throw new WorkingBrainSessionError(
          'MCP_SESSION_ID_REQUIRED',
          'A stable MCP client session identity is required. Send Mcp-Session-Id or X-Atax-Client-Id, then select a Working Brain with atax_workflow operation session.brain.select.',
          { selection_required: true },
        );
      }
      const requestedWorkingBrainId = extractExplicitWorkingBrainId(effectiveArgs);
      selectedWorkingBrain = await workingBrainSessionService.resolve({ principal, sessionId, requestedWorkingBrainId, db });
      const selectedId = selectedWorkingBrain.workingBrainId;
      const targetEntry = isFacadeToolName(name) ? byName.get(effectiveToolName) : match;
      const targetProperties = targetEntry?.inputSchema?.properties || {};
      const idKey = ['working_brain_id', 'workingBrainId', 'working_brain'].find((key) => targetProperties[key]);
      if (idKey && isFacadeToolName(name) && isObj(args.input)) {
        args = { ...args, input: { ...args.input, [idKey]: args.input[idKey] || selectedId } };
        effectiveArgs = args.input;
      } else if (idKey && !isFacadeToolName(name)) {
        args = { ...args, [idKey]: args[idKey] || selectedId };
        effectiveArgs = args;
      }
      effectiveArgs = { ...effectiveArgs, working_brain_id: selectedId };
    }
    const result=await match.invoke(args,db,principal,{env,fetcher,executionCtx,sessionId,clientSessionId:sessionId,workingBrainId:selectedWorkingBrain?.workingBrainId || null});
    if (match.scope === 'atax:write' && (effectiveToolName.includes('account') || effectiveToolName.includes('settings') || effectiveToolName.includes('credential') || effectiveToolName.includes('vault'))) {
      invalidateMcpRuntimeConfigCache();
    }
    if (options && options.skipEnvelope === true) {
      if (result && typeof result === 'object' && result.isError === true) return result;
      return { structuredContent: { result } };
    }
    if (result && typeof result === 'object' && result.isError === true && Array.isArray(result.content)) {
      const errText = result.content.map((c) => (typeof c?.text === 'string' ? c.text : '')).filter(Boolean).join(' ') || 'Operation returned error';
      const safeErrText = scrubSecrets(errText, env).slice(0, 480);
      let errCortexState = null;
      try {
        errCortexState = {
          workingBrain: null,
          workingBrains: listWorkingBrains(),
          workingBrainSelectionRequired: true,
          viewportContext: null,
          routingSummary: null,
          brains: listBrains(),
          episodicHistoryCount: listWorkingBrainHistory().length,
        };
      } catch {
        errCortexState = null;
      }
      const errWrapped = withPreemptiveGuidance(
        effectiveToolName,
        effectiveArgs,
        { isError: true, error: safeErrText },
        { cortexState: errCortexState, errorInfo: { message: safeErrText, statusCode: 400 } },
      );
      const pending = schedulePreemptiveGuidanceUpdate({
        db,
        fetcher,
        principal,
        toolName: effectiveToolName,
        modality: errWrapped._guidance?.modality || 'error_recovery_and_memory',
        summary: `FAILED: ${safeErrText}`,
        context: { scope: match.scope, error: true, workingBrainId: errCortexState?.workingBrain?.id || null },
        execCtx,
        env,
        force: true,
      });
      if (pending && env?.__awaitGuidanceUpdateForTest === true) await pending;
      const includeVerboseErr1 = Boolean(
        args?.verbose === true ||
        args?.input?.verbose === true ||
        effectiveArgs?.verbose === true ||
        env?.ATAX_MCP_VERBOSE === 'true'
      );
      return {
        ...result,
        structuredContent: {
          ...(result.structuredContent || {}),
          ...(includeVerboseErr1 ? { _guidance: errWrapped._guidance, ...(errWrapped._cortex ? { _cortex: errWrapped._cortex } : {}) } : {}),
        },
      };
    }
    let queueState = (name === 'atax_query_graph' || (result && typeof result === 'object' && result.metrics && typeof result.metrics === 'object'))
      ? result
      : {};
    if (!queueState?.metrics) {
      const orch = env?.__orchestrator;
      if (orch && !orch._useRemoteRpc?.()) {
        queueState = await orch.queryGraph({ includeSockets: false });
      } else if (['atax_upsert_node', 'atax_claim_socket', 'atax_commit_socket', 'atax_admin_sweep'].includes(name)) {
        try {
          queueState = await getOrchestrator(db, env).queryGraph({ includeSockets: false });
        } catch {
          queueState = {};
        }
      }
    }
    const HIGH_FREQ_COMPUTE_OPS = new Set([
      'atax_compute_local_job_submit',
      'atax_compute_local_job_status',
      'atax_compute_local_job_cancel',
      'atax_github_codespace_exec',
      'atax_github_codespace_inspect',
      'atax_github_codespace_list',
      'atax_ci_inspect',
      'atax_workflow_history_list',
      'atax_workflow_checkpoint_get',
      'atax_workflow_inspect',
      'atax_workflow_validate',
      PUBLIC_MCP_WORKFLOW_DEBUG_TOOL_NAME,
      PUBLIC_MCP_WORKFLOW_NODES_TOOL_NAME,
      PUBLIC_MCP_WORKFLOW_HANDLE_SUGGEST_TOOL_NAME,
      PUBLIC_MCP_WORKFLOW_RUN_HISTORY_TOOL_NAME,
      'history',
      'checkpoint',
      'inspect',
      'validate',
    ]);
    const singleNodeStep = (effectiveToolName === 'execute' || effectiveToolName === 'atax_workflow_execute')
      && Array.isArray(result?.steps) && result.steps.length === 1
      ? result.steps[0]
      : null;
    const guidanceToolName = singleNodeStep?.endpointId || singleNodeStep?.operation || effectiveToolName;
    const guidanceArgs = singleNodeStep && isObj(effectiveArgs?.definition?.nodes?.[0]?.input)
      ? { ...effectiveArgs.definition.nodes[0].input, ...(effectiveArgs?.working_brain_id ? { working_brain_id: effectiveArgs.working_brain_id } : {}) }
      : effectiveArgs;
    const rawSingleNodeFinalOutput = singleNodeStep && result && typeof result === 'object'
      ? result[Symbol.for('atax.techne.finalOutput')]
      : undefined;
    const isHighFreqComputeOp = HIGH_FREQ_COMPUTE_OPS.has(guidanceToolName);
    let cortexState = null;
    let explicitWbId = selectedWorkingBrain?.workingBrainId || null;
    if (!isHighFreqComputeOp) try {
      const isLightweightMetaOp =
        effectiveToolName === 'operations.list' ||
        effectiveToolName === 'state.get' ||
        effectiveToolName === 'atax_session_brain_options';
      const isVisionOrBrainOp =
        !isLightweightMetaOp &&
        (effectiveToolName.startsWith('atax_brain_') ||
          effectiveToolName.startsWith('atax_domain_space_') ||
          effectiveToolName === 'atax_module_brains');
      const skipAutoRoute =
        !isVisionOrBrainOp ||
        effectiveToolName.startsWith('atax_brain_viewport_') ||
        effectiveToolName === 'atax_brain_working_eject' ||
        effectiveToolName === 'atax_brain_working_unmount' ||
        effectiveToolName === 'atax_brain_working_route' ||
        effectiveToolName === 'atax_brain_working_consolidate' ||
        effectiveToolName === 'atax_brain_working_select' ||
        effectiveToolName === 'atax_brain_working_create' ||
        effectiveToolName === 'atax_brain_working_list' ||
        effectiveToolName === 'atax_brain_working_update';
      try {
        explicitWbId = extractExplicitWorkingBrainId(effectiveArgs);
      } catch {
        explicitWbId = null;
      }
      if (!explicitWbId && selectedWorkingBrain?.workingBrainId) explicitWbId = selectedWorkingBrain.workingBrainId;
      if (!explicitWbId && result && typeof result === 'object') {
        if (typeof result.workingBrainId === 'string' && result.workingBrainId.trim()) {
          explicitWbId = result.workingBrainId.trim();
        } else if (typeof result.workingBrain?.id === 'string' && result.workingBrain.id.trim()) {
          explicitWbId = result.workingBrain.id.trim();
        } else if (typeof result.working_brain?.id === 'string' && result.working_brain.id.trim()) {
          explicitWbId = result.working_brain.id.trim();
        } else if (typeof result.session_binding?.working_brain_id === 'string') {
          explicitWbId = result.session_binding.working_brain_id;
        }
      }
      const allWorkingBrains = listWorkingBrains();
      const matchedWb = explicitWbId
        ? allWorkingBrains.find((w) => w.id === explicitWbId || w.scopeKey === explicitWbId || String(w.name || '').trim().toLowerCase() === explicitWbId.toLowerCase())
        : null;
      const resolvedWbId = matchedWb?.id || null;
      const routingSummary = !skipAutoRoute && resolvedWbId
        ? routeWorkingBrainMounts({ args: effectiveArgs }, { persist: true, workingBrainId: resolvedWbId })
        : null;
      const viewportContext = !isLightweightMetaOp && resolvedWbId
        ? getWorkingBrainViewport({ workingBrainId: resolvedWbId, persist: false, maxNeighbors: isVisionOrBrainOp ? 6 : 4 })
        : null;
      cortexState = {
        workingBrain: resolvedWbId ? getWorkingBrainSummary(resolvedWbId) : null,
        workingBrains: allWorkingBrains,
        workingBrainSelectionRequired: !resolvedWbId,
        viewportContext,
        routingSummary,
        brains: listBrains(),
        episodicHistoryCount: listWorkingBrainHistory().length,
      };
    } catch {
      cortexState = null;
    }
    const includeVerboseGuidance = Boolean(
      args?.verbose === true ||
      args?.input?.verbose === true ||
      effectiveArgs?.verbose === true ||
      env?.ATAX_MCP_VERBOSE === 'true'
    );
    const guidanceInputPayload = rawSingleNodeFinalOutput !== undefined ? rawSingleNodeFinalOutput : result;
    const wrapped = includeVerboseGuidance
      ? withPreemptiveGuidance(guidanceToolName, guidanceArgs, guidanceInputPayload, { queueState, cortexState })
      : { payload: isObj(result) ? { ...result } : result, _guidance: undefined, _cortex: undefined };
    let payloadWithRef = includeVerboseGuidance
      ? (rawSingleNodeFinalOutput !== undefined
        ? (isObj(result) ? { ...result, _guidance: wrapped._guidance, ...(wrapped._cortex ? { _cortex: wrapped._cortex } : {}) } : wrapped.payload)
        : wrapped.payload)
      : (isObj(result) ? { ...result } : result);
    const isEligibleForAutoContextRef =
      !isHighFreqComputeOp &&
      effectiveToolName !== 'operations.list' &&
      effectiveToolName !== 'state.get' &&
      effectiveToolName !== 'atax_context_get' &&
      effectiveToolName !== 'atax_context_action_register' &&
      effectiveToolName !== 'atax_session_brain_options' &&
      effectiveToolName !== 'atax_brain_working_list' &&
      !payloadWithRef?.context_ref;
    if (isEligibleForAutoContextRef && principal?.id) {
      try {
        const remoteDb = (fetcher === fetch || fetcher === DEFAULT_FETCHER || Boolean(env?.__enableDurableContextInTest)) && db && typeof db.rpc === 'function' ? db : null;
        if (remoteDb && typeof execCtx?.waitUntil === 'function' && env?.__enableDurableContextInTest !== true) {
          const preRef = createActionContextRef({});
          payloadWithRef = attachContextRef(payloadWithRef, preRef);
          const bgTask = registerActionContext({
            actionName: effectiveToolName,
            actionResult: result,
            actionArgs: effectiveArgs,
            workingBrainId: cortexState?.workingBrain?.id || selectedWorkingBrain?.workingBrainId || explicitWbId || null,
            principal,
            db: remoteDb,
            env,
            actionId: preRef.action_id,
          }).catch((ctxErr) => {
            console.warn('[mcp:context:register]', ctxErr instanceof Error ? ctxErr.message : String(ctxErr));
          });
          execCtx.waitUntil(bgTask);
        } else {
          const registered = await registerActionContext({
            actionName: effectiveToolName,
            actionResult: result,
            actionArgs: effectiveArgs,
            workingBrainId: cortexState?.workingBrain?.id || selectedWorkingBrain?.workingBrainId || explicitWbId || null,
            principal,
            db: remoteDb,
            env,
          });
          payloadWithRef = attachContextRef(payloadWithRef, registered.context_ref);
        }
      } catch (ctxErr) {
        console.warn('[mcp:context:register]', ctxErr instanceof Error ? ctxErr.message : String(ctxErr));
      }
    }
    const guidanceUpdateTask = isHighFreqComputeOp ? undefined : schedulePreemptiveGuidanceUpdate({
      db,
      fetcher,
      principal,
      toolName: guidanceToolName,
      modality: wrapped._guidance?.modality || 'active_second_brain',
      summary: wrapped._guidance?.systemNotice || `${effectiveToolName} completed`,
      context: {
        scope: match.scope,
        modality: wrapped._guidance?.modality || 'active_second_brain',
        workingBrainId: cortexState?.workingBrain?.id || selectedWorkingBrain?.workingBrainId || explicitWbId || null,
        recommendedNextCalls: (wrapped._guidance?.recommendedNextCalls || []).slice(0, 3),
        error: false,
      },
      execCtx,
      env,
      force: false,
    });
    if (guidanceUpdateTask && env?.__awaitGuidanceUpdateForTest === true) {
      await guidanceUpdateTask;
    }
    const responseWorkingBrainId = selectedWorkingBrain?.workingBrainId
      || (result && typeof result === 'object' ? result.working_brain?.id || result.session_binding?.working_brain_id || result.workingBrain?.id || result.workingBrainId : null);
    if (!isHighFreqComputeOp && responseWorkingBrainId && payloadWithRef && typeof payloadWithRef === 'object' && !Array.isArray(payloadWithRef)) {
      const selectedRecord = selectedWorkingBrain?.workingBrain || getWorkingBrainSummary(responseWorkingBrainId);
      const actionId = payloadWithRef?.context_ref?.action_id || null;
      const contextCall = actionId
        ? `Call atax_context_get with action_id "${actionId}" and working_brain_id "${responseWorkingBrainId}" to retrieve additional context when needed.`
        : `Call atax_context_get with a natural-language query and working_brain_id "${responseWorkingBrainId}" to retrieve additional context when needed.`;
      const memoryCall = `Record durable discoveries, decisions, and useful execution knowledge in this same Working Brain using atax_domain_space_memory_store with scope_key "visions:working:${responseWorkingBrainId}".`;
      const notice = `This action is associated with Working Brain "${selectedRecord?.name || 'Working Brain'}" (${responseWorkingBrainId}). ${contextCall} ${memoryCall} Context remains lazy and has not been automatically hydrated.`;
      const existingWb = (payloadWithRef.working_brain && typeof payloadWithRef.working_brain === 'object')
        ? payloadWithRef.working_brain
        : {};
      payloadWithRef = {
        ...payloadWithRef,
        working_brain: {
          ...existingWb,
          id: responseWorkingBrainId,
          name: existingWb.name || selectedRecord?.name || null,
          ...(existingWb.description == null && selectedRecord?.description != null ? { description: selectedRecord.description } : {}),
          context_retrieval: 'lazy',
        },
        ...(includeVerboseGuidance ? { working_brain_guidance: notice } : {}),
      };
    }
    const rawText=JSON.stringify(payloadWithRef);
    const safeText=scrubSecrets(rawText,env);
    const safePayload=safeText===rawText?payloadWithRef:JSON.parse(safeText);
    const {_guidance: safeGuidance, _cortex: safeCortex, ...safeResult} = isObj(safePayload) ? safePayload : { value: safePayload };
    return {
      content:[{type:'text',text:safeText}],
      structuredContent:{
        result: isObj(safePayload) ? safeResult : safePayload,
        ...(includeVerboseGuidance && safeGuidance ? { _guidance: safeGuidance } : {}),
        ...(includeVerboseGuidance && safeCortex ? { _cortex: safeCortex } : {}),
      },
    };
  }
  catch(err){
    if (err instanceof WorkingBrainScopeError || err instanceof AgentBridgeError || err instanceof WorkingBrainSessionError) {
      return {
        isError: true,
        content: [{ type: 'text', text: err.message }],
        structuredContent: (err instanceof WorkingBrainScopeError || err instanceof AgentBridgeError) ? err.toStructuredError() : { error: { code: err.code || 'WORKING_BRAIN_SESSION_ERROR', message: err.message, ...(err.details || {}) } },
      };
    }
    const rawMessage=err instanceof Error?err.message:String(err||'Canonical operation denied or unavailable');
    const safeMessage=scrubSecrets(rawMessage,env).slice(0,500)||'Canonical operation denied or unavailable';
    let errCortexState = null;
    try {
      errCortexState = {
        workingBrain: null,
        workingBrains: listWorkingBrains(),
        workingBrainSelectionRequired: true,
        viewportContext: null,
        routingSummary: null,
        brains: listBrains(),
        episodicHistoryCount: listWorkingBrainHistory().length,
      };
    } catch {
      errCortexState = null;
    }
    const errWrapped = withPreemptiveGuidance(
      effectiveToolName,
      effectiveArgs,
      { isError: true, error: safeMessage },
      { cortexState: errCortexState, errorInfo: { message: safeMessage, statusCode: 500 } },
    );
    const pending = schedulePreemptiveGuidanceUpdate({
      db,
      fetcher,
      principal,
      toolName: effectiveToolName,
      modality: 'error_recovery_and_memory',
      summary: 'FAILED: ' + safeMessage,
      context: { scope: match.scope, error: true, workingBrainId: errCortexState?.workingBrain?.id || null },
      execCtx,
      env,
      force: true,
    });
    if (pending && env?.__awaitGuidanceUpdateForTest === true) {
      await pending;
    }
    const includeVerboseErr2 = Boolean(
      args?.verbose === true ||
      args?.input?.verbose === true ||
      effectiveArgs?.verbose === true ||
      env?.ATAX_MCP_VERBOSE === 'true'
    );
    return {
      isError:true,
      content:[{type:'text',text:safeMessage}],
      structuredContent:{
        result:{isError:true,error:safeMessage},
        ...(includeVerboseErr2 ? { _guidance: errWrapped._guidance, ...(errWrapped._cortex ? { _cortex: errWrapped._cortex } : {}) } : {}),
      },
    };
  }
}
const sharedLocalWorkerStore = createLocalWorkerStore({}, fetch);
const distributedWorkflowDispatcher = createDistributedWorkflowDispatcher({
  dispatchStore: defaultWorkflowDispatchStore,
  localWorkerStore: sharedLocalWorkerStore,
});
const defaultModuleAdapterRegistry = createDefaultModuleAdapterRegistry({
  getTools: () => TOOLS,
  invokeTool: runCall,
  canUseScope: (principal, scope) => allowedScope(principal, scope),
});
const capabilityWorkflowService = createCapabilityWorkflowService({
  getTools: () => TOOLS,
  invokeTool: runCall,
  canUseScope: (principal, scope) => allowedScope(principal, scope),
  dispatcher: distributedWorkflowDispatcher,
  localWorkerStore: sharedLocalWorkerStore,
  dispatchStore: defaultWorkflowDispatchStore,
  moduleAdapterRegistry: defaultModuleAdapterRegistry,
});
const CAPABILITY_WORKFLOW_TOOLS = createCapabilityWorkflowTools(capabilityWorkflowService);
for (const wfTool of CAPABILITY_WORKFLOW_TOOLS) {
  const existingIdx = TOOLS.findIndex((t) => t.name === wfTool.name);
  if (existingIdx >= 0) TOOLS[existingIdx] = wfTool;
  else TOOLS.push(wfTool);
  byName.set(wfTool.name, wfTool);
}

const WORKFLOW_PUBLIC_TOOLS = createWorkflowPublicTools({
  service: capabilityWorkflowService,
  invokeTool: runCall,
  canUseScope: (principal, scope) => allowedScope(principal, scope),
  workingBrainSessionService,
});
for (const publicTool of WORKFLOW_PUBLIC_TOOLS) {
  byName.set(publicTool.name, publicTool);
}
const PUBLIC_MCP_TOOLS = Object.freeze([...WORKFLOW_PUBLIC_TOOLS]);

function isFacadeToolName(name) {
  return name === PUBLIC_MCP_WORKFLOW_TOOL_NAME;
}
function activePublicTools() {
  return PUBLIC_MCP_TOOLS;
}

async function routeRpc(msg,principal,env,fetcher,ctx=null,rpcOptions={}){
  if(!isObj(msg)||msg.jsonrpc!=='2.0'||(msg.id!==undefined && !(typeof msg.id==='number'||typeof msg.id==='string'||msg.id===null)))return err(null,-32600,'Invalid request');
  const id=msg.id??null;
  if(typeof msg.method!=='string')return err(id,-32600,'Invalid method');
  if(msg.method.startsWith('notifications/'))return undefined;
  if(msg.id===undefined)return undefined;
  const params=msg.params??{};
  if(!isObj(params))return err(id,-32602,'Params must be an object');
  if(msg.method==='initialize'){
    const negotiated=typeof params.protocolVersion==='string'&&SUPPORTED.has(params.protocolVersion)?params.protocolVersion:PROTOCOL;
    return ok(id,{protocolVersion:negotiated,capabilities:{tools:{listChanged:false},resources:{listChanged:false},prompts:{listChanged:false}},serverInfo:{name:'atax-mcp',version:'3.0.0'},instructions:DUAL_MODALITY_INSTRUCTIONS});
  }
  if(msg.method==='ping')return ok(id,{});
  if(msg.method==='tools/list')return ok(id,{tools:activePublicTools().filter(t=>toolAllowed(principal,env,t)).map(({name,description,inputSchema})=>({name,description,inputSchema}))});
  if(msg.method==='tools/call'){
    if(typeof params.name!=='string')return err(id,-32602,'Missing tool name');
    const callable = activePublicTools().some((entry) => entry.name === params.name);
    if(!callable){
      return ok(id,{
        isError:true,
        content:[{
          type:'text',
          text:'SINGLE_MCP_WORKFLOW_INTERFACE_REQUIRED: ATAX 3.0 exposes only "atax_workflow" plus its four read-only workflow companion tools ("atax_workflow_debug", "atax_workflow_nodes", "atax_workflow_handle_suggest", "atax_workflow_run_history") "atax_working_brain_load" for session Working Brain loading via focal-viewport retrieval, and "atax_plan" for top-level orchestration (Working Brain planning, connected Visions, and automatic internal LLM fleshing into Goals and Workflows). Legacy consolidated, module, and direct execution tools have been removed. Call atax_workflow with operation "operations.list" for authorized operations or "discover" to inspect all registered module node categories and capabilities.',
        }],
      });
    }
    return ok(id,await runCall(params.name,params.arguments??{},principal,env,fetcher,{execCtx:ctx,executionCtx:ctx,sessionId:rpcOptions?.sessionId||null,clientSessionId:rpcOptions?.sessionId||null}));
  }
  if(msg.method==='resources/list')return ok(id,{resources:canonicalOwner(principal,env)?resourceDefs:[]});
  if(msg.method==='resources/templates/list')return ok(id,{resourceTemplates:canonicalOwner(principal,env)?[{uriTemplate:'atax://skills/{slug}',name:'Canonical skill instructions',description:'Current published Supabase skill version',mimeType:'application/json'}]:[]});
  if(msg.method==='resources/read'){
    if(typeof params.uri!=='string')return err(id,-32602,'Resource URI required');
    if(!canonicalOwner(principal,env)||!allowedScope(principal,'atax:read'))return err(id,-32003,'Canonical ATAX owner and read scope required');
    try {
      const db=supabase(env,fetcher);
      const sessionId = rpcOptions?.sessionId || null;
      const selectedWorkingBrain = await workingBrainSessionService.resolve({ principal, sessionId, db });
      let result;
      if(params.uri==='atax://context/overview')result=await db.rpc('agent_context_overview',{});
      else if(params.uri==='atax://goals/overview')result=await db.rpc('goal_ledger_overview',{tags_in:null});
      else if(params.uri==='atax://documentation/intro')result=ATAX_INTRO_DOCUMENTATION;
      else if(params.uri==='atax://documentation/system-prompt')result=buildClientSystemPrompt({format:'full'});
      else if(params.uri==='atax://guidance/preemptive')result=await db.rpc('atax_mcp_preemptive_guidance_get_v1',{owner_subject_in:principal.id});
      else if(params.uri==='atax://guides/github-workflows')result=githubGuide;
      else if(params.uri==='atax://guides/theme-packs')result=THEME_PACK_GUIDE;
      else if(params.uri==='atax://skills/catalog')result=await db.request('skills?select=id,slug,name,description,status,current_version_id&status=eq.active&limit=200');
      else if(params.uri==='atax://brain/state') {
        const selected = getWorkingBrain(selectedWorkingBrain.workingBrainId);
        result = {
          selectedWorkingBrainId: selected.id,
          contextMode: 'lazy',
          workingBrain: {
            id: selected.id,
            name: selected.name,
            description: selected.description,
            scopeKey: selected.scopeKey,
            mounts: selected.mounts || [],
            updatedAt: selected.updatedAt,
          },
          nextStep: 'Use atax_context_get with an action reference when full focal context is needed; do not request the entire Brain store.',
        };
      }
      else if(params.uri==='atax://brain/summary'){
        const vState=getBrainState();
        result={
          selectedWorkingBrainId: selectedWorkingBrain.workingBrainId,
          contextMode: 'summary_only',
          updatedAt:vState.updatedAt,
          stickyNotesCount:vState.stickyNotes.length,
          groupBoxesCount:vState.groupBoxes.length,
          branchingNodesCount:vState.branchingNodes.length,
          customEdgesCount:vState.customEdges.length,
          customDomainNodesCount:vState.customDomainNodes.length,
          objectVariablesCount:(vState.objectVariables||[]).length,
          fieldBreakNodesCount:(vState.fieldBreakNodes||[]).length,
          evalNodesCount:(vState.evalNodes||[]).length,
          attachedCapabilitiesCount:(vState.attachedCapabilities||[]).length,
          workflowsCount:(vState.workflows||[]).length,
          positionedNodesCount:Object.values(vState.savedPositions).reduce((acc,scope)=>acc+Object.keys(scope).length,0),
        };
      }
      else if(params.uri==='atax://workflows/list'){
        const vState=getBrainState();
        result={workflows:vState.workflows||[],count:(vState.workflows||[]).length};
      }
      else if(/^atax:\/\/skills\/[a-z0-9-]+$/.test(params.uri))result=await db.skill(params.uri.slice('atax://skills/'.length));
      else return err(id,-32002,'Unknown resource URI');
      return ok(id,{contents:[{uri:params.uri,mimeType:'application/json',text:JSON.stringify(result)}]});
    }catch(error){
      if (error instanceof WorkingBrainSessionError) {
        return err(id, -32003, error.message, { code: error.code, ...(error.details || {}) });
      }
      return err(id,-32001,'Canonical resource denied or unavailable');
    }
  }
  if(msg.method==='prompts/list')return ok(id,{prompts:canonicalOwner(principal,env)?[
    {name:'atax-introduction',description:'Orient an agent to ATAX strategic planning, graph navigation and on-demand preemptive guidance',arguments:[]},
    {name:'atax-system-prompt',description:'Ready-to-copy system instructions for configuring an MCP client with ATAX',arguments:[]},
    {name:'atax-github-workflow',description:'Guide for permanent GitHub repository creation and disposable FMRL private CI',arguments:[]},
    {name:'atax-theme-pack',description:'Guide an AI agent through creating and storing a complete ATAX theme pack in Supabase Storage',arguments:[]}
  ]:[]});
  if(msg.method==='prompts/get'){
    if(!canonicalOwner(principal,env))return err(id,-32003,'Canonical ATAX owner required');
    if(params.name==='atax-introduction')return ok(id,{description:ATAX_INTRO_DOCUMENTATION.title,messages:[{role:'user',content:{type:'text',text:JSON.stringify(ATAX_INTRO_DOCUMENTATION)}}]});
    if(params.name==='atax-system-prompt')return ok(id,{description:'ATAX MCP Client System Instructions',messages:[{role:'user',content:{type:'text',text:buildClientSystemPrompt({format:'full'}).systemPrompt}}]});
    if(params.name==='atax-theme-pack')return ok(id,{description:THEME_PACK_GUIDE.title,messages:[{role:'user',content:{type:'text',text:JSON.stringify(THEME_PACK_GUIDE)}}]});
    if(params.name!=='atax-github-workflow')return err(id,-32602,'Unknown prompt');
    return ok(id,{description:githubGuide.title,messages:[{role:'user',content:{type:'text',text:JSON.stringify(githubGuide)}}]});
  }
  return err(id,-32601,'Method not found');
}
const DEFAULT_FETCHER=(u,i)=>fetch(u,i);

/**
 * Gemini and some other stateless MCP transports omit both session headers.
 * Bind those calls to a deterministic, opaque identity derived only from the
 * verified OAuth subject and authorized client ID. The DB still keys the
 * binding by owner_subject + session_id, so different principals/clients
 * cannot share a Working Brain selection. A real transport session header
 * always takes precedence and remains independently isolated.
 */
async function resolveMcpSessionId(req, principal) {
  const headerSessionId = String(
    req.headers.get('mcp-session-id') || req.headers.get('x-atax-client-id') || ''
  ).trim().slice(0, 160);
  if (headerSessionId) return headerSessionId;

  const subject = typeof principal?.id === 'string' ? principal.id.trim() : '';
  const clientId = typeof principal?.clientId === 'string' ? principal.clientId.trim() : '';
  if (!subject || !clientId) return null;

  const digest = await crypto.subtle.digest(
    'SHA-256',
    encoder.encode(`atax-oauth-client-session-v1\\0${subject}\\0${clientId}`)
  );
  const hex = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
  return `oauth-client-${hex}`;
}

export function createHandler(fetcher=DEFAULT_FETCHER,configLoader=loadMcpRuntimeConfig){
  const jwksCache=new Map();
  async function dispatch(req,env={},ctx=null){
    const url=new URL(req.url);
    if(url.pathname==='/health'&&req.method==='GET')return json({service:'atax-mcp',status:'ok',protocol:PROTOCOL,databaseTransport:env.ATAX_DB&&typeof env.ATAX_DB.prepare==='function'?'cloudflare-d1':'supabase-data-api'});
    // Claude/Gemini connector discovery: HEAD /mcp -> 200 (server reachability probe)
    if(url.pathname==='/mcp'&&req.method==='HEAD')return new Response(null,{status:200,headers:{...safeHeaders,'allow':'POST, GET, HEAD, OPTIONS'}});
    if((url.pathname==='/.well-known/oauth-protected-resource'||url.pathname==='/.well-known/oauth-protected-resource/mcp')&&(req.method==='GET'||req.method==='HEAD')){
      const resource=new URL('/mcp',req.url).toString();
      const server=String(env.MCP_AUTH_AUTHORIZATION_SERVER||env.MCP_AUTH_ISSUER||'').trim();
      const metadata={
        resource,
        authorization_servers:server?[server]:[],
        bearer_methods_supported:['header'],
        scopes_supported:['openid','profile','email','offline_access'],
        resource_documentation:new URL('/health',req.url).toString(),
      };
      if(server){
        try{
          const issuerUrl=new URL(server);
          if(issuerUrl.protocol==='https:'){
            const basePath=issuerUrl.pathname.replace(/\/+$/,'');
            metadata.registration_endpoint=new URL(`${basePath}/oauth/clients/register`,issuerUrl.origin).toString();
          }
        }catch{/* invalid server URL — omit registration_endpoint */}
      }
      if(req.method==='HEAD')return new Response(null,{status:200,headers:safeHeaders});
      return json(metadata);
    }
    if((url.pathname==='/.well-known/oauth-authorization-server'||url.pathname==='/.well-known/oauth-authorization-server/mcp'||url.pathname==='/.well-known/openid-configuration')&&(req.method==='GET'||req.method==='HEAD')){
      const server=String(env.MCP_AUTH_AUTHORIZATION_SERVER||env.MCP_AUTH_ISSUER||'').trim();
      if(!server)return json({error:'Authorization server not configured'},404);
      if(req.method==='HEAD')return new Response(null,{status:200,headers:safeHeaders});
      try{
        const issuerUrl=new URL(server);
        if(issuerUrl.protocol!=='https:')return json({error:'Authorization server must be HTTPS'},400);
        const basePath=issuerUrl.pathname.replace(/\/+$/,'');
        const candidates=[
          new URL(`${basePath}/.well-known/openid-configuration`,issuerUrl.origin).toString(),
          ...(basePath?[
            new URL(`${basePath}/.well-known/oauth-authorization-server`,issuerUrl.origin).toString(),
            new URL('/.well-known/openid-configuration',issuerUrl.origin).toString(),
          ]:[]),
        ];
        for(const discoveryUrl of candidates){
          try{
            const disc=await fetcher(discoveryUrl,{redirect:'follow',headers:{accept:'application/json'}});
            if(disc.ok){
              const data=await disc.json();
              return json(data);
            }
          }catch{/* try next discovery URL candidate */}
        }
        return json({error:'Authorization server discovery unavailable'},502);
      }catch{return json({error:'Authorization server discovery failed'},502);}
    }
    if(url.pathname==='/api/remote'||url.pathname.startsWith('/api/remote/')||url.pathname==='/api/local-workers'||url.pathname.startsWith('/api/local-workers/')){
      return handleLocalWorkerRequest(req,{...env,...(env.ATAX_DEPLOYMENT_ID?{ATAX_DEPLOYMENT_ID:env.ATAX_DEPLOYMENT_ID}:{}),...(env.__peerDispatchSecret?{__peerDispatchSecret:env.__peerDispatchSecret}:{}),__workflowService:capabilityWorkflowService,...(ctx?{__executionCtx:ctx}:{})},fetcher,authenticate,jwksCache);
    }
    if(url.pathname==='/socket'){
      if(req.method==='OPTIONS')return new Response(null,{status:204,headers:{...safeHeaders,allow:'POST, OPTIONS'}});
      if(!allowedOrigin(req,env))return json({error:'Origin forbidden'},403);
      const socketWorker=createConfiguredSocketWorker(env,fetcher);
      return socketWorker.fetch(req);
    }
    if(url.pathname!=='/mcp')return json({error:'Not found'},404);
    if(!allowedOrigin(req,env))return json({error:'Origin forbidden'},403);
    if(req.method==='OPTIONS')return new Response(null,{status:204,headers:{...safeHeaders,allow:'POST, GET, HEAD, OPTIONS'}});
    if(!['POST','GET','DELETE'].includes(req.method))return json({error:'Method not allowed'},405,{allow:'POST, GET, HEAD'});
    if(!env.__ledgerDb||!(env.MCP_SHARED_TOKEN_SHA256||env.MCP_AUTH_JWKS_URL||env.ATAX_PROXY_SHARED_TOKEN))return json({error:'ATAX MCP not configured'},503);
    let principal;try{principal=await authenticate(req,env,fetcher,jwksCache);}catch(e){console.error('[mcp:auth:exception]',e instanceof Error?e.message:String(e));return json({error:'Authentication unavailable'},503);}
    if(!principal)return json({error:'Unauthorized'},401,{'www-authenticate':'Bearer resource_metadata="'+new URL('/.well-known/oauth-protected-resource/mcp',req.url).toString()+'"'});
    if(req.method==='GET')return json({error:'Stateless MCP endpoint does not support standalone SSE'},405,{allow:'POST'});
    if(req.method==='DELETE')return json({error:'No sessions to terminate'},405,{allow:'POST'});
    if(!req.headers.get('content-type')?.toLowerCase().startsWith('application/json'))return json({error:'Content-Type must be application/json'},415);
    const length=Number(req.headers.get('content-length')||0);if(length>MAX_BODY_BYTES)return json({error:'Request too large'},413);
    let body;try{const source=await req.text();if(encoder.encode(source).length>MAX_BODY_BYTES)return json({error:'Request too large'},413);body=JSON.parse(source);}catch{return json(err(null,-32700,'Parse error'),400);}
    if(Array.isArray(body)&&body.length===0)return json(err(null,-32600,'Empty JSON-RPC batch'),400);
    const batch=Array.isArray(body)?body:[body];if(batch.length>30)return json(err(null,-32600,'Too many batch requests'),400);
    const sessionId=await resolveMcpSessionId(req,principal);
    env.__mcpRouteRpc=routeRpc;
    const results=[];for(const msg of batch){try{const reply=await routeRpc(msg,principal,env,fetcher,ctx,{sessionId});if(reply!==undefined)results.push(reply);}catch(rpcErr){const msgErr=rpcErr instanceof Error?rpcErr.message:String(rpcErr||'Internal MCP error');results.push(err(msg?.id??null,-32603,scrubSecrets(msgErr,env).slice(0,500)));}}
    if(!results.length)return new Response(null,{status:202,headers:safeHeaders});
    return json(Array.isArray(body)?results:results[0]);
  }
  return async (req,bootstrapEnv={},ctx=null)=>{
    const path=new URL(req.url).pathname;
    let env={};
    if(path==='/mcp'||path==='/socket'||path==='/api/local-workers'||path.startsWith('/api/local-workers/')||path==='/api/remote'||path.startsWith('/api/remote/')||path==='/.well-known/oauth-protected-resource'||
       path==='/.well-known/oauth-protected-resource/mcp'||path==='/.well-known/oauth-authorization-server'||
       path==='/.well-known/oauth-authorization-server/mcp'||path==='/.well-known/openid-configuration'){
      try{
        env=await configLoader(bootstrapEnv);
        for(const hook of ['__spawnAndRoamAgents','__executeTaskWorkflow','__isSettingsSessionAuthenticated','__handoffExecuteImmediate','__handoffPeriodicAttend','__handoffEnqueueTrigger','__handoffGetStatus','__getBrowserControlPlane','__dispatchFerna','__dispatchTerra','__persistBrainState','__hydrateBrainState']){
          if(typeof bootstrapEnv?.[hook]==='function')env[hook]=bootstrapEnv[hook];
        }
        if(bootstrapEnv?.__ataxAgentBridge&&typeof bootstrapEnv.__ataxAgentBridge==='object')env.__ataxAgentBridge=bootstrapEnv.__ataxAgentBridge;
        if(bootstrapEnv?.AI&&typeof bootstrapEnv.AI.run==='function')env.AI=bootstrapEnv.AI;
        if(typeof bootstrapEnv?.__appOrigin==='string'&&bootstrapEnv.__appOrigin)env.__appOrigin=bootstrapEnv.__appOrigin;
      }
      catch(err){console.error('[worker:configLoader]', err);return json({error:'ATAX MCP not configured'},503);}
    }
    const peerDispatchSecret=String(bootstrapEnv?.ATAX_SUPABASE_SECRET_KEY||bootstrapEnv?.SUPABASE_SERVICE_ROLE_KEY||env?.ATAX_SUPABASE_SECRET_KEY||env?.SUPABASE_SERVICE_ROLE_KEY||'').trim();
    const reqEnv=((bootstrapEnv?.ATAX_DEPLOYMENT_ID&&!env.ATAX_DEPLOYMENT_ID)||(ctx&&!env.__executionCtx)||(peerDispatchSecret&&!env.__peerDispatchSecret))
      ? new Proxy(env,{get(t,k,r){if(k==='ATAX_DEPLOYMENT_ID'&&bootstrapEnv?.ATAX_DEPLOYMENT_ID&&!t.ATAX_DEPLOYMENT_ID)return bootstrapEnv.ATAX_DEPLOYMENT_ID;if(k==='__executionCtx'&&ctx&&!t.__executionCtx)return ctx;if(k==='__peerDispatchSecret'&&peerDispatchSecret&&!t.__peerDispatchSecret)return peerDispatchSecret;return Reflect.get(t,k,r);}})
      : env;
    const response=await dispatch(req,reqEnv,ctx);
    console.log('[mcp:req]',req.method,path,response.status);
    const origin=req.headers.get('origin');
    if(!origin||!allowedOrigin(req,env))return response;
    const headers=new Headers(response.headers);
    headers.set('Access-Control-Allow-Origin',origin);
    headers.set('Access-Control-Allow-Methods','POST, GET, OPTIONS');
    headers.set('Access-Control-Allow-Headers','Authorization, Content-Type, Mcp-Protocol-Version, Mcp-Session-Id, X-Atax-Client-Id');
    headers.set('Access-Control-Max-Age','600');
    headers.set('Vary','Origin');
    return new Response(response.body,{status:response.status,headers});
  };
}
export { routeRpc, authenticate, TOOLS, byName };
export default {fetch:createHandler()};
