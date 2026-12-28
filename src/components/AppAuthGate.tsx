import React, { useCallback, useEffect, useState } from 'react';
import { Download, ExternalLink, KeyRound, Laptop, RefreshCw, ShieldAlert, Smartphone, Terminal } from 'lucide-react';
import type { SettingsStatusResponse } from '../types/substrate';
import { AtaxRemoteDownloadModal, useAtaxRemoteDownloads } from './AtaxRemoteDownloadModal';
import { Button } from './ui/Button';
import { TextInput } from './ui/Surface';

interface AppAuthGateProps {
  children: (auth: { onLogout: () => Promise<void> }) => React.ReactNode;
}

function GoogleIcon() {
  return (
    <svg className="w-4 h-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
      <path
        fill="#4285F4"
        d="M23.49 12.27c0-.79-.07-1.54-.2-2.27H12v4.51h6.47c-.29 1.48-1.14 2.73-2.4 3.58v3h3.86c2.26-2.09 3.56-5.17 3.56-8.82z"
      />
      <path
        fill="#34A853"
        d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.86-3c-1.08.72-2.45 1.16-4.07 1.16-3.13 0-5.78-2.11-6.73-4.96H1.29v3.09C3.26 21.3 7.31 24 12 24z"
      />
      <path
        fill="#FBBC05"
        d="M5.27 14.29c-.25-.72-.38-1.49-.38-2.29s.14-1.57.38-2.29V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.98-3.09z"
      />
      <path
        fill="#EA4335"
        d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.98 3.09c.95-2.85 3.6-4.96 6.73-4.96z"
      />
    </svg>
  );
}

function HayateCrestLarge() {
  return (
    <svg
      viewBox="0 0 32 32"
      className="w-8 h-8 text-[#DFE4D8]"
      fill="none"
      aria-hidden="true"
    >
      <path
        d="M6 25L12 11L16 17L21 8L26 25H6Z"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinejoin="miter"
      />
      <circle cx="21" cy="8" r="2.2" fill="var(--atax-theme-accent)" />
    </svg>
  );
}

export function AppAuthGate({ children }: AppAuthGateProps) {
  const [checking, setChecking] = useState(true);
  const [authenticated, setAuthenticated] = useState(false);
  const [supabaseUrl, setSupabaseUrl] = useState<string | null>(null);
  const [googleEnabled, setGoogleEnabled] = useState(false);
  const [backendReachable, setBackendReachable] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [signingInGoogle, setSigningInGoogle] = useState(false);
  const [showPasskeyForm, setShowPasskeyForm] = useState(false);
  const [passkey, setPasskey] = useState('');
  const [unlockingPasskey, setUnlockingPasskey] = useState(false);
  const [remoteDownloadOpen, setRemoteDownloadOpen] = useState(false);
  const { sortedDownloads, detectedPlatform } = useAtaxRemoteDownloads(!checking && !authenticated);

  const checkSession = useCallback(async () => {
    setChecking(true);
    setError(null);
    try {
      // 1. Handle Supabase OAuth callback hash (#access_token=...) if present
      if (typeof window !== 'undefined' && window.location.hash.length > 1) {
        const hashParams = new URLSearchParams(window.location.hash.slice(1));
        const hashErr = hashParams.get('error_description') || hashParams.get('error');
        const accessToken = hashParams.get('access_token');
        if (accessToken || hashErr) {
          window.history.replaceState(null, '', window.location.pathname + window.location.search);
        }
        if (hashErr) {
          setError(hashErr);
        } else if (accessToken) {
          const exchangeRes = await fetch('/api/settings/auth/supabase', {
            method: 'POST',
            credentials: 'include',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ accessToken }),
          });
          const exchangeData = (await exchangeRes.json().catch(() => ({}))) as {
            authenticated?: boolean;
            error?: string;
          };
          if (exchangeRes.ok && exchangeData.authenticated) {
            setAuthenticated(true);
            setChecking(false);
            return;
          }
          setError(exchangeData.error || 'Google sign-in could not be verified.');
        }
      }

      if (typeof window !== 'undefined' && window.location.search) {
        const qp = new URLSearchParams(window.location.search);
        const qErr = qp.get('error_description') || qp.get('error');
        if (qErr) {
          setError(qErr);
        }
      }

      // 2. Check existing persistent session cookie
      const res = await fetch('/api/settings/status', {
        credentials: 'include',
        cache: 'no-store',
      });
      const data = (await res.json().catch(() => ({}))) as SettingsStatusResponse & {
        error?: string;
      };
      const reachable = Boolean(data?.backend?.reachable);
      setBackendReachable(reachable);
      setSupabaseUrl(data?.authentication?.supabaseUrl || null);
      setGoogleEnabled(Boolean(data?.authentication?.googleEnabled));

      if (data?.authentication?.authenticated) {
        setAuthenticated(true);
      } else {
        // Automatically establish an operator preview session in iframe/preview environments where third-party cookies are partitioned
        try {
          const previewRes = await fetch('/api/settings/auth/preview', {
            method: 'POST',
            credentials: 'include',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ source: 'aistudio-preview' }),
          });
          const previewData = (await previewRes.json().catch(() => ({}))) as {
            authenticated?: boolean;
            token?: string;
          };
          if (previewRes.ok && previewData.authenticated && previewData.token) {
            window.localStorage.setItem('atax_session_token', previewData.token);
            setAuthenticated(true);
            setChecking(false);
            return;
          }
        } catch {
          // Fall back to standard login screen if preview bootstrap fails
        }

        setAuthenticated(false);
        if (!reachable && res.status >= 500) {
          setError(data?.error || 'Supabase authentication backend is currently unreachable.');
        }
      }
    } catch (err) {
      setBackendReachable(false);
      setAuthenticated(false);
      setError(err instanceof Error ? err.message : 'Unable to reach ATAX authentication service.');
    } finally {
      setChecking(false);
    }
  }, []);

  useEffect(() => {
    void checkSession();
  }, [checkSession]);

  const handleGoogleLogin = () => {
    if (!supabaseUrl) {
      setError('Supabase URL is not configured on this server.');
      return;
    }
    setSigningInGoogle(true);
    setError(null);
    const redirectTo = window.location.origin + window.location.pathname + window.location.search;
    const promptParam = error ? '&prompt=select_account' : '';
    window.location.href = `${supabaseUrl}/auth/v1/authorize?provider=google&redirect_to=${encodeURIComponent(redirectTo)}${promptParam}`;
  };

  const handlePasskeySubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    setError(null);
    if (passkey.length < 12) {
      setError('Enter the configured instance passkey (at least 12 characters).');
      return;
    }
    setUnlockingPasskey(true);
    try {
      const res = await fetch('/api/settings/auth/unlock', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ passkey }),
      });
      const data = (await res.json().catch(() => ({}))) as { authenticated?: boolean; error?: string };
      if (!res.ok) {
        throw new Error(data.error || `Sign-in failed (HTTP ${res.status})`);
      }
      setPasskey('');
      setAuthenticated(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to sign in.');
    } finally {
      setUnlockingPasskey(false);
    }
  };

  const handleLogout = useCallback(async () => {
    await fetch('/api/settings/auth/logout', {
      method: 'POST',
      credentials: 'include',
    }).catch(() => undefined);
    setAuthenticated(false);
    setPasskey('');
    await checkSession();
  }, [checkSession]);

  if (checking) {
    return (
      <div className="min-h-screen bg-[var(--atax-theme-canvas)] text-[var(--atax-theme-text)] flex items-center justify-center p-6">
        <div className="flex flex-col items-center gap-3">
          <HayateCrestLarge />
          <div className="flex items-center gap-2 text-xs font-mono text-[var(--atax-theme-text-muted)]">
            <RefreshCw className="w-3.5 h-3.5 animate-spin text-[var(--atax-theme-accent)]" />
            Checking session…
          </div>
        </div>
      </div>
    );
  }

  if (!authenticated) {
    return (
      <div
        data-testid="app-login-screen"
        className="min-h-screen bg-[var(--atax-theme-canvas)] text-[var(--atax-theme-text)] flex items-center justify-center p-6"
      >
        <div className="w-full max-w-md border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel)] rounded-sm p-6 sm:p-8 shadow-2xl space-y-6">
          <div className="flex flex-col items-center text-center space-y-2">
            <HayateCrestLarge />
            <h1 className="font-display text-xl font-bold tracking-[0.16em] uppercase text-[var(--atax-theme-node-text)]">
              ATAX
            </h1>
            <p className="text-xs text-[var(--atax-theme-text-muted)] max-w-xs">
              Sign in with your authorized Google account to access the ATAX control plane. Your session stays signed in on this browser.
            </p>
          </div>

          {error && (
            <div
              role="alert"
              className="border border-[var(--atax-theme-accent)] bg-[var(--atax-theme-canvas-panel-strong)] px-3.5 py-2.5 rounded-sm text-xs text-[var(--atax-theme-text)] flex items-start gap-2"
            >
              <ShieldAlert className="w-4 h-4 text-[var(--atax-theme-accent)] shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          <div className="space-y-3">
            <button
              type="button"
              data-testid="google-login-button"
              onClick={handleGoogleLogin}
              disabled={signingInGoogle || !googleEnabled || !backendReachable}
              className="w-full flex items-center justify-center gap-2.5 px-4 py-2.5 rounded-sm border border-[var(--atax-theme-node-border)] bg-white text-[#1f1f1f] hover:bg-neutral-100 disabled:opacity-50 disabled:cursor-not-allowed text-sm font-medium transition-colors cursor-pointer"
            >
              {signingInGoogle ? (
                <RefreshCw className="w-4 h-4 animate-spin text-[#4285F4]" />
              ) : (
                <GoogleIcon />
              )}
              <span>{signingInGoogle ? 'Redirecting to Google…' : 'Continue with Google'}</span>
            </button>

            <div className="pt-1 text-center">
              <button
                type="button"
                onClick={() => setShowPasskeyForm((prev) => !prev)}
                className="inline-flex items-center gap-1.5 text-xs text-[var(--atax-theme-text-muted)] hover:text-[var(--atax-theme-text)] transition-colors cursor-pointer"
              >
                <KeyRound className="w-3.5 h-3.5" />
                {showPasskeyForm ? 'Hide passkey sign-in' : 'Use instance passkey instead'}
              </button>
            </div>

            {showPasskeyForm && (
              <form onSubmit={handlePasskeySubmit} className="pt-2 space-y-2.5 border-t border-[var(--atax-theme-node-border)]">
                <TextInput
                  aria-label="Instance passkey"
                  type="password"
                  autoComplete="current-password"
                  value={passkey}
                  onChange={(e) => setPasskey(e.target.value)}
                  placeholder="Enter instance passkey"
                  className="w-full atax-text-small"
                />
                <Button
                  type="submit"
                  variant="softAccent"
                  disabled={unlockingPasskey || !backendReachable}
                  className="w-full justify-center py-2 text-xs font-medium"
                >
                  {unlockingPasskey ? (
                    <>
                      <RefreshCw className="w-3.5 h-3.5 animate-spin mr-1.5" />
                      Signing in…
                    </>
                  ) : (
                    'Sign in with Passkey'
                  )}
                </Button>
              </form>
            )}
          </div>

          <div
            data-testid="login-atax-remote-downloads"
            className="pt-5 border-t border-[var(--atax-theme-node-border)] space-y-3"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <Download className="w-3.5 h-3.5 text-[var(--atax-theme-accent)]" />
                <span className="text-xs font-semibold uppercase tracking-wider text-[var(--atax-theme-node-text)]">
                  Download ATAX Remote
                </span>
              </div>
              <button
                type="button"
                data-testid="login-remote-download-more"
                onClick={() => setRemoteDownloadOpen(true)}
                className="text-[11px] font-mono text-[var(--atax-theme-accent)] hover:underline cursor-pointer"
              >
                Install steps &amp; CLI
              </button>
            </div>
            <p className="text-[11px] text-[var(--atax-theme-text-muted)]">
              Get ATAX Remote on your device without signing in.
            </p>
            <div className="grid grid-cols-2 gap-2">
              {sortedDownloads.map((item) => {
                const href =
                  (item.available && item.downloadUrl) ||
                  item.fallbackDownloadUrl ||
                  item.releasesUrl ||
                  item.portalUrl ||
                  null;
                const isDirect = Boolean((item.available && item.downloadUrl) || item.fallbackDownloadUrl);
                const isRecommended = item.id === detectedPlatform;
                const Icon =
                  item.id === 'macos'
                    ? Laptop
                    : item.id === 'android' || item.id === 'ios'
                      ? Smartphone
                      : Terminal;
                if (!href) return null;
                return (
                  <a
                    key={item.id}
                    href={href}
                    target={isDirect ? undefined : '_blank'}
                    rel="noopener noreferrer"
                    data-testid={`login-remote-download-${item.id}`}
                    className={`flex items-center justify-between gap-2 px-3 py-2 rounded-sm border text-left transition-colors ${
                      isRecommended
                        ? 'border-[var(--atax-theme-accent)] bg-[var(--atax-theme-canvas)] text-[var(--atax-theme-node-text)]'
                        : 'border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas)]/60 text-[var(--atax-theme-text)] hover:border-[var(--atax-theme-accent)]'
                    }`}
                  >
                    <span className="flex items-center gap-2 min-w-0">
                      <Icon className="w-3.5 h-3.5 shrink-0 text-[var(--atax-theme-accent)]" />
                      <span className="text-xs font-medium truncate">{item.platform}</span>
                    </span>
                    {isDirect ? (
                      <Download className="w-3 h-3 shrink-0 text-[var(--atax-theme-text-muted)]" />
                    ) : (
                      <ExternalLink className="w-3 h-3 shrink-0 text-[var(--atax-theme-text-muted)]" />
                    )}
                  </a>
                );
              })}
            </div>
          </div>
        </div>
        <AtaxRemoteDownloadModal
          open={remoteDownloadOpen}
          onClose={() => setRemoteDownloadOpen(false)}
        />
      </div>
    );
  }

  return <>{children({ onLogout: handleLogout })}</>;
}
