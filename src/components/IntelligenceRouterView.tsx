import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Check, Gauge, RefreshCw, Save, X } from 'lucide-react';
import type { IntelligenceModelsSubstrateResponse, IntelligenceRouterModelRecord } from '../types/substrate';
import { ConstellationTileGrid, type ConstellationMenuGroup } from './ConstellationTileGrid';
import { matchServiceBrandFromText, ServiceBrandIcon } from './ServiceBrandIcon';
import { Button } from './ui/Button';
import { Surface } from './ui/Surface';
import { shortConstellationLabel } from '../utils/constellationLayout';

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
      const parsed = body as IntelligenceModelsSubstrateResponse;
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
      setNotice(`Live provider probe synchronized ${body?.modelsSeen ?? 0} model records across ${body?.providersProbed?.length ?? 0} provider(s).`);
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
        ariaLabel="Intelligence Router Constellation Menu"
        canvasTitle="Intelligence Router Models"
        canvasSubtitle="Hover any model for 5D routing scores & tags · Double-click to tune dials"
        canvasTestId="intelligence-constellation-canvas"
        selectedItemId={selectedTileId}
        onReorder={setTileOrder}
        emptyText="No models match the active readiness filter."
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
            group.items.push({
              id,
              title: model.displayName,
              shortLabel: shortConstellationLabel(model.displayName, 18),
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
              ariaLabel: `${model.displayName}, ${fingerprint(model)}`,
              detailBody: (
                <div className="grid grid-cols-5 gap-1.5 rounded border border-white/10 bg-black/25 px-2 py-1.5 text-center font-mono text-[10px]">
                  {DIMENSIONS.map((d) => (
                    <div key={d.key} className="flex flex-col">
                      <span className="opacity-65">{d.short}</span>
                      <span className="font-semibold">{Math.round(Number(model.dimensions?.[d.key] ?? 0))}</span>
                    </div>
                  ))}
                </div>
              ),
              onClick: () => setSelectedTileId(id),
              onDoubleClick: () => openModel(model),
            });
          });
          return [...map.values()];
        })()}
      />

      {(notWorkingAccounts.length > 0 || error || notice) && (
        <div
          data-constellation-overlay="true"
          className="fixed left-1/2 -translate-x-1/2 z-30 w-[min(860px,calc(100vw-32px))] flex flex-col gap-2"
          style={{ top: `${overlayTopOffsetPx + 50}px` }}
        >
          {notWorkingAccounts.length > 0 && (
            <div role="alert" className="rounded-md border border-amber-500/40 bg-amber-950/75 backdrop-blur-md px-4 py-2 text-xs text-amber-200 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                <span>
                  <strong>{notWorkingAccounts.length} key(s) tagged not_working</strong>:{' '}
                  {notWorkingAccounts.map(a=>`${a.provider}:${a.alias}`).join(', ')}
                </span>
              </div>
              <Button
                variant="secondary"
                size="sm"
                onClick={()=>void runReadinessTest({ retestOnlyNotWorking: true })}
                disabled={testingReadiness}
              >
                {testingReadiness ? 'Retesting…' : 'Retest failed keys'}
              </Button>
            </div>
          )}
          {error && <div role="alert" className="rounded-md border border-rose-500/40 bg-rose-950/75 backdrop-blur-md px-4 py-2 text-xs text-rose-200 flex items-center gap-2"><AlertTriangle className="w-4 h-4"/>{error}</div>}
          {notice && <div role="status" className="rounded-md border border-emerald-500/40 bg-emerald-950/70 backdrop-blur-md px-4 py-2 text-xs text-emerald-200 flex items-center gap-2"><Check className="w-4 h-4"/>{notice}</div>}
        </div>
      )}

      {selected && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4" onClick={()=>setSelected(null)}>
          <Surface variant="panel" role="dialog" aria-label={`Edit intelligence profile for ${selected.displayName}`} onClick={e=>e.stopPropagation()} className="w-full max-w-3xl overflow-hidden">
            <div className="flex items-start justify-between gap-3 border-b border-[var(--atax-theme-node-border)] px-5 py-4">
              <div className="min-w-0">
                <h2 className="atax-text-h2 truncate text-[var(--atax-theme-node-text)]">{selected.displayName}</h2>
                <p className="mt-1 text-[10px] font-mono text-[var(--atax-theme-text-muted)]">
                  {selected.providers?.map(p=>p.providerId + ':' + p.modelId).join(' · ') || selected.providerId + ':' + selected.modelId}
                </p>
              </div>
              <Button variant="ghost" size="sm" onClick={()=>setSelected(null)} aria-label="Close"><X className="w-4 h-4"/></Button>
            </div>

            <div className="space-y-5 p-5">
              <div className="grid grid-cols-2 gap-4 sm:grid-cols-5">
                {DIMENSIONS.map(d=><Dial key={d.key} label={d.label} value={draft[d.key]} onChange={v=>setDraft(prev=>({...prev,[d.key]:v}))}/>)}
              </div>

              <div>
                <div className="mb-2 text-[10px] uppercase tracking-wider text-[var(--atax-theme-text-muted)]">Domain tags</div>
                <div className="flex flex-wrap gap-1.5 mb-2">
                  {tags.map(tag=><button key={tag} type="button" onClick={()=>setTags(prev=>prev.filter(v=>v!==tag))} className="rounded-sm border border-[var(--atax-theme-node-border)] px-2 py-1 text-[10px] font-mono hover:border-[var(--atax-theme-accent)]">{tag} ×</button>)}
                </div>
                <div className="flex gap-2">
                  <input value={tagInput} onChange={e=>setTagInput(e.target.value)} onKeyDown={e=>{if(e.key==='Enter'){e.preventDefault();addTag();}}} placeholder="supabase, coding, audio-dsp…" className="min-w-0 flex-1 rounded-sm border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas)] px-2.5 py-2 text-xs text-[var(--atax-theme-node-text)]"/>
                  <Button variant="secondary" size="sm" onClick={addTag}>Add tag</Button>
                </div>
              </div>

              <div className="rounded-sm border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas)] p-3">
                <div className="mb-2 text-[10px] uppercase tracking-wider text-[var(--atax-theme-text-muted)]">Live provider variants</div>
                <div className="grid gap-1.5 sm:grid-cols-2">
                  {(selected.providers ?? [{providerId:selected.providerId,modelId:selected.modelId,accountCount:selected.accountCount}]).map(p=>(
                    <div key={p.providerId+':'+p.modelId} className="rounded-sm border border-[var(--atax-theme-node-border)] px-2.5 py-2 text-[10px]">
                      <div className="font-semibold">{p.providerId}</div>
                      <div className="font-mono text-[var(--atax-theme-text-muted)] break-all">{p.modelId}</div>
                      <div className="text-[var(--atax-theme-text-muted)]">{p.accountCount} account(s)</div>
                    </div>
                  ))}
                </div>
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 border-t border-[var(--atax-theme-node-border)] px-5 py-3">
              <Button variant="ghost" size="md" onClick={()=>setSelected(null)}>Cancel</Button>
              <Button variant="primary" size="md" onClick={()=>void save()} disabled={saving}><Save className="w-3.5 h-3.5"/>{saving ? 'Saving…' : 'Save profile'}</Button>
            </div>
          </Surface>
        </div>
      )}
    </div>
  );
}
