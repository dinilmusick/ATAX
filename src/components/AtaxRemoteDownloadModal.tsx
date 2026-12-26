import React, { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Check,
  Clock,
  Copy,
  Download,
  ExternalLink,
  Laptop,
  Loader2,
  Smartphone,
  Terminal,
  X,
} from 'lucide-react';

export interface RemoteDownloadOption {
  id: 'macos' | 'android' | 'ios' | 'linux' | string;
  platform: string;
  title: string;
  badge: string;
  subtitle: string;
  filename: string;
  downloadUrl: string | null;
  fallbackDownloadUrl?: string | null;
  fallbackFilename?: string | null;
  repository?: string | null;
  portalUrl?: string | null;
  releasesUrl?: string | null;
  manifestUrl?: string | null;
  version?: string | null;
  sha256?: string | null;
  unavailableReason?: string | null;
  sizeBytes: number | null;
  available: boolean;
  cliCommand?: string;
  steps: string[];
}

export interface DownloadsCatalogResponse {
  ok: boolean;
  repository: string;
  releasesUrl: string;
  mobileRepository?: string;
  mobilePortalUrl?: string;
  mobileReleasesUrl?: string;
  latestVersion: string;
  publishedAt: string | null;
  serverUrl: string;
  downloads: RemoteDownloadOption[];
}

const DEFAULT_REPO = 'dinilsdesktopapps/apps';
const DEFAULT_MOBILE_REPO = 'dinilsmobileapps/apps';
const DEFAULT_RELEASES_URL = `https://github.com/${DEFAULT_REPO}/releases`;
const DEFAULT_CLI_URL = 'https://github.com/dinilsdesktopapps/apps/releases/download/linux-v1.2.3/install-atax-remote.sh';
const DEFAULT_CLI_CMD = `curl -fsSL ${DEFAULT_CLI_URL} | bash`;
const DEFAULT_MACOS_URL = 'https://github.com/dinilsdesktopapps/apps/releases/download/macos-v1.2.8/ATAX-Remote-macOS-universal.zip';
const DEFAULT_ANDROID_URL = 'https://github.com/dinilsmobileapps/apps/releases/download/v1.3.4/atax-remote-android-v1.3.4.apk';
const DEFAULT_ANDROID_LEGACY_URL = 'https://github.com/dinilsmobileapps/apps/releases/download/v1.3.9-legacy/atax-remote-android-legacy-v1.3.9-legacy.apk';
const DEFAULT_IOS_URL = 'https://github.com/dinilsmobileapps/apps/releases/download/ios-v1.0.25-b25/AtaxRemoteiOS-1.0.25-b25-unsigned.ipa';
const DEFAULT_MOBILE_PORTAL_URL = `https://github.com/${DEFAULT_MOBILE_REPO}`;
const DEFAULT_MOBILE_RELEASES_URL = `https://github.com/${DEFAULT_MOBILE_REPO}/releases`;

export const FALLBACK_CATALOG: DownloadsCatalogResponse = {
  ok: true,
  repository: DEFAULT_REPO,
  releasesUrl: DEFAULT_RELEASES_URL,
  mobileRepository: DEFAULT_MOBILE_REPO,
  mobilePortalUrl: DEFAULT_MOBILE_PORTAL_URL,
  mobileReleasesUrl: DEFAULT_MOBILE_RELEASES_URL,
  latestVersion: 'linux-v1.2.3',
  publishedAt: '2026-12-26T08:07:54Z',
  serverUrl: typeof window !== 'undefined' ? window.location.origin : 'https://atax.todadjp.workers.dev',
  downloads: [
    {
      id: 'macos',
      platform: 'macOS',
      title: 'macOS Desktop App',
      badge: 'Universal (Intel + Apple Silicon)',
      subtitle: 'Native macOS menu bar app with full desktop automation parity',
      filename: 'ATAX-Remote-macOS-universal.zip',
      downloadUrl: DEFAULT_MACOS_URL,
      fallbackDownloadUrl: DEFAULT_CLI_URL,
      fallbackFilename: 'install-atax-remote.sh',
      releasesUrl: DEFAULT_RELEASES_URL,
      manifestUrl: `https://raw.githubusercontent.com/${DEFAULT_REPO}/main/macos-latest.json`,
      version: '1.2.8',
      sha256: '3b39311c55cff10b368f05a6aa8287e22b451d89ec51f3c4a4e76ce04672d347',
      sizeBytes: null,
      available: true,
      cliCommand: DEFAULT_CLI_CMD,
      steps: [
        'Download ATAX-Remote-macOS-universal.zip and extract ATAX Remote.app into /Applications.',
        'Launch ATAX Remote from /Applications to pair your Mac from the menu bar.',
      ],
    },
    {
      id: 'android',
      platform: 'Android',
      title: 'Android App (APK)',
      badge: 'Android 8.0+ (Legacy 5.0+ available)',
      subtitle: `Public mobile release channel hosted in ${DEFAULT_MOBILE_REPO}`,
      filename: 'atax-remote-android-v1.3.4.apk',
      downloadUrl: DEFAULT_ANDROID_URL,
      fallbackDownloadUrl: DEFAULT_ANDROID_LEGACY_URL,
      fallbackFilename: 'atax-remote-android-legacy-v1.3.9-legacy.apk',
      repository: DEFAULT_MOBILE_REPO,
      portalUrl: DEFAULT_MOBILE_PORTAL_URL,
      releasesUrl: DEFAULT_MOBILE_RELEASES_URL,
      manifestUrl: `https://raw.githubusercontent.com/${DEFAULT_MOBILE_REPO}/main/android-latest.json`,
      version: '1.3.4',
      sha256: '599c3afbf0565eb723a11ef3d142b0d69f402f607922924a79fae02caaf2f0f9',
      sizeBytes: null,
      available: true,
      steps: [
        `Download the signed APK directly (or from ${DEFAULT_MOBILE_REPO} Releases).`,
        'Open the APK on your Android device to install (enable Install unknown apps if prompted).',
        'Launch ATAX Remote and pair with your ATAX server.',
      ],
    },
    {
      id: 'ios',
      platform: 'iOS',
      title: 'iOS App (IPA)',
      badge: 'iOS 17.0+',
      subtitle: `Unsigned IPA build hosted in ${DEFAULT_MOBILE_REPO}`,
      filename: 'AtaxRemoteiOS-1.0.25-b25-unsigned.ipa',
      downloadUrl: DEFAULT_IOS_URL,
      repository: DEFAULT_MOBILE_REPO,
      portalUrl: DEFAULT_MOBILE_PORTAL_URL,
      releasesUrl: DEFAULT_MOBILE_RELEASES_URL,
      manifestUrl: `https://raw.githubusercontent.com/${DEFAULT_MOBILE_REPO}/main/ios-latest.json`,
      version: '1.0.25',
      sha256: '9edf7cdd8c01fb398597ec8f2daad0a398626593e003840cf97059eae9284d46',
      sizeBytes: null,
      available: true,
      steps: [
        `Download the .ipa from ${DEFAULT_MOBILE_REPO} Releases and sideload/sign for your device.`,
        'Launch ATAX Remote and pair with your ATAX server.',
      ],
    },
    {
      id: 'linux',
      platform: 'Linux / CLI',
      title: 'Linux & Headless CLI Installer',
      badge: 'Bash / systemd / x86_64 & arm64',
      subtitle: 'One-command installer for Linux servers, Raspberry Pi, or headless macOS',
      filename: 'install-atax-remote.sh',
      downloadUrl: DEFAULT_CLI_URL,
      releasesUrl: DEFAULT_RELEASES_URL,
      manifestUrl: `https://raw.githubusercontent.com/${DEFAULT_REPO}/main/linux-latest.json`,
      version: '1.2.3',
      sha256: '5c8d61675262919c8509dc77a3c12710965d0f51aea9476d37ab339e0abdc889',
      sizeBytes: null,
      available: true,
      cliCommand: DEFAULT_CLI_CMD,
      steps: [
        'Run the one-line installer in your terminal or download the script.',
        'Approve the pairing link in your browser when prompted.',
      ],
    },
  ],
};

export function detectPlatformId(): 'macos' | 'android' | 'ios' | 'linux' {
  if (typeof navigator === 'undefined') return 'macos';
  const ua = navigator.userAgent.toLowerCase();
  if (ua.includes('android')) return 'android';
  if (ua.includes('iphone') || ua.includes('ipad') || ua.includes('ipod')) return 'ios';
  if (ua.includes('mac os') || ua.includes('macintosh')) return 'macos';
  return 'linux';
}

function formatBytes(bytes: number | null): string | null {
  if (bytes === null || !Number.isFinite(bytes) || bytes <= 0) return null;
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function PlatformIcon({ id }: { id: string }) {
  if (id === 'macos') return <Laptop className="w-5 h-5 text-[var(--atax-theme-accent)]" />;
  if (id === 'android') return <Smartphone className="w-5 h-5 text-[#6CC48E]" />;
  if (id === 'ios') return <Smartphone className="w-5 h-5 text-[#60A5FA]" />;
  return <Terminal className="w-5 h-5 text-[#E09F3E]" />;
}

export function useAtaxRemoteDownloads(enabled = true) {
  const detectedPlatform = useMemo(() => detectPlatformId(), []);
  const [catalog, setCatalog] = useState<DownloadsCatalogResponse>(FALLBACK_CATALOG);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    setLoading(true);
    fetch('/api/remote/downloads', { headers: { accept: 'application/json' }, cache: 'no-store' })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: DownloadsCatalogResponse | null) => {
        if (!cancelled && data?.ok && Array.isArray(data.downloads) && data.downloads.length > 0) {
          setCatalog(data);
        }
      })
      .catch(() => {
        // Keep static fallback catalog
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [enabled]);

  const sortedDownloads = useMemo(
    () =>
      [...catalog.downloads].sort((a, b) => {
        if (a.id === detectedPlatform) return -1;
        if (b.id === detectedPlatform) return 1;
        return 0;
      }),
    [catalog.downloads, detectedPlatform]
  );

  return { catalog, sortedDownloads, detectedPlatform, loading };
}

interface AtaxRemoteDownloadModalProps {
  open: boolean;
  onClose: () => void;
}

export function AtaxRemoteDownloadModal({ open, onClose }: AtaxRemoteDownloadModalProps) {
  const { catalog, sortedDownloads, detectedPlatform, loading } = useAtaxRemoteDownloads(open);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const handleCopy = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      setTimeout(() => setCopiedId((prev) => (prev === id ? null : prev)), 2000);
    } catch {
      // Clipboard API unavailable
    }
  };

  const modalContent = (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Download ATAX Remote"
      data-testid="atax-remote-download-modal"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-xs p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-2xl rounded-sm border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel)] shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between gap-3 px-5 py-4 border-b border-[var(--atax-theme-node-border)]">
          <div>
            <div className="flex items-center gap-2">
              <Download className="w-4 h-4 text-[var(--atax-theme-accent)]" />
              <h3 className="atax-text-h3 text-[var(--atax-theme-node-text)]">Download ATAX Remote</h3>
              {catalog.latestVersion && catalog.latestVersion !== 'latest' && (
                <span className="px-1.5 py-0.5 text-[10px] font-mono rounded-xs bg-[var(--atax-theme-canvas)] border border-[var(--atax-theme-node-border)] text-[var(--atax-theme-text-muted)]">
                  {catalog.latestVersion}
                </span>
              )}
              {loading && <Loader2 className="w-3.5 h-3.5 text-[var(--atax-theme-accent)] animate-spin" />}
            </div>
            <p className="atax-text-small text-[var(--atax-theme-text-muted)] mt-1">
              Choose the ATAX Remote client for your device. Desktop/CLI builds are published to{' '}
              <a
                href={catalog.releasesUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="underline hover:text-[var(--atax-theme-node-text)]"
              >
                {catalog.repository}
              </a>
              {catalog.mobileRepository && (
                <>
                  {' · Mobile apps to '}
                  <a
                    href={catalog.mobilePortalUrl || catalog.mobileReleasesUrl || DEFAULT_MOBILE_PORTAL_URL}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="underline hover:text-[var(--atax-theme-node-text)]"
                  >
                    {catalog.mobileRepository}
                  </a>
                </>
              )}
              .
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close download picker"
            className="p-1.5 rounded-xs text-[var(--atax-theme-text-muted)] hover:text-[var(--atax-theme-node-text)] hover:bg-[var(--atax-theme-canvas)] transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-3 max-h-[75vh] overflow-y-auto">
          {sortedDownloads.map((item) => {
            const isRecommended = item.id === detectedPlatform;
            const sizeLabel = formatBytes(item.sizeBytes);
            const directAvailable = Boolean(item.available && item.downloadUrl);
            const fallbackAvailable = Boolean(!directAvailable && item.fallbackDownloadUrl);
            return (
              <div
                key={item.id}
                data-testid={`remote-download-option-${item.id}`}
                className={`rounded-sm border p-4 transition-colors ${
                  isRecommended
                    ? 'border-[var(--atax-theme-accent)] bg-[var(--atax-theme-canvas)]'
                    : 'border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas)]/70'
                }`}
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="flex items-start gap-3 min-w-0">
                    <div className="p-2 rounded-xs bg-[var(--atax-theme-canvas-panel)] border border-[var(--atax-theme-node-border)] shrink-0">
                      <PlatformIcon id={item.id} />
                    </div>
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-semibold text-[var(--atax-theme-node-text)]">
                          {item.title}
                        </span>
                        {isRecommended && (
                          <span className="px-1.5 py-0.5 text-[10px] font-mono uppercase tracking-wide rounded-xs bg-[var(--atax-theme-accent)]/20 text-[var(--atax-theme-accent)] border border-[var(--atax-theme-accent)]/40">
                            Recommended for this device
                          </span>
                        )}
                        <span className="text-[11px] font-mono text-[var(--atax-theme-text-muted)]">
                          {item.badge}
                          {sizeLabel ? ` · ${sizeLabel}` : ''}
                        </span>
                      </div>
                      <p className="text-xs text-[var(--atax-theme-text-muted)] mt-1">{item.subtitle}</p>
                    </div>
                  </div>

                  {directAvailable && item.downloadUrl ? (
                    <a
                      href={item.downloadUrl}
                      rel="noopener noreferrer"
                      data-testid={`remote-download-link-${item.id}`}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xs text-xs font-semibold bg-[var(--atax-theme-accent)] text-[#0A0F14] hover:opacity-90 transition-opacity shrink-0"
                    >
                      <Download className="w-3.5 h-3.5" />
                      Download {item.platform}
                    </a>
                  ) : fallbackAvailable && item.fallbackDownloadUrl ? (
                    <a
                      href={item.fallbackDownloadUrl}
                      rel="noopener noreferrer"
                      data-testid={`remote-download-fallback-${item.id}`}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xs text-xs font-semibold bg-[var(--atax-theme-accent)] text-[#0A0F14] hover:opacity-90 transition-opacity shrink-0"
                    >
                      <Download className="w-3.5 h-3.5" />
                      Download Installer (.sh)
                    </a>
                  ) : item.portalUrl || item.releasesUrl ? (
                    <a
                      href={item.releasesUrl || item.portalUrl || '#'}
                      target="_blank"
                      rel="noopener noreferrer"
                      data-testid={`remote-download-portal-${item.id}`}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xs text-xs font-mono border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel)] text-[var(--atax-theme-node-text)] hover:border-[var(--atax-theme-accent)] transition-colors shrink-0"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      Open {item.repository || 'Releases'}
                    </a>
                  ) : (
                    <span
                      data-testid={`remote-download-unavailable-${item.id}`}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xs text-xs font-mono border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel)] text-[var(--atax-theme-text-muted)] shrink-0"
                    >
                      <Clock className="w-3.5 h-3.5" />
                      Not published yet
                    </span>
                  )}
                </div>

                {!directAvailable && item.unavailableReason && (
                  <p className="mt-2 text-[11px] font-mono text-[#E09F3E]">
                    {item.unavailableReason}
                  </p>
                )}

                {item.cliCommand && (
                  <div className="mt-3 flex items-center justify-between gap-2 px-3 py-2 rounded-xs bg-[var(--atax-theme-canvas-panel)] border border-[var(--atax-theme-node-border)]">
                    <code className="text-[11px] font-mono text-[var(--atax-theme-node-text)] truncate">
                      {item.cliCommand}
                    </code>
                    <button
                      type="button"
                      onClick={() => handleCopy(item.id, item.cliCommand!)}
                      className="inline-flex items-center gap-1 px-2 py-1 rounded-xs text-[11px] font-mono text-[var(--atax-theme-text-muted)] hover:text-[var(--atax-theme-node-text)] hover:bg-[var(--atax-theme-canvas)] shrink-0"
                    >
                      {copiedId === item.id ? (
                        <>
                          <Check className="w-3 h-3 text-[#6CC48E]" /> Copied
                        </>
                      ) : (
                        <>
                          <Copy className="w-3 h-3" /> Copy
                        </>
                      )}
                    </button>
                  </div>
                )}

                {item.steps.length > 0 && (
                  <ol className="mt-3 space-y-1 text-[11px] text-[var(--atax-theme-text-muted)] list-decimal list-inside">
                    {item.steps.map((step, idx) => (
                      <li key={idx}>{step}</li>
                    ))}
                  </ol>
                )}
              </div>
            );
          })}
        </div>

        <div className="flex items-center justify-between gap-3 px-5 py-3 border-t border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas)]/50">
          <div className="flex flex-wrap items-center gap-4">
            <a
              href={catalog.releasesUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 text-xs font-mono text-[var(--atax-theme-text-muted)] hover:text-[var(--atax-theme-node-text)]"
            >
              Desktop releases <ExternalLink className="w-3.5 h-3.5" />
            </a>
            {catalog.mobileReleasesUrl && (
              <a
                href={catalog.mobileReleasesUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 text-xs font-mono text-[var(--atax-theme-text-muted)] hover:text-[var(--atax-theme-node-text)]"
              >
                Mobile apps ({catalog.mobileRepository || DEFAULT_MOBILE_REPO}) <ExternalLink className="w-3.5 h-3.5" />
              </a>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="px-3 py-1.5 rounded-xs text-xs font-mono border border-[var(--atax-theme-node-border)] text-[var(--atax-theme-node-text)] hover:bg-[var(--atax-theme-canvas)]"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );

  if (typeof document !== 'undefined' && document.body) {
    return createPortal(modalContent, document.body);
  }
  return modalContent;
}
