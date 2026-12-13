/** Provider-neutral contracts for ATAX's hybrid browser runtime. No secrets belong in these types. */

export type BrowserPlatform = "android" | "macos" | "linux" | "cloudflare";
export type BrowserEngine = "chromium" | "chrome" | "webview";
export type BrowserProviderKind = "atax_remote" | "cloudflare_browser_run";
export type BrowserSessionStatus =
  | "queued"
  | "starting"
  | "active"
  | "paused_for_user"
  | "recovering"
  | "closing"
  | "closed"
  | "failed";
export type BrowserInterventionReason =
  | "authentication"
  | "mfa"
  | "captcha"
  | "passkey"
  | "consent"
  | "unexpected_state"
  | "sensitive_confirmation"
  | "unsupported_interaction";

export interface BrowserWorkerCapabilities {
  platform: BrowserPlatform;
  engines: BrowserEngine[];
  headful: boolean;
  persistentProfile: boolean;
  liveView: boolean;
  inputControl: boolean;
  downloads: boolean;
  maxConcurrentSessions: number;
  labels?: string[];
}

export interface BrowserWorkerHeartbeat {
  workerId: string;
  capabilities: BrowserWorkerCapabilities;
  online: boolean;
  activeSessions: number;
  observedAt: string;
}

export interface BrowserSessionCheckpoint {
  url: string;
  title?: string;
  activeTargetId?: string;
  completedStepKey?: string;
  nextStepKey?: string;
  capturedAt: string;
  /** Explicitly safe, bounded, non-secret workflow state only. */
  workflowState?: Record<string, string | number | boolean | null>;
}

export interface BrowserSessionLease {
  workerId: string;
  epoch: number;
  acquiredAt: string;
  expiresAt: string;
}

export interface BrowserSessionRecord {
  sessionId: string;
  ownerSubject: string;
  requestId?: string;
  workSocketId?: string;
  provider: BrowserProviderKind;
  workerId: string | null;
  status: BrowserSessionStatus;
  lease: BrowserSessionLease | null;
  checkpoint: BrowserSessionCheckpoint | null;
  credentialRefs: string[];
  createdAt: string;
  updatedAt: string;
  expiresAt: string;
}

export interface BrowserInterventionRequest {
  interventionId: string;
  sessionId: string;
  reason: BrowserInterventionReason;
  instructions: string;
  status: "pending" | "in_progress" | "completed" | "failed" | "expired";
  requestedAt: string;
  expiresAt: string;
  /** Short-lived, session-bound UI capability reference; never a raw provider token. */
  viewerCapabilityRef: string;
}

export interface BrowserCommand {
  commandId: string;
  sessionId: string;
  leaseEpoch: number;
  type:
    | "navigate"
    | "click"
    | "type"
    | "press"
    | "scroll"
    | "screenshot"
    | "checkpoint"
    | "close";
  payload: Record<string, string | number | boolean | null>;
  idempotencyKey?: string;
}

export interface BrowserProviderAdapter {
  readonly kind: BrowserProviderKind;
  canRun(capabilities: BrowserWorkerCapabilities, requirements: BrowserRunRequirements): boolean;
  createSession(input: BrowserCreateSessionInput): Promise<BrowserProviderSession>;
  reconnectSession(session: BrowserProviderSession): Promise<BrowserProviderSession>;
  closeSession(session: BrowserProviderSession): Promise<void>;
  requestIntervention(
    session: BrowserProviderSession,
    request: Omit<BrowserInterventionRequest, "interventionId" | "status" | "requestedAt">
  ): Promise<BrowserInterventionRequest>;
}

export interface BrowserRunRequirements {
  preferredPlatform?: BrowserPlatform;
  requiredEngine?: BrowserEngine;
  requireHeadful?: boolean;
  requirePersistentProfile?: boolean;
  requireLiveView?: boolean;
  requireDownloads?: boolean;
  allowedProviders?: BrowserProviderKind[];
}

export interface BrowserCreateSessionInput {
  sessionId: string;
  ownerSubject: string;
  requirements: BrowserRunRequirements;
  startUrl?: string;
  credentialRefs: string[];
  leaseEpoch: number;
}

export interface BrowserProviderSession {
  provider: BrowserProviderKind;
  providerSessionId: string;
  workerId: string | null;
  liveViewCapabilityRef?: string;
  createdAt: string;
  expiresAt: string;
}

export function isSafeBrowserCheckpoint(value: unknown): value is BrowserSessionCheckpoint {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const candidate = value as Record<string, unknown>;
  if (typeof candidate.url !== "string" || candidate.url.length > 4096) return false;
  try {
    const parsed = new URL(candidate.url);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return false;
    if (parsed.username || parsed.password || parsed.hash) return false;
    for (const key of parsed.searchParams.keys()) {
      if (/token|secret|password|code|auth|session|credential|key/i.test(key)) return false;
    }
  } catch {
    return false;
  }
  if (candidate.title !== undefined && (typeof candidate.title !== "string" || candidate.title.length > 512)) return false;
  if (candidate.capturedAt !== undefined && typeof candidate.capturedAt !== "string") return false;
  if (candidate.workflowState !== undefined) {
    if (!candidate.workflowState || typeof candidate.workflowState !== "object" || Array.isArray(candidate.workflowState)) return false;
    const entries = Object.entries(candidate.workflowState as Record<string, unknown>);
    if (entries.length > 64) return false;
    for (const [key, item] of entries) {
      if (key.length > 80 || /password|secret|token|cookie|authorization|credential|session/i.test(key)) return false;
      if (!(item === null || typeof item === "string" || typeof item === "number" || typeof item === "boolean")) return false;
      if (typeof item === "string" && item.length > 1000) return false;
    }
  }
  return true;
}

/** Never permit stale worker epochs to issue commands after a failover. */
export function isCurrentLease(commandEpoch: number, currentEpoch: number): boolean {
  return Number.isSafeInteger(commandEpoch) && Number.isSafeInteger(currentEpoch) && commandEpoch === currentEpoch;
}
