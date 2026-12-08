import React, { useState } from 'react';
import {
  Sliders,
  Plus,
  Minus,
  X,
  Trash2,
  Eye,
  EyeOff,
  Layers,
  BookmarkPlus,
  Sparkles,
} from 'lucide-react';
import type {
  BrainDistortionMask,
  BrainGraphRecord,
  BrainMountOp,
  BrainMountRecord,
} from '../types/substrate';
import { Button } from './ui/Button';

export interface WorkingBrainMixerPanelProps {
  workingBrain: BrainGraphRecord;
  longTermBrains: BrainGraphRecord[];
  onClose: () => void;
  onMountOrUpdate: (brainId: string, op: BrainMountOp, weight: number) => Promise<void>;
  onUnmount: (brainId: string) => Promise<void>;
  onUpsertMask: (mask: Partial<BrainDistortionMask> & { anchorTags: string[] }) => Promise<void>;
  onDeleteMask: (maskId: string) => Promise<void>;
  onOpenPromote: () => void;
}

export function WorkingBrainMixerPanel({
  workingBrain,
  longTermBrains,
  onClose,
  onMountOrUpdate,
  onUnmount,
  onUpsertMask,
  onDeleteMask,
  onOpenPromote,
}: WorkingBrainMixerPanelProps) {
  const mounts: BrainMountRecord[] = workingBrain.mounts || [];
  const masks: BrainDistortionMask[] = workingBrain.masks || [];
  const unmountedBrains = longTermBrains.filter(
    (b) => !mounts.some((m) => m.brainId === b.id),
  );

  // Local slider values so dragging feels immediate before committing on pointer up / change
  const [draftWeights, setDraftWeights] = useState<Record<string, number>>({});
  const [draftMaskIntensity, setDraftMaskIntensity] = useState<Record<string, number>>({});
  const [draftMaskRadius, setDraftMaskRadius] = useState<Record<string, number>>({});

  // New mask form state
  const [maskName, setMaskName] = useState('');
  const [maskTags, setMaskTags] = useState('');
  const [maskIntensity, setMaskIntensity] = useState(1.6);
  const [maskRadius, setMaskRadius] = useState(0.45);
  const [maskInvert, setMaskInvert] = useState(false);
  const [maskTargetBrainId, setMaskTargetBrainId] = useState<string>('');
  const [selectedMountId, setSelectedMountId] = useState<string>('');

  const handleCreateMask = async (e: React.FormEvent) => {
    e.preventDefault();
    const anchorTags = maskTags
      .split(',')
      .map((t) => t.trim().toLowerCase())
      .filter(Boolean);
    if (anchorTags.length === 0) return;
    await onUpsertMask({
      name: maskName.trim() || `Zone (${anchorTags.slice(0, 2).join(', ')})`,
      anchorTags,
      intensity: maskIntensity,
      radius: maskRadius,
      invert: maskInvert,
      targetBrainId: maskTargetBrainId || null,
      enabled: true,
    });
    setMaskName('');
    setMaskTags('');
    setMaskIntensity(1.6);
    setMaskRadius(0.45);
    setMaskInvert(false);
    setMaskTargetBrainId('');
  };

  const intensityLabel = (val: number) => {
    if (val <= 0.01) return '0.00x (Mute)';
    if (val < 0.99) return `${val.toFixed(2)}x (Attenuate)`;
    if (val <= 1.01) return '1.00x (Neutral)';
    return `${val.toFixed(2)}x (Boost)`;
  };

  return (
    <div
      data-testid="working-brain-mixer-modal"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-label="Working Brain Mixer and Semantic Zone Masks"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-5xl max-h-[90vh] flex flex-col border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel)] rounded-sm shadow-2xl overflow-hidden"
      >
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5 border-b border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas)]">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-sm border border-sky-400/50 bg-sky-500/15 flex items-center justify-center text-sky-400">
              <Sliders className="w-4 h-4" />
            </div>
            <div>
              <h2 className="font-display text-sm font-bold uppercase tracking-wider text-[var(--atax-theme-node-text)]">
                Working Brain Mixer &amp; Semantic Masks
              </h2>
              <p className="font-mono text-[10px] text-[var(--atax-theme-text-muted)]">
                Tune mounted Brain weights (add/subtract) and sculpt 64D zone intensity masks
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                onClose();
                onOpenPromote();
              }}
              className="gap-1.5 font-mono text-[11px] uppercase"
            >
              <BookmarkPlus className="w-3.5 h-3.5" />
              Save as Long-Term
            </Button>
            <Button variant="ghost" size="sm" onClick={onClose} aria-label="Close Mixer">
              <X className="w-4 h-4" />
            </Button>
          </div>
        </div>

        {/* Body: 2-Column Mixer + Masks */}
        <div className="flex-1 overflow-y-auto grid grid-cols-1 lg:grid-cols-2 divide-y lg:divide-y-0 lg:divide-x divide-[var(--atax-theme-node-border)]">
          {/* Column 1: Mounted Brains Weight Mixer */}
          <div className="p-4 flex flex-col gap-3">
            <div className="flex items-center justify-between">
              <span className="font-display text-xs font-bold uppercase tracking-wider text-[var(--atax-theme-node-text)] flex items-center gap-1.5">
                <Layers className="w-3.5 h-3.5 text-sky-400" />
                Mounted Long-Term Brains ({mounts.length})
              </span>
            </div>

            {unmountedBrains.length > 0 && (
              <div className="flex items-center gap-2 p-2.5 rounded-xs border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas)]">
                <select
                  aria-label="Select Long-Term Brain to mount"
                  value={selectedMountId || unmountedBrains[0]?.id || ''}
                  onChange={(e) => setSelectedMountId(e.target.value)}
                  className="flex-1 min-w-0 px-2 py-1.5 text-xs font-mono rounded-xs border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel)] text-[var(--atax-theme-node-text)]"
                >
                  {unmountedBrains.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name}
                    </option>
                  ))}
                </select>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => {
                    const id = selectedMountId || unmountedBrains[0]?.id;
                    if (id) void onMountOrUpdate(id, 'add', 1.0);
                  }}
                  className="gap-1 font-mono text-[10px] uppercase text-emerald-300"
                >
                  <Plus className="w-3 h-3" />
                  Add
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => {
                    const id = selectedMountId || unmountedBrains[0]?.id;
                    if (id) void onMountOrUpdate(id, 'subtract', 1.0);
                  }}
                  className="gap-1 font-mono text-[10px] uppercase text-rose-300"
                >
                  <Minus className="w-3 h-3" />
                  Sub
                </Button>
              </div>
            )}

            {mounts.length === 0 ? (
              <div className="p-4 rounded-xs border border-dashed border-[var(--atax-theme-node-border)] text-center font-mono text-[11px] text-[var(--atax-theme-text-muted)]">
                No Long-Term Brains mounted yet. Add or subtract one above to compose distortions.
              </div>
            ) : (
              <div className="flex flex-col gap-2.5">
                {mounts.map((m) => {
                  const isSub = m.op === 'subtract';
                  const currentWeight = draftWeights[m.brainId] ?? m.weight;
                  return (
                    <div
                      key={m.brainId}
                      data-testid={`mixer-mount-${m.brainId}`}
                      className="p-3 rounded-xs border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas)] flex flex-col gap-2"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          <span
                            className="w-2.5 h-2.5 rounded-full shrink-0"
                            style={{ backgroundColor: m.color || '#E04819' }}
                          />
                          <span className="font-display text-xs font-semibold text-[var(--atax-theme-node-text)] truncate">
                            {m.name}
                          </span>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={() =>
                              void onMountOrUpdate(m.brainId, isSub ? 'add' : 'subtract', currentWeight)
                            }
                            className={`px-2 py-0.5 rounded-xs border font-mono text-[10px] uppercase cursor-pointer ${
                              isSub
                                ? 'border-rose-500/60 bg-rose-500/15 text-rose-200'
                                : 'border-emerald-500/60 bg-emerald-500/15 text-emerald-200'
                            }`}
                          >
                            {isSub ? '− Subtract' : '+ Add'}
                          </button>
                          <button
                            type="button"
                            aria-label={`Unmount ${m.name}`}
                            onClick={() => void onUnmount(m.brainId)}
                            className="p-1 text-[var(--atax-theme-text-muted)] hover:text-rose-400 cursor-pointer"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>

                      <div className="flex items-center gap-3">
                        <span className="font-mono text-[10px] uppercase text-[var(--atax-theme-text-muted)] w-12">
                          Weight
                        </span>
                        <input
                          type="range"
                          aria-label={`Weight for ${m.name}`}
                          min={0.1}
                          max={2.0}
                          step={0.05}
                          value={currentWeight}
                          onChange={(e) => {
                            const val = parseFloat(e.target.value);
                            setDraftWeights((prev) => ({ ...prev, [m.brainId]: val }));
                          }}
                          onMouseUp={() => void onMountOrUpdate(m.brainId, m.op, currentWeight)}
                          onTouchEnd={() => void onMountOrUpdate(m.brainId, m.op, currentWeight)}
                          onKeyUp={() => void onMountOrUpdate(m.brainId, m.op, currentWeight)}
                          className="flex-1 accent-sky-400 cursor-pointer"
                        />
                        <span className="font-mono text-[11px] font-bold text-[var(--atax-theme-node-text)] w-12 text-right">
                          {currentWeight.toFixed(2)}x
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Column 2: Semantic Zone Masks */}
          <div className="p-4 flex flex-col gap-3">
            <div className="flex items-center justify-between">
              <span className="font-display text-xs font-bold uppercase tracking-wider text-[var(--atax-theme-node-text)] flex items-center gap-1.5">
                <Sparkles className="w-3.5 h-3.5 text-[var(--atax-theme-accent)]" />
                Semantic Zone Masks ({masks.length})
              </span>
            </div>

            <form
              onSubmit={handleCreateMask}
              className="p-3 rounded-xs border border-[var(--atax-theme-accent)]/45 bg-[var(--atax-theme-canvas)] flex flex-col gap-2.5"
            >
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <input
                  type="text"
                  value={maskName}
                  onChange={(e) => setMaskName(e.target.value)}
                  placeholder="Mask name (e.g. Boost DSP Zone)"
                  className="px-2.5 py-1.5 text-xs font-mono rounded-xs border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel)] text-[var(--atax-theme-node-text)]"
                />
                <input
                  type="text"
                  required
                  value={maskTags}
                  onChange={(e) => setMaskTags(e.target.value)}
                  placeholder="Anchor tags (e.g. audio, dsp)"
                  className="px-2.5 py-1.5 text-xs font-mono rounded-xs border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel)] text-[var(--atax-theme-node-text)]"
                />
              </div>

              <div className="flex items-center gap-2">
                <span className="font-mono text-[10px] uppercase text-[var(--atax-theme-text-muted)] w-14">
                  Target
                </span>
                <select
                  aria-label="Mask target Brain"
                  value={maskTargetBrainId}
                  onChange={(e) => setMaskTargetBrainId(e.target.value)}
                  className="flex-1 px-2 py-1 text-[11px] font-mono rounded-xs border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel)] text-[var(--atax-theme-node-text)]"
                >
                  <option value="">All Mounted Brains (Global Zone)</option>
                  {mounts.map((m) => (
                    <option key={m.brainId} value={m.brainId}>
                      Only: {m.name}
                    </option>
                  ))}
                </select>
                <label className="inline-flex items-center gap-1.5 font-mono text-[10px] text-[var(--atax-theme-text-muted)] cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={maskInvert}
                    onChange={(e) => setMaskInvert(e.target.checked)}
                    className="accent-[var(--atax-theme-accent)]"
                  />
                  Invert
                </label>
              </div>

              <div className="flex items-center gap-3">
                <span className="font-mono text-[10px] uppercase text-[var(--atax-theme-text-muted)] w-14">
                  Intensity
                </span>
                <input
                  type="range"
                  aria-label="New mask intensity"
                  min={0}
                  max={2.5}
                  step={0.05}
                  value={maskIntensity}
                  onChange={(e) => setMaskIntensity(parseFloat(e.target.value))}
                  className="flex-1 accent-[var(--atax-theme-accent)] cursor-pointer"
                />
                <span className="font-mono text-[10px] text-[var(--atax-theme-node-text)] w-28 text-right">
                  {intensityLabel(maskIntensity)}
                </span>
              </div>

              <div className="flex items-center gap-3">
                <span className="font-mono text-[10px] uppercase text-[var(--atax-theme-text-muted)] w-14">
                  Radius
                </span>
                <input
                  type="range"
                  aria-label="New mask radius"
                  min={0.1}
                  max={1.0}
                  step={0.05}
                  value={maskRadius}
                  onChange={(e) => setMaskRadius(parseFloat(e.target.value))}
                  className="flex-1 accent-[var(--atax-theme-accent)] cursor-pointer"
                />
                <span className="font-mono text-[10px] text-[var(--atax-theme-node-text)] w-28 text-right">
                  {maskRadius.toFixed(2)}
                </span>
              </div>

              <div className="flex justify-end">
                <Button type="submit" variant="accent" size="sm" className="gap-1 font-mono text-[11px] uppercase">
                  <Plus className="w-3.5 h-3.5" />
                  Add Mask
                </Button>
              </div>
            </form>

            {masks.length === 0 ? (
              <div className="p-4 rounded-xs border border-dashed border-[var(--atax-theme-node-border)] text-center font-mono text-[11px] text-[var(--atax-theme-text-muted)]">
                No semantic zone masks active. Add one above to boost, attenuate, or mute specific 64D zones.
              </div>
            ) : (
              <div className="flex flex-col gap-2">
                {masks.map((mask) => {
                  const curInt = draftMaskIntensity[mask.id] ?? mask.intensity;
                  const curRad = draftMaskRadius[mask.id] ?? mask.radius;
                  const targetMount = mask.targetBrainId
                    ? mounts.find((m) => m.brainId === mask.targetBrainId)
                    : null;
                  return (
                    <div
                      key={mask.id}
                      data-testid={`mixer-mask-${mask.id}`}
                      className={`p-3 rounded-xs border bg-[var(--atax-theme-canvas)] flex flex-col gap-2 ${
                        mask.enabled
                          ? 'border-[var(--atax-theme-node-border)]'
                          : 'border-[var(--atax-theme-node-border)]/40 opacity-60'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          <button
                            type="button"
                            title={mask.enabled ? 'Disable mask' : 'Enable mask'}
                            onClick={() =>
                              void onUpsertMask({ ...mask, enabled: !mask.enabled })
                            }
                            className="text-[var(--atax-theme-text-muted)] hover:text-[var(--atax-theme-node-text)] cursor-pointer"
                          >
                            {mask.enabled ? <Eye className="w-3.5 h-3.5 text-emerald-400" /> : <EyeOff className="w-3.5 h-3.5" />}
                          </button>
                          <span className="font-display text-xs font-semibold text-[var(--atax-theme-node-text)] truncate">
                            {mask.name}
                          </span>
                          {mask.invert && (
                            <span className="px-1 py-0.5 rounded-xs border border-amber-400/50 text-amber-300 font-mono text-[9px] uppercase">
                              Inverted
                            </span>
                          )}
                          <span className="px-1 py-0.5 rounded-xs border border-[var(--atax-theme-node-border)] text-[var(--atax-theme-text-muted)] font-mono text-[9px]">
                            {targetMount ? targetMount.name : 'Global'}
                          </span>
                        </div>
                        <button
                          type="button"
                          aria-label={`Delete mask ${mask.name}`}
                          onClick={() => void onDeleteMask(mask.id)}
                          className="p-1 text-[var(--atax-theme-text-muted)] hover:text-rose-400 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>

                      <div className="flex flex-wrap gap-1">
                        {mask.anchorTags.map((t) => (
                          <span
                            key={t}
                            className="px-1.5 py-0.5 rounded-xs bg-[var(--atax-theme-accent-soft)] text-[var(--atax-theme-accent)] font-mono text-[9px] uppercase"
                          >
                            #{t}
                          </span>
                        ))}
                      </div>

                      <div className="flex items-center gap-3">
                        <span className="font-mono text-[10px] uppercase text-[var(--atax-theme-text-muted)] w-14">
                          Intensity
                        </span>
                        <input
                          type="range"
                          aria-label={`Intensity for ${mask.name}`}
                          min={0}
                          max={2.5}
                          step={0.05}
                          value={curInt}
                          onChange={(e) =>
                            setDraftMaskIntensity((prev) => ({ ...prev, [mask.id]: parseFloat(e.target.value) }))
                          }
                          onMouseUp={() => void onUpsertMask({ ...mask, intensity: curInt })}
                          onTouchEnd={() => void onUpsertMask({ ...mask, intensity: curInt })}
                          onKeyUp={() => void onUpsertMask({ ...mask, intensity: curInt })}
                          className="flex-1 accent-[var(--atax-theme-accent)] cursor-pointer"
                        />
                        <span className="font-mono text-[10px] text-[var(--atax-theme-node-text)] w-24 text-right">
                          {intensityLabel(curInt)}
                        </span>
                      </div>

                      <div className="flex items-center gap-3">
                        <span className="font-mono text-[10px] uppercase text-[var(--atax-theme-text-muted)] w-14">
                          Radius
                        </span>
                        <input
                          type="range"
                          aria-label={`Radius for ${mask.name}`}
                          min={0.1}
                          max={1.0}
                          step={0.05}
                          value={curRad}
                          onChange={(e) =>
                            setDraftMaskRadius((prev) => ({ ...prev, [mask.id]: parseFloat(e.target.value) }))
                          }
                          onMouseUp={() => void onUpsertMask({ ...mask, radius: curRad })}
                          onTouchEnd={() => void onUpsertMask({ ...mask, radius: curRad })}
                          onKeyUp={() => void onUpsertMask({ ...mask, radius: curRad })}
                          className="flex-1 accent-[var(--atax-theme-accent)] cursor-pointer"
                        />
                        <span className="font-mono text-[10px] text-[var(--atax-theme-node-text)] w-24 text-right">
                          {curRad.toFixed(2)}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        {/* Footer: Composed 64D Distortion Readout */}
        <div className="px-5 py-3 border-t border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas)] flex flex-wrap items-center justify-between gap-2 font-mono text-[10px] text-[var(--atax-theme-text-muted)]">
          <div className="flex flex-wrap items-center gap-3">
            <span>
              Warped Tags: <strong className="text-[var(--atax-theme-node-text)]">{workingBrain.distortion?.pinnedTagCount ?? 0}</strong>
            </span>
            <span>
              Warp Pairs: <strong className="text-[var(--atax-theme-node-text)]">{workingBrain.distortion?.warpPairs?.length ?? 0}</strong>
            </span>
            <span>
              Active Masks: <strong className="text-[var(--atax-theme-node-text)]">{masks.filter((m) => m.enabled).length}</strong>
            </span>
          </div>
          <span>Changes apply live to both the graph and MCP clients</span>
        </div>
      </div>
    </div>
  );
}

export default WorkingBrainMixerPanel;
