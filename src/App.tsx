import React, { useCallback, useState } from 'react';
import {
  Activity,
  BookOpen,
  Cpu,
  GitBranch,
  RefreshCw,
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
import { SettingsView } from './components/SettingsView';
import { ATAXThemeProvider, useATAXTheme, ATAX_THEMES, type ATAXThemeId } from './theme/ATAXTheme';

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
      <circle cx="21" cy="8" r="2.2" fill="#C83214" />
    </svg>
  );
}

export default function App() {
  return (
    <ATAXThemeProvider>
      <AppContent />
    </ATAXThemeProvider>
  );
}

function ThemePicker() {
  const { themeId, setThemeId } = useATAXTheme();
  const options = Object.values(ATAX_THEMES);

  return (
    <label className="flex items-center gap-1.5 shrink-0" title="Visual theme">
      <Palette className="w-3.5 h-3.5 text-[var(--atax-theme-text-muted)]" aria-hidden="true" />
      <select
        aria-label="ATAX visual theme"
        value={themeId}
        onChange={(e) => setThemeId(e.target.value as ATAXThemeId)}
        className="h-8 max-w-[130px] rounded-sm border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel)] px-2 font-mono text-[10px] font-semibold tracking-wide text-[var(--atax-theme-text)] outline-none focus:border-[var(--atax-theme-accent)]"
      >
        {options.map((theme) => (
          <option key={theme.id} value={theme.id}>
            {theme.label}
          </option>
        ))}
      </select>
    </label>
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
    <div className="min-h-screen bg-[#140D0B] text-[#F2EBE1] flex flex-col">
      {/* Top Bar: Wordmark — Icon-Only Tab Navigation — Icon-Only Primary Action */}
      <header className="border-b border-[#382821] bg-[#1A110E] sticky top-0 z-40">
        <div className="max-w-[1440px] mx-auto px-3 sm:px-6 h-16 flex items-center justify-between gap-2 sm:gap-8">
          <div className="flex items-center gap-2 sm:gap-3 shrink-0">
            <HayateCrest />
            <span className="font-display text-base sm:text-lg font-bold tracking-[0.14em] uppercase text-[#F7F3EC] whitespace-nowrap hidden sm:inline">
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
            <ThemePicker />
            <IconButton
              label="Refresh Substrate"
              tooltipSide="left"
              onClick={handleRefresh}
            >
              <RefreshCw className={`w-4 h-4 ${isRefreshing ? 'animate-spin text-[#E04819]' : ''}`} />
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
