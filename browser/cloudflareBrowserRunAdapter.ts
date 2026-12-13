/**
 * Cloudflare Browser Run first-class provider adapter.
 *
 * Uses official Cloudflare Browser Run HTTP CDP & Live View APIs:
 *   - POST   /accounts/{account_id}/browser-run/devtools/browser?keep_alive=...&targets=true
 *   - GET    /accounts/{account_id}/browser-run/devtools/session
 *   - GET    /accounts/{account_id}/browser-run/devtools/browser/{session_id}/json/list
 *   - PUT    /accounts/{account_id}/browser-run/devtools/browser/{session_id}/json/new
 *   - DELETE /accounts/{account_id}/browser-run/devtools/browser/{session_id}/json/close/{target_id}
 *   - DELETE /accounts/{account_id}/browser-run/devtools/browser/{session_id}
 *   - POST   /accounts/{account_id}/browser-run/devtools/browser/{session_id}/live_view
 *
 * Security invariant:
 *   - Never expose `apiToken`, `webSocketDebuggerUrl`, or signed `devtoolsFrontendUrl` JWTs
 *     in persisted Supabase session rows or browser UI payloads.
 *   - Ephemeral Live View URLs are held only in memory behind short-lived opaque capability refs.
 */

import type {
  BrowserCommand,
  BrowserCommandResult,
  BrowserCreateSessionInput,
  BrowserInterventionRequest,
  BrowserProviderAdapter,
  BrowserProviderSession,
  BrowserQuotaSnapshot,
  BrowserRunRequirements,
  BrowserTabInfo,
  BrowserWorkerCapabilities,
} from "./contracts.ts";
import { validateBrowserNavigationUrl } from "./security.ts";

export interface CloudflareBrowserRunConfig {
  accountId: string;
  apiToken: string;
  apiBaseUrl?: string;
  maxConcurrentSessions?: number;
  defaultKeepAliveMs?: number;
  fetcher?: typeof fetch;
  cdpCommandSender?: (
    providerSessionId: string,
    method: string,
    params: Record<string, unknown>
  ) => Promise<Record<string, unknown>>;
}

export const CLOUDFLARE_BROWSER_RUN_CAPABILITIES: BrowserWorkerCapabilities = {
  platform: "cloudflare",
  engines: ["chromium"],
  headful: false,
  persistentProfile: false,
  liveView: true,
  inputControl: true,
  downloads: false,
  maxConcurrentSessions: 10,
  labels: ["managed-cloud", "cloudflare-browser-run"],
};

interface EphemeralLiveViewHandle {
  providerSessionId: string;
  devtoolsFrontendUrl: string;
  mode: "tab" | "full" | "devtools";
  readonly: boolean;
  expiresAt: string;
}

export class CloudflareBrowserRunError extends Error {
  readonly statusCode: number;
  readonly code: string;

  constructor(message: string, statusCode = 502, code = "BROWSER_RUN_ERROR") {
    super(message);
    this.name = "CloudflareBrowserRunError";
    this.statusCode = statusCode;
    this.code = code;
  }
}

export class CloudflareBrowserRunAdapter implements BrowserProviderAdapter {
  readonly kind = "cloudflare_browser_run" as const;

  private readonly accountId: string;
  private readonly apiToken: string;
  private readonly apiBaseUrl: string;
  private readonly maxConcurrentSessions: number;
  private readonly defaultKeepAliveMs: number;
  private readonly fetcher: typeof fetch;
  private readonly cdpCommandSender?: CloudflareBrowserRunConfig["cdpCommandSender"];

  private readonly ephemeralLiveViews = new Map<string, EphemeralLiveViewHandle>();

  constructor(config: CloudflareBrowserRunConfig) {
    if (!config.accountId || !config.apiToken) {
      throw new CloudflareBrowserRunError(
        "Cloudflare Browser Run requires both accountId and apiToken.",
        503,
        "BROWSER_RUN_UNCONFIGURED"
      );
    }
    this.accountId = config.accountId.trim();
    this.apiToken = config.apiToken.trim();
    this.apiBaseUrl = (config.apiBaseUrl || "https://api.cloudflare.com/client/v4").replace(/\/+$/, "");
    this.maxConcurrentSessions = Math.max(1, config.maxConcurrentSessions ?? 10);
    this.defaultKeepAliveMs = Math.max(10_000, Math.min(config.defaultKeepAliveMs ?? 300_000, 1_200_000));
    this.fetcher = config.fetcher || ((input, init) => globalThis.fetch(input, init));
    this.cdpCommandSender = config.cdpCommandSender;
  }

  private basePath(): string {
    return `${this.apiBaseUrl}/accounts/${encodeURIComponent(this.accountId)}/browser-run/devtools`;
  }

  private async requestJson<T>(method: string, path: string, body?: unknown): Promise<T> {
    const res = await this.fetcher(`${this.basePath()}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${this.apiToken}`,
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });

    if (res.status === 429) {
      throw new CloudflareBrowserRunError(
        "Cloudflare Browser Run concurrency or rate quota exceeded.",
        429,
        "BROWSER_RUN_QUOTA_EXCEEDED"
      );
    }
    if (res.status === 404 || res.status === 410) {
      throw new CloudflareBrowserRunError(
        "Cloudflare Browser Run session not found or expired.",
        410,
        "BROWSER_RUN_SESSION_EXPIRED"
      );
    }
    const text = await res.text();
    let parsed: Record<string, unknown> = {};
    try {
      parsed = text ? (JSON.parse(text) as Record<string, unknown>) : {};
    } catch {
      parsed = { raw: text };
    }
    if (!res.ok) {
      const msg =
        (parsed.errors as Array<{ message?: string }> | undefined)?.[0]?.message ||
        (typeof parsed.error === "string" ? parsed.error : null) ||
        `Cloudflare Browser Run HTTP ${res.status}`;
      throw new CloudflareBrowserRunError(msg, res.status, "BROWSER_RUN_API_ERROR");
    }
    return ((parsed.result !== undefined ? parsed.result : parsed) as unknown) as T;
  }

  canRun(capabilities: BrowserWorkerCapabilities, requirements: BrowserRunRequirements): boolean {
    if (requirements.allowedProviders && !requirements.allowedProviders.includes("cloudflare_browser_run")) {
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
    if (requirements.requireDownloads && !capabilities.downloads) {
      return false;
    }
    if (requirements.requireLiveView && !capabilities.liveView) {
      return false;
    }
    if (requirements.requireInputControl && !capabilities.inputControl) {
      return false;
    }
    return true;
  }

  async getQuotaSnapshot(): Promise<BrowserQuotaSnapshot> {
    const active = await this.listActiveSessions();
    const activeCount = active.length;
    const remaining = Math.max(0, this.maxConcurrentSessions - activeCount);
    return {
      provider: "cloudflare_browser_run",
      maxConcurrentSessions: this.maxConcurrentSessions,
      activeSessions: activeCount,
      remainingSessions: remaining,
      throttled: remaining === 0,
      checkedAt: new Date().toISOString(),
    };
  }

  async listActiveSessions(): Promise<Array<{ sessionId: string; startTime?: number; connectionId?: string }>> {
    const result = await this.requestJson<
      Array<{ sessionId: string; startTime?: number; connectionId?: string }> | { sessions?: Array<{ sessionId: string }> }
    >("GET", "/session");
    if (Array.isArray(result)) return result;
    return Array.isArray(result?.sessions) ? result.sessions : [];
  }

  async createSession(input: BrowserCreateSessionInput): Promise<BrowserProviderSession> {
    if (input.startUrl) {
      const check = validateBrowserNavigationUrl(input.startUrl, { allowHttp: true });
      if (!check.allowed) {
        throw new CloudflareBrowserRunError(check.reason || "Blocked navigation URL.", 400, "SSRF_BLOCKED");
      }
    }

    const quota = await this.getQuotaSnapshot();
    if (quota.throttled) {
      throw new CloudflareBrowserRunError(
        `Cloudflare Browser Run concurrency limit reached (${quota.activeSessions}/${quota.maxConcurrentSessions}).`,
        429,
        "BROWSER_RUN_QUOTA_EXCEEDED"
      );
    }

    const keepAliveMs = Math.max(10_000, Math.min(input.keepAliveMs ?? this.defaultKeepAliveMs, 1_200_000));
    const created = await this.requestJson<{
      sessionId: string;
      targets?: Array<{ id: string; type?: string; url?: string; title?: string }>;
    }>("POST", `/browser?keep_alive=${keepAliveMs}&targets=true`);

    if (!created?.sessionId) {
      throw new CloudflareBrowserRunError("Cloudflare Browser Run did not return a sessionId.", 502);
    }

    const now = Date.now();
    const tabs: BrowserTabInfo[] = (created.targets || [])
      .filter((t) => !t.type || t.type === "page")
      .map((t, idx) => ({
        targetId: t.id,
        url: t.url || "about:blank",
        title: t.title,
        active: idx === 0,
      }));

    return {
      provider: "cloudflare_browser_run",
      providerSessionId: created.sessionId,
      workerId: null,
      tabs,
      createdAt: new Date(now).toISOString(),
      expiresAt: new Date(now + keepAliveMs).toISOString(),
    };
  }

  async reconnectSession(session: BrowserProviderSession): Promise<BrowserProviderSession> {
    const active = await this.listActiveSessions();
    const stillAlive = active.some((s) => s.sessionId === session.providerSessionId);
    if (!stillAlive) {
      throw new CloudflareBrowserRunError(
        `Cloudflare Browser Run session ${session.providerSessionId} has expired and requires fresh recovery.`,
        410,
        "BROWSER_RUN_SESSION_EXPIRED"
      );
    }
    const tabs = await this.listTabs(session);
    return { ...session, tabs };
  }

  async listTabs(session: BrowserProviderSession): Promise<BrowserTabInfo[]> {
    const targets = await this.requestJson<Array<{ id: string; type?: string; url?: string; title?: string }>>(
      "GET",
      `/browser/${encodeURIComponent(session.providerSessionId)}/json/list`
    );
    return (Array.isArray(targets) ? targets : [])
      .filter((t) => !t.type || t.type === "page")
      .map((t, idx) => ({
        targetId: t.id,
        url: t.url || "about:blank",
        title: t.title,
        active: idx === 0,
      }));
  }

  async createTab(session: BrowserProviderSession, url?: string): Promise<BrowserTabInfo> {
    if (url) {
      const check = validateBrowserNavigationUrl(url, { allowHttp: true });
      if (!check.allowed) {
        throw new CloudflareBrowserRunError(check.reason || "Blocked tab URL.", 400, "SSRF_BLOCKED");
      }
    }
    const suffix = url ? `?${encodeURIComponent(url)}` : "";
    const created = await this.requestJson<{ id: string; url?: string; title?: string }>(
      "PUT",
      `/browser/${encodeURIComponent(session.providerSessionId)}/json/new${suffix}`
    );
    return {
      targetId: created.id,
      url: created.url || url || "about:blank",
      title: created.title,
      active: true,
    };
  }

  async closeTab(session: BrowserProviderSession, targetId: string): Promise<void> {
    await this.requestJson<unknown>(
      "DELETE",
      `/browser/${encodeURIComponent(session.providerSessionId)}/json/close/${encodeURIComponent(targetId)}`
    );
  }

  async createLiveView(
    session: BrowserProviderSession,
    options: { mode?: "tab" | "full" | "devtools"; expiresInMs?: number; readonly?: boolean; targetId?: string } = {}
  ): Promise<{ viewerCapabilityRef: string; expiresAt: string; mode: string; readonly: boolean }> {
    const mode = options.mode || "tab";
    const expiresInMs = Math.max(60_000, Math.min(options.expiresInMs ?? 300_000, 3_600_000));
    const body: Record<string, unknown> = {
      mode,
      expiresInMs,
      ...(options.targetId ? { targetId: options.targetId } : {}),
      ...(options.readonly ? { guardrails: { mode: "readonly" } } : {}),
    };

    const result = await this.requestJson<{
      id?: string;
      devtoolsFrontendUrl: string;
    }>("POST", `/browser/${encodeURIComponent(session.providerSessionId)}/live_view`, body);

    if (!result?.devtoolsFrontendUrl) {
      throw new CloudflareBrowserRunError("Cloudflare Browser Run Live View response missing devtoolsFrontendUrl.", 502);
    }

    const expiresAt = new Date(Date.now() + expiresInMs).toISOString();
    const viewerCapabilityRef = `cf_lv_${crypto.randomUUID().replace(/-/g, "")}`;
    this.ephemeralLiveViews.set(viewerCapabilityRef, {
      providerSessionId: session.providerSessionId,
      devtoolsFrontendUrl: result.devtoolsFrontendUrl,
      mode,
      readonly: Boolean(options.readonly),
      expiresAt,
    });

    return {
      viewerCapabilityRef,
      expiresAt,
      mode,
      readonly: Boolean(options.readonly),
    };
  }

  resolveEphemeralLiveView(viewerCapabilityRef: string): { devtoolsFrontendUrl: string; expiresAt: string; readonly: boolean } | null {
    const entry = this.ephemeralLiveViews.get(viewerCapabilityRef);
    if (!entry) return null;
    if (Date.parse(entry.expiresAt) <= Date.now()) {
      this.ephemeralLiveViews.delete(viewerCapabilityRef);
      return null;
    }
    return {
      devtoolsFrontendUrl: entry.devtoolsFrontendUrl,
      expiresAt: entry.expiresAt,
      readonly: entry.readonly,
    };
  }

  async requestIntervention(
    session: BrowserProviderSession,
    request: Omit<BrowserInterventionRequest, "interventionId" | "status" | "requestedAt">
  ): Promise<BrowserInterventionRequest> {
    const ttlMs = Math.max(60_000, Date.parse(request.expiresAt) - Date.now());
    const liveView = await this.createLiveView(session, {
      mode: "tab",
      expiresInMs: ttlMs,
      readonly: false,
    });

    if (this.cdpCommandSender) {
      await this.cdpCommandSender(session.providerSessionId, "Cloudflare.handoff", {
        instructions: request.instructions,
        timeout: Math.floor(ttlMs / 1000),
      });
    }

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

  async executeCommand(
    session: BrowserProviderSession,
    command: BrowserCommand
  ): Promise<BrowserCommandResult> {
    if (command.type === "navigate") {
      const targetUrl = String(command.payload.url || "");
      const check = validateBrowserNavigationUrl(targetUrl, { allowHttp: true });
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
      if (this.cdpCommandSender) {
        await this.cdpCommandSender(session.providerSessionId, "Page.navigate", { url: check.normalizedUrl });
      }
      return {
        commandId: command.commandId,
        sessionId: command.sessionId,
        leaseEpoch: command.leaseEpoch,
        ok: true,
        url: check.normalizedUrl,
        executedAt: new Date().toISOString(),
      };
    }

    if (command.type === "new_tab") {
      const tab = await this.createTab(session, typeof command.payload.url === "string" ? command.payload.url : undefined);
      return {
        commandId: command.commandId,
        sessionId: command.sessionId,
        leaseEpoch: command.leaseEpoch,
        ok: true,
        tab,
        url: tab.url,
        executedAt: new Date().toISOString(),
      };
    }

    if (command.type === "close_tab") {
      const targetId = String(command.payload.targetId || "");
      await this.closeTab(session, targetId);
      return {
        commandId: command.commandId,
        sessionId: command.sessionId,
        leaseEpoch: command.leaseEpoch,
        ok: true,
        executedAt: new Date().toISOString(),
      };
    }

    if (this.cdpCommandSender) {
      await this.cdpCommandSender(session.providerSessionId, `ATAX.${command.type}`, command.payload);
    }

    return {
      commandId: command.commandId,
      sessionId: command.sessionId,
      leaseEpoch: command.leaseEpoch,
      ok: true,
      executedAt: new Date().toISOString(),
    };
  }

  async closeSession(session: BrowserProviderSession): Promise<void> {
    for (const [ref, handle] of this.ephemeralLiveViews.entries()) {
      if (handle.providerSessionId === session.providerSessionId) {
        this.ephemeralLiveViews.delete(ref);
      }
    }
    try {
      await this.requestJson<unknown>("DELETE", `/browser/${encodeURIComponent(session.providerSessionId)}`);
    } catch (err) {
      if (err instanceof CloudflareBrowserRunError && err.statusCode === 410) {
        return;
      }
      throw err;
    }
  }
}
