import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  Download,
  KeyRound,
  Moon,
  Palette,
  Sun,
  Lock,
  RefreshCw,
  Unlock,
  Upload,
} from 'lucide-react';
import {
  type ProviderCatalogEntry,
} from '../libraries/providerCatalog';
import type {
  ProviderAccountSummary,
  ProviderTestResult,
  SettingsStatusResponse,
} from '../types/substrate';
import { AccountsTilesView } from './settings/AccountsTilesView';
import { CapabilityDetailDrawer } from './settings/CapabilityDetailDrawer';
import { useATAXTheme } from '../theme/ATAXTheme';

interface SettingsViewProps {
  refreshTick?: number;
  onLoadingChange?: (loading: boolean) => void;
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
  const [drawerState, setDrawerState] = useState<{
    entry: ProviderCatalogEntry;
    account: ProviderAccountSummary;
  } | null>(null);

  const [exporting, setExporting] = useState(false);
  const [importing, setImporting] = useState(false);
  const [transferNotice, setTransferNotice] = useState<string | null>(null);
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

  useEffect(() => {
    void loadStatus();
  }, [loadStatus, refreshTick]);

  useEffect(() => {
    void loadAccounts();
  }, [loadAccounts, refreshTick]);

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
              <button
                type="button"
                data-theme-surface="button"
                aria-label="Export JSON"
                title="Export JSON"
                disabled={exporting}
                onClick={() => void handleExportCredentials()}
                className="p-2 border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel)] text-[var(--atax-theme-text)] hover:border-[var(--atax-theme-accent)] rounded-sm disabled:opacity-50 cursor-pointer"
              >
                <Download className="w-4 h-4 text-[var(--atax-theme-accent)]" />
              </button>
              <button
                type="button"
                data-theme-surface="button"
                aria-label="Import JSON"
                title="Import JSON"
                disabled={importing}
                onClick={() => fileInputRef.current?.click()}
                className="p-2 border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel)] text-[var(--atax-theme-text)] hover:border-[var(--atax-theme-accent)] rounded-sm disabled:opacity-50 cursor-pointer"
              >
                <Upload className="w-4 h-4 text-[#6EE7A8]" />
              </button>
              <button
                type="button"
                data-theme-surface="button"
                aria-label="Lock Vault"
                title="Lock Vault"
                onClick={() => void handleLock()}
                className="p-2 border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel)] text-[var(--atax-theme-text)] hover:border-[var(--atax-theme-accent)] rounded-sm cursor-pointer"
              >
                <Lock className="w-4 h-4 text-[var(--atax-theme-accent)]" />
              </button>
            </>
          )}
          <button
            type="button"
            data-theme-surface="button"
            aria-label="Refresh settings status"
            title="Refresh"
            onClick={() => void loadStatus()}
            className="p-2 border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel)] text-[var(--atax-theme-text-muted)] hover:text-[var(--atax-theme-text)] rounded-sm cursor-pointer"
          >
            <RefreshCw className={`w-4 h-4 ${loadingStatus ? 'animate-spin' : ''}`} />
          </button>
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
          <button
            type="button"
            data-theme-surface="button"
            onClick={() => void refreshThemes()}
            className="inline-flex items-center gap-2 px-3 py-2 atax-text-small border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel-strong)] text-[var(--atax-theme-text)] rounded-sm hover:border-[var(--atax-theme-accent)] cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Refresh packs
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <label className="space-y-1.5">
            <span className="atax-text-label text-[var(--atax-theme-text-muted)]">Theme pack</span>
            <select
              aria-label="Theme pack"
              value={themeId}
              onChange={(event) => setThemeId(event.target.value)}
              className="w-full h-9 rounded-sm border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas)] px-3 atax-text-body text-[var(--atax-theme-text)] outline-none focus:border-[var(--atax-theme-accent)]"
            >
              {availableThemes.map((themeOption) => (
                <option key={themeOption.id} value={themeOption.id}>{themeOption.label}</option>
              ))}
            </select>
          </label>

          <div className="space-y-1.5">
            <span className="atax-text-label text-[var(--atax-theme-text-muted)]">Appearance mode</span>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                data-theme-surface="button"
                aria-pressed={mode === 'light'}
                onClick={() => setMode('light')}
                className={`inline-flex items-center justify-center gap-2 h-9 rounded-sm border atax-text-small font-medium transition-colors cursor-pointer ${
                  mode === 'light'
                    ? 'border-[var(--atax-theme-accent)] bg-[var(--atax-theme-accent-soft)] text-[var(--atax-theme-text)]'
                    : 'border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas)] text-[var(--atax-theme-text)] opacity-80 hover:opacity-100'
                }`}
              >
                <Sun className="w-3.5 h-3.5" />
                <span>Light</span>
              </button>
              <button
                type="button"
                data-theme-surface="button"
                aria-pressed={mode === 'dark'}
                onClick={() => setMode('dark')}
                className={`inline-flex items-center justify-center gap-2 h-9 rounded-sm border atax-text-small font-medium transition-colors cursor-pointer ${
                  mode === 'dark'
                    ? 'border-[var(--atax-theme-accent)] bg-[var(--atax-theme-accent-soft)] text-[var(--atax-theme-text)]'
                    : 'border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas)] text-[var(--atax-theme-text)] opacity-80 hover:opacity-100'
                }`}
              >
                <Moon className="w-3.5 h-3.5" />
                <span>Dark</span>
              </button>
            </div>
          </div>
        </div>

        <div className="atax-text-mono text-[var(--atax-theme-text-muted)]">
          {availableThemes.length} theme pack(s) available · mode: {mode} · fonts: {theme.fontPack.label}
        </div>
      </section>

      {!authenticated ? (
        <section data-theme-surface="section" className="border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel)] px-5 py-6 rounded-sm flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2 atax-text-label text-[var(--atax-theme-text-muted)]">
              <KeyRound className="w-3.5 h-3.5 text-[var(--atax-theme-accent)]" />
              Vault Locked
            </div>
            <h2 className="atax-text-h2 text-[var(--atax-theme-node-text)]">
              Unlock Vault
            </h2>
          </div>
          <div className="space-y-2">
            <form onSubmit={handleUnlock} className="flex flex-wrap items-center gap-2">
              <input
                aria-label="Enter passkey"
                type="password"
                autoComplete="current-password"
                value={passkey}
                onChange={(e) => setPasskey(e.target.value)}
                placeholder="Enter instance passkey"
                className="w-64 px-3 py-2 atax-text-small border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas)] text-[var(--atax-theme-text)] rounded-sm outline-none focus:border-[var(--atax-theme-accent)]"
              />
              <button
                type="submit"
                data-theme-surface="button"
                aria-label="Unlock"
                title="Unlock"
                disabled={unlocking || !status?.backend.reachable}
                className="p-2 border border-[var(--atax-theme-accent)] bg-[var(--atax-theme-accent-soft)] text-[var(--atax-theme-text)] rounded-sm disabled:opacity-50 cursor-pointer"
              >
                {unlocking ? <RefreshCw className="w-4 h-4 animate-spin" /> : <Unlock className="w-4 h-4" />}
              </button>
            </form>
            {authError && <div className="text-xs text-[var(--atax-theme-accent)]">{authError}</div>}
          </div>
        </section>
      ) : (
        <div className="space-y-4">
          <div className="flex items-center gap-2 border-b border-[var(--atax-theme-grid)] pb-2" role="tablist" aria-label="Settings tabs">
            <button
              type="button"
              data-theme-surface="button"
              role="tab"
              aria-selected={true}
              className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium rounded-sm border border-[var(--atax-theme-accent)] bg-[var(--atax-theme-accent-soft)] text-[var(--atax-theme-text)]"
            >
              Accounts
            </button>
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
        </div>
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
      />
    </div>
  );
}
