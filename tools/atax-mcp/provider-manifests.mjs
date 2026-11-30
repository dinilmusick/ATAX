/** Canonical capability-first provider specifications. Pure ES module shared by MCP, server, and UI. */

export const CANONICAL_CAPABILITIES = Object.freeze([
  'repository',
  'backup_mirror',
  'ci_cd',
  'compute',
  'deploy',
  'functions',
  'containers',
  'vm',
  'cloud_shell',
  'storage',
  'artifacts_packages',
  'usage',
  'inference',
]);

export const CAPABILITY_LABELS = Object.freeze({
  repository: 'Repository',
  backup_mirror: 'Backup / Mirror',
  ci_cd: 'CI / CD',
  compute: 'Compute',
  deploy: 'Deploy',
  functions: 'Functions',
  containers: 'Containers',
  vm: 'Virtual Machines',
  cloud_shell: 'Cloud Shell',
  storage: 'Storage',
  artifacts_packages: 'Artifacts / Packages',
  usage: 'Usage Telemetry',
  inference: 'AI Inference',
});

/** Canonical manifests keyed by provider_id. */
export const PROVIDER_MANIFESTS = Object.freeze({
  github: {
    provider_id: 'github',
    label: 'GitHub',
    account_types: ['personal', 'organization', 'enterprise'],
    auth_method: 'Bearer PAT (fine-grained or classic) or GitHub App installation token',
    capabilities: [
      'repository',
      'backup_mirror',
      'ci_cd',
      'deploy',
      'artifacts_packages',
      'storage',
      'usage',
    ],
    capability_contracts: {
      repository: { supported: true, canonical_source_eligible: true, public: true, private: true },
      backup_mirror: { supported: true, modes: ['push_sync', 'api_ref_verify'], private: true },
      ci_cd: {
        supported: true,
        execution_model: 'github_actions',
        public_standard_runners_free: true,
        private_consumes_included_quota: true,
        supports_fmrl_controller: true,
      },
      deploy: { supported: true, targets: ['github_pages', 'environments'] },
      artifacts_packages: { supported: true, targets: ['actions_artifacts', 'ghcr'] },
      storage: { supported: true, targets: ['git_lfs', 'packages'] },
      usage: { supported: true, org_endpoint: '/orgs/{org}/settings/billing/usage', unit: 'minutes' },
    },
    repository_model: 'native_git_host',
    source_integrations: ['github_native'],
    ci_cd_execution_model: 'GitHub Actions workflow_dispatch; private targets isolate via FMRL-* disposable bridge only as last resort',
    compute_runtime_environments: ['ubuntu-latest', 'ubuntu-24.04', 'windows-latest', 'macos-latest'],
    os_runtime_resource_classes: ['linux-x64-4vcpu-16gb', 'linux-arm64', 'windows-x64', 'macos-arm64'],
    concurrency: { free_concurrent_jobs: 20, macos_concurrent_jobs: 5 },
    quota_unit: 'minutes',
    quota_scope: 'account_or_organization',
    quota_reset_semantics: 'monthly_billing_cycle',
    usage_api_source: 'GET /orgs/{org}/settings/billing/usage (2022-11-28)',
    artifact_storage_behavior: 'Actions artifacts & GitHub Packages retained up to 90 days',
    deployment_targets: ['github_pages', 'github_releases', 'ghcr'],
    network_storage_limits: { free_private_storage_mb: 500, max_job_log_bytes: 32768 },
    timeout_job_limits: { max_job_minutes: 360, max_workflow_run_days: 35 },
    required_billing_payment_state: 'none_for_free_included_quota',
    public_private_restrictions: 'Public standard runners are unlimited free; private repos consume included account/org Actions minutes',
    credential_scopes: ['repo', 'workflow', 'delete_repo (for FMRL cleanup)', 'read:org'],
    unsupported_operations: ['direct_private_atax_runner_execution'],
    account_health_probe: { method: 'GET', url: 'https://api.github.com/user' },
    usage_freshness_rule: { max_age_seconds: 900, unknown_policy: 'degraded_weight' },
    routing_policy_constraints: {
      prefer_external_ci_before_fmrl: true,
      never_run_target_in_atax_actions: true,
    },
    ui: {
      apiKeyUrl: 'https://github.com/settings/tokens',
      apiKeyLinkLabel: 'Get GitHub Token',
      accountIdLabel: 'GitHub Owner / Organization',
      accountIdPlaceholder: 'owner-or-org',
      tokenPlaceholder: 'github_pat_... or ghp_...',
      hint: 'Native Git repositories, Actions CI/CD, repository backup target, and last-resort FMRL bridge controller.',
      freeTierNote: '2,000 private min/mo · Free public standard runners',
      metadataFields: [
        { key: 'plan_tier', label: 'Plan Tier', type: 'select', options: ['free', 'pro', 'team', 'enterprise'], defaultValue: 'free' },
        { key: 'org', label: 'Billing Organization (optional)', type: 'text', placeholder: 'org-slug' },
      ],
    },
  },

  gitlab: {
    provider_id: 'gitlab',
    label: 'GitLab',
    account_types: ['personal', 'group', 'self_managed'],
    auth_method: 'Bearer OAuth or PRIVATE-TOKEN PAT',
    capabilities: [
      'repository',
      'backup_mirror',
      'ci_cd',
      'containers',
      'artifacts_packages',
      'storage',
      'usage',
    ],
    capability_contracts: {
      repository: { supported: true, canonical_source_eligible: true, public: true, private: true },
      backup_mirror: {
        supported: true,
        push_mirror_endpoint: '/api/v4/projects/:id/remote_mirrors',
        pull_mirror_free: false,
        pull_mirror_requires_paid_tier: true,
      },
      ci_cd: {
        supported: true,
        execution_model: 'gitlab_ci_runners',
        native_gitlab_repo_supported: true,
        external_repo_ci_requires_paid_tier: true,
        shared_runners_metered: true,
        self_hosted_runners_outside_quota: true,
      },
      containers: { supported: true, target: 'gitlab_container_registry' },
      artifacts_packages: { supported: true, targets: ['job_artifacts', 'package_registry'] },
      storage: { supported: true, free_limit_mb: 10240 },
      usage: {
        supported: true,
        graphql_query: 'ciMinutesUsage(namespaceId)',
        unit: 'compute_minutes',
      },
    },
    repository_model: 'native_git_host',
    source_integrations: ['gitlab_native', 'github_via_pull_mirror_premium', 'bitbucket_via_pull_mirror_premium'],
    ci_cd_execution_model: 'Native GitLab CI on hosted/self-managed projects; external-repo CI imports via pull mirror (Premium/Ultimate only)',
    compute_runtime_environments: ['saas-linux-small-amd64', 'saas-linux-medium-amd64', 'docker', 'self_hosted_runner'],
    os_runtime_resource_classes: ['saas-linux-small-amd64', 'saas-linux-medium-amd64'],
    concurrency: { free_concurrent_jobs: 'shared_runner_queue' },
    quota_unit: 'compute_minutes',
    quota_scope: 'namespace_monthly',
    quota_reset_semantics: 'monthly_calendar_first_day',
    usage_api_source: 'POST /api/graphql ciMinutesUsage(namespaceId)',
    artifact_storage_behavior: 'Job artifacts & container registry count toward 10 GiB namespace storage limit on Free',
    deployment_targets: ['gitlab_pages', 'gitlab_environments', 'container_registry'],
    network_storage_limits: { free_storage_mb: 10240, max_artifact_mb: 1024 },
    timeout_job_limits: { default_timeout_seconds: 3600, max_timeout_seconds: 10800 },
    required_billing_payment_state: 'card_verification_may_apply_for_shared_runners',
    public_private_restrictions: 'Free GitLab.com gets 400 compute-minutes/month & 10 GiB storage; external-repo CI pull mirroring requires Premium/Ultimate',
    credential_scopes: ['api', 'read_user', 'read_repository', 'write_repository'],
    unsupported_operations: ['free_tier_external_repo_pull_mirror_ci'],
    account_health_probe: { method: 'GET', url: 'https://gitlab.com/api/v4/user' },
    usage_freshness_rule: { max_age_seconds: 900, unknown_policy: 'degraded_weight' },
    routing_policy_constraints: {
      block_external_repo_ci_on_free_tier: true,
      own_runners_bypass_shared_quota: true,
    },
    ui: {
      apiKeyUrl: 'https://gitlab.com/-/user_settings/personal_access_tokens',
      apiKeyLinkLabel: 'Get GitLab PAT',
      accountIdLabel: 'GitLab Namespace / Group Path (optional)',
      accountIdPlaceholder: 'namespace-or-group',
      tokenPlaceholder: 'glpat-...',
      hint: 'Native GitLab repos, 400 compute-min/mo Free CI, 10 GiB storage, push mirrors, and Premium external-repo pull mirror CI.',
      freeTierNote: 'Free: 400 compute-min/mo · 10 GiB · External CI requires Premium',
      metadataFields: [
        { key: 'plan_tier', label: 'Plan Tier', type: 'select', options: ['free', 'premium', 'ultimate'], defaultValue: 'free' },
        { key: 'base_url', label: 'GitLab Base URL', type: 'text', placeholder: 'https://gitlab.com' },
        { key: 'namespace_id', label: 'Group Namespace ID (for GraphQL usage)', type: 'text', placeholder: '12345678' },
        { key: 'self_hosted_runners', label: 'Self-Hosted Runners Available', type: 'boolean', defaultValue: false },
      ],
    },
  },

  circleci: {
    provider_id: 'circleci',
    label: 'CircleCI',
    account_types: ['personal', 'organization'],
    auth_method: 'Circle-Token header or Bearer PAT',
    capabilities: ['ci_cd', 'compute', 'containers', 'artifacts_packages', 'usage'],
    capability_contracts: {
      repository: { supported: false, canonical_source_eligible: false },
      backup_mirror: { supported: false },
      ci_cd: {
        supported: true,
        execution_model: 'attached_vcs_pipeline',
        external_repo_supported: true,
        supported_vcs: ['github', 'gitlab', 'bitbucket'],
      },
      compute: { supported: true, environments: ['docker', 'machine_linux', 'macos', 'arm64'] },
      containers: { supported: true, environments: ['docker_executor', 'remote_docker'] },
      artifacts_packages: { supported: true, endpoint: '/api/v2/job/{job-number}/artifacts' },
      usage: {
        supported: true,
        unit: 'credits',
        free_quota_credits: 30000,
        usage_export_endpoint: '/api/v2/organizations/{org-id}/usage_export_job',
        insights_endpoint: '/api/v2/insights/{project-slug}/workflows',
      },
    },
    repository_model: 'none',
    source_integrations: ['github', 'gitlab', 'bitbucket'],
    ci_cd_execution_model: 'Attaches to external GitHub/GitLab/Bitbucket repository; dispatches via API v2 POST /project/{project-slug}/pipeline',
    compute_runtime_environments: ['docker', 'machine', 'macos', 'arm'],
    os_runtime_resource_classes: ['small (5 credits/min)', 'medium (10 credits/min)', 'large (20 credits/min)', 'arm.medium'],
    concurrency: { free_concurrent_jobs: 30 },
    quota_unit: 'credits',
    quota_scope: 'organization_monthly',
    quota_reset_semantics: 'monthly_billing_cycle',
    usage_api_source: 'POST /api/v2/organizations/{org-id}/usage_export_job & GET /api/v2/insights/{project-slug}/workflows',
    artifact_storage_behavior: 'Job artifacts & caches retained 30 days; credits billed per storage/egress beyond free grant',
    deployment_targets: ['webhook_or_script_deploy_steps'],
    network_storage_limits: { free_credits_monthly: 30000, advertised_small_docker_minutes: 6000 },
    timeout_job_limits: { no_output_timeout_seconds: 600, max_job_seconds: 18000 },
    required_billing_payment_state: 'no_credit_card_required_for_free',
    public_private_restrictions: 'Both public and private repos consume credits on Free plan (30,000 credits/month)',
    credential_scopes: ['personal_api_token', 'project_api_token'],
    unsupported_operations: ['native_git_repository_hosting', 'repository_backup_destination'],
    account_health_probe: { method: 'GET', url: 'https://circleci.com/api/v2/me' },
    usage_freshness_rule: { max_age_seconds: 900, unknown_policy: 'degraded_weight' },
    routing_policy_constraints: {
      never_select_as_repository: true,
      canonical_unit: 'credits',
      minute_equivalence_is_resource_class_dependent: true,
    },
    ui: {
      apiKeyUrl: 'https://app.circleci.com/settings/user/tokens',
      apiKeyLinkLabel: 'Get CircleCI Token',
      accountIdLabel: 'Default Organization ID (UUID, optional)',
      accountIdPlaceholder: 'org-uuid',
      tokenPlaceholder: 'CCIPAT_... or personal token',
      hint: 'External CI/CD execution attached to GitHub/GitLab/Bitbucket. Free: 30,000 credits/month (not repository storage).',
      freeTierNote: 'Free: 30,000 credits/mo (no card) · ~6,000 small-Docker min',
      metadataFields: [
        { key: 'plan_tier', label: 'Plan Tier', type: 'select', options: ['free', 'performance', 'scale'], defaultValue: 'free' },
        { key: 'org_slug', label: 'Default VCS Org Slug (e.g. gh/my-org)', type: 'text', placeholder: 'gh/org-name' },
      ],
    },
  },

  azure_devops: {
    provider_id: 'azure_devops',
    label: 'Azure DevOps',
    account_types: ['organization', 'project'],
    auth_method: 'HTTP Basic (":" + PAT) or Microsoft Entra Bearer token',
    capabilities: ['repository', 'backup_mirror', 'ci_cd', 'artifacts_packages', 'usage'],
    capability_contracts: {
      repository: { supported: true, canonical_source_eligible: true, target: 'azure_repos', private: true, public: true },
      backup_mirror: { supported: true, target: 'azure_repos_git' },
      ci_cd: {
        supported: true,
        execution_model: 'azure_pipelines',
        ms_hosted_free_minutes: 1800,
        ms_hosted_parallel_jobs: 1,
        self_hosted_parallel_jobs: 1,
        requires_azure_billing_for_ms_hosted_grant: true,
      },
      artifacts_packages: { supported: true, target: 'azure_artifacts', free_storage_mb: 2048 },
      usage: {
        supported: true,
        endpoints: ['/_apis/build/resourceusage?api-version=7.1', '/_apis/distributedtask/resourceusage?api-version=7.1'],
        unit: 'minutes',
      },
    },
    repository_model: 'native_git_host',
    source_integrations: ['azure_repos', 'github', 'bitbucket', 'external_git'],
    ci_cd_execution_model: 'Azure Pipelines REST v7.1; operates on Azure Repos or linked GitHub/external repos independently',
    compute_runtime_environments: ['ubuntu-latest', 'windows-latest', 'macos-latest', 'self_hosted_agent'],
    os_runtime_resource_classes: ['ms-hosted-2vcpu-7gb', 'self-hosted-custom'],
    concurrency: { free_ms_hosted_parallel_jobs: 1, free_self_hosted_parallel_jobs: 1 },
    quota_unit: 'minutes',
    quota_scope: 'organization_monthly',
    quota_reset_semantics: 'monthly_calendar',
    usage_api_source: 'GET https://dev.azure.com/{org}/_apis/build/resourceusage?api-version=7.1',
    artifact_storage_behavior: 'Pipeline artifacts & Azure Artifacts (2 GiB free tier)',
    deployment_targets: ['azure_pipelines_environments', 'service_connections'],
    network_storage_limits: { artifacts_free_mb: 2048, ms_hosted_free_minutes: 1800 },
    timeout_job_limits: { private_ms_hosted_job_minutes: 60, self_hosted_job_minutes: 360 },
    required_billing_payment_state: 'azure_subscription_billing_setup_required_for_1800_ms_hosted_minutes',
    public_private_restrictions: 'Private projects: 1 MS-hosted job (1,800 min/mo) after Azure billing setup + 1 self-hosted job; Public: up to 10 free parallel jobs (subject to Azure grant)',
    credential_scopes: ['vso.code_full', 'vso.build_execute', 'vso.packaging'],
    unsupported_operations: [],
    account_health_probe: { method: 'GET', url: 'https://app.vssps.visualstudio.com/_apis/profile/profiles/me?api-version=7.1' },
    usage_freshness_rule: { max_age_seconds: 900, unknown_policy: 'degraded_weight' },
    routing_policy_constraints: {
      require_billing_or_self_hosted_for_ms_hosted_ci: true,
    },
    ui: {
      apiKeyUrl: 'https://dev.azure.com/',
      apiKeyLinkLabel: 'Open Azure DevOps PAT Settings',
      accountIdLabel: 'Azure DevOps Organization',
      accountIdPlaceholder: 'my-ado-org',
      tokenPlaceholder: 'Azure DevOps PAT...',
      hint: 'Independent Azure Repos (Git hosting), Azure Pipelines (1,800 min/mo MS-hosted + 1 self-hosted), and Azure Artifacts.',
      freeTierNote: 'Free: 1 MS-hosted job (1,800 min/mo w/ Azure billing) + 1 self-hosted',
      metadataFields: [
        { key: 'org', label: 'Organization Name', type: 'text', placeholder: 'my-ado-org' },
        { key: 'project', label: 'Default Project Name', type: 'text', placeholder: 'my-project' },
        { key: 'billing_linked', label: 'Azure Billing Linked (for MS-hosted 1,800 min)', type: 'boolean', defaultValue: true },
        { key: 'self_hosted_agents', label: 'Self-Hosted Parallel Agents', type: 'number', defaultValue: 0 },
      ],
    },
  },

  bitbucket: {
    provider_id: 'bitbucket',
    label: 'Bitbucket Cloud',
    account_types: ['personal', 'workspace'],
    auth_method: 'Basic (username/email + App Password or Atlassian API token) or Workspace/Repo Bearer token',
    capabilities: ['repository', 'backup_mirror', 'ci_cd', 'artifacts_packages', 'storage', 'usage'],
    capability_contracts: {
      repository: { supported: true, canonical_source_eligible: true, private: true, public: true },
      backup_mirror: { supported: true, target: 'bitbucket_git_repo' },
      ci_cd: { supported: true, execution_model: 'bitbucket_pipelines', free_build_minutes: 50 },
      artifacts_packages: { supported: true, target: 'bitbucket_downloads' },
      storage: { supported: true, free_limit_mb: 1024 },
      usage: {
        supported: true,
        unit: 'build_minutes',
        note: 'No public REST endpoint returns workspace monthly remaining quota directly; aggregated from observed pipelines.',
      },
    },
    repository_model: 'native_git_host',
    source_integrations: ['bitbucket_native'],
    ci_cd_execution_model: 'Bitbucket Pipelines API 2.0 on native Bitbucket repositories',
    compute_runtime_environments: ['atlassian-cloud-docker', 'self_hosted_runner'],
    os_runtime_resource_classes: ['1x (4GB)', '2x (8GB)'],
    concurrency: { free_max_users: 5 },
    quota_unit: 'build_minutes',
    quota_scope: 'workspace_monthly',
    quota_reset_semantics: 'monthly_billing_cycle',
    usage_api_source: 'Aggregated build_seconds_used from GET /2.0/repositories/{workspace}/{repo}/pipelines/ (no direct balance endpoint)',
    artifact_storage_behavior: '1 GiB LFS/downloads storage on Free plan; pipeline artifacts expire after 14 days',
    deployment_targets: ['bitbucket_deployments'],
    network_storage_limits: { free_storage_mb: 1024, free_max_users: 5, free_build_minutes: 50 },
    timeout_job_limits: { max_step_minutes: 120 },
    required_billing_payment_state: 'none_for_free_50_minutes',
    public_private_restrictions: 'Free plan: 50 build minutes/month, up to 5 users, 1 GiB storage',
    credential_scopes: ['repository:write', 'pipeline:write', 'account'],
    unsupported_operations: ['direct_workspace_monthly_balance_rest_query'],
    account_health_probe: { method: 'GET', url: 'https://api.bitbucket.org/2.0/user' },
    usage_freshness_rule: { max_age_seconds: 900, unknown_policy: 'estimated_or_degraded' },
    routing_policy_constraints: {
      never_fabricate_workspace_quota_balance: true,
    },
    ui: {
      apiKeyUrl: 'https://bitbucket.org/account/settings/app-passwords/',
      apiKeyLinkLabel: 'Create Bitbucket Token / App Password',
      accountIdLabel: 'Workspace Slug',
      accountIdPlaceholder: 'my-workspace',
      tokenPlaceholder: 'App password or Workspace access token...',
      hint: 'Bitbucket Cloud repositories & Pipelines (Free: 50 build-min/mo, 5 users, 1 GiB storage).',
      freeTierNote: 'Free: 50 build-min/mo · 5 users · 1 GiB storage',
      metadataFields: [
        { key: 'username', label: 'Bitbucket Username (required for App Password Basic auth)', type: 'text', placeholder: 'Leave blank for Bearer token' },
        { key: 'workspace', label: 'Workspace Slug', type: 'text', placeholder: 'my-workspace' },
      ],
    },
  },

  cloudflare: {
    provider_id: 'cloudflare',
    label: 'Cloudflare',
    account_types: ['account'],
    auth_method: 'Bearer API Token',
    capabilities: ['compute', 'deploy', 'functions', 'containers', 'storage', 'usage'],
    capability_contracts: {
      repository: { supported: false, canonical_source_eligible: false },
      backup_mirror: { supported: false },
      ci_cd: { supported: false, workers_builds_deploy_only: true },
      compute: { supported: true, target: 'cloudflare_workers_and_browser_rendering' },
      deploy: { supported: true, targets: ['workers', 'pages'] },
      functions: { supported: true, target: 'workers_edge_functions' },
      containers: { supported: true, requires_paid_containers_plan: true },
      storage: { supported: true, targets: ['r2', 'kv', 'd1'] },
      usage: {
        supported: true,
        endpoints: ['/accounts/{id}/subscriptions', '/accounts/{id}/billable-usage', '/client/v4/graphql'],
        unit: 'requests',
      },
    },
    repository_model: 'none',
    source_integrations: ['github', 'gitlab', 'direct_wrangler_upload'],
    ci_cd_execution_model: 'Workers Builds / Pages git-connected build & deploy (not general-purpose CI test matrix)',
    compute_runtime_environments: ['v8_isolate_workers', 'pages_functions', 'durable_objects', 'cloudflare_containers'],
    os_runtime_resource_classes: ['workers-free-10ms-cpu', 'workers-paid-30s-cpu'],
    concurrency: { workers_free_daily_requests: 100000 },
    quota_unit: 'requests',
    quota_scope: 'account_daily_or_monthly',
    quota_reset_semantics: 'daily_utc_for_free_workers',
    usage_api_source: 'GET /accounts/{id}/billable-usage & POST /client/v4/graphql workersInvocationsAdaptiveGroups',
    artifact_storage_behavior: 'R2 / KV / D1 / Pages static bundles',
    deployment_targets: ['workers.dev', 'pages.dev', 'custom_domains'],
    network_storage_limits: { free_worker_script_mb: 3, free_daily_requests: 100000 },
    timeout_job_limits: { free_cpu_ms: 10, paid_cpu_ms: 30000 },
    required_billing_payment_state: 'paid_plan_required_for_containers_and_unbound_cpu',
    public_private_restrictions: 'Not repository storage; connects to GitHub/GitLab for Pages/Workers Builds',
    credential_scopes: ['Workers Scripts:Edit', 'Pages:Edit', 'Account Analytics:Read', 'Billing:Read'],
    unsupported_operations: ['native_git_repository_hosting', 'arbitrary_docker_ci_matrix'],
    account_health_probe: { method: 'GET', url: 'https://api.cloudflare.com/client/v4/accounts?per_page=5' },
    usage_freshness_rule: { max_age_seconds: 900, unknown_policy: 'degraded_weight' },
    routing_policy_constraints: {
      never_select_as_repository: true,
    },
    ui: {
      apiKeyUrl: 'https://dash.cloudflare.com/profile/api-tokens',
      apiKeyLinkLabel: 'Get Cloudflare API Token',
      accountIdLabel: 'Cloudflare Account ID',
      accountIdPlaceholder: '32-char account ID',
      tokenPlaceholder: 'Cloudflare API token...',
      hint: 'Edge Workers, Pages deployments, R2/KV/D1 storage, and Browser Rendering diagnostics.',
      freeTierNote: 'Free: 100k Workers requests/day · Unlimited Pages static requests',
      metadataFields: [
        { key: 'plan_tier', label: 'Plan Tier', type: 'select', options: ['free', 'paid'], defaultValue: 'free' },
      ],
    },
  },

  vercel: {
    provider_id: 'vercel',
    label: 'Vercel',
    account_types: ['hobby', 'team_pro', 'enterprise'],
    auth_method: 'Bearer Access Token',
    capabilities: ['deploy', 'functions', 'compute', 'usage'],
    capability_contracts: {
      repository: { supported: false, canonical_source_eligible: false },
      backup_mirror: { supported: false },
      ci_cd: { supported: false, build_on_deploy_only: true },
      deploy: { supported: true, targets: ['vercel_deployments', 'preview', 'production'] },
      functions: { supported: true, targets: ['serverless_functions', 'edge_functions'] },
      compute: { supported: true, target: 'fluid_compute_and_builds' },
      usage: { supported: true, unit: 'build_minutes' },
    },
    repository_model: 'none',
    source_integrations: ['github', 'gitlab', 'bitbucket'],
    ci_cd_execution_model: 'Deployment build pipeline attached to GitHub/GitLab/Bitbucket',
    compute_runtime_environments: ['nodejs_serverless', 'edge_runtime', 'python', 'go'],
    os_runtime_resource_classes: ['hobby-2vcpu-4gb', 'pro-enhanced-builds'],
    concurrency: { hobby_concurrent_builds: 1 },
    quota_unit: 'build_minutes',
    quota_scope: 'user_or_team_monthly',
    quota_reset_semantics: 'monthly_billing_cycle',
    usage_api_source: 'GET /v13/deployments & /v1/billing/charges (token scope dependent)',
    artifact_storage_behavior: 'Immutable deployment bundles & build cache',
    deployment_targets: ['vercel.app', 'custom_domains'],
    network_storage_limits: { hobby_monthly_deployments: 100 },
    timeout_job_limits: { max_build_minutes: 45 },
    required_billing_payment_state: 'hobby_non_commercial_or_pro_team',
    public_private_restrictions: 'Not repository storage; Hobby plan restricted to non-commercial use',
    credential_scopes: ['projects', 'deployments', 'domains', 'env'],
    unsupported_operations: ['native_git_repository_hosting', 'arbitrary_vm_ci'],
    account_health_probe: { method: 'GET', url: 'https://api.vercel.com/v2/user' },
    usage_freshness_rule: { max_age_seconds: 900, unknown_policy: 'degraded_weight' },
    routing_policy_constraints: {
      never_select_as_repository: true,
    },
    ui: {
      apiKeyUrl: 'https://vercel.com/account/tokens',
      apiKeyLinkLabel: 'Get Vercel Token',
      accountIdLabel: 'Default Team ID (optional)',
      accountIdPlaceholder: 'team_...',
      tokenPlaceholder: 'Vercel access token...',
      hint: 'Frontend/API deployment & serverless functions via Git integrations.',
      freeTierNote: 'Hobby: 6,000 build-min/mo · 1 concurrent build',
      metadataFields: [
        { key: 'plan_tier', label: 'Plan Tier', type: 'select', options: ['hobby', 'pro', 'enterprise'], defaultValue: 'hobby' },
      ],
    },
  },

  render: {
    provider_id: 'render',
    label: 'Render',
    account_types: ['individual', 'team'],
    auth_method: 'Bearer API Key',
    capabilities: ['deploy', 'compute', 'containers', 'storage', 'usage'],
    capability_contracts: {
      repository: { supported: false, canonical_source_eligible: false },
      backup_mirror: { supported: false },
      ci_cd: { supported: false },
      deploy: { supported: true, targets: ['web_services', 'static_sites', 'cron_jobs'] },
      compute: { supported: true, target: 'one_off_jobs' },
      containers: { supported: true, target: 'docker_services_and_jobs' },
      storage: { supported: true, target: 'persistent_disks_paid' },
      usage: { supported: true, unit: 'instance_hours', note: 'Public API exposes rate-limit headers only; workspace billing totals are dashboard-only' },
    },
    repository_model: 'none',
    source_integrations: ['github', 'gitlab', 'bitbucket', 'docker_registry'],
    ci_cd_execution_model: 'One-off Render Jobs (/v1/services/{id}/jobs) and service deploys',
    compute_runtime_environments: ['docker', 'node', 'python', 'go', 'rust'],
    os_runtime_resource_classes: ['free-512mb-0.1cpu', 'starter-512mb-0.5cpu', 'standard-2gb-1cpu'],
    concurrency: { one_off_jobs_per_service: 'plan_dependent' },
    quota_unit: 'instance_hours',
    quota_scope: 'workspace_monthly',
    quota_reset_semantics: 'monthly_calendar',
    usage_api_source: 'GET /v1/services & RateLimit headers (no public workspace billing totals endpoint)',
    artifact_storage_behavior: 'Ephemeral filesystem on free tier; persistent disks require paid plan',
    deployment_targets: ['onrender.com', 'custom_domains'],
    network_storage_limits: { free_instance_hours_monthly: 750, free_ram_mb: 512 },
    timeout_job_limits: { free_spin_down_idle_minutes: 15 },
    required_billing_payment_state: 'none_for_free_web_paid_for_jobs_disks',
    public_private_restrictions: 'Not repository storage; pulls from GitHub/GitLab/Bitbucket',
    credential_scopes: ['workspace_api_key'],
    unsupported_operations: ['native_git_repository_hosting', 'public_billing_balance_api'],
    account_health_probe: { method: 'GET', url: 'https://api.render.com/v1/services?limit=1' },
    usage_freshness_rule: { max_age_seconds: 900, unknown_policy: 'unavailable_honest' },
    routing_policy_constraints: {
      never_select_as_repository: true,
      never_fabricate_billing_totals: true,
    },
    ui: {
      apiKeyUrl: 'https://dashboard.render.com/u/settings#api-keys',
      apiKeyLinkLabel: 'Get Render API Key',
      accountIdLabel: 'Default Service ID (optional)',
      accountIdPlaceholder: 'srv-...',
      tokenPlaceholder: 'rnd_...',
      hint: 'Containerized services & one-off compute jobs linked to GitHub/GitLab.',
      freeTierNote: 'Free: 750 web instance-hours/mo (512 MB RAM)',
      metadataFields: [
        { key: 'plan_tier', label: 'Plan Tier', type: 'select', options: ['free', 'starter', 'team'], defaultValue: 'free' },
      ],
    },
  },

  google_cloud: {
    provider_id: 'google_cloud',
    label: 'Google Cloud',
    account_types: ['google_account', 'gcp_project', 'service_account_token'],
    auth_method: 'OAuth 2.0 Bearer Access Token',
    capabilities: ['cloud_shell', 'ci_cd', 'compute', 'deploy', 'functions', 'containers', 'storage', 'usage'],
    capability_contracts: {
      repository: { supported: false, canonical_source_eligible: false, note: 'Generic Cloud Shell is NEVER repository storage; Cloud Source Repositories is deprecated for new projects' },
      backup_mirror: { supported: false },
      cloud_shell: {
        supported: true,
        quota_total: 50,
        quota_unit: 'hours_per_week',
        reset_days: 7,
        persistent_home_mb: 5120,
        ephemeral_root_fs: true,
        not_repository_storage: true,
      },
      ci_cd: { supported: true, target: 'cloud_build', free_build_minutes_daily: 120, requires_project_and_api: true },
      compute: { supported: true, target: 'cloud_run_jobs_and_gce', requires_project_and_billing: true },
      deploy: { supported: true, target: 'cloud_run_services', requires_project_and_billing: true },
      functions: { supported: true, target: 'cloud_run_functions', requires_project_and_billing: true },
      containers: { supported: true, target: 'cloud_run_and_artifact_registry', requires_project_and_billing: true },
      storage: { supported: true, target: 'cloud_storage_and_artifact_registry' },
      usage: { supported: true, unit: 'hours_per_week', cloudshell_endpoint: 'https://cloudshell.googleapis.com/v1/users/me/environments/default' },
    },
    repository_model: 'none',
    source_integrations: ['github', 'gitlab', 'bitbucket', 'cloud_storage'],
    ci_cd_execution_model: 'Cloud Build triggers/builds on linked GitHub/GitLab/Bitbucket when project & APIs permit; interactive fallback via Cloud Shell',
    compute_runtime_environments: ['cloud_shell_debian', 'cloud_run_container', 'cloud_build_step', 'cloud_functions'],
    os_runtime_resource_classes: ['cloud-shell-e2-standard', 'cloud-run-vcpu-memory', 'cloud-build-e2-medium'],
    concurrency: { cloud_shell_sessions: 1, cloud_build_free_min_day: 120 },
    quota_unit: 'hours_per_week',
    quota_scope: 'google_user_rolling_weekly',
    quota_reset_semantics: 'rolling_7_days',
    usage_api_source: 'GET https://cloudshell.googleapis.com/v1/users/me/environments/default',
    artifact_storage_behavior: 'Cloud Shell keeps 5 GiB persistent $HOME; containers/artifacts stored in Artifact Registry / GCS when enabled',
    deployment_targets: ['cloud_run', 'cloud_functions', 'gke'],
    network_storage_limits: { cloud_shell_home_mb: 5120, cloud_shell_weekly_hours: 50, cloud_build_free_min_day: 120 },
    timeout_job_limits: { cloud_shell_idle_minutes: 20, cloud_build_default_seconds: 600 },
    required_billing_payment_state: 'none_for_cloud_shell_billing_for_cloud_run_paid_quotas',
    public_private_restrictions: 'Cloud Shell is never a Git repository store; Cloud Run / Cloud Build require configured GCP project & API enablement',
    credential_scopes: ['https://www.googleapis.com/auth/cloud-platform'],
    unsupported_operations: ['generic_cloud_shell_as_git_remote_storage'],
    account_health_probe: { method: 'GET', url: 'https://cloudshell.googleapis.com/v1/users/me/environments/default' },
    usage_freshness_rule: { max_age_seconds: 900, unknown_policy: 'degraded_weight' },
    routing_policy_constraints: {
      never_label_cloud_shell_as_repository: true,
      require_project_for_cloud_run_and_build: true,
    },
    ui: {
      apiKeyUrl: 'https://console.cloud.google.com/apis/credentials',
      apiKeyLinkLabel: 'Google Cloud OAuth / Console',
      accountIdLabel: 'GCP Project ID (optional for Cloud Shell only)',
      accountIdPlaceholder: 'my-gcp-project-id',
      tokenPlaceholder: 'ya29.... (OAuth access token)',
      hint: 'Cloud Shell (50 h/week, 5 GiB $HOME), Cloud Build, Cloud Run & Functions when project/APIs permit.',
      freeTierNote: 'Cloud Shell: 50 h/week (7d reset, 5 GiB $HOME) · Cloud Build: 120 min/day',
      metadataFields: [
        { key: 'project_id', label: 'GCP Project ID', type: 'text', placeholder: 'my-gcp-project-id' },
        { key: 'region', label: 'Default Region', type: 'text', placeholder: 'us-central1' },
        { key: 'billing_enabled', label: 'Project Billing Enabled', type: 'boolean', defaultValue: false },
        { key: 'cloud_run_enabled', label: 'Cloud Run API Enabled', type: 'boolean', defaultValue: false },
        { key: 'cloud_build_enabled', label: 'Cloud Build API Enabled', type: 'boolean', defaultValue: false },
      ],
    },
  },

  fly: {
    provider_id: 'fly',
    label: 'Fly.io',
    account_types: ['personal', 'organization'],
    auth_method: 'Bearer API Token (FlyV1 / fo1_)',
    capabilities: ['deploy', 'compute', 'containers', 'vm', 'storage', 'usage'],
    capability_contracts: {
      repository: { supported: false, canonical_source_eligible: false },
      backup_mirror: { supported: false },
      deploy: { supported: true, target: 'fly_apps' },
      compute: { supported: true, target: 'fly_machines_microvm' },
      containers: { supported: true, target: 'oci_images_on_firecracker' },
      vm: { supported: true, target: 'firecracker_microvms' },
      storage: { supported: true, target: 'fly_volumes' },
      usage: { supported: true, unit: 'credits', note: 'GraphQL org query verified; balance not exposed over token REST API' },
    },
    repository_model: 'none',
    source_integrations: ['docker_registry', 'github_actions_flyctl'],
    ci_cd_execution_model: 'Ephemeral Firecracker microVMs via api.machines.dev/v1',
    compute_runtime_environments: ['firecracker_microvm', 'docker'],
    os_runtime_resource_classes: ['shared-cpu-1x-256mb', 'shared-cpu-2x-512mb', 'performance-2x-4gb'],
    concurrency: { machine_vms_per_app: 'account_quota' },
    quota_unit: 'credits',
    quota_scope: 'organization_balance',
    quota_reset_semantics: 'prepaid_or_payg',
    usage_api_source: 'POST https://api.fly.io/graphql currentUser { organizations } (credit balance unavailable via token API)',
    artifact_storage_behavior: 'Ephemeral rootfs destroyed with Machine; Fly Volumes persist across restarts',
    deployment_targets: ['fly.dev', 'private_wireguard_mesh'],
    network_storage_limits: { max_image_gb: 8 },
    timeout_job_limits: { machine_auto_stop: true },
    required_billing_payment_state: 'card_on_file_or_prepaid_credits',
    public_private_restrictions: 'Not repository storage; runs OCI containers inside Firecracker VMs',
    credential_scopes: ['org_deploy_token', 'personal_token'],
    unsupported_operations: ['native_git_repository_hosting', 'public_token_credit_balance_api'],
    account_health_probe: { method: 'GET', url: 'https://api.machines.dev/v1/apps?org_slug=personal' },
    usage_freshness_rule: { max_age_seconds: 900, unknown_policy: 'unavailable_honest' },
    routing_policy_constraints: {
      never_select_as_repository: true,
    },
    ui: {
      apiKeyUrl: 'https://fly.io/dashboard/personal/tokens',
      apiKeyLinkLabel: 'Get Fly.io Token',
      accountIdLabel: 'Fly App Name (optional)',
      accountIdPlaceholder: 'my-runner-app',
      tokenPlaceholder: 'FlyV1 ... or fo1_...',
      hint: 'Firecracker MicroVMs & container execution via Fly Machines API.',
      freeTierNote: 'Pay-as-you-go / legacy free allowance',
    },
  },

  northflank: {
    provider_id: 'northflank',
    label: 'Northflank',
    account_types: ['developer', 'team'],
    auth_method: 'Bearer API Token',
    capabilities: ['deploy', 'compute', 'containers', 'storage', 'usage'],
    capability_contracts: {
      repository: { supported: false, canonical_source_eligible: false },
      backup_mirror: { supported: false },
      deploy: { supported: true, target: 'northflank_services' },
      compute: { supported: true, target: 'northflank_jobs' },
      containers: { supported: true, target: 'managed_containers' },
      storage: { supported: true, target: 'persistent_volumes' },
      usage: { supported: true, unit: 'credits', endpoint: '/v1/organization/billing/usage' },
    },
    repository_model: 'none',
    source_integrations: ['github', 'gitlab', 'bitbucket', 'docker_registry'],
    ci_cd_execution_model: 'Managed container jobs via Northflank v1 API',
    compute_runtime_environments: ['docker', 'buildpack'],
    os_runtime_resource_classes: ['nf-compute-10 (0.1vcpu/256mb)', 'nf-compute-20 (0.2vcpu/512mb)', 'nf-compute-50'],
    concurrency: { free_sandbox_services: 2 },
    quota_unit: 'credits',
    quota_scope: 'organization_monthly',
    quota_reset_semantics: 'monthly_billing_cycle',
    usage_api_source: 'GET https://api.northflank.com/v1/projects & /v1/organization/billing/usage',
    artifact_storage_behavior: 'Container image build cache & ephemeral job logs',
    deployment_targets: ['northflank.app', 'custom_domains'],
    network_storage_limits: { free_sandbox_ram_mb: 512 },
    timeout_job_limits: { max_job_timeout_seconds: 86400 },
    required_billing_payment_state: 'none_for_developer_sandbox',
    public_private_restrictions: 'Not repository storage; pulls from GitHub/GitLab/Bitbucket',
    credential_scopes: ['projects', 'jobs', 'services', 'billing'],
    unsupported_operations: ['native_git_repository_hosting'],
    account_health_probe: { method: 'GET', url: 'https://api.northflank.com/v1/projects' },
    usage_freshness_rule: { max_age_seconds: 900, unknown_policy: 'degraded_weight' },
    routing_policy_constraints: { never_select_as_repository: true },
    ui: {
      apiKeyUrl: 'https://app.northflank.com/settings/api',
      apiKeyLinkLabel: 'Get Northflank Token',
      accountIdLabel: 'Default Project ID (optional)',
      accountIdPlaceholder: 'project-id',
      tokenPlaceholder: 'nf_...',
      hint: 'Container jobs, builds, and managed services via Northflank API.',
      freeTierNote: 'Free developer sandbox (2 services, 2 cron/jobs)',
    },
  },

  neon: {
    provider_id: 'neon',
    label: 'Neon',
    account_types: ['personal', 'organization'],
    auth_method: 'Bearer API Key',
    capabilities: ['storage', 'usage'],
    capability_contracts: {
      repository: { supported: false },
      backup_mirror: { supported: false },
      storage: { supported: true, target: 'serverless_postgres_branches' },
      usage: { supported: true, unit: 'compute_hours', endpoint: '/api/v2/consumption_history/v2/projects' },
    },
    repository_model: 'none',
    source_integrations: [],
    ci_cd_execution_model: 'none',
    compute_runtime_environments: ['serverless_postgres'],
    os_runtime_resource_classes: ['0.25-cu-1gb', '1-cu-4gb'],
    concurrency: { free_projects: 20, free_cu_hours_monthly: 100 },
    quota_unit: 'compute_hours',
    quota_scope: 'organization_or_personal_monthly',
    quota_reset_semantics: 'monthly_billing_cycle',
    usage_api_source: 'GET https://console.neon.tech/api/v2/consumption_history/v2/projects (requires org_id)',
    artifact_storage_behavior: 'Serverless PostgreSQL branches and snapshots (0.5 GiB/project free)',
    deployment_targets: ['neon.tech'],
    network_storage_limits: { free_storage_mb_per_project: 512, free_cu_hours: 100 },
    timeout_job_limits: { suspend_delay_seconds: 300 },
    required_billing_payment_state: 'none_for_free_plan',
    public_private_restrictions: 'Managed PostgreSQL storage only; not ATAX internal backend or code repo',
    credential_scopes: ['projects', 'branches', 'databases', 'consumption_history'],
    unsupported_operations: ['native_git_repository_hosting', 'ci_cd_execution'],
    account_health_probe: { method: 'GET', url: 'https://console.neon.tech/api/v2/users/me' },
    usage_freshness_rule: { max_age_seconds: 900, unknown_policy: 'degraded_weight' },
    routing_policy_constraints: { never_select_as_repository: true },
    ui: {
      apiKeyUrl: 'https://console.neon.tech/app/settings/api-keys',
      apiKeyLinkLabel: 'Get Neon API Key',
      accountIdLabel: 'Neon Organization ID (optional)',
      accountIdPlaceholder: 'org-...',
      tokenPlaceholder: 'napi_...',
      hint: 'Serverless PostgreSQL projects, branches, and databases for target applications.',
      freeTierNote: 'Free: 100 CU-hours/mo · 0.5 GiB storage/project',
    },
  },

  supabase: {
    provider_id: 'supabase',
    label: 'Supabase',
    account_types: ['organization'],
    auth_method: 'Bearer Personal Access Token (sbp_)',
    capabilities: ['storage', 'functions', 'usage'],
    capability_contracts: {
      repository: { supported: false },
      backup_mirror: { supported: false },
      storage: { supported: true, targets: ['postgres', 'object_storage'] },
      functions: { supported: true, target: 'supabase_edge_functions' },
      usage: {
        supported: true,
        unit: 'api_requests',
        endpoints: [
          '/v1/organizations/{slug}',
          '/v1/organizations/{slug}/entitlements',
          '/v1/projects/{ref}/analytics/endpoints/usage.api-counts',
          '/v1/projects/{ref}/analytics/endpoints/usage.api-requests-count',
          '/v1/projects/{ref}/config/disk/util',
        ],
      },
    },
    repository_model: 'none',
    source_integrations: ['github_integration'],
    ci_cd_execution_model: 'none',
    compute_runtime_environments: ['postgres', 'deno_edge_functions'],
    os_runtime_resource_classes: ['free-micro-500mb-db'],
    concurrency: { free_active_projects: 2 },
    quota_unit: 'api_requests',
    quota_scope: 'organization_monthly',
    quota_reset_semantics: 'monthly_billing_cycle',
    usage_api_source: 'GET /v1/organizations/{slug}, /v1/organizations/{slug}/entitlements, /v1/projects/{ref}/analytics/endpoints/usage.api-counts & /v1/projects/{ref}/config/disk/util',
    artifact_storage_behavior: 'Managed PostgreSQL + S3-backed object storage buckets',
    deployment_targets: ['supabase.co'],
    network_storage_limits: { free_db_mb: 500, free_storage_mb: 1024, free_edge_invocations: 500000 },
    timeout_job_limits: { edge_function_cpu_ms: 2000 },
    required_billing_payment_state: 'none_for_free_plan',
    public_private_restrictions: 'Managed database & edge functions only; not Git repo hosting',
    credential_scopes: ['organizations', 'projects', 'database', 'functions'],
    unsupported_operations: ['native_git_repository_hosting', 'ci_cd_execution'],
    account_health_probe: { method: 'GET', url: 'https://api.supabase.com/v1/organizations' },
    usage_freshness_rule: { max_age_seconds: 900, unknown_policy: 'degraded_weight' },
    routing_policy_constraints: { never_select_as_repository: true },
    ui: {
      apiKeyUrl: 'https://supabase.com/dashboard/account/tokens',
      apiKeyLinkLabel: 'Get Supabase Access Token',
      accountIdLabel: 'Organization Slug (optional)',
      accountIdPlaceholder: 'org-slug',
      tokenPlaceholder: 'sbp_...',
      hint: 'Target project PostgreSQL, SQL queries, Edge Functions, and security advisors.',
      freeTierNote: 'Free: 2 active projects · 500 MB DB · 500k Edge invocations',
    },
  },

  railway: {
    provider_id: 'railway',
    label: 'Railway',
    account_types: ['trial', 'hobby', 'pro'],
    auth_method: 'Bearer API Token',
    capabilities: ['deploy', 'compute', 'containers', 'storage', 'usage'],
    capability_contracts: {
      repository: { supported: false },
      backup_mirror: { supported: false },
      deploy: { supported: true, target: 'railway_services' },
      compute: { supported: true, target: 'railway_containers' },
      containers: { supported: true, target: 'nixpacks_or_docker' },
      storage: { supported: true, target: 'railway_volumes' },
      usage: { supported: true, unit: 'credits' },
    },
    repository_model: 'none',
    source_integrations: ['github', 'docker_registry'],
    ci_cd_execution_model: 'Service deployments from connected GitHub repo or Docker image',
    compute_runtime_environments: ['docker', 'nixpacks'],
    os_runtime_resource_classes: ['hobby-up-to-8vcpu-8gb'],
    concurrency: { api_rate_limit_rph_free: 100, api_rate_limit_rph_hobby: 1000 },
    quota_unit: 'credits',
    quota_scope: 'workspace_monthly',
    quota_reset_semantics: 'monthly_billing_cycle',
    usage_api_source: 'POST https://backboard.railway.com/graphql/v2',
    artifact_storage_behavior: 'Volumes & build cache',
    deployment_targets: ['up.railway.app', 'custom_domains'],
    network_storage_limits: { trial_credits_usd: 5 },
    timeout_job_limits: { build_timeout_minutes: 30 },
    required_billing_payment_state: 'trial_or_hobby_subscription',
    public_private_restrictions: 'Not repository storage',
    credential_scopes: ['account_token', 'team_token'],
    unsupported_operations: ['native_git_repository_hosting'],
    account_health_probe: { method: 'POST', url: 'https://backboard.railway.com/graphql/v2' },
    usage_freshness_rule: { max_age_seconds: 900, unknown_policy: 'unavailable_honest' },
    routing_policy_constraints: { never_select_as_repository: true },
    ui: {
      apiKeyUrl: 'https://railway.com/account/tokens',
      apiKeyLinkLabel: 'Get Railway Token',
      accountIdLabel: 'Default Project ID (optional)',
      accountIdPlaceholder: 'project-uuid',
      tokenPlaceholder: 'Railway API token...',
      hint: 'Containerized deployments and workspace services via Railway GraphQL API v2.',
      freeTierNote: 'Free trial / Hobby $5 included usage',
    },
  },

  koyeb: {
    provider_id: 'koyeb',
    label: 'Koyeb',
    account_types: ['starter', 'pro'],
    auth_method: 'Bearer API Token',
    capabilities: ['deploy', 'containers', 'usage'],
    capability_contracts: {
      repository: { supported: false },
      backup_mirror: { supported: false },
      deploy: { supported: true, target: 'koyeb_apps' },
      containers: { supported: true, target: 'microvm_containers' },
      compute: { supported: false, note: 'One-off compute execution adapter not yet implemented; probe verified' },
      usage: { supported: true, unit: 'instance_hours' },
    },
    repository_model: 'none',
    source_integrations: ['github', 'docker_registry'],
    ci_cd_execution_model: 'Deploy-on-push via GitHub or Docker image',
    compute_runtime_environments: ['firecracker_microvm', 'docker'],
    os_runtime_resource_classes: ['free-nano-0.1vcpu-512mb'],
    concurrency: { free_services: 1 },
    quota_unit: 'instance_hours',
    quota_scope: 'organization_monthly',
    quota_reset_semantics: 'monthly_calendar',
    usage_api_source: 'GET https://app.koyeb.com/v1/apps',
    artifact_storage_behavior: 'Ephemeral root filesystem',
    deployment_targets: ['koyeb.app', 'custom_domains'],
    network_storage_limits: { free_ram_mb: 512 },
    timeout_job_limits: { request_timeout_seconds: 60 },
    required_billing_payment_state: 'none_for_free_nano',
    public_private_restrictions: 'Not repository storage',
    credential_scopes: ['api_token'],
    unsupported_operations: ['native_git_repository_hosting', 'one_off_compute_execution'],
    account_health_probe: { method: 'GET', url: 'https://app.koyeb.com/v1/apps' },
    usage_freshness_rule: { max_age_seconds: 900, unknown_policy: 'unavailable_honest' },
    routing_policy_constraints: { never_select_as_repository: true },
    ui: {
      apiKeyUrl: 'https://app.koyeb.com/account/api',
      apiKeyLinkLabel: 'Get Koyeb API Token',
      accountIdLabel: 'Default App ID (optional)',
      accountIdPlaceholder: 'app-id',
      tokenPlaceholder: 'Koyeb API token...',
      hint: 'Serverless microVM app deployments (probe operational; generic compute jobs not enabled).',
      freeTierNote: 'Free starter nano web service',
    },
  },
});

const INFERENCE_META = [
  { id: 'google', label: 'Google AI Studio', apiKeyUrl: 'https://aistudio.google.com/apikey', apiKeyLinkLabel: 'Get Gemini API Key', tokenPlaceholder: 'AIza...', hint: 'Gemini models via Google AI Studio free tier.', freeTierNote: 'Generous free tier', probeUrl: 'https://generativelanguage.googleapis.com/v1beta/models?pageSize=1', quotaUnit: 'requests_per_minute' },
  { id: 'groq', label: 'Groq', apiKeyUrl: 'https://console.groq.com/keys', apiKeyLinkLabel: 'Get Groq API Key', tokenPlaceholder: 'gsk_...', hint: 'Ultra-fast Llama / Mixtral inference.', freeTierNote: 'Free rate-limited tier', probeUrl: 'https://api.groq.com/openai/v1/models', quotaUnit: 'tokens_per_minute' },
  { id: 'cerebras', label: 'Cerebras', apiKeyUrl: 'https://cloud.cerebras.ai/', apiKeyLinkLabel: 'Get Cerebras API Key', tokenPlaceholder: 'csk-...', hint: 'High-throughput Llama inference.', freeTierNote: 'Free tier available', probeUrl: 'https://api.cerebras.ai/v1/models', quotaUnit: 'tokens_per_minute' },
  { id: 'together', label: 'Together AI', apiKeyUrl: 'https://api.together.xyz/settings/api-keys', apiKeyLinkLabel: 'Get Together API Key', tokenPlaceholder: 'Together API key...', hint: 'Open-weights models including free endpoints.', freeTierNote: 'Free models & starter credits', probeUrl: 'https://api.together.xyz/v1/models', quotaUnit: 'credits' },
  { id: 'nvidia', label: 'NVIDIA NIM', apiKeyUrl: 'https://build.nvidia.com/', apiKeyLinkLabel: 'Get NVIDIA NIM Key', tokenPlaceholder: 'nvapi-...', hint: 'NVIDIA hosted NIM inference endpoints.', freeTierNote: 'Free developer credits', probeUrl: 'https://integrate.api.nvidia.com/v1/models', quotaUnit: 'credits' },
  { id: 'openrouter', label: 'OpenRouter', apiKeyUrl: 'https://openrouter.ai/keys', apiKeyLinkLabel: 'Get OpenRouter Key', tokenPlaceholder: 'sk-or-...', hint: 'Unified router with :free model endpoints.', freeTierNote: 'Free :free models', probeUrl: 'https://openrouter.ai/api/v1/auth/key', quotaUnit: 'credits' },
  { id: 'huggingface', label: 'Hugging Face', apiKeyUrl: 'https://huggingface.co/settings/tokens', apiKeyLinkLabel: 'Get Hugging Face Token', tokenPlaceholder: 'hf_...', hint: 'Serverless inference router for open models.', freeTierNote: 'Free monthly inference tier', probeUrl: 'https://huggingface.co/api/whoami-v2', quotaUnit: 'credits' },
  { id: 'anthropic', label: 'Anthropic', apiKeyUrl: 'https://console.anthropic.com/settings/keys', apiKeyLinkLabel: 'Get Anthropic Key', tokenPlaceholder: 'sk-ant-...', hint: 'Claude models via Anthropic Messages API.', freeTierNote: 'Pay-as-you-go API credits', probeUrl: 'https://api.anthropic.com/v1/models', quotaUnit: 'credits' },
  { id: 'openai', label: 'OpenAI', apiKeyUrl: 'https://platform.openai.com/api-keys', apiKeyLinkLabel: 'Get OpenAI Key', tokenPlaceholder: 'sk-...', hint: 'GPT models via OpenAI Chat Completions API.', freeTierNote: 'Pay-as-you-go API credits', probeUrl: 'https://api.openai.com/v1/models', quotaUnit: 'credits' },
];

export const ALL_PROVIDER_MANIFESTS = Object.freeze({
  ...PROVIDER_MANIFESTS,
  ...Object.fromEntries(
    INFERENCE_META.map((m) => [
      m.id,
      {
        provider_id: m.id,
        label: m.label,
        account_types: ['api_key'],
        auth_method: m.id === 'google' ? 'x-goog-api-key' : m.id === 'anthropic' ? 'x-api-key' : 'Bearer API Key',
        capabilities: ['inference', 'usage'],
        capability_contracts: {
          repository: { supported: false },
          inference: { supported: true, models_probe: m.probeUrl },
          usage: { supported: true, unit: m.quotaUnit },
        },
        repository_model: 'none',
        source_integrations: [],
        ci_cd_execution_model: 'none',
        compute_runtime_environments: ['hosted_llm_inference'],
        os_runtime_resource_classes: ['hosted-api'],
        concurrency: { rpm_limit: 'tier_dependent' },
        quota_unit: m.quotaUnit,
        quota_scope: 'key_or_org',
        quota_reset_semantics: 'rate_limit_or_monthly_credits',
        usage_api_source: m.id === 'openrouter' ? 'GET https://openrouter.ai/api/v1/auth/key' : 'Provider rate-limit headers',
        artifact_storage_behavior: 'stateless_inference',
        deployment_targets: [],
        network_storage_limits: {},
        timeout_job_limits: { request_timeout_seconds: 120 },
        required_billing_payment_state: m.id === 'anthropic' || m.id === 'openai' ? 'prepaid_api_credits' : 'free_tier_available',
        public_private_restrictions: 'Inference only; not code repository or CI/CD',
        credential_scopes: ['inference'],
        unsupported_operations: ['native_git_repository_hosting', 'ci_cd_execution'],
        account_health_probe: { method: 'GET', url: m.probeUrl },
        usage_freshness_rule: { max_age_seconds: 600, unknown_policy: 'unavailable_honest' },
        routing_policy_constraints: { never_select_as_repository: true },
        ui: {
          apiKeyUrl: m.apiKeyUrl,
          apiKeyLinkLabel: m.apiKeyLinkLabel,
          tokenPlaceholder: m.tokenPlaceholder,
          hint: m.hint,
          freeTierNote: m.freeTierNote,
        },
      },
    ])
  ),
});

export const PROVIDER_IDS = Object.freeze(Object.keys(ALL_PROVIDER_MANIFESTS));
export const INFERENCE_PROVIDER_IDS = new Set(INFERENCE_META.map((m) => m.id));

export function getProviderManifest(providerId) {
  const id = String(providerId || '').trim().toLowerCase();
  return ALL_PROVIDER_MANIFESTS[id] || null;
}

export function listProviderManifests(capabilityFilter = null) {
  const all = Object.values(ALL_PROVIDER_MANIFESTS);
  if (!capabilityFilter || capabilityFilter === 'all') return all;
  return all.filter((m) => Array.isArray(m.capabilities) && m.capabilities.includes(capabilityFilter));
}

/**
 * Resolve exact capability availability & limits for a specific account based on
 * the provider manifest AND the account's metadata/policy constraints.
 * Capability eligibility is derived here — never assumed globally.
 */
export function resolveAccountCapabilities(providerId, account = {}) {
  const manifest = getProviderManifest(providerId);
  const meta = (account && typeof account.metadata === 'object' && account.metadata) || {};
  const policy = (account && typeof account.policyConstraints === 'object' && account.policyConstraints) || {};
  if (!manifest) return {};

  const resolved = {};
  for (const cap of manifest.capabilities) {
    const base = { ...(manifest.capability_contracts?.[cap] || { supported: true }) };
    resolved[cap] = base;
  }

  // Provider + plan specific contractual adjustments:
  if (providerId === 'gitlab') {
    const tier = String(meta.plan_tier || 'free').toLowerCase();
    const isPaid = tier === 'premium' || tier === 'ultimate';
    const hasSelfHosted = Boolean(meta.self_hosted_runners);
    if (resolved.ci_cd) {
      resolved.ci_cd = {
        ...resolved.ci_cd,
        plan_tier: tier,
        external_repo_supported: isPaid,
        external_repo_mode: isPaid ? 'lightweight_pull_mirror_project' : 'unsupported_on_free_tier',
        self_hosted_runners_available: hasSelfHosted,
        default_monthly_quota: tier === 'free' ? 400 : tier === 'premium' ? 10000 : 50000,
        quota_unit: 'compute_minutes',
      };
    }
    if (resolved.backup_mirror) {
      resolved.backup_mirror = {
        ...resolved.backup_mirror,
        push_mirror_supported: true,
        pull_mirror_supported: isPaid,
      };
    }
  } else if (providerId === 'azure_devops') {
    const billingLinked = meta.billing_linked !== false;
    const selfHosted = Number(meta.self_hosted_agents || 0);
    if (resolved.ci_cd) {
      resolved.ci_cd = {
        ...resolved.ci_cd,
        billing_linked: billingLinked,
        self_hosted_agents: Number.isFinite(selfHosted) && selfHosted > 0 ? selfHosted : 0,
        ms_hosted_eligible: billingLinked,
        default_monthly_quota: billingLinked ? 1800 : 0,
        quota_unit: 'minutes',
      };
    }
  } else if (providerId === 'circleci') {
    const tier = String(meta.plan_tier || 'free').toLowerCase();
    if (resolved.ci_cd) {
      resolved.ci_cd = {
        ...resolved.ci_cd,
        plan_tier: tier,
        default_monthly_quota: tier === 'free' ? 30000 : null,
        quota_unit: 'credits',
      };
    }
  } else if (providerId === 'bitbucket') {
    if (resolved.ci_cd) {
      resolved.ci_cd = {
        ...resolved.ci_cd,
        default_monthly_quota: 50,
        quota_unit: 'build_minutes',
      };
    }
  } else if (providerId === 'google_cloud') {
    const projectId = String(meta.project_id || account.accountId || '').trim();
    const billingEnabled = Boolean(meta.billing_enabled);
    const runEnabled = Boolean(meta.cloud_run_enabled);
    const buildEnabled = Boolean(meta.cloud_build_enabled);
    if (resolved.cloud_shell) {
      resolved.cloud_shell = {
        ...resolved.cloud_shell,
        supported: true,
        default_weekly_quota: 50,
        quota_unit: 'hours_per_week',
        persistent_home_mb: 5120,
      };
    }
    if (resolved.ci_cd) {
      resolved.ci_cd = {
        ...resolved.ci_cd,
        supported: Boolean(projectId && buildEnabled),
        reason: projectId && buildEnabled ? 'project_and_cloud_build_enabled' : 'requires_project_id_and_cloud_build_api',
      };
    }
    for (const c of ['deploy', 'compute', 'functions', 'containers']) {
      if (resolved[c]) {
        resolved[c] = {
          ...resolved[c],
          supported: Boolean(projectId && billingEnabled && runEnabled),
          reason: projectId && billingEnabled && runEnabled ? 'project_billing_and_api_enabled' : 'requires_project_id_billing_and_cloud_run_api',
        };
      }
    }
  } else if (providerId === 'cloudflare') {
    const tier = String(meta.plan_tier || 'free').toLowerCase();
    if (resolved.containers) {
      resolved.containers = {
        ...resolved.containers,
        supported: tier === 'paid',
        reason: tier === 'paid' ? 'paid_workers_containers_enabled' : 'containers_require_paid_plan',
      };
    }
  }

  // Apply explicit account-level disabled capabilities override if present
  if (Array.isArray(policy.disabledCapabilities)) {
    for (const disabledCap of policy.disabledCapabilities) {
      if (resolved[disabledCap]) {
        resolved[disabledCap] = {
          ...resolved[disabledCap],
          supported: false,
          disabled_by_policy: true,
        };
      }
    }
  }

  return resolved;
}
