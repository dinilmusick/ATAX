import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  BookOpen,
  ChevronDown,
  ChevronRight,
  FolderGit2,
  Globe,
  Loader2,
  Search,
  Server,
  ShieldCheck,
  Terminal,
  X,
} from 'lucide-react';
import type {
  CapabilitiesSubstrateResponse,
  CapabilityRecord,
  CapabilityServiceRecord,
} from '../types/substrate';
import { IconButton } from './IconButton';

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
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [aspectFilter, setAspectFilter] = useState<AspectFilter>('all');
  const [expandedSkillKeys, setExpandedSkillKeys] = useState<Record<string, boolean>>({});

  const fetchCapabilities = useCallback(
    async (signal?: AbortSignal) => {
      setLoading(true);
      onLoadingChange?.(true);
      setError(null);
      try {
        const res = await fetch('/api/substrate/capabilities', { signal });
        const payload = (await res.json()) as Partial<CapabilitiesSubstrateResponse> & {
          error?: string;
        };
        if (!res.ok) {
          throw new Error(payload.error || `Failed to load capabilities (HTTP ${res.status})`);
        }
        setCapabilities(Array.isArray(payload.capabilities) ? payload.capabilities : []);
      } catch (err) {
        if ((err as { name?: string })?.name === 'AbortError') return;
        setError(
          err instanceof Error ? err.message : 'Unable to load capabilities registry from Supabase.'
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

  const toggleSkillText = (key: string) => {
    setExpandedSkillKeys((prev) => ({ ...prev, [key]: !prev[key] }));
  };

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
            svc.serviceType.toLowerCase().includes(q) ||
            (svc.provider || '').toLowerCase().includes(q) ||
            svc.linkedAccounts.some(
              (acc) =>
                acc.provider.toLowerCase().includes(q) || acc.alias.toLowerCase().includes(q)
            )
        )
      ) {
        return true;
      }
      if (
        cap.skills.some(
          (s) =>
            s.name.toLowerCase().includes(q) ||
            s.slug.toLowerCase().includes(q) ||
            (s.description || '').toLowerCase().includes(q)
        )
      ) {
        return true;
      }
      if (
        cap.scripts.some(
          (sc) =>
            sc.name.toLowerCase().includes(q) ||
            sc.path.toLowerCase().includes(q) ||
            (sc.language || '').toLowerCase().includes(q) ||
            (sc.runtime || '').toLowerCase().includes(q) ||
            (sc.targetEnvironments || []).some((env) => env.toLowerCase().includes(q)) ||
            sc.inputs.some((i) => i.toLowerCase().includes(q)) ||
            sc.outputs.some((o) => o.toLowerCase().includes(q))
        )
      ) {
        return true;
      }
      if (
        cap.repos.some(
          (r) =>
            r.repository.toLowerCase().includes(q) ||
            (r.originUrl || '').toLowerCase().includes(q) ||
            (r.branch || '').toLowerCase().includes(q) ||
            (r.operations || []).some(
              (op) => op.name.toLowerCase().includes(q) || op.slug.toLowerCase().includes(q)
            )
        )
      ) {
        return true;
      }
      if (
        cap.endpoints.some(
          (e) =>
            e.name.toLowerCase().includes(q) ||
            e.slug.toLowerCase().includes(q) ||
            e.urlTemplate.toLowerCase().includes(q)
        )
      ) {
        return true;
      }
      if (
        cap.mcpServers.some(
          (srv) =>
            srv.name.toLowerCase().includes(q) ||
            srv.slug.toLowerCase().includes(q) ||
            srv.serverUri.toLowerCase().includes(q) ||
            srv.tools.some((t) => t.toolName.toLowerCase().includes(q))
        )
      ) {
        return true;
      }
      return cap.mcpExports.some(
        (ex) => ex.name.toLowerCase().includes(q) || ex.slug.toLowerCase().includes(q)
      );
    });
  }, [capabilities, query, aspectFilter]);

  const filterChips: Array<{ key: AspectFilter; label: string; count: number }> = [
    { key: 'all', label: 'All Capabilities', count: aspectCounts.all },
    { key: 'skills', label: 'Skills', count: aspectCounts.skills },
    { key: 'services', label: 'Services', count: aspectCounts.services },
    { key: 'api', label: 'API Services', count: aspectCounts.api },
    { key: 'mcp', label: 'MCP Services', count: aspectCounts.mcp },
    { key: 'scripts', label: 'Code: Scripts', count: aspectCounts.scripts },
    { key: 'repos', label: 'Code: Repositories', count: aspectCounts.repos },
  ];

  return (
    <div className="space-y-6">
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-b border-[#382821] pb-5">
        <div>
          <h2 className="font-display text-2xl font-bold tracking-tight text-[#F7F3EC]">
            Capabilities → Skills, Services & Code
          </h2>
          <p className="text-sm text-[#B9AA9D] mt-1">
            Canonical capability registry organizing Skills, Services (API & MCP with linked
            Accounts), and Code (Scripts with Target Environments & Repositories with stored assets
            and callable operations) ({capabilities.length} total).
          </p>
        </div>

        <div className="relative">
          <Search className="w-4 h-4 text-[#8C7263] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search capabilities, skills, services, scripts, repos..."
            aria-label="Search capabilities"
            className="w-72 sm:w-80 bg-[#1D1411] border border-[#4A362D] text-sm text-[#F2EBE1] placeholder-[#7C695D] pl-9 pr-8 py-2 rounded-sm focus:outline-none focus:border-[#C83214]"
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
      </div>

      {/* Aspect Filter Strip */}
      <div className="flex flex-wrap items-center gap-2" role="tablist" aria-label="Capability aspect filters">
        {filterChips.map((chip) => (
          <button
            key={chip.key}
            type="button"
            role="tab"
            aria-selected={aspectFilter === chip.key}
            onClick={() => setAspectFilter(chip.key)}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-mono rounded-sm border transition-colors cursor-pointer ${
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
            onClick={() => void fetchCapabilities()}
            className="px-2.5 py-1 text-[11px] font-mono bg-[#C83214] hover:bg-[#E04819] text-[#F7F3EC] rounded-xs shrink-0 cursor-pointer"
          >
            Retry
          </button>
        </div>
      )}

      {loading && capabilities.length === 0 ? (
        <div className="border border-[#3B2A23] bg-[#1B120F] p-12 flex items-center justify-center gap-3 text-xs font-mono text-[#DFE4D8] rounded-sm">
          <Loader2 className="w-4 h-4 animate-spin text-[#E04819]" />
          <span>Loading unified capabilities from Supabase...</span>
        </div>
      ) : capabilities.length === 0 && !error ? (
        <div className="border border-[#3B2A23] bg-[#1B120F] p-12 text-center space-y-2 rounded-sm">
          <div className="font-display text-base font-semibold text-[#F7F3EC]">
            No Capabilities Registered
          </div>
          <p className="text-xs text-[#B9AA9D]">
            Use <span className="font-mono text-[#DFE4D8]">atax_capability_upsert</span>,{' '}
            <span className="font-mono text-[#DFE4D8]">atax_capability_service_register</span>,{' '}
            <span className="font-mono text-[#DFE4D8]">atax_capability_script_register</span>, or{' '}
            <span className="font-mono text-[#DFE4D8]">atax_capability_repository_register</span> to
            register capabilities.
          </p>
        </div>
      ) : filteredCapabilities.length === 0 ? (
        <div className="border border-[#3B2A23] bg-[#1B120F] p-12 text-center space-y-3 rounded-sm">
          <p className="text-sm text-[#CBBFB2]">
            No capabilities matched your current filter or search query.
          </p>
          <div className="flex justify-center">
            <IconButton
              label="Reset Capability Filters"
              variant="ivory"
              onClick={() => {
                setQuery('');
                setAspectFilter('all');
              }}
            >
              <X className="w-4 h-4" />
            </IconButton>
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          {filteredCapabilities.map((cap) => {
            const unifiedServices = resolveUnifiedServices(cap);
            return (
              <article
                key={cap.id}
                data-capability-card={cap.slug}
                className="bg-[#211613] border border-[#433129] hover:border-[#C83214] transition-colors p-5 rounded-sm flex flex-col gap-4"
              >
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2 text-[11px] font-mono text-[#A89688]">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="text-[#DF6B3B] truncate">{cap.slug}</span>
                      {cap.isSkillBacked && (
                        <span className="px-1.5 py-0.5 text-[10px] bg-[#1D1426] border border-[#5B3D7A] text-[#D8B4FE] rounded-xs">
                          skill-backed
                        </span>
                      )}
                    </div>
                    <span
                      className={`uppercase shrink-0 ${
                        cap.status === 'active' ? 'text-[#6CC48E]' : 'text-[#E09F3E]'
                      }`}
                    >
                      {cap.status}
                    </span>
                  </div>
                  <h3 className="font-display text-lg font-semibold text-[#F7F3EC]">{cap.name}</h3>
                  {cap.description && (
                    <p className="text-xs text-[#B9AA9D] leading-relaxed">{cap.description}</p>
                  )}
                </div>

                {/* 1. Skills (Instructions & Guidance) */}
                <div className="pt-3 border-t border-[#382821] space-y-2">
                  <div className="flex items-center gap-1.5 text-[10px] font-mono uppercase tracking-wider text-[#9C8A7C]">
                    <BookOpen className="w-3 h-3 text-[#C084FC]" />
                    Skills ({cap.skills.length})
                  </div>
                  {cap.skills.length === 0 ? (
                    <div className="font-mono text-[11px] text-[#7C695D]">No attached skills</div>
                  ) : (
                    <div className="space-y-1.5">
                      {cap.skills.map((s) => {
                        const expandKey = `${cap.id}-skill-${s.skillId}`;
                        const isExpanded = Boolean(expandedSkillKeys[expandKey]);
                        return (
                          <div
                            key={expandKey}
                            className="bg-[#160F0D] border border-[#3F2E27] px-2.5 py-1.5 rounded-xs text-[11px] space-y-1"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-mono text-[#DFE4D8] truncate">
                                {s.name || s.slug}{' '}
                                <span className="text-[#8C7263]">({s.role})</span>
                              </span>
                              {s.instructions && (
                                <button
                                  type="button"
                                  onClick={() => toggleSkillText(expandKey)}
                                  className="inline-flex items-center gap-1 text-[10px] font-mono text-[#C084FC] hover:text-[#E9D5FF] shrink-0 cursor-pointer"
                                >
                                  {isExpanded ? (
                                    <>
                                      <ChevronDown className="w-3 h-3" />
                                      Hide text
                                    </>
                                  ) : (
                                    <>
                                      <ChevronRight className="w-3 h-3" />
                                      Skill text
                                    </>
                                  )}
                                </button>
                              )}
                            </div>
                            {isExpanded && s.instructions && (
                              <pre className="whitespace-pre-wrap font-mono text-[10px] text-[#CBBFB2] bg-[#120C0A] border border-[#32241E] p-2 rounded-xs max-h-48 overflow-y-auto">
                                {s.instructions}
                              </pre>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>

                {/* 2. Services (API & MCP) */}
                <div className="pt-3 border-t border-[#382821] space-y-2.5">
                  <div className="flex items-center gap-1.5 text-[10px] font-mono uppercase tracking-wider text-[#9C8A7C]">
                    <Globe className="w-3 h-3 text-[#DF6B3B]" />
                    Services — API & MCP ({unifiedServices.length})
                  </div>

                  {unifiedServices.length === 0 ? (
                    <div className="font-mono text-[11px] text-[#7C695D]">
                      No API or MCP services registered
                    </div>
                  ) : (
                    <div className="space-y-1.5">
                      {unifiedServices.map((svc) => (
                        <div
                          key={svc.id}
                          className="bg-[#160F0D] border border-[#3F2E27] px-2.5 py-2 rounded-xs space-y-1 text-[11px]"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center gap-2 min-w-0">
                              <span
                                className={`font-mono font-semibold px-1.5 py-0.5 rounded-xs border text-[10px] uppercase ${
                                  svc.serviceType === 'mcp'
                                    ? 'bg-[#112A1D] border-[#2EAD68]/50 text-[#6EE7A8]'
                                    : 'bg-[#291711] border-[#5A4439] text-[#DF6B3B]'
                                }`}
                              >
                                {svc.serviceType}
                              </span>
                              <span className="font-medium text-[#F7F3EC] truncate">{svc.name}</span>
                            </div>
                            <div className="flex items-center gap-1.5 font-mono text-[10px] text-[#A89688]">
                              {svc.provider && <span>{svc.provider}</span>}
                              {svc.transport && <span>· {svc.transport}</span>}
                              {typeof svc.operationsCount === 'number' && svc.operationsCount > 0 && (
                                <span>· {svc.operationsCount} ops</span>
                              )}
                            </div>
                          </div>
                          {svc.baseUri && (
                            <div className="font-mono text-[10px] text-[#8C7263] break-all">
                              {svc.baseUri}
                            </div>
                          )}
                          <div className="flex flex-wrap items-center gap-2 pt-0.5">
                            {svc.authReference && (
                              <span className="inline-flex items-center gap-1 font-mono text-[10px] text-[#8CD48C]">
                                <ShieldCheck className="w-3 h-3" />
                                auth: {svc.authReference}
                              </span>
                            )}
                            {svc.linkedAccounts.map((acc, idx) => (
                              <span
                                key={`${svc.id}-acc-${idx}`}
                                className="font-mono text-[10px] px-1.5 py-0.5 bg-[#1D1411] border border-[#382821] text-[#D8CFC2] rounded-xs"
                              >
                                account: {acc.provider}:{acc.alias}
                              </span>
                            ))}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}

                  {/* Endpoint & MCP Tool Details */}
                  {cap.endpoints.length > 0 && (
                    <div className="space-y-1.5 pt-1">
                      <div className="text-[10px] font-mono text-[#8C7263]">
                        API Endpoints ({cap.endpoints.length})
                      </div>
                      {cap.endpoints.map((ep) => (
                        <div
                          key={ep.id}
                          className="bg-[#140E0C] border border-[#32241E] px-2.5 py-1.5 rounded-xs space-y-1 text-[11px]"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center gap-2 min-w-0">
                              <span className="font-mono font-semibold px-1.5 py-0.5 bg-[#291711] border border-[#5A4439] text-[#DF6B3B] rounded-xs">
                                {ep.method}
                              </span>
                              <span className="font-medium text-[#F7F3EC] truncate">{ep.name}</span>
                            </div>
                            <div className="flex items-center gap-1.5 font-mono text-[10px]">
                              <span className="text-[#A89688]">{ep.sideEffect}</span>
                              {ep.mcpExposed && (
                                <span className="px-1.5 py-0.5 bg-[#112A1D] border border-[#2EAD68]/50 text-[#6EE7A8] rounded-xs">
                                  MCP
                                </span>
                              )}
                              {ep.confirmationRequired && (
                                <span className="px-1.5 py-0.5 bg-[#2E1315] border border-[#DC2626]/50 text-[#FCA5A5] rounded-xs">
                                  confirm
                                </span>
                              )}
                            </div>
                          </div>
                          <div className="font-mono text-[10px] text-[#A89688] break-all">
                            {ep.urlTemplate}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}

                  {cap.mcpServers.length > 0 && (
                    <div className="space-y-1.5 pt-1">
                      <div className="flex items-center gap-1 text-[10px] font-mono text-[#8C7263]">
                        <Server className="w-3 h-3 text-[#10B981]" />
                        MCP Server Tools ({cap.mcpServers.length})
                      </div>
                      {cap.mcpServers.map((srv) => (
                        <div
                          key={srv.id}
                          className="bg-[#140E0C] border border-[#32241E] px-2.5 py-1.5 rounded-xs space-y-1 text-[11px]"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="font-medium text-[#F7F3EC]">{srv.name}</span>
                            <span className="font-mono text-[10px] text-[#A89688]">
                              {srv.transport} · {srv.status}
                            </span>
                          </div>
                          {srv.tools.length > 0 && (
                            <div className="flex flex-wrap gap-1 pt-0.5">
                              {srv.tools.map((t) => (
                                <span
                                  key={`${srv.id}-${t.toolName}`}
                                  title={t.description}
                                  className="font-mono text-[10px] px-1.5 py-0.5 bg-[#1D1411] border border-[#382821] text-[#D8CFC2] rounded-xs"
                                >
                                  {t.toolName}
                                </span>
                              ))}
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* 3. Code — Scripts & Repositories */}
                <div className="pt-3 border-t border-[#382821] space-y-2.5">
                  <div className="flex items-center gap-1.5 text-[10px] font-mono uppercase tracking-wider text-[#9C8A7C]">
                    <Terminal className="w-3 h-3 text-[#38BDF8]" />
                    Code — Scripts ({cap.scripts.length}) & Repositories ({cap.repos.length})
                  </div>

                  {cap.scripts.length === 0 ? (
                    <div className="font-mono text-[11px] text-[#7C695D]">No executable scripts</div>
                  ) : (
                    <div className="space-y-1.5">
                      {cap.scripts.map((sc) => (
                        <div
                          key={sc.id}
                          className="bg-[#160F0D] border border-[#3F2E27] px-2.5 py-1.5 rounded-xs text-[11px] space-y-1"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-mono text-[#F7F3EC] truncate">{sc.name}</span>
                            <div className="flex items-center gap-1.5 shrink-0 font-mono text-[10px]">
                              {(sc.runtime || sc.language) && (
                                <span className="px-1.5 py-0.5 bg-[#0F212B] border border-[#2B5D7A] text-[#7DD3FC] rounded-xs">
                                  {sc.runtime || sc.language}
                                  {sc.runtimeVersion ? ` ${sc.runtimeVersion}` : ''}
                                </span>
                              )}
                              <span className="text-[#38BDF8]">{sc.assetType}</span>
                            </div>
                          </div>
                          <div className="font-mono text-[10px] text-[#8C7263] truncate">
                            {sc.path}
                          </div>
                          {sc.targetEnvironments && sc.targetEnvironments.length > 0 && (
                            <div className="flex flex-wrap items-center gap-1 font-mono text-[10px] pt-0.5">
                              <span className="text-[#9C8A7C]">targets:</span>
                              <span className="text-[#FCD34D]">
                                {sc.targetEnvironments.join(' → ')}
                              </span>
                              {sc.selectedEnvironment && (
                                <span className="px-1.5 py-0.5 bg-[#112A1D] border border-[#2EAD68]/50 text-[#6EE7A8] rounded-xs">
                                  selected: {sc.selectedEnvironment}
                                </span>
                              )}
                            </div>
                          )}
                          {sc.dependencies && sc.dependencies.length > 0 && (
                            <div className="font-mono text-[10px] text-[#B9AA9D]">
                              deps: {sc.dependencies.join(', ')}
                            </div>
                          )}
                          {(sc.inputs.length > 0 || sc.outputs.length > 0) && (
                            <div className="flex flex-wrap gap-2 font-mono text-[10px] pt-0.5">
                              {sc.inputs.length > 0 && (
                                <span className="text-[#93C5FD]">
                                  in: {sc.inputs.join(', ')}
                                </span>
                              )}
                              {sc.outputs.length > 0 && (
                                <span className="text-[#6EE7B7]">
                                  out: {sc.outputs.join(', ')}
                                </span>
                              )}
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  )}

                  {cap.repos.length > 0 && (
                    <div className="space-y-1.5 pt-1">
                      <div className="flex items-center gap-1.5 text-[10px] font-mono text-[#9C8A7C]">
                        <FolderGit2 className="w-3 h-3 text-[#F59E0B]" />
                        Repositories ({cap.repos.length})
                      </div>
                      <div className="space-y-1.5">
                        {cap.repos.map((r, idx) => (
                          <div
                            key={`${cap.id}-repo-${r.id || idx}`}
                            className="bg-[#160F0D] border border-[#3F2E27] px-2.5 py-1.5 rounded-xs text-[11px] space-y-1"
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2 font-mono">
                              <span className="text-[#FDE68A]">
                                {r.repository}
                                {r.branch ? `@${r.branch}` : ''}
                              </span>
                              <div className="flex items-center gap-1.5 text-[10px]">
                                {r.syncStatus && (
                                  <span className="px-1.5 py-0.5 bg-[#1D1411] border border-[#382821] text-[#D8CFC2] rounded-xs">
                                    {r.syncStatus}
                                  </span>
                                )}
                                {r.sourceAssetRef ? (
                                  <span className="px-1.5 py-0.5 bg-[#112A1D] border border-[#2EAD68]/50 text-[#6EE7A8] rounded-xs">
                                    asset stored
                                  </span>
                                ) : (
                                  <span className="text-[#8C7263]">metadata only</span>
                                )}
                              </div>
                            </div>
                            {(r.originUrl || r.revision) && (
                              <div className="font-mono text-[10px] text-[#8C7263] break-all">
                                {r.originUrl || r.repository}
                                {r.revision ? ` · rev ${r.revision.slice(0, 12)}` : ''}
                              </div>
                            )}
                            {r.targetEnvironments && r.targetEnvironments.length > 0 && (
                              <div className="font-mono text-[10px] text-[#FCD34D]">
                                envs: {r.targetEnvironments.join(' → ')}
                              </div>
                            )}
                            {r.operations && r.operations.length > 0 && (
                              <div className="flex flex-wrap gap-1 pt-0.5">
                                {r.operations.map((op) => (
                                  <span
                                    key={op.id}
                                    title={op.description || op.entrypoint || op.slug}
                                    className="font-mono text-[10px] px-1.5 py-0.5 bg-[#1D1411] border border-[#4A362D] text-[#DFE4D8] rounded-xs"
                                  >
                                    fn: {op.slug}
                                  </span>
                                ))}
                              </div>
                            )}
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>

                {/* MCP Exports */}
                {cap.mcpExports.length > 0 && (
                  <div className="pt-3 border-t border-[#382821] space-y-1.5">
                    <div className="text-[10px] font-mono uppercase tracking-wider text-[#9C8A7C]">
                      MCP Exports ({cap.mcpExports.length})
                    </div>
                    <div className="flex flex-wrap gap-1.5 font-mono text-[11px]">
                      {cap.mcpExports.map((ex) => (
                        <span
                          key={ex.id}
                          className="bg-[#160F0D] border border-[#3F2E27] text-[#DFE4D8] px-2 py-0.5 rounded-xs"
                        >
                          {ex.slug} ({ex.transport} · {ex.enabled ? 'enabled' : 'disabled'})
                        </span>
                      ))}
                    </div>
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
