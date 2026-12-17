import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Database, HardDrive, Loader2 } from 'lucide-react';
import type { ComputeEnvironmentAccount } from '../types/substrate';
import { PROVIDER_CATALOG } from '../libraries/providerCatalog';
import { computeCloudAccountUsage, type ComputeTileUsage } from './ComputeEnvironmentsPanel';
import { matchServiceBrandFromText, ServiceBrandIcon } from './ServiceBrandIcon';

interface StorageSpacesPanelProps {
  refreshTick?: number;
  onLoadingChange?: (loading: boolean) => void;
}

export const BUCKET_STORAGE_PROVIDER_IDS = new Set([
  'cloudflare',
  'backblaze_b2',
  'tigris',
  'firebase',
  'supabase',
  'neon',
  'turso',
]);

const STORAGE_PROVIDER_DISPLAY_LABEL: Record<string, string> = {
  cloudflare: 'Cloudflare R2',
  backblaze_b2: 'Backblaze B2',
  tigris: 'Tigris Data',
  firebase: 'Firebase Storage',
  supabase: 'Supabase Database',
  neon: 'Neon Postgres',
  turso: 'Turso LibSQL',
};

const STORAGE_PROVIDER_SUBLABEL: Record<string, string> = {
  cloudflare: 'R2 Object Buckets (Hydra)',
  backblaze_b2: 'B2 S3 Buckets (Hydra)',
  tigris: 'Global S3 Buckets (Hydra)',
  firebase: 'Cloud Storage Buckets (Hydra)',
  supabase: 'Managed Database Shard (Hydra)',
  neon: 'Serverless Postgres Shard (Hydra)',
  turso: 'LibSQL Database Shard (Hydra)',
};

function usageBarColor(usage: ComputeTileUsage): string {
  if (usage.state === 'offline' || usage.state === 'unconnected' || usage.percent === null) {
    return 'bg-[#89776B]';
  }
  if (usage.percent >= 90) return 'bg-[#C83214]';
  if (usage.percent >= 75) return 'bg-[#E09F3E]';
  return 'bg-[#6CC48E]';
}

function StorageUsageBar({ usage, label }: { usage: ComputeTileUsage; label: string }) {
  const widthPct = usage.percent !== null ? usage.percent : 0;
  return (
    <div
      role="progressbar"
      aria-label={`${label} storage usage`}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={usage.percent !== null ? usage.percent : undefined}
      aria-valuetext={usage.percent !== null ? `${usage.percent}%` : usage.state}
      data-usage-state={usage.state}
      className="h-1.5 w-full bg-[var(--atax-theme-canvas)] border border-[var(--atax-theme-node-border)] overflow-hidden rounded-xs"
    >
      <div
        className={`h-full transition-all ${usageBarColor(usage)}`}
        style={{ width: `${widthPct}%` }}
      />
    </div>
  );
}

function StorageProviderIcon({ providerId }: { providerId: string }) {
  const matched = matchServiceBrandFromText(providerId);
  if (matched) {
    return <ServiceBrandIcon providerId={matched} className="w-6 h-6 shrink-0 text-[var(--atax-theme-node-text)]" />;
  }
  return <HardDrive className="w-6 h-6 shrink-0 text-[var(--atax-theme-accent)]" />;
}

export function StorageSpacesPanel({ refreshTick = 0, onLoadingChange }: StorageSpacesPanelProps) {
  const [accounts, setAccounts] = useState<ComputeEnvironmentAccount[]>([]);
  const [snapshotError, setSnapshotError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    onLoadingChange?.(true);
    try {
      const resp = await fetch('/api/substrate/compute-environments', { cache: 'no-store' });
      const payload = await resp.json();
      if (!resp.ok) {
        setAccounts([]);
        setSnapshotError(payload?.error || `Storage spaces query failed (HTTP ${resp.status})`);
      } else {
        const allAccounts: ComputeEnvironmentAccount[] = Array.isArray(payload?.accounts) ? payload.accounts : [];
        setAccounts(allAccounts.filter((acct) => BUCKET_STORAGE_PROVIDER_IDS.has(acct.provider)));
        setSnapshotError(null);
      }
    } catch {
      setAccounts([]);
      setSnapshotError('Storage spaces snapshot unavailable.');
    } finally {
      setLoading(false);
      onLoadingChange?.(false);
    }
  }, [onLoadingChange]);

  useEffect(() => {
    void load();
  }, [load, refreshTick]);

  const connectedProviderIds = useMemo(
    () => new Set(accounts.map((a) => a.provider)),
    [accounts]
  );

  const unconnectedStorageProviders = useMemo(
    () =>
      PROVIDER_CATALOG.filter(
        (p) => BUCKET_STORAGE_PROVIDER_IDS.has(p.id) && !connectedProviderIds.has(p.id)
      ),
    [connectedProviderIds]
  );

  const enabledAccounts = accounts.filter((a) => a.enabled);

  return (
    <section
      data-theme-surface="section"
      data-testid="storage-spaces-panel"
      className="border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel)] rounded-sm overflow-hidden"
    >
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 border-b border-[var(--atax-theme-node-border)]">
        <div>
          <h3 className="atax-text-h3 text-[var(--atax-theme-node-text)]">Storage Spaces</h3>
          <p className="atax-text-small font-mono text-[var(--atax-theme-text-muted)] mt-0.5">
            {enabledAccounts.length} connected bucket storage account{enabledAccounts.length === 1 ? '' : 's'} ·{' '}
            {unconnectedStorageProviders.length} available to connect (R2, B2, Tigris, Firebase)
          </p>
        </div>
        <div className="flex items-center gap-2.5">
          {loading && <Loader2 className="w-4 h-4 text-[var(--atax-theme-accent)] animate-spin" />}
          <Database className="w-4 h-4 text-[var(--atax-theme-accent)]" />
        </div>
      </div>

      <div className="p-3 space-y-3">
        {snapshotError && (
          <div role="alert" className="flex items-center gap-2 text-[11px] font-mono text-[#F2A28F]">
            <AlertTriangle className="w-3.5 h-3.5" /> {snapshotError}
          </div>
        )}

        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-2.5">
          {accounts.map((account) => {
            const key = `${account.provider}:${account.alias}`;
            const label = STORAGE_PROVIDER_DISPLAY_LABEL[account.provider] || account.providerLabel;
            const sublabel = account.alias || STORAGE_PROVIDER_SUBLABEL[account.provider] || 'Bucket Storage';
            const usage = computeCloudAccountUsage(account);
            return (
              <div
                key={key}
                data-testid={`storage-space-account-${key}`}
                className="h-[88px] rounded-sm border border-[var(--atax-theme-node-border)] hover:border-[var(--atax-theme-accent)] bg-[var(--atax-theme-canvas-panel-strong)] p-3 flex flex-col justify-between gap-2 transition-colors"
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <StorageProviderIcon providerId={account.provider} />
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-[var(--atax-theme-node-text)] truncate">
                      {label}
                    </div>
                    <div className="text-[10px] font-mono text-[var(--atax-theme-text-muted)] truncate">
                      {sublabel}
                    </div>
                  </div>
                </div>
                <StorageUsageBar usage={usage} label={label} />
              </div>
            );
          })}

          {unconnectedStorageProviders.map((entry) => {
            const label = STORAGE_PROVIDER_DISPLAY_LABEL[entry.id] || entry.label;
            const sublabel = STORAGE_PROVIDER_SUBLABEL[entry.id] || 'Connect in Settings';
            return (
              <div
                key={entry.id}
                data-testid={`unconnected-storage-provider-${entry.id}`}
                className="h-[88px] rounded-sm border border-dashed border-[var(--atax-theme-node-border)]/70 bg-[var(--atax-theme-canvas)] p-3 flex flex-col justify-between gap-2 opacity-75"
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <StorageProviderIcon providerId={entry.id} />
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-[var(--atax-theme-text-muted)] truncate">
                      {label}
                    </div>
                    <div className="text-[10px] font-mono text-[var(--atax-theme-text-muted)]/80 truncate">
                      {sublabel}
                    </div>
                  </div>
                </div>
                <StorageUsageBar usage={{ percent: null, state: 'unconnected' }} label={label} />
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}
