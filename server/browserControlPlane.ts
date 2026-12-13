/**
 * Authenticated HTTP Control Plane for ATAX Hybrid Browser Workspace,
 * Unified Account Groups, Vault Credentials, and Google/Meta OAuth Onboarding.
 *
 * Security invariants:
 *  - Every route requires authenticated operator session.
 *  - Every mutating route enforces same-origin / CSRF checks and sliding-window rate limits.
 *  - Raw passwords, OAuth tokens, API keys, and privileged CDP/JWT URLs are never returned
 *    in JSON responses.
 */

import {
  CloudflareBrowserRunAdapter,
  CloudflareBrowserRunError,
} from "../browser/cloudflareBrowserRunAdapter.ts";
import type {
  BrowserCommand,
  BrowserInterventionReason,
  BrowserRunRequirements,
  BrowserSessionCheckpoint,
  BrowserWorkerHeartbeat,
  BrowserWorkflowStep,
} from "../browser/contracts.ts";
import { RemoteWorkerBrowserAdapter } from "../browser/remoteWorkerAdapter.ts";
import {
  BrowserCoordinatorError,
  BrowserSessionCoordinator,
} from "../browser/sessionCoordinator.ts";
import {
  createRateLimiter,
  redactSensitiveObject,
  type RateLimiter,
} from "../browser/security.ts";
import {
  AccountGroupError,
  AccountGroupsService,
  type AccountGroupProvider,
  type GroupDeleteMode,
  type ServiceAuthMode,
} from "./accountGroupsService.ts";
import {
  CredentialVaultError,
  CredentialVaultService,
  type CredentialType,
} from "./credentialVaultService.ts";
import { ProviderOnboardingService } from "./providerOnboardingService.ts";
import { sameOriginRequest } from "./settingsControlPlane.ts";

export interface BrowserControlPlaneAuthResult {
  authenticated: boolean;
  ownerSubject?: string;
}

export interface BrowserControlPlaneDeps {
  coordinator: BrowserSessionCoordinator;
  vault: CredentialVaultService;
  groups: AccountGroupsService;
  onboarding: ProviderOnboardingService;
  authenticate: (request: Request) => Promise<BrowserControlPlaneAuthResult>;
  rateLimiter?: RateLimiter;
  cloudflareAccountAlias?: string | null;
}

export interface DispatchResult {
  status: number;
  body: Record<string, unknown>;
  headers?: Record<string, string>;
}

const DEFAULT_SIGNING_SECRET = "atax-ephemeral-viewer-signing-secret-change-in-env";

export function resolveCloudflareBrowserRunCredentials(
  env: Record<string, string | undefined> = {},
  preferredAlias?: string
): { accountId: string; apiToken: string; alias: string } | null {
  const directAccountId = (env.CLOUDFLARE_ACCOUNT_ID || env.CF_ACCOUNT_ID || "").trim();
  const directToken = (env.CLOUDFLARE_BROWSER_RUN_TOKEN || env.CLOUDFLARE_API_TOKEN || "").trim();
  if (directAccountId && directToken) {
    return { accountId: directAccountId, apiToken: directToken, alias: "ENV" };
  }

  const candidates = new Map<string, { token?: string; accountId?: string }>();
  for (const [key, rawVal] of Object.entries(env)) {
    const val = typeof rawVal === "string" ? rawVal.trim() : "";
    if (!val) continue;
    let match = /^(?:CF_KEY|CLOUDFLARE_TOKEN)_([A-Z0-9_]+)$/.exec(key);
    if (match) {
      const alias = match[1];
      const entry = candidates.get(alias) || {};
      if (!entry.token || key.startsWith("CF_KEY_")) entry.token = val;
      candidates.set(alias, entry);
      continue;
    }
    match = /^CLOUDFLARE_ACCOUNT_ID_([A-Z0-9_]+)$/.exec(key);
    if (match) {
      const alias = match[1];
      const entry = candidates.get(alias) || {};
      entry.accountId = val;
      candidates.set(alias, entry);
    }
  }

  const complete = Array.from(candidates.entries())
    .filter(([, v]) => Boolean(v.token && v.accountId))
    .map(([alias, v]) => ({ alias, accountId: v.accountId!, apiToken: v.token! }))
    .sort((a, b) => a.alias.localeCompare(b.alias));

  if (complete.length === 0) return null;
  if (preferredAlias) {
    const normalized = preferredAlias.trim().toUpperCase().replace(/[^A-Z0-9_]/g, "_");
    const exact = complete.find((c) => c.alias === normalized);
    if (exact) return exact;
  }
  const preferredOrder = ["TODADJP", "PRIMARY", "MAIN", "DEFAULT"];
  for (const alias of preferredOrder) {
    const found = complete.find((c) => c.alias === alias);
    if (found) return found;
  }
  return complete[0];
}

export function createBrowserAndAccountsRuntime(
  env: Record<string, string | undefined> = {},
  options: {
    authenticate?: (request: Request) => Promise<BrowserControlPlaneAuthResult>;
    fetcher?: typeof fetch;
    now?: () => number;
    preferredCloudflareAccount?: string;
  } = {}
): BrowserControlPlaneDeps {
  const remoteAdapter = new RemoteWorkerBrowserAdapter();
  const cfCreds = resolveCloudflareBrowserRunCredentials(env, options.preferredCloudflareAccount);
  const cloudflareAdapter = cfCreds
    ? new CloudflareBrowserRunAdapter({
        accountId: cfCreds.accountId,
        apiToken: cfCreds.apiToken,
        fetcher: options.fetcher,
      })
    : null;

  const signingSecret =
    env.ATAX_BROWSER_VIEWER_SECRET ||
    env.ATAX_SUPABASE_SECRET_KEY?.slice(0, 32) ||
    DEFAULT_SIGNING_SECRET;

  const coordinator = new BrowserSessionCoordinator({
    remoteAdapter,
    cloudflareAdapter,
    viewerSigningSecret: signingSecret,
    now: options.now,
  });

  const vault = new CredentialVaultService({ now: options.now });
  const groups = new AccountGroupsService({ vault, now: options.now });
  const onboarding = new ProviderOnboardingService({ vault, groups, env });

  const authenticate =
    options.authenticate ||
    (async () => ({
      authenticated: false,
    }));

  return {
    coordinator,
    vault,
    groups,
    onboarding,
    authenticate,
    rateLimiter: createRateLimiter({ maxRequests: 120, windowMs: 60_000 }),
    cloudflareAccountAlias: cfCreds?.alias || null,
  };
}

function isMutatingMethod(method: string): boolean {
  return method === "POST" || method === "PUT" || method === "PATCH" || method === "DELETE";
}

function errorResponse(err: unknown): DispatchResult {
  if (
    err instanceof BrowserCoordinatorError ||
    err instanceof CloudflareBrowserRunError ||
    err instanceof CredentialVaultError ||
    err instanceof AccountGroupError
  ) {
    return {
      status: err.statusCode,
      body: { error: err.message, code: err.code },
    };
  }
  const msg = err instanceof Error ? err.message : "Request failed.";
  return { status: 400, body: { error: msg } };
}

export async function dispatchBrowserAndAccountsRequest(
  request: Request,
  deps: BrowserControlPlaneDeps
): Promise<DispatchResult | null> {
  const url = new URL(request.url);
  const path = url.pathname;
  if (!path.startsWith("/api/browser/") && !path.startsWith("/api/accounts/")) {
    return null;
  }

  // CSRF / same-origin guard on all state-changing operations
  if (isMutatingMethod(request.method) && !sameOriginRequest(request)) {
    return {
      status: 403,
      body: { error: "Cross-origin mutating request rejected.", code: "CSRF_ORIGIN_REJECTED" },
    };
  }

  // Authenticate caller
  const auth = await deps.authenticate(request);
  if (!auth.authenticated || !auth.ownerSubject) {
    return {
      status: 401,
      body: { error: "Authentication required.", code: "UNAUTHENTICATED" },
    };
  }
  const ownerSubject = auth.ownerSubject;

  // Rate limit per owner
  if (deps.rateLimiter) {
    const rate = deps.rateLimiter.check(`${ownerSubject}:${isMutatingMethod(request.method) ? "mut" : "read"}`);
    if (!rate.allowed) {
      return {
        status: 429,
        body: { error: "Rate limit exceeded. Retry later.", code: "RATE_LIMITED" },
        headers: { "Retry-After": String(rate.retryAfterSeconds) },
      };
    }
  }

  const readJson = async (): Promise<Record<string, unknown>> => {
    const parsed = await request.json().catch(() => null);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("Request body must be a JSON object.");
    }
    return parsed as Record<string, unknown>;
  };

  try {
    // =========================================================================
    // Browser Workspace APIs (/api/browser/*)
    // =========================================================================

    if (request.method === "GET" && path === "/api/browser/workers") {
      return { status: 200, body: { workers: deps.coordinator.listWorkers() } };
    }

    if (request.method === "POST" && path === "/api/browser/workers/heartbeat") {
      const body = await readJson();
      const heartbeat = deps.coordinator.recordWorkerHeartbeat(body as unknown as BrowserWorkerHeartbeat);
      return { status: 200, body: { ok: true, worker: heartbeat } };
    }

    if (request.method === "GET" && path === "/api/browser/sessions") {
      return { status: 200, body: { sessions: deps.coordinator.listSessions(ownerSubject) } };
    }

    if (request.method === "POST" && path === "/api/browser/sessions") {
      const body = await readJson();
      const session = await deps.coordinator.createSession({
        ownerSubject,
        requestId: typeof body.requestId === "string" ? body.requestId : undefined,
        workSocketId: typeof body.workSocketId === "string" ? body.workSocketId : undefined,
        startUrl: typeof body.startUrl === "string" ? body.startUrl : undefined,
        currentIntent: typeof body.currentIntent === "string" ? body.currentIntent : undefined,
        requirements: (body.requirements as BrowserRunRequirements | undefined) || undefined,
        credentialRefs: Array.isArray(body.credentialRefs) ? body.credentialRefs.map(String) : [],
        workflowSteps: Array.isArray(body.workflowSteps) ? (body.workflowSteps as BrowserWorkflowStep[]) : [],
      });
      return { status: 201, body: { session } };
    }

    const sessionDetailMatch = /^\/api\/browser\/sessions\/([^/]+)$/.exec(path);
    if (sessionDetailMatch && request.method === "GET") {
      const detail = deps.coordinator.getSession(decodeURIComponent(sessionDetailMatch[1]), ownerSubject);
      return { status: 200, body: redactSensitiveObject(detail) as unknown as Record<string, unknown> };
    }

    const sessionCmdMatch = /^\/api\/browser\/sessions\/([^/]+)\/commands$/.exec(path);
    if (sessionCmdMatch && request.method === "POST") {
      const sessionId = decodeURIComponent(sessionCmdMatch[1]);
      const body = await readJson();
      const result = await deps.coordinator.executeCommand(ownerSubject, {
        commandId: typeof body.commandId === "string" ? body.commandId : `cmd_${crypto.randomUUID().slice(0, 12)}`,
        sessionId,
        leaseEpoch: Number(body.leaseEpoch),
        type: body.type as BrowserCommand["type"],
        payload: (body.payload as BrowserCommand["payload"]) || {},
        idempotencyKey: typeof body.idempotencyKey === "string" ? body.idempotencyKey : undefined,
      });
      return { status: result.ok ? 200 : 400, body: { result } };
    }

    const sessionFailoverMatch = /^\/api\/browser\/sessions\/([^/]+)\/failover$/.exec(path);
    if (sessionFailoverMatch && request.method === "POST") {
      const sessionId = decodeURIComponent(sessionFailoverMatch[1]);
      const body = await readJson().catch(() => ({} as Record<string, unknown>));
      const outcome = await deps.coordinator.evaluateAndFailover({
        sessionId,
        ownerSubject,
        explicitRelease: Boolean(body.explicitRelease),
        requirements: (body.requirements as BrowserRunRequirements | undefined) || undefined,
        authAvailableOnTarget:
          typeof body.authAvailableOnTarget === "boolean" ? body.authAvailableOnTarget : undefined,
      });
      return { status: outcome.recovered ? 200 : 409, body: outcome as unknown as Record<string, unknown> };
    }

    const sessionLiveViewMatch = /^\/api\/browser\/sessions\/([^/]+)\/live-view$/.exec(path);
    if (sessionLiveViewMatch && request.method === "POST") {
      const sessionId = decodeURIComponent(sessionLiveViewMatch[1]);
      const body = await readJson().catch(() => ({} as Record<string, unknown>));
      const scope = body.scope === "interact" ? "interact" : "view";
      const grant = await deps.coordinator.mintLiveViewGrant({
        sessionId,
        ownerSubject,
        scope,
        ttlSeconds: typeof body.ttlSeconds === "number" ? body.ttlSeconds : undefined,
      });
      return { status: 200, body: { grant } };
    }

    const sessionLiveViewStreamMatch = /^\/api\/browser\/sessions\/([^/]+)\/live-view\/stream$/.exec(path);
    if (sessionLiveViewStreamMatch && request.method === "GET") {
      const sessionId = decodeURIComponent(sessionLiveViewStreamMatch[1]);
      const capabilityToken =
        url.searchParams.get("token") ||
        request.headers.get("x-atax-viewer-token") ||
        "";
      const stream = await deps.coordinator.resolveLiveViewStream({
        sessionId,
        ownerSubject,
        capabilityToken,
      });
      if (url.searchParams.get("redirect") === "1" && stream.embedUrl && /^https:\/\//i.test(stream.embedUrl)) {
        return {
          status: 302,
          body: { redirected: true },
          headers: { Location: stream.embedUrl },
        };
      }
      return { status: 200, body: { stream } };
    }

    const sessionReattachMatch = /^\/api\/browser\/sessions\/([^/]+)\/reattach$/.exec(path);
    if (sessionReattachMatch && request.method === "POST") {
      const sessionId = decodeURIComponent(sessionReattachMatch[1]);
      const body = await readJson();
      const providerSessionId = typeof body.providerSessionId === "string" ? body.providerSessionId.trim() : "";
      if (!providerSessionId) {
        return { status: 400, body: { error: "providerSessionId is required." } };
      }
      const session = await deps.coordinator.reattachCloudflareSession({
        sessionId,
        ownerSubject,
        providerSessionId,
        startUrl: typeof body.startUrl === "string" ? body.startUrl : undefined,
        currentIntent: typeof body.currentIntent === "string" ? body.currentIntent : undefined,
      });
      return { status: 200, body: { session } };
    }

    const sessionInterventionsMatch = /^\/api\/browser\/sessions\/([^/]+)\/interventions$/.exec(path);
    if (sessionInterventionsMatch && request.method === "POST") {
      const sessionId = decodeURIComponent(sessionInterventionsMatch[1]);
      const body = await readJson();
      const intervention = await deps.coordinator.requestIntervention({
        sessionId,
        ownerSubject,
        reason: (body.reason as BrowserInterventionReason) || "authentication",
        instructions: String(body.instructions || "Please complete the required browser step."),
        ttlSeconds: typeof body.ttlSeconds === "number" ? body.ttlSeconds : undefined,
      });
      return { status: 201, body: { intervention } };
    }

    const resolveInterventionMatch = /^\/api\/browser\/sessions\/([^/]+)\/interventions\/([^/]+)\/resolve$/.exec(path);
    if (resolveInterventionMatch && request.method === "POST") {
      const sessionId = decodeURIComponent(resolveInterventionMatch[1]);
      const interventionId = decodeURIComponent(resolveInterventionMatch[2]);
      const body = await readJson();
      const action = body.action === "done" ? "done" : body.action === "failed" ? "failed" : null;
      if (!action) {
        return { status: 400, body: { error: 'Action must be "done" or "failed".' } };
      }
      const outcome = await deps.coordinator.resolveIntervention({
        sessionId,
        interventionId,
        ownerSubject,
        action,
        note: typeof body.note === "string" ? body.note : undefined,
        verifiedCheckpoint: (body.verifiedCheckpoint as BrowserSessionCheckpoint | undefined) || undefined,
      });
      return { status: 200, body: outcome as unknown as Record<string, unknown> };
    }

    const closeSessionMatch = /^\/api\/browser\/sessions\/([^/]+)\/close$/.exec(path);
    if (closeSessionMatch && request.method === "POST") {
      const sessionId = decodeURIComponent(closeSessionMatch[1]);
      const body = await readJson().catch(() => ({} as Record<string, unknown>));
      const session = await deps.coordinator.closeSession(
        sessionId,
        ownerSubject,
        typeof body.reason === "string" ? body.reason : "user_closed"
      );
      return { status: 200, body: { session } };
    }

    // =========================================================================
    // Unified Account Groups, Vault Credentials & Onboarding (/api/accounts/*)
    // =========================================================================

    if (request.method === "GET" && path === "/api/accounts/groups") {
      return {
        status: 200,
        body: {
          ...deps.groups.listAccountGroupsView(ownerSubject),
          onboardingCatalog: deps.onboarding.getOnboardingCatalog(),
        },
      };
    }

    if (request.method === "POST" && path === "/api/accounts/groups") {
      const body = await readJson();
      const result = deps.groups.createOrResolveVerifiedGroup({
        ownerSubject,
        displayName: String(body.displayName || ""),
        primaryProvider: (body.primaryProvider as AccountGroupProvider | undefined) || "custom",
        canonicalSubject: typeof body.canonicalSubject === "string" ? body.canonicalSubject : null,
        emailHint: typeof body.emailHint === "string" ? body.emailHint : null,
      });
      return { status: result.matchedExistingVerifiedIdentity ? 200 : 201, body: result as unknown as Record<string, unknown> };
    }

    const groupMatch = /^\/api\/accounts\/groups\/([^/]+)$/.exec(path);
    if (groupMatch && request.method === "PATCH") {
      const body = await readJson();
      const group = deps.groups.renameGroup({
        groupId: decodeURIComponent(groupMatch[1]),
        ownerSubject,
        displayName: String(body.displayName || ""),
      });
      return { status: 200, body: { group } };
    }
    if (groupMatch && request.method === "DELETE") {
      const body = await readJson().catch(() => ({} as Record<string, unknown>));
      const deleteMode = (body.deleteMode || url.searchParams.get("deleteMode")) as GroupDeleteMode;
      const result = await deps.groups.deleteGroup({
        groupId: decodeURIComponent(groupMatch[1]),
        ownerSubject,
        deleteMode,
      });
      return { status: 200, body: result as unknown as Record<string, unknown> };
    }

    const groupServicesMatch = /^\/api\/accounts\/groups\/([^/]+)\/services$/.exec(path);
    if (groupServicesMatch && request.method === "POST") {
      const body = await readJson();
      const connection = deps.groups.attachServiceConnection({
        ownerSubject,
        groupId: decodeURIComponent(groupServicesMatch[1]),
        provider: String(body.provider || ""),
        serviceKey: String(body.serviceKey || ""),
        displayLabel: String(body.displayLabel || body.serviceKey || ""),
        authMode: (body.authMode as ServiceAuthMode) || "oauth",
        grantedScopes: Array.isArray(body.grantedScopes) ? body.grantedScopes.map(String) : [],
        credentialRef: typeof body.credentialRef === "string" ? body.credentialRef : null,
        verifiedProviderSubject:
          typeof body.verifiedProviderSubject === "string" ? body.verifiedProviderSubject : null,
        emailHint: typeof body.emailHint === "string" ? body.emailHint : null,
      });
      return { status: 201, body: { connection } };
    }

    const moveServiceMatch = /^\/api\/accounts\/services\/([^/]+)\/move$/.exec(path);
    if (moveServiceMatch && request.method === "POST") {
      const body = await readJson();
      const connection = deps.groups.moveServiceConnection({
        connectionId: decodeURIComponent(moveServiceMatch[1]),
        ownerSubject,
        targetGroupId: typeof body.targetGroupId === "string" ? body.targetGroupId : null,
      });
      return { status: 200, body: { connection } };
    }

    const deleteServiceMatch = /^\/api\/accounts\/services\/([^/]+)$/.exec(path);
    if (deleteServiceMatch && request.method === "DELETE") {
      const revokeCredential = url.searchParams.get("revokeCredential") === "true";
      const result = await deps.groups.removeServiceConnection({
        connectionId: decodeURIComponent(deleteServiceMatch[1]),
        ownerSubject,
        revokeCredential,
      });
      return { status: 200, body: result as unknown as Record<string, unknown> };
    }

    if (request.method === "GET" && path === "/api/accounts/credentials") {
      const credentials = deps.vault.listCredentials(ownerSubject, {
        provider: url.searchParams.get("provider") || undefined,
        groupId: url.searchParams.get("groupId") || undefined,
      });
      return { status: 200, body: { credentials } };
    }

    if (request.method === "POST" && path === "/api/accounts/credentials") {
      const body = await readJson();
      const credential = await deps.vault.createCredential({
        ownerSubject,
        provider: String(body.provider || ""),
        alias: String(body.alias || ""),
        credentialType: (body.credentialType as CredentialType) || "password",
        secretValue: String(body.secretValue || ""),
        groupId: typeof body.groupId === "string" ? body.groupId : null,
        allowedScopes: Array.isArray(body.allowedScopes) ? body.allowedScopes.map(String) : [],
        metadata: (body.metadata as Record<string, unknown> | undefined) || {},
      });
      return { status: 201, body: { credential } };
    }

    const rotateCredMatch = /^\/api\/accounts\/credentials\/([^/]+)\/rotate$/.exec(path);
    if (rotateCredMatch && request.method === "POST") {
      const body = await readJson();
      const credential = await deps.vault.rotateCredential({
        credentialRef: decodeURIComponent(rotateCredMatch[1]),
        ownerSubject,
        newSecretValue: String(body.newSecretValue || ""),
      });
      return { status: 200, body: { credential } };
    }

    const revokeCredMatch = /^\/api\/accounts\/credentials\/([^/]+)\/revoke$/.exec(path);
    if (revokeCredMatch && request.method === "POST") {
      const body = await readJson().catch(() => ({} as Record<string, unknown>));
      const credential = await deps.vault.revokeCredential({
        credentialRef: decodeURIComponent(revokeCredMatch[1]),
        ownerSubject,
        reason: typeof body.reason === "string" ? body.reason : undefined,
      });
      return { status: 200, body: { credential } };
    }

    const deleteCredMatch = /^\/api\/accounts\/credentials\/([^/]+)$/.exec(path);
    if (deleteCredMatch && request.method === "DELETE") {
      const result = await deps.vault.deleteCredential({
        credentialRef: decodeURIComponent(deleteCredMatch[1]),
        ownerSubject,
      });
      return { status: 200, body: result as unknown as Record<string, unknown> };
    }

    if (request.method === "GET" && path === "/api/accounts/providers/onboarding") {
      return { status: 200, body: deps.onboarding.getOnboardingCatalog() as unknown as Record<string, unknown> };
    }

    if (request.method === "POST" && path === "/api/accounts/oauth/start") {
      const body = await readJson();
      const start = await deps.onboarding.startOAuthFlow({
        ownerSubject,
        serviceKey: String(body.serviceKey || ""),
        redirectUri: String(body.redirectUri || `${url.origin}/api/accounts/oauth/callback`),
        groupId: typeof body.groupId === "string" ? body.groupId : null,
        scopes: Array.isArray(body.scopes) ? body.scopes.map(String) : undefined,
      });
      return { status: 200, body: start as unknown as Record<string, unknown> };
    }

    if (request.method === "POST" && path === "/api/accounts/oauth/callback") {
      const body = await readJson();
      const result = await deps.onboarding.completeOAuthCallback({
        ownerSubject,
        state: String(body.state || ""),
        verifiedSubject: String(body.verifiedSubject || ""),
        email: typeof body.email === "string" ? body.email : null,
        tokenPayload: (body.tokenPayload as { accessToken: string; refreshToken?: string }) || { accessToken: "" },
      });
      return { status: 200, body: result as unknown as Record<string, unknown> };
    }

    return null;
  } catch (err) {
    return errorResponse(err);
  }
}
