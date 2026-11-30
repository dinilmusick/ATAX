# ATAX — CURRENT IMPLEMENTATION PLAN
## Unified Provider/Account/Capability Registry + Capacity Gravity + Repository Backup + FMRL CI/CD Router

Status: canonical implementation plan
Target branch: main
Supersedes: historical implementation plans; do not create parallel dated implementation-plan documents
Execution model: external transient agents; ATAX = control plane/state/tool source only

## 0. SOURCE OF TRUTH / DOCUMENTATION CLEANUP
- Canonical durable state: Supabase.
- Canonical implementation plan: this file at repository root.
- Before implementation: inventory repository docs containing obsolete implementation plans, completed phase plans, superseded architecture decisions, or duplicate provider/FMRL designs.
- Delete stale/superseded plan documents after confirming no current README/agent-contract dependency.
- Do not delete normative architecture/security/contract docs merely because they are old; update them when their behavior is still authoritative but wording is stale.
- No duplicate “current plan” files.
- Root README/AGENTS references must not point to deleted plans.
- Current source code + canonical state > historical plans.
- This plan must be committed to main before downstream implementation begins.

## 1. TARGET ARCHITECTURE
Provider
  -> Account[]
      -> Capability[]
          -> contract/spec
          -> availability
          -> quota
          -> consumption
          -> remaining
          -> reset_at
          -> limits
          -> features
          -> execution environments
          -> credential/account identity
          -> routing_weight

Capability is the routing primitive; provider category is not.

Canonical capability classes:
- repository
- backup/mirror
- ci_cd
- compute
- deploy
- functions
- containers
- vm
- cloud_shell
- storage
- artifacts/packages
- usage
- other provider-specific capabilities only when contractually necessary

Rules:
- One provider may expose multiple capabilities.
- One account may expose multiple capabilities.
- Capability eligibility MUST be evaluated before weight.
- Ineligible capability => routing weight = 0.
- Weight MUST be capability-specific, not merely account-global.
- Provider/account identity MUST be independent from repository backup policy and execution routing.
- Existing provider aliases, credentials, ownership and account records MUST survive migration unchanged.
- No capability may silently assume another capability exists.

## 2. PROVIDER CAPABILITY SPECIFICATIONS
Create canonical provider manifests/contracts; each must declare:
- provider_id
- account_type(s)
- authentication method
- capabilities
- repository model
- source integrations
- CI/CD execution model
- compute/runtime environments
- OS/runtime/resource classes
- concurrency
- quota unit
- quota scope
- quota reset semantics
- usage API/source
- artifact/storage behavior
- deployment targets
- network/storage limits
- timeout/job limits
- required billing/payment state
- public/private restrictions
- credential scopes
- unsupported operations
- account health/probe
- usage freshness timestamp
- routing policy constraints

Initial providers:
GitHub:
  repository=yes; ci_cd=Actions; deploy/integration capability where applicable.
  Private Actions usage consumes included account/organization compute; public standard runners are free.
GitLab:
  repository=yes; ci_cd=yes.
  Free GitLab.com: 400 compute-min/month; 10 GiB storage.
  External-repository CI integration exists but is Premium/Ultimate; it imports/mirrors the external repo into a lightweight GitLab project.
  Shared-runner minutes are quota-metered; own runners are outside shared-runner quota.
CircleCI:
  repository=no; ci_cd=yes.
  Free: 30,000 credits/month; no credit card; advertised up to 6,000 build minutes with small Docker resource class.
  Credits are the canonical routing unit; minute equivalence is resource-class dependent.
  Integrates with GitHub/GitLab/Bitbucket; does not become repository source of truth.
Azure DevOps:
  repository=yes (Azure Repos); ci_cd=yes (Azure Pipelines); artifacts=yes.
  Free tier: one Microsoft-hosted parallel job, up to 1,800 min/month / 30 h, with valid Azure subscription billing setup; one self-hosted parallel job.
Bitbucket:
  repository=yes; ci_cd=yes (Pipelines).
  Free: 50 build min/month, up to 5 users; 1 GiB storage.
Cloudflare:
  repository=no; compute/deploy/functions/containers as actually supported by account/plan; usage contract must be capability-specific.
Vercel:
  repository=no; deploy/build/compute capability; Git integrations; usage contract must be capability-specific.
Render:
  repository=no; deploy/compute/containers/jobs as actually supported by account/plan; GitHub/GitLab source integrations.
Google Cloud:
  repository/storage/build/deploy/compute/functions/containers/cloud_shell capabilities only where account and API/service state permit.
  Cloud Shell: 50 h/week, resets every 7 days; 5 GiB persistent $HOME.
Fly.io:
  deploy/compute/containers capabilities where account supports them.
Northflank:
  deploy/compute/containers capabilities where account supports them.
Additional providers may be added through the same manifest contract; never add provider-specific top-level architecture.

## 3. ACCOUNT MODEL / MULTI-ACCOUNT
Support multiple accounts per provider:
GitHub[...]
GitLab[...]
AzureDevOps[...]
CircleCI[...]
Bitbucket[...]
etc.

Each account:
- stable internal account_id
- provider_id
- owner/user/org identity
- alias
- credential reference (never raw credential in API/UI result)
- capability set
- capability health
- usage snapshot
- routing state
- policy constraints

Requirements:
- account CRUD through canonical credential broker/Vault path.
- account probes independently verify identity and capability reachability.
- no global singleton provider identity assumptions.
- all GitHub/FMRL operations carry selected account alias when >1 account is configured.
- selected account identity must be independently resolved from authenticated provider identity.
- prevent cross-account credential use.
- preserve existing GitHub/Cloudflare/Neon/Supabase/Vercel/compute account aliases.

## 4. USAGE / CAPACITY MODEL
For each account+capability:
remaining = quota - consumed, subject to provider-specific accounting.
Where provider uses credits/resources rather than minutes, preserve native units.

Store:
- quota_total
- quota_used
- quota_remaining
- unit
- reset_at
- observed_at
- source
- confidence/freshness
- hard_limit / soft_limit
- concurrency_remaining where available
- health state

Never convert native quota to minutes as canonical storage.
Conversions may be derived for display only.

Freshness:
- stale usage data cannot be treated as exact current capacity.
- routing must account for probe/usage freshness.
- usage fetch failures degrade eligibility/weight according to provider policy; never fabricate remaining capacity.

## 5. GRAVITY ROUTER
For request R and capability C:
1. enumerate configured accounts.
2. resolve required capability contract.
3. reject accounts lacking capability/required feature/runtime.
4. reject unhealthy/unauthorized/incompatible accounts.
5. reject accounts violating repository visibility, secret, region, OS, runtime, concurrency, timeout or policy constraints.
6. fetch/refresh usage when stale or required.
7. compute capability-specific routing weight.
8. choose highest eligible weight, with deterministic tie-break.
9. reserve/record expected consumption if provider supports reservation.
10. execute.
11. record actual consumption/result.
12. refresh usage and recompute weight.

Conceptual weight:
eligible ? f(remaining_capacity, freshness, health, fit, policy, reliability) : 0

Do not make raw remaining quota the only factor.
Do not route to a provider merely because it has more quota if the job is a poor capability fit.

Weight behavior:
- more remaining usable capacity => higher weight.
- consumption => lower weight.
- reset => weight increases after refreshed quota.
- exhausted quota => weight 0.
- stale/unknown usage => bounded/degraded weight, not invented value.
- provider failure => capability health penalty or temporary ineligibility.
- account-specific policy can override normal gravity.
- user-required provider/account can bypass automatic gravity only when explicitly requested.

## 6. REPOSITORY BACKUP / MIRRORING
Separate from CI/CD routing.

Backup policy:
source repository
  -> 0..N destination accounts/repos

Support:
- explicit repo selection
- destination provider/account selection
- one-to-many backups
- scheduled/manual sync policy where supported by existing ATAX architecture
- branch/tag/ref policy
- visibility policy
- LFS/artifact policy
- conflict/reconciliation policy
- verification of destination state

Canonical source remains explicit; backup copies MUST NOT become accidental execution source.

Repository providers:
- GitHub: native repository storage.
- GitLab: native repository storage.
- Azure DevOps: Azure Repos native repository storage.
- Bitbucket: native repository storage.
- CircleCI: NOT repository storage; CI-only integration.
- Cloudflare/Vercel/Render: NOT repository source-of-truth stores; use source integrations.
- Google Cloud: repository capability only through the selected Google source-control/build product; do not label generic Cloud Shell as repository storage.

## 7. CI/CD ROUTER / FMRL
Preferred execution order:
A. local agent container/runtime when sufficient and authorized.
B. eligible external CI provider with available quota/capability.
C. GitHub Actions when eligible and policy permits.
D. temporary public FMRL GitHub repository as LAST RESORT for remote CI/private-target execution.

External CI candidates:
- CircleCI
- Azure Pipelines
- GitLab CI
- Bitbucket Pipelines
- GitHub Actions
- future providers through capability manifests

FMRL:
- disposable only; FMRL-prefixed public repository.
- one-job bridge.
- private target source exists only inside transient runner.
- never push/cache/artifact/private-source into public FMRL repo.
- delete FMRL on success AND failure.
- independently verify 404 after deletion.
- cleanup failure = blocker.
- never use ATAX repository Actions as target runner.
- never fall back to private GitHub Actions merely because external CI is unavailable if FMRL is required.
- preserve current ATAX FMRL security boundary.

External CI selection:
- external provider MUST be evaluated before FMRL.
- if external provider can execute target directly/integrated source and has positive eligible weight, use it.
- do not create temporary public GitHub repo when an eligible external provider is available.
- if provider requires a lightweight mirrored project, create/manage only that provider-side project as required by its contract; do not create a second canonical repo.
- GitLab external-repo CI requires Premium/Ultimate; Free GitLab must use native GitLab repo CI or another eligible mechanism.
- CircleCI attaches to source repositories; CircleCI is execution provider, not repository store.
- Azure Pipelines can use Azure Repos or configured external sources; account capability must declare exact source mode.
- all dispatch/status calls must use the same selected provider account.
- CI result evidence must include provider/account/capability/run identifier and current status.

## 8. COMPUTE ROUTER
Use same capability router for:
- Cloud Shell
- GitHub Actions runners where allowed
- CircleCI runners
- GitLab runners
- Azure Pipelines agents
- Cloudflare compute
- Render/Fly/Northflank compute
- Google Cloud compute/services
- other future compute providers

Compute request contract MUST include:
runtime, OS, architecture, CPU, memory, disk, network, timeout, persistence requirement, secrets requirement, repository/source requirement, artifacts, concurrency and security constraints.

Capability spec determines whether provider can satisfy request.
Gravity chooses among eligible accounts.
Compute execution MUST record estimated + actual usage.

## 9. MCP / AGENT SURFACE
Expose the same unified model through MCP:
- provider list
- account list
- capability list
- capability specification
- usage/capacity
- routing eligibility
- routing decision/explanation
- repository backup policy/status
- CI/CD run/inspect
- compute request/run/inspect
- account health/probe

Agent-visible response must expose:
provider, account alias, capability, eligibility, remaining native quota, reset, weight, reason selected/rejected, execution id, evidence.

Never expose credentials.

## 10. UI
Replace separate conceptual silos such as “Compute Accounts” vs “Deployment Accounts” with unified:
Providers → Accounts → Capabilities.

Account tile:
- provider
- alias
- identity
- capability badges
- health
- usage/remaining per capability
- reset
- routing weight
- last probe
- actions

Capability detail:
- exact provider feature contract
- supported runtimes/resources
- limits
- quota/usage
- source/repository integration
- routing eligibility
- recent executions

Repository backup UI:
- independent policy editor
- source repo
- destination accounts/repos
- sync status
- last verified state

CI/compute UI:
- requested capability
- selected account
- weight/reason
- live usage
- run status/evidence

## 11. MIGRATION
1. Inventory current provider account schema/UI/API/MCP.
2. Map existing provider records to unified ProviderAccount.
3. Map existing compute/deployment/usage records to capabilities.
4. Preserve IDs, aliases, credentials, ownership and existing account configuration.
5. Add capability rows/manifests without destructive migration.
6. Backfill existing usage into native units where available.
7. Keep compatibility adapters for old API names during migration.
8. Update consumers.
9. Remove obsolete category-specific assumptions only after compatibility verification.
10. Independent DB/API/UI verification.
11. Remove compatibility code only after all references are migrated.

## 12. DOCUMENTATION RECONCILIATION
Update, do not duplicate:
- README.md
- AGENTS.md
- AGENT_INSTRUCTIONS.md
- docs/architecture.md
- docs/compute-request.md
- docs/connection-modes.md
- relevant provider/account/MCP/FMRL docs
- skills/contracts that currently describe old provider categories

Remove:
- superseded implementation plans
- completed phase plans
- contradictory temporary architecture documents
- stale references to ATAX-native execution
- stale “single GitHub account” assumptions
- stale “FMRL is the default CI” assumptions once external routing is implemented

Do not remove normative security/ledger contracts without replacing them with an equivalent current contract.

## 13. TEST / ACCEPTANCE
Provider manifest tests:
- every provider declares capabilities.
- unsupported capability cannot route.
- native quota unit preserved.
- usage freshness enforced.
- reset handled.
- account identity verified.

Gravity tests:
- higher remaining eligible capacity wins.
- exhausted account weight=0.
- incompatible account weight=0.
- stale usage cannot fabricate capacity.
- consumption lowers weight.
- reset raises weight after refresh.
- health failure removes/penalizes account.
- deterministic tie-break.

Multi-account tests:
- account A credential never used for B.
- explicit account selection works.
- ambiguous multi-account request requires/derives account safely.
- provider identity matches selected account.
- existing aliases remain functional.

Backup tests:
- one source -> multiple destinations.
- backup independent of CI selection.
- conflicts follow policy.
- source remains canonical.
- destination verification succeeds.

CI tests:
- CircleCI uses source repo integration, not fabricated repository storage.
- GitLab Free does not claim external-repo CI capability.
- GitLab Premium/Ultimate external-repo mode modeled as mirror/lightweight project.
- Azure Repos + Pipelines capabilities independent but composable.
- Bitbucket repository + Pipelines capabilities.
- GitHub repository + Actions capabilities.
- external CI selected before FMRL when eligible.
- FMRL only selected when no eligible preferred remote CI path.
- FMRL cleanup independently verified.

Compute tests:
- Cloud Shell contract: 50 h/week, 5 GiB persistent HOME.
- provider-specific resource/runtime restrictions enforced.
- usage accounting is native-unit based.

Security:
- no credentials in responses/logs/public repos.
- private target source never enters public FMRL git history/artifacts/cache.
- account isolation.
- repository visibility policy.
- independent verification required for terminal claims.

## 14. EXECUTION ORDER
1. documentation inventory/reconciliation; delete stale implementation plans.
2. commit this canonical root plan to main.
3. provider/capability schema + manifests.
4. account migration/backward compatibility.
5. usage/capacity adapters.
6. gravity router.
7. repository backup policy/service.
8. CI/CD adapters + FMRL last-resort routing.
9. compute adapters.
10. MCP exposure.
11. unified UI.
12. end-to-end tests + provider probes.
13. independent verification.
14. update canonical docs and finalize.

## 15. NON-NEGOTIABLES
- Supabase remains canonical durable state.
- ATAX never spawns/schedules/hosts agents.
- ATAX never becomes target checkout/runner.
- no credentials in public commits.
- no private target source in public FMRL repository/history/artifacts.
- capability eligibility precedes gravity.
- native quota units are authoritative.
- repository backup is independent from CI/CD routing.
- external CI precedes disposable FMRL.
- FMRL deletion is mandatory and independently verified.
- existing accounts/aliases/credentials must not be lost.
- all terminal implementation claims require independent verification.


## Graph workspace execution projection

The graph workspace must visualize real execution state from the canonical durable execution/event ledger. It must not invent a parallel activity/reporting channel.

### Active context projection

When an Agent Task actually reads or uses a context node, the corresponding context node may receive a subtle low-saturation glow while that execution event is current. The visual state is derived from persisted execution events and changes as the active execution target changes.

### Active capability projection

When an Agent Task actually invokes a capability, the corresponding capability UI receives the same subtle active-use treatment. Browser automation is treated identically: the browser capability is highlighted when the agent is actively using its task-scoped browser environment.

### Execution log

The Task workspace includes a small structured execution log projected from the existing durable event ledger. It records real execution events such as context reads, capability invocation, environment/browser actions, state transitions, heartbeat/report updates, evidence production, and verification events. The log is not a second reporting store and must not synthesize activity that has no persisted source event.

### Activity state

Task activity is projected from durable execution state:

- idle: neutral gray;
- human active: pastel blue + small running/processing animation;
- agent active: pastel green + the same animation;
- both active: pastel purple + the same animation;
- blocked/error: red, independently of actor identity.

Activity propagates upward from active descendant Tasks to their containing Goal and Vision for visualization only. Parent nodes do not acquire execution claims merely to display descendant activity.

The same activity vocabulary is used in the Active Sockets surface. Animation is a projection of actual durable execution state, not cosmetic-only state.

### Agent heartbeat

The Agent Task heartbeat Sticky Note remains a projection of the canonical persisted heartbeat/report event. The latest heartbeat is visible in the workspace, while historical heartbeat events remain in the execution ledger.

### Browser execution boundary

Browser access remains a capability. Human and Agent Tasks use separately instantiated task-scoped browser capabilities/environments. No browser session, cookie/storage state, or browser identity is shared between human and agent execution.

### Implemented modules

- `src/utils/executionProjection.ts`: canonical activity state vocabulary (`idle`, `human_active`, `agent_active`, `both_active`, `blocked_error`), `Task -> Goal -> Vision` upward propagation, `public.task_events` projection, typed port compatibility, and `Eval` pass/fail gating.
- `src/components/TaskWorkspace.tsx`: unified Task Workspace for both Human and Agent Tasks.
- `src/components/ObjectEvalNodes.tsx`: `ObjectVariableNode` (`Get`/`Set`) and `EvalFlowNode` (`source-in`/`expected-in` -> `gated-out`).
- `server/supabaseSubstrate.ts` & `server.ts`: durable `task_events` & `heartbeat_context` projection and `GET /api/substrate/tasks/:taskId/workspace`.
