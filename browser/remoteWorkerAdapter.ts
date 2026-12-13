/**
 * ATAX Remote browser provider adapter for Android, macOS, and Linux workers.
 *
 * Keeps browser execution provider-neutral while routing commands to the selected
 * local/remote worker transport. Never migrates raw cookies or OS browser processes.
 */

import type {
  BrowserCommand,
  BrowserCommandResult,
  BrowserCreateSessionInput,
  BrowserInterventionRequest,
  BrowserProviderAdapter,
  BrowserProviderSession,
  BrowserRunRequirements,
  BrowserTabInfo,
  BrowserWorkerCapabilities,
  BrowserWorkerHeartbeat,
} from "./contracts.ts";
import { validateBrowserNavigationUrl } from "./security.ts";

export interface RemoteWorkerTransport {
  createSession(workerId: string, input: BrowserCreateSessionInput): Promise<BrowserProviderSession>;
  reconnectSession(workerId: string, session: BrowserProviderSession): Promise<BrowserProviderSession>;
  executeCommand(workerId: string, session: BrowserProviderSession, command: BrowserCommand): Promise<BrowserCommandResult>;
  createLiveView?(
    workerId: string,
    session: BrowserProviderSession,
    options: { mode?: "tab" | "full" | "devtools"; expiresInMs?: number; readonly?: boolean }
  ): Promise<{ viewerCapabilityRef: string; expiresAt: string; mode: string; readonly: boolean }>;
  closeSession(workerId: string, session: BrowserProviderSession): Promise<void>;
}

export class RemoteWorkerBrowserAdapter implements BrowserProviderAdapter {
  readonly kind = "atax_remote" as const;
  private readonly workers = new Map<string, BrowserWorkerHeartbeat>();
  private readonly transport: RemoteWorkerTransport;
  private readonly heartbeatTimeoutMs: number;

  constructor(options: { transport?: RemoteWorkerTransport; heartbeatTimeoutMs?: number } = {}) {
    this.heartbeatTimeoutMs = options.heartbeatTimeoutMs ?? 45_000;
    this.transport = options.transport || createDefaultInMemoryRemoteTransport();
  }

  recordHeartbeat(heartbeat: BrowserWorkerHeartbeat): BrowserWorkerHeartbeat {
    const normalized: BrowserWorkerHeartbeat = {
      ...heartbeat,
      activeSessions: Math.max(0, heartbeat.activeSessions),
      observedAt: heartbeat.observedAt || new Date().toISOString(),
      health: heartbeat.health || (heartbeat.online ? "healthy" : "offline"),
    };
    this.workers.set(heartbeat.workerId, normalized);
    return normalized;
  }

  listWorkers(nowMs = Date.now()): Array<BrowserWorkerHeartbeat & { healthy: boolean }> {
    return Array.from(this.workers.values()).map((w) => ({
      ...w,
      healthy: this.isWorkerHealthy(w, nowMs),
    }));
  }

  getWorker(workerId: string): BrowserWorkerHeartbeat | null {
    return this.workers.get(workerId) || null;
  }

  isWorkerHealthy(worker: BrowserWorkerHeartbeat, nowMs = Date.now()): boolean {
    if (!worker.online || worker.health === "offline" || worker.health === "draining") {
      return false;
    }
    const observed = Date.parse(worker.observedAt);
    if (!Number.isFinite(observed)) return false;
    return nowMs - observed <= this.heartbeatTimeoutMs;
  }

  canRun(capabilities: BrowserWorkerCapabilities, requirements: BrowserRunRequirements): boolean {
    if (requirements.allowedProviders && !requirements.allowedProviders.includes("atax_remote")) {
      return false;
    }
    if (requirements.preferredPlatform && requirements.preferredPlatform !== capabilities.platform) {
      return false;
    }
    if (requirements.requiredEngine && !capabilities.engines.includes(requirements.requiredEngine)) {
      return false;
    }
    if (requirements.requireHeadful && !capabilities.headful) {
      return false;
    }
    if (requirements.requirePersistentProfile && !capabilities.persistentProfile) {
      return false;
    }
    if (requirements.requireLiveView && !capabilities.liveView) {
      return false;
    }
    if (requirements.requireInputControl && !capabilities.inputControl) {
      return false;
    }
    if (requirements.requireDownloads && !capabilities.downloads) {
      return false;
    }
    return true;
  }

  selectEligibleWorker(requirements: BrowserRunRequirements, nowMs = Date.now()): BrowserWorkerHeartbeat | null {
    const excluded = new Set(requirements.excludeWorkerIds || []);
    const candidates = Array.from(this.workers.values())
      .filter((w) => !excluded.has(w.workerId))
      .filter((w) => this.isWorkerHealthy(w, nowMs))
      .filter((w) => w.activeSessions < w.capabilities.maxConcurrentSessions)
      .filter((w) => this.canRun(w.capabilities, requirements));

    if (candidates.length === 0) return null;

    candidates.sort((a, b) => {
      const loadA = a.activeSessions / Math.max(1, a.capabilities.maxConcurrentSessions);
      const loadB = b.activeSessions / Math.max(1, b.capabilities.maxConcurrentSessions);
      if (loadA !== loadB) return loadA - loadB;
      return b.capabilities.maxConcurrentSessions - a.capabilities.maxConcurrentSessions;
    });

    return candidates[0];
  }

  async createSession(input: BrowserCreateSessionInput): Promise<BrowserProviderSession> {
    if (input.startUrl) {
      const check = validateBrowserNavigationUrl(input.startUrl, { allowHttp: true });
      if (!check.allowed) {
        throw new Error(check.reason || "Blocked navigation URL.");
      }
    }
    const targetWorkerId = input.workerId || this.selectEligibleWorker(input.requirements)?.workerId;
    if (!targetWorkerId) {
      throw new Error("No eligible healthy ATAX Remote browser worker available.");
    }
    const session = await this.transport.createSession(targetWorkerId, { ...input, workerId: targetWorkerId });
    const worker = this.workers.get(targetWorkerId);
    if (worker) {
      worker.activeSessions += 1;
    }
    return session;
  }

  async reconnectSession(session: BrowserProviderSession): Promise<BrowserProviderSession> {
    if (!session.workerId) {
      throw new Error("Remote browser session has no assigned workerId.");
    }
    return this.transport.reconnectSession(session.workerId, session);
  }

  async executeCommand(session: BrowserProviderSession, command: BrowserCommand): Promise<BrowserCommandResult> {
    if (!session.workerId) {
      throw new Error("Remote browser session has no assigned workerId.");
    }
    if (command.type === "navigate") {
      const check = validateBrowserNavigationUrl(String(command.payload.url || ""), { allowHttp: true });
      if (!check.allowed) {
        return {
          commandId: command.commandId,
          sessionId: command.sessionId,
          leaseEpoch: command.leaseEpoch,
          ok: false,
          error: check.reason || "Navigation blocked by SSRF policy.",
          executedAt: new Date().toISOString(),
        };
      }
    }
    return this.transport.executeCommand(session.workerId, session, command);
  }

  async createLiveView(
    session: BrowserProviderSession,
    options: { mode?: "tab" | "full" | "devtools"; expiresInMs?: number; readonly?: boolean } = {}
  ): Promise<{ viewerCapabilityRef: string; expiresAt: string; mode: string; readonly: boolean }> {
    const expiresInMs = Math.max(60_000, Math.min(options.expiresInMs ?? 300_000, 900_000));
    if (this.transport.createLiveView && session.workerId) {
      return this.transport.createLiveView(session.workerId, session, { ...options, expiresInMs });
    }
    return {
      viewerCapabilityRef: `remote_lv_${crypto.randomUUID().replace(/-/g, "")}`,
      expiresAt: new Date(Date.now() + expiresInMs).toISOString(),
      mode: options.mode || "tab",
      readonly: Boolean(options.readonly),
    };
  }

  async requestIntervention(
    session: BrowserProviderSession,
    request: Omit<BrowserInterventionRequest, "interventionId" | "status" | "requestedAt">
  ): Promise<BrowserInterventionRequest> {
    const liveView = await this.createLiveView(session, {
      mode: "tab",
      expiresInMs: Math.max(60_000, Date.parse(request.expiresAt) - Date.now()),
      readonly: false,
    });
    return {
      interventionId: `int_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`,
      sessionId: request.sessionId,
      reason: request.reason,
      instructions: request.instructions,
      status: "pending",
      requestedAt: new Date().toISOString(),
      expiresAt: liveView.expiresAt,
      viewerCapabilityRef: liveView.viewerCapabilityRef,
    };
  }

  async closeSession(session: BrowserProviderSession): Promise<void> {
    if (!session.workerId) return;
    await this.transport.closeSession(session.workerId, session);
    const worker = this.workers.get(session.workerId);
    if (worker) {
      worker.activeSessions = Math.max(0, worker.activeSessions - 1);
    }
  }
}

function createDefaultInMemoryRemoteTransport(): RemoteWorkerTransport {
  const sessions = new Map<string, { url: string; title: string; tabs: BrowserTabInfo[] }>();
  return {
    async createSession(workerId, input) {
      const providerSessionId = `rem_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
      const startUrl = input.startUrl || "about:blank";
      const tabs: BrowserTabInfo[] = [{ targetId: "tab-1", url: startUrl, title: "New Tab", active: true }];
      sessions.set(providerSessionId, { url: startUrl, title: "New Tab", tabs });
      const now = Date.now();
      return {
        provider: "atax_remote",
        providerSessionId,
        workerId,
        tabs,
        createdAt: new Date(now).toISOString(),
        expiresAt: new Date(now + (input.keepAliveMs ?? 30 * 60_000)).toISOString(),
      };
    },
    async reconnectSession(_workerId, session) {
      const state = sessions.get(session.providerSessionId);
      if (!state) {
        throw new Error(`Remote worker session ${session.providerSessionId} not found.`);
      }
      return { ...session, tabs: state.tabs };
    },
    async executeCommand(_workerId, session, command) {
      const state = sessions.get(session.providerSessionId);
      if (!state) {
        return {
          commandId: command.commandId,
          sessionId: command.sessionId,
          leaseEpoch: command.leaseEpoch,
          ok: false,
          error: "Remote session not active on worker.",
          executedAt: new Date().toISOString(),
        };
      }
      if (command.type === "navigate" && typeof command.payload.url === "string") {
        state.url = command.payload.url;
        state.title = typeof command.payload.title === "string" ? command.payload.title : state.url;
        if (state.tabs[0]) {
          state.tabs[0].url = state.url;
          state.tabs[0].title = state.title;
        }
      }
      return {
        commandId: command.commandId,
        sessionId: command.sessionId,
        leaseEpoch: command.leaseEpoch,
        ok: true,
        url: state.url,
        title: state.title,
        executedAt: new Date().toISOString(),
      };
    },
    async closeSession(_workerId, session) {
      sessions.delete(session.providerSessionId);
    },
  };
}
