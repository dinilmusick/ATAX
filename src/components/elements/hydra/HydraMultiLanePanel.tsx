import React, { useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  HardDrive,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import type { HydraCategory, HydraShardRecord } from '../../../../shared/elements/hydra/contract.mjs';

export interface HydraLaneTileData {
  laneId: string;
  laneKey: string;
  laneRole: 'primary' | 'mirror';
  laneIndex: number;
  label: string;
  required: boolean;
  enabled: boolean;
  healthStatus: 'healthy' | 'degraded' | 'unconfigured' | 'blocked' | 'offline' | 'unknown';
  protectionStatus: 'protected' | 'degraded' | 'unconfigured' | 'pending';
  shardCount: number;
  healthyShardCount: number;
  adapterSupportedCount: number;
  capacityTotalBytes: number | null;
  capacityUsedBytes: number | null;
  capacityAvailableBytes: number | null;
  utilizationPercent: number | null;
  lastVerifiedAt: string | null;
  verifiedAssetsCount: number;
  pendingReplicationCount: number;
  failedOperationsCount: number;
  failureDomains: string[];
  shards: HydraShardRecord[];
}

export interface HydraUnusableAccountItem {
  provider: string;
  category: HydraCategory;
  accountAlias: string;
  label: string;
  status: 'blocked' | 'awaiting_selection' | 'revoked' | 'disabled';
  reasonCode: string;
  reasonDetail: string;
  adapterSupported: boolean;
  discoveredResources: Array<{
    resourceId: string;
    targetNamespace: string;
    label: string;
  }>;
}

export interface HydraMultiLaneDiversityData {
  diverse: boolean;
  distinctFailureDomains: number;
  violations: Array<{ code: string; failureDomain: string; lanes: string[]; message: string }>;
}

export interface HydraInventorySummaryData {
  resources: Array<{
    resourceRecordId: string;
    provider: string;
    accountAlias: string;
    resourceKind: string;
    resourceName: string;
    targetNamespace: string;
    status: string;
    managedByHydrive: boolean;
    objectCount: number;
    errorCode?: string | null;
    errorDetail?: string | null;
  }>;
  totalResources: number;
  activeResources: number;
  errorResources: number;
}

export interface HydraIntraDriveSummaryData {
  policies: Array<{
    policyId: string;
    assetId: string;
    eligible: boolean;
    sourceShardClass: string;
    targetShardClass: string | null;
    status: string;
    statusReason?: string | null;
  }>;
  placements: Array<{
    intraPlacementId: string;
    assetId: string;
    sourceShardClass: string;
    targetShardClass: string;
    destinationPrefix: string;
    placementState: string;
    verificationStatus: string;
    verifiedAt?: string | null;
    lastErrorMessage?: string | null;
  }>;
  eligibleCount: number;
  verifiedCount: number;
  pendingDestinationCount: number;
  failedCount: number;
}

export interface HydraSchedulerStateData {
  scheduleMode: string;
  intervalMinutes: number;
  lastRunCompletedAt: string | null;
  nextDueAt: string | null;
  cycleCount: number;
  activeStage: string;
  consecutiveFailures: number;
  lastErrorMessage?: string | null;
}

export interface HydraTwoPlaneHealthData {
  topLevelStatus: 'healthy' | 'degraded' | 'unconfigured';
  blockers: string[];
  interDrive: { status: string; totalAssets: number; verifiedAssets: number; uncoveredAssets: number };
  intraDrive: {
    status: string;
    eligibleAssets: number;
    verifiedAssets: number;
    pendingDestinationAssets: number;
    pendingBackupAssets: number;
    failedAssets: number;
  };
}

interface HydraMultiLanePanelProps {
  laneTiles: HydraLaneTileData[];
  diversity?: HydraMultiLaneDiversityData;
  unusableAccounts: HydraUnusableAccountItem[];
  inventorySummary?: HydraInventorySummaryData;
  intraDriveSummary?: HydraIntraDriveSummaryData;
  schedulerState?: HydraSchedulerStateData | null;
  twoPlaneHealth?: HydraTwoPlaneHealthData;
  onRefresh: () => Promise<void>;
}

function formatBytesShort(bytes: number | null | undefined): string {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes)) return 'Unverified';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function formatTimeShort(iso: string | null | undefined): string {
  if (!iso) return 'Never';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString();
}

export const HydraMultiLanePanel: React.FC<HydraMultiLanePanelProps> = ({
  laneTiles,
  diversity,
  unusableAccounts,
  inventorySummary,
  intraDriveSummary,
  schedulerState,
  twoPlaneHealth,
  onRefresh,
}) => {
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [actionBanner, setActionBanner] = useState<string | null>(null);

  const runAction = async (label: string, path: string, body: Record<string, unknown> = {}) => {
    setBusyAction(label);
    setActionBanner(null);
    try {
      const resp = await fetch(path, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        throw new Error(data.error || `${label} failed (${resp.status})`);
      }
      setActionBanner(`${label} completed.`);
      await onRefresh();
    } catch (err) {
      setActionBanner(err instanceof Error ? err.message : `${label} failed.`);
    } finally {
      setBusyAction(null);
    }
  };

  return (
    <section
      data-testid="hydra-multi-lane-panel"
      className="border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel)] rounded-sm p-4 flex flex-col gap-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <HardDrive className="w-4 h-4 text-[var(--atax-theme-accent)]" />
          <h2 className="font-display text-sm font-bold uppercase tracking-wider text-[var(--atax-theme-node-text)]">
            Storage Lanes (Primary + Independent Mirrors)
          </h2>
          {diversity && (
            <span
              data-testid="hydra-diversity-badge"
              className={`inline-flex items-center gap-1 px-2 py-0.5 text-[10px] font-mono uppercase rounded-xs border ${
                diversity.diverse
                  ? 'border-emerald-500/40 text-emerald-300 bg-emerald-500/10'
                  : 'border-amber-500/40 text-amber-300 bg-amber-500/10'
              }`}
            >
              {diversity.diverse ? <ShieldCheck className="w-3 h-3" /> : <ShieldAlert className="w-3 h-3" />}
              {diversity.distinctFailureDomains} Failure Domain{diversity.distinctFailureDomains === 1 ? '' : 's'}
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={busyAction !== null}
            onClick={() => runAction('Preview Onboarding', '/api/hydra/onboarding/preview')}
            className="px-2.5 py-1 text-[11px] font-mono border border-[var(--atax-theme-node-border)] rounded-xs hover:border-[var(--atax-theme-accent)] disabled:opacity-50"
          >
            Preview Onboarding
          </button>
          <button
            type="button"
            disabled={busyAction !== null}
            onClick={() => runAction('Reconcile Accounts', '/api/hydra/onboarding/reconcile')}
            className="px-2.5 py-1 text-[11px] font-mono border border-sky-500/40 text-sky-300 bg-sky-500/10 rounded-xs hover:bg-sky-500/20 disabled:opacity-50 inline-flex items-center gap-1"
          >
            <RefreshCw className={`w-3 h-3 ${busyAction === 'Reconcile Accounts' ? 'animate-spin' : ''}`} />
            Reconcile Accounts
          </button>
          <button
            type="button"
            disabled={busyAction !== null}
            onClick={() => runAction('Rebalance', '/api/hydra/rebalance')}
            className="px-2.5 py-1 text-[11px] font-mono border border-[var(--atax-theme-node-border)] rounded-xs hover:border-[var(--atax-theme-accent)] disabled:opacity-50"
          >
            Rebalance
          </button>
          <button
            type="button"
            disabled={busyAction !== null}
            onClick={() => runAction('Verify Backups', '/api/hydra/verify')}
            className="px-2.5 py-1 text-[11px] font-mono border border-emerald-500/40 text-emerald-300 bg-emerald-500/10 rounded-xs hover:bg-emerald-500/20 disabled:opacity-50"
          >
            Verify Backups
          </button>
        </div>
      </div>

      {actionBanner && (
        <div className="text-xs font-mono px-3 py-1.5 rounded-xs border border-[var(--atax-theme-node-border)] text-[var(--atax-theme-node-text)]">
          {actionBanner}
        </div>
      )}

      {diversity && diversity.violations.length > 0 && (
        <div className="p-2.5 rounded-xs border border-rose-500/40 bg-rose-500/10 text-xs font-mono text-rose-200 flex flex-col gap-1">
          {diversity.violations.map((v, idx) => (
            <div key={idx} className="flex items-center gap-1.5">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
              <span>{v.message}</span>
            </div>
          ))}
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
        {laneTiles.map((lane) => (
          <div
            key={lane.laneKey}
            data-testid={`hydra-lane-tile-${lane.laneKey}`}
            className="border border-[var(--atax-theme-node-border)] rounded-sm p-3 flex flex-col gap-2 bg-[var(--atax-theme-canvas-bg)]"
          >
            <div className="flex items-center justify-between gap-2">
              <div>
                <div className="text-xs font-display font-bold uppercase tracking-wider text-[var(--atax-theme-node-text)]">
                  {lane.label}
                </div>
                <div className="text-[10px] font-mono text-[var(--atax-theme-text-muted)]">
                  {lane.laneKey} · {lane.required ? 'Mandatory' : 'Optional'}
                </div>
              </div>
              <span
                className={`px-1.5 py-0.5 text-[10px] font-mono uppercase rounded-xs border ${
                  lane.protectionStatus === 'protected'
                    ? 'border-emerald-500/40 text-emerald-300 bg-emerald-500/10'
                    : lane.protectionStatus === 'degraded'
                      ? 'border-rose-500/40 text-rose-300 bg-rose-500/10'
                      : 'border-amber-500/40 text-amber-300 bg-amber-500/10'
                }`}
              >
                {lane.protectionStatus}
              </span>
            </div>

            <div className="grid grid-cols-2 gap-x-2 gap-y-1 text-[11px] font-mono text-[var(--atax-theme-text-muted)]">
              <span>Connectivity:</span>
              <span className="text-[var(--atax-theme-node-text)]">{lane.healthStatus} ({lane.healthyShardCount}/{lane.shardCount})</span>
              <span>Adapter Support:</span>
              <span className="text-[var(--atax-theme-node-text)]">
                {lane.shardCount === 0 ? 'None' : `${lane.adapterSupportedCount}/${lane.shardCount} Live`}
              </span>
              <span>Capacity:</span>
              <span className="text-[var(--atax-theme-node-text)]">
                {formatBytesShort(lane.capacityAvailableBytes)} / {formatBytesShort(lane.capacityTotalBytes)}
                {lane.utilizationPercent !== null ? ` (${lane.utilizationPercent}%)` : ''}
              </span>
              <span>Last Verified:</span>
              <span className="text-[var(--atax-theme-node-text)]">{formatTimeShort(lane.lastVerifiedAt)}</span>
              <span>Pending / Failed:</span>
              <span className="text-[var(--atax-theme-node-text)]">
                {lane.pendingReplicationCount} pending · {lane.failedOperationsCount} failed
              </span>
              <span>Failure Domains:</span>
              <span className="text-[var(--atax-theme-node-text)] truncate">
                {lane.failureDomains.length > 0 ? lane.failureDomains.join(', ') : 'None'}
              </span>
            </div>

            {lane.shards.length > 0 ? (
              <div className="flex flex-col gap-1 pt-1 border-t border-[var(--atax-theme-node-border)]">
                {lane.shards.map((s) => (
                  <div key={s.shardId} className="text-[10px] font-mono flex items-center justify-between gap-2">
                    <span className="truncate text-[var(--atax-theme-node-text)]">
                      {s.provider} ({s.accountAlias || s.workerId || 'local'}) · {s.targetNamespace}
                    </span>
                    <span className="uppercase text-[var(--atax-theme-text-muted)]">{s.category}</span>
                  </div>
                ))}
              </div>
            ) : (
              <div className="text-[10px] font-mono text-[var(--atax-theme-text-muted)] pt-1 border-t border-[var(--atax-theme-node-border)]">
                No shards assigned to this lane yet.
              </div>
            )}

            {lane.laneRole === 'mirror' && (
              <div className="pt-1 flex justify-end">
                <button
                  type="button"
                  disabled={busyAction !== null || lane.shardCount === 0}
                  onClick={() => runAction(`Backfill ${lane.label}`, '/api/hydra/backfill', { laneKey: lane.laneKey })}
                  className="px-2 py-0.5 text-[10px] font-mono border border-[var(--atax-theme-node-border)] rounded-xs hover:border-[var(--atax-theme-accent)] disabled:opacity-40"
                >
                  Backfill {lane.label}
                </button>
              </div>
            )}
          </div>
        ))}
      </div>

      {unusableAccounts.length > 0 && (
        <div
          data-testid="hydra-unusable-accounts"
          className="border border-amber-500/30 bg-amber-500/5 rounded-sm p-3 flex flex-col gap-2"
        >
          <div className="text-xs font-mono font-bold uppercase text-amber-300 flex items-center gap-1.5">
            <AlertTriangle className="w-3.5 h-3.5" />
            Connected Accounts Not Yet Active as Shards ({unusableAccounts.length})
          </div>
          <div className="flex flex-col gap-2">
            {unusableAccounts.map((acc) => (
              <div
                key={`${acc.provider}:${acc.accountAlias}`}
                className="text-xs font-mono flex flex-wrap items-center justify-between gap-2 border-t border-amber-500/20 pt-2"
              >
                <div className="flex flex-col gap-0.5">
                  <div className="text-[var(--atax-theme-node-text)]">
                    {acc.label} <span className="text-amber-300">[{acc.reasonCode}]</span>
                  </div>
                  <div className="text-[11px] text-[var(--atax-theme-text-muted)]">{acc.reasonDetail}</div>
                </div>
                {acc.status === 'awaiting_selection' && acc.discoveredResources.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {acc.discoveredResources.map((res) => (
                      <button
                        key={res.resourceId}
                        type="button"
                        disabled={busyAction !== null}
                        onClick={() =>
                          runAction(`Select ${res.targetNamespace}`, '/api/hydra/onboarding/select-resource', {
                            provider: acc.provider,
                            accountAlias: acc.accountAlias,
                            targetNamespace: res.targetNamespace,
                          })
                        }
                        className="px-2 py-0.5 text-[10px] font-mono border border-emerald-500/40 text-emerald-300 bg-emerald-500/10 rounded-xs hover:bg-emerald-500/20 inline-flex items-center gap-1"
                      >
                        <CheckCircle2 className="w-3 h-3" />
                        Use {res.targetNamespace}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {(twoPlaneHealth || intraDriveSummary || inventorySummary || schedulerState) && (
        <div
          data-testid="hydra-two-plane-inventory-panel"
          className="grid grid-cols-1 lg:grid-cols-3 gap-3 border-t border-[var(--atax-theme-node-border)] pt-3"
        >
          {/* Two-Plane Coverage & Intra-Drive Backup */}
          <div className="border border-[var(--atax-theme-node-border)] rounded-sm p-3 flex flex-col gap-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-mono font-bold uppercase text-[var(--atax-theme-node-text)]">
                Intra-Drive Cross-Class Plane
              </span>
              <span
                className={`px-1.5 py-0.5 text-[10px] font-mono uppercase rounded-xs border ${
                  twoPlaneHealth?.intraDrive.status === 'healthy'
                    ? 'border-emerald-500/40 text-emerald-300 bg-emerald-500/10'
                    : twoPlaneHealth?.intraDrive.status === 'degraded'
                      ? 'border-rose-500/40 text-rose-300 bg-rose-500/10'
                      : 'border-amber-500/40 text-amber-300 bg-amber-500/10'
                }`}
              >
                {twoPlaneHealth?.intraDrive.status || 'not_applicable'}
              </span>
            </div>
            <div className="text-[11px] font-mono text-[var(--atax-theme-text-muted)] space-y-0.5">
              <div>
                Eligible: {intraDriveSummary?.eligibleCount ?? 0} · Verified: {intraDriveSummary?.verifiedCount ?? 0}
              </div>
              <div>
                Pending Destination: {intraDriveSummary?.pendingDestinationCount ?? 0} · Failed: {intraDriveSummary?.failedCount ?? 0}
              </div>
              {twoPlaneHealth && (
                <div>
                  Inter-Drive: {twoPlaneHealth.interDrive.verifiedAssets}/{twoPlaneHealth.interDrive.totalAssets} verified ({twoPlaneHealth.interDrive.status})
                </div>
              )}
            </div>
            {twoPlaneHealth && twoPlaneHealth.blockers.length > 0 && (
              <ul className="text-[10px] font-mono text-amber-300 list-disc pl-4 space-y-0.5">
                {twoPlaneHealth.blockers.slice(0, 3).map((b, i) => (
                  <li key={i}>{b}</li>
                ))}
              </ul>
            )}
            <div className="flex flex-wrap gap-1.5 pt-1">
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() => runAction('Preview Intra-Drive', '/api/hydra/intra-drive/run', { dryRun: true, maxBatchSize: 25 })}
                className="px-2 py-0.5 text-[10px] font-mono border border-[var(--atax-theme-node-border)] rounded-xs hover:border-[var(--atax-theme-accent)] disabled:opacity-40"
              >
                Dry-Run Intra-Drive
              </button>
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() => runAction('Run Intra-Drive Backup', '/api/hydra/intra-drive/run', { dryRun: false, maxBatchSize: 25 })}
                className="px-2 py-0.5 text-[10px] font-mono border border-sky-500/40 text-sky-300 bg-sky-500/10 rounded-xs hover:bg-sky-500/20 disabled:opacity-40"
              >
                Run Intra-Drive
              </button>
            </div>
          </div>

          {/* Account-Wide Discovered Resources */}
          <div className="border border-[var(--atax-theme-node-border)] rounded-sm p-3 flex flex-col gap-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-mono font-bold uppercase text-[var(--atax-theme-node-text)]">
                Account-Wide Inventory
              </span>
              <span className="text-[10px] font-mono text-[var(--atax-theme-text-muted)]">
                {inventorySummary?.activeResources ?? 0}/{inventorySummary?.totalResources ?? 0} active
              </span>
            </div>
            {inventorySummary && inventorySummary.resources.length > 0 ? (
              <div className="flex flex-col gap-1 max-h-28 overflow-y-auto">
                {inventorySummary.resources.slice(0, 8).map((r) => (
                  <div key={r.resourceRecordId} className="text-[10px] font-mono flex items-center justify-between gap-2">
                    <span className="truncate text-[var(--atax-theme-node-text)]">
                      {r.provider} · {r.resourceName} ({r.resourceKind})
                    </span>
                    <span
                      className={
                        r.status === 'active' || r.status === 'renamed'
                          ? 'text-emerald-300 uppercase'
                          : 'text-amber-300 uppercase'
                      }
                    >
                      {r.status}
                    </span>
                  </div>
                ))}
              </div>
            ) : (
              <div className="text-[11px] font-mono text-[var(--atax-theme-text-muted)]">
                No account-wide provider resources inventoried yet.
              </div>
            )}
          </div>

          {/* Durable Scheduler Checkpoint */}
          <div className="border border-[var(--atax-theme-node-border)] rounded-sm p-3 flex flex-col gap-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-mono font-bold uppercase text-[var(--atax-theme-node-text)]">
                Durable Scheduler
              </span>
              <span className="text-[10px] font-mono uppercase text-[var(--atax-theme-text-muted)]">
                {schedulerState?.activeStage || 'idle'}
              </span>
            </div>
            <div className="text-[11px] font-mono text-[var(--atax-theme-text-muted)] space-y-0.5">
              <div>Mode: {schedulerState?.scheduleMode || 'daily'} · Cycles: {schedulerState?.cycleCount ?? 0}</div>
              <div>Last Run: {formatTimeShort(schedulerState?.lastRunCompletedAt)}</div>
              <div>Next Due: {formatTimeShort(schedulerState?.nextDueAt)}</div>
              {schedulerState?.lastErrorMessage && (
                <div className="text-rose-300 truncate">Error: {schedulerState.lastErrorMessage}</div>
              )}
            </div>
          </div>
        </div>
      )}
    </section>
  );
};
