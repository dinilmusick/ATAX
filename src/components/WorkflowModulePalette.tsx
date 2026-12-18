import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  Brain,
  Cpu,
  Droplets,
  Flame,
  MessageSquare,
  Mountain,
  Plus,
  Search,
  ShieldAlert,
  Workflow,
  X,
} from 'lucide-react';
import type { AtaxModuleId } from '../types/substrate';
import type {
  DiscoveredWorkflowOperation,
  WorkflowModuleCategoryCatalog,
} from '../utils/workflowModuleCatalog';
import { Surface, TextInput } from './ui/Surface';
import { Button } from './ui/Button';

interface WorkflowModulePaletteProps {
  categories: WorkflowModuleCategoryCatalog[];
  onSelectOperation: (op: DiscoveredWorkflowOperation) => void;
  onClose: () => void;
}

const MODULE_ICON_MAP: Record<AtaxModuleId, React.ComponentType<{ className?: string }>> = {
  techne: Workflow,
  neura: Brain,
  hydra: Droplets,
  ferna: Flame,
  terra: Mountain,
  agora: MessageSquare,
};

const PERMISSION_BADGE_CLASS: Record<string, string> = {
  read: 'bg-emerald-950/60 text-emerald-300 border-emerald-700/50',
  write: 'bg-amber-950/60 text-amber-200 border-amber-700/50',
  execute: 'bg-sky-950/60 text-sky-200 border-sky-700/50',
  destructive: 'bg-rose-950/70 text-rose-200 border-rose-700/60',
};

export function WorkflowModulePalette({
  categories,
  onSelectOperation,
  onClose,
}: WorkflowModulePaletteProps) {
  const [selectedModule, setSelectedModule] = useState<AtaxModuleId>('techne');
  const [query, setQuery] = useState('');

  const activeCategory = useMemo(
    () => categories.find((c) => c.moduleId === selectedModule) ?? categories[0],
    [categories, selectedModule]
  );

  const filteredOps = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = activeCategory?.operations ?? [];
    if (!q) return list;
    return list.filter((op) =>
      `${op.label} ${op.operation} ${op.description} ${op.nodeKind}`.toLowerCase().includes(q)
    );
  }, [activeCategory, query]);

  return (
    <Surface
      variant="panel"
      data-testid="workflow-module-palette"
      className="absolute right-3 top-14 z-50 w-[440px] max-w-[calc(100vw-2rem)] p-3 space-y-2.5 shadow-2xl border-[var(--atax-theme-accent)]"
    >
      <div className="flex items-center justify-between gap-2 border-b border-[var(--atax-theme-node-border)] pb-2">
        <div>
          <div className="text-xs font-mono font-semibold uppercase tracking-wider text-[var(--atax-theme-node-text)]">
            Add Module Graph Node
          </div>
          <div className="text-[10px] text-[var(--atax-theme-text-muted)]">
            Discovered registered operations by ATAX 3.0 module
          </div>
        </div>
        <button
          type="button"
          aria-label="Close module node palette"
          onClick={onClose}
          className="p-1 rounded-xs text-[var(--atax-theme-text-muted)] hover:text-[var(--atax-theme-node-text)] cursor-pointer"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* 6 Canonical Module Category Tabs */}
      <div
        role="tablist"
        aria-label="Workflow module node categories"
        className="grid grid-cols-3 gap-1"
      >
        {categories.map((cat) => {
          const Icon = MODULE_ICON_MAP[cat.moduleId];
          const isActive = cat.moduleId === activeCategory?.moduleId;
          return (
            <button
              key={cat.moduleId}
              type="button"
              role="tab"
              aria-selected={isActive}
              data-testid={`palette-cat-${cat.moduleId}`}
              onClick={() => setSelectedModule(cat.moduleId)}
              className={`flex items-center justify-between gap-1.5 px-2 py-1.5 rounded-xs border text-[11px] font-mono transition-colors cursor-pointer ${
                isActive
                  ? 'bg-[var(--atax-theme-canvas-panel-strong)] border-[var(--atax-theme-accent)] text-[var(--atax-theme-node-text)] font-semibold'
                  : 'border-[var(--atax-theme-node-border)] text-[var(--atax-theme-text-muted)] hover:text-[var(--atax-theme-node-text)]'
              }`}
            >
              <span className="inline-flex items-center gap-1.5 min-w-0">
                <Icon className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">{cat.name}</span>
              </span>
              <span className="text-[10px] opacity-75">{cat.operations.length}</span>
            </button>
          );
        })}
      </div>

      {/* Search within selected module */}
      <div className="relative">
        <Search className="w-3.5 h-3.5 text-[var(--atax-theme-text-muted)] absolute left-2.5 top-1/2 -translate-y-1/2" />
        <TextInput
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={`Filter ${activeCategory?.name || 'module'} operations...`}
          aria-label="Filter module operations"
          className="w-full text-xs pl-8 pr-2 py-1.5 rounded-xs"
        />
      </div>

      {/* Discovered Operations List */}
      <div className="max-h-64 overflow-y-auto space-y-1.5 pr-0.5">
        {filteredOps.map((op) => (
          <Button
            key={op.id}
            variant="menuItem"
            size="none"
            fullWidth
            data-testid={`palette-op-${op.id}`}
            onClick={() => {
              onSelectOperation(op);
              onClose();
            }}
            className="flex-col items-stretch px-2.5 py-2 rounded-xs border border-[var(--atax-theme-node-border)]/70 hover:border-[var(--atax-theme-accent)] space-y-1 text-left"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--atax-theme-node-text)] truncate">
                {op.nodeKind === 'capability_endpoint' ? (
                  <Cpu className="w-3.5 h-3.5 text-sky-400 shrink-0" />
                ) : op.nodeKind === 'sub_workflow' ? (
                  <Workflow className="w-3.5 h-3.5 text-violet-400 shrink-0" />
                ) : (
                  <Plus className="w-3.5 h-3.5 text-[var(--atax-theme-accent)] shrink-0" />
                )}
                <span className="truncate">{op.label}</span>
              </span>
              <div className="flex items-center gap-1 shrink-0">
                <span
                  className={`px-1.5 py-0.5 rounded-xs border text-[9px] font-mono uppercase ${
                    PERMISSION_BADGE_CLASS[op.permissionScope] || PERMISSION_BADGE_CLASS.read
                  }`}
                >
                  {op.permissionScope}
                </span>
                {op.requiresConfirmation && (
                  <span
                    title="Requires explicit confirmation before execution"
                    className="inline-flex items-center gap-0.5 px-1 py-0.5 rounded-xs border border-amber-700/60 bg-amber-950/60 text-amber-200 text-[9px] font-mono"
                  >
                    <ShieldAlert className="w-2.5 h-2.5" />
                    Confirm
                  </span>
                )}
              </div>
            </div>
            <div className="text-[10px] text-[var(--atax-theme-text-muted)] line-clamp-2">
              {op.description}
            </div>
            <div className="flex items-center justify-between gap-2 text-[9px] font-mono text-[var(--atax-theme-text-muted)] opacity-85">
              <span>
                {op.nodeKind} · {op.operation}
              </span>
              <span className="truncate">
                {op.inputPorts.join(', ')} → {op.outputPorts.join(', ')}
              </span>
            </div>
          </Button>
        ))}

        {filteredOps.length === 0 && (
          <div className="rounded-xs border border-dashed border-[var(--atax-theme-node-border)] p-3 text-center text-xs text-[var(--atax-theme-text-muted)]">
            {activeCategory && activeCategory.operations.length === 0
              ? `No registered ${activeCategory.name} workflow operations discovered.`
              : `No matching ${activeCategory?.name || ''} operations for "${query}".`}
          </div>
        )}
      </div>

      {/* Excluded cyclic workflows notice (Techne) */}
      {activeCategory?.excludedCyclicWorkflows &&
        activeCategory.excludedCyclicWorkflows.length > 0 && (
          <div className="rounded-xs border border-amber-700/50 bg-amber-950/30 px-2.5 py-2 text-[10px] text-amber-200 space-y-1">
            <div className="flex items-center gap-1.5 font-mono font-semibold uppercase">
              <AlertTriangle className="w-3 h-3 shrink-0" />
              Cycle-Blocked Nested Workflows ({activeCategory.excludedCyclicWorkflows.length})
            </div>
            {activeCategory.excludedCyclicWorkflows.slice(0, 3).map((cw) => (
              <div key={cw.workflowId} className="truncate opacity-90">
                • {cw.workflowName}: {cw.reason}
              </div>
            ))}
          </div>
        )}

      {/* Honest pending backend notice (never invents speculative operations) */}
      {activeCategory?.pendingBackendNotice && (
        <div
          data-testid={`palette-notice-${activeCategory.moduleId}`}
          className="rounded-xs border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas)]/70 px-2.5 py-2 text-[10px] text-[var(--atax-theme-text-muted)]"
        >
          {activeCategory.pendingBackendNotice}
        </div>
      )}
    </Surface>
  );
}
