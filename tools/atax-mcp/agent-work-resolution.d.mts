import type {
  IntelligenceFitResult,
  NormalizedIntelligenceRequirement,
} from './intelligence-routing.mjs';

export const WORK_RESOLUTION_CONTRACT_VERSION: 'atax-work-resolution-v1';

export interface WorkClassification {
  readonly socket_type: string;
  readonly work_type: 'vision_decomposition' | 'goal_decomposition' | 'task_execution' | 'system_governance';
  readonly socket_kind: 'decompose' | 'execute';
  readonly execution_mode: 'decompose' | 'execute';
  readonly can_decompose: boolean;
  readonly allowed_child_type: 'vision' | 'goal' | 'task' | null;
  readonly steps: readonly string[];
  readonly required_operations: Readonly<Record<string, string>>;
}

export interface ResolvedWorkCandidate {
  socket_id: string;
  socket_type: string;
  node_key: string;
  title: string;
  description: string;
  system_key: string;
  parent_id: string | null;
  parent_socket_type: string | null;
  status: string;
  priority: string;
  priority_rank: number;
  deadline_at: string | null;
  deadline_expired: boolean;
  urgency: number;
  work_classification: WorkClassification;
  effective_requirement: NormalizedIntelligenceRequirement;
  own_domain_tags: string[];
  inherited_domain_tags: string[];
  domain_tags: string[];
  required_capabilities: string[];
  intelligence_fit: IntelligenceFitResult;
  dependencies: string[];
  blockers: Array<Record<string, unknown>>;
  is_blocked: boolean;
  constraints: string[];
  acceptance_criteria: string[];
  verification_contract: {
    independent_verification_required: boolean;
    evidence_required: boolean;
    self_verification_allowed: boolean;
    verification_operation: string;
  };
  claim_state: {
    claimable: boolean;
    claimed: boolean;
    claimed_by: string | null;
    claimed_at: string | null;
    claim_expires_at: string | null;
    lease_expired: boolean;
    lease_recovery_available: boolean;
  };
  authorization: {
    claim_required: boolean;
    intelligence_match_grants_execution: boolean;
    attachment_grants_execution: boolean;
    claim_operation: string;
    claim_args: {
      level: string;
      socketId: string;
    };
  };
  lineage: Record<string, unknown>;
  source: string;
  updated_at: string | null;
}

export interface AgentWorkResolutionResult {
  contract_version: 'atax-work-resolution-v1';
  adapter: 'internal' | 'external';
  request_id: string | null;
  agent: Record<string, unknown>;
  brains: {
    working_brain_id: string | null;
    long_term_brains: Array<Record<string, unknown>>;
  };
  rules_and_constraints: Array<unknown>;
  memories: Array<unknown>;
  cortex?: Record<string, unknown>;
  context?: Record<string, unknown>;
  candidates: ResolvedWorkCandidate[];
  claimable_candidates: ResolvedWorkCandidate[];
  eligible_candidates: ResolvedWorkCandidate[];
  blocked_candidates: ResolvedWorkCandidate[];
  recommended_candidate: ResolvedWorkCandidate | null;
  model_ranking?: Array<Record<string, unknown>>;
  summary: Record<string, unknown>;
  authorization_policy: Record<string, boolean>;
  provenance: Record<string, unknown>;
  budget: {
    max_chars: number;
    used_chars: number;
    truncated: boolean;
  };
}

export function normalizeAgentIdentityAndProfile(options?: Record<string, unknown>): Record<string, unknown>;
export function classifyWorkSocket(socket?: Record<string, unknown>): WorkClassification;
export function buildSocketHierarchyIndex(
  rawSockets?: Array<Record<string, unknown>>,
  graphNodes?: Array<Record<string, unknown>>,
): {
  socketsByKey: Map<string, Record<string, unknown>>;
  byIdOnly: Map<string, Record<string, unknown>>;
};
export function projectWorkSocketCandidate(options?: Record<string, unknown>): ResolvedWorkCandidate;
export function resolveAgentWork(options?: Record<string, unknown>): Promise<AgentWorkResolutionResult>;
export function claimWorkSocketAtomically(options?: Record<string, unknown>): Promise<{
  claimed: boolean;
  socket: Record<string, unknown> | null;
  claimToken: string | null;
  claimExpiresAt: string | null;
  claimedBy?: string;
  constraints?: string[];
  ruleSets?: Array<Record<string, unknown>>;
  reason: string | null;
}>;
export function commitWorkSocketOutcome(options?: Record<string, unknown>): Promise<{
  committed: boolean;
  node: Record<string, unknown> | null;
  createdChildren: Array<Record<string, unknown>>;
  validatedFlow: Record<string, unknown> | null;
  verification_status: string;
  independent_verification_required: boolean;
}>;
