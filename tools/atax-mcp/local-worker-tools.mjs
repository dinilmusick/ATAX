/**
 * tools/atax-mcp/local-worker-tools.mjs
 * Canonical MCP operations for ATAX local machine compute daemons (local_daemon provider).
 * Prefixed with `atax_compute_` so they automatically register inside `atax_module_workers`
 * alongside cloud compute providers without adding a new top-level module.
 */
import { createLocalWorkerStore } from './local-worker-store.mjs';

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

export const localWorkerTools = [
  tool(
    'atax_compute_local_workers_list',
    'List locally running ATAX compute daemons (macOS Intel, Ubuntu, etc.) connected outbound to the ATAX MCP server, including online/idle/busy status and machine capabilities.',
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
        staleAfterSeconds: args?.staleAfterSeconds ?? null,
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
    'Queue a git checkout, build, test, or deploy job for execution on a connected ATAX local machine daemon (macOS or Ubuntu) without port forwarding or third-party cloud credentials.',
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
          description: 'Safe folder name inside the worker workspace root (letters, digits, ., _, -).',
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
          description: 'Optional target local worker ID (omit to run on the first available idle machine).',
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
      },
      ['repoUrl', 'repoName', 'steps']
    ),
    async (args, _db, principal, ctx) => {
      const store = createLocalWorkerStore(ctx.env, ctx.fetcher);
      const job = await store.submitJob({
        repoUrl: args.repoUrl,
        repoName: args.repoName,
        ref: args.ref || 'main',
        steps: args.steps,
        workerId: args.workerId || null,
        env: args.env || {},
        timeoutMs: args.timeoutMs,
        createdBy: principal?.id || 'atax',
      });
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
    'Inspect status, step results, exit code, and streamed logs for a job running on an ATAX local machine daemon.',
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
      },
      ['jobId']
    ),
    async (args, _db, _principal, ctx) => {
      const store = createLocalWorkerStore(ctx.env, ctx.fetcher);
      const job = await store.getJob(args.jobId);
      if (!job) throw Object.assign(new Error('Local worker job not found'), { status: 404 });
      const tail = args.tailLogs ?? 100;
      const logs = Array.isArray(job.logs) ? job.logs.slice(-tail) : [];
      return {
        providerId: 'local_daemon',
        jobId: job.job_id,
        status: job.status,
        workerId: job.worker_id,
        repoName: job.repo_name,
        ref: job.ref,
        exitCode: job.exit_code,
        error: job.error,
        cancelRequested: job.cancel_requested,
        stepResults: job.step_results || [],
        logs,
        createdAt: job.created_at,
        startedAt: job.started_at,
        finishedAt: job.finished_at,
      };
    }
  ),

  tool(
    'atax_compute_local_job_cancel',
    'Cancel a queued or running job on an ATAX local machine daemon.',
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
    'atax_compute_local_worker_enroll_approve',
    'Approve a pending ATAX local desktop or Android worker enrollment session by userCode or sessionId, minting a per-device token pushed immediately over Realtime SSE.',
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
    'List issued per-device local worker tokens (metadata only; never returns secrets or hashes).',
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
    'Revoke a specific enrolled local desktop or mobile worker token by tokenId.',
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

// Canonical ATAX Remote names. Legacy local-worker tool names remain available
// for installed clients and existing automations during the compatibility period.
const remoteToolNames = {
  atax_compute_local_workers_list: 'atax_compute_remote_machines_list',
  atax_compute_local_job_submit: 'atax_compute_remote_job_submit',
  atax_compute_local_job_status: 'atax_compute_remote_job_status',
  atax_compute_local_job_cancel: 'atax_compute_remote_job_cancel',
  atax_compute_local_worker_enroll_approve: 'atax_compute_remote_enrollment_approve',
  atax_compute_local_worker_tokens_list: 'atax_compute_remote_tokens_list',
  atax_compute_local_worker_token_revoke: 'atax_compute_remote_token_revoke',
};

const remoteDescriptions = {
  atax_compute_remote_machines_list: 'List connected ATAX Remote machines and their online, idle, busy, and capability status.',
  atax_compute_remote_job_submit: 'Submit a repository build, test, deployment, or command job to a connected ATAX Remote machine.',
  atax_compute_remote_job_status: 'Inspect status, step results, exit code, and streamed logs for an ATAX Remote job.',
  atax_compute_remote_job_cancel: 'Cancel a queued or running job on an ATAX Remote machine.',
  atax_compute_remote_enrollment_approve: 'Approve a pending ATAX Remote desktop or Android device enrollment session.',
  atax_compute_remote_tokens_list: 'List issued ATAX Remote device tokens (metadata only; never returns secrets or hashes).',
  atax_compute_remote_token_revoke: 'Revoke an enrolled ATAX Remote device token by tokenId.',
};

export const ataxRemoteTools = localWorkerTools.map((entry) => {
  const name = remoteToolNames[entry.name];
  return name
    ? { ...entry, name, description: remoteDescriptions[name] }
    : null;
}).filter(Boolean);
