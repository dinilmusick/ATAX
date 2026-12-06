export const VERIFICATION_STATUSES: readonly string[];
export const IDENTIFIER_TYPES: readonly string[];
export const DEFAULT_IDENTITY_TTL_SECONDS: number;

export interface NormalizedAccountIdentity {
  alias: string;
  provider: string;
  verified: boolean;
  verified_at: string | null;
  account_name: string | null;
  display_name: string | null;
  primary_email: string | null;
  organization_name: string | null;
  canonical_username: string | null;
  provider_account_id: string | null;
  verified_identity: string | null;
  organizations: string[];
  teams: string[];
  field_provenance: Record<string, unknown>;
  unavailable_reasons: Record<string, unknown>;
  verification_status:
    | 'verified'
    | 'unverified'
    | 'stale'
    | 'unavailable'
    | 'permission_denied'
    | 'unsupported'
    | 'ambiguous';
}

export interface AccountResolutionResult {
  ok: boolean;
  status: 'resolved' | 'not_found' | 'ambiguous' | 'stale' | 'unavailable' | 'provider_auth_failed';
  provider: string | null;
  identity: NormalizedAccountIdentity | null;
  selected_alias: string | null;
  matched_by: string | null;
  refreshed: boolean;
  multiple_matches: boolean;
  deduplicated_identity: boolean;
  matched_aliases: string[];
  matches: Array<{
    canonical_key: string;
    selected_alias: string;
    aliases: string[];
    matched_by: string;
    identity: NormalizedAccountIdentity;
  }>;
  failure_reason: string | null;
  error: string | null;
}

export function scrubSecretFields<T>(value: T): T;
export function normalizeAccountIdentity(
  raw?: Record<string, unknown> | null,
  defaults?: Record<string, unknown>
): NormalizedAccountIdentity;
export function isIdentityStale(
  identity: NormalizedAccountIdentity | null | undefined,
  options?: { maxAgeSeconds?: number; nowMs?: number }
): boolean;
export function canonicalIdentityKey(
  provider: string,
  identity: Partial<NormalizedAccountIdentity> | null | undefined,
  entry?: Record<string, unknown>
): string;
export function persistAccountIdentity(
  db: { rpc: (name: string, params: Record<string, unknown>) => Promise<unknown> } | null | undefined,
  actorSubject: string | null | undefined,
  provider: string,
  alias: string,
  identity: Partial<NormalizedAccountIdentity>,
  probeResult?: Record<string, unknown> | null
): Promise<{ persisted: boolean; rpc?: string; reason?: string }>;
export function refreshAccountIdentity(
  entry: Record<string, unknown>,
  options?: {
    fetcher?: typeof fetch;
    db?: { rpc: (name: string, params: Record<string, unknown>) => Promise<unknown> } | null;
    actorSubject?: string | null;
    probeFn?: (entry: Record<string, unknown>, fetcher?: typeof fetch) => Promise<Record<string, unknown>>;
  }
): Promise<{
  ok: boolean;
  errorCode: string | null;
  identity: NormalizedAccountIdentity | null;
  probe: Record<string, unknown> | null;
}>;
export function groupAccountsByCanonicalIdentity(entries?: Array<Record<string, unknown>>): Array<{
  canonicalKey: string;
  provider: string;
  identity: NormalizedAccountIdentity;
  entries: Array<{ entry: Record<string, unknown>; identity: NormalizedAccountIdentity }>;
}>;
export function resolveAccountIdentity(options: {
  entries: Array<Record<string, unknown>>;
  provider: string;
  identifier?: string | null;
  identifierType?: string;
  refresh?: boolean;
  requireFresh?: boolean;
  maxAgeSeconds?: number;
  nowMs?: number;
  fetcher?: typeof fetch;
  db?: { rpc: (name: string, params: Record<string, unknown>) => Promise<unknown> } | null;
  actorSubject?: string | null;
  probeFn?: (entry: Record<string, unknown>, fetcher?: typeof fetch) => Promise<Record<string, unknown>>;
}): Promise<AccountResolutionResult>;
