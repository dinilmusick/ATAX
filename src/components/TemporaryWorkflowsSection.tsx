import React, { useEffect, useState } from 'react';
import { Clock, History, Save, X } from 'lucide-react';
import { IconButton } from './IconButton';
import { Button } from './ui/Button';
import { Surface } from './ui/Surface';
import { StatusLed } from './StatusLed';
import type { TemporaryWorkflowSummary } from '../types/substrate';
import { ConstellationTileGrid } from './ConstellationTileGrid';
import { shortConstellationLabel } from '../utils/constellationLayout';

interface TemporaryWorkflowsSectionProps {
  refreshTick?: number;
  onPromoteWorkflow: (workflow: TemporaryWorkflowSummary) => void;
}

export function TemporaryWorkflowsSection({
  refreshTick = 0,
  onPromoteWorkflow,
}: TemporaryWorkflowsSectionProps) {
  const [temporaryWorkflows, setTemporaryWorkflows] = useState<TemporaryWorkflowSummary[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selectedTempWorkflow, setSelectedTempWorkflow] = useState<TemporaryWorkflowSummary | null>(null);
  const [inspectedCheckpoint, setInspectedCheckpoint] = useState<{ label: string; payload: unknown } | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    setLoadError(null);
    fetch('/api/substrate/workflows/temporary', { signal: controller.signal, cache: 'no-store' })
      .then(async (res) => {
        if (!res.ok) {
          throw new Error(`HTTP ${res.status}`);
        }
        return (await res.json().catch(() => null)) as { workflows?: TemporaryWorkflowSummary[] } | null;
      })
      .then((data) => {
        if (data && Array.isArray(data.workflows)) {
          setTemporaryWorkflows(data.workflows);
        } else {
          setTemporaryWorkflows([]);
          setLoadError('Invalid payload from /api/substrate/workflows/temporary.');
        }
      })
      .catch((err) => {
        if (controller.signal.aborted) return;
        setLoadError(
          err instanceof Error
            ? `Unable to load temporary workflows (${err.message}).`
            : 'Unable to load temporary workflows.',
        );
      });
    return () => controller.abort();
  }, [refreshTick]);

  return (
    <section aria-label="Recent and Temporary Workflows" className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <History className="w-4 h-4 text-[var(--atax-theme-accent)]" aria-hidden="true" />
          <h3 className="atax-text-label font-semibold uppercase tracking-wider text-[var(--atax-theme-text)]">
            Recent / Temporary Workflows
          </h3>
          <span className="text-[11px] font-mono text-[var(--atax-theme-text-muted)]">
            24h ledger · {temporaryWorkflows.length}
          </span>
        </div>
      </div>

      {loadError ? (
        <Surface variant="section" themeSurface={false} className="p-4 border-rose-500/40">
          <div role="alert" className="text-xs text-rose-200 font-mono">
            {loadError}
          </div>
        </Surface>
      ) : temporaryWorkflows.length === 0 ? (
        <Surface variant="section" themeSurface={false} className="p-4 border-[var(--atax-theme-grid)]">
          <div className="text-xs text-[var(--atax-theme-text-muted)]">
            No active temporary workflows in the last 24 hours. Agent-executed temporary workflows appear here with live WorkSocket LED status, run history, and opt-in checkpoints.
          </div>
        </Surface>
      ) : (
        <ConstellationTileGrid
          compact
          showThemeSwitcher={false}
          ariaLabel="Temporary Workflows Constellation Menu"
          selectedItemId={selectedTempWorkflow?.id ?? null}
          hoverHint="Hover for status · Click to inspect runs"
          groups={[
            {
              id: 'temporary-workflows',
              label: `Temporary Workflows (${temporaryWorkflows.length})`,
              subtitle: '24h execution ledger',
              motif: 'flow',
              tone: 'accent',
              items: temporaryWorkflows.map((twf) => ({
                id: twf.id,
                title: twf.name || twf.id,
                shortLabel: shortConstellationLabel(twf.name || twf.id, 14),
                subtitle: `Revision ${twf.revision}`,
                description: `Status: ${twf.status} · Updated ${new Date(twf.updatedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`,
                statusLabel: twf.status,
                meta: `${twf.runs?.length ?? 0} run${(twf.runs?.length ?? 0) === 1 ? '' : 's'}`,
                icon: <Clock className="w-5 h-5" aria-hidden="true" />,
                selected: selectedTempWorkflow?.id === twf.id,
                ariaLabel: `Inspect temporary workflow ${twf.name || twf.id}`,
                onClick: () => {
                  setSelectedTempWorkflow(twf);
                  setInspectedCheckpoint(null);
                },
                onDoubleClick: () => {
                  setSelectedTempWorkflow(twf);
                  setInspectedCheckpoint(null);
                },
              })),
            },
          ]}
        />
      )}

      {selectedTempWorkflow && (
        <Surface variant="section" className="border-[var(--atax-theme-accent)] p-4 space-y-3">
          <div className="flex items-start justify-between gap-3">
            <div className="space-y-1">
              <div className="flex items-center gap-2">
                <StatusLed status={selectedTempWorkflow.status} size="md" />
                <span className="font-semibold text-sm text-[var(--atax-theme-text)]">
                  {selectedTempWorkflow.name || selectedTempWorkflow.id}
                </span>
                <span className="font-mono text-xs text-[var(--atax-theme-text-muted)]">
                  {selectedTempWorkflow.id} · rev {selectedTempWorkflow.revision}
                </span>
              </div>
              {selectedTempWorkflow.expiresAt && (
                <div className="text-[11px] text-[var(--atax-theme-text-muted)]">
                  Expires: {new Date(selectedTempWorkflow.expiresAt).toLocaleString()}
                </div>
              )}
            </div>
            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="softAccent"
                size="sm"
                onClick={() => onPromoteWorkflow(selectedTempWorkflow)}
              >
                <Save className="w-3.5 h-3.5 mr-1" aria-hidden="true" />
                Save Workflow
              </Button>
              <IconButton
                label="Close inspector"
                size="icon"
                variant="ghost"
                themeSurface={false}
                onClick={() => {
                  setSelectedTempWorkflow(null);
                  setInspectedCheckpoint(null);
                }}
              >
                <X className="w-4 h-4" />
              </IconButton>
            </div>
          </div>

          <div className="space-y-2">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-[var(--atax-theme-text-muted)]">
              Run History ({selectedTempWorkflow.runs?.length ?? 0})
            </div>
            {(selectedTempWorkflow.runs || []).length === 0 ? (
              <div className="text-xs text-[var(--atax-theme-text-muted)]">No execution runs recorded yet.</div>
            ) : (
              <div className="space-y-1.5">
                {(selectedTempWorkflow.runs || []).map((run) => (
                  <div
                    key={run.id}
                    className="flex flex-wrap items-center justify-between gap-2 px-2.5 py-1.5 rounded-xs border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel)] text-xs"
                  >
                    <div className="flex items-center gap-2">
                      <StatusLed status={run.status} size="sm" />
                      <span className="font-mono">{run.id}</span>
                      <span className="text-[var(--atax-theme-text-muted)]">rev {run.workflowRevision}</span>
                      <span className="text-[var(--atax-theme-text-muted)]">{run.durationMs}ms</span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      {(run.checkpoints || []).map((cp) => (
                        <button
                          key={cp.checkpointId}
                          type="button"
                          onClick={async () => {
                            try {
                              const res = await fetch(
                                `/api/substrate/workflows/temporary/${encodeURIComponent(selectedTempWorkflow.id)}/runs/${encodeURIComponent(run.id)}/checkpoints/${encodeURIComponent(cp.nodeId)}/${cp.phase}`
                              );
                              if (res.ok) {
                                const data = (await res.json()) as { checkpoint?: { payload?: unknown } };
                                setInspectedCheckpoint({
                                  label: `${cp.nodeId} (${cp.phase})`,
                                  payload: data.checkpoint?.payload,
                                });
                              }
                            } catch {
                              // ignore fetch failure
                            }
                          }}
                          className="px-1.5 py-0.5 text-[10px] font-mono rounded-xs border border-[var(--atax-theme-accent)] text-[var(--atax-theme-accent)] hover:bg-[var(--atax-theme-accent)]/10 cursor-pointer"
                        >
                          {cp.nodeId}:{cp.phase}
                        </button>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            )}
            {inspectedCheckpoint && (
              <div className="p-2.5 rounded-xs border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel-strong)] space-y-1">
                <div className="text-[11px] font-mono text-[var(--atax-theme-accent)]">
                  Checkpoint: {inspectedCheckpoint.label}
                </div>
                <pre className="text-[11px] font-mono overflow-x-auto max-h-40 text-[var(--atax-theme-text)]">
                  {JSON.stringify(inspectedCheckpoint.payload, null, 2)}
                </pre>
              </div>
            )}
          </div>
        </Surface>
      )}
    </section>
  );
}
