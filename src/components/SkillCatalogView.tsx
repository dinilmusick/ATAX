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

function CapabilityTileGlyph({
  cap,
  iconPrefs,
}: {
  cap: CapabilityRecord;
  iconPrefs: NodeIconPreferences;
}) {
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
  return <SpriteIcon packId={resolvedId} fallbackRole="capability_tile" state={spriteState} size={40} />;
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
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-b border-[#382821] pb-4">
        <h2 className="atax-text-h1 tracking-tight text-[#F7F3EC]">
          Capabilities
        </h2>

        <div className="flex flex-wrap items-center gap-2.5">
          <div className="relative">
            <Search className="w-4 h-4 text-[#8C7263] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search capabilities..."
              aria-label="Search capabilities"
              className="w-64 sm:w-72 bg-[#1D1411] border border-[#4A362D] atax-text-body text-[#F2EBE1] placeholder-[#7C695D] pl-9 pr-8 py-2 rounded-sm focus:outline-none focus:border-[#C83214]"
            />
            {query && (
              <div className="absolute right-1 top-1/2 -translate-y-1/2">
                <IconButton
                  label="Clear Capability Search"
                  className="!w-7 !h-7 !border-transparent !bg-transparent hover:!bg-[#2C1F1A]"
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
            className="inline-flex items-center justify-center p-2 bg-[#C83214] hover:bg-[#E04819] text-[#F7F3EC] rounded-sm cursor-pointer"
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
                ? 'border-[#DF6B3B] bg-[#291711] text-[#F7F3EC]'
                : 'border-[#3F2E27] bg-[#1A110E] text-[#A89688] hover:text-[#F7F3EC]'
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
          className="border border-[#C83214] bg-[#241310] px-4 py-3 rounded-sm flex items-center justify-between gap-3 text-xs text-[#F7F3EC]"
        >
          <div className="flex items-start gap-2.5 min-w-0">
            <AlertTriangle className="w-4 h-4 text-[#E04819] shrink-0 mt-0.5" />
            <span className="font-mono break-words">{error}</span>
          </div>
          <button
            type="button"
            aria-label="Retry loading capabilities"
            title="Retry"
            onClick={() => void fetchCapabilitiesAndSkills()}
            className="p-1.5 bg-[#C83214] hover:bg-[#E04819] text-[#F7F3EC] rounded-xs shrink-0 cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {loading && capabilities.length === 0 ? (
        <div className="border border-[#3B2A23] bg-[#1B120F] p-12 flex items-center justify-center gap-3 text-xs font-mono text-[#DFE4D8] rounded-sm">
          <Loader2 className="w-4 h-4 animate-spin text-[#E04819]" />
          <span>Loading capabilities...</span>
        </div>
      ) : filteredCapabilities.length === 0 ? (
        <div className="border border-[#3B2A23] bg-[#1B120F] p-10 flex items-center justify-center gap-2 rounded-sm">
          {(query || aspectFilter !== 'all') && (
            <button
              type="button"
              aria-label="Reset filters"
              title="Reset Filters"
              onClick={() => {
                setQuery('');
                setAspectFilter('all');
              }}
              className="p-2 bg-[#241814] hover:bg-[#33221C] border border-[#4A362D] text-[#DFE4D8] rounded-xs cursor-pointer"
            >
              <RotateCcw className="w-4 h-4" />
            </button>
          )}
          <button
            type="button"
            aria-label="Add Capability"
            title="Add Capability"
            onClick={() => setCreating(true)}
            className="p-2 bg-[#C83214] hover:bg-[#E04819] text-[#F7F3EC] rounded-xs cursor-pointer"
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
              widthPx: 148,
              heightPx: 108,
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
                className="h-[108px] px-3 py-2.5 bg-[#211613] border border-[#433129] hover:border-[#DF6B3B] hover:bg-[#291B17] rounded-sm flex flex-col items-center justify-between text-center transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#DF6B3B] cursor-pointer select-none overflow-hidden"
              >
                <div className="flex-[2] flex items-center justify-center min-h-0">
                  <CapabilityTileGlyph cap={cap} iconPrefs={iconPrefs} />
                </div>
                <div className="flex-1 w-full flex items-center justify-center min-h-0">
                  <span
                    className="atax-text-node-title w-full text-center"
                    style={getNodeTitleWrapStyle('#F7F3EC', titleLayout)}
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
            className="h-[108px] px-3 py-2.5 bg-[#160F0D] border border-dashed border-[#4A362D] hover:border-[#DF6B3B] hover:bg-[#211613] rounded-sm flex items-center justify-center text-[#DF6B3B] transition-colors cursor-pointer"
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
