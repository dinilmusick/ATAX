import React, { useCallback, useState } from 'react';
import {
  Activity,
  BookOpen,
  Cpu,
  Gauge,
  GitBranch,
  RefreshCw,
  Server,
  Settings,
  Workflow,
} from 'lucide-react';
import type { ActiveTab } from './types/substrate';
import { IconButton } from './components/IconButton';
import { SystemsGraphView } from './components/SystemsGraphView';
import { VisionsGoalsGraphView } from './components/VisionsGoalsGraphView';
import { SkillCatalogView } from './components/SkillCatalogView';
import { WorkflowsView } from './components/WorkflowsView';
import { WorkSocketsView } from './components/WorkSocketsView';
import { ActiveWorkersView } from './components/ActiveWorkersView';
import { IntelligenceRouterView } from './components/IntelligenceRouterView';
import { SettingsView } from './components/SettingsView';
import { ATAXThemeProvider } from './theme/ATAXTheme';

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

function AppContent() {
  const [activeTab, setActiveTab] = useState<ActiveTab>('visions');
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
    <div className="min-h-screen bg-[var(--atax-theme-canvas)] text-[var(--atax-theme-text)] flex flex-col">
      {/* Top Bar: Wordmark — Icon-Only Tab Navigation — Icon-Only Primary Action */}
      <header className="border-b border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel)] sticky top-0 z-40">
        <div className="max-w-[1440px] mx-auto px-3 sm:px-6 h-16 flex items-center justify-between gap-2 sm:gap-8">
          <div className="flex items-center gap-2 sm:gap-3 shrink-0">
            <HayateCrest />
            <span className="font-display text-base sm:text-lg font-bold tracking-[0.14em] uppercase text-[var(--atax-theme-node-text)] whitespace-nowrap hidden sm:inline">
              ATAX
            </span>
          </div>

          <nav aria-label="Primary Substrate Views" className="flex items-center gap-1.5 sm:gap-2">
            <IconButton
              label="Systems"
              active={activeTab === 'systems'}
              variant="accent"
              onClick={() => setActiveTab('systems')}
            >
              <Cpu className="w-4 h-4" />
            </IconButton>

            <IconButton
              label="Visions"
              active={activeTab === 'visions'}
              variant="accent"
              onClick={() => setActiveTab('visions')}
            >
              <GitBranch className="w-4 h-4" />
            </IconButton>

            <IconButton
              label="WorkSocket Operations"
              active={activeTab === 'worksockets'}
              variant="accent"
              onClick={() => setActiveTab('worksockets')}
            >
              <Activity className="w-4 h-4" />
            </IconButton>

            <IconButton
              label="Active Workers"
              active={activeTab === 'workers'}
              variant="accent"
              onClick={() => setActiveTab('workers')}
            >
              <Server className="w-4 h-4" />
            </IconButton>

            <IconButton
              label="Intelligence Score Router"
              active={activeTab === 'intelligence'}
              variant="accent"
              onClick={() => setActiveTab('intelligence')}
            >
              <Gauge className="w-4 h-4" />
            </IconButton>

            <IconButton
              label="Capabilities"
              active={activeTab === 'skills'}
              variant="accent"
              onClick={() => setActiveTab('skills')}
            >
              <BookOpen className="w-4 h-4" />
            </IconButton>

            <IconButton
              label="Workflows"
              active={activeTab === 'workflows'}
              variant="accent"
              onClick={() => setActiveTab('workflows')}
            >
              <Workflow className="w-4 h-4" />
            </IconButton>

            <IconButton
              label="Settings & Accounts"
              active={activeTab === 'settings'}
              variant="accent"
              onClick={() => setActiveTab('settings')}
            >
              <Settings className="w-4 h-4" />
            </IconButton>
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
      <main className="flex-1 max-w-[1440px] w-full mx-auto px-4 sm:px-6 py-5 flex flex-col">
        {activeTab === 'systems' && (
          <SystemsGraphView refreshTick={refreshTick} onLoadingChange={handleLoadingChange} />
        )}
        {activeTab === 'visions' && (
          <VisionsGoalsGraphView refreshTick={refreshTick} onLoadingChange={handleLoadingChange} />
        )}
        {activeTab === 'worksockets' && (
          <WorkSocketsView refreshTick={refreshTick} onLoadingChange={handleLoadingChange} />
        )}
        {activeTab === 'workers' && (
          <ActiveWorkersView refreshTick={refreshTick} onLoadingChange={handleLoadingChange} />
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
        {activeTab === 'settings' && (
          <SettingsView
            refreshTick={refreshTick}
            onLoadingChange={handleLoadingChange}
          />
        )}
      </main>
    </div>
  );
}


export default function App() {
  return (
    <ATAXThemeProvider>
      <AppContent />
    </ATAXThemeProvider>
  );
}
