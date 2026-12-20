export interface GravitySelectedAccount {
  resourceId: string;
  provider: string;
  alias: string;
  capability: string;
  eligible: boolean;
  weight: number;
  remaining_native_quota: number | null;
  unit: string;
  reset_at: string | null;
  service_tier: string | null;
  reason: string;
}

export interface GravityCandidateAccount {
  resourceId: string;
  provider: string;
  alias: string;
  eligible: boolean;
  weight: number;
  remaining_native_quota: number | null;
  unit: string;
  service_tier: string | null;
}

export interface GravityComputeRoutingResult {
  engine: 'gravity';
  contractVersion: string;
  profileId: string;
  capability: string;
  status: string;
  lowResourceEdgeFallbackUsed: boolean;
  selected: GravitySelectedAccount | null;
  candidates: GravityCandidateAccount[];
  excludedCandidates: unknown[];
  reason: string | null;
  evaluatedAt: string;
}

export function assertNoSecretsInDescriptor<T>(descriptor: T): T;
export function createInferenceResourceSource(options?: Record<string, unknown>): {
  id: string;
  domains: string[];
  discover: () => unknown[];
};
export function createAccountPoolResourceSource(options?: Record<string, unknown>): {
  id: string;
  domains: string[];
  discover: () => unknown[];
};
export function routeFernaComputeViaGravity(
  accounts?: unknown[],
  request?: object,
  nowMs?: number
): Promise<GravityComputeRoutingResult>;

export function routeCapabilityViaGravity(accounts?: any[], capability?: string, request?: Record<string, any>, nowMs?: number): Promise<Record<string, any>>;
