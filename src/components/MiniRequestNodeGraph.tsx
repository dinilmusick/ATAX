import React, { useEffect, useMemo, useState } from 'react';
import { ArrowUpRight, ChevronDown, ChevronUp, GripHorizontal } from 'lucide-react';
import {
  buildRequestGraphSnapshot,
  getTrackedRequestEvents,
  subscribeTrackedRequests,
  type RequestStageId,
} from '../utils/ataxRequestTracker';
import type { ActiveTab } from '../types/substrate';
import type { ConstellationNodeShape } from '../utils/constellationThemes';
import { BaseTransparentWidget } from './ui/BaseTransparentWidget';

export interface MiniRequestNodeGraphProps {
  nodeShape?: ConstellationNodeShape;
  onNavigateTab?: (tab: ActiveTab) => void;
  onDragHandlePointerDown?: (event: React.PointerEvent<HTMLDivElement>) => void;
  compactDefault?: boolean;
  ledgerConfigured?: boolean | null;
  serverActivity?: {
    activeDeployments: number;
    activeWorkers: number;
    openWorkSockets: number;
  } | null;
}

function renderMonochromeNodeGlyph(shape: ConstellationNodeShape, cx: number, cy: number, r: number, active: boolean, selected: boolean) {
  const fill = active ? 'rgba(15, 23, 38, 0.72)' : 'rgba(8, 12, 20, 0.56)';
  const stroke = selected ? '#FFFFFF' : active ? 'rgba(241, 245, 249, 0.88)' : 'rgba(226, 232, 240, 0.34)';
  const strokeWidth = selected ? 1.6 : active ? 1.15 : 0.85;

  if (shape === 'crystal') {
    const pts = [
      `${cx},${cy - r}`,
      `${cx + r * 0.82},${cy - r * 0.35}`,
      `${cx + r * 0.92},${cy + r * 0.32}`,
      `${cx + r * 0.38},${cy + r}`,
      `${cx - r * 0.38},${cy + r}`,
      `${cx - r * 0.92},${cy + r * 0.32}`,
      `${cx - r * 0.82},${cy - r * 0.35}`,
    ].join(' ');
    return <polygon points={pts} fill={fill} stroke={stroke} strokeWidth={strokeWidth} />;
  }

  if (shape === 'hex-rune') {
    const pts = [
      `${cx - r * 0.45},${cy - r}`,
      `${cx + r * 0.45},${cy - r}`,
      `${cx + r},${cy - r * 0.45}`,
      `${cx + r},${cy + r * 0.45}`,
      `${cx + r * 0.45},${cy + r}`,
      `${cx - r * 0.45},${cy + r}`,
      `${cx - r},${cy + r * 0.45}`,
      `${cx - r},${cy - r * 0.45}`,
    ].join(' ');
    return <polygon points={pts} fill={fill} stroke={stroke} strokeWidth={strokeWidth} />;
  }

  return <circle cx={cx} cy={cy} r={r} fill={fill} stroke={stroke} strokeWidth={strokeWidth} />;
}

/**
 * Miniaturized, strictly monochromatic live request node graph.
 * Visualizes real in-flight and recent requests flowing through ATAX routes
 * alongside live backend deployment/worker/worksocket counts.
 */
export function MiniRequestNodeGraph({
  nodeShape = 'star-badge',
  onNavigateTab,
  onDragHandlePointerDown,
  compactDefault = false,
  ledgerConfigured = null,
  serverActivity = null,
}: MiniRequestNodeGraphProps) {
  const [events, setEvents] = useState(() => getTrackedRequestEvents());
  const [nowTick, setNowTick] = useState(() => Date.now());
  const [collapsed, setCollapsed] = useState(compactDefault);
  const [selectedNodeId, setSelectedNodeId] = useState<RequestStageId | null>(null);

  useEffect(() => {
    const unsub = subscribeTrackedRequests(() => {
      setEvents(getTrackedRequestEvents());
      setNowTick(Date.now());
    });
    const timer = window.setInterval(() => setNowTick(Date.now()), 2000);
    return () => {
      unsub();
      window.clearInterval(timer);
    };
  }, []);

  const snapshot = useMemo(
    () => buildRequestGraphSnapshot(events, nowTick, 20_000),
    [events, nowTick],
  );

  // Merge live backend activity counts into node active state (no placeholder animation)
  const enrichedNodes = useMemo(() => {
    return snapshot.nodes.map((node) => {
      let backendCount = 0;
      if (serverActivity) {
        if (node.id === 'terra') backendCount = serverActivity.activeDeployments;
        else if (node.id === 'ferna') backendCount = serverActivity.openWorkSockets;
        else if (node.id === 'agora') backendCount = serverActivity.activeWorkers;
        else if (node.id === 'substrate') {
          backendCount =
            serverActivity.activeDeployments +
            serverActivity.activeWorkers +
            serverActivity.openWorkSockets;
        }
      }
      return {
        ...node,
        backendCount,
        active: node.active || backendCount > 0,
      };
    });
  }, [snapshot.nodes, serverActivity]);

  const nodeById = useMemo(
    () => new Map(enrichedNodes.map((n) => [n.id, n])),
    [enrichedNodes],
  );

  const selectedNode = selectedNodeId ? nodeById.get(selectedNodeId) ?? null : null;

  const statusLine =
    ledgerConfigured === false
      ? `Ledger unconfigured · ${snapshot.recentTotal} local req`
      : `${snapshot.inFlightTotal} active · ${snapshot.recentTotal} recent${
          serverActivity ? ` · ${serverActivity.activeWorkers}w/${serverActivity.activeDeployments}d/${serverActivity.openWorkSockets}s` : ''
        }`;

  return (
    <BaseTransparentWidget
      as="section"
      variant="seamless"
      aria-label="Live request node graph"
      data-testid="mini-request-graph"
      className="w-[348px] max-w-[calc(100vw-2rem)] text-slate-100 transition-opacity select-none"
    >
      {/* Drag / Header Bar */}
      <div
        onPointerDown={onDragHandlePointerDown}
        className={`flex items-center justify-between gap-2 px-1 py-1.5 ${
          onDragHandlePointerDown ? 'cursor-grab active:cursor-grabbing' : ''
        }`}
      >
        <div className="flex items-center gap-2 min-w-0">
          <GripHorizontal className="w-3.5 h-3.5 text-white/30 shrink-0" aria-hidden="true" />
          <div className="min-w-0">
            <h2
              className="font-sans text-[11px] font-semibold tracking-[0.06em] uppercase text-white/75 leading-none"
              style={{ fontFamily: 'var(--atax-theme-font-body)' }}
            >
              Request Flow
            </h2>
            <p className="mt-1 text-[10px] tabular-nums text-white/42 leading-none">
              {statusLine}
            </p>
          </div>
        </div>
        <button
          type="button"
          aria-label={collapsed ? 'Expand request graph' : 'Collapse request graph'}
          onClick={() => setCollapsed((v) => !v)}
          className="inline-flex h-7 w-7 items-center justify-center text-white/45 hover:text-white transition-colors cursor-pointer shrink-0"
        >
          {collapsed ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
        </button>
      </div>

      {!collapsed && (
        <div className="px-2.5 pb-2.5 pt-2">
          {/* Strictly Monochromatic Miniaturized SVG Node Graph */}
          <svg
            viewBox="0 0 384 224"
            className="w-full h-[190px] overflow-visible"
            role="img"
            aria-label="Monochromatic node graph of live ATAX request routing"
          >
            {/* Edges */}
            {snapshot.edges.map((edge) => {
              const from = nodeById.get(edge.from);
              const to = nodeById.get(edge.to);
              if (!from || !to) return null;
              const edgeBackendActive = from.backendCount > 0 && to.backendCount > 0;
              const isEdgeActive = edge.active || edgeBackendActive;
              const midX = Math.round((from.x + to.x) * 0.5);
              const d = `M ${from.x} ${from.y} C ${midX} ${from.y}, ${midX} ${to.y}, ${to.x} ${to.y}`;
              return (
                <g key={edge.id}>
                  <path
                    d={d}
                    fill="none"
                    stroke={edge.inFlight ? '#FFFFFF' : isEdgeActive ? 'rgba(241,245,249,0.58)' : 'rgba(226,232,240,0.16)'}
                    strokeWidth={edge.inFlight ? 1.6 : isEdgeActive ? 1.15 : 0.8}
                  />
                  {edge.inFlight && (
                    <path
                      d={d}
                      fill="none"
                      stroke="#FFFFFF"
                      strokeWidth={2}
                      strokeDasharray="6 10"
                      className="atax-ghost-wire"
                    />
                  )}
                </g>
              );
            })}

            {/* Nodes */}
            {enrichedNodes.map((node) => {
              const isSelected = selectedNodeId === node.id;
              const r =
                node.id === 'router' || node.id === 'gateway' || node.id === 'substrate'
                  ? 16.5
                  : node.id === 'auth'
                    ? 16
                    : 14.5;
              const badgeCount = node.inFlightCount > 0 ? node.inFlightCount : node.backendCount;
              return (
                <g
                  key={node.id}
                  role="button"
                  tabIndex={0}
                  aria-label={`${node.label}: ${node.inFlightCount} active, ${node.recentCount} recent${node.backendCount > 0 ? `, ${node.backendCount} live backend items` : ''}`}
                  onClick={() => setSelectedNodeId((prev) => (prev === node.id ? null : node.id))}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      setSelectedNodeId((prev) => (prev === node.id ? null : node.id));
                    }
                  }}
                  className="cursor-pointer focus:outline-none"
                >
                  {node.inFlightCount > 0 && (
                    <circle
                      cx={node.x}
                      cy={node.y}
                      r={r + 4.5}
                      fill="none"
                      stroke="rgba(255,255,255,0.45)"
                      strokeWidth="0.9"
                      className="atax-node-ring-pulse"
                    />
                  )}
                  {renderMonochromeNodeGlyph(nodeShape, node.x, node.y, r, node.active, isSelected)}
                  <text
                    x={node.x}
                    y={node.y}
                    textAnchor="middle"
                    dominantBaseline="central"
                    className="font-sans text-[7.6px] font-semibold tracking-[0.04em] select-none"
                    fill={node.active || isSelected ? '#FFFFFF' : 'rgba(226,232,240,0.7)'}
                  >
                    {node.shortLabel}
                  </text>
                  {badgeCount > 0 && (
                    <text
                      x={node.x + r + 3}
                      y={node.y - r + 4}
                      className="font-sans text-[7px] font-bold tabular-nums select-none"
                      fill="#FFFFFF"
                    >
                      {badgeCount}
                    </text>
                  )}
                </g>
              );
            })}
          </svg>

          {/* Borderless Selected Node Inspector or Recent Requests Feed */}
          <div className="mt-1 pt-1 px-1">
            {selectedNode ? (
              <div className="flex items-start justify-between gap-2 text-[11px]">
                <div className="min-w-0">
                  <p className="font-medium text-white/88 truncate">{selectedNode.label}</p>
                  <p className="mt-0.5 text-[10px] tabular-nums text-white/45 truncate">
                    {selectedNode.lastPath
                      ? `${selectedNode.lastPath} · ${selectedNode.lastStatus ?? 'pending'}${selectedNode.lastDurationMs != null ? ` · ${selectedNode.lastDurationMs}ms` : ''}`
                      : selectedNode.backendCount > 0
                        ? `${selectedNode.backendCount} live backend record${selectedNode.backendCount === 1 ? '' : 's'}`
                        : ledgerConfigured === false
                          ? 'Supabase ledger not configured'
                          : 'Idle — awaiting requests'}
                  </p>
                </div>
                {selectedNode.tabTarget && onNavigateTab && (
                  <button
                    type="button"
                    onClick={() => onNavigateTab(selectedNode.tabTarget as ActiveTab)}
                    className="inline-flex items-center gap-1 px-1.5 py-0.5 text-[10px] font-medium text-white/70 hover:text-white transition-colors cursor-pointer shrink-0 whitespace-nowrap"
                  >
                    Open
                    <ArrowUpRight className="w-3 h-3" />
                  </button>
                )}
              </div>
            ) : snapshot.recentEvents.length > 0 ? (
              <ul className="space-y-1 max-h-[68px] overflow-y-auto" aria-label="Recent requests">
                {snapshot.recentEvents.slice(0, 3).map((ev) => (
                  <li
                    key={ev.id}
                    className="flex items-center justify-between gap-2 text-[10px] tabular-nums text-white/65"
                  >
                    <span className="truncate">
                      <span className={ev.inFlight ? 'text-white font-semibold' : 'text-white/45'}>
                        {ev.method}
                      </span>{' '}
                      {ev.path.replace(/^\/api\//, '')}
                    </span>
                    <span className="shrink-0 text-white/55">
                      {ev.inFlight ? 'live' : `${ev.status ?? 'err'}${ev.durationMs != null ? ` · ${ev.durationMs}ms` : ''}`}
                    </span>
                  </li>
                ))}
              </ul>
            ) : ledgerConfigured === false ? (
              <div className="flex items-center justify-between gap-2 text-[10px] text-white/50">
                <span className="truncate">Supabase ledger not configured on server.</span>
                {onNavigateTab && (
                  <button
                    type="button"
                    onClick={() => onNavigateTab('settings')}
                    className="shrink-0 text-white/75 hover:text-white transition-colors cursor-pointer"
                  >
                    Settings
                  </button>
                )}
              </div>
            ) : (
              <p className="text-[10px] text-white/45">
                {serverActivity
                  ? `${serverActivity.activeDeployments} deployments · ${serverActivity.activeWorkers} workers · ${serverActivity.openWorkSockets} sockets`
                  : 'Idle — click any node to inspect.'}
              </p>
            )}
          </div>
        </div>
      )}
    </BaseTransparentWidget>
  );
}
