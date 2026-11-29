import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  BookOpen,
  Globe,
  Layers,
  Loader2,
  Plug,
  Search,
  Server,
  ShieldCheck,
  X,
} from 'lucide-react';
import type {
  CapabilitiesSubstrateResponse,
  CapabilityRecord,
  SkillRecord,
  SkillsSubstrateResponse,
} from '../types/substrate';
import { filterSkills } from '../utils/graphData';
import { IconButton } from './IconButton';

interface SkillCatalogViewProps {
  refreshTick?: number;
  onLoadingChange?: (loading: boolean) => void;
}

type CatalogSubTab = 'skills' | 'capabilities';

export function SkillCatalogView({ refreshTick = 0, onLoadingChange }: SkillCatalogViewProps) {
  const [subTab, setSubTab] = useState<CatalogSubTab>('skills');

  const [skills, setSkills] = useState<SkillRecord[]>([]);
  const [categories, setCategories] = useState<string[]>([]);
  const [loadingSkills, setLoadingSkills] = useState(true);
  const [skillsError, setSkillsError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<string>('All');

  const [capabilities, setCapabilities] = useState<CapabilityRecord[]>([]);
  const [loadingCaps, setLoadingCaps] = useState(true);
  const [capsError, setCapsError] = useState<string | null>(null);
  const [capQuery, setCapQuery] = useState('');

  const fetchSkills = useCallback(async (signal?: AbortSignal) => {
    setLoadingSkills(true);
    onLoadingChange?.(true);
    setSkillsError(null);
    try {
      const res = await fetch('/api/substrate/skills', { signal });
      const payload = (await res.json()) as Partial<SkillsSubstrateResponse> & { error?: string };
      if (!res.ok) {
        throw new Error(payload.error || `Failed to load skills (HTTP ${res.status})`);
      }
      const nextSkills = Array.isArray(payload.skills) ? payload.skills : [];
      const nextCats = Array.isArray(payload.categories)
        ? payload.categories
        : Array.from(new Set(nextSkills.map((s) => s.category))).sort();
      setSkills(nextSkills);
      setCategories(nextCats);
    } catch (err) {
      if ((err as { name?: string })?.name === 'AbortError') return;
      setSkillsError(err instanceof Error ? err.message : 'Unable to load skills catalog from Supabase.');
    } finally {
      if (!signal?.aborted) {
        setLoadingSkills(false);
        onLoadingChange?.(false);
      }
    }
  }, [onLoadingChange]);

  const fetchCapabilities = useCallback(async (signal?: AbortSignal) => {
    setLoadingCaps(true);
    setCapsError(null);
    try {
      const res = await fetch('/api/substrate/capabilities', { signal });
      const payload = (await res.json()) as Partial<CapabilitiesSubstrateResponse> & { error?: string };
      if (!res.ok) {
        throw new Error(payload.error || `Failed to load capabilities (HTTP ${res.status})`);
      }
      setCapabilities(Array.isArray(payload.capabilities) ? payload.capabilities : []);
    } catch (err) {
      if ((err as { name?: string })?.name === 'AbortError') return;
      setCapsError(err instanceof Error ? err.message : 'Unable to load capabilities registry from Supabase.');
    } finally {
      if (!signal?.aborted) {
        setLoadingCaps(false);
      }
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void fetchSkills(controller.signal);
    void fetchCapabilities(controller.signal);
    return () => controller.abort();
  }, [fetchSkills, fetchCapabilities, refreshTick]);

  const categoryOptions = useMemo(() => {
    return Array.from(new Set(categories.filter(Boolean))).sort();
  }, [categories]);

  const filteredSkills = useMemo(
    () => filterSkills(skills, query, category),
    [skills, query, category]
  );

  const filteredCapabilities = useMemo(() => {
    const q = capQuery.trim().toLowerCase();
    if (!q) return capabilities;
    return capabilities.filter((cap) => {
      if (
        cap.name.toLowerCase().includes(q) ||
        cap.slug.toLowerCase().includes(q) ||
        cap.description.toLowerCase().includes(q)
      ) {
        return true;
      }
      if (cap.skills.some((s) => s.name.toLowerCase().includes(q) || s.slug.toLowerCase().includes(q))) {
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
      return cap.mcpExports.some((ex) => ex.name.toLowerCase().includes(q) || ex.slug.toLowerCase().includes(q));
    });
  }, [capabilities, capQuery]);

  return (
    <div className="space-y-6">
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-b border-[#382821] pb-5">
        <div>
          <h2 className="font-display text-2xl font-bold tracking-tight text-[#F7F3EC]">
            {subTab === 'skills' ? 'Canonical Skill Catalog' : 'Capabilities, APIs & MCP Registry'}
          </h2>
          <p className="text-sm text-[#B9AA9D] mt-1">
            {subTab === 'skills'
              ? `Live skills registry and bound tool contracts from Supabase (${skills.length} total).`
              : `Registered capabilities with attached skills, API endpoints, external MCP servers, and MCP exports (${capabilities.length} total).`}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {subTab === 'skills' ? (
            <>
              <div className="relative">
                <Search className="w-4 h-4 text-[#8C7263] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="search"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Search skills or tools..."
                  aria-label="Search skills or tools"
                  className="w-64 bg-[#1D1411] border border-[#4A362D] text-sm text-[#F2EBE1] placeholder-[#7C695D] pl-9 pr-8 py-2 rounded-sm focus:outline-none focus:border-[#C83214]"
                />
                {query && (
                  <div className="absolute right-1 top-1/2 -translate-y-1/2">
                    <IconButton
                      label="Clear Search"
                      className="!w-7 !h-7 !border-transparent !bg-transparent hover:!bg-[#2C1F1A]"
                      onClick={() => setQuery('')}
                    >
                      <X className="w-3.5 h-3.5" />
                    </IconButton>
                  </div>
                )}
              </div>

              <div className="relative flex items-center">
                <Layers className="w-4 h-4 text-[#DF6B3B] absolute left-3 pointer-events-none" />
                <select
                  aria-label="Filter by skill category"
                  value={category}
                  onChange={(e) => setCategory(e.target.value)}
                  className="bg-[#1D1411] border border-[#4A362D] text-sm text-[#F2EBE1] pl-9 pr-8 py-2 rounded-sm focus:outline-none focus:border-[#C83214] cursor-pointer"
                >
                  <option value="All">All Categories ({skills.length})</option>
                  {categoryOptions.map((cat) => {
                    const count = skills.filter((s) => s.category === cat).length;
                    return (
                      <option key={cat} value={cat}>
                        {cat} ({count})
                      </option>
                    );
                  })}
                </select>
              </div>
            </>
          ) : (
            <div className="relative">
              <Search className="w-4 h-4 text-[#8C7263] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="search"
                value={capQuery}
                onChange={(e) => setCapQuery(e.target.value)}
                placeholder="Search capabilities, endpoints, MCP..."
                aria-label="Search capabilities, endpoints, or MCP servers"
                className="w-72 bg-[#1D1411] border border-[#4A362D] text-sm text-[#F2EBE1] placeholder-[#7C695D] pl-9 pr-8 py-2 rounded-sm focus:outline-none focus:border-[#C83214]"
              />
              {capQuery && (
                <div className="absolute right-1 top-1/2 -translate-y-1/2">
                  <IconButton
                    label="Clear Capability Search"
                    className="!w-7 !h-7 !border-transparent !bg-transparent hover:!bg-[#2C1F1A]"
                    onClick={() => setCapQuery('')}
                  >
                    <X className="w-3.5 h-3.5" />
                  </IconButton>
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      <div className="flex items-center gap-2 border-b border-[#382821] pb-2" role="tablist" aria-label="Catalog views">
        <button
          type="button"
          role="tab"
          aria-selected={subTab === 'skills'}
          onClick={() => setSubTab('skills')}
          className={`inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium rounded-sm border transition-colors ${
            subTab === 'skills'
              ? 'border-[#DF6B3B] bg-[#291711] text-[#F7F3EC]'
              : 'border-[#3F2E27] bg-[#1A110E] text-[#A89688] hover:text-[#F7F3EC]'
          }`}
        >
          <BookOpen className="w-3.5 h-3.5" />
          Skills &amp; Scripts ({skills.length})
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={subTab === 'capabilities'}
          onClick={() => setSubTab('capabilities')}
          className={`inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium rounded-sm border transition-colors ${
            subTab === 'capabilities'
              ? 'border-[#DF6B3B] bg-[#291711] text-[#F7F3EC]'
              : 'border-[#3F2E27] bg-[#1A110E] text-[#A89688] hover:text-[#F7F3EC]'
          }`}
        >
          <Plug className="w-3.5 h-3.5" />
          Capabilities (APIs &amp; MCP) ({capabilities.length})
        </button>
      </div>

      {subTab === 'skills' ? (
        <>
          {skillsError && (
            <div
              role="alert"
              className="border border-[#C83214] bg-[#241310] px-4 py-3 rounded-sm flex items-center justify-between gap-3 text-xs text-[#F7F3EC]"
            >
              <div className="flex items-start gap-2.5 min-w-0">
                <AlertTriangle className="w-4 h-4 text-[#E04819] shrink-0 mt-0.5" />
                <span className="font-mono break-words">{skillsError}</span>
              </div>
              <button
                type="button"
                onClick={() => void fetchSkills()}
                className="px-2.5 py-1 text-[11px] font-mono bg-[#C83214] hover:bg-[#E04819] text-[#F7F3EC] rounded-xs shrink-0 cursor-pointer"
              >
                Retry
              </button>
            </div>
          )}

          {loadingSkills && skills.length === 0 ? (
            <div className="border border-[#3B2A23] bg-[#1B120F] p-12 flex items-center justify-center gap-3 text-xs font-mono text-[#DFE4D8] rounded-sm">
              <Loader2 className="w-4 h-4 animate-spin text-[#E04819]" />
              <span>Loading skills catalog from Supabase ledger...</span>
            </div>
          ) : skills.length === 0 && !skillsError ? (
            <div className="border border-[#3B2A23] bg-[#1B120F] p-12 text-center space-y-2 rounded-sm">
              <div className="font-display text-base font-semibold text-[#F7F3EC]">
                No Skills Registered
              </div>
              <p className="text-xs text-[#B9AA9D]">
                The connected Supabase database currently has zero active skills in{' '}
                <span className="font-mono text-[#DFE4D8]">public.skills</span>.
              </p>
            </div>
          ) : filteredSkills.length === 0 ? (
            <div className="border border-[#3B2A23] bg-[#1B120F] p-12 text-center space-y-3 rounded-sm">
              <p className="text-sm text-[#CBBFB2]">
                No skills matched your current filter or search query.
              </p>
              <div className="flex justify-center">
                <IconButton
                  label="Reset Skill Filters"
                  variant="ivory"
                  onClick={() => {
                    setQuery('');
                    setCategory('All');
                  }}
                >
                  <X className="w-4 h-4" />
                </IconButton>
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
              {filteredSkills.map((skill) => (
                <article
                  key={skill.id}
                  className="bg-[#211613] border border-[#433129] hover:border-[#C83214] transition-colors p-5 rounded-sm flex flex-col justify-between gap-4"
                >
                  <div className="space-y-2">
                    <div className="flex items-center justify-between text-[11px] font-mono text-[#A89688]">
                      <span>
                        {skill.category} · v{skill.version}
                      </span>
                      <span
                        className={`uppercase ${
                          skill.status === 'active' ? 'text-[#6CC48E]' : 'text-[#E09F3E]'
                        }`}
                      >
                        {skill.status}
                      </span>
                    </div>

                    <h3 className="font-display text-lg font-semibold text-[#F7F3EC]">
                      {skill.name}
                    </h3>

                    <div className="font-mono text-xs text-[#DF6B3B] break-all">{skill.path}</div>

                    {skill.description && (
                      <p className="text-xs text-[#B9AA9D] leading-relaxed line-clamp-3">
                        {skill.description}
                      </p>
                    )}
                  </div>

                  <div className="pt-3 border-t border-[#382821] space-y-2">
                    <div className="text-[10px] font-mono uppercase tracking-wider text-[#9C8A7C]">
                      Bound Tools
                    </div>
                    {skill.tools.length === 0 ? (
                      <div className="font-mono text-[11px] text-[#7C695D]">No bound tools</div>
                    ) : (
                      <div className="flex flex-wrap gap-1.5 font-mono text-[11px]">
                        {skill.tools.map((tool) => (
                          <span
                            key={tool.slug}
                            className="bg-[#160F0D] border border-[#3F2E27] text-[#DFE4D8] px-2 py-0.5 rounded-xs"
                          >
                            {tool.slug} ({tool.type})
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                </article>
              ))}
            </div>
          )}
        </>
      ) : (
        <>
          {capsError && (
            <div
              role="alert"
              className="border border-[#C83214] bg-[#241310] px-4 py-3 rounded-sm flex items-center justify-between gap-3 text-xs text-[#F7F3EC]"
            >
              <div className="flex items-start gap-2.5 min-w-0">
                <AlertTriangle className="w-4 h-4 text-[#E04819] shrink-0 mt-0.5" />
                <span className="font-mono break-words">{capsError}</span>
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

          {loadingCaps && capabilities.length === 0 ? (
            <div className="border border-[#3B2A23] bg-[#1B120F] p-12 flex items-center justify-center gap-3 text-xs font-mono text-[#DFE4D8] rounded-sm">
              <Loader2 className="w-4 h-4 animate-spin text-[#E04819]" />
              <span>Loading capabilities, endpoints, and MCP servers from Supabase...</span>
            </div>
          ) : capabilities.length === 0 && !capsError ? (
            <div className="border border-[#3B2A23] bg-[#1B120F] p-12 text-center space-y-2 rounded-sm">
              <div className="font-display text-base font-semibold text-[#F7F3EC]">
                No Capabilities Registered
              </div>
              <p className="text-xs text-[#B9AA9D]">
                Use <span className="font-mono text-[#DFE4D8]">atax_capability_upsert</span>,{' '}
                <span className="font-mono text-[#DFE4D8]">atax_capability_endpoint_register</span>, or{' '}
                <span className="font-mono text-[#DFE4D8]">atax_capability_mcp_server_register</span> to register capabilities.
              </p>
            </div>
          ) : filteredCapabilities.length === 0 ? (
            <div className="border border-[#3B2A23] bg-[#1B120F] p-12 text-center space-y-3 rounded-sm">
              <p className="text-sm text-[#CBBFB2]">
                No capabilities matched your search query.
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
              {filteredCapabilities.map((cap) => (
                <article
                  key={cap.id}
                  data-capability-card={cap.slug}
                  className="bg-[#211613] border border-[#433129] hover:border-[#C83214] transition-colors p-5 rounded-sm flex flex-col gap-4"
                >
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2 text-[11px] font-mono text-[#A89688]">
                      <span className="text-[#DF6B3B]">{cap.slug}</span>
                      <span
                        className={`uppercase ${
                          cap.status === 'active' ? 'text-[#6CC48E]' : 'text-[#E09F3E]'
                        }`}
                      >
                        {cap.status}
                      </span>
                    </div>
                    <h3 className="font-display text-lg font-semibold text-[#F7F3EC]">
                      {cap.name}
                    </h3>
                    {cap.description && (
                      <p className="text-xs text-[#B9AA9D] leading-relaxed">
                        {cap.description}
                      </p>
                    )}
                  </div>

                  {/* Attached Skills */}
                  <div className="pt-3 border-t border-[#382821] space-y-1.5">
                    <div className="text-[10px] font-mono uppercase tracking-wider text-[#9C8A7C]">
                      Skills &amp; Scripts ({cap.skills.length})
                    </div>
                    {cap.skills.length === 0 ? (
                      <div className="font-mono text-[11px] text-[#7C695D]">No attached skills</div>
                    ) : (
                      <div className="flex flex-wrap gap-1.5 font-mono text-[11px]">
                        {cap.skills.map((s) => (
                          <span
                            key={`${cap.id}-skill-${s.skillId}`}
                            className="bg-[#160F0D] border border-[#3F2E27] text-[#DFE4D8] px-2 py-0.5 rounded-xs"
                          >
                            {s.slug} ({s.role})
                          </span>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* API Endpoints */}
                  <div className="pt-3 border-t border-[#382821] space-y-2">
                    <div className="flex items-center gap-1.5 text-[10px] font-mono uppercase tracking-wider text-[#9C8A7C]">
                      <Globe className="w-3 h-3 text-[#DF6B3B]" />
                      API Endpoints ({cap.endpoints.length})
                    </div>
                    {cap.endpoints.length === 0 ? (
                      <div className="font-mono text-[11px] text-[#7C695D]">No API endpoints registered</div>
                    ) : (
                      <div className="space-y-1.5">
                        {cap.endpoints.map((ep) => (
                          <div
                            key={ep.id}
                            className="bg-[#160F0D] border border-[#3F2E27] px-2.5 py-2 rounded-xs space-y-1 text-[11px]"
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
                            {ep.authReference && (
                              <div className="inline-flex items-center gap-1 font-mono text-[10px] text-[#8CD48C]">
                                <ShieldCheck className="w-3 h-3" />
                                auth: {ep.authReference}
                              </div>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* External MCP Servers */}
                  <div className="pt-3 border-t border-[#382821] space-y-2">
                    <div className="flex items-center gap-1.5 text-[10px] font-mono uppercase tracking-wider text-[#9C8A7C]">
                      <Server className="w-3 h-3 text-[#DF6B3B]" />
                      External MCP Servers ({cap.mcpServers.length})
                    </div>
                    {cap.mcpServers.length === 0 ? (
                      <div className="font-mono text-[11px] text-[#7C695D]">No external MCP servers registered</div>
                    ) : (
                      <div className="space-y-1.5">
                        {cap.mcpServers.map((srv) => (
                          <div
                            key={srv.id}
                            className="bg-[#160F0D] border border-[#3F2E27] px-2.5 py-2 rounded-xs space-y-1.5 text-[11px]"
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <span className="font-medium text-[#F7F3EC]">{srv.name}</span>
                              <span className="font-mono text-[10px] text-[#A89688]">
                                {srv.transport} · {srv.status}
                              </span>
                            </div>
                            <div className="font-mono text-[10px] text-[#A89688] break-all">
                              {srv.serverUri}
                            </div>
                            {srv.authReference && (
                              <div className="inline-flex items-center gap-1 font-mono text-[10px] text-[#8CD48C]">
                                <ShieldCheck className="w-3 h-3" />
                                auth: {srv.authReference}
                              </div>
                            )}
                            {srv.tools.length > 0 && (
                              <div className="flex flex-wrap gap-1 pt-1">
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
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}
