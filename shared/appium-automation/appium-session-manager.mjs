/**
 * Appium Session Manager for ATAX Remote.
 *
 * Lifecycle invariants:
 *  - Synchronous bookkeeping NEVER permanently discards expired session records before
 *    remote Appium termination (`onTerminate`) has executed.
 *  - Periodic asynchronous reaper terminates expired sessions in production.
 *  - Expiration and explicit termination are concurrency-safe (in-flight termination promises
 *    are deduplicated, and locked in-flight operations are respected until completion).
 *  - shutdown() cleans up ALL owned active and pending-termination sessions.
 *  - Stale/expired/terminated sessions are never reused or replayed via idempotency cache.
 */

import crypto from 'node:crypto';
import { AutomationError } from './appium-automation-contracts.mjs';

export class AppiumSessionManager {
  constructor(options = {}) {
    this.idleTimeoutMs = options.idleTimeoutMs ?? 5 * 60 * 1000;
    this.maxSessionTtlMs = options.maxSessionTtlMs ?? 30 * 60 * 1000;
    this.idempotencyTtlMs = options.idempotencyTtlMs ?? 5 * 60 * 1000;
    this.reaperIntervalMs = options.reaperIntervalMs ?? 30 * 1000;
    this.onTerminate = options.onTerminate ?? (async () => {});
    this.sessions = new Map();
    this.pendingTermination = new Map();
    this.terminatingPromises = new Map();
    this.idempotencyCache = new Map();
    this.locks = new Map();
    this._reaperTimer = null;
    this._reaping = false;
  }

  now() {
    return Date.now();
  }

  _isExpiredRecord(record, ts = this.now()) {
    return record.status === 'active' && (ts >= record.expiresAt || ts >= record.idleExpiresAt);
  }

  /**
   * Synchronous expiration sweep: transitions expired active sessions into
   * `pendingTermination` so they can no longer be reused or accessed, while
   * preserving their records for guaranteed asynchronous remote Appium cleanup.
   */
  reapExpiredSync() {
    const ts = this.now();
    const newlyExpired = [];

    for (const [id, record] of this.sessions.entries()) {
      if (this._isExpiredRecord(record, ts)) {
        // Do not yank a session out from under an actively executing locked operation;
        // mark it so it will be reaped immediately once the lock releases.
        if (this.locks.has(id)) {
          record.expireAfterOperation = true;
          continue;
        }
        record.status = 'expired';
        record.expiredAt = ts;
        record.terminationReason = ts >= record.expiresAt ? 'max_ttl_expired' : 'idle_timeout';
        this.sessions.delete(id);
        this.pendingTermination.set(id, record);
        newlyExpired.push(record);
      }
    }

    for (const [key, entry] of this.idempotencyCache.entries()) {
      if (ts >= entry.expiresAt) {
        this.idempotencyCache.delete(key);
      }
    }

    return newlyExpired;
  }

  async _terminateRecordRemote(record) {
    const id = record.sessionId;
    if (this.terminatingPromises.has(id)) {
      return this.terminatingPromises.get(id);
    }

    const promise = (async () => {
      try {
        await this.onTerminate(record);
      } finally {
        this.pendingTermination.delete(id);
        this.sessions.delete(id);
        this.locks.delete(id);
        this.terminatingPromises.delete(id);
      }
    })();

    this.terminatingPromises.set(id, promise);
    return promise;
  }

  /**
   * Asynchronously terminates all expired sessions (both newly expired and any
   * previously queued by synchronous sweeps) on the remote Appium server.
   */
  async reapExpired() {
    this.reapExpiredSync();
    const toClean = [...this.pendingTermination.values()];
    if (toClean.length === 0) return 0;

    const results = await Promise.allSettled(toClean.map((rec) => this._terminateRecordRemote(rec)));
    return results.length;
  }

  startReaper(intervalMs = this.reaperIntervalMs) {
    if (this._reaperTimer) return;
    const ms = Math.max(50, Number(intervalMs) || 30_000);
    this._reaperTimer = setInterval(() => {
      if (this._reaping) return;
      this._reaping = true;
      this.reapExpired()
        .catch(() => {})
        .finally(() => {
          this._reaping = false;
        });
    }, ms);
    if (typeof this._reaperTimer.unref === 'function') {
      this._reaperTimer.unref();
    }
  }

  stopReaper() {
    if (this._reaperTimer) {
      clearInterval(this._reaperTimer);
      this._reaperTimer = null;
    }
  }

  findReusable({ ownerId, platform, appId = null, deviceId = null }) {
    this.reapExpiredSync();
    const ts = this.now();
    for (const s of this.sessions.values()) {
      if (
        s.status === 'active' &&
        !s.expireAfterOperation &&
        !this._isExpiredRecord(s, ts) &&
        s.ownerId === ownerId &&
        s.platform === platform &&
        s.appId === appId &&
        s.deviceId === deviceId
      ) {
        return { ...s };
      }
    }
    return null;
  }

  register({ ownerId, platform, appiumSessionId, appId = null, deviceId = null, capabilities = {} }) {
    const id = `atax_sess_${crypto.randomBytes(8).toString('hex')}`;
    const ts = this.now();
    const record = {
      sessionId: id,
      appiumSessionId,
      ownerId,
      platform,
      appId,
      deviceId,
      capabilities,
      status: 'active',
      createdAt: ts,
      lastUsedAt: ts,
      expiresAt: ts + this.maxSessionTtlMs,
      idleExpiresAt: ts + this.idleTimeoutMs,
      operationCount: 0,
      expireAfterOperation: false,
    };
    this.sessions.set(id, record);
    return { ...record };
  }

  getOwned(sessionId, ownerId) {
    this.reapExpiredSync();
    const record = this.sessions.get(sessionId);
    if (!record) {
      const pending = this.pendingTermination.get(sessionId);
      if (pending) {
        if (pending.ownerId !== ownerId) {
          throw new AutomationError('SESSION_OWNERSHIP_DENIED', `Workflow "${ownerId}" does not own session "${sessionId}"`, { sessionId });
        }
        throw new AutomationError('SESSION_EXPIRED', `Session "${sessionId}" has expired`, { sessionId });
      }
      throw new AutomationError('SESSION_NOT_FOUND', `Session "${sessionId}" not found`, { sessionId });
    }
    if (record.ownerId !== ownerId) {
      throw new AutomationError('SESSION_OWNERSHIP_DENIED', `Workflow "${ownerId}" does not own session "${sessionId}"`, { sessionId });
    }
    if (record.status === 'expired' || record.expireAfterOperation) {
      throw new AutomationError('SESSION_EXPIRED', `Session "${sessionId}" has expired`, { sessionId });
    }
    if (record.status !== 'active') {
      throw new AutomationError('SESSION_NOT_FOUND', `Session "${sessionId}" is ${record.status}`, { sessionId });
    }
    return record;
  }

  touch(sessionId) {
    const record = this.sessions.get(sessionId);
    if (!record || record.status !== 'active') return;
    const ts = this.now();
    record.lastUsedAt = ts;
    record.idleExpiresAt = Math.min(record.expiresAt, ts + this.idleTimeoutMs);
    record.operationCount += 1;
  }

  async withSessionLock(sessionId, fn) {
    if (this.locks.has(sessionId)) {
      throw new AutomationError('SESSION_BUSY', `Session "${sessionId}" is already executing another operation`, { sessionId });
    }
    this.locks.set(sessionId, true);
    try {
      return await fn();
    } finally {
      this.locks.delete(sessionId);
      const record = this.sessions.get(sessionId);
      if (record && (record.expireAfterOperation || this._isExpiredRecord(record))) {
        record.status = 'expired';
        record.expiredAt = this.now();
        record.terminationReason = 'expired_during_operation';
        this.sessions.delete(sessionId);
        this.pendingTermination.set(sessionId, record);
        // Trigger async remote cleanup without blocking caller's already-completed return
        this._terminateRecordRemote(record).catch(() => {});
      }
    }
  }

  async terminate(sessionId, ownerId, reason = 'requested') {
    const pending = this.pendingTermination.get(sessionId);
    if (pending) {
      if (ownerId && pending.ownerId !== ownerId) {
        throw new AutomationError('SESSION_OWNERSHIP_DENIED', `Workflow "${ownerId}" does not own session "${sessionId}"`);
      }
      await this._terminateRecordRemote(pending);
      return { sessionId, status: 'terminated', alreadyTerminated: true, reason: pending.terminationReason || reason };
    }

    const record = this.sessions.get(sessionId);
    if (!record) {
      throw new AutomationError('SESSION_NOT_FOUND', `Session "${sessionId}" not found`, { sessionId });
    }
    if (ownerId && record.ownerId !== ownerId) {
      throw new AutomationError('SESSION_OWNERSHIP_DENIED', `Workflow "${ownerId}" does not own session "${sessionId}"`);
    }
    if (record.status === 'terminated') {
      return { sessionId, status: 'terminated', alreadyTerminated: true };
    }

    record.status = 'terminated';
    record.terminatedAt = this.now();
    record.terminationReason = reason;
    this.sessions.delete(sessionId);
    this.pendingTermination.set(sessionId, record);
    await this._terminateRecordRemote(record);
    return { sessionId, status: 'terminated', reason };
  }

  /**
   * Stops the periodic reaper and terminates ALL owned active and pending sessions on Appium.
   */
  async shutdown(reason = 'worker_shutdown') {
    this.stopReaper();
    const allRecords = [];

    for (const [id, record] of this.sessions.entries()) {
      record.status = 'terminated';
      record.terminatedAt = this.now();
      record.terminationReason = reason;
      this.sessions.delete(id);
      this.pendingTermination.set(id, record);
      allRecords.push(record);
    }
    for (const record of this.pendingTermination.values()) {
      if (!allRecords.includes(record)) allRecords.push(record);
    }

    const settled = await Promise.allSettled(allRecords.map((rec) => this._terminateRecordRemote(rec)));
    const failedCount = settled.filter((r) => r.status === 'rejected').length;
    this.idempotencyCache.clear();
    this.locks.clear();
    return {
      terminatedCount: allRecords.length - failedCount,
      failedCount,
      total: allRecords.length,
    };
  }

  getIdempotent(ownerId, key) {
    if (!key) return null;
    this.reapExpiredSync();
    const cacheKey = `${ownerId}:${key}`;
    const entry = this.idempotencyCache.get(cacheKey);
    if (!entry) return null;

    // Never replay a cached response whose sessionId is no longer active!
    const referencedSessionId = entry.result?.session?.sessionId || entry.result?.sessionId || null;
    if (referencedSessionId && entry.result?.operation !== 'terminate_session') {
      const active = this.sessions.get(referencedSessionId);
      if (!active || active.status !== 'active' || active.expireAfterOperation) {
        this.idempotencyCache.delete(cacheKey);
        return null;
      }
    }

    return entry.result;
  }

  storeIdempotent(ownerId, key, result) {
    if (!key) return;
    this.idempotencyCache.set(`${ownerId}:${key}`, {
      result,
      expiresAt: this.now() + this.idempotencyTtlMs,
    });
  }

  listSessions(ownerId = null) {
    this.reapExpiredSync();
    return [...this.sessions.values()]
      .filter((s) => !ownerId || s.ownerId === ownerId)
      .map((s) => ({ ...s }));
  }

  getPendingTerminationCount() {
    return this.pendingTermination.size;
  }
}
