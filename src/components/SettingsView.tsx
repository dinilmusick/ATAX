import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CheckCircle2,
  CloudSun,
  Download,
  Laptop,
  Moon,
  Palette,
  ShieldCheck,
  Smartphone,
  Sun,
  RefreshCw,
  Trash2,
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
import {
  POPULAR_CITIES,
  loadSelectedCity,
  saveSelectedCity,
  loadSavedWeatherUnit,
  saveWeatherUnit,
  resolveUserLocation,
  searchCityLocations,
  type LocationCoordinates,
  type WeatherUnit,
} from '../utils/weatherService';

import { ConstellationTileGrid, type ConstellationMenuGroup } from './ConstellationTileGrid';
import { BaseTransparentWidget } from './ui/BaseTransparentWidget';

interface SettingsViewProps {
  refreshTick?: number;
  onLoadingChange?: (loading: boolean) => void;
  overlayTopOffsetPx?: number;
}

interface PendingRemoteEnrollment {
  sessionId: string;
  userCode: string;
  workerId: string;
  hostname?: string | null;
  platform?: string | null;
  arch?: string | null;
  status: string;
  expiresAt?: string | null;
  createdAt?: string | null;
}

interface RemoteDeviceToken {
  tokenId: string | null;
  workerId: string;
  platform?: string | null;
  deviceName?: string | null;
  approvedBy?: string | null;
  revokedAt?: string | null;
  createdAt?: string | null;
  lastUsedAt?: string | null;
  authType?: 'token' | 'legacy_key' | string;
  online?: boolean;
  status?: string | null;
  lastHeartbeatAt?: string | null;
  hostname?: string | null;
  arch?: string | null;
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

export function SettingsView({ refreshTick = 0, onLoadingChange, overlayTopOffsetPx = 74 }: SettingsViewProps) {
  const { themeId, mode, theme, availableThemes, setThemeId, setMode, refreshThemes } = useATAXTheme();
  const [selectedSettingNodeId, setSelectedSettingNodeId] = useState<string | null>(null);
  const [status, setStatus] = useState<SettingsStatusResponse | null>(null);
  const [loadingStatus, setLoadingStatus] = useState(true);
  const [statusError, setStatusError] = useState<string | null>(null);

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

  // Watch Face & Weather settings
  const [selectedCity, setSelectedCity] = useState<LocationCoordinates | null>(() => loadSelectedCity());
  const [weatherUnit, setWeatherUnitState] = useState<WeatherUnit>(() => loadSavedWeatherUnit());
  const [customCityDraft, setCustomCityDraft] = useState('');
  const [isCustomCity, setIsCustomCity] = useState(() => {
    const saved = loadSelectedCity();
    return Boolean(saved && !POPULAR_CITIES.some((c) => c.city === saved.city));
  });
  const [citySearching, setCitySearching] = useState(false);
  const [cityMatches, setCityMatches] = useState<LocationCoordinates[]>([]);
  const [weatherNotice, setWeatherNotice] = useState<string | null>(null);

  const detectedLocation = useMemo(() => resolveUserLocation(), []);

  const handleCitySelect = (val: string) => {
    if (val === 'auto') {
      setIsCustomCity(false);
      setCityMatches([]);
      setSelectedCity(null);
      saveSelectedCity(null);
      setWeatherNotice(`City set to automatic (${detectedLocation.city}). Watch face refreshed.`);
      return;
    }
    if (val === 'custom') {
      setIsCustomCity(true);
      setCityMatches([]);
      return;
    }
    setIsCustomCity(false);
    setCityMatches([]);
    const found = POPULAR_CITIES.find((c) => c.city === val) || (selectedCity?.city === val ? selectedCity : null);
    if (found) {
      setSelectedCity(found);
      saveSelectedCity(found);
      setWeatherNotice(`City updated to ${found.city}${found.country ? `, ${found.country}` : ''}. Watch face refreshed.`);
    }
  };

  const applyResolvedCity = (loc: LocationCoordinates) => {
    setSelectedCity(loc);
    saveSelectedCity(loc);
    setCityMatches([]);
    setCustomCityDraft(loc.city);
    setWeatherNotice(
      `City updated to ${loc.city}${loc.region ? `, ${loc.region}` : ''}${loc.country ? ` (${loc.country})` : ''} · ${loc.lat.toFixed(2)}, ${loc.lon.toFixed(2)}. Watch face refreshed.`,
    );
  };

  const handleApplyCustomCity = async () => {
    const trimmed = customCityDraft.trim();
    if (!trimmed) return;
    setCitySearching(true);
    setWeatherNotice(null);
    setCityMatches([]);
    try {
      const results = await searchCityLocations(trimmed, { count: 5 });
      if (results.length === 0) {
        setWeatherNotice(`No matching location found for "${trimmed}". Try a nearby major city.`);
        return;
      }
      if (results.length === 1) {
        applyResolvedCity(results[0]);
      } else {
        applyResolvedCity(results[0]);
        setCityMatches(results);
      }
    } catch {
      setWeatherNotice('Unable to look up city coordinates right now.');
    } finally {
      setCitySearching(false);
    }
  };

  const handleUnitChange = (nextUnit: WeatherUnit) => {
    setWeatherUnitState(nextUnit);
    saveWeatherUnit(nextUnit);
    setWeatherNotice(`Temperature unit set to °${nextUnit}.`);
  };

  const loadStatus = useCallback(async (): Promise<SettingsStatusResponse | null> => {
    setLoadingStatus(true);
    onLoadingChange?.(true);
    setStatusError(null);
    try {
      const res = await fetch('/api/settings/status', { credentials: 'include', cache: 'no-store' });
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

  const authenticated = status ? Boolean(status.authentication.authenticated) : true;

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

  const loadRemotePairingState = useCallback(async (opts?: { silent?: boolean }) => {
    const silent = Boolean(opts?.silent);
    if (!authenticated) {
      setPendingEnrollments([]);
      setPairedTokens([]);
      return;
    }
    if (!silent) {
      setLoadingRemotes(true);
      setRemoteError(null);
    }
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
      const tokensData = await jsonResponse<{
        tokens?: RemoteDeviceToken[];
        pairedDevices?: RemoteDeviceToken[];
        error?: string;
      }>(tokensRes);
      if (!pendingRes.ok) {
        throw new Error(pendingData.error || `Pending enrollments unavailable (HTTP ${pendingRes.status})`);
      }
      setPendingEnrollments(Array.isArray(pendingData.enrollments) ? pendingData.enrollments : []);
      if (tokensRes.ok) {
        const list = Array.isArray(tokensData.pairedDevices)
          ? tokensData.pairedDevices
          : Array.isArray(tokensData.tokens)
            ? tokensData.tokens
            : [];
        setPairedTokens(list.filter((t) => !t.revokedAt));
      }
    } catch (err) {
      if (!silent) {
        setRemoteError(err instanceof Error ? err.message : 'Unable to load ATAX Remote pairing state.');
      }
    } finally {
      if (!silent) {
        setLoadingRemotes(false);
      }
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

  useEffect(() => {
    if (!authenticated) return;
    const poll = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      void loadRemotePairingState({ silent: true });
    };
    const intervalId = window.setInterval(poll, 4000);
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        void loadRemotePairingState({ silent: true });
      }
    };
    window.addEventListener('focus', poll);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.clearInterval(intervalId);
      window.removeEventListener('focus', poll);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [authenticated, loadRemotePairingState]);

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
      const data = await jsonResponse<{ workerId?: string; userCode?: string; error?: string }>(res);
      if (res.status === 401) {
        await loadStatus();
        return;
      }
      if (!res.ok) {
        throw new Error(data.error || `Approval failed (HTTP ${res.status})`);
      }
      setRemoteCodeInput('');
      setRemoteNotice(`Approved device ${data.workerId || code || sessionId}. Scoped key pushed automatically.`);
      await loadRemotePairingState();
    } catch (err) {
      setRemoteError(err instanceof Error ? err.message : 'Unable to approve device.');
    } finally {
      setRemoteActionKey(null);
    }
  };

  const handleDenyEnrollment = async (enrollment: PendingRemoteEnrollment) => {
    setRemoteActionKey(`deny:${enrollment.sessionId}`);
    setRemoteError(null);
    setRemoteNotice(null);
    try {
      const res = await fetch('/api/local-workers/enroll/deny', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: enrollment.sessionId, userCode: enrollment.userCode }),
      });
      const data = await jsonResponse<{ error?: string }>(res);
      if (res.status === 401) {
        await loadStatus();
        return;
      }
      if (!res.ok) {
        throw new Error(data.error || `Deny failed (HTTP ${res.status})`);
      }
      setRemoteNotice(`Denied pairing request for ${enrollment.workerId} (${enrollment.userCode}).`);
      await loadRemotePairingState();
    } catch (err) {
      setRemoteError(err instanceof Error ? err.message : 'Unable to deny device.');
    } finally {
      setRemoteActionKey(null);
    }
  };

  const handleRevokeRemoteToken = async (token: RemoteDeviceToken) => {
    const actionId = token.tokenId || token.workerId;
    setRemoteActionKey(`revoke:${actionId}`);
    setRemoteError(null);
    setRemoteNotice(null);
    try {
      const endpoint = token.tokenId
        ? '/api/local-workers/tokens/revoke'
        : '/api/local-workers/workers/remove';
      const payload = token.tokenId
        ? { tokenId: token.tokenId }
        : { workerId: token.workerId };
      const res = await fetch(endpoint, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await jsonResponse<{ error?: string }>(res);
      if (res.status === 401) {
        await loadStatus();
        return;
      }
      if (!res.ok) {
        throw new Error(data.error || `Remove failed (HTTP ${res.status})`);
      }
      setRemoteNotice(
        token.tokenId
          ? `Revoked and removed ${token.workerId}.`
          : `Removed worker ${token.workerId}.`
      );
      await loadRemotePairingState();
    } catch (err) {
      setRemoteError(err instanceof Error ? err.message : 'Unable to remove paired device.');
    } finally {
      setRemoteActionKey(null);
    }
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

  const settingsGroups: ConstellationMenuGroup[] = [
    {
      id: 'settings-system',
      label: 'Settings & Accounts',
      subtitle: status?.backend.hostLabel ? `Substrate: ${status.backend.hostLabel}` : 'System preferences & connected services',
      motif: 'cluster',
      tone: 'primary',
      items: [
        {
          id: 'setting-themes',
          title: 'Themes',
          shortLabel: 'Themes',
          subtitle: 'Appearance',
          description: `${availableThemes.length} theme pack(s) available · ${mode} mode`,
          statusLabel: mode,
          meta: theme.fontPack.label,
          icon: <Palette className="w-5 h-5" />,
          selected: selectedSettingNodeId === 'setting-themes',
          ariaLabel: 'Themes settings',
          overlaySubtitle: 'Appearance & Theme Packs',
          onClick: () => setSelectedSettingNodeId('setting-themes'),
          overlayContent: (
            <div className="space-y-4">
              <div className="flex items-start justify-between gap-3">
                <p className="text-xs text-white/70">
                  Theme packs are discovered from Supabase Storage using canonical filenames. No mapping file is required.
                </p>
                <Button variant="secondary" size="sm" onClick={() => void refreshThemes()} className="shrink-0">
                  <RefreshCw className="w-3.5 h-3.5" />
                  Refresh
                </Button>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="space-y-1.5">
                  <span className="atax-text-label text-white/60">Theme pack</span>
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
                  <span className="atax-text-label text-white/60">Appearance mode</span>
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
              <div className="text-[11px] font-mono text-white/55">
                {availableThemes.length} theme pack(s) · mode: {mode} · fonts: {theme.fontPack.label}
              </div>
            </div>
          ),
        },
        {
          id: 'setting-weather',
          title: 'Watch Face & Weather',
          shortLabel: 'Watch Face',
          subtitle: 'City Location & Units',
          description: selectedCity ? `${selectedCity.city}${selectedCity.country ? ` (${selectedCity.country})` : ''}` : `Auto: ${detectedLocation.city}`,
          statusLabel: `°${weatherUnit}`,
          meta: 'Main clock display',
          icon: <CloudSun className="w-5 h-5" />,
          selected: selectedSettingNodeId === 'setting-weather',
          ariaLabel: 'Watch face and weather settings',
          overlaySubtitle: 'City Location & Units',
          onClick: () => setSelectedSettingNodeId('setting-weather'),
          overlayContent: (
            <div data-testid="settings-watchface-weather-section" className="space-y-4">
              <p className="text-xs text-white/70">
                Configure the city displayed on the main screensaver watch face and live weather forecast, or let ATAX automatically resolve it from your timezone.
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="space-y-1.5">
                  <span className="atax-text-label text-white/60">Watch Face City</span>
                  <SelectInput
                    aria-label="Watch face city location"
                    data-testid="settings-weather-city-select"
                    value={isCustomCity ? 'custom' : (selectedCity?.city || 'auto')}
                    onChange={(event) => handleCitySelect(event.target.value)}
                    className="w-full h-9 atax-text-body"
                  >
                    <option value="auto">Auto-detect from Timezone ({detectedLocation.city})</option>
                    {selectedCity && !POPULAR_CITIES.some((c) => c.city === selectedCity.city) && (
                      <option value={selectedCity.city}>
                        {selectedCity.city}{selectedCity.country ? ` (${selectedCity.country})` : ''}
                      </option>
                    )}
                    <optgroup label="Popular Global Cities">
                      {POPULAR_CITIES.map((c) => (
                        <option key={c.city} value={c.city}>
                          {c.city}{c.country ? ` (${c.country})` : ''}
                        </option>
                      ))}
                    </optgroup>
                    <option value="custom">Custom city…</option>
                  </SelectInput>
                </label>
                <div className="space-y-1.5">
                  <span className="atax-text-label text-white/60">Temperature Unit</span>
                  <div className="grid grid-cols-2 gap-2">
                    <Button
                      type="button"
                      variant="tab"
                      size="md"
                      active={weatherUnit === 'F'}
                      aria-pressed={weatherUnit === 'F'}
                      onClick={() => handleUnitChange('F')}
                      className={`h-9 atax-text-small ${weatherUnit === 'F' ? '' : 'opacity-80 hover:opacity-100'}`}
                    >
                      <span>Fahrenheit (°F)</span>
                    </Button>
                    <Button
                      type="button"
                      variant="tab"
                      size="md"
                      active={weatherUnit === 'C'}
                      aria-pressed={weatherUnit === 'C'}
                      onClick={() => handleUnitChange('C')}
                      className={`h-9 atax-text-small ${weatherUnit === 'C' ? '' : 'opacity-80 hover:opacity-100'}`}
                    >
                      <span>Celsius (°C)</span>
                    </Button>
                  </div>
                </div>
              </div>
              {isCustomCity && (
                <div className="space-y-2 pt-1">
                  <div className="flex items-center gap-2">
                    <TextInput
                      type="text"
                      placeholder="Enter city name (e.g. Colombo, Kyoto, Boston)…"
                      aria-label="Custom city name"
                      value={customCityDraft}
                      onChange={(e) => setCustomCityDraft(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          void handleApplyCustomCity();
                        }
                      }}
                      className="flex-1 h-9 atax-text-body"
                    />
                    <Button
                      type="button"
                      variant="secondary"
                      size="md"
                      onClick={() => void handleApplyCustomCity()}
                      disabled={!customCityDraft.trim() || citySearching}
                      className="h-9 whitespace-nowrap"
                    >
                      {citySearching ? 'Finding…' : 'Save City'}
                    </Button>
                  </div>
                  {cityMatches.length > 1 && (
                    <div className="flex flex-wrap gap-1.5" role="list" aria-label="Matching cities">
                      {cityMatches.map((match) => {
                        const key = `${match.city}:${match.lat}:${match.lon}`;
                        const active = selectedCity?.lat === match.lat && selectedCity?.lon === match.lon;
                        return (
                          <button
                            key={key}
                            type="button"
                            onClick={() => applyResolvedCity(match)}
                            className={`px-2 py-1 text-[11px] font-mono transition-colors cursor-pointer ${
                              active
                                ? 'bg-white/15 text-white'
                                : 'bg-white/[0.05] text-white/70 hover:bg-white/10 hover:text-white'
                            }`}
                          >
                            {[match.city, match.region, match.country].filter(Boolean).join(', ')}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-white/65">
                <div className="flex items-center gap-2">
                  <span className="inline-block w-2 h-2 rounded-full bg-emerald-400" />
                  <span>Active location: <strong className="text-white/95">{selectedCity ? `${selectedCity.city}${selectedCity.country ? ` (${selectedCity.country})` : ''}` : `Automatic: ${detectedLocation.city}`}</strong></span>
                </div>
                {weatherNotice && (
                  <span className="text-xs text-emerald-300 flex items-center gap-1">
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    {weatherNotice}
                  </span>
                )}
              </div>
            </div>
          ),
        },
        {
          id: 'setting-remote',
          title: 'ATAX Remote',
          shortLabel: 'ATAX Remote',
          subtitle: 'Connected Compute Clients',
          description: `${pendingEnrollments.length} pending · ${pairedTokens.length} paired device(s)`,
          statusLabel: pendingEnrollments.length > 0 ? `${pendingEnrollments.length} pending` : 'ready',
          meta: 'Device pairing & tokens',
          icon: <Laptop className="w-5 h-5" />,
          selected: selectedSettingNodeId === 'setting-remote',
          ariaLabel: 'ATAX Remote settings',
          overlaySubtitle: 'Connected Compute Clients',
          overlayWidthClass: 'max-w-2xl',
          onClick: () => setSelectedSettingNodeId('setting-remote'),
          overlayContent: (
            <div data-testid="settings-atax-remote-section" className="space-y-4">
              <div className="flex items-start justify-between gap-3">
                <p className="text-xs text-white/70">
                  Install ATAX Remote on your Mac, Linux machine, or phone, then approve pending device pairing codes here.
                </p>
                <Button type="button" variant="secondary" size="sm" onClick={() => void loadRemotePairingState()} disabled={loadingRemotes} className="shrink-0">
                  <RefreshCw className={`w-3.5 h-3.5 ${loadingRemotes ? 'animate-spin' : ''}`} />
                  Refresh
                </Button>
              </div>
              {remoteError && (
                <BaseTransparentWidget variant="notice" role="alert" className="px-3 py-2 text-xs text-rose-200">
                  {remoteError}
                </BaseTransparentWidget>
              )}
              {remoteNotice && (
                <BaseTransparentWidget variant="notice" role="status" className="px-3 py-2 text-xs text-emerald-200 flex items-center gap-2">
                  <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                  <span>{remoteNotice}</span>
                </BaseTransparentWidget>
              )}
              <BaseTransparentWidget variant="notice" data-testid="settings-remote-approvals" className="p-3 space-y-3">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <div className="flex items-center gap-2 atax-text-label text-white/70">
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
                      className="w-44 atax-text-small font-mono"
                    />
                    <Button type="submit" variant="softAccent" size="sm" disabled={!remoteCodeInput.trim() || remoteActionKey !== null}>
                      Approve
                    </Button>
                  </form>
                </div>
                {pendingEnrollments.length === 0 ? (
                  <p className="atax-text-small text-white/55">
                    No pending devices waiting for approval.
                  </p>
                ) : (
                  <div className="space-y-2">
                    {pendingEnrollments.map((item) => {
                      const approving = remoteActionKey === `approve:${item.sessionId}`;
                      const denying = remoteActionKey === `deny:${item.sessionId}`;
                      return (
                        <div key={item.sessionId} className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 bg-white/[0.04] px-3 py-2">
                          <div className="space-y-0.5">
                            <div className="flex items-center gap-2">
                              <Smartphone className="w-3.5 h-3.5 text-[var(--atax-theme-accent)] shrink-0" />
                              <span className="text-xs font-mono text-white/90">{item.workerId}</span>
                              <span className="px-1.5 py-0.5 bg-white/[0.06] text-[11px] font-mono text-[var(--atax-theme-accent)]">{item.userCode}</span>
                            </div>
                            <div className="text-[11px] text-white/55">
                              {[item.platform, item.hostname, item.arch].filter(Boolean).join(' · ') || 'Remote device'}
                            </div>
                          </div>
                          <div className="flex items-center gap-2 shrink-0">
                            <Button type="button" variant="softAccent" size="sm" disabled={remoteActionKey !== null} onClick={() => void handleApproveEnrollment({ sessionId: item.sessionId, userCode: item.userCode })}>
                              <CheckCircle2 className="w-3.5 h-3.5" />
                              {approving ? 'Approving…' : 'Approve'}
                            </Button>
                            <Button type="button" variant="ghost" size="sm" disabled={remoteActionKey !== null} onClick={() => void handleDenyEnrollment(item)}>
                              <XCircle className="w-3.5 h-3.5" />
                              {denying ? 'Denying…' : 'Deny'}
                            </Button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </BaseTransparentWidget>
              {pairedTokens.length > 0 && (
                <BaseTransparentWidget variant="notice" data-testid="settings-remote-tokens" className="p-3 space-y-2">
                  <div className="atax-text-label text-white/65">Paired Devices ({pairedTokens.length})</div>
                  <div className="space-y-1.5">
                    {pairedTokens.map((tok) => {
                      const actionId = tok.tokenId || tok.workerId;
                      const revoking = remoteActionKey === `revoke:${actionId}`;
                      const isOnline = Boolean(tok.online);
                      const actionLabel = tok.tokenId ? 'Revoke' : 'Remove';
                      return (
                        <div key={actionId} className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 bg-white/[0.04] px-3 py-2">
                          <div className="space-y-0.5">
                            <div className="flex items-center gap-2">
                              <span className={`inline-block w-2 h-2 rounded-full ${isOnline ? 'bg-emerald-400' : 'bg-zinc-500'}`} />
                              <span className="text-xs font-mono text-white/90">{tok.workerId}</span>
                              <span className="text-[10px] font-mono uppercase text-white/55">{isOnline ? 'Online' : 'Offline'}</span>
                            </div>
                            <div className="text-[11px] text-white/55">
                              {[tok.platform, tok.arch, tok.deviceName, tok.approvedBy ? `approved by ${tok.approvedBy}` : null].filter(Boolean).join(' · ')}
                            </div>
                          </div>
                          <Button type="button" variant="ghost" size="sm" disabled={remoteActionKey !== null} onClick={() => void handleRevokeRemoteToken(tok)}>
                            <Trash2 className="w-3.5 h-3.5" />
                            {revoking ? (tok.tokenId ? 'Revoking…' : 'Removing…') : actionLabel}
                          </Button>
                        </div>
                      );
                    })}
                  </div>
                </BaseTransparentWidget>
              )}
            </div>
          ),
        },
        {
          id: 'setting-accounts',
          title: 'Provider Accounts',
          shortLabel: 'Accounts',
          subtitle: 'API & Cloud Credentials',
          description: `${accounts.length} configured account(s) across ${PROVIDER_CATALOG.length} providers`,
          statusLabel: accounts.length > 0 ? `${accounts.length} linked` : 'empty',
          meta: 'Rotate, test & inspect',
          icon: <ShieldCheck className="w-5 h-5" />,
          selected: selectedSettingNodeId === 'setting-accounts',
          ariaLabel: 'Provider accounts settings',
          overlaySubtitle: 'Provider Accounts & Credentials',
          overlayWidthClass: 'max-w-3xl',
          onClick: () => setSelectedSettingNodeId('setting-accounts'),
          overlayContent: (
            <AccountsTilesView
              accounts={accounts}
              loadingAccounts={loadingAccounts}
              testResults={testResults}
              rotateTarget={rotateTarget}
              onClearRotateTarget={() => setRotateTarget(null)}
              onInspectAccount={(entry, account) => setDrawerState({ entry, account })}
              onSaveAccount={handleSaveAccount}
            />
          ),
        },
        {
          id: 'setting-storage-github',
          title: 'ATAX Storage GitHub',
          shortLabel: 'GitHub Backup',
          subtitle: 'Dedicated backup account',
          description: ataxStorageAccount.configured ? `${ataxStorageAccount.alias} (${ataxStorageAccount.owner})` : 'Not designated yet',
          statusLabel: ataxStorageAccount.configured ? 'linked' : 'unset',
          meta: 'Skills & capabilities repos',
          icon: <Download className="w-5 h-5" />,
          selected: selectedSettingNodeId === 'setting-storage-github',
          ariaLabel: 'ATAX Storage GitHub account settings',
          overlaySubtitle: 'ATAX Storage GitHub Account',
          overlayWidthClass: 'max-w-2xl',
          onClick: () => setSelectedSettingNodeId('setting-storage-github'),
          overlayContent: (
            <div data-testid="atax-github-storage-card" className="space-y-3">
              <p className="text-xs text-white/70">
                Designate a dedicated GitHub account where ATAX backs up skills-only capabilities, full capabilities, workflows, and self-improving System/Subsystem repos.
              </p>
              <form onSubmit={(e) => void handleSaveAtaxStorageAccount(e)} className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="flex flex-col gap-1">
                  <span className="atax-text-label text-white/60">GitHub Account</span>
                  <SelectInput
                    aria-label="ATAX storage GitHub account"
                    data-testid="atax-storage-account-select"
                    value={ataxStorageDraft.alias}
                    onChange={(e) => setAtaxStorageDraft((prev) => ({ ...prev, alias: e.target.value }))}
                    className="text-xs font-mono"
                  >
                    <option value="">— Not designated —</option>
                    {githubAccounts.map((acct) => (
                      <option key={acct.alias} value={acct.alias}>{acct.alias}</option>
                    ))}
                  </SelectInput>
                </label>
                <label className="flex flex-col gap-1">
                  <span className="atax-text-label text-white/60">GitHub Owner / Org</span>
                  <TextInput
                    aria-label="ATAX storage GitHub owner"
                    data-testid="atax-storage-owner-input"
                    placeholder="your-atax-storage-user"
                    value={ataxStorageDraft.owner}
                    onChange={(e) => setAtaxStorageDraft((prev) => ({ ...prev, owner: e.target.value }))}
                    className="text-xs font-mono"
                  />
                </label>
                <label className="flex flex-col gap-1">
                  <span className="atax-text-label text-white/60">Skills-Only Repo</span>
                  <TextInput
                    aria-label="ATAX skills-only capabilities repo"
                    value={ataxStorageDraft.skillsOnlyRepo}
                    onChange={(e) => setAtaxStorageDraft((prev) => ({ ...prev, skillsOnlyRepo: e.target.value }))}
                    className="text-xs font-mono"
                  />
                </label>
                <label className="flex flex-col gap-1">
                  <span className="atax-text-label text-white/60">Full Capabilities Repo</span>
                  <TextInput
                    aria-label="ATAX full capabilities repo"
                    value={ataxStorageDraft.capabilitiesRepo}
                    onChange={(e) => setAtaxStorageDraft((prev) => ({ ...prev, capabilitiesRepo: e.target.value }))}
                    className="text-xs font-mono"
                  />
                </label>
                <div className="sm:col-span-2 flex flex-wrap items-center justify-between gap-2 pt-1">
                  <div className="text-[11px] font-mono text-white/55">
                    {ataxStorageAccount.configured
                      ? `Managed: ${ataxStorageAccount.owner}/${ataxStorageAccount.skillsOnlyRepo} · ${ataxStorageAccount.owner}/${ataxStorageAccount.capabilitiesRepo}`
                      : 'Add a dedicated GitHub account in Provider Accounts first.'}
                  </div>
                  <div className="flex items-center gap-2">
                    {ataxStorageAccount.configured && (
                      <Button type="button" variant="ghost" size="sm" disabled={savingAtaxStorage} onClick={() => void handleClearAtaxStorageAccount()}>
                        Clear
                      </Button>
                    )}
                    <Button type="submit" variant="softAccent" size="sm" disabled={savingAtaxStorage} data-testid="save-atax-storage-account-btn">
                      {savingAtaxStorage ? 'Saving…' : 'Save Storage Account'}
                    </Button>
                  </div>
                </div>
              </form>
              {ataxStorageNotice && (
                <div className="text-xs font-mono text-[var(--atax-theme-accent)]">{ataxStorageNotice}</div>
              )}
            </div>
          ),
        },
      ],
    },
  ];

  return (
    <div className="relative h-full w-full overflow-hidden">
      <ConstellationTileGrid
        fullScreen
        overlayTopOffsetPx={overlayTopOffsetPx}
        ariaLabel="Settings Constellation Menu"
        canvasTitle="Settings & Accounts"
        canvasSubtitle="Click to center · Arrows cycle · Double-click any node to configure"
        canvasTestId="settings-constellation-canvas"
        selectedItemId={selectedSettingNodeId}
        onSelectItem={setSelectedSettingNodeId}
        headerActions={
          <div className="flex items-center gap-1.5">
            <Button
              type="button"
              variant="softAccent"
              size="sm"
              data-testid="download-atax-remote-button"
              onClick={() => setRemoteDownloadOpen(true)}
            >
              <Download className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Download Remote</span>
            </Button>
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
                <IconButton label="Export JSON" size="icon" themeSurface={false} disabled={exporting} onClick={() => void handleExportCredentials()}>
                  <Download className="w-4 h-4 text-[var(--atax-theme-accent)]" />
                </IconButton>
                <IconButton label="Import JSON" size="icon" themeSurface={false} disabled={importing} onClick={() => fileInputRef.current?.click()}>
                  <Upload className="w-4 h-4 text-[#6EE7A8]" />
                </IconButton>
              </>
            )}
            <IconButton label="Refresh settings status" size="icon" themeSurface={false} onClick={() => void loadStatus()}>
              <RefreshCw className={`w-4 h-4 ${loadingStatus ? 'animate-spin' : ''}`} />
            </IconButton>
          </div>
        }
        floatingNotices={
          <>
            {statusError && (
              <BaseTransparentWidget variant="notice" role="alert" className="px-3 py-1.5 text-xs text-rose-200 max-w-md">
                {statusError}
              </BaseTransparentWidget>
            )}
            {transferNotice && (
              <BaseTransparentWidget variant="notice" role="status" className="px-3 py-1.5 text-xs text-emerald-200 flex items-center gap-2 max-w-md">
                <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                <span>{transferNotice}</span>
              </BaseTransparentWidget>
            )}
          </>
        }
        groups={settingsGroups}
      />

      <AtaxRemoteDownloadModal
        open={remoteDownloadOpen}
        onClose={() => setRemoteDownloadOpen(false)}
      />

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
