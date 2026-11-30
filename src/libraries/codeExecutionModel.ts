/**
 * Canonical code-execution routing contracts.
 *
 * ATAX orchestrates execution; target Services provide runtimes:
 *   Capability -> Code -> Target Environment -> Service -> Account -> gravity -> execution
 */

import type { AccountReference, Code, TargetEnvironment } from './capabilityModel';
import {
  evaluateCodeEnvironmentCompatibility,
  routeCodeExecution,
} from '../../tools/atax-mcp/code-execution-router.mjs';

export interface CodeExecutionRequest {
  codeId: string;
  kind: 'script' | 'repository';
  language?: string;
  runtime?: string;
  runtimeVersion?: string;
  targetEnvironments: TargetEnvironment[];
  preferredEnvironmentIds?: string[];
  unavailableEnvironmentIds?: string[];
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
  serviceType?: 'api' | 'mcp';
  account: AccountReference;
  eligible: boolean;
  weight: number;
  remainingQuota?: number | null;
  quotaTotal?: number | null;
  quotaUsed?: number | null;
  quotaUnit?: string;
  resetAt?: string | null;
  confidence?: string;
  healthState?: string;
  reasons?: string[];
  reason?: string;
}

export interface FallbackChainStep {
  order: number;
  environmentId: string;
  compatible: boolean;
  reasons: string[];
  selected: ExecutionCandidate | null;
}

export interface CodeExecutionDecision {
  capabilityId?: string | null;
  codeId?: string;
  kind?: 'script' | 'repository';
  operationSlug?: string | null;
  candidates: ExecutionCandidate[];
  selected?: ExecutionCandidate;
  fallbackUsed: boolean;
  fallbackChain?: FallbackChainStep[];
  evaluatedAt?: string;
}

export function evaluateEnvironmentEligibility(
  request: CodeExecutionRequest,
  environment: TargetEnvironment,
): EnvironmentEligibility {
  const requested = new Set(request.targetEnvironments.map((item) => item.id));
  if (!requested.has(environment.id)) {
    return {
      environmentId: environment.id,
      eligible: false,
      reasons: ['environment_not_declared_by_code_request'],
      serviceIds: environment.serviceIds,
    };
  }
  return evaluateCodeEnvironmentCompatibility(
    request as unknown as Record<string, unknown>,
    environment as unknown as Record<string, unknown>,
  ) as EnvironmentEligibility;
}

export function routeCodeExecutionRequest(params: {
  code: Code;
  operationSlug?: string | null;
  environments?: TargetEnvironment[] | null;
  accounts?: unknown[];
  request?: Record<string, unknown>;
  nowMs?: number;
}): CodeExecutionDecision {
  return routeCodeExecution(params as never) as unknown as CodeExecutionDecision;
}
