export declare const FMRL_USER_APPROVAL_PROMPT: string;
export declare const FMRL_ACCOUNT_SELECTION_PROMPT: string;
export declare const FMRL_DEFAULT_APPROVAL_TTL_MS: number;

export declare const FMRL_STATUS: Readonly<{
  NORMAL_PROVIDER_EXECUTION: 'normal_provider_execution';
  FMRL_DECISION_REQUIRED: 'fmrl_decision_required';
  USER_APPROVAL_RECEIVED: 'user_approval_received';
  FMRL_ACCOUNT_SELECTION_REQUIRED: 'fmrl_account_selection_required';
  FMRL_AUTHORIZATION_REJECTED: 'fmrl_authorization_rejected';
  FMRL_DISPATCH_PERMITTED: 'fmrl_dispatch_permitted';
}>;

export type FmrlAuthorizationStatus = (typeof FMRL_STATUS)[keyof typeof FMRL_STATUS];

export interface FmrlSourceAccountAuthorization {
  authorized: boolean;
  account: string;
  authorized_at?: string | number;
  workload_fingerprint?: string;
}

export interface FmrlAuthorizationEnvelope {
  decision?: 'approved' | 'declined' | 'cancelled' | 'canceled' | 'expired' | 'pending' | string;
  approved?: boolean;
  approval_id?: string;
  approvalId?: string;
  nonce?: string;
  workload_fingerprint?: string;
  workloadFingerprint?: string;
  approved_at?: string | number;
  approvedAt?: string | number;
  expires_at?: string | number;
  expiresAt?: string | number;
  selected_host_account?: string | null;
  selectedHostAccount?: string | null;
  source_account_authorization?: FmrlSourceAccountAuthorization | null;
  sourceAccountAuthorization?: FmrlSourceAccountAuthorization | null;
  interactive_client?: boolean;
  interactiveClient?: boolean;
  preflight_verified?: boolean;
  preflightVerified?: boolean;
}

export interface FmrlEligibleHostAccount {
  provider: string;
  alias: string;
  identity: string | null;
  account_id: string | null;
}

export interface FmrlAuthorizationValidationResult {
  permitted: boolean;
  status: FmrlAuthorizationStatus;
  code: string;
  requires_user_decision: boolean;
  user_approval_received?: boolean;
  stage: string;
  prompt: string | null;
  workload_fingerprint: string;
  eligible_fmrl_host_accounts: FmrlEligibleHostAccount[];
  selected_host_account: string | null;
  authorized_source_account: string | null;
  nonce?: string;
  reason: string;
  audit: Record<string, unknown>;
}

export interface FmrlReplayRegistry {
  consumed: Map<string, { fingerprint: string; consumedAtMs: number; expiresAtMs: number }>;
}

export declare const defaultFmrlReplayRegistry: FmrlReplayRegistry;
export declare function createFmrlReplayRegistry(): FmrlReplayRegistry;
export declare function normalizeAccountAlias(value: unknown): string;
export declare function normalizeFmrlWorkload(workload?: Record<string, unknown>): Record<string, unknown>;
export declare function computeFmrlWorkloadFingerprint(workload?: Record<string, unknown>): string;
export declare function isFmrlNonceConsumed(registry: FmrlReplayRegistry, nonce: string): boolean;
export declare function consumeFmrlApprovalNonce(
  registry: FmrlReplayRegistry,
  nonce: string,
  fingerprint: string,
  expiresAtMs?: number,
  nowMs?: number
): { ok: boolean; code?: string; reason?: string };

export declare function createFmrlAuthorization(options?: {
  workload?: Record<string, unknown>;
  decision?: string;
  selectedHostAccount?: string | null;
  sourceAccountAuthorization?: FmrlSourceAccountAuthorization | null;
  approvedAt?: string | number | null;
  expiresAt?: string | number | null;
  ttlMs?: number;
  nonce?: string | null;
  interactiveClient?: boolean;
  preflightVerified?: boolean;
  nowMs?: number;
}): FmrlAuthorizationEnvelope;

export declare function validateFmrlAuthorization(options?: {
  workload?: Record<string, unknown>;
  authorization?: FmrlAuthorizationEnvelope | null;
  eligibleHostAccounts?: Array<string | Record<string, unknown>>;
  sourceAccount?: string | null;
  requiresSourceAccountAuthorization?: boolean;
  interactiveClient?: boolean;
  nowMs?: number;
  consumeNonce?: boolean;
  enforceDispatchPreflight?: boolean;
  replayRegistry?: FmrlReplayRegistry;
  preflightCheck?: ((ctx: {
    workload: Record<string, unknown>;
    selectedHostAccount: string;
    sourceAccount: string;
  }) => { ok: boolean; reason?: string } | void) | null;
}): FmrlAuthorizationValidationResult;

export declare function buildFmrlAuthorizationError(validationResult: FmrlAuthorizationValidationResult): Error & {
  code: string;
  fmrlAuthorization: FmrlAuthorizationValidationResult;
};
