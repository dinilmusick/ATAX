/**
 * Karma Engine — Unified ATAX Execution Runtime (karma.v1)
 *
 * Canonical API: execute, get, logs, cancel, collect, listCapabilities, registerAdapter.
 * Gravity is the sole placement authority; retryable failures re-enter Gravity
 * with exclusion hints. Adapters are capability-qualified (never fabricate parity).
 * Pure ES module (Node 22 + Cloudflare Workers safe).
 */

import {
  KARMA_CONTRACT_VERSION,
  KARMA_LIMITS,
  KARMA_STATUSES,
  KARMA_WORKLOAD_KINDS,
  buildKarmaExecutionReceipt,
  classifyProviderFamily,
  evaluateKarmaPolicyBoundaries,
  generateKarmaId,
  isTerminalKarmaStatus,
  normalizeProviderName,
  redactKarmaSecrets,
  validateKarmaAdapter,
  validateKarmaExecutionRequest,
  verifyKarmaArtifact,
} from './contract.mjs';

export class KarmaError extends Error {
  constructor(code, message, { retryable = false, status = 400, details = null } = {}) {
    super(redactKarmaSecrets(String(message || 'Karma execution error')));
    this.name = 'KarmaError';
    this.code = String(code || 'KARMA_ERROR');
    this.retryable = Boolean(retryable);
    this.status = status;
    this.details = details ? redactKarmaSecrets(details) : null;
  }
}

export function createInMemoryKarmaStore() {
  const byId = new Map();
  const byIdempotency = new Map();
  const logsById = new Map();
  const idemKey = (ownerId, key) => `${String(ownerId || 'anon')}::${String(key)}`;

  return {
    async save(record) {
      const copy = structuredClone(redactKarmaSecrets(record));
      byId.set(copy.executionId, copy);
      if (copy.idempotencyKey) {
        byIdempotency.set(idemKey(copy.correlation?.ownerId, copy.idempotencyKey), copy.executionId);
      }
      return copy;
    },
    async get(executionId) {
      const rec = byId.get(String(executionId || ''));
      return rec ? structuredClone(rec) : null;
    },
    async findByIdempotencyKey(ownerId, idempotencyKey) {
      const id = byIdempotency.get(idemKey(ownerId, idempotencyKey));
      return id ? this.get(id) : null;
    },
    async appendLogs(executionId, entries) {
      const key = String(executionId || '');
      const existing = logsById.get(key) || [];
      const merged = existing.concat((Array.isArray(entries) ? entries : []).map((e) => redactKarmaSecrets(e)));
      logsById.set(key, merged);
      return merged.length;
    },
    async getLogs(executionId, { cursor = 0, limit = 100 } = {}) {
      const all = logsById.get(String(executionId || '')) || [];
      const start = Math.max(0, Number(cursor) || 0);
      const bounded = Math.min(KARMA_LIMITS.maxLogPageLimit, Math.max(1, Number(limit) || 100));
      const slice = all.slice(start, start + bounded);
      const next = start + slice.length;
      return { entries: structuredClone(slice), nextCursor: next < all.length ? String(next) : null, hasMore: next < all.length };
    },
    async list({ ownerId = null, limit = 50 } = {}) {
      const results = [];
      for (const rec of byId.values()) {
        if (ownerId && rec.correlation?.ownerId && rec.correlation.ownerId !== ownerId) continue;
        results.push(structuredClone(rec));
      }
      results.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
      return results.slice(0, Math.max(1, Number(limit) || 50));
    },
  };
}

function isRetryableAdapterError(err) {
  if (!err) return false;
  if (typeof err.retryable === 'boolean') return err.retryable;
  const status = Number(err.status || err.httpStatus || 0);
  if ([408, 429, 502, 503, 504].includes(status)) return true;
  const code = String(err.code || '').toUpperCase();
  return /(TIMEOUT|RATE_LIMIT|UNAVAILABLE|CAPACITY|OVERLOADED|ECONNRESET|ETIMEDOUT)/.test(code);
}

function normalizeErrorPayload(err, fallbackCode = 'KARMA_EXECUTION_ERROR') {
  if (!err) return null;
  return redactKarmaSecrets({
    code: String(err.code || fallbackCode),
    message: String(err.message || err),
    retryable: isRetryableAdapterError(err),
    ...(err.details ? { details: err.details } : {}),
  });
}

function assertOwnerAccess(record, context = {}) {
  const recOwner = record?.correlation?.ownerId || null;
  const callerOwner = context?.ownerId || context?.principal?.userId || context?.principal?.subject || null;
  if (recOwner && callerOwner && String(recOwner) !== String(callerOwner) && !context?.isAdmin) {
    throw new KarmaError('KARMA_FORBIDDEN', 'Caller is not authorized to access this Karma execution.', { status: 403 });
  }
  const recTenant = record?.correlation?.tenantId || null;
  const callerTenant = context?.tenantId || null;
  if (recTenant && callerTenant && String(recTenant) !== String(callerTenant) && !context?.isAdmin) {
    throw new KarmaError('KARMA_FORBIDDEN', 'Caller tenant does not match this Karma execution.', { status: 403 });
  }
}

async function resolveVaultSecrets(secretRefs, vaultBroker, context) {
  if (!Array.isArray(secretRefs) || secretRefs.length === 0) return { resolvedEnv: {}, leases: [] };
  if (!vaultBroker || typeof vaultBroker.resolveSecretRef !== 'function') {
    throw new KarmaError('KARMA_VAULT_UNAVAILABLE', 'Secret references require a configured Vault broker.', { status: 503 });
  }
  const resolvedEnv = {};
  const leases = [];
  for (const ref of secretRefs) {
    const resolved = await vaultBroker.resolveSecretRef(ref, context);
    if (!resolved || typeof resolved.value !== 'string' || !resolved.value) {
      throw new KarmaError('KARMA_SECRET_RESOLUTION_FAILED', `Could not resolve Vault secretRef for "${ref.envVar}".`, { status: 400 });
    }
    resolvedEnv[ref.envVar] = resolved.value;
    leases.push({ envVar: ref.envVar, provider: ref.provider, alias: ref.alias, leaseId: resolved.leaseId || null });
  }
  return { resolvedEnv, leases };
}

async function verifyAllArtifacts(artifacts, ownerId) {
  if (!Array.isArray(artifacts) || artifacts.length === 0) {
    return { artifacts: [], verification: { checkedCount: 0, allValid: true, issues: [] } };
  }
  const verified = [];
  const issues = [];
  for (const raw of artifacts) {
    const check = await verifyKarmaArtifact(raw, { expectedOwnerId: ownerId });
    if (!check.valid) issues.push({ artifact: raw?.name || raw?.id || raw?.uri || 'unknown', issues: check.issues });
    verified.push(redactKarmaSecrets({
      id: raw?.id || null,
      name: raw?.name || null,
      uri: raw?.uri || null,
      mimeType: raw?.mimeType || null,
      sizeBytes: check.sizeBytes,
      sha256: check.verifiedSha256,
      verified: check.valid,
      ...(check.issues.length > 0 ? { verificationIssues: check.issues } : {}),
    }));
  }
  return { artifacts: verified, verification: { checkedCount: verified.length, allValid: issues.length === 0, issues } };
}

export function createKarmaEngine({
  placementAuthority,
  store = createInMemoryKarmaStore(),
  adapters = [],
  vaultBroker = null,
  recordOutcome = null,
  now = () => new Date().toISOString(),
} = {}) {
  if (!placementAuthority || typeof placementAuthority.place !== 'function') {
    throw new KarmaError('KARMA_PLACEMENT_AUTHORITY_REQUIRED', 'Karma Engine requires a Gravity placementAuthority.', { status: 500 });
  }

  const adapterMap = new Map();
  const adaptersByProvider = new Map();

  function registerAdapter(adapter) {
    const check = validateKarmaAdapter(adapter);
    if (!check.valid) {
      throw new KarmaError('KARMA_INVALID_ADAPTER', `Invalid Karma adapter: ${check.errors.join(' ')}`, { status: 500, details: check.errors });
    }
    adapterMap.set(adapter.id, adapter);
    for (const rawProvider of adapter.providers) {
      const provider = normalizeProviderName(rawProvider);
      const list = (adaptersByProvider.get(provider) || []).filter((a) => a.id !== adapter.id);
      list.push(adapter);
      adaptersByProvider.set(provider, list);
    }
    return adapter;
  }

  for (const adapter of adapters) registerAdapter(adapter);

  function findAdapter(provider, workloadKind, preferredAdapterId = null) {
    if (preferredAdapterId && adapterMap.has(preferredAdapterId)) {
      const pref = adapterMap.get(preferredAdapterId);
      if (pref.capabilities.workloadKinds.includes(workloadKind)) return pref;
    }
    for (const cand of adaptersByProvider.get(normalizeProviderName(provider)) || []) {
      if (cand.capabilities.workloadKinds.includes(workloadKind)) return cand;
    }
    return null;
  }

  async function safeRecordOutcome(record, success, errorMessage = null, latencyMs = null) {
    if (typeof recordOutcome !== 'function') return;
    try {
      await recordOutcome({
        executionId: record.executionId,
        provider: record.selectedProvider,
        adapterId: record.adapterId,
        adapterFamily: record.adapterFamily,
        opaqueAccountRef: record.opaqueAccountRef,
        opaqueResourceId: record.opaqueResourceId,
        gravityProvenance: record.gravityProvenance,
        status: record.status,
        success: Boolean(success),
        errorMessage: errorMessage ? redactKarmaSecrets(String(errorMessage)) : null,
        latencyMs,
      });
    } catch { /* non-fatal */ }
  }

  async function safeRelease(adapter, record, adapterContext) {
    if (!adapter || typeof adapter.release !== 'function') return;
    if (!adapter.capabilities?.operations?.includes('release')) return;
    if (record.request?.workload?.kind === KARMA_WORKLOAD_KINDS.DEPLOYMENT) return;
    try { await adapter.release(record, adapterContext); } catch { /* best-effort */ }
  }

  async function execute(rawRequest, context = {}) {
    const validation = validateKarmaExecutionRequest(rawRequest);
    if (!validation.valid) {
      throw new KarmaError('KARMA_VALIDATION_ERROR', `Invalid Karma request: ${validation.errors.join(' ')}`, {
        status: 400,
        details: validation.errors,
      });
    }

    const request = validation.normalized;
    const ownerId = request.correlation.ownerId || context?.ownerId || context?.principal?.userId || context?.principal?.subject || null;
    const tenantId = request.correlation.tenantId || context?.tenantId || null;
    request.correlation.ownerId = ownerId;
    request.correlation.tenantId = tenantId;

    if (request.policy.idempotencyKey && typeof store.findByIdempotencyKey === 'function') {
      const existing = await store.findByIdempotencyKey(ownerId, request.policy.idempotencyKey);
      if (existing) {
        assertOwnerAccess(existing, { ...context, ownerId, tenantId });
        return { ...buildKarmaExecutionReceipt(existing), idempotentReplay: true };
      }
    }

    const executionId = generateKarmaId('krm');
    const createdAt = now();
    const maxAttempts = 1 + (request.policy.allowFallback ? request.policy.maxRetries : 0);
    const excludedProviders = new Set();
    const excludedAccounts = new Set();
    const attemptHistory = [];
    const { resolvedEnv, leases } = await resolveVaultSecrets(request.secretRefs, vaultBroker, context);
    let lastError = null;

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      const attemptStartedMs = Date.now();
      let placement;
      try {
        placement = await placementAuthority.place(request, {
          attempt,
          maxAttempts,
          excludedProviders: Array.from(excludedProviders),
          excludedAccounts: Array.from(excludedAccounts),
          context,
        });
      } catch (err) {
        lastError = err instanceof KarmaError ? err : new KarmaError(err?.code || 'KARMA_GRAVITY_PLACEMENT_FAILED', err?.message || 'Gravity placement failed.', { status: err?.status || 503 });
        break;
      }

      if (!placement || !placement.provider) {
        lastError = new KarmaError('KARMA_NO_ELIGIBLE_PLACEMENT', 'Gravity returned no eligible compute placement.', { status: 503 });
        break;
      }

      const selectedProvider = normalizeProviderName(placement.provider);
      const policyCheck = evaluateKarmaPolicyBoundaries({ provider: selectedProvider, request });
      if (!policyCheck.allowed) {
        excludedProviders.add(selectedProvider);
        lastError = new KarmaError(policyCheck.code, policyCheck.reason, { status: 403 });
        attemptHistory.push({ attempt, provider: selectedProvider, outcome: 'policy_rejected', code: policyCheck.code });
        if (request.policy.allowFallback && attempt < maxAttempts) continue;
        break;
      }

      const adapter = findAdapter(selectedProvider, request.workload.kind, placement.adapterId || null);
      if (!adapter) {
        excludedProviders.add(selectedProvider);
        lastError = new KarmaError('KARMA_ADAPTER_UNAVAILABLE', `No Karma adapter for "${selectedProvider}" (${request.workload.kind}).`, { status: 501, retryable: true });
        attemptHistory.push({ attempt, provider: selectedProvider, outcome: 'adapter_unavailable' });
        if (request.policy.allowFallback && attempt < maxAttempts) continue;
        break;
      }

      const record = {
        executionId,
        contractVersion: KARMA_CONTRACT_VERSION,
        status: KARMA_STATUSES.ACCEPTED,
        workloadKind: request.workload.kind,
        idempotencyKey: request.policy.idempotencyKey,
        request: redactKarmaSecrets(request),
        correlation: { ...request.correlation },
        selectedProvider,
        adapterFamily: adapter.family || classifyProviderFamily(selectedProvider),
        adapterId: adapter.id,
        adapterVersion: adapter.version || '1.0.0',
        opaqueAccountRef: placement.opaqueAccountRef || null,
        opaqueResourceId: placement.opaqueResourceId || null,
        gravityProvenance: placement.gravityProvenance || { profileId: request.policy.profile, decisionId: placement.decisionId || null, reason: placement.reason || null, attempt },
        providerExecutionId: null,
        persistentResource: null,
        attemptCount: attempt,
        fencingToken: attempt,
        exitCode: null,
        stdoutPreview: null,
        stderrPreview: null,
        structuredOutput: null,
        artifacts: [],
        usage: null,
        verification: null,
        error: null,
        providerDiagnostics: { attemptHistory, vaultLeaseCount: leases.length },
        createdAt,
        updatedAt: now(),
        startedAt: null,
        completedAt: null,
      };
      await store.save(record);

      const adapterContext = {
        executionId,
        fencingToken: attempt,
        attempt,
        placement,
        request,
        runtimeEnv: { ...request.env, ...resolvedEnv },
        vaultLeases: leases,
        context,
      };

      try {
        if (typeof adapter.prepare === 'function' && adapter.capabilities.operations.includes('prepare')) {
          record.status = KARMA_STATUSES.PREPARING;
          record.updatedAt = now();
          await store.save(record);
          const prepared = await adapter.prepare(adapterContext);
          if (prepared && typeof prepared === 'object') adapterContext.prepared = prepared;
        }

        record.startedAt = now();
        const submitted = await adapter.submit(adapterContext);
        const latencyMs = Date.now() - attemptStartedMs;

        record.status = submitted?.status || KARMA_STATUSES.QUEUED;
        record.providerExecutionId = submitted?.providerExecutionId || record.providerExecutionId;
        record.persistentResource = submitted?.persistentResource || record.persistentResource;
        record.exitCode = typeof submitted?.exitCode === 'number' ? submitted.exitCode : record.exitCode;
        if (typeof submitted?.stdout === 'string') record.stdoutPreview = redactKarmaSecrets(submitted.stdout).slice(0, KARMA_LIMITS.maxLogChunkChars);
        if (typeof submitted?.stderr === 'string') record.stderrPreview = redactKarmaSecrets(submitted.stderr).slice(0, KARMA_LIMITS.maxLogChunkChars);
        if (submitted?.structuredOutput !== undefined) record.structuredOutput = redactKarmaSecrets(submitted.structuredOutput);
        if (submitted?.usage) record.usage = redactKarmaSecrets(submitted.usage);
        record.providerDiagnostics = redactKarmaSecrets({
          ...record.providerDiagnostics,
          ...(submitted?.providerDiagnostics || {}),
          adapterCapabilities: adapter.capabilities.operations,
        });
        record.updatedAt = now();

        if (Array.isArray(submitted?.logs) && submitted.logs.length > 0 && typeof store.appendLogs === 'function') {
          await store.appendLogs(executionId, submitted.logs);
        }
        if (Array.isArray(submitted?.artifacts) && submitted.artifacts.length > 0) {
          const verified = await verifyAllArtifacts(submitted.artifacts, ownerId);
          record.artifacts = verified.artifacts;
          record.verification = verified.verification;
          if (!verified.verification.allValid) {
            record.status = KARMA_STATUSES.FAILED;
            record.error = { code: 'KARMA_ARTIFACT_VERIFICATION_FAILED', message: 'Artifact verification failed.', retryable: false, details: verified.verification.issues };
          }
        }

        if (isTerminalKarmaStatus(record.status)) {
          record.completedAt = now();
          if (submitted?.error && !record.error) record.error = normalizeErrorPayload(submitted.error);
          await store.save(record);
          await safeRecordOutcome(record, record.status === KARMA_STATUSES.SUCCEEDED, record.error?.message || null, latencyMs);
          await safeRelease(adapter, record, adapterContext);
        } else {
          await store.save(record);
        }

        return buildKarmaExecutionReceipt(record);
      } catch (err) {
        const latencyMs = Date.now() - attemptStartedMs;
        const retryable = isRetryableAdapterError(err);
        lastError = err instanceof KarmaError ? err : new KarmaError(err?.code || 'KARMA_ADAPTER_SUBMIT_FAILED', err?.message || `Adapter "${adapter.id}" failed.`, { retryable, status: err?.status || 502, details: err?.details || null });
        attemptHistory.push({ attempt, provider: selectedProvider, adapterId: adapter.id, outcome: 'submit_error', code: lastError.code, retryable });
        await safeRecordOutcome(record, false, lastError.message, latencyMs);
        await safeRelease(adapter, record, adapterContext);

        if (retryable && request.policy.allowFallback && attempt < maxAttempts) {
          if (placement.opaqueAccountRef) excludedAccounts.add(placement.opaqueAccountRef);
          excludedProviders.add(selectedProvider);
          continue;
        }

        record.status = lastError.code.includes('TIMEOUT') ? KARMA_STATUSES.TIMED_OUT : KARMA_STATUSES.FAILED;
        record.error = normalizeErrorPayload(lastError);
        record.completedAt = now();
        record.updatedAt = now();
        await store.save(record);
        return buildKarmaExecutionReceipt(record);
      }
    }

    const failedRecord = {
      executionId,
      contractVersion: KARMA_CONTRACT_VERSION,
      status: KARMA_STATUSES.UNAVAILABLE,
      workloadKind: request.workload.kind,
      idempotencyKey: request.policy.idempotencyKey,
      request: redactKarmaSecrets(request),
      correlation: { ...request.correlation },
      selectedProvider: null,
      adapterFamily: null,
      adapterId: null,
      adapterVersion: null,
      opaqueAccountRef: null,
      opaqueResourceId: null,
      gravityProvenance: null,
      providerExecutionId: null,
      persistentResource: null,
      attemptCount: Math.max(1, attemptHistory.length),
      fencingToken: Math.max(1, attemptHistory.length),
      exitCode: null,
      stdoutPreview: null,
      stderrPreview: null,
      structuredOutput: null,
      artifacts: [],
      usage: null,
      verification: null,
      error: normalizeErrorPayload(lastError, 'KARMA_UNAVAILABLE'),
      providerDiagnostics: { attemptHistory },
      createdAt,
      updatedAt: now(),
      startedAt: null,
      completedAt: now(),
    };
    await store.save(failedRecord);
    return buildKarmaExecutionReceipt(failedRecord);
  }

  async function get(executionId, context = {}) {
    const record = await store.get(executionId);
    if (!record) throw new KarmaError('KARMA_NOT_FOUND', `Karma execution "${executionId}" not found.`, { status: 404 });
    assertOwnerAccess(record, context);
    if (isTerminalKarmaStatus(record.status)) return buildKarmaExecutionReceipt(record);

    const adapter = record.adapterId ? adapterMap.get(record.adapterId) : null;
    if (!adapter || typeof adapter.get !== 'function') return buildKarmaExecutionReceipt(record);

    const live = await adapter.get(record, { context });
    if (live && typeof live === 'object') {
      if (live.status) record.status = live.status;
      if (live.providerExecutionId) record.providerExecutionId = live.providerExecutionId;
      if (live.persistentResource) record.persistentResource = live.persistentResource;
      if (typeof live.exitCode === 'number') record.exitCode = live.exitCode;
      if (typeof live.stdout === 'string') record.stdoutPreview = redactKarmaSecrets(live.stdout).slice(0, KARMA_LIMITS.maxLogChunkChars);
      if (typeof live.stderr === 'string') record.stderrPreview = redactKarmaSecrets(live.stderr).slice(0, KARMA_LIMITS.maxLogChunkChars);
      if (live.structuredOutput !== undefined) record.structuredOutput = redactKarmaSecrets(live.structuredOutput);
      if (live.usage) record.usage = redactKarmaSecrets(live.usage);
      if (live.error) record.error = normalizeErrorPayload(live.error);
      if (live.providerDiagnostics) record.providerDiagnostics = redactKarmaSecrets({ ...(record.providerDiagnostics || {}), ...live.providerDiagnostics });
      if (Array.isArray(live.logs) && live.logs.length > 0 && typeof store.appendLogs === 'function') {
        await store.appendLogs(record.executionId, live.logs);
      }
      if (Array.isArray(live.artifacts) && live.artifacts.length > 0) {
        const verified = await verifyAllArtifacts(live.artifacts, record.correlation?.ownerId || null);
        record.artifacts = verified.artifacts;
        record.verification = verified.verification;
        if (!verified.verification.allValid) {
          record.status = KARMA_STATUSES.FAILED;
          record.error = { code: 'KARMA_ARTIFACT_VERIFICATION_FAILED', message: 'Artifact verification failed.', retryable: false, details: verified.verification.issues };
        }
      }
      record.updatedAt = now();
      if (isTerminalKarmaStatus(record.status)) {
        record.completedAt = record.completedAt || now();
        await safeRecordOutcome(record, record.status === KARMA_STATUSES.SUCCEEDED, record.error?.message || null, null);
        await safeRelease(adapter, record, { context });
      }
      await store.save(record);
    }
    return buildKarmaExecutionReceipt(record);
  }

  async function logs(executionId, options = {}, context = {}) {
    const record = await store.get(executionId);
    if (!record) throw new KarmaError('KARMA_NOT_FOUND', `Karma execution "${executionId}" not found.`, { status: 404 });
    assertOwnerAccess(record, context);

    const limit = Math.min(KARMA_LIMITS.maxLogPageLimit, Math.max(1, Number(options.limit) || 100));
    const cursor = options.cursor ?? null;
    const stream = options.stream ? String(options.stream).toLowerCase() : 'all';
    const adapter = record.adapterId ? adapterMap.get(record.adapterId) : null;
    const supportsLive = Boolean(adapter && adapter.capabilities?.operations?.includes('logs') && typeof adapter.logs === 'function');

    if (supportsLive) {
      const livePage = await adapter.logs(record, { cursor, limit, stream }, { context });
      const entries = (Array.isArray(livePage?.entries) ? livePage.entries : []).map((entry) =>
        redactKarmaSecrets({
          timestamp: entry?.timestamp || now(),
          stream: entry?.stream || 'stdout',
          message: String(entry?.message ?? entry ?? '').slice(0, KARMA_LIMITS.maxLogChunkChars),
        })
      );
      return {
        contractVersion: KARMA_CONTRACT_VERSION,
        executionId: record.executionId,
        supported: true,
        provider: record.selectedProvider,
        adapterId: record.adapterId,
        entries,
        nextCursor: livePage?.nextCursor ?? null,
        hasMore: Boolean(livePage?.hasMore),
        truncated: Boolean(livePage?.truncated),
      };
    }

    const stored = typeof store.getLogs === 'function'
      ? await store.getLogs(record.executionId, { cursor: cursor || 0, limit })
      : { entries: [], nextCursor: null, hasMore: false };
    const entries = stored.entries.length > 0
      ? stored.entries
      : [
          ...(record.stdoutPreview ? [{ timestamp: record.updatedAt, stream: 'stdout', message: record.stdoutPreview }] : []),
          ...(record.stderrPreview ? [{ timestamp: record.updatedAt, stream: 'stderr', message: record.stderrPreview }] : []),
        ];
    return {
      contractVersion: KARMA_CONTRACT_VERSION,
      executionId: record.executionId,
      supported: false,
      unsupportedReason: `Adapter "${record.adapterId || 'unknown'}" does not support live provider logs; returning stored output previews only.`,
      provider: record.selectedProvider,
      adapterId: record.adapterId,
      entries: redactKarmaSecrets(entries),
      nextCursor: stored.nextCursor,
      hasMore: stored.hasMore,
      truncated: false,
    };
  }

  async function cancel(executionId, reason = 'Cancelled by caller', context = {}) {
    const record = await store.get(executionId);
    if (!record) throw new KarmaError('KARMA_NOT_FOUND', `Karma execution "${executionId}" not found.`, { status: 404 });
    assertOwnerAccess(record, context);
    if (isTerminalKarmaStatus(record.status)) {
      return { contractVersion: KARMA_CONTRACT_VERSION, executionId: record.executionId, cancelled: false, alreadyTerminal: true, providerCancelSupported: false, cancellationMode: 'noop_already_terminal', receipt: buildKarmaExecutionReceipt(record) };
    }

    const sanitizedReason = redactKarmaSecrets(String(reason || 'Cancelled by caller'));
    const adapter = record.adapterId ? adapterMap.get(record.adapterId) : null;
    const supportsCancel = Boolean(adapter && adapter.capabilities?.operations?.includes('cancel') && typeof adapter.cancel === 'function');
    const providerCancelResult = supportsCancel ? await adapter.cancel(record, { reason: sanitizedReason }, { context }) : null;

    record.status = KARMA_STATUSES.CANCELLED;
    record.completedAt = now();
    record.updatedAt = now();
    record.error = { code: 'KARMA_CANCELLED', message: sanitizedReason, retryable: false };
    record.providerDiagnostics = redactKarmaSecrets({
      ...(record.providerDiagnostics || {}),
      cancellation: { reason: sanitizedReason, providerCancelSupported: supportsCancel, providerCancelResult },
    });
    await store.save(record);
    await safeRecordOutcome(record, false, sanitizedReason, null);
    await safeRelease(adapter, record, { context });

    return {
      contractVersion: KARMA_CONTRACT_VERSION,
      executionId: record.executionId,
      cancelled: true,
      alreadyTerminal: false,
      providerCancelSupported: supportsCancel,
      cancellationMode: supportsCancel ? 'provider_and_local' : 'local_only',
      receipt: buildKarmaExecutionReceipt(record),
    };
  }

  async function collect(executionId, context = {}) {
    let receipt = await get(executionId, context);
    const record = await store.get(executionId);
    assertOwnerAccess(record, context);

    const adapter = record.adapterId ? adapterMap.get(record.adapterId) : null;
    const supportsCollect = Boolean(adapter && adapter.capabilities?.operations?.includes('collect') && typeof adapter.collect === 'function');
    let stdout = record.stdoutPreview || '';
    let stderr = record.stderrPreview || '';
    let structuredOutput = record.structuredOutput ?? null;

    if (supportsCollect) {
      const collected = await adapter.collect(record, { context });
      if (collected && typeof collected === 'object') {
        if (typeof collected.stdout === 'string') stdout = redactKarmaSecrets(collected.stdout);
        if (typeof collected.stderr === 'string') stderr = redactKarmaSecrets(collected.stderr);
        if (collected.structuredOutput !== undefined) {
          structuredOutput = redactKarmaSecrets(collected.structuredOutput);
          record.structuredOutput = structuredOutput;
        }
        if (Array.isArray(collected.artifacts)) {
          const verified = await verifyAllArtifacts(collected.artifacts, record.correlation?.ownerId || null);
          record.artifacts = verified.artifacts;
          record.verification = verified.verification;
        }
        if (collected.usage) record.usage = redactKarmaSecrets(collected.usage);
        record.updatedAt = now();
        await store.save(record);
        receipt = buildKarmaExecutionReceipt(record);
      }
    }

    return {
      contractVersion: KARMA_CONTRACT_VERSION,
      executionId: record.executionId,
      status: record.status,
      terminal: isTerminalKarmaStatus(record.status),
      collectSupported: supportsCollect,
      exitCode: record.exitCode,
      stdout,
      stderr,
      structuredOutput,
      artifacts: record.artifacts || [],
      verification: record.verification || { checkedCount: 0, allValid: true, issues: [] },
      persistentResource: record.persistentResource || null,
      usage: record.usage || null,
      receipt,
    };
  }

  function listCapabilities() {
    const list = [];
    for (const adapter of adapterMap.values()) {
      list.push({
        id: adapter.id,
        version: adapter.version || '1.0.0',
        family: adapter.family,
        providers: [...adapter.providers],
        capabilities: structuredClone(adapter.capabilities),
      });
    }
    return { contractVersion: KARMA_CONTRACT_VERSION, adapterCount: list.length, adapters: list };
  }

  return { contractVersion: KARMA_CONTRACT_VERSION, registerAdapter, listCapabilities, execute, get, logs, cancel, collect };
}
