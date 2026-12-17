import React, { useCallback, useState } from 'react';
import {
  Activity,
  BookOpen,
  Gauge,
  Globe,
  HardDrive,
  Brain,
  MessageSquare,
  Monitor,
  RefreshCw,
  Server,
  Settings,
  Workflow,
} from 'lucide-react';
import type { ActiveTab } from './types/substrate';
import { ATAX_MODULES } from '../shared/atax-module-registry.mjs';
import { IconButton } from './components/IconButton';
import { BrainsView } from './components/BrainsView';
import { SkillCatalogView } from './components/SkillCatalogView';
import { WorkflowsView } from './components/WorkflowsView';
import { WorkSocketsView } from './components/WorkSocketsView';
import { ActiveAtaxDeploymentsView } from './components/ActiveAtaxDeploymentsView';
import { IntelligenceRouterView } from './components/IntelligenceRouterView';
import { SettingsView } from './components/SettingsView';
import { RemoteMessagingView } from './components/RemoteMessagingView';
import { BrowserWorkspaceView } from './components/BrowserWorkspaceView';
import { HydraView } from './components/HydraView';
import { ATAXThemeProvider } from './theme/ATAXTheme';

const TAB_ICONS = {
  brains: Brain,
  worksockets: Activity,
  deployments: Server,
  intelligence: Gauge,
  skills: BookOpen,
  workflows: Workflow,
  settings: Settings,
} as const;

function HayateCrest() {
  return (
    <svg
      viewBox="0 0 32 32"
      className="w-6 h-6 text-[#DFE4D8]"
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

const VALID_TABS: readonly ActiveTab[] = [
  'brains',
  'worksockets',
  'hydra',
  'deployments',
  'intelligence',
  'skills',
  'workflows',
  'messages',
  'browser',
  'settings',
];

function readInitialUrlDeepLink() {
  if (typeof window === 'undefined') {
    return { tab: 'brains' as ActiveTab | 'local', session: null, autolive: null as 'view' | 'interact' | null, providerSessionId: null, startUrl: null, isRemote: false, remoteWorkerId: null as string | null, remotePlatform: null as string | null, localUiUrl: null as string | null };
  }
  const params = new URLSearchParams(window.location.search);
  const rawParam = params.get('tab');
  const isRemote = params.get('mode') === 'remote';
  const remoteWorkerId = params.get('workerId') || null;
  const remotePlatform = params.get('platform') || null;
  const localUiUrl = params.get('localUiUrl') || null;
  const rawTab = (rawParam === 'visions' ? 'brains' : rawParam) as ActiveTab | 'local' | null;
  const session = params.get('session');
  const rawAuto = params.get('autolive');
  const autolive: 'view' | 'interact' | null =
    rawAuto === 'interact' ? 'interact' : rawAuto === 'view' ? 'view' : null;
  const tab: ActiveTab | 'local' =
    rawTab && (VALID_TABS.includes(rawTab as ActiveTab) || (rawTab === 'local' && (isRemote || Boolean(localUiUrl))))
      ? rawTab
      : session
        ? 'messages'
        : isRemote
          ? 'messages'
          : 'brains';
  return {
    tab,
    session: session || null,
    autolive,
    providerSessionId: params.get('providerSessionId') || null,
    startUrl: params.get('startUrl') || null,
    isRemote,
    remoteWorkerId,
    remotePlatform,
    localUiUrl,
  };
}

function AppContent() {
  const [deepLink] = useState(readInitialUrlDeepLink);
  const [activeTab, setActiveTab] = useState<ActiveTab | 'local'>(deepLink.tab);
  const [refreshTick, setRefreshTick] = useState(0);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const handleRefresh = useCallback(() => {
    setIsRefreshing(true);
    setRefreshTick((t) => t + 1);
  }, []);

  const handleLoadingChange = useCallback((loading: boolean) => {
    setIsRefreshing(loading);
  }, []);

  return (
    <div className={`${activeTab === 'messages' ? 'h-dvh min-h-0 overflow-hidden' : 'min-h-screen'} bg-[var(--atax-theme-canvas)] text-[var(--atax-theme-text)] flex flex-col`}>
      {/* Top Bar: Wordmark — Icon-Only Tab Navigation — Icon-Only Primary Action */}
      <header className="shrink-0 border-b border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel)] sticky top-0 z-40">
        <div className="max-w-[1440px] mx-auto px-3 sm:px-6 h-16 flex items-center justify-between gap-2 sm:gap-8">
          <div className="flex items-center gap-2 sm:gap-3 shrink-0">
            <HayateCrest />
            <span className="font-display text-base sm:text-lg font-bold tracking-[0.14em] uppercase text-[var(--atax-theme-node-text)] whitespace-nowrap hidden sm:inline">
              ATAX
            </span>
          </div>

          <nav aria-label="Primary Substrate Views" className="flex items-center gap-1.5 sm:gap-2">
            {ATAX_MODULES.filter((m) => m.id !== 'settings').map((module) => {
              const Icon = TAB_ICONS[module.id];
              return (
                <React.Fragment key={module.id}>
                  <IconButton
                    label={module.label}
                    active={activeTab === module.id}
                    variant="accent"
                    onClick={() => setActiveTab(module.id as ActiveTab)}
                  >
                    <Icon className="w-4 h-4" />
                  </IconButton>
                  {module.id === 'worksockets' && (
                    <IconButton
                      key="hydra"
                      label="Hydra Storage"
                      active={activeTab === 'hydra'}
                      variant="accent"
                      onClick={() => setActiveTab('hydra')}
                    >
                      <HardDrive className="w-4 h-4" />
                    </IconButton>
                  )}
                </React.Fragment>
              );
            })}
            <IconButton
              key="messages"
              label="Worker Messages"
              active={activeTab === 'messages'}
              variant="accent"
              onClick={() => setActiveTab('messages')}
            >
              <MessageSquare className="w-4 h-4" />
            </IconButton>
            <IconButton
              key="browser"
              label="Browser Workspace"
              active={activeTab === 'browser'}
              variant="accent"
              onClick={() => setActiveTab('browser')}
            >
              <Globe className="w-4 h-4" />
            </IconButton>
            {(deepLink.isRemote || deepLink.localUiUrl) && (
              <IconButton
                key="local"
                label={`This Device${deepLink.remotePlatform ? ` (${deepLink.remotePlatform})` : ''}`}
                active={activeTab === 'local'}
                variant="accent"
                onClick={() => setActiveTab('local')}
              >
                <Monitor className="w-4 h-4" />
              </IconButton>
            )}
            {ATAX_MODULES.filter((m) => m.id === 'settings').map((module) => {
              const Icon = TAB_ICONS[module.id];
              return (
                <IconButton
                  key={module.id}
                  label={module.label}
                  active={activeTab === module.id}
                  variant="accent"
                  onClick={() => setActiveTab(module.id as ActiveTab)}
                >
                  <Icon className="w-4 h-4" />
                </IconButton>
              );
            })}
          </nav>

          <div className="flex items-center gap-2 shrink-0">
            <IconButton
              label="Refresh Substrate"
              tooltipSide="left"
              onClick={handleRefresh}
            >
              <RefreshCw className={`w-4 h-4 ${isRefreshing ? 'animate-spin text-[var(--atax-theme-accent)]' : ''}`} />
            </IconButton>
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className={`${activeTab === 'messages' ? 'flex-1 min-h-0 overflow-hidden' : 'flex-1 py-5'} max-w-[1440px] w-full mx-auto px-4 sm:px-6 flex flex-col`}>
        {activeTab === 'brains' && (
          <BrainsView refreshTick={refreshTick} onLoadingChange={handleLoadingChange} />
        )}
        {activeTab === 'worksockets' && (
          <WorkSocketsView refreshTick={refreshTick} onLoadingChange={handleLoadingChange} />
        )}
        {activeTab === 'hydra' && (
          <HydraView refreshTick={refreshTick} onLoadingChange={handleLoadingChange} />
        )}
        {activeTab === 'deployments' && (
          <ActiveAtaxDeploymentsView refreshTick={refreshTick} onLoadingChange={handleLoadingChange} />
        )}
        {activeTab === 'intelligence' && (
          <IntelligenceRouterView refreshTick={refreshTick} onLoadingChange={handleLoadingChange} />
        )}
        {activeTab === 'skills' && (
          <SkillCatalogView refreshTick={refreshTick} onLoadingChange={handleLoadingChange} />
        )}
        {activeTab === 'workflows' && (
          <WorkflowsView refreshTick={refreshTick} onLoadingChange={handleLoadingChange} />
        )}
        {activeTab === 'messages' && (
          <RemoteMessagingView
            refreshTick={refreshTick}
            onLoadingChange={handleLoadingChange}
            initialBrowserSessionId={deepLink.session}
            initialBrowserAutoLive={deepLink.autolive}
            initialBrowserProviderSessionId={deepLink.providerSessionId}
            initialBrowserStartUrl={deepLink.startUrl}
          />
        )}
        {activeTab === 'browser' && (
          <BrowserWorkspaceView
            refreshTick={refreshTick}
            onLoadingChange={handleLoadingChange}
            initialSessionId={deepLink.session}
            initialAutoLive={deepLink.autolive}
            initialProviderSessionId={deepLink.providerSessionId}
            initialStartUrl={deepLink.startUrl}
          />
        )}
        {activeTab === 'settings' && (
          <SettingsView
            refreshTick={refreshTick}
            onLoadingChange={handleLoadingChange}
          />
        )}
        {activeTab === 'local' && (
          <div className="flex-1 min-h-0 flex flex-col gap-3">
            {deepLink.localUiUrl ? (
              <iframe
                title="Local ATAX Remote Controls"
                src={deepLink.localUiUrl}
                className="w-full flex-1 min-h-[680px] rounded-sm border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel)]"
              />
            ) : (
              <div className="border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel)] p-6 rounded-sm">
                <h2 className="font-display text-base font-bold uppercase tracking-wider text-[var(--atax-theme-node-text)] mb-2">
                  Remote Worker Device
                </h2>
                <p className="text-xs font-mono text-[var(--atax-theme-text-muted)]">
                  Worker ID: {deepLink.remoteWorkerId || 'Active Remote'} · Platform: {deepLink.remotePlatform || 'remote'}
                </p>
              </div>
            )}
          </div>
        )}
      </main>
    </div>
  );
}


class AppErrorBoundary extends React.Component<
  { children: React.ReactNode },
  { hasError: boolean; message: string; stack?: string }
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: Error) {
    return {
      hasError: true,
      message: error?.message || 'Unexpected rendering error',
      stack: error?.stack,
    };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo) {
    console.error('[ATAX ErrorBoundary]', error, info.componentStack);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen bg-[var(--atax-theme-canvas)] text-[var(--atax-theme-text)] flex flex-col items-center justify-center p-6">
          <div className="max-w-xl w-full border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel)] p-6 rounded-sm shadow-lg">
            <h1 className="font-display text-lg font-bold tracking-wide uppercase mb-2 text-[var(--atax-theme-accent)]">
              ATAX Interface Recovery
            </h1>
            <p className="font-mono text-xs text-[var(--atax-theme-text)] mb-3 break-words">
              {this.state.message}
            </p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="px-3 py-1.5 text-xs font-mono uppercase tracking-wider bg-[var(--atax-theme-accent)] text-[#140D0B] font-semibold rounded-xs cursor-pointer"
            >
              Reload Dashboard
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

export default function App() {
  return (
    <AppErrorBoundary>
      <ATAXThemeProvider>
        <AppContent />
      </ATAXThemeProvider>
    </AppErrorBoundary>
  );
}
