import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  ExternalLink,
  Eye,
  EyeOff,
  KeyRound,
  Plus,
  RefreshCw,
  ShieldCheck,
  ShieldOff,
  X,
} from 'lucide-react';
import {
  getProviderGroups,
  PROVIDER_CATALOG,
  type ProviderCatalogEntry,
} from '../../libraries/providerCatalog';
import type { ProviderAccountSummary, ProviderTestResult } from '../../types/substrate';
import { computeNodeTitleLayout, getNodeTitleWrapStyle } from '../../utils/nodeTypography';
import { ConstellationTile, ConstellationTileGrid } from '../ConstellationTileGrid';
import { ServiceBrandIcon } from '../ServiceBrandIcon';
import { Button } from '../ui/Button';
import { SelectInput, Surface, TextInput } from '../ui/Surface';
import { AccountGroupsPanel } from './AccountGroupsPanel';

interface AccountsTilesViewProps {
  accounts: ProviderAccountSummary[];
  loadingAccounts: boolean;
  testResults: Record<string, ProviderTestResult>;
  rotateTarget: ProviderAccountSummary | null;
  onClearRotateTarget: () => void;
  onInspectAccount: (entry: ProviderCatalogEntry, account: ProviderAccountSummary) => void;
  onSaveAccount: (input: {
    provider: string;
    alias: string;
    accountId: string | null;
    credential: string;
    metadata: Record<string, unknown>;
  }) => Promise<void>;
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

function accountTileId(account: ProviderAccountSummary): string {
  return `${account.provider}:${account.alias}`;
}

export function AccountsTilesView({
  accounts,
  loadingAccounts,
  testResults,
  rotateTarget,
  onClearRotateTarget,
  onInspectAccount,
  onSaveAccount,
}: AccountsTilesViewProps) {
  const [tileOrder, setTileOrder] = useState<string[]>([]);
  const [selectedAccountId, setSelectedAccountId] = useState<string | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [isRotating, setIsRotating] = useState(false);

  const [selectedProviderId, setSelectedProviderId] = useState<string>('github');
  const [aliasInput, setAliasInput] = useState('PRIMARY');
  const [accountIdInput, setAccountIdInput] = useState('');
  const [credentialInput, setCredentialInput] = useState('');
  const [showCredential, setShowCredential] = useState(false);
  const [metadataInput, setMetadataInput] = useState<Record<string, unknown>>({});
  const [visibleSecretFields, setVisibleSecretFields] = useState<Record<string, boolean>>({});
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const activeEntry = useMemo(
    () =>
      PROVIDER_CATALOG.find((p) => p.id === selectedProviderId) ||
      PROVIDER_CATALOG[0],
    [selectedProviderId]
  );

  const groupedProviders = useMemo(() => getProviderGroups(), []);

  const orderedAccounts = useMemo(() => {
    const withId = accounts.map((account) => ({
      ...account,
      id: accountTileId(account),
      accountRecord: account,
    }));
    if (tileOrder.length === 0) return withId;
    const rank = new Map<string, number>();
    tileOrder.forEach((id, idx) => rank.set(id, idx));
    return [...withId].sort((a, b) => {
      const ra = rank.get(a.id);
      const rb = rank.get(b.id);
      if (ra !== undefined && rb !== undefined) return ra - rb;
      if (ra !== undefined) return -1;
      if (rb !== undefined) return 1;
      return 0;
    });
  }, [accounts, tileOrder]);

  const openCreateDialog = () => {
    const initial = PROVIDER_CATALOG.find((p) => p.id === 'github') || PROVIDER_CATALOG[0];
    setIsRotating(false);
    setSelectedProviderId(initial.id);
    setAliasInput('PRIMARY');
    setAccountIdInput('');
    setCredentialInput('');
    setShowCredential(false);
    setMetadataInput(defaultMetadataFor(initial));
    setFormError(null);
    setDialogOpen(true);
  };

  const closeDialog = useCallback(() => {
    setDialogOpen(false);
    setFormError(null);
    setCredentialInput('');
    setShowCredential(false);
    onClearRotateTarget();
  }, [onClearRotateTarget]);

  useEffect(() => {
    if (!rotateTarget) return;
    const entry =
      PROVIDER_CATALOG.find((p) => p.id === rotateTarget.provider) || PROVIDER_CATALOG[0];
    setIsRotating(true);
    setSelectedProviderId(entry.id);
    setAliasInput(rotateTarget.alias);
    setAccountIdInput(rotateTarget.accountId || '');
    setCredentialInput('');
    setShowCredential(false);
    setMetadataInput({
      ...defaultMetadataFor(entry),
      ...(rotateTarget.metadata || {}),
    });
    setFormError(null);
    setDialogOpen(true);
  }, [rotateTarget]);

  useEffect(() => {
    if (!dialogOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') closeDialog();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [dialogOpen, closeDialog]);

  const handleProviderChange = (providerId: string) => {
    setSelectedProviderId(providerId);
    const entry = PROVIDER_CATALOG.find((p) => p.id === providerId);
    setMetadataInput(entry ? defaultMetadataFor(entry) : {});
    setFormError(null);
  };

  const handleSave = async (event: React.FormEvent) => {
    event.preventDefault();
    setFormError(null);
    const alias = aliasInput.trim().toUpperCase();
    if (!/^[A-Z][A-Z0-9_]{0,47}$/.test(alias)) {
      setFormError('Alias must start with A-Z and use 1-48 uppercase letters, digits, or underscores.');
      return;
    }
    if (credentialInput.trim().length < 16) {
      setFormError('Credential must be at least 16 characters.');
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
      closeDialog();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Unable to save account.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-4">
      <AccountGroupsPanel />
      {loadingAccounts && (
        <div className="flex items-center justify-end">
          <RefreshCw className="w-3.5 h-3.5 animate-spin text-[#8F7B70]" />
        </div>
      )}

      <section data-theme-surface="section" className="border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel)] rounded-sm overflow-hidden">
        <ConstellationTileGrid
          items={orderedAccounts}
          onReorder={setTileOrder}
          ariaLabel="Created account tiles"
          constellationForItem={(item) => {
            const provider = PROVIDER_CATALOG.find((entry) => entry.id === item.accountRecord.provider);
            return { id: item.accountRecord.provider, label: provider?.label || item.accountRecord.provider };
          }}
          gridClassName="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-3 p-4"
          renderTile={(item) => {
            const acct = item.accountRecord;
            const entry = PROVIDER_CATALOG.find((p) => p.id === acct.provider);
            const testRes = testResults[item.id];
            const probeOk = testRes ? testRes.ok : acct.lastProbeOk;

            const tileTone = 'text-[var(--atax-theme-node-text)] border-[var(--atax-theme-node-border)] hover:border-[var(--atax-theme-accent)]';

            const statusText = !acct.enabled
              ? 'Disabled'
              : probeOk === true
                ? 'Verified'
                : probeOk === false
                  ? 'Check Failed'
                  : 'Active';

            const statusColor = !acct.enabled
              ? 'text-[var(--atax-theme-text-muted)]'
              : probeOk === true
                ? 'text-[#3E8E64]'
                : probeOk === false
                  ? 'text-[#B55454]'
                  : 'text-[var(--atax-theme-accent)]';

            const StatusIcon = !acct.enabled
              ? ShieldOff
              : probeOk === true
                ? ShieldCheck
                : probeOk === false
                  ? AlertCircle
                  : KeyRound;

            const aliasLayout = computeNodeTitleLayout({
              title: acct.alias,
              widthPx: 88,
              heightPx: 68,
              compact: true,
            });

            return (
              <ConstellationTile
                key={item.id}
                id={item.id}
                dataAttributes={{
                  'data-account-tile': item.id,
                  'data-account-provider': acct.provider,
                }}
                selected={selectedAccountId === item.id}
                onClick={() => setSelectedAccountId(item.id)}
                onDoubleClick={() => {
                  if (entry) onInspectAccount(entry, acct);
                }}
                title={`${entry?.label || acct.provider} (${acct.alias}) — ${statusText}`}
                ariaLabel={`${entry?.label || acct.provider} account ${acct.alias}, ${statusText}`}
                className={tileTone}
                header={
                  <>
                    <span className="text-[10px] font-mono text-[var(--atax-theme-text-muted)] truncate">
                      {entry?.label || acct.provider}
                    </span>
                    <StatusIcon className={`w-3.5 h-3.5 shrink-0 ${statusColor}`} aria-hidden="true" />
                  </>
                }
                body={
                  <div className="w-full h-full flex flex-row items-center">
                    <div className="w-[64%] h-full flex items-center justify-center shrink-0 overflow-hidden">
                      <ServiceBrandIcon
                        providerId={acct.provider}
                        className="w-9 h-9 text-[var(--atax-theme-node-text)] shrink-0"
                      />
                    </div>
                    <div className="w-[64%] h-full flex items-center justify-center min-w-0 overflow-hidden pl-1.5">
                      <span
                        className="font-mono w-full text-center"
                        style={getNodeTitleWrapStyle('var(--atax-theme-node-text)', aliasLayout)}
                      >
                        {acct.alias}
                      </span>
                    </div>
                  </div>
                }
              />
            );
          }}
          trailingSlot={
            <Button
              variant="tile"
              size="tile"
              data-add-account-tile="true"
              onClick={openCreateDialog}
              aria-label="Add Account"
              title="Add Account"
              className="p-3 border-dashed text-[var(--atax-theme-accent)] items-center justify-center"
            >
              <Plus className="w-7 h-7" />
            </Button>
          }
        />
      </section>

      {dialogOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4"
          onClick={closeDialog}
        >
          <Surface
            variant="panel"
            role="dialog"
            aria-label={isRotating ? `Rotate ${activeEntry.label} Account` : 'Create Account'}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-lg overflow-hidden flex flex-col max-h-[90vh]"
          >
            <div className="flex items-start justify-between gap-4 px-5 py-4 border-b border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel)]">
              <div className="flex items-center gap-2.5 min-w-0">
                <ServiceBrandIcon providerId={activeEntry.id} className="w-5 h-5 text-[var(--atax-theme-text)] shrink-0" />
                <h2 className="atax-text-h2 text-[var(--atax-theme-text)] truncate">
                  {isRotating ? `Rotate ${activeEntry.label} Credential` : 'Add Account'}
                </h2>
              </div>
              <Button
                variant="secondary"
                size="iconSm"
                themeSurface={false}
                aria-label="Close account dialog"
                onClick={closeDialog}
                className="bg-[var(--atax-theme-canvas-panel-strong)] text-[var(--atax-theme-text-muted)] hover:text-[var(--atax-theme-text)] shrink-0"
              >
                <X className="w-4 h-4" />
              </Button>
            </div>

            <form onSubmit={handleSave} className="p-5 space-y-4 overflow-y-auto">
              <label className="block text-xs text-[var(--atax-theme-text-muted)]">
                Account Provider
                <SelectInput
                  aria-label="Account provider"
                  value={activeEntry.id}
                  disabled={isRotating}
                  onChange={(e) => handleProviderChange(e.target.value)}
                  className="mt-1.5 w-full text-sm"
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

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="block text-xs text-[var(--atax-theme-text-muted)]">
                  Account Alias
                  <TextInput
                    value={aliasInput}
                    disabled={isRotating}
                    onChange={(e) => setAliasInput(e.target.value)}
                    placeholder="PRIMARY"
                    className="mt-1.5 w-full text-xs font-mono"
                  />
                </label>

                <label className="block text-xs text-[var(--atax-theme-text-muted)]">
                  {activeEntry.accountIdLabel || 'Account / Org ID (optional)'}
                  <TextInput
                    value={accountIdInput}
                    onChange={(e) => setAccountIdInput(e.target.value)}
                    placeholder={activeEntry.accountIdPlaceholder || 'optional-id'}
                    className="mt-1.5 w-full text-xs font-mono"
                  />
                </label>
              </div>

              <div className="text-xs text-[var(--atax-theme-text-muted)]">
                <label className="block">
                  {activeEntry.tokenLabel || 'Credential'}
                  <div className="relative mt-1.5">
                    <TextInput
                      type={showCredential ? 'text' : 'password'}
                      autoComplete="new-password"
                      value={credentialInput}
                      onChange={(e) => setCredentialInput(e.target.value)}
                      placeholder={activeEntry.tokenPlaceholder}
                      className="w-full pr-9 text-xs font-mono"
                    />
                    <Button
                      variant="ghost"
                      size="iconXs"
                      themeSurface={false}
                      aria-label="Toggle credential visibility"
                      onClick={() => setShowCredential((v) => !v)}
                      className="absolute right-2 top-1.5 hover:bg-transparent"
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

              {(activeEntry.metadataFields || []).length > 0 && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                  {(activeEntry.metadataFields || []).map((field) => {
                    const rawVal = metadataInput[field.key] ?? field.defaultValue ?? '';
                    if (field.type === 'password') {
                      const isVisible = Boolean(visibleSecretFields[field.key]);
                      return (
                        <div key={field.key} className="sm:col-span-2 text-xs text-[var(--atax-theme-text-muted)]">
                          <label className="block">
                            {field.label}
                            <div className="relative mt-1.5">
                              <TextInput
                                type={isVisible ? 'text' : 'password'}
                                autoComplete="new-password"
                                value={String(rawVal)}
                                onChange={(e) =>
                                  setMetadataInput((prev) => ({ ...prev, [field.key]: e.target.value }))
                                }
                                placeholder={field.placeholder}
                                className="w-full pr-9 text-xs font-mono"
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
                                className="absolute right-2 top-1.5 hover:bg-transparent"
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
                        <label key={field.key} className="block text-xs text-[var(--atax-theme-text-muted)]">
                          {field.label}
                          <SelectInput
                            value={String(rawVal)}
                            onChange={(e) =>
                              setMetadataInput((prev) => ({ ...prev, [field.key]: e.target.value }))
                            }
                            className="mt-1.5 w-full text-xs"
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
                      <label key={field.key} className="block text-xs text-[var(--atax-theme-text-muted)]">
                        {field.label}
                        <TextInput
                          value={String(rawVal)}
                          onChange={(e) =>
                            setMetadataInput((prev) => ({ ...prev, [field.key]: e.target.value }))
                          }
                          placeholder={field.placeholder}
                          className="mt-1.5 w-full text-xs font-mono"
                        />
                      </label>
                    );
                  })}
                </div>
              )}

              {formError && (
                <div role="alert" className="text-xs text-[var(--atax-theme-accent)] border border-[var(--atax-theme-accent)] bg-[var(--atax-theme-canvas-panel-strong)] px-3 py-2 rounded-sm">
                  {formError}
                </div>
              )}

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-[var(--atax-theme-grid)]">
                <Button
                  variant="ghost"
                  size="icon"
                  themeSurface={false}
                  aria-label="Cancel"
                  title="Cancel"
                  onClick={closeDialog}
                  className="border-[var(--atax-theme-node-border)]"
                >
                  <X className="w-4 h-4" />
                </Button>
                <Button
                  type="submit"
                  variant="softAccent"
                  size="icon"
                  themeSurface={false}
                  aria-label={isRotating ? 'Save Credential' : 'Create Account'}
                  title={isRotating ? 'Save Credential' : 'Create Account'}
                  disabled={saving}
                >
                  {saving ? <RefreshCw className="w-4 h-4 animate-spin" /> : <KeyRound className="w-4 h-4" />}
                </Button>
              </div>
            </form>
          </Surface>
        </div>
      )}
    </div>
  );
}
