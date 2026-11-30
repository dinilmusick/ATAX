export function satisfiesVersionConstraint(actualVersion: string | null | undefined, constraint: string | null | undefined): boolean;

export function evaluateCodeEnvironmentCompatibility(
  codeOrRequest: Record<string, unknown>,
  environment: Record<string, unknown>,
): {
  environmentId: string;
  eligible: boolean;
  reasons: string[];
  serviceIds: string[];
};

export function routeCodeExecution(params: {
  capability?: Record<string, unknown> | null;
  code: Record<string, unknown>;
  operationSlug?: string | null;
  environments?: Array<Record<string, unknown>> | null;
  services?: Array<Record<string, unknown>> | null;
  accounts?: Array<Record<string, unknown>>;
  request?: Record<string, unknown>;
  nowMs?: number;
}): {
  capabilityId: string | null;
  codeId: string;
  kind: 'script' | 'repository';
  operationSlug: string | null;
  candidates: Array<Record<string, unknown>>;
  selected?: Record<string, unknown>;
  fallbackUsed: boolean;
  fallbackChain: Array<Record<string, unknown>>;
  evaluatedAt: string;
};
