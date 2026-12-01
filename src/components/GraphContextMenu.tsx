import React, { useEffect, useRef } from 'react';
import {
  Bot,
  Box,
  BoxSelect,
  Cpu,
  GitBranch,
  GitMerge,
  Info,
  PlusSquare,
  RotateCcw,
  ShieldCheck,
  Split,
  StickyNote,
  Trash2,
  UserCheck,
  Workflow,
} from 'lucide-react';
import type { BranchingNodeKind, ObjectVariableItem } from '../types/substrate';
import type { CompatibleSpawnOption, HandleDragOrigin } from '../utils/graphSpawn';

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
  domainAddMode?: 'single' | 'task_split';
  parentPortVariables?: ObjectVariableItem[];
  scopedVariablesInScope?: ObjectVariableItem[];
  onClose: () => void;
  onAddDomainNode: (flowX: number, flowY: number) => void;
  onAddAgentTask?: (flowX: number, flowY: number) => void;
  onAddHumanTask?: (flowX: number, flowY: number) => void;
  onAddBranchingNode: (kind: BranchingNodeKind, flowX: number, flowY: number) => void;
  onAddStickyNote: (flowX: number, flowY: number) => void;
  onAddGroupingBox: (flowX: number, flowY: number) => void;
  onAddEvalNode?: (flowX: number, flowY: number) => void;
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
    return <Workflow className="w-3.5 h-3.5 text-[#DF6B3B] shrink-0" />;
  }
  if (option.actionType === 'spawn_workflow_capability') {
    return <Cpu className="w-3.5 h-3.5 text-[#DF6B3B] shrink-0" />;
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
  onClose,
  onAddDomainNode,
  onAddAgentTask,
  onAddHumanTask,
  onAddBranchingNode,
  onAddStickyNote,
  onAddGroupingBox,
  onAddEvalNode,
  onSpawnScopedVariable,
  onSelectSpawnOption,
  onInspectNode,
  onDeleteNode,
  onResetNodePosition,
  onDeleteEdge,
}: GraphContextMenuProps) {
  const menuRef = useRef<HTMLDivElement | null>(null);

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

  if (!menu) return null;

  const menuWidth = menu.kind === 'handle_spawn' ? 284 : 256;
  const estimatedHeight =
    menu.kind === 'handle_spawn'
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
            className={`w-full px-3 ${compact ? 'py-1.5' : 'py-2'} flex items-center gap-2.5 text-left hover:bg-[#2C1E19] text-[#F7F3EC] transition-colors cursor-pointer`}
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
            className={`w-full px-3 ${compact ? 'py-1.5' : 'py-2'} flex items-center gap-2.5 text-left hover:bg-[#2C1E19] text-[#F7F3EC] transition-colors cursor-pointer`}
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
        className={`w-full px-3 ${compact ? 'py-1.5' : 'py-2'} flex items-center gap-2.5 text-left hover:bg-[#2C1E19] text-[#F7F3EC] transition-colors cursor-pointer`}
      >
        <PlusSquare className="w-3.5 h-3.5 text-[#DF6B3B] shrink-0" />
        <span>{domainAddLabel}</span>
      </button>
    );
  };

  return (
    <div
      ref={menuRef}
      role="menu"
      aria-label="Graph canvas actions"
      data-testid="graph-context-menu"
      onContextMenu={(e) => e.preventDefault()}
      className="fixed z-50 bg-[#1B120F] border border-[#594238] shadow-2xl rounded-sm py-1.5 text-[#F7F3EC] font-mono text-xs max-h-[78vh] overflow-y-auto"
      style={{ left, top, width: menuWidth }}
    >
      {menu.kind === 'handle_spawn' && (
        <>
          <div className="px-3 py-1 flex items-center justify-between gap-2 border-b border-[#382821] mb-1">
            <span className="text-[10px] uppercase tracking-wider text-[#F59E0B] font-semibold">
              Spawn Compatible Node
            </span>
            <span className="text-[9px] text-[#B9AA9D] truncate">
              {menu.origin.handleId || menu.origin.handleType}
            </span>
          </div>
          {menu.options.length === 0 ? (
            <div className="px-3 py-2 text-[11px] text-[#B9AA9D]">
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
                className="w-full px-3 py-2 flex items-start gap-2.5 text-left hover:bg-[#2C1E19] text-[#F7F3EC] transition-colors cursor-pointer"
              >
                <span className="mt-0.5">{renderSpawnOptionIcon(opt)}</span>
                <span className="min-w-0 flex-1">
                  <span className="block font-semibold truncate">{opt.label}</span>
                  {opt.subtitle && (
                    <span className="block text-[10px] text-[#B9AA9D] truncate">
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
          <div className="px-3 py-1 text-[10px] uppercase tracking-wider text-[#B9AA9D]">
            Add Node
          </div>
          {renderDomainAddEntries(menu.flowX, menu.flowY)}

          <div className="my-1 border-t border-[#382821]" />
          <div className="px-3 py-1 text-[10px] uppercase tracking-wider text-[#B9AA9D]">
            Branching Logic
          </div>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              onAddBranchingNode('multi_in_single_out', menu.flowX, menu.flowY);
              onClose();
            }}
            className="w-full px-3 py-2 flex items-center gap-2.5 text-left hover:bg-[#2C1E19] text-[#F7F3EC] transition-colors cursor-pointer"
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
            className="w-full px-3 py-2 flex items-center gap-2.5 text-left hover:bg-[#2C1E19] text-[#F7F3EC] transition-colors cursor-pointer"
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
            className="w-full px-3 py-2 flex items-center gap-2.5 text-left hover:bg-[#2C1E19] text-[#F7F3EC] transition-colors cursor-pointer"
          >
            <Split className="w-3.5 h-3.5 text-[#84CC16] shrink-0" />
            <span>Fan-Out Node</span>
          </button>

          {onAddEvalNode && (
            <>
              <div className="my-1 border-t border-[#382821]" />
              <div className="px-3 py-1 text-[10px] uppercase tracking-wider text-[#B9AA9D]">
                Evaluation
              </div>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  onAddEvalNode(menu.flowX, menu.flowY);
                  onClose();
                }}
                className="w-full px-3 py-2 flex items-center gap-2.5 text-left hover:bg-[#2C1E19] text-[#F7F3EC] transition-colors cursor-pointer"
              >
                <ShieldCheck className="w-3.5 h-3.5 text-[#A855F7] shrink-0" />
                <span>Add Eval Gate</span>
              </button>
            </>
          )}

          {onSpawnScopedVariable && parentPortVariables.length > 0 && (
            <>
              <div className="my-1 border-t border-[#382821]" />
              <div className="px-3 py-1 text-[10px] uppercase tracking-wider text-[#B9AA9D]">
                Node I/O Ports
              </div>
              {parentPortVariables.map((pv) => {
                const isInput = pv.portBinding === 'input';
                return (
                  <div
                    key={pv.variableKey || pv.id}
                    className="px-3 py-1.5 flex items-center justify-between gap-2 hover:bg-[#2C1E19]"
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
              <div className="my-1 border-t border-[#382821]" />
              <div className="px-3 py-1 text-[10px] uppercase tracking-wider text-[#B9AA9D]">
                Scoped Variables
              </div>
              {scopedVariablesInScope.map((v) => (
                <div
                  key={v.variableKey || v.id}
                  className="px-3 py-1.5 flex items-center justify-between gap-2 hover:bg-[#2C1E19]"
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

          <div className="my-1 border-t border-[#382821]" />
          <div className="px-3 py-1 text-[10px] uppercase tracking-wider text-[#B9AA9D]">
            Canvas Annotations
          </div>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              onAddStickyNote(menu.flowX, menu.flowY);
              onClose();
            }}
            className="w-full px-3 py-2 flex items-center gap-2.5 text-left hover:bg-[#2C1E19] text-[#F7F3EC] transition-colors cursor-pointer"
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
            className="w-full px-3 py-2 flex items-center gap-2.5 text-left hover:bg-[#2C1E19] text-[#F7F3EC] transition-colors cursor-pointer"
          >
            <BoxSelect className="w-3.5 h-3.5 text-[#E04819] shrink-0" />
            <span>Add Grouping Box</span>
          </button>
        </>
      )}

      {menu.kind === 'node' && (
        <>
          <div className="px-3 py-1 text-[10px] uppercase tracking-wider text-[#B9AA9D] truncate">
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
                  className="w-full px-3 py-1.5 flex items-center gap-2.5 text-left hover:bg-[#2C1E19] text-[#F7F3EC] transition-colors cursor-pointer"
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
                  className="w-full px-3 py-1.5 flex items-center gap-2.5 text-left hover:bg-[#2C1E19] text-[#F7F3EC] transition-colors cursor-pointer"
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
                  className="w-full px-3 py-1.5 flex items-center gap-2.5 text-left hover:bg-[#2C1E19] text-[#F7F3EC] transition-colors cursor-pointer"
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
                  className="w-full px-3 py-1.5 flex items-center gap-2.5 text-left hover:bg-[#2C1E19] text-[#F7F3EC] transition-colors cursor-pointer"
                >
                  <StickyNote className="w-3.5 h-3.5 text-[#FDE047] shrink-0" />
                  <span>Add Sticky Note</span>
                </button>
                <div className="my-1 border-t border-[#382821]" />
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
                className="w-full px-3 py-2 flex items-center gap-2.5 text-left hover:bg-[#2C1E19] text-[#F7F3EC] transition-colors cursor-pointer"
              >
                <Info className="w-3.5 h-3.5 text-[#DF6B3B] shrink-0" />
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
              className="w-full px-3 py-2 flex items-center gap-2.5 text-left hover:bg-[#2C1E19] text-[#F7F3EC] transition-colors cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5 text-[#B9AA9D] shrink-0" />
              <span>Reset Node Position</span>
            </button>
          )}
          {menu.isDeletable && onDeleteNode && (
            <>
              <div className="my-1 border-t border-[#382821]" />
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
          <div className="px-3 py-1 text-[10px] uppercase tracking-wider text-[#B9AA9D] truncate">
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
            <div className="px-3 py-2 text-[11px] text-[#B9AA9D]">
              Substrate ledger edge (read-only)
            </div>
          )}
        </>
      )}
    </div>
  );
}
