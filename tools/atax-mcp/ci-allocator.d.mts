export const SUPPORTED_CI_PROVIDERS: readonly string[];

export interface CiAccountRuntimeState {
  dispatchCount: number;
  activeCount: number;
  consecutiveErrors: number;
  lastDispatchedAt: number | null;
  cooldownUntil: number | null;
  rateLimitedUntil: number | null;
  unhealthyUntil: number | null;
  healthState: 'healthy' | 'degraded' | 'unhealthy' | 'rate_limited';
  lastError: string | null;
  lastStatusCode: number | null;
  rateLimitRemaining: number | null;
  rateLimitLimit: number | null;
  rateLimitResetAt: string | null;
}

export interface CiAllocationState {
  accounts: Map<string, CiAccountRuntimeState>;
}

export const defaultCiAllocationState: CiAllocationState;
export function createCiAllocationState(): CiAllocationState;
export function resetCiAllocationState(state?: CiAllocationState): void;
export function getCiAccountRuntimeState(
  state: CiAllocationState | undefined,
  provider: string,
  alias: string
): CiAccountRuntimeState;
export function recordCiAllocationOutcome(
  state: CiAllocationState | undefined,
  provider: string,
  alias: string,
  outcome?: Record<string, unknown>,
  nowMs?: number
): CiAccountRuntimeState | null;
export function applyAllocationStateToAccounts(
  accounts: Array<Record<string, unknown>>,
  state?: CiAllocationState,
  nowMs?: number
): Array<Record<string, unknown>>;
export function resolveCiAccountIdentities(
  accounts: Array<Record<string, unknown>>,
  options?: {
    fetcher?: typeof fetch;
    probeFn?: (args: Record<string, unknown>, fetcher?: typeof fetch) => Promise<Record<string, unknown>>;
    resolveCredentialFn?: ((provider: string, alias: string) => Record<string, unknown>) | null;
    resolveMissing?: boolean;
  }
): Promise<Array<Record<string, unknown>>>;
export function buildCiAccountInventory(
  accounts: Array<Record<string, unknown>>,
  request?: Record<string, unknown>,
  options?: { allocationState?: CiAllocationState; nowMs?: number }
): Record<string, unknown>;
export function allocateCiExecution(
  accounts: Array<Record<string, unknown>>,
  request?: Record<string, unknown>,
  options?: { allocationState?: CiAllocationState; nowMs?: number }
): Record<string, unknown>;
export function executeCiWithFailover(options: {
  accounts: Array<Record<string, unknown>>;
  request?: Record<string, unknown>;
  resolveCredential: (provider: string, alias: string) => { token: string; accountId?: string | null; metadata?: Record<string, unknown> };
  dispatchFn?: (decision: Record<string, unknown>, cred: Record<string, unknown>, request?: Record<string, unknown>, fetcher?: typeof fetch) => Promise<Record<string, unknown>>;
  allocationState?: CiAllocationState;
  fetcher?: typeof fetch;
  nowMs?: number;
  maxAttempts?: number;
}): Promise<Record<string, unknown>>;
