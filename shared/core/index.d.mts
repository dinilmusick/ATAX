export const SHARED_CORE_PACKAGE_NAME: string;
export const SHARED_CORE_VERSION: string;
export const SHARED_CORE_CONTRACT_VERSION: string;
export const SHARED_CORE_MIN_COMPATIBLE_VERSION: string;
export const SHARED_CORE_CANONICAL_STATE_AUTHORITY: string;
export const SHARED_CORE_SUPPORTED_PLATFORMS: readonly string[];
export const SHARED_CORE_HEADERS: Readonly<{
  VERSION: string;
  CONTRACT: string;
  PLATFORM: string;
  CONTRACT_DIGEST: string;
  CLIENT_VERSION: string;
}>;
export const SHARED_CORE_MODULE_INVENTORY: Readonly<Record<string, unknown>>;
export const SHARED_CORE_SYSTEM_IDS: readonly string[];
export const SHARED_CORE_CONTRACT_DIGEST: string;
export function computeSharedCoreContractDigest(extraSeed?: string): string;

export const SHARED_CORE_ERROR_CODES: Readonly<Record<string, string>>;
export const SHARED_CORE_ERROR_HTTP_STATUS: Readonly<Record<string, number>>;
export function redactSharedCoreValue<T = unknown>(value: T, depth?: number): T;
export function createSharedCoreError(
  code: string,
  message: string,
  options?: Record<string, unknown>,
): Readonly<{
  ok: false;
  contractVersion: string;
  sharedCoreVersion: string;
  error: Readonly<Record<string, unknown>>;
}>;
export function buildOfflineUnavailabilityReport(input?: Record<string, unknown>): Readonly<Record<string, unknown>>;

export const SHARED_CORE_RECEIPT_SCHEMA_VERSION: string;
export const SHARED_CORE_RECEIPT_DOMAINS: readonly string[];
export const SHARED_CORE_RECEIPT_STATUSES: readonly string[];
export function createSharedCoreReceipt(input?: Record<string, unknown>): Readonly<Record<string, unknown>>;
export function validateSharedCoreReceipt(receipt: unknown): { valid: boolean; errors: string[] };

export const SHARED_CORE_COMPATIBILITY_POLICY: Readonly<Record<string, unknown>>;
export function parseSemver(raw: string): {
  major: number;
  minor: number;
  patch: number;
  prerelease: string | null;
  normalized: string;
} | null;
export function compareSemver(aRaw: unknown, bRaw: unknown): number;
export function evaluateSharedCoreCompatibility(input?: Record<string, unknown>): {
  compatible: boolean;
  status: string;
  action: string;
  serverVersion: string;
  minCompatibleVersion: string;
  clientVersion: string | null;
  platform: string | null;
  contractDigest: string;
  errorEnvelope: Record<string, unknown> | null;
};

export const LOCAL_MCP_CONTRACT_VERSION: string;
export const LOCAL_MCP_ALLOWED_SHARED_TOOLS: readonly string[];
export const LOCAL_MCP_FORBIDDEN_TOOLS: readonly string[];
export function validateLocalMcpAuthContext(auth?: Record<string, unknown>): Record<string, unknown>;
export function evaluateLocalMcpToolAccess(input?: Record<string, unknown>): Record<string, unknown>;

export const SHARED_CORE_API_ENDPOINTS: Readonly<Record<string, string>>;
export const VAULT_SOLE_PROVIDER_CONTRACT: Readonly<Record<string, unknown>>;
export function buildSharedCoreManifest(overrides?: Record<string, unknown>): Readonly<Record<string, unknown>>;
export function validateAgoraWorkerAccess(input?: Record<string, unknown>): Record<string, unknown>;
export function validateVaultBrokerRequest(input?: Record<string, unknown>): Record<string, unknown>;
export function assertCanonicalDurableStateBoundary(storageTarget?: Record<string, unknown>): Record<string, unknown>;

export const gravity: Readonly<Record<string, unknown>>;
export const indra: Readonly<Record<string, unknown>>;
export const christos: Readonly<Record<string, unknown>>;
export const neura: Readonly<Record<string, unknown>>;
export const techne: Readonly<Record<string, unknown>>;
export const hydra: Readonly<Record<string, unknown>>;
export const terra: Readonly<Record<string, unknown>>;
export const ferna: Readonly<Record<string, unknown>>;
export const agora: Readonly<Record<string, unknown>>;
export const vault: Readonly<Record<string, unknown>>;
export const ATAX_SHARED_CORE_SYSTEMS: Readonly<Record<string, Record<string, unknown>>>;
