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
  CapabilityEndpointRecord,
  CapabilityRecord,
  NodeIconPreferences,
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
import { DEFINITION_ENDPOINT_SLUG } from '../../shared/capability-endpoints.mjs';
import { IconButton } from './IconButton';
import { CapabilityDetailsModal } from './CapabilityDetailsModal';
import { SpriteIcon } from './SpriteIcon';
import { matchServiceBrandFromText, ServiceBrandIcon } from './ServiceBrandIcon';
import { Button } from './ui/Button';
import { TextInput } from './ui/Surface';
import { ConstellationTileGrid, type ConstellationMenuGroup } from './ConstellationTileGrid';
import { shortConstellationLabel } from '../utils/constellationLayout';
import { BaseTransparentWidget } from './ui/BaseTransparentWidget';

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

function getActionEndpoints(cap: CapabilityRecord): CapabilityEndpointRecord[] {
  return (cap.endpoints || []).filter(
    (ep) => ep.endpointRole !== 'definition' && ep.slug !== DEFINITION_ENDPOINT_SLUG
  );
}

function detectCapabilityBrand(cap: CapabilityRecord): string | null {
  const candidates = [
    cap.slug,
    cap.name,
    ...(cap.endpoints || []).flatMap((e) => {
      const target = (e.executionTarget && typeof e.executionTarget === 'object'
        ? e.executionTarget
        : {}) as Record<string, unknown>;
      return [
        e.name,
        e.urlTemplate || '',
        typeof target.url_template === 'string' ? target.url_template : '',
        typeof target.server_uri === 'string' ? target.server_uri : '',
        typeof target.origin_url === 'string' ? target.origin_url : '',
      ];
    }),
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
  overlayTopOffsetPx?: number;
}

type CatalogFilter = 'all' | 'with-endpoints' | 'definition-only';

export function SkillCatalogView({ refreshTick = 0, onLoadingChange, overlayTopOffsetPx = 114 }: SkillCatalogViewProps) {
  const [capabilities, setCapabilities] = useState<CapabilityRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [catalogFilter, setCatalogFilter] = useState<CatalogFilter>('all');
  const [creating, setCreating] = useState(false);
  const [editingCapability, setEditingCapability] = useState<CapabilityRecord | null>(null);
  const [iconPrefs] = useState<NodeIconPreferences>(() => loadNodeIconPreferences());

  const fetchCapabilities = useCallback(
    async (signal?: AbortSignal) => {
      setLoading(true);
      onLoadingChange?.(true);
      setError(null);
      try {
        const capRes = await fetch('/api/substrate/capabilities', { signal });
        const payload = (await capRes.json()) as Partial<CapabilitiesSubstrateResponse> & {
          error?: string;
        };
        if (!capRes.ok) {
          throw new Error(payload.error || `Failed to load capabilities (HTTP ${capRes.status})`);
        }
        setCapabilities(Array.isArray(payload.capabilities) ? payload.capabilities : []);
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
    void fetchCapabilities(controller.signal);
    return () => controller.abort();
  }, [fetchCapabilities, refreshTick]);

  const filterCounts = useMemo(() => {
    let withEndpoints = 0;
    let definitionOnly = 0;
    for (const cap of capabilities) {
      if (getActionEndpoints(cap).length > 0) {
        withEndpoints += 1;
      } else {
        definitionOnly += 1;
      }
    }
    return {
      all: capabilities.length,
      'with-endpoints': withEndpoints,
      'definition-only': definitionOnly,
    };
  }, [capabilities]);

  const filteredCapabilities = useMemo(() => {
    const q = query.trim().toLowerCase();
    return capabilities.filter((cap) => {
      const actionEps = getActionEndpoints(cap);
      if (catalogFilter === 'with-endpoints' && actionEps.length === 0) return false;
      if (catalogFilter === 'definition-only' && actionEps.length > 0) return false;

      if (!q) return true;
      if (
        cap.name.toLowerCase().includes(q) ||
        cap.slug.toLowerCase().includes(q) ||
        cap.description.toLowerCase().includes(q) ||
        (cap.definitionEndpoint?.skillMd || '').toLowerCase().includes(q)
      ) {
        return true;
      }
      return (cap.endpoints || []).some(
        (e) =>
          e.name.toLowerCase().includes(q) ||
          e.slug.toLowerCase().includes(q) ||
          (e.skillMd || '').toLowerCase().includes(q) ||
          (e.rulesMd || '').toLowerCase().includes(q) ||
          (e.urlTemplate || '').toLowerCase().includes(q)
      );
    });
  }, [capabilities, query, catalogFilter]);

  const filterChips: Array<{ key: CatalogFilter; label: string; count: number }> = [
    { key: 'all', label: 'All Capabilities', count: filterCounts.all },
    { key: 'with-endpoints', label: 'With Endpoints', count: filterCounts['with-endpoints'] },
    { key: 'definition-only', label: 'Definition Only', count: filterCounts['definition-only'] },
  ];

  const headerOverlayControls = (
    <div className="flex flex-wrap items-center gap-3">
      {filterChips.map((chip) => {
        const active = catalogFilter === chip.key;
        return (
          <button
            key={chip.key}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => setCatalogFilter(chip.key)}
            className={`inline-flex items-center gap-1 bg-transparent border-0 border-b px-1 py-1 font-sans text-[11px] uppercase tracking-[0.08em] transition-colors whitespace-nowrap cursor-pointer ${
              active
                ? 'border-white/80 text-white font-medium'
                : 'border-transparent text-white/55 hover:text-white/90'
            }`}
          >
            <span>{chip.label}</span>
            <span className="text-[10px] opacity-75">({chip.count})</span>
          </button>
        );
      })}
      <div className="relative">
        <Search className="w-3.5 h-3.5 text-white/40 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search capabilities..."
          aria-label="Search capabilities"
          className="h-7 w-48 sm:w-56 rounded-sm bg-white/[0.04] border border-white/[0.12] text-xs font-sans text-white/90 placeholder:text-white/40 pl-8 pr-7 backdrop-blur-[3px] focus:outline-none focus:border-white/30"
        />
        {query && (
          <div className="absolute right-0.5 top-1/2 -translate-y-1/2">
            <IconButton
              label="Clear Capability Search"
              variant="ghost"
              size="iconSm"
              themeSurface={false}
              onClick={() => setQuery('')}
            >
              <X className="w-3 h-3" />
            </IconButton>
          </div>
        )}
      </div>
    </div>
  );

  return (
    <div className="relative h-full w-full">
      <ConstellationTileGrid
        fullScreen
        overlayTopOffsetPx={overlayTopOffsetPx}
        ariaLabel="Capabilities Constellation Menu"
        canvasTitle="Capabilities"
        canvasSubtitle="Hover any star or leaf for endpoint counts · Double-click empty sky to add"
        canvasTestId="capabilities-constellation-canvas"
        headerActions={headerOverlayControls}
        activeDetailItemId={editingCapability?.id ?? null}
        onDetailItemChange={(id) => {
          if (!id) {
            setEditingCapability(null);
          } else {
            const match = capabilities.find((c) => c.id === id) || null;
            setEditingCapability(match);
          }
        }}
        emptyText={
          loading && capabilities.length === 0
            ? 'Loading capabilities...'
            : 'No capabilities match the active filter.'
        }
        onAdd={() => setCreating(true)}
        addLabel="New Capability"
        groups={(() => {
            const kindLabels: Record<CapabilityVisualKind, string> = {
              mcp: 'MCP Servers',
              api: 'APIs & Services',
              scripts: 'Scripts & Automation',
              repo: 'Repositories',
              skills: 'Skills & Guides',
              workflow: 'Workflows',
              general: 'General Capabilities',
            };
            const map = new Map<string, ConstellationMenuGroup>();
            for (const cap of filteredCapabilities) {
              const kind = inferCapabilityVisualKind(cap);
              const actionCount = getActionEndpoints(cap).length;
              let group = map.get(kind);
              if (!group) {
                group = {
                  id: `cap-${kind}`,
                  label: kindLabels[kind] || kind.toUpperCase(),
                  motif: kind === 'mcp' ? 'orbit' : kind === 'scripts' ? 'flow' : 'cluster',
                  tone:
                    kind === 'mcp'
                      ? 'primary'
                      : kind === 'api'
                        ? 'secondary'
                        : 'accent',
                  items: [],
                };
                map.set(kind, group);
              }
              group.items.push({
                id: cap.id,
                title: cap.name,
                shortLabel: shortConstellationLabel(cap.name, 14),
                subtitle: kindLabels[kind] || kind.toUpperCase(),
                description: cap.description || `${actionCount} action ${actionCount === 1 ? 'endpoint' : 'endpoints'} registered.`,
                statusLabel: cap.status === 'disabled' ? 'Disabled' : cap.status === 'deprecated' ? 'Deprecated' : undefined,
                meta: `${actionCount} ${actionCount === 1 ? 'endpoint' : 'endpoints'} · ${cap.slug}`,
                icon: (
                  <div className="w-7 h-7 flex items-center justify-center overflow-hidden">
                    <CapabilityTileGlyph cap={cap} iconPrefs={iconPrefs} />
                  </div>
                ),
                ariaLabel: `${cap.name}, ${actionCount} endpoints`,
                dataAttributes: { 'data-capability-tile': cap.slug },
                overlaySubtitle: `${kindLabels[kind] || kind.toUpperCase()} · ${actionCount} ${actionCount === 1 ? 'endpoint' : 'endpoints'}`,
                overlayWidthClass: 'w-[min(640px,calc(100vw-48px))]',
                overlayContent: (
                  <CapabilityDetailsModal
                    embedded
                    mode="edit"
                    initialCapability={cap}
                    onClose={() => setEditingCapability(null)}
                    onSaved={() => {
                      setEditingCapability(null);
                      void fetchCapabilities();
                    }}
                    onDeleted={() => {
                      setEditingCapability(null);
                      void fetchCapabilities();
                    }}
                  />
                ),
              });
            }
            const result = [...map.values()];
            if (result.length > 0) {
              result[0].onAdd = () => setCreating(true);
              result[0].addLabel = 'New Capability';
            }
            return result;
          })()}
        />

      {error && (
        <BaseTransparentWidget
          variant="notice"
          data-constellation-overlay="true"
          role="alert"
          className="fixed left-1/2 -translate-x-1/2 z-30 w-[min(780px,calc(100vw-32px))] px-4 py-2.5 flex items-center justify-between gap-3 text-xs text-[var(--atax-theme-text)]"
          style={{ top: `${overlayTopOffsetPx + 50}px` }}
        >
          <div className="flex items-start gap-2.5 min-w-0">
            <AlertTriangle className="w-4 h-4 text-[var(--atax-theme-accent)] shrink-0 mt-0.5" />
            <span className="font-mono break-words">{error}</span>
          </div>
          <Button
            variant="softAccent"
            size="iconSm"
            themeSurface={false}
            aria-label="Retry loading capabilities"
            title="Retry"
            onClick={() => void fetchCapabilities()}
            className="shrink-0"
          >
            <RefreshCw className="w-3.5 h-3.5" />
          </Button>
        </BaseTransparentWidget>
      )}

      {loading && capabilities.length === 0 && (
        <BaseTransparentWidget
          variant="notice"
          data-constellation-overlay="true"
          className="fixed left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 z-30 flex items-center gap-2.5 px-5 py-3 text-xs font-mono text-[var(--atax-theme-text)]"
        >
          <Loader2 className="w-4 h-4 animate-spin text-[var(--atax-theme-accent)]" />
          <span>Loading capabilities...</span>
        </BaseTransparentWidget>
      )}

      {!loading && filteredCapabilities.length === 0 && (query || catalogFilter !== 'all') && (
        <div
          data-constellation-overlay="true"
          className="fixed left-1/2 top-[56%] -translate-x-1/2 z-30 flex items-center gap-2"
        >
          <Button
            variant="secondary"
            size="sm"
            onClick={() => {
              setQuery('');
              setCatalogFilter('all');
            }}
            className="gap-1.5 backdrop-blur-md bg-[#070d1d]/70 border-white/15 font-mono text-xs uppercase"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            Reset Filters
          </Button>
        </div>
      )}

      {creating && (
        <div
          data-constellation-overlay="true"
          className="fixed inset-0 z-50 flex items-center justify-end p-5 pointer-events-none"
        >
          <BaseTransparentWidget
            variant="overlay"
            role="dialog"
            aria-label="New Capability"
            className="pointer-events-auto w-[min(640px,calc(100vw-40px))] max-h-[82vh] flex flex-col overflow-hidden"
          >
            <CapabilityDetailsModal
              embedded
              mode="create"
              onClose={() => setCreating(false)}
              onSaved={() => {
                setCreating(false);
                void fetchCapabilities();
              }}
            />
          </BaseTransparentWidget>
        </div>
      )}
    </div>
  );
}
