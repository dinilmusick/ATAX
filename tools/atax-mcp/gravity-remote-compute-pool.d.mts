export function isRemoteWorkerOnline(worker: unknown, nowMs?: number, staleAfterMs?: number): boolean;

export function normalizeRemoteWorkerToGravityDescriptor(
  worker: unknown,
  options?: {
    domain?: string;
    nowMs?: number;
    staleAfterMs?: number;
  }
): Record<string, unknown> | null;

export function createRemoteWorkerResourceSource(options?: {
  id?: string;
  domain?: string;
  workers?: unknown[];
  nowMs?: number;
  staleAfterMs?: number;
}): {
  id: string;
  domains: string[];
  discover: () => Record<string, unknown>[];
};

export function resolveModuleGravityDomain(
  moduleOrCapability?: string,
  workloadType?: string
): string;

export interface UnifiedGravityComputeRoutingResult {
  engine: 'gravity';
  contractVersion: string;
  domain: string;
  gravityDomainType: string;
  profileId: string;
  status: string;
  selected: Record<string, unknown> | null;
  selectedProvider: string | null;
  selectedResourceId: string | null;
  selectedIsRemoteWorker: boolean;
  selectedWorkerId: string | null;
  rankedCandidates: Record<string, unknown>[];
  excludedCandidates: Record<string, unknown>[];
  remoteWorkersConsidered: number;
  onlineRemoteWorkersCount: number;
  accountsConsidered: number;
  fallback: Record<string, unknown> | null;
  decision: Record<string, unknown>;
}

export function routeUnifiedComputeViaGravity(options?: {
  domain?: string;
  accounts?: unknown[];
  remoteWorkers?: unknown[];
  capability?: string;
  request?: Record<string, unknown>;
  nowMs?: number;
  staleAfterMs?: number;
}): Promise<UnifiedGravityComputeRoutingResult>;
