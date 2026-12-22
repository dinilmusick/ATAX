import React, { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  FolderPlus,
  KeyRound,
  Link2,
  Pencil,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import { Button } from '../ui/Button';
import { SelectInput, Surface, TextInput } from '../ui/Surface';
import { ConstellationTileGrid, type ConstellationMenuGroup } from '../ConstellationTileGrid';
import { ServiceBrandIcon } from '../ServiceBrandIcon';
import { shortConstellationLabel } from '../../utils/constellationLayout';

interface ServiceConnectionItem {
  connectionId: string;
  groupId: string | null;
  provider: string;
  serviceKey: string;
  displayLabel: string;
  authMode: string;
  grantedScopes: string[];
  status: string;
  credentialRef: string | null;
  emailHint: string | null;
}

interface AccountGroupItem {
  groupId: string;
  displayName: string;
  primaryProvider: 'google' | 'meta' | 'github' | 'custom';
  canonicalSubject: string | null;
  identityVerified: boolean;
  emailHint: string | null;
  services: ServiceConnectionItem[];
}

interface OnboardingSpec {
  provider: 'google' | 'meta';
  serviceKey: string;
  displayLabel: string;
  authMode: string;
  officialApiBoundary: string;
}

export function AccountGroupsPanel() {
  const [groups, setGroups] = useState<AccountGroupItem[]>([]);
  const [ungrouped, setUngrouped] = useState<ServiceConnectionItem[]>([]);
  const [googleSpecs, setGoogleSpecs] = useState<OnboardingSpec[]>([]);
  const [metaSpecs, setMetaSpecs] = useState<OnboardingSpec[]>([]);
  const [selectedGroupId, setSelectedGroupId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  // Create group state
  const [newGroupName, setNewGroupName] = useState('');
  const [newGroupProvider, setNewGroupProvider] = useState<'google' | 'meta' | 'github' | 'custom'>('google');

  // Rename state
  const [renameValue, setRenameValue] = useState('');

  // Explicit delete modal state
  const [deleteTarget, setDeleteTarget] = useState<AccountGroupItem | null>(null);
  const [deleteMode, setDeleteMode] = useState<'keep_services_ungrouped' | 'revoke_and_delete_services'>(
    'keep_services_ungrouped'
  );

  // Write-only password/credential modal state
  const [credAlias, setCredAlias] = useState('');
  const [credProvider, setCredProvider] = useState('google');
  const [credType, setCredType] = useState<'password' | 'oauth' | 'api_key' | 'service_account' | 'provider_custom'>('password');
  const [credSecret, setCredSecret] = useState('');

  const loadGroups = useCallback(async () => {
    try {
      const res = await fetch('/api/accounts/groups', { credentials: 'include' });
      if (!res.ok) return;
      const data = await res.json();
      setGroups(Array.isArray(data.groups) ? data.groups : []);
      setUngrouped(Array.isArray(data.ungroupedServices) ? data.ungroupedServices : []);
      setGoogleSpecs(Array.isArray(data.onboardingCatalog?.google) ? data.onboardingCatalog.google : []);
      setMetaSpecs(Array.isArray(data.onboardingCatalog?.meta) ? data.onboardingCatalog.meta : []);
    } catch {
      // Non-fatal if settings session is still locked
    }
  }, []);

  useEffect(() => {
    void loadGroups();
  }, [loadGroups]);

  const selectedGroup = groups.find((g) => g.groupId === selectedGroupId) || null;

  const handleCreateGroup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newGroupName.trim()) return;
    setError(null);
    setStatusMessage(null);
    try {
      const res = await fetch('/api/accounts/groups', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          displayName: newGroupName.trim(),
          primaryProvider: newGroupProvider,
          emailHint: newGroupName.includes('@') ? newGroupName.trim() : null,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      setNewGroupName('');
      if (data.group?.groupId) setSelectedGroupId(data.group.groupId);
      setStatusMessage(`Account group "${data.group?.displayName}" created.`);
      await loadGroups();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create group.');
    }
  };

  const handleRenameGroup = async () => {
    if (!selectedGroup || !renameValue.trim()) return;
    setError(null);
    try {
      const res = await fetch(`/api/accounts/groups/${encodeURIComponent(selectedGroup.groupId)}`, {
        method: 'PATCH',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ displayName: renameValue.trim() }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      setRenameValue('');
      setStatusMessage('Group renamed.');
      await loadGroups();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to rename group.');
    }
  };

  const handleConfirmDeleteGroup = async () => {
    if (!deleteTarget) return;
    setError(null);
    try {
      const res = await fetch(`/api/accounts/groups/${encodeURIComponent(deleteTarget.groupId)}`, {
        method: 'DELETE',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ deleteMode }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      if (selectedGroupId === deleteTarget.groupId) setSelectedGroupId(null);
      setDeleteTarget(null);
      setStatusMessage(
        deleteMode === 'keep_services_ungrouped'
          ? 'Group deleted; child services preserved as ungrouped.'
          : 'Group deleted and child service credentials revoked.'
      );
      await loadGroups();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete group.');
    }
  };

  const handleStartOAuth = async (serviceKey: string) => {
    setError(null);
    try {
      const res = await fetch('/api/accounts/oauth/start', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          serviceKey,
          groupId: selectedGroup?.groupId || null,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      setStatusMessage(`OAuth consent prepared for ${serviceKey} (${data.officialApiBoundary}).`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to start OAuth flow.');
    }
  };

  const handleStoreVaultCredential = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!credAlias.trim() || !credSecret) return;
    setError(null);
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
          groupId: selectedGroup?.groupId || null,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      setCredAlias('');
      setCredSecret('');
      setStatusMessage(`Stored write-only credential in Vault (ref: ${data.credential?.credentialRef}).`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to store credential.');
    }
  };

  return (
    <Surface className="p-4 mb-5">
      <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
        <div>
          <h3 className="font-display text-xs uppercase tracking-wider font-bold flex items-center gap-1.5">
            <ShieldCheck className="w-4 h-4 text-[var(--atax-theme-accent)]" />
            Account Groups &amp; Unified Vault Credentials
          </h3>
          <p className="text-[11px] text-[var(--atax-theme-text-muted)]">
            Group Google (Gmail, Drive, Calendar, Cloud, AI Studio) and Meta (Instagram, WhatsApp) services under verified identities. Existing GitHub accounts remain intact below.
          </p>
        </div>
      </div>

      {error && (
        <div className="text-xs font-mono text-red-300 bg-red-500/10 border border-red-500/30 px-2.5 py-1.5 rounded-xs mb-3">
          {error}
        </div>
      )}
      {statusMessage && (
        <div className="text-xs font-mono text-emerald-300 bg-emerald-500/10 border border-emerald-500/30 px-2.5 py-1.5 rounded-xs mb-3">
          {statusMessage}
        </div>
      )}

      {/* Create Group Bar */}
      <form onSubmit={handleCreateGroup} className="flex flex-wrap items-center gap-2 mb-4">
        <TextInput
          value={newGroupName}
          onChange={(e) => setNewGroupName(e.target.value)}
          placeholder="New group name (e.g. xyz@gmail.com)"
          className="max-w-xs"
        />
        <SelectInput
          value={newGroupProvider}
          onChange={(e) => setNewGroupProvider(e.target.value as 'google' | 'meta' | 'github' | 'custom')}
          className="max-w-[160px]"
        >
          <option value="google">Google Group</option>
          <option value="meta">Meta Group</option>
          <option value="github">GitHub Group</option>
          <option value="custom">Custom Group</option>
        </SelectInput>
        <Button type="submit" variant="primary">
          <FolderPlus className="w-3.5 h-3.5 mr-1.5" />
          Create Group
        </Button>
      </form>

      {/* Group-First Constellation Menu */}
      <div className="mb-4">
        <ConstellationTileGrid
          compact
          showThemeSwitcher={false}
          ariaLabel="Account Groups Constellation Menu"
          emptyText="No account groups yet. Create a group above or onboard a Google/Meta service below."
          selectedItemId={selectedGroupId}
          hoverHint="Hover for details · Click to inspect services"
          groups={(() => {
            const byProvider = new Map<string, ConstellationMenuGroup>();
            for (const g of groups) {
              const key = g.primaryProvider;
              let cluster = byProvider.get(key);
              if (!cluster) {
                cluster = {
                  id: `acct-group-${key}`,
                  label: `${key.toUpperCase()} Groups`,
                  motif: 'cluster',
                  tone: key === 'meta' ? 'accent' : key === 'github' ? 'secondary' : 'primary',
                  items: [],
                };
                byProvider.set(key, cluster);
              }
              cluster.items.push({
                id: g.groupId,
                title: g.displayName,
                shortLabel: shortConstellationLabel(g.displayName, 14),
                subtitle: `${g.primaryProvider.toUpperCase()} Group`,
                description: `${g.services.length} connected service${g.services.length === 1 ? '' : 's'} · ${g.identityVerified ? 'Verified subject' : 'Manual group'}`,
                statusLabel: g.identityVerified ? 'Verified' : 'Manual',
                icon: <ServiceBrandIcon providerId={g.primaryProvider} className="w-5 h-5" />,
                selected: selectedGroupId === g.groupId,
                onClick: () => setSelectedGroupId(g.groupId),
                onDoubleClick: () => setSelectedGroupId(g.groupId),
              });
            }
            return [...byProvider.values()];
          })()}
        />
      </div>

      {/* Selected Group Details & Service Tiles */}
      {selectedGroup && (
        <div className="border border-[var(--atax-theme-node-border)] rounded-xs p-3 mb-4 bg-black/20">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
            <div>
              <div className="font-mono text-xs font-bold">{selectedGroup.displayName}</div>
              <div className="text-[10px] font-mono text-[var(--atax-theme-text-muted)]">
                Provider: {selectedGroup.primaryProvider} · Subject: {selectedGroup.canonicalSubject || 'unverified/manual'}
              </div>
            </div>
            <div className="flex items-center gap-2">
              <TextInput
                value={renameValue}
                onChange={(e) => setRenameValue(e.target.value)}
                placeholder="Rename group..."
                className="max-w-[160px]"
              />
              <Button variant="secondary" onClick={() => void handleRenameGroup()}>
                <Pencil className="w-3 h-3 mr-1" />
                Rename
              </Button>
              <Button variant="secondary" onClick={() => setDeleteTarget(selectedGroup)}>
                <Trash2 className="w-3 h-3 mr-1" />
                Delete Group
              </Button>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
            {selectedGroup.services.map((svc) => (
              <div
                key={svc.connectionId}
                className="p-2 border border-[var(--atax-theme-node-border)] rounded-xs text-xs flex items-center justify-between"
              >
                <div>
                  <div className="font-semibold flex items-center gap-1">
                    <CheckCircle2 className="w-3 h-3 text-emerald-400" />
                    {svc.displayLabel}
                  </div>
                  <div className="text-[10px] font-mono text-[var(--atax-theme-text-muted)]">
                    {svc.authMode} · {svc.status}
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Official Google & Meta Onboarding Tiles */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-3 mb-4">
        <div className="border border-[var(--atax-theme-node-border)] rounded-xs p-3">
          <div className="text-[11px] font-mono uppercase text-[var(--atax-theme-text-muted)] mb-2">
            Google Services (Priority 1 · Official OAuth)
          </div>
          <div className="flex flex-wrap gap-1.5">
            {googleSpecs.map((spec) => (
              <Button
                key={spec.serviceKey}
                variant="secondary"
                onClick={() => void handleStartOAuth(spec.serviceKey)}
              >
                <Link2 className="w-3 h-3 mr-1" />
                {spec.displayLabel}
              </Button>
            ))}
          </div>
        </div>
        <div className="border border-[var(--atax-theme-node-border)] rounded-xs p-3">
          <div className="text-[11px] font-mono uppercase text-[var(--atax-theme-text-muted)] mb-2">
            Meta Ecosystem (Official Graph / Cloud APIs)
          </div>
          <div className="flex flex-wrap gap-1.5">
            {metaSpecs.map((spec) => (
              <Button
                key={spec.serviceKey}
                variant="secondary"
                onClick={() => void handleStartOAuth(spec.serviceKey)}
              >
                <Link2 className="w-3 h-3 mr-1" />
                {spec.displayLabel}
              </Button>
            ))}
          </div>
        </div>
      </div>

      {/* Write-Only Vault Password / Credential Entry */}
      <form
        onSubmit={handleStoreVaultCredential}
        className="border border-[var(--atax-theme-node-border)] rounded-xs p-3 grid grid-cols-1 md:grid-cols-5 gap-2 items-end"
      >
        <div>
          <label className="block text-[10px] font-mono uppercase text-[var(--atax-theme-text-muted)] mb-1">
            Provider
          </label>
          <TextInput value={credProvider} onChange={(e) => setCredProvider(e.target.value)} placeholder="google" />
        </div>
        <div>
          <label className="block text-[10px] font-mono uppercase text-[var(--atax-theme-text-muted)] mb-1">
            Alias
          </label>
          <TextInput value={credAlias} onChange={(e) => setCredAlias(e.target.value)} placeholder="PRIMARY_LOGIN" />
        </div>
        <div>
          <label className="block text-[10px] font-mono uppercase text-[var(--atax-theme-text-muted)] mb-1">
            Type
          </label>
          <SelectInput
            value={credType}
            onChange={(e) =>
              setCredType(e.target.value as 'password' | 'oauth' | 'api_key' | 'service_account' | 'provider_custom')
            }
          >
            <option value="password">Password (Vault)</option>
            <option value="oauth">OAuth Token</option>
            <option value="api_key">API Key</option>
            <option value="service_account">Service Account</option>
            <option value="provider_custom">Custom Credential</option>
          </SelectInput>
        </div>
        <div>
          <label className="block text-[10px] font-mono uppercase text-[var(--atax-theme-text-muted)] mb-1">
            Secret (Write-Only)
          </label>
          <TextInput
            type="password"
            value={credSecret}
            onChange={(e) => setCredSecret(e.target.value)}
            placeholder="Stored encrypted in Vault"
          />
        </div>
        <Button type="submit" variant="primary">
          <KeyRound className="w-3.5 h-3.5 mr-1.5" />
          Store in Vault
        </Button>
      </form>

      {ungrouped.length > 0 && (
        <div className="mt-3 text-[11px] font-mono text-[var(--atax-theme-text-muted)]">
          Ungrouped services: {ungrouped.map((u) => u.displayLabel).join(', ')}
        </div>
      )}

      {/* Explicit Group Deletion Modal */}
      {deleteTarget && (
        <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4">
          <Surface className="max-w-md w-full p-5">
            <h4 className="font-display text-sm uppercase tracking-wider font-bold mb-2">
              Delete Account Group: {deleteTarget.displayName}
            </h4>
            <p className="text-xs text-[var(--atax-theme-text-muted)] mb-3">
              Choose explicitly what happens to the {deleteTarget.services.length} connected service(s) in this group:
            </p>
            <div className="flex flex-col gap-2 mb-4 text-xs">
              <label className="flex items-start gap-2 cursor-pointer">
                <input
                  type="radio"
                  name="deleteMode"
                  checked={deleteMode === 'keep_services_ungrouped'}
                  onChange={() => setDeleteMode('keep_services_ungrouped')}
                />
                <span>
                  <strong>Keep services ungrouped</strong> — remove only the group container; credentials stay active.
                </span>
              </label>
              <label className="flex items-start gap-2 cursor-pointer">
                <input
                  type="radio"
                  name="deleteMode"
                  checked={deleteMode === 'revoke_and_delete_services'}
                  onChange={() => setDeleteMode('revoke_and_delete_services')}
                />
                <span>
                  <strong>Revoke &amp; delete all services</strong> — revoke Vault credentials and delete child connections.
                </span>
              </label>
            </div>
            <div className="flex justify-end gap-2">
              <Button variant="secondary" onClick={() => setDeleteTarget(null)}>
                Cancel
              </Button>
              <Button variant="primary" onClick={() => void handleConfirmDeleteGroup()}>
                Confirm Delete
              </Button>
            </div>
          </Surface>
        </div>
      )}
    </Surface>
  );
}
