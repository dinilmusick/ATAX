import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  Download,
  KeyRound,
  Laptop,
  Moon,
  Palette,
  ShieldCheck,
  Smartphone,
  Sun,
  Lock,
  RefreshCw,
  Trash2,
  Unlock,
  Upload,
  XCircle,
} from 'lucide-react';
import {
  PROVIDER_CATALOG,
  type ProviderCatalogEntry,
} from '../libraries/providerCatalog';
import type {
  ProviderAccountSummary,
  ProviderTestResult,
  SettingsStatusResponse,
} from '../types/substrate';
import { AccountsTilesView } from './settings/AccountsTilesView';
import { CapabilityDetailDrawer, type UpdateAccountPayload } from './settings/CapabilityDetailDrawer';
import { AtaxRemoteDownloadModal } from './AtaxRemoteDownloadModal';
import { useATAXTheme } from '../theme/ATAXTheme';
import { Button } from './ui/Button';
import { IconButton } from './IconButton';
import { SelectInput, TextInput } from './ui/Surface';

interface SettingsViewProps {
  refreshTick?: number;
  onLoadingChange?: (loading: boolean) => void;
}

interface PendingRemoteEnrollment {
  session_id: string;
  user_code: string;
  worker_id: string;
  hostname?: string | null;
  platform?: string | null;
  arch?: string | null;
  status: string;
  expires_at?: string | null;
  created_at?: string | null;
}

interface RemoteDeviceToken {
  token_id: string;
  worker_id: string;
  platform?: string | null;
  hostname?: string | null;
  approved_by?: string | null;
  revoked?: boolean;
  created_at?: string | null;
  last_used_at?: string | null;
}

async function jsonResponse<T>(response: Response): Promise<T> {
  const text = await response.text();
  if (!text.trim()) return {} as T;
  try {
    return JSON.parse(text) as T;
  } catch {
    return {} as T;
  }
}

export function SettingsView({ refreshTick = 0, onLoadingChange }: SettingsViewProps) {
  const { themeId, mode, theme, availableThemes, setThemeId, setMode, refreshThemes } = useATAXTheme();
  const [status, setStatus] = useState<SettingsStatusResponse | null>(null);
  const [loadingStatus, setLoadingStatus] = useState(true);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [passkey, setPasskey] = useState('');
  const [unlocking, setUnlocking] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  const [accounts, setAccounts] = useState<ProviderAccountSummary[]>([]);
  const [loadingAccounts, setLoadingAccounts] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [testResults, setTestResults] = useState<Record<string, ProviderTestResult>>({});
  const [rotateTarget, setRotateTarget] = useState<ProviderAccountSummary | null>(null);
  const [ataxStorageAccount, setAtaxStorageAccount] = useState<{
    configured: boolean;
    alias: string | null;
    owner: string | null;
    skillsOnlyRepo: string;
    capabilitiesRepo: string;
    updatedAt?: string | null;
  }>({
    configured: false,
    alias: null,
    owner: null,
    skillsOnlyRepo: 'atax-skills-capabilities',
    capabilitiesRepo: 'atax-capabilities',
    updatedAt: null,
  });
  const [ataxStorageDraft, setAtaxStorageDraft] = useState<{
    alias: string;
    owner: string;
    skillsOnlyRepo: string;
    capabilitiesRepo: string;
  }>({
    alias: '',
    owner: '',
    skillsOnlyRepo: 'atax-skills-capabilities',
    capabilitiesRepo: 'atax-capabilities',
  });
  const [savingAtaxStorage, setSavingAtaxStorage] = useState(false);
  const [ataxStorageNotice, setAtaxStorageNotice] = useState<string | null>(null);
  const [drawerState, setDrawerState] = useState<{
    entry: ProviderCatalogEntry;
    account: ProviderAccountSummary;
  } | null>(null);

  const [exporting, setExporting] = useState(false);
  const [importing, setImporting] = useState(false);
  const [transferNotice, setTransferNotice] = useState<string | null>(null);
  const [remoteDownloadOpen, setRemoteDownloadOpen] = useState(false);
  const [pendingEnrollments, setPendingEnrollments] = useState<PendingRemoteEnrollment[]>([]);
  const [pairedTokens, setPairedTokens] = useState<RemoteDeviceToken[]>([]);
  const [loadingRemotes, setLoadingRemotes] = useState(false);
  const [remoteActionKey, setRemoteActionKey] = useState<string | null>(null);
  const [remoteCodeInput, setRemoteCodeInput] = useState('');
  const [remoteNotice, setRemoteNotice] = useState<string | null>(null);
  const [remoteError, setRemoteError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const loadStatus = useCallback(async (): Promise<SettingsStatusResponse | null> => {
    setLoadingStatus(true);
    onLoadingChange?.(true);
    setStatusError(null);
    try {
      const res = await fetch('/api/settings/status', { cache: 'no-store' });
      const data = await jsonResponse<SettingsStatusResponse & { error?: string }>(res);
      if (!res.ok && data?.backend === undefined) {
        throw new Error(data.error || `Status unavailable (HTTP ${res.status})`);
      }
      setStatus(data);
      if (res.status >= 500 && !data.backend?.reachable) {
        setStatusError('Settings backend is currently unavailable.');
      }
      return data;
    } catch (err) {
      setStatusError(err instanceof Error ? err.message : 'Unable to reach settings backend.');
      return null;
    } finally {
      setLoadingStatus(false);
      onLoadingChange?.(false);
    }
  }, [onLoadingChange]);

  const authenticated = Boolean(status?.authentication.authenticated);

  const loadAccounts = useCallback(async () => {
    if (!authenticated) {
      setAccounts([]);
      return;
    }
    setLoadingAccounts(true);
    try {
      let res = await fetch('/api/settings/capabilities/overview', { cache: 'no-store' });
      if (res.status === 404 || res.status === 501) {
        res = await fetch('/api/settings/providers', { cache: 'no-store' });
      }
      const data = await jsonResponse<{ accounts?: ProviderAccountSummary[]; error?: string }>(res);
      if (res.status === 401) {
        await loadStatus();
        return;
      }
      if (!res.ok) throw new Error(data.error || `Accounts unavailable (HTTP ${res.status})`);
      setAccounts(Array.isArray(data.accounts) ? data.accounts : []);
    } catch (err) {
      setStatusError(err instanceof Error ? err.message : 'Unable to load accounts.');
    } finally {
      setLoadingAccounts(false);
    }
  }, [authenticated, loadStatus]);

  const loadRemotePairingState = useCallback(async () => {
    if (!authenticated) {
      setPendingEnrollments([]);
      setPairedTokens([]);
      return;
    }
    setLoadingRemotes(true);
    setRemoteError(null);
    try {
      const [pendingRes, tokensRes] = await Promise.all([
        fetch('/api/local-workers/enroll/pending', { cache: 'no-store', credentials: 'include' }),
        fetch('/api/local-workers/tokens', { cache: 'no-store', credentials: 'include' }),
      ]);
      if (pendingRes.status === 401 || tokensRes.status === 401) {
        await loadStatus();
        return;
      }
      const pendingData = await jsonResponse<{ enrollments?: PendingRemoteEnrollment[]; error?: string }>(pendingRes);
      const tokensData = await jsonResponse<{ tokens?: RemoteDeviceToken[]; error?: string }>(tokensRes);
      if (!pendingRes.ok) {
        throw new Error(pendingData.error || `Pending enrollments unavailable (HTTP ${pendingRes.status})`);
      }
      setPendingEnrollments(Array.isArray(pendingData.enrollments) ? pendingData.enrollments : []);
      if (tokensRes.ok) {
        const list = Array.isArray(tokensData.tokens) ? tokensData.tokens : [];
        setPairedTokens(list.filter((t) => !t.revoked));
      }
    } catch (err) {
      setRemoteError(err instanceof Error ? err.message : 'Unable to load ATAX Remote pairing state.');
    } finally {
      setLoadingRemotes(false);
    }
  }, [authenticated, loadStatus]);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus, refreshTick]);

  useEffect(() => {
    void loadAccounts();
  }, [loadAccounts, refreshTick]);

  useEffect(() => {
    void loadRemotePairingState();
  }, [loadRemotePairingState, refreshTick]);

  const handleApproveEnrollment = async (payload: { sessionId?: string; userCode?: string }) => {
    const code = (payload.userCode || '').trim().toUpperCase();
    const sessionId = (payload.sessionId || '').trim();
    if (!code && !sessionId) {
      setRemoteError('Enter a pairing code to approve.');
      return;
    }
    const key = sessionId || code;
    setRemoteActionKey(`approve:${key}`);
    setRemoteError(null);
    setRemoteNotice(null);
    try {
      const res = await fetch('/api/local-workers/enroll/approve', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...(sessionId ? { sessionId } : {}),
          ...(code ? { userCode: code } : {}),
        }),
      });
      const data = await jsonResponse<{ worker_id?: string; user_code?: string; error?: string }>(res);
      if (res.status === 401) {
        await loadStatus();
        return;
      }
      if (!res.ok) {
        throw new Error(data.error || `Approval failed (HTTP ${res.status})`);
      }
      setRemoteCodeInput('');
      setRemoteNotice(`Approved device ${data.worker_id || code || sessionId}. Scoped key pushed automatically.`);
      await loadRemotePairingState();
    } catch (err) {
      setRemoteError(err instanceof Error ? err.message : 'Unable to approve device.');
    } finally {
      setRemoteActionKey(null);
    }
  };

  const handleDenyEnrollment = async (enrollment: PendingRemoteEnrollment) => {
    setRemoteActionKey(`deny:${enrollment.session_id}`);
    setRemoteError(null);
    setRemoteNotice(null);
    try {
      const res = await fetch('/api/local-workers/enroll/deny', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: enrollment.session_id, userCode: enrollment.user_code }),
      });
      const data = await jsonResponse<{ error?: string }>(res);
      if (res.status === 401) {
        await loadStatus();
        return;
      }
      if (!res.ok) {
        throw new Error(data.error || `Deny failed (HTTP ${res.status})`);
      }
      setRemoteNotice(`Denied pairing request for ${enrollment.worker_id} (${enrollment.user_code}).`);
      await loadRemotePairingState();
    } catch (err) {
      setRemoteError(err instanceof Error ? err.message : 'Unable to deny device.');
    } finally {
      setRemoteActionKey(null);
    }
  };

  const handleRevokeRemoteToken = async (token: RemoteDeviceToken) => {
    setRemoteActionKey(`revoke:${token.token_id}`);
    setRemoteError(null);
    setRemoteNotice(null);
    try {
      const res = await fetch('/api/local-workers/tokens/revoke', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tokenId: token.token_id }),
      });
      const data = await jsonResponse<{ error?: string }>(res);
      if (res.status === 401) {
        await loadStatus();
        return;
      }
      if (!res.ok) {
        throw new Error(data.error || `Revoke failed (HTTP ${res.status})`);
      }
      setRemoteNotice(`Revoked device token for ${token.worker_id}.`);
      await loadRemotePairingState();
    } catch (err) {
      setRemoteError(err instanceof Error ? err.message : 'Unable to revoke device token.');
    } finally {
      setRemoteActionKey(null);
    }
  };

  const handleUnlock = async (event: React.FormEvent) => {
    event.preventDefault();
    setAuthError(null);
    if (passkey.length < 12) {
      setAuthError('Passkey must be at least 12 characters.');
      return;
    }
    setUnlocking(true);
    try {
      const res = await fetch('/api/settings/auth/unlock', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ passkey }),
      });
      const data = await jsonResponse<{ error?: string }>(res);
      if (!res.ok) {
        throw new Error(data.error || `Authentication failed (HTTP ${res.status}).`);
      }
      setPasskey('');
      const refreshed = await loadStatus();
      if (refreshed && !refreshed.authentication?.authenticated) {
        setAuthError('Passkey verified, but browser blocked the session cookie.');
      }
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Unable to unlock Settings & Accounts.');
    } finally {
      setUnlocking(false);
    }
  };

  const handleLock = async () => {
    await fetch('/api/settings/auth/logout', { method: 'POST' }).catch(() => undefined);
    setAccounts([]);
    setPendingEnrollments([]);
    setPairedTokens([]);
    setRemoteDownloadOpen(false);
    setRemoteNotice(null);
    setRemoteError(null);
    setRemoteCodeInput('');
    setDrawerState(null);
    setRotateTarget(null);
    setPasskey('');
    setTransferNotice(null);
    await loadStatus();
  };

  const handleExportCredentials = async () => {
    setExporting(true);
    setStatusError(null);
    setTransferNotice(null);
    try {
      const res = await fetch('/api/settings/credentials/export', { cache: 'no-store' });
      const data = await jsonResponse<{
        schemaVersion?: string;
        credentials?: unknown[];
        skippedWithoutSecret?: Array<{ provider: string; alias: string }>;
        error?: string;
      }>(res);
      if (res.status === 401) {
        await loadStatus();
        return;
      }
      if (!res.ok) {
        throw new Error(data.error || `Export failed (HTTP ${res.status})`);
      }

      const jsonText = JSON.stringify(data, null, 2);
      const blob = new Blob([jsonText], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const dateStr = new Date().toISOString().slice(0, 10);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `atax-credentials-${dateStr}.json`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);

      const exportedCount = Array.isArray(data.credentials) ? data.credentials.length : 0;
      const skippedCount = Array.isArray(data.skippedWithoutSecret)
        ? data.skippedWithoutSecret.length
        : 0;
      setTransferNotice(
        skippedCount > 0
          ? `Exported ${exportedCount} credential(s) to JSON (${skippedCount} disabled account(s) skipped).`
          : `Exported ${exportedCount} credential(s) to JSON.`
      );
    } catch (err) {
      setStatusError(err instanceof Error ? err.message : 'Unable to export credentials.');
    } finally {
      setExporting(false);
    }
  };

  const handleImportFiles = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const files = event.target.files ? Array.from(event.target.files) : [];
    event.target.value = '';
    if (files.length === 0) return;

    setImporting(true);
    setStatusError(null);
    setTransferNotice(null);

    try {
      const combinedCredentials: unknown[] = [];
      for (const file of files) {
        const text = await file.text();
        let parsed: unknown;
        try {
          parsed = JSON.parse(text);
        } catch {
          throw new Error(`"${file.name}" is not valid JSON.`);
        }
        if (Array.isArray(parsed)) {
          combinedCredentials.push(...parsed);
        } else if (parsed && typeof parsed === 'object') {
          const obj = parsed as Record<string, unknown>;
          if (Array.isArray(obj.credentials)) {
            combinedCredentials.push(...obj.credentials);
          } else if (Array.isArray(obj.accounts)) {
            combinedCredentials.push(...obj.accounts);
          } else {
            throw new Error(`"${file.name}" must contain a "credentials" array.`);
          }
        } else {
          throw new Error(`"${file.name}" must be a JSON object or array.`);
        }
      }

      const res = await fetch('/api/settings/credentials/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          schemaVersion: 'atax-credentials.v1',
          credentials: combinedCredentials,
        }),
      });
      const data = await jsonResponse<{
        added?: number;
        skippedExisting?: number;
        invalid?: number;
        error?: string;
      }>(res);
      if (res.status === 401) {
        await loadStatus();
        return;
      }
      if (!res.ok) {
        throw new Error(data.error || `Import failed (HTTP ${res.status})`);
      }

      const added = data.added ?? 0;
      const skipped = data.skippedExisting ?? 0;
      const invalid = data.invalid ?? 0;
      setTransferNotice(
        `Imported ${files.length} file(s): ${added} added, ${skipped} existing skipped${invalid > 0 ? `, ${invalid} invalid` : ''}.`
      );
      await loadAccounts();
    } catch (err) {
      setStatusError(err instanceof Error ? err.message : 'Unable to import credentials JSON.');
    } finally {
      setImporting(false);
    }
  };

  const handleSaveAccount = async (input: {
    provider: string;
    alias: string;
    accountId: string | null;
    credential: string;
    metadata: Record<string, unknown>;
  }) => {
    const res = await fetch('/api/settings/providers', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...input, enabled: true }),
    });
    const data = await jsonResponse<{ error?: string }>(res);
    if (res.status === 401) {
      await loadStatus();
      throw new Error('Instance authentication expired.');
    }
    if (!res.ok) throw new Error(data.error || `Save failed (HTTP ${res.status})`);
    await loadAccounts();
  };

  const handleUpdateAccount = async (
    original: ProviderAccountSummary,
    updates: UpdateAccountPayload
  ) => {
    const key = `${original.provider}:${original.alias}`;
    setBusyKey(key);
    try {
      const res = await fetch(
        `/api/settings/providers/${encodeURIComponent(original.provider)}/${encodeURIComponent(original.alias)}`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(updates),
        }
      );
      const data = await jsonResponse<{
        account?: { provider?: string; alias?: string; accountId?: string | null; metadata?: Record<string, unknown> };
        error?: string;
      }>(res);
      if (res.status === 401) {
        await loadStatus();
        throw new Error('Instance authentication expired.');
      }
      if (!res.ok) throw new Error(data.error || `Update failed (HTTP ${res.status})`);

      const nextProvider = data.account?.provider || updates.provider;
      const nextAlias = data.account?.alias || updates.alias;
      const nextEntry =
        PROVIDER_CATALOG.find((p) => p.id === nextProvider) || drawerState?.entry;
      if (nextEntry) {
        setDrawerState({
          entry: nextEntry,
          account: {
            ...original,
            provider: nextProvider,
            alias: nextAlias,
            accountId: data.account?.accountId ?? updates.accountId,
            metadata: data.account?.metadata ?? original.metadata,
          },
        });
      }
      await loadAccounts();
    } finally {
      setBusyKey(null);
    }
  };

  const handleTestAccount = async (account: ProviderAccountSummary) => {
    const key = `${account.provider}:${account.alias}`;
    setBusyKey(key);
    try {
      const res = await fetch(
        `/api/settings/providers/${encodeURIComponent(account.provider)}/${encodeURIComponent(account.alias)}/test`,
        { method: 'POST' }
      );
      const data = await jsonResponse<ProviderTestResult & { error?: string }>(res);
      if (res.status === 401) {
        await loadStatus();
        return;
      }
      if (!res.ok) throw new Error(data.error || `Probe failed (HTTP ${res.status})`);
      setTestResults((prev) => ({ ...prev, [key]: data }));
      await loadAccounts();
    } catch (err) {
      setTestResults((prev) => ({
        ...prev,
        [key]: {
          ok: false,
          provider: account.provider,
          alias: account.alias,
          statusCode: 502,
          summary: err instanceof Error ? err.message : 'Account verification failed.',
          checkedAt: new Date().toISOString(),
        },
      }));
    } finally {
      setBusyKey(null);
    }
  };

  const handleRefreshUsage = async (account: ProviderAccountSummary) => {
    const key = `${account.provider}:${account.alias}`;
    setBusyKey(key);
    try {
      const cap = Object.keys(account.capabilities || {})[0];
      const qs = cap ? `?capability=${encodeURIComponent(cap)}` : '';
      const res = await fetch(
        `/api/settings/providers/${encodeURIComponent(account.provider)}/${encodeURIComponent(account.alias)}/usage${qs}`,
        { cache: 'no-store' }
      );
      if (res.status === 401) {
        await loadStatus();
        return;
      }
      await loadAccounts();
    } finally {
      setBusyKey(null);
    }
  };

  const handleToggleAccount = async (account: ProviderAccountSummary) => {
    const key = `${account.provider}:${account.alias}`;
    setBusyKey(key);
    try {
      const res = await fetch(
        `/api/settings/providers/${encodeURIComponent(account.provider)}/${encodeURIComponent(account.alias)}/enabled`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ enabled: !account.enabled }),
        }
      );
      if (res.status === 401) {
        await loadStatus();
        return;
      }
      await loadAccounts();
    } finally {
      setBusyKey(null);
    }
  };

  const handleDeleteAccount = async (account: ProviderAccountSummary) => {
    const key = `${account.provider}:${account.alias}`;
    setBusyKey(key);
    try {
      const res = await fetch(
        `/api/settings/providers/${encodeURIComponent(account.provider)}/${encodeURIComponent(account.alias)}`,
        { method: 'DELETE' }
      );
      if (res.status === 401) {
        await loadStatus();
        return;
      }
      setDrawerState(null);
      await loadAccounts();
    } finally {
      setBusyKey(null);
    }
  };

  const loadAtaxStorageAccount = useCallback(async () => {
    try {
      const res = await fetch('/api/domain-space/atax-github-account');
      if (!res.ok) return;
      const data = await jsonResponse<{
        account?: {
          configured?: boolean;
          alias?: string | null;
          owner?: string | null;
          skillsOnlyRepo?: string;
          capabilitiesRepo?: string;
          updatedAt?: string | null;
        };
      }>(res);
      const acct = data.account;
      if (acct) {
        const next = {
          configured: Boolean(acct.configured && acct.alias && acct.owner),
          alias: acct.alias ?? null,
          owner: acct.owner ?? null,
          skillsOnlyRepo: acct.skillsOnlyRepo || 'atax-skills-capabilities',
          capabilitiesRepo: acct.capabilitiesRepo || 'atax-capabilities',
          updatedAt: acct.updatedAt ?? null,
        };
        setAtaxStorageAccount(next);
        setAtaxStorageDraft({
          alias: next.alias || '',
          owner: next.owner || '',
          skillsOnlyRepo: next.skillsOnlyRepo,
          capabilitiesRepo: next.capabilitiesRepo,
        });
      }
    } catch {
      // Ignore offline fetch error
    }
  }, []);

  useEffect(() => {
    void loadAtaxStorageAccount();
  }, [loadAtaxStorageAccount, refreshTick]);

  const handleSaveAtaxStorageAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    setAtaxStorageNotice(null);
    if (!ataxStorageDraft.alias.trim() || !ataxStorageDraft.owner.trim()) {
      setAtaxStorageNotice('Select a dedicated GitHub account and enter its GitHub owner/username.');
      return;
    }
    setSavingAtaxStorage(true);
    try {
      const res = await fetch('/api/domain-space/atax-github-account', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          alias: ataxStorageDraft.alias.trim(),
          owner: ataxStorageDraft.owner.trim(),
          skillsOnlyRepo: ataxStorageDraft.skillsOnlyRepo.trim() || 'atax-skills-capabilities',
          capabilitiesRepo: ataxStorageDraft.capabilitiesRepo.trim() || 'atax-capabilities',
        }),
      });
      const data = await jsonResponse<{ account?: typeof ataxStorageAccount; error?: string }>(res);
      if (!res.ok) throw new Error(data.error || 'Failed to save ATAX Storage GitHub Account.');
      if (data.account) {
        setAtaxStorageAccount(data.account);
      }
      setAtaxStorageNotice('ATAX Storage GitHub Account updated.');
    } catch (err) {
      setAtaxStorageNotice(err instanceof Error ? err.message : 'Unable to save ATAX Storage GitHub Account.');
    } finally {
      setSavingAtaxStorage(false);
    }
  };

  const handleClearAtaxStorageAccount = async () => {
    setSavingAtaxStorage(true);
    setAtaxStorageNotice(null);
    try {
      const res = await fetch('/api/domain-space/atax-github-account', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ clear: true }),
      });
      const data = await jsonResponse<{ account?: typeof ataxStorageAccount }>(res);
      if (res.ok && data.account) {
        setAtaxStorageAccount(data.account);
        setAtaxStorageDraft({
          alias: '',
          owner: '',
          skillsOnlyRepo: data.account.skillsOnlyRepo || 'atax-skills-capabilities',
          capabilitiesRepo: data.account.capabilitiesRepo || 'atax-capabilities',
        });
        setAtaxStorageNotice('ATAX Storage GitHub Account cleared.');
      }
    } finally {
      setSavingAtaxStorage(false);
    }
  };

  const githubAccounts = accounts.filter((a) => a.provider === 'github');

  const activeDrawerAccount = drawerState
    ? accounts.find(
        (a) =>
          a.provider === drawerState.account.provider && a.alias === drawerState.account.alias
      ) || drawerState.account
    : null;

  return (
    <div className="space-y-5 pb-8">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-[var(--atax-theme-grid)] pb-4">
        <div className="space-y-1">
          <h1 className="atax-text-h1 tracking-tight text-[var(--atax-theme-text)]">
            Settings &amp; Accounts
          </h1>
          {status?.backend.hostLabel && (
            <p className="atax-text-small font-mono text-[var(--atax-theme-text-muted)]">
              Substrate: {status.backend.hostLabel}
            </p>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {authenticated && (
            <>
              <input
                ref={fileInputRef}
                type="file"
                accept=".json,application/json"
                multiple
                aria-label="Import credentials JSON file"
                onChange={(e) => void handleImportFiles(e)}
                className="hidden"
              />
              <IconButton
                label="Export JSON"
                size="icon"
                disabled={exporting}
                onClick={() => void handleExportCredentials()}
                className="text-[var(--atax-theme-text)]"
              >
                <Download className="w-4 h-4 text-[var(--atax-theme-accent)]" />
              </IconButton>
              <IconButton
                label="Import JSON"
                size="icon"
                disabled={importing}
                onClick={() => fileInputRef.current?.click()}
                className="text-[var(--atax-theme-text)]"
              >
                <Upload className="w-4 h-4 text-[#6EE7A8]" />
              </IconButton>
              <IconButton
                label="Lock Settings"
                size="icon"
                onClick={() => void handleLock()}
                className="text-[var(--atax-theme-text)]"
              >
                <Lock className="w-4 h-4 text-[var(--atax-theme-accent)]" />
              </IconButton>
            </>
          )}
          <IconButton
            label="Refresh settings status"
            size="icon"
            onClick={() => void loadStatus()}
          >
            <RefreshCw className={`w-4 h-4 ${loadingStatus ? 'animate-spin' : ''}`} />
          </IconButton>
        </div>
      </div>

      {statusError && (
        <div role="alert" className="border border-[var(--atax-theme-accent)] bg-[var(--atax-theme-canvas-panel-strong)] px-4 py-2.5 text-xs text-[var(--atax-theme-text)] rounded-sm">
          {statusError}
        </div>
      )}

      {transferNotice && (
        <div
          role="status"
          className="border border-[var(--atax-theme-accent)] bg-[var(--atax-theme-canvas-panel-strong)] px-4 py-2.5 text-xs text-[var(--atax-theme-text)] rounded-sm flex items-center gap-2"
        >
          <CheckCircle2 className="w-4 h-4 text-[var(--atax-theme-accent)] shrink-0" />
          <span>{transferNotice}</span>
        </div>
      )}

      {!authenticated ? (
        <section
          data-theme-surface="section"
          data-testid="settings-locked-gate"
          className="border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel)] px-5 py-6 rounded-sm flex flex-col lg:flex-row lg:items-center justify-between gap-4"
        >
          <div className="space-y-1">
            <div className="flex items-center gap-2 atax-text-label text-[var(--atax-theme-text-muted)]">
              <KeyRound className="w-3.5 h-3.5 text-[var(--atax-theme-accent)]" />
              Settings Locked
            </div>
            <h2 className="atax-text-h2 text-[var(--atax-theme-node-text)]">
              Unlock Settings
            </h2>
            <p className="atax-text-body text-[var(--atax-theme-text-muted)] max-w-xl">
              Enter your instance passkey to access Settings, Appearance, ATAX Remote device approvals, and the Accounts Vault. Authenticated ATAX MCP clients can manage accounts and approve devices directly without this passkey.
            </p>
          </div>
          <div className="space-y-2">
            <form onSubmit={handleUnlock} className="flex flex-wrap items-center gap-2">
              <TextInput
                aria-label="Enter passkey"
                type="password"
                autoComplete="current-password"
                value={passkey}
                onChange={(e) => setPasskey(e.target.value)}
                placeholder="Enter instance passkey"
                className="w-64 atax-text-small"
              />
              <Button
                type="submit"
                variant="softAccent"
                size="icon"
                aria-label="Unlock"
                title="Unlock"
                disabled={unlocking || !status?.backend.reachable}
              >
                {unlocking ? <RefreshCw className="w-4 h-4 animate-spin" /> : <Unlock className="w-4 h-4" />}
              </Button>
            </form>
            {authError && <div className="text-xs text-[var(--atax-theme-accent)]">{authError}</div>}
          </div>
        </section>
      ) : (
        <div className="space-y-5">
          <section data-theme-surface="section" className="border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel)] rounded-sm p-4 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
              <div>
                <div className="flex items-center gap-2 atax-text-label text-[var(--atax-theme-text-muted)]">
                  <Palette className="w-3.5 h-3.5 text-[var(--atax-theme-accent)]" />
                  Appearance
                </div>
                <h2 className="mt-1 atax-text-h2 text-[var(--atax-theme-node-text)]">Themes</h2>
                <p className="mt-1 atax-text-body text-[var(--atax-theme-text-muted)]">
                  Theme packs are discovered from Supabase Storage using canonical filenames. No mapping file is required.
                </p>
              </div>
              <Button
                variant="secondary"
                size="md"
                onClick={() => void refreshThemes()}
                className="py-2 atax-text-small"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                Refresh packs
              </Button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <label className="space-y-1.5">
                <span className="atax-text-label text-[var(--atax-theme-text-muted)]">Theme pack</span>
                <SelectInput
                  aria-label="Theme pack"
                  value={themeId}
                  onChange={(event) => setThemeId(event.target.value)}
                  className="w-full h-9 atax-text-body"
                >
                  {availableThemes.map((themeOption) => (
                    <option key={themeOption.id} value={themeOption.id}>{themeOption.label}</option>
                  ))}
                </SelectInput>
              </label>

              <div className="space-y-1.5">
                <span className="atax-text-label text-[var(--atax-theme-text-muted)]">Appearance mode</span>
                <div className="grid grid-cols-2 gap-2">
                  <Button
                    variant="tab"
                    size="md"
                    active={mode === 'light'}
                    aria-pressed={mode === 'light'}
                    onClick={() => setMode('light')}
                    className={`h-9 atax-text-small ${mode === 'light' ? '' : 'opacity-80 hover:opacity-100'}`}
                  >
                    <Sun className="w-3.5 h-3.5" />
                    <span>Light</span>
                  </Button>
                  <Button
                    variant="tab"
                    size="md"
                    active={mode === 'dark'}
                    aria-pressed={mode === 'dark'}
                    onClick={() => setMode('dark')}
                    className={`h-9 atax-text-small ${mode === 'dark' ? '' : 'opacity-80 hover:opacity-100'}`}
                  >
                    <Moon className="w-3.5 h-3.5" />
                    <span>Dark</span>
                  </Button>
                </div>
              </div>
            </div>

            <div className="atax-text-mono text-[var(--atax-theme-text-muted)]">
              {availableThemes.length} theme pack(s) available · mode: {mode} · fonts: {theme.fontPack.label}
            </div>
          </section>

          <section
            data-theme-surface="section"
            data-testid="settings-atax-remote-section"
            className="border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel)] rounded-sm p-4 space-y-4"
          >
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
              <div>
                <div className="flex items-center gap-2 atax-text-label text-[var(--atax-theme-text-muted)]">
                  <Laptop className="w-3.5 h-3.5 text-[var(--atax-theme-accent)]" />
                  Connected Compute Clients
                </div>
                <h2 className="mt-1 atax-text-h2 text-[var(--atax-theme-node-text)]">ATAX Remote</h2>
                <p className="mt-1 atax-text-body text-[var(--atax-theme-text-muted)]">
                  Install ATAX Remote on your Mac, Linux machine, or phone, then approve pending device pairing codes here (or via an authenticated ATAX MCP client). Each approved device receives a key scoped strictly to its device name.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <Button
                  type="button"
                  variant="secondary"
                  size="md"
                  onClick={() => void loadRemotePairingState()}
                  disabled={loadingRemotes}
                  className="py-2 atax-text-small"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${loadingRemotes ? 'animate-spin' : ''}`} />
                  Refresh
                </Button>
                <Button
                  type="button"
                  variant="softAccent"
                  size="md"
                  data-testid="download-atax-remote-button"
                  onClick={() => setRemoteDownloadOpen(true)}
                  className="py-2 atax-text-small"
                >
                  <Download className="w-3.5 h-3.5" />
                  Download ATAX Remote
                </Button>
              </div>
            </div>

            {remoteError && (
              <div role="alert" className="border border-[var(--atax-theme-accent)] bg-[var(--atax-theme-canvas-panel-strong)] px-3 py-2 text-xs text-[var(--atax-theme-text)] rounded-sm">
                {remoteError}
              </div>
            )}

            {remoteNotice && (
              <div role="status" className="border border-[var(--atax-theme-accent)] bg-[var(--atax-theme-canvas-panel-strong)] px-3 py-2 text-xs text-[var(--atax-theme-text)] rounded-sm flex items-center gap-2">
                <CheckCircle2 className="w-3.5 h-3.5 text-[var(--atax-theme-accent)] shrink-0" />
                <span>{remoteNotice}</span>
              </div>
            )}

            <div
              data-testid="settings-remote-approvals"
              className="border border-[var(--atax-theme-grid)] bg-[var(--atax-theme-canvas-panel-strong)] rounded-sm p-3 space-y-3"
            >
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div className="flex items-center gap-2 atax-text-label text-[var(--atax-theme-text-muted)]">
                  <ShieldCheck className="w-3.5 h-3.5 text-[var(--atax-theme-accent)]" />
                  Pending Device Approvals ({pendingEnrollments.length})
                </div>
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    void handleApproveEnrollment({ userCode: remoteCodeInput });
                  }}
                  className="flex flex-wrap items-center gap-2"
                >
                  <TextInput
                    aria-label="Approve pairing code"
                    value={remoteCodeInput}
                    onChange={(e) => setRemoteCodeInput(e.target.value.toUpperCase())}
                    placeholder="Pairing code (e.g. ABCD-EFGH)"
                    className="w-52 atax-text-small font-mono"
                  />
                  <Button
                    type="submit"
                    variant="softAccent"
                    size="sm"
                    disabled={!remoteCodeInput.trim() || remoteActionKey !== null}
                  >
                    Approve Code
                  </Button>
                </form>
              </div>

              {pendingEnrollments.length === 0 ? (
                <p className="atax-text-small text-[var(--atax-theme-text-muted)]">
                  No pending devices waiting for approval. Start pairing from ATAX Remote on a phone or computer to see it here.
                </p>
              ) : (
                <div className="space-y-2">
                  {pendingEnrollments.map((item) => {
                    const approving = remoteActionKey === `approve:${item.session_id}`;
                    const denying = remoteActionKey === `deny:${item.session_id}`;
                    return (
                      <div
                        key={item.session_id}
                        className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border border-[var(--atax-theme-grid)] bg-[var(--atax-theme-canvas-panel)] rounded-sm px-3 py-2"
                      >
                        <div className="space-y-0.5">
                          <div className="flex items-center gap-2">
                            <Smartphone className="w-3.5 h-3.5 text-[var(--atax-theme-accent)] shrink-0" />
                            <span className="atax-text-small font-mono text-[var(--atax-theme-node-text)]">
                              {item.worker_id}
                            </span>
                            <span className="px-1.5 py-0.5 rounded-sm bg-[var(--atax-theme-canvas-panel-strong)] border border-[var(--atax-theme-grid)] text-[11px] font-mono text-[var(--atax-theme-accent)]">
                              {item.user_code}
                            </span>
                          </div>
                          <div className="atax-text-small text-[var(--atax-theme-text-muted)]">
                            {[item.platform, item.hostname, item.arch].filter(Boolean).join(' · ') || 'Remote device'}
                          </div>
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          <Button
                            type="button"
                            variant="softAccent"
                            size="sm"
                            disabled={remoteActionKey !== null}
                            onClick={() => void handleApproveEnrollment({ sessionId: item.session_id, userCode: item.user_code })}
                          >
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            {approving ? 'Approving…' : 'Approve'}
                          </Button>
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            disabled={remoteActionKey !== null}
                            onClick={() => void handleDenyEnrollment(item)}
                          >
                            <XCircle className="w-3.5 h-3.5" />
                            {denying ? 'Denying…' : 'Deny'}
                          </Button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {pairedTokens.length > 0 && (
              <div
                data-testid="settings-remote-tokens"
                className="border border-[var(--atax-theme-grid)] bg-[var(--atax-theme-canvas-panel-strong)] rounded-sm p-3 space-y-2"
              >
                <div className="atax-text-label text-[var(--atax-theme-text-muted)]">
                  Paired Devices ({pairedTokens.length})
                </div>
                <div className="space-y-1.5">
                  {pairedTokens.map((tok) => {
                    const revoking = remoteActionKey === `revoke:${tok.token_id}`;
                    return (
                      <div
                        key={tok.token_id}
                        className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border border-[var(--atax-theme-grid)] bg-[var(--atax-theme-canvas-panel)] rounded-sm px-3 py-2"
                      >
                        <div className="space-y-0.5">
                          <div className="atax-text-small font-mono text-[var(--atax-theme-node-text)]">
                            {tok.worker_id}
                          </div>
                          <div className="atax-text-small text-[var(--atax-theme-text-muted)]">
                            {[tok.platform, tok.hostname, tok.approved_by ? `approved by ${tok.approved_by}` : null].filter(Boolean).join(' · ')}
                          </div>
                        </div>
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          disabled={remoteActionKey !== null}
                          onClick={() => void handleRevokeRemoteToken(tok)}
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          {revoking ? 'Revoking…' : 'Revoke'}
                        </Button>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </section>

          <div className="space-y-4">
            <div className="flex items-center gap-2 border-b border-[var(--atax-theme-grid)] pb-2" role="tablist" aria-label="Settings tabs">
              <Button
                variant="tab"
                size="md"
                role="tab"
                active={true}
                aria-selected={true}
                className="px-3.5 py-2"
              >
                Accounts
              </Button>
            </div>

          <AccountsTilesView
            accounts={accounts}
            loadingAccounts={loadingAccounts}
            testResults={testResults}
            rotateTarget={rotateTarget}
            onClearRotateTarget={() => setRotateTarget(null)}
            onInspectAccount={(entry, account) => setDrawerState({ entry, account })}
            onSaveAccount={handleSaveAccount}
          />

          <section
            data-theme-surface="section"
            data-testid="atax-github-storage-card"
            className="border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel)] px-5 py-4 rounded-sm space-y-3"
          >
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div className="space-y-0.5">
                <h2 className="atax-text-h2 text-[var(--atax-theme-node-text)]">
                  ATAX Storage GitHub Account
                </h2>
                <p className="atax-text-small text-[var(--atax-theme-text-muted)]">
                  Designate a dedicated GitHub account where ATAX backs up skills-only capabilities, full capabilities, workflows, and self-improving System/Subsystem repos. Existing accounts are never auto-selected.
                </p>
              </div>
              {ataxStorageAccount.configured && (
                <span className="inline-flex items-center gap-1.5 text-xs font-mono text-[#6EE7A8] shrink-0">
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  <span>{ataxStorageAccount.alias} ({ataxStorageAccount.owner})</span>
                </span>
              )}
            </div>

            <form onSubmit={(e) => void handleSaveAtaxStorageAccount(e)} className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3">
              <label className="flex flex-col gap-1">
                <span className="atax-text-label text-[var(--atax-theme-text-muted)]">GitHub Account</span>
                <SelectInput
                  aria-label="ATAX storage GitHub account"
                  data-testid="atax-storage-account-select"
                  value={ataxStorageDraft.alias}
                  onChange={(e) =>
                    setAtaxStorageDraft((prev) => ({ ...prev, alias: e.target.value }))
                  }
                  className="text-xs font-mono"
                >
                  <option value="">— Not designated (add/select dedicated account) —</option>
                  {githubAccounts.map((acct) => (
                    <option key={acct.alias} value={acct.alias}>
                      {acct.alias}
                    </option>
                  ))}
                </SelectInput>
              </label>

              <label className="flex flex-col gap-1">
                <span className="atax-text-label text-[var(--atax-theme-text-muted)]">GitHub Owner / Org</span>
                <TextInput
                  aria-label="ATAX storage GitHub owner"
                  data-testid="atax-storage-owner-input"
                  placeholder="your-atax-storage-user"
                  value={ataxStorageDraft.owner}
                  onChange={(e) =>
                    setAtaxStorageDraft((prev) => ({ ...prev, owner: e.target.value }))
                  }
                  className="text-xs font-mono"
                />
              </label>

              <label className="flex flex-col gap-1">
                <span className="atax-text-label text-[var(--atax-theme-text-muted)]">Skills-Only Repo</span>
                <TextInput
                  aria-label="ATAX skills-only capabilities repo"
                  value={ataxStorageDraft.skillsOnlyRepo}
                  onChange={(e) =>
                    setAtaxStorageDraft((prev) => ({ ...prev, skillsOnlyRepo: e.target.value }))
                  }
                  className="text-xs font-mono"
                />
              </label>

              <label className="flex flex-col gap-1">
                <span className="atax-text-label text-[var(--atax-theme-text-muted)]">Full Capabilities Repo</span>
                <TextInput
                  aria-label="ATAX full capabilities repo"
                  value={ataxStorageDraft.capabilitiesRepo}
                  onChange={(e) =>
                    setAtaxStorageDraft((prev) => ({ ...prev, capabilitiesRepo: e.target.value }))
                  }
                  className="text-xs font-mono"
                />
              </label>

              <div className="md:col-span-2 lg:col-span-4 flex flex-wrap items-center justify-between gap-2 pt-1">
                <div className="atax-text-mono text-[11px] text-[var(--atax-theme-text-muted)]">
                  {ataxStorageAccount.configured
                    ? `Managed repos: ${ataxStorageAccount.owner}/${ataxStorageAccount.skillsOnlyRepo} · ${ataxStorageAccount.owner}/${ataxStorageAccount.capabilitiesRepo}`
                    : 'Not configured yet — add your dedicated GitHub account above, then designate it here.'}
                </div>
                <div className="flex items-center gap-2">
                  {ataxStorageAccount.configured && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      disabled={savingAtaxStorage}
                      onClick={() => void handleClearAtaxStorageAccount()}
                    >
                      Clear
                    </Button>
                  )}
                  <Button
                    type="submit"
                    variant="softAccent"
                    size="sm"
                    disabled={savingAtaxStorage}
                    data-testid="save-atax-storage-account-btn"
                  >
                    {savingAtaxStorage ? 'Saving…' : 'Save Storage Account'}
                  </Button>
                </div>
              </div>
            </form>

            {ataxStorageNotice && (
              <div className="text-xs font-mono text-[var(--atax-theme-accent)]">
                {ataxStorageNotice}
              </div>
            )}
          </section>
          </div>
        </div>
      )}

      {authenticated && (
        <AtaxRemoteDownloadModal
          open={remoteDownloadOpen}
          onClose={() => setRemoteDownloadOpen(false)}
        />
      )}

      <CapabilityDetailDrawer
        providerEntry={drawerState?.entry ?? null}
        account={activeDrawerAccount}
        testResult={
          activeDrawerAccount
            ? testResults[`${activeDrawerAccount.provider}:${activeDrawerAccount.alias}`] || null
            : null
        }
        busy={
          activeDrawerAccount
            ? busyKey === `${activeDrawerAccount.provider}:${activeDrawerAccount.alias}`
            : false
        }
        authenticated={authenticated}
        onClose={() => setDrawerState(null)}
        onTest={(acct) => void handleTestAccount(acct)}
        onRefreshUsage={(acct) => void handleRefreshUsage(acct)}
        onRotate={(acct) => {
          setDrawerState(null);
          setRotateTarget(acct);
        }}
        onToggleEnabled={(acct) => void handleToggleAccount(acct)}
        onDelete={(acct) => void handleDeleteAccount(acct)}
        onUpdateAccount={handleUpdateAccount}
      />
    </div>
  );
}
