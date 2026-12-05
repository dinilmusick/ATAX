import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Check, Gauge, Save, Tag } from 'lucide-react';
import type { IntelligenceModelsSubstrateResponse, IntelligenceRouterModelRecord } from '../types/substrate';
import { Button } from './ui/Button';

const DIALS = ['reasoning', 'planning', 'tool_use', 'context', 'execution'] as const;
type Dial = (typeof DIALS)[number];

const LABELS: Record<Dial, string> = {
  reasoning: 'Reasoning',
  planning: 'Planning',
  tool_use: 'Tool Use',
  context: 'Context',
  execution: 'Execution',
};

interface IntelligenceRouterViewProps {
  refreshTick: number;
  onLoadingChange?: (loading: boolean) => void;
}

interface ModelGroup {
  key: string;
  displayName: string;
  models: IntelligenceRouterModelRecord[];
}

function providerColor(providerId: string): string {
  const palette: Record<string, string> = {
    groq: '#f97316', google: '#3b82f6', openai: '#14b8a6', anthropic: '#ec4899',
    cerebras: '#a855f7', together: '#10b981', nvidia: '#84cc16', openrouter: '#06b6d4',
    huggingface: '#eab308', xai: '#ef4444',
  };
  return palette[providerId.toLowerCase()] || '#94a3b8';
}

function fingerprint(model: IntelligenceRouterModelRecord): number[] {
  return DIALS.map((key) => Math.round(Number(model.dimensions?.[key] ?? 0)));
}

function isScored(model: IntelligenceRouterModelRecord): boolean {
  return model.scored !== false && fingerprint(model).some((v) => v > 0);
}

function normalizeTag(tag: string): string {
  return tag.trim().toLowerCase().replace(/\s+/g, '-');
}

function Dial({ label, value, onChange }: { label: string; value: number; onChange: (v: number) => void }) {
  const angle = -135 + (Math.max(0, Math.min(100, value)) / 100) * 270;
  return (
    <label className="flex flex-col items-center gap-1.5 min-w-[70px]">
      <span className="text-[9px] uppercase tracking-wider text-[var(--atax-theme-text)]/65">{label}</span>
      <span className="relative w-12 h-12 rounded-full border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas)]">
        <span className="absolute inset-[6px] rounded-full border border-[var(--atax-theme-node-border)]/70" />
        <span
          className="absolute left-1/2 top-1/2 w-0.5 h-[17px] origin-bottom bg-[var(--atax-theme-accent)]"
          style={{ transform: `translate(-50%, -100%) rotate(${angle}deg)` }}
        />
        <span className="absolute left-1/2 top-1/2 w-1.5 h-1.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-[var(--atax-theme-accent)]" />
      </span>
      <input
        aria-label={`${label} score`}
        type="range"
        min={0}
        max={100}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        className="w-16 accent-[var(--atax-theme-accent)]"
      />
      <span className="font-mono text-[10px]">{value}</span>
    </label>
  );
}

export function IntelligenceRouterView({ refreshTick, onLoadingChange }: IntelligenceRouterViewProps) {
  const [data, setData] = useState<IntelligenceModelsSubstrateResponse | null>(null);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Record<string, IntelligenceRouterModelRecord>>({});
  const [tagsDraft, setTagsDraft] = useState<string[]>([]);
  const [newTag, setNewTag] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);

  const load = useCallback(async () => {
    onLoadingChange?.(true);
    try {
      const res = await fetch('/api/substrate/intelligence-models', { cache: 'no-store' });
      const body = await res.json();
      if (!res.ok) throw new Error(body?.error || `HTTP ${res.status}`);
      setData(body);
      setSelectedKey((prev) => prev ?? body.models?.[0]?.canonicalModelId ?? body.models?.[0]?.modelId ?? null);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Unable to load intelligence models.');
    } finally {
      onLoadingChange?.(false);
    }
  }, [onLoadingChange]);

  useEffect(() => { void load(); }, [load, refreshTick]);

  const groups = useMemo<ModelGroup[]>(() => {
    const map = new Map<string, ModelGroup>();
    for (const model of data?.models ?? []) {
      const key = model.canonicalModelId || model.modelId;
      const current = map.get(key);
      if (current) current.models.push(model);
      else map.set(key, { key, displayName: model.canonicalDisplayName || model.displayName, models: [model] });
    }
    return [...map.values()].sort((a, b) => a.displayName.localeCompare(b.displayName));
  }, [data]);

  const selectedGroup = groups.find((g) => g.key === selectedKey) ?? groups[0] ?? null;
  const selected = selectedGroup ? (drafts[selectedGroup.key] || selectedGroup.models[0]) : null;

  useEffect(() => {
    if (!selectedGroup) return;
    const base = drafts[selectedGroup.key] || selectedGroup.models[0];
    setTagsDraft(base.domainTags || []);
  }, [selectedGroup?.key]);

  const updateDraft = (patch: Partial<IntelligenceRouterModelRecord>) => {
    if (!selectedGroup || !selected) return;
    setDrafts((prev) => ({
      ...prev,
      [selectedGroup.key]: { ...selected, ...patch },
    }));
  };

  const save = async () => {
    if (!selectedGroup || !selected) return;
    setSaving(true); setSaved(null); setError(null);
    try {
      const res = await fetch('/api/substrate/intelligence-models/profile', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          modelId: selected.modelId,
          modelIds: selectedGroup.models.map((m) => m.modelId),
          canonicalModelId: selectedGroup.key,
          dimensions: selected.dimensions,
          domainTags: tagsDraft,
          enabled: selected.enabled,
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.error || `HTTP ${res.status}`);
      setSaved(`Saved ${selectedGroup.displayName}`);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Unable to save model profile.');
    } finally { setSaving(false); }
  };

  const addTag = () => {
    const tag = normalizeTag(newTag);
    if (!tag || tagsDraft.includes(tag)) return;
    setTagsDraft((prev) => [...prev, tag]);
    setNewTag('');
  };

  return (
    <div className="space-y-5">
      <div>
        <h1 className="font-display text-lg font-bold tracking-wider uppercase text-[var(--atax-theme-node-text)] flex items-center gap-2">
          <Gauge className="w-5 h-5 text-[var(--atax-theme-accent)]" /> Intelligence Router
        </h1>
        <p className="text-xs text-[var(--atax-theme-text)]/70 mt-1">
          Live provider model catalogue. Domain is tag matching; the five dials are reasoning, planning, tool use, context and execution.
        </p>
      </div>

      {error && <div className="rounded-sm border border-rose-500/40 bg-rose-500/10 px-4 py-3 text-sm text-rose-200 flex gap-2"><AlertTriangle className="w-4 h-4" />{error}</div>}
      {saved && <div className="rounded-sm border border-emerald-500/40 bg-emerald-500/10 px-4 py-2 text-xs text-emerald-200 flex gap-2"><Check className="w-4 h-4" />{saved}</div>}

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3">
        {groups.map((group) => {
          const model = group.models[0];
          const active = selectedGroup?.key === group.key;
          const scored = group.models.some(isScored);
          return (
            <Button
              key={group.key}
              type="button"
              variant="tile"
              size="none"
              themeSurface="tile"
              onDoubleClick={() => setSelectedKey(group.key)}
              onClick={() => setSelectedKey(group.key)}
              className={`text-left p-3 min-h-[130px] ${active ? 'border-[var(--atax-theme-accent)]' : ''}`}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="font-semibold text-sm truncate">{group.displayName}</div>
                  <div className="text-[10px] text-[var(--atax-theme-text)]/55 font-mono truncate">{group.key}</div>
                </div>
                {!scored && <span className="shrink-0 px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-300 text-[9px] uppercase">Not scored yet</span>}
              </div>
              <div className="mt-2 flex flex-wrap gap-1">
                {group.models.map((m) => (
                  <span key={m.modelId + m.providerId} className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-[var(--atax-theme-canvas)] text-[9px]">
                    <span className="w-1.5 h-1.5 rounded-full" style={{ backgroundColor: providerColor(m.providerId) }} />
                    {m.providerId}
                  </span>
                ))}
              </div>
              <div className="mt-3 flex items-center gap-1.5" aria-label="Five intelligence dials">
                {fingerprint(model).map((v, i) => (
                  <span key={DIALS[i]} title={LABELS[DIALS[i]]} className="w-5 h-5 rounded-full border border-[var(--atax-theme-node-border)] flex items-center justify-center text-[7px] font-mono">{Math.round(v / 10)}</span>
                ))}
              </div>
            </Button>
          );
        })}
      </div>

      {selectedGroup && selected && (
        <section className="rounded-sm border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel)] p-4 space-y-4" aria-label="Model intelligence editor">
          <div className="flex items-center justify-between gap-3">
            <div>
              <div className="text-[10px] uppercase tracking-wider text-[var(--atax-theme-text)]/60">Model profile</div>
              <h2 className="text-base font-bold">{selectedGroup.displayName}</h2>
              <div className="text-[10px] font-mono text-[var(--atax-theme-text)]/60">{selectedGroup.models.map((m) => m.providerId).join(' · ')}</div>
            </div>
            <button type="button" onClick={() => void save()} disabled={saving} className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xs border border-[var(--atax-theme-accent)] bg-[var(--atax-theme-accent)]/15 text-xs font-semibold disabled:opacity-50">
              <Save className="w-3.5 h-3.5" /> {saving ? 'Saving…' : 'Save'}
            </button>
          </div>

          <div className="grid grid-cols-5 gap-2 max-w-2xl">
            {DIALS.map((key) => (
              <Dial
                key={key}
                label={LABELS[key]}
                value={Math.round(Number(selected.dimensions?.[key] ?? 0))}
                onChange={(value) => updateDraft({ dimensions: { ...(selected.dimensions || {}), [key]: value } })}
              />
            ))}
          </div>

          <div className="space-y-2">
            <div className="flex items-center gap-2 text-[10px] uppercase tracking-wider"><Tag className="w-3.5 h-3.5" /> Domain tags</div>
            <div className="flex flex-wrap gap-1.5">
              {tagsDraft.map((tag) => (
                <button key={tag} type="button" onClick={() => setTagsDraft((prev) => prev.filter((x) => x !== tag))} className="px-2 py-1 rounded-xs bg-[var(--atax-theme-canvas)] border border-[var(--atax-theme-node-border)] text-[10px] hover:border-rose-400">
                  {tag} ×
                </button>
              ))}
              {tagsDraft.length === 0 && <span className="text-[10px] text-[var(--atax-theme-text)]/50">No domain tags</span>}
            </div>
            <div className="flex gap-2">
              <input value={newTag} onChange={(e) => setNewTag(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addTag(); } }} placeholder="supabase, audio-dsp, biology…" className="flex-1 px-2 py-1.5 rounded-xs border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas)] text-xs" />
              <button type="button" onClick={addTag} className="px-3 rounded-xs border border-[var(--atax-theme-node-border)] text-xs">Add</button>
            </div>
          </div>
        </section>
      )}
    </div>
  );
}
