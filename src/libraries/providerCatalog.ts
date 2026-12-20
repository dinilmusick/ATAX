import {
  ALL_PROVIDER_MANIFESTS,
  CANONICAL_CAPABILITIES,
  CAPABILITY_LABELS,
  INFERENCE_PROVIDER_IDS,
  PROVIDER_IDS,
  getProviderManifest,
  listProviderManifests,
  resolveAccountCapabilities,
  type ProviderManifest,
  type ProviderMetadataFieldSpec,
} from '../../tools/atax-mcp/provider-manifests.mjs';

export {
  ALL_PROVIDER_MANIFESTS,
  CANONICAL_CAPABILITIES,
  CAPABILITY_LABELS,
  INFERENCE_PROVIDER_IDS,
  PROVIDER_IDS,
  getProviderManifest,
  listProviderManifests,
  resolveAccountCapabilities,
  type ProviderManifest,
  type ProviderMetadataFieldSpec,
};

export type ProviderCategory =
  | 'repo_ci'
  | 'ci'
  | 'compute'
  | 'storage'
  | 'databases'
  | 'backend_platforms'
  | 'inference'
  | 'communications';

export interface ProviderGroup {
  id: ProviderCategory;
  label: string;
  items: ProviderCatalogEntry[];
}

export interface ProviderCatalogEntry {
  id: string;
  label: string;
  category: ProviderCategory;
  capabilities: string[];
  quotaUnit: string;
  quotaScope: string;
  apiKeyUrl: string;
  apiKeyLinkLabel: string;
  accountIdLabel?: string;
  accountIdPlaceholder?: string;
  tokenLabel?: string;
  tokenPlaceholder: string;
  hint: string;
  freeTierNote?: string;
  metadataFields?: ProviderMetadataFieldSpec[];
  manifest: ProviderManifest;
}

const REPO_CI_GROUP_IDS = new Set(['github', 'gitlab', 'bitbucket', 'gitea']);

const CI_GROUP_IDS = new Set([
  'circleci',
  'azure_devops',
  'appveyor',
  'semaphore',
  'buildkite',
]);

const COMPUTE_GROUP_IDS = new Set([
  'cloudflare',
  'vercel',
  'render',
  'local_daemon',
  'google_cloud',
  'fly',
  'northflank',
  'railway',
  'koyeb',
  'modal',
  'blaxel',
  'daytona',
  'e2b',
  'snapdeploy',
  'oracle_cloud',
]);

const STORAGE_GROUP_IDS = new Set(['backblaze_b2', 'tigris']);
const DATABASE_GROUP_IDS = new Set(['neon', 'turso']);
const BACKEND_PLATFORM_GROUP_IDS = new Set(['supabase', 'firebase']);

const COMMUNICATIONS_GROUP_IDS = new Set(['google', 'gmail', 'meta']);

function deriveCategory(manifest: ProviderManifest): ProviderCategory {
  const id = manifest.provider_id;
  if (REPO_CI_GROUP_IDS.has(id)) return 'repo_ci';
  if (CI_GROUP_IDS.has(id)) return 'ci';
  if (COMMUNICATIONS_GROUP_IDS.has(id)) return 'communications';
  if (INFERENCE_PROVIDER_IDS.has(id)) return 'inference';
  if (COMPUTE_GROUP_IDS.has(id)) return 'compute';
  if (STORAGE_GROUP_IDS.has(id)) return 'storage';
  if (DATABASE_GROUP_IDS.has(id)) return 'databases';
  if (BACKEND_PLATFORM_GROUP_IDS.has(id)) return 'backend_platforms';
  throw new Error(`Provider "${id}" is missing an explicit UI category.`);
}

export const PROVIDER_CATALOG: ProviderCatalogEntry[] = PROVIDER_IDS.map((id) => {
  const m = ALL_PROVIDER_MANIFESTS[id];
  return {
    id: m.provider_id,
    label: m.label,
    category: deriveCategory(m),
    capabilities: m.capabilities,
    quotaUnit: m.quota_unit,
    quotaScope: m.quota_scope,
    apiKeyUrl: m.ui.apiKeyUrl,
    apiKeyLinkLabel: m.ui.apiKeyLinkLabel,
    accountIdLabel: m.ui.accountIdLabel,
    accountIdPlaceholder: m.ui.accountIdPlaceholder,
    tokenLabel: m.ui.tokenLabel,
    tokenPlaceholder: m.ui.tokenPlaceholder,
    hint: m.ui.hint,
    freeTierNote: m.ui.freeTierNote,
    metadataFields: m.ui.metadataFields,
    manifest: m,
  };
});

export const PROVIDER_GROUPS: ReadonlyArray<Pick<ProviderGroup, 'id' | 'label'>> = [
  { id: 'repo_ci', label: 'Repo & CI' },
  { id: 'ci', label: 'CI' },
  { id: 'compute', label: 'Cloud Compute' },
  { id: 'storage', label: 'Storage' },
  { id: 'databases', label: 'Databases' },
  { id: 'backend_platforms', label: 'Backend Platforms' },
  { id: 'inference', label: 'AI & Inference' },
  { id: 'communications', label: 'Platform Integrations' },
];

export function getProviderGroups(): ProviderGroup[] {
  return PROVIDER_GROUPS
    .map((group) => ({
      ...group,
      items: PROVIDER_CATALOG.filter((provider) => provider.category === group.id),
    }))
    .filter((group) => group.items.length > 0);
}

export const COMPUTE_PROVIDERS = PROVIDER_CATALOG.filter((p) => p.category === 'compute');
export const INFERENCE_PROVIDERS = PROVIDER_CATALOG.filter((p) => p.category === 'inference');
// Backward-compatible aggregate for callers that previously treated infrastructure as one group.
export const INFRA_PROVIDERS = PROVIDER_CATALOG.filter(
  (p) => p.category === 'repo_ci' || p.category === 'ci'
);

export function normalizeGroupAlias(raw: string): string {
  return raw
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '_')
    .replace(/^_+/, '')
    .replace(/_+$/, '')
    .slice(0, 48);
}
