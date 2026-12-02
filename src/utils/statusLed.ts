export interface StatusLedMeta {
  color: string;
  glowColor: string;
  label: string;
  pulse: boolean;
}

const ACTIVE_STATES = new Set([
  'active',
  'in_progress',
  'running',
  'verified',
  'ready',
  'healthy',
  'enabled',
  'lease_valid',
  'open',
]);

const COMPLETED_STATES = new Set([
  'completed',
  'done',
  'finalized',
  'pass',
  'passed',
]);

const QUEUED_STATES = new Set([
  'queued',
  'pending',
  'waiting',
  'draft',
  'unclaimed',
  'no_claim',
  'stale',
  'degraded',
]);

const ERROR_STATES = new Set([
  'blocked',
  'failed',
  'fail',
  'overdue',
  'abandoned',
  'archived',
  'deprecated',
  'disabled',
  'error',
  'lease_expired',
  'unhealthy',
]);

export function getStatusLedMeta(
  status?: string | null,
  leaseState?: string | null
): StatusLedMeta {
  const normalized = String(status || '').trim().toLowerCase().replace(/\s+/g, '_');
  const normalizedLease = String(leaseState || '').trim().toLowerCase().replace(/\s+/g, '_');

  if (normalizedLease === 'lease_expired') {
    return {
      color: '#EF4444',
      glowColor: 'rgba(239, 68, 68, 0.55)',
      label: normalized ? `${normalized} (lease expired)` : 'lease expired',
      pulse: false,
    };
  }

  if (ACTIVE_STATES.has(normalized)) {
    return {
      color: '#10B981',
      glowColor: 'rgba(16, 185, 129, 0.6)',
      label: normalized.replace(/_/g, ' '),
      pulse: normalized === 'running' || normalized === 'in_progress' || normalized === 'active',
    };
  }

  if (COMPLETED_STATES.has(normalized)) {
    return {
      color: '#34D399',
      glowColor: 'rgba(52, 211, 153, 0.5)',
      label: normalized.replace(/_/g, ' '),
      pulse: false,
    };
  }

  if (QUEUED_STATES.has(normalized)) {
    return {
      color: '#F59E0B',
      glowColor: 'rgba(245, 158, 11, 0.55)',
      label: normalized.replace(/_/g, ' '),
      pulse: false,
    };
  }

  if (ERROR_STATES.has(normalized)) {
    return {
      color: '#EF4444',
      glowColor: 'rgba(239, 68, 68, 0.55)',
      label: normalized.replace(/_/g, ' '),
      pulse: false,
    };
  }

  return {
    color: '#94A3B8',
    glowColor: 'rgba(148, 163, 184, 0.4)',
    label: normalized ? normalized.replace(/_/g, ' ') : 'unknown',
    pulse: false,
  };
}
