export interface AtaxWorkerRecord {
  worker_id: string;
  app_url: string;
  status: 'active' | 'draining' | 'disabled' | 'stale';
  registered_at: string;
  last_heartbeat_at: string;
  last_used_at: string | null;
  active_invocations: number;
  invocation_count: number;
  metadata: Record<string, unknown>;
}

export interface AtaxWorkerRegistry {
  register(appUrl: string, metadata?: Record<string, unknown>): Promise<AtaxWorkerRecord>;
  heartbeat(workerId: string, activeInvocations?: number, metadata?: Record<string, unknown>): Promise<AtaxWorkerRecord>;
  listEligible(options?: { staleAfterSeconds?: number }): Promise<AtaxWorkerRecord[]>;
}

/**
 * Canonical worker-fleet contract.
 *
 * The Cloudflare Worker supplies APP_URL. Registration is idempotent by URL.
 * Supabase RPCs remain the mutation boundary; callers should not write the
 * registry tables directly.
 */
export function createAtaxWorkerRegistry(db: {
  rpc<T = unknown>(name: string, args?: Record<string, unknown>): Promise<T>;
}): AtaxWorkerRegistry {
  return {
    async register(appUrl, metadata = {}) {
      return db.rpc<AtaxWorkerRecord>('atax_worker_register_v1', {
        app_url_in: appUrl,
        metadata_in: metadata,
      });
    },
    async heartbeat(workerId, activeInvocations, metadata) {
      return db.rpc<AtaxWorkerRecord>('atax_worker_heartbeat_v1', {
        worker_id_in: workerId,
        active_invocations_in: activeInvocations ?? null,
        metadata_in: metadata ?? null,
      });
    },
    async listEligible(options = {}) {
      const staleAfter = Math.max(15, options.staleAfterSeconds ?? 90);
      const rows = await db.rpc<AtaxWorkerRecord[]>('atax_worker_eligible_list_v1', {
        stale_after_seconds_in: staleAfter,
      });
      return Array.isArray(rows) ? rows : [];
    },
  };
}
