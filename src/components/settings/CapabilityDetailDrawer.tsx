import React, { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  Archive,
  Box,
  Check,
  CheckCircle2,
  Code2,
  Cpu,
  ExternalLink,
  Eye,
  EyeOff,
  GitBranch,
  HardDrive,
  Mail,
  Package,
  Power,
  RefreshCw,
  Rocket,
  RotateCcw,
  Save,
  Server,
  Sparkles,
  Terminal,
  Trash2,
  Workflow,
  X,
  Zap,
  type LucideIcon,
} from 'lucide-react';
import {
  CAPABILITY_LABELS,
  getProviderGroups,
  PROVIDER_CATALOG,
  type ProviderCatalogEntry,
} from '../../libraries/providerCatalog';
import type { ProviderAccountSummary, ProviderTestResult } from '../../types/substrate';
import { StatusLed } from '../StatusLed';
import { ServiceBrandIcon } from '../ServiceBrandIcon';
import { Button } from '../ui/Button';
import { LayerIsolationBoundary } from '../ui/LayerIsolationBoundary';
import { SelectInput, Surface, TextInput } from '../ui/Surface';

const CAPABILITY_ICONS: Record<string, LucideIcon> = {
  repository: GitBranch,
  backup_mirror: Archive,
  ci_cd: Workflow,
  compute: Cpu,
  deploy: Rocket,
  functions: Zap,
  containers: Box,
  vm: Server,
  cloud_shell: Terminal,
  codespaces: Code2,
  storage: HardDrive,
  artifacts_packages: Package,
  usage: Activity,
  inference: Sparkles,
  email: Mail,
};

function getCapabilityIcon(cap: string): LucideIcon {
  return CAPABILITY_ICONS[cap] || Cpu;
}

function defaultMetadataFor(entry: ProviderCatalogEntry): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const field of entry.metadataFields || []) {
    if (field.type === 'password') continue;
    if (field.defaultValue !== undefined) {
      out[field.key] = field.defaultValue;
    }
  }
  return out;
}

export interface UpdateAccountPayload {
  provider: string;
  alias: string;
  accountId: string | null;
  credential?: string;
  metadata: Record<string, unknown>;
}

interface CapabilityDetailDrawerProps {
  providerEntry: ProviderCatalogEntry | null;
  account?: ProviderAccountSummary | null;
  testResult?: ProviderTestResult | null;
  busy?: boolean;
  authenticated?: boolean;
  onClose: () => void;
  onTest?: (account: ProviderAccountSummary) => void;
  onRefreshUsage?: (account: ProviderAccountSummary) => void;
  onRotate?: (account: ProviderAccountSummary) => void;
  onToggleEnabled?: (account: ProviderAccountSummary) => void;
  onDelete?: (account: ProviderAccountSummary) => void;
  onUpdateAccount?: (
    original: ProviderAccountSummary,
    updates: UpdateAccountPayload
  ) => Promise<void>;
}

export function CapabilityDetailDrawer({
  providerEntry,
  account,
  testResult,
  busy = false,
  authenticated = false,
  onClose,
  onTest,
  onRefreshUsage,
  onToggleEnabled,
  onDelete,
  onUpdateAccount,
}: CapabilityDetailDrawerProps) {
  const [confirmRevoke, setConfirmRevoke] = useState(false);

  const [selectedProviderId, setSelectedProviderId] = useState<string>(
    account?.provider || providerEntry?.id || 'github'
  );
  const [aliasInput, setAliasInput] = useState<string>(account?.alias || '');
  const [accountIdInput, setAccountIdInput] = useState<string>(account?.accountId || '');
  const [credentialInput, setCredentialInput] = useState<string>('');
  const [showCredential, setShowCredential] = useState<boolean>(false);
  const [metadataInput, setMetadataInput] = useState<Record<string, unknown>>({});
  const [visibleSecretFields, setVisibleSecretFields] = useState<Record<string, boolean>>({});
  const [clearedSecretFields, setClearedSecretFields] = useState<Record<string, boolean>>({});
  const [saving, setSaving] = useState<boolean>(false);
  const [saveFeedback, setSaveFeedback] = useState<{
    kind: 'success' | 'error';
    message: string;
  } | null>(null);

  const groupedProviders = useMemo(() => getProviderGroups(), []);

  const resetFormFromAccount = (
    targetEntry: ProviderCatalogEntry | null,
    targetAccount: ProviderAccountSummary | null | undefined
  ) => {
    const entry =
      (targetAccount
        ? PROVIDER_CATALOG.find((p) => p.id === targetAccount.provider)
        : null) ||
      targetEntry ||
      PROVIDER_CATALOG[0];

    setSelectedProviderId(entry.id);
    setAliasInput(targetAccount?.alias || '');
    setAccountIdInput(targetAccount?.accountId || '');
    setCredentialInput('');
    setShowCredential(false);
    setVisibleSecretFields({});
    setClearedSecretFields({});
    setSaveFeedback(null);
    setConfirmRevoke(false);

    const baseMeta = defaultMetadataFor(entry);
    const existingMeta = targetAccount?.metadata || {};
    const merged: Record<string, unknown> = { ...baseMeta };
    for (const field of entry.metadataFields || []) {
      if (field.type === 'password') {
        merged[field.key] = '';
      } else if (existingMeta[field.key] !== undefined) {
        merged[field.key] = existingMeta[field.key];
      }
    }
    setMetadataInput(merged);
  };

  useEffect(() => {
    if (!providerEntry) return;
    resetFormFromAccount(providerEntry, account);
  }, [
    providerEntry?.id,
    account?.id,
    account?.provider,
    account?.alias,
    account?.accountId,
    account?.updatedAt,
  ]);

  if (!providerEntry) return null;

  const activeEntry =
    PROVIDER_CATALOG.find((p) => p.id === selectedProviderId) || providerEntry;
  const m = activeEntry.manifest;

  const handleProviderChange = (nextProviderId: string) => {
    setSelectedProviderId(nextProviderId);
    const nextEntry = PROVIDER_CATALOG.find((p) => p.id === nextProviderId);
    if (nextEntry) {
      const nextMeta = defaultMetadataFor(nextEntry);
      if (account && nextProviderId === account.provider) {
        const existingMeta = account.metadata || {};
        for (const field of nextEntry.metadataFields || []) {
          if (field.type === 'password') {
            nextMeta[field.key] = '';
          } else if (existingMeta[field.key] !== undefined) {
            nextMeta[field.key] = existingMeta[field.key];
          }
        }
      }
      setMetadataInput(nextMeta);
    } else {
      setMetadataInput({});
    }
    setVisibleSecretFields({});
    setClearedSecretFields({});
    setSaveFeedback(null);
  };

  const handleSubmitEdit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!account || !onUpdateAccount) return;
    setSaveFeedback(null);

    const alias = aliasInput.trim().toUpperCase();
    if (!/^[A-Z][A-Z0-9_]{0,47}$/.test(alias)) {
      setSaveFeedback({
        kind: 'error',
        message: 'Alias must start with A-Z and use 1-48 uppercase letters, digits, or underscores.',
      });
      return;
    }

    const trimmedCred = credentialInput.trim();
    if (trimmedCred.length > 0 && trimmedCred.length < 16) {
      setSaveFeedback({
        kind: 'error',
        message: 'Credential must be at least 16 characters (or leave blank to keep existing).',
      });
      return;
    }

    const payloadMetadata: Record<string, unknown> = {};
    for (const field of activeEntry.metadataFields || []) {
      const val = metadataInput[field.key];
      if (field.type === 'password') {
        if (clearedSecretFields[field.key]) {
          payloadMetadata[`clear_${field.key}`] = true;
        } else if (typeof val === 'string' && val.trim().length > 0) {
          payloadMetadata[field.key] = val.trim();
        }
      } else if (field.type === 'boolean') {
        payloadMetadata[field.key] = Boolean(val);
      } else if (field.type === 'number') {
        if (val !== '' && val !== undefined && val !== null) {
          const num = Number(val);
          if (!Number.isNaN(num)) payloadMetadata[field.key] = num;
        }
      } else if (typeof val === 'string' && val.trim().length > 0) {
        payloadMetadata[field.key] = val.trim();
      }
    }

    setSaving(true);
    try {
      await onUpdateAccount(account, {
        provider: activeEntry.id,
        alias,
        accountId: accountIdInput.trim() || null,
        ...(trimmedCred ? { credential: trimmedCred } : {}),
        metadata: payloadMetadata,
      });
      setCredentialInput('');
      setShowCredential(false);
      setVisibleSecretFields({});
      setClearedSecretFields({});
      setSaveFeedback({
        kind: 'success',
        message: `Saved ${activeEntry.label} / ${alias}.`,
      });
    } catch (err) {
      setSaveFeedback({
        kind: 'error',
        message: err instanceof Error ? err.message : 'Unable to save account changes.',
      });
    } finally {
      setSaving(false);
    }
  };

  const capabilityWeightEntries =
    account && account.provider === activeEntry.id && account.capabilityWeights
      ? Object.entries(account.capabilityWeights)
      : [];

  return (
    <LayerIsolationBoundary
      kind="dialog"
      className="fixed inset-0 z-50 flex justify-end bg-black/55 backdrop-blur-[2px]"
      data-constellation-detail-overlay="true"
      onClick={onClose}
    >
      <Surface
        variant="panel"
        role="dialog"
        data-constellation-detail-overlay="true"
        aria-label={`${m.label} account details`}
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-xl h-full bg-[var(--atax-theme-canvas)] border-0 border-l border-[var(--atax-theme-node-border)] rounded-none flex flex-col overflow-hidden"
      >
        <div className="flex items-start justify-between gap-4 px-5 py-4 border-b border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel)]">
          <div className="flex items-center gap-2.5 min-w-0">
            <ServiceBrandIcon
              providerId={m.provider_id}
              className="w-6 h-6 text-[var(--atax-theme-text)] shrink-0"
            />
            <h2 className="atax-text-h2 text-lg text-[var(--atax-theme-text)] truncate">
              {m.label}
              {account ? ` — ${account.alias}` : ''}
            </h2>
          </div>
          <Button
            variant="secondary"
            size="iconSm"
            themeSurface={false}
            aria-label="Close capability drawer"
            onClick={onClose}
            className="border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel-strong)] text-[var(--atax-theme-text)] hover:text-[var(--atax-theme-text)] hover:border-[var(--atax-theme-accent)] shrink-0"
          >
            <X className="w-4 h-4" />
          </Button>
        </div>

        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-5 text-xs">
          {account && authenticated && (
            <section
              data-theme-surface="section"
              className="border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel)] p-3.5 rounded-sm space-y-3"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <StatusLed status={account.enabled ? 'active' : 'blocked'} size="sm" />
                    <div className="text-sm font-semibold text-[var(--atax-theme-text)] font-mono [overflow-wrap:anywhere]">
                      {account.alias}
                      {account.verifiedIdentity ? ` · ${account.verifiedIdentity}` : ''}
                    </div>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  {onTest && (
                    <Button
                      variant="secondary"
                      size="icon"
                      themeSurface={false}
                      aria-label="Probe account"
                      title="Probe"
                      disabled={busy || saving}
                      onClick={() => onTest(account)}
                      className="border-[var(--atax-theme-node-border)] bg-transparent text-[var(--atax-theme-text)] hover:border-[var(--atax-theme-accent)]"
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" />
                    </Button>
                  )}
                  {onRefreshUsage && (
                    <Button
                      variant="secondary"
                      size="icon"
                      themeSurface={false}
                      aria-label="Refresh Quota"
                      title="Refresh Quota"
                      disabled={busy || saving}
                      onClick={() => onRefreshUsage(account)}
                      className="border-[var(--atax-theme-node-border)] bg-transparent text-[var(--atax-theme-text)] hover:border-[var(--atax-theme-accent)]"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${busy ? 'animate-spin' : ''}`} />
                    </Button>
                  )}
                  {onToggleEnabled && (
                    <Button
                      variant="secondary"
                      size="icon"
                      themeSurface={false}
                      aria-label={account.enabled ? 'Disable account' : 'Enable account'}
                      title={account.enabled ? 'Disable' : 'Enable'}
                      disabled={busy || saving}
                      onClick={() => onToggleEnabled(account)}
                      className="border-[var(--atax-theme-node-border)] bg-transparent text-[var(--atax-theme-text)] hover:border-[var(--atax-theme-accent)]"
                    >
                      <Power className="w-3.5 h-3.5" />
                    </Button>
                  )}
                  {onDelete &&
                    (confirmRevoke ? (
                      <>
                        <Button
                          variant="danger"
                          size="icon"
                          active
                          themeSurface={false}
                          aria-label="Confirm revoke"
                          title="Confirm Revoke"
                          disabled={busy || saving}
                          onClick={() => {
                            setConfirmRevoke(false);
                            onDelete(account);
                          }}
                          className="border-red-500/70 bg-red-950/40 text-red-300"
                        >
                          <Check className="w-3.5 h-3.5" />
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon"
                          themeSurface={false}
                          aria-label="Cancel revoke"
                          title="Cancel"
                          onClick={() => setConfirmRevoke(false)}
                          className="border-[var(--atax-theme-node-border)] text-[var(--atax-theme-text-muted)]"
                        >
                          <X className="w-3.5 h-3.5" />
                        </Button>
                      </>
                    ) : (
                      <Button
                        variant="danger"
                        size="icon"
                        themeSurface={false}
                        aria-label="Revoke account"
                        title="Revoke"
                        disabled={busy || saving}
                        onClick={() => setConfirmRevoke(true)}
                        className="border-[var(--atax-theme-node-border)] bg-transparent text-red-300 hover:border-red-500/70 hover:bg-transparent"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </Button>
                    ))}
                </div>
              </div>

              {(testResult || account.lastProbeSummary) && (
                <div
                  className={`text-[11px] ${
                    (testResult ? testResult.ok : account.lastProbeOk)
                      ? 'text-emerald-300'
                      : 'text-red-300'
                  }`}
                >
                  {testResult
                    ? `${testResult.summary} · HTTP ${testResult.statusCode}`
                    : `${account.lastProbeSummary}${
                        account.lastProbeStatus ? ` · HTTP ${account.lastProbeStatus}` : ''
                      }`}
                </div>
              )}

              {capabilityWeightEntries.length > 0 && (
                <div className="border-t border-[var(--atax-theme-grid)] pt-3 space-y-2">
                  <div className="text-[10px] font-mono uppercase tracking-wider text-[var(--atax-theme-text-muted)]">
                    Capability Eligibility &amp; Weights
                  </div>
                  <div
                    className="flex flex-wrap gap-2"
                    role="list"
                    aria-label="Capability eligibility and weights"
                  >
                    {capabilityWeightEntries.map(([cap, info]) => {
                      const snap = account.usageSnapshots?.[cap];
                      const CapIcon = getCapabilityIcon(cap);
                      const label = CAPABILITY_LABELS[cap] || cap;
                      const quotaLine =
                        snap?.quota_remaining !== null && snap?.quota_remaining !== undefined
                          ? `${snap.quota_remaining}${
                              snap.quota_total !== null ? ` / ${snap.quota_total}` : ''
                            } ${snap.unit}`
                          : `quota ${snap?.confidence || 'unavailable'} (${info.quota_unit})`;

                      return (
                        <div
                          key={cap}
                          role="listitem"
                          tabIndex={0}
                          aria-label={`${label}: ${info.eligible ? 'eligible' : 'blocked'}, weight ${info.weight}, ${quotaLine}`}
                          data-capability-weight-tile={cap}
                          className={`group relative w-10 h-10 rounded-sm border flex items-center justify-center cursor-default transition-colors focus:outline-none focus:border-[var(--atax-theme-accent)] ${
                            info.eligible
                              ? 'border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas)] text-[var(--atax-theme-text)] hover:border-[var(--atax-theme-accent)]'
                              : 'border-red-500/35 bg-red-950/30 text-[var(--atax-theme-text-muted)] hover:border-red-500/70'
                          }`}
                        >
                          <CapIcon className="w-4 h-4" aria-hidden="true" />
                          <span className="absolute top-1 right-1" aria-hidden="true">
                            <StatusLed status={info.eligible ? 'active' : 'blocked'} size="sm" />
                          </span>

                          <div
                            role="tooltip"
                            className="pointer-events-none opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity duration-150 absolute bottom-full left-1/2 -translate-x-1/2 mb-2 z-30 w-max max-w-[220px] rounded-sm border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel-strong)] px-2.5 py-1.5 shadow-lg text-[11px] text-[var(--atax-theme-text)]"
                          >
                            <div className="font-semibold text-[var(--atax-theme-text)]">{label}</div>
                            <div className="mt-0.5 font-mono text-[10px] text-[var(--atax-theme-text)] flex items-center gap-1.5">
                              <span>{info.eligible ? 'Eligible' : 'Blocked'}</span>
                              <span>·</span>
                              <span>w={info.weight}</span>
                            </div>
                            <div className="mt-0.5 font-mono text-[10px] text-[var(--atax-theme-text-muted)] break-words">
                              {quotaLine}
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </section>
          )}

          <section className="border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel)] p-3.5 rounded-sm space-y-2.5">
            <div className="text-[10px] font-mono uppercase tracking-wider text-[var(--atax-theme-text-muted)]">
              Supported Capabilities ({m.capabilities.length})
            </div>
            <div
              className="flex flex-wrap gap-2"
              role="list"
              aria-label="Supported capabilities"
            >
              {m.capabilities.map((cap) => {
                const CapIcon = getCapabilityIcon(cap);
                const label = CAPABILITY_LABELS[cap] || cap;
                return (
                  <div
                    key={cap}
                    role="listitem"
                    tabIndex={0}
                    aria-label={label}
                    data-supported-capability-tile={cap}
                    className="group relative w-10 h-10 rounded-sm border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas)] text-[var(--atax-theme-text)] hover:text-[var(--atax-theme-text)] hover:border-[var(--atax-theme-accent)] flex items-center justify-center cursor-default transition-colors focus:outline-none focus:border-[var(--atax-theme-accent)]"
                  >
                    <CapIcon className="w-4 h-4" aria-hidden="true" />
                    <div
                      role="tooltip"
                      className="pointer-events-none opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity duration-150 absolute bottom-full left-1/2 -translate-x-1/2 mb-2 z-30 whitespace-nowrap rounded-sm border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel-strong)] px-2 py-1 shadow-lg text-[11px] font-medium text-[var(--atax-theme-text)]"
                    >
                      {label}
                    </div>
                  </div>
                );
              })}
            </div>
          </section>

          {account && authenticated && onUpdateAccount && (
            <section className="border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel)] p-3.5 rounded-sm space-y-3">
              <div className="text-[10px] font-mono uppercase tracking-wider text-[var(--atax-theme-text-muted)]">
                Account Settings &amp; Credentials
              </div>

              <form onSubmit={handleSubmitEdit} className="space-y-3">
                <label className="block text-xs text-[var(--atax-theme-text-muted)]">
                  Account Provider
                  <SelectInput
                    aria-label="Account provider"
                    value={activeEntry.id}
                    disabled={saving || busy}
                    onChange={(e) => handleProviderChange(e.target.value)}
                    className="mt-1 w-full text-xs border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas)] text-[var(--atax-theme-text)]"
                  >
                    {groupedProviders.map((group) => (
                      <optgroup key={group.label} label={group.label}>
                        {group.items.map((provider) => (
                          <option key={provider.id} value={provider.id}>
                            {provider.label}
                          </option>
                        ))}
                      </optgroup>
                    ))}
                  </SelectInput>
                </label>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <label className="block min-w-0 text-xs text-[var(--atax-theme-text-muted)]">
                    Account Alias
                    <TextInput
                      aria-label="Account alias"
                      value={aliasInput}
                      disabled={saving || busy}
                      onChange={(e) => setAliasInput(e.target.value)}
                      placeholder="PRIMARY"
                      className="mt-1.5 w-full min-w-0 text-xs font-mono border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas)] text-[var(--atax-theme-text)]"
                    />
                  </label>

                  <label className="block min-w-0 text-xs text-[var(--atax-theme-text-muted)]">
                    {activeEntry.accountIdLabel || 'Account / Org ID (optional)'}
                    <TextInput
                      aria-label={activeEntry.accountIdLabel || 'Account / Org ID'}
                      value={accountIdInput}
                      disabled={saving || busy}
                      onChange={(e) => setAccountIdInput(e.target.value)}
                      placeholder={activeEntry.accountIdPlaceholder || 'optional-id'}
                      className="mt-1.5 w-full min-w-0 text-xs font-mono border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas)] text-[var(--atax-theme-text)]"
                    />
                  </label>
                </div>

                <div className="text-xs text-[var(--atax-theme-text-muted)]">
                  <label className="block">
                    {activeEntry.tokenLabel || 'Credential'}
                    <div className="relative mt-1">
                      <TextInput
                        aria-label={activeEntry.tokenLabel || 'Credential'}
                        type={showCredential ? 'text' : 'password'}
                        autoComplete="new-password"
                        value={credentialInput}
                        disabled={saving || busy}
                        onChange={(e) => setCredentialInput(e.target.value)}
                        placeholder={`Leave blank to keep existing (${activeEntry.tokenPlaceholder})`}
                        className="w-full pr-9 text-xs font-mono border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas)] text-[var(--atax-theme-text)]"
                      />
                      <Button
                        variant="ghost"
                        size="iconXs"
                        themeSurface={false}
                        aria-label="Toggle credential visibility"
                        onClick={() => setShowCredential((v) => !v)}
                        className="absolute right-2 top-1.5 text-[var(--atax-theme-text-muted)] hover:text-[var(--atax-theme-text)] hover:bg-transparent"
                      >
                        {showCredential ? (
                          <EyeOff className="w-4 h-4" />
                        ) : (
                          <Eye className="w-4 h-4" />
                        )}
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

                {(activeEntry.metadataFields || []).length > 0 && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-1">
                    {(activeEntry.metadataFields || []).map((field) => {
                      const rawVal = metadataInput[field.key] ?? field.defaultValue ?? '';

                      if (field.type === 'password') {
                        const isConfigured =
                          account.provider === activeEntry.id &&
                          Boolean(account.metadata?.[`${field.key}_configured`]) &&
                          !clearedSecretFields[field.key];
                        const isVisible = Boolean(visibleSecretFields[field.key]);

                        return (
                          <div
                            key={field.key}
                            className="sm:col-span-2 text-xs text-[var(--atax-theme-text-muted)]"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <label htmlFor={`drawer-meta-${field.key}`}>
                                {field.label}
                              </label>
                              {isConfigured && (
                                <div className="flex items-center gap-2 text-[10px] font-mono">
                                  <span className="text-emerald-300">Configured</span>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setClearedSecretFields((prev) => ({
                                        ...prev,
                                        [field.key]: true,
                                      }));
                                      setMetadataInput((prev) => ({
                                        ...prev,
                                        [field.key]: '',
                                      }));
                                    }}
                                    className="text-red-300 hover:underline"
                                  >
                                    Clear
                                  </button>
                                </div>
                              )}
                            </div>
                            <div className="relative mt-1">
                              <TextInput
                                id={`drawer-meta-${field.key}`}
                                aria-label={field.label}
                                type={isVisible ? 'text' : 'password'}
                                autoComplete="new-password"
                                value={String(rawVal)}
                                disabled={saving || busy}
                                onChange={(e) => {
                                  const nextVal = e.target.value;
                                  if (nextVal.length > 0) {
                                    setClearedSecretFields((prev) => ({
                                      ...prev,
                                      [field.key]: false,
                                    }));
                                  }
                                  setMetadataInput((prev) => ({
                                    ...prev,
                                    [field.key]: nextVal,
                                  }));
                                }}
                                placeholder={
                                  isConfigured
                                    ? 'Configured — enter new token to replace'
                                    : field.placeholder || ''
                                }
                                className="w-full pr-9 text-xs font-mono border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas)] text-[var(--atax-theme-text)]"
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
                                className="absolute right-2 top-1.5 text-[var(--atax-theme-text-muted)] hover:text-[var(--atax-theme-text)] hover:bg-transparent"
                              >
                                {isVisible ? (
                                  <EyeOff className="w-4 h-4" />
                                ) : (
                                  <Eye className="w-4 h-4" />
                                )}
                              </Button>
                            </div>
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
                              disabled={saving || busy}
                              onChange={(e) =>
                                setMetadataInput((prev) => ({
                                  ...prev,
                                  [field.key]: e.target.checked,
                                }))
                              }
                            />
                            <span>{field.label}</span>
                          </label>
                        );
                      }

                      if (field.type === 'select' && field.options) {
                        return (
                          <label key={field.key} className="block min-w-0 text-xs text-[var(--atax-theme-text-muted)]">
                            {field.label}
                            <SelectInput
                              value={String(rawVal)}
                              disabled={saving || busy}
                              onChange={(e) =>
                                setMetadataInput((prev) => ({
                                  ...prev,
                                  [field.key]: e.target.value,
                                }))
                              }
                              className="mt-1.5 w-full min-w-0 text-xs border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas)] text-[var(--atax-theme-text)]"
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
                        <label key={field.key} className="block min-w-0 text-xs text-[var(--atax-theme-text-muted)]">
                          {field.label}
                          <TextInput
                            type={field.type === 'number' ? 'number' : 'text'}
                            value={String(rawVal)}
                            disabled={saving || busy}
                            onChange={(e) =>
                              setMetadataInput((prev) => ({
                                ...prev,
                                [field.key]: e.target.value,
                              }))
                            }
                            placeholder={field.placeholder}
                            className="mt-1.5 w-full min-w-0 text-xs font-mono border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas)] text-[var(--atax-theme-text)]"
                          />
                        </label>
                      );
                    })}
                  </div>
                )}

                {saveFeedback && (
                  <div
                    role={saveFeedback.kind === 'error' ? 'alert' : 'status'}
                    className={`text-[11px] px-2.5 py-1.5 rounded-sm border ${
                      saveFeedback.kind === 'success'
                        ? 'border-emerald-500/45 bg-emerald-950/35 text-emerald-300'
                        : 'border-red-500/45 bg-red-950/30 text-red-300'
                    }`}
                  >
                    {saveFeedback.message}
                  </div>
                )}

                <div className="flex items-center justify-end gap-2 pt-2 border-t border-[var(--atax-theme-grid)]">
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    themeSurface={false}
                    aria-label="Reset changes"
                    title="Reset"
                    disabled={saving || busy}
                    onClick={() => resetFormFromAccount(providerEntry, account)}
                    className="border-[var(--atax-theme-node-border)] text-[var(--atax-theme-text-muted)] hover:text-[var(--atax-theme-text)]"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                  </Button>
                  <Button
                    type="submit"
                    variant="softAccent"
                    size="icon"
                    themeSurface={false}
                    aria-label="Save account changes"
                    title="Save Changes"
                    disabled={saving || busy}
                  >
                    {saving ? (
                      <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Save className="w-3.5 h-3.5" />
                    )}
                  </Button>
                </div>
              </form>
            </section>
          )}

          {(!account || !authenticated) && (
            <div className="pt-1">
              <a
                href={m.ui.apiKeyUrl}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1.5 text-xs text-[var(--atax-theme-accent)] hover:underline"
              >
                {m.ui.apiKeyLinkLabel}
                <ExternalLink className="w-3.5 h-3.5" />
              </a>
            </div>
          )}
        </div>
      </Surface>
    </LayerIsolationBoundary>
  );
}
