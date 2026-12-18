import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Cloud,
  ExternalLink,
  Globe,
  Hand,
  Laptop,
  Pause,
  Play,
  Plus,
  RefreshCw,
  ShieldAlert,
  Smartphone,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
import { Button } from './ui/Button';
import { SelectInput, Surface, TextInput } from './ui/Surface';

interface BrowserSessionSummary {
  sessionId: string;
  provider: 'atax_remote' | 'cloudflare_browser_run';
  workerId: string | null;
  status: string;
  lease: { workerId: string; epoch: number; expiresAt: string } | null;
  checkpoint: { url: string; title?: string; capturedAt: string } | null;
  currentIntent?: string;
  credentialRefs: string[];
  recoveryMetadata?: {
    failoverCount: number;
    migrationMode: string;
    reauthRequired?: boolean;
    reason?: string;
  };
  updatedAt: string;
  expiresAt: string;
}

interface BrowserIntervention {
  interventionId: string;
  sessionId: string;
  reason: string;
  instructions: string;
  status: 'pending' | 'in_progress' | 'completed' | 'failed' | 'expired';
  requestedAt: string;
  expiresAt: string;
  viewerCapabilityRef: string;
  resolutionNote?: string;
}

interface LiveViewGrant {
  capabilityToken: string;
  sessionId: string;
  scope: 'view' | 'interact';
  expiresAt: string;
  provider: 'atax_remote' | 'cloudflare_browser_run';
  viewerEndpoint: string;
  readonly: boolean;
}

interface BrowserWorkerInfo {
  workerId: string;
  online: boolean;
  healthy: boolean;
  activeSessions: number;
  capabilities: {
    platform: string;
    engines: string[];
    headful: boolean;
    liveView: boolean;
    inputControl: boolean;
    maxConcurrentSessions: number;
  };
}

interface LiveViewStreamInfo {
  sessionId: string;
  provider: 'atax_remote' | 'cloudflare_browser_run';
  workerId: string | null;
  scope: 'view' | 'interact';
  readonly: boolean;
  embedUrl: string | null;
  expiresAt: string;
  activeUrl: string | null;
  message?: string;
}

interface BrowserWorkspaceViewProps {
  refreshTick: number;
  onLoadingChange?: (loading: boolean) => void;
  initialSessionId?: string | null;
  initialAutoLive?: 'view' | 'interact' | null;
  initialProviderSessionId?: string | null;
  initialStartUrl?: string | null;
  embedded?: boolean;
  scopedWorkerId?: string | null;
  scopedChannelTitle?: string | null;
  onClosePane?: () => void;
  onSessionCountChange?: (counts: { total: number; matchingWorker: number }) => void;
}

export function BrowserWorkspaceView({
  refreshTick,
  onLoadingChange,
  initialSessionId = null,
  initialAutoLive = null,
  initialProviderSessionId = null,
  initialStartUrl = null,
  embedded = false,
  scopedWorkerId = null,
  scopedChannelTitle = null,
  onClosePane,
  onSessionCountChange,
}: BrowserWorkspaceViewProps) {
  const [sessions, setSessions] = useState<BrowserSessionSummary[]>([]);
  const [workers, setWorkers] = useState<BrowserWorkerInfo[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(initialSessionId);
  const [interventions, setInterventions] = useState<BrowserIntervention[]>([]);
  const [liveGrant, setLiveGrant] = useState<LiveViewGrant | null>(null);
  const [liveStream, setLiveStream] = useState<LiveViewStreamInfo | null>(null);
  const reattachAttemptedRef = useRef(false);
  const autoLiveAttemptedRef = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [authRequired, setAuthRequired] = useState(false);
  const [busy, setBusy] = useState(false);

  // New session form
  const [showCreate, setShowCreate] = useState(false);
  const [startUrl, setStartUrl] = useState('https://example.com');
  const [intentInput, setIntentInput] = useState('');
  const [preferredPlatform, setPreferredPlatform] = useState<string>('auto');

  // Intervention resolution note
  const [resolutionNote, setResolutionNote] = useState('');
  const [verifiedUrl, setVerifiedUrl] = useState('');

  const loadOverview = useCallback(async () => {
    onLoadingChange?.(true);
    setError(null);
    try {
      const [sessRes, workerRes] = await Promise.all([
        fetch('/api/browser/sessions', { credentials: 'include' }),
        fetch('/api/browser/workers', { credentials: 'include' }),
      ]);
      if (sessRes.status === 401 || workerRes.status === 401) {
        setAuthRequired(true);
        setSessions([]);
        setWorkers([]);
        return;
      }
      setAuthRequired(false);
      const sessData = await sessRes.json().catch(() => ({}));
      const workerData = await workerRes.json().catch(() => ({}));
      let list = Array.isArray(sessData.sessions) ? (sessData.sessions as BrowserSessionSummary[]) : [];
      if (
        initialSessionId &&
        initialProviderSessionId &&
        !reattachAttemptedRef.current &&
        !list.some((s) => s.sessionId === initialSessionId)
      ) {
        reattachAttemptedRef.current = true;
        const reattachRes = await fetch(
          `/api/browser/sessions/${encodeURIComponent(initialSessionId)}/reattach`,
          {
            method: 'POST',
            credentials: 'include',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              providerSessionId: initialProviderSessionId,
              startUrl: initialStartUrl || undefined,
            }),
          }
        );
        if (reattachRes.ok) {
          const reattached = await reattachRes.json().catch(() => ({}));
          if (reattached.session) {
            list = [reattached.session as BrowserSessionSummary, ...list];
          }
        }
      }
      if (scopedWorkerId) {
        list = [...list].sort((a, b) => {
          const aMatch = a.workerId === scopedWorkerId || a.lease?.workerId === scopedWorkerId;
          const bMatch = b.workerId === scopedWorkerId || b.lease?.workerId === scopedWorkerId;
          if (aMatch !== bMatch) return aMatch ? -1 : 1;
          return 0;
        });
      }
      setSessions(list);
      onSessionCountChange?.({
        total: list.filter((s) => s.status !== 'closed' && s.status !== 'failed').length,
        matchingWorker: scopedWorkerId
          ? list.filter(
              (s) =>
                s.status !== 'closed' &&
                s.status !== 'failed' &&
                (s.workerId === scopedWorkerId || s.lease?.workerId === scopedWorkerId)
            ).length
          : 0,
      });
      setWorkers(Array.isArray(workerData.workers) ? (workerData.workers as BrowserWorkerInfo[]) : []);
      if (initialSessionId && list.some((s) => s.sessionId === initialSessionId)) {
        setSelectedId(initialSessionId);
      } else if (
        scopedWorkerId &&
        (!selectedId || !list.some((s) => s.sessionId === selectedId))
      ) {
        const matched = list.find(
          (s) => s.workerId === scopedWorkerId || s.lease?.workerId === scopedWorkerId
        );
        if (matched) {
          setSelectedId(matched.sessionId);
        } else if (list.length > 0) {
          setSelectedId(list[0].sessionId);
        }
      } else if (list.length > 0 && !selectedId) {
        setSelectedId(list[0].sessionId);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load browser workspace.');
    } finally {
      onLoadingChange?.(false);
    }
  }, [
    onLoadingChange,
    selectedId,
    initialSessionId,
    initialProviderSessionId,
    initialStartUrl,
    scopedWorkerId,
    onSessionCountChange,
  ]);

  const loadSessionDetail = useCallback(async (sessionId: string) => {
    try {
      const res = await fetch(`/api/browser/sessions/${encodeURIComponent(sessionId)}`, {
        credentials: 'include',
      });
      if (!res.ok) return;
      const data = await res.json();
      setInterventions(Array.isArray(data.interventions) ? data.interventions : []);
      if (data.session?.checkpoint?.url) {
        setVerifiedUrl(data.session.checkpoint.url);
      }
    } catch {
      // Non-fatal detail fetch
    }
  }, []);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview, refreshTick]);

  useEffect(() => {
    if (selectedId) {
      setLiveGrant(null);
      setLiveStream(null);
      void loadSessionDetail(selectedId);
    }
  }, [selectedId, loadSessionDetail]);

  const selectedSession = sessions.find((s) => s.sessionId === selectedId) || null;
  const activeIntervention = interventions.find(
    (i) => i.status === 'pending' || i.status === 'in_progress'
  );

  const handleCreateSession = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const requirements: Record<string, unknown> = { requireLiveView: true };
      if (preferredPlatform !== 'auto') {
        requirements.preferredPlatform = preferredPlatform;
      }
      if (scopedWorkerId) {
        requirements.preferredWorkerId = scopedWorkerId;
      }
      const defaultIntent = scopedChannelTitle
        ? `Chat browser session (${scopedChannelTitle})`
        : 'Interactive browser session';
      const res = await fetch('/api/browser/sessions', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          startUrl: startUrl.trim() || undefined,
          currentIntent: intentInput.trim() || defaultIntent,
          requirements,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      setShowCreate(false);
      setIntentInput('');
      if (data.session?.sessionId) {
        setSelectedId(data.session.sessionId);
      }
      await loadOverview();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create browser session.');
    } finally {
      setBusy(false);
    }
  };

  const handleOpenLiveView = useCallback(async (scope: 'view' | 'interact') => {
    if (!selectedSession) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/browser/sessions/${encodeURIComponent(selectedSession.sessionId)}/live-view`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ scope, ttlSeconds: 600 }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      const grant = data.grant as LiveViewGrant;
      setLiveGrant(grant);
      const streamRes = await fetch(
        `${grant.viewerEndpoint}?token=${encodeURIComponent(grant.capabilityToken)}`,
        { credentials: 'include' }
      );
      const streamData = await streamRes.json().catch(() => ({}));
      if (!streamRes.ok) {
        throw new Error(streamData.error || `Failed to resolve Live View stream (HTTP ${streamRes.status})`);
      }
      setLiveStream((streamData.stream as LiveViewStreamInfo) || null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to open live view.');
    } finally {
      setBusy(false);
    }
  }, [selectedSession]);

  useEffect(() => {
    if (
      initialAutoLive &&
      selectedSession &&
      selectedSession.sessionId === initialSessionId &&
      !autoLiveAttemptedRef.current &&
      selectedSession.status !== 'closed' &&
      selectedSession.status !== 'failed'
    ) {
      autoLiveAttemptedRef.current = true;
      void handleOpenLiveView(initialAutoLive);
    }
  }, [initialAutoLive, initialSessionId, selectedSession, handleOpenLiveView]);

  const handlePauseForUser = async () => {
    if (!selectedSession) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/browser/sessions/${encodeURIComponent(selectedSession.sessionId)}/interventions`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          reason: 'sensitive_confirmation',
          instructions: 'Operator paused automation to inspect or interact with the live browser.',
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      await Promise.all([loadOverview(), loadSessionDetail(selectedSession.sessionId)]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to pause session.');
    } finally {
      setBusy(false);
    }
  };

  const handleResolveIntervention = async (action: 'done' | 'failed') => {
    if (!selectedSession || !activeIntervention) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(
        `/api/browser/sessions/${encodeURIComponent(selectedSession.sessionId)}/interventions/${encodeURIComponent(activeIntervention.interventionId)}/resolve`,
        {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action,
            note: resolutionNote.trim() || undefined,
            verifiedCheckpoint:
              action === 'done'
                ? {
                    url: verifiedUrl.trim() || selectedSession.checkpoint?.url || 'https://example.com',
                    title: selectedSession.checkpoint?.title || 'Verified Browser State',
                    capturedAt: new Date().toISOString(),
                  }
                : undefined,
          }),
        }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      setResolutionNote('');
      await Promise.all([loadOverview(), loadSessionDetail(selectedSession.sessionId)]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to resolve intervention.');
    } finally {
      setBusy(false);
    }
  };

  const handleFailover = async () => {
    if (!selectedSession) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/browser/sessions/${encodeURIComponent(selectedSession.sessionId)}/failover`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ explicitRelease: true }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      await Promise.all([loadOverview(), loadSessionDetail(selectedSession.sessionId)]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failover did not complete.');
    } finally {
      setBusy(false);
    }
  };

  const handleCloseSession = async () => {
    if (!selectedSession) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/browser/sessions/${encodeURIComponent(selectedSession.sessionId)}/close`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: 'closed_from_browser_workspace' }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      setLiveGrant(null);
      setLiveStream(null);
      await loadOverview();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to close session.');
    } finally {
      setBusy(false);
    }
  };

  if (authRequired) {
    return (
      <Surface className="p-6 max-w-2xl mx-auto mt-8">
        <div className="flex items-start gap-3">
          <ShieldAlert className="w-5 h-5 text-[var(--atax-theme-accent)] shrink-0 mt-0.5" />
          <div>
            <h2 className="font-display text-sm uppercase tracking-wider font-semibold">
              Session Expired
            </h2>
            <p className="text-xs text-[var(--atax-theme-text-muted)] mt-1">
              Your ATAX login session has expired. Reload the page to sign back in and resume browser sessions.
            </p>
            <Button variant="secondary" className="mt-3" onClick={() => window.location.reload()}>
              Reload to Sign In
            </Button>
          </div>
        </div>
      </Surface>
    );
  }

  return (
    <div
      data-testid={embedded ? 'chat-browser-pane' : 'browser-workspace-root'}
      className={embedded ? 'h-full min-h-0 flex flex-col gap-3 p-3 overflow-y-auto' : 'flex flex-col gap-4'}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <h1 className={`font-display ${embedded ? 'text-xs' : 'text-base'} uppercase tracking-wider font-bold flex items-center gap-2`}>
            <Globe className="w-4 h-4 text-[var(--atax-theme-accent)] shrink-0" />
            <span className="truncate">
              {embedded
                ? scopedChannelTitle
                  ? `Browser · ${scopedChannelTitle}`
                  : 'Chat Browser Session'
                : 'Hybrid Browser Workspace'}
            </span>
          </h1>
          {!embedded && (
            <p className="text-xs text-[var(--atax-theme-text-muted)]">
              ATAX Remote workers (macOS, Linux, Android) with Cloudflare Browser Run fallback, fenced failover, and human handoff.
            </p>
          )}
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          <Button variant="secondary" onClick={() => void loadOverview()} disabled={busy}>
            <RefreshCw className="w-3.5 h-3.5 mr-1" />
            Refresh
          </Button>
          <Button variant="primary" onClick={() => setShowCreate((v) => !v)} disabled={busy}>
            <Plus className="w-3.5 h-3.5 mr-1" />
            New Session
          </Button>
          {embedded && onClosePane && (
            <button
              type="button"
              onClick={onClosePane}
              title="Close browser pane"
              aria-label="Close browser pane"
              className="p-1.5 rounded-xs border border-[var(--atax-theme-node-border)] text-[var(--atax-theme-text)] hover:text-[var(--atax-theme-accent)] cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      {error && (
        <div className="border border-red-500/40 bg-red-500/10 text-red-200 px-3 py-2 text-xs font-mono rounded-xs flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {showCreate && (
        <Surface className="p-4">
          <form onSubmit={handleCreateSession} className="grid grid-cols-1 md:grid-cols-4 gap-3 items-end">
            <div className="md:col-span-2">
              <label className="block text-[11px] font-mono uppercase text-[var(--atax-theme-text-muted)] mb-1">
                Start URL
              </label>
              <TextInput
                value={startUrl}
                onChange={(e) => setStartUrl(e.target.value)}
                placeholder="https://example.com"
              />
            </div>
            <div>
              <label className="block text-[11px] font-mono uppercase text-[var(--atax-theme-text-muted)] mb-1">
                Target Runtime
              </label>
              <SelectInput
                value={preferredPlatform}
                onChange={(e) => setPreferredPlatform(e.target.value)}
              >
                <option value="auto">Auto (ATAX Remote -&gt; Cloudflare)</option>
                <option value="macos">ATAX Remote · macOS</option>
                <option value="linux">ATAX Remote · Linux</option>
                <option value="android">ATAX Remote · Android</option>
                <option value="cloudflare">Cloudflare Browser Run</option>
              </SelectInput>
            </div>
            <div>
              <label className="block text-[11px] font-mono uppercase text-[var(--atax-theme-text-muted)] mb-1">
                Automation Intent
              </label>
              <TextInput
                value={intentInput}
                onChange={(e) => setIntentInput(e.target.value)}
                placeholder="e.g. Complete OAuth consent"
              />
            </div>
            <div className="md:col-span-4 flex justify-end gap-2">
              <Button type="button" variant="secondary" onClick={() => setShowCreate(false)}>
                Cancel
              </Button>
              <Button type="submit" variant="primary" disabled={busy}>
                Launch Browser Session
              </Button>
            </div>
          </form>
        </Surface>
      )}

      <div className={embedded ? 'flex flex-col gap-3' : 'grid grid-cols-1 lg:grid-cols-12 gap-4'}>
        {/* Left: Sessions & Workers */}
        <div className={embedded ? 'flex flex-col gap-3' : 'lg:col-span-4 flex flex-col gap-3'}>
          <Surface className="p-3">
            <h2 className="text-xs font-mono uppercase tracking-wider text-[var(--atax-theme-text-muted)] mb-2">
              Sessions ({sessions.length})
            </h2>
            {sessions.length === 0 ? (
              <p className="text-xs text-[var(--atax-theme-text-muted)] py-4 text-center">
                No active or recoverable browser sessions.
              </p>
            ) : (
              <div className="flex flex-col gap-2">
                {sessions.map((s) => (
                  <button
                    key={s.sessionId}
                    type="button"
                    onClick={() => setSelectedId(s.sessionId)}
                    className={`text-left p-2.5 rounded-xs border transition-colors cursor-pointer ${
                      selectedId === s.sessionId
                        ? 'border-[var(--atax-theme-accent)] bg-[var(--atax-theme-accent)]/10'
                        : 'border-[var(--atax-theme-node-border)] hover:border-[var(--atax-theme-accent)]/50'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-xs font-semibold truncate">{s.sessionId}</span>
                      <span className="text-[10px] font-mono uppercase px-1.5 py-0.5 rounded-xs bg-black/30">
                        {s.status}
                      </span>
                    </div>
                    <div className="text-[11px] text-[var(--atax-theme-text-muted)] mt-1 flex items-center gap-1.5 truncate">
                      {s.provider === 'cloudflare_browser_run' ? (
                        <Cloud className="w-3 h-3 shrink-0" />
                      ) : (
                        <Laptop className="w-3 h-3 shrink-0" />
                      )}
                      <span className="truncate">
                        {s.provider === 'cloudflare_browser_run'
                          ? 'Cloudflare Browser Run'
                          : `ATAX Remote (${s.workerId || 'unassigned'})`}
                      </span>
                    </div>
                    {s.checkpoint?.url && (
                      <div className="text-[10px] font-mono text-[var(--atax-theme-text-muted)] truncate mt-0.5">
                        {s.checkpoint.url}
                      </div>
                    )}
                  </button>
                ))}
              </div>
            )}
          </Surface>

          <Surface className="p-3">
            <h2 className="text-xs font-mono uppercase tracking-wider text-[var(--atax-theme-text-muted)] mb-2">
              Browser Workers ({workers.length})
            </h2>
            {workers.length === 0 ? (
              <p className="text-xs text-[var(--atax-theme-text-muted)]">
                No local workers advertising browser capacity yet; Cloudflare Browser Run handles cloud fallback.
              </p>
            ) : (
              <div className="flex flex-col gap-2">
                {workers.map((w) => (
                  <div
                    key={w.workerId}
                    className="p-2 border border-[var(--atax-theme-node-border)] rounded-xs text-xs"
                  >
                    <div className="flex items-center justify-between">
                      <span className="font-mono font-semibold flex items-center gap-1.5">
                        {w.capabilities.platform === 'android' ? (
                          <Smartphone className="w-3.5 h-3.5" />
                        ) : (
                          <Laptop className="w-3.5 h-3.5" />
                        )}
                        {w.workerId}
                      </span>
                      <span className={w.healthy ? 'text-emerald-400 font-mono text-[10px]' : 'text-amber-400 font-mono text-[10px]'}>
                        {w.healthy ? 'HEALTHY' : 'OFFLINE'}
                      </span>
                    </div>
                    <div className="text-[10px] font-mono text-[var(--atax-theme-text-muted)] mt-1">
                      {w.capabilities.platform} · {w.capabilities.engines.join(', ')} · {w.activeSessions}/
                      {w.capabilities.maxConcurrentSessions} active
                    </div>
                  </div>
                ))}
              </div>
            )}
          </Surface>
        </div>

        {/* Right: Active Session Live View & Human Intervention */}
        <div className={embedded ? 'flex flex-col gap-3' : 'lg:col-span-8 flex flex-col gap-3'}>
          {!selectedSession ? (
            <Surface className="p-8 text-center text-xs text-[var(--atax-theme-text-muted)]">
              Select a browser session on the left or create a new session to open Live View and intervention controls.
            </Surface>
          ) : (
            <>
              <Surface className="p-4">
                <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-[var(--atax-theme-node-border)]">
                  <div>
                    <div className="font-mono text-xs font-bold">{selectedSession.sessionId}</div>
                    <div className="text-xs text-[var(--atax-theme-text-muted)] mt-0.5">
                      Attempting: {selectedSession.currentIntent || 'Browser automation'}
                    </div>
                    <div className="text-[11px] font-mono text-[var(--atax-theme-text-muted)] mt-0.5">
                      Page: {selectedSession.checkpoint?.url || 'about:blank'} · Lease Epoch:{' '}
                      {selectedSession.lease?.epoch ?? 0} · Failovers:{' '}
                      {selectedSession.recoveryMetadata?.failoverCount ?? 0}
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Button variant="secondary" onClick={() => void handleOpenLiveView('view')} disabled={busy}>
                      Open Live View
                    </Button>
                    <Button variant="secondary" onClick={() => void handleOpenLiveView('interact')} disabled={busy}>
                      <Hand className="w-3.5 h-3.5 mr-1" />
                      Take Control
                    </Button>
                    {selectedSession.status === 'active' && (
                      <Button variant="secondary" onClick={() => void handlePauseForUser()} disabled={busy}>
                        <Pause className="w-3.5 h-3.5 mr-1" />
                        Pause
                      </Button>
                    )}
                    <Button variant="secondary" onClick={() => void handleFailover()} disabled={busy}>
                      <Play className="w-3.5 h-3.5 mr-1" />
                      Failover
                    </Button>
                    <Button variant="secondary" onClick={() => void handleCloseSession()} disabled={busy}>
                      <Trash2 className="w-3.5 h-3.5 mr-1" />
                      Close
                    </Button>
                  </div>
                </div>

                {/* Human Intervention Panel */}
                {activeIntervention && (
                  <div className="mt-3 p-3 border border-amber-500/40 bg-amber-500/10 rounded-xs">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-xs uppercase font-bold text-amber-300">
                        Human Intervention Required · {activeIntervention.reason}
                      </span>
                      <span className="text-[10px] font-mono text-amber-200/80">
                        Expires {new Date(activeIntervention.expiresAt).toLocaleTimeString()}
                      </span>
                    </div>
                    <p className="text-xs mt-1">{activeIntervention.instructions}</p>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-2 mt-3">
                      <TextInput
                        value={verifiedUrl}
                        onChange={(e) => setVerifiedUrl(e.target.value)}
                        placeholder="Verified page URL after completion"
                      />
                      <TextInput
                        value={resolutionNote}
                        onChange={(e) => setResolutionNote(e.target.value)}
                        placeholder="Optional handoff note"
                      />
                    </div>
                    <div className="flex items-center gap-2 mt-3">
                      <Button variant="primary" onClick={() => void handleResolveIntervention('done')} disabled={busy}>
                        <CheckCircle2 className="w-3.5 h-3.5 mr-1.5" />
                        Done · Verify &amp; Resume
                      </Button>
                      <Button variant="secondary" onClick={() => void handleResolveIntervention('failed')} disabled={busy}>
                        <XCircle className="w-3.5 h-3.5 mr-1.5" />
                        Failed
                      </Button>
                    </div>
                  </div>
                )}

                {/* Scoped Live View Surface */}
                <div className="mt-4 border border-[var(--atax-theme-node-border)] rounded-xs bg-black/40 p-4 min-h-[260px] flex flex-col gap-3">
                  {liveGrant ? (
                    <>
                      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono text-[var(--atax-theme-text-muted)]">
                        <span>
                          Live View Active · Scope: <strong>{liveGrant.scope}</strong> ({liveGrant.readonly ? 'read-only' : 'interactive'})
                        </span>
                        <div className="flex items-center gap-3">
                          <span>Expires {new Date(liveGrant.expiresAt).toLocaleTimeString()}</span>
                          {liveStream?.embedUrl && (
                            <a
                              href={`${liveGrant.viewerEndpoint}?token=${encodeURIComponent(liveGrant.capabilityToken)}&redirect=1`}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 text-[var(--atax-theme-accent)] hover:underline"
                            >
                              <ExternalLink className="w-3 h-3" />
                              Open in New Tab
                            </a>
                          )}
                        </div>
                      </div>
                      {liveStream?.embedUrl ? (
                        <div className="w-full border border-[var(--atax-theme-node-border)] rounded-xs overflow-hidden bg-black">
                          <iframe
                            src={liveStream.embedUrl}
                            title={`ATAX Live Browser View (${selectedSession.sessionId})`}
                            className="w-full h-[560px] border-0 bg-black"
                            allow="clipboard-read; clipboard-write; fullscreen"
                          />
                        </div>
                      ) : (
                        <div className="my-6 text-center">
                          <div className="font-mono text-xs text-[var(--atax-theme-accent)]">
                            {liveStream?.message || 'Authenticated Scoped Viewer Channel Ready'}
                          </div>
                          <div className="text-[11px] text-[var(--atax-theme-text-muted)] mt-1">
                            Endpoint: {liveGrant.viewerEndpoint} · Provider: {liveGrant.provider}
                            {liveStream?.activeUrl ? ` · URL: ${liveStream.activeUrl}` : ''}
                          </div>
                          <div className="text-[10px] font-mono text-[var(--atax-theme-text-muted)] mt-2">
                            Short-lived signed capability token issued (privileged provider credentials remain server-side).
                          </div>
                        </div>
                      )}
                    </>
                  ) : (
                    <div className="my-auto text-center text-xs text-[var(--atax-theme-text-muted)]">
                      Click <strong>Open Live View</strong> (read-only) or <strong>Take Control</strong> (interactive)
                      to mint a short-lived, session-bound viewer capability.
                    </div>
                  )}
                </div>
              </Surface>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
