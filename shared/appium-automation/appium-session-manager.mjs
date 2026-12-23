/**
 * Appium Session Manager for ATAX Remote.
 */

import crypto from 'node:crypto';
import { AutomationError } from './appium-automation-contracts.mjs';

export class AppiumSessionManager {
  constructor(options = {}) {
    this.idleTimeoutMs = options.idleTimeoutMs ?? 5 * 60 * 1000;
    this.maxSessionTtlMs = options.maxSessionTtlMs ?? 30 * 60 * 1000;
    this.idempotencyTtlMs = options.idempotencyTtlMs ?? 5 * 60 * 1000;
    this.onTerminate = options.onTerminate ?? (async () => {});
    this.sessions = new Map();
    this.idempotencyCache = new Map();
    this.locks = new Map();
  }
  now() { return Date.now(); }
  findReusable({ ownerId, platform, appId = null, deviceId = null }) {
    this.reapExpiredSync();
    for (const s of this.sessions.values()) {
      if (s.status === 'active' && s.ownerId === ownerId && s.platform === platform && s.appId === appId && s.deviceId === deviceId) return s;
    }
    return null;
  }
  register({ ownerId, platform, appiumSessionId, appId = null, deviceId = null, capabilities = {} }) {
    const id = `atax_sess_${crypto.randomBytes(8).toString('hex')}`;
    const ts = this.now();
    const record = { sessionId: id, appiumSessionId, ownerId, platform, appId, deviceId, capabilities, status: 'active', createdAt: ts, lastUsedAt: ts, expiresAt: ts + this.maxSessionTtlMs, idleExpiresAt: ts + this.idleTimeoutMs, operationCount: 0 };
    this.sessions.set(id, record);
    return { ...record };
  }
  getOwned(sessionId, ownerId) {
    this.reapExpiredSync();
    const record = this.sessions.get(sessionId);
    if (!record) throw new AutomationError('SESSION_NOT_FOUND', `Session "${sessionId}" not found`);
    if (record.ownerId !== ownerId) throw new AutomationError('SESSION_OWNERSHIP_DENIED', `Workflow "${ownerId}" does not own session "${sessionId}"`, { sessionId });
    if (record.status === 'expired') throw new AutomationError('SESSION_EXPIRED', `Session "${sessionId}" has expired`, { sessionId });
    if (record.status !== 'active') throw new AutomationError('SESSION_NOT_FOUND', `Session "${sessionId}" is ${record.status}`, { sessionId });
    return record;
  }
  touch(sessionId) {
    const record = this.sessions.get(sessionId);
    if (!record) return;
    const ts = this.now();
    record.lastUsedAt = ts;
    record.idleExpiresAt = Math.min(record.expiresAt, ts + this.idleTimeoutMs);
    record.operationCount += 1;
  }
  async withSessionLock(sessionId, fn) {
    if (this.locks.has(sessionId)) throw new AutomationError('SESSION_BUSY', `Session "${sessionId}" is already executing another operation`, { sessionId });
    this.locks.set(sessionId, true);
    try { return await fn(); } finally { this.locks.delete(sessionId); }
  }
  async terminate(sessionId, ownerId, reason = 'requested') {
    const record = this.sessions.get(sessionId);
    if (!record) throw new AutomationError('SESSION_NOT_FOUND', `Session "${sessionId}" not found`);
    if (ownerId && record.ownerId !== ownerId) throw new AutomationError('SESSION_OWNERSHIP_DENIED', `Workflow "${ownerId}" does not own session "${sessionId}"`);
    if (record.status === 'terminated') return { sessionId, status: 'terminated', alreadyTerminated: true };
    record.status = 'terminated';
    record.terminatedAt = this.now();
    record.terminationReason = reason;
    try { await this.onTerminate(record); } finally { this.sessions.delete(sessionId); this.locks.delete(sessionId); }
    return { sessionId, status: 'terminated', reason };
  }
  reapExpiredSync() {
    const ts = this.now();
    const expired = [];
    for (const [id, record] of this.sessions.entries()) {
      if (record.status === 'active' && (ts >= record.expiresAt || ts >= record.idleExpiresAt)) {
        record.status = 'expired';
        expired.push(record);
        this.sessions.delete(id);
        this.locks.delete(id);
      }
    }
    for (const [key, entry] of this.idempotencyCache.entries()) {
      if (ts >= entry.expiresAt) this.idempotencyCache.delete(key);
    }
    return expired;
  }
  async reapExpired() {
    const expired = this.reapExpiredSync();
    await Promise.allSettled(expired.map((rec) => this.onTerminate(rec)));
    return expired.length;
  }
  getIdempotent(ownerId, key) {
    if (!key) return null;
    this.reapExpiredSync();
    return this.idempotencyCache.get(`${ownerId}:${key}`)?.result ?? null;
  }
  storeIdempotent(ownerId, key, result) {
    if (!key) return;
    this.idempotencyCache.set(`${ownerId}:${key}`, { result, expiresAt: this.now() + this.idempotencyTtlMs });
  }
  listSessions(ownerId = null) {
    this.reapExpiredSync();
    return [...this.sessions.values()].filter((s) => !ownerId || s.ownerId === ownerId).map((s) => ({ ...s }));
  }
}
