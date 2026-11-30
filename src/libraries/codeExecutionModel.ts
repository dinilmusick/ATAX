/**
 * Canonical code-execution routing scaffold.
 *
 * ATAX orchestrates execution; target Services provide runtimes.
 */

import type { AccountReference, TargetEnvironment } from './capabilityModel';

export interface CodeExecutionRequest {
  codeId: string;
  kind: 'script' | 'repository';
  targetEnvironments: TargetEnvironment[];
  preferredEnvironmentIds?: string[];
  input?: unknown;
}

export interface EnvironmentEligibility {
  environmentId: string;
  eligible: boolean;
  reasons: string[];
  serviceIds: string[];
}

export interface ExecutionCandidate {
  environmentId: string;
  serviceId: string;
  account: AccountReference;
  eligible: boolean;
  weight: number;
  remainingQuota?: number;
  quotaUnit?: string;
  resetAt?: string;
  reason?: string;
}

export interface CodeExecutionDecision {
  candidates: ExecutionCandidate[];
  selected?: ExecutionCandidate;
  fallbackUsed: boolean;
}

export function evaluateEnvironmentEligibility(
  request: CodeExecutionRequest,
  environment: TargetEnvironment,
): EnvironmentEligibility {
  const requested = new Set(request.targetEnvironments.map((item) => item.id));
  const eligible = requested.has(environment.id);

  return {
    environmentId: environment.id,
    eligible,
    reasons: eligible ? [] : ['environment_not_declared_by_code_request'],
    serviceIds: environment.serviceIds,
  };
}
