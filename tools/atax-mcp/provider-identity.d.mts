export type IdentityVerificationStatus =
  | 'verified'
  | 'partial'
  | 'unverified'
  | 'invalid_credentials'
  | 'insufficient_scope'
  | 'api_failure'
  | 'unavailable'
  | 'unsupported'
  | 'stale';

export type UnavailableCategory =
  | 'unsupported'
  | 'private_or_hidden'
  | 'missing_scope'
  | 'api_failure'
  | 'unavailable'
  | 'stale'
  | 'invalid_credentials';

export interface FieldProvenance {
  status: 'verified' | 'stale';
  endpoint: string | null;
  method: string;
  scope: string | null;
  observed_at: string | null;
  note?: string;
}

export interface UnavailableReason {
  category: UnavailableCategory;
  reason: string;
  endpoint: string | null;
  required_scope?: string;
  http_status?: number;
}

export interface NormalizedProviderIdentity {
  provider: string;
  alias: string;
  canonical_username: string | null;
  primary_email: string | null;
  display_name: string | null;
  account_name: string | null;
  organization_name: string | null;
  provider_account_id: string | null;
  verification_status: IdentityVerificationStatus;
  verified_at: string | null;
  field_provenance: Record<string, FieldProvenance>;
  unavailable_reasons: Record<string, UnavailableReason>;
  organizations?: Array<{ id: string | null; name: string | null; slug: string | null }>;
}

export const DEFAULT_IDENTITY_MAX_AGE_SECONDS: number;
export const IDENTITY_FIELDS: readonly string[];
export const UNAVAILABLE_CATEGORIES: readonly UnavailableCategory[];

export function sanitizeIdentityText(raw: string, extraSecrets?: string[]): string;
export function evaluateIdentityFreshness(
  identity: NormalizedProviderIdentity | null | undefined,
  options?: { nowMs?: number; maxAgeSeconds?: number }
): {
  fresh: boolean;
  stale: boolean;
  age_seconds: number | null;
  max_age_seconds?: number;
  reason: string | null;
};
export function markIdentityStale(
  identity: NormalizedProviderIdentity,
  reason?: string
): NormalizedProviderIdentity | null;
export function areSameProviderIdentity(
  a: NormalizedProviderIdentity | null | undefined,
  b: NormalizedProviderIdentity | null | undefined
): boolean;
export function refreshProviderIdentity(
  args: {
    provider: string;
    alias: string;
    token: string;
    accountId?: string | null;
    metadata?: Record<string, unknown>;
  },
  cachedIdentity?: NormalizedProviderIdentity | null,
  fetcher?: typeof fetch,
  options?: { nowMs?: number; maxAgeSeconds?: number; forceRefresh?: boolean }
): Promise<{
  refreshed: boolean;
  stale: boolean;
  probe?: Record<string, unknown>;
  identity: NormalizedProviderIdentity;
}>;
export function discoverProviderIdentity(
  args: {
    provider: string;
    alias: string;
    token: string;
    accountId?: string | null;
    metadata?: Record<string, unknown>;
  },
  fetcher?: typeof fetch
): Promise<{
  ok: boolean;
  provider: string;
  alias: string;
  statusCode: number;
  summary: string;
  checkedAt: string;
  apiReachable: boolean;
  authVerified: boolean;
  verifiedIdentity: string | null;
  computeSupported: boolean;
  inferenceSupported: boolean;
  identity: NormalizedProviderIdentity;
}>;
