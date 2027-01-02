import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Check, Gauge, RefreshCw, Save, X } from 'lucide-react';
import type { IntelligenceModelsSubstrateResponse, IntelligenceRouterModelRecord } from '../types/substrate';
import { ConstellationTileGrid, type ConstellationMenuGroup } from './ConstellationTileGrid';
import { matchServiceBrandFromText, ServiceBrandIcon } from './ServiceBrandIcon';
import { Button } from './ui/Button';
import { Surface } from './ui/Surface';
import { shortConstellationLabel } from '../utils/constellationLayout';
import {
  normalizeIntelligenceModelsResponse,
  resolveProviderProbeCount,
} from '../utils/constellationData';

type IntelligenceDimension = 'reasoning' | 'planning' | 'tool_use' | 'context' | 'execution';
const DIMENSIONS: Array<{ key:IntelligenceDimension; label:string; short:string }> = [
  {key:'reasoning',label:'Reasoning',short:'R'},
  {key:'planning',label:'Planning',short:'P'},
  {key:'tool_use',label:'Tool use',short:'T'},
  {key:'context',label:'Context',short:'C'},
  {key:'execution',label:'Execution',short:'E'},
];

interface IntelligenceRouterViewProps {
  refreshTick: number;
  onLoadingChange?: (loading: boolean) => void;
  overlayTopOffsetPx?: number;
}

function modelTileId(model: IntelligenceRouterModelRecord) {
  return model.canonicalModelId || model.modelId;
}

function IntelligenceTileIcon({ model }: { model: IntelligenceRouterModelRecord }) {
  const brandId =
    matchServiceBrandFromText(model.displayName) ||
    matchServiceBrandFromText(model.providerId) ||
    matchServiceBrandFromText(model.modelId);
  if (brandId) {
    return (
      <ServiceBrandIcon
        providerId={brandId}
        className="w-6 h-6 shrink-0 text-[var(--atax-theme-node-text)]"
      />
    );
  }
  return <Gauge className="w-6 h-6 shrink-0 text-[var(--atax-theme-accent)]" />;
}

function Dial({ label, value, onChange }: { label:string; value:number; onChange:(v:number)=>void }) {
  const angle = -135 + (270 * value) / 100;
  const updateFromPointer = (clientX: number, clientY: number, rect: DOMRect) => {
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    let deg = (Math.atan2(clientY - cy, clientX - cx) * 180) / Math.PI + 90;
    if (deg > 180) deg -= 360;
    const clamped = Math.max(-135, Math.min(135, deg));
    onChange(Math.round(((clamped + 135) / 270) * 100));
  };
  return (
    <div className="flex min-w-[76px] flex-col items-center gap-1.5">
      <div
        className="relative h-16 w-16 cursor-pointer select-none rounded-full border border-[var(--atax-theme-node-border)]"
        style={{ background: `conic-gradient(from 225deg, var(--atax-theme-accent) 0deg ${value * 2.7}deg, var(--atax-theme-canvas) ${value * 2.7}deg 270deg, var(--atax-theme-canvas) 270deg)` }}
        aria-label={`${label}: ${value}`}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          updateFromPointer(e.clientX, e.clientY, e.currentTarget.getBoundingClientRect());
        }}
        onPointerMove={(e) => {
          if (e.buttons === 1) {
            updateFromPointer(e.clientX, e.clientY, e.currentTarget.getBoundingClientRect());
          }
        }}
      >
        <div className="absolute inset-[7px] rounded-full bg-[var(--atax-theme-canvas-panel)] border border-[var(--atax-theme-node-border)] pointer-events-none" />
        <div
          className="absolute left-1/2 top-1/2 h-6 w-px origin-bottom bg-[var(--atax-theme-node-text)] pointer-events-none"
          style={{ transform: `translate(-50%, -100%) rotate(${angle}deg)` }}
        />
        <div className="absolute inset-0 flex items-center justify-center font-mono text-[11px] font-bold text-[var(--atax-theme-node-text)] pointer-events-none">{Math.round(value)}</div>
      </div>
      <span className="text-[10px] uppercase tracking-wider text-[var(--atax-theme-text-muted)]">{label}</span>
      <input
        className="w-16 accent-[var(--atax-theme-accent)]"
        type="range"
        min={0}
        max={100}
        value={value}
        onChange={(e)=>onChange(Number(e.target.value))}
        aria-label={label}
      />
    </div>
  );
}

function fingerprint(model: IntelligenceRouterModelRecord) {
  return DIMENSIONS.map(d => `${d.short} ${Math.round(Number(model.dimensions?.[d.key] ?? 0))}`).join(' · ');
}

export function IntelligenceRouterView({ refreshTick, onLoadingChange, overlayTopOffsetPx = 114 }: IntelligenceRouterViewProps) {
  const [data,setData] = useState<IntelligenceModelsSubstrateResponse|null>(null);
  const [error,setError] = useState<string|null>(null);
  const [selected,setSelected] = useState<IntelligenceRouterModelRecord|null>(null);
  const [draft,setDraft] = useState<Record<IntelligenceDimension,number>>({
    reasoning:0,planning:0,tool_use:0,context:0,execution:0,
  });
  const [tags,setTags] = useState<string[]>([]);
  const [tagInput,setTagInput] = useState('');
  const [saving,setSaving] = useState(false);
  const [refreshing,setRefreshing] = useState(false);
  const [testingReadiness,setTestingReadiness] = useState(false);
  const [readinessFilter,setReadinessFilter] = useState<'all'|'ready'|'unavailable'>('all');
  const [notice,setNotice] = useState<string|null>(null);
  const [tileOrder,setTileOrder] = useState<string[]>([]);
  const [selectedTileId,setSelectedTileId] = useState<string | null>(null);

  const loadModels = useCallback(async(): Promise<IntelligenceModelsSubstrateResponse | null> =>{
    onLoadingChange?.(true);
    try {
      const res=await fetch('/api/substrate/intelligence-models',{cache:'no-store'});
      const body=await res.json().catch(()=>null);
      if(!res.ok) throw new Error(body?.error || `HTTP ${res.status}`);
      const normalized = normalizeIntelligenceModelsResponse(body);
      if(!normalized.valid) throw new Error(normalized.error || 'Unable to parse intelligence models payload.');
      const parsed: IntelligenceModelsSubstrateResponse = {
        models: normalized.models,
        notWorkingAccounts: normalized.notWorkingAccounts,
        fetchedAt: normalized.fetchedAt,
      };
      setData(parsed);
      setError(null);
      return parsed;
    } catch(e) {
      setError(e instanceof Error ? e.message : 'Unable to load intelligence models.');
      return null;
    } finally { onLoadingChange?.(false); }
  },[onLoadingChange]);

  useEffect(()=>{ void loadModels(); },[loadModels,refreshTick]);

  const models=data?.models ?? [];
  const notWorkingAccounts=data?.notWorkingAccounts ?? [];
  const readyCount=useMemo(()=>models.filter(m=>m.readinessStatus==='ready').length,[models]);
  const unavailableCount=useMemo(()=>models.filter(m=>m.readinessStatus==='unavailable').length,[models]);
  const orderedModels=useMemo(()=>{
    const filtered=readinessFilter==='all'
      ? models
      : models.filter(m=>m.readinessStatus===readinessFilter);
    if(!tileOrder.length) return filtered;
    const rank=new Map(tileOrder.map((id,i)=>[id,i]));
    return [...filtered].sort((a,b)=>(rank.get(modelTileId(a)) ?? 99999)-(rank.get(modelTileId(b)) ?? 99999));
  },[models,tileOrder,readinessFilter]);

  const openModel=(model:IntelligenceRouterModelRecord)=>{
    setSelected(model);
    setDraft({
      reasoning:Number(model.dimensions?.reasoning ?? 0),
      planning:Number(model.dimensions?.planning ?? 0),
      tool_use:Number(model.dimensions?.tool_use ?? 0),
      context:Number(model.dimensions?.context ?? 0),
      execution:Number(model.dimensions?.execution ?? 0),
    });
    setTags(model.domainTags ?? []);
    setTagInput('');
    setNotice(null);
  };

  const addTag=()=>{
    const tag=tagInput.trim().toLowerCase();
    if(tag && !tags.includes(tag)) setTags(prev=>[...prev,tag]);
    setTagInput('');
  };

  const save=async()=>{
    if(!selected) return;
    setSaving(true); setError(null); setNotice(null);
    try {
      const modelIds=(selected.providers?.length ? selected.providers.map(p=>p.modelId) : [selected.modelId]);
      const res=await fetch('/api/substrate/intelligence-models/profile',{
        method:'POST',
        headers:{'content-type':'application/json'},
        body:JSON.stringify({modelIds,dimensions:draft,domainTags:tags,enabled:selected.enabled}),
      });
      const body=await res.json().catch(()=>null);
      if(!res.ok) throw new Error(body?.error || `HTTP ${res.status}`);
      setNotice(`Saved profile for ${selected.displayName} across ${modelIds.length} provider variant(s).`);
      const latestData = await loadModels();
      const refreshed=(latestData?.models ?? []).find(m=>modelTileId(m)===modelTileId(selected));
      if(refreshed) openModel(refreshed);
    } catch(e) {
      setError(e instanceof Error ? e.message : 'Unable to save intelligence profile.');
    } finally { setSaving(false); }
  };

  const refreshCatalog=async()=>{
    setRefreshing(true); setError(null); setNotice(null);
    try {
      const res=await fetch('/api/substrate/intelligence-models/refresh',{method:'POST'});
      const body=await res.json().catch(()=>null);
      if(!res.ok) throw new Error(body?.error || `HTTP ${res.status}`);
      setNotice(`Live provider probe synchronized ${body?.modelsSeen ?? 0} model records across ${resolveProviderProbeCount(body?.providersProbed)} provider(s).`);
      await loadModels();
    } catch(e) {
      setError(e instanceof Error ? e.message : 'Unable to refresh live provider models.');
    } finally { setRefreshing(false); }
  };

  const runReadinessTest=async(opts:{ retestOnlyNotWorking?: boolean } = {})=>{
    setTestingReadiness(true); setError(null); setNotice(null);
    try {
      const res=await fetch('/api/substrate/intelligence-models/readiness-test',{
        method:'POST',
        headers:{'content-type':'application/json'},
        body:JSON.stringify(opts),
      });
      const body=await res.json().catch(()=>null);
      if(!res.ok) throw new Error(body?.error || `HTTP ${res.status}`);
      const notWorkingCount = Array.isArray(body?.notWorkingAccounts) ? body.notWorkingAccounts.length : 0;
      setNotice(
        `Readiness test complete: ${body?.readyCount ?? 0} ready, ${body?.unavailableCount ?? 0} unavailable` +
        (notWorkingCount > 0 ? ` (${notWorkingCount} key(s) tagged not_working).` : ' (all tested keys working).')
      );
      await loadModels();
    } catch(e) {
      setError(e instanceof Error ? e.message : 'Unable to run model readiness test.');
    } finally { setTestingReadiness(false); }
  };

  return (
    <div className="relative h-full w-full">
      <ConstellationTileGrid
        fullScreen
        overlayTopOffsetPx={overlayTopOffsetPx}
        ariaLabel="Indra Constellation Menu"
        canvasTitle="Indra"
        canvasSubtitle="Click to center · Double-click to tune 5D routing dials"
        canvasTestId="intelligence-constellation-canvas"
        selectedItemId={selectedTileId}
        onSelectItem={(id) => setSelectedTileId(id)}
        onReorder={setTileOrder}
        emptyText="No models match the active readiness filter."
        floatingNotices={
          (notWorkingAccounts.length > 0 || error || notice) ? (
            <div className="flex flex-col gap-2">
              {notWorkingAccounts.length > 0 && (
                <div
                  role="alert"
                  data-base-transparent-widget="true"
                  className="px-3.5 py-2.5 text-xs text-amber-200 backdrop-blur-[4px] flex flex-col gap-2"
                  style={{ backgroundColor: 'rgba(120, 53, 15, 0.28)', outline: '1px solid rgba(251, 191, 36, 0.26)' }}
                >
                  <div className="flex items-start gap-2">
                    <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                    <span>
                      <strong>{notWorkingAccounts.length} key(s) tagged not_working</strong>:{' '}
                      {notWorkingAccounts.map((a) => `${a.provider}:${a.alias}`).join(', ')}
                    </span>
                  </div>
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => void runReadinessTest({ retestOnlyNotWorking: true })}
                    disabled={testingReadiness}
                  >
                    {testingReadiness ? 'Retesting…' : 'Retest failed keys'}
                  </Button>
                </div>
              )}
              {error && (
                <div
                  role="alert"
                  data-base-transparent-widget="true"
                  className="px-3.5 py-2 text-xs text-rose-200 backdrop-blur-[4px] flex items-center gap-2"
                  style={{ backgroundColor: 'rgba(136, 19, 55, 0.28)', outline: '1px solid rgba(251, 113, 133, 0.25)' }}
                >
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                  <span>{error}</span>
                </div>
              )}
              {notice && (
                <div
                  role="status"
                  data-base-transparent-widget="true"
                  className="px-3.5 py-2 text-xs text-emerald-200 backdrop-blur-[4px] flex items-center gap-2"
                  style={{ backgroundColor: 'rgba(6, 78, 59, 0.26)', outline: '1px solid rgba(52, 211, 153, 0.24)' }}
                >
                  <Check className="w-3.5 h-3.5 shrink-0" />
                  <span>{notice}</span>
                </div>
              )}
            </div>
          ) : null
        }
        headerActions={
          <div className="flex flex-wrap items-center gap-3">
            {(['all','ready','unavailable'] as const).map(tab => {
              const active = readinessFilter === tab;
              return (
                <button
                  key={tab}
                  type="button"
                  onClick={() => setReadinessFilter(tab)}
                  className={`bg-transparent border-0 border-b px-1 py-1 font-sans text-[11px] uppercase tracking-[0.08em] transition-colors whitespace-nowrap cursor-pointer ${
                    active
                      ? 'border-white/80 text-white font-medium'
                      : 'border-transparent text-white/55 hover:text-white/90'
                  }`}
                >
                  {tab === 'all' ? `All (${models.length})` : tab === 'ready' ? `Ready (${readyCount})` : `Unavailable (${unavailableCount})`}
                </button>
              );
            })}
            <button
              type="button"
              onClick={() => void runReadinessTest()}
              disabled={testingReadiness || refreshing}
              className="inline-flex items-center gap-1.5 bg-transparent border-0 px-1 py-1 font-sans text-[11px] uppercase tracking-[0.08em] text-white/65 hover:text-white transition-colors whitespace-nowrap cursor-pointer disabled:opacity-40"
            >
              <Check className={`w-3.5 h-3.5 ${testingReadiness ? 'animate-pulse' : ''}`} />
              {testingReadiness ? 'Testing…' : 'Test readiness'}
            </button>
            <button
              type="button"
              onClick={() => void refreshCatalog()}
              disabled={refreshing || testingReadiness}
              className="inline-flex items-center gap-1.5 bg-transparent border-0 px-1 py-1 font-sans text-[11px] uppercase tracking-[0.08em] text-white/65 hover:text-white transition-colors whitespace-nowrap cursor-pointer disabled:opacity-40"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
              {refreshing ? 'Probing…' : 'Probe'}
            </button>
          </div>
        }
        onDetailItemChange={(detailId) => {
          if (!detailId) {
            setSelected(null);
            return;
          }
          const match = orderedModels.find((m) => modelTileId(m) === detailId);
          if (match) openModel(match);
        }}
        groups={(() => {
          const map = new Map<string, ConstellationMenuGroup>();
          orderedModels.forEach((model) => {
            const id = modelTileId(model);
            const providerKey = model.providerId || 'other';
            let group = map.get(providerKey);
            if (!group) {
              group = {
                id: providerKey,
                label: model.providerId || 'Other models',
                subtitle: 'Provider Model Orbit',
                motif: 'orbit',
                tone: map.size % 3 === 1 ? 'secondary' : map.size % 3 === 2 ? 'accent' : 'primary',
                items: [],
              };
              map.set(providerKey, group);
            }
            const statusText =
              model.readinessStatus === 'ready'
                ? 'Ready'
                : model.readinessStatus === 'unavailable'
                  ? 'Down'
                  : 'Unknown';
            const isActiveDetail = selected && modelTileId(selected) === id;
            const displayName = model.displayName || model.modelId || 'Unnamed model';
            group.items.push({
              id,
              title: displayName,
              shortLabel: shortConstellationLabel(displayName, 18),
              subtitle: model.providerId || 'Model',
              description: model.domainTags?.length
                ? `Tags: ${model.domainTags.join(', ')}`
                : fingerprint(model),
              statusLabel: statusText,
              statusTone:
                model.readinessStatus === 'ready'
                  ? 'ok'
                  : model.readinessStatus === 'unavailable'
                    ? 'error'
                    : 'muted',
              meta: `${model.accountCount ?? 1} account${(model.accountCount ?? 1) === 1 ? '' : 's'}`,
              icon: <IntelligenceTileIcon model={model} />,
              selected: selectedTileId === id,
              ariaLabel: `${displayName}, ${fingerprint(model)}`,
              detailBody: (
                <div className="grid grid-cols-5 gap-1.5 px-2 py-1.5 text-center font-mono text-[10px]">
                  {DIMENSIONS.map((d) => (
                    <div key={d.key} className="flex flex-col">
                      <span className="opacity-65">{d.short}</span>
                      <span className="font-semibold">{Math.round(Number(model.dimensions?.[d.key] ?? 0))}</span>
                    </div>
                  ))}
                </div>
              ),
              overlaySubtitle:
                model.providers?.map((p) => `${p.providerId}:${p.modelId}`).join(' · ') ||
                `${model.providerId}:${model.modelId}`,
              overlayContent: (
                <div className="space-y-5">
                  <div className="grid grid-cols-2 gap-4 sm:grid-cols-5">
                    {DIMENSIONS.map((d) => (
                      <Dial
                        key={d.key}
                        label={d.label}
                        value={isActiveDetail ? draft[d.key] : Number(model.dimensions?.[d.key] ?? 0)}
                        onChange={(v) => {
                          if (!isActiveDetail) openModel(model);
                          setDraft((prev) => ({ ...prev, [d.key]: v }));
                        }}
                      />
                    ))}
                  </div>

                  <div>
                    <div className="mb-2 text-[10px] uppercase tracking-wider text-white/55">Domain tags</div>
                    <div className="flex flex-wrap gap-1.5 mb-2">
                      {(isActiveDetail ? tags : model.domainTags ?? []).map((tag) => (
                        <button
                          key={tag}
                          type="button"
                          onClick={() => {
                            if (!isActiveDetail) openModel(model);
                            setTags((prev) => prev.filter((v) => v !== tag));
                          }}
                          className="px-2 py-1 text-[10px] font-mono text-white/80 hover:text-white cursor-pointer"
                          style={{ backgroundColor: 'rgba(255,255,255,0.06)', outline: '1px solid rgba(255,255,255,0.14)' }}
                        >
                          {tag} ×
                        </button>
                      ))}
                    </div>
                    <div className="flex gap-2">
                      <input
                        value={isActiveDetail ? tagInput : ''}
                        onChange={(e) => {
                          if (!isActiveDetail) openModel(model);
                          setTagInput(e.target.value);
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            addTag();
                          }
                        }}
                        placeholder="supabase, coding, audio-dsp…"
                        className="min-w-0 flex-1 bg-white/[0.05] px-2.5 py-2 text-xs text-white placeholder:text-white/35 focus:outline-none"
                      />
                      <Button variant="secondary" size="sm" onClick={addTag}>Add tag</Button>
                    </div>
                  </div>

                  <div className="space-y-2">
                    <div className="text-[10px] uppercase tracking-wider text-white/55">Live provider variants</div>
                    <div className="grid gap-1.5 sm:grid-cols-2">
                      {(model.providers ?? [{ providerId: model.providerId, modelId: model.modelId, accountCount: model.accountCount }]).map((p) => (
                        <div
                          key={`${p.providerId}:${p.modelId}`}
                          className="px-2.5 py-2 text-[10px]"
                          style={{ backgroundColor: 'rgba(255,255,255,0.04)', outline: '1px solid rgba(255,255,255,0.08)' }}
                        >
                          <div className="font-semibold text-white/90">{p.providerId}</div>
                          <div className="font-mono text-white/55 break-all">{p.modelId}</div>
                          <div className="text-white/45">{p.accountCount} account(s)</div>
                        </div>
                      ))}
                    </div>
                  </div>

                  <div className="flex items-center justify-end gap-2 pt-2 border-t border-white/[0.08]">
                    <Button variant="primary" size="md" onClick={() => void save()} disabled={saving}>
                      <Save className="w-3.5 h-3.5" />
                      {saving ? 'Saving…' : 'Save profile'}
                    </Button>
                  </div>
                </div>
              ),
              onClick: () => setSelectedTileId(id),
              onDoubleClick: () => openModel(model),
            });
          });
          return [...map.values()];
        })()}
      />
    </div>
  );
}
