export function isOwnerPrincipal(env: Record<string, unknown>, principal: { authMethod:string; id:string }): boolean;
export function buildUnifiedAccounts(env: Record<string, unknown>, principal: { authMethod:string; id:string }, usageRows?: unknown[]): Array<{
  id: string | null;
  provider: string;
  alias: string;
  accountId: string | null;
  metadata: Record<string, unknown>;
  policyConstraints: Record<string, unknown>;
  verifiedIdentity: string | null;
  lastProbeOk: boolean | null;
  lastProbeAt: string | null;
  enabled: boolean;
}>;
export function resolveUnifiedCredential(
  env: Record<string, unknown>,
  principal: { authMethod:string; id:string },
  providerRaw: string,
  requestedAlias?: string
): {
  provider: string;
  alias: string;
  token: string;
  accountId?: string | null;
  metadata?: Record<string, unknown>;
  [key: string]: unknown;
};
