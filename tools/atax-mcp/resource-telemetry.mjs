/**
 * Per-account execution telemetry store for Gravity health & quota feedback.
 *
 * Pure telemetry only — contains NO account selection, ranking, or rotation logic.
 * All provider/account routing decisions are made exclusively by the standalone
 * Gravity Engine via `shared/gravity/atax-runtime.mjs`.
 */

const usageState = new Map();
export const DEFAULT_RATE_LIMIT_COOLDOWN_MS = 60_000;
export const DEFAULT_ACCOUNT_BLOCK_COOLDOWN_MS = 10 * 60_000;

function keyFor(providerId, alias) {
  return `${String(providerId).toLowerCase()}:${String(alias).toUpperCase()}`;
}

export function getAccountUsage(providerId, alias) {
  const k = keyFor(providerId, alias);
  return usageState.get(k) || {
    totalCalls: 0,
    successfulCalls: 0,
    failedCalls: 0,
    consecutiveErrors: 0,
    remainingFraction: null,
    lastUsedAt: 0,
    cooldownUntil: 0,
  };
}

export function recordAccountUsage(
  providerId,
  alias,
  { ok = true, rateLimited = false, cooldown = false, remainingFraction = null, cooldownMs = DEFAULT_RATE_LIMIT_COOLDOWN_MS } = {},
  now = Date.now(),
) {
  const k = keyFor(providerId, alias);
  const prev = getAccountUsage(providerId, alias);
  const applyCooldown = Boolean(rateLimited || cooldown);
  const next = {
    totalCalls: prev.totalCalls + 1,
    successfulCalls: prev.successfulCalls + (ok ? 1 : 0),
    failedCalls: prev.failedCalls + (ok ? 0 : 1),
    consecutiveErrors: ok ? 0 : prev.consecutiveErrors + 1,
    remainingFraction:
      typeof remainingFraction === 'number' && Number.isFinite(remainingFraction)
        ? Math.min(1, Math.max(0, remainingFraction))
        : prev.remainingFraction,
    lastUsedAt: now,
    cooldownUntil: applyCooldown ? Math.max(prev.cooldownUntil, now + cooldownMs) : (ok ? 0 : prev.cooldownUntil),
  };
  usageState.set(k, next);
  return next;
}

export function resetAccountUsage() {
  usageState.clear();
}
