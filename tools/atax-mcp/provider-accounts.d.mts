import type { NormalizedAccountIdentity, AccountResolutionResult } from './account-identity.d.mts';

export function isOwnerPrincipal(env: Record<string, unknown>, principal: { authMethod:string; id:string }): boolean;
export function buildUnifiedAccounts(env: Record<string, unknown>, principal: { authMethod:string; id:string }, usageRows?: unknown[]): Array<{
  id: string | null;
  provider: string;
  alias: string;
  accountId: string | null;
  metadata: Record<string, unknown>;
  policyConstraints: Record<string, unknown>;
  verifiedIdentity: string | null;
  identity: NormalizedAccountIdentity;
  lastProbeOk: boolean | null;
  lastProbeStatus: number | null;
  lastProbeSummary: string | null;
  lastProbeAt: string | null;
  enabled: boolean;
  capabilities: Record<string, unknown>;
  usageSnapshots: Record<string, unknown>;
  hasCredential: boolean;
}>;
export function resolveUnifiedCredential(
  env: Record<string, unknown>,
  principal: { authMethod: string; id: string },
  providerRaw: string,
  requestedAlias?: string | null
): Record<string, unknown>;
export function resolveUnifiedCredentialAsync(
  env: Record<string, unknown>,
  principal: { authMethod: string; id: string },
  providerRaw: string,
  requestedIdentifier?: string | null,
  options?: {
    identifierType?: string;
    refresh?: boolean;
    requireFresh?: boolean;
    maxAgeSeconds?: number;
    nowMs?: number;
    fetcher?: typeof fetch;
    db?: { rpc: (name: string, params: Record<string, unknown>) => Promise<unknown> } | null;
    probeFn?: (entry: Record<string, unknown>, fetcher?: typeof fetch) => Promise<Record<string, unknown>>;
  }
): Promise<Record<string, unknown> & { identity: NormalizedAccountIdentity; resolution: AccountResolutionResult }>;
export function resolveProviderAccountAsync(
  env: Record<string, unknown>,
  principal: { authMethod: string; id: string },
  providerRaw: string,
  requestedIdentifier?: string | null,
  options?: Record<string, unknown>
): Promise<{
  alias: string;
  token: string;
  accountId: string | null;
  identity: NormalizedAccountIdentity;
  resolution: AccountResolutionResult;
}>;
