export type RequestStageId =
  | 'client'
  | 'gateway'
  | 'auth'
  | 'router'
  | 'neura'
  | 'techne'
  | 'hydra'
  | 'terra'
  | 'ferna'
  | 'agora'
  | 'substrate';

export interface TrackedRequestEvent {
  id: string;
  method: string;
  path: string;
  targetStage: RequestStageId;
  status: number | null;
  inFlight: boolean;
  startedAt: number;
  endedAt: number | null;
  durationMs: number | null;
  error?: boolean;
}

export interface RequestGraphNodeSpec {
  id: RequestStageId;
  label: string;
  shortLabel: string;
  x: number;
  y: number;
  tabTarget?: string;
}

export interface RequestGraphEdgeSpec {
  id: string;
  from: RequestStageId;
  to: RequestStageId;
}

export interface RequestGraphNodeSnapshot extends RequestGraphNodeSpec {
  inFlightCount: number;
  recentCount: number;
  errorCount: number;
  active: boolean;
  lastPath: string | null;
  lastStatus: number | null;
  lastDurationMs: number | null;
}

export interface RequestGraphEdgeSnapshot extends RequestGraphEdgeSpec {
  active: boolean;
  inFlight: boolean;
  trafficCount: number;
}

export interface RequestGraphSnapshot {
  nodes: RequestGraphNodeSnapshot[];
  edges: RequestGraphEdgeSnapshot[];
  inFlightTotal: number;
  recentTotal: number;
  errorTotal: number;
  activeEvents: TrackedRequestEvent[];
  recentEvents: TrackedRequestEvent[];
}

export const REQUEST_GRAPH_NODES: readonly RequestGraphNodeSpec[] = Object.freeze([
  { id: 'client', label: 'Client Surface', shortLabel: 'UI', x: 30, y: 112 },
  { id: 'gateway', label: 'ATAX Gateway', shortLabel: 'GW', x: 102, y: 112 },
  { id: 'auth', label: 'Auth Gate', shortLabel: 'AUTH', x: 174, y: 42, tabTarget: 'settings' },
  { id: 'router', label: 'Service Router', shortLabel: 'RTR', x: 174, y: 120 },
  { id: 'neura', label: 'Neura Brains', shortLabel: 'NEU', x: 266, y: 28, tabTarget: 'brains' },
  { id: 'techne', label: 'Techne Flows', shortLabel: 'TCH', x: 266, y: 70, tabTarget: 'workflows' },
  { id: 'hydra', label: 'Hydra Storage', shortLabel: 'HYD', x: 266, y: 112, tabTarget: 'hydra' },
  { id: 'terra', label: 'Terra Burrows', shortLabel: 'TER', x: 266, y: 154, tabTarget: 'terra' },
  { id: 'ferna', label: 'Ferna Compute', shortLabel: 'FRN', x: 266, y: 196, tabTarget: 'ferna' },
  { id: 'agora', label: 'Agora Messages', shortLabel: 'AGR', x: 174, y: 186, tabTarget: 'messages' },
  { id: 'substrate', label: 'Substrate Core', shortLabel: 'SUB', x: 350, y: 112, tabTarget: 'deployments' },
]);

export const REQUEST_GRAPH_EDGES: readonly RequestGraphEdgeSpec[] = Object.freeze([
  { id: 'client-gateway', from: 'client', to: 'gateway' },
  { id: 'gateway-auth', from: 'gateway', to: 'auth' },
  { id: 'gateway-router', from: 'gateway', to: 'router' },
  { id: 'router-neura', from: 'router', to: 'neura' },
  { id: 'router-techne', from: 'router', to: 'techne' },
  { id: 'router-hydra', from: 'router', to: 'hydra' },
  { id: 'router-terra', from: 'router', to: 'terra' },
  { id: 'router-ferna', from: 'router', to: 'ferna' },
  { id: 'router-agora', from: 'router', to: 'agora' },
  { id: 'neura-substrate', from: 'neura', to: 'substrate' },
  { id: 'techne-substrate', from: 'techne', to: 'substrate' },
  { id: 'hydra-substrate', from: 'hydra', to: 'substrate' },
  { id: 'terra-substrate', from: 'terra', to: 'substrate' },
  { id: 'ferna-substrate', from: 'ferna', to: 'substrate' },
]);

export function classifyRequestRoute(rawUrl: string): RequestStageId {
  const path = extractPathname(rawUrl).toLowerCase();
  if (path.startsWith('/api/settings') || path.startsWith('/api/oauth') || path.startsWith('/api/accounts')) {
    return 'auth';
  }
  if (
    path.startsWith('/api/domain-space') ||
    path.startsWith('/api/substrate/brains') ||
    path.startsWith('/api/substrate/intelligence')
  ) {
    return 'neura';
  }
  if (path.startsWith('/api/substrate/workflows') || path.startsWith('/api/skills')) {
    return 'techne';
  }
  if (path.startsWith('/api/hydra')) {
    return 'hydra';
  }
  if (path.startsWith('/api/terra') || path.startsWith('/api/atax-deployments')) {
    return 'terra';
  }
  if (path.startsWith('/api/ferna') || path.startsWith('/api/substrate/worksockets')) {
    return 'ferna';
  }
  if (
    path.startsWith('/api/substrate/remote-') ||
    path.startsWith('/api/agora') ||
    path.startsWith('/api/browser')
  ) {
    return 'agora';
  }
  return 'substrate';
}

export function extractPathname(rawUrl: string): string {
  try {
    if (rawUrl.startsWith('/')) {
      return rawUrl.split('?')[0] || rawUrl;
    }
    const parsed = new URL(rawUrl, 'http://localhost');
    return parsed.pathname || rawUrl;
  } catch {
    return rawUrl.split('?')[0] || rawUrl;
  }
}

export function buildRequestGraphSnapshot(
  events: TrackedRequestEvent[],
  now = Date.now(),
  recentWindowMs = 15_000,
): RequestGraphSnapshot {
  const nodeCounters = new Map<
    RequestStageId,
    {
      inFlight: number;
      recent: number;
      errors: number;
      lastPath: string | null;
      lastStatus: number | null;
      lastDurationMs: number | null;
      lastTs: number;
    }
  >();

  for (const spec of REQUEST_GRAPH_NODES) {
    nodeCounters.set(spec.id, {
      inFlight: 0,
      recent: 0,
      errors: 0,
      lastPath: null,
      lastStatus: null,
      lastDurationMs: null,
      lastTs: 0,
    });
  }

  const edgeTraffic = new Map<string, { inFlight: boolean; count: number }>();
  for (const edge of REQUEST_GRAPH_EDGES) {
    edgeTraffic.set(edge.id, { inFlight: false, count: 0 });
  }

  const markNode = (stage: RequestStageId, ev: TrackedRequestEvent, isPrimary: boolean) => {
    const c = nodeCounters.get(stage);
    if (!c) return;
    if (ev.inFlight) c.inFlight += 1;
    else c.recent += 1;
    if (ev.error || (typeof ev.status === 'number' && ev.status >= 400)) c.errors += 1;
    const ts = ev.endedAt ?? ev.startedAt;
    if (isPrimary || ts >= c.lastTs) {
      c.lastTs = ts;
      c.lastPath = ev.path;
      c.lastStatus = ev.status;
      c.lastDurationMs = ev.durationMs;
    }
  };

  const markEdge = (edgeId: string, inFlight: boolean) => {
    const e = edgeTraffic.get(edgeId);
    if (!e) return;
    e.count += 1;
    if (inFlight) e.inFlight = true;
  };

  const recentFiltered = events.filter(
    (ev) => ev.inFlight || now - (ev.endedAt ?? ev.startedAt) <= recentWindowMs,
  );

  for (const ev of recentFiltered) {
    markNode('client', ev, false);
    markNode('gateway', ev, false);
    markEdge('client-gateway', ev.inFlight);

    if (ev.targetStage === 'auth') {
      markNode('auth', ev, true);
      markEdge('gateway-auth', ev.inFlight);
    } else if (ev.targetStage === 'agora') {
      markNode('router', ev, false);
      markNode('agora', ev, true);
      markEdge('gateway-router', ev.inFlight);
      markEdge('router-agora', ev.inFlight);
    } else if (ev.targetStage === 'substrate') {
      markNode('router', ev, false);
      markNode('substrate', ev, true);
      markEdge('gateway-router', ev.inFlight);
      markEdge('router-hydra', ev.inFlight);
      markEdge('hydra-substrate', ev.inFlight);
    } else {
      markNode('router', ev, false);
      markNode(ev.targetStage, ev, true);
      markNode('substrate', ev, false);
      markEdge('gateway-router', ev.inFlight);
      markEdge(`router-${ev.targetStage}`, ev.inFlight);
      markEdge(`${ev.targetStage}-substrate`, ev.inFlight);
    }
  }

  const activeEvents = recentFiltered.filter((e) => e.inFlight);
  const completedRecent = recentFiltered
    .filter((e) => !e.inFlight)
    .sort((a, b) => (b.endedAt ?? b.startedAt) - (a.endedAt ?? a.startedAt));

  return {
    nodes: REQUEST_GRAPH_NODES.map((spec) => {
      const c = nodeCounters.get(spec.id)!;
      return {
        ...spec,
        inFlightCount: c.inFlight,
        recentCount: c.recent,
        errorCount: c.errors,
        active: c.inFlight > 0 || c.recent > 0,
        lastPath: c.lastPath,
        lastStatus: c.lastStatus,
        lastDurationMs: c.lastDurationMs,
      };
    }),
    edges: REQUEST_GRAPH_EDGES.map((edge) => {
      const traffic = edgeTraffic.get(edge.id)!;
      return {
        ...edge,
        active: traffic.count > 0,
        inFlight: traffic.inFlight,
        trafficCount: traffic.count,
      };
    }),
    inFlightTotal: activeEvents.length,
    recentTotal: recentFiltered.length,
    errorTotal: recentFiltered.filter((e) => e.error || (typeof e.status === 'number' && e.status >= 400)).length,
    activeEvents,
    recentEvents: [...activeEvents, ...completedRecent].slice(0, 6),
  };
}

// --- Client-side non-invasive live request store ---

type Listener = () => void;

const MAX_STORED_EVENTS = 64;
let storedEvents: TrackedRequestEvent[] = [];
const listeners = new Set<Listener>();
let observerInstalled = false;
let seq = 0;

function emit() {
  for (const listener of listeners) {
    listener();
  }
}

export function getTrackedRequestEvents(): TrackedRequestEvent[] {
  return storedEvents;
}

export function subscribeTrackedRequests(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function recordRequestStart(rawUrl: string, method = 'GET'): string {
  seq += 1;
  const id = `req-${Date.now()}-${seq}`;
  const path = extractPathname(rawUrl);
  const event: TrackedRequestEvent = {
    id,
    method: method.toUpperCase(),
    path,
    targetStage: classifyRequestRoute(path),
    status: null,
    inFlight: true,
    startedAt: Date.now(),
    endedAt: null,
    durationMs: null,
  };
  storedEvents = [event, ...storedEvents].slice(0, MAX_STORED_EVENTS);
  emit();
  return id;
}

export function recordRequestFinish(
  id: string,
  status: number | null,
  isError = false,
): void {
  const now = Date.now();
  let changed = false;
  storedEvents = storedEvents.map((ev) => {
    if (ev.id !== id) return ev;
    changed = true;
    return {
      ...ev,
      inFlight: false,
      status,
      endedAt: now,
      durationMs: Math.max(0, now - ev.startedAt),
      error: isError || (typeof status === 'number' && status >= 400),
    };
  });
  if (changed) emit();
}

function installPerformanceResourceObserver(): void {
  if (typeof window === 'undefined' || typeof PerformanceObserver === 'undefined') {
    return;
  }
  try {
    const perfObserver = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        if (entry.entryType !== 'resource') continue;
        const resourceEntry = entry as PerformanceResourceTiming;
        const url = resourceEntry.name || '';
        const isTrackedApi =
          url.includes('/api/') ||
          url.startsWith('/health') ||
          url.endsWith('/health');
        if (!isTrackedApi || url.includes('/api/substrate/events')) {
          continue;
        }
        const status =
          typeof (resourceEntry as PerformanceResourceTiming & { responseStatus?: number }).responseStatus === 'number'
            ? (resourceEntry as PerformanceResourceTiming & { responseStatus?: number }).responseStatus ?? null
            : null;
        const id = recordRequestStart(url, 'GET');
        recordRequestFinish(id, status, typeof status === 'number' && status >= 400);
      }
    });
    perfObserver.observe({ type: 'resource', buffered: true });
  } catch {
    // Ignore unsupported PerformanceObserver environments
  }
}

export function installAtaxFetchObserver(): void {
  if (observerInstalled || typeof window === 'undefined') {
    return;
  }
  observerInstalled = true;

  if (typeof window.fetch !== 'function') {
    installPerformanceResourceObserver();
    return;
  }

  let originalFetch: typeof window.fetch;
  try {
    originalFetch = window.fetch.bind(window);
  } catch {
    installPerformanceResourceObserver();
    return;
  }

  const wrappedFetch: typeof window.fetch = async (
    input: RequestInfo | URL,
    init?: RequestInit,
  ): Promise<Response> => {
    const rawUrl =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.toString()
          : input?.url || '';
    const isTrackedApi =
      rawUrl.startsWith('/api/') ||
      rawUrl.startsWith(`${window.location.origin}/api/`) ||
      rawUrl.startsWith('/health');

    if (!isTrackedApi || rawUrl.includes('/api/substrate/events')) {
      return originalFetch(input, init);
    }

    const method =
      init?.method ||
      (typeof input === 'object' && input !== null && 'method' in input ? input.method : 'GET') ||
      'GET';

    const reqId = recordRequestStart(rawUrl, method);
    const storedToken =
      typeof window !== 'undefined'
        ? window.localStorage.getItem('atax_session_token')
        : null;

    let nextInit = init;
    if (storedToken) {
      const headers = new Headers(init?.headers || {});
      if (!headers.has('x-atax-session')) {
        headers.set('x-atax-session', storedToken);
      }
      if (!headers.has('authorization')) {
        headers.set('authorization', `Bearer ${storedToken}`);
      }
      nextInit = {
        ...init,
        credentials: init?.credentials ?? 'include',
        headers,
      };
    }

    try {
      const response = await originalFetch(input, nextInit);
      recordRequestFinish(reqId, response.status, !response.ok);
      return response;
    } catch (err) {
      recordRequestFinish(reqId, null, true);
      throw err;
    }
  };

  try {
    const descriptor =
      Object.getOwnPropertyDescriptor(window, 'fetch') ||
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(window) ?? {}, 'fetch');

    if (descriptor && descriptor.writable === false && !descriptor.set) {
      if (descriptor.configurable) {
        Object.defineProperty(window, 'fetch', {
          value: wrappedFetch,
          writable: true,
          configurable: true,
          enumerable: descriptor.enumerable ?? true,
        });
        return;
      }
      installPerformanceResourceObserver();
      return;
    }

    window.fetch = wrappedFetch;
  } catch {
    // Some browsers and sandboxed preview hosts make window.fetch strictly read-only.
    installPerformanceResourceObserver();
  }
}
