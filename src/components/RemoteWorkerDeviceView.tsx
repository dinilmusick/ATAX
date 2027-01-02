import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  Clock,
  ExternalLink,
  MessageSquare,
  Monitor,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Wifi,
  WifiOff,
} from 'lucide-react';
import type { ActiveTab } from '../types/substrate';
import {
  isFallbackRemoteDeviceLabel,
  reconcileRemoteApprovalState,
  resolveDeviceDisplayName,
} from '../utils/remoteClientMode';

export interface RemoteWorkerDeviceViewProps {
  remoteWorkerId?: string | null;
  remotePlatform?: string | null;
  localUiUrl?: string | null;
  refreshTick?: number;
  overlayTopOffsetPx?: number;
  onLoadingChange?: (loading: boolean) => void;
  onNavigateTab?: (tab: ActiveTab) => void;
}

interface AuthStatusPayload {
  authentication?: {
    authenticated?: boolean;
    mode?: string | null;
    user?: {
      email?: string | null;
      display_name?: string | null;
      google_sub?: string | null;
    } | null;
  };
}

interface RemoteAuthStatusPayload {
  ok?: boolean;
  found?: boolean;
  request_id?: string | null;
  status?: string | null;
  approved?: boolean;
  approved_scopes?: string[];
  request?: {
    email?: string | null;
    display_name?: string | null;
    device_label?: string | null;
    platform?: string | null;
    status?: string | null;
    updated_at?: string | null;
    created_at?: string | null;
  } | null;
}

interface PairedDeviceRecord {
  tokenId?: string;
  workerId?: string;
  deviceName?: string | null;
  hostname?: string | null;
  platform?: string | null;
  arch?: string | null;
  online?: boolean;
  status?: string | null;
  revokedAt?: string | null;
  lastHeartbeatAt?: string | null;
  createdAt?: string | null;
}

interface PendingEnrollmentRecord {
  sessionId?: string;
  workerId?: string;
  deviceName?: string | null;
  platform?: string | null;
  status?: string | null;
}

function formatTimestamp(iso?: string | null): string {
  if (!iso) return 'Not available';
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed)) return iso;
  return new Date(parsed).toLocaleString();
}

export function RemoteWorkerDeviceView({
  remoteWorkerId = null,
  remotePlatform = null,
  localUiUrl = null,
  refreshTick = 0,
  overlayTopOffsetPx = 74,
  onLoadingChange,
  onNavigateTab,
}: RemoteWorkerDeviceViewProps) {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [authUser, setAuthUser] = useState<{
    email: string | null;
    displayName: string | null;
    googleSub: string | null;
  }>({ email: null, displayName: null, googleSub: null });
  const [remoteAuthStatus, setRemoteAuthStatus] = useState<RemoteAuthStatusPayload | null>(null);
  const [mcpAuthorized, setMcpAuthorized] = useState(false);
  const [pairedDevice, setPairedDevice] = useState<PairedDeviceRecord | null>(null);
  const [pendingEnrollment, setPendingEnrollment] = useState<PendingEnrollmentRecord | null>(null);
  const [showLocalControls, setShowLocalControls] = useState(false);

  const loadDeviceState = useCallback(async () => {
    setLoading(true);
    onLoadingChange?.(true);
    setError(null);
    try {
      const [settingsRes, tokensRes, pendingRes, meRes] = await Promise.allSettled([
        fetch('/api/settings/status', { cache: 'no-store', credentials: 'include' }),
        fetch('/api/local-workers/tokens', { cache: 'no-store', credentials: 'include' }),
        fetch('/api/local-workers/enroll/pending', { cache: 'no-store', credentials: 'include' }),
        fetch('/v1/remote/auth/me', { cache: 'no-store', credentials: 'include' }),
      ]);

      let email: string | null = null;
      let displayName: string | null = null;
      let googleSub: string | null = null;

      if (settingsRes.status === 'fulfilled' && settingsRes.value.ok) {
        const data = (await settingsRes.value.json().catch(() => ({}))) as AuthStatusPayload;
        email = data.authentication?.user?.email?.trim() || null;
        displayName = data.authentication?.user?.display_name?.trim() || null;
        googleSub = data.authentication?.user?.google_sub?.trim() || null;
      }

      let meAuthorized = false;
      if (meRes.status === 'fulfilled' && meRes.value.ok) {
        const meData = (await meRes.value.json().catch(() => ({}))) as {
          mcp_authorized?: boolean;
          user?: { email?: string | null; display_name?: string | null; google_sub?: string | null };
        };
        meAuthorized = Boolean(meData.mcp_authorized);
        if (!email && meData.user?.email) email = meData.user.email.trim();
        if (!displayName && meData.user?.display_name) displayName = meData.user.display_name.trim();
        if (!googleSub && meData.user?.google_sub) googleSub = meData.user.google_sub.trim();
      }

      setAuthUser({ email, displayName, googleSub });
      setMcpAuthorized(meAuthorized);

      const cleanWorkerId = (remoteWorkerId || '').trim();

      if (tokensRes.status === 'fulfilled' && tokensRes.value.ok) {
        const tokensData = (await tokensRes.value.json().catch(() => ({}))) as {
          pairedDevices?: PairedDeviceRecord[];
          tokens?: PairedDeviceRecord[];
        };
        const list = Array.isArray(tokensData.pairedDevices)
          ? tokensData.pairedDevices
          : Array.isArray(tokensData.tokens)
            ? tokensData.tokens
            : [];
        const matched = cleanWorkerId
          ? list.find((item) => String(item.workerId || '').trim() === cleanWorkerId) || null
          : list.length === 1
            ? list[0]
            : null;
        setPairedDevice(matched);
      } else {
        setPairedDevice(null);
      }

      if (pendingRes.status === 'fulfilled' && pendingRes.value.ok) {
        const pendingData = (await pendingRes.value.json().catch(() => ({}))) as {
          enrollments?: PendingEnrollmentRecord[];
        };
        const list = Array.isArray(pendingData.enrollments) ? pendingData.enrollments : [];
        const matchedPending = cleanWorkerId
          ? list.find((item) => String(item.workerId || '').trim() === cleanWorkerId) || null
          : null;
        setPendingEnrollment(matchedPending);
      } else {
        setPendingEnrollment(null);
      }

      if (email || googleSub) {
        const qs = new URLSearchParams();
        if (googleSub) qs.set('google_sub', googleSub);
        if (email) qs.set('email', email);
        const approvalRes = await fetch(`/v1/remote/auth/status?${qs.toString()}`, {
          cache: 'no-store',
          credentials: 'include',
        }).catch(() => null);
        if (approvalRes?.ok) {
          const approvalData = (await approvalRes.json().catch(() => null)) as RemoteAuthStatusPayload | null;
          setRemoteAuthStatus(approvalData);
        } else {
          setRemoteAuthStatus(null);
        }
      } else {
        setRemoteAuthStatus(null);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load device status.');
    } finally {
      setLoading(false);
      onLoadingChange?.(false);
    }
  }, [onLoadingChange, remoteWorkerId]);

  useEffect(() => {
    void loadDeviceState();
  }, [loadDeviceState, refreshTick]);

  const approval = useMemo(
    () =>
      reconcileRemoteApprovalState({
        remoteAuthStatus,
        mcpAuthorized,
        pairedDevice,
        pendingEnrollment,
      }),
    [mcpAuthorized, pairedDevice, pendingEnrollment, remoteAuthStatus],
  );

  const deviceName = useMemo(
    () =>
      resolveDeviceDisplayName({
        deviceName: pairedDevice?.deviceName || pendingEnrollment?.deviceName,
        hostname: pairedDevice?.hostname,
        deviceLabel: remoteAuthStatus?.request?.device_label,
        workerId: remoteWorkerId,
      }),
    [pairedDevice, pendingEnrollment, remoteAuthStatus, remoteWorkerId],
  );

  const rawDeviceLabel = remoteAuthStatus?.request?.device_label || null;
  const usingFallbackLabel = isFallbackRemoteDeviceLabel(rawDeviceLabel);
  const effectivePlatform = pairedDevice?.platform || remotePlatform || remoteAuthStatus?.request?.platform || 'macOS';
  const approvalEmail = authUser.email || remoteAuthStatus?.request?.email || 'Not signed in';
  const remoteIdentity =
    authUser.displayName ||
    remoteAuthStatus?.request?.display_name ||
    authUser.email ||
    remoteWorkerId ||
    'Unassigned remote identity';

  const isOnline = Boolean(pairedDevice?.online);
  const connectionStateLabel = pairedDevice
    ? isOnline
      ? pairedDevice.status === 'busy'
        ? 'Connected · Busy'
        : 'Connected · Online'
      : 'Disconnected · Offline'
    : approval.status === 'approved'
      ? 'Approved · Awaiting device heartbeat'
      : 'Not connected';

  const approvalBadgeClass =
    approval.status === 'approved'
      ? 'border-emerald-400/35 bg-emerald-500/15 text-emerald-200'
      : approval.status === 'pending'
        ? 'border-amber-400/35 bg-amber-500/15 text-amber-200'
        : approval.status === 'denied' || approval.status === 'revoked'
          ? 'border-rose-400/35 bg-rose-500/15 text-rose-200'
          : 'border-white/20 bg-white/[0.06] text-white/75';

  return (
    <div
      data-testid="remote-worker-device-view"
      className="relative h-full w-full overflow-y-auto px-4 sm:px-8 pb-10 text-white/90"
      style={{ paddingTop: `${Math.max(overlayTopOffsetPx, 74) + 12}px` }}
    >
      <div className="mx-auto max-w-4xl space-y-6">
        {/* Header */}
        <div className="flex flex-wrap items-start justify-between gap-4 border-b border-white/[0.1] pb-4">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-sm border border-white/15 bg-white/[0.05] text-sky-300">
              <Monitor className="h-5 w-5" aria-hidden="true" />
            </div>
            <div>
              <h1 className="text-base sm:text-lg font-semibold tracking-wide text-white">
                Remote Worker Device
              </h1>
              <p className="text-xs text-white/55">
                Dedicated device identity, approval state, and connection controls for this remote client.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {onNavigateTab && (
              <button
                type="button"
                data-testid="device-open-cloud-chat-btn"
                onClick={() => onNavigateTab('messages')}
                className="inline-flex items-center gap-1.5 rounded-sm border border-white/15 bg-white/[0.05] px-3 py-1.5 text-xs font-medium text-white/85 hover:bg-white/[0.1] hover:text-white transition-colors cursor-pointer"
              >
                <MessageSquare className="h-3.5 w-3.5 text-sky-300" aria-hidden="true" />
                <span>Open Cloud Chat</span>
              </button>
            )}
            <button
              type="button"
              data-testid="device-refresh-status-btn"
              onClick={() => void loadDeviceState()}
              disabled={loading}
              className="inline-flex items-center gap-1.5 rounded-sm border border-white/15 bg-white/[0.05] px-3 py-1.5 text-xs font-medium text-white/85 hover:bg-white/[0.1] hover:text-white transition-colors cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
              <span>Refresh</span>
            </button>
          </div>
        </div>

        {error && (
          <div
            role="alert"
            className="rounded-sm border border-rose-400/35 bg-rose-500/10 px-4 py-3 text-xs text-rose-200"
          >
            {error}
          </div>
        )}

        {/* Consolidated Status & Identity Grid */}
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          {/* Device Identity & Name */}
          <section
            aria-label="Device identity"
            className="rounded-sm border border-white/[0.12] bg-[#070d1a]/75 p-4 backdrop-blur-md space-y-3"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-[11px] font-semibold uppercase tracking-[0.12em] text-white/60">
                Device Details
              </h2>
              <span className="inline-flex items-center gap-1.5 text-[11px] text-white/65">
                {isOnline ? (
                  <Wifi className="h-3.5 w-3.5 text-emerald-300" aria-hidden="true" />
                ) : (
                  <WifiOff className="h-3.5 w-3.5 text-white/45" aria-hidden="true" />
                )}
                <span>{effectivePlatform}</span>
              </span>
            </div>

            <dl className="space-y-2.5 text-xs">
              <div className="flex flex-col gap-0.5">
                <dt className="text-[10px] uppercase tracking-wider text-white/45">Device Name</dt>
                <dd data-testid="device-field-name" className="font-medium text-white">
                  {deviceName}
                </dd>
              </div>
              <div className="flex flex-col gap-0.5">
                <dt className="text-[10px] uppercase tracking-wider text-white/45">Device Identity</dt>
                <dd data-testid="device-field-identity" className="font-mono text-white/85 break-all">
                  {remoteWorkerId || pairedDevice?.workerId || 'Not assigned'}
                </dd>
              </div>
              <div className="flex flex-col gap-0.5">
                <dt className="text-[10px] uppercase tracking-wider text-white/45">Remote Identity</dt>
                <dd data-testid="device-field-remote-identity" className="text-white/85 break-all">
                  {remoteIdentity}
                  {usingFallbackLabel && rawDeviceLabel && (
                    <span className="ml-2 text-[10px] text-white/45">
                      (default client label: {rawDeviceLabel})
                    </span>
                  )}
                </dd>
              </div>
              <div className="flex flex-col gap-0.5">
                <dt className="text-[10px] uppercase tracking-wider text-white/45">Connection State</dt>
                <dd data-testid="device-field-connection" className="text-white/85">
                  {connectionStateLabel}
                </dd>
              </div>
              {pairedDevice?.lastHeartbeatAt && (
                <div className="flex flex-col gap-0.5">
                  <dt className="text-[10px] uppercase tracking-wider text-white/45">Last Seen</dt>
                  <dd className="text-white/70">{formatTimestamp(pairedDevice.lastHeartbeatAt)}</dd>
                </div>
              )}
            </dl>
          </section>

          {/* Approval Status */}
          <section
            aria-label="Approval status"
            className="rounded-sm border border-white/[0.12] bg-[#070d1a]/75 p-4 backdrop-blur-md space-y-3"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-[11px] font-semibold uppercase tracking-[0.12em] text-white/60">
                Cloud Approval
              </h2>
              <span
                data-testid="device-approval-badge"
                data-approval-status={approval.status}
                className={`inline-flex items-center gap-1.5 rounded-sm border px-2 py-0.5 text-[11px] font-medium ${approvalBadgeClass}`}
              >
                {approval.status === 'approved' ? (
                  <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
                ) : approval.status === 'pending' ? (
                  <Clock className="h-3.5 w-3.5" aria-hidden="true" />
                ) : (
                  <ShieldAlert className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                <span>{approval.label}</span>
              </span>
            </div>

            <dl className="space-y-2.5 text-xs">
              <div className="flex flex-col gap-0.5">
                <dt className="text-[10px] uppercase tracking-wider text-white/45">Approval Email</dt>
                <dd data-testid="device-field-approval-email" className="text-white/90 break-all">
                  {approvalEmail}
                </dd>
              </div>
              <div className="flex flex-col gap-0.5">
                <dt className="text-[10px] uppercase tracking-wider text-white/45">Approval Status</dt>
                <dd data-testid="device-field-approval-status" className="flex items-center gap-1.5 text-white/90">
                  {approval.status === 'approved' && (
                    <CheckCircle2 className="h-3.5 w-3.5 text-emerald-300 shrink-0" aria-hidden="true" />
                  )}
                  <span>{approval.label}</span>
                </dd>
              </div>
              {remoteAuthStatus?.approved_scopes && remoteAuthStatus.approved_scopes.length > 0 && (
                <div className="flex flex-col gap-1">
                  <dt className="text-[10px] uppercase tracking-wider text-white/45">Approved Permissions</dt>
                  <dd className="flex flex-wrap gap-1.5">
                    {remoteAuthStatus.approved_scopes.map((scope) => (
                      <span
                        key={scope}
                        className="rounded-sm border border-white/15 bg-white/[0.05] px-1.5 py-0.5 font-mono text-[10px] text-white/80"
                      >
                        {scope}
                      </span>
                    ))}
                  </dd>
                </div>
              )}
            </dl>
          </section>
        </div>

        {/* Dedicated Local Device Controls (strictly inside this tab, never a global overlay) */}
        {localUiUrl && (
          <section
            aria-label="Local device controls"
            className="rounded-sm border border-white/[0.12] bg-[#070d1a]/75 p-4 backdrop-blur-md space-y-3"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-[11px] font-semibold uppercase tracking-[0.12em] text-white/60">
                  Device Controls
                </h2>
                <p className="mt-0.5 text-xs text-white/55">
                  Local daemon controls hosted on this machine.
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setShowLocalControls((v) => !v)}
                  className="inline-flex items-center gap-1.5 rounded-sm border border-white/15 bg-white/[0.05] px-3 py-1.5 text-xs text-white/85 hover:bg-white/[0.1] transition-colors cursor-pointer"
                >
                  <span>{showLocalControls ? 'Hide Embedded Controls' : 'Show Embedded Controls'}</span>
                </button>
                <a
                  href={localUiUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 rounded-sm border border-white/15 bg-white/[0.05] px-2.5 py-1.5 text-xs text-white/80 hover:bg-white/[0.1] hover:text-white transition-colors"
                >
                  <span>Open Window</span>
                  <ExternalLink className="h-3 w-3" aria-hidden="true" />
                </a>
              </div>
            </div>

            {showLocalControls && (
              <iframe
                title="Local Remote Worker Device Controls"
                src={localUiUrl}
                className="w-full min-h-[540px] rounded-sm border border-white/[0.12] bg-[#030712]"
              />
            )}
          </section>
        )}
      </div>
    </div>
  );
}
