export const CONFLICT_POLICIES: readonly ['source_wins', 'fail_on_conflict', 'manual_review'];
export const SYNC_MODES: readonly ['manual', 'scheduled_poll', 'webhook_verified'];
export const VISIBILITY_POLICIES: readonly ['match_source', 'private_only', 'allow_public'];

export interface BackupEndpoint {
  provider: string;
  alias: string;
  repository: string;
  branch?: string;
  visibility?: 'private' | 'public';
  mirrorId?: string | number | null;
  executionSourceAllowed?: boolean;
}

export interface BackupPolicyInput {
  id?: string | null;
  name?: string;
  enabled?: boolean;
  source: BackupEndpoint;
  destinations: BackupEndpoint[];
  syncMode?: 'manual' | 'scheduled_poll' | 'webhook_verified';
  scheduleCron?: string | null;
  branchPolicy?: string;
  refs?: string[];
  visibilityPolicy?: 'match_source' | 'private_only' | 'allow_public';
  lfsPolicy?: string;
  artifactPolicy?: string;
  conflictPolicy?: 'source_wins' | 'fail_on_conflict' | 'manual_review';
}

export interface CredentialEntry {
  token: string;
  accountId?: string | null;
  metadata?: Record<string, unknown>;
}

export function validateBackupPolicy(policyInput: BackupPolicyInput): {
  valid: boolean;
  errors: string[];
  policy: Required<Omit<BackupPolicyInput, 'id' | 'scheduleCron'>> & {
    id: string | null;
    scheduleCron: string | null;
    canonicalSourceLocked: true;
    independentFromCiRouting: true;
  };
};

export function inspectRepositoryRef(
  endpoint: BackupEndpoint,
  credentialEntry: CredentialEntry | null | undefined,
  fetcher?: typeof fetch
): Promise<{
  ok: boolean;
  exists: boolean;
  status: number;
  sha: string | null;
  visibility: string | null;
  defaultBranch?: string;
  error: string | null;
}>;

export function evaluateBackupSyncState(
  policy: { visibilityPolicy: string; conflictPolicy: string },
  sourceState: { ok: boolean; sha?: string | null; visibility?: string | null; error?: string | null },
  destState: { ok: boolean; exists?: boolean; sha?: string | null; visibility?: string | null; error?: string | null }
): {
  status: string;
  conflict: boolean;
  verified: boolean;
  action: string;
  reason: string;
};

export function executeBackupSync(
  policyInput: BackupPolicyInput,
  credentialsByKey: Map<string, CredentialEntry>,
  fetcher?: typeof fetch
): Promise<Record<string, unknown>>;
