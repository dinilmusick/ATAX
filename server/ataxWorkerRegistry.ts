export interface AtaxWorkerRecord {
  worker_id: string;
  app_url: string;
  status: 'active' | 'draining' | 'disabled' | 'stale';
  registered_at: string;
  last_heartbeat_at: string;
  last_used_at: string | null;
  active_invocations: number;
  invocation_count: number;
  max_concurrency?: number;
  dispatch_weight?: number;
  usage_window_started_at?: string;
  usage_window_invocations?: number;
  usage_window_units?: number;
  last_assignment_at?: string | null;
  metadata: Record<string, unknown>;
}

export interface AtaxWorkerRegistry {
  register(appUrl: string, metadata?: Record<string, unknown>): Promise<AtaxWorkerRecord>;
  heartbeat(workerId: string, activeInvocations?: number, metadata?: Record<string, unknown>): Promise<AtaxWorkerRecord>;
  setStatus(workerId: string, status: 'active' | 'draining' | 'disabled' | 'stale'): Promise<AtaxWorkerRecord>;
  listEligible(options?: { staleAfterSeconds?: number }): Promise<AtaxWorkerRecord[]>;
}

export function canonicalizeAppUrl(rawAppUrl: string): string {
  const trimmed = String(rawAppUrl || '').trim();
  if (!trimmed) throw new Error('APP_URL is required');
  const parsed = new URL(trimmed);
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new Error('APP_URL must be a canonical HTTPS worker URL without credentials, query, or hash');
  }
  const host = parsed.hostname.toLowerCase();
  if (
    host === 'localhost' ||
    host === '0.0.0.0' ||
    host === '::1' ||
    host.startsWith('127.') ||
    host.startsWith('10.') ||
    host.startsWith('192.168.') ||
    host.startsWith('169.254.') ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.localhost')
  ) {
    throw new Error('APP_URL must not target private or loopback networks');
  }
  const cleanPath = parsed.pathname.replace(/\/+$/, '');
  return `${parsed.origin.toLowerCase()}${cleanPath}`;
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
      const canonical = canonicalizeAppUrl(appUrl);
      return db.rpc<AtaxWorkerRecord>('atax_worker_register_v1', {
        app_url_in: canonical,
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
    async setStatus(workerId, status) {
      return db.rpc<AtaxWorkerRecord>('atax_worker_set_status_v1', {
        worker_id_in: workerId,
        status_in: status,
      });
    },
    async listEligible(options = {}) {
      const staleAfter = Math.max(15, options.staleAfterSeconds ?? 18000);
      const rows = await db.rpc<AtaxWorkerRecord[]>('atax_worker_eligible_list_v1', {
        stale_after_seconds_in: staleAfter,
      });
      return Array.isArray(rows) ? rows : [];
    },
  };
}
