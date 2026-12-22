import React, { useCallback, useMemo, useState } from 'react';
import {
  Brain,
  Droplets,
  Flame,
  LogOut,
  MessageSquare,
  Monitor,
  Mountain,
  RefreshCw,
  Settings,
  Workflow,
} from 'lucide-react';
import type { ActiveTab, AtaxModuleId } from './types/substrate';
import {
  ATAX_FRONTEND_MODULES,
  getAtaxModuleForTab,
  resolveModuleTabParam,
} from './utils/ataxModuleTaxonomy';
import { IconButton } from './components/IconButton';
import { BrainsView } from './components/BrainsView';
import { SkillCatalogView } from './components/SkillCatalogView';
import { WorkflowsView } from './components/WorkflowsView';
import { ActiveAtaxDeploymentsView } from './components/ActiveAtaxDeploymentsView';
import { IntelligenceRouterView } from './components/IntelligenceRouterView';
import { SettingsView } from './components/SettingsView';
import { RemoteMessagingView } from './components/RemoteMessagingView';
import { AgoraApprovalsBanner } from './components/elements/agora/AgoraApprovalsBanner';
import { AppAuthGate } from './components/AppAuthGate';
import { HydraView } from './components/elements/hydra/HydraView';
import { FernaView } from './components/elements/ferna/FernaView';
import { TerraView } from './components/elements/terra/TerraView';
import { ATAXThemeProvider } from './theme/ATAXTheme';

const MODULE_ICONS: Record<AtaxModuleId, React.ComponentType<{ className?: string }>> = {
  techne: Workflow,
  neura: Brain,
  hydra: Droplets,
  terra: Mountain,
  ferna: Flame,
  agora: MessageSquare,
};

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
  'hydra',
  'ferna',
  'terra',
  'deployments',
  'intelligence',
  'skills',
  'workflows',
  'messages',
  'settings',
];

function readInitialUrlDeepLink() {
  if (typeof window === 'undefined') {
    return {
      tab: 'brains' as ActiveTab | 'local',
      session: null,
      autolive: null as 'view' | 'interact' | null,
      providerSessionId: null,
      startUrl: null,
      isRemote: false,
      remoteWorkerId: null as string | null,
      remotePlatform: null as string | null,
      localUiUrl: null as string | null,
    };
  }
  const params = new URLSearchParams(window.location.search);
  const rawParam = params.get('tab');
  const isRemote = params.get('mode') === 'remote';
  const remoteWorkerId = params.get('workerId') || null;
  const remotePlatform = params.get('platform') || null;
  const localUiUrl = params.get('localUiUrl') || null;
  const rawTab = resolveModuleTabParam(rawParam);
  const session = params.get('session');
  const rawAuto = params.get('autolive');
  const autolive: 'view' | 'interact' | null =
    rawAuto === 'interact' ? 'interact' : rawAuto === 'view' ? 'view' : null;
  const tab: ActiveTab | 'local' =
    rawTab &&
    (VALID_TABS.includes(rawTab as ActiveTab) ||
      (rawTab === 'local' && (isRemote || Boolean(localUiUrl))))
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

function AppContent({ onLogout }: { onLogout: () => Promise<void> }) {
  const [deepLink] = useState(readInitialUrlDeepLink);
  const [activeTab, setActiveTab] = useState<ActiveTab | 'local'>(deepLink.tab);
  const [refreshTick, setRefreshTick] = useState(0);
  const [isRefreshing, setIsRefreshing] = useState(false);

  const activeModule = useMemo(() => getAtaxModuleForTab(activeTab), [activeTab]);

  const handleRefresh = useCallback(() => {
    setIsRefreshing(true);
    setRefreshTick((t) => t + 1);
  }, []);

  const handleLoadingChange = useCallback((loading: boolean) => {
    setIsRefreshing(loading);
  }, []);

  const isFullScreenConstellationTab =
    activeTab === 'brains' || activeTab === 'intelligence' || activeTab === 'skills';
  const hasModuleSubNav = Boolean(activeModule && activeModule.subViews.length > 1);
  const overlayTopOffsetPx = hasModuleSubNav ? 114 : 74;

  return (
    <div
      className={`${
        activeTab === 'messages' || isFullScreenConstellationTab
          ? 'h-dvh min-h-0 overflow-hidden'
          : 'min-h-screen'
      } bg-[var(--atax-theme-canvas)] text-[var(--atax-theme-text)] flex flex-col`}
    >
      {/* Top Bar: Wordmark — 6 Canonical ATAX 3.0 Modules — Actions */}
      <header
        data-constellation-overlay={isFullScreenConstellationTab ? 'true' : undefined}
        className={
          isFullScreenConstellationTab
            ? 'fixed inset-x-0 top-0 z-40 shrink-0 pointer-events-none bg-gradient-to-b from-[#040712]/80 via-[#040712]/36 to-transparent border-b border-transparent'
            : 'shrink-0 border-b border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel)] sticky top-0 z-40'
        }
        style={isFullScreenConstellationTab ? { backgroundImage: 'none' } : undefined}
      >
        <div
          className={`${
            isFullScreenConstellationTab ? 'w-full' : 'max-w-[1440px] mx-auto'
          } px-3 sm:px-6 h-16 flex items-center justify-between gap-2 sm:gap-6`}
        >
          <div className="pointer-events-auto flex items-center gap-2 sm:gap-3 shrink-0">
            <HayateCrest />
            <span
              className="font-display text-base sm:text-lg font-bold tracking-[0.14em] uppercase text-[var(--atax-theme-node-text)] whitespace-nowrap hidden sm:inline"
              style={
                isFullScreenConstellationTab
                  ? { textShadow: '0 2px 12px rgba(0,0,0,0.85)' }
                  : undefined
              }
            >
              ATAX
            </span>
          </div>

          <nav
            aria-label="ATAX 3.0 Modules"
            data-testid="atax-module-nav"
            className={`pointer-events-auto flex items-center gap-1 sm:gap-1.5 overflow-x-auto ${
              isFullScreenConstellationTab
                ? 'rounded-md border border-white/15 bg-[#070d1d]/55 px-1.5 py-1 backdrop-blur-md shadow-[0_8px_28px_rgba(0,0,0,0.38)]'
                : ''
            }`}
          >
            {ATAX_FRONTEND_MODULES.map((mod) => {
              const Icon = MODULE_ICONS[mod.id];
              const isSelected = activeModule?.id === mod.id;
              return (
                <button
                  key={mod.id}
                  type="button"
                  data-testid={`module-nav-${mod.id}`}
                  aria-current={isSelected ? 'page' : undefined}
                  title={`${mod.name} — ${mod.tagline}`}
                  onClick={() => setActiveTab(mod.defaultTab)}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xs border text-xs font-mono uppercase tracking-wider transition-colors cursor-pointer shrink-0 ${
                    isSelected
                      ? 'bg-[var(--atax-theme-accent)]/20 border-[var(--atax-theme-accent)] text-[var(--atax-theme-node-text)] font-semibold'
                      : isFullScreenConstellationTab
                        ? 'border-transparent text-slate-200/80 hover:text-white hover:bg-white/10'
                        : 'border-transparent text-[var(--atax-theme-text-muted)] hover:text-[var(--atax-theme-node-text)] hover:border-[var(--atax-theme-node-border)]'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5 shrink-0" />
                  <span className="hidden md:inline">{mod.name}</span>
                </button>
              );
            })}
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
            <IconButton
              key="settings"
              label="Settings & Accounts"
              active={activeTab === 'settings'}
              variant="accent"
              onClick={() => setActiveTab('settings')}
            >
              <Settings className="w-4 h-4" />
            </IconButton>
          </nav>

          <div
            className={`pointer-events-auto flex items-center gap-2 shrink-0 ${
              isFullScreenConstellationTab
                ? 'rounded-md border border-white/15 bg-[#070d1d]/50 p-1 backdrop-blur-md'
                : ''
            }`}
          >
            <IconButton
              label="Refresh Substrate"
              tooltipSide="left"
              onClick={handleRefresh}
            >
              <RefreshCw className={`w-4 h-4 ${isRefreshing ? 'animate-spin text-[var(--atax-theme-accent)]' : ''}`} />
            </IconButton>
            <IconButton
              label="Sign Out"
              tooltipSide="left"
              onClick={() => void onLogout()}
            >
              <LogOut className="w-4 h-4" />
            </IconButton>
          </div>
        </div>

        {/* Module Sub-View Switcher (shown when a module owns multiple views, e.g. Techne, Neura, Terra) */}
        {activeModule && activeModule.subViews.length > 1 && (
          <div
            data-testid={`module-subnav-${activeModule.id}`}
            className={
              isFullScreenConstellationTab
                ? 'pointer-events-none bg-transparent'
                : 'border-t border-[var(--atax-theme-grid)] bg-[var(--atax-theme-canvas)]/70'
            }
          >
            <div
              className={`${
                isFullScreenConstellationTab ? 'w-full' : 'max-w-[1440px] mx-auto'
              } px-3 sm:px-6 h-10 flex items-center justify-between gap-4`}
            >
              <div
                className={`pointer-events-auto flex items-center gap-2 text-[11px] font-mono ${
                  isFullScreenConstellationTab
                    ? 'rounded-md border border-white/12 bg-[#070d1d]/48 px-2.5 py-1 text-slate-200/85 backdrop-blur-md'
                    : 'text-[var(--atax-theme-text-muted)]'
                }`}
              >
                <span
                  className="font-semibold uppercase tracking-wider"
                  style={{ color: activeModule.accentColor }}
                >
                  {activeModule.name}
                </span>
                <span className="hidden sm:inline">· {activeModule.tagline}</span>
              </div>
              <div
                className={`pointer-events-auto flex items-center gap-1 ${
                  isFullScreenConstellationTab
                    ? 'rounded-md border border-white/12 bg-[#070d1d]/48 p-1 backdrop-blur-md'
                    : ''
                }`}
                role="tablist"
                aria-label={`${activeModule.name} views`}
              >
                {activeModule.subViews.map((sv) => {
                  const isSubActive = activeTab === sv.tab;
                  return (
                    <button
                      key={sv.tab}
                      type="button"
                      role="tab"
                      aria-selected={isSubActive}
                      data-testid={`subnav-${sv.tab}`}
                      title={sv.description}
                      onClick={() => setActiveTab(sv.tab)}
                      className={`px-2.5 py-1 rounded-xs text-[11px] font-mono uppercase tracking-wider transition-colors cursor-pointer ${
                        isSubActive
                          ? 'bg-[var(--atax-theme-canvas-panel-strong)]/90 text-[var(--atax-theme-node-text)] border border-[var(--atax-theme-accent)]'
                          : isFullScreenConstellationTab
                            ? 'text-slate-200/80 hover:text-white border border-transparent hover:bg-white/10'
                            : 'text-[var(--atax-theme-text-muted)] hover:text-[var(--atax-theme-node-text)] border border-transparent'
                      }`}
                    >
                      {sv.label}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        )}
      </header>

      {/* Main Content */}
      <main
        className={
          isFullScreenConstellationTab
            ? 'fixed inset-0 z-0 h-dvh w-screen overflow-hidden'
            : `${activeTab === 'messages' ? 'flex-1 min-h-0 overflow-hidden' : 'flex-1 py-5'} max-w-[1440px] w-full mx-auto px-4 sm:px-6 flex flex-col`
        }
      >
        {activeTab === 'brains' && (
          <BrainsView
            refreshTick={refreshTick}
            onLoadingChange={handleLoadingChange}
            overlayTopOffsetPx={overlayTopOffsetPx}
          />
        )}
        {activeTab === 'hydra' && (
          <HydraView refreshTick={refreshTick} onLoadingChange={handleLoadingChange} />
        )}
        {activeTab === 'ferna' && (
          <FernaView refreshTick={refreshTick} onLoadingChange={handleLoadingChange} />
        )}
        {activeTab === 'terra' && (
          <TerraView refreshTick={refreshTick} onLoadingChange={handleLoadingChange} />
        )}
        {activeTab === 'deployments' && (
          <ActiveAtaxDeploymentsView refreshTick={refreshTick} onLoadingChange={handleLoadingChange} />
        )}
        {activeTab === 'intelligence' && (
          <IntelligenceRouterView
            refreshTick={refreshTick}
            onLoadingChange={handleLoadingChange}
            overlayTopOffsetPx={overlayTopOffsetPx}
          />
        )}
        {activeTab === 'skills' && (
          <SkillCatalogView
            refreshTick={refreshTick}
            onLoadingChange={handleLoadingChange}
            overlayTopOffsetPx={overlayTopOffsetPx}
          />
        )}
        {activeTab === 'workflows' && (
          <WorkflowsView refreshTick={refreshTick} onLoadingChange={handleLoadingChange} />
        )}
        {activeTab === 'messages' && (
          <div className="flex-1 min-h-0 flex flex-col gap-3 overflow-hidden">
            <AgoraApprovalsBanner refreshTick={refreshTick} />
            <div className="flex-1 min-h-0 overflow-hidden">
              <RemoteMessagingView
                refreshTick={refreshTick}
                onLoadingChange={handleLoadingChange}
                initialBrowserSessionId={deepLink.session}
                initialBrowserAutoLive={deepLink.autolive}
                initialBrowserProviderSessionId={deepLink.providerSessionId}
                initialBrowserStartUrl={deepLink.startUrl}
              />
            </div>
          </div>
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
        <AppAuthGate>
          {({ onLogout }) => <AppContent onLogout={onLogout} />}
        </AppAuthGate>
      </ATAXThemeProvider>
    </AppErrorBoundary>
  );
}
