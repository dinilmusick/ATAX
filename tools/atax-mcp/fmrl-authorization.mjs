/**
 * Canonical FMRL Last-Resort Authorization Boundary
 *
 * Enforces the mandatory two-stage user interaction and non-bypassable execution
 * boundary for disposable public FMRL-* fallback execution:
 *   1. Stage 1 — Explicit user approval after all eligible non-FMRL providers are exhausted.
 *   2. Stage 2 — Explicit FMRL host-account selection (no defaults, no reuse, no rotation).
 *   3. Independent private-source account authorization when distinct from host account.
 *   4. Workload-bound, non-replayable, expiring approval fingerprint verification.
 *   5. Fail-closed behavior for non-interactive MCP clients.
 */

export const FMRL_USER_APPROVAL_PROMPT =
  'No eligible execution provider is currently available. FMRL is the final disposable fallback and may create a temporary public bridge repository. Do you want to use FMRL?';

export const FMRL_ACCOUNT_SELECTION_PROMPT =
  'Select the GitHub account that will host the disposable FMRL infrastructure:';

export const FMRL_STATUS = Object.freeze({
  NORMAL_PROVIDER_EXECUTION: 'normal_provider_execution',
  FMRL_DECISION_REQUIRED: 'fmrl_decision_required',
  USER_APPROVAL_RECEIVED: 'user_approval_received',
  FMRL_ACCOUNT_SELECTION_REQUIRED: 'fmrl_account_selection_required',
  FMRL_AUTHORIZATION_REJECTED: 'fmrl_authorization_rejected',
  FMRL_DISPATCH_PERMITTED: 'fmrl_dispatch_permitted',
});

export const FMRL_DEFAULT_APPROVAL_TTL_MS = 10 * 60 * 1000;

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function sha256Hex(input) {
  const bytes = new TextEncoder().encode(String(input));
  const bitLen = bytes.length * 8;
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(paddedLen - 4, bitLen >>> 0, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const w = new Uint32Array(64);
  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i += 1) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i += 1) {
      const s0 = ((w[i - 15] >>> 7) | (w[i - 15] << 25)) ^ ((w[i - 15] >>> 18) | (w[i - 15] << 14)) ^ (w[i - 15] >>> 3);
      const s1 = ((w[i - 2] >>> 17) | (w[i - 2] << 15)) ^ ((w[i - 2] >>> 19) | (w[i - 2] << 13)) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;
    for (let i = 0; i < 64; i += 1) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;
      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }
    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((n) => n.toString(16).padStart(8, '0'))
    .join('');
}

function randomNonce() {
  if (typeof globalThis.crypto?.randomUUID === 'function') return globalThis.crypto.randomUUID();
  return `fmrl-auth-${Date.now()}-${Math.random().toString(16).slice(2, 12)}`;
}

export function normalizeAccountAlias(value) {
  if (typeof value !== 'string') return '';
  return value.trim().toUpperCase();
}

function stableSortValue(value) {
  if (Array.isArray(value)) {
    return value.map(stableSortValue);
  }
  if (value && typeof value === 'object') {
    const out = {};
    for (const key of Object.keys(value).sort()) {
      const v = value[key];
      if (v !== undefined) out[key] = stableSortValue(v);
    }
    return out;
  }
  return value;
}

/**
 * Normalize the material workload attributes bound to an FMRL approval.
 * Any change to these attributes changes the resulting SHA-256 fingerprint
 * and invalidates any previously granted approval.
 */
export function normalizeFmrlWorkload(workload = {}) {
  const runnerRequirements = {};
  const rawReqs = workload.runnerRequirements || workload.runner_requirements || null;
  if (rawReqs && typeof rawReqs === 'object') {
    Object.assign(runnerRequirements, rawReqs);
  }
  if (workload.os !== undefined && workload.os !== null) runnerRequirements.os = String(workload.os).trim().toLowerCase();
  if (workload.architecture !== undefined && workload.architecture !== null) {
    runnerRequirements.architecture = String(workload.architecture).trim().toLowerCase();
  }
  if (workload.cpu !== undefined && workload.cpu !== null) runnerRequirements.cpu = Number(workload.cpu);
  if (workload.memoryMb !== undefined && workload.memoryMb !== null) runnerRequirements.memoryMb = Number(workload.memoryMb);
  if (workload.memory_mb !== undefined && workload.memory_mb !== null) runnerRequirements.memoryMb = Number(workload.memory_mb);
  if (workload.diskMb !== undefined && workload.diskMb !== null) runnerRequirements.diskMb = Number(workload.diskMb);
  if (workload.disk_mb !== undefined && workload.disk_mb !== null) runnerRequirements.diskMb = Number(workload.disk_mb);
  if (workload.timeoutSeconds !== undefined && workload.timeoutSeconds !== null) {
    runnerRequirements.timeoutSeconds = Number(workload.timeoutSeconds);
  }
  if (workload.timeout_seconds !== undefined && workload.timeout_seconds !== null) {
    runnerRequirements.timeoutSeconds = Number(workload.timeout_seconds);
  }
  const caps = Array.isArray(workload.requiredCapabilities)
    ? workload.requiredCapabilities
    : Array.isArray(workload.required_capabilities)
      ? workload.required_capabilities
      : [];
  if (caps.length > 0) {
    runnerRequirements.requiredCapabilities = [...new Set(caps.map((c) => String(c || '').trim().toLowerCase()).filter(Boolean))].sort();
  }

  return {
    repository: String(workload.repository || '').trim().toLowerCase(),
    ref: String(workload.ref || '').trim().toLowerCase(),
    operation: String(workload.operation || workload.mode || 'direct').trim().toLowerCase(),
    command: String(workload.command || workload.skill_command || '').trim(),
    workflow: String(workload.workflow || '').trim(),
    event: String(workload.event || 'push').trim().toLowerCase(),
    branch: String(workload.branch || '').trim(),
    runner_os: String(workload.runner_os || workload.runnerOs || 'ubuntu-latest').trim().toLowerCase(),
    runner_requirements: stableSortValue(runnerRequirements),
  };
}

export function computeFmrlWorkloadFingerprint(workload = {}) {
  const canonical = normalizeFmrlWorkload(workload);
  return `sha256:${sha256Hex(JSON.stringify(canonical))}`;
}

export function createFmrlReplayRegistry() {
  return {
    consumed: new Map(),
  };
}

export const defaultFmrlReplayRegistry = createFmrlReplayRegistry();

function pruneReplayRegistry(registry, nowMs) {
  if (!registry || !(registry.consumed instanceof Map) || registry.consumed.size < 512) return;
  for (const [key, entry] of registry.consumed.entries()) {
    if (entry && Number.isFinite(entry.expiresAtMs) && entry.expiresAtMs + 60 * 60 * 1000 < nowMs) {
      registry.consumed.delete(key);
    }
  }
}

export function isFmrlNonceConsumed(registry, nonce) {
  if (!registry || !(registry.consumed instanceof Map) || !nonce) return false;
  return registry.consumed.has(String(nonce));
}

export function consumeFmrlApprovalNonce(registry, nonce, fingerprint, expiresAtMs, nowMs = Date.now()) {
  if (!registry || !(registry.consumed instanceof Map)) {
    return { ok: false, code: 'FMRL_REPLAY_REGISTRY_INVALID', reason: 'Invalid FMRL replay registry.' };
  }
  const key = String(nonce || '').trim();
  if (!key) {
    return { ok: false, code: 'FMRL_APPROVAL_NONCE_REQUIRED', reason: 'FMRL approval requires a unique non-replayable nonce.' };
  }
  if (registry.consumed.has(key)) {
    return {
      ok: false,
      code: 'FMRL_APPROVAL_REPLAYED',
      reason: `FMRL approval nonce "${key}" has already been consumed and cannot be replayed.`,
    };
  }
  pruneReplayRegistry(registry, nowMs);
  registry.consumed.set(key, {
    fingerprint,
    consumedAtMs: nowMs,
    expiresAtMs: Number.isFinite(expiresAtMs) ? expiresAtMs : nowMs + FMRL_DEFAULT_APPROVAL_TTL_MS,
  });
  return { ok: true };
}

/**
 * Helper for tests and interactive MCP clients to construct a well-formed,
 * workload-bound FMRL authorization envelope.
 */
export function createFmrlAuthorization({
  workload = {},
  decision = 'approved',
  selectedHostAccount = null,
  sourceAccountAuthorization = null,
  approvedAt = null,
  expiresAt = null,
  ttlMs = FMRL_DEFAULT_APPROVAL_TTL_MS,
  nonce = null,
  interactiveClient = true,
  preflightVerified = true,
  nowMs = Date.now(),
} = {}) {
  const approvedAtMs = approvedAt !== null && approvedAt !== undefined
    ? (typeof approvedAt === 'number' ? approvedAt : Date.parse(String(approvedAt)))
    : nowMs;
  const expiresAtMs = expiresAt !== null && expiresAt !== undefined
    ? (typeof expiresAt === 'number' ? expiresAt : Date.parse(String(expiresAt)))
    : approvedAtMs + ttlMs;
  const fingerprint = computeFmrlWorkloadFingerprint(workload);
  const hostAlias = normalizeAccountAlias(selectedHostAccount);
  const normalizedSourceAuth = sourceAccountAuthorization && typeof sourceAccountAuthorization === 'object'
    ? {
        authorized: sourceAccountAuthorization.authorized === true,
        account: normalizeAccountAlias(sourceAccountAuthorization.account),
        authorized_at: sourceAccountAuthorization.authorized_at || sourceAccountAuthorization.authorizedAt || new Date(approvedAtMs).toISOString(),
        workload_fingerprint: sourceAccountAuthorization.workload_fingerprint || sourceAccountAuthorization.workloadFingerprint || fingerprint,
      }
    : null;

  return {
    decision,
    approved: decision === 'approved',
    approval_id: String(nonce || randomNonce()),
    workload_fingerprint: fingerprint,
    approved_at: new Date(approvedAtMs).toISOString(),
    expires_at: new Date(expiresAtMs).toISOString(),
    selected_host_account: hostAlias || null,
    source_account_authorization: normalizedSourceAuth,
    interactive_client: interactiveClient !== false,
    preflight_verified: preflightVerified !== false,
  };
}

function parseTimestampMs(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim()) {
    const parsed = Date.parse(value.trim());
    if (Number.isFinite(parsed)) return parsed;
  }
  return Number.NaN;
}

function formatEligibleHostAccounts(eligibleHostAccounts = []) {
  return (Array.isArray(eligibleHostAccounts) ? eligibleHostAccounts : [])
    .map((acc) => {
      if (typeof acc === 'string') {
        const alias = normalizeAccountAlias(acc);
        return alias ? { provider: 'github', alias, identity: null, account_id: null } : null;
      }
      if (!acc || typeof acc !== 'object') return null;
      const alias = normalizeAccountAlias(acc.alias || acc.account);
      if (!alias) return null;
      return {
        provider: String(acc.provider || 'github'),
        alias,
        identity: acc.identity ?? acc.verifiedIdentity ?? null,
        account_id: acc.accountId ?? acc.account_id ?? null,
      };
    })
    .filter(Boolean);
}

/**
 * Canonical FMRL authorization gate.
 *
 * Must be enforced both during routing evaluation (consumeNonce: false)
 * and at every actual FMRL dispatch boundary (consumeNonce: true, enforceDispatchPreflight: true).
 */
export function validateFmrlAuthorization({
  workload = {},
  authorization = null,
  eligibleHostAccounts = [],
  sourceAccount = null,
  requiresSourceAccountAuthorization = false,
  interactiveClient = true,
  nowMs = Date.now(),
  consumeNonce = false,
  enforceDispatchPreflight = false,
  replayRegistry = defaultFmrlReplayRegistry,
  preflightCheck = null,
} = {}) {
  const normalizedWorkload = normalizeFmrlWorkload(workload);
  const workloadFingerprint = computeFmrlWorkloadFingerprint(normalizedWorkload);
  const formattedEligible = formatEligibleHostAccounts(eligibleHostAccounts);
  const evaluatedAt = new Date(nowMs).toISOString();

  const auth = authorization && typeof authorization === 'object' ? authorization : null;
  const clientIsInteractive =
    interactiveClient !== false &&
    auth?.interactive_client !== false &&
    auth?.interactiveClient !== false;

  const baseAudit = {
    evaluated_at: evaluatedAt,
    workload_fingerprint: workloadFingerprint,
    repository: normalizedWorkload.repository || null,
    ref: normalizedWorkload.ref || null,
    operation: normalizedWorkload.operation,
    runner_os: normalizedWorkload.runner_os,
    interactive_client: clientIsInteractive,
    approval_state: 'missing',
    selected_host_account: null,
    authorized_source_account: null,
    approval_id: null,
  };

  // Non-interactive clients must ALWAYS fail closed.
  if (!clientIsInteractive) {
    return {
      permitted: false,
      status: FMRL_STATUS.FMRL_AUTHORIZATION_REJECTED,
      code: 'FMRL_NON_INTERACTIVE_CLIENT_BLOCKED',
      requires_user_decision: false,
      stage: 'blocked',
      prompt: null,
      workload_fingerprint: workloadFingerprint,
      eligible_fmrl_host_accounts: [],
      selected_host_account: null,
      authorized_source_account: null,
      reason: 'Client lacks interactive approval capability; failing closed without invoking FMRL.',
      audit: { ...baseAudit, approval_state: 'blocked_non_interactive' },
    };
  }

  // Stage 1: User approval check
  const rawDecision = auth
    ? String(auth.decision || (auth.approved === true ? 'approved' : auth.approved === false ? 'declined' : '')).trim().toLowerCase()
    : '';

  if (!auth || !rawDecision || rawDecision === 'pending') {
    return {
      permitted: false,
      status: FMRL_STATUS.FMRL_DECISION_REQUIRED,
      code: 'FMRL_APPROVAL_REQUIRED',
      requires_user_decision: true,
      stage: 'approval',
      prompt: FMRL_USER_APPROVAL_PROMPT,
      workload_fingerprint: workloadFingerprint,
      eligible_fmrl_host_accounts: [],
      selected_host_account: null,
      authorized_source_account: null,
      reason: 'No eligible non-FMRL execution provider is available. Explicit user approval is required before considering FMRL.',
      audit: { ...baseAudit, approval_state: 'awaiting_approval' },
    };
  }

  if (rawDecision === 'cancelled' || rawDecision === 'canceled') {
    return {
      permitted: false,
      status: FMRL_STATUS.FMRL_AUTHORIZATION_REJECTED,
      code: 'FMRL_USER_CANCELLED',
      requires_user_decision: false,
      stage: 'stopped',
      prompt: null,
      workload_fingerprint: workloadFingerprint,
      eligible_fmrl_host_accounts: [],
      selected_host_account: null,
      authorized_source_account: null,
      reason: 'User cancelled FMRL fallback. Execution did not start.',
      audit: { ...baseAudit, approval_state: 'cancelled' },
    };
  }

  if (rawDecision === 'expired') {
    return {
      permitted: false,
      status: FMRL_STATUS.FMRL_AUTHORIZATION_REJECTED,
      code: 'FMRL_APPROVAL_EXPIRED',
      requires_user_decision: false,
      stage: 'stopped',
      prompt: null,
      workload_fingerprint: workloadFingerprint,
      eligible_fmrl_host_accounts: [],
      selected_host_account: null,
      authorized_source_account: null,
      reason: 'FMRL user approval has expired. Execution did not start.',
      audit: { ...baseAudit, approval_state: 'expired' },
    };
  }

  if (rawDecision === 'declined' || rawDecision === 'denied' || rawDecision === 'no' || auth.approved === false) {
    return {
      permitted: false,
      status: FMRL_STATUS.FMRL_AUTHORIZATION_REJECTED,
      code: 'FMRL_USER_DECLINED',
      requires_user_decision: false,
      stage: 'stopped',
      prompt: null,
      workload_fingerprint: workloadFingerprint,
      eligible_fmrl_host_accounts: [],
      selected_host_account: null,
      authorized_source_account: null,
      reason: 'User declined FMRL fallback. Execution did not start.',
      audit: { ...baseAudit, approval_state: 'declined' },
    };
  }

  if (rawDecision !== 'approved') {
    return {
      permitted: false,
      status: FMRL_STATUS.FMRL_AUTHORIZATION_REJECTED,
      code: 'FMRL_INVALID_DECISION',
      requires_user_decision: false,
      stage: 'stopped',
      prompt: null,
      workload_fingerprint: workloadFingerprint,
      eligible_fmrl_host_accounts: [],
      selected_host_account: null,
      authorized_source_account: null,
      reason: `Unrecognized FMRL approval decision "${rawDecision}". Execution did not start.`,
      audit: { ...baseAudit, approval_state: 'invalid' },
    };
  }

  // Expiry validation
  const expiresAtMs = parseTimestampMs(auth.expires_at ?? auth.expiresAt);
  if (!Number.isFinite(expiresAtMs) || expiresAtMs <= nowMs) {
    return {
      permitted: false,
      status: FMRL_STATUS.FMRL_AUTHORIZATION_REJECTED,
      code: 'FMRL_APPROVAL_EXPIRED',
      requires_user_decision: false,
      stage: 'stopped',
      prompt: null,
      workload_fingerprint: workloadFingerprint,
      eligible_fmrl_host_accounts: [],
      selected_host_account: null,
      authorized_source_account: null,
      reason: 'FMRL user approval is missing a valid future expires_at timestamp or has expired.',
      audit: { ...baseAudit, approval_state: 'expired' },
    };
  }

  // Workload fingerprint binding
  const providedFingerprint = String(auth.workload_fingerprint || auth.workloadFingerprint || '').trim();
  if (!providedFingerprint || providedFingerprint !== workloadFingerprint) {
    return {
      permitted: false,
      status: FMRL_STATUS.FMRL_AUTHORIZATION_REJECTED,
      code: 'FMRL_WORKLOAD_FINGERPRINT_MISMATCH',
      requires_user_decision: false,
      stage: 'stopped',
      prompt: null,
      workload_fingerprint: workloadFingerprint,
      eligible_fmrl_host_accounts: [],
      selected_host_account: null,
      authorized_source_account: null,
      reason: 'FMRL approval does not match the exact workload fingerprint (repository, commit SHA, command, workflow, or runner requirements changed).',
      audit: { ...baseAudit, approval_state: 'fingerprint_mismatch' },
    };
  }

  // Replay protection
  const nonce = String(auth.approval_id || auth.approvalId || auth.nonce || '').trim();
  if (!nonce) {
    return {
      permitted: false,
      status: FMRL_STATUS.FMRL_AUTHORIZATION_REJECTED,
      code: 'FMRL_APPROVAL_NONCE_REQUIRED',
      requires_user_decision: false,
      stage: 'stopped',
      prompt: null,
      workload_fingerprint: workloadFingerprint,
      eligible_fmrl_host_accounts: [],
      selected_host_account: null,
      authorized_source_account: null,
      reason: 'FMRL approval must include a unique non-replayable approval_id/nonce.',
      audit: { ...baseAudit, approval_state: 'missing_nonce' },
    };
  }

  if (isFmrlNonceConsumed(replayRegistry, nonce)) {
    return {
      permitted: false,
      status: FMRL_STATUS.FMRL_AUTHORIZATION_REJECTED,
      code: 'FMRL_APPROVAL_REPLAYED',
      requires_user_decision: false,
      stage: 'stopped',
      prompt: null,
      workload_fingerprint: workloadFingerprint,
      eligible_fmrl_host_accounts: [],
      selected_host_account: null,
      authorized_source_account: null,
      reason: `FMRL approval "${nonce}" has already been used and cannot be replayed.`,
      audit: { ...baseAudit, approval_state: 'replayed', approval_id: nonce },
    };
  }

  // Stage 2: Explicit FMRL host account selection (never default, never reuse, never rotate)
  const selectedHost = normalizeAccountAlias(auth.selected_host_account || auth.selectedHostAccount);
  if (!selectedHost) {
    return {
      permitted: false,
      status: FMRL_STATUS.FMRL_ACCOUNT_SELECTION_REQUIRED,
      code: 'FMRL_ACCOUNT_SELECTION_REQUIRED',
      requires_user_decision: true,
      user_approval_received: true,
      stage: 'account_selection',
      prompt: FMRL_ACCOUNT_SELECTION_PROMPT,
      workload_fingerprint: workloadFingerprint,
      eligible_fmrl_host_accounts: formattedEligible,
      selected_host_account: null,
      authorized_source_account: null,
      reason: 'User approved FMRL. Explicit selection of the FMRL hosting GitHub account is required before dispatch.',
      audit: { ...baseAudit, approval_state: 'approved_awaiting_account', approval_id: nonce },
    };
  }

  if (formattedEligible.length > 0 && !formattedEligible.some((acc) => acc.alias === selectedHost)) {
    return {
      permitted: false,
      status: FMRL_STATUS.FMRL_AUTHORIZATION_REJECTED,
      code: 'FMRL_HOST_ACCOUNT_INELIGIBLE',
      requires_user_decision: false,
      stage: 'stopped',
      prompt: null,
      workload_fingerprint: workloadFingerprint,
      eligible_fmrl_host_accounts: formattedEligible,
      selected_host_account: null,
      authorized_source_account: null,
      reason: `Selected FMRL host account "${selectedHost}" is not among the eligible FMRL hosting accounts. Refusing silent account substitution.`,
      audit: { ...baseAudit, approval_state: 'ineligible_host_account', selected_host_account: selectedHost, approval_id: nonce },
    };
  }

  // Independent private-source account authorization
  const rawSourceAuth = auth.source_account_authorization || auth.sourceAccountAuthorization || null;
  const effectiveSourceAccount = normalizeAccountAlias(
    sourceAccount || (rawSourceAuth && typeof rawSourceAuth === 'object' ? rawSourceAuth.account : '')
  );
  const needsDistinctSourceAuth =
    requiresSourceAccountAuthorization === true ||
    (Boolean(effectiveSourceAccount) && effectiveSourceAccount !== selectedHost);

  if (needsDistinctSourceAuth) {
    const authSourceAlias = normalizeAccountAlias(rawSourceAuth?.account);
    const sourceFp = String(rawSourceAuth?.workload_fingerprint || rawSourceAuth?.workloadFingerprint || '').trim();
    const sourceAuthorized =
      rawSourceAuth?.authorized === true &&
      Boolean(authSourceAlias) &&
      (!effectiveSourceAccount || authSourceAlias === effectiveSourceAccount) &&
      (!sourceFp || sourceFp === workloadFingerprint);

    if (!sourceAuthorized) {
      return {
        permitted: false,
        status: FMRL_STATUS.FMRL_AUTHORIZATION_REJECTED,
        code: 'FMRL_SOURCE_ACCOUNT_AUTHORIZATION_REQUIRED',
        requires_user_decision: true,
        stage: 'source_account_authorization',
        prompt: `Private-source access requires independent authorization for source GitHub account "${effectiveSourceAccount || 'UNKNOWN'}". Selecting FMRL host account "${selectedHost}" does not authorize private-source access.`,
        workload_fingerprint: workloadFingerprint,
        eligible_fmrl_host_accounts: formattedEligible,
        selected_host_account: selectedHost,
        authorized_source_account: null,
        reason: `Independent source-account authorization is required for "${effectiveSourceAccount || 'private source'}" (distinct from FMRL host account "${selectedHost}").`,
        audit: {
          ...baseAudit,
          approval_state: 'source_account_unauthorized',
          selected_host_account: selectedHost,
          approval_id: nonce,
        },
      };
    }
  }

  // Final preflight validation
  if (auth.preflight_verified === false || auth.preflightVerified === false) {
    return {
      permitted: false,
      status: FMRL_STATUS.FMRL_AUTHORIZATION_REJECTED,
      code: 'FMRL_FINAL_PREFLIGHT_FAILED',
      requires_user_decision: false,
      stage: 'stopped',
      prompt: null,
      workload_fingerprint: workloadFingerprint,
      eligible_fmrl_host_accounts: formattedEligible,
      selected_host_account: selectedHost,
      authorized_source_account: effectiveSourceAccount || selectedHost,
      reason: 'FMRL final preflight did not pass. Refusing dispatch.',
      audit: {
        ...baseAudit,
        approval_state: 'preflight_failed',
        selected_host_account: selectedHost,
        authorized_source_account: effectiveSourceAccount || selectedHost,
        approval_id: nonce,
      },
    };
  }

  if (enforceDispatchPreflight) {
    const repo = String(workload.repository || '').trim();
    const sha = String(workload.ref || '').trim();
    if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo) || /\/ATAX$/i.test(repo)) {
      return {
        permitted: false,
        status: FMRL_STATUS.FMRL_AUTHORIZATION_REJECTED,
        code: 'FMRL_FINAL_PREFLIGHT_FAILED',
        requires_user_decision: false,
        stage: 'stopped',
        prompt: null,
        workload_fingerprint: workloadFingerprint,
        eligible_fmrl_host_accounts: formattedEligible,
        selected_host_account: selectedHost,
        authorized_source_account: effectiveSourceAccount || selectedHost,
        reason: 'FMRL final preflight failed: valid non-ATAX owner/name repository is required.',
        audit: { ...baseAudit, approval_state: 'preflight_failed', selected_host_account: selectedHost, approval_id: nonce },
      };
    }
    if (!/^[0-9a-f]{40}$/.test(sha)) {
      return {
        permitted: false,
        status: FMRL_STATUS.FMRL_AUTHORIZATION_REJECTED,
        code: 'FMRL_FINAL_PREFLIGHT_FAILED',
        requires_user_decision: false,
        stage: 'stopped',
        prompt: null,
        workload_fingerprint: workloadFingerprint,
        eligible_fmrl_host_accounts: formattedEligible,
        selected_host_account: selectedHost,
        authorized_source_account: effectiveSourceAccount || selectedHost,
        reason: 'FMRL final preflight failed: exact 40-character lowercase commit SHA is required.',
        audit: { ...baseAudit, approval_state: 'preflight_failed', selected_host_account: selectedHost, approval_id: nonce },
      };
    }
  }

  if (typeof preflightCheck === 'function') {
    const preflightResult = preflightCheck({
      workload: normalizedWorkload,
      selectedHostAccount: selectedHost,
      sourceAccount: effectiveSourceAccount || selectedHost,
    });
    if (preflightResult && preflightResult.ok === false) {
      return {
        permitted: false,
        status: FMRL_STATUS.FMRL_AUTHORIZATION_REJECTED,
        code: 'FMRL_FINAL_PREFLIGHT_FAILED',
        requires_user_decision: false,
        stage: 'stopped',
        prompt: null,
        workload_fingerprint: workloadFingerprint,
        eligible_fmrl_host_accounts: formattedEligible,
        selected_host_account: selectedHost,
        authorized_source_account: effectiveSourceAccount || selectedHost,
        reason: preflightResult.reason || 'FMRL final preflight check failed.',
        audit: { ...baseAudit, approval_state: 'preflight_failed', selected_host_account: selectedHost, approval_id: nonce },
      };
    }
  }

  if (consumeNonce) {
    const consumed = consumeFmrlApprovalNonce(replayRegistry, nonce, workloadFingerprint, expiresAtMs, nowMs);
    if (!consumed.ok) {
      return {
        permitted: false,
        status: FMRL_STATUS.FMRL_AUTHORIZATION_REJECTED,
        code: consumed.code,
        requires_user_decision: false,
        stage: 'stopped',
        prompt: null,
        workload_fingerprint: workloadFingerprint,
        eligible_fmrl_host_accounts: formattedEligible,
        selected_host_account: selectedHost,
        authorized_source_account: effectiveSourceAccount || selectedHost,
        reason: consumed.reason,
        audit: { ...baseAudit, approval_state: 'replayed', selected_host_account: selectedHost, approval_id: nonce },
      };
    }
  }

  const authorizedSource = effectiveSourceAccount || selectedHost;
  return {
    permitted: true,
    status: FMRL_STATUS.FMRL_DISPATCH_PERMITTED,
    code: 'FMRL_DISPATCH_PERMITTED',
    requires_user_decision: false,
    stage: 'dispatching_fmrl',
    prompt: null,
    workload_fingerprint: workloadFingerprint,
    eligible_fmrl_host_accounts: formattedEligible,
    selected_host_account: selectedHost,
    authorized_source_account: authorizedSource,
    nonce,
    reason: `FMRL dispatch permitted for explicitly selected host account ${selectedHost} (source account ${authorizedSource}).`,
    audit: {
      ...baseAudit,
      approval_state: 'approved_and_valid',
      approved_at: auth.approved_at || auth.approvedAt || evaluatedAt,
      expires_at: new Date(expiresAtMs).toISOString(),
      selected_host_account: selectedHost,
      authorized_source_account: authorizedSource,
      approval_id: nonce,
    },
  };
}

export function buildFmrlAuthorizationError(validationResult) {
  const err = new Error(validationResult?.reason || 'FMRL authorization rejected.');
  err.code = validationResult?.code || 'FMRL_AUTHORIZATION_REJECTED';
  err.fmrlAuthorization = validationResult;
  return err;
}
