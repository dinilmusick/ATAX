import type { ExecutionMode, ProviderCapabilityEntry } from './provider-capability-registry.mjs';

export interface DirectExecutionClientOptions {
  requestGrant: (req: Record<string, unknown>) => Promise<Record<string, unknown>>;
  renewGrant?: (grantId: string, req?: Record<string, unknown>) => Promise<Record<string, unknown>>;
  revokeGrant?: (grantId: string, reason?: string) => Promise<Record<string, unknown>>;
  executeMediated?: (req: Record<string, unknown>) => Promise<Record<string, unknown>>;
  fetchImpl?: typeof fetch;
  now?: () => number;
  renewalBufferMs?: number;
  maxCachedGrants?: number;
  onTelemetry?: (event: Record<string, unknown>) => void;
}

export declare class DirectExecutionClient {
  constructor(options: DirectExecutionClientOptions);
  discoverCapabilities(filters?: Record<string, unknown>): ProviderCapabilityEntry[];
  resolveExecutionMode(provider: string, operation: string): {
    mode: ExecutionMode;
    capability: ProviderCapabilityEntry | null;
    reason: string;
  };
  acquireGrant(request: Record<string, unknown>): Promise<{
    grant: Record<string, unknown>;
    cacheHit: boolean;
    renewed: boolean;
  }>;
  execute(params: Record<string, unknown>): Promise<Record<string, unknown>>;
  revoke(grantId: string, reason?: string): Promise<Record<string, unknown>>;
  clearCache(): void;
  getStats(): {
    directCalls: number;
    signedCalls: number;
    mediatedCalls: number;
    grantIssuances: number;
    grantCacheHits: number;
    grantRenewals: number;
    grantRevocations: number;
    fallbackCount: number;
    cachedGrantCount: number;
  };
}

export declare function createDirectExecutionClient(
  options: DirectExecutionClientOptions,
): DirectExecutionClient;
