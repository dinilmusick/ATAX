import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  Bot,
  Box,
  BoxSelect,
  ChevronRight,
  Code2,
  Cpu,
  GitBranch,
  GitMerge,
  Info,
  PlusSquare,
  RotateCcw,
  Search,
  ShieldCheck,
  Split,
  StickyNote,
  Trash2,
  UserCheck,
  Workflow,
} from 'lucide-react';
import type {
  BranchingNodeKind,
  CapabilityRecord,
  ObjectVariableItem,
  WorkflowDefinition,
} from '../types/substrate';
import {
  filterCapabilitiesByQuery,
  filterWorkflowsByQuery,
  type CompatibleSpawnOption,
  type HandleDragOrigin,
} from '../utils/graphSpawn';
import { parseTypedHandle } from '../utils/executionProjection';

export type ContextMenuState =
  | {
      kind: 'pane';
      clientX: number;
      clientY: number;
      flowX: number;
      flowY: number;
    }
  | {
      kind: 'handle_spawn';
      clientX: number;
      clientY: number;
      flowX: number;
      flowY: number;
      origin: HandleDragOrigin;
      options: CompatibleSpawnOption[];
    }
  | {
      kind: 'node';
      clientX: number;
      clientY: number;
      nodeId: string;
      nodeType: string;
      nodeLabel: string;
      isDeletable: boolean;
      flowX?: number;
      flowY?: number;
    }
  | {
      kind: 'edge';
      clientX: number;
      clientY: number;
      edgeId: string;
      edgeLabel?: string;
      isCustomEdge: boolean;
    }
  | null;

interface GraphContextMenuProps {
  menu: ContextMenuState;
  domainAddLabel: string;
  domainAddMode?: 'single' | 'task_split' | 'none';
  parentPortVariables?: ObjectVariableItem[];
  scopedVariablesInScope?: ObjectVariableItem[];
  capabilities?: CapabilityRecord[];
  workflows?: WorkflowDefinition[];
  onClose: () => void;
  onAddDomainNode: (flowX: number, flowY: number) => void;
  onAddAgentTask?: (flowX: number, flowY: number) => void;
  onAddHumanTask?: (flowX: number, flowY: number) => void;
  onAddBranchingNode: (kind: BranchingNodeKind, flowX: number, flowY: number) => void;
  onAddStickyNote: (flowX: number, flowY: number) => void;
  onAddGroupingBox: (flowX: number, flowY: number) => void;
  onAddEvalNode?: (flowX: number, flowY: number) => void;
  onAddScriptNode?: (flowX: number, flowY: number) => void;
  onSpawnScopedVariable?: (
    variable: ObjectVariableItem,
    operation: 'get' | 'set',
    flowX: number,
    flowY: number
  ) => void;
  onSelectSpawnOption?: (
    origin: HandleDragOrigin,
    option: CompatibleSpawnOption,
    flowX: number,
    flowY: number
  ) => void;
  onInspectNode?: (nodeId: string) => void;
  onDeleteNode?: (nodeId: string) => void;
  onResetNodePosition?: (nodeId: string) => void;
  onDeleteEdge?: (edgeId: string) => void;
}

function renderSpawnOptionIcon(option: CompatibleSpawnOption) {
  if (option.actionType === 'break_var_output') {
    return <Split className="w-3.5 h-3.5 text-[#38BDF8] shrink-0" />;
  }
  if (option.actionType === 'break_var_input') {
    return <GitMerge className="w-3.5 h-3.5 text-[#F59E0B] shrink-0" />;
  }
  if (option.actionType === 'spawn_agent_task') {
    return <Bot className="w-3.5 h-3.5 text-[#38BDF8] shrink-0" />;
  }
  if (option.actionType === 'spawn_human_task') {
    return <UserCheck className="w-3.5 h-3.5 text-[#F59E0B] shrink-0" />;
  }
  if (option.actionType === 'spawn_var_get' || option.actionType === 'spawn_var_set') {
    return (
      <Box
        className="w-3.5 h-3.5 shrink-0"
        style={{ color: option.actionType === 'spawn_var_set' ? '#F59E0B' : '#14B8A6' }}
      />
    );
  }
  if (option.actionType === 'spawn_eval') {
    return <ShieldCheck className="w-3.5 h-3.5 text-[#A855F7] shrink-0" />;
  }
  if (option.actionType === 'spawn_sticky') {
    return <StickyNote className="w-3.5 h-3.5 text-[#FDE047] shrink-0" />;
  }
  if (option.actionType === 'spawn_branching') {
    if (option.branchKind === 'multi_in_single_out') {
      return <GitMerge className="w-3.5 h-3.5 text-[#06B6D4] shrink-0" />;
    }
    if (option.branchKind === 'single_in_multi_out') {
      return <GitBranch className="w-3.5 h-3.5 text-[#F43F5E] shrink-0" />;
    }
    return <Split className="w-3.5 h-3.5 text-[#84CC16] shrink-0" />;
  }
  if (option.actionType === 'split_workflow_aspect') {
    return <Workflow className="w-3.5 h-3.5 text-[var(--atax-theme-accent)] shrink-0" />;
  }
  if (option.actionType === 'spawn_workflow_capability') {
    return <Cpu className="w-3.5 h-3.5 text-[var(--atax-theme-accent)] shrink-0" />;
  }
  if (option.actionType === 'spawn_workflow_subworkflow') {
    return <Workflow className="w-3.5 h-3.5 text-[#A78BFA] shrink-0" />;
  }
  return <PlusSquare className="w-3.5 h-3.5 shrink-0" style={{ color: option.accentColor }} />;
}

export function GraphContextMenu({
  menu,
  domainAddLabel,
  domainAddMode = 'single',
  parentPortVariables = [],
  scopedVariablesInScope = [],
  capabilities = [],
  workflows = [],
  onClose,
  onAddDomainNode,
  onAddAgentTask,
  onAddHumanTask,
  onAddBranchingNode,
  onAddStickyNote,
  onAddGroupingBox,
  onAddEvalNode,
  onAddScriptNode,
  onSpawnScopedVariable,
  onSelectSpawnOption,
  onInspectNode,
  onDeleteNode,
  onResetNodePosition,
  onDeleteEdge,
}: GraphContextMenuProps) {
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [capPickerMode, setCapPickerMode] = useState<'root' | 'capability' | 'workflow'>('root');
  const [pickerQuery, setPickerQuery] = useState('');

  useEffect(() => {
    setCapPickerMode('root');
    setPickerQuery('');
  }, [menu]);

  useEffect(() => {
    if (!menu) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    const handlePointer = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKey);
    window.addEventListener('mousedown', handlePointer);
    return () => {
      window.removeEventListener('keydown', handleKey);
      window.removeEventListener('mousedown', handlePointer);
    };
  }, [menu, onClose]);

  const isCapHandleSpawn = Boolean(
    menu &&
      menu.kind === 'handle_spawn' &&
      menu.origin.handleType === 'target' &&
      parseTypedHandle(menu.origin.handleId).role === 'in-cap'
  );

  const filteredCapabilities = useMemo(
    () => filterCapabilitiesByQuery(capabilities, pickerQuery),
    [capabilities, pickerQuery]
  );

  const filteredWorkflows = useMemo(
    () => filterWorkflowsByQuery(workflows, pickerQuery),
    [workflows, pickerQuery]
  );

  if (!menu) return null;

  const menuWidth = isCapHandleSpawn ? 304 : menu.kind === 'handle_spawn' ? 284 : 256;
  const estimatedHeight =
    isCapHandleSpawn
      ? capPickerMode === 'root'
        ? 156
        : 360
      : menu.kind === 'handle_spawn'
        ? Math.min(420, 72 + menu.options.length * 42)
        : menu.kind === 'pane'
          ? Math.min(580, 400 + (parentPortVariables.length + scopedVariablesInScope.length) * 40)
          : 160;
  const left =
    typeof window !== 'undefined'
      ? Math.min(menu.clientX, Math.max(8, window.innerWidth - menuWidth - 12))
      : menu.clientX;
  const top =
    typeof window !== 'undefined'
      ? Math.min(menu.clientY, Math.max(8, window.innerHeight - estimatedHeight - 12))
      : menu.clientY;

  const renderDomainAddEntries = (flowX: number, flowY: number, compact = false) => {
    if (domainAddMode === 'none') {
      return null;
    }
    if (domainAddMode === 'task_split' && onAddAgentTask && onAddHumanTask) {
      return (
        <>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              onAddAgentTask(flowX, flowY);
              onClose();
            }}
            className={`w-full px-3 ${compact ? 'py-1.5' : 'py-2'} flex items-center gap-2.5 text-left hover:bg-[var(--atax-theme-canvas-panel-strong)] text-[var(--atax-theme-node-text)] transition-colors cursor-pointer`}
          >
            <Bot className="w-3.5 h-3.5 text-[#38BDF8] shrink-0" />
            <span>Add Agent Task</span>
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              onAddHumanTask(flowX, flowY);
              onClose();
            }}
            className={`w-full px-3 ${compact ? 'py-1.5' : 'py-2'} flex items-center gap-2.5 text-left hover:bg-[var(--atax-theme-canvas-panel-strong)] text-[var(--atax-theme-node-text)] transition-colors cursor-pointer`}
          >
            <UserCheck className="w-3.5 h-3.5 text-[#F59E0B] shrink-0" />
            <span>Add Human Task</span>
          </button>
        </>
      );
    }

    return (
      <button
        type="button"
        role="menuitem"
        onClick={() => {
          onAddDomainNode(flowX, flowY);
          onClose();
        }}
        className={`w-full px-3 ${compact ? 'py-1.5' : 'py-2'} flex items-center gap-2.5 text-left hover:bg-[var(--atax-theme-canvas-panel-strong)] text-[var(--atax-theme-node-text)] transition-colors cursor-pointer`}
      >
        <PlusSquare className="w-3.5 h-3.5 text-[var(--atax-theme-accent)] shrink-0" />
        <span>{domainAddLabel}</span>
      </button>
    );
  };

  return (
    <div
      ref={menuRef}
      role="menu"
      data-theme-surface="panel"
      aria-label="Graph canvas actions"
      data-testid="graph-context-menu"
      onContextMenu={(e) => e.preventDefault()}
      className="fixed z-50 bg-[var(--atax-theme-canvas-panel)] border border-[var(--atax-theme-node-border)] shadow-2xl rounded-sm py-1.5 text-[var(--atax-theme-node-text)] atax-text-mono max-h-[78vh] overflow-y-auto"
      style={{ left, top, width: menuWidth }}
    >
      {menu.kind === 'handle_spawn' && isCapHandleSpawn && (
        <>
          {capPickerMode === 'root' ? (
            <>
              <div className="px-3 py-1 flex items-center justify-between gap-2 border-b border-[var(--atax-theme-node-border)] mb-1">
                <span className="text-[10px] uppercase tracking-wider text-[#2DD4BF] font-semibold">
                  Attach Capability
                </span>
                <span className="text-[9px] text-[var(--atax-theme-text-muted)] truncate">in-cap</span>
              </div>
              <button
                type="button"
                role="menuitem"
                data-testid="cap-picker-open-capability"
                onClick={() => {
                  setCapPickerMode('capability');
                  setPickerQuery('');
                }}
                className="w-full px-3 py-2.5 flex items-center justify-between gap-2.5 text-left hover:bg-[var(--atax-theme-canvas-panel-strong)] text-[var(--atax-theme-node-text)] transition-colors cursor-pointer"
              >
                <span className="flex items-center gap-2.5 min-w-0">
                  <Cpu className="w-4 h-4 text-[var(--atax-theme-accent)] shrink-0" />
                  <span className="font-semibold truncate">Add Capability</span>
                </span>
                <span className="inline-flex items-center gap-1 text-[10px] text-[var(--atax-theme-text-muted)] shrink-0">
                  <span>{capabilities.length}</span>
                  <ChevronRight className="w-3.5 h-3.5" />
                </span>
              </button>
              <button
                type="button"
                role="menuitem"
                data-testid="cap-picker-open-workflow"
                onClick={() => {
                  setCapPickerMode('workflow');
                  setPickerQuery('');
                }}
                className="w-full px-3 py-2.5 flex items-center justify-between gap-2.5 text-left hover:bg-[var(--atax-theme-canvas-panel-strong)] text-[var(--atax-theme-node-text)] transition-colors cursor-pointer"
              >
                <span className="flex items-center gap-2.5 min-w-0">
                  <Workflow className="w-4 h-4 text-[#A78BFA] shrink-0" />
                  <span className="font-semibold truncate">Add Capability Workflow</span>
                </span>
                <span className="inline-flex items-center gap-1 text-[10px] text-[var(--atax-theme-text-muted)] shrink-0">
                  <span>{workflows.length}</span>
                  <ChevronRight className="w-3.5 h-3.5" />
                </span>
              </button>
            </>
          ) : (
            <div className="flex flex-col">
              <div className="px-2.5 py-1.5 flex items-center gap-2 border-b border-[var(--atax-theme-node-border)]">
                <button
                  type="button"
                  aria-label="Back to attach options"
                  title="Back"
                  data-testid="cap-picker-back-btn"
                  onClick={() => {
                    setCapPickerMode('root');
                    setPickerQuery('');
                  }}
                  className="p-1 rounded-xs hover:bg-[var(--atax-theme-canvas-panel-strong)] text-[var(--atax-theme-text-muted)] hover:text-[var(--atax-theme-node-text)] cursor-pointer"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                </button>
                <span className="text-[10px] uppercase tracking-wider font-semibold text-[var(--atax-theme-node-text)]">
                  {capPickerMode === 'capability' ? 'Capabilities' : 'Workflows'}
                </span>
              </div>

              <div className="px-2.5 py-2 border-b border-[var(--atax-theme-node-border)]">
                <div className="relative flex items-center">
                  <Search className="w-3.5 h-3.5 text-[#8C7263] absolute left-2 pointer-events-none" />
                  <input
                    type="search"
                    autoFocus
                    value={pickerQuery}
                    onChange={(e) => setPickerQuery(e.target.value)}
                    placeholder={
                      capPickerMode === 'capability'
                        ? 'Search capabilities by name...'
                        : 'Search workflows by name...'
                    }
                    aria-label={
                      capPickerMode === 'capability'
                        ? 'Search capabilities by name'
                        : 'Search workflows by name'
                    }
                    data-testid="cap-picker-search-input"
                    className="w-full bg-[#120C0A] border border-[#433129] pl-7 pr-2.5 py-1.5 rounded-xs text-[11px] text-[var(--atax-theme-node-text)] placeholder-[#7D6659] focus:outline-none focus:border-[var(--atax-theme-accent)]"
                  />
                </div>
              </div>

              <div className="max-h-[260px] overflow-y-auto py-1" data-testid="cap-picker-list">
                {capPickerMode === 'capability' ? (
                  filteredCapabilities.length === 0 ? (
                    <div className="px-3 py-3 text-[11px] text-[var(--atax-theme-text-muted)] text-center">
                      {capabilities.length === 0
                        ? 'No capabilities defined in app.'
                        : 'No matching capabilities.'}
                    </div>
                  ) : (
                    filteredCapabilities.map((cap) => (
                      <button
                        key={cap.id || cap.slug}
                        type="button"
                        role="menuitem"
                        data-testid={`cap-picker-item-${cap.slug}`}
                        onClick={() => {
                          onSelectSpawnOption?.(
                            menu.origin,
                            {
                              id: `cap-opt-${cap.id || cap.slug}`,
                              category: 'capability',
                              actionType: 'spawn_attached_capability',
                              label: cap.name || cap.slug,
                              subtitle: cap.description || cap.slug,
                              accentColor: 'var(--atax-theme-accent)',
                              capabilityId: cap.id,
                              capabilitySlug: cap.slug,
                              newNodeHandleId: 'out-cap:capabilities',
                              edgeLabel: 'capability',
                            },
                            menu.flowX,
                            menu.flowY
                          );
                          onClose();
                        }}
                        className="w-full px-3 py-2 flex items-center gap-2.5 text-left hover:bg-[var(--atax-theme-canvas-panel-strong)] text-[var(--atax-theme-node-text)] transition-colors cursor-pointer"
                      >
                        <Cpu className="w-3.5 h-3.5 text-[var(--atax-theme-accent)] shrink-0" />
                        <span className="min-w-0 flex-1">
                          <span className="block font-semibold truncate">
                            {cap.name || cap.slug}
                          </span>
                          {cap.slug && (
                            <span className="block text-[9px] text-[#9C8A7C] truncate">
                              {cap.slug}
                            </span>
                          )}
                        </span>
                      </button>
                    ))
                  )
                ) : filteredWorkflows.length === 0 ? (
                  <div className="px-3 py-3 text-[11px] text-[var(--atax-theme-text-muted)] text-center">
                    {workflows.length === 0
                      ? 'No workflows defined in app.'
                      : 'No matching workflows.'}
                  </div>
                ) : (
                  filteredWorkflows.map((wf) => (
                    <button
                      key={wf.id}
                      type="button"
                      role="menuitem"
                      data-testid={`wf-picker-item-${wf.id}`}
                      onClick={() => {
                        onSelectSpawnOption?.(
                          menu.origin,
                          {
                            id: `wf-opt-${wf.id}`,
                            category: 'workflow',
                            actionType: 'spawn_attached_workflow',
                            label: wf.name,
                            subtitle: wf.description || 'Capability workflow',
                            accentColor: '#A78BFA',
                            targetWorkflowId: wf.id,
                            newNodeHandleId: 'out-cap:capabilities',
                            edgeLabel: 'workflow',
                          },
                          menu.flowX,
                          menu.flowY
                        );
                        onClose();
                      }}
                      className="w-full px-3 py-2 flex items-center gap-2.5 text-left hover:bg-[var(--atax-theme-canvas-panel-strong)] text-[var(--atax-theme-node-text)] transition-colors cursor-pointer"
                    >
                      <Workflow className="w-3.5 h-3.5 text-[#A78BFA] shrink-0" />
                      <span className="min-w-0 flex-1">
                        <span className="block font-semibold truncate">{wf.name}</span>
                        {wf.description && (
                          <span className="block text-[9px] text-[#9C8A7C] truncate">
                            {wf.description}
                          </span>
                        )}
                      </span>
                    </button>
                  ))
                )}
              </div>
            </div>
          )}
        </>
      )}

      {menu.kind === 'handle_spawn' && !isCapHandleSpawn && (
        <>
          <div className="px-3 py-1 flex items-center justify-between gap-2 border-b border-[var(--atax-theme-node-border)] mb-1">
            <span className="text-[10px] uppercase tracking-wider text-[#F59E0B] font-semibold">
              Spawn Compatible Node
            </span>
            <span className="text-[9px] text-[var(--atax-theme-text-muted)] truncate">
              {menu.origin.handleId || menu.origin.handleType}
            </span>
          </div>
          {menu.options.length === 0 ? (
            <div className="px-3 py-2 text-[11px] text-[var(--atax-theme-text-muted)]">
              No compatible nodes available for this port.
            </div>
          ) : (
            menu.options.map((opt) => (
              <button
                key={opt.id}
                type="button"
                role="menuitem"
                data-testid={`spawn-option-${opt.id}`}
                onClick={() => {
                  onSelectSpawnOption?.(menu.origin, opt, menu.flowX, menu.flowY);
                  onClose();
                }}
                className="w-full px-3 py-2 flex items-start gap-2.5 text-left hover:bg-[var(--atax-theme-canvas-panel-strong)] text-[var(--atax-theme-node-text)] transition-colors cursor-pointer"
              >
                <span className="mt-0.5">{renderSpawnOptionIcon(opt)}</span>
                <span className="min-w-0 flex-1">
                  <span className="block font-semibold truncate">{opt.label}</span>
                  {opt.subtitle && (
                    <span className="block text-[10px] text-[var(--atax-theme-text-muted)] truncate">
                      {opt.subtitle}
                    </span>
                  )}
                </span>
              </button>
            ))
          )}
        </>
      )}

      {menu.kind === 'pane' && (
        <>
          {domainAddMode !== 'none' && (
            <>
              <div className="px-3 py-1 text-[10px] uppercase tracking-wider text-[var(--atax-theme-text-muted)]">
                Add Node
              </div>
              {renderDomainAddEntries(menu.flowX, menu.flowY)}
              <div className="my-1 border-t border-[var(--atax-theme-node-border)]" />
            </>
          )}
          <div className="px-3 py-1 text-[10px] uppercase tracking-wider text-[var(--atax-theme-text-muted)]">
            Branching Logic
          </div>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              onAddBranchingNode('multi_in_single_out', menu.flowX, menu.flowY);
              onClose();
            }}
            className="w-full px-3 py-2 flex items-center gap-2.5 text-left hover:bg-[var(--atax-theme-canvas-panel-strong)] text-[var(--atax-theme-node-text)] transition-colors cursor-pointer"
          >
            <GitMerge className="w-3.5 h-3.5 text-[#06B6D4] shrink-0" />
            <span>Multi-In → Single-Out Selector</span>
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              onAddBranchingNode('single_in_multi_out', menu.flowX, menu.flowY);
              onClose();
            }}
            className="w-full px-3 py-2 flex items-center gap-2.5 text-left hover:bg-[var(--atax-theme-canvas-panel-strong)] text-[var(--atax-theme-node-text)] transition-colors cursor-pointer"
          >
            <GitBranch className="w-3.5 h-3.5 text-[#F43F5E] shrink-0" />
            <span>Single-In → Multi-Out Selector</span>
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              onAddBranchingNode('fan_out', menu.flowX, menu.flowY);
              onClose();
            }}
            className="w-full px-3 py-2 flex items-center gap-2.5 text-left hover:bg-[var(--atax-theme-canvas-panel-strong)] text-[var(--atax-theme-node-text)] transition-colors cursor-pointer"
          >
            <Split className="w-3.5 h-3.5 text-[#84CC16] shrink-0" />
            <span>Fan-Out Node</span>
          </button>

          {onAddEvalNode && (
            <>
              <div className="my-1 border-t border-[var(--atax-theme-node-border)]" />
              <div className="px-3 py-1 text-[10px] uppercase tracking-wider text-[var(--atax-theme-text-muted)]">
                Evaluation
              </div>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  onAddEvalNode(menu.flowX, menu.flowY);
                  onClose();
                }}
                className="w-full px-3 py-2 flex items-center gap-2.5 text-left hover:bg-[var(--atax-theme-canvas-panel-strong)] text-[var(--atax-theme-node-text)] transition-colors cursor-pointer"
              >
                <ShieldCheck className="w-3.5 h-3.5 text-[#A855F7] shrink-0" />
                <span>Add Eval Gate</span>
              </button>
            </>
          )}

          {onAddScriptNode && (
            <>
              <div className="my-1 border-t border-[var(--atax-theme-node-border)]" />
              <div className="px-3 py-1 text-[10px] uppercase tracking-wider text-[var(--atax-theme-text-muted)]">
                Scripting
              </div>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  onAddScriptNode(menu.flowX, menu.flowY);
                  onClose();
                }}
                className="w-full px-3 py-2 flex items-center gap-2.5 text-left hover:bg-[var(--atax-theme-canvas-panel-strong)] text-[var(--atax-theme-node-text)] transition-colors cursor-pointer"
              >
                <Code2 className="w-3.5 h-3.5 text-[#34D399] shrink-0" />
                <span>Add Script Node (JS)</span>
              </button>
            </>
          )}

          {onSpawnScopedVariable && parentPortVariables.length > 0 && (
            <>
              <div className="my-1 border-t border-[var(--atax-theme-node-border)]" />
              <div className="px-3 py-1 text-[10px] uppercase tracking-wider text-[var(--atax-theme-text-muted)]">
                Node I/O Ports
              </div>
              {parentPortVariables.map((pv) => {
                const isInput = pv.portBinding === 'input';
                return (
                  <div
                    key={pv.variableKey || pv.id}
                    className="px-3 py-1.5 flex items-center justify-between gap-2 hover:bg-[var(--atax-theme-canvas-panel-strong)]"
                  >
                    <div className="min-w-0 flex items-center gap-1.5">
                      <Box
                        className="w-3 h-3 shrink-0"
                        style={{ color: isInput ? '#14B8A6' : '#F59E0B' }}
                      />
                      <span className="truncate text-[11px]">{pv.name}</span>
                      <span className="text-[9px] text-[#94A3B8] uppercase">({pv.valueType})</span>
                    </div>
                    <button
                      type="button"
                      role="menuitem"
                      aria-label={isInput ? `Get ${pv.name}` : `Set ${pv.name}`}
                      onClick={() => {
                        onSpawnScopedVariable(
                          pv,
                          isInput ? 'get' : 'set',
                          menu.flowX,
                          menu.flowY
                        );
                        onClose();
                      }}
                      className={`px-1.5 py-0.5 rounded-xs text-[10px] font-semibold cursor-pointer shrink-0 ${
                        isInput
                          ? 'bg-[#0F2428] border border-[#14B8A6]/50 text-[#5EEAD4] hover:bg-[#14B8A6]/20'
                          : 'bg-[#2E1A05] border border-[#F59E0B]/50 text-[#FCD34D] hover:bg-[#F59E0B]/20'
                      }`}
                    >
                      {isInput ? 'Get' : 'Set'}
                    </button>
                  </div>
                );
              })}
            </>
          )}

          {onSpawnScopedVariable && scopedVariablesInScope.length > 0 && (
            <>
              <div className="my-1 border-t border-[var(--atax-theme-node-border)]" />
              <div className="px-3 py-1 text-[10px] uppercase tracking-wider text-[var(--atax-theme-text-muted)]">
                Scoped Variables
              </div>
              {scopedVariablesInScope.map((v) => (
                <div
                  key={v.variableKey || v.id}
                  className="px-3 py-1.5 flex items-center justify-between gap-2 hover:bg-[var(--atax-theme-canvas-panel-strong)]"
                >
                  <div className="min-w-0 flex items-center gap-1.5">
                    <Box className="w-3 h-3 text-[#14B8A6] shrink-0" />
                    <span className="truncate text-[11px]">{v.name}</span>
                    <span className="text-[9px] text-[#94A3B8] uppercase">({v.valueType})</span>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      role="menuitem"
                      aria-label={`Get ${v.name}`}
                      onClick={() => {
                        onSpawnScopedVariable(v, 'get', menu.flowX, menu.flowY);
                        onClose();
                      }}
                      className="px-1.5 py-0.5 rounded-xs bg-[#0F2428] border border-[#14B8A6]/50 text-[#5EEAD4] hover:bg-[#14B8A6]/20 text-[10px] font-semibold cursor-pointer"
                    >
                      Get
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      aria-label={`Set ${v.name}`}
                      onClick={() => {
                        onSpawnScopedVariable(v, 'set', menu.flowX, menu.flowY);
                        onClose();
                      }}
                      className="px-1.5 py-0.5 rounded-xs bg-[#2E1A05] border border-[#F59E0B]/50 text-[#FCD34D] hover:bg-[#F59E0B]/20 text-[10px] font-semibold cursor-pointer"
                    >
                      Set
                    </button>
                  </div>
                </div>
              ))}
            </>
          )}

          <div className="my-1 border-t border-[var(--atax-theme-node-border)]" />
          <div className="px-3 py-1 text-[10px] uppercase tracking-wider text-[var(--atax-theme-text-muted)]">
            Canvas Annotations
          </div>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              onAddStickyNote(menu.flowX, menu.flowY);
              onClose();
            }}
            className="w-full px-3 py-2 flex items-center gap-2.5 text-left hover:bg-[var(--atax-theme-canvas-panel-strong)] text-[var(--atax-theme-node-text)] transition-colors cursor-pointer"
          >
            <StickyNote className="w-3.5 h-3.5 text-[#FDE047] shrink-0" />
            <span>Add Sticky Note</span>
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              onAddGroupingBox(menu.flowX, menu.flowY);
              onClose();
            }}
            className="w-full px-3 py-2 flex items-center gap-2.5 text-left hover:bg-[var(--atax-theme-canvas-panel-strong)] text-[var(--atax-theme-node-text)] transition-colors cursor-pointer"
          >
            <BoxSelect className="w-3.5 h-3.5 text-[var(--atax-theme-accent)] shrink-0" />
            <span>Add Grouping Box</span>
          </button>
        </>
      )}

      {menu.kind === 'node' && (
        <>
          <div className="px-3 py-1 text-[10px] uppercase tracking-wider text-[var(--atax-theme-text-muted)] truncate">
            {menu.nodeLabel}
          </div>
          {menu.nodeType === 'groupBoxNode' &&
            typeof menu.flowX === 'number' &&
            typeof menu.flowY === 'number' && (
              <>
                {renderDomainAddEntries(menu.flowX, menu.flowY, true)}
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    onAddBranchingNode('multi_in_single_out', menu.flowX!, menu.flowY!);
                    onClose();
                  }}
                  className="w-full px-3 py-1.5 flex items-center gap-2.5 text-left hover:bg-[var(--atax-theme-canvas-panel-strong)] text-[var(--atax-theme-node-text)] transition-colors cursor-pointer"
                >
                  <GitMerge className="w-3.5 h-3.5 text-[#06B6D4] shrink-0" />
                  <span>Multi-In → Single-Out Selector</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    onAddBranchingNode('single_in_multi_out', menu.flowX!, menu.flowY!);
                    onClose();
                  }}
                  className="w-full px-3 py-1.5 flex items-center gap-2.5 text-left hover:bg-[var(--atax-theme-canvas-panel-strong)] text-[var(--atax-theme-node-text)] transition-colors cursor-pointer"
                >
                  <GitBranch className="w-3.5 h-3.5 text-[#F43F5E] shrink-0" />
                  <span>Single-In → Multi-Out Selector</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    onAddBranchingNode('fan_out', menu.flowX!, menu.flowY!);
                    onClose();
                  }}
                  className="w-full px-3 py-1.5 flex items-center gap-2.5 text-left hover:bg-[var(--atax-theme-canvas-panel-strong)] text-[var(--atax-theme-node-text)] transition-colors cursor-pointer"
                >
                  <Split className="w-3.5 h-3.5 text-[#84CC16] shrink-0" />
                  <span>Fan-Out Node</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    onAddStickyNote(menu.flowX!, menu.flowY!);
                    onClose();
                  }}
                  className="w-full px-3 py-1.5 flex items-center gap-2.5 text-left hover:bg-[var(--atax-theme-canvas-panel-strong)] text-[var(--atax-theme-node-text)] transition-colors cursor-pointer"
                >
                  <StickyNote className="w-3.5 h-3.5 text-[#FDE047] shrink-0" />
                  <span>Add Sticky Note</span>
                </button>
                <div className="my-1 border-t border-[var(--atax-theme-node-border)]" />
              </>
            )}
          {menu.nodeType !== 'groupBoxNode' &&
            menu.nodeType !== 'stickyNoteNode' &&
            onInspectNode && (
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  onInspectNode(menu.nodeId);
                  onClose();
                }}
                className="w-full px-3 py-2 flex items-center gap-2.5 text-left hover:bg-[var(--atax-theme-canvas-panel-strong)] text-[var(--atax-theme-node-text)] transition-colors cursor-pointer"
              >
                <Info className="w-3.5 h-3.5 text-[var(--atax-theme-accent)] shrink-0" />
                <span>Inspect / Edit Node</span>
              </button>
            )}
          {onResetNodePosition && menu.nodeType !== 'groupBoxNode' && menu.nodeType !== 'stickyNoteNode' && (
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                onResetNodePosition(menu.nodeId);
                onClose();
              }}
              className="w-full px-3 py-2 flex items-center gap-2.5 text-left hover:bg-[var(--atax-theme-canvas-panel-strong)] text-[var(--atax-theme-node-text)] transition-colors cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5 text-[var(--atax-theme-text-muted)] shrink-0" />
              <span>Reset Node Position</span>
            </button>
          )}
          {menu.isDeletable && onDeleteNode && (
            <>
              <div className="my-1 border-t border-[var(--atax-theme-node-border)]" />
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  onDeleteNode(menu.nodeId);
                  onClose();
                }}
                className="w-full px-3 py-2 flex items-center gap-2.5 text-left hover:bg-[#3A1713] text-[#FCA5A5] transition-colors cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5 shrink-0" />
                <span>Delete Node</span>
              </button>
            </>
          )}
        </>
      )}

      {menu.kind === 'edge' && (
        <>
          <div className="px-3 py-1 text-[10px] uppercase tracking-wider text-[var(--atax-theme-text-muted)] truncate">
            Connection{menu.edgeLabel ? ` · ${menu.edgeLabel}` : ''}
          </div>
          {menu.isCustomEdge && onDeleteEdge ? (
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                onDeleteEdge(menu.edgeId);
                onClose();
              }}
              className="w-full px-3 py-2 flex items-center gap-2.5 text-left hover:bg-[#3A1713] text-[#FCA5A5] transition-colors cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5 shrink-0" />
              <span>Delete Connection</span>
            </button>
          ) : (
            <div className="px-3 py-2 text-[11px] text-[var(--atax-theme-text-muted)]">
              Substrate ledger edge (read-only)
            </div>
          )}
        </>
      )}
    </div>
  );
}
