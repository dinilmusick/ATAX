import React, { useCallback, useEffect, useMemo, useState } from 'react';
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
import { MasterServiceView } from './components/MasterServiceView';
import { StarrySkyBackdrop } from './components/StarrySkyBackdrop';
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
  'master',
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
      tab: 'master' as ActiveTab | 'local',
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
          : 'master';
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
  const [showMasterNav, setShowMasterNav] = useState(false);

  const activeModule = useMemo(() => getAtaxModuleForTab(activeTab), [activeTab]);

  const handleRefresh = useCallback(() => {
    setIsRefreshing(true);
    setRefreshTick((t) => t + 1);
  }, []);

  const handleLoadingChange = useCallback((loading: boolean) => {
    setIsRefreshing(loading);
  }, []);

  const [viewportSize, setViewportSize] = useState(() => ({
    width: typeof window !== 'undefined' ? window.innerWidth : 1440,
    height: typeof window !== 'undefined' ? window.innerHeight : 900,
  }));

  useEffect(() => {
    const onResize = () => {
      setViewportSize({ width: window.innerWidth, height: window.innerHeight });
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const isFullScreenConstellationTab =
    activeTab === 'master' ||
    activeTab === 'brains' ||
    activeTab === 'intelligence' ||
    activeTab === 'skills' ||
    activeTab === 'workflows' ||
    activeTab === 'hydra' ||
    activeTab === 'ferna' ||
    activeTab === 'terra' ||
    activeTab === 'deployments' ||
    activeTab === 'messages' ||
    activeTab === 'settings';
  const hasModuleSubNav = Boolean(activeModule && activeModule.subViews.length > 1);
  const overlayTopOffsetPx = hasModuleSubNav ? 114 : 74;
  const navToolbarVisible = activeTab !== 'master' || showMasterNav;

  return (
    <div
      data-atax-ambient-shell="true"
      data-atax-constellation-ui="true"
      className={`${
        activeTab === 'messages' || isFullScreenConstellationTab
          ? 'h-dvh min-h-0 overflow-hidden'
          : 'min-h-screen'
      } relative bg-[#030712] text-[var(--atax-theme-text)] flex flex-col font-sans`}
    >
      {/* Single persistent Constellation UI starry sky backdrop across all tabs and loading states */}
      <div className="pointer-events-none fixed inset-0 z-0 overflow-hidden" aria-hidden="true">
        <StarrySkyBackdrop
          width={viewportSize.width}
          height={viewportSize.height}
          dimOpacity={activeTab === 'master' ? 0.08 : 0.14}
          seedId="atax-unified-constellation-sky"
        />
      </div>

      {/* Top Bar: Floating transparent Wordmark — Modules — Actions */}
      <header
        data-constellation-overlay={isFullScreenConstellationTab ? 'true' : undefined}
        className={
          isFullScreenConstellationTab
            ? 'fixed inset-x-0 top-0 z-40 shrink-0 pointer-events-none border-b border-transparent bg-transparent transition-opacity duration-300'
            : 'sticky top-0 z-40 shrink-0 border-b border-transparent bg-transparent'
        }
        style={{ backgroundImage: 'none' }}
      >
        <div
          className={`${
            isFullScreenConstellationTab ? 'w-full' : 'max-w-[1440px] mx-auto'
          } px-3 sm:px-6 h-16 flex items-center justify-between gap-2 sm:gap-6`}
        >
          <button
            type="button"
            data-testid="module-nav-master"
            aria-label={activeTab === 'master' ? 'Toggle navigation toolbar' : 'Return to clock screen'}
            aria-expanded={activeTab === 'master' ? showMasterNav : undefined}
            title={activeTab === 'master' ? (showMasterNav ? 'Hide navigation tabs' : 'Show navigation tabs') : 'Return to clock face'}
            onClick={() => {
              if (activeTab === 'master') {
                setShowMasterNav((v) => !v);
              } else {
                setActiveTab('master');
                setShowMasterNav(false);
              }
            }}
            className="pointer-events-auto flex items-center gap-2 sm:gap-3 shrink-0 px-1.5 py-1 transition-opacity cursor-pointer hover:opacity-100 opacity-85"
          >
            <HayateCrest />
            <span
              className="font-sans text-sm sm:text-base font-semibold tracking-[0.18em] uppercase text-[var(--atax-theme-node-text)] whitespace-nowrap hidden sm:inline"
            >
              ATAX
            </span>
          </button>

          {navToolbarVisible && (
            <nav
              aria-label="ATAX 3.0 Modules"
              data-testid="atax-module-nav"
              className="pointer-events-auto flex items-center gap-1 sm:gap-2.5 overflow-x-auto bg-transparent"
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
                  className={`inline-flex items-center gap-1.5 px-2 py-1 border-b text-[11px] font-sans uppercase tracking-[0.09em] transition-colors cursor-pointer shrink-0 bg-transparent ${
                    isSelected
                      ? 'border-[var(--atax-theme-accent)] text-white font-semibold'
                      : 'border-transparent text-white/60 hover:text-white'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5 shrink-0 opacity-85" />
                  <span className="hidden md:inline">{mod.name}</span>
                </button>
              );
            })}
            {(deepLink.isRemote || deepLink.localUiUrl) && (
              <button
                key="local"
                type="button"
                aria-label={`This Device${deepLink.remotePlatform ? ` (${deepLink.remotePlatform})` : ''}`}
                title={`This Device${deepLink.remotePlatform ? ` (${deepLink.remotePlatform})` : ''}`}
                onClick={() => setActiveTab('local')}
                className={`inline-flex h-7 w-7 items-center justify-center bg-transparent transition-colors cursor-pointer shrink-0 ${
                  activeTab === 'local' ? 'text-[var(--atax-theme-accent)]' : 'text-white/60 hover:text-white'
                }`}
              >
                <Monitor className="w-4 h-4" />
              </button>
            )}
            <button
              key="settings"
              type="button"
              aria-label="Settings & Accounts"
              title="Settings & Accounts"
              onClick={() => setActiveTab('settings')}
              className={`inline-flex h-7 w-7 items-center justify-center bg-transparent transition-colors cursor-pointer shrink-0 ${
                activeTab === 'settings' ? 'text-[var(--atax-theme-accent)]' : 'text-white/60 hover:text-white'
              }`}
            >
              <Settings className="w-4 h-4" />
            </button>
            </nav>
          )}

          {navToolbarVisible && (
            <div className="pointer-events-auto flex items-center gap-1 shrink-0 bg-transparent">
              <IconButton
                label="Refresh Substrate"
                tooltipSide="left"
                themeSurface={false}
                className="bg-transparent border-transparent text-white/60 hover:text-white hover:bg-transparent shadow-none"
                onClick={handleRefresh}
              >
                <RefreshCw className={`w-4 h-4 ${isRefreshing ? 'animate-spin text-[var(--atax-theme-accent)]' : ''}`} />
              </IconButton>
              <IconButton
                label="Sign Out"
                tooltipSide="left"
                themeSurface={false}
                className="bg-transparent border-transparent text-white/60 hover:text-white hover:bg-transparent shadow-none"
                onClick={() => void onLogout()}
              >
                <LogOut className="w-4 h-4" />
              </IconButton>
            </div>
          )}
        </div>

        {/* Module Sub-View Switcher (floating transparent text) */}
        {activeModule && activeModule.subViews.length > 1 && (
          <div
            data-testid={`module-subnav-${activeModule.id}`}
            className="pointer-events-none bg-transparent"
          >
            <div
              className={`${
                isFullScreenConstellationTab ? 'w-full' : 'max-w-[1440px] mx-auto'
              } px-3 sm:px-6 h-10 flex items-center justify-between gap-4`}
            >
              <div className="pointer-events-auto flex items-center gap-2 text-[11px] font-sans text-white/60">
                <span
                  className="font-semibold uppercase tracking-[0.09em]"
                  style={{ color: activeModule.accentColor }}
                >
                  {activeModule.name}
                </span>
                <span className="hidden sm:inline">· {activeModule.tagline}</span>
              </div>
              <div
                className="pointer-events-auto flex items-center gap-2 bg-transparent"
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
                      className={`px-2 py-1 text-[11px] font-sans uppercase tracking-[0.08em] border-b bg-transparent transition-colors cursor-pointer ${
                        isSubActive
                          ? 'text-white font-semibold border-[var(--atax-theme-accent)]'
                          : 'text-white/55 hover:text-white border-transparent'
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
            : 'relative z-10 flex-1 py-5 max-w-[1440px] w-full mx-auto px-4 sm:px-6 flex flex-col bg-transparent'
        }
      >
        {activeTab === 'master' && (
          <MasterServiceView
            refreshTick={refreshTick}
            overlayTopOffsetPx={overlayTopOffsetPx}
            onNavigateTab={setActiveTab}
          />
        )}
        {activeTab === 'brains' && (
          <BrainsView
            refreshTick={refreshTick}
            onLoadingChange={handleLoadingChange}
            overlayTopOffsetPx={overlayTopOffsetPx}
          />
        )}
        {activeTab === 'hydra' && (
          <HydraView
            refreshTick={refreshTick}
            onLoadingChange={handleLoadingChange}
            overlayTopOffsetPx={overlayTopOffsetPx}
          />
        )}
        {activeTab === 'ferna' && (
          <FernaView
            refreshTick={refreshTick}
            onLoadingChange={handleLoadingChange}
            overlayTopOffsetPx={overlayTopOffsetPx}
          />
        )}
        {activeTab === 'terra' && (
          <TerraView
            refreshTick={refreshTick}
            onLoadingChange={handleLoadingChange}
            overlayTopOffsetPx={overlayTopOffsetPx}
          />
        )}
        {activeTab === 'deployments' && (
          <ActiveAtaxDeploymentsView
            refreshTick={refreshTick}
            onLoadingChange={handleLoadingChange}
            overlayTopOffsetPx={overlayTopOffsetPx}
          />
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
          <WorkflowsView
            refreshTick={refreshTick}
            onLoadingChange={handleLoadingChange}
            overlayTopOffsetPx={overlayTopOffsetPx}
          />
        )}
        {activeTab === 'messages' && (
          <div className="relative h-full w-full overflow-hidden">
            <RemoteMessagingView
              refreshTick={refreshTick}
              onLoadingChange={handleLoadingChange}
              overlayTopOffsetPx={overlayTopOffsetPx}
              initialBrowserSessionId={deepLink.session}
              initialBrowserAutoLive={deepLink.autolive}
              initialBrowserProviderSessionId={deepLink.providerSessionId}
              initialBrowserStartUrl={deepLink.startUrl}
            />
          </div>
        )}
        {activeTab === 'settings' && (
          <SettingsView
            refreshTick={refreshTick}
            onLoadingChange={handleLoadingChange}
            overlayTopOffsetPx={overlayTopOffsetPx}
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
        <div className="min-h-screen bg-[#030712] text-[var(--atax-theme-text)] flex flex-col items-center justify-center p-6">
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
