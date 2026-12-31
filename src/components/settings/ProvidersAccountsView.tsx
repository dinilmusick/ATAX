import React, { useMemo, useState } from 'react';
import {
  Check,
  CheckCircle2,
  ExternalLink,
  Eye,
  EyeOff,
  Info,
  KeyRound,
  Power,
  RefreshCw,
  RotateCw,
  Trash2,
  X,
} from 'lucide-react';
import {
  CAPABILITY_LABELS,
  PROVIDER_CATALOG,
  type ProviderCatalogEntry,
} from '../../libraries/providerCatalog';
import type { ProviderAccountSummary, ProviderTestResult } from '../../types/substrate';
import { StatusLed } from '../StatusLed';
import { Button } from '../ui/Button';
import { SelectInput, TextInput } from '../ui/Surface';

const CAPABILITY_FILTERS = [
  { id: 'all', label: 'All Capabilities' },
  { id: 'repository', label: 'Repository' },
  { id: 'backup_mirror', label: 'Backup / Mirror' },
  { id: 'ci_cd', label: 'CI / CD' },
  { id: 'compute', label: 'Compute' },
  { id: 'deploy', label: 'Deploy' },
  { id: 'containers', label: 'Containers' },
  { id: 'cloud_shell', label: 'Cloud Shell' },
  { id: 'storage', label: 'Storage' },
  { id: 'inference', label: 'AI Inference' },
];

interface ProvidersAccountsViewProps {
  authenticated: boolean;
  accounts: ProviderAccountSummary[];
  loadingAccounts: boolean;
  busyKey: string | null;
  testResults: Record<string, ProviderTestResult>;
  onInspectProvider: (entry: ProviderCatalogEntry, account?: ProviderAccountSummary | null) => void;
  onSaveAccount: (input: {
    provider: string;
    alias: string;
    accountId: string | null;
    credential: string;
    metadata: Record<string, unknown>;
  }) => Promise<void>;
  onTestAccount: (account: ProviderAccountSummary) => Promise<void>;
  onRefreshUsage: (account: ProviderAccountSummary) => Promise<void>;
  onToggleAccount: (account: ProviderAccountSummary) => Promise<void>;
  onDeleteAccount: (account: ProviderAccountSummary) => Promise<void>;
}

function defaultMetadataFor(entry: ProviderCatalogEntry): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const field of entry.metadataFields || []) {
    if (field.defaultValue !== undefined) {
      out[field.key] = field.defaultValue;
    }
  }
  return out;
}

export function ProvidersAccountsView({
  authenticated,
  accounts,
  loadingAccounts,
  busyKey,
  testResults,
  onInspectProvider,
  onSaveAccount,
  onTestAccount,
  onRefreshUsage,
  onToggleAccount,
  onDeleteAccount,
}: ProvidersAccountsViewProps) {
  const [capabilityFilter, setCapabilityFilter] = useState<string>('all');
  const [selectedProviderId, setSelectedProviderId] = useState<string>('github');
  const [aliasInput, setAliasInput] = useState('PRIMARY');
  const [accountIdInput, setAccountIdInput] = useState('');
  const [credentialInput, setCredentialInput] = useState('');
  const [showCredential, setShowCredential] = useState(false);
  const [metadataInput, setMetadataInput] = useState<Record<string, unknown>>({});
  const [visibleSecretFields, setVisibleSecretFields] = useState<Record<string, boolean>>({});
  const [saving, setSaving] = useState(false);
  const [retestingKey, setRetestingKey] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ kind: 'success' | 'error'; message: string } | null>(null);
  const [confirmDeleteKey, setConfirmDeleteKey] = useState<string | null>(null);

  const handleRetestInferenceKey = async (acct: ProviderAccountSummary) => {
    const key = `${acct.provider}:${acct.alias}`;
    setRetestingKey(key);
    setFeedback(null);
    try {
      const res = await fetch('/api/substrate/intelligence-models/readiness-test', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ providerId: acct.provider, alias: acct.alias }),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok) throw new Error(body?.error || `HTTP ${res.status}`);
      const ready = Number(body?.readyCount ?? 0);
      const total = Number(body?.totalTested ?? 0);
      setFeedback({
        kind: ready > 0 ? 'success' : 'error',
        message:
          ready > 0
            ? `${acct.provider} / ${acct.alias} verified working (${ready}/${total} models ready).`
            : `${acct.provider} / ${acct.alias} tagged not_working (0/${total} models responded).`,
      });
      await onRefreshUsage(acct);
    } catch (err) {
      setFeedback({
        kind: 'error',
        message: err instanceof Error ? err.message : 'Unable to retest inference key.',
      });
    } finally {
      setRetestingKey(null);
    }
  };

  const filteredCatalog = useMemo(() => {
    if (capabilityFilter === 'all') return PROVIDER_CATALOG;
    return PROVIDER_CATALOG.filter((p) => p.capabilities.includes(capabilityFilter));
  }, [capabilityFilter]);

  const activeEntry = useMemo(
    () =>
      filteredCatalog.find((p) => p.id === selectedProviderId) ||
      PROVIDER_CATALOG.find((p) => p.id === selectedProviderId) ||
      filteredCatalog[0] ||
      PROVIDER_CATALOG[0],
    [filteredCatalog, selectedProviderId]
  );

  const selectProvider = (id: string) => {
    setSelectedProviderId(id);
    const entry = PROVIDER_CATALOG.find((p) => p.id === id);
    setMetadataInput(entry ? defaultMetadataFor(entry) : {});
    setFeedback(null);
  };

  const filteredAccounts = useMemo(() => {
    if (capabilityFilter === 'all') return accounts;
    return accounts.filter((a) => Boolean(a.capabilities?.[capabilityFilter]));
  }, [accounts, capabilityFilter]);

  const handleSave = async (event: React.FormEvent) => {
    event.preventDefault();
    setFeedback(null);
    const alias = aliasInput.trim().toUpperCase();
    if (!/^[A-Z][A-Z0-9_]{0,47}$/.test(alias)) {
      setFeedback({
        kind: 'error',
        message: 'Alias must start with A-Z and use 1-48 uppercase letters, digits, or underscores.',
      });
      return;
    }
    if (credentialInput.trim().length < 16) {
      setFeedback({ kind: 'error', message: 'Credential must be at least 16 characters.' });
      return;
    }
    setSaving(true);
    try {
      await onSaveAccount({
        provider: activeEntry.id,
        alias,
        accountId: accountIdInput.trim() || null,
        credential: credentialInput.trim(),
        metadata: { ...defaultMetadataFor(activeEntry), ...metadataInput },
      });
      setCredentialInput('');
      setShowCredential(false);
      setFeedback({ kind: 'success', message: `Saved ${activeEntry.label} / ${alias} in Vault.` });
    } catch (err) {
      setFeedback({
        kind: 'error',
        message: err instanceof Error ? err.message : 'Unable to save provider credential.',
      });
    } finally {
      setSaving(false);
    }
  };

  const startRotate = (acct: ProviderAccountSummary) => {
    setSelectedProviderId(acct.provider);
    setAliasInput(acct.alias);
    setAccountIdInput(acct.accountId || '');
    setMetadataInput(acct.metadata || {});
    setCredentialInput('');
    setFeedback({
      kind: 'success',
      message: `Enter replacement credential for ${acct.provider} / ${acct.alias} to rotate cleanly.`,
    });
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-1.5" role="tablist" aria-label="Filter providers by capability">
        {CAPABILITY_FILTERS.map((f) => {
          const count =
            f.id === 'all'
              ? PROVIDER_CATALOG.length
              : PROVIDER_CATALOG.filter((p) => p.capabilities.includes(f.id)).length;
          const active = capabilityFilter === f.id;
          return (
            <Button
              key={f.id}
              variant="tab"
              size="sm"
              themeSurface={false}
              active={active}
              role="tab"
              aria-selected={active}
              onClick={() => setCapabilityFilter(f.id)}
              className={`font-sans text-xs rounded-sm whitespace-nowrap tabular-nums ${
                active
                  ? 'border-[var(--atax-theme-accent)] bg-[var(--atax-theme-accent-soft)] text-[var(--atax-theme-text)]'
                  : 'border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel)] text-[var(--atax-theme-text-muted)] hover:text-[var(--atax-theme-text)]'
              }`}
            >
              {f.label} <span className="text-[var(--atax-theme-text-muted)] ml-1">{count}</span>
            </Button>
          );
        })}
      </div>

      <section className="border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel)] rounded-sm overflow-hidden">
        <div className="px-4 py-3 border-b border-[var(--atax-theme-node-border)] flex flex-wrap items-center justify-between gap-2 bg-[var(--atax-theme-canvas-panel-strong)]">
          <h2 className="text-sm font-semibold text-[var(--atax-theme-text)]">
            Provider &amp; Capability Catalog
          </h2>
          <span className="text-[11px] font-mono text-[var(--atax-theme-text-muted)] tabular-nums">
            {filteredCatalog.length}
          </span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-px bg-[var(--atax-theme-grid)]">
          {filteredCatalog.map((entry) => {
            const count = accounts.filter((a) => a.provider === entry.id).length;
            const selected = activeEntry.id === entry.id;
            return (
              <div
                key={entry.id}
                className={`p-3 flex flex-col justify-between gap-2 transition-colors ${
                  selected ? 'bg-[var(--atax-theme-accent-soft)]' : 'bg-[var(--atax-theme-canvas)] hover:bg-[var(--atax-theme-canvas-panel-strong)]'
                }`}
              >
                <div>
                  <div className="flex items-start justify-between gap-2">
                    <Button
                      variant="ghost"
                      size="none"
                      themeSurface={false}
                      onClick={() => selectProvider(entry.id)}
                      className="text-left text-xs font-semibold text-[var(--atax-theme-text)] hover:text-[var(--atax-theme-accent)] hover:bg-transparent justify-start"
                    >
                      {entry.label}
                    </Button>
                    <Button
                      variant="ghost"
                      size="iconXs"
                      themeSurface={false}
                      aria-label={`Inspect ${entry.label} spec`}
                      onClick={() => onInspectProvider(entry)}
                      className="text-[var(--atax-theme-text-muted)] hover:text-[var(--atax-theme-accent)] hover:bg-transparent shrink-0"
                    >
                      <Info className="w-3.5 h-3.5" />
                    </Button>
                  </div>
                  <div className="mt-1 text-[11px] font-mono text-[var(--atax-theme-text-muted)] truncate">
                    {entry.capabilities.join(' · ')}
                  </div>
                </div>
                <div className="flex items-center justify-between gap-2 text-[11px] font-mono pt-1 border-t border-[var(--atax-theme-grid)]">
                  <span className="text-[var(--atax-theme-text-muted)] truncate">{entry.quotaUnit}</span>
                  <span className={count > 0 ? 'text-emerald-300 tabular-nums' : 'text-[var(--atax-theme-text-muted)] tabular-nums'}>
                    {authenticated ? `${count} acct` : entry.category}
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {authenticated ? (
        <>
          <section className="border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel)] p-4 rounded-sm">
            <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[var(--atax-theme-grid)] pb-3">
              <div>
                <h2 className="text-sm font-semibold text-[var(--atax-theme-text)]">
                  {activeEntry.label} Account
                </h2>
              </div>
              <Button
                variant="secondary"
                size="iconSm"
                themeSurface={false}
                aria-label="Inspect provider specification"
                title="Inspect Spec"
                onClick={() => onInspectProvider(activeEntry)}
                className="border-[var(--atax-theme-node-border)] bg-transparent text-[var(--atax-theme-text)] hover:border-[var(--atax-theme-accent)] shrink-0"
              >
                <Info className="w-3.5 h-3.5 text-[var(--atax-theme-accent)]" />
              </Button>
            </div>

            <form onSubmit={handleSave} className="mt-3.5 grid md:grid-cols-3 gap-3">
              <label className="text-xs text-[var(--atax-theme-text-muted)]">
                Account Alias
                <TextInput
                  value={aliasInput}
                  onChange={(e) => setAliasInput(e.target.value)}
                  placeholder="PRIMARY"
                  className="mt-1 w-full border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas)] text-[var(--atax-theme-text)] font-mono"
                />
              </label>

              <label className="text-xs text-[var(--atax-theme-text-muted)]">
                {activeEntry.accountIdLabel || 'Account / Org ID (optional)'}
                <TextInput
                  value={accountIdInput}
                  onChange={(e) => setAccountIdInput(e.target.value)}
                  placeholder={activeEntry.accountIdPlaceholder || 'optional-id'}
                  className="mt-1 w-full border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas)] text-[var(--atax-theme-text)] font-mono"
                />
              </label>

              <div className="text-xs text-[var(--atax-theme-text-muted)]">
                <label>
                  {activeEntry.tokenLabel || 'Credential'}
                  <div className="relative mt-1">
                    <TextInput
                      type={showCredential ? 'text' : 'password'}
                      autoComplete="new-password"
                      value={credentialInput}
                      onChange={(e) => setCredentialInput(e.target.value)}
                      placeholder={activeEntry.tokenPlaceholder}
                      className="w-full pr-9 border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas)] text-[var(--atax-theme-text)] font-mono"
                    />
                    <Button
                      variant="ghost"
                      size="iconXs"
                      themeSurface={false}
                      aria-label="Toggle credential visibility"
                      onClick={() => setShowCredential((v) => !v)}
                      className="absolute right-2 top-2 text-[var(--atax-theme-text-muted)] hover:text-[var(--atax-theme-text)] hover:bg-transparent"
                    >
                      {showCredential ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </Button>
                  </div>
                </label>
                <a
                  href={activeEntry.apiKeyUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="mt-1.5 inline-flex items-center gap-1 text-[11px] text-[var(--atax-theme-accent)] hover:underline"
                >
                  {activeEntry.apiKeyLinkLabel}
                  <ExternalLink className="w-3 h-3" />
                </a>
              </div>

              {(activeEntry.metadataFields || []).map((field) => {
                const rawVal = metadataInput[field.key] ?? field.defaultValue ?? '';
                if (field.type === 'password') {
                  const isVisible = Boolean(visibleSecretFields[field.key]);
                  return (
                    <div key={field.key} className="text-xs text-[var(--atax-theme-text-muted)]">
                      <label>
                        {field.label}
                        <div className="relative mt-1">
                          <TextInput
                            type={isVisible ? 'text' : 'password'}
                            autoComplete="new-password"
                            value={String(rawVal)}
                            onChange={(e) =>
                              setMetadataInput((prev) => ({ ...prev, [field.key]: e.target.value }))
                            }
                            placeholder={field.placeholder}
                            className="w-full pr-9 border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas)] text-[var(--atax-theme-text)] font-mono"
                          />
                          <Button
                            variant="ghost"
                            size="iconXs"
                            themeSurface={false}
                            aria-label={`Toggle ${field.label} visibility`}
                            onClick={() =>
                              setVisibleSecretFields((prev) => ({
                                ...prev,
                                [field.key]: !prev[field.key],
                              }))
                            }
                            className="absolute right-2 top-2 text-[var(--atax-theme-text-muted)] hover:text-[var(--atax-theme-text)] hover:bg-transparent"
                          >
                            {isVisible ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                          </Button>
                        </div>
                      </label>
                    </div>
                  );
                }
                if (field.type === 'boolean') {
                  return (
                    <label
                      key={field.key}
                      className="flex items-center gap-2 text-xs text-[var(--atax-theme-text)] border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas)] px-3 py-2 rounded-sm"
                    >
                      <input
                        type="checkbox"
                        checked={Boolean(rawVal)}
                        onChange={(e) =>
                          setMetadataInput((prev) => ({ ...prev, [field.key]: e.target.checked }))
                        }
                      />
                      <span>{field.label}</span>
                    </label>
                  );
                }
                if (field.type === 'select' && field.options) {
                  return (
                    <label key={field.key} className="text-xs text-[var(--atax-theme-text-muted)]">
                      {field.label}
                      <SelectInput
                        value={String(rawVal)}
                        onChange={(e) =>
                          setMetadataInput((prev) => ({ ...prev, [field.key]: e.target.value }))
                        }
                        className="mt-1 w-full border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas)] text-[var(--atax-theme-text)]"
                      >
                        {field.options.map((opt) => (
                          <option key={opt} value={opt}>
                            {opt}
                          </option>
                        ))}
                      </SelectInput>
                    </label>
                  );
                }
                return (
                  <label key={field.key} className="text-xs text-[var(--atax-theme-text-muted)]">
                    {field.label}
                    <TextInput
                      value={String(rawVal)}
                      onChange={(e) =>
                        setMetadataInput((prev) => ({ ...prev, [field.key]: e.target.value }))
                      }
                      placeholder={field.placeholder}
                      className="mt-1 w-full border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas)] text-[var(--atax-theme-text)] font-mono"
                    />
                  </label>
                );
              })}

              <div className="md:col-span-3 flex flex-wrap items-center gap-2 pt-1">
                <Button
                  type="submit"
                  variant="primary"
                  size="lg"
                  disabled={saving}
                  className="bg-[var(--atax-theme-accent)] border-transparent text-white font-medium"
                >
                  <KeyRound className="w-3.5 h-3.5" />
                  {saving ? 'Saving...' : 'Save / Rotate Account'}
                </Button>
              </div>
            </form>

            {feedback && (
              <div
                className={`mt-3 text-xs ${feedback.kind === 'success' ? 'text-emerald-300' : 'text-red-300'}`}
              >
                {feedback.message}
              </div>
            )}
          </section>

          <section className="border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel)] p-4 rounded-sm space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="text-[11px] font-mono uppercase tracking-wider text-[var(--atax-theme-text-muted)]">
                Registered Accounts ({filteredAccounts.length})
              </div>
              {loadingAccounts && <RefreshCw className="w-3.5 h-3.5 animate-spin text-[var(--atax-theme-text-muted)]" />}
            </div>

            {filteredAccounts.length === 0 && !loadingAccounts ? (
              <div className="text-xs text-[var(--atax-theme-text-muted)] py-2">
                No accounts configured matching this capability filter yet.
              </div>
            ) : (
              <div className="space-y-2.5">
                {filteredAccounts.map((acct) => {
                  const key = `${acct.provider}:${acct.alias}`;
                  const entry = PROVIDER_CATALOG.find((p) => p.id === acct.provider);
                  const caps = Object.keys(acct.capabilities || {});
                  const testRes = testResults[key];
                  const primaryCap = caps[0];
                  const primaryWeight = primaryCap ? acct.capabilityWeights?.[primaryCap] : undefined;
                  const primarySnap = primaryCap ? acct.usageSnapshots?.[primaryCap] : undefined;
                  const inferenceSnap = acct.usageSnapshots?.inference;
                  const isInferenceAccount = Boolean(acct.capabilities?.inference);
                  const isNotWorking = inferenceSnap?.health_state === 'not_working';

                  return (
                    <div
                      key={key}
                      className="border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas)] rounded-sm p-3.5 space-y-2"
                    >
                      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2 text-xs">
                            <span className="font-semibold text-[var(--atax-theme-text)]">
                              {entry?.label || acct.provider}
                            </span>
                            <span className="font-mono text-[var(--atax-theme-accent)]">{acct.alias}</span>
                            {acct.verifiedIdentity && (
                              <span className="font-mono text-[11px] text-[var(--atax-theme-text-muted)]">
                                {acct.verifiedIdentity}
                              </span>
                            )}
                            <StatusLed status={!acct.enabled || isNotWorking ? 'blocked' : 'active'} size="sm" />
                            {isNotWorking && (
                              <span className="rounded-sm border border-red-500/60 bg-red-500/15 px-1.5 py-0.5 text-[10px] font-mono uppercase text-red-300">
                                Not Working
                              </span>
                            )}
                          </div>

                          <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-[var(--atax-theme-text-muted)] font-mono">
                            <span>
                              caps: {caps.map((c) => CAPABILITY_LABELS[c] || c).join(', ') || 'none'}
                            </span>
                            {primarySnap && (
                              <span className="tabular-nums">
                                quota:{' '}
                                {primarySnap.quota_remaining !== null
                                  ? `${primarySnap.quota_remaining}${
                                      primarySnap.quota_total !== null ? `/${primarySnap.quota_total}` : ''
                                    } ${primarySnap.unit}`
                                  : `${primarySnap.confidence} (${primarySnap.unit})`}
                              </span>
                            )}
                            {primaryWeight && (
                              <span className="tabular-nums text-[var(--atax-theme-text)]">
                                w={primaryWeight.weight}
                              </span>
                            )}
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                          {entry && (
                            <Button
                              variant="secondary"
                              size="iconSm"
                              themeSurface={false}
                              aria-label="Inspect account"
                              title="Inspect"
                              onClick={() => onInspectProvider(entry, acct)}
                              className="border-[var(--atax-theme-node-border)] bg-transparent text-[var(--atax-theme-text)]"
                            >
                              <Info className="w-3.5 h-3.5" />
                            </Button>
                          )}
                          <Button
                            variant="secondary"
                            size="iconSm"
                            themeSurface={false}
                            aria-label="Probe account"
                            title="Probe"
                            disabled={busyKey === key}
                            onClick={() => void onTestAccount(acct)}
                            className="border-[var(--atax-theme-node-border)] bg-transparent text-[var(--atax-theme-text)]"
                          >
                            <CheckCircle2 className="w-3.5 h-3.5" />
                          </Button>
                          {isInferenceAccount && (
                            <Button
                              variant="secondary"
                              size="sm"
                              themeSurface={false}
                              aria-label="Retest inference models for this key"
                              title="Run model readiness test on this key"
                              disabled={busyKey === key || retestingKey === key}
                              onClick={() => void handleRetestInferenceKey(acct)}
                              className="border-[var(--atax-theme-node-border)] bg-transparent text-[var(--atax-theme-text)] text-[11px] font-mono px-2"
                            >
                              {retestingKey === key ? 'Testing…' : isNotWorking ? 'Retest Key' : 'Test Models'}
                            </Button>
                          )}
                          <Button
                            variant="secondary"
                            size="iconSm"
                            themeSurface={false}
                            aria-label="Refresh usage"
                            title="Usage"
                            disabled={busyKey === key}
                            onClick={() => void onRefreshUsage(acct)}
                            className="border-[var(--atax-theme-node-border)] bg-transparent text-[var(--atax-theme-text)]"
                          >
                            <RefreshCw className="w-3.5 h-3.5" />
                          </Button>
                          <Button
                            variant="secondary"
                            size="iconSm"
                            themeSurface={false}
                            aria-label="Rotate credential"
                            title="Rotate"
                            disabled={busyKey === key}
                            onClick={() => startRotate(acct)}
                            className="border-[var(--atax-theme-node-border)] bg-transparent text-[var(--atax-theme-text)]"
                          >
                            <RotateCw className="w-3.5 h-3.5" />
                          </Button>
                          <Button
                            variant="secondary"
                            size="iconSm"
                            themeSurface={false}
                            aria-label={acct.enabled ? 'Disable account' : 'Enable account'}
                            title={acct.enabled ? 'Disable' : 'Enable'}
                            disabled={busyKey === key}
                            onClick={() => void onToggleAccount(acct)}
                            className="border-[var(--atax-theme-node-border)] bg-transparent text-[var(--atax-theme-text)]"
                          >
                            <Power className="w-3.5 h-3.5" />
                          </Button>
                          {confirmDeleteKey === key ? (
                            <>
                              <Button
                                variant="danger"
                                size="iconSm"
                                themeSurface={false}
                                aria-label="Confirm revoke"
                                title="Confirm"
                                onClick={() => {
                                  setConfirmDeleteKey(null);
                                  void onDeleteAccount(acct);
                                }}
                                className="border-red-500/70 bg-transparent text-red-300 hover:bg-transparent"
                              >
                                <Check className="w-3.5 h-3.5" />
                              </Button>
                              <Button
                                variant="ghost"
                                size="iconSm"
                                themeSurface={false}
                                aria-label="Cancel revoke"
                                title="Cancel"
                                onClick={() => setConfirmDeleteKey(null)}
                                className="border-[var(--atax-theme-node-border)] text-[var(--atax-theme-text-muted)]"
                              >
                                <X className="w-3.5 h-3.5" />
                              </Button>
                            </>
                          ) : (
                            <Button
                              variant="danger"
                              size="iconSm"
                              themeSurface={false}
                              aria-label="Revoke account"
                              title="Revoke"
                              disabled={busyKey === key}
                              onClick={() => setConfirmDeleteKey(key)}
                              className="border-[var(--atax-theme-node-border)] bg-transparent text-red-300 hover:bg-transparent"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </Button>
                          )}
                        </div>
                      </div>

                      {isNotWorking && inferenceSnap?.note && (
                        <div className="text-[11px] text-red-300">
                          {inferenceSnap.note}
                        </div>
                      )}
                      {(testRes || acct.lastProbeSummary) && (
                        <div
                          className={`text-[11px] ${
                            (testRes ? testRes.ok : acct.lastProbeOk)
                              ? 'text-emerald-300'
                              : 'text-red-300'
                          }`}
                        >
                          {testRes
                            ? `${testRes.summary} · HTTP ${testRes.statusCode}`
                            : `${acct.lastProbeSummary}${
                                acct.lastProbeStatus ? ` · HTTP ${acct.lastProbeStatus}` : ''
                              }`}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </>
      ) : (
        <div className="border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel)] p-4 rounded-sm text-xs text-[var(--atax-theme-text-muted)]">
          Sign in to register accounts, probe identities, and inspect live quota balances.
        </div>
      )}
    </div>
  );
}
