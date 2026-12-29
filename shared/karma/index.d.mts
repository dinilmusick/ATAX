export declare const KARMA_CONTRACT_VERSION: 'karma.v1';

export type KarmaStatus =
  | 'accepted'
  | 'queued'
  | 'preparing'
  | 'running'
  | 'succeeded'
  | 'failed'
  | 'cancelled'
  | 'timed_out'
  | 'unavailable';

export type KarmaWorkloadKind =
  | 'code'
  | 'script'
  | 'command'
  | 'build_test'
  | 'artifact'
  | 'deployment';

export type KarmaAdapterFamily =
  | 'atax_remote'
  | 'cloud_sandbox'
  | 'non_repo_ci'
  | 'repo_ci'
  | 'edge_serverless'
  | 'persistent_hosting';

export type KarmaAdapterOperation =
  | 'prepare'
  | 'submit'
  | 'get'
  | 'logs'
  | 'collect'
  | 'cancel'
  | 'release';

export interface KarmaSecretRef {
  envVar: string;
  provider: string;
  alias: string;
  field?: string;
}

export interface KarmaExecutionRequest {
  workload: {
    kind: KarmaWorkloadKind;
    source?: {
      inline?: string;
      repository?: string;
      ref?: string;
      artifactRef?: string;
      artifactSha256?: string;
      image?: string;
    };
    runtime?: string | null;
    entrypoint?: string | null;
    command?: string | null;
    args?: string[];
    cwd?: string | null;
    deployment?: Record<string, unknown> | null;
  };
  requirements?: {
    architecture?: string | string[];
    os?: string | null;
    cpu?: number | null;
    memoryMb?: number | null;
    diskMb?: number | null;
    network?: string;
    persistence?: string;
    capabilities?: string[];
    target?: {
      provider?: string | null;
      account?: string | null;
      workerId?: string | null;
      resourceId?: string | null;
      region?: string | null;
    } | null;
  };
  env?: Record<string, string>;
  secretRefs?: KarmaSecretRef[];
  policy?: {
    profile?: string;
    domain?: string | null;
    timeoutSeconds?: number;
    maxRetries?: number;
    idempotencyKey?: string | null;
    allowFallback?: boolean;
    repositoryLifecycleScoped?: boolean;
    supabaseLightweightApproved?: boolean;
    preferredProviders?: string[];
  };
  correlation?: {
    workflowId?: string | null;
    runId?: string | null;
    nodeId?: string | null;
    ownerId?: string | null;
    tenantId?: string | null;
    module?: string | null;
  };
}

export interface KarmaExecutionReceipt {
  contractVersion: 'karma.v1';
  executionId: string;
  status: KarmaStatus;
  workloadKind: KarmaWorkloadKind | null;
  idempotencyKey: string | null;
  idempotentReplay?: boolean;
  correlation: Record<string, unknown>;
  placement: {
    provider: string | null;
    adapterFamily: KarmaAdapterFamily | null;
    adapterId: string | null;
    adapterVersion: string;
    opaqueAccountRef: string | null;
    opaqueResourceId: string | null;
    gravity: Record<string, unknown> | null;
  };
  providerExecutionId: string | null;
  persistentResource: Record<string, unknown> | null;
  attemptCount: number;
  fencingToken: number;
  exitCode: number | null;
  stdoutPreview: string | null;
  stderrPreview: string | null;
  structuredOutput: unknown;
  artifacts: Array<Record<string, unknown>>;
  usage: Record<string, unknown> | null;
  verification: Record<string, unknown> | null;
  error: Record<string, unknown> | null;
  providerDiagnostics: Record<string, unknown> | null;
  timestamps: {
    createdAt: string | null;
    updatedAt: string | null;
    startedAt: string | null;
    completedAt: string | null;
  };
}

export interface KarmaAdapter {
  id: string;
  version?: string;
  family: KarmaAdapterFamily;
  providers: string[];
  capabilities: {
    workloadKinds: KarmaWorkloadKind[];
    operations: KarmaAdapterOperation[];
    persistentSemantics?: boolean;
    maxTimeoutSeconds?: number;
    notes?: string;
  };
  prepare?: (ctx: Record<string, unknown>) => Promise<Record<string, unknown> | void>;
  submit: (ctx: Record<string, unknown>) => Promise<Record<string, unknown>>;
  get: (record: Record<string, unknown>, ctx: Record<string, unknown>) => Promise<Record<string, unknown>>;
  logs?: (record: Record<string, unknown>, opts: Record<string, unknown>, ctx: Record<string, unknown>) => Promise<Record<string, unknown>>;
  collect?: (record: Record<string, unknown>, ctx: Record<string, unknown>) => Promise<Record<string, unknown>>;
  cancel?: (record: Record<string, unknown>, opts: Record<string, unknown>, ctx: Record<string, unknown>) => Promise<Record<string, unknown>>;
  release?: (record: Record<string, unknown>, ctx: Record<string, unknown>) => Promise<void>;
}

export interface KarmaEngine {
  contractVersion: 'karma.v1';
  registerAdapter(adapter: KarmaAdapter): KarmaAdapter;
  listCapabilities(): { contractVersion: 'karma.v1'; adapterCount: number; adapters: Array<Record<string, unknown>> };
  execute(request: KarmaExecutionRequest, context?: Record<string, unknown>): Promise<KarmaExecutionReceipt>;
  get(executionId: string, context?: Record<string, unknown>): Promise<KarmaExecutionReceipt>;
  logs(executionId: string, options?: { cursor?: string | number | null; limit?: number; stream?: string }, context?: Record<string, unknown>): Promise<Record<string, unknown>>;
  cancel(executionId: string, reason?: string, context?: Record<string, unknown>): Promise<Record<string, unknown>>;
  collect(executionId: string, context?: Record<string, unknown>): Promise<Record<string, unknown>>;
}

export declare const KARMA_STATUSES: Record<string, KarmaStatus>;
export declare const KARMA_STATUS_LIST: readonly KarmaStatus[];
export declare const TERMINAL_KARMA_STATUSES: readonly KarmaStatus[];
export declare const KARMA_WORKLOAD_KINDS: Record<string, KarmaWorkloadKind>;
export declare const KARMA_WORKLOAD_KIND_LIST: readonly KarmaWorkloadKind[];
export declare const KARMA_ADAPTER_FAMILIES: Record<string, KarmaAdapterFamily>;
export declare const KARMA_ADAPTER_FAMILY_LIST: readonly KarmaAdapterFamily[];
export declare const KARMA_ADAPTER_OPERATIONS: readonly KarmaAdapterOperation[];
export declare const KARMA_EXCLUDED_PROVIDERS: readonly string[];
export declare const KARMA_FMRL_PROVIDERS: readonly string[];
export declare const KARMA_SUPABASE_PROVIDERS: readonly string[];
export declare const KARMA_LIMITS: Record<string, number>;

export declare function isTerminalKarmaStatus(status: unknown): boolean;
export declare function normalizeProviderName(provider: unknown): string;
export declare function isExcludedKarmaProvider(provider: unknown): boolean;
export declare function isFmrlProvider(provider: unknown): boolean;
export declare function isSupabaseProvider(provider: unknown): boolean;
export declare function classifyProviderFamily(provider: unknown): KarmaAdapterFamily | null;
export declare function redactKarmaSecrets<T>(value: T, depth?: number): T;
export declare function computeSha256Hex(input: string | Uint8Array | unknown): Promise<string>;
export declare function generateKarmaId(prefix?: string): string;
export declare function evaluateKarmaPolicyBoundaries(opts?: { provider?: string | null; request?: KarmaExecutionRequest | null }): { allowed: boolean; code: string | null; reason: string | null };
export declare function validateKarmaExecutionRequest(rawRequest: unknown): { valid: boolean; errors: string[]; normalized: KarmaExecutionRequest | null };
export declare function validateKarmaAdapter(adapter: unknown): { valid: boolean; errors: string[] };
export declare function verifyKarmaArtifact(artifact: unknown, opts?: { expectedOwnerId?: string | null; maxBytes?: number }): Promise<{ valid: boolean; issues: string[]; sizeBytes: number | null; verifiedSha256: string | null }>;
export declare function buildKarmaExecutionReceipt(record: Record<string, unknown>): KarmaExecutionReceipt;

export declare class KarmaError extends Error {
  code: string;
  retryable: boolean;
  status: number;
  details: unknown;
  constructor(code: string, message: string, opts?: { retryable?: boolean; status?: number; details?: unknown });
}

export declare function createInMemoryKarmaStore(): Record<string, unknown>;
export declare function createKarmaEngine(opts: {
  placementAuthority: { place(request: KarmaExecutionRequest, opts?: Record<string, unknown>): Promise<Record<string, unknown>> };
  store?: Record<string, unknown>;
  adapters?: KarmaAdapter[];
  vaultBroker?: { resolveSecretRef(ref: KarmaSecretRef, ctx?: Record<string, unknown>): Promise<{ value: string; leaseId?: string | null }> } | null;
  recordOutcome?: ((outcome: Record<string, unknown>) => Promise<void> | void) | null;
  now?: () => string;
}): KarmaEngine;
