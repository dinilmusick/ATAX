/**
 * Durable hybrid browser session coordinator with atomic fenced leases,
 * logical failover (checkpoint + safe/idempotent step replay), and human handoff.
 *
 * Invariants:
 *  - ATAX is a coordination substrate; it never spawns or schedules agents.
 *  - Browser processes, cookies, and in-memory profiles do NOT migrate between machines.
 *  - Stale workers are strictly fenced by monotonically increasing lease epochs.
 */

import {
  isCurrentLease,
  isSafeBrowserCheckpoint,
  type BrowserCommand,
  type BrowserCommandResult,
  type BrowserInterventionReason,
  type BrowserInterventionRequest,
  type BrowserLiveViewGrant,
  type BrowserProviderKind,
  type BrowserProviderSession,
  type BrowserRunRequirements,
  type BrowserSessionCheckpoint,
  type BrowserSessionEvent,
  type BrowserSessionRecord,
  type BrowserWorkflowStep,
  type BrowserWorkerHeartbeat,
} from "./contracts.ts";
import {
  CLOUDFLARE_BROWSER_RUN_CAPABILITIES,
  type CloudflareBrowserRunAdapter,
} from "./cloudflareBrowserRunAdapter.ts";
import type { RemoteWorkerBrowserAdapter } from "./remoteWorkerAdapter.ts";
import {
  mintViewerCapabilityToken,
  redactSensitiveObject,
  redactSensitiveText,
  validateBrowserNavigationUrl,
  verifyViewerCapabilityToken,
} from "./security.ts";

export interface BrowserCoordinatorOptions {
  remoteAdapter: RemoteWorkerBrowserAdapter;
  cloudflareAdapter?: CloudflareBrowserRunAdapter | null;
  viewerSigningSecret: string;
  leaseDurationMs?: number;
  reconnectWindowMs?: number;
  sessionTtlMs?: number;
  now?: () => number;
}

export interface FailoverOutcome {
  recovered: boolean;
  reason: string;
  session: BrowserSessionRecord;
  replayedSteps: string[];
  skippedNonIdempotentSteps: string[];
  intervention?: BrowserInterventionRequest;
}

export class BrowserCoordinatorError extends Error {
  readonly statusCode: number;
  readonly code: string;

  constructor(message: string, statusCode = 400, code = "BROWSER_COORDINATOR_ERROR") {
    super(message);
    this.name = "BrowserCoordinatorError";
    this.statusCode = statusCode;
    this.code = code;
  }
}

export class BrowserSessionCoordinator {
  private readonly remoteAdapter: RemoteWorkerBrowserAdapter;
  private readonly cloudflareAdapter: CloudflareBrowserRunAdapter | null;
  private readonly viewerSigningSecret: string;
  private readonly leaseDurationMs: number;
  private readonly reconnectWindowMs: number;
  private readonly sessionTtlMs: number;
  private readonly now: () => number;

  private readonly sessions = new Map<string, BrowserSessionRecord>();
  private readonly providerSessions = new Map<string, BrowserProviderSession>();
  private readonly interventions = new Map<string, BrowserInterventionRequest[]>();
  private readonly events = new Map<string, BrowserSessionEvent[]>();

  constructor(options: BrowserCoordinatorOptions) {
    this.remoteAdapter = options.remoteAdapter;
    this.cloudflareAdapter = options.cloudflareAdapter || null;
    this.viewerSigningSecret = options.viewerSigningSecret;
    this.leaseDurationMs = options.leaseDurationMs ?? 60_000;
    this.reconnectWindowMs = options.reconnectWindowMs ?? 15_000;
    this.sessionTtlMs = options.sessionTtlMs ?? 2 * 60 * 60_000;
    this.now = options.now || (() => Date.now());
  }

  private emitEvent(
    sessionId: string,
    leaseEpoch: number,
    type: string,
    actorType: BrowserSessionEvent["actorType"],
    actorId: string,
    detail: Record<string, string | number | boolean | null> = {}
  ): BrowserSessionEvent {
    const redacted = redactSensitiveObject(detail);
    const ev: BrowserSessionEvent = {
      eventId: `bev_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`,
      sessionId,
      leaseEpoch,
      type,
      actorType,
      actorId,
      timestamp: new Date(this.now()).toISOString(),
      detail: redacted,
    };
    const list = this.events.get(sessionId) || [];
    list.push(ev);
    this.events.set(sessionId, list.slice(-200));
    return ev;
  }

  recordWorkerHeartbeat(heartbeat: BrowserWorkerHeartbeat): BrowserWorkerHeartbeat {
    return this.remoteAdapter.recordHeartbeat(heartbeat);
  }

  listWorkers(): Array<BrowserWorkerHeartbeat & { healthy: boolean }> {
    return this.remoteAdapter.listWorkers(this.now());
  }

  listSessions(ownerSubject: string): BrowserSessionRecord[] {
    this.expireStaleSessions();
    return Array.from(this.sessions.values())
      .filter((s) => s.ownerSubject === ownerSubject)
      .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
  }

  getSession(sessionId: string, ownerSubject: string): {
    session: BrowserSessionRecord;
    interventions: BrowserInterventionRequest[];
    events: BrowserSessionEvent[];
  } {
    const session = this.requireOwnerSession(sessionId, ownerSubject);
    return {
      session,
      interventions: this.interventions.get(sessionId) || [],
      events: this.events.get(sessionId) || [],
    };
  }

  private requireOwnerSession(sessionId: string, ownerSubject: string): BrowserSessionRecord {
    const session = this.sessions.get(sessionId);
    if (!session) {
      throw new BrowserCoordinatorError("Browser session not found.", 404, "SESSION_NOT_FOUND");
    }
    if (session.ownerSubject !== ownerSubject) {
      throw new BrowserCoordinatorError("Forbidden: session belongs to another owner.", 403, "FORBIDDEN_OWNER");
    }
    return session;
  }

  private chooseProviderAndWorker(
    requirements: BrowserRunRequirements
  ): { provider: BrowserProviderKind; workerId: string | null } {
    const allowRemote =
      !requirements.allowedProviders || requirements.allowedProviders.includes("atax_remote");
    const allowCloudflare =
      Boolean(this.cloudflareAdapter) &&
      (!requirements.allowedProviders || requirements.allowedProviders.includes("cloudflare_browser_run"));

    if (allowRemote && requirements.preferredPlatform !== "cloudflare") {
      const worker = this.remoteAdapter.selectEligibleWorker(requirements, this.now());
      if (worker) {
        return { provider: "atax_remote", workerId: worker.workerId };
      }
    }

    if (
      allowCloudflare &&
      this.cloudflareAdapter &&
      this.cloudflareAdapter.canRun(CLOUDFLARE_BROWSER_RUN_CAPABILITIES, requirements)
    ) {
      return { provider: "cloudflare_browser_run", workerId: null };
    }

    throw new BrowserCoordinatorError(
      "No eligible browser worker or Cloudflare Browser Run runtime satisfies the session requirements.",
      503,
      "NO_ELIGIBLE_RUNTIME"
    );
  }

  async createSession(input: {
    ownerSubject: string;
    requestId?: string;
    workSocketId?: string;
    startUrl?: string;
    currentIntent?: string;
    requirements?: BrowserRunRequirements;
    credentialRefs?: string[];
    workflowSteps?: BrowserWorkflowStep[];
  }): Promise<BrowserSessionRecord> {
    if (input.startUrl) {
      const check = validateBrowserNavigationUrl(input.startUrl, { allowHttp: true });
      if (!check.allowed) {
        throw new BrowserCoordinatorError(check.reason || "Invalid start URL.", 400, "SSRF_BLOCKED");
      }
    }

    const requirements = input.requirements || {};
    const { provider, workerId } = this.chooseProviderAndWorker(requirements);
    const sessionId = `bsess_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
    const nowMs = this.now();
    const nowIso = new Date(nowMs).toISOString();
    const leaseEpoch = 1;

    const adapter = provider === "atax_remote" ? this.remoteAdapter : this.cloudflareAdapter!;
    const providerSession = await adapter.createSession({
      sessionId,
      ownerSubject: input.ownerSubject,
      requirements,
      startUrl: input.startUrl,
      credentialRefs: input.credentialRefs || [],
      leaseEpoch,
      workerId,
    });

    const initialCheckpoint: BrowserSessionCheckpoint | null =
      input.startUrl && isSafeBrowserCheckpoint({ url: input.startUrl, capturedAt: nowIso })
        ? { url: input.startUrl, capturedAt: nowIso }
        : null;

    const record: BrowserSessionRecord = {
      sessionId,
      ownerSubject: input.ownerSubject,
      requestId: input.requestId,
      workSocketId: input.workSocketId,
      provider,
      workerId: providerSession.workerId,
      providerSessionId: providerSession.providerSessionId,
      status: "active",
      lease: {
        workerId: providerSession.workerId || "cloudflare-browser-run",
        epoch: leaseEpoch,
        acquiredAt: nowIso,
        expiresAt: new Date(nowMs + this.leaseDurationMs).toISOString(),
      },
      checkpoint: initialCheckpoint,
      currentIntent: input.currentIntent ? redactSensitiveText(input.currentIntent).slice(0, 280) : undefined,
      workflowSteps: input.workflowSteps || [],
      completedStepKeys: [],
      credentialRefs: [...(input.credentialRefs || [])],
      tabs: providerSession.tabs || [],
      recoveryMetadata: {
        failoverCount: 0,
        migrationMode: "logical_checkpoint_recovery",
      },
      createdAt: nowIso,
      updatedAt: nowIso,
      expiresAt: new Date(nowMs + this.sessionTtlMs).toISOString(),
    };

    this.sessions.set(sessionId, record);
    this.providerSessions.set(sessionId, providerSession);
    this.emitEvent(sessionId, leaseEpoch, "session_created", "coordinator", "coordinator", {
      provider,
      workerId: providerSession.workerId || "cloudflare-browser-run",
      startUrl: input.startUrl || null,
    });

    return record;
  }

  heartbeatSession(input: {
    sessionId: string;
    workerId: string;
    leaseEpoch: number;
    checkpoint?: BrowserSessionCheckpoint;
  }): BrowserSessionRecord {
    const session = this.sessions.get(input.sessionId);
    if (!session) {
      throw new BrowserCoordinatorError("Browser session not found.", 404, "SESSION_NOT_FOUND");
    }
    if (!session.lease || !isCurrentLease(input.leaseEpoch, session.lease.epoch) || session.lease.workerId !== input.workerId) {
      throw new BrowserCoordinatorError(
        `Stale worker lease fenced (got epoch ${input.leaseEpoch} from ${input.workerId}, current epoch ${session.lease?.epoch ?? 0}).`,
        409,
        "STALE_LEASE_FENCED"
      );
    }
    if (input.checkpoint !== undefined) {
      if (!isSafeBrowserCheckpoint(input.checkpoint)) {
        throw new BrowserCoordinatorError(
          "Rejected unsafe browser checkpoint (contains secrets, credentials, or invalid fields).",
          400,
          "UNSAFE_CHECKPOINT"
        );
      }
      session.checkpoint = input.checkpoint;
      if (input.checkpoint.completedStepKey && !session.completedStepKeys?.includes(input.checkpoint.completedStepKey)) {
        session.completedStepKeys = [...(session.completedStepKeys || []), input.checkpoint.completedStepKey];
      }
    }
    const nowMs = this.now();
    session.lease.expiresAt = new Date(nowMs + this.leaseDurationMs).toISOString();
    session.updatedAt = new Date(nowMs).toISOString();
    return session;
  }

  async executeCommand(
    ownerSubject: string,
    command: BrowserCommand
  ): Promise<BrowserCommandResult> {
    const session = this.requireOwnerSession(command.sessionId, ownerSubject);
    if (session.status === "paused_for_user") {
      throw new BrowserCoordinatorError(
        "Automation is paused awaiting human intervention.",
        409,
        "SESSION_PAUSED_FOR_USER"
      );
    }
    if (session.status !== "active") {
      throw new BrowserCoordinatorError(
        `Session is not active (current status: ${session.status}).`,
        409,
        "SESSION_NOT_ACTIVE"
      );
    }
    if (!session.lease || !isCurrentLease(command.leaseEpoch, session.lease.epoch)) {
      throw new BrowserCoordinatorError(
        `Stale lease epoch rejected (command epoch ${command.leaseEpoch} !== current epoch ${session.lease?.epoch ?? 0}).`,
        409,
        "STALE_LEASE_FENCED"
      );
    }

    const providerSession = this.providerSessions.get(session.sessionId);
    if (!providerSession) {
      throw new BrowserCoordinatorError("Provider session handle missing.", 500, "PROVIDER_SESSION_MISSING");
    }

    const adapter = session.provider === "atax_remote" ? this.remoteAdapter : this.cloudflareAdapter!;
    const result = adapter.executeCommand
      ? await adapter.executeCommand(providerSession, command)
      : {
          commandId: command.commandId,
          sessionId: command.sessionId,
          leaseEpoch: command.leaseEpoch,
          ok: true,
          executedAt: new Date(this.now()).toISOString(),
        };

    if (result.ok && result.url && isSafeBrowserCheckpoint({ url: result.url, title: result.title, capturedAt: result.executedAt })) {
      session.checkpoint = {
        ...(session.checkpoint || {}),
        url: result.url,
        title: result.title,
        capturedAt: result.executedAt,
      };
    }
    session.updatedAt = new Date(this.now()).toISOString();
    this.emitEvent(session.sessionId, session.lease.epoch, `command_${command.type}`, "worker", session.lease.workerId, {
      ok: result.ok,
      url: result.url || null,
      error: result.error ? redactSensitiveText(result.error) : null,
    });
    return result;
  }

  async evaluateAndFailover(input: {
    sessionId: string;
    ownerSubject: string;
    explicitRelease?: boolean;
    requirements?: BrowserRunRequirements;
    authAvailableOnTarget?: boolean;
  }): Promise<FailoverOutcome> {
    const session = this.requireOwnerSession(input.sessionId, input.ownerSubject);
    const nowMs = this.now();

    if (session.status === "closed" || session.status === "failed") {
      return {
        recovered: false,
        reason: `Session is in terminal state (${session.status}).`,
        session,
        replayedSteps: [],
        skippedNonIdempotentSteps: [],
      };
    }

    const currentWorker = session.workerId ? this.remoteAdapter.getWorker(session.workerId) : null;
    const workerHealthy = currentWorker ? this.remoteAdapter.isWorkerHealthy(currentWorker, nowMs) : false;

    if (!input.explicitRelease && session.provider === "atax_remote" && workerHealthy) {
      return {
        recovered: false,
        reason: "Current worker heartbeat is healthy; failover not required.",
        session,
        replayedSteps: [],
        skippedNonIdempotentSteps: [],
      };
    }

    const leaseExpiresMs = session.lease ? Date.parse(session.lease.expiresAt) : 0;
    if (!input.explicitRelease && nowMs < leaseExpiresMs + this.reconnectWindowMs) {
      return {
        recovered: false,
        reason: "Within active lease or bounded reconnect window; waiting before failover.",
        session,
        replayedSteps: [],
        skippedNonIdempotentSteps: [],
      };
    }

    const previousWorkerId = session.workerId;
    const previousProvider = session.provider;
    const nextEpoch = (session.lease?.epoch ?? 0) + 1;
    session.status = "recovering";
    session.updatedAt = new Date(nowMs).toISOString();

    this.emitEvent(session.sessionId, nextEpoch, "failover_started", "coordinator", "coordinator", {
      previousWorkerId: previousWorkerId || null,
      previousProvider,
      explicitRelease: Boolean(input.explicitRelease),
    });

    const failoverReqs: BrowserRunRequirements = {
      ...(input.requirements || {}),
      excludeWorkerIds: [
        ...(input.requirements?.excludeWorkerIds || []),
        ...(previousWorkerId ? [previousWorkerId] : []),
      ],
    };

    const { provider: nextProvider, workerId: nextWorkerId } = this.chooseProviderAndWorker(failoverReqs);
    const adapter = nextProvider === "atax_remote" ? this.remoteAdapter : this.cloudflareAdapter!;

    const checkpointUrl =
      session.checkpoint && isSafeBrowserCheckpoint(session.checkpoint)
        ? session.checkpoint.url
        : undefined;

    const newProviderSession = await adapter.createSession({
      sessionId: session.sessionId,
      ownerSubject: session.ownerSubject,
      requirements: failoverReqs,
      startUrl: checkpointUrl,
      credentialRefs: session.credentialRefs,
      leaseEpoch: nextEpoch,
      workerId: nextWorkerId,
    });

    this.providerSessions.set(session.sessionId, newProviderSession);
    session.provider = nextProvider;
    session.workerId = newProviderSession.workerId;
    session.providerSessionId = newProviderSession.providerSessionId;
    session.lease = {
      workerId: newProviderSession.workerId || "cloudflare-browser-run",
      epoch: nextEpoch,
      acquiredAt: new Date(nowMs).toISOString(),
      expiresAt: new Date(nowMs + this.leaseDurationMs).toISOString(),
    };
    session.recoveryMetadata = {
      failoverCount: (session.recoveryMetadata?.failoverCount ?? 0) + 1,
      lastFailoverAt: new Date(nowMs).toISOString(),
      previousWorkerId,
      previousProvider,
      migrationMode: "logical_checkpoint_recovery",
      reauthRequired: input.authAvailableOnTarget === false,
      reason: input.explicitRelease ? "explicit_release" : "worker_heartbeat_lost_lease_expired",
    };

    const replayedSteps: string[] = [];
    const skippedNonIdempotentSteps: string[] = [];
    const completed = new Set(session.completedStepKeys || []);

    if (checkpointUrl && adapter.executeCommand) {
      await adapter.executeCommand(newProviderSession, {
        commandId: `cmd_restore_${nextEpoch}`,
        sessionId: session.sessionId,
        leaseEpoch: nextEpoch,
        type: "navigate",
        payload: { url: checkpointUrl },
      });
    }

    for (const step of session.workflowSteps || []) {
      if (completed.has(step.stepKey)) continue;
      if (!step.idempotent) {
        skippedNonIdempotentSteps.push(step.stepKey);
        continue;
      }
      if (step.requiresAuth && input.authAvailableOnTarget === false) {
        break;
      }
      if (adapter.executeCommand) {
        const res = await adapter.executeCommand(newProviderSession, {
          commandId: `cmd_replay_${step.stepKey}_${nextEpoch}`,
          sessionId: session.sessionId,
          leaseEpoch: nextEpoch,
          ...step.command,
        });
        if (res.ok) {
          replayedSteps.push(step.stepKey);
          completed.add(step.stepKey);
        }
      }
    }
    session.completedStepKeys = Array.from(completed);

    if (input.authAvailableOnTarget === false) {
      const intervention = await this.requestIntervention({
        sessionId: session.sessionId,
        ownerSubject: session.ownerSubject,
        reason: "authentication",
        instructions:
          "Session recovered on a new browser worker. Please sign in or confirm authentication to continue.",
      });
      return {
        recovered: true,
        reason: "Recovered on new worker; paused for re-authentication.",
        session,
        replayedSteps,
        skippedNonIdempotentSteps,
        intervention,
      };
    }

    session.status = "active";
    session.updatedAt = new Date(nowMs).toISOString();
    this.emitEvent(session.sessionId, nextEpoch, "failover_completed", "coordinator", "coordinator", {
      nextProvider,
      nextWorkerId: newProviderSession.workerId || "cloudflare-browser-run",
      replayedCount: replayedSteps.length,
      skippedNonIdempotentCount: skippedNonIdempotentSteps.length,
    });

    return {
      recovered: true,
      reason: "Recovered on eligible worker using safe checkpoint and idempotent replay.",
      session,
      replayedSteps,
      skippedNonIdempotentSteps,
    };
  }

  async requestIntervention(input: {
    sessionId: string;
    ownerSubject: string;
    reason: BrowserInterventionReason;
    instructions: string;
    ttlSeconds?: number;
  }): Promise<BrowserInterventionRequest> {
    const session = this.requireOwnerSession(input.sessionId, input.ownerSubject);
    const providerSession = this.providerSessions.get(session.sessionId);
    if (!providerSession) {
      throw new BrowserCoordinatorError("Provider session handle missing.", 500, "PROVIDER_SESSION_MISSING");
    }

    const ttlMs = Math.max(60_000, Math.min((input.ttlSeconds ?? 600) * 1000, 1_800_000));
    const expiresAt = new Date(this.now() + ttlMs).toISOString();
    const adapter = session.provider === "atax_remote" ? this.remoteAdapter : this.cloudflareAdapter!;

    const intervention = await adapter.requestIntervention(providerSession, {
      sessionId: session.sessionId,
      reason: input.reason,
      instructions: redactSensitiveText(input.instructions).slice(0, 1000),
      expiresAt,
      viewerCapabilityRef: "",
    });

    session.status = "paused_for_user";
    session.updatedAt = new Date(this.now()).toISOString();

    const list = this.interventions.get(session.sessionId) || [];
    list.push(intervention);
    this.interventions.set(session.sessionId, list);

    this.emitEvent(session.sessionId, session.lease?.epoch ?? 0, "intervention_requested", "coordinator", "coordinator", {
      interventionId: intervention.interventionId,
      reason: intervention.reason,
    });

    return intervention;
  }

  async mintLiveViewGrant(input: {
    sessionId: string;
    ownerSubject: string;
    scope: "view" | "interact";
    ttlSeconds?: number;
  }): Promise<BrowserLiveViewGrant> {
    const session = this.requireOwnerSession(input.sessionId, input.ownerSubject);
    if (session.status === "closed" || session.status === "failed") {
      throw new BrowserCoordinatorError("Cannot open Live View for a closed or failed session.", 409);
    }

    const activeIntervention = (this.interventions.get(session.sessionId) || []).find(
      (i) => i.status === "pending" || i.status === "in_progress"
    );
    const { token, expiresAt } = await mintViewerCapabilityToken(
      {
        sessionId: session.sessionId,
        ownerSubject: input.ownerSubject,
        scope: input.scope,
        interventionId: activeIntervention?.interventionId,
        ttlSeconds: input.ttlSeconds ?? 300,
        nowMs: this.now(),
      },
      this.viewerSigningSecret
    );

    if (activeIntervention && input.scope === "interact") {
      activeIntervention.status = "in_progress";
    }

    return {
      capabilityToken: token,
      sessionId: session.sessionId,
      scope: input.scope,
      expiresAt,
      provider: session.provider,
      viewerEndpoint: `/api/browser/sessions/${encodeURIComponent(session.sessionId)}/live-view/stream`,
      readonly: input.scope === "view",
    };
  }

  async verifyViewerGrant(
    token: string,
    sessionId: string,
    ownerSubject: string,
    requiredScope: "view" | "interact" = "view"
  ): Promise<{ valid: boolean; reason?: string }> {
    return verifyViewerCapabilityToken(token, this.viewerSigningSecret, {
      sessionId,
      ownerSubject,
      requiredScope,
      nowMs: this.now(),
    });
  }

  hasCloudflareAdapter(): boolean {
    return Boolean(this.cloudflareAdapter);
  }

  async resolveLiveViewStream(input: {
    sessionId: string;
    ownerSubject: string;
    capabilityToken: string;
  }): Promise<{
    sessionId: string;
    provider: BrowserProviderKind;
    workerId: string | null;
    scope: "view" | "interact";
    readonly: boolean;
    embedUrl: string | null;
    expiresAt: string;
    activeUrl: string | null;
    message?: string;
  }> {
    const verified = await verifyViewerCapabilityToken(input.capabilityToken, this.viewerSigningSecret, {
      sessionId: input.sessionId,
      ownerSubject: input.ownerSubject,
      requiredScope: "view",
      nowMs: this.now(),
    });
    if (!verified.valid || !verified.payload) {
      throw new BrowserCoordinatorError(
        verified.reason || "Invalid or expired viewer capability token.",
        403,
        "INVALID_VIEWER_GRANT"
      );
    }

    const session = this.requireOwnerSession(input.sessionId, input.ownerSubject);
    if (session.status === "closed" || session.status === "failed") {
      throw new BrowserCoordinatorError("Cannot stream Live View for a closed or failed session.", 409);
    }

    const scope = verified.payload.scope;
    const readonly = scope === "view";
    const expiresAt = new Date(verified.payload.exp * 1000).toISOString();
    const tabs = session.tabs || [];
    const activeTab = tabs.find((t) => t.active) || tabs[tabs.length - 1];
    const activeUrl = session.checkpoint?.url || activeTab?.url || null;

    if (session.provider === "cloudflare_browser_run") {
      if (!this.cloudflareAdapter) {
        throw new BrowserCoordinatorError(
          "Cloudflare Browser Run adapter is not configured.",
          503,
          "BROWSER_RUN_UNCONFIGURED"
        );
      }
      const providerSession = this.providerSessions.get(session.sessionId);
      if (!providerSession) {
        throw new BrowserCoordinatorError("Provider session handle missing.", 500, "PROVIDER_SESSION_MISSING");
      }

      const activeIntervention = (this.interventions.get(session.sessionId) || []).find(
        (i) => (i.status === "pending" || i.status === "in_progress") && i.viewerCapabilityRef
      );
      if (activeIntervention?.viewerCapabilityRef) {
        const cached = this.cloudflareAdapter.resolveEphemeralLiveView(activeIntervention.viewerCapabilityRef);
        if (cached && cached.readonly === readonly) {
          return {
            sessionId: session.sessionId,
            provider: session.provider,
            workerId: null,
            scope,
            readonly,
            embedUrl: cached.devtoolsFrontendUrl,
            expiresAt: cached.expiresAt,
            activeUrl,
          };
        }
      }

      const ttlMs = Math.max(60_000, verified.payload.exp * 1000 - this.now());
      const created = await this.cloudflareAdapter.createLiveView(providerSession, {
        mode: "tab",
        readonly,
        expiresInMs: ttlMs,
        targetId: activeTab?.targetId,
      });
      const resolved = this.cloudflareAdapter.resolveEphemeralLiveView(created.viewerCapabilityRef);
      return {
        sessionId: session.sessionId,
        provider: session.provider,
        workerId: null,
        scope,
        readonly,
        embedUrl: resolved?.devtoolsFrontendUrl || null,
        expiresAt: resolved?.expiresAt || created.expiresAt,
        activeUrl,
      };
    }

    return {
      sessionId: session.sessionId,
      provider: session.provider,
      workerId: session.workerId,
      scope,
      readonly,
      embedUrl: null,
      expiresAt,
      activeUrl,
      message: `Interactive browser session is running on ATAX Remote worker ${session.workerId || "remote"}.`,
    };
  }

  async reattachCloudflareSession(input: {
    sessionId: string;
    ownerSubject: string;
    providerSessionId: string;
    startUrl?: string;
    currentIntent?: string;
  }): Promise<BrowserSessionRecord> {
    const existing = this.sessions.get(input.sessionId);
    if (existing) {
      return this.requireOwnerSession(input.sessionId, input.ownerSubject);
    }
    if (!this.cloudflareAdapter) {
      throw new BrowserCoordinatorError(
        "Cloudflare Browser Run adapter is not configured.",
        503,
        "BROWSER_RUN_UNCONFIGURED"
      );
    }
    const nowMs = this.now();
    const nowIso = new Date(nowMs).toISOString();
    const reconnected = await this.cloudflareAdapter.reconnectSession({
      provider: "cloudflare_browser_run",
      providerSessionId: input.providerSessionId,
      workerId: null,
      tabs: [],
      createdAt: nowIso,
      expiresAt: new Date(nowMs + this.sessionTtlMs).toISOString(),
    });
    const reconnectedTabs = reconnected.tabs || [];
    const activeTab = reconnectedTabs.find((t) => t.active && t.url !== "about:blank") || reconnectedTabs[0];
    const checkpointUrl = input.startUrl || (activeTab?.url && activeTab.url !== "about:blank" ? activeTab.url : undefined);
    const checkpoint: BrowserSessionCheckpoint | null =
      checkpointUrl && isSafeBrowserCheckpoint({ url: checkpointUrl, capturedAt: nowIso })
        ? { url: checkpointUrl, title: activeTab?.title, capturedAt: nowIso }
        : null;

    const record: BrowserSessionRecord = {
      sessionId: input.sessionId,
      ownerSubject: input.ownerSubject,
      provider: "cloudflare_browser_run",
      workerId: null,
      providerSessionId: reconnected.providerSessionId,
      status: "active",
      lease: {
        workerId: "cloudflare-browser-run",
        epoch: 1,
        acquiredAt: nowIso,
        expiresAt: new Date(nowMs + this.leaseDurationMs).toISOString(),
      },
      checkpoint,
      currentIntent: input.currentIntent ? redactSensitiveText(input.currentIntent).slice(0, 280) : "Reattached browser session",
      workflowSteps: [],
      completedStepKeys: [],
      credentialRefs: [],
      tabs: reconnected.tabs,
      recoveryMetadata: {
        failoverCount: 0,
        migrationMode: "logical_checkpoint_recovery",
      },
      createdAt: nowIso,
      updatedAt: nowIso,
      expiresAt: new Date(nowMs + this.sessionTtlMs).toISOString(),
    };

    this.sessions.set(input.sessionId, record);
    this.providerSessions.set(input.sessionId, reconnected);
    this.emitEvent(input.sessionId, 1, "session_reattached", "coordinator", "coordinator", {
      provider: "cloudflare_browser_run",
      providerSessionId: reconnected.providerSessionId,
    });
    return record;
  }

  async resolveIntervention(input: {
    sessionId: string;
    interventionId: string;
    ownerSubject: string;
    action: "done" | "failed";
    note?: string;
    verifiedCheckpoint?: BrowserSessionCheckpoint;
  }): Promise<{ session: BrowserSessionRecord; intervention: BrowserInterventionRequest }> {
    const session = this.requireOwnerSession(input.sessionId, input.ownerSubject);
    const list = this.interventions.get(session.sessionId) || [];
    const intervention = list.find((i) => i.interventionId === input.interventionId);
    if (!intervention) {
      throw new BrowserCoordinatorError("Intervention request not found.", 404, "INTERVENTION_NOT_FOUND");
    }
    if (intervention.status === "completed" || intervention.status === "failed" || intervention.status === "expired") {
      throw new BrowserCoordinatorError("Intervention is already resolved.", 409, "INTERVENTION_ALREADY_RESOLVED");
    }

    const nowIso = new Date(this.now()).toISOString();
    if (Date.parse(intervention.expiresAt) <= this.now()) {
      intervention.status = "expired";
      intervention.resolvedAt = nowIso;
      throw new BrowserCoordinatorError("Intervention has expired.", 410, "INTERVENTION_EXPIRED");
    }

    if (input.action === "done") {
      const checkpointToVerify = input.verifiedCheckpoint || session.checkpoint;
      if (!checkpointToVerify || !isSafeBrowserCheckpoint(checkpointToVerify)) {
        throw new BrowserCoordinatorError(
          "Cannot resume automation: verified safe browser checkpoint is required after human intervention.",
          400,
          "VERIFICATION_REQUIRED"
        );
      }
      const urlCheck = validateBrowserNavigationUrl(checkpointToVerify.url, { allowHttp: true });
      if (!urlCheck.allowed) {
        throw new BrowserCoordinatorError(
          urlCheck.reason || "Verified checkpoint URL failed security validation.",
          400,
          "SSRF_BLOCKED"
        );
      }

      intervention.status = "completed";
      intervention.resolvedAt = nowIso;
      intervention.resolutionNote = input.note ? redactSensitiveText(input.note).slice(0, 500) : "Verified by user";
      intervention.verifiedCheckpoint = checkpointToVerify;
      session.checkpoint = checkpointToVerify;
      session.status = "active";
      session.updatedAt = nowIso;

      this.emitEvent(session.sessionId, session.lease?.epoch ?? 0, "intervention_completed_resumed", "user", input.ownerSubject, {
        interventionId: intervention.interventionId,
        verifiedUrl: checkpointToVerify.url,
      });
    } else {
      intervention.status = "failed";
      intervention.resolvedAt = nowIso;
      intervention.resolutionNote = input.note ? redactSensitiveText(input.note).slice(0, 500) : "Marked failed by user";
      session.status = "failed";
      session.updatedAt = nowIso;

      this.emitEvent(session.sessionId, session.lease?.epoch ?? 0, "intervention_failed", "user", input.ownerSubject, {
        interventionId: intervention.interventionId,
        note: intervention.resolutionNote,
      });
    }

    return { session, intervention };
  }

  async closeSession(sessionId: string, ownerSubject: string, reason = "user_closed"): Promise<BrowserSessionRecord> {
    const session = this.requireOwnerSession(sessionId, ownerSubject);
    if (session.status === "closed") return session;

    session.status = "closing";
    const providerSession = this.providerSessions.get(sessionId);
    if (providerSession) {
      const adapter = session.provider === "atax_remote" ? this.remoteAdapter : this.cloudflareAdapter;
      if (adapter) {
        await adapter.closeSession(providerSession).catch(() => undefined);
      }
      this.providerSessions.delete(sessionId);
    }

    const nowIso = new Date(this.now()).toISOString();
    session.status = "closed";
    session.lease = null;
    session.updatedAt = nowIso;

    this.emitEvent(sessionId, 0, "session_closed", "user", ownerSubject, { reason: redactSensitiveText(reason) });
    return session;
  }

  expireStaleSessions(): number {
    const nowMs = this.now();
    let expired = 0;
    for (const session of this.sessions.values()) {
      if (session.status !== "closed" && session.status !== "failed" && Date.parse(session.expiresAt) <= nowMs) {
        session.status = "closed";
        session.lease = null;
        session.updatedAt = new Date(nowMs).toISOString();
        this.providerSessions.delete(session.sessionId);
        expired += 1;
      }
    }
    return expired;
  }
}
