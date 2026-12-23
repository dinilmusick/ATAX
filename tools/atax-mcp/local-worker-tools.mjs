/**
 * tools/atax-mcp/local-worker-tools.mjs
 * ATAX Remote MCP operations. Legacy local-worker operation names remain supported for compatibility.
 * Prefixed with `atax_compute_` so they automatically register inside `atax_module_workers`
 * alongside cloud compute providers without adding a new top-level module.
 */
import { createLocalWorkerStore, DEFAULT_STALE_HEARTBEAT_SECONDS } from './local-worker-store.mjs';
import {
  createRemoteControlStore,
  isGroupChannelId,
  REMOTE_MESSAGE_TTL_DAYS,
} from './remote-control-store.mjs';
import {
  listChatMentionsCatalog,
  maybeInvokeMentionedModel,
  parseRichAiResponse,
  resolveMessageEntityMentions,
} from './remote-messaging-llm.mjs';
import {
  ANDROID_ACCESSIBILITY_ACTIONS,
  REMOTE_MESSAGE_CONTENT_FORMATS,
} from '../../shared/atax-remote-contracts.mjs';
import { REMOTE_ACCESS_MODES, isValidWorkerId } from '../../shared/atax-remote-contracts.mjs';
import {
  DEFAULT_DEVICE_STALE_SECONDS,
  buildIdempotencyKey,
  buildLogicalIdempotencyKey,
  createDispatchId,
  createExecutionEnvelope,
  normalizeExecutionTarget,
} from '../../shared/distributed-workflow-contract.mjs';
import {
  createRemoteDeviceTargetAdapter,
  defaultWorkflowDispatchStore,
} from './distributed-workflow-dispatcher.mjs';

const schema = (properties, required = []) => ({
  type: 'object',
  properties,
  required,
  additionalProperties: false,
});

const tool = (name, description, scope, inputSchema, invoke) => ({
  name,
  description,
  scope,
  inputSchema,
  invoke,
});

function assertMutationAuthorized(principal, ctx) {
  const ownerSub = String(ctx?.env?.MCP_ATAX_OWNER_JWT_SUBJECT || '').trim();
  if (!principal || !principal.id) {
    throw Object.assign(new Error('Authenticated caller principal is required for ATAX Remote mutations'), { status: 401 });
  }
  if (principal.scopes && !principal.scopes.has('atax:write') && !principal.scopes.has('*')) {
    throw Object.assign(new Error('Caller lacks atax:write scope for ATAX Remote mutation'), { status: 403 });
  }
  if (ownerSub && principal.authMethod === 'jwt' && principal.id !== ownerSub) {
    throw Object.assign(new Error('Only the pinned ATAX owner principal may mutate ATAX Remote configuration or apps'), { status: 403 });
  }
  return principal.id;
}

function assertTargetWorkerId(workerId) {
  const clean = String(workerId || '').trim();
  if (!isValidWorkerId(clean)) {
    throw Object.assign(new Error('workerId must be 2-80 chars of letters, digits, ., _, or -'), { status: 400 });
  }
  return clean;
}

function assertTargetChannelId(args) {
  const raw = String(args?.groupId || args?.channelId || args?.workerId || '').trim();
  if (!raw) {
    throw Object.assign(new Error('Either workerId or groupId (channelId) is required'), { status: 400 });
  }
  if (!isValidWorkerId(raw)) {
    throw Object.assign(new Error('workerId/groupId must be 2-80 chars of letters, digits, ., _, or -'), { status: 400 });
  }
  return { channelId: raw, isGroup: isGroupChannelId(raw) };
}

export const localWorkerTools = [
  tool(
    'atax_compute_local_workers_list',
    'List connected ATAX Remote workers/machines (macOS, Linux, Android, etc.), including online/idle/busy status and machine capabilities.',
    'atax:read',
    schema({
      staleAfterSeconds: {
        type: 'integer',
        minimum: 15,
        maximum: 3600,
        description: 'Optional heartbeat staleness threshold in seconds (omit to use event-driven online/offline status).',
      },
    }),
    async (args, _db, _principal, ctx) => {
      const store = createLocalWorkerStore(ctx.env, ctx.fetcher);
      const workers = await store.listWorkers({
        staleAfterSeconds: args?.staleAfterSeconds ?? DEFAULT_STALE_HEARTBEAT_SECONDS,
      });
      return {
        providerId: 'local_daemon',
        backend: store.backend,
        count: workers.length,
        onlineCount: workers.filter((w) => w.online).length,
        workers,
      };
    }
  ),

  tool(
    'atax_compute_local_job_submit',
    'Queue a repository checkout, build, test, or deploy job for execution on a connected ATAX Remote machine without port forwarding or third-party cloud credentials.',
    'atax:write',
    schema(
      {
        repoUrl: {
          type: 'string',
          minLength: 1,
          maxLength: 500,
          description: 'Git repository URL to clone or update on the local machine.',
        },
        repoName: {
          type: 'string',
          minLength: 1,
          maxLength: 100,
          description: 'Safe folder name inside the ATAX Remote workspace root (letters, digits, ., _, -).',
        },
        ref: {
          type: 'string',
          minLength: 1,
          maxLength: 120,
          description: 'Git branch, tag, or commit SHA to check out (default main).',
        },
        steps: {
          type: 'array',
          minItems: 1,
          maxItems: 20,
          description: 'Ordered shell steps to run after git checkout (e.g. install, build, test, deploy).',
          items: {
            type: 'object',
            properties: {
              name: { type: 'string', minLength: 1, maxLength: 80 },
              cmd: { type: 'string', minLength: 1, maxLength: 4000 },
            },
            required: ['name', 'cmd'],
            additionalProperties: false,
          },
        },
        workerId: {
          type: 'string',
          minLength: 2,
          maxLength: 80,
          description: 'Optional target ATAX Remote machine ID (omit to run on the first available idle machine).',
        },
        env: {
          type: 'object',
          description: 'Optional non-secret environment variables for the job steps.',
        },
        timeoutMs: {
          type: 'integer',
          minimum: 5000,
          maximum: 3600000,
          description: 'Optional per-step timeout in milliseconds (default 900000).',
        },
        waitMs: {
          type: 'integer',
          minimum: 0,
          maximum: 15000,
          description: 'Optional milliseconds to wait for quick job completion before returning.',
        },
      },
      ['repoName', 'steps']
    ),
    async (args, _db, principal, ctx) => {
      const store = createLocalWorkerStore(ctx.env, ctx.fetcher);
      let repoUrl = args.repoUrl;
      if (!repoUrl && args.repoName) {
        repoUrl = `https://github.com/dinilmusick/${args.repoName}.git`;
      }
      const job = await store.submitJob({
        repoUrl,
        repoName: args.repoName,
        ref: args.ref || 'main',
        steps: args.steps,
        workerId: args.workerId || null,
        env: args.env || {},
        timeoutMs: args.timeoutMs,
        createdBy: principal?.id || 'atax',
      });
      const waitMs = Math.max(0, Math.min(15000, Number(args.waitMs || 0)));
      if (waitMs > 0) {
        const deadline = Date.now() + waitMs;
        let current = job;
        while (Date.now() < deadline && !['succeeded', 'failed', 'cancelled'].includes(current?.status)) {
          await new Promise((r) => setTimeout(r, 400));
          const latest = await store.getJob(job.job_id);
          if (latest) current = latest;
        }
        if (['succeeded', 'failed', 'cancelled'].includes(current?.status)) {
          return {
            providerId: 'local_daemon',
            jobId: current.job_id,
            status: current.status,
            workerId: current.worker_id,
            preferredWorkerId: current.preferred_worker_id,
            exitCode: current.exit_code,
            error: current.error,
            stepResults: current.step_results || [],
            logs: Array.isArray(current.logs) ? current.logs.slice(-100) : [],
            createdAt: current.created_at,
            finishedAt: current.finished_at,
          };
        }
      }
      return {
        providerId: 'local_daemon',
        jobId: job.job_id,
        status: job.status,
        preferredWorkerId: job.preferred_worker_id,
        createdAt: job.created_at,
      };
    }
  ),

  tool(
    'atax_compute_local_job_status',
    'Inspect status, step results, exit code, and streamed logs for an ATAX Remote job.',
    'atax:read',
    schema(
      {
        jobId: {
          type: 'string',
          minLength: 4,
          maxLength: 80,
          description: 'Local worker job ID returned by atax_compute_local_job_submit.',
        },
        tailLogs: {
          type: 'integer',
          minimum: 1,
          maximum: 400,
          description: 'Maximum number of trailing log chunks to return (default 100).',
        },
        headLogs: {
          type: 'integer',
          minimum: 1,
          maximum: 400,
          description: 'Optional number of leading log chunks to return.',
        },
        offset: {
          type: 'integer',
          minimum: 0,
          description: 'Optional log chunk offset for pagination.',
        },
        step: {
          type: 'string',
          maxLength: 80,
          description: 'Optional step name filter for logs.',
        },
      },
      ['jobId']
    ),
    async (args, _db, _principal, ctx) => {
      const store = createLocalWorkerStore(ctx.env, ctx.fetcher);
      const job = await store.getJob(args.jobId);
      if (!job) throw Object.assign(new Error('Local worker job not found'), { status: 404 });
      const rawLogs = Array.isArray(job.logs) ? job.logs : [];
      const filteredLogs = args.step ? rawLogs.filter((l) => l?.step === args.step) : rawLogs;
      const totalLogChunks = filteredLogs.length;
      let logs;
      if (typeof args.offset === 'number' || typeof args.headLogs === 'number') {
        const start = args.offset ?? 0;
        const count = args.headLogs ?? 100;
        logs = filteredLogs.slice(start, start + count);
      } else {
        const tail = args.tailLogs ?? 100;
        logs = filteredLogs.slice(-tail);
      }
      const queueDiagnostics = job.status === 'queued' && typeof store.getQueueDiagnostics === 'function'
        ? await store.getQueueDiagnostics(job)
        : null;
      return {
        providerId: 'local_daemon',
        jobId: job.job_id,
        status: job.status,
        workerId: job.worker_id,
        preferredWorkerId: job.preferred_worker_id || null,
        ...(queueDiagnostics ? { queueDiagnostics } : {}),
        repoName: job.repo_name,
        ref: job.ref,
        exitCode: job.exit_code,
        error: job.error,
        workerSessionId: job.worker_session_id || null,
        executionId: job.execution_id || null,
        leaseId: job.lease_id || null,
        leaseExpiresAt: job.lease_expires_at || null,
        cancelRequested: job.cancel_requested,
        cancelRequestedAt: job.cancel_requested_at || null,
        cancelDeadlineAt: job.cancel_deadline_at || null,
        cancelAckAt: job.cancel_ack_at || null,
        cancelReason: job.cancel_reason || null,
        lastProgressAt: job.last_progress_at || null,
        stepResults: job.step_results || [],
        logs,
        logMeta: {
          totalChunks: totalLogChunks,
          returnedChunks: logs.length,
          truncated: logs.length < totalLogChunks,
        },
        createdAt: job.created_at,
        startedAt: job.started_at,
        finishedAt: job.finished_at,
      };
    }
  ),

  tool(
    'atax_compute_local_job_cancel',
    'Cancel a queued or running job on an ATAX Remote machine.',
    'atax:write',
    schema(
      {
        jobId: {
          type: 'string',
          minLength: 4,
          maxLength: 80,
          description: 'Local worker job ID to cancel.',
        },
      },
      ['jobId']
    ),
    async (args, _db, _principal, ctx) => {
      const store = createLocalWorkerStore(ctx.env, ctx.fetcher);
      return store.cancelJob(args.jobId);
    }
  ),

  tool(
    'atax_compute_local_worker_enrollments_list',
    'List pending ATAX Remote desktop or Android device enrollment sessions awaiting owner approval (no passkey required for authenticated MCP owners).',
    'atax:read',
    schema({}),
    async (_args, _db, _principal, ctx) => {
      const store = createLocalWorkerStore(ctx.env, ctx.fetcher);
      const enrollments = await store.listPendingEnrollments();
      return { ok: true, count: enrollments.length, enrollments };
    }
  ),

  tool(
    'atax_compute_local_worker_enroll_approve',
    'Approve a pending ATAX Remote desktop or Android device enrollment session by userCode or sessionId, minting a per-device token pushed immediately over Realtime SSE.',
    'atax:write',
    schema({
      userCode: {
        type: 'string',
        minLength: 4,
        maxLength: 24,
        description: 'Short pairing code displayed on the desktop CLI or Android app (e.g. ABCD-EFGH).',
      },
      sessionId: {
        type: 'string',
        minLength: 6,
        maxLength: 80,
        description: 'Optional enrollment sessionId if userCode is omitted.',
      },
    }),
    async (args, _db, principal, ctx) => {
      const store = createLocalWorkerStore(ctx.env, ctx.fetcher);
      return store.approveEnrollment({
        userCode: args?.userCode,
        sessionId: args?.sessionId,
        approvedBy: principal?.id || 'atax-owner',
      });
    }
  ),

  tool(
    'atax_compute_local_worker_tokens_list',
    'List issued per-device ATAX Remote tokens (metadata only; never returns secrets or hashes).',
    'atax:read',
    schema({}),
    async (_args, _db, _principal, ctx) => {
      const store = createLocalWorkerStore(ctx.env, ctx.fetcher);
      const tokens = await store.listWorkerTokens();
      return { ok: true, count: tokens.length, tokens };
    }
  ),

  tool(
    'atax_compute_local_worker_token_revoke',
    'Revoke a specific enrolled ATAX Remote device token by tokenId.',
    'atax:write',
    schema(
      {
        tokenId: {
          type: 'string',
          minLength: 6,
          maxLength: 80,
          description: 'Token ID from atax_compute_local_worker_tokens_list.',
        },
      },
      ['tokenId']
    ),
    async (args, _db, _principal, ctx) => {
      const store = createLocalWorkerStore(ctx.env, ctx.fetcher);
      return store.revokeWorkerToken(args.tokenId);
    }
  ),
];

// Canonical ATAX Remote names for the preserved legacy operations.
const remoteToolNames = {
  atax_compute_local_workers_list: 'atax_compute_remote_machines_list',
  atax_compute_local_job_submit: 'atax_compute_remote_job_submit',
  atax_compute_local_job_status: 'atax_compute_remote_job_status',
  atax_compute_local_job_cancel: 'atax_compute_remote_job_cancel',
  atax_compute_local_worker_enrollments_list: 'atax_compute_remote_enrollments_list',
  atax_compute_local_worker_enroll_approve: 'atax_compute_remote_enrollment_approve',
  atax_compute_local_worker_tokens_list: 'atax_compute_remote_tokens_list',
  atax_compute_local_worker_token_revoke: 'atax_compute_remote_token_revoke',
};

const remoteDescriptions = {
  atax_compute_remote_machines_list: 'List connected ATAX Remote workers/machines and their online, idle, busy, and capability status.',
  atax_compute_remote_job_submit: 'Submit a repository build, test, deployment, or command job to a connected ATAX Remote machine. Private Git checkouts automatically use ATAX Vault-brokered /api/local-workers/git-auth; steps run isolated without daemon secrets (to broker a Vault token in-memory to a Remote process, use atax_compute_remote_app_deploy with vaultBindings—never ask the user for tokens).',
  atax_compute_remote_job_status: 'Inspect status, step results, exit code, and streamed logs for an ATAX Remote job.',
  atax_compute_remote_job_cancel: 'Cancel a queued or running job on an ATAX Remote machine.',
  atax_compute_remote_enrollments_list: 'List pending ATAX Remote desktop or Android device enrollment sessions awaiting approval.',
  atax_compute_remote_enrollment_approve: 'Approve a pending ATAX Remote desktop or Android device enrollment session.',
  atax_compute_remote_tokens_list: 'List issued ATAX Remote device tokens (metadata only; never returns secrets or hashes).',
  atax_compute_remote_token_revoke: 'Revoke an enrolled ATAX Remote device token by tokenId.',
};

const canonicalAliasedTools = localWorkerTools
  .map((entry) => {
    const name = remoteToolNames[entry.name];
    return name ? { ...entry, name, description: remoteDescriptions[name] } : null;
  })
  .filter(Boolean);

// New canonical ATAX Remote management operations:
// Central configuration, permissions/capabilities, persistent app hosting, native macOS apps, endpoints.
const remoteManagementTools = [
  tool(
    'atax_compute_remote_config_get',
    'Read desired configuration, effective applied configuration, revision status, errors, and capability/permission state for a specific ATAX Remote machine.',
    'atax:read',
    schema(
      {
        workerId: {
          type: 'string',
          minLength: 2,
          maxLength: 80,
          description: 'Target ATAX Remote machine ID.',
        },
      },
      ['workerId']
    ),
    async (args, _db, _principal, ctx) => {
      const workerId = assertTargetWorkerId(args.workerId);
      const control = createRemoteControlStore(ctx.env, ctx.fetcher);
      const [desired, effective] = await Promise.all([
        control.getDesiredConfig(workerId),
        control.getEffectiveState(workerId),
      ]);
      const inSync = Boolean(
        effective &&
          Number(effective.applied_revision || 0) === Number(desired.revision || 0) &&
          effective.apply_status === 'applied'
      );
      return {
        ok: true,
        workerId,
        backend: control.backend,
        inSync,
        desiredRevision: desired.revision,
        appliedRevision: effective?.applied_revision ?? 0,
        lastKnownGoodRevision: effective?.last_known_good_revision ?? 0,
        applyStatus: effective?.apply_status ?? 'pending',
        applyError: effective?.apply_error ?? null,
        desiredConfig: desired.desired_config,
        effectiveConfig: effective?.effective_config ?? null,
        permissionReport: effective?.permission_report ?? null,
        reportedAt: effective?.reported_at ?? null,
      };
    }
  ),

  tool(
    'atax_compute_remote_config_update',
    'Update central desired configuration for a specific ATAX Remote machine (accessMode, workspaceRoots, additionalAuthorizedDirs, appHostingPolicy, nativeAppPolicy, endpointExposurePolicy, localMcpPolicy, privilegedHelperPolicy). Note: writing desired config queues a new revision; check effective state for Remote apply confirmation.',
    'atax:write',
    schema(
      {
        workerId: { type: 'string', minLength: 2, maxLength: 80 },
        accessMode: { type: 'string', enum: [...REMOTE_ACCESS_MODES] },
        workspaceRoots: { type: 'array', items: { type: 'string' }, maxItems: 64 },
        additionalAuthorizedDirs: { type: 'array', items: { type: 'string' }, maxItems: 64 },
        appHostingPolicy: { type: 'object' },
        nativeAppPolicy: { type: 'object' },
        endpointExposurePolicy: { type: 'object' },
        localMcpPolicy: { type: 'object' },
        privilegedHelperPolicy: { type: 'object' },
        computeJobsPolicy: { type: 'object' },
        idempotencyKey: { type: 'string', minLength: 4, maxLength: 120 },
      },
      ['workerId']
    ),
    async (args, _db, principal, ctx) => {
      const actor = assertMutationAuthorized(principal, ctx);
      const workerId = assertTargetWorkerId(args.workerId);
      const control = createRemoteControlStore(ctx.env, ctx.fetcher);
      const { workerId: _w, idempotencyKey, ...patch } = args;
      const result = await control.updateDesiredConfig(workerId, patch, {
        actor,
        idempotencyKey: idempotencyKey || null,
      });
      return {
        ok: true,
        workerId,
        revision: result.config.revision,
        status: result.revisionRecord.status,
        idempotentReplay: result.idempotentReplay,
        desiredConfig: result.config.desired_config,
        note: 'Desired configuration persisted. Verify atax_compute_remote_config_get for Remote apply confirmation.',
      };
    }
  ),

  tool(
    'atax_compute_remote_config_revisions',
    'Inspect configuration revision history, apply outcomes, errors, and recent audit logs for a specific ATAX Remote machine.',
    'atax:read',
    schema(
      {
        workerId: { type: 'string', minLength: 2, maxLength: 80 },
        limit: { type: 'integer', minimum: 1, maximum: 100 },
      },
      ['workerId']
    ),
    async (args, _db, _principal, ctx) => {
      const workerId = assertTargetWorkerId(args.workerId);
      const control = createRemoteControlStore(ctx.env, ctx.fetcher);
      const [revisions, auditLogs] = await Promise.all([
        control.listConfigRevisions(workerId, args.limit || 25),
        control.listAuditLogs({ workerId, limit: args.limit || 25 }),
      ]);
      return { ok: true, workerId, count: revisions.length, revisions, auditLogs };
    }
  ),

  tool(
    'atax_compute_remote_config_rollback',
    'Roll back a specific ATAX Remote machine desired configuration to a prior recorded revision.',
    'atax:write',
    schema(
      {
        workerId: { type: 'string', minLength: 2, maxLength: 80 },
        targetRevision: { type: 'integer', minimum: 1 },
        idempotencyKey: { type: 'string', minLength: 4, maxLength: 120 },
      },
      ['workerId', 'targetRevision']
    ),
    async (args, _db, principal, ctx) => {
      const actor = assertMutationAuthorized(principal, ctx);
      const workerId = assertTargetWorkerId(args.workerId);
      const control = createRemoteControlStore(ctx.env, ctx.fetcher);
      const result = await control.rollbackDesiredConfig(workerId, args.targetRevision, {
        actor,
        idempotencyKey: args.idempotencyKey || null,
      });
      return {
        ok: true,
        workerId,
        newRevision: result.config.revision,
        rolledBackToRevision: args.targetRevision,
        desiredConfig: result.config.desired_config,
      };
    }
  ),

  tool(
    'atax_compute_remote_permissions_inspect',
    'Inspect requested, locally authorized, and effective permissions, macOS TCC/Full Disk Access status, privileged helper health, and pending owner approvals for an ATAX Remote machine.',
    'atax:read',
    schema(
      {
        workerId: { type: 'string', minLength: 2, maxLength: 80 },
      },
      ['workerId']
    ),
    async (args, _db, _principal, ctx) => {
      const workerId = assertTargetWorkerId(args.workerId);
      const control = createRemoteControlStore(ctx.env, ctx.fetcher);
      const effective = await control.getEffectiveState(workerId);
      if (!effective) {
        return {
          ok: true,
          workerId,
          reported: false,
          machineCapabilities: null,
          permissionReport: null,
          helperStatus: null,
        };
      }
      return {
        ok: true,
        workerId,
        reported: true,
        appliedRevision: effective.applied_revision,
        machineCapabilities: effective.machine_capabilities,
        permissionReport: effective.permission_report,
        helperStatus: effective.helper_status,
        reportedAt: effective.reported_at,
      };
    }
  ),

  tool(
    'atax_compute_remote_app_deploy',
    'Deploy or redeploy a persistent supervised application instance on a target ATAX Remote machine (separate from finite compute jobs; isolated environment without daemon secrets).',
    'atax:write',
    schema(
      {
        instanceId: { type: 'string', minLength: 4, maxLength: 80 },
        appId: { type: 'string', minLength: 1, maxLength: 100 },
        workerId: { type: 'string', minLength: 2, maxLength: 80 },
        repoUrl: { type: 'string', minLength: 1, maxLength: 500 },
        repoName: { type: 'string', minLength: 1, maxLength: 100 },
        ref: { type: 'string', minLength: 1, maxLength: 120 },
        installCmd: { type: 'string', maxLength: 1000 },
        buildCmd: { type: 'string', maxLength: 1000 },
        startCmd: { type: 'string', minLength: 1, maxLength: 1000 },
        workingSubdir: { type: 'string', maxLength: 200 },
        port: { type: 'integer', minimum: 1024, maximum: 65535 },
        healthPath: { type: 'string', maxLength: 200 },
        env: { type: 'object' },
        vaultBindings: {
          type: 'array',
          maxItems: 16,
          description: 'Owner-declared ATAX Vault credential bindings brokered on demand to the enrolled ATAX Remote app process in-memory (never persisted to disk or git). Use a non-forbidden custom tokenEnvVar (e.g. RELEASE_PUBLISH_PAT; GH_TOKEN, ATAX_*, and SUPABASE_* are rejected by guardrails). Never ask the user to supply or refresh tokens manually.',
          items: { type: 'object' },
        },
        declaredEndpoints: { type: 'array', items: { type: 'object' }, maxItems: 16 },
      },
      ['appId', 'workerId', 'repoUrl', 'startCmd']
    ),
    async (args, _db, principal, ctx) => {
      const actor = assertMutationAuthorized(principal, ctx);
      const control = createRemoteControlStore(ctx.env, ctx.fetcher);
      const instance = await control.deployAppInstance(args, { actor });
      return {
        ok: true,
        instanceId: instance.instance_id,
        appId: instance.app_id,
        workerId: instance.worker_id,
        deployRevision: instance.deploy_revision,
        desiredState: instance.desired_state,
        state: instance.state,
        vaultBindingsCount: Array.isArray(instance.vault_bindings) ? instance.vault_bindings.length : 0,
        createdAt: instance.created_at,
      };
    }
  ),

  tool(
    'atax_compute_remote_app_lifecycle',
    'Control lifecycle of a persistent application instance on an ATAX Remote machine (start, stop, restart, redeploy, remove).',
    'atax:write',
    schema(
      {
        instanceId: { type: 'string', minLength: 4, maxLength: 80 },
        action: { type: 'string', enum: ['start', 'stop', 'restart', 'redeploy', 'remove'] },
      },
      ['instanceId', 'action']
    ),
    async (args, _db, principal, ctx) => {
      const actor = assertMutationAuthorized(principal, ctx);
      const control = createRemoteControlStore(ctx.env, ctx.fetcher);
      const updated = await control.setAppLifecycleAction(args.instanceId, args.action, { actor });
      return {
        ok: true,
        instanceId: updated.instance_id,
        appId: updated.app_id,
        workerId: updated.worker_id,
        action: args.action,
        desiredState: updated.desired_state,
        deployRevision: updated.deploy_revision,
        state: updated.state,
      };
    }
  ),

  tool(
    'atax_compute_remote_apps_list',
    'List persistent application instances across connected ATAX Remote machines with lifecycle state, health, and restart counts.',
    'atax:read',
    schema({
      workerId: { type: 'string', minLength: 2, maxLength: 80 },
      appId: { type: 'string', minLength: 1, maxLength: 100 },
      includeRemoved: { type: 'boolean' },
    }),
    async (args, _db, _principal, ctx) => {
      const control = createRemoteControlStore(ctx.env, ctx.fetcher);
      const instances = await control.listAppInstances({
        workerId: args?.workerId || null,
        appId: args?.appId || null,
        includeRemoved: Boolean(args?.includeRemoved),
      });
      return { ok: true, count: instances.length, instances };
    }
  ),

  tool(
    'atax_compute_remote_app_inspect',
    'Inspect a specific persistent application instance including lifecycle state, health, recent logs, and bound endpoints.',
    'atax:read',
    schema(
      {
        instanceId: { type: 'string', minLength: 4, maxLength: 80 },
        tailLogs: { type: 'integer', minimum: 1, maximum: 200 },
      },
      ['instanceId']
    ),
    async (args, _db, _principal, ctx) => {
      const control = createRemoteControlStore(ctx.env, ctx.fetcher);
      const instance = await control.getAppInstance(args.instanceId);
      if (!instance) throw Object.assign(new Error('App instance not found'), { status: 404 });
      const endpoints = await control.listEndpoints({ instanceId: args.instanceId });
      const tail = args.tailLogs ?? 100;
      return {
        ok: true,
        instance: {
          ...instance,
          recent_logs: Array.isArray(instance.recent_logs) ? instance.recent_logs.slice(-tail) : [],
        },
        endpoints,
      };
    }
  ),

  tool(
    'atax_compute_remote_native_app_launch',
    'Request launching a native macOS or Linux desktop application in the logged-in user session on a target ATAX Remote machine.',
    'atax:write',
    schema(
      {
        workerId: { type: 'string', minLength: 2, maxLength: 80 },
        appId: { type: 'string', minLength: 1, maxLength: 100 },
        bundleId: { type: 'string', minLength: 3, maxLength: 160 },
        args: { type: 'array', items: { type: 'string' }, maxItems: 16 },
      },
      ['workerId']
    ),
    async (args, _db, principal, ctx) => {
      const actor = assertMutationAuthorized(principal, ctx);
      const workerId = assertTargetWorkerId(args.workerId);
      if (!args.appId && !args.bundleId) {
        throw Object.assign(new Error('Either appId or bundleId is required'), { status: 400 });
      }
      const control = createRemoteControlStore(ctx.env, ctx.fetcher);
      const command = await control.queueNativeAppLaunch(workerId, args, { actor });
      return { ok: true, command };
    }
  ),

  tool(
    'atax_compute_remote_native_apps_list',
    'List the installed desktop applications inventory, recent native app launch results, and native app allowlist policy reported by a target ATAX Remote machine.',
    'atax:read',
    schema(
      {
        workerId: { type: 'string', minLength: 2, maxLength: 80 },
        query: { type: 'string', maxLength: 120 },
        limit: { type: 'integer', minimum: 1, maximum: 500 },
      },
      ['workerId']
    ),
    async (args, _db, _principal, ctx) => {
      const workerId = assertTargetWorkerId(args.workerId);
      const store = createLocalWorkerStore(ctx.env, ctx.fetcher);
      const control = createRemoteControlStore(ctx.env, ctx.fetcher);
      const [workers, effectiveState, desiredConfig, recordedResults] = await Promise.all([
        store.listWorkers().catch(() => []),
        control.getEffectiveState(workerId).catch(() => null),
        control.getDesiredConfig(workerId).catch(() => null),
        typeof control.listNativeAppLaunchResults === 'function'
          ? control.listNativeAppLaunchResults(workerId, { limit: 30 }).catch(() => [])
          : Promise.resolve([]),
      ]);
      const worker = Array.isArray(workers)
        ? workers.find((w) => w?.worker_id === workerId || w?.workerId === workerId) || null
        : null;
      const meta = worker?.metadata && typeof worker.metadata === 'object' ? worker.metadata : {};
      const allApps = Array.isArray(meta.installedApps) && meta.installedApps.length > 0
        ? meta.installedApps
        : Array.isArray(worker?.machine_capabilities?.installedApps) && worker.machine_capabilities.installedApps.length > 0
          ? worker.machine_capabilities.installedApps
          : Array.isArray(worker?.machineCapabilities?.installedApps) && worker.machineCapabilities.installedApps.length > 0
            ? worker.machineCapabilities.installedApps
            : Array.isArray(effectiveState?.machine_capabilities?.installedApps) && effectiveState.machine_capabilities.installedApps.length > 0
              ? effectiveState.machine_capabilities.installedApps
              : Array.isArray(effectiveState?.installedApps)
                ? effectiveState.installedApps
                : Array.isArray(effectiveState?.effective_state?.installedApps)
                  ? effectiveState.effective_state.installedApps
                  : [];
      const q = String(args.query || '').trim().toLowerCase();
      const filtered = q
        ? allApps.filter((app) => {
            if (!app || typeof app !== 'object') return false;
            return [app.name, app.appId, app.bundleId, app.path]
              .filter(Boolean)
              .some((v) => String(v).toLowerCase().includes(q));
          })
        : allApps;
      const limit = Math.max(1, Math.min(500, Number(args.limit) || 200));
      const mergedResultsById = new Map();
      const metaResults = Array.isArray(meta.recentNativeLaunchResults) ? meta.recentNativeLaunchResults : [];
      for (const item of [...metaResults, ...(Array.isArray(recordedResults) ? recordedResults : [])]) {
        if (!item || typeof item !== 'object') continue;
        const key = String(item.launchId || item.id || `${item.appId || item.bundleId || 'app'}:${item.reportedAt || ''}`);
        mergedResultsById.set(key, item);
      }
      const recentNativeLaunchResults = Array.from(mergedResultsById.values()).slice(-30);
      return {
        ok: true,
        workerId,
        found: Boolean(worker || effectiveState),
        online: Boolean(worker && (worker.online === true || ['online', 'idle', 'busy'].includes(worker.status))),
        installedAppCount: allApps.length,
        matchedCount: filtered.length,
        installedApps: filtered.slice(0, limit),
        recentNativeLaunchResults,
        nativeAppPolicy:
          effectiveState?.effectiveConfig?.nativeAppPolicy ||
          effectiveState?.effective_config?.nativeAppPolicy ||
          desiredConfig?.nativeAppPolicy ||
          desiredConfig?.config?.nativeAppPolicy ||
          desiredConfig?.nativeApps ||
          desiredConfig?.config?.nativeApps ||
          null,
      };
    }
  ),

  tool(
    'atax_compute_remote_android_app_install',
    'Push an HTTPS Android APK installation prompt to a connected ATAX Remote Android device. The device downloads and verifies the APK and prompts the user via Android system installer.',
    'atax:write',
    schema(
      {
        workerId: { type: 'string', minLength: 2, maxLength: 80 },
        appName: { type: 'string', minLength: 1, maxLength: 120 },
        apkUrl: { type: 'string', minLength: 10, maxLength: 2048 },
        packageName: { type: 'string', minLength: 3, maxLength: 160 },
        versionName: { type: 'string', minLength: 1, maxLength: 64 },
        sha256: { type: 'string', minLength: 64, maxLength: 64 },
        notes: { type: 'string', maxLength: 500 },
      },
      ['workerId', 'appName', 'apkUrl']
    ),
    async (args, _db, principal, ctx) => {
      const actor = assertMutationAuthorized(principal, ctx);
      const workerId = assertTargetWorkerId(args.workerId);
      const control = createRemoteControlStore(ctx.env, ctx.fetcher);
      const command = await control.queueAndroidAppInstall(workerId, args, { actor });
      return { ok: true, command };
    }
  ),

  tool(
    'atax_compute_remote_self_update',
    'Trigger remote self-update on one, several, or all enrolled ATAX Remote workers (Linux, macOS, Android, iOS) over Realtime SSE and heartbeat queue. Optionally pushes a compatible android_app_install APK prompt for Android workers.',
    'atax:write',
    schema({
      workerId: { type: 'string', minLength: 2, maxLength: 80, description: 'Single target ATAX Remote workerId.' },
      workerIds: {
        type: 'array',
        items: { type: 'string', minLength: 2, maxLength: 80 },
        maxItems: 50,
        description: 'Explicit list of target ATAX Remote workerIds.',
      },
      platform: {
        type: 'string',
        enum: ['all', 'linux', 'darwin', 'macos', 'android', 'ios'],
        description: 'Filter target workers by platform (macos is an alias for darwin).',
      },
      all: { type: 'boolean', description: 'Trigger self-update on all enrolled workers.' },
      force: { type: 'boolean', description: 'Force update check/install even if auto-update is paused or version matches.' },
      manifestUrl: { type: 'string', minLength: 10, maxLength: 2048, description: 'Optional HTTPS release manifest URL override.' },
      targetVersion: { type: 'string', minLength: 1, maxLength: 64, description: 'Optional expected target version.' },
      reason: { type: 'string', maxLength: 300, description: 'Optional human-readable reason for the update trigger.' },
      includeOffline: { type: 'boolean', description: 'Queue self-update for currently offline workers so they apply it on reconnect (default true).' },
      compatAndroidInstall: { type: 'boolean', description: 'Also dispatch android_app_install from android-latest.json for Android workers (default true).' },
    }),
    async (args, _db, principal, ctx) => {
      const actor = assertMutationAuthorized(principal, ctx);
      const store = createLocalWorkerStore(ctx.env, ctx.fetcher);
      const control = createRemoteControlStore(ctx.env, ctx.fetcher);
      const fetcher = ctx?.fetcher || fetch;

      const workers = await store.listWorkers({ staleAfterSeconds: DEFAULT_STALE_HEARTBEAT_SECONDS });
      const getWid = (w) => String(w?.worker_id || w?.workerId || '').trim();
      const workerById = new Map(workers.map((w) => [getWid(w), w]).filter(([id]) => Boolean(id)));
      const includeOffline = args.includeOffline !== false;
      const compatAndroidInstall = args.compatAndroidInstall !== false;

      const targetIds = [];
      const seen = new Set();
      const addId = (id) => {
        const clean = assertTargetWorkerId(id);
        if (!seen.has(clean)) {
          seen.add(clean);
          targetIds.push(clean);
        }
      };

      if (args.workerId) addId(args.workerId);
      if (Array.isArray(args.workerIds)) {
        for (const id of args.workerIds) addId(id);
      }

      const rawPlatform = args.platform ? String(args.platform).toLowerCase() : null;
      const normPlatform = rawPlatform === 'macos' ? 'darwin' : rawPlatform;
      if (targetIds.length === 0) {
        for (const w of workers) {
          if (!includeOffline && !w.online) continue;
          const wp = String(w.platform || '').toLowerCase();
          const normWp = wp === 'macos' ? 'darwin' : wp;
          if (normPlatform && normPlatform !== 'all' && normWp !== normPlatform) continue;
          const wid = getWid(w);
          if (isValidWorkerId(wid)) addId(wid);
        }
      }

      if (targetIds.length === 0) {
        return { ok: true, dispatchedCount: 0, results: [], note: 'No matching ATAX Remote workers found.' };
      }

      let cachedAndroidManifest = undefined;
      const loadAndroidManifest = async () => {
        if (cachedAndroidManifest !== undefined) return cachedAndroidManifest;
        const candidateUrls = args.manifestUrl
          ? [args.manifestUrl]
          : [
              'https://raw.githubusercontent.com/dinilsdesktopapps/apps/main/android-latest.json',
              'https://raw.githubusercontent.com/dinilsmobileapps/apps/main/android-latest.json',
            ];
        cachedAndroidManifest = null;
        for (const url of candidateUrls) {
          try {
            const res = await fetcher(url, { headers: { Accept: 'application/json' } });
            if (res && res.ok) {
              cachedAndroidManifest = await res.json();
              break;
            }
          } catch {
            // try next manifest URL
          }
        }
        return cachedAndroidManifest;
      };

      const results = [];
      for (const wid of targetIds) {
        const meta = workerById.get(wid) || null;
        const command = await control.queueSelfUpdate(
          wid,
          {
            force: Boolean(args.force),
            manifestUrl: args.manifestUrl,
            targetVersion: args.targetVersion,
            reason: args.reason,
          },
          { actor }
        );

        let androidInstallCommand = null;
        const detectedPlatform = String(meta?.platform || '').toLowerCase();
        const isAndroid =
          detectedPlatform === 'android' ||
          normPlatform === 'android' ||
          wid.toLowerCase().includes('android');

        if (compatAndroidInstall && isAndroid) {
          const manifest = await loadAndroidManifest();
          const apkUrl = manifest?.apkUrl || manifest?.downloadUrl || null;
          if (apkUrl && String(apkUrl).startsWith('https://')) {
            try {
              androidInstallCommand = await control.queueAndroidAppInstall(
                wid,
                {
                  appName: manifest.appName || 'ATAX Remote',
                  apkUrl: String(apkUrl),
                  packageName: manifest.packageName || 'com.atax.localworker',
                  versionName: manifest.version || args.targetVersion || undefined,
                  sha256: manifest.sha256 || undefined,
                  notes: args.reason || manifest.releaseNotes || 'Remote self-update triggered by ATAX',
                },
                { actor }
              );
            } catch {
              // Non-fatal: primary self_update event was already dispatched
            }
          }
        }

        results.push({
          workerId: wid,
          platform: meta?.platform || normPlatform || 'unknown',
          online: Boolean(meta?.online),
          command,
          ...(androidInstallCommand ? { androidInstallCommand } : {}),
        });
      }

      return { ok: true, dispatchedCount: results.length, results };
    }
  ),

  tool(
    'atax_compute_remote_message_send',
    'Send a message to an ATAX Remote direct thread (workerId) or Group Chat channel (groupId). Supports @model mentions to collaborate/plan in text with other registered LLM models (with -10/+10 message context) and @brain / #vision / #goal / #task mentions that automatically inject workspace entity context.',
    'atax:write',
    schema(
      {
        workerId: { type: 'string', minLength: 2, maxLength: 80, description: 'Target ATAX Remote device ID (for direct chat) or grp_* group channel ID.' },
        groupId: { type: 'string', minLength: 4, maxLength: 80, description: 'Target Group Chat ID (grp_*) when posting into a group channel.' },
        channelId: { type: 'string', minLength: 2, maxLength: 80, description: 'Alias for workerId or groupId.' },
        body: { type: 'string', minLength: 1, maxLength: 8000 },
        contentFormat: { type: 'string', enum: [...REMOTE_MESSAGE_CONTENT_FORMATS] },
        senderLabel: { type: 'string', minLength: 1, maxLength: 120 },
        mentionModelId: { type: 'string', minLength: 1, maxLength: 160, description: 'Optional explicit registered LLM model ID/handle to summon for a reply in this thread.' },
        mentionProviderId: { type: 'string', minLength: 1, maxLength: 60, description: 'Optional provider ID paired with mentionModelId.' },
        mentionedEntities: {
          type: 'array',
          maxItems: 16,
          description: 'Optional list of ATAX entity handles (e.g. brain:working-123, vision:v1, goal:g1, task:t1) or objects to attach to this message.',
          items: {},
        },
        anchorMessageId: { type: 'string', minLength: 1, maxLength: 80, description: 'Optional message ID around which to build the -10/+10 LLM context window.' },
        replyToMessageId: { type: 'string', minLength: 1, maxLength: 80 },
        polls: {
          type: 'array',
          maxItems: 4,
          description: 'Optional interactive planning polls to attach ({ question, allowMultiple?, options: string[] }).',
          items: { type: 'object' },
        },
        questionnaires: {
          type: 'array',
          maxItems: 3,
          description: 'Optional interactive planning questionnaires ({ title, description?, questions: [{ id?, prompt, type: "single_choice"|"multi_choice"|"text"|"rating"|"boolean", required?, options?, scaleMin?, scaleMax? }] }).',
          items: { type: 'object' },
        },
        invokeModel: { type: 'boolean', description: 'Whether to invoke an @mentioned LLM model (default true).' },
        metadata: { type: 'object' },
      },
      ['body']
    ),
    async (args, db, principal, ctx) => {
      const actor = assertMutationAuthorized(principal, ctx);
      const { channelId, isGroup } = assertTargetChannelId(args);
      const control = createRemoteControlStore(ctx.env, ctx.fetcher);
      let groupInfo = null;
      if (isGroup) {
        groupInfo = await control.getChatGroup(channelId);
        if (!groupInfo) {
          throw Object.assign(new Error(`Chat group "${channelId}" not found`), { status: 404 });
        }
      }

      const mentionedEntities = await resolveMessageEntityMentions(
        ctx.env,
        ctx.fetcher,
        args.body,
        args.mentionedEntities || []
      );
      const rawMeta = args.metadata && typeof args.metadata === 'object' ? args.metadata : {};
      const richMsg = parseRichAiResponse(args.body, {
        explicitPolls: Array.isArray(args.polls) ? args.polls : rawMeta.polls,
        explicitQuestionnaires: Array.isArray(args.questionnaires) ? args.questionnaires : rawMeta.questionnaires,
        preferredFormat: args.contentFormat || null,
      });
      const mergedMetadata = {
        ...rawMeta,
        ...(args.replyToMessageId ? { replyToMessageId: args.replyToMessageId } : {}),
        ...(args.anchorMessageId ? { anchorMessageId: args.anchorMessageId } : {}),
        ...(isGroup ? { groupId: channelId, groupName: groupInfo?.name || channelId } : {}),
        ...(mentionedEntities.length > 0 ? { mentionedEntities } : {}),
        ...(richMsg.polls.length > 0 ? { polls: richMsg.polls } : {}),
        ...(richMsg.questionnaires.length > 0 ? { questionnaires: richMsg.questionnaires } : {}),
      };

      const message = await control.postMessage(channelId, {
        senderType: 'mcp_agent',
        senderLabel: args.senderLabel || actor || 'ATAX Agent',
        body: richMsg.body,
        contentFormat: richMsg.contentFormat,
        metadata: mergedMetadata,
      });

      let aiResult = { invoked: false };
      if (args.invokeModel !== false) {
        aiResult = await maybeInvokeMentionedModel({
          env: ctx.env,
          fetcher: ctx.fetcher,
          controlStore: control,
          workerId: channelId,
          triggerMessage: message,
          mentionModelId: args.mentionModelId || null,
          mentionProviderId: args.mentionProviderId || null,
          anchorMessageId: args.anchorMessageId || null,
          mentionedEntities,
          groupInfo,
          db: db || null,
        });
      }

      return {
        ok: true,
        channelId,
        isGroup,
        retentionDays: REMOTE_MESSAGE_TTL_DAYS,
        message,
        mentionedEntities,
        ...(aiResult.aiReply ? { aiReply: aiResult.aiReply, contextWindow: aiResult.contextWindow } : {}),
        ...(aiResult.error ? { aiError: aiResult.error } : {}),
      };
    }
  ),

  tool(
    'atax_compute_remote_messages_list',
    'Read the rolling 30-day message history (including replies from ATAX Remotes, owner, MCP agents, and @mentioned LLM models) for a direct ATAX Remote workerId or a Group Chat groupId.',
    'atax:read',
    schema({
      workerId: { type: 'string', minLength: 2, maxLength: 80, description: 'Direct ATAX Remote device ID or grp_* channel ID.' },
      groupId: { type: 'string', minLength: 4, maxLength: 80, description: 'Group Chat ID (grp_*).' },
      channelId: { type: 'string', minLength: 2, maxLength: 80, description: 'Alias for workerId or groupId.' },
      limit: { type: 'integer', minimum: 1, maximum: 200 },
      since: { type: 'string', maxLength: 64 },
    }),
    async (args, _db, _principal, ctx) => {
      const { channelId, isGroup } = assertTargetChannelId(args);
      const control = createRemoteControlStore(ctx.env, ctx.fetcher);
      const [messages, group] = await Promise.all([
        control.listMessages(channelId, {
          limit: args.limit || 100,
          since: args.since || null,
        }),
        isGroup ? control.getChatGroup(channelId) : Promise.resolve(null),
      ]);
      return {
        ok: true,
        workerId: channelId,
        channelId,
        isGroup,
        ...(group ? { group } : {}),
        retentionDays: REMOTE_MESSAGE_TTL_DAYS,
        count: messages.length,
        messages,
      };
    }
  ),

  tool(
    'atax_compute_remote_chat_groups_list',
    'List ATAX Messaging group chat channels (optionally filtered to groups containing a specific ATAX Remote workerId).',
    'atax:read',
    schema({
      workerId: { type: 'string', minLength: 2, maxLength: 80, description: 'Optional ATAX Remote workerId filter.' },
      limit: { type: 'integer', minimum: 1, maximum: 200 },
    }),
    async (args, _db, _principal, ctx) => {
      const control = createRemoteControlStore(ctx.env, ctx.fetcher);
      const groups = await control.listChatGroups({
        workerId: args?.workerId ? assertTargetWorkerId(args.workerId) : null,
        limit: args?.limit || 100,
      });
      return { ok: true, count: groups.length, groups };
    }
  ),

  tool(
    'atax_compute_remote_chat_group_create',
    'Create a new ATAX Messaging group chat channel and add ATAX Remote devices as members so humans, remotes, MCP agents, and @mentioned LLM models can collaborate together.',
    'atax:write',
    schema(
      {
        name: { type: 'string', minLength: 1, maxLength: 100, description: 'Human-readable channel name (e.g. "release-war-room").' },
        description: { type: 'string', maxLength: 500 },
        topic: { type: 'string', maxLength: 240 },
        memberWorkerIds: {
          type: 'array',
          maxItems: 64,
          description: 'ATAX Remote workerIds to add as channel members.',
          items: { type: 'string', minLength: 2, maxLength: 80 },
        },
        metadata: { type: 'object' },
      },
      ['name']
    ),
    async (args, _db, principal, ctx) => {
      const actor = assertMutationAuthorized(principal, ctx);
      const control = createRemoteControlStore(ctx.env, ctx.fetcher);
      const group = await control.createChatGroup({
        name: args.name,
        description: args.description || '',
        topic: args.topic || '',
        memberWorkerIds: Array.isArray(args.memberWorkerIds) ? args.memberWorkerIds : [],
        createdBy: actor || 'mcp_agent',
        metadata: args.metadata || {},
      });
      return { ok: true, group };
    }
  ),

  tool(
    'atax_compute_remote_chat_group_update',
    'Update an ATAX Messaging group chat channel (rename, set topic/description, replace memberWorkerIds, or add/remove specific ATAX Remote devices).',
    'atax:write',
    schema(
      {
        groupId: { type: 'string', minLength: 4, maxLength: 80 },
        name: { type: 'string', minLength: 1, maxLength: 100 },
        description: { type: 'string', maxLength: 500 },
        topic: { type: 'string', maxLength: 240 },
        memberWorkerIds: { type: 'array', maxItems: 64, items: { type: 'string', minLength: 2, maxLength: 80 } },
        addWorkerIds: { type: 'array', maxItems: 64, items: { type: 'string', minLength: 2, maxLength: 80 } },
        removeWorkerIds: { type: 'array', maxItems: 64, items: { type: 'string', minLength: 2, maxLength: 80 } },
        metadata: { type: 'object' },
      },
      ['groupId']
    ),
    async (args, _db, principal, ctx) => {
      assertMutationAuthorized(principal, ctx);
      const control = createRemoteControlStore(ctx.env, ctx.fetcher);
      const group = await control.updateChatGroup(args.groupId, {
        name: args.name,
        description: args.description,
        topic: args.topic,
        memberWorkerIds: args.memberWorkerIds,
        addWorkerIds: args.addWorkerIds,
        removeWorkerIds: args.removeWorkerIds,
        metadata: args.metadata,
      });
      return { ok: true, group };
    }
  ),

  tool(
    'atax_compute_remote_chat_group_delete',
    'Delete an ATAX Messaging group chat channel by groupId.',
    'atax:write',
    schema(
      {
        groupId: { type: 'string', minLength: 4, maxLength: 80 },
      },
      ['groupId']
    ),
    async (args, _db, principal, ctx) => {
      assertMutationAuthorized(principal, ctx);
      const control = createRemoteControlStore(ctx.env, ctx.fetcher);
      return control.deleteChatGroup(args.groupId);
    }
  ),

  tool(
    'atax_compute_remote_chat_mentions_list',
    'Discover mentionable registered LLM models (@model) and ATAX workspace entities (@brain:*, #vision:*, #goal:*, #task:*) for use in chat messages and multi-model planning.',
    'atax:read',
    schema({
      query: { type: 'string', maxLength: 120, description: 'Optional search filter across model handles, entity titles, and tags.' },
      kind: { type: 'string', enum: ['all', 'model', 'brain', 'vision', 'goal', 'task'] },
      limit: { type: 'integer', minimum: 1, maximum: 250 },
    }),
    async (args, _db, _principal, ctx) => {
      const catalog = await listChatMentionsCatalog(ctx.env, ctx.fetcher, {
        query: args?.query || '',
        kind: args?.kind || 'all',
        limit: args?.limit || 120,
      });
      return { ok: true, ...catalog };
    }
  ),

  tool(
    'atax_compute_remote_message_poll_vote',
    'Cast or toggle a vote on an interactive poll embedded in an ATAX Messaging direct thread or group chat message.',
    'atax:write',
    schema(
      {
        workerId: { type: 'string', minLength: 2, maxLength: 80 },
        groupId: { type: 'string', minLength: 4, maxLength: 80 },
        channelId: { type: 'string', minLength: 2, maxLength: 80 },
        messageId: { type: 'string', minLength: 1, maxLength: 80 },
        pollId: { type: 'string', minLength: 1, maxLength: 80 },
        optionId: { type: 'string', minLength: 1, maxLength: 80 },
        voterId: { type: 'string', minLength: 1, maxLength: 120 },
        voterLabel: { type: 'string', minLength: 1, maxLength: 120 },
      },
      ['messageId', 'pollId', 'optionId']
    ),
    async (args, _db, principal, ctx) => {
      const actor = assertMutationAuthorized(principal, ctx);
      const { channelId } = assertTargetChannelId(args);
      const control = createRemoteControlStore(ctx.env, ctx.fetcher);
      const message = await control.voteOnMessagePoll(channelId, args.messageId, {
        pollId: args.pollId,
        optionId: args.optionId,
        voterId: args.voterId || `mcp:${actor || 'agent'}`,
        voterLabel: args.voterLabel || actor || 'ATAX Agent',
      });
      return { ok: true, channelId, message };
    }
  ),

  tool(
    'atax_compute_remote_message_questionnaire_submit',
    'Submit or update structured answers to an interactive planning questionnaire embedded in an ATAX Messaging direct thread or group chat message.',
    'atax:write',
    schema(
      {
        workerId: { type: 'string', minLength: 2, maxLength: 80 },
        groupId: { type: 'string', minLength: 4, maxLength: 80 },
        channelId: { type: 'string', minLength: 2, maxLength: 80 },
        messageId: { type: 'string', minLength: 1, maxLength: 80 },
        questionnaireId: { type: 'string', minLength: 1, maxLength: 80 },
        answers: {
          type: 'object',
          description: 'Map of questionId -> answer (string, string[], number, or boolean).',
        },
        respondentId: { type: 'string', minLength: 1, maxLength: 120 },
        respondentLabel: { type: 'string', minLength: 1, maxLength: 120 },
      },
      ['messageId', 'questionnaireId', 'answers']
    ),
    async (args, _db, principal, ctx) => {
      const actor = assertMutationAuthorized(principal, ctx);
      const { channelId } = assertTargetChannelId(args);
      const control = createRemoteControlStore(ctx.env, ctx.fetcher);
      const message = await control.submitMessageQuestionnaire(channelId, args.messageId, {
        questionnaireId: args.questionnaireId,
        answers: args.answers || {},
        respondentId: args.respondentId || `mcp:${actor || 'agent'}`,
        respondentLabel: args.respondentLabel || actor || 'ATAX Agent',
      });
      return { ok: true, channelId, message };
    }
  ),

  tool(
    'atax_compute_remote_endpoints_list',
    'Inspect registered application endpoints, local verification state, health, and load-balancing routing eligibility across ATAX Remote machines.',
    'atax:read',
    schema({
      workerId: { type: 'string', minLength: 2, maxLength: 80 },
      appId: { type: 'string', minLength: 1, maxLength: 100 },
      healthyOnly: { type: 'boolean' },
    }),
    async (args, _db, _principal, ctx) => {
      const store = createLocalWorkerStore(ctx.env, ctx.fetcher);
      const control = createRemoteControlStore(ctx.env, ctx.fetcher);
      const [workers, endpoints] = await Promise.all([
        store.listWorkers(),
        control.listEndpoints({
          workerId: args?.workerId || null,
          appId: args?.appId || null,
          healthyOnly: Boolean(args?.healthyOnly),
        }),
      ]);
      const onlineSet = new Set(workers.filter((w) => w.online).map((w) => w.worker_id));
      const enriched = endpoints.map((ep) => ({
        ...ep,
        workerOnline: onlineSet.has(ep.worker_id),
        routable: Boolean(ep.verified && ep.health_status === 'healthy' && onlineSet.has(ep.worker_id)),
        gatewayPath: `/api/remote/gateway/${encodeURIComponent(ep.app_id)}${ep.base_path === '/' ? '' : ep.base_path}`,
      }));
      return {
        ok: true,
        count: enriched.length,
        routableCount: enriched.filter((e) => e.routable).length,
        endpoints: enriched,
      };
    }
  ),

  tool(
    'atax_compute_remote_android_apps_list',
    'Discover launchable installed Android applications on a target ATAX Remote Android phone via PackageManager (distinct from ATAX supervised server apps). Returns a durable command receipt; inspect results via atax_compute_remote_android_command_inspect.',
    'atax:write',
    schema(
      {
        workerId: { type: 'string', minLength: 2, maxLength: 80 },
        query: { type: 'string', maxLength: 120 },
        limit: { type: 'integer', minimum: 1, maximum: 200 },
        offset: { type: 'integer', minimum: 0, maximum: 5000 },
        includeSystem: { type: 'boolean' },
        timeoutMs: { type: 'integer', minimum: 1000, maximum: 60000 },
        idempotencyKey: { type: 'string', minLength: 1, maxLength: 120 },
      },
      ['workerId']
    ),
    async (args, _db, principal, ctx) => {
      const actor = assertMutationAuthorized(principal, ctx);
      const workerId = assertTargetWorkerId(args.workerId);
      const control = createRemoteControlStore(ctx.env, ctx.fetcher);
      const { command, deduplicated } = await control.submitAndroidAutomationCommand(
        workerId,
        {
          action: 'list_apps',
          args: {
            query: args.query ?? '',
            limit: args.limit ?? 50,
            offset: args.offset ?? 0,
            includeSystem: args.includeSystem !== false,
          },
          timeoutMs: args.timeoutMs ?? 15000,
          idempotencyKey: args.idempotencyKey ?? null,
        },
        { actor }
      );
      return { ok: true, deduplicated, command };
    }
  ),

  tool(
    'atax_compute_remote_android_app_launch',
    'Request launching an installed Android application by exact package name on a target ATAX Remote Android phone. Handles background-launch restrictions transparently (returning requires_user_action with a notification action when Android blocks background Activity start).',
    'atax:write',
    schema(
      {
        workerId: { type: 'string', minLength: 2, maxLength: 80 },
        packageName: { type: 'string', minLength: 3, maxLength: 160 },
        timeoutMs: { type: 'integer', minimum: 1000, maximum: 60000 },
        idempotencyKey: { type: 'string', minLength: 1, maxLength: 120 },
      },
      ['workerId', 'packageName']
    ),
    async (args, _db, principal, ctx) => {
      const actor = assertMutationAuthorized(principal, ctx);
      const workerId = assertTargetWorkerId(args.workerId);
      const control = createRemoteControlStore(ctx.env, ctx.fetcher);
      const { command, deduplicated } = await control.submitAndroidAutomationCommand(
        workerId,
        {
          action: 'launch_app',
          args: { packageName: args.packageName },
          timeoutMs: args.timeoutMs ?? 15000,
          idempotencyKey: args.idempotencyKey ?? null,
        },
        { actor }
      );
      return { ok: true, deduplicated, command };
    }
  ),

  tool(
    'atax_compute_remote_android_open_url',
    'Open a validated HTTPS URL in the browser on a target ATAX Remote Android phone. Rejects javascript:, file:, content:, data:, intent:, and non-HTTPS URLs.',
    'atax:write',
    schema(
      {
        workerId: { type: 'string', minLength: 2, maxLength: 80 },
        url: { type: 'string', minLength: 10, maxLength: 2048 },
        timeoutMs: { type: 'integer', minimum: 1000, maximum: 60000 },
        idempotencyKey: { type: 'string', minLength: 1, maxLength: 120 },
      },
      ['workerId', 'url']
    ),
    async (args, _db, principal, ctx) => {
      const actor = assertMutationAuthorized(principal, ctx);
      const workerId = assertTargetWorkerId(args.workerId);
      const control = createRemoteControlStore(ctx.env, ctx.fetcher);
      const { command, deduplicated } = await control.submitAndroidAutomationCommand(
        workerId,
        {
          action: 'open_url',
          args: { url: args.url },
          timeoutMs: args.timeoutMs ?? 15000,
          idempotencyKey: args.idempotencyKey ?? null,
        },
        { actor }
      );
      return { ok: true, deduplicated, command };
    }
  ),

  tool(
    'atax_compute_remote_android_accessibility_status',
    'Inspect the reported Android AccessibilityService consent/enabled status, active automation state, and supported automation capabilities for a target ATAX Remote Android phone. Optionally set refresh=true to dispatch a live accessibility_status probe.',
    'atax:read',
    schema(
      {
        workerId: { type: 'string', minLength: 2, maxLength: 80 },
        refresh: { type: 'boolean' },
      },
      ['workerId']
    ),
    async (args, _db, principal, ctx) => {
      const workerId = assertTargetWorkerId(args.workerId);
      const control = createRemoteControlStore(ctx.env, ctx.fetcher);
      const capabilities = await control.getAndroidCapabilities(workerId);
      let refreshCommand = null;
      if (args.refresh) {
        const actor = assertMutationAuthorized(principal, ctx);
        const submitted = await control.submitAndroidAutomationCommand(
          workerId,
          { action: 'accessibility_status', args: {}, timeoutMs: 10000 },
          { actor }
        );
        refreshCommand = submitted.command;
      }
      return {
        ok: true,
        workerId,
        capabilities,
        ...(refreshCommand ? { refreshCommand } : {}),
      };
    }
  ),

  tool(
    'atax_compute_remote_android_accessibility_command',
    'Dispatch a typed, user-authorized Android AccessibilityService UI automation command (ui_inspect, ui_click, ui_scroll, ui_swipe, ui_input_text, ui_focus, ui_navigate, ui_wait_for) to a target ATAX Remote Android phone. Requires the user to have manually enabled the ATAX AccessibilityService in Android Settings.',
    'atax:write',
    schema(
      {
        workerId: { type: 'string', minLength: 2, maxLength: 80 },
        action: { type: 'string', enum: [...ANDROID_ACCESSIBILITY_ACTIONS] },
        args: { type: 'object' },
        requiresConfirmation: { type: 'boolean' },
        timeoutMs: { type: 'integer', minimum: 1000, maximum: 60000 },
        expiresInMs: { type: 'integer', minimum: 5000, maximum: 600000 },
        idempotencyKey: { type: 'string', minLength: 1, maxLength: 120 },
      },
      ['workerId', 'action']
    ),
    async (args, _db, principal, ctx) => {
      const actor = assertMutationAuthorized(principal, ctx);
      const workerId = assertTargetWorkerId(args.workerId);
      const control = createRemoteControlStore(ctx.env, ctx.fetcher);
      const { command, deduplicated } = await control.submitAndroidAutomationCommand(
        workerId,
        {
          action: args.action,
          args: args.args || {},
          requiresConfirmation: Boolean(args.requiresConfirmation),
          timeoutMs: args.timeoutMs ?? 15000,
          expiresInMs: args.expiresInMs ?? 120000,
          idempotencyKey: args.idempotencyKey ?? null,
        },
        { actor }
      );
      return { ok: true, deduplicated, command };
    }
  ),

  tool(
    'atax_compute_remote_android_command_inspect',
    'Inspect the lifecycle status and structured result of a specific Android automation command (by commandId) or list recent Android automation commands for a target workerId.',
    'atax:read',
    schema({
      commandId: { type: 'string', minLength: 4, maxLength: 80 },
      workerId: { type: 'string', minLength: 2, maxLength: 80 },
      status: { type: 'string', maxLength: 40 },
      limit: { type: 'integer', minimum: 1, maximum: 100 },
    }),
    async (args, _db, _principal, ctx) => {
      const control = createRemoteControlStore(ctx.env, ctx.fetcher);
      if (args.commandId) {
        const command = await control.getAndroidAutomationCommand(args.commandId);
        if (!command) {
          throw Object.assign(new Error(`Android automation command "${args.commandId}" not found`), { status: 404 });
        }
        return { ok: true, command };
      }
      if (!args.workerId) {
        throw Object.assign(new Error('Either commandId or workerId is required'), { status: 400 });
      }
      const workerId = assertTargetWorkerId(args.workerId);
      const commands = await control.listAndroidAutomationCommands(workerId, {
        status: args.status || null,
        limit: args.limit ?? 25,
      });
      return { ok: true, workerId, count: commands.length, commands };
    }
  ),
  tool(
    'atax_remote_workers_availability',
    'Fetch a fresh, heartbeat-verified list of available ATAX remote workers (macOS, Linux, Windows, Android, iOS) with live freshness, concurrency capacity, platform, and capability metadata so MCP clients can plan execution accordingly.',
    'atax:read',
    schema({
      staleAfterSeconds: {
        type: 'integer',
        minimum: 15,
        maximum: 3600,
        description: 'Maximum heartbeat age in seconds before a remote worker is treated as stale/unavailable (default: 120).',
      },
      onlyAvailable: {
        type: 'boolean',
        description: 'When true, return only currently fresh, online, non-busy remote workers in the workers array (summary counts still reflect the full fleet).',
      },
      platform: {
        type: 'string',
        minLength: 1,
        maxLength: 40,
        description: 'Optional platform filter (e.g. macos, linux, windows, android, ios).',
      },
      capability: {
        type: 'string',
        minLength: 1,
        maxLength: 80,
        description: 'Optional capability filter (e.g. shell, docker, browser, gpu).',
      },
    }),
    async (args, _db, _principal, ctx) => {
      const staleAfterSeconds = Math.max(
        15,
        Math.min(3600, Math.floor(Number(args?.staleAfterSeconds ?? DEFAULT_DEVICE_STALE_SECONDS) || DEFAULT_DEVICE_STALE_SECONDS))
      );
      const onlyAvailable = Boolean(args?.onlyAvailable);
      const platformFilter = String(args?.platform || '').trim().toLowerCase();
      const capabilityFilter = String(args?.capability || '').trim().toLowerCase();

      const store = createLocalWorkerStore(ctx.env, ctx.fetcher);
      const nowMs = Date.now();
      const checkedAt = new Date(nowMs).toISOString();
      await store.reconcileStaleJobs({ nowMs, staleAfterSeconds }).catch(() => {});
      const rawWorkers = await store.listWorkers({ staleAfterSeconds });

      const evaluated = [];
      for (const row of Array.isArray(rawWorkers) ? rawWorkers : []) {
        const normalized = normalizeExecutionTarget(
          { ...row, targetClass: 'remote_device', staleAfterSeconds },
          { nowMs }
        );
        if (!normalized) continue;
        const effectiveAvailabilityState =
          !normalized.heartbeatFresh &&
          !['offline', 'disabled', 'draining'].includes(normalized.availabilityState)
            ? 'stale'
            : normalized.availabilityState;
        const available = Boolean(
          normalized.online &&
            normalized.heartbeatFresh &&
            !normalized.draining &&
            !normalized.disabled &&
            effectiveAvailabilityState !== 'busy' &&
            normalized.activeInvocations < normalized.maxConcurrency
        );
        evaluated.push({
          workerId: normalized.workerId,
          workerSessionId: normalized.workerSessionId || row?.worker_session_id || null,
          hostname: normalized.hostname,
          platform: normalized.platform,
          arch: normalized.arch,
          status: normalized.status,
          connectionState: normalized.connectionState,
          executionState: normalized.executionState,
          canReceiveMessages: normalized.canReceiveMessages,
          availabilityState: effectiveAvailabilityState,
          online: normalized.online,
          available,
          heartbeatFresh: normalized.heartbeatFresh,
          heartbeatAgeSeconds: normalized.heartbeatAgeSeconds,
          lastHeartbeatAt: normalized.lastHeartbeatAt,
          capabilities: normalized.capabilities,
          maxConcurrency: normalized.maxConcurrency,
          activeInvocations: normalized.activeInvocations,
          currentJobId: row?.current_job_id || null,
          currentExecutionId: normalized.currentExecutionId || row?.current_execution_id || null,
          currentPhase: normalized.currentPhase || row?.current_phase || null,
          lastProgressAt: normalized.lastProgressAt || row?.last_progress_at || null,
          maxExecutionSeconds: normalized.maxExecutionSeconds,
          backgroundRestricted: normalized.backgroundRestricted,
          draining: normalized.draining,
          disabled: normalized.disabled,
          targetClass: normalized.targetClass,
          endpointIdentity: normalized.endpointIdentity,
        });
      }

      const normalizePlatformAlias = (val) => {
        const lower = String(val || '').trim().toLowerCase();
        if (lower === 'darwin' || lower === 'osx') return 'macos';
        if (lower === 'win32') return 'windows';
        return lower;
      };
      const normalizedPlatformFilter = normalizePlatformAlias(platformFilter);
      const platformMatched = normalizedPlatformFilter
        ? evaluated.filter((w) => normalizePlatformAlias(w.platform) === normalizedPlatformFilter)
        : evaluated;
      const capabilityMatched = capabilityFilter
        ? platformMatched.filter((w) =>
            w.capabilities.some((c) => String(c || '').toLowerCase() === capabilityFilter)
          )
        : platformMatched;

      const onlineCount = capabilityMatched.filter((w) => w.online).length;
      const availableCount = capabilityMatched.filter((w) => w.available).length;
      const busyCount = capabilityMatched.filter(
        (w) => w.online && (w.availabilityState === 'busy' || w.activeInvocations >= w.maxConcurrency)
      ).length;
      const staleCount = capabilityMatched.filter((w) => w.availabilityState === 'stale').length;
      const offlineCount = capabilityMatched.filter(
        (w) => w.availabilityState === 'offline' || w.availabilityState === 'disabled'
      ).length;

      const workers = onlyAvailable ? capabilityMatched.filter((w) => w.available) : capabilityMatched;

      const connectedCount = capabilityMatched.filter((w) => w.connectionState === 'connected').length;
      const suspendedCount = capabilityMatched.filter((w) => w.executionState === 'suspended').length;
      return {
        checkedAt,
        staleAfterSeconds,
        backend: store.backend,
        totalCount: capabilityMatched.length,
        connectedCount,
        onlineCount,
        availableCount,
        busyCount,
        suspendedCount,
        staleCount,
        offlineCount,
        workers,
      };
    }
  ),

  tool(
    'atax_compute_remote_local_mcp_call',
    'Invoke a single generic JSON-RPC 2.0 MCP call against an allowlisted loopback Streamable HTTP endpoint (127.0.0.1 / localhost / ::1) on a target ATAX Remote machine via the unified compute-pool workflow dispatch envelope.',
    'atax:write',
    schema(
      {
        workerId: { type: 'string', minLength: 2, maxLength: 80 },
        appId: { type: 'string', minLength: 1, maxLength: 120 },
        port: { type: 'integer', minimum: 1024, maximum: 65535 },
        path: { type: 'string', minLength: 1, maxLength: 256 },
        host: { type: 'string', enum: ['127.0.0.1', 'localhost', '::1', '[::1]'] },
        method: { type: 'string', minLength: 1, maxLength: 160 },
        params: { type: 'object' },
        rpcId: { type: ['string', 'integer'] },
        sessionId: { type: 'string', maxLength: 200 },
        timeoutMs: { type: 'integer', minimum: 1000, maximum: 60000 },
        maxResponseBytes: { type: 'integer', minimum: 4096, maximum: 4194304 },
      },
      ['workerId', 'method']
    ),
    async (args, db, principal, ctx) => {
      assertMutationAuthorized(principal, ctx);
      const workerId = assertTargetWorkerId(args.workerId);
      const timeoutMs = Math.max(1000, Math.min(60000, Number(args.timeoutMs) || 15000));
      const ownerId = String(principal?.id || ctx?.env?.MCP_OWNER_SUBJECT || 'owner');
      const workflowId = 'atax_remote_local_mcp';
      const nodeId = 'local_mcp_call';
      const runId = `localmcp_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
      const dispatchId = createDispatchId('disp_localmcp_');
      const idempotencyKey = buildIdempotencyKey(runId, nodeId, 1);
      const logicalKey = buildLogicalIdempotencyKey(runId, nodeId);
      const leaseSeconds = Math.max(30, Math.ceil((timeoutMs + 15000) / 1000));
      const envelope = createExecutionEnvelope({
        dispatchId,
        workflowId,
        runId,
        nodeId,
        target: { class: 'remote_device', workerId },
        attempt: 1,
        fenceToken: 1,
        timeoutMs,
        inputs: {
          op: 'mcp.call',
          appId: args.appId || null,
          port: args.port || null,
          path: args.path || null,
          host: args.host || '127.0.0.1',
          method: args.method,
          params: args.params || {},
          id: args.rpcId ?? 1,
          sessionId: args.sessionId || null,
          timeoutMs,
          maxResponseBytes: args.maxResponseBytes || null,
        },
        nodeSpec: {
          kind: 'capability_endpoint',
          capabilityCategory: 'local_mcp',
          label: `local_mcp.call:${args.method}`.slice(0, 160),
          timeoutMs,
        },
        policy: {
          maxAttempts: 1,
          leaseSeconds,
        },
        ownerSubject: ownerId,
      });
      const dispatch = await defaultWorkflowDispatchStore.createDispatch(db, {
        dispatchId,
        workflowId,
        runId,
        nodeId,
        ownerId,
        attempt: 1,
        idempotencyKey,
        logicalKey,
        targetClass: 'remote_device',
        targetWorkerId: workerId,
        status: 'pending',
        fencingToken: 1,
        envelope,
      });
      const adapter = createRemoteDeviceTargetAdapter({
        dispatchStore: defaultWorkflowDispatchStore,
        pollIntervalMs: 750,
      });
      const completed = await adapter.execute({
        db,
        dispatch,
        timeoutMs: Math.min(55000, timeoutMs + 5000),
      });
      const receipt = completed?.receipt || null;
      const value = receipt?.output?.value ?? completed?.result ?? receipt;
      const succeeded = completed?.status === 'succeeded' && receipt?.status !== 'failed' && value?.ok !== false;
      return {
        ok: succeeded,
        workerId,
        dispatchId: completed?.dispatchId || dispatch.dispatchId,
        status: completed?.status || 'unknown',
        result: value,
        error: succeeded
          ? null
          : (completed?.errorMessage || receipt?.error?.message || value?.error || completed?.error || 'Local MCP call failed.'),
      };
    }
  ),

  tool(
    'atax_compute_remote_local_mcp_discover',
    'List and optionally probe allowlisted loopback MCP endpoints on a target ATAX Remote machine (opt-in via localMcpPolicy.allowDiscovery and local machine ceiling).',
    'atax:read',
    schema(
      {
        workerId: { type: 'string', minLength: 2, maxLength: 80 },
        probe: { type: 'boolean' },
        timeoutMs: { type: 'integer', minimum: 1000, maximum: 30000 },
      },
      ['workerId']
    ),
    async (args, db, principal, ctx) => {
      const workerId = assertTargetWorkerId(args.workerId);
      const timeoutMs = Math.max(1000, Math.min(30000, Number(args.timeoutMs) || 8000));
      const ownerId = String(principal?.id || ctx?.env?.MCP_OWNER_SUBJECT || 'owner');
      const workflowId = 'atax_remote_local_mcp';
      const nodeId = 'local_mcp_discover';
      const runId = `localmcpdisc_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
      const dispatchId = createDispatchId('disp_localmcpdisc_');
      const idempotencyKey = buildIdempotencyKey(runId, nodeId, 1);
      const logicalKey = buildLogicalIdempotencyKey(runId, nodeId);
      const leaseSeconds = Math.max(30, Math.ceil((timeoutMs + 10000) / 1000));
      const envelope = createExecutionEnvelope({
        dispatchId,
        workflowId,
        runId,
        nodeId,
        target: { class: 'remote_device', workerId },
        attempt: 1,
        fenceToken: 1,
        timeoutMs,
        inputs: {
          op: 'mcp.discover',
          probe: args.probe !== false,
          timeoutMs,
        },
        nodeSpec: {
          kind: 'capability_endpoint',
          capabilityCategory: 'local_mcp',
          label: 'local_mcp.discover',
          timeoutMs,
        },
        policy: {
          maxAttempts: 1,
          leaseSeconds,
        },
        ownerSubject: ownerId,
      });
      const dispatch = await defaultWorkflowDispatchStore.createDispatch(db, {
        dispatchId,
        workflowId,
        runId,
        nodeId,
        ownerId,
        attempt: 1,
        idempotencyKey,
        logicalKey,
        targetClass: 'remote_device',
        targetWorkerId: workerId,
        status: 'pending',
        fencingToken: 1,
        envelope,
      });
      const adapter = createRemoteDeviceTargetAdapter({
        dispatchStore: defaultWorkflowDispatchStore,
        pollIntervalMs: 750,
      });
      const completed = await adapter.execute({
        db,
        dispatch,
        timeoutMs: Math.min(35000, timeoutMs + 5000),
      });
      const receipt = completed?.receipt || null;
      const value = receipt?.output?.value ?? completed?.result ?? receipt;
      const succeeded = completed?.status === 'succeeded' && receipt?.status !== 'failed' && value?.ok !== false;
      return {
        ok: succeeded,
        workerId,
        dispatchId: completed?.dispatchId || dispatch.dispatchId,
        status: completed?.status || 'unknown',
        result: value,
        error: succeeded
          ? null
          : (completed?.errorMessage || receipt?.error?.message || value?.error || completed?.error || 'Local MCP discovery failed.'),
      };
    }
  ),
];

export const ataxRemoteTools = [...canonicalAliasedTools, ...remoteManagementTools];
