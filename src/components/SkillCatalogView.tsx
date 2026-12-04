import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Loader2,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  X,
} from 'lucide-react';
import type {
  CapabilitiesSubstrateResponse,
  CapabilityRecord,
  CapabilityServiceRecord,
  NodeIconPreferences,
  SkillRecord,
  SkillsSubstrateResponse,
} from '../types/substrate';
import {
  computeNodeTitleLayout,
  getNodeTitleWrapStyle,
  inferCapabilityVisualKind,
  type CapabilityVisualKind,
} from '../utils/nodeTypography';
import { loadNodeIconPreferences } from '../utils/graphAnnotations';
import {
  resolveNodeSpriteIconId,
  resolveNodeSpriteState,
} from '../utils/spriteIcons';
import { IconButton } from './IconButton';
import { CapabilityDetailsModal } from './CapabilityDetailsModal';
import { SpriteIcon } from './SpriteIcon';
import { matchServiceBrandFromText, ServiceBrandIcon } from './ServiceBrandIcon';

function defaultPackForCapabilityKind(kind: CapabilityVisualKind): string {
  switch (kind) {
    case 'mcp':
      return 'system-core';
    case 'api':
      return 'vision-beacon';
    case 'scripts':
      return 'flame-forge';
    case 'repo':
      return 'gear-engine';
    case 'skills':
      return 'magic-orb';
    default:
      return 'magic-orb';
  }
}

function detectCapabilityBrand(cap: CapabilityRecord): string | null {
  const candidates = [
    cap.slug,
    cap.name,
    ...(cap.services || []).flatMap((s) => [s.slug, s.name, s.baseUri || '']),
    ...cap.endpoints.flatMap((e) => [e.name, e.urlTemplate]),
    ...cap.repos.map((r) => r.repository),
    ...cap.mcpServers.flatMap((m) => [m.slug, m.name, m.serverUri || '']),
  ];
  for (const candidate of candidates) {
    const matched = matchServiceBrandFromText(candidate);
    if (matched) return matched;
  }
  return null;
}

function CapabilityTileGlyph({
  cap,
  iconPrefs,
}: {
  cap: CapabilityRecord;
  iconPrefs: NodeIconPreferences;
}) {
  const brandId = detectCapabilityBrand(cap);
  if (brandId) {
    return (
      <ServiceBrandIcon
        providerId={brandId}
        className="w-11 h-11 text-[var(--atax-theme-node-text)]"
      />
    );
  }
  const kind = inferCapabilityVisualKind(cap);
  const overrideId =
    iconPrefs.byNodeId[`capability_tile:${cap.id}`] ||
    iconPrefs.byNodeId[`capability_tile:${cap.slug}`];
  const packId =
    overrideId ||
    (iconPrefs.byType.capability_tile &&
    iconPrefs.byType.capability_tile !== 'magic-orb'
      ? iconPrefs.byType.capability_tile
      : defaultPackForCapabilityKind(kind));
  const resolvedId = resolveNodeSpriteIconId(
    { ...iconPrefs, byType: { ...iconPrefs.byType, capability_tile: packId } },
    'capability_tile',
    `capability_tile:${cap.id}`
  );
  const spriteState = resolveNodeSpriteState({
    status: cap.status === 'deprecated' || cap.status === 'disabled' ? 'blocked' : 'idle',
  });
  return <SpriteIcon packId={resolvedId} fallbackRole="capability_tile" state={spriteState} size={88} />;
}

interface SkillCatalogViewProps {
  refreshTick?: number;
  onLoadingChange?: (loading: boolean) => void;
}

type AspectFilter = 'all' | 'skills' | 'services' | 'api' | 'mcp' | 'scripts' | 'repos';

function resolveUnifiedServices(cap: CapabilityRecord): CapabilityServiceRecord[] {
  if (Array.isArray(cap.services) && cap.services.length > 0) {
    return cap.services;
  }
  const derived: CapabilityServiceRecord[] = [];
  if (cap.endpoints.length > 0) {
    derived.push({
      id: `${cap.id}:api`,
      slug: `${cap.slug}-api`,
      name: `${cap.name} API`,
      serviceType: 'api',
      description: `${cap.endpoints.length} HTTP endpoint(s)`,
      authReference: cap.endpoints.find((e) => e.authReference)?.authReference ?? null,
      status: 'active',
      sourceKind: 'capability_endpoints',
      operationsCount: cap.endpoints.length,
      linkedAccounts: [],
    });
  }
  for (const srv of cap.mcpServers) {
    derived.push({
      id: srv.id,
      slug: srv.slug,
      name: srv.name,
      serviceType: 'mcp',
      description: srv.description,
      transport: srv.transport,
      baseUri: srv.serverUri,
      authReference: srv.authReference,
      status: srv.status,
      sourceKind: 'capability_mcp_servers',
      operationsCount: srv.tools.length,
      linkedAccounts: [],
    });
  }
  return derived;
}

export function SkillCatalogView({ refreshTick = 0, onLoadingChange }: SkillCatalogViewProps) {
  const [capabilities, setCapabilities] = useState<CapabilityRecord[]>([]);
  const [availableSkills, setAvailableSkills] = useState<SkillRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [aspectFilter, setAspectFilter] = useState<AspectFilter>('all');
  const [creating, setCreating] = useState(false);
  const [editingCapability, setEditingCapability] = useState<CapabilityRecord | null>(null);
  const [iconPrefs] = useState<NodeIconPreferences>(() => loadNodeIconPreferences());

  const fetchCapabilitiesAndSkills = useCallback(
    async (signal?: AbortSignal) => {
      setLoading(true);
      onLoadingChange?.(true);
      setError(null);
      try {
        const [capRes, skillsRes] = await Promise.all([
          fetch('/api/substrate/capabilities', { signal }),
          fetch('/api/substrate/skills', { signal }).catch(() => null),
        ]);
        const payload = (await capRes.json()) as Partial<CapabilitiesSubstrateResponse> & {
          error?: string;
        };
        if (!capRes.ok) {
          throw new Error(payload.error || `Failed to load capabilities (HTTP ${capRes.status})`);
        }
        setCapabilities(Array.isArray(payload.capabilities) ? payload.capabilities : []);

        if (skillsRes && skillsRes.ok) {
          const skillsPayload = (await skillsRes.json()) as Partial<SkillsSubstrateResponse>;
          setAvailableSkills(Array.isArray(skillsPayload.skills) ? skillsPayload.skills : []);
        }
      } catch (err) {
        if ((err as { name?: string })?.name === 'AbortError') return;
        setError(
          err instanceof Error ? err.message : 'Unable to load capabilities registry.'
        );
      } finally {
        if (!signal?.aborted) {
          setLoading(false);
          onLoadingChange?.(false);
        }
      }
    },
    [onLoadingChange]
  );

  useEffect(() => {
    const controller = new AbortController();
    void fetchCapabilitiesAndSkills(controller.signal);
    return () => controller.abort();
  }, [fetchCapabilitiesAndSkills, refreshTick]);

  const aspectCounts = useMemo(() => {
    return {
      all: capabilities.length,
      skills: capabilities.filter((c) => c.skills.length > 0).length,
      services: capabilities.filter((c) => resolveUnifiedServices(c).length > 0).length,
      api: capabilities.filter(
        (c) =>
          c.endpoints.length > 0 ||
          resolveUnifiedServices(c).some((s) => s.serviceType === 'api')
      ).length,
      mcp: capabilities.filter(
        (c) =>
          c.mcpServers.length > 0 ||
          resolveUnifiedServices(c).some((s) => s.serviceType === 'mcp')
      ).length,
      scripts: capabilities.filter((c) => c.scripts.length > 0).length,
      repos: capabilities.filter((c) => c.repos.length > 0).length,
    };
  }, [capabilities]);

  const filteredCapabilities = useMemo(() => {
    const q = query.trim().toLowerCase();
    return capabilities.filter((cap) => {
      const unifiedServices = resolveUnifiedServices(cap);
      const hasApiService =
        cap.endpoints.length > 0 || unifiedServices.some((s) => s.serviceType === 'api');
      const hasMcpService =
        cap.mcpServers.length > 0 || unifiedServices.some((s) => s.serviceType === 'mcp');

      if (aspectFilter === 'skills' && cap.skills.length === 0) return false;
      if (aspectFilter === 'services' && unifiedServices.length === 0) return false;
      if (aspectFilter === 'api' && !hasApiService) return false;
      if (aspectFilter === 'mcp' && !hasMcpService) return false;
      if (aspectFilter === 'scripts' && cap.scripts.length === 0) return false;
      if (aspectFilter === 'repos' && cap.repos.length === 0) return false;

      if (!q) return true;
      if (
        cap.name.toLowerCase().includes(q) ||
        cap.slug.toLowerCase().includes(q) ||
        cap.description.toLowerCase().includes(q)
      ) {
        return true;
      }
      if (
        unifiedServices.some(
          (svc) =>
            svc.name.toLowerCase().includes(q) ||
            svc.slug.toLowerCase().includes(q) ||
            svc.serviceType.toLowerCase().includes(q)
        )
      ) {
        return true;
      }
      if (cap.skills.some((s) => s.name.toLowerCase().includes(q) || s.slug.toLowerCase().includes(q))) {
        return true;
      }
      if (cap.scripts.some((sc) => sc.name.toLowerCase().includes(q) || sc.path.toLowerCase().includes(q))) {
        return true;
      }
      if (cap.repos.some((r) => r.repository.toLowerCase().includes(q))) {
        return true;
      }
      if (cap.endpoints.some((e) => e.name.toLowerCase().includes(q) || e.urlTemplate.toLowerCase().includes(q))) {
        return true;
      }
      return cap.mcpServers.some((srv) => srv.name.toLowerCase().includes(q));
    });
  }, [capabilities, query, aspectFilter]);

  const filterChips: Array<{ key: AspectFilter; label: string; count: number }> = [
    { key: 'all', label: 'All Capabilities', count: aspectCounts.all },
    { key: 'skills', label: 'Skills', count: aspectCounts.skills },
    { key: 'services', label: 'Services', count: aspectCounts.services },
    { key: 'api', label: 'API Services', count: aspectCounts.api },
    { key: 'mcp', label: 'MCP Services', count: aspectCounts.mcp },
    { key: 'scripts', label: 'Scripts', count: aspectCounts.scripts },
    { key: 'repos', label: 'Repositories', count: aspectCounts.repos },
  ];

  return (
    <div className="space-y-5">
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-b border-[var(--atax-theme-grid)] pb-4">
        <h2 className="atax-text-h1 tracking-tight text-[var(--atax-theme-text)]">
          Capabilities
        </h2>

        <div className="flex flex-wrap items-center gap-2.5">
          <div className="relative">
            <Search className="w-4 h-4 text-[var(--atax-theme-text-muted)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search capabilities..."
              aria-label="Search capabilities"
              className="w-64 sm:w-72 bg-[var(--atax-theme-canvas-panel)] border border-[var(--atax-theme-node-border)] atax-text-body text-[var(--atax-theme-text)] placeholder-[var(--atax-theme-text-muted)] pl-9 pr-8 py-2 rounded-sm focus:outline-none focus:border-[var(--atax-theme-accent)]"
            />
            {query && (
              <div className="absolute right-1 top-1/2 -translate-y-1/2">
                <IconButton
                  label="Clear Capability Search"
                  className="!w-7 !h-7 !border-transparent !bg-transparent hover:!bg-[var(--atax-theme-canvas-panel-strong)]"
                  onClick={() => setQuery('')}
                >
                  <X className="w-3.5 h-3.5" />
                </IconButton>
              </div>
            )}
          </div>

          <button
            type="button"
            data-theme-surface="button"
            aria-label="Add Capability"
            title="Add Capability"
            onClick={() => setCreating(true)}
            className="inline-flex items-center justify-center p-2 border border-[var(--atax-theme-accent)] bg-[var(--atax-theme-accent-soft)] text-[var(--atax-theme-text)] rounded-sm cursor-pointer"
          >
            <Plus className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Aspect Filter Strip */}
      <div className="flex flex-wrap items-center gap-2" role="tablist" aria-label="Capability aspect filters">
        {filterChips.map((chip) => (
          <button
            key={chip.key}
            type="button"
            data-theme-surface="button"
            role="tab"
            aria-selected={aspectFilter === chip.key}
            onClick={() => setAspectFilter(chip.key)}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 atax-text-mono rounded-sm border transition-colors cursor-pointer ${
              aspectFilter === chip.key
                ? 'border-[var(--atax-theme-accent)] bg-[var(--atax-theme-accent-soft)] text-[var(--atax-theme-text)]'
                : 'border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel)] text-[var(--atax-theme-text-muted)] hover:text-[var(--atax-theme-text)]'
            }`}
          >
            <span>{chip.label}</span>
            <span className="text-[10px] opacity-80">({chip.count})</span>
          </button>
        ))}
      </div>

      {error && (
        <div
          role="alert"
          className="border border-[var(--atax-theme-accent)] bg-[var(--atax-theme-canvas-panel-strong)] px-4 py-3 rounded-sm flex items-center justify-between gap-3 text-xs text-[var(--atax-theme-text)]"
        >
          <div className="flex items-start gap-2.5 min-w-0">
            <AlertTriangle className="w-4 h-4 text-[var(--atax-theme-accent)] shrink-0 mt-0.5" />
            <span className="font-mono break-words">{error}</span>
          </div>
          <button
            type="button"
            aria-label="Retry loading capabilities"
            title="Retry"
            onClick={() => void fetchCapabilitiesAndSkills()}
            className="p-1.5 border border-[var(--atax-theme-accent)] bg-[var(--atax-theme-accent-soft)] text-[var(--atax-theme-text)] rounded-xs shrink-0 cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {loading && capabilities.length === 0 ? (
        <div className="border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel)] p-12 flex items-center justify-center gap-3 text-xs font-mono text-[var(--atax-theme-text)] rounded-sm">
          <Loader2 className="w-4 h-4 animate-spin text-[var(--atax-theme-accent)]" />
          <span>Loading capabilities...</span>
        </div>
      ) : filteredCapabilities.length === 0 ? (
        <div className="border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel)] p-10 flex items-center justify-center gap-2 rounded-sm">
          {(query || aspectFilter !== 'all') && (
            <button
              type="button"
              aria-label="Reset filters"
              title="Reset Filters"
              onClick={() => {
                setQuery('');
                setAspectFilter('all');
              }}
              className="p-2 bg-[var(--atax-theme-canvas-panel-strong)] border border-[var(--atax-theme-node-border)] text-[var(--atax-theme-text)] rounded-xs cursor-pointer"
            >
              <RotateCcw className="w-4 h-4" />
            </button>
          )}
          <button
            type="button"
            aria-label="Add Capability"
            title="Add Capability"
            onClick={() => setCreating(true)}
            className="p-2 border border-[var(--atax-theme-accent)] bg-[var(--atax-theme-accent-soft)] text-[var(--atax-theme-text)] rounded-xs cursor-pointer"
          >
            <Plus className="w-4 h-4" />
          </button>
        </div>
      ) : (
        <div
          role="grid"
          aria-label="Capability tiles"
          className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-2.5"
        >
          {filteredCapabilities.map((cap) => {
            const titleLayout = computeNodeTitleLayout({
              title: cap.name,
              widthPx: 86,
              heightPx: 92,
              compact: true,
            });
            return (
              <button
                key={cap.id}
                type="button"
                data-theme-surface="tile"
                data-capability-tile={cap.slug}
                title={`${cap.name} — Double-click to inspect & edit`}
                onDoubleClick={() => setEditingCapability(cap)}
                className="h-[108px] px-2.5 py-2 bg-[var(--atax-theme-canvas-panel)] border border-[var(--atax-theme-node-border)] hover:border-[var(--atax-theme-accent)] rounded-sm flex flex-row items-center transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--atax-theme-accent)] cursor-pointer select-none overflow-hidden"
              >
                <div className="w-[64%] h-full flex items-center justify-center shrink-0 overflow-hidden">
                  <CapabilityTileGlyph cap={cap} iconPrefs={iconPrefs} />
                </div>
                <div className="w-[64%] h-full flex items-center justify-center min-w-0 overflow-hidden pl-1.5">
                  <span
                    className="atax-text-node-title w-full text-center"
                    style={getNodeTitleWrapStyle('var(--atax-theme-node-text)', titleLayout)}
                  >
                    {cap.name}
                  </span>
                </div>
              </button>
            );
          })}

          <button
            type="button"
            data-theme-surface="tile"
            onClick={() => setCreating(true)}
            aria-label="New Capability"
            title="New Capability"
            className="h-[108px] px-3 py-2.5 bg-[var(--atax-theme-canvas-panel)] border border-dashed border-[var(--atax-theme-node-border)] hover:border-[var(--atax-theme-accent)] rounded-sm flex items-center justify-center text-[var(--atax-theme-accent)] transition-colors cursor-pointer"
          >
            <Plus className="w-7 h-7" />
          </button>
        </div>
      )}

      {creating && (
        <CapabilityDetailsModal
          mode="create"
          availableSkills={availableSkills}
          onClose={() => setCreating(false)}
          onSaved={() => {
            setCreating(false);
            void fetchCapabilitiesAndSkills();
          }}
        />
      )}

      {editingCapability && (
        <CapabilityDetailsModal
          mode="edit"
          initialCapability={editingCapability}
          availableSkills={availableSkills}
          onClose={() => setEditingCapability(null)}
          onSaved={() => {
            setEditingCapability(null);
            void fetchCapabilitiesAndSkills();
          }}
          onDeleted={() => {
            setEditingCapability(null);
            void fetchCapabilitiesAndSkills();
          }}
        />
      )}
    </div>
  );
}
