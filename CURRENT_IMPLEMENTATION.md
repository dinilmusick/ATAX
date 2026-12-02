# ATAX — CURRENT IMPLEMENTATION

Status: canonical implementation plan
Target branch: main
Purpose: define and scaffold the unified Capability / Service / Account / Code model plus the canonical WorkSocket, decomposition, intelligence-routing and transient-agent hydration contracts.
Execution model: external transient agents; ATAX is the durable control plane, state, orchestration, and tool surface. ATAX does not spawn, schedule, or become the target runtime.

## 0. SOURCE OF TRUTH

- Supabase is the canonical durable state.
- This file is the canonical implementation plan.
- Current source code and canonical durable state override historical plans.
- Do not create parallel “current implementation” or dated implementation-plan documents.
- Remove superseded planning documents only after checking references and preserving any still-normative security/contracts.
- All implementation work must preserve existing account aliases, credentials, ownership, ledger contracts, and security boundaries unless a migration explicitly changes them.

## 1. CORE ONTOLOGY

ATAX has four primary Capability contents:

```
CAPABILITY
├── SKILLS
│   └── skill files
├── SERVICES
│   ├── API
│   └── MCP
└── CODE
    ├── SCRIPTS
    └── REPOSITORIES
```

### Capability

A Capability is the top-level ATAX concept describing something an agent/workflow can use to accomplish work.

A Capability may contain:
- skills and skill files;
- services;
- executable code;
- repository-backed code;
- execution/environment requirements;
- composition metadata.

Capability remains canonical ATAX terminology. Do not rename the ATAX concept to “feature”.

### Skill

A Skill is reusable knowledge/instruction material associated with a Capability.

A Skill may contain one or more skill files. Skill files are declarative assets and are not themselves execution environments.

### Service

A Service describes an interface through which functionality is provided.

Service types are exactly:
- `api`
- `mcp`

MCP is a Service type, not a separate top-level ATAX category.

A Service may define:
- operations/endpoints;
- request/response schemas;
- tools/resources/prompts for MCP;
- runtime/integration requirements;
- supported features;
- linked Accounts;
- health/probe behavior.

### Account

An Account is an authenticated/configured instance of a Service/provider.

```
Service = what the interface provides
Account = authorized instance through which it is accessed
```

Accounts may hold:
- provider/service identity;
- credential reference;
- authorization state;
- usage/quota;
- limits;
- health;
- routing state;
- provider-specific metadata.

Credentials must never be exposed in agent-visible responses, logs, public repositories, or ordinary UI state.

## 2. CODE MODEL

Code is a first-class Capability content type.

```
CODE
├── SCRIPTS
└── REPOSITORIES
```

### Scripts

A Script is standalone executable source code.

Canonical Script fields include:
- script_id;
- name;
- source;
- language;
- runtime;
- entrypoint;
- dependencies;
- environment requirements;
- target environments;
- execution constraints;
- inputs/outputs;
- exposed metadata.

ATAX MCP is not required to execute every language/runtime itself.

A Script MUST declare one or more acceptable target environments.

Example:

```
Script
  language: python
  runtime: python >= 3.12
  target_environments:
    1. Python Runtime
    2. Cloud Run
    3. Cloud Shell
```

Target environments are ordered fallback candidates, not accounts.

### Target environments

A target environment describes runtime requirements for executing code.

A target environment may specify:
- runtime/language;
- runtime version/range;
- operating system;
- architecture;
- CPU;
- memory;
- disk;
- network;
- persistence;
- timeout;
- dependency/install requirements;
- secrets requirements;
- artifact requirements;
- supported Service references.

Environment compatibility MUST be evaluated before Account gravity.

### Repository code

A Repository is stored code that can be materialized into an execution environment.

Repository metadata includes:
- repository_id;
- source/origin URL;
- provider;
- account reference;
- canonical revision;
- branch/tag policy;
- stored source asset reference;
- synchronization metadata;
- exposed operations/functions/endpoints;
- execution requirements.

The repository URL is metadata for source synchronization. Repository source must also be stored as a backend asset so execution does not depend on the external repository being continuously reachable.

Large repository contents should use object/blob storage; Supabase remains canonical metadata/state.

Repositories may expose callable operations/functions. ATAX may materialize the repository into a compatible execution environment and invoke those operations according to their contract.

## 3. SERVICE / ACCOUNT / ENVIRONMENT RELATIONSHIP

Execution and external access use the following model:

```
Capability
  ↓
Service
  ↓
Account
```

Code execution additionally uses:

```
Code
  ↓
Target Environment
  ↓
compatible Service
  ↓
eligible Account
  ↓
execution
```

The same Service/Account model supports:
- APIs;
- MCP servers;
- language runtimes;
- Cloud Shell;
- CI runners;
- container environments;
- VM environments;
- serverless runtimes;
- other execution providers.

An MCP server may require an Account/credential just like an API service. MCP therefore MUST NOT be modeled as credential-free by default.

## 4. WORKFLOWS

Workflows compose Capabilities.

```
WORKFLOW
  ↓
CAPABILITY A
  ↓
CAPABILITY B
  ↓
CAPABILITY C
```

A workflow may:
- invoke a Skill;
- call a Service;
- invoke MCP tools;
- execute a Script;
- materialize and execute Repository code;
- pass outputs between capabilities;
- branch/merge/fan-out via `multi_in_single_out`, `single_in_multi_out`, and `fan_out` logic nodes;
- spawn connected Capability, aspect sub-nodes, branching, or Context Sticky Note nodes when dragging a wire from any handle onto empty canvas;
- select fallback execution environments;
- record evidence/results.

Capability composition is the orchestration boundary. Provider-specific routing must remain below this layer.

## 4A. CANONICAL WORKSOCKET / DECOMPOSITION / INTELLIGENCE MODEL\n\nWork is represented by one WorkSocket lifecycle. Socket kinds are exactly:\n- system\n- subsystem\n- vision\n- goal\n- task\n\nThere is **no Target layer** in the canonical WorkSocket hierarchy.\n\nThe decomposition contract is:\n\nVision\n  ↓ decomposition/strategy work\nGoal Flow\n  ├─ sequence\n  ├─ parallel\n  ├─ join\n  └─ conditional\n       ↓\nGoal\n  ↓ decomposition work\nTask Flow\n  ├─ sequence\n  ├─ parallel\n  ├─ join\n  └─ conditional\n       ↓\nTask\n  ↓\nactual implementation/execution work\n\nCreating a Vision therefore includes work to determine the Goal Flow that can achieve it: child Goals, dependencies, inputs, outputs, branching conditions, joins, and execution order. Creating a Goal includes the analogous work of determining its Task Flow. A Task is the execution boundary and does not decompose into child work sockets.\n\nEvery WorkSocket may carry:\n- deadline;\n- priority/status;\n- bounded context;\n- intelligence requirement;\n- capability/tool requirements;\n- inputs/outputs;\n- parent authority;\n- evidence and verification state.\n\n### Intelligence\n\nIntelligence is a model-agnostic suitability signal, never an authorization boundary.\n\nEach inference model has an intelligence profile with:\n- scalar intelligence_score (0–100);\n- dimension scores: reasoning, planning, domain, tool_use, context, execution;\n- supported capabilities;\n- confidence and score version;\n- evidence/calibration metadata.\n\nEach WorkSocket has an intelligence requirement with:\n- minimum score;\n- dimension requirements;\n- dimension weights;\n- required capabilities.\n\nRouting computes suitability first, then combines it with deadline urgency, health and available quota. Authorization, claim ownership, leases, generation and tool scope remain independently enforced.\n\n### Transient internal-agent pacing\n\nExternal callers activate the ATAX MCP surface. Each activation advances a provider/model daily-quota counter. The quota layer calculates an instantiation opportunity gradually across the expected daily call volume rather than creating the full quota at once.\n\nWhen an opportunity is issued:\n1. the external/runtime layer obtains an inference model/account;\n2. the transient agent is hydrated into the canonical ledger with bounded context;\n3. the agent discovers compatible WorkSockets;\n4. the best socket is selected using intelligence suitability and deadline ordering;\n5. normal claim/lease/capability enforcement still applies;\n6. the agent executes externally and records evidence;\n7. the transient instance expires or finalizes and does not become a resident ATAX agent.\n\nATAX stores the durable identity, quota, routing and hydration state; it does not become a resident agent runtime.\n\n### Decomposition contract\n\nCanonical flow edges are sequence, parallel, join, and conditional. A Vision may contain only Goal children; a Goal may contain only Task children; Tasks are execution sockets. Flow inputs/outputs and conditional predicates are persisted as typed JSON contracts and validated before persistence.\n\n### Acceptance invariants\n\n- No Target node is required or introduced by the WorkSocket model.\n- Vision decomposition produces Goal Flow state before Goal execution.\n- Goal decomposition produces Task Flow state before Task execution.\n- Intelligence suitability cannot grant authority.\n- Deadline urgency cannot override intelligence eligibility.\n- Child authority is bounded by the parent.\n- Context exhaustion forces atomization or terminal failure.\n- Transient internal agents are hydrated with bounded context and must still use the canonical claim/lease lifecycle.\n- Daily provider/model quota is paced across caller activations.\n\n## 5. PROVIDER / SERVICE MODEL

Provider is infrastructure/account identity, not the primary ATAX ontology.

Existing provider manifests may continue to describe provider-specific support, but their provider-side capability terminology must be progressively normalized into:
- services;
- service features;
- service operations;
- execution environments;
- accounts.

Do not blindly rename all existing `capabilities` fields to `features`. First determine whether a field represents:
1. an ATAX Capability;
2. a Service;
3. a Service feature/operation;
4. an execution environment;
5. an Account-supported contract.

The current provider catalog is legacy routing infrastructure and must evolve behind the canonical Capability model.

## 6. ENVIRONMENT ROUTING

For a code execution request:

1. Resolve the requested Capability/code object.
2. Resolve its ordered target environments.
3. Evaluate environment compatibility.
4. Resolve Services capable of providing each compatible environment.
5. Resolve configured Accounts for those Services.
6. Reject unauthorized, unhealthy, incompatible, unavailable, or policy-blocked Accounts.
7. Refresh usage when stale or required.
8. Compute account-specific gravity weight.
9. Select the highest eligible candidate with deterministic tie-breaking.
10. Materialize code.
11. Execute in the selected environment.
12. Record estimated and actual usage.
13. Record execution evidence/result.
14. If execution cannot proceed, continue through the declared environment fallback chain where policy permits.

Eligibility ALWAYS precedes weight.

```
ineligible => weight = 0
eligible => weight = f(remaining capacity, freshness, health, fit, policy, reliability)
```

An Account with high quota but incompatible runtime/environment MUST have zero weight.

## 7. GRAVITY / CAPACITY

For every Service/Account/environment combination, retain native provider quota units.

Store:
- quota_total;
- quota_used;
- quota_remaining;
- unit;
- reset_at;
- observed_at;
- source;
- freshness/confidence;
- hard/soft limits;
- concurrency;
- health;
- routing weight.

Do not convert native quota into a fake common unit for canonical storage.

Consumption lowers weight. Reset increases weight after refreshed usage. Unknown/stale capacity must degrade safely rather than invent capacity.

## 8. REPOSITORY BACKUP

Repository backup is independent from execution routing.

```
canonical repository
  → 0..N backup destinations
```

Backup policy must not accidentally determine which provider executes code.

Support:
- source repository;
- destination Accounts/repositories;
- one-to-many destinations;
- branch/ref policy;
- visibility policy;
- synchronization;
- conflict/reconciliation;
- verification.

## 9. CI / REMOTE EXECUTION

Remote CI is an execution environment/service, not repository storage unless the provider explicitly supplies repository hosting.

Preferred execution order:

A. authorized local runtime/container;
B. eligible external execution Service;
C. GitHub Actions where eligible;
D. disposable FMRL GitHub bridge as last resort.

External CI candidates include:
- CircleCI;
- GitLab CI;
- Azure Pipelines;
- Bitbucket Pipelines;
- GitHub Actions;
- future providers through the same Service/Environment contracts.

FMRL remains disposable and retains its existing security boundary:
- private source exists only inside the transient runner;
- never put private source, secrets, target SHA, or private logs into the public bridge;
- delete on success and failure;
- independently verify deletion;
- cleanup failure is a blocker.

## 10. INITIAL PROVIDER SERVICE SURFACE

Provider manifests should progressively expose services such as:

GitHub:
- repository;
- GitHub Actions CI;
- artifacts/packages.

GitLab:
- repository;
- GitLab CI;
- registry/artifacts.

CircleCI:
- CI execution;
- compute/runtime environments;
- artifacts.
- no repository storage.

Azure DevOps:
- Azure Repos;
- Azure Pipelines;
- Azure Artifacts.

Bitbucket:
- repository;
- Pipelines.

Google Cloud:
- Cloud Shell;
- Cloud Run;
- compute;
- functions;
- containers;
- storage/build services where actually configured.

Cloudflare:
- Workers/runtime;
- deployment;
- storage/services where configured.

Vercel:
- deployment/build/runtime services.

Render / Fly.io / Northflank:
- deployment/compute/container services where supported.

The exact service surface must be derived from verified provider contracts and account probes; never fabricate availability from provider names alone.

## 11. TOP-LEVEL IMPLEMENTATION SCAFFOLD

The first implementation stage must introduce canonical domain types without requiring a destructive migration.

Create a canonical Capability model containing:
- Capability;
- Skill;
- Service;
- ServiceType (`api | mcp`);
- AccountReference;
- Code;
- Script;
- Repository;
- TargetEnvironment;
- Workflow reference/composition.

Create code-execution contracts that can express:
- script language/runtime;
- ordered target environments;
- environment compatibility;
- fallback;
- selected Service/Account;
- execution evidence.

Keep the existing provider manifest/routing system operational through compatibility adapters while the new model is introduced.

Do not yet replace all existing provider routing in this scaffolding phase.

## 12. DATABASE / STORAGE DIRECTION

Supabase remains canonical for:
- Capability metadata;
- Skill metadata;
- Service definitions;
- Account references;
- Script metadata;
- Repository metadata;
- target environments;
- workflow definitions;
- execution records;
- routing/evidence state.

Repository/source assets and large code payloads should be stored in object/blob storage with canonical references in Supabase.

Credentials remain in the established credential/Vault path.

Schema migration must be additive first:
- preserve existing IDs;
- preserve existing account aliases;
- add new relationships;
- provide compatibility reads/writes;
- migrate consumers;
- remove obsolete fields only after independent verification.

## 13. MCP / AGENT SURFACE

Expose the canonical model through MCP:
- capabilities;
- skills;
- services;
- service type;
- accounts;
- code;
- scripts;
- repositories;
- target environments;
- workflow composition;
- environment eligibility;
- routing decision;
- execution;
- usage/evidence.

Agent-visible responses may expose:
- provider;
- service;
- account alias;
- capability;
- target environment;
- eligibility;
- native remaining quota;
- reset;
- routing weight;
- reason selected/rejected;
- execution ID;
- evidence.

Never expose credentials.

## 14. UI DIRECTION

The unified model should replace disconnected conceptual silos.

Primary navigation:

```
Capabilities
  ├── Skills
  ├── Services
  │   ├── API
  │   └── MCP
  └── Code
      ├── Scripts
      └── Repositories
```

Account management remains available under Services because Accounts authorize Service access.

Script UI must show:
- language/runtime;
- source;
- dependencies;
- target environments in priority order;
- environment compatibility;
- selected execution Service/Account;
- fallback result;
- execution evidence.

Repository UI must show:
- origin;
- stored source state;
- revision;
- synchronization;
- exposed operations/functions;
- executable environments.

Graph Workspace & Typed I/O UI (`VisionsGoalsGraphView`, `SystemsGraphView`, `WorkflowsView`):
- Dragging a wire from any handle onto empty canvas across all three graphs opens a compatible-spawn context menu (`src/utils/graphSpawn.ts`) that spawns and wires compatible nodes.
- Vision, Goal, Agent Task, and Human Task nodes always expose three structured inputs (`Capabilities`, `Context`, and configured `Typed Input`) and one configured `Typed Output`, validated by `validateVisionsGraphConnection`.
- Vision, Goal, and Task details panels render a **Scoped Variables** tile menu with a `+` variable dialog; variable definitions live inside the owner's encompassed inner graph scope (`visions:vision:<id>`, `visions:goal:<id>`, `visions:task:<id>`) and materialize inside inner graphs as distinct `Get` and `Set` nodes (replacing legacy outer-canvas object variable creation).
- Every encompassed graph dynamically exposes the enclosing parent node's **Typed Input** as a Get-only port (`Get ... Input`) and its **Typed Output** as a Set-only port (`Set ... Output`) in `Node I/O Ports`, allowing child nodes to read parent inputs and set parent outputs across all nesting levels.
- Dragging from a Getter output handle (`get:<type>`) or Setter input handle (`set:<type>`) can spawn connected **Field Break** nodes (`FieldBreakFlowNode`, `src/utils/graphFields.ts`) that split a parent/variable output into single or multiple typed `field-out` handles or assemble multiple typed `field-in` handles back into the Setter input.
- Goal/Task spawn menus separate **Add Agent Task** (cobalt ticket node -> double-click opens `TaskWorkspace`) from **Add Human Task** (amber workbench dossier -> double-click opens `HumanTaskWorkspace`).

## 15. MIGRATION / IMPLEMENTATION ORDER

1. Reconcile this canonical implementation document.
2. Introduce canonical Capability/Skill/Service/Account/Code/Environment domain types.
3. Add Script + TargetEnvironment scaffolding.
4. Add Repository code-asset/exposed-operation scaffolding.
5. Add Service type `api | mcp` and Account linkage.
6. Add workflow Capability composition model.
7. Add additive Supabase schema and compatibility adapters.
8. Normalize provider manifests into Service/Environment contracts.
9. Add environment eligibility.
10. Extend gravity routing to environment + service + account selection.
11. Add code materialization/execution adapters.
12. Add repository synchronization/storage.
13. Add MCP exposure.
14. Add unified UI.
15. Add end-to-end tests and provider probes.
16. Independently verify migration, routing, execution, storage, and security.
17. Remove obsolete compatibility code only after all consumers migrate.

## 16. ACCEPTANCE

Ontology:
- Capability remains the top-level ATAX concept.
- Services contain API and MCP services.
- MCP is not a separate top-level category.
- Services can link to Accounts.
- Code contains Scripts and Repositories.
- Repositories retain origin URL metadata and stored source assets.
- Repositories can expose callable operations/functions.

Scripts:
- Script declares language/runtime.
- Script declares one or more ordered target environments.
- Environment compatibility precedes account gravity.
- Unsupported runtime never routes to an incompatible account.
- Environment fallback works deterministically.
- Execution evidence records selected environment, Service, Account, and result.

Routing:
- Account eligibility precedes weight.
- Remaining native capacity affects weight.
- Consumption lowers weight.
- Reset raises weight after refresh.
- Stale/unknown usage never fabricates capacity.
- Account isolation is preserved.

Workflows:
- Multiple Capabilities can be composed.
- Capability outputs can feed later Capability inputs.
- Service/code/environment selection remains below workflow composition.

Security:
- no credentials in responses/logs/public repositories;
- private code never enters public FMRL history/artifacts;
- account isolation preserved;
- repository visibility policies enforced;
- terminal claims independently verified.

## 17. NON-NEGOTIABLES

- Supabase is canonical durable state.
- ATAX does not spawn, schedule, or host agents.
- ATAX is not the universal code runtime.
- Code execution occurs through compatible target environments.
- Target environments may have ordered fallbacks.
- Capability is the canonical top-level ATAX concept.
- MCP is a Service type.
- Account is an authorized instance of a Service.
- Repository backup is independent from CI routing.
- Eligibility precedes gravity.
- Native quota units remain authoritative.
- Existing accounts/aliases/credentials must survive migration.
- All terminal implementation claims require independent verification.
