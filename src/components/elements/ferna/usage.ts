export interface FernaTileUsage {
  percent: number | null;
  state: 'measured' | 'offline' | 'unavailable';
}

export interface RemoteWorkerUsageInput {
  worker_id: string;
  status?: string | null;
  online?: boolean;
  current_job_id?: string | null;
}

export interface CloudUsageSnapshot {
  quota_used?: number | null;
  quota_total?: number | null;
  quota_remaining?: number | null;
  unit?: string | null;
}

export interface CloudAccountUsageInput {
  provider: string;
  providerLabel?: string;
  accountId: string;
  alias?: string;
  enabled?: boolean;
  capabilities?: string[];
  usageSnapshots?: Record<string, CloudUsageSnapshot | undefined>;
}

export function computeRemoteMachineUsage(worker: RemoteWorkerUsageInput): FernaTileUsage {
  if (!worker.online || worker.status === 'offline') {
    return { percent: null, state: 'offline' };
  }
  const busy = worker.status === 'busy' || Boolean(worker.current_job_id);
  return { percent: busy ? 100 : 0, state: 'measured' };
}

export const computeLocalWorkerUsage = computeRemoteMachineUsage;

export function computeCloudAccountUsage(account: CloudAccountUsageInput): FernaTileUsage {
  const snapshots = account.usageSnapshots || {};
  const entries = Object.values(snapshots).filter(Boolean) as CloudUsageSnapshot[];
  for (const snap of entries) {
    const used = Number(snap.quota_used);
    const total = Number(snap.quota_total);
    if (Number.isFinite(used) && Number.isFinite(total) && total > 0) {
      return {
        percent: Math.max(0, Math.min(100, Math.round((used / total) * 100))),
        state: 'measured',
      };
    }
  }
  return { percent: null, state: 'unavailable' };
}
