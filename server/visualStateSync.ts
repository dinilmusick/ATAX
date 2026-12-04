import { openControlPlaneLedger, sanitizeErrorMessage, type LedgerDb } from '../tools/atax-mcp/data-api-ledger.mjs';
import {
  getVisualState,
  getWorkflowGraph,
  hasMeaningfulVisualState,
  hydrateWorkflowFromRemote,
  replaceVisualStateFromRemote,
} from '../tools/atax-mcp/visual-store.mjs';
import { inspectSupabaseConnection } from './supabaseVault.ts';

export const VISUAL_STATE_ROW_SLUG = '__atax_visual_substrate_state__';
const SYNC_TTL_MS = 0;

export type VisualSyncLedger = Pick<LedgerDb, 'request' | 'rpc'>;
export type VisualSyncLedgerFactory = (
  env?: Record<string, string | undefined>,
  fetcher?: typeof fetch
) => Promise<VisualSyncLedger>;

export interface HydrateVisualStateResult {
  hydrated: boolean;
  source: 'unconfigured' | 'cached' | 'remote' | 'local_pushed' | 'in_sync' | 'empty' | 'error';
  pushed: boolean;
  error?: string;
}

let lastCheckedAt = 0;
let lastHostKey = '';
let inFlightHydration: Promise<HydrateVisualStateResult> | null = null;

export function resetVisualStateSyncCacheForTests(): void {
  lastCheckedAt = 0;
  lastHostKey = '';
  inFlightHydration = null;
}

function parseTimestamp(value: unknown): number {
  if (typeof value !== 'string' || !value.trim()) return 0;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

export async function persistVisualStateToSupabase(
  env: Record<string, string | undefined>,
  opts: { fetcher?: typeof fetch; ledgerFactory?: VisualSyncLedgerFactory } = {}
): Promise<{ persisted: boolean; error?: string }> {
  const conn = inspectSupabaseConnection(env);
  if (!conn.configured) {
    return { persisted: false };
  }

  try {
    const ledger = await (opts.ledgerFactory ?? openControlPlaneLedger)(env, opts.fetcher);
    const snapshot = getVisualState();
    await ledger.rpc('atax_mcp_workflow_upsert_v1', {
      payload: {
        slug: VISUAL_STATE_ROW_SLUG,
        name: 'ATAX Visual Substrate State',
        description:
          'Shared canonical ATAX visual graph layout, sticky notes, group boxes, branching routers, attached capabilities, and workflows.',
        status: 'archived',
        steps: [],
        edges: [],
        metadata: {
          kind: 'atax_visual_substrate_state',
          version: 1,
          updatedAt: snapshot.updatedAt,
          state: snapshot,
        },
      },
    });
    lastHostKey = conn.hostLabel || 'configured';
    lastCheckedAt = Date.now();
    return { persisted: true };
  } catch (err) {
    const message = sanitizeErrorMessage(err instanceof Error ? err.message : String(err));
    console.warn('[visual-state-sync] Failed to persist visual state to Supabase:', message);
    return { persisted: false, error: message };
  }
}

export async function persistWorkflowRecordToSupabase(
  env: Record<string, string | undefined>,
  workflowId: string,
  deleted = false,
  opts: { fetcher?: typeof fetch; ledgerFactory?: VisualSyncLedgerFactory } = {}
): Promise<{ persisted: boolean; error?: string }> {
  const conn = inspectSupabaseConnection(env);
  if (!conn.configured || !workflowId) {
    return { persisted: false };
  }

  try {
    const ledger = await (opts.ledgerFactory ?? openControlPlaneLedger)(env, opts.fetcher);
    if (deleted) {
      await ledger.rpc('atax_mcp_workflow_upsert_v1', {
        payload: {
          slug: workflowId,
          name: workflowId,
          description: '',
          status: 'archived',
          steps: [],
          edges: [],
          metadata: {
            kind: 'atax_capability_workflow',
            workflowId,
            deleted: true,
            deletedAt: new Date().toISOString(),
          },
        },
      });
      return { persisted: true };
    }

    const graph = getWorkflowGraph(workflowId);
    await ledger.rpc('atax_mcp_workflow_upsert_v1', {
      payload: {
        slug: graph.workflow.id,
        name: graph.workflow.name,
        description: graph.workflow.description || '',
        status: graph.workflow.status || 'draft',
        steps: graph.capabilityNodes,
        edges: graph.edges,
        metadata: {
          kind: 'atax_capability_workflow',
          version: 1,
          workflow: graph.workflow,
          capabilityNodes: graph.capabilityNodes,
          aspectNodes: graph.aspectNodes,
          subWorkflowNodes: graph.subWorkflowNodes,
          branchingNodes: graph.branchingNodes,
          stickyNotes: graph.stickyNotes,
          groupBoxes: graph.groupBoxes,
          edges: graph.edges,
        },
      },
    });
    return { persisted: true };
  } catch (err) {
    const message = sanitizeErrorMessage(err instanceof Error ? err.message : String(err));
    console.warn('[visual-state-sync] Failed to persist workflow record to Supabase:', message);
    return { persisted: false, error: message };
  }
}

export async function syncWorkflowRecordsDiffToSupabase(
  env: Record<string, string | undefined>,
  beforeState: Record<string, unknown>,
  afterState: Record<string, unknown>,
  opts: { fetcher?: typeof fetch; ledgerFactory?: VisualSyncLedgerFactory } = {}
): Promise<void> {
  const conn = inspectSupabaseConnection(env);
  if (!conn.configured) return;

  const beforeWfs = Array.isArray(beforeState?.workflows)
    ? (beforeState.workflows as Array<{ id?: string }>)
    : [];
  const afterWfs = Array.isArray(afterState?.workflows)
    ? (afterState.workflows as Array<{ id?: string }>)
    : [];

  const beforeIds = new Set(beforeWfs.map((w) => w?.id).filter((id): id is string => Boolean(id)));
  const afterIds = new Set(afterWfs.map((w) => w?.id).filter((id): id is string => Boolean(id)));

  for (const oldId of beforeIds) {
    if (!afterIds.has(oldId)) {
      await persistWorkflowRecordToSupabase(env, oldId, true, opts);
    }
  }

  const wfSlice = (state: Record<string, unknown>, wfId: string) => {
    const scopeKey = `workflow:${wfId}`;
    const byWf = (arr: unknown) =>
      Array.isArray(arr) ? arr.filter((item: { workflowId?: string }) => item?.workflowId === wfId) : [];
    const byScope = (arr: unknown) =>
      Array.isArray(arr) ? arr.filter((item: { scopeKey?: string }) => item?.scopeKey === scopeKey) : [];
    return JSON.stringify({
      workflow: (Array.isArray(state.workflows) ? state.workflows : []).find(
        (w: { id?: string }) => w?.id === wfId
      ),
      capabilityNodes: byWf(state.workflowCapabilityNodes),
      aspectNodes: byWf(state.workflowAspectNodes),
      subWorkflowNodes: byWf(state.workflowSubWorkflowNodes),
      branchingNodes: byScope(state.branchingNodes),
      stickyNotes: byScope(state.stickyNotes),
      groupBoxes: byScope(state.groupBoxes),
      edges: byScope(state.customEdges),
    });
  };

  for (const wfId of afterIds) {
    if (!beforeIds.has(wfId) || wfSlice(beforeState, wfId) !== wfSlice(afterState, wfId)) {
      await persistWorkflowRecordToSupabase(env, wfId, false, opts);
    }
  }
}

export async function hydrateWorkflowRecordsFromSupabase(
  env: Record<string, string | undefined>,
  opts: { fetcher?: typeof fetch; ledgerFactory?: VisualSyncLedgerFactory } = {}
): Promise<{ hydrated: boolean; count: number; error?: string }> {
  const conn = inspectSupabaseConnection(env);
  if (!conn.configured) {
    return { hydrated: false, count: 0 };
  }

  try {
    const ledger = await (opts.ledgerFactory ?? openControlPlaneLedger)(env, opts.fetcher);
    const rows = await ledger.rpc('atax_mcp_workflows_list_v1', {});
    if (!Array.isArray(rows)) {
      return { hydrated: true, count: 0 };
    }
    let count = 0;
    for (const row of rows) {
      if (hydrateWorkflowFromRemote(row)) {
        count += 1;
      }
    }
    return { hydrated: true, count };
  } catch (err) {
    const message = sanitizeErrorMessage(err instanceof Error ? err.message : String(err));
    return { hydrated: false, count: 0, error: message };
  }
}

export async function hydrateVisualStateFromSupabase(
  env: Record<string, string | undefined>,
  opts: { force?: boolean; fetcher?: typeof fetch; ledgerFactory?: VisualSyncLedgerFactory } = {}
): Promise<HydrateVisualStateResult> {
  const conn = inspectSupabaseConnection(env);
  if (!conn.configured) {
    return { hydrated: false, source: 'unconfigured', pushed: false };
  }

  const hostKey = conn.hostLabel || 'configured';
  const now = Date.now();
  if (!opts.force && lastHostKey === hostKey && now - lastCheckedAt < SYNC_TTL_MS) {
    return { hydrated: true, source: 'cached', pushed: false };
  }

  if (inFlightHydration && !opts.force) {
    return inFlightHydration;
  }

  const run = async (): Promise<HydrateVisualStateResult> => {
    try {
      const ledger = await (opts.ledgerFactory ?? openControlPlaneLedger)(env, opts.fetcher);
      const rows = (await ledger.request(
        `capability_workflows?slug=eq.${encodeURIComponent(VISUAL_STATE_ROW_SLUG)}&select=slug,metadata,updated_at&limit=1`
      )) as Array<{ slug?: string; metadata?: Record<string, unknown>; updated_at?: string }>;

      const row = Array.isArray(rows) ? rows[0] : null;
      const metadata = row?.metadata && typeof row.metadata === 'object' ? row.metadata : null;
      const remoteState =
        metadata?.state && typeof metadata.state === 'object'
          ? (metadata.state as Record<string, unknown>)
          : null;

      const localState = getVisualState();
      const localMeaningful = hasMeaningfulVisualState(localState);
      const remoteTs = Math.max(
        parseTimestamp(remoteState?.updatedAt),
        parseTimestamp(metadata?.updatedAt),
        parseTimestamp(row?.updated_at)
      );
      const localTs = parseTimestamp(localState.updatedAt);

      lastHostKey = hostKey;
      lastCheckedAt = Date.now();

      if (remoteState) {
        if (!localMeaningful || remoteTs > localTs) {
          replaceVisualStateFromRemote({
            ...remoteState,
            updatedAt:
              typeof remoteState.updatedAt === 'string' && remoteState.updatedAt.trim()
                ? remoteState.updatedAt
                : row?.updated_at || new Date().toISOString(),
          });
          return { hydrated: true, source: 'remote', pushed: false };
        }
        if (localMeaningful && localTs > remoteTs) {
          const pushResult = await persistVisualStateToSupabase(env, opts);
          return { hydrated: true, source: 'local_pushed', pushed: pushResult.persisted };
        }
        return { hydrated: true, source: 'in_sync', pushed: false };
      }

      if (localMeaningful) {
        const pushResult = await persistVisualStateToSupabase(env, opts);
        return { hydrated: true, source: 'local_pushed', pushed: pushResult.persisted };
      }

      return { hydrated: true, source: 'empty', pushed: false };
    } catch (err) {
      const message = sanitizeErrorMessage(err instanceof Error ? err.message : String(err));
      return { hydrated: false, source: 'error', pushed: false, error: message };
    } finally {
      inFlightHydration = null;
    }
  };

  inFlightHydration = run();
  return inFlightHydration;
}
