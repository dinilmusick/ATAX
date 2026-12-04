import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Check, Gauge, Save } from 'lucide-react';
import type {
  IntelligenceModelsSubstrateResponse,
  IntelligenceRouterModelRecord,
} from '../types/substrate';

interface IntelligenceRouterViewProps {
  refreshTick: number;
  onLoadingChange?: (loading: boolean) => void;
}

const PROVIDER_COLORS: Record<string, string> = {
  groq: '#f97316',
  cerebras: '#a855f7',
  google: '#3b82f6',
  together: '#10b981',
  nvidia: '#84cc16',
  openrouter: '#06b6d4',
  huggingface: '#eab308',
  anthropic: '#ec4899',
  openai: '#14b8a6',
};

function providerColor(providerId: string): string {
  return PROVIDER_COLORS[providerId.toLowerCase()] || '#94a3b8';
}

interface PlottedModel {
  model: IntelligenceRouterModelRecord;
  score: number;
  xPct: number;
  yOffsetPx: number;
}

/**
 * Places models along the horizontal intelligence axis (X = min -> max score)
 * and distributes them above and below the center line on the non-numeric Y axis
 * so overlapping scores stagger cleanly up and down.
 */
function layoutModelsOnSpectrum(
  models: IntelligenceRouterModelRecord[],
  draftScores: Record<string, number>,
  minScore: number,
  maxScore: number
): PlottedModel[] {
  const span = Math.max(1, maxScore - minScore);
  const sorted = [...models].sort((a, b) => {
    const sa = draftScores[a.modelId] ?? a.intelligenceScore;
    const sb = draftScores[b.modelId] ?? b.intelligenceScore;
    return sa - sb || a.modelId.localeCompare(b.modelId);
  });

  const placed: PlottedModel[] = [];
  const laneOffsets = [32, -32, 64, -64, 96, -96, 128, -128];

  for (let i = 0; i < sorted.length; i += 1) {
    const model = sorted[i];
    const score = draftScores[model.modelId] ?? model.intelligenceScore;
    const clamped = Math.min(maxScore, Math.max(minScore, score));
    const xPct = ((clamped - minScore) / span) * 100;

    let chosenOffset = laneOffsets[i % laneOffsets.length];
    for (const candidateOffset of laneOffsets) {
      const collides = placed.some(
        (p) => Math.abs(p.xPct - xPct) < 5.5 && Math.abs(p.yOffsetPx - candidateOffset) < 26
      );
      if (!collides) {
        chosenOffset = candidateOffset;
        break;
      }
    }

    placed.push({ model, score, xPct, yOffsetPx: chosenOffset });
  }
  return placed;
}

export function IntelligenceRouterView({
  refreshTick,
  onLoadingChange,
}: IntelligenceRouterViewProps) {
  const [data, setData] = useState<IntelligenceModelsSubstrateResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selectedModelId, setSelectedModelId] = useState<string | null>(null);
  const [hoveredModelId, setHoveredModelId] = useState<string | null>(null);
  const [draftScores, setDraftScores] = useState<Record<string, number>>({});
  const [draftEnabled, setDraftEnabled] = useState<Record<string, boolean>>({});
  const [savingModelId, setSavingModelId] = useState<string | null>(null);
  const [savedBanner, setSavedBanner] = useState<string | null>(null);
  const [zoomToData, setZoomToData] = useState(false);

  const loadModels = useCallback(async () => {
    onLoadingChange?.(true);
    try {
      const res = await fetch('/api/substrate/intelligence-models', { cache: 'no-store' });
      const text = await res.text();
      let parsed: unknown = null;
      try {
        parsed = text ? JSON.parse(text) : null;
      } catch {
        throw new Error(`Intelligence models API returned non-JSON response (HTTP ${res.status})`);
      }
      if (!res.ok) {
        const msg =
          parsed && typeof parsed === 'object' && 'error' in parsed
            ? String((parsed as { error?: unknown }).error)
            : `HTTP ${res.status}`;
        throw new Error(msg);
      }
      const response = parsed as IntelligenceModelsSubstrateResponse;
      setData(response);
      setDraftScores({});
      setDraftEnabled({});
      setSelectedModelId((prev) => prev ?? response.models[0]?.modelId ?? null);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load intelligence models.');
    } finally {
      onLoadingChange?.(false);
    }
  }, [onLoadingChange]);

  useEffect(() => {
    void loadModels();
  }, [loadModels, refreshTick]);

  const models = data?.models ?? [];

  const { minScore, maxScore } = useMemo(() => {
    if (!zoomToData || models.length === 0) return { minScore: 0, maxScore: 100 };
    const scores = models.map((m) => draftScores[m.modelId] ?? m.intelligenceScore);
    const minVal = Math.max(0, Math.floor((Math.min(...scores) - 5) / 5) * 5);
    const maxVal = Math.min(100, Math.ceil((Math.max(...scores) + 5) / 5) * 5);
    return maxVal - minVal >= 10 ? { minScore: minVal, maxScore: maxVal } : { minScore: 0, maxScore: 100 };
  }, [zoomToData, models, draftScores]);

  const plotted = useMemo(
    () => layoutModelsOnSpectrum(models, draftScores, minScore, maxScore),
    [models, draftScores, minScore, maxScore]
  );

  const selectedModel = useMemo(
    () => models.find((m) => m.modelId === selectedModelId) ?? null,
    [models, selectedModelId]
  );

  const hoveredPlotted = useMemo(
    () => plotted.find((p) => p.model.modelId === hoveredModelId) ?? null,
    [plotted, hoveredModelId]
  );

  const handleSaveScore = async (model: IntelligenceRouterModelRecord) => {
    const score = draftScores[model.modelId] ?? model.intelligenceScore;
    const enabled = draftEnabled[model.modelId] ?? model.enabled;
    setSavingModelId(model.modelId);
    setSavedBanner(null);
    setError(null);
    try {
      const res = await fetch('/api/substrate/intelligence-models/score', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          modelId: model.modelId,
          intelligenceScore: score,
          enabled,
        }),
      });
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
      setSavedBanner(`Saved ${model.displayName} score = ${score}`);
      await loadModels();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save intelligence score.');
    } finally {
      setSavingModelId(null);
    }
  };

  const ticks = useMemo(() => {
    const step = maxScore - minScore <= 40 ? 5 : 10;
    const list: number[] = [];
    for (let v = minScore; v <= maxScore; v += step) list.push(v);
    return list;
  }, [minScore, maxScore]);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-lg font-bold tracking-wider uppercase text-[var(--atax-theme-node-text)] flex items-center gap-2">
            <Gauge className="w-5 h-5 text-[var(--atax-theme-accent)]" />
            Intelligence Score Router
          </h1>
          <p className="text-xs text-[var(--atax-theme-text)]/70 mt-0.5">
            X-axis shows model intelligence score (min → max). Y-axis places models above and below the axis for
            readability. Click any dot to calibrate its score.
          </p>
        </div>
        <label className="flex items-center gap-2 text-xs text-[var(--atax-theme-text)]/80 cursor-pointer select-none">
          <input
            type="checkbox"
            checked={zoomToData}
            onChange={(e) => setZoomToData(e.target.checked)}
            className="accent-[var(--atax-theme-accent)]"
          />
          Zoom axis to model range
        </label>
      </div>

      {error && (
        <div className="rounded-sm border border-rose-500/40 bg-rose-500/10 px-4 py-3 text-sm text-rose-200 flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {savedBanner && (
        <div className="rounded-sm border border-emerald-500/40 bg-emerald-500/10 px-4 py-2.5 text-xs text-emerald-200 flex items-center gap-2">
          <Check className="w-4 h-4 shrink-0" />
          <span>{savedBanner}</span>
        </div>
      )}

      {/* Horizontal Intelligence Spectrum Graph */}
      <div className="rounded-sm border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel)] p-4">
        <div className="flex items-center justify-between text-[11px] uppercase tracking-wider text-[var(--atax-theme-text)]/60 mb-2">
          <span>Min Intelligence ({minScore})</span>
          <span>Model Distribution Around Intelligence Axis</span>
          <span>Max Intelligence ({maxScore})</span>
        </div>

        <div className="relative h-[320px] w-full select-none overflow-hidden rounded-xs border border-[var(--atax-theme-node-border)]/60 bg-[var(--atax-theme-canvas)]">
          {/* Vertical Gridlines & X-Axis Ticks */}
          {ticks.map((tick) => {
            const pct = ((tick - minScore) / Math.max(1, maxScore - minScore)) * 100;
            return (
              <div
                key={tick}
                style={{ left: `${pct}%` }}
                className="absolute top-0 bottom-0 border-l border-dashed border-[var(--atax-theme-node-border)]/35 pointer-events-none"
              >
                <span className="absolute bottom-1.5 -translate-x-1/2 text-[10px] font-mono text-[var(--atax-theme-text)]/55">
                  {tick}
                </span>
              </div>
            );
          })}

          {/* Center Horizontal Intelligence Axis Line */}
          <div className="absolute left-0 right-0 top-1/2 -translate-y-1/2 h-[2px] bg-[var(--atax-theme-accent)]/60 pointer-events-none" />

          {/* Model Dots Placed Above & Below Axis */}
          {plotted.map(({ model, score, xPct, yOffsetPx }) => {
            const isSelected = model.modelId === selectedModelId;
            const isHovered = model.modelId === hoveredModelId;
            const enabled = draftEnabled[model.modelId] ?? model.enabled;
            const color = providerColor(model.providerId);
            const stemHeight = Math.abs(yOffsetPx);
            const stemTop = yOffsetPx < 0 ? `calc(50% + ${yOffsetPx}px)` : '50%';

            return (
              <React.Fragment key={model.modelId}>
                {/* Stem connecting dot to the X-axis */}
                <div
                  style={{
                    left: `${xPct}%`,
                    top: stemTop,
                    height: `${stemHeight}px`,
                  }}
                  className="absolute w-px border-l border-dashed border-[var(--atax-theme-text)]/25 pointer-events-none"
                />

                {/* Model Dot */}
                <button
                  type="button"
                  onClick={() => setSelectedModelId(model.modelId)}
                  onMouseEnter={() => setHoveredModelId(model.modelId)}
                  onMouseLeave={() => setHoveredModelId((cur) => (cur === model.modelId ? null : cur))}
                  aria-label={`${model.displayName} (${model.providerId}) score ${score}`}
                  style={{
                    left: `${xPct}%`,
                    top: `calc(50% + ${yOffsetPx}px)`,
                    backgroundColor: color,
                  }}
                  className={`absolute -translate-x-1/2 -translate-y-1/2 rounded-full transition-transform cursor-pointer ${
                    isSelected || isHovered ? 'w-4 h-4 ring-2 ring-white z-20 scale-110' : 'w-3 h-3 z-10'
                  } ${enabled ? 'opacity-95' : 'opacity-35'}`}
                />
              </React.Fragment>
            );
          })}

          {/* Hover Tooltip */}
          {hoveredPlotted && (
            <div
              style={{
                left: `${Math.min(82, Math.max(18, hoveredPlotted.xPct))}%`,
                top: hoveredPlotted.yOffsetPx < 0 ? 'calc(50% + 16px)' : '12px',
              }}
              className="absolute -translate-x-1/2 z-30 pointer-events-none rounded-xs border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel-strong)] px-3 py-2 shadow-lg text-xs max-w-[260px]"
            >
              <div className="font-semibold text-[var(--atax-theme-node-text)] truncate">
                {hoveredPlotted.model.displayName}
              </div>
              <div className="font-mono text-[10px] text-[var(--atax-theme-text)]/65 truncate">
                {hoveredPlotted.model.providerId} · {hoveredPlotted.model.modelId}
              </div>
              <div className="mt-1 flex items-center gap-3 text-[11px]">
                <span className="font-mono font-bold text-[var(--atax-theme-accent)]">
                  Score: {hoveredPlotted.score}
                </span>
                <span className="text-[var(--atax-theme-text)]/70">
                  Safe calls: {hoveredPlotted.model.remainingSafeCalls}
                </span>
              </div>
            </div>
          )}
        </div>

        {/* Provider Legend */}
        <div className="mt-3 flex flex-wrap items-center gap-3 text-[11px] text-[var(--atax-theme-text)]/75">
          {Array.from(new Set(models.map((m) => m.providerId))).map((pid) => (
            <span key={pid} className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: providerColor(pid) }} />
              {pid}
            </span>
          ))}
        </div>
      </div>

      {/* Selected Model Score Calibrator */}
      {selectedModel && (
        <div className="rounded-sm border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel)] p-4">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div>
              <div className="text-xs uppercase tracking-wider text-[var(--atax-theme-text)]/60">
                Selected Model Calibration
              </div>
              <div className="text-sm font-bold text-[var(--atax-theme-node-text)] mt-0.5">
                {selectedModel.displayName}{' '}
                <span className="font-mono text-xs font-normal text-[var(--atax-theme-text)]/70">
                  ({selectedModel.providerId} / {selectedModel.modelId})
                </span>
              </div>
              <div className="text-[11px] text-[var(--atax-theme-text)]/65 mt-0.5">
                Capabilities: {selectedModel.capabilities.join(', ') || 'general'} · Version:{' '}
                {selectedModel.scoreVersion}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <input
                type="range"
                min={0}
                max={100}
                step={1}
                value={draftScores[selectedModel.modelId] ?? selectedModel.intelligenceScore}
                onChange={(e) =>
                  setDraftScores((prev) => ({ ...prev, [selectedModel.modelId]: Number(e.target.value) }))
                }
                aria-label="Intelligence score slider"
                className="w-40 accent-[var(--atax-theme-accent)]"
              />
              <input
                type="number"
                min={0}
                max={100}
                step={0.5}
                value={draftScores[selectedModel.modelId] ?? selectedModel.intelligenceScore}
                onChange={(e) =>
                  setDraftScores((prev) => ({
                    ...prev,
                    [selectedModel.modelId]: Math.min(100, Math.max(0, Number(e.target.value) || 0)),
                  }))
                }
                aria-label="Intelligence score input"
                className="w-20 rounded-xs border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas)] px-2 py-1 text-xs font-mono text-[var(--atax-theme-node-text)]"
              />
              <label className="flex items-center gap-1.5 text-xs text-[var(--atax-theme-text)]/80">
                <input
                  type="checkbox"
                  checked={draftEnabled[selectedModel.modelId] ?? selectedModel.enabled}
                  onChange={(e) =>
                    setDraftEnabled((prev) => ({ ...prev, [selectedModel.modelId]: e.target.checked }))
                  }
                  className="accent-[var(--atax-theme-accent)]"
                />
                Enabled
              </label>
              <button
                type="button"
                disabled={savingModelId === selectedModel.modelId}
                onClick={() => void handleSaveScore(selectedModel)}
                className="inline-flex items-center gap-1.5 rounded-xs border border-[var(--atax-theme-accent)] bg-[var(--atax-theme-accent)]/20 px-3 py-1.5 text-xs font-semibold text-[var(--atax-theme-node-text)] hover:bg-[var(--atax-theme-accent)]/30 disabled:opacity-50 cursor-pointer"
              >
                <Save className="w-3.5 h-3.5" />
                {savingModelId === selectedModel.modelId ? 'Saving...' : 'Save Score'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* All Models Table */}
      <div className="rounded-sm border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel)] overflow-x-auto">
        <table className="w-full text-left border-collapse text-xs">
          <thead>
            <tr className="border-b border-[var(--atax-theme-node-border)] text-[11px] uppercase tracking-wider text-[var(--atax-theme-text)]/60">
              <th className="py-2.5 px-3">Model</th>
              <th className="py-2.5 px-3">Provider</th>
              <th className="py-2.5 px-3">Score (0–100)</th>
              <th className="py-2.5 px-3 text-right">Accounts</th>
              <th className="py-2.5 px-3 text-right">Safe Remaining</th>
              <th className="py-2.5 px-3">Enabled</th>
              <th className="py-2.5 px-3 text-right">Action</th>
            </tr>
          </thead>
          <tbody>
            {models.map((m) => {
              const score = draftScores[m.modelId] ?? m.intelligenceScore;
              const enabled = draftEnabled[m.modelId] ?? m.enabled;
              const dirty =
                score !== m.intelligenceScore || enabled !== m.enabled;
              return (
                <tr
                  key={m.modelId}
                  onClick={() => setSelectedModelId(m.modelId)}
                  className={`border-b border-[var(--atax-theme-node-border)]/50 cursor-pointer ${
                    selectedModelId === m.modelId
                      ? 'bg-[var(--atax-theme-accent)]/10'
                      : 'hover:bg-[var(--atax-theme-canvas-panel-strong)]/40'
                  }`}
                >
                  <td className="py-2 px-3">
                    <div className="font-medium text-[var(--atax-theme-node-text)]">{m.displayName}</div>
                    <div className="font-mono text-[10px] text-[var(--atax-theme-text)]/55">{m.modelId}</div>
                  </td>
                  <td className="py-2 px-3">
                    <span className="inline-flex items-center gap-1.5 font-mono text-[11px]">
                      <span
                        className="w-2 h-2 rounded-full"
                        style={{ backgroundColor: providerColor(m.providerId) }}
                      />
                      {m.providerId}
                    </span>
                  </td>
                  <td className="py-2 px-3" onClick={(e) => e.stopPropagation()}>
                    <input
                      type="number"
                      min={0}
                      max={100}
                      step={0.5}
                      value={score}
                      onChange={(e) =>
                        setDraftScores((prev) => ({
                          ...prev,
                          [m.modelId]: Math.min(100, Math.max(0, Number(e.target.value) || 0)),
                        }))
                      }
                      aria-label={`Score for ${m.modelId}`}
                      className="w-20 rounded-xs border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas)] px-2 py-1 text-xs font-mono text-[var(--atax-theme-node-text)]"
                    />
                  </td>
                  <td className="py-2 px-3 text-right font-mono">{m.accountCount}</td>
                  <td className="py-2 px-3 text-right font-mono">{m.remainingSafeCalls}</td>
                  <td className="py-2 px-3" onClick={(e) => e.stopPropagation()}>
                    <input
                      type="checkbox"
                      checked={enabled}
                      onChange={(e) =>
                        setDraftEnabled((prev) => ({ ...prev, [m.modelId]: e.target.checked }))
                      }
                      aria-label={`Enable ${m.modelId}`}
                      className="accent-[var(--atax-theme-accent)]"
                    />
                  </td>
                  <td className="py-2 px-3 text-right" onClick={(e) => e.stopPropagation()}>
                    <button
                      type="button"
                      disabled={!dirty || savingModelId === m.modelId}
                      onClick={() => void handleSaveScore(m)}
                      className="px-2.5 py-1 rounded-xs border border-[var(--atax-theme-node-border)] text-[11px] font-medium hover:border-[var(--atax-theme-accent)] disabled:opacity-40 cursor-pointer"
                    >
                      {savingModelId === m.modelId ? 'Saving...' : 'Save'}
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
