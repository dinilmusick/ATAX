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

export type ProviderCategory = 'infra' | 'compute' | 'inference';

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

const COMPUTE_GROUP_IDS = new Set([
  'fly',
  'render',
  'northflank',
  'railway',
  'koyeb',
  'google_cloud',
]);

function deriveCategory(manifest: ProviderManifest): ProviderCategory {
  if (INFERENCE_PROVIDER_IDS.has(manifest.provider_id)) return 'inference';
  if (COMPUTE_GROUP_IDS.has(manifest.provider_id)) return 'compute';
  return 'infra';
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

export const COMPUTE_PROVIDERS = PROVIDER_CATALOG.filter((p) => p.category === 'compute');
export const INFERENCE_PROVIDERS = PROVIDER_CATALOG.filter((p) => p.category === 'inference');
export const INFRA_PROVIDERS = PROVIDER_CATALOG.filter((p) => p.category === 'infra');

export function normalizeGroupAlias(raw: string): string {
  return raw
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '_')
    .replace(/^_+/, '')
    .replace(/_+$/, '')
    .slice(0, 48);
}
