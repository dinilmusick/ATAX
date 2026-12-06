import type { NormalizedProviderIdentity } from './provider-identity.mjs';

export {
  discoverProviderIdentity,
  evaluateIdentityFreshness,
  markIdentityStale,
  refreshProviderIdentity,
  areSameProviderIdentity,
} from './provider-identity.mjs';

export function probeProviderAccount(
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

export function fetchProviderUsageSnapshot(
  args: {
    provider: string;
    alias: string;
    token: string;
    accountId?: string | null;
    metadata?: Record<string, unknown>;
    capability?: string | null;
  },
  fetcher?: typeof fetch
): Promise<Record<string, unknown>>;

export function dispatchRemoteCi(
  routeDecision: Record<string, unknown>,
  credentialEntry: { token: string; accountId?: string | null; metadata?: Record<string, unknown> },
  request?: Record<string, unknown>,
  fetcher?: typeof fetch
): Promise<Record<string, unknown>>;

export function inspectRemoteCi(
  executionRecord: Record<string, unknown>,
  credentialEntry: { token: string; accountId?: string | null; metadata?: Record<string, unknown> } | null | undefined,
  fetcher?: typeof fetch
): Promise<Record<string, unknown>>;

export function listInferenceModels(
  args: { provider:string; alias:string; token:string; metadata?:Record<string,unknown> },
  fetcher?: typeof fetch
): Promise<{ok:boolean;provider:string;alias:string;models:Array<{modelId:string;displayName:string;provider:string;alias:string}>;statusCode:number;summary:string}>;
