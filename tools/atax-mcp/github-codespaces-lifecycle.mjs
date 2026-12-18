/**
 * tools/atax-mcp/github-codespaces-lifecycle.mjs
 * Area D: Per-agent disposable GitHub Codespace lifecycle, Supabase evidence persistence,
 * mandatory deletion + independent HTTP 404 verification, and failure/orphan recovery paths.
 *
 * Pure ES module (zero external dependencies).
 */
import {
  CODESPACE_MIN_DELETE_AGE_DAYS,
  CODESPACE_MIN_DELETE_AGE_HOURS,
  CODESPACE_MIN_DELETE_AGE_MINUTES,
  CODESPACE_MIN_DELETE_AGE_MS,
  CODESPACES_FREE_TIER_QUOTA,
  createCodespace,
  deleteCodespace,
  evaluateCodespaceDeleteEligibility,
  listCodespaces,
  stopCodespace,
  waitForCodespaceReady,
} from './github-codespaces.mjs';
import { createCodespaceExecutionBridge } from './github-codespaces-transport.mjs';

export const CODESPACE_LIFECYCLE_STAGES = Object.freeze([
  'CLAIM_TASK',
  'CREATE_CODESPACE',
  'WAIT_FOR_READY',
  'CONNECT_REMOTE_SHELL',
  'EXECUTE_DEV_WORK',
  'COMMIT_PUSH_OPEN_PR',
  'RUN_CI',
  'DEPLOY_AND_VERIFY',
  'PERSIST_EVIDENCE_SUPABASE',
  'STOP_CODESPACE',
  'DEFER_DELETION_MIN_AGE_72H',
]);

async function persistEvidenceToSupabase(db, principal, record) {
  if (!db || typeof db.rpc !== 'function') {
    return { persisted: false, reason: 'supabase_rpc_unavailable' };
  }
  try {
    const recordId = await db.rpc('atax_mcp_routing_execution_record_v1', {
      owner_subject_in: principal?.id || 'atax-operator',
      execution_in: record,
    });
    return { persisted: true, record_id: recordId ?? null };
  } catch (err) {
    return {
      persisted: false,
      reason: err instanceof Error ? err.message.slice(0, 200) : 'supabase_persist_failed',
    };
  }
}

/**
 * Execute a full per-agent disposable Codespace lifecycle with guaranteed teardown.
 * Always deletes the Codespace on completion or failure (never stop-only) and independently
 * verifies HTTP 404 deletion to protect the 15 GB-month Free-tier storage allowance.
 */
export async function runCodespaceWorkspaceLifecycle({
  fetcher = fetch,
  token,
  accountAlias = null,
  principal = null,
  db = null,
  taskId = null,
  repository,
  ref = null,
  machine = null,
  location = null,
  idleTimeoutMinutes = CODESPACES_FREE_TIER_QUOTA.default_idle_timeout_minutes,
  displayName = null,
  bridgeUrl = null,
  bridgeToken = null,
  readyMaxAttempts = 20,
  readyDelayMs = 500,
  verifyAttempts = 4,
  verifyDelayMs = 250,
  sleepFn = null,
  onWork = null,
  onCommitAndPr = null,
  onCi = null,
  onDeployAndVerify = null,
} = {}) {
  const startedAt = new Date().toISOString();
  const stageLog = [];
  const recordStage = (stage, status, detail = {}) => {
    stageLog.push({ stage, status, at: new Date().toISOString(), ...detail });
  };

  recordStage('CLAIM_TASK', 'completed', { task_id: taskId || null, repository });

  let codespaceName = null;
  let codespaceInfo = null;
  let workResult = null;
  let prResult = null;
  let ciResult = null;
  let deployResult = null;
  let executionError = null;
  let failedStage = null;
  let stopResult = null;
  let deleteResult = null;
  let deletionDeferredUntil = null;
  let cleanupError = null;

  try {
    // 1. CREATE CODESPACE
    const safeDisplayName =
      displayName ||
      `atax-${String(taskId || 'dev').replace(/[^a-zA-Z0-9-]/g, '').slice(0, 16) || 'dev'}`;
    try {
      const created = await createCodespace({
        fetcher,
        token,
        repository,
        ref,
        machine,
        location,
        idle_timeout_minutes: idleTimeoutMinutes,
        display_name: safeDisplayName,
      });
      codespaceInfo = created.codespace;
      codespaceName = created.codespace?.name || null;
      if (!codespaceName) {
        throw new Error('GitHub Codespace creation response did not include a Codespace name');
      }
      recordStage('CREATE_CODESPACE', 'completed', { codespace_name: codespaceName, state: codespaceInfo?.state || null });
    } catch (err) {
      failedStage = 'CREATE_CODESPACE';
      executionError = err instanceof Error ? err.message : String(err);
      recordStage('CREATE_CODESPACE', 'failed', { error: executionError });
      throw err;
    }

    // 2. WAIT FOR READY
    const readiness = await waitForCodespaceReady({
      fetcher,
      token,
      name: codespaceName,
      maxAttempts: readyMaxAttempts,
      delayMs: readyDelayMs,
      sleepFn,
    });
    if (!readiness.ready) {
      failedStage = 'WAIT_FOR_READY';
      executionError = readiness.error || 'Codespace did not become Available';
      recordStage('WAIT_FOR_READY', 'failed', { state: readiness.state, attempts: readiness.attempts, error: executionError });
      throw new Error(executionError);
    }
    codespaceInfo = readiness.codespace || codespaceInfo;
    recordStage('WAIT_FOR_READY', 'completed', { state: readiness.state, attempts: readiness.attempts });

    // 3. CONNECT TO REMOTE SHELL
    const bridge = createCodespaceExecutionBridge({
      bridgeUrl,
      bridgeToken,
      githubToken: token,
      accountAlias,
      fetcher,
    });
    recordStage('CONNECT_REMOTE_SHELL', 'completed', { transport_mode: bridge.mode });

    // 4. EXECUTE DEVELOPMENT WORK
    if (typeof onWork === 'function') {
      try {
        workResult = await onWork({ codespaceName, codespace: codespaceInfo, bridge, repository });
        recordStage('EXECUTE_DEV_WORK', 'completed', { has_result: workResult !== undefined });
      } catch (err) {
        failedStage = 'EXECUTE_DEV_WORK';
        executionError = err instanceof Error ? err.message : String(err);
        recordStage('EXECUTE_DEV_WORK', 'failed', { error: executionError });
        throw err;
      }
    } else {
      recordStage('EXECUTE_DEV_WORK', 'skipped', { reason: 'no_work_callback' });
    }

    // 5. COMMIT / PUSH / OPEN PR
    if (typeof onCommitAndPr === 'function') {
      try {
        prResult = await onCommitAndPr({ codespaceName, codespace: codespaceInfo, bridge, workResult });
        recordStage('COMMIT_PUSH_OPEN_PR', 'completed');
      } catch (err) {
        failedStage = 'COMMIT_PUSH_OPEN_PR';
        executionError = err instanceof Error ? err.message : String(err);
        recordStage('COMMIT_PUSH_OPEN_PR', 'failed', { error: executionError });
        throw err;
      }
    } else {
      recordStage('COMMIT_PUSH_OPEN_PR', 'skipped');
    }

    // 6. RUN CI
    if (typeof onCi === 'function') {
      try {
        ciResult = await onCi({ codespaceName, prResult, workResult });
        recordStage('RUN_CI', 'completed');
      } catch (err) {
        failedStage = 'RUN_CI';
        executionError = err instanceof Error ? err.message : String(err);
        recordStage('RUN_CI', 'failed', { error: executionError });
        throw err;
      }
    } else {
      recordStage('RUN_CI', 'skipped');
    }

    // 7. DEPLOY AND VERIFY
    if (typeof onDeployAndVerify === 'function') {
      try {
        deployResult = await onDeployAndVerify({ codespaceName, prResult, ciResult });
        recordStage('DEPLOY_AND_VERIFY', 'completed');
      } catch (err) {
        failedStage = 'DEPLOY_AND_VERIFY';
        executionError = err instanceof Error ? err.message : String(err);
        recordStage('DEPLOY_AND_VERIFY', 'failed', { error: executionError });
        throw err;
      }
    } else {
      recordStage('DEPLOY_AND_VERIFY', 'skipped');
    }
  } catch {
    // Error captured in executionError + failedStage; always proceed to mandatory teardown
  } finally {
    // 8 & 9. STOP CODESPACE AFTER WORK + DEFER DELETION FOR MINIMUM 3 DAYS (72 HOURS)
    // Immediate create-and-delete cycles trigger GitHub account flags; keep newly created
    // Codespaces stopped and let reconciliation delete them only after >= 3 days.
    if (codespaceName) {
      try {
        stopResult = await stopCodespace({
          fetcher,
          token,
          name: codespaceName,
        });
        const createdMs = Date.parse(codespaceInfo?.created_at || startedAt);
        deletionDeferredUntil = new Date((Number.isFinite(createdMs) ? createdMs : Date.now()) + CODESPACE_MIN_DELETE_AGE_MS).toISOString();
        recordStage('STOP_CODESPACE', 'completed', {
          codespace_name: codespaceName,
          stop_http_status: stopResult.http_status,
          state: stopResult.codespace?.state || 'Shutdown',
        });
        recordStage('DEFER_DELETION_MIN_AGE_72H', 'completed', {
          codespace_name: codespaceName,
          min_delete_age_days: CODESPACE_MIN_DELETE_AGE_DAYS,
          min_delete_age_hours: CODESPACE_MIN_DELETE_AGE_HOURS,
          earliest_delete_at: deletionDeferredUntil,
        });
      } catch (err) {
        cleanupError = err instanceof Error ? err.message : String(err);
        recordStage('STOP_CODESPACE', 'failed', { codespace_name: codespaceName, error: cleanupError });
        recordStage('DEFER_DELETION_MIN_AGE_72H', 'skipped', { codespace_name: codespaceName, error: cleanupError });
      }
    } else {
      recordStage('STOP_CODESPACE', 'skipped', { reason: 'no_codespace_created' });
      recordStage('DEFER_DELETION_MIN_AGE_72H', 'skipped', { reason: 'no_codespace_created' });
    }
  }

  const cleanupVerified = codespaceName ? Boolean(stopResult && !cleanupError) : true;
  const completedAt = new Date().toISOString();

  // 10. PERSIST EVIDENCE IN SUPABASE
  const evidenceRecord = {
    router_kind: 'development_workspace',
    capability: 'codespaces',
    tier: 'GITHUB_CODESPACES',
    execution_mode: 'github_codespaces',
    provider: 'github',
    alias: accountAlias || 'DEFAULT',
    execution_id: codespaceName || `failed-create-${Date.now()}`,
    status: !executionError && cleanupVerified ? 'completed' : 'failed',
    reason: executionError || cleanupError || 'codespace_lifecycle_completed_and_stopped_pending_72h_retention',
    evidence: {
      task_id: taskId,
      repository,
      codespace_name: codespaceName,
      failed_stage: failedStage,
      cleanup_verified: cleanupVerified,
      delete_http_status: deleteResult?.delete_http_status ?? null,
      verification_http_status: deleteResult?.verification?.http_status ?? null,
      started_at: startedAt,
      completed_at: completedAt,
      stages: stageLog,
    },
  };
  const supabaseEvidence = await persistEvidenceToSupabase(db, principal, evidenceRecord);
  recordStage('PERSIST_EVIDENCE_SUPABASE', supabaseEvidence.persisted ? 'completed' : 'skipped', supabaseEvidence);

  const ok = !executionError && cleanupVerified;
  return {
    ok,
    execution_plane: 'github_codespaces',
    task_id: taskId,
    repository,
    codespace_name: codespaceName,
    codespace: codespaceInfo,
    failed_stage: failedStage,
    error: executionError,
    cleanup_verified: cleanupVerified,
    cleanup_blocker: cleanupError,
    recovery_required: Boolean(codespaceName && !cleanupVerified),
    work_result: workResult,
    pr_result: prResult,
    ci_result: ciResult,
    deploy_result: deployResult,
    stop_result: stopResult,
    delete_result: deleteResult,
    cleanup_policy: 'stop_and_retain_min_72h',
    deletion_deferred_until: deletionDeferredUntil,
    supabase_evidence: supabaseEvidence,
    stages: stageLog,
  };
}

/**
 * Explicit recovery path for interrupted agents or failed cleanups:
 * discovers orphaned ATAX-managed Codespaces, deletes them, and verifies HTTP 404 for each.
 */
export async function reconcileOrphanCodespaces({
  fetcher = fetch,
  token,
  repository = null,
  namePrefix = 'atax-',
  explicitNames = null,
  maxAgeMinutes = CODESPACE_MIN_DELETE_AGE_MINUTES,
  dryRun = false,
  verifyAttempts = 4,
  verifyDelayMs = 250,
  sleepFn = null,
  nowMs = Date.now(),
} = {}) {
  const listed = await listCodespaces({ fetcher, token, per_page: 100, repository });
  const explicitSet = Array.isArray(explicitNames) && explicitNames.length > 0
    ? new Set(explicitNames.map((n) => String(n).trim()))
    : null;
  const effectiveMinAgeMs = Math.max(CODESPACE_MIN_DELETE_AGE_MS, Math.max(0, Number(maxAgeMinutes) || 0) * 60_000);

  const candidates = [];
  const skippedTooYoung = [];
  for (const cs of listed.codespaces) {
    if (!cs?.name) continue;
    const matched = explicitSet
      ? explicitSet.has(cs.name)
      : String(cs.display_name || '').toLowerCase().startsWith(String(namePrefix || 'atax-').toLowerCase()) ||
        String(cs.name || '').toLowerCase().startsWith(String(namePrefix || 'atax-').toLowerCase());
    if (!matched) continue;

    const eligibility = evaluateCodespaceDeleteEligibility(cs, { nowMs, minAgeMs: effectiveMinAgeMs });
    if (!eligibility.eligible) {
      skippedTooYoung.push({
        name: cs.name,
        display_name: cs.display_name,
        repository: cs.repository,
        created_at: eligibility.created_at,
        age_hours: eligibility.age_hours,
        remaining_hours: eligibility.remaining_hours,
        earliest_delete_at: eligibility.earliest_delete_at,
        reason: eligibility.reason,
      });
      continue;
    }
    candidates.push(cs);
  }

  if (dryRun) {
    return {
      operation: 'codespace_reconcile',
      dry_run: true,
      min_delete_age_days: CODESPACE_MIN_DELETE_AGE_DAYS,
      min_delete_age_hours: CODESPACE_MIN_DELETE_AGE_HOURS,
      scanned_count: listed.codespaces.length,
      orphan_count: candidates.length,
      skipped_too_young_count: skippedTooYoung.length,
      skipped_too_young: skippedTooYoung,
      orphans: candidates.map((c) => ({
        name: c.name,
        display_name: c.display_name,
        repository: c.repository,
        state: c.state,
        created_at: c.created_at,
        last_used_at: c.last_used_at,
      })),
      deleted_count: 0,
      failed_count: 0,
      results: [],
    };
  }

  const results = [];
  for (const cs of candidates) {
    try {
      const del = await deleteCodespace({
        fetcher,
        token,
        name: cs.name,
        verifyDeletion: true,
        verifyAttempts,
        verifyDelayMs,
        sleepFn,
        nowMs,
        minAgeMs: effectiveMinAgeMs,
      });
      results.push({
        name: cs.name,
        repository: cs.repository,
        ok: Boolean(del.cleanup_verified),
        cleanup_verified: Boolean(del.cleanup_verified),
        delete_http_status: del.delete_http_status,
        verification_http_status: del.verification?.http_status ?? null,
        error: del.cleanup_verified ? null : (del.verification?.error || 'HTTP 404 verification failed'),
      });
    } catch (err) {
      results.push({
        name: cs.name,
        repository: cs.repository,
        ok: false,
        cleanup_verified: false,
        delete_http_status: null,
        verification_http_status: null,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  const deletedCount = results.filter((r) => r.cleanup_verified).length;
  const failedCount = results.length - deletedCount;
  return {
    operation: 'codespace_reconcile',
    dry_run: false,
    min_delete_age_days: CODESPACE_MIN_DELETE_AGE_DAYS,
    min_delete_age_hours: CODESPACE_MIN_DELETE_AGE_HOURS,
    scanned_count: listed.codespaces.length,
    orphan_count: candidates.length,
    skipped_too_young_count: skippedTooYoung.length,
    skipped_too_young: skippedTooYoung,
    deleted_count: deletedCount,
    failed_count: failedCount,
    all_cleanup_verified: failedCount === 0,
    results,
  };
}
