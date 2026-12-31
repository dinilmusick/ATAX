import React, { useCallback, useEffect, useState } from 'react';
import {
  ChevronDown,
  ChevronUp,
  FolderPlus,
  KeyRound,
  Link2,
  Pencil,
  Trash2,
  X,
} from 'lucide-react';
import type { ProviderAccountSummary } from '../../types/substrate';
import {
  accountKeyOf,
  type CustomAccountGroup,
  type ResolvedCustomAccountGroup,
} from '../../utils/customAccountGroups';
import { Button } from '../ui/Button';
import { SelectInput, TextInput } from '../ui/Surface';

interface OnboardingSpec {
  provider: 'google' | 'meta';
  serviceKey: string;
  displayLabel: string;
  authMode: string;
  officialApiBoundary: string;
}

interface AccountGroupsPanelProps {
  groups: ResolvedCustomAccountGroup[];
  ungroupedCount: number;
  allAccounts: ProviderAccountSummary[];
  selectedGroupId: string | null;
  onSelectGroup: (groupId: string | null) => void;
  onCreateGroup: (input: { displayName: string; emailMatch: string | null }) => void;
  onUpdateGroup: (groupId: string, patch: { displayName?: string; emailMatch?: string | null }) => void;
  onDeleteGroup: (groupId: string) => void;
  onAssignAccount: (groupId: string, accountKey: string) => void;
  onRemoveAccount: (groupId: string, account: ProviderAccountSummary) => void;
}

export function AccountGroupsPanel({
  groups,
  ungroupedCount,
  allAccounts,
  selectedGroupId,
  onSelectGroup,
  onCreateGroup,
  onUpdateGroup,
  onDeleteGroup,
  onAssignAccount,
  onRemoveAccount,
}: AccountGroupsPanelProps) {
  const [newGroupName, setNewGroupName] = useState('');
  const [newGroupEmail, setNewGroupEmail] = useState('');
  const [showVaultTools, setShowVaultTools] = useState(false);

  const [editingGroupId, setEditingGroupId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [editEmail, setEditEmail] = useState('');

  const [googleSpecs, setGoogleSpecs] = useState<OnboardingSpec[]>([]);
  const [metaSpecs, setMetaSpecs] = useState<OnboardingSpec[]>([]);
  const [vaultError, setVaultError] = useState<string | null>(null);
  const [vaultStatus, setVaultStatus] = useState<string | null>(null);
  const [assignAccountKey, setAssignAccountKey] = useState('');

  // Write-only credential vault entry
  const [credAlias, setCredAlias] = useState('');
  const [credProvider, setCredProvider] = useState('google');
  const [credType, setCredType] = useState<'password' | 'oauth' | 'api_key' | 'service_account' | 'provider_custom'>('password');
  const [credSecret, setCredSecret] = useState('');

  const loadCatalog = useCallback(async () => {
    try {
      const res = await fetch('/api/accounts/groups', { credentials: 'include' });
      if (!res.ok) return;
      const data = await res.json();
      setGoogleSpecs(Array.isArray(data.onboardingCatalog?.google) ? data.onboardingCatalog.google : []);
      setMetaSpecs(Array.isArray(data.onboardingCatalog?.meta) ? data.onboardingCatalog.meta : []);
    } catch {
      // Non-fatal when backend session or Supabase is unavailable
    }
  }, []);

  useEffect(() => {
    if (showVaultTools && googleSpecs.length === 0 && metaSpecs.length === 0) {
      void loadCatalog();
    }
  }, [showVaultTools, googleSpecs.length, metaSpecs.length, loadCatalog]);

  const selectedGroup: ResolvedCustomAccountGroup | null =
    groups.find((g) => g.groupId === selectedGroupId) || null;

  const handleCreate = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = newGroupName.trim();
    const cleanEmail = newGroupEmail.trim();
    if (!cleanName && !cleanEmail) return;
    onCreateGroup({
      displayName: cleanName || cleanEmail,
      emailMatch: cleanEmail || (cleanName.includes('@') ? cleanName : null),
    });
    setNewGroupName('');
    setNewGroupEmail('');
  };

  const beginEdit = (group: CustomAccountGroup) => {
    setEditingGroupId(group.groupId);
    setEditName(group.displayName);
    setEditEmail(group.emailMatch || '');
  };

  const commitEdit = () => {
    if (!editingGroupId) return;
    onUpdateGroup(editingGroupId, {
      displayName: editName.trim() || undefined,
      emailMatch: editEmail.trim() || null,
    });
    setEditingGroupId(null);
  };

  const handleStartOAuth = async (serviceKey: string) => {
    setVaultError(null);
    setVaultStatus(null);
    try {
      const res = await fetch('/api/accounts/oauth/start', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ serviceKey, groupId: null }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      setVaultStatus(`OAuth consent prepared for ${serviceKey} (${data.officialApiBoundary}).`);
    } catch (err) {
      setVaultError(err instanceof Error ? err.message : 'Failed to start OAuth flow.');
    }
  };

  const handleStoreVaultCredential = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!credAlias.trim() || !credSecret) return;
    setVaultError(null);
    setVaultStatus(null);
    try {
      const res = await fetch('/api/accounts/credentials', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          provider: credProvider,
          alias: credAlias.trim(),
          credentialType: credType,
          secretValue: credSecret,
          groupId: null,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      setCredAlias('');
      setCredSecret('');
      setVaultStatus(`Stored write-only credential in Vault (ref: ${data.credential?.credentialRef}).`);
    } catch (err) {
      setVaultError(err instanceof Error ? err.message : 'Failed to store credential.');
    }
  };

  const memberKeysInSelected = new Set(
    selectedGroup ? selectedGroup.accounts.map(accountKeyOf) : [],
  );
  const assignableAccounts = selectedGroup
    ? allAccounts.filter((acct) => !memberKeysInSelected.has(accountKeyOf(acct)))
    : [];

  return (
    <div className="space-y-2.5" data-constellation-overlay="true">
      {/* Clean borderless transparent custom-group toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 pb-1.5 border-b border-[var(--atax-theme-grid)]">
        <form onSubmit={handleCreate} className="flex flex-wrap items-center gap-2">
          <TextInput
            value={newGroupName}
            onChange={(e) => setNewGroupName(e.target.value)}
            placeholder="Custom group (e.g. Personal, dev@gmail.com)"
            aria-label="New custom group name"
            className="w-56 text-xs bg-transparent border-[var(--atax-theme-node-border)]"
          />
          <TextInput
            type="email"
            value={newGroupEmail}
            onChange={(e) => setNewGroupEmail(e.target.value)}
            placeholder="Optional email auto-match"
            aria-label="Optional email auto-match rule"
            className="w-48 text-xs bg-transparent border-[var(--atax-theme-node-border)]"
          />
          <Button type="submit" variant="secondary" size="sm" className="text-xs">
            <FolderPlus className="w-3.5 h-3.5 mr-1.5" />
            New Group
          </Button>
        </form>

        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[11px] font-mono text-[var(--atax-theme-text-muted)] tabular-nums">
            {groups.length} custom · {ungroupedCount} ungrouped
          </span>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => setShowVaultTools((prev) => !prev)}
            className="text-[11px] font-mono text-[var(--atax-theme-text-muted)] hover:text-[var(--atax-theme-text)]"
          >
            <KeyRound className="w-3 h-3 mr-1" />
            Vault / OAuth
            {showVaultTools ? <ChevronUp className="w-3 h-3 ml-1" /> : <ChevronDown className="w-3 h-3 ml-1" />}
          </Button>
        </div>
      </div>

      {/* Lightweight flat filter/selector row for user-defined groups */}
      {groups.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-mono">
          <button
            type="button"
            onClick={() => onSelectGroup(null)}
            className={`px-2 py-0.5 border-b transition-colors cursor-pointer ${
              selectedGroupId === null
                ? 'border-[var(--atax-theme-accent)] text-[var(--atax-theme-text)]'
                : 'border-transparent text-[var(--atax-theme-text-muted)] hover:text-[var(--atax-theme-text)]'
            }`}
          >
            All ({allAccounts.length})
          </button>
          {groups.map((group) => {
            const active = selectedGroupId === group.groupId;
            return (
              <button
                key={group.groupId}
                type="button"
                onClick={() => onSelectGroup(active ? null : group.groupId)}
                className={`px-2 py-0.5 border-b transition-colors cursor-pointer flex items-center gap-1.5 ${
                  active
                    ? 'border-[var(--atax-theme-accent)] text-[var(--atax-theme-text)]'
                    : 'border-transparent text-[var(--atax-theme-text-muted)] hover:text-[var(--atax-theme-text)]'
                }`}
              >
                <span>{group.displayName}</span>
                {group.emailMatch && (
                  <span className="opacity-70">({group.emailMatch})</span>
                )}
                <span className="tabular-nums opacity-60">{group.accounts.length}</span>
              </button>
            );
          })}
          {ungroupedCount > 0 && (
            <button
              type="button"
              onClick={() => onSelectGroup(selectedGroupId === '__ungrouped__' ? null : '__ungrouped__')}
              className={`px-2 py-0.5 border-b transition-colors cursor-pointer ${
                selectedGroupId === '__ungrouped__'
                  ? 'border-[var(--atax-theme-accent)] text-[var(--atax-theme-text)]'
                  : 'border-transparent text-[var(--atax-theme-text-muted)] hover:text-[var(--atax-theme-text)]'
              }`}
            >
              Ungrouped ({ungroupedCount})
            </button>
          )}
        </div>
      )}

      {/* Selected custom group inline management (no boxy card background) */}
      {selectedGroup && (
        <div className="py-2 px-1 border-b border-[var(--atax-theme-grid)] space-y-2">
          {editingGroupId === selectedGroup.groupId ? (
            <div className="flex flex-wrap items-center gap-2">
              <TextInput
                value={editName}
                onChange={(e) => setEditName(e.target.value)}
                placeholder="Group name"
                className="w-48 text-xs bg-transparent"
              />
              <TextInput
                type="email"
                value={editEmail}
                onChange={(e) => setEditEmail(e.target.value)}
                placeholder="Email auto-match (optional)"
                className="w-52 text-xs bg-transparent"
              />
              <Button variant="secondary" size="sm" onClick={commitEdit}>
                Save
              </Button>
              <Button variant="ghost" size="sm" onClick={() => setEditingGroupId(null)}>
                <X className="w-3.5 h-3.5" />
              </Button>
            </div>
          ) : (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs">
                <span className="font-semibold text-[var(--atax-theme-text)]">{selectedGroup.displayName}</span>
                <span className="ml-2 font-mono text-[11px] text-[var(--atax-theme-text-muted)]">
                  {selectedGroup.emailMatch
                    ? `auto-groups ${selectedGroup.emailMatch}`
                    : 'manual custom group'}
                  {' · '}
                  {Object.keys(selectedGroup.accountsByProvider).length} provider(s) internally
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                {assignableAccounts.length > 0 && (
                  <>
                    <SelectInput
                      value={assignAccountKey}
                      onChange={(e) => setAssignAccountKey(e.target.value)}
                      className="text-xs bg-transparent max-w-[180px]"
                      aria-label="Add account to selected custom group"
                    >
                      <option value="">Add account...</option>
                      {assignableAccounts.map((acct) => {
                        const key = accountKeyOf(acct);
                        return (
                          <option key={key} value={key}>
                            {acct.provider} · {acct.alias}
                          </option>
                        );
                      })}
                    </SelectInput>
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={!assignAccountKey}
                      onClick={() => {
                        if (!assignAccountKey) return;
                        onAssignAccount(selectedGroup.groupId, assignAccountKey);
                        setAssignAccountKey('');
                      }}
                    >
                      Add
                    </Button>
                  </>
                )}
                <Button variant="ghost" size="sm" onClick={() => beginEdit(selectedGroup)}>
                  <Pencil className="w-3 h-3 mr-1" />
                  Edit
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    onDeleteGroup(selectedGroup.groupId);
                    onSelectGroup(null);
                  }}
                >
                  <Trash2 className="w-3 h-3 mr-1" />
                  Delete
                </Button>
              </div>
            </div>
          )}

          {selectedGroup.accounts.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono text-[var(--atax-theme-text-muted)]">
              {selectedGroup.accounts.map((acct) => {
                const key = accountKeyOf(acct);
                const source = selectedGroup.matchSources[key];
                return (
                  <span
                    key={key}
                    className="inline-flex items-center gap-1.5 border border-[var(--atax-theme-node-border)] px-2 py-0.5 rounded-sm text-[var(--atax-theme-text)]"
                  >
                    <span>{acct.provider}:{acct.alias}</span>
                    {source && source !== 'manual' && (
                      <span className="text-[10px] text-[var(--atax-theme-text-muted)]">auto</span>
                    )}
                    <button
                      type="button"
                      aria-label={`Remove ${key} from ${selectedGroup.displayName}`}
                      onClick={() => onRemoveAccount(selectedGroup.groupId, acct)}
                      className="text-[var(--atax-theme-text-muted)] hover:text-[var(--atax-theme-text)] cursor-pointer"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </span>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Collapsible Vault / OAuth helper strip (replaces old brown boxy panel) */}
      {showVaultTools && (
        <div className="py-3 px-1 border-b border-[var(--atax-theme-grid)] space-y-3">
          {vaultError && (
            <div className="text-xs font-mono text-red-300">{vaultError}</div>
          )}
          {vaultStatus && (
            <div className="text-xs font-mono text-emerald-300">{vaultStatus}</div>
          )}

          {(googleSpecs.length > 0 || metaSpecs.length > 0) && (
            <div className="flex flex-wrap gap-2">
              {googleSpecs.map((spec) => (
                <Button
                  key={spec.serviceKey}
                  variant="secondary"
                  size="sm"
                  onClick={() => void handleStartOAuth(spec.serviceKey)}
                >
                  <Link2 className="w-3 h-3 mr-1" />
                  {spec.displayLabel}
                </Button>
              ))}
              {metaSpecs.map((spec) => (
                <Button
                  key={spec.serviceKey}
                  variant="secondary"
                  size="sm"
                  onClick={() => void handleStartOAuth(spec.serviceKey)}
                >
                  <Link2 className="w-3 h-3 mr-1" />
                  {spec.displayLabel}
                </Button>
              ))}
            </div>
          )}

          <form
            onSubmit={handleStoreVaultCredential}
            className="grid grid-cols-1 sm:grid-cols-5 gap-2 items-end"
          >
            <TextInput
              value={credProvider}
              onChange={(e) => setCredProvider(e.target.value)}
              placeholder="Provider (e.g. google)"
              className="text-xs bg-transparent"
            />
            <TextInput
              value={credAlias}
              onChange={(e) => setCredAlias(e.target.value)}
              placeholder="Alias (e.g. PRIMARY)"
              className="text-xs bg-transparent"
            />
            <SelectInput
              value={credType}
              onChange={(e) =>
                setCredType(e.target.value as 'password' | 'oauth' | 'api_key' | 'service_account' | 'provider_custom')
              }
              className="text-xs bg-transparent"
            >
              <option value="password">Password (Vault)</option>
              <option value="oauth">OAuth Token</option>
              <option value="api_key">API Key</option>
              <option value="service_account">Service Account</option>
              <option value="provider_custom">Custom Credential</option>
            </SelectInput>
            <TextInput
              type="password"
              value={credSecret}
              onChange={(e) => setCredSecret(e.target.value)}
              placeholder="Secret (write-only)"
              className="text-xs bg-transparent"
            />
            <Button type="submit" variant="secondary" size="sm">
              <KeyRound className="w-3.5 h-3.5 mr-1.5" />
              Store in Vault
            </Button>
          </form>
        </div>
      )}
    </div>
  );
}
