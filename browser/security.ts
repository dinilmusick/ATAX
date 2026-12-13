/** Security controls for ATAX hybrid browser automation: SSRF/network guards, secret redaction, signed viewer capabilities, rate limiting, and CSRF checks. */

export interface NavigationPolicyOptions {
  allowHttp?: boolean;
  allowedDomains?: string[];
  deniedDomains?: string[];
  allowPrivateNetworks?: boolean;
}

export interface NavigationCheckResult {
  allowed: boolean;
  normalizedUrl?: string;
  reason?: string;
}

const PRIVATE_IPV4_PATTERNS = [
  /^0\./,
  /^10\./,
  /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./,
  /^127\./,
  /^169\.254\./,
  /^172\.(1[6-9]|2\d|3[01])\./,
  /^192\.168\./,
  /^198\.1[89]\./,
  /^22[4-9]\./,
  /^2[3-5]\d\./,
];

const BLOCKED_HOSTNAMES = new Set([
  "localhost",
  "localhost.localdomain",
  "metadata.google.internal",
  "metadata.goog",
  "instance-data",
  "ip6-localhost",
  "ip6-loopback",
  "0.0.0.0",
  "::1",
  "::",
]);

export function isPrivateOrInternalHostname(rawHost: string): boolean {
  const host = rawHost.trim().toLowerCase().replace(/^\[|\]$/g, "");
  if (!host) return true;
  if (BLOCKED_HOSTNAMES.has(host)) return true;
  if (
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host.endsWith(".localhost") ||
    host.endsWith(".home.arpa")
  ) {
    return true;
  }
  if (/^\d+$/.test(host) || /^0x[0-9a-f]+$/i.test(host)) {
    return true;
  }
  for (const pattern of PRIVATE_IPV4_PATTERNS) {
    if (pattern.test(host)) return true;
  }
  if (host.includes(":")) {
    if (
      host === "::1" ||
      host === "::" ||
      host.startsWith("fe8") ||
      host.startsWith("fe9") ||
      host.startsWith("fea") ||
      host.startsWith("feb") ||
      host.startsWith("fc") ||
      host.startsWith("fd") ||
      host.startsWith("::ffff:")
    ) {
      return true;
    }
  }
  return false;
}

function matchesDomainPattern(host: string, pattern: string): boolean {
  const cleanHost = host.toLowerCase();
  const cleanPattern = pattern.trim().toLowerCase();
  if (!cleanPattern) return false;
  if (cleanPattern.startsWith("*.")) {
    const suffix = cleanPattern.slice(1);
    return cleanHost.endsWith(suffix) && cleanHost.length > suffix.length;
  }
  return cleanHost === cleanPattern;
}

export function validateBrowserNavigationUrl(
  rawUrl: string,
  options: NavigationPolicyOptions = {}
): NavigationCheckResult {
  const trimmed = String(rawUrl || "").trim();
  if (!trimmed || trimmed.length > 4096) {
    return { allowed: false, reason: "URL is empty or exceeds maximum length (4096)." };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { allowed: false, reason: "Malformed URL." };
  }

  const allowedProtocols = options.allowHttp ? new Set(["https:", "http:"]) : new Set(["https:"]);
  if (!allowedProtocols.has(parsed.protocol)) {
    return { allowed: false, reason: `Blocked URL scheme: ${parsed.protocol}` };
  }
  if (parsed.username || parsed.password) {
    return { allowed: false, reason: "URLs with embedded credentials are prohibited." };
  }
  if (!options.allowPrivateNetworks && isPrivateOrInternalHostname(parsed.hostname)) {
    return { allowed: false, reason: `SSRF blocked: private or internal host (${parsed.hostname}).` };
  }
  if (options.deniedDomains?.some((d) => matchesDomainPattern(parsed.hostname, d))) {
    return { allowed: false, reason: `Domain is explicitly denied (${parsed.hostname}).` };
  }
  if (
    options.allowedDomains &&
    options.allowedDomains.length > 0 &&
    !options.allowedDomains.some((d) => matchesDomainPattern(parsed.hostname, d))
  ) {
    return { allowed: false, reason: `Domain is outside allowed navigation list (${parsed.hostname}).` };
  }

  return { allowed: true, normalizedUrl: parsed.toString() };
}

export function validateRedirectTarget(
  fromUrl: string,
  locationHeader: string,
  options: NavigationPolicyOptions = {}
): NavigationCheckResult {
  try {
    const resolved = new URL(locationHeader, fromUrl).toString();
    return validateBrowserNavigationUrl(resolved, options);
  } catch {
    return { allowed: false, reason: "Invalid redirect target URL." };
  }
}

const BLOCKED_DOWNLOAD_EXTENSIONS = new Set([
  ".exe", ".msi", ".bat", ".cmd", ".sh", ".ps1", ".dmg", ".pkg",
  ".app", ".apk", ".scr", ".dll", ".so", ".dylib",
]);

export function validateDownloadPolicy(input: {
  filename: string;
  sizeBytes?: number;
  downloadsEnabled: boolean;
  maxBytes?: number;
}): { allowed: boolean; reason?: string } {
  if (!input.downloadsEnabled) {
    return { allowed: false, reason: "Downloads are disabled for this browser session." };
  }
  const cleanName = String(input.filename || "").trim().toLowerCase();
  if (!cleanName || cleanName.includes("..") || cleanName.includes("/") || cleanName.includes("\\")) {
    return { allowed: false, reason: "Invalid download filename." };
  }
  for (const ext of BLOCKED_DOWNLOAD_EXTENSIONS) {
    if (cleanName.endsWith(ext)) {
      return { allowed: false, reason: `Executable or high-risk download extension blocked (${ext}).` };
    }
  }
  const maxBytes = input.maxBytes ?? 25 * 1024 * 1024;
  if (typeof input.sizeBytes === "number" && input.sizeBytes > maxBytes) {
    return { allowed: false, reason: `Download exceeds maximum allowed size (${maxBytes} bytes).` };
  }
  return { allowed: true };
}

const SECRET_KEY_RE =
  /(password|passwd|secret|token|cookie|set-cookie|authorization|credential|api[_-]?key|refresh[_-]?token|access[_-]?token|private[_-]?key|session[_-]?id|jwt|devtoolsfrontendurl|websocketdebuggerurl)/i;

const SECRET_VALUE_PATTERNS: Array<[RegExp, string]> = [
  [/Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, "Bearer [REDACTED]"],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, "[REDACTED_JWT]"],
  [/\b(?:ghp|gho|ghu|ghs|github_pat)_[A-Za-z0-9_]{16,}\b/g, "[REDACTED_GH_TOKEN]"],
  [/\bAIza[0-9A-Za-z\-_]{25,}\b/g, "[REDACTED_GOOGLE_KEY]"],
  [/\b(?:sk|pk)_(?:live|test)_[A-Za-z0-9]{16,}\b/g, "[REDACTED_API_KEY]"],
  [/([?&](?:token|access_token|refresh_token|code|auth|key|password|secret|jwt)=)[^&\s]+/gi, "$1[REDACTED]"],
  [/((?:https?|wss?):\/\/)([^:@\s/]+):([^@\s/]+)@/gi, "$1[REDACTED]:[REDACTED]@"],
];

export function redactSensitiveText(input: string): string {
  let out = String(input ?? "");
  for (const [pattern, replacement] of SECRET_VALUE_PATTERNS) {
    out = out.replace(pattern, replacement);
  }
  return out;
}

export function redactSensitiveObject<T>(value: T, depth = 0): T {
  if (depth > 8 || value === null || value === undefined) return value;
  if (typeof value === "string") {
    return redactSensitiveText(value) as unknown as T;
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactSensitiveObject(item, depth + 1)) as unknown as T;
  }
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      if (SECRET_KEY_RE.test(key)) {
        out[key] = "[REDACTED]";
      } else {
        out[key] = redactSensitiveObject(item, depth + 1);
      }
    }
    return out as T;
  }
  return value;
}

export interface ViewerCapabilityPayload {
  sessionId: string;
  ownerSubject: string;
  scope: "view" | "interact";
  interventionId?: string;
  exp: number;
  nonce: string;
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(encoded: string): Uint8Array {
  const padded = encoded.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((encoded.length + 3) % 4);
  const binary = atob(padded);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function timingSafeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

async function importHmacKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
}

export async function mintViewerCapabilityToken(
  input: {
    sessionId: string;
    ownerSubject: string;
    scope: "view" | "interact";
    interventionId?: string;
    ttlSeconds?: number;
    nowMs?: number;
  },
  signingSecret: string
): Promise<{ token: string; expiresAt: string }> {
  if (!signingSecret || signingSecret.length < 16) {
    throw new Error("Viewer capability signing secret must be at least 16 characters.");
  }
  const nowMs = input.nowMs ?? Date.now();
  const ttlSeconds = Math.max(30, Math.min(input.ttlSeconds ?? 300, 900));
  const exp = Math.floor(nowMs / 1000) + ttlSeconds;
  const nonceBytes = new Uint8Array(12);
  crypto.getRandomValues(nonceBytes);
  const payload: ViewerCapabilityPayload = {
    sessionId: input.sessionId,
    ownerSubject: input.ownerSubject,
    scope: input.scope,
    ...(input.interventionId ? { interventionId: input.interventionId } : {}),
    exp,
    nonce: toBase64Url(nonceBytes),
  };
  const payloadB64 = toBase64Url(new TextEncoder().encode(JSON.stringify(payload)));
  const key = await importHmacKey(signingSecret);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(payloadB64)));
  return {
    token: `vcap.${payloadB64}.${toBase64Url(sig)}`,
    expiresAt: new Date(exp * 1000).toISOString(),
  };
}

export async function verifyViewerCapabilityToken(
  token: string,
  signingSecret: string,
  expected: {
    sessionId: string;
    ownerSubject: string;
    requiredScope?: "view" | "interact";
    nowMs?: number;
  }
): Promise<{ valid: boolean; payload?: ViewerCapabilityPayload; reason?: string }> {
  if (typeof token !== "string" || !token.startsWith("vcap.")) {
    return { valid: false, reason: "Invalid viewer capability format." };
  }
  const parts = token.split(".");
  if (parts.length !== 3) {
    return { valid: false, reason: "Malformed viewer capability token." };
  }
  const [, payloadB64, sigB64] = parts;
  try {
    const key = await importHmacKey(signingSecret);
    const expectedSig = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(payloadB64)));
    const actualSig = fromBase64Url(sigB64);
    if (!timingSafeEqual(expectedSig, actualSig)) {
      return { valid: false, reason: "Viewer capability signature mismatch." };
    }
    const payload = JSON.parse(new TextDecoder().decode(fromBase64Url(payloadB64))) as ViewerCapabilityPayload;
    const nowSec = Math.floor((expected.nowMs ?? Date.now()) / 1000);
    if (typeof payload.exp !== "number" || payload.exp <= nowSec) {
      return { valid: false, reason: "Viewer capability token expired." };
    }
    if (payload.sessionId !== expected.sessionId) {
      return { valid: false, reason: "Viewer capability bound to a different session." };
    }
    if (payload.ownerSubject !== expected.ownerSubject) {
      return { valid: false, reason: "Viewer capability bound to a different owner." };
    }
    if (expected.requiredScope === "interact" && payload.scope !== "interact") {
      return { valid: false, reason: "Viewer capability does not grant interactive control." };
    }
    return { valid: true, payload };
  } catch {
    return { valid: false, reason: "Unable to parse or verify viewer capability token." };
  }
}

export interface RateLimiter {
  check(key: string, nowMs?: number): { allowed: boolean; remaining: number; retryAfterSeconds: number };
}

export function createRateLimiter(options: { maxRequests: number; windowMs: number }): RateLimiter {
  const hits = new Map<string, number[]>();
  return {
    check(key: string, nowMs = Date.now()) {
      const cutoff = nowMs - options.windowMs;
      const existing = (hits.get(key) || []).filter((ts) => ts > cutoff);
      if (existing.length >= options.maxRequests) {
        const oldest = existing[0] ?? nowMs;
        const retryAfterSeconds = Math.max(1, Math.ceil((oldest + options.windowMs - nowMs) / 1000));
        hits.set(key, existing);
        return { allowed: false, remaining: 0, retryAfterSeconds };
      }
      existing.push(nowMs);
      hits.set(key, existing);
      return {
        allowed: true,
        remaining: Math.max(0, options.maxRequests - existing.length),
        retryAfterSeconds: 0,
      };
    },
  };
}
