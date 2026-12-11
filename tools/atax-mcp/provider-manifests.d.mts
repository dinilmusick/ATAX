export const CANONICAL_CAPABILITIES: readonly string[];
export const CAPABILITY_LABELS: Readonly<Record<string, string>>;
export interface ServiceTierSpec {
  id: string;
  tier_rank: number;
  label: string;
  service_tier?: string;
  default_weight_multiplier: number;
  description: string;
}
export const SERVICE_TIERS: Readonly<Record<string, ServiceTierSpec>>;
export const PROVIDER_DEFAULT_SERVICE_TIER: Readonly<Record<string, string>>;

export interface ProviderMetadataFieldSpec {
  key: string;
  label: string;
  type: 'text' | 'password' | 'select' | 'boolean' | 'number';
  options?: string[];
  defaultValue?: string | boolean | number;
  placeholder?: string;
}

export interface ProviderManifest {
  provider_id: string;
  label: string;
  account_types: string[];
  auth_method: string;
  capabilities: string[];
  capability_contracts: Record<string, Record<string, unknown>>;
  repository_model: string;
  source_integrations: string[];
  ci_cd_execution_model: string;
  compute_runtime_environments: string[];
  os_runtime_resource_classes: string[];
  concurrency: Record<string, unknown>;
  quota_unit: string;
  quota_scope: string;
  quota_reset_semantics: string;
  usage_api_source: string;
  artifact_storage_behavior: string;
  deployment_targets: string[];
  network_storage_limits: Record<string, unknown>;
  timeout_job_limits: Record<string, unknown>;
  required_billing_payment_state: string;
  public_private_restrictions: string;
  credential_scopes: string[];
  unsupported_operations: string[];
  account_health_probe: { method: string; url: string };
  usage_freshness_rule: { max_age_seconds: number; unknown_policy: string };
  routing_policy_constraints: Record<string, unknown>;
  ui: {
    apiKeyUrl: string;
    apiKeyLinkLabel: string;
    accountIdLabel?: string;
    accountIdPlaceholder?: string;
    tokenLabel?: string;
    tokenPlaceholder: string;
    hint: string;
    freeTierNote?: string;
    metadataFields?: ProviderMetadataFieldSpec[];
  };
}

export const PROVIDER_MANIFESTS: Readonly<Record<string, ProviderManifest>>;
export const ALL_PROVIDER_MANIFESTS: Readonly<Record<string, ProviderManifest>>;
export const PROVIDER_IDS: readonly string[];
export const INFERENCE_PROVIDER_IDS: Set<string>;

export function getProviderManifest(providerId: string): ProviderManifest | null;
export function listProviderManifests(capabilityFilter?: string | null): ProviderManifest[];
export function resolveAccountCapabilities(
  providerId: string,
  account?: { accountId?: string | null; metadata?: Record<string, unknown>; policyConstraints?: Record<string, unknown> }
): Record<string, Record<string, unknown>>;

export function resolveServiceTier(providerId: string, capability?: string | null): string;
