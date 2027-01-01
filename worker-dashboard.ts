import { createSettingsControlPlane, dispatchSettingsRequest, jsonHeaders } from './server/settingsControlPlane.ts';
import { dispatchAgoraApprovalRequest } from './server/elements/agora/destructiveApprovals.ts';
import { downloadThemeAsset } from './server/themeAssets.ts';
import { createSubstrateService } from './server/supabaseSubstrate.ts';
import { createSubstrateEventsResponse } from './server/supabaseRealtimeBridge.ts';
import { canonicalizeAppUrl, createAtaxWorkerRegistry } from './server/ataxWorkerRegistry';
import { buildWorkerRuntimeHeartbeatMetadata } from './server/ataxWorkerBalancer';
import { executeAtaxWorkTrigger, spawnAndRoamAgents, syncInferenceCapacity } from './server/ataxInferenceTrickle';
import {
  executeTargetedAgentHandoff,
  runPeriodicAttendanceCycle,
  type PeriodicAttendanceOptions,
  type TargetedHandoffTriggerPayload,
} from './server/agentHandoffRunner';
import { defaultWorkflowPersistenceStore } from './tools/atax-mcp/capability-workflow-service.mjs';
import { inspectSupabaseConnection, createVaultService } from './server/supabaseVault.ts';
import { handleConsentApi, renderConsentPage } from './server/oauthConsent.ts';
import { renderWorkerPairPage } from './server/workerPairPage.ts';
import {
  hydrateBrainStateFromSupabase,
  hydrateWorkflowRecordsFromSupabase,
  persistCapabilityToSupabase,
  persistBrainStateToSupabase,
  persistWorkflowRecordToSupabase,
  syncWorkflowRecordsDiffToSupabase,
} from './server/brainStateSync.ts';
import { openControlPlaneLedger } from './tools/atax-mcp/data-api-ledger.mjs';
import { loadMcpRuntimeConfig } from './tools/atax-mcp/ledger-config.mjs';
import { createHandler as createMcpHandler, routeRpc as mcpRouteRpc } from './tools/atax-mcp/worker.mjs';
import { runModelReadinessTest } from './tools/atax-mcp/model-readiness.mjs';
import { createNodeOrchestrator } from './server/nodeOrchestrator.ts';
import { dispatchDomainSpaceRequest } from './server/domainSpaceService.ts';
import {
  createBrowserAndAccountsRuntime,
  dispatchBrowserAndAccountsRequest,
  type BrowserControlPlaneDeps,
} from './server/browserControlPlane.ts';
import {
  createHydraRouteRuntime,
  dispatchHydraRequest,
  type HydraRouteRuntime,
  runHydraCronTick,
} from './server/elements/hydra/routes.ts';
import {
  createFernaRouteRuntime,
  dispatchFernaRequest,
  type FernaRouteRuntime,
} from './server/elements/ferna/routes.ts';
import {
  createTerraRouteRuntime,
  dispatchTerraRequest,
  type TerraRouteRuntime,
} from './server/elements/terra/routes.ts';
import { listProviderCapabilities, summarizeProviderCapabilities } from './shared/provider-capability-registry.mjs';
import { globalWorkerTelemetry } from './tools/atax-mcp/worker-telemetry.mjs';
import {
  addWorkflowAspectNode,
  addWorkflowCapabilityNode,
  addWorkflowSubWorkflowNode,
  createCapabilityInStore,
  createWorkflow,
  deleteCapabilityFromStore,
  deleteWorkflow,
  deleteWorkflowAspectNode,
  deleteWorkflowCapabilityNode,
  deleteWorkflowSubWorkflowNode,
  getBrainState,
  getBrainStateUpdatedAt,
  getWorkflowGraph,
  listWorkflows,
  mergeCapabilitiesWithStore,
  setBrainState,
  updateCapabilityInStore,
  updateWorkflow,
} from './tools/atax-mcp/brain-store.mjs';
import {
  createRemoteControlStore,
  isGroupChannelId,
  REMOTE_MESSAGE_TTL_DAYS,
} from './tools/atax-mcp/remote-control-store.mjs';
import {
  listChatMentionModels,
  listChatMentionsCatalog,
  maybeInvokeMentionedModel,
  parseRichAiResponse,
  resolveMessageEntityMentions,
} from './tools/atax-mcp/remote-messaging-llm.mjs';

function json(value: unknown, status = 200, extraHeaders: Record<string, string> = {}) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { ...jsonHeaders(), ...extraHeaders },
  });
}

async function substrateResponse(path: string, env: Record<string, unknown>) {
  const service = createSubstrateService(env as Record<string, string | undefined>);
  try {
    if (path === '/api/substrate/systems') return json(await service.getSystemsGraph());
    if (path === '/api/substrate/brains-goals') return json(await service.getVisionsGoalsGraph());
    if (path === '/api/substrate/worksockets') return json(await service.getWorkSockets());
    const suitabilityRoute = /^\/api\/substrate\/worksockets\/([0-9a-f-]{36})\/suitability$/i.exec(path);
    if (suitabilityRoute) return json(await service.getWorkSocketSuitability(suitabilityRoute[1]));
    if (path === '/api/substrate/skills') return json(await service.getSkillsCatalog());
    if (path === '/api/substrate/capabilities') return json(await service.getCapabilitiesCatalog());
    if (path === '/api/atax-deployments') return json(await service.getAtaxDeployments());
    if (path === '/api/atax-deployments/active') return json(await service.getActiveAtaxDeployments());
    if (path === '/api/substrate/workers') return json(await service.getActiveWorkers());
    if (path === '/api/substrate/local-compute-environments') return json(await service.getLocalComputeEnvironments());
    if (path === '/api/substrate/remote-compute-environments') return json(await service.getLocalComputeEnvironments());
    if (path === '/api/substrate/agents') return json(await service.getActiveAgents());
    if (path === '/api/substrate/compute-environments') {
      const vault = createVaultService(env as Record<string, string | undefined>, fetch);
      return json(await vault.getComputeEnvironmentSnapshot());
    }
    if (path === '/api/substrate/intelligence-models') return json(await service.getIntelligenceRouterModels());
    return json({ error: 'Not found' }, 404);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Supabase substrate unavailable.';
    const status =
      message.includes('ATAX_SUPABASE_URL') || message.includes('ATAX_SUPABASE_SECRET_KEY')
        ? 503
        : 502;
    return json({ error: message }, status);
  }
}

type SettingsFactory = (env: Record<string, string | undefined>) => ReturnType<typeof createSettingsControlPlane>;

export function createDashboardWorker(
  settingsFactory: SettingsFactory = (env) => createSettingsControlPlane(env)
) {
  const mcpHandler = createMcpHandler();
  let workerState: { workerId: string; db: any; lastCapacitySync: number; lastHeartbeatAt: number } | null = null;
  let workerRegistration: Promise<void> | null = null;
  let activeWorkTriggers = 0;
  let browserRuntime: BrowserControlPlaneDeps | null = null;
  let hydraRuntime: HydraRouteRuntime | null = null;
  let fernaRuntime: FernaRouteRuntime | null = null;
  let terraRuntime: TerraRouteRuntime | null = null;

  const createInProcessElementDispatchers = (
    typedEnv: Record<string, string | undefined>,
    appOrigin: string
  ) => ({
    __dispatchFerna: async (
      path: string,
      opts: { method?: string; body?: unknown } = {}
    ) => {
      if (!fernaRuntime) fernaRuntime = createFernaRouteRuntime(typedEnv);
      const method = String(opts.method || 'GET').toUpperCase();
      const syntheticReq = new Request(`${appOrigin}${path}`, {
        method,
        headers: { 'Content-Type': 'application/json', Origin: appOrigin },
        ...(opts.body != null && method !== 'GET' ? { body: JSON.stringify(opts.body) } : {}),
      });
      const result = await dispatchFernaRequest(syntheticReq, {
        ...fernaRuntime,
        authenticate: async () => ({ authenticated: true, ownerSubject: 'atax-operator' }),
      });
      return result || { status: 404, body: { error: 'Not found' } };
    },
    __dispatchTerra: async (
      path: string,
      opts: { method?: string; body?: unknown } = {}
    ) => {
      if (!terraRuntime) terraRuntime = createTerraRouteRuntime(typedEnv);
      const method = String(opts.method || 'GET').toUpperCase();
      const syntheticReq = new Request(`${appOrigin}${path}`, {
        method,
        headers: { 'Content-Type': 'application/json', Origin: appOrigin },
        ...(opts.body != null && method !== 'GET' ? { body: JSON.stringify(opts.body) } : {}),
      });
      const result = await dispatchTerraRequest(syntheticReq, {
        ...terraRuntime,
        authenticate: async () => ({ authenticated: true, ownerSubject: 'atax-operator' }),
      });
      return result || { status: 404, body: { error: 'Not found' } };
    },
  });

  const ensureBrowserRuntime = async (
    env: Record<string, string | undefined>,
    controller?: ReturnType<SettingsFactory>,
    preferredCloudflareAccount?: string
  ): Promise<BrowserControlPlaneDeps> => {
    const authFn = async (req: Request) => {
      const ctrl = controller || settingsFactory(env);
      const ok = await ctrl.authenticated(req);
      return ok ? { authenticated: true, ownerSubject: 'atax-operator' } : { authenticated: false };
    };
    const normalizedPreferred = preferredCloudflareAccount
      ? preferredCloudflareAccount.trim().toUpperCase().replace(/[^A-Z0-9_]/g, '_')
      : undefined;
    if (
      browserRuntime &&
      browserRuntime.coordinator.hasCloudflareAdapter() &&
      (!normalizedPreferred || browserRuntime.cloudflareAccountAlias === normalizedPreferred)
    ) {
      return { ...browserRuntime, authenticate: authFn };
    }
    const hydratedEnv = await loadMcpRuntimeConfig(env).catch(() => env) as Record<string, string | undefined>;
    if (!browserRuntime) {
      browserRuntime = createBrowserAndAccountsRuntime(hydratedEnv, {
        authenticate: authFn,
        preferredCloudflareAccount: normalizedPreferred,
      });
    } else if (!browserRuntime.coordinator.hasCloudflareAdapter()) {
      const upgraded = createBrowserAndAccountsRuntime(hydratedEnv, {
        authenticate: authFn,
        preferredCloudflareAccount: normalizedPreferred,
      });
      if (upgraded.coordinator.hasCloudflareAdapter()) {
        browserRuntime = upgraded;
      }
    }
    return { ...browserRuntime, authenticate: authFn };
  };

  const ensureWorkerRegistered = async (
    env: Record<string, unknown>,
    cfColo?: string | null,
    options: { syncCatalog?: boolean } = {},
  ) => {
    const rawAppUrl = String(env.APP_URL || '').trim();
    if (!rawAppUrl) return;
    if (workerRegistration) return workerRegistration;
    const syncCatalog = options.syncCatalog === true;
    if (!syncCatalog && workerState && Date.now() - workerState.lastHeartbeatAt < 3 * 60 * 60 * 1000) return;
    workerRegistration = (async () => {
      const appUrl = canonicalizeAppUrl(rawAppUrl);
      const db = await openControlPlaneLedger(env);
      const registry = createAtaxWorkerRegistry(db);
      const runtimeMeta = buildWorkerRuntimeHeartbeatMetadata(env, { appUrl, cfColo });
      const existing = workerState?.workerId
        ? await registry.heartbeat(workerState.workerId, activeWorkTriggers, runtimeMeta).catch(() => null)
        : null;
      const worker = existing || await registry.register(appUrl, runtimeMeta);
      workerState = { workerId: worker.worker_id, db, lastCapacitySync: workerState?.lastCapacitySync ?? 0, lastHeartbeatAt: Date.now() };
      if (syncCatalog && Date.now() - workerState.lastCapacitySync > 3 * 60 * 60 * 1000) {
        const lease = await db.rpc('atax_inference_sync_lease_claim_v1', {
          worker_id_in: worker.worker_id,
          lease_seconds_in: 120,
        }).catch(() => ({ claimed: false }));
        if (lease?.claimed) {
          let syncOk = false;
          try {
            await syncInferenceCapacity(env);
            syncOk = true;
          } catch {
            // Preserve the lease release path; the next worker may retry.
          } finally {
            await db.rpc('atax_inference_sync_lease_finish_v1', {
              worker_id_in: worker.worker_id,
              success_in: syncOk,
            }).catch(() => undefined);
          }
        }
        workerState.lastCapacitySync = Date.now();
      }
    })().finally(() => { workerRegistration = null; });
    return workerRegistration;
  };

  const worker = {
    async scheduled(_controller: ScheduledController, env: Record<string, unknown> = {}, _ctx?: ExecutionContext) {
      if (String(env.APP_URL || '').trim()) await ensureWorkerRegistered(env, null, { syncCatalog: true });
      await runPeriodicAttendanceCycle(env, { maxAgents: 2, maxCyclesPerAgent: 5, triggerSource: 'cron_scheduled' }).catch(() => undefined);
      await spawnAndRoamAgents(env, { maxAgents: 3, maxCyclesPerAgent: 5 }).catch(() => undefined);
      const hydratedEnv = await loadMcpRuntimeConfig(env).catch(() => env) as Record<string, string | undefined>;
      const mergedEnv = { ...(env as Record<string, string | undefined>), ...hydratedEnv };
      await runHydraCronTick(mergedEnv, { maxDrives: 5, maxStagesPerDrive: 2, maxBatchSize: 25 }).catch(() => undefined);

      // Event-driven Gravity outbox consumer: drain pending coordinator-dispatchable
      // jobs (`non_repo_ci`, `cloud_sandbox`, `cloudflare_worker`) admitted to Supabase
      // by Hydra, Ferna, Terra, or Techne workflows. Leaves `remote_device` dispatches
      // for online ATAX Remote daemons polling `/api/local-workers/dispatches/outbox/poll`.
      const sbUrl = String(mergedEnv.ATAX_SUPABASE_URL || mergedEnv.SUPABASE_URL || '').trim().replace(/\/+$/, '');
      const sbKey = String(mergedEnv.ATAX_SUPABASE_SECRET_KEY || mergedEnv.SUPABASE_SERVICE_ROLE_KEY || '').trim();
      if (sbUrl && sbKey) {
        try {
          const dispMod = (await import('./tools/atax-mcp/distributed-workflow-dispatcher.mjs')) as Record<string, any>;
          const cronEnv = {
            ...mergedEnv,
            ...(mergedEnv.ATAX_DEPLOYMENT_ID || workerState?.workerId
              ? { ATAX_DEPLOYMENT_ID: String(mergedEnv.ATAX_DEPLOYMENT_ID || workerState?.workerId) }
              : {}),
          };
          const dispatcher = dispMod.createDistributedWorkflowDispatcher({ env: cronEnv });
          const rpcDb = {
            async rpc(fnName: string, params: Record<string, unknown> = {}) {
              const r = await fetch(`${sbUrl}/rest/v1/rpc/${encodeURIComponent(fnName)}`, {
                method: 'POST',
                headers: {
                  apikey: sbKey,
                  Authorization: `Bearer ${sbKey}`,
                  'Content-Type': 'application/json',
                  Accept: 'application/json',
                },
                body: JSON.stringify(params),
              });
              if (!r.ok) throw new Error(`Supabase RPC ${fnName} failed (${r.status})`);
              return r.json().catch(() => null);
            },
            async request(path: string, init: RequestInit = {}) {
              const cleanPath = String(path || '').replace(/^\/+/, '');
              const r = await fetch(`${sbUrl}/rest/v1/${cleanPath}`, {
                ...init,
                headers: {
                  apikey: sbKey,
                  Authorization: `Bearer ${sbKey}`,
                  Accept: 'application/json',
                  ...(init.body ? { 'Content-Type': 'application/json' } : {}),
                  ...(init.headers as Record<string, string> | undefined),
                },
              });
              if (!r.ok) throw new Error(`Supabase REST ${cleanPath} failed (${r.status})`);
              if (r.status === 204) return null;
              return r.json().catch(() => null);
            },
          };
          await rpcDb.rpc('atax_mcp_workflow_runs_reconcile_stale_v1', {
            owner_subject_in: '*',
            limit_in: 500,
          }).catch(() => undefined);
          await dispatcher.drainPendingOutboxDispatches({
            db: rpcDb,
            consumerId: workerState?.workerId || 'atax-worker-cron-consumer',
            targetClasses: ['cloud_remote', 'non_repo_ci', 'cloud_sandbox', 'persistent_hosting'],
            limit: 5,
            leaseSeconds: 60,
            env: cronEnv,
            onReceipt: async ({ dispatch, receipt }: Record<string, any>) => {
              if (!dispatch?.runId || !dispatch?.workflowId || !dispatch?.ownerId || !receipt) return;
              const isFailed = receipt.status === 'failed' || receipt.status === 'timed_out' || receipt.status === 'cancelled';
              const outputVal = receipt?.output && typeof receipt.output === 'object' && 'value' in receipt.output
                ? receipt.output.value
                : receipt?.output ?? null;
              await rpcDb.rpc('atax_mcp_workflow_run_record_v1', {
                owner_subject_in: dispatch.ownerId,
                payload: {
                  id: dispatch.runId,
                  workflowId: dispatch.workflowId,
                  status: isFailed ? 'failed' : 'completed',
                  finalOutputSummary: isFailed ? null : outputVal,
                  failure: isFailed ? (receipt.error || { message: 'Peer execution failed' }) : null,
                  completedAt: receipt.completedAt || new Date().toISOString(),
                  nodeSummaries: [{
                    nodeId: dispatch.nodeId,
                    status: receipt.status === 'succeeded' ? 'completed' : receipt.status,
                    dispatchId: dispatch.dispatchId,
                    workerId: receipt.workerId || dispatch.targetWorkerId || null,
                    targetClass: dispatch.targetClass,
                  }],
                },
              }).catch(() => undefined);
            },
          });
        } catch {
          // Non-fatal: pending outbox events remain durable in Supabase for the next consumer tick.
        }
      }
    },
    async fetch(request: Request, env: Record<string, unknown> = {}, ctx?: unknown) {
      const url = new URL(request.url);

      const requestCfColo =
        typeof (request as Request & { cf?: { colo?: unknown } }).cf?.colo === 'string'
          ? String((request as Request & { cf?: { colo?: string } }).cf?.colo)
          : null;

      if (url.pathname === '/internal/atax/work-trigger' && request.method === 'POST') {
        if (String(env.APP_URL || '').trim()) {
          await ensureWorkerRegistered(env, requestCfColo);
        }
        if (!workerState) return json({ error: 'Worker is not registered' }, 503);
        let body: Record<string, unknown>;
        try {
          body = (await request.json()) as Record<string, unknown>;
        } catch {
          return json({ error: 'Invalid JSON body' }, 400);
        }
        try {
          const triggerId = String(body?.trigger_id || '');
          const dispatchToken = String(body?.dispatch_token || '');
          if (!/^[0-9a-f-]{36}$/i.test(triggerId) || !/^[0-9a-f-]{36}$/i.test(dispatchToken)) {
            return json({ error: 'Invalid work trigger envelope' }, 400);
          }
          const claim = await workerState.db.rpc('atax_work_trigger_claim_dispatch_v1', {
            trigger_id_in: triggerId,
            worker_id_in: workerState.workerId,
            dispatch_token_in: dispatchToken,
          });
          if (!claim?.claimed) return json({ error: 'Trigger unavailable', reason: claim?.reason }, 409);
          activeWorkTriggers += 1;
          try {
            const result = await executeAtaxWorkTrigger(env, claim.trigger, workerState.workerId);
            return json(result, result.ok ? 200 : 502);
          } finally {
            activeWorkTriggers = Math.max(0, activeWorkTriggers - 1);
          }
        } catch (error) {
          return json({ error: error instanceof Error ? error.message : 'Work Trigger execution failed' }, 502);
        }
      }

      if (String(env.APP_URL || '').trim()) {
        const task = ensureWorkerRegistered(env, requestCfColo).catch(() => undefined);
        const execCtx = ctx as { waitUntil?: (promise: Promise<unknown>) => void } | undefined;
        if (execCtx && typeof execCtx.waitUntil === 'function') {
          execCtx.waitUntil(task);
        } else {
          await task;
        }
      }

      if (url.pathname === '/api/vault/lease/redeem' && request.method === 'POST') {
        const authHeader = String(request.headers.get('Authorization') || '').trim();
        let leaseToken = authHeader.toLowerCase().startsWith('bearer ') ? authHeader.slice(7).trim() : '';
        if (!leaseToken) {
          const body = await request.json().catch(() => null) as Record<string, unknown> | null;
          leaseToken = String(body?.lease_token || body?.leaseToken || '').trim();
        }
        const hydratedEnv = await loadMcpRuntimeConfig(env).catch(() => env) as Record<string, string | undefined>;
        const mergedEnv = { ...(env as Record<string, string | undefined>), ...hydratedEnv };
        const brokerMod = (await import('./tools/atax-mcp/vault-credential-broker.mjs')) as Record<string, any>;
        const redeemed = await brokerMod.redeemVaultCredentialLease({ env: mergedEnv, leaseToken });
        return json(redeemed, Number(redeemed?.status) || (redeemed?.ok ? 200 : 401));
      }

      if (
        url.pathname === '/mcp' ||
        url.pathname === '/socket' ||
        url.pathname === '/api/local-workers' ||
        url.pathname.startsWith('/api/local-workers/') ||
        url.pathname === '/api/remote' ||
        url.pathname.startsWith('/api/remote/') ||
        url.pathname === '/.well-known/oauth-protected-resource' ||
        url.pathname === '/.well-known/oauth-protected-resource/mcp' ||
        url.pathname === '/.well-known/oauth-authorization-server' ||
        url.pathname === '/.well-known/oauth-authorization-server/mcp' ||
        url.pathname === '/.well-known/openid-configuration'
      ) {
        const typedEnv = env as Record<string, string | undefined>;
        const requestExecCtx = ctx as { waitUntil?: (promise: Promise<unknown>) => void } | undefined;
        const runBackground = (task: Promise<unknown>) => {
          if (requestExecCtx && typeof requestExecCtx.waitUntil === 'function') {
            requestExecCtx.waitUntil(task);
          } else {
            task.catch(() => undefined);
          }
        };
        if (
          (url.pathname === '/mcp' && request.method === 'POST') ||
          (url.pathname === '/api/remote/dispatches/execute' && request.method === 'POST') ||
          (url.pathname === '/api/local-workers/dispatches/execute' && request.method === 'POST') ||
          url.pathname.includes('/messages/mentions') ||
          (url.pathname.endsWith('/messages') && request.method === 'POST')
        ) {
          // Brain-state hydration must never block the MCP request path: it performs
          // Supabase subrequests and a slow/hung backend used to hang the Worker
          // until Cloudflare closed the connection (intermittent 503 CONNECTION_CLOSED).
          runBackground(hydrateBrainStateFromSupabase(typedEnv).catch(() => undefined));
        }
        const beforeUpdatedAt = getBrainStateUpdatedAt();
        if (
          !workerState?.workerId &&
          String(env.APP_URL || '').trim() &&
          (url.pathname === '/mcp' || url.pathname === '/api/remote/dispatches/execute' || url.pathname === '/api/local-workers/dispatches/execute')
        ) {
          runBackground(ensureWorkerRegistered(env, requestCfColo).catch(() => undefined));
        }
        const resolvedDeploymentId = String(env.ATAX_DEPLOYMENT_ID || workerState?.workerId || '').trim();
        const mcpEnv = {
          ...env,
          ...(resolvedDeploymentId ? { ATAX_DEPLOYMENT_ID: resolvedDeploymentId } : {}),
          __isSettingsSessionAuthenticated: () =>
            settingsFactory(env as Record<string, string | undefined>).authenticated(request),
          __spawnAndRoamAgents: (opts: { maxAgents?: number; maxCyclesPerAgent?: number } = {}) =>
            spawnAndRoamAgents(env, opts),
          __handoffExecuteImmediate: (handoffPayload: TargetedHandoffTriggerPayload) =>
            executeTargetedAgentHandoff(env, handoffPayload),
          __handoffPeriodicAttend: (opts: PeriodicAttendanceOptions = {}) =>
            runPeriodicAttendanceCycle(env, opts),
          __getBrowserControlPlane: (preferredCloudflareAccount?: string) =>
            ensureBrowserRuntime(typedEnv, undefined, preferredCloudflareAccount),
          ...createInProcessElementDispatchers(
            typedEnv,
            canonicalizeAppUrl(String(typedEnv.APP_URL || url.origin))
          ),
          __appOrigin: canonicalizeAppUrl(String(typedEnv.APP_URL || url.origin)),
        };
        const response = await mcpHandler(request, mcpEnv, ctx);
        if (
          (url.pathname === '/mcp' || url.pathname.endsWith('/messages')) &&
          request.method === 'POST' &&
          getBrainStateUpdatedAt() !== beforeUpdatedAt
        ) {
          const persistCtx = ctx as { waitUntil?: (promise: Promise<unknown>) => void } | undefined;
          if (persistCtx && typeof persistCtx.waitUntil === 'function') {
            persistCtx.waitUntil(persistBrainStateToSupabase(typedEnv).catch(() => undefined));
          } else {
            await persistBrainStateToSupabase(typedEnv);
          }
        }
        return response;
      }

      if (url.pathname === '/health') {
        const conn = inspectSupabaseConnection(env as Record<string, string | undefined>);
        return json({
          service: 'atax',
          version: '1.1.0',
          status: 'ok',
          transports: ['dashboard', 'mcp', 'socket'],
          databaseTransport:
            env.ATAX_DB && typeof (env.ATAX_DB as { prepare?: unknown }).prepare === 'function'
              ? 'cloudflare-d1'
              : conn.configured
                ? 'supabase-data-api'
                : 'unconfigured',
          supabaseHost: conn.configured ? conn.hostLabel : null,
          appUrlConfigured: Boolean(String(env.APP_URL || '').trim()),
          workerRegistered: Boolean(workerState?.workerId),
          settings: { routes: true, authentication: 'instance-passkey' },
        });
      }

      if (url.pathname === '/oauth/consent') {
        return renderConsentPage(env);
      }

      if (url.pathname === '/worker/pair') {
        return renderWorkerPairPage(env);
      }

      if (url.pathname === '/api/oauth/consent') {
        const result = await handleConsentApi(request, env);
        return json(result.body, result.status);
      }

      if (url.pathname.startsWith('/api/theme-assets/')) {
        try {
          const rawPath = decodeURIComponent(url.pathname.slice('/api/theme-assets/'.length));
          return await downloadThemeAsset(
            env as Record<string, string | undefined>,
            fetch,
            rawPath
          );
        } catch (err) {
          const status = err instanceof Error && 'statusCode' in err
            ? Number((err as Error & { statusCode?: number }).statusCode)
            : 502;
          return new Response(err instanceof Error ? err.message : 'Theme asset unavailable.', { status });
        }
      }

      if (url.pathname.startsWith('/api/settings/')) {
        const controller = settingsFactory(env as Record<string, string | undefined>);
        const result = await dispatchSettingsRequest(request, controller);
        if (!result) return json({ error: 'Not found' }, 404);
        const extraHeaders = result.headers ? Object.fromEntries(result.headers.entries()) : {};
        return json(result.body, result.status, extraHeaders);
      }

      if (url.pathname.startsWith('/api/hydra')) {
        const typedEnv = env as Record<string, string | undefined>;
        const controller = settingsFactory(typedEnv);
        if (!hydraRuntime) {
          hydraRuntime = createHydraRouteRuntime(typedEnv);
        }
        const result = await dispatchHydraRequest(request, {
          ...hydraRuntime,
          authenticate: async (req) => {
            const ok = await controller.authenticated(req);
            return ok ? { authenticated: true, ownerSubject: 'atax-operator' } : { authenticated: false };
          },
        });
        if (!result) return json({ error: 'Not found' }, 404);
        return json(result.body, result.status, result.headers || {});
      }

      if (url.pathname.startsWith('/api/ferna')) {
        const typedEnv = env as Record<string, string | undefined>;
        const controller = settingsFactory(typedEnv);
        if (!fernaRuntime) {
          fernaRuntime = createFernaRouteRuntime(typedEnv);
        }
        const result = await dispatchFernaRequest(request, {
          ...fernaRuntime,
          authenticate: async (req) => {
            const ok = await controller.authenticated(req);
            return ok ? { authenticated: true, ownerSubject: 'atax-operator' } : { authenticated: false };
          },
        });
        if (!result) return json({ error: 'Not found' }, 404);
        return json(result.body, result.status, result.headers || {});
      }

      if (url.pathname.startsWith('/api/agora/approvals')) {
        const res = await dispatchAgoraApprovalRequest(request, {
          env,
          authenticate: async (req) => {
            const settings = createSettingsControlPlane(env);
            const ok = await settings.authenticated(req);
            return {
              authenticated: Boolean(ok),
              ownerSubject: 'atax-operator',
            };
          },
        });
        if (res) {
          return new Response(JSON.stringify(res.body), {
            status: res.status,
            headers: jsonHeaders(),
          });
        }
      }

      if (url.pathname.startsWith('/api/terra')) {
        const typedEnv = env as Record<string, string | undefined>;
        const controller = settingsFactory(typedEnv);
        if (!terraRuntime) {
          terraRuntime = createTerraRouteRuntime(typedEnv);
        }
        const result = await dispatchTerraRequest(request, {
          ...terraRuntime,
          authenticate: async (req) => {
            const ok = await controller.authenticated(req);
            return ok ? { authenticated: true, ownerSubject: 'atax-operator' } : { authenticated: false };
          },
        });
        if (!result) return json({ error: 'Not found' }, 404);
        return json(result.body, result.status, result.headers || {});
      }

      if (url.pathname.startsWith('/api/browser/') || url.pathname.startsWith('/api/accounts/')) {
        const typedEnv = env as Record<string, string | undefined>;
        const controller = settingsFactory(typedEnv);
        const runtime = await ensureBrowserRuntime(typedEnv, controller);
        const result = await dispatchBrowserAndAccountsRequest(request, runtime);
        if (!result) return json({ error: 'Not found' }, 404);
        if (result.status === 302 && result.headers?.Location) {
          return new Response(null, { status: 302, headers: result.headers });
        }
        return json(result.body, result.status, result.headers || {});
      }

      if (url.pathname === '/api/delegated/capabilities' && request.method === 'GET') {
        const provider = url.searchParams.get('provider') || undefined;
        const mode = url.searchParams.get('mode') || undefined;
        const directOnly = url.searchParams.get('directOnly') === 'true';
        return json({
          capabilities: listProviderCapabilities({ provider, mode, directOnly }),
          summary: summarizeProviderCapabilities(),
        });
      }

      if (url.pathname === '/api/telemetry/worker' && request.method === 'GET') {
        const provider = url.searchParams.get('provider') || null;
        const executionMode = url.searchParams.get('executionMode') || null;
        const includeRecent = url.searchParams.get('includeRecent') === 'true';
        return json({
          summary: globalWorkerTelemetry.summarize({ provider, executionMode }),
          ...(includeRecent
            ? { recentEvents: globalWorkerTelemetry.listEvents({ provider, executionMode, limit: 25 }) }
            : {}),
        });
      }

      if (url.pathname.startsWith('/api/domain-space/')) {
        const result = await dispatchDomainSpaceRequest(
          request,
          env as Record<string, string | undefined>,
        );
        if (!result) return json({ error: 'Not found' }, 404);
        return json(result.body, result.status);
      }

      if (url.pathname === '/api/substrate/visual-state') {
        const typedEnv = env as Record<string, string | undefined>;
        await hydrateBrainStateFromSupabase(typedEnv);
        if (request.method === 'POST') {
          try {
            const beforeState = getBrainState();
            const body = await request.json();
            const updated = setBrainState(body);
            await syncWorkflowRecordsDiffToSupabase(typedEnv, beforeState, updated);
            await persistBrainStateToSupabase(typedEnv);
            return json(updated);
          } catch {
            return json({ error: 'Invalid Brain state' }, 400);
          }
        }
        return json(getBrainState());
      }


      if (url.pathname === '/api/substrate/capabilities' || url.pathname.startsWith('/api/substrate/capabilities/')) {
        const typedEnv = env as Record<string, string | undefined>;
        await hydrateBrainStateFromSupabase(typedEnv);
        if (url.pathname === '/api/substrate/capabilities' && request.method === 'GET') {
          try {
            const service = createSubstrateService(typedEnv);
            const base = await service.getCapabilitiesCatalog();
            return json({
              capabilities: mergeCapabilitiesWithStore(base.capabilities || []),
              fetchedAt: base.fetchedAt || new Date().toISOString(),
            });
          } catch (error) {
            const message = error instanceof Error ? error.message : 'Supabase substrate unavailable.';
            const status =
              message.includes('ATAX_SUPABASE_URL') || message.includes('ATAX_SUPABASE_SECRET_KEY')
                ? 503
                : 502;
            return json({ error: message }, status);
          }
        }
        if (url.pathname === '/api/substrate/capabilities' && request.method === 'POST') {
          try {
            const body = (await request.json()) as Record<string, unknown>;
            if (!body.name || typeof body.name !== 'string' || !body.name.trim()) {
              return json({ error: 'Capability name is required.' }, 400);
            }
            const canonical = await persistCapabilityToSupabase(typedEnv, 'create', '', body);
            const capability = createCapabilityInStore({
              ...body,
              ...(typeof canonical?.id === 'string' ? { id: canonical.id } : {}),
              ...(typeof canonical?.slug === 'string' ? { slug: canonical.slug } : {}),
            });
            await persistBrainStateToSupabase(typedEnv);
            return json({ capability }, 201);
          } catch (err) {
            return json({ error: err instanceof Error ? err.message : 'Unable to create capability.' }, 400);
          }
        }
        const capIdMatch = /^\/api\/substrate\/capabilities\/([^/]+)$/.exec(url.pathname);
        if (capIdMatch && request.method === 'PUT') {
          try {
            const id = decodeURIComponent(capIdMatch[1]);
            const body = (await request.json()) as Record<string, unknown>;
            await persistCapabilityToSupabase(typedEnv, 'update', id, body);
            const capability = updateCapabilityInStore(id, body);
            await persistBrainStateToSupabase(typedEnv);
            return json({ capability });
          } catch (err) {
            return json({ error: err instanceof Error ? err.message : 'Unable to update capability.' }, 400);
          }
        }
        if (capIdMatch && request.method === 'DELETE') {
          try {
            const id = decodeURIComponent(capIdMatch[1]);
            await persistCapabilityToSupabase(typedEnv, 'delete', id);
            const result = deleteCapabilityFromStore(id);
            await persistBrainStateToSupabase(typedEnv);
            return json(result);
          } catch (err) {
            return json({ error: err instanceof Error ? err.message : 'Unable to delete capability.' }, 400);
          }
        }
      }

      if (url.pathname === '/api/substrate/workflows' || url.pathname.startsWith('/api/substrate/workflows/')) {
        const typedEnv = env as Record<string, string | undefined>;
        await hydrateBrainStateFromSupabase(typedEnv);
        await hydrateWorkflowRecordsFromSupabase(typedEnv);
        if (url.pathname === '/api/substrate/workflows/temporary' && request.method === 'GET') {
          const workflows = defaultWorkflowPersistenceStore
            .listAllActiveForOwner(null)
            .filter((wf: { kind?: string }) => wf.kind === 'temporary');
          return json({ workflows, count: workflows.length, retentionHours: 24 });
        }
        const tempCpMatch = /^\/api\/substrate\/workflows\/temporary\/([^/]+)\/runs\/([^/]+)\/checkpoints\/([^/]+)\/(input|output)$/.exec(url.pathname);
        if (tempCpMatch && request.method === 'GET') {
          try {
            const [, rawWfId, rawRunId, rawNodeId, phase] = tempCpMatch;
            const workflowId = decodeURIComponent(rawWfId);
            const runId = decodeURIComponent(rawRunId);
            const nodeId = decodeURIComponent(rawNodeId);
            const active = defaultWorkflowPersistenceStore.listAllActiveForOwner(null);
            const target = active.find((w: { id: string }) => w.id === workflowId);
            if (!target) return json({ error: 'Temporary workflow not found or expired.' }, 404);
            const checkpoint = await defaultWorkflowPersistenceStore.getCheckpoint(null, {
              ownerId: target.ownerId,
              workflowId,
              runId,
              nodeId,
              phase,
            });
            if (!checkpoint) return json({ error: 'Checkpoint not found.' }, 404);
            return json({ checkpoint });
          } catch (err) {
            return json({ error: err instanceof Error ? err.message : 'Unable to fetch checkpoint.' }, 400);
          }
        }
        if (url.pathname === '/api/substrate/workflows' && request.method === 'GET') {
          const workflows = listWorkflows();
          return json({ workflows, count: workflows.length });
        }
        if (url.pathname === '/api/substrate/workflows' && request.method === 'POST') {
          try {
            const body = (await request.json()) as Record<string, unknown>;
            const workflow = createWorkflow(body);
            await persistWorkflowRecordToSupabase(typedEnv, workflow.id);
            await persistBrainStateToSupabase(typedEnv);
            return json({ workflow }, 201);
          } catch (err) {
            return json({ error: err instanceof Error ? err.message : 'Unable to create workflow.' }, 400);
          }
        }
        const wfNodesMatch = /^\/api\/substrate\/workflows\/([^/]+)\/nodes$/.exec(url.pathname);
        if (wfNodesMatch && request.method === 'POST') {
          try {
            const workflowId = decodeURIComponent(wfNodesMatch[1]);
            const body = (await request.json()) as Record<string, unknown>;
            const nodeKind = String(body.nodeKind || body.kind || 'capability');
            if (nodeKind === 'capability') {
              const node = addWorkflowCapabilityNode({ ...body, workflowId });
              await persistWorkflowRecordToSupabase(typedEnv, workflowId);
              await persistBrainStateToSupabase(typedEnv);
              return json({ nodeKind, node }, 201);
            }
            if (nodeKind === 'aspect') {
              const node = addWorkflowAspectNode({ ...body, workflowId });
              await persistWorkflowRecordToSupabase(typedEnv, workflowId);
              await persistBrainStateToSupabase(typedEnv);
              return json({ nodeKind, node }, 201);
            }
            if (nodeKind === 'sub_workflow') {
              const node = addWorkflowSubWorkflowNode({ ...body, workflowId });
              await persistWorkflowRecordToSupabase(typedEnv, workflowId);
              await persistBrainStateToSupabase(typedEnv);
              return json({ nodeKind, node }, 201);
            }
            return json({ error: `Unsupported workflow nodeKind: ${nodeKind}` }, 400);
          } catch (err) {
            return json({ error: err instanceof Error ? err.message : 'Unable to add workflow node.' }, 400);
          }
        }
        const wfNodeDelMatch = /^\/api\/substrate\/workflows\/([^/]+)\/nodes\/([^/]+)$/.exec(url.pathname);
        if (wfNodeDelMatch && request.method === 'DELETE') {
          try {
            const workflowId = decodeURIComponent(wfNodeDelMatch[1]);
            const nodeId = decodeURIComponent(wfNodeDelMatch[2]);
            const graph = getWorkflowGraph(workflowId);
            if (graph.capabilityNodes.some((n: { id: string }) => n.id === nodeId)) {
              const result = deleteWorkflowCapabilityNode(nodeId);
              await persistWorkflowRecordToSupabase(typedEnv, workflowId);
              await persistBrainStateToSupabase(typedEnv);
              return json(result);
            }
            if (graph.aspectNodes.some((n: { id: string }) => n.id === nodeId)) {
              const result = deleteWorkflowAspectNode(nodeId);
              await persistWorkflowRecordToSupabase(typedEnv, workflowId);
              await persistBrainStateToSupabase(typedEnv);
              return json(result);
            }
            if (graph.subWorkflowNodes.some((n: { id: string }) => n.id === nodeId)) {
              const result = deleteWorkflowSubWorkflowNode(nodeId);
              await persistWorkflowRecordToSupabase(typedEnv, workflowId);
              await persistBrainStateToSupabase(typedEnv);
              return json(result);
            }
            return json({ error: `Workflow node not found: ${nodeId}` }, 404);
          } catch (err) {
            return json({ error: err instanceof Error ? err.message : 'Unable to delete workflow node.' }, 400);
          }
        }
        const wfIdMatch = /^\/api\/substrate\/workflows\/([^/]+)$/.exec(url.pathname);
        if (wfIdMatch && request.method === 'GET') {
          try {
            return json(getWorkflowGraph(decodeURIComponent(wfIdMatch[1])));
          } catch (err) {
            return json({ error: err instanceof Error ? err.message : 'Workflow not found.' }, 404);
          }
        }
        if (wfIdMatch && request.method === 'PUT') {
          try {
            const wfId = decodeURIComponent(wfIdMatch[1]);
            const body = (await request.json()) as Record<string, unknown>;
            const workflow = updateWorkflow(wfId, body);
            await persistWorkflowRecordToSupabase(typedEnv, workflow.id);
            await persistBrainStateToSupabase(typedEnv);
            return json({ workflow });
          } catch (err) {
            return json({ error: err instanceof Error ? err.message : 'Unable to update workflow.' }, 400);
          }
        }
        if (wfIdMatch && request.method === 'DELETE') {
          try {
            const wfId = decodeURIComponent(wfIdMatch[1]);
            const result = deleteWorkflow(wfId);
            await persistWorkflowRecordToSupabase(typedEnv, wfId, true);
            await persistBrainStateToSupabase(typedEnv);
            return json(result);
          } catch (err) {
            return json({ error: err instanceof Error ? err.message : 'Unable to delete workflow.' }, 400);
          }
        }
      }

      if (url.pathname === '/api/substrate/brains' || url.pathname.startsWith('/api/substrate/brains/')) {
        const typedEnv = env as Record<string, string | undefined>;
        const conn = inspectSupabaseConnection(typedEnv);
        if (!conn.configured) {
          return json({ error: conn.error || 'Supabase backend unavailable.' }, 503);
        }
        try {
          const ledger = await openControlPlaneLedger(typedEnv);
          if (url.pathname === '/api/substrate/brains' && request.method === 'GET') {
            const status = url.searchParams.get('status')?.trim() || null;
            const rawLimit = Number(url.searchParams.get('limit'));
            const limit = Number.isFinite(rawLimit) ? Math.min(Math.max(Math.trunc(rawLimit), 1), 500) : 100;
            return json(await ledger.rpc('vision_ledger_list', { status_in: status, limit_in: limit }));
          }
          const visionIdMatch = /^\/api\/substrate\/visions\/([^/]+)$/.exec(url.pathname);
          if (visionIdMatch && request.method === 'DELETE') {
            const rawId = decodeURIComponent(visionIdMatch[1]).trim();
            const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(rawId);
            const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
            const reason = typeof body.reason === 'string' && body.reason.trim() ? body.reason.trim() : 'dashboard_delete';
            return json(await ledger.rpc('vision_ledger_delete', {
              vision_id_in: isUuid ? rawId : null,
              vision_key_in: isUuid ? null : rawId,
              actor_id_in: 'dashboard-operator',
              reason_in: reason,
              confirm_in: true,
            }));
          }
          if (url.pathname === '/api/substrate/brains' && request.method === 'DELETE') {
            const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
            if (body.confirm !== true || typeof body.reason !== 'string' || !body.reason.trim()) {
              return json({ error: 'Explicit confirm: true and non-empty reason are required to clear all visions.' }, 400);
            }
            return json(await ledger.rpc('vision_ledger_clear_all', {
              actor_id_in: 'dashboard-operator',
              reason_in: body.reason.trim(),
              confirm_in: true,
            }));
          }
          return json({ error: 'Method not allowed' }, 405);
        } catch (err) {
          return json({ error: err instanceof Error ? err.message : 'Unable to process vision request.' }, 400);
        }
      }

      if (url.pathname === '/api/substrate/intelligence-models/score' && request.method === 'POST') {
        try {
          const body = (await request.json()) as Record<string, unknown>;
          const modelId = String(body.modelId || '').trim();
          const intelligenceScore = Number(body.intelligenceScore);
          const enabled = typeof body.enabled === 'boolean' ? body.enabled : undefined;
          if (!modelId || !Number.isFinite(intelligenceScore) || intelligenceScore < 0 || intelligenceScore > 100) {
            return json({ error: 'Valid modelId and intelligenceScore (0-100) are required.' }, 400);
          }
          const service = createSubstrateService(env as Record<string, string | undefined>);
          const updated = await service.updateModelIntelligenceScore(modelId, intelligenceScore, enabled);
          return json({ model: updated });
        } catch (error) {
          const message = error instanceof Error ? error.message : 'Unable to update intelligence score.';
          const status =
            message.includes('ATAX_SUPABASE_URL') || message.includes('ATAX_SUPABASE_SECRET_KEY')
              ? 503
              : 400;
          return json({ error: message }, status);
        }
      }

      if (url.pathname === '/api/substrate/worksockets/domain-tags' && request.method === 'POST') {
        try {
          const body = (await request.json()) as Record<string, unknown>;
          const socketType = String(body.socketType || '').trim().toLowerCase();
          const socketId = String(body.socketId || '').trim();
          const domainTags = Array.isArray(body.domainTags) ? body.domainTags.map(String) : [];
          const parentSocketType = typeof body.parentSocketType === 'string' ? body.parentSocketType : null;
          const parentSocketId = typeof body.parentSocketId === 'string' ? body.parentSocketId : null;
          if ((socketType !== 'vision' && socketType !== 'goal' && socketType !== 'task') || !socketId) {
            return json({ error: 'Valid socketType (vision, goal, task) and socketId are required.' }, 400);
          }
          const service = createSubstrateService(env as Record<string, string | undefined>);
          const updated = await service.updateWorkSocketDomainTags(
            socketType,
            socketId,
            domainTags,
            parentSocketType,
            parentSocketId
          );
          return json(updated);
        } catch (error) {
          const message = error instanceof Error ? error.message : 'Unable to update WorkSocket domain tags.';
          const status = message.includes('ATAX_SUPABASE_URL') || message.includes('ATAX_SUPABASE_SECRET_KEY') ? 503 : 400;
          return json({ error: message }, status);
        }
      }

      if (url.pathname === '/api/substrate/intelligence-models/refresh' && request.method === 'POST') {
        try {
          const hydratedEnv = await loadMcpRuntimeConfig(env).catch(() => env) as Record<string, string | undefined>;
          const mergedEnv = { ...(env as Record<string, string | undefined>), ...hydratedEnv };
          const service = createSubstrateService(mergedEnv);
          const result = await service.refreshInferenceModelCatalog();
          return json(result);
        } catch (error) {
          const message = error instanceof Error ? error.message : 'Unable to refresh inference model catalog.';
          const status = message.includes('required for live inference') || message.includes('not authorized') ? 403 : message.includes('ATAX_SUPABASE_URL') || message.includes('ATAX_SUPABASE_SECRET_KEY') ? 503 : 502;
          return json({ error: message }, status);
        }
      }

      if (url.pathname === '/api/substrate/intelligence-models/readiness-test' && request.method === 'POST') {
        try {
          const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
          const hydratedEnv = await loadMcpRuntimeConfig(env).catch(() => env) as Record<string, unknown>;
          const mergedEnv = { ...(env as Record<string, unknown>), ...hydratedEnv };
          const owner = String(mergedEnv.MCP_ATAX_OWNER_JWT_SUBJECT || '').trim();
          if (!owner) {
            return json({ error: 'MCP_ATAX_OWNER_JWT_SUBJECT is required for live model readiness testing.' }, 403);
          }
          const principal = { authMethod: 'jwt' as const, id: owner };
          const result = await runModelReadinessTest({
            env: mergedEnv,
            principal,
            fetcher: fetch,
            providerId: typeof body.providerId === 'string' && body.providerId.trim() ? body.providerId.trim() : null,
            alias: typeof body.alias === 'string' && body.alias.trim() ? body.alias.trim() : null,
            maxModelsPerProvider:
              typeof body.maxModelsPerProvider === 'number' ? body.maxModelsPerProvider : null,
            concurrency: typeof body.concurrency === 'number' ? body.concurrency : 4,
            retestOnlyNotWorking: body.retestOnlyNotWorking === true,
          });
          return json(result);
        } catch (error) {
          const message = error instanceof Error ? error.message : 'Unable to run model readiness test.';
          const status = message.includes('authorization') || message.includes('not authorized') ? 403 : 502;
          return json({ error: message }, status);
        }
      }

      if (url.pathname === '/api/substrate/intelligence-models/profile' && request.method === 'POST') {
        try {
          const body = (await request.json()) as Record<string, unknown>;
          const modelIds = Array.isArray(body.modelIds) ? body.modelIds.map(String).filter(Boolean) : [];
          const dimensions = body.dimensions && typeof body.dimensions === 'object' && !Array.isArray(body.dimensions)
            ? body.dimensions as Record<string, number>
            : {};
          const domainTags = Array.isArray(body.domainTags) ? body.domainTags.map(String) : [];
          const enabled = typeof body.enabled === 'boolean' ? body.enabled : undefined;
          if (!modelIds.length) return json({ error: 'At least one model variant is required.' }, 400);
          const service = createSubstrateService(env as Record<string, string | undefined>);
          const updated = await service.updateModelIntelligenceProfile(modelIds, dimensions, domainTags, enabled);
          return json(updated);
        } catch (error) {
          const message = error instanceof Error ? error.message : 'Unable to update intelligence profile.';
          const status = message.includes('ATAX_SUPABASE_URL') || message.includes('ATAX_SUPABASE_SECRET_KEY') ? 503 : 400;
          return json({ error: message }, status);
        }
      }

      if (url.pathname === '/api/substrate/intelligence-models/batch-score' && request.method === 'POST') {
        try {
          const body = (await request.json()) as Record<string, unknown>;
          const entries = Array.isArray(body.entries) ? body.entries : [];
          if (!entries.length) return json({ error: 'entries array is required.' }, 400);
          const service = createSubstrateService(env as Record<string, string | undefined>);
          const result = await service.batchUpdateModelIntelligenceProfiles(entries as any);
          return json(result);
        } catch (error) {
          const message = error instanceof Error ? error.message : 'Unable to batch score intelligence models.';
          const status = message.includes('ATAX_SUPABASE_URL') || message.includes('ATAX_SUPABASE_SECRET_KEY') ? 503 : 400;
          return json({ error: message }, status);
        }
      }

      if (url.pathname === '/api/substrate/agents/spawn' && request.method === 'POST') {
        try {
          const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
          const result = await spawnAndRoamAgents(env, {
            maxAgents: Number(body.maxAgents ?? 3),
            maxCyclesPerAgent: Number(body.maxCyclesPerAgent ?? 5),
          });
          return json(result);
        } catch (error) {
          const message = error instanceof Error ? error.message : 'Unable to spawn agents.';
          return json({ error: message }, 502);
        }
      }

      if (url.pathname === '/api/nodes' || url.pathname.startsWith('/api/nodes/') || url.pathname === '/api/admin/sweep') {
        const typedEnv = env as Record<string, string | undefined>;
        const conn = inspectSupabaseConnection(typedEnv);
        if (!conn.configured) {
          return json({ error: conn.error || 'Supabase backend unavailable.' }, 503);
        }
        try {
          const ledger = await openControlPlaneLedger(typedEnv);
          const orch = createNodeOrchestrator({ db: ledger });
          if (url.pathname === '/api/nodes' && request.method === 'POST') {
            const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
            return json(await orch.upsertNode(body, 'dashboard-operator'));
          }
          if (url.pathname === '/api/nodes/graph' && request.method === 'GET') {
            const rootId = url.searchParams.get('rootId')?.trim() || null;
            const level = url.searchParams.get('level')?.trim() || null;
            const includeSockets = url.searchParams.get('includeSockets') !== 'false';
            return json(await orch.queryGraph({ rootId, level, includeSockets }));
          }
          if (url.pathname === '/api/nodes/claim' && request.method === 'POST') {
            const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
            return json(await orch.claimSocket(body, 'dashboard-operator'));
          }
          if (url.pathname === '/api/nodes/commit' && request.method === 'POST') {
            const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
            return json(await orch.commitSocket(body, 'dashboard-operator'));
          }
          if (url.pathname === '/api/admin/sweep' && request.method === 'POST') {
            const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
            const [sweepResult, agentRoam] = await Promise.all([
              orch.adminSweep(body),
              spawnAndRoamAgents(env, {
                maxAgents: Number(body.maxAgents ?? 3),
                maxCyclesPerAgent: Number(body.maxCyclesPerAgent ?? 5),
              }).catch((err) => ({ spawned: 0, error: err instanceof Error ? err.message : 'Agent roam failed' })),
            ]);
            return json({ ...sweepResult, agentRoam });
          }
          return json({ error: 'Method not allowed' }, 405);
        } catch (err) {
          return json({ error: err instanceof Error ? err.message : 'Node orchestrator operation failed.' }, 400);
        }
      }

      if (url.pathname === '/api/substrate/events' && request.method === 'GET') {
        return createSubstrateEventsResponse(request, env as Record<string, string | undefined>);
      }

      if (url.pathname === '/api/substrate/remote-worker-messages/models') {
        if (request.method !== 'GET') return json({ error: 'Method not allowed' }, 405);
        try {
          const q = String(url.searchParams.get('q') || '').trim();
          const limit = Number(url.searchParams.get('limit') || 60);
          const result = await listChatMentionModels(
            env as Record<string, string | undefined>,
            fetch,
            { query: q, limit }
          );
          return json({ ok: true, ...result });
        } catch (error) {
          const msg = error instanceof Error ? error.message : 'Unable to list chat LLM models.';
          return json({ error: msg }, 502);
        }
      }

      if (url.pathname === '/api/substrate/remote-worker-messages/mentions') {
        if (request.method !== 'GET') return json({ error: 'Method not allowed' }, 405);
        try {
          const typedEnv = env as Record<string, string | undefined>;
          await hydrateBrainStateFromSupabase(typedEnv);
          const q = String(url.searchParams.get('q') || '').trim();
          const kind = String(url.searchParams.get('kind') || '').trim() || null;
          const limit = Number(url.searchParams.get('limit') || 150);
          const result = await listChatMentionsCatalog(typedEnv, fetch, { query: q, kind, limit });
          return json({ ok: true, ...result });
        } catch (error) {
          const msg = error instanceof Error ? error.message : 'Unable to list chat mentions catalog.';
          return json({ error: msg }, 502);
        }
      }

      if (
        url.pathname === '/api/substrate/remote-chat-groups' ||
        url.pathname.startsWith('/api/substrate/remote-chat-groups/')
      ) {
        const controlStore = createRemoteControlStore(env as Record<string, string | undefined>, fetch);
        try {
          if (url.pathname === '/api/substrate/remote-chat-groups') {
            if (request.method === 'GET') {
              const memberWorkerId = String(url.searchParams.get('workerId') || '').trim() || null;
              const limit = Number(url.searchParams.get('limit') || 100);
              const groups = await controlStore.listChatGroups({ memberWorkerId, limit });
              return json({ ok: true, count: groups.length, groups });
            }
            if (request.method === 'POST') {
              const payload = (await request.json().catch(() => ({}))) as {
                groupId?: string;
                name?: string;
                description?: string;
                topic?: string;
                memberWorkerIds?: string[];
                createdBy?: string;
                metadata?: Record<string, unknown>;
              };
              const group = await controlStore.createChatGroup({
                groupId: payload.groupId,
                name: payload.name,
                description: payload.description,
                topic: payload.topic,
                memberWorkerIds: Array.isArray(payload.memberWorkerIds) ? payload.memberWorkerIds : [],
                createdBy: payload.createdBy || 'owner',
                metadata: payload.metadata,
              });
              return json({ ok: true, group }, 201);
            }
            return json({ error: 'Method not allowed' }, 405);
          }

          const groupIdMatch = /^\/api\/substrate\/remote-chat-groups\/([^/]+)$/.exec(url.pathname);
          if (groupIdMatch) {
            const groupId = decodeURIComponent(groupIdMatch[1]);
            if (request.method === 'GET') {
              const group = await controlStore.getChatGroup(groupId);
              if (!group) return json({ error: 'Group chat not found' }, 404);
              return json({ ok: true, group });
            }
            if (request.method === 'PATCH' || request.method === 'PUT') {
              const payload = (await request.json().catch(() => ({}))) as {
                name?: string;
                description?: string;
                topic?: string;
                memberWorkerIds?: string[];
                addWorkerIds?: string[];
                removeWorkerIds?: string[];
                metadata?: Record<string, unknown>;
              };
              const group = await controlStore.updateChatGroup(groupId, payload);
              return json({ ok: true, group });
            }
            if (request.method === 'DELETE') {
              const result = await controlStore.deleteChatGroup(groupId);
              return json(result);
            }
          }
          return json({ error: 'Not found' }, 404);
        } catch (error) {
          const msg = error instanceof Error ? error.message : 'Unable to manage chat groups.';
          const status = Number((error as { status?: number })?.status) || 502;
          return json({ error: msg }, status);
        }
      }

      if (url.pathname === '/api/substrate/remote-worker-messages/poll-vote') {
        if (request.method !== 'POST') return json({ error: 'Method not allowed' }, 405);
        const controlStore = createRemoteControlStore(env as Record<string, string | undefined>, fetch);
        try {
          const payload = (await request.json().catch(() => ({}))) as {
            workerId?: string;
            groupId?: string;
            channelId?: string;
            messageId?: string;
            pollId?: string;
            optionId?: string;
            voterId?: string;
            voterLabel?: string;
          };
          const channelId = String(payload.groupId || payload.channelId || payload.workerId || '').trim();
          if (!channelId) return json({ error: 'workerId or groupId is required' }, 400);
          const message = await controlStore.voteOnMessagePoll(channelId, payload.messageId, {
            pollId: payload.pollId,
            optionId: payload.optionId,
            voterId: String(payload.voterId || 'owner:dashboard').trim(),
            voterLabel: String(payload.voterLabel || 'ATAX Dashboard').trim(),
          });
          return json({ ok: true, message });
        } catch (error) {
          const msg = error instanceof Error ? error.message : 'Unable to record poll vote.';
          const status = Number((error as { status?: number })?.status) || 502;
          return json({ error: msg }, status);
        }
      }

      if (url.pathname === '/api/substrate/remote-worker-messages/questionnaire-submit') {
        if (request.method !== 'POST') return json({ error: 'Method not allowed' }, 405);
        const controlStore = createRemoteControlStore(env as Record<string, string | undefined>, fetch);
        try {
          const payload = (await request.json().catch(() => ({}))) as {
            workerId?: string;
            groupId?: string;
            channelId?: string;
            messageId?: string;
            questionnaireId?: string;
            answers?: Record<string, unknown>;
            respondentId?: string;
            respondentLabel?: string;
          };
          const channelId = String(payload.groupId || payload.channelId || payload.workerId || '').trim();
          if (!channelId) return json({ error: 'workerId or groupId is required' }, 400);
          const message = await controlStore.submitMessageQuestionnaire(channelId, payload.messageId, {
            questionnaireId: payload.questionnaireId,
            answers: payload.answers || {},
            respondentId: String(payload.respondentId || 'owner:dashboard').trim(),
            respondentLabel: String(payload.respondentLabel || 'ATAX Dashboard').trim(),
          });
          return json({ ok: true, message });
        } catch (error) {
          const msg = error instanceof Error ? error.message : 'Unable to submit questionnaire response.';
          const status = Number((error as { status?: number })?.status) || 502;
          return json({ error: msg }, status);
        }
      }

      if (url.pathname === '/api/substrate/remote-worker-messages') {
        const controlStore = createRemoteControlStore(env as Record<string, string | undefined>, fetch);
        try {
          if (request.method === 'GET') {
            const channelId = String(
              url.searchParams.get('groupId') ||
              url.searchParams.get('channelId') ||
              url.searchParams.get('workerId') ||
              ''
            ).trim();
            if (!channelId) return json({ error: 'workerId or groupId is required' }, 400);
            const limit = Number(url.searchParams.get('limit') || 100);
            const messages = await controlStore.listMessages(channelId, { limit });
            return json({
              ok: true,
              workerId: channelId,
              channelId,
              isGroup: isGroupChannelId(channelId),
              retentionDays: REMOTE_MESSAGE_TTL_DAYS,
              count: messages.length,
              messages,
            });
          }
          if (request.method === 'POST') {
            const typedEnv = env as Record<string, string | undefined>;
            const payload = (await request.json().catch(() => ({}))) as {
              workerId?: string;
              groupId?: string;
              channelId?: string;
              body?: string;
              senderLabel?: string;
              contentFormat?: string;
              metadata?: Record<string, unknown>;
              polls?: unknown[];
              questionnaires?: unknown[];
              mentionModelId?: string;
              mentionProviderId?: string;
              mentionedEntities?: unknown[];
              replyToMessageId?: string;
              anchorMessageId?: string;
            };
            const channelId = String(payload.groupId || payload.channelId || payload.workerId || '').trim();
            const rawMsgBody = String(payload.body || '').trim();
            const hasPolls = Array.isArray(payload.polls) && payload.polls.length > 0;
            const hasQuestionnaires = Array.isArray(payload.questionnaires) && payload.questionnaires.length > 0;
            if (!channelId) return json({ error: 'workerId or groupId is required' }, 400);
            if (!rawMsgBody && !hasPolls && !hasQuestionnaires) return json({ error: 'body, polls, or questionnaires is required' }, 400);
            const msgBody = rawMsgBody;
            const isGroup = isGroupChannelId(channelId);
            const groupInfo = isGroup ? await controlStore.getChatGroup(channelId) : null;
            if (isGroup && !groupInfo) return json({ error: `Group chat "${channelId}" not found` }, 404);
            if (/(^|\s)[@#][A-Za-z0-9._:/-]{2,128}/.test(msgBody) || (Array.isArray(payload.mentionedEntities) && payload.mentionedEntities.length > 0)) {
              await hydrateBrainStateFromSupabase(typedEnv);
            }
            const extraMeta: Record<string, unknown> =
              payload.metadata && typeof payload.metadata === 'object' && !Array.isArray(payload.metadata)
                ? { ...payload.metadata }
                : {};
            if (payload.replyToMessageId) extraMeta.replyToMessageId = String(payload.replyToMessageId).trim();
            if (payload.anchorMessageId) extraMeta.anchorMessageId = String(payload.anchorMessageId).trim();
            if (isGroup) {
              extraMeta.groupId = channelId;
              extraMeta.groupName = groupInfo?.name || channelId;
            }
            if (payload.mentionModelId) {
              extraMeta.mentionedModel = {
                modelId: String(payload.mentionModelId).trim(),
                providerId: String(payload.mentionProviderId || '').trim().toLowerCase() || undefined,
              };
            }
            const mentionedEntities = await resolveMessageEntityMentions(
              typedEnv,
              fetch,
              msgBody,
              Array.isArray(payload.mentionedEntities)
                ? payload.mentionedEntities
                : Array.isArray(extraMeta.mentionedEntities)
                  ? extraMeta.mentionedEntities
                  : []
            );
            if (mentionedEntities.length > 0) {
              extraMeta.mentionedEntities = mentionedEntities;
            }
            const richMsg = parseRichAiResponse(msgBody, {
              explicitPolls: Array.isArray(payload.polls) ? payload.polls : (extraMeta.polls as unknown[] | undefined),
              explicitQuestionnaires: Array.isArray(payload.questionnaires)
                ? payload.questionnaires
                : (extraMeta.questionnaires as unknown[] | undefined),
              preferredFormat: payload.contentFormat || null,
            });
            if (richMsg.polls.length > 0) extraMeta.polls = richMsg.polls;
            if (richMsg.questionnaires.length > 0) extraMeta.questionnaires = richMsg.questionnaires;
            const message = await controlStore.postMessage(channelId, {
              senderType: 'owner',
              senderLabel: String(payload.senderLabel || 'ATAX Dashboard').trim(),
              body: richMsg.body,
              contentFormat: richMsg.contentFormat,
              metadata: extraMeta,
            });
            await hydrateBrainStateFromSupabase(typedEnv);
            const beforeChatVisualUpdatedAt = getBrainStateUpdatedAt();
            const chatMcpEnv = {
              ...typedEnv,
              __mcpRouteRpc: mcpRouteRpc,
              __isSettingsSessionAuthenticated: () =>
                settingsFactory(typedEnv).authenticated(request),
              __spawnAndRoamAgents: (opts: { maxAgents?: number; maxCyclesPerAgent?: number } = {}) =>
                spawnAndRoamAgents(env, opts),
              __handoffExecuteImmediate: (handoffPayload: TargetedHandoffTriggerPayload) =>
                executeTargetedAgentHandoff(env, handoffPayload),
              __handoffPeriodicAttend: (opts: PeriodicAttendanceOptions = {}) =>
                runPeriodicAttendanceCycle(env, opts),
              __getBrowserControlPlane: (preferredCloudflareAccount?: string) =>
                ensureBrowserRuntime(typedEnv, undefined, preferredCloudflareAccount),
              ...createInProcessElementDispatchers(
                typedEnv,
                canonicalizeAppUrl(String(typedEnv.APP_URL || url.origin))
              ),
              __appOrigin: canonicalizeAppUrl(String(typedEnv.APP_URL || url.origin)),
            };
            const llmOutcome = await maybeInvokeMentionedModel({
              env: chatMcpEnv,
              fetcher: fetch,
              controlStore,
              workerId: channelId,
              triggerMessage: message,
              mentionModelId: payload.mentionModelId,
              mentionProviderId: payload.mentionProviderId,
              anchorMessageId: payload.anchorMessageId || payload.replyToMessageId || message.id,
              mentionedEntities,
              groupInfo,
              mcpRouteRpc,
            });
            if (getBrainStateUpdatedAt() !== beforeChatVisualUpdatedAt) {
              await persistBrainStateToSupabase(typedEnv);
            }
            return json({
              ok: true,
              retentionDays: REMOTE_MESSAGE_TTL_DAYS,
              message,
              mentionedEntities,
              aiReply: llmOutcome.aiReply || null,
              aiError: llmOutcome.error || null,
              mcpToolsUsed: llmOutcome.mcpToolsUsed || [],
              contextWindow: llmOutcome.contextWindow || null,
            });
          }
          return json({ error: 'Method not allowed' }, 405);
        } catch (error) {
          const msg = error instanceof Error ? error.message : 'Unable to access remote worker messages.';
          const status = Number((error as { status?: number })?.status) || 502;
          return json({ error: msg }, status);
        }
      }

      if (url.pathname.startsWith('/api/')) {
        if (request.method !== 'GET') return json({ error: 'Method not allowed' }, 405);
        return substrateResponse(url.pathname, env);
      }

      const assets = env.ASSETS as { fetch: (req: Request) => Promise<Response> } | undefined;
      if (!assets) return json({ error: 'Static asset binding unavailable' }, 500);
      return assets.fetch(request);
    },
  };

  const handleFetch = worker.fetch.bind(worker);
  worker.fetch = async (request: Request, env: Record<string, unknown> = {}, ctx?: unknown) => {
    try {
      return await handleFetch(request, env, ctx);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unexpected worker error.';
      return json({ error: message }, 500);
    }
  };

  return worker;
}

export default createDashboardWorker();
