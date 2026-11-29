import React, { useMemo, useState } from 'react';
import {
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
} from 'lucide-react';
import {
  CAPABILITY_LABELS,
  PROVIDER_CATALOG,
  type ProviderCatalogEntry,
} from '../../libraries/providerCatalog';
import type { ProviderAccountSummary, ProviderTestResult } from '../../types/substrate';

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
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: 'success' | 'error'; message: string } | null>(null);
  const [confirmDeleteKey, setConfirmDeleteKey] = useState<string | null>(null);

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
            <button
              key={f.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setCapabilityFilter(f.id)}
              className={`px-2.5 py-1.5 text-xs font-medium border rounded-sm whitespace-nowrap transition-colors tabular-nums ${
                active
                  ? 'border-[#DF6B3B] bg-[#291711] text-[#F7F3EC]'
                  : 'border-[#3F2E27] bg-[#1A110E] text-[#A89688] hover:text-[#F7F3EC]'
              }`}
            >
              {f.label} <span className="text-[#8F7B70] ml-1">{count}</span>
            </button>
          );
        })}
      </div>

      <section className="border border-[#3F2E27] bg-[#1A110E] rounded-sm overflow-hidden">
        <div className="px-4 py-3 border-b border-[#3F2E27] flex flex-wrap items-center justify-between gap-2 bg-[#211613]">
          <div>
            <h2 className="text-sm font-semibold text-[#F7F3EC]">
              Canonical Provider &amp; Capability Catalog
            </h2>
            <p className="text-[11px] text-[#A89688]">
              Select any provider to inspect capabilities, native quota units, and constraints—or register an account below.
            </p>
          </div>
          <span className="text-[11px] font-mono text-[#A89688] tabular-nums">
            {filteredCatalog.length} providers shown
          </span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-px bg-[#2E211C]">
          {filteredCatalog.map((entry) => {
            const count = accounts.filter((a) => a.provider === entry.id).length;
            const selected = activeEntry.id === entry.id;
            return (
              <div
                key={entry.id}
                className={`p-3 flex flex-col justify-between gap-2 transition-colors ${
                  selected ? 'bg-[#261712]' : 'bg-[#160E0C] hover:bg-[#1D120F]'
                }`}
              >
                <div>
                  <div className="flex items-start justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => selectProvider(entry.id)}
                      className="text-left text-xs font-semibold text-[#F7F3EC] hover:text-[#DF6B3B]"
                    >
                      {entry.label}
                    </button>
                    <button
                      type="button"
                      aria-label={`Inspect ${entry.label} spec`}
                      onClick={() => onInspectProvider(entry)}
                      className="p-1 text-[#8F7B70] hover:text-[#DF6B3B] rounded-sm shrink-0"
                    >
                      <Info className="w-3.5 h-3.5" />
                    </button>
                  </div>
                  <div className="mt-1 text-[11px] font-mono text-[#A89688] truncate">
                    {entry.capabilities.join(' · ')}
                  </div>
                </div>
                <div className="flex items-center justify-between gap-2 text-[11px] font-mono pt-1 border-t border-[#261B17]">
                  <span className="text-[#8F7B70] truncate">{entry.quotaUnit}</span>
                  <span className={count > 0 ? 'text-[#8CD48C] tabular-nums' : 'text-[#6A4E42] tabular-nums'}>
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
          <section className="border border-[#3F2E27] bg-[#1A110E] p-4 rounded-sm">
            <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[#2E211C] pb-3">
              <div>
                <h2 className="text-sm font-semibold text-[#F7F3EC]">
                  Register / Rotate {activeEntry.label} Account
                </h2>
                <p className="text-xs text-[#A89688] mt-0.5">{activeEntry.hint}</p>
              </div>
              <button
                type="button"
                onClick={() => onInspectProvider(activeEntry)}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs border border-[#4A362D] text-[#D8CFC2] hover:border-[#DF6B3B] rounded-sm shrink-0"
              >
                <Info className="w-3.5 h-3.5 text-[#DF6B3B]" />
                Inspect Spec
              </button>
            </div>

            <form onSubmit={handleSave} className="mt-3.5 grid md:grid-cols-3 gap-3">
              <label className="text-xs text-[#B9AA9D]">
                Account Alias
                <input
                  value={aliasInput}
                  onChange={(e) => setAliasInput(e.target.value)}
                  placeholder="PRIMARY"
                  className="mt-1 w-full px-3 py-2 border border-[#4A362D] bg-[#160E0C] text-[#F7F3EC] rounded-sm font-mono"
                />
              </label>

              <label className="text-xs text-[#B9AA9D]">
                {activeEntry.accountIdLabel || 'Account / Org ID (optional)'}
                <input
                  value={accountIdInput}
                  onChange={(e) => setAccountIdInput(e.target.value)}
                  placeholder={activeEntry.accountIdPlaceholder || 'optional-id'}
                  className="mt-1 w-full px-3 py-2 border border-[#4A362D] bg-[#160E0C] text-[#F7F3EC] rounded-sm font-mono"
                />
              </label>

              <div className="text-xs text-[#B9AA9D]">
                <label>
                  Credential
                  <div className="relative mt-1">
                    <input
                      type={showCredential ? 'text' : 'password'}
                      autoComplete="new-password"
                      value={credentialInput}
                      onChange={(e) => setCredentialInput(e.target.value)}
                      placeholder={activeEntry.tokenPlaceholder}
                      className="w-full px-3 py-2 pr-9 border border-[#4A362D] bg-[#160E0C] text-[#F7F3EC] rounded-sm font-mono"
                    />
                    <button
                      type="button"
                      aria-label="Toggle credential visibility"
                      onClick={() => setShowCredential((v) => !v)}
                      className="absolute right-2.5 top-2.5 text-[#8F7B70] hover:text-[#F7F3EC]"
                    >
                      {showCredential ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                </label>
                <a
                  href={activeEntry.apiKeyUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="mt-1.5 inline-flex items-center gap-1 text-[11px] text-[#DF6B3B] hover:underline"
                >
                  {activeEntry.apiKeyLinkLabel}
                  <ExternalLink className="w-3 h-3" />
                </a>
              </div>

              {(activeEntry.metadataFields || []).map((field) => {
                const rawVal = metadataInput[field.key] ?? field.defaultValue ?? '';
                if (field.type === 'boolean') {
                  return (
                    <label
                      key={field.key}
                      className="flex items-center gap-2 text-xs text-[#D8CFC2] border border-[#3F2E27] bg-[#160E0C] px-3 py-2 rounded-sm"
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
                    <label key={field.key} className="text-xs text-[#B9AA9D]">
                      {field.label}
                      <select
                        value={String(rawVal)}
                        onChange={(e) =>
                          setMetadataInput((prev) => ({ ...prev, [field.key]: e.target.value }))
                        }
                        className="mt-1 w-full px-3 py-2 border border-[#4A362D] bg-[#160E0C] text-[#F7F3EC] rounded-sm"
                      >
                        {field.options.map((opt) => (
                          <option key={opt} value={opt}>
                            {opt}
                          </option>
                        ))}
                      </select>
                    </label>
                  );
                }
                return (
                  <label key={field.key} className="text-xs text-[#B9AA9D]">
                    {field.label}
                    <input
                      value={String(rawVal)}
                      onChange={(e) =>
                        setMetadataInput((prev) => ({ ...prev, [field.key]: e.target.value }))
                      }
                      placeholder={field.placeholder}
                      className="mt-1 w-full px-3 py-2 border border-[#4A362D] bg-[#160E0C] text-[#F7F3EC] rounded-sm font-mono"
                    />
                  </label>
                );
              })}

              <div className="md:col-span-3 flex flex-wrap items-center gap-2 pt-1">
                <button
                  type="submit"
                  disabled={saving}
                  className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium bg-[#C94A1B] text-white rounded-sm disabled:opacity-50"
                >
                  <KeyRound className="w-3.5 h-3.5" />
                  {saving ? 'Saving...' : 'Save / Rotate Account'}
                </button>
              </div>
            </form>

            {feedback && (
              <div
                className={`mt-3 text-xs ${feedback.kind === 'success' ? 'text-[#8CD48C]' : 'text-[#FF9A7B]'}`}
              >
                {feedback.message}
              </div>
            )}
          </section>

          <section className="border border-[#3F2E27] bg-[#1A110E] p-4 rounded-sm space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="text-[11px] font-mono uppercase tracking-wider text-[#A89688]">
                Registered Accounts ({filteredAccounts.length})
              </div>
              {loadingAccounts && <RefreshCw className="w-3.5 h-3.5 animate-spin text-[#8F7B70]" />}
            </div>

            {filteredAccounts.length === 0 && !loadingAccounts ? (
              <div className="text-xs text-[#7D6C61] py-2">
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

                  return (
                    <div
                      key={key}
                      className="border border-[#3F2E27] bg-[#160E0C] rounded-sm p-3.5 space-y-2"
                    >
                      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2 text-xs">
                            <span className="font-semibold text-[#F7F3EC]">
                              {entry?.label || acct.provider}
                            </span>
                            <span className="font-mono text-[#DF6B3B]">{acct.alias}</span>
                            {acct.verifiedIdentity && (
                              <span className="font-mono text-[11px] text-[#B9AA9D]">
                                {acct.verifiedIdentity}
                              </span>
                            )}
                            <span
                              className={`text-[10px] font-mono px-1.5 py-0.5 border rounded-sm ${
                                acct.enabled
                                  ? 'border-green-800 text-[#8CD48C]'
                                  : 'border-[#6A4E42] text-[#A89688]'
                              }`}
                            >
                              {acct.enabled ? 'ENABLED' : 'DISABLED'}
                            </span>
                          </div>

                          <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-[#A89688] font-mono">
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
                              <span className="tabular-nums text-[#F7F3EC]">
                                w={primaryWeight.weight}
                              </span>
                            )}
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                          {entry && (
                            <button
                              type="button"
                              onClick={() => onInspectProvider(entry, acct)}
                              className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] border border-[#4A362D] text-[#D8CFC2] rounded-sm"
                            >
                              <Info className="w-3.5 h-3.5" />
                              Inspect
                            </button>
                          )}
                          <button
                            type="button"
                            disabled={busyKey === key}
                            onClick={() => void onTestAccount(acct)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] border border-[#4A362D] text-[#D8CFC2] rounded-sm disabled:opacity-50"
                          >
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            Probe
                          </button>
                          <button
                            type="button"
                            disabled={busyKey === key}
                            onClick={() => void onRefreshUsage(acct)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] border border-[#4A362D] text-[#D8CFC2] rounded-sm disabled:opacity-50"
                          >
                            <RefreshCw className="w-3.5 h-3.5" />
                            Usage
                          </button>
                          <button
                            type="button"
                            disabled={busyKey === key}
                            onClick={() => startRotate(acct)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] border border-[#4A362D] text-[#D8CFC2] rounded-sm disabled:opacity-50"
                          >
                            <RotateCw className="w-3.5 h-3.5" />
                            Rotate
                          </button>
                          <button
                            type="button"
                            disabled={busyKey === key}
                            onClick={() => void onToggleAccount(acct)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] border border-[#4A362D] text-[#D8CFC2] rounded-sm disabled:opacity-50"
                          >
                            <Power className="w-3.5 h-3.5" />
                            {acct.enabled ? 'Disable' : 'Enable'}
                          </button>
                          {confirmDeleteKey === key ? (
                            <>
                              <button
                                type="button"
                                onClick={() => {
                                  setConfirmDeleteKey(null);
                                  void onDeleteAccount(acct);
                                }}
                                className="px-2.5 py-1 text-[11px] border border-[#C83214] text-[#FF9A7B] rounded-sm"
                              >
                                Confirm
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteKey(null)}
                                className="px-2 py-1 text-[11px] border border-[#3F2E27] text-[#A89688] rounded-sm"
                              >
                                Cancel
                              </button>
                            </>
                          ) : (
                            <button
                              type="button"
                              disabled={busyKey === key}
                              onClick={() => setConfirmDeleteKey(key)}
                              className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] border border-[#4A362D] text-[#FF9A7B] rounded-sm disabled:opacity-50"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                              Revoke
                            </button>
                          )}
                        </div>
                      </div>

                      {(testRes || acct.lastProbeSummary) && (
                        <div
                          className={`text-[11px] ${
                            (testRes ? testRes.ok : acct.lastProbeOk)
                              ? 'text-[#8CD48C]'
                              : 'text-[#FF9A7B]'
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
        <div className="border border-[#3F2E27] bg-[#1A110E] p-4 rounded-sm text-xs text-[#A89688]">
          Unlock the instance passkey above to register accounts, probe identities, and inspect live quota balances.
        </div>
      )}
    </div>
  );
}
