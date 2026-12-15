import React, { useEffect, useState } from 'react';
import { Clock, History, Save, X } from 'lucide-react';
import { IconButton } from './IconButton';
import { Button } from './ui/Button';
import { Surface } from './ui/Surface';
import { StatusLed } from './StatusLed';
import type { TemporaryWorkflowSummary } from '../types/substrate';

interface TemporaryWorkflowsSectionProps {
  refreshTick?: number;
  onPromoteWorkflow: (workflow: TemporaryWorkflowSummary) => void;
}

export function TemporaryWorkflowsSection({
  refreshTick = 0,
  onPromoteWorkflow,
}: TemporaryWorkflowsSectionProps) {
  const [temporaryWorkflows, setTemporaryWorkflows] = useState<TemporaryWorkflowSummary[]>([]);
  const [selectedTempWorkflow, setSelectedTempWorkflow] = useState<TemporaryWorkflowSummary | null>(null);
  const [inspectedCheckpoint, setInspectedCheckpoint] = useState<{ label: string; payload: unknown } | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    fetch('/api/substrate/workflows/temporary', { signal: controller.signal })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { workflows?: TemporaryWorkflowSummary[] } | null) => {
        if (data && Array.isArray(data.workflows)) {
          setTemporaryWorkflows(data.workflows);
        }
      })
      .catch(() => {
        // ignore abort/network error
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

      {temporaryWorkflows.length === 0 ? (
        <Surface variant="section" themeSurface={false} className="p-4 border-[var(--atax-theme-grid)]">
          <div className="text-xs text-[var(--atax-theme-text-muted)]">
            No active temporary workflows in the last 24 hours. Agent-executed temporary workflows appear here with live WorkSocket LED status, run history, and opt-in checkpoints.
          </div>
        </Surface>
      ) : (
        <Surface variant="section" className="border-[var(--atax-theme-grid)] p-3">
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-3">
            {temporaryWorkflows.map((twf) => (
              <button
                key={twf.id}
                type="button"
                onClick={() => {
                  setSelectedTempWorkflow(twf);
                  setInspectedCheckpoint(null);
                }}
                aria-label={`Inspect temporary workflow ${twf.name || twf.id}`}
                className={`relative h-[108px] rounded-xs border p-2.5 text-left flex flex-col justify-between transition-colors cursor-pointer bg-[var(--atax-theme-canvas-panel-strong)] ${
                  selectedTempWorkflow?.id === twf.id
                    ? 'border-[var(--atax-theme-accent)]'
                    : 'border-[var(--atax-theme-node-border)] hover:border-[var(--atax-theme-accent)]'
                }`}
              >
                <div className="flex items-center justify-between gap-1.5">
                  <span className="font-mono text-[10px] text-[var(--atax-theme-text-muted)] truncate">
                    {twf.id}
                  </span>
                  <StatusLed status={twf.status} size="sm" testId={`temp-wf-led-${twf.id}`} />
                </div>
                <div className="atax-text-node-title font-semibold text-xs text-[var(--atax-theme-node-text)] line-clamp-2">
                  {twf.name || twf.id}
                </div>
                <div className="flex items-center justify-between text-[10px] text-[var(--atax-theme-text-muted)]">
                  <span>rev {twf.revision}</span>
                  <span className="inline-flex items-center gap-1">
                    <Clock className="w-2.5 h-2.5" aria-hidden="true" />
                    {new Date(twf.updatedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                  </span>
                </div>
              </button>
            ))}
          </div>
        </Surface>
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
