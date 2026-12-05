import { createHash } from 'node:crypto';
import { inspectSupabaseConnection, sanitizeVaultMessage } from './supabaseVault.ts';
import {
  deriveTaskActivityState,
  projectTaskExecution,
  propagateActivityStates,
} from '../src/utils/executionProjection.ts';
import type {
  ActiveWorkerFleetRecord,
  ActiveWorkersSubstrateResponse,
  ActiveWorkTriggerSummary,
  CapabilitiesSubstrateResponse,
  CapabilityEndpointRecord,
  CapabilityMcpExportRecord,
  CapabilityMcpServerRecord,
  CapabilityMcpToolRecord,
  CapabilityRecord,
  CapabilityRepoOperationRecord,
  CapabilityRepoRecord,
  CapabilityScriptRecord,
  CapabilityServiceAccountLink,
  CapabilityServiceRecord,
  CapabilitySkillAttachment,
  GoalGraphNodeData,
  HumanWorkspaceSummary,
  IntelligenceModelsSubstrateResponse,
  IntelligenceRouterModelRecord,
  SkillRecord,
  SkillsSubstrateResponse,
  SubstrateSubsystem,
  SubstrateSystem,
  SubstrateSystemEdge,
  SubstrateUniverse,
  SystemFunctionSummary,
  SystemsSubstrateResponse,
  TaskCheckpointSummary,
  TaskContextLimit,
  TaskGraphNodeData,
  TaskOccupancyInfo,
  VisionGoalTaskEdge,
  VisionGraphNodeData,
  VisionsGoalsSubstrateResponse,
  WorkSocketAuditEvent,
  WorkSocketPredicateReceipt,
  WorkSocketSubstrateResponse,
  WorkSocketTaskRecord,
  WorkSocketWorkerRecord,
  WorkIntelligenceRequirement,
} from '../src/types/substrate.ts';

function asRecord(val: unknown): Record<string, unknown> {
  if (val && typeof val === 'object' && !Array.isArray(val)) {
    return val as Record<string, unknown>;
  }
  return {};
}

function asArray(val: unknown): unknown[] {
  return Array.isArray(val) ? val : [];
}

function formatContractKeys(val: unknown): string[] {
  if (Array.isArray(val)) {
    return val
      .map((item) => {
        if (typeof item === 'string') return item;
        if (item && typeof item === 'object') {
          const r = item as Record<string, unknown>;
          return String(r.name || r.key || r.id || r.description || JSON.stringify(r));
        }
        return String(item);
      })
      .filter(Boolean);
  }
  if (val && typeof val === 'object') {
    const entries = Object.entries(val as Record<string, unknown>);
    return entries.map(([k, v]) => {
      if (v === null || v === undefined) return k;
      if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
        return `${k}: ${v}`;
      }
      return k;
    });
  }
  return [];
}

function summarizeJsonContract(val: unknown): string {
  if (!val || typeof val !== 'object') return '{}';
  const keys = Object.keys(val as Record<string, unknown>);
  if (keys.length === 0) return '{}';
  return `{ ${keys.join(', ')} }`;
}

function deriveEvalScript(taskRow: Record<string, unknown>): string {
  const verificationPlan = asRecord(taskRow.verification_plan);
  const loopDef = asRecord(taskRow.loop_definition);
  const taskDef = asRecord(taskRow.task_definition);
  const evaluation = asRecord(loopDef.evaluation);

  const directScript =
    verificationPlan.command ||
    verificationPlan.script ||
    verificationPlan.eval_script ||
    evaluation.command ||
    evaluation.script ||
    taskDef.eval_script ||
    loopDef.transformation;

  if (typeof directScript === 'string' && directScript.trim()) {
    return directScript.trim();
  }

  const criteria = asArray(taskRow.acceptance_criteria);
  if (criteria.length > 0) {
    return criteria
      .map((c) => (typeof c === 'string' ? c : JSON.stringify(c)))
      .join(' | ');
  }

  const checkpoints = asArray(taskRow.checkpoints);
  if (checkpoints.length > 0) {
    const preds = checkpoints
      .map((cp) => {
        const r = asRecord(cp);
        const key = r.predicate_key ? String(r.predicate_key) : '';
        const ver = r.predicate_version ? `@${r.predicate_version}` : '';
        return key ? `${key}${ver}` : '';
      })
      .filter(Boolean);
    if (preds.length > 0) {
      return `predicates: ${preds.join(', ')}`;
    }
  }

  return '';
}

function buildOpaqueAgentLabel(
  agentId: unknown,
  agentName: unknown,
  claimedAt: unknown
): string | null {
  const idStr = typeof agentId === 'string' ? agentId.trim() : '';
  const nameStr = typeof agentName === 'string' ? agentName.trim() : '';
  if (!idStr && !nameStr) return null;

  const opaqueSuffix = idStr
    ? createHash('sha256').update(idStr).digest('hex').slice(0, 6)
    : 'none';
  const baseName = nameStr || 'Agent';
  if (typeof claimedAt === 'string' && claimedAt) {
    const d = new Date(claimedAt);
    if (!Number.isNaN(d.getTime())) {
      const iso = d.toISOString().replace('T', ' ').slice(0, 19) + ' UTC';
      return `${baseName} · ${iso} · #${opaqueSuffix}`;
    }
  }
  return `${baseName} · #${opaqueSuffix}`;
}

function deriveOccupancy(row: Record<string, unknown>, nowMs: number): TaskOccupancyInfo {
  const status = String(row.status || '');
  const claimedAt = typeof row.claimed_at === 'string' ? row.claimed_at : null;
  const heartbeatAt = typeof row.heartbeat_at === 'string' ? row.heartbeat_at : null;
  const claimExpiresAt = typeof row.claim_expires_at === 'string' ? row.claim_expires_at : null;
  const agentDisplayLabel = buildOpaqueAgentLabel(
    row.claimed_by_agent_id,
    row.claimed_by_agent_name,
    claimedAt
  );
  const currentStep = typeof row.current_step === 'string' && row.current_step.trim()
    ? row.current_step.trim()
    : null;
  const blocker = typeof row.blocker === 'string' && row.blocker.trim()
    ? row.blocker.trim()
    : null;

  let leaseState: TaskOccupancyInfo['leaseState'] = 'no_claim';
  if (agentDisplayLabel || claimedAt || claimExpiresAt) {
    if (claimExpiresAt) {
      const expMs = Date.parse(claimExpiresAt);
      if (Number.isNaN(expMs)) {
        leaseState = 'unknown';
      } else if (expMs > nowMs && status === 'running') {
        leaseState = 'lease_valid';
      } else {
        leaseState = 'lease_expired';
      }
    } else if (status === 'running') {
      leaseState = 'unknown';
    } else {
      leaseState = 'lease_expired';
    }
  }

  return {
    agentDisplayLabel,
    claimedAt,
    heartbeatAt,
    claimExpiresAt,
    leaseState,
    currentStep,
    blocker,
  };
}

function summarizeHumanWorkspace(raw: unknown): HumanWorkspaceSummary | null {
  const cfg = asRecord(raw);
  if (Object.keys(cfg).length === 0) return null;
  const resources = asArray(cfg.resources)
    .map((entry) => {
      const rec = asRecord(entry);
      const url = typeof rec.url === 'string' ? rec.url : '';
      return {
        label: typeof rec.label === 'string' && rec.label.trim() ? rec.label.trim() : url,
        url,
        description: typeof rec.description === 'string' && rec.description.trim() ? rec.description.trim() : null,
      };
    })
    .filter((r) => r.url);
  const resultCfg = asRecord(cfg.result);
  return {
    instructions:
      typeof cfg.instructions === 'string' && cfg.instructions.trim() ? cfg.instructions.trim() : null,
    resources,
    resultPrompt:
      typeof resultCfg.prompt === 'string' && resultCfg.prompt.trim()
        ? resultCfg.prompt.trim()
        : null,
  };
}

function parseCheckpoints(raw: unknown): TaskCheckpointSummary[] {
  return asArray(raw)
    .map((cp) => {
      const r = asRecord(cp);
      return {
        parameterId: String(r.parameter_id || r.id || ''),
        objective: String(r.objective || r.description || ''),
        status: String(r.status || 'pending'),
        predicateKey: r.predicate_key ? String(r.predicate_key) : null,
      };
    })
    .filter((cp) => cp.parameterId || cp.objective);
}

type SafeQueryResult =
  | { ok: true; rows: Array<Record<string, unknown>> }
  | { ok: false; error: string };

interface DataApiConfig {
  baseUrl: string;
  apiKey: string;
}

function inspectDataApiConfig(env: Record<string, string | undefined>): DataApiConfig {
  const normalizedEnv: Record<string, string | undefined> = {
    ATAX_SUPABASE_URL: env.ATAX_SUPABASE_URL || env.SUPABASE_URL,
    ATAX_SUPABASE_SECRET_KEY:
      env.ATAX_SUPABASE_SECRET_KEY || env.SUPABASE_SERVICE_ROLE_KEY || env.SUPABASE_SECRET_KEY,
  };
  const inspection = inspectSupabaseConnection(normalizedEnv);
  if (!inspection.configured || !inspection.baseUrl || !inspection.apiKey) {
    throw new Error(
      inspection.error ||
        'Supabase backend is not connected. Configure ATAX_SUPABASE_URL and ATAX_SUPABASE_SECRET_KEY in your environment.'
    );
  }
  return { baseUrl: inspection.baseUrl, apiKey: inspection.apiKey };
}

function createDataApiClient(config: DataApiConfig, fetcher: typeof fetch) {
  const headers = {
    apikey: config.apiKey,
    Authorization: `Bearer ${config.apiKey}`,
    Accept: 'application/json',
  };

  async function selectAll(pathWithQuery: string): Promise<SafeQueryResult> {
    try {
      const pageSize = 1000;
      const rows: Array<Record<string, unknown>> = [];
      for (let offset = 0; offset < 20000; offset += pageSize) {
        const res = await fetcher(`${config.baseUrl}/rest/v1/${pathWithQuery}`, {
          method: 'GET',
          headers: { ...headers, Range: `${offset}-${offset + pageSize - 1}` },
          signal: AbortSignal.timeout(15000),
        });
        if (!res.ok) {
          return { ok: false, error: `Supabase Data API query failed (HTTP ${res.status})` };
        }
        const chunk = (await res.json()) as unknown;
        if (!Array.isArray(chunk)) {
          return { ok: false, error: 'Unexpected response format from Supabase Data API' };
        }
        for (const item of chunk) {
          rows.push(asRecord(item));
        }
        if (chunk.length < pageSize) break;
      }
      return { ok: true, rows };
    } catch (err) {
      const rawMsg = err instanceof Error ? err.message : 'Supabase Data API request failed';
      return {
        ok: false,
        error: sanitizeVaultMessage(rawMsg, config.apiKey, config.baseUrl) || 'Supabase Data API request failed',
      };
    }
  }

  async function callRpc(name: string, body: Record<string, unknown> = {}): Promise<SafeQueryResult> {
    try {
      const res = await fetcher(`${config.baseUrl}/rest/v1/rpc/${encodeURIComponent(name)}`, {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(15000),
      });
      if (!res.ok) {
        return { ok: false, error: `Supabase Data API RPC failed (HTTP ${res.status})` };
      }
      if (res.status === 204) {
        return { ok: true, rows: [{ value: null }] };
      }
      const text = await res.text();
      const data = text && text.trim() ? JSON.parse(text) : null;
      return { ok: true, rows: [{ value: data }] };
    } catch (err) {
      const rawMsg = err instanceof Error ? err.message : 'Supabase Data API RPC request failed';
      return {
        ok: false,
        error:
          sanitizeVaultMessage(rawMsg, config.apiKey, config.baseUrl) ||
          'Supabase Data API RPC request failed',
      };
    }
  }

  return { selectAll, callRpc };
}

export function createSubstrateService(
  env: Record<string, string | undefined> = process.env,
  fetcher: typeof fetch = fetch
) {
  function resolveApi(): ReturnType<typeof createDataApiClient> {
    return createDataApiClient(inspectDataApiConfig(env), fetcher);
  }

  async function getSystemsGraph(): Promise<SystemsSubstrateResponse> {
    const api = resolveApi();
    const fetchedAt = new Date().toISOString();

    let universesRes: SafeQueryResult;
    let systemsRes: SafeQueryResult;
    let fnRes: SafeQueryResult;
    let memCountsRes: SafeQueryResult;
    let constraintsRes: SafeQueryResult;
    let relRes: SafeQueryResult;
    let wormholesRes: SafeQueryResult;
    let overviewRpc: SafeQueryResult | null = null;

    [universesRes, systemsRes] = await Promise.all([
      api.selectAll(
        'universes?select=id,universe_key,name,description,status&status=neq.retired&order=created_at.asc'
      ),
      api.selectAll(
        'systems?select=id,universe_id,system_key,parent_system_id,name,system_type,description,status,parameters,context_version&status=neq.retired&order=created_at.asc,name.asc'
      ),
    ]);
    if (systemsRes.ok) {
      const universeNameById = new Map(
        (universesRes.ok ? universesRes.rows : []).map((u) => [String(u.id), String(u.name || '')])
      );
      systemsRes = {
        ok: true,
        rows: systemsRes.rows.map((s) => ({
          ...s,
          universe_name: s.universe_id ? universeNameById.get(String(s.universe_id)) ?? null : null,
        })),
      };
      const [rawFns, rawMems, rawCons, rawRels, rawWormholes] = await Promise.all([
        api.selectAll(
          'system_functions?select=id,system_id,function_key,name,description,input_contract,output_contract,transformation,status&order=created_at.asc'
        ),
        api.selectAll('system_memories?select=system_id,memory_type&status=eq.active'),
        api.selectAll('system_constraints?select=system_id'),
        api.selectAll(
          'system_relationships?select=id,source_system_id,target_system_id,relation_type,description&order=created_at.asc'
        ),
        api.selectAll(
          'system_wormholes?select=id,source_system_id,target_system_id,status,sync_mode,description&status=neq.closed&order=created_at.asc'
        ),
      ]);
      fnRes = rawFns;
      if (rawMems.ok) {
        const counts = new Map<string, { active: number; constraint: number }>();
        for (const m of rawMems.rows) {
          const sid = String(m.system_id || '');
          const cur = counts.get(sid) ?? { active: 0, constraint: 0 };
          cur.active += 1;
          if (m.memory_type === 'constraint') cur.constraint += 1;
          counts.set(sid, cur);
        }
        memCountsRes = {
          ok: true,
          rows: Array.from(counts.entries()).map(([system_id, c]) => ({
            system_id,
            active_memories: c.active,
            constraint_memories: c.constraint,
          })),
        };
      } else {
        memCountsRes = rawMems;
      }
      if (rawCons.ok) {
        const counts = new Map<string, number>();
        for (const c of rawCons.rows) {
          const sid = String(c.system_id || '');
          counts.set(sid, (counts.get(sid) ?? 0) + 1);
        }
        constraintsRes = {
          ok: true,
          rows: Array.from(counts.entries()).map(([system_id, cnt]) => ({ system_id, cnt })),
        };
      } else {
        constraintsRes = rawCons;
      }
      relRes = rawRels.ok
        ? {
            ok: true,
            rows: rawRels.rows.map((r) => ({
              ...r,
              source: r.source_system_id,
              target: r.target_system_id,
            })),
          }
        : rawRels;
      wormholesRes = rawWormholes.ok
        ? {
            ok: true,
            rows: rawWormholes.rows.map((w) => ({
              ...w,
              source: w.source_system_id,
              target: w.target_system_id,
            })),
          }
        : rawWormholes;
    } else {
      fnRes = { ok: false, error: 'Skipped' };
      memCountsRes = { ok: false, error: 'Skipped' };
      constraintsRes = { ok: false, error: 'Skipped' };
      relRes = { ok: false, error: 'Skipped' };
      wormholesRes = { ok: false, error: 'Skipped' };
      const rpc = await api.callRpc('agent_context_overview');
      overviewRpc = rpc.ok ? { ok: true, rows: [{ overview: rpc.rows[0]?.value }] } : rpc;
    }

    if (systemsRes.ok) {
      const functionsBySystem = new Map<string, SystemFunctionSummary[]>();
      if (fnRes.ok) {
        for (const r of fnRes.rows) {
          const sysId = String(r.system_id || '');
          const list = functionsBySystem.get(sysId) ?? [];
          list.push({
            key: String(r.function_key || ''),
            name: String(r.name || ''),
            description: String(r.description || ''),
            status: String(r.status || 'active'),
            inputContract: summarizeJsonContract(r.input_contract),
            outputContract: summarizeJsonContract(r.output_contract),
          });
          functionsBySystem.set(sysId, list);
        }
      }

      const memMap = new Map<string, { memories: number; constraints: number }>();
      if (memCountsRes.ok) {
        for (const r of memCountsRes.rows) {
          memMap.set(String(r.system_id), {
            memories: Number(r.active_memories || 0),
            constraints: Number(r.constraint_memories || 0),
          });
        }
      }
      if (constraintsRes.ok) {
        for (const r of constraintsRes.rows) {
          const id = String(r.system_id);
          const cur = memMap.get(id) ?? { memories: 0, constraints: 0 };
          cur.constraints += Number(r.cnt || 0);
          memMap.set(id, cur);
        }
      }

      const topLevelRows = systemsRes.rows.filter((r) => !r.parent_system_id);
      const childRows = systemsRes.rows.filter((r) => Boolean(r.parent_system_id));
      const subsystemsByParent = new Map<string, SubstrateSubsystem[]>();
      for (const c of childRows) {
        const parentId = String(c.parent_system_id);
        const list = subsystemsByParent.get(parentId) ?? [];
        const fns = functionsBySystem.get(String(c.id)) ?? [];
        list.push({
          id: String(c.id),
          systemId: parentId,
          readableKey: String(c.system_key || c.id),
          name: String(c.name || ''),
          subsystemType: String(c.system_type || 'general'),
          status: String(c.status || 'active'),
          contract:
            fns.length > 0
              ? `${fns[0].key}: ${fns[0].inputContract} -> ${fns[0].outputContract}`
              : summarizeJsonContract(c.parameters),
          description: String(c.description || ''),
        });
        subsystemsByParent.set(parentId, list);
      }

      const systems: SubstrateSystem[] = topLevelRows.map((r, index) => {
        const id = String(r.id);
        const counts = memMap.get(id) ?? { memories: 0, constraints: 0 };
        return {
          id,
          universeId: r.universe_id ? String(r.universe_id) : null,
          universeName: r.universe_name ? String(r.universe_name) : null,
          systemKey: String(r.system_key || id),
          name: String(r.name || ''),
          systemType: String(r.system_type || 'general'),
          status: String(r.status || 'active'),
          description: String(r.description || ''),
          contextVersion: Number(r.context_version || 1),
          parameters: asRecord(r.parameters),
          functions: functionsBySystem.get(id) ?? [],
          memoriesCount: counts.memories,
          constraintsCount: counts.constraints,
          subsystems: subsystemsByParent.get(id) ?? [],
          position: { x: 20 + (index % 3) * 440, y: 20 + Math.floor(index / 3) * 290 },
        };
      });

      const edges: SubstrateSystemEdge[] = [];
      if (relRes.ok) {
        for (const r of relRes.rows) {
          edges.push({
            id: `rel-${r.id}`,
            source: String(r.source),
            target: String(r.target),
            relationType: String(r.relation_type) as SubstrateSystemEdge['relationType'],
            label: String(r.relation_type || 'related_to'),
          });
        }
      }
      if (wormholesRes.ok) {
        for (const w of wormholesRes.rows) {
          const syncMode = String(w.sync_mode || 'bidirectional') as SubstrateSystemEdge['syncMode'];
          edges.push({
            id: `wh-${w.id}`,
            source: String(w.source),
            target: String(w.target),
            relationType: 'wormhole',
            label: `wormhole · ${syncMode}`,
            isWormhole: true,
            syncMode,
          });
        }
      }

      const universes: SubstrateUniverse[] = universesRes.ok
        ? universesRes.rows.map((u) => ({
            id: String(u.id),
            universeKey: String(u.universe_key || ''),
            name: String(u.name || ''),
            description: String(u.description || ''),
            status: String(u.status || 'active'),
          }))
        : [];

      return { universes, systems, edges, fetchedAt };
    }

    const overviewRes = overviewRpc ?? { ok: false as const, error: 'Unavailable' };
    if (overviewRes.ok && overviewRes.rows[0]?.overview) {
      const ov = asRecord(overviewRes.rows[0].overview);
      const rawSystems = asArray(ov.systems).map(asRecord);
      const rawRels = asArray(ov.system_relationships).map(asRecord);
      const rawWormholes = asArray(ov.system_wormholes).map(asRecord);
      const systems: SubstrateSystem[] = rawSystems
        .filter((s) => !s.parent_system_id)
        .map((s, idx) => ({
          id: String(s.id || s.system_key || idx),
          universeId: s.universe_id ? String(s.universe_id) : null,
          universeName: s.universe_name ? String(s.universe_name) : null,
          systemKey: String(s.system_key || ''),
          name: String(s.name || ''),
          systemType: String(s.system_type || 'general'),
          status: String(s.status || 'active'),
          description: String(s.description || ''),
          contextVersion: Number(s.context_version || 1),
          parameters: asRecord(s.parameters),
          functions: asArray(s.functions).map((f) => {
            const fn = asRecord(f);
            return {
              key: String(fn.function_key || fn.key || ''),
              name: String(fn.name || ''),
              inputContract: summarizeJsonContract(fn.input_contract),
              outputContract: summarizeJsonContract(fn.output_contract),
            };
          }),
          memoriesCount: Number(s.memories_count || 0),
          constraintsCount: Number(s.constraints_count || 0),
          subsystems: [],
          position: { x: 20 + (idx % 3) * 440, y: 20 + Math.floor(idx / 3) * 290 },
        }));

      const edges: SubstrateSystemEdge[] = [
        ...rawRels.map((r, i) => ({
          id: `rel-${r.id || i}`,
          source: String(r.source_system_id || r.source || ''),
          target: String(r.target_system_id || r.target || ''),
          relationType: String(r.relation_type || 'related_to') as SubstrateSystemEdge['relationType'],
          label: String(r.relation_type || 'related_to'),
        })),
        ...rawWormholes.map((w, i) => ({
          id: `wh-${w.id || i}`,
          source: String(w.source_system_id || w.source || ''),
          target: String(w.target_system_id || w.target || ''),
          relationType: 'wormhole' as const,
          label: `wormhole · ${String(w.sync_mode || 'bidirectional')}`,
          isWormhole: true,
          syncMode: String(w.sync_mode || 'bidirectional') as SubstrateSystemEdge['syncMode'],
        })),
      ];

      return {
        universes: asArray(ov.universes).map((u) => {
          const r = asRecord(u);
          return {
            id: String(r.id || r.universe_key || ''),
            universeKey: String(r.universe_key || ''),
            name: String(r.name || ''),
            description: String(r.description || ''),
            status: String(r.status || 'active'),
          };
        }),
        systems,
        edges,
        fetchedAt,
      };
    }

    throw new Error(systemsRes.error || 'Unable to read systems from connected Supabase database.');
  }

  async function getVisionsGoalsGraph(): Promise<VisionsGoalsSubstrateResponse> {
    const api = resolveApi();
    const fetchedAt = new Date().toISOString();
    const nowMs = Date.now();

    let visionsRes: SafeQueryResult;
    let targetsRes: SafeQueryResult;
    let linksRes: SafeQueryResult;
    let goalsRes: SafeQueryResult;
    let tasksRes: SafeQueryResult;
    let goalDepsRes: SafeQueryResult = { ok: false, error: 'Skipped' };
    let taskDepsRes: SafeQueryResult = { ok: false, error: 'Skipped' };
    let budgetsRes: SafeQueryResult = { ok: false, error: 'Skipped' };
    let atomEdgesRes: SafeQueryResult = { ok: false, error: 'Skipped' };
    let taskEventsRes: SafeQueryResult = { ok: false, error: 'Skipped' };
    let overviewRpc: SafeQueryResult | null = null;

    let rawSystemsRes: SafeQueryResult;
    [visionsRes, targetsRes, linksRes, goalsRes, tasksRes, rawSystemsRes] = await Promise.all([
      api.selectAll(
        'visions?select=id,vision_key,title,description,target,status,metadata,created_at,updated_at&status=neq.archived&order=updated_at.desc'
      ),
      api.selectAll('vision_targets?select=id,vision_id,parent_target_id,target,label'),
      api.selectAll('vision_target_goals?select=vision_target_id,goal_id'),
      api.selectAll(
        'goals?select=id,goal_key,name,description,status,goal_type,target,user_priority,goal_loop_definition,goal_loop_iteration,system_id,deadline_at,metadata,created_at,updated_at&status=not.in.(archived,cancelled)&order=user_priority.desc.nullslast,updated_at.desc'
      ),
      api.selectAll(
        'tasks?select=id,task_key,goal_id,parent_task_id,task_name,description,task_type,status,verification_status,priority,execution_actor_type,human_workspace,claimed_by_agent_id,claimed_by_agent_name,claimed_by_human_subject,claimed_at,heartbeat_at,heartbeat_context,claim_expires_at,current_step,blocker,blocker_notoriety,input_contract,output_contract,required_tools,required_capabilities,acceptance_criteria,verification_plan,loop_definition,task_definition,checkpoints,started_at,due_at,metadata,updated_at&status=not.in.(cancelled,abandoned)&order=priority.asc,started_at.asc'
      ),
      api.selectAll('systems?select=id,system_key,name'),
    ]);

    if (linksRes.ok && targetsRes.ok) {
      const targetById = new Map(targetsRes.rows.map((t) => [String(t.id), t]));
      linksRes = {
        ok: true,
        rows: linksRes.rows.map((l) => {
          const target = targetById.get(String(l.vision_target_id));
          return {
            ...l,
            vision_id: target?.vision_id ?? null,
            target_label: target?.label ?? '',
          };
        }),
      };
    }

    const systemNameByKey = new Map<string, string>();
    const sysKeyById = new Map<string, string>();
    if (rawSystemsRes.ok) {
      for (const s of rawSystemsRes.rows) {
        if (s.system_key) {
          sysKeyById.set(String(s.id), String(s.system_key));
          systemNameByKey.set(String(s.system_key), String(s.name || s.system_key));
        }
      }
    }

    if (goalsRes.ok && rawSystemsRes.ok) {
      goalsRes = {
        ok: true,
        rows: goalsRes.rows.map((g) => ({
          ...g,
          system_key: g.system_id ? sysKeyById.get(String(g.system_id)) ?? null : null,
        })),
      };
    }

    if (goalsRes.ok && !tasksRes.ok) {
      tasksRes = await api.selectAll(
        'tasks?select=id,task_key,goal_id,parent_task_id,task_name,description,task_type,status,verification_status,priority,claimed_by_agent_id,claimed_by_agent_name,claimed_at,heartbeat_at,heartbeat_context,claim_expires_at,current_step,blocker,blocker_notoriety,input_contract,output_contract,required_tools,required_capabilities,acceptance_criteria,verification_plan,loop_definition,task_definition,checkpoints,started_at,due_at,metadata,updated_at&status=not.in.(cancelled,abandoned)&order=priority.asc,started_at.asc'
      );
    }

    if (goalsRes.ok && tasksRes.ok) {
      const [rawGoalDeps, rawTaskDeps, rawBudgets, rawAtomEdges, rawTaskEvents] = await Promise.all([
        api.selectAll('goal_dependencies?select=id,goal_id,depends_on_goal_id,dependency_type'),
        api.selectAll('task_dependencies?select=id,task_id,depends_on_task_id,dependency_type'),
        api.selectAll('socket_task_budgets?select=task_id,max_total,input_used,output_used'),
        api.selectAll(
          'socket_atomization_edges?select=source_task_id,target_task_id,dependency_type,source_output,target_input'
        ),
        api.selectAll(
          'task_events?select=id,task_id,event_type,agent_id,message,payload,occurred_at&order=occurred_at.desc&limit=2000'
        ),
      ]);
      taskEventsRes = rawTaskEvents.ok
        ? rawTaskEvents
        : await api.selectAll('task_events?select=*&order=occurred_at.desc&limit=2000');
      goalDepsRes = rawGoalDeps.ok
        ? {
            ok: true,
            rows: rawGoalDeps.rows.map((d) => ({
              ...d,
              target: d.goal_id,
              source: d.depends_on_goal_id,
            })),
          }
        : rawGoalDeps;
      taskDepsRes = rawTaskDeps.ok
        ? {
            ok: true,
            rows: rawTaskDeps.rows.map((d) => ({
              ...d,
              target: d.task_id,
              source: d.depends_on_task_id,
            })),
          }
        : rawTaskDeps;
      budgetsRes = rawBudgets;
      atomEdgesRes = rawAtomEdges.ok
        ? {
            ok: true,
            rows: rawAtomEdges.rows.map((ae) => ({
              ...ae,
              source: ae.source_task_id,
              target: ae.target_task_id,
            })),
          }
        : rawAtomEdges;
    } else {
      const rpc = await api.callRpc('goal_ledger_overview', { tags_in: null });
      overviewRpc = rpc.ok ? { ok: true, rows: [{ overview: rpc.rows[0]?.value }] } : rpc;
    }

    const parseWorkIntelligence = (raw: unknown): WorkIntelligenceRequirement | undefined => {
      const wi = asRecord(raw);
      const dims = asRecord(wi.dimensions);
      const keys = ['reasoning','planning','tool_use','context','execution'] as const;
      const dimensions = Object.fromEntries(keys.map((k) => [k, Math.max(0, Math.min(100, Number(dims[k] ?? 0)))])) as WorkIntelligenceRequirement['dimensions'];
      const domainTags = asArray(wi.domainTags ?? wi.domain_tags).map(String).map((v) => v.trim().toLowerCase()).filter(Boolean);
      if (!keys.some((k) => dimensions[k] > 0) && domainTags.length === 0) return undefined;
      return {
        dimensions,
        domainTags: [...new Set(domainTags)],
        minimum: Math.min(...keys.map((k) => dimensions[k])),
        weights: Object.fromEntries(keys.map((k) => [k, 1])) as WorkIntelligenceRequirement['weights'],
      };
    };

    const extractTimestamp = (val: unknown): string | null =>
      typeof val === 'string' && val.trim() && !Number.isNaN(Date.parse(val)) ? val.trim() : null;

    const assignVisionsToAllGoals = (
      baseVisions: VisionGraphNodeData[],
      rawGoals: GoalGraphNodeData[]
    ): VisionGraphNodeData[] => {
      const resultVisions = baseVisions.map((v) => ({ ...v }));
      const goalsPerVision = new Map<string, GoalGraphNodeData[]>();
      for (const g of rawGoals) {
        if (!g.visionId) continue;
        const list = goalsPerVision.get(g.visionId) ?? [];
        list.push(g);
        goalsPerVision.set(g.visionId, list);
      }
      for (const v of resultVisions) {
        const list = goalsPerVision.get(v.id) ?? [];
        v.goalsCount = list.length;
        if (!v.createdAt) {
          const starts = list
            .map((g) => g.createdAt)
            .filter((d): d is string => Boolean(d))
            .sort((a, b) => Date.parse(a) - Date.parse(b));
          if (starts.length > 0) v.createdAt = starts[0];
        }
        if (!v.deadlineAt) {
          const deadlines = list
            .map((g) => g.deadlineAt)
            .filter((d): d is string => Boolean(d))
            .sort((a, b) => Date.parse(a) - Date.parse(b));
          if (deadlines.length > 0) v.deadlineAt = deadlines[0];
        }
        if (list.some((g) => g.status === 'blocked')) {
          v.status = 'blocked';
        } else if (list.some((g) => g.status === 'active' || g.status === 'in_progress')) {
          v.status = 'active';
        }
      }

      return resultVisions;
    };

    if (goalsRes.ok && tasksRes.ok) {
      const budgetByTask = new Map<string, TaskContextLimit>();
      if (budgetsRes.ok) {
        for (const b of budgetsRes.rows) {
          const maxTokens = Number(b.max_total || 0);
          const usedTokens = Number(b.input_used || 0) + Number(b.output_used || 0);
          if (maxTokens > 0) {
            budgetByTask.set(String(b.task_id), {
              usedTokens,
              maxTokens,
              windowLabel: `${Math.round(maxTokens / 1000)}k tok`,
            });
          }
        }
      }

      const goalToVision = new Map<string, { visionId: string; targetLabel: string }>();
      if (linksRes.ok) {
        for (const l of linksRes.rows) {
          if (l.vision_id) {
            goalToVision.set(String(l.goal_id), {
              visionId: String(l.vision_id),
              targetLabel: String(l.target_label || ''),
            });
          }
        }
      }

      const rawEventsByTask = new Map<string, Array<Record<string, unknown>>>();
      if (taskEventsRes.ok) {
        for (const ev of taskEventsRes.rows) {
          const tid = String(ev.task_id || '');
          if (!tid) continue;
          const list = rawEventsByTask.get(tid) ?? [];
          list.push(ev);
          rawEventsByTask.set(tid, list);
        }
      }

      const tasksByGoal = new Map<string, TaskGraphNodeData[]>();
      const tasks: TaskGraphNodeData[] = tasksRes.rows.map((r, idx) => {
        const taskId = String(r.id);
        const goalId = r.goal_id ? String(r.goal_id) : null;
        const meta = asRecord(r.metadata);
        const requiredTools = asArray(r.required_tools).map((t) =>
          typeof t === 'string' ? t : String(asRecord(t).slug || asRecord(t).name || t)
        );
        const requiredCaps = asArray(r.required_capabilities).map((c) => String(c));
        const toolsAvailable = Array.from(new Set([...requiredTools, ...requiredCaps])).filter(Boolean);
        const executionActorType: 'human' | 'agent' =
          r.execution_actor_type === 'human' ? 'human' : 'agent';
        const occupancy = deriveOccupancy(r, nowMs);
        const execution = projectTaskExecution({
          taskId,
          status: String(r.status || 'queued'),
          executionActorType,
          leaseState: occupancy.leaseState,
          claimedByAgentId: typeof r.claimed_by_agent_id === 'string' ? r.claimed_by_agent_id : null,
          claimedByHumanSubject:
            typeof r.claimed_by_human_subject === 'string' ? r.claimed_by_human_subject : null,
          blocker: occupancy.blocker,
          heartbeatAt: occupancy.heartbeatAt,
          currentStep: occupancy.currentStep,
          heartbeatContext: asRecord(r.heartbeat_context),
          toolsAvailable,
          events: rawEventsByTask.get(taskId) ?? [],
          nowMs,
        });

        const task: TaskGraphNodeData = {
          id: taskId,
          readableKey: String(r.task_key || taskId),
          goalId,
          parentTaskId: r.parent_task_id ? String(r.parent_task_id) : null,
          title: String(r.task_name || r.task_key || 'Untitled Task'),
          description: r.description ? String(r.description) : undefined,
          taskType: String(r.task_type || 'general'),
          status: String(r.status || 'queued'),
          verificationStatus: String(r.verification_status || 'not_started'),
          executionActorType,
          humanWorkspace: summarizeHumanWorkspace(r.human_workspace),
          evalScript: deriveEvalScript(r),
          inputs: formatContractKeys(r.input_contract),
          outputs: formatContractKeys(r.output_contract),
          toolsAvailable,
          contextLimit: budgetByTask.get(taskId) ?? null,
          checkpoints: parseCheckpoints(r.checkpoints),
          occupancy,
          execution,
          blockerNotoriety: Number(r.blocker_notoriety || 0),
          startedAt: extractTimestamp(r.started_at),
          dueAt: extractTimestamp(r.due_at) || extractTimestamp(meta.due_at) || extractTimestamp(meta.deadline_at),
          workIntelligence,
          updatedAt: r.updated_at ? String(r.updated_at) : null,
          position: { x: 20 + idx * 360, y: 98 },
        };

        if (goalId) {
          const list = tasksByGoal.get(goalId) ?? [];
          list.push(task);
          tasksByGoal.set(goalId, list);
        }
        return task;
      });

      const goalTargetsById = new Map<string, { type: string; id: string }>();
      const goals: GoalGraphNodeData[] = goalsRes.rows.map((g, idx) => {
        const goalId = String(g.id);
        const visionLink = goalToVision.get(goalId);
        const visionId = visionLink?.visionId ?? null;
        const targetObj = asRecord(g.target);
        const meta = asRecord(g.metadata);
        const workIntelligence = parseWorkIntelligence(meta.work_intelligence);
        goalTargetsById.set(goalId, {
          type: String(targetObj.type || 'system'),
          id: String(targetObj.id || ''),
        });

        const goalTasks = tasksByGoal.get(goalId) ?? [];
        const verifiedCount = goalTasks.filter(
          (t) =>
            t.status === 'completed' &&
            (t.verificationStatus === 'verified' || t.verificationStatus === 'not_required')
        ).length;
        const progress =
          g.status === 'completed'
            ? 100
            : goalTasks.length > 0
            ? Math.round((verifiedCount / goalTasks.length) * 100)
            : 0;
        const maxNotoriety = goalTasks.reduce((acc, t) => Math.max(acc, t.blockerNotoriety), 0);
        const loopDef = asRecord(g.goal_loop_definition);
        const maxIterations = Number(loopDef.max_iterations || 0);

        return {
          id: goalId,
          readableKey: String(g.goal_key || goalId),
          visionId,
          visionTargetLabel: visionLink?.targetLabel ?? null,
          systemKey: g.system_key ? String(g.system_key) : null,
          title: String(g.name || g.goal_key || 'Untitled Goal'),
          description: g.description ? String(g.description) : undefined,
          goalType: String(g.goal_type || 'general'),
          priority: Number(g.user_priority ?? 0.5),
          status: String(g.status || 'planning'),
          blockerNotoriety: maxNotoriety,
          progress,
          maxIterations,
          currentIteration: Number(g.goal_loop_iteration || 0),
          tasksCount: goalTasks.length,
          createdAt: extractTimestamp(g.created_at),
          deadlineAt: extractTimestamp(g.deadline_at) || extractTimestamp(meta.deadline_at),
          workIntelligence,
          position: { x: 24 + idx * 356, y: 112 },
        };
      });

      const baseVisions: VisionGraphNodeData[] = visionsRes.ok
        ? visionsRes.rows.map((v, idx) => {
            const vid = String(v.id);
            const target = asRecord(v.target);
            const meta = asRecord(v.metadata);
            const workIntelligence = parseWorkIntelligence(meta.work_intelligence);
            const rawTargetType = String(target.type || 'system');
            const rawTargetId = String(target.id || '');
            const displayTargetLabel =
              rawTargetType === 'system' && sysKeyById.has(rawTargetId)
                ? sysKeyById.get(rawTargetId)!
                : rawTargetId;
            return {
              id: vid,
              readableKey: String(v.vision_key || vid),
              title: String(v.title || v.vision_key || 'Untitled Vision'),
              description: String(v.description || ''),
              targetType: rawTargetType,
              targetLabel: displayTargetLabel,
              status: String(v.status || 'planning'),
              goalsCount: 0,
              createdAt: extractTimestamp(v.created_at),
              deadlineAt: extractTimestamp(meta.deadline_at) || extractTimestamp(meta.due_at),
              workIntelligence,
              position: { x: 20 + idx * 450, y: 20 },
            };
          })
        : [];

      const visions = assignVisionsToAllGoals(baseVisions, goals);
      const propagated = propagateActivityStates(visions, goals, tasks);

      const edges: VisionGoalTaskEdge[] = [];
      if (goalDepsRes.ok) {
        for (const d of goalDepsRes.rows) {
          edges.push({
            id: `gd-${d.id}`,
            source: String(d.source),
            target: String(d.target),
            edgeKind: 'goal_dependency',
            dependencyType: d.dependency_type === 'advisory' ? 'advisory' : 'blocking',
            label: String(d.dependency_type || 'blocking'),
          });
        }
      }
      if (taskDepsRes.ok) {
        for (const d of taskDepsRes.rows) {
          edges.push({
            id: `td-${d.id}`,
            source: String(d.source),
            target: String(d.target),
            edgeKind: 'task_dependency',
            dependencyType: d.dependency_type === 'advisory' ? 'advisory' : 'blocking',
            label: String(d.dependency_type || 'blocking'),
          });
        }
      }
      if (atomEdgesRes.ok) {
        for (const ae of atomEdgesRes.rows) {
          edges.push({
            id: `ae-${ae.source}-${ae.target}-${ae.target_input}`,
            source: String(ae.source),
            target: String(ae.target),
            edgeKind: 'artifact_flow',
            dependencyType: ae.dependency_type === 'advisory' ? 'advisory' : 'blocking',
            label: `${String(ae.source_output)} -> ${String(ae.target_input)}`,
          });
        }
      }

      return {
        visions: propagated.visions,
        goals: propagated.goals,
        tasks: propagated.tasks,
        edges,
        fetchedAt,
      };
    }

    const rpcRes = overviewRpc ?? { ok: false as const, error: 'Unavailable' };
    if (rpcRes.ok && rpcRes.rows[0]?.overview) {
      const ov = asRecord(rpcRes.rows[0].overview);
      const rawGoals = asArray(ov.goals).map(asRecord);
      const goals: GoalGraphNodeData[] = [];
      const tasks: TaskGraphNodeData[] = [];
      const edges: VisionGoalTaskEdge[] = [];
      const taskKeyToId = new Map<string, string>();
      const goalTargetsById = new Map<string, { type: string; id: string }>();

      rawGoals.forEach((g, gi) => {
        const goalId = String(g.id || g.goal_key || gi);
        const rawTasks = asArray(g.tasks).map(asRecord);
        const taskCounts = asRecord(g.task_counts);
        const total = Number(taskCounts.total ?? rawTasks.length);
        const completed = Number(taskCounts.completed ?? 0);
        const awaiting = Number(taskCounts.awaiting_verification ?? 0);
        const verified = Math.max(0, completed - awaiting);
        const progress = total > 0 ? Math.round((verified / total) * 100) : 0;
        const loopDef = asRecord(g.goal_loop_definition);
        const targetObj = asRecord(g.target);
        goalTargetsById.set(goalId, {
          type: String(targetObj.type || 'system'),
          id: String(targetObj.id || ''),
        });

        let maxNotoriety = 0;
        rawTasks.forEach((t, ti) => {
          const tKey = String(t.task_key || `${goalId}-t-${ti}`);
          const tId = String(t.id || tKey);
          taskKeyToId.set(tKey, tId);
          const notoriety = Number(t.blocker_notoriety || 0);
          if (notoriety > maxNotoriety) maxNotoriety = notoriety;

          tasks.push({
            id: tId,
            readableKey: tKey,
            goalId,
            parentTaskId: t.parent_task_id ? String(t.parent_task_id) : null,
            title: String(t.name || tKey),
            taskType: String(t.task_type || 'general'),
            status: String(t.status || 'queued'),
            verificationStatus: String(t.verification_status || 'not_started'),
            executionActorType: t.execution_actor_type === 'human' ? 'human' : 'agent',
            humanWorkspace: summarizeHumanWorkspace(t.human_workspace),
            evalScript: deriveEvalScript(t),
            inputs: formatContractKeys(t.input_contract),
            outputs: formatContractKeys(t.output_contract),
            toolsAvailable: asArray(t.required_tools).map(String),
            contextLimit: null,
            checkpoints: parseCheckpoints(t.checkpoints),
            occupancy: deriveOccupancy(
              {
                ...t,
                claimed_by_agent_id: t.agent_id,
                claimed_by_agent_name: t.agent_name,
              },
              nowMs
            ),
            blockerNotoriety: notoriety,
            startedAt: extractTimestamp(t.started_at),
            dueAt: extractTimestamp(t.due_at),
            position: { x: 20 + ti * 360, y: 98 },
          });
        });

        rawTasks.forEach((t, ti) => {
          const targetId = String(t.id || t.task_key || `${goalId}-t-${ti}`);
          for (const dep of asArray(t.dependencies)) {
            const dr = asRecord(dep);
            const srcKey = String(dr.task_key || '');
            const srcId = taskKeyToId.get(srcKey);
            if (srcId && srcId !== targetId) {
              edges.push({
                id: `td-${srcId}-${targetId}`,
                source: srcId,
                target: targetId,
                edgeKind: 'task_dependency',
                dependencyType: dr.dependency_type === 'advisory' ? 'advisory' : 'blocking',
                label: String(dr.dependency_type || 'blocking'),
              });
            }
          }
        });

        goals.push({
          id: goalId,
          readableKey: String(g.goal_key || goalId),
          visionId: null,
          title: String(g.name || g.goal_key || 'Untitled Goal'),
          description: g.description ? String(g.description) : undefined,
          goalType: String(g.goal_type || 'general'),
          priority: Number(g.user_priority ?? 0.5),
          status: String(g.status || 'planning'),
          blockerNotoriety: maxNotoriety,
          progress,
          maxIterations: Number(loopDef.max_iterations || 0),
          currentIteration: Number(g.goal_loop_iteration || 0),
          tasksCount: rawTasks.length,
          createdAt: extractTimestamp(g.created_at),
          deadlineAt: extractTimestamp(g.deadline_at),
          position: { x: 24 + gi * 356, y: 112 },
        });
      });

      const visions = assignVisionsToAllGoals([], goals);
      return { visions, goals, tasks, edges, fetchedAt };
    }

    const errMsg = !goalsRes.ok
      ? goalsRes.error
      : !tasksRes.ok
      ? tasksRes.error
      : 'Unable to read visions & goals from Supabase.';
    throw new Error(errMsg);
  }

  async function getWorkSockets(): Promise<WorkSocketSubstrateResponse> {
    const api = resolveApi();
    const fetchedAt = new Date().toISOString();
    const nowMs = Date.now();
    const [
      tasksRes,
      goalsRes,
      systemsRes,
      budgetsRes,
      authorityRes,
      cursorsRes,
      childrenRes,
      predicatesRes,
      eventsRes,
      agentsRes,
      invocationsRes,
      profilesRes,
    ] = await Promise.all([
      api.selectAll(
        'tasks?select=id,task_key,goal_id,parent_task_id,task_name,description,status,verification_status,execution_actor_type,task_role,execution_model,loop_script_status,claimed_by_agent_id,claimed_by_agent_name,claimed_by_human_subject,claimed_session_id,claimed_at,heartbeat_at,claim_expires_at,current_step,blocker,required_capabilities,updated_at&status=not.in.(cancelled,abandoned)&order=updated_at.desc&limit=3000'
      ),
      api.selectAll('goals?select=id,goal_key,name,system_id'),
      api.selectAll('systems?select=id,system_key'),
      api.selectAll(
        'socket_task_budgets?select=task_id,max_input,max_output,max_total,input_used,output_used'
      ),
      api.selectAll(
        'socket_task_authority?select=task_id,parent_task_id,allowed_socket_capabilities,allowed_tool_scopes,repository_scope,resource_scope,authority_version'
      ),
      api.selectAll('socket_context_cursors?select=task_id,next_offset'),
      api.selectAll('socket_atomization_children?select=parent_task_id,child_task_id,ordinal'),
      api.selectAll(
        'predicate_executions?select=task_id,checkpoint_index,predicate_key,predicate_version,passed,evidence,created_at&order=created_at.desc&limit=3000'
      ),
      api.selectAll(
        'task_events?select=task_id,event_type,agent_id,message,occurred_at&order=occurred_at.desc&limit=2000'
      ),
      api.selectAll(
        'agent_registry?select=agent_id,agent_name,agent_type,capabilities,enabled,last_seen_at&order=last_seen_at.desc&limit=500'
      ),
      api.selectAll(
        'socket_invocations?select=id,agent_id,role,registered_at,expires_at,model_id&order=registered_at.desc&limit=500'
      ),
      api.selectAll(
        'agent_intelligence_profiles?select=agent_id,display_name,agent_type,declared_capabilities,domain_affinities,tool_familiarity,resource_capacity,model_families,updated_at&order=updated_at.desc&limit=500'
      ),
    ]);

    let resolvedTasksRes = tasksRes;
    if (!resolvedTasksRes.ok) {
      resolvedTasksRes = await api.selectAll(
        'tasks?select=id,task_key,goal_id,parent_task_id,task_name,description,status,verification_status,task_role,execution_model,loop_script_status,claimed_by_agent_id,claimed_by_agent_name,claimed_session_id,claimed_at,heartbeat_at,claim_expires_at,current_step,blocker,required_capabilities,updated_at&status=not.in.(cancelled,abandoned)&order=updated_at.desc&limit=3000'
      );
    }

    if (!resolvedTasksRes.ok) {
      throw new Error(resolvedTasksRes.error || 'Unable to read WorkSocket tasks from Supabase.');
    }

    const goalById = new Map<string, Record<string, unknown>>(
      (goalsRes.ok ? goalsRes.rows : []).map((row) => [String(row.id), row])
    );
    const systemKeyById = new Map<string, string>(
      (systemsRes.ok ? systemsRes.rows : []).map((row) => [String(row.id), String(row.system_key || '')])
    );
    const budgetByTask = new Map<string, Record<string, unknown>>(
      (budgetsRes.ok ? budgetsRes.rows : []).map((row) => [String(row.task_id), row])
    );
    const authorityByTask = new Map<string, Record<string, unknown>>(
      (authorityRes.ok ? authorityRes.rows : []).map((row) => [String(row.task_id), row])
    );
    const cursorByTask = new Map<string, number>(
      (cursorsRes.ok ? cursorsRes.rows : []).map((row) => [String(row.task_id), Number(row.next_offset || 0)])
    );
    const childCountByParent = new Map<string, number>();
    if (childrenRes.ok) {
      for (const child of childrenRes.rows) {
        const parentId = String(child.parent_task_id || '');
        if (parentId) childCountByParent.set(parentId, (childCountByParent.get(parentId) || 0) + 1);
      }
    }

    const predicatesByTask = new Map<string, WorkSocketPredicateReceipt[]>();
    if (predicatesRes.ok) {
      for (const row of predicatesRes.rows) {
        const taskId = String(row.task_id || '');
        if (!taskId) continue;
        const list = predicatesByTask.get(taskId) || [];
        list.push({
          checkpointIndex: Number(row.checkpoint_index || 0),
          predicateKey: String(row.predicate_key || ''),
          predicateVersion: Number(row.predicate_version || 1),
          passed: row.passed === true,
          evidenceCount: asArray(row.evidence).length,
          createdAt: typeof row.created_at === 'string' ? row.created_at : null,
        });
        predicatesByTask.set(taskId, list);
      }
    }

    const eventsByTask = new Map<string, WorkSocketAuditEvent[]>();
    if (eventsRes.ok) {
      for (const row of eventsRes.rows) {
        const taskId = String(row.task_id || '');
        if (!taskId) continue;
        const list = eventsByTask.get(taskId) || [];
        if (list.length < 6) {
          list.push({
            eventType: String(row.event_type || 'event'),
            message: String(row.message || ''),
            actorLabel: row.agent_id
              ? buildOpaqueAgentLabel(row.agent_id, null, null)
              : null,
            occurredAt: typeof row.occurred_at === 'string' ? row.occurred_at : null,
          });
        }
        eventsByTask.set(taskId, list);
      }
    }

    const tasks: WorkSocketTaskRecord[] = resolvedTasksRes.rows
      .filter((row) => {
        const id = String(row.id || '');
        return Boolean(
          budgetByTask.has(id) ||
          row.execution_model === 'bounded-v2' ||
          row.parent_task_id ||
          row.claimed_session_id ||
          row.status === 'running' ||
          row.task_role === 'loop_authoring' ||
          row.loop_script_status === 'ready'
        );
      })
      .map((row) => {
        const id = String(row.id || '');
        const goal = row.goal_id ? goalById.get(String(row.goal_id)) : undefined;
        const budget = budgetByTask.get(id);
        const requiredCapabilities = asArray(row.required_capabilities).map(String);
        const occupancy = deriveOccupancy(row, nowMs);
        const executionActorType: 'human' | 'agent' =
          row.execution_actor_type === 'human' ? 'human' : 'agent';
        const activityState = deriveTaskActivityState({
          status: String(row.status || 'queued'),
          blocker: occupancy.blocker,
          executionActorType,
          leaseState: occupancy.leaseState,
          claimedByHumanSubject:
            typeof row.claimed_by_human_subject === 'string' ? row.claimed_by_human_subject : null,
          claimedByAgentId:
            typeof row.claimed_by_agent_id === 'string' ? row.claimed_by_agent_id : null,
        });
        return {
          id,
          taskKey: String(row.task_key || id),
          goalId: row.goal_id ? String(row.goal_id) : null,
          goalKey: goal ? String(goal.goal_key || '') || null : null,
          goalName: goal ? String(goal.name || '') || null : null,
          systemKey: goal?.system_id
            ? systemKeyById.get(String(goal.system_id)) || null
            : null,
          parentTaskId: row.parent_task_id ? String(row.parent_task_id) : null,
          name: String(row.task_name || row.task_key || 'Untitled task'),
          description: String(row.description || ''),
          status: String(row.status || 'queued'),
          executionActorType,
          activityState,
          executionModel: String(row.execution_model || 'legacy'),
          taskRole: String(row.task_role || 'execution'),
          loopScriptStatus: String(row.loop_script_status || 'missing'),
          verificationStatus: String(row.verification_status || 'not_started'),
          requiredCapabilities,
          occupancy,
          budget: budget ? {
            maxInput: Number(budget.max_input || 0),
            maxOutput: Number(budget.max_output || 0),
            maxTotal: Number(budget.max_total || 0),
            inputUsed: Number(budget.input_used || 0),
            outputUsed: Number(budget.output_used || 0),
          } : null,
          authority: authorityByTask.has(id) ? (() => {
            const authority = authorityByTask.get(id)!;
            return {
              parentTaskId: authority.parent_task_id ? String(authority.parent_task_id) : null,
              allowedSocketCapabilities: asArray(authority.allowed_socket_capabilities).map(String),
              allowedToolScopes: asArray(authority.allowed_tool_scopes).map(String),
              repositoryScope: asArray(authority.repository_scope).map(String),
              resourceScope: asRecord(authority.resource_scope),
              authorityVersion: Number(authority.authority_version || 1),
            };
          })() : null,
          nextContextOffset: cursorByTask.get(id) || 0,
          childCount: childCountByParent.get(id) || 0,
          predicates: predicatesByTask.get(id) || [],
          events: eventsByTask.get(id) || [],
          updatedAt: typeof row.updated_at === 'string' ? row.updated_at : null,
        };
      })
      .sort((a, b) => {
        const priority = (s: string) => s === 'running' ? 0 : s === 'waiting' ? 1 : s === 'queued' ? 2 : 3;
        return priority(a.status) - priority(b.status) ||
          String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''));
      });

    const workers: WorkSocketWorkerRecord[] = [];
    if (agentsRes.ok) {
      for (const row of agentsRes.rows) {
        workers.push({
          label: buildOpaqueAgentLabel(row.agent_id, row.agent_name, row.last_seen_at) || 'Registered agent',
          name: String(row.agent_name || 'Agent'),
          role: String(row.agent_type || 'worker'),
          enabled: row.enabled !== false,
          capabilities: asArray(row.capabilities).map(String),
          lastSeenAt: typeof row.last_seen_at === 'string' ? row.last_seen_at : null,
          expiresAt: null,
          source: 'agent_registry',
        });
      }
    }
    if (invocationsRes.ok) {
      for (const row of invocationsRes.rows) {
        workers.push({
          label: buildOpaqueAgentLabel(row.agent_id, null, row.registered_at) || 'Socket caller',
          name: String(row.model_id || 'Authenticated invocation'),
          role: String(row.role || 'worker'),
          enabled: Boolean(row.expires_at && Date.parse(String(row.expires_at)) > nowMs),
          capabilities: [],
          lastSeenAt: typeof row.registered_at === 'string' ? row.registered_at : null,
          expiresAt: typeof row.expires_at === 'string' ? row.expires_at : null,
          source: 'socket_invocation',
        });
      }
    }
    if (profilesRes.ok) {
      for (const row of profilesRes.rows) {
        const affinities = asRecord(row.domain_affinities);
        workers.push({
          label: buildOpaqueAgentLabel(row.agent_id, null, row.updated_at) || 'Intelligence profile',
          name: String(row.display_name || row.agent_id || 'Worker profile'),
          role: String(row.agent_type || 'mcp-external'),
          enabled: true,
          capabilities: asArray(row.declared_capabilities).map(String),
          lastSeenAt: typeof row.updated_at === 'string' ? row.updated_at : null,
          expiresAt: null,
          source: 'intelligence_profile',
          domainAffinities: Object.fromEntries(
            Object.entries(affinities).map(([key,value]) => [key, Number(value)])
              .filter(([,value]) => Number.isFinite(value))
          ),
          toolFamiliarity: asArray(row.tool_familiarity).map(String),
          resourceCapacity: asRecord(row.resource_capacity),
          modelFamilies: asArray(row.model_families).map(String),
        });
      }
    }

    return { tasks, workers, fetchedAt };
  }

  async function getWorkSocketSuitability(taskId: string): Promise<Record<string, unknown>> {
    const normalizedTaskId = String(taskId || '').trim();
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(normalizedTaskId)) {
      throw new Error('A valid task UUID is required for suitability evaluation.');
    }
    const result = await resolveApi().callRpc('atax_worker_suitability_v1', {
      task_id_in: normalizedTaskId,
      requested_by_actor_in: 'service:atax-dashboard',
      limit_in: 10,
    });
    if (!result.ok) {
      throw new Error(result.error || 'Unable to evaluate worker suitability.');
    }
    const value = result.rows[0]?.value;
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      throw new Error('Suitability RPC returned an invalid response.');
    }
    return asRecord(value);
  }

  async function getSkillsCatalog(): Promise<SkillsSubstrateResponse> {
    const api = resolveApi();
    const fetchedAt = new Date().toISOString();

    let skillsRes: SafeQueryResult;
    let catalogRpc: SafeQueryResult | null = null;

    const [rawSkills, rawCats, rawVers, rawLinks, rawTools] = await Promise.all([
      api.selectAll(
        'skills?select=id,name,slug,description,status,metadata,category_id,current_version_id&status=in.(active,deprecated)&order=name.asc'
      ),
      api.selectAll('skill_categories?select=id,name'),
      api.selectAll('skill_versions?select=id,version'),
      api.selectAll('skill_tool_links?select=skill_id,tool_id,is_required'),
      api.selectAll('skill_tools?select=id,slug,name,tool_type'),
    ]);

    if (rawSkills.ok) {
      const catById = new Map((rawCats.ok ? rawCats.rows : []).map((c) => [String(c.id), String(c.name || '')]));
      const verById = new Map((rawVers.ok ? rawVers.rows : []).map((v) => [String(v.id), String(v.version || '')]));
      const toolById = new Map((rawTools.ok ? rawTools.rows : []).map((t) => [String(t.id), t]));
      const toolsBySkill = new Map<string, Array<Record<string, unknown>>>();

      if (rawLinks.ok) {
        for (const link of rawLinks.rows) {
          const tool = toolById.get(String(link.tool_id));
          if (!tool) continue;
          const skillId = String(link.skill_id);
          const list = toolsBySkill.get(skillId) ?? [];
          list.push({
            slug: tool.slug,
            name: tool.name,
            type: tool.tool_type,
            required: link.is_required !== false,
          });
          toolsBySkill.set(skillId, list);
        }
        for (const list of toolsBySkill.values()) {
          list.sort((a, b) => {
            const reqDiff = Number(b.required !== false) - Number(a.required !== false);
            if (reqDiff !== 0) return reqDiff;
            return String(a.slug || '').localeCompare(String(b.slug || ''));
          });
        }
      }

      skillsRes = {
        ok: true,
        rows: rawSkills.rows.map((k) => ({
          ...k,
          category_name: k.category_id ? catById.get(String(k.category_id)) || 'Uncategorized' : 'Uncategorized',
          version: k.current_version_id ? verById.get(String(k.current_version_id)) || '1.0.0' : '1.0.0',
          tools: toolsBySkill.get(String(k.id)) ?? [],
        })),
      };
    } else {
      skillsRes = rawSkills;
      const rpc = await api.callRpc('atax_mcp_skills_catalog_v1');
      catalogRpc = rpc.ok ? { ok: true, rows: [{ catalog: rpc.rows[0]?.value }] } : rpc;
    }

    if (skillsRes.ok) {
      const skills: SkillRecord[] = skillsRes.rows.map((r) => {
        const meta = asRecord(r.metadata);
        const slug = String(r.slug || '');
        const path = typeof meta.path === 'string' && meta.path
          ? meta.path
          : `skills/${slug}/SKILL.md`;
        const tools = asArray(r.tools).map((t) => {
          const tr = asRecord(t);
          return {
            slug: String(tr.slug || ''),
            name: tr.name ? String(tr.name) : undefined,
            type: String(tr.type || 'other'),
            required: tr.required !== false,
          };
        });

        return {
          id: Number(r.id),
          name: String(r.name || ''),
          slug,
          path,
          description: r.description ? String(r.description) : undefined,
          category: String(r.category_name || 'Uncategorized'),
          version: String(r.version || '1.0.0'),
          status: String(r.status || 'active'),
          tools,
        };
      });

      const categories = Array.from(new Set(skills.map((s) => s.category))).sort();
      return { skills, categories, fetchedAt };
    }

    const rpcRes = catalogRpc ?? { ok: false as const, error: 'Unavailable' };
    if (rpcRes.ok) {
      const raw = asArray(rpcRes.rows[0]?.catalog).map(asRecord);
      const skills: SkillRecord[] = raw.map((r) => {
        const slug = String(r.slug || '');
        return {
          id: Number(r.id || 0),
          name: String(r.name || ''),
          slug,
          path: `skills/${slug}/SKILL.md`,
          description: r.description ? String(r.description) : undefined,
          category: 'Canonical',
          version: 'published',
          status: String(r.status || 'active'),
          tools: [],
        };
      });
      const categories = Array.from(new Set(skills.map((s) => s.category))).sort();
      return { skills, categories, fetchedAt };
    }

    throw new Error(skillsRes.error || 'Unable to read skills catalog from Supabase.');
  }

  async function getCapabilitiesCatalog(): Promise<CapabilitiesSubstrateResponse> {
    const api = resolveApi();
    const fetchedAt = new Date().toISOString();

    const [
      capsRes,
      capSkillsRes,
      skillsRes,
      skillVersionsRes,
      skillAssetsRes,
      endpointsRes,
      serversRes,
      toolsRes,
      exportsRes,
      capServicesRes,
      serviceAccountLinksRes,
      capScriptsRes,
      capReposRes,
      repoOpsRes,
    ] = await Promise.all([
      api.selectAll('capabilities?select=id,slug,name,description,status,metadata&order=name.asc'),
      api.selectAll('capability_skills?select=capability_id,skill_id,role,priority&order=priority.desc'),
      api.selectAll('skills?select=id,slug,name,description,status,current_version_id,metadata&status=in.(active,deprecated)'),
      api.selectAll('skill_versions?select=id,skill_id,instructions,manifest'),
      api.selectAll('skill_assets?select=id,skill_id,path,asset_type,executable,mode,metadata'),
      api.selectAll(
        'capability_endpoints?select=id,capability_id,slug,name,description,method,url_template,input_schema,output_schema,auth_reference,side_effect,idempotent,mcp_exposed,confirmation_required&order=name.asc'
      ),
      api.selectAll(
        'capability_mcp_servers?select=id,capability_id,slug,name,description,server_uri,transport,auth_reference,status&order=name.asc'
      ),
      api.selectAll('capability_mcp_tools?select=mcp_server_id,tool_name,description,input_schema&order=tool_name.asc'),
      api.selectAll(
        'capability_mcp_exports?select=id,capability_id,slug,name,description,transport,enabled&order=name.asc'
      ),
      api.selectAll(
        'capability_services?select=id,capability_id,slug,name,service_type,description,provider,transport,base_uri,auth_reference,status,metadata&order=name.asc'
      ),
      api.selectAll('service_account_links?select=service_id,provider,alias,account_id,priority,enabled'),
      api.selectAll(
        'capability_scripts?select=id,capability_id,slug,name,description,language,runtime,runtime_version,dependencies,target_environments,entrypoint,input_schema,output_schema,status,metadata&order=name.asc'
      ),
      api.selectAll(
        'capability_repositories?select=id,capability_id,slug,name,origin_url,default_branch,source_asset_ref,source_asset_sha256,revision,sync_status,target_environments,status,metadata&order=name.asc'
      ),
      api.selectAll(
        'repository_operations?select=id,repository_id,slug,name,description,entrypoint,runtime,target_environments,side_effect,idempotent&order=name.asc'
      ),
    ]);

    let effectiveCapsRows = capsRes.ok ? capsRes.rows : [];
    let fallbackSkillRows: Array<Record<string, unknown>> = [];
    if (!capsRes.ok && !skillsRes.ok) {
      const rpc = await api.callRpc('atax_mcp_skills_catalog_v1');
      if (rpc.ok) {
        fallbackSkillRows = asArray(rpc.rows[0]?.catalog).map(asRecord);
      } else {
        throw new Error(capsRes.error || 'Unable to read capabilities registry from Supabase.');
      }
    }

    const versionById = new Map<string, { instructions?: string; manifest?: Record<string, unknown> }>();
    if (skillVersionsRes.ok) {
      for (const v of skillVersionsRes.rows) {
        versionById.set(String(v.id), {
          instructions: typeof v.instructions === 'string' ? v.instructions : undefined,
          manifest: asRecord(v.manifest),
        });
      }
    }

    const assetsBySkillId = new Map<number, CapabilityScriptRecord[]>();
    if (skillAssetsRes.ok) {
      for (const asset of skillAssetsRes.rows) {
        const skillId = Number(asset.skill_id);
        if (!Number.isFinite(skillId)) continue;
        const assetType = String(asset.asset_type || 'code');
        const path = String(asset.path || '');
        if (!path) continue;
        if (assetType === 'instruction' && asset.executable !== true) continue;
        const assetMeta = asRecord(asset.metadata);
        const inputs = formatContractKeys(assetMeta.inputs || assetMeta.input_schema || assetMeta.parameters);
        const outputs = formatContractKeys(assetMeta.outputs || assetMeta.output_schema);
        const targetEnvs = asArray(assetMeta.target_environments || assetMeta.targetEnvironments)
          .map((e) => String(e))
          .filter(Boolean);
        const deps = asArray(assetMeta.dependencies).map((d) => String(d)).filter(Boolean);
        const list = assetsBySkillId.get(skillId) ?? [];
        list.push({
          id: String(asset.id || `${skillId}:${path}`),
          skillId,
          name: path.split('/').pop() || path,
          path,
          assetType,
          executable: asset.executable === true,
          mode: typeof asset.mode === 'string' ? asset.mode : null,
          language: typeof assetMeta.language === 'string' ? assetMeta.language : null,
          runtime: typeof assetMeta.runtime === 'string' ? assetMeta.runtime : null,
          runtimeVersion: typeof assetMeta.runtime_version === 'string' ? assetMeta.runtime_version : null,
          dependencies: deps.length > 0 ? deps : undefined,
          targetEnvironments: targetEnvs.length > 0 ? targetEnvs : undefined,
          inputs: inputs.length > 0 ? inputs : ['input'],
          outputs: outputs.length > 0 ? outputs : ['output'],
          description: typeof assetMeta.description === 'string' ? assetMeta.description : undefined,
        });
        assetsBySkillId.set(skillId, list);
      }
    }

    const skillById = new Map<
      number,
      {
        id: number;
        slug: string;
        name: string;
        description: string;
        instructions?: string;
        status: string;
        repos: CapabilityRepoRecord[];
      }
    >();
    if (skillsRes.ok) {
      for (const s of skillsRes.rows) {
        const sid = Number(s.id);
        const ver = s.current_version_id ? versionById.get(String(s.current_version_id)) : undefined;
        const meta = asRecord(s.metadata);
        const manifestSrc = asRecord(ver?.manifest?.source);
        const repoSet = new Map<string, CapabilityRepoRecord>();
        const addRepo = (repoVal: unknown, role = 'source') => {
          if (typeof repoVal === 'string' && repoVal.trim()) {
            const key = repoVal.trim();
            if (!repoSet.has(key)) repoSet.set(key, { repository: key, role });
          } else if (repoVal && typeof repoVal === 'object') {
            const r = asRecord(repoVal);
            const repoName = typeof r.repository === 'string' ? r.repository.trim() : '';
            if (repoName && !repoSet.has(repoName)) {
              repoSet.set(repoName, {
                repository: repoName,
                branch: typeof r.branch === 'string' ? r.branch : undefined,
                path: typeof r.path === 'string' ? r.path : undefined,
                role: typeof r.role === 'string' ? r.role : role,
              });
            }
          }
        };
        addRepo(manifestSrc.repository, 'skill-source');
        addRepo(meta.repository, 'skill-source');
        for (const r of asArray(meta.repos)) addRepo(r, 'skill-source');

        skillById.set(sid, {
          id: sid,
          slug: String(s.slug || ''),
          name: String(s.name || s.slug || ''),
          description: String(s.description || ''),
          instructions: ver?.instructions,
          status: String(s.status || 'active'),
          repos: Array.from(repoSet.values()),
        });
      }
    } else if (fallbackSkillRows.length > 0) {
      for (const s of fallbackSkillRows) {
        const sid = Number(s.id || 0);
        const slug = String(s.slug || '');
        if (!slug) continue;
        skillById.set(sid || skillById.size + 1, {
          id: sid || skillById.size + 1,
          slug,
          name: String(s.name || slug),
          description: String(s.description || ''),
          instructions: typeof s.instructions === 'string' ? s.instructions : undefined,
          status: String(s.status || 'active'),
          repos: [],
        });
      }
    }

    const attachedSkillIds = new Set<number>();
    const skillsByCap = new Map<string, CapabilitySkillAttachment[]>();
    if (capSkillsRes.ok) {
      for (const cs of capSkillsRes.rows) {
        const capId = String(cs.capability_id || '');
        const skillId = Number(cs.skill_id);
        if (!capId || !Number.isFinite(skillId)) continue;
        attachedSkillIds.add(skillId);
        const skillMeta = skillById.get(skillId);
        const list = skillsByCap.get(capId) ?? [];
        list.push({
          skillId,
          slug: skillMeta?.slug || `skill-${skillId}`,
          name: skillMeta?.name || `Skill #${skillId}`,
          role: String(cs.role || 'supporting'),
          priority: Number(cs.priority ?? 0),
          description: skillMeta?.description || undefined,
          instructions: skillMeta?.instructions,
        });
        skillsByCap.set(capId, list);
      }
    }

    const endpointsByCap = new Map<string, CapabilityEndpointRecord[]>();
    if (endpointsRes.ok) {
      for (const ep of endpointsRes.rows) {
        const capId = String(ep.capability_id || '');
        if (!capId) continue;
        const list = endpointsByCap.get(capId) ?? [];
        list.push({
          id: String(ep.id || ''),
          slug: String(ep.slug || ''),
          name: String(ep.name || ep.slug || ''),
          description: String(ep.description || ''),
          method: String(ep.method || 'GET').toUpperCase(),
          urlTemplate: String(ep.url_template || ''),
          inputSchema: asRecord(ep.input_schema),
          outputSchema: asRecord(ep.output_schema),
          authReference: typeof ep.auth_reference === 'string' && ep.auth_reference.trim() ? ep.auth_reference.trim() : null,
          sideEffect: String(ep.side_effect || 'read'),
          idempotent: ep.idempotent === true,
          mcpExposed: ep.mcp_exposed === true,
          confirmationRequired: ep.confirmation_required === true,
        });
        endpointsByCap.set(capId, list);
      }
    }

    const toolsByServer = new Map<string, CapabilityMcpToolRecord[]>();
    if (toolsRes.ok) {
      for (const t of toolsRes.rows) {
        const sid = String(t.mcp_server_id || '');
        if (!sid) continue;
        const list = toolsByServer.get(sid) ?? [];
        list.push({
          toolName: String(t.tool_name || ''),
          description: String(t.description || ''),
          inputSchema: asRecord(t.input_schema),
        });
        toolsByServer.set(sid, list);
      }
    }

    const serversByCap = new Map<string, CapabilityMcpServerRecord[]>();
    if (serversRes.ok) {
      for (const srv of serversRes.rows) {
        const capId = String(srv.capability_id || '');
        const srvId = String(srv.id || '');
        if (!capId || !srvId) continue;
        const list = serversByCap.get(capId) ?? [];
        list.push({
          id: srvId,
          slug: String(srv.slug || ''),
          name: String(srv.name || srv.slug || ''),
          description: String(srv.description || ''),
          serverUri: String(srv.server_uri || ''),
          transport: String(srv.transport || 'streamable-http'),
          authReference: typeof srv.auth_reference === 'string' && srv.auth_reference.trim() ? srv.auth_reference.trim() : null,
          status: String(srv.status || 'active'),
          tools: toolsByServer.get(srvId) ?? [],
        });
        serversByCap.set(capId, list);
      }
    }

    const exportsByCap = new Map<string, CapabilityMcpExportRecord[]>();
    if (exportsRes.ok) {
      for (const ex of exportsRes.rows) {
        const capId = String(ex.capability_id || '');
        if (!capId) continue;
        const list = exportsByCap.get(capId) ?? [];
        list.push({
          id: String(ex.id || ''),
          slug: String(ex.slug || ''),
          name: String(ex.name || ex.slug || ''),
          description: String(ex.description || ''),
          transport: String(ex.transport || 'streamable-http'),
          enabled: ex.enabled !== false,
        });
        exportsByCap.set(capId, list);
      }
    }

    const accountLinksByService = new Map<string, CapabilityServiceAccountLink[]>();
    if (serviceAccountLinksRes.ok) {
      for (const link of serviceAccountLinksRes.rows) {
        const sid = String(link.service_id || '');
        if (!sid) continue;
        const list = accountLinksByService.get(sid) ?? [];
        list.push({
          provider: String(link.provider || ''),
          alias: String(link.alias || ''),
          accountId: typeof link.account_id === 'string' ? link.account_id : null,
          enabled: link.enabled !== false,
          priority: Number(link.priority ?? 100),
        });
        accountLinksByService.set(sid, list);
      }
    }

    const servicesByCap = new Map<string, CapabilityServiceRecord[]>();
    if (capServicesRes.ok) {
      for (const svc of capServicesRes.rows) {
        const capId = String(svc.capability_id || '');
        const svcId = String(svc.id || '');
        if (!capId || !svcId) continue;
        const serviceType = svc.service_type === 'mcp' ? 'mcp' : 'api';
        const list = servicesByCap.get(capId) ?? [];
        list.push({
          id: svcId,
          slug: String(svc.slug || ''),
          name: String(svc.name || svc.slug || ''),
          serviceType,
          description: String(svc.description || ''),
          provider: typeof svc.provider === 'string' ? svc.provider : null,
          transport: typeof svc.transport === 'string' ? svc.transport : null,
          baseUri: typeof svc.base_uri === 'string' ? svc.base_uri : null,
          authReference: typeof svc.auth_reference === 'string' && svc.auth_reference.trim()
            ? svc.auth_reference.trim()
            : null,
          status: String(svc.status || 'active'),
          sourceKind: 'capability_services',
          linkedAccounts: accountLinksByService.get(svcId) ?? [],
        });
        servicesByCap.set(capId, list);
      }
    }

    const scriptsByCap = new Map<string, CapabilityScriptRecord[]>();
    if (capScriptsRes.ok) {
      for (const sc of capScriptsRes.rows) {
        const capId = String(sc.capability_id || '');
        if (!capId) continue;
        const inputs = formatContractKeys(sc.input_schema);
        const outputs = formatContractKeys(sc.output_schema);
        const targetEnvs = asArray(sc.target_environments).map((e) => String(e)).filter(Boolean);
        const deps = asArray(sc.dependencies).map((d) => String(d)).filter(Boolean);
        const entrypoint = typeof sc.entrypoint === 'string' && sc.entrypoint ? sc.entrypoint : String(sc.slug || '');
        const list = scriptsByCap.get(capId) ?? [];
        list.push({
          id: String(sc.id || sc.slug || ''),
          name: String(sc.name || sc.slug || ''),
          path: entrypoint,
          assetType: 'script',
          executable: sc.status !== 'disabled',
          language: typeof sc.language === 'string' ? sc.language : null,
          runtime: typeof sc.runtime === 'string' ? sc.runtime : null,
          runtimeVersion: typeof sc.runtime_version === 'string' ? sc.runtime_version : null,
          dependencies: deps.length > 0 ? deps : undefined,
          targetEnvironments: targetEnvs.length > 0 ? targetEnvs : undefined,
          inputs: inputs.length > 0 ? inputs : ['input'],
          outputs: outputs.length > 0 ? outputs : ['output'],
          description: typeof sc.description === 'string' ? sc.description : undefined,
        });
        scriptsByCap.set(capId, list);
      }
    }

    const opsByRepoId = new Map<string, CapabilityRepoOperationRecord[]>();
    if (repoOpsRes.ok) {
      for (const op of repoOpsRes.rows) {
        const repoId = String(op.repository_id || '');
        if (!repoId) continue;
        const list = opsByRepoId.get(repoId) ?? [];
        list.push({
          id: String(op.id || op.slug || ''),
          slug: String(op.slug || ''),
          name: String(op.name || op.slug || ''),
          description: typeof op.description === 'string' ? op.description : undefined,
          entrypoint: typeof op.entrypoint === 'string' ? op.entrypoint : null,
          runtime: typeof op.runtime === 'string' ? op.runtime : null,
          targetEnvironments: asArray(op.target_environments).map((e) => String(e)).filter(Boolean),
          sideEffect: typeof op.side_effect === 'string' ? op.side_effect : undefined,
          idempotent: op.idempotent === true,
        });
        opsByRepoId.set(repoId, list);
      }
    }

    const reposByCap = new Map<string, CapabilityRepoRecord[]>();
    if (capReposRes.ok) {
      for (const repo of capReposRes.rows) {
        const capId = String(repo.capability_id || '');
        const repoId = String(repo.id || '');
        if (!capId || !repoId) continue;
        const originUrl = typeof repo.origin_url === 'string' ? repo.origin_url : null;
        const list = reposByCap.get(capId) ?? [];
        list.push({
          id: repoId,
          slug: typeof repo.slug === 'string' ? repo.slug : undefined,
          name: typeof repo.name === 'string' ? repo.name : undefined,
          repository: originUrl || String(repo.name || repo.slug || ''),
          originUrl,
          branch: typeof repo.default_branch === 'string' ? repo.default_branch : undefined,
          role: 'registered-repository',
          sourceAssetRef: typeof repo.source_asset_ref === 'string' ? repo.source_asset_ref : null,
          sourceAssetSha256: typeof repo.source_asset_sha256 === 'string' ? repo.source_asset_sha256 : null,
          revision: typeof repo.revision === 'string' ? repo.revision : null,
          syncStatus: typeof repo.sync_status === 'string' ? repo.sync_status : null,
          targetEnvironments: asArray(repo.target_environments).map((e) => String(e)).filter(Boolean),
          operations: opsByRepoId.get(repoId) ?? [],
        });
        reposByCap.set(capId, list);
      }
    }

    const capabilities: CapabilityRecord[] = effectiveCapsRows.map((cap) => {
      const id = String(cap.id || '');
      const slug = String(cap.slug || '');
      const name = String(cap.name || slug || '');
      const meta = asRecord(cap.metadata);
      const attachedSkills = skillsByCap.get(id) ?? [];
      const endpoints = endpointsByCap.get(id) ?? [];
      const mcpServers = serversByCap.get(id) ?? [];
      const mcpExports = exportsByCap.get(id) ?? [];

      const serviceMap = new Map<string, CapabilityServiceRecord>();
      for (const svc of servicesByCap.get(id) ?? []) {
        serviceMap.set(`${svc.serviceType}:${svc.slug}`, svc);
      }
      if (endpoints.length > 0 && !Array.from(serviceMap.values()).some((s) => s.serviceType === 'api')) {
        serviceMap.set(`api:${slug}-api`, {
          id: `${id}:api`,
          slug: `${slug}-api`,
          name: `${name} API`,
          serviceType: 'api',
          description: `${endpoints.length} HTTP endpoint(s)`,
          authReference: endpoints.find((e) => e.authReference)?.authReference ?? null,
          status: 'active',
          sourceKind: 'capability_endpoints',
          operationsCount: endpoints.length,
          linkedAccounts: [],
        });
      }
      for (const srv of mcpServers) {
        if (!serviceMap.has(`mcp:${srv.slug}`)) {
          serviceMap.set(`mcp:${srv.slug}`, {
            id: srv.id,
            slug: srv.slug,
            name: srv.name,
            serviceType: 'mcp',
            description: srv.description,
            transport: srv.transport,
            baseUri: srv.serverUri,
            authReference: srv.authReference,
            status: srv.status,
            sourceKind: 'capability_mcp_servers',
            operationsCount: srv.tools.length,
            linkedAccounts: [],
          });
        }
      }

      const scriptMap = new Map<string, CapabilityScriptRecord>();
      for (const sc of scriptsByCap.get(id) ?? []) {
        scriptMap.set(sc.id, sc);
      }
      for (const sk of attachedSkills) {
        for (const asset of assetsBySkillId.get(sk.skillId) ?? []) {
          scriptMap.set(`${sk.skillId}:${asset.path}`, { ...asset, skillSlug: sk.slug });
        }
      }
      for (const rawScript of asArray(meta.scripts)) {
        const sr = asRecord(rawScript);
        const path = String(sr.path || sr.name || '');
        if (!path) continue;
        const sid = String(sr.id || `meta:${path}`);
        if (!scriptMap.has(sid)) {
          scriptMap.set(sid, {
            id: sid,
            name: String(sr.name || path.split('/').pop() || path),
            path,
            assetType: String(sr.assetType || sr.asset_type || 'script'),
            executable: sr.executable !== false,
            mode: typeof sr.mode === 'string' ? sr.mode : null,
            language: typeof sr.language === 'string' ? sr.language : null,
            runtime: typeof sr.runtime === 'string' ? sr.runtime : null,
            runtimeVersion: typeof sr.runtime_version === 'string' ? sr.runtime_version : null,
            dependencies: asArray(sr.dependencies).map((d) => String(d)).filter(Boolean),
            targetEnvironments: asArray(sr.target_environments || sr.targetEnvironments).map((e) => String(e)).filter(Boolean),
            inputs: formatContractKeys(sr.inputs),
            outputs: formatContractKeys(sr.outputs),
            description: typeof sr.description === 'string' ? sr.description : undefined,
          });
        }
      }

      const repoMap = new Map<string, CapabilityRepoRecord>();
      for (const r of reposByCap.get(id) ?? []) {
        repoMap.set(r.repository, r);
      }
      const pushRepo = (entry: unknown, defaultRole = 'associated') => {
        if (typeof entry === 'string' && entry.trim()) {
          const k = entry.trim();
          if (!repoMap.has(k)) repoMap.set(k, { repository: k, role: defaultRole });
        } else if (entry && typeof entry === 'object') {
          const r = asRecord(entry);
          const repoName = String(r.repository || r.repo || '').trim();
          if (repoName && !repoMap.has(repoName)) {
            repoMap.set(repoName, {
              repository: repoName,
              branch: typeof r.branch === 'string' ? r.branch : undefined,
              path: typeof r.path === 'string' ? r.path : undefined,
              role: typeof r.role === 'string' ? r.role : defaultRole,
            });
          }
        }
      };
      pushRepo(meta.repository);
      pushRepo(meta.repo);
      for (const r of asArray(meta.repos)) pushRepo(r);
      for (const r of asArray(meta.repositories)) pushRepo(r);
      for (const sk of attachedSkills) {
        for (const r of skillById.get(sk.skillId)?.repos ?? []) {
          pushRepo(r, r.role || 'skill-source');
        }
      }

      return {
        id,
        slug,
        name,
        description: String(cap.description || ''),
        status: String(cap.status || 'active'),
        isSkillBacked: false,
        skills: attachedSkills,
        services: Array.from(serviceMap.values()),
        scripts: Array.from(scriptMap.values()),
        repos: Array.from(repoMap.values()),
        endpoints,
        mcpServers,
        mcpExports,
      };
    });

    // Unify standalone skills (not yet linked via capability_skills) so every skill/script/repo is a Capability
    for (const sk of skillById.values()) {
      if (attachedSkillIds.has(sk.id)) continue;
      const scripts = (assetsBySkillId.get(sk.id) ?? []).map((a) => ({
        ...a,
        skillSlug: sk.slug,
      }));
      capabilities.push({
        id: `skill-cap:${sk.id}`,
        slug: sk.slug,
        name: sk.name,
        description: sk.description,
        status: sk.status,
        isSkillBacked: true,
        skills: [
          {
            skillId: sk.id,
            slug: sk.slug,
            name: sk.name,
            role: 'primary',
            priority: 100,
            description: sk.description || undefined,
            instructions: sk.instructions,
          },
        ],
        services: [],
        scripts,
        repos: sk.repos,
        endpoints: [],
        mcpServers: [],
        mcpExports: [],
      });
    }

    capabilities.sort((a, b) => a.name.localeCompare(b.name));
    return { capabilities, fetchedAt };
  }

  async function getTaskWorkspace(taskId: string): Promise<TaskGraphNodeData> {
    const normalizedId = String(taskId || '').trim();
    if (!normalizedId) {
      throw new Error('Task ID is required.');
    }
    const graph = await getVisionsGoalsGraph();
    const found = graph.tasks.find((t) => t.id === normalizedId || t.readableKey === normalizedId);
    if (!found) {
      throw new Error(`Task not found: ${normalizedId}`);
    }

    const api = resolveApi();
    let perTaskEvents = await api.selectAll(
      `task_events?task_id=eq.${encodeURIComponent(found.id)}&select=*&order=occurred_at.desc&limit=5000`
    );
    if (!perTaskEvents.ok) {
      perTaskEvents = await api.selectAll(
        `task_events?task_id=eq.${encodeURIComponent(found.id)}&select=*&limit=5000`
      );
    }
    if (perTaskEvents.ok && perTaskEvents.rows.length > 0) {
      const taskRowRes = await api.selectAll(
        `tasks?id=eq.${encodeURIComponent(found.id)}&select=id,claimed_by_agent_id,claimed_by_human_subject,heartbeat_context&limit=1`
      );
      const taskRow = taskRowRes.ok ? taskRowRes.rows[0] : undefined;
      found.execution = projectTaskExecution({
        taskId: found.id,
        status: found.status,
        executionActorType: found.executionActorType,
        leaseState: found.occupancy.leaseState,
        claimedByAgentId:
          typeof taskRow?.claimed_by_agent_id === 'string'
            ? taskRow.claimed_by_agent_id
            : found.occupancy.agentDisplayLabel,
        claimedByHumanSubject:
          typeof taskRow?.claimed_by_human_subject === 'string'
            ? taskRow.claimed_by_human_subject
            : null,
        blocker: found.occupancy.blocker,
        heartbeatAt: found.occupancy.heartbeatAt,
        currentStep: found.occupancy.currentStep,
        heartbeatContext: taskRow ? asRecord(taskRow.heartbeat_context) : null,
        toolsAvailable: found.toolsAvailable,
        events: perTaskEvents.rows,
      });
    }

    return found;
  }

  async function getActiveWorkers(): Promise<ActiveWorkersSubstrateResponse> {
    const api = resolveApi();
    const fetchedAt = new Date().toISOString();
    const staleThresholdSeconds = 90;
    const nowMs = Date.now();

    const [workersRes, triggersRes] = await Promise.all([
      api.selectAll(
        'atax_workers?select=worker_id,app_url,status,registered_at,last_heartbeat_at,last_used_at,active_invocations,invocation_count,metadata&order=active_invocations.desc,last_heartbeat_at.desc'
      ),
      api.selectAll(
        'atax_work_triggers?select=trigger_id,trigger_type,status,priority,target_worker_id,claimed_worker_id,work_socket_type,work_socket_id,attempt_count,created_at,completed_at&order=created_at.desc&limit=50'
      ),
    ]);

    if (!workersRes.ok) {
      throw new Error(workersRes.error || 'Unable to read active workers from Supabase.');
    }

    const workers: ActiveWorkerFleetRecord[] = workersRes.rows.map((row) => {
      const lastHeartbeatAt = String(row.last_heartbeat_at || '');
      const hbMs = Date.parse(lastHeartbeatAt);
      const heartbeatAgeSeconds = Number.isFinite(hbMs)
        ? Math.max(0, Math.round((nowMs - hbMs) / 1000))
        : null;
      const rawStatus = String(row.status || 'stale');
      const isFresh = heartbeatAgeSeconds !== null && heartbeatAgeSeconds < staleThresholdSeconds;
      const status = rawStatus === 'active' && !isFresh ? 'stale' : rawStatus;
      return {
        workerId: String(row.worker_id || ''),
        appUrl: String(row.app_url || ''),
        status,
        eligible: status === 'active' && isFresh,
        registeredAt: String(row.registered_at || ''),
        lastHeartbeatAt,
        heartbeatAgeSeconds,
        lastUsedAt: typeof row.last_used_at === 'string' ? row.last_used_at : null,
        activeInvocations: Number(row.active_invocations || 0),
        invocationCount: Number(row.invocation_count || 0),
        metadata: asRecord(row.metadata),
      };
    });

    const recentTriggers: ActiveWorkTriggerSummary[] = triggersRes.ok
      ? triggersRes.rows.map((t) => ({
          triggerId: String(t.trigger_id || ''),
          triggerType: String(t.trigger_type || 'inference.execute'),
          status: String(t.status || 'queued'),
          priority: Number(t.priority || 0),
          targetWorkerId: t.target_worker_id ? String(t.target_worker_id) : null,
          claimedWorkerId: t.claimed_worker_id ? String(t.claimed_worker_id) : null,
          workSocketType: t.work_socket_type ? String(t.work_socket_type) : null,
          workSocketId: t.work_socket_id ? String(t.work_socket_id) : null,
          attemptCount: Number(t.attempt_count || 0),
          createdAt: String(t.created_at || ''),
          completedAt: typeof t.completed_at === 'string' ? t.completed_at : null,
        }))
      : [];

    return { workers, recentTriggers, staleThresholdSeconds, fetchedAt };
  }

  async function getIntelligenceRouterModels(): Promise<IntelligenceModelsSubstrateResponse> {
    const api = resolveApi();
    const fetchedAt = new Date().toISOString();

    const [modelsRes, capRes] = await Promise.all([
      api.selectAll(
        'atax_intelligence_models?select=model_id,provider_id,provider_model_id,display_name,canonical_model_id,domain_tags,dimensions,intelligence_score,capabilities,confidence,score_version,enabled,updated_at&order=display_name.asc,model_id.asc'
      ),
      api.selectAll(
        'atax_inference_capacity?select=provider_id,account_alias,model_id,quota_total,reserved_calls,completed_calls,observed_remaining_calls,safety_fraction,enabled,reset_at'
      ),
    ]);

    if (!modelsRes.ok) {
      throw new Error(modelsRes.error || 'Unable to read intelligence models from Supabase.');
    }

    const capByModel = new Map<
      string,
      { accounts: Set<string>; safeQuota: number; remaining: number; completed: number; reserved: number }
    >();
    if (capRes.ok) {
      for (const c of capRes.rows) {
        if (c.enabled === false) continue;
        const modelId = String(c.model_id || '');
        if (!modelId) continue;
        const cur = capByModel.get(modelId) ?? {
          accounts: new Set<string>(),
          safeQuota: 0,
          remaining: 0,
          completed: 0,
          reserved: 0,
        };
        cur.accounts.add(`${String(c.provider_id || '')}:${String(c.account_alias || '')}`);
        const quotaTotal = Number(c.quota_total || 0);
        const safetyFraction = Number(c.safety_fraction ?? 0.7);
        const reserved = Number(c.reserved_calls || 0);
        const completed = Number(c.completed_calls || 0);
        const safeQuota = Math.floor(quotaTotal * safetyFraction);
        const remaining =
          c.observed_remaining_calls !== null && c.observed_remaining_calls !== undefined
            ? Math.max(
                0,
                Math.min(
                  Number(c.observed_remaining_calls) - reserved - Math.max(0, quotaTotal - safeQuota),
                  safeQuota - reserved - completed
                )
              )
            : Math.max(0, safeQuota - reserved - completed);
        cur.safeQuota += safeQuota;
        cur.remaining += remaining;
        cur.completed += completed;
        cur.reserved += reserved;
        capByModel.set(modelId, cur);
      }
    }

    const models: IntelligenceRouterModelRecord[] = modelsRes.rows.filter((m) => String(m.score_version || '').startsWith('v3-')).map((m) => {
      const modelId = String(m.model_id || '');
      const cap = capByModel.get(modelId);
      const rawDims = asRecord(m.dimensions);
      const dimensions: Record<string, number> = {};
      for (const [k, v] of Object.entries(rawDims)) {
        if (typeof v === 'number' && Number.isFinite(v)) dimensions[k] = v;
      }
      return {
        modelId,
        providerModelId: typeof m.provider_model_id === 'string' && m.provider_model_id ? m.provider_model_id : modelId,
        providerId: String(m.provider_id || ''),
        displayName: String(m.display_name || modelId),
        intelligenceScore: Number(m.intelligence_score ?? 0),
        dimensions,
        domainTags: asArray(m.domain_tags).map(String).map((v) => v.trim().toLowerCase()).filter(Boolean),
        canonicalModelId: typeof m.canonical_model_id === 'string' && m.canonical_model_id ? m.canonical_model_id : modelId,
        canonicalDisplayName: String(m.display_name || modelId).replace(/\\s+on\\s+(Groq|Cerebras|Google|Together|NVIDIA|OpenRouter|HuggingFace|Anthropic|OpenAI|xAI)$/i, ''),
        providerVariants: [String(m.provider_id || '')],
        scored: Object.values(dimensions).some((v) => v > 0),
        capabilities: asArray(m.capabilities).map(String),
        confidence: Number(m.confidence ?? 0.5),
        scoreVersion: String(m.score_version || 'v2-provider-calibration'),
        enabled: m.enabled !== false,
        updatedAt: typeof m.updated_at === 'string' ? m.updated_at : null,
        accountCount: cap ? cap.accounts.size : 0,
        totalSafeQuota: cap ? cap.safeQuota : 0,
        remainingSafeCalls: cap ? cap.remaining : 0,
        completedCalls: cap ? cap.completed : 0,
        reservedCalls: cap ? cap.reserved : 0,
      };
    });

    return { models, fetchedAt };
  }

  async function updateModelIntelligenceScore(modelId: string, intelligenceScore: number, enabled?: boolean): Promise<Record<string, unknown>> {
    const dimensions = {
      reasoning: intelligenceScore,
      planning: intelligenceScore,
      tool_use: intelligenceScore,
      context: intelligenceScore,
      execution: intelligenceScore,
    };
    return updateModelIntelligenceProfile(modelId, dimensions, [], enabled);
  }

  async function updateModelIntelligenceProfile(
    modelId: string,
    dimensions: Record<string, number>,
    domainTags: string[],
    enabled?: boolean
  ): Promise<Record<string, unknown>> {
    const normalizedId = String(modelId || '').trim();
    if (!normalizedId) throw new Error('modelId is required.');
    for (const key of ['reasoning','planning','tool_use','context','execution']) {
      const value = Number(dimensions?.[key] ?? 0);
      if (!Number.isFinite(value) || value < 0 || value > 100) throw new Error(`intelligence ${key} must be between 0 and 100.`);
    }
    const tags = [...new Set((domainTags || []).map(String).map((v) => v.trim().toLowerCase()).filter(Boolean))];
    const res = await resolveApi().callRpc('atax_intelligence_model_profile_update_v1', {
      model_id_in: normalizedId,
      dimensions_in: dimensions,
      domain_tags_in: tags,
      enabled_in: typeof enabled === 'boolean' ? enabled : null,
    });
    if (!res.ok) throw new Error(res.error || 'Unable to update model intelligence profile.');
    return asRecord(res.rows[0]?.value);
  }

  async function updateWorkIntelligence(
    nodeType: 'vision' | 'goal' | 'task',
    nodeId: string,
    dimensions: Record<string, number>,
    domainTags: string[]
  ): Promise<Record<string, unknown>> {
    const res = await resolveApi().callRpc('atax_work_intelligence_update_v1', {
      node_type_in: nodeType,
      node_id_in: nodeId,
      dimensions_in: dimensions,
      domain_tags_in: [...new Set((domainTags || []).map(String).map((v) => v.trim().toLowerCase()).filter(Boolean))],
    });
    if (!res.ok) throw new Error(res.error || 'Unable to update WorkSocket intelligence requirement.');
    return asRecord(res.rows[0]?.value);
  }ort { createHash } from 'node:crypto';
import { inspectSupabaseConnection, sanitizeVaultMessage } from './supabaseVault.ts';
import {
  deriveTaskActivityState,
  projectTaskExecution,
  propagateActivityStates,
} from '../src/utils/executionProjection.ts';
import type {
  ActiveWorkerFleetRecord,
  ActiveWorkersSubstrateResponse,
  ActiveWorkTriggerSummary,
  CapabilitiesSubstrateResponse,
  CapabilityEndpointRecord,
  CapabilityMcpExportRecord,
  CapabilityMcpServerRecord,
  CapabilityMcpToolRecord,
  CapabilityRecord,
  CapabilityRepoOperationRecord,
  CapabilityRepoRecord,
  CapabilityScriptRecord,
  CapabilityServiceAccountLink,
  CapabilityServiceRecord,
  CapabilitySkillAttachment,
  GoalGraphNodeData,
  HumanWorkspaceSummary,
  IntelligenceModelsSubstrateResponse,
  IntelligenceRouterModelRecord,
  SkillRecord,
  SkillsSubstrateResponse,
  SubstrateSubsystem,
  SubstrateSystem,
  SubstrateSystemEdge,
  SubstrateUniverse,
  SystemFunctionSummary,
  SystemsSubstrateResponse,
  TaskCheckpointSummary,
  TaskContextLimit,
  TaskGraphNodeData,
  TaskOccupancyInfo,
  VisionGoalTaskEdge,
  VisionGraphNodeData,
  VisionsGoalsSubstrateResponse,
  WorkSocketAuditEvent,
  WorkSocketPredicateReceipt,
  WorkSocketSubstrateResponse,
  WorkSocketTaskRecord,
  WorkSocketWorkerRecord,
  WorkIntelligenceRequirement,
} from '../src/types/substrate.ts';

function asRecord(val: unknown): Record<string, unknown> {
  if (val && typeof val === 'object' && !Array.isArray(val)) {
    return val as Record<string, unknown>;
  }
  return {};
}

function asArray(val: unknown): unknown[] {
  return Array.isArray(val) ? val : [];
}

function formatContractKeys(val: unknown): string[] {
  if (Array.isArray(val)) {
    return val
      .map((item) => {
        if (typeof item === 'string') return item;
        if (item && typeof item === 'object') {
          const r = item as Record<string, unknown>;
          return String(r.name || r.key || r.id || r.description || JSON.stringify(r));
        }
        return String(item);
      })
      .filter(Boolean);
  }
  if (val && typeof val === 'object') {
    const entries = Object.entries(val as Record<string, unknown>);
    return entries.map(([k, v]) => {
      if (v === null || v === undefined) return k;
      if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
        return `${k}: ${v}`;
      }
      return k;
    });
  }
  return [];
}

function summarizeJsonContract(val: unknown): string {
  if (!val || typeof val !== 'object') return '{}';
  const keys = Object.keys(val as Record<string, unknown>);
  if (keys.length === 0) return '{}';
  return `{ ${keys.join(', ')} }`;
}

function deriveEvalScript(taskRow: Record<string, unknown>): string {
  const verificationPlan = asRecord(taskRow.verification_plan);
  const loopDef = asRecord(taskRow.loop_definition);
  const taskDef = asRecord(taskRow.task_definition);
  const evaluation = asRecord(loopDef.evaluation);

  const directScript =
    verificationPlan.command ||
    verificationPlan.script ||
    verificationPlan.eval_script ||
    evaluation.command ||
    evaluation.script ||
    taskDef.eval_script ||
    loopDef.transformation;

  if (typeof directScript === 'string' && directScript.trim()) {
    return directScript.trim();
  }

  const criteria = asArray(taskRow.acceptance_criteria);
  if (criteria.length > 0) {
    return criteria
      .map((c) => (typeof c === 'string' ? c : JSON.stringify(c)))
      .join(' | ');
  }

  const checkpoints = asArray(taskRow.checkpoints);
  if (checkpoints.length > 0) {
    const preds = checkpoints
      .map((cp) => {
        const r = asRecord(cp);
        const key = r.predicate_key ? String(r.predicate_key) : '';
        const ver = r.predicate_version ? `@${r.predicate_version}` : '';
        return key ? `${key}${ver}` : '';
      })
      .filter(Boolean);
    if (preds.length > 0) {
      return `predicates: ${preds.join(', ')}`;
    }
  }

  return '';
}

function buildOpaqueAgentLabel(
  agentId: unknown,
  agentName: unknown,
  claimedAt: unknown
): string | null {
  const idStr = typeof agentId === 'string' ? agentId.trim() : '';
  const nameStr = typeof agentName === 'string' ? agentName.trim() : '';
  if (!idStr && !nameStr) return null;

  const opaqueSuffix = idStr
    ? createHash('sha256').update(idStr).digest('hex').slice(0, 6)
    : 'none';
  const baseName = nameStr || 'Agent';
  if (typeof claimedAt === 'string' && claimedAt) {
    const d = new Date(claimedAt);
    if (!Number.isNaN(d.getTime())) {
      const iso = d.toISOString().replace('T', ' ').slice(0, 19) + ' UTC';
      return `${baseName} · ${iso} · #${opaqueSuffix}`;
    }
  }
  return `${baseName} · #${opaqueSuffix}`;
}

function deriveOccupancy(row: Record<string, unknown>, nowMs: number): TaskOccupancyInfo {
  const status = String(row.status || '');
  const claimedAt = typeof row.claimed_at === 'string' ? row.claimed_at : null;
  const heartbeatAt = typeof row.heartbeat_at === 'string' ? row.heartbeat_at : null;
  const claimExpiresAt = typeof row.claim_expires_at === 'string' ? row.claim_expires_at : null;
  const agentDisplayLabel = buildOpaqueAgentLabel(
    row.claimed_by_agent_id,
    row.claimed_by_agent_name,
    claimedAt
  );
  const currentStep = typeof row.current_step === 'string' && row.current_step.trim()
    ? row.current_step.trim()
    : null;
  const blocker = typeof row.blocker === 'string' && row.blocker.trim()
    ? row.blocker.trim()
    : null;

  let leaseState: TaskOccupancyInfo['leaseState'] = 'no_claim';
  if (agentDisplayLabel || claimedAt || claimExpiresAt) {
    if (claimExpiresAt) {
      const expMs = Date.parse(claimExpiresAt);
      if (Number.isNaN(expMs)) {
        leaseState = 'unknown';
      } else if (expMs > nowMs && status === 'running') {
        leaseState = 'lease_valid';
      } else {
        leaseState = 'lease_expired';
      }
    } else if (status === 'running') {
      leaseState = 'unknown';
    } else {
      leaseState = 'lease_expired';
    }
  }

  return {
    agentDisplayLabel,
    claimedAt,
    heartbeatAt,
    claimExpiresAt,
    leaseState,
    currentStep,
    blocker,
  };
}

function summarizeHumanWorkspace(raw: unknown): HumanWorkspaceSummary | null {
  const cfg = asRecord(raw);
  if (Object.keys(cfg).length === 0) return null;
  const resources = asArray(cfg.resources)
    .map((entry) => {
      const rec = asRecord(entry);
      const url = typeof rec.url === 'string' ? rec.url : '';
      return {
        label: typeof rec.label === 'string' && rec.label.trim() ? rec.label.trim() : url,
        url,
        description: typeof rec.description === 'string' && rec.description.trim() ? rec.description.trim() : null,
      };
    })
    .filter((r) => r.url);
  const resultCfg = asRecord(cfg.result);
  return {
    instructions:
      typeof cfg.instructions === 'string' && cfg.instructions.trim() ? cfg.instructions.trim() : null,
    resources,
    resultPrompt:
      typeof resultCfg.prompt === 'string' && resultCfg.prompt.trim()
        ? resultCfg.prompt.trim()
        : null,
  };
}

function parseCheckpoints(raw: unknown): TaskCheckpointSummary[] {
  return asArray(raw)
    .map((cp) => {
      const r = asRecord(cp);
      return {
        parameterId: String(r.parameter_id || r.id || ''),
        objective: String(r.objective || r.description || ''),
        status: String(r.status || 'pending'),
        predicateKey: r.predicate_key ? String(r.predicate_key) : null,
      };
    })
    .filter((cp) => cp.parameterId || cp.objective);
}

type SafeQueryResult =
  | { ok: true; rows: Array<Record<string, unknown>> }
  | { ok: false; error: string };

interface DataApiConfig {
  baseUrl: string;
  apiKey: string;
}

function inspectDataApiConfig(env: Record<string, string | undefined>): DataApiConfig {
  const normalizedEnv: Record<string, string | undefined> = {
    ATAX_SUPABASE_URL: env.ATAX_SUPABASE_URL || env.SUPABASE_URL,
    ATAX_SUPABASE_SECRET_KEY:
      env.ATAX_SUPABASE_SECRET_KEY || env.SUPABASE_SERVICE_ROLE_KEY || env.SUPABASE_SECRET_KEY,
  };
  const inspection = inspectSupabaseConnection(normalizedEnv);
  if (!inspection.configured || !inspection.baseUrl || !inspection.apiKey) {
    throw new Error(
      inspection.error ||
        'Supabase backend is not connected. Configure ATAX_SUPABASE_URL and ATAX_SUPABASE_SECRET_KEY in your environment.'
    );
  }
  return { baseUrl: inspection.baseUrl, apiKey: inspection.apiKey };
}

function createDataApiClient(config: DataApiConfig, fetcher: typeof fetch) {
  const headers = {
    apikey: config.apiKey,
    Authorization: `Bearer ${config.apiKey}`,
    Accept: 'application/json',
  };

  async function selectAll(pathWithQuery: string): Promise<SafeQueryResult> {
    try {
      const pageSize = 1000;
      const rows: Array<Record<string, unknown>> = [];
      for (let offset = 0; offset < 20000; offset += pageSize) {
        const res = await fetcher(`${config.baseUrl}/rest/v1/${pathWithQuery}`, {
          method: 'GET',
          headers: { ...headers, Range: `${offset}-${offset + pageSize - 1}` },
          signal: AbortSignal.timeout(15000),
        });
        if (!res.ok) {
          return { ok: false, error: `Supabase Data API query failed (HTTP ${res.status})` };
        }
        const chunk = (await res.json()) as unknown;
        if (!Array.isArray(chunk)) {
          return { ok: false, error: 'Unexpected response format from Supabase Data API' };
        }
        for (const item of chunk) {
          rows.push(asRecord(item));
        }
        if (chunk.length < pageSize) break;
      }
      return { ok: true, rows };
    } catch (err) {
      const rawMsg = err instanceof Error ? err.message : 'Supabase Data API request failed';
      return {
        ok: false,
        error: sanitizeVaultMessage(rawMsg, config.apiKey, config.baseUrl) || 'Supabase Data API request failed',
      };
    }
  }

  async function callRpc(name: string, body: Record<string, unknown> = {}): Promise<SafeQueryResult> {
    try {
      const res = await fetcher(`${config.baseUrl}/rest/v1/rpc/${encodeURIComponent(name)}`, {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(15000),
      });
      if (!res.ok) {
        return { ok: false, error: `Supabase Data API RPC failed (HTTP ${res.status})` };
      }
      if (res.status === 204) {
        return { ok: true, rows: [{ value: null }] };
      }
      const text = await res.text();
      const data = text && text.trim() ? JSON.parse(text) : null;
      return { ok: true, rows: [{ value: data }] };
    } catch (err) {
      const rawMsg = err instanceof Error ? err.message : 'Supabase Data API RPC request failed';
      return {
        ok: false,
        error:
          sanitizeVaultMessage(rawMsg, config.apiKey, config.baseUrl) ||
          'Supabase Data API RPC request failed',
      };
    }
  }

  return { selectAll, callRpc };
}

export function createSubstrateService(
  env: Record<string, string | undefined> = process.env,
  fetcher: typeof fetch = fetch
) {
  function resolveApi(): ReturnType<typeof createDataApiClient> {
    return createDataApiClient(inspectDataApiConfig(env), fetcher);
  }

  async function getSystemsGraph(): Promise<SystemsSubstrateResponse> {
    const api = resolveApi();
    const fetchedAt = new Date().toISOString();

    let universesRes: SafeQueryResult;
    let systemsRes: SafeQueryResult;
    let fnRes: SafeQueryResult;
    let memCountsRes: SafeQueryResult;
    let constraintsRes: SafeQueryResult;
    let relRes: SafeQueryResult;
    let wormholesRes: SafeQueryResult;
    let overviewRpc: SafeQueryResult | null = null;

    [universesRes, systemsRes] = await Promise.all([
      api.selectAll(
        'universes?select=id,universe_key,name,description,status&status=neq.retired&order=created_at.asc'
      ),
      api.selectAll(
        'systems?select=id,universe_id,system_key,parent_system_id,name,system_type,description,status,parameters,context_version&status=neq.retired&order=created_at.asc,name.asc'
      ),
    ]);
    if (systemsRes.ok) {
      const universeNameById = new Map(
        (universesRes.ok ? universesRes.rows : []).map((u) => [String(u.id), String(u.name || '')])
      );
      systemsRes = {
        ok: true,
        rows: systemsRes.rows.map((s) => ({
          ...s,
          universe_name: s.universe_id ? universeNameById.get(String(s.universe_id)) ?? null : null,
        })),
      };
      const [rawFns, rawMems, rawCons, rawRels, rawWormholes] = await Promise.all([
        api.selectAll(
          'system_functions?select=id,system_id,function_key,name,description,input_contract,output_contract,transformation,status&order=created_at.asc'
        ),
        api.selectAll('system_memories?select=system_id,memory_type&status=eq.active'),
        api.selectAll('system_constraints?select=system_id'),
        api.selectAll(
          'system_relationships?select=id,source_system_id,target_system_id,relation_type,description&order=created_at.asc'
        ),
        api.selectAll(
          'system_wormholes?select=id,source_system_id,target_system_id,status,sync_mode,description&status=neq.closed&order=created_at.asc'
        ),
      ]);
      fnRes = rawFns;
      if (rawMems.ok) {
        const counts = new Map<string, { active: number; constraint: number }>();
        for (const m of rawMems.rows) {
          const sid = String(m.system_id || '');
          const cur = counts.get(sid) ?? { active: 0, constraint: 0 };
          cur.active += 1;
          if (m.memory_type === 'constraint') cur.constraint += 1;
          counts.set(sid, cur);
        }
        memCountsRes = {
          ok: true,
          rows: Array.from(counts.entries()).map(([system_id, c]) => ({
            system_id,
            active_memories: c.active,
            constraint_memories: c.constraint,
          })),
        };
      } else {
        memCountsRes = rawMems;
      }
      if (rawCons.ok) {
        const counts = new Map<string, number>();
        for (const c of rawCons.rows) {
          const sid = String(c.system_id || '');
          counts.set(sid, (counts.get(sid) ?? 0) + 1);
        }
        constraintsRes = {
          ok: true,
          rows: Array.from(counts.entries()).map(([system_id, cnt]) => ({ system_id, cnt })),
        };
      } else {
        constraintsRes = rawCons;
      }
      relRes = rawRels.ok
        ? {
            ok: true,
            rows: rawRels.rows.map((r) => ({
              ...r,
              source: r.source_system_id,
              target: r.target_system_id,
            })),
          }
        : rawRels;
      wormholesRes = rawWormholes.ok
        ? {
            ok: true,
            rows: rawWormholes.rows.map((w) => ({
              ...w,
              source: w.source_system_id,
              target: w.target_system_id,
            })),
          }
        : rawWormholes;
    } else {
      fnRes = { ok: false, error: 'Skipped' };
      memCountsRes = { ok: false, error: 'Skipped' };
      constraintsRes = { ok: false, error: 'Skipped' };
      relRes = { ok: false, error: 'Skipped' };
      wormholesRes = { ok: false, error: 'Skipped' };
      const rpc = await api.callRpc('agent_context_overview');
      overviewRpc = rpc.ok ? { ok: true, rows: [{ overview: rpc.rows[0]?.value }] } : rpc;
    }

    if (systemsRes.ok) {
      const functionsBySystem = new Map<string, SystemFunctionSummary[]>();
      if (fnRes.ok) {
        for (const r of fnRes.rows) {
          const sysId = String(r.system_id || '');
          const list = functionsBySystem.get(sysId) ?? [];
          list.push({
            key: String(r.function_key || ''),
            name: String(r.name || ''),
            description: String(r.description || ''),
            status: String(r.status || 'active'),
            inputContract: summarizeJsonContract(r.input_contract),
            outputContract: summarizeJsonContract(r.output_contract),
          });
          functionsBySystem.set(sysId, list);
        }
      }

      const memMap = new Map<string, { memories: number; constraints: number }>();
      if (memCountsRes.ok) {
        for (const r of memCountsRes.rows) {
          memMap.set(String(r.system_id), {
            memories: Number(r.active_memories || 0),
            constraints: Number(r.constraint_memories || 0),
          });
        }
      }
      if (constraintsRes.ok) {
        for (const r of constraintsRes.rows) {
          const id = String(r.system_id);
          const cur = memMap.get(id) ?? { memories: 0, constraints: 0 };
          cur.constraints += Number(r.cnt || 0);
          memMap.set(id, cur);
        }
      }

      const topLevelRows = systemsRes.rows.filter((r) => !r.parent_system_id);
      const childRows = systemsRes.rows.filter((r) => Boolean(r.parent_system_id));
      const subsystemsByParent = new Map<string, SubstrateSubsystem[]>();
      for (const c of childRows) {
        const parentId = String(c.parent_system_id);
        const list = subsystemsByParent.get(parentId) ?? [];
        const fns = functionsBySystem.get(String(c.id)) ?? [];
        list.push({
          id: String(c.id),
          systemId: parentId,
          readableKey: String(c.system_key || c.id),
          name: String(c.name || ''),
          subsystemType: String(c.system_type || 'general'),
          status: String(c.status || 'active'),
          contract:
            fns.length > 0
              ? `${fns[0].key}: ${fns[0].inputContract} -> ${fns[0].outputContract}`
              : summarizeJsonContract(c.parameters),
          description: String(c.description || ''),
        });
        subsystemsByParent.set(parentId, list);
      }

      const systems: SubstrateSystem[] = topLevelRows.map((r, index) => {
        const id = String(r.id);
        const counts = memMap.get(id) ?? { memories: 0, constraints: 0 };
        return {
          id,
          universeId: r.universe_id ? String(r.universe_id) : null,
          universeName: r.universe_name ? String(r.universe_name) : null,
          systemKey: String(r.system_key || id),
          name: String(r.name || ''),
          systemType: String(r.system_type || 'general'),
          status: String(r.status || 'active'),
          description: String(r.description || ''),
          contextVersion: Number(r.context_version || 1),
          parameters: asRecord(r.parameters),
          functions: functionsBySystem.get(id) ?? [],
          memoriesCount: counts.memories,
          constraintsCount: counts.constraints,
          subsystems: subsystemsByParent.get(id) ?? [],
          position: { x: 20 + (index % 3) * 440, y: 20 + Math.floor(index / 3) * 290 },
        };
      });

      const edges: SubstrateSystemEdge[] = [];
      if (relRes.ok) {
        for (const r of relRes.rows) {
          edges.push({
            id: `rel-${r.id}`,
            source: String(r.source),
            target: String(r.target),
            relationType: String(r.relation_type) as SubstrateSystemEdge['relationType'],
            label: String(r.relation_type || 'related_to'),
          });
        }
      }
      if (wormholesRes.ok) {
        for (const w of wormholesRes.rows) {
          const syncMode = String(w.sync_mode || 'bidirectional') as SubstrateSystemEdge['syncMode'];
          edges.push({
            id: `wh-${w.id}`,
            source: String(w.source),
            target: String(w.target),
            relationType: 'wormhole',
            label: `wormhole · ${syncMode}`,
            isWormhole: true,
            syncMode,
          });
        }
      }

      const universes: SubstrateUniverse[] = universesRes.ok
        ? universesRes.rows.map((u) => ({
            id: String(u.id),
            universeKey: String(u.universe_key || ''),
            name: String(u.name || ''),
            description: String(u.description || ''),
            status: String(u.status || 'active'),
          }))
        : [];

      return { universes, systems, edges, fetchedAt };
    }

    const overviewRes = overviewRpc ?? { ok: false as const, error: 'Unavailable' };
    if (overviewRes.ok && overviewRes.rows[0]?.overview) {
      const ov = asRecord(overviewRes.rows[0].overview);
      const rawSystems = asArray(ov.systems).map(asRecord);
      const rawRels = asArray(ov.system_relationships).map(asRecord);
      const rawWormholes = asArray(ov.system_wormholes).map(asRecord);
      const systems: SubstrateSystem[] = rawSystems
        .filter((s) => !s.parent_system_id)
        .map((s, idx) => ({
          id: String(s.id || s.system_key || idx),
          universeId: s.universe_id ? String(s.universe_id) : null,
          universeName: s.universe_name ? String(s.universe_name) : null,
          systemKey: String(s.system_key || ''),
          name: String(s.name || ''),
          systemType: String(s.system_type || 'general'),
          status: String(s.status || 'active'),
          description: String(s.description || ''),
          contextVersion: Number(s.context_version || 1),
          parameters: asRecord(s.parameters),
          functions: asArray(s.functions).map((f) => {
            const fn = asRecord(f);
            return {
              key: String(fn.function_key || fn.key || ''),
              name: String(fn.name || ''),
              inputContract: summarizeJsonContract(fn.input_contract),
              outputContract: summarizeJsonContract(fn.output_contract),
            };
          }),
          memoriesCount: Number(s.memories_count || 0),
          constraintsCount: Number(s.constraints_count || 0),
          subsystems: [],
          position: { x: 20 + (idx % 3) * 440, y: 20 + Math.floor(idx / 3) * 290 },
        }));

      const edges: SubstrateSystemEdge[] = [
        ...rawRels.map((r, i) => ({
          id: `rel-${r.id || i}`,
          source: String(r.source_system_id || r.source || ''),
          target: String(r.target_system_id || r.target || ''),
          relationType: String(r.relation_type || 'related_to') as SubstrateSystemEdge['relationType'],
          label: String(r.relation_type || 'related_to'),
        })),
        ...rawWormholes.map((w, i) => ({
          id: `wh-${w.id || i}`,
          source: String(w.source_system_id || w.source || ''),
          target: String(w.target_system_id || w.target || ''),
          relationType: 'wormhole' as const,
          label: `wormhole · ${String(w.sync_mode || 'bidirectional')}`,
          isWormhole: true,
          syncMode: String(w.sync_mode || 'bidirectional') as SubstrateSystemEdge['syncMode'],
        })),
      ];

      return {
        universes: asArray(ov.universes).map((u) => {
          const r = asRecord(u);
          return {
            id: String(r.id || r.universe_key || ''),
            universeKey: String(r.universe_key || ''),
            name: String(r.name || ''),
            description: String(r.description || ''),
            status: String(r.status || 'active'),
          };
        }),
        systems,
        edges,
        fetchedAt,
      };
    }

    throw new Error(systemsRes.error || 'Unable to read systems from connected Supabase database.');
  }

  async function getVisionsGoalsGraph(): Promise<VisionsGoalsSubstrateResponse> {
    const api = resolveApi();
    const fetchedAt = new Date().toISOString();
    const nowMs = Date.now();

    let visionsRes: SafeQueryResult;
    let targetsRes: SafeQueryResult;
    let linksRes: SafeQueryResult;
    let goalsRes: SafeQueryResult;
    let tasksRes: SafeQueryResult;
    let goalDepsRes: SafeQueryResult = { ok: false, error: 'Skipped' };
    let taskDepsRes: SafeQueryResult = { ok: false, error: 'Skipped' };
    let budgetsRes: SafeQueryResult = { ok: false, error: 'Skipped' };
    let atomEdgesRes: SafeQueryResult = { ok: false, error: 'Skipped' };
    let taskEventsRes: SafeQueryResult = { ok: false, error: 'Skipped' };
    let overviewRpc: SafeQueryResult | null = null;

    let rawSystemsRes: SafeQueryResult;
    [visionsRes, targetsRes, linksRes, goalsRes, tasksRes, rawSystemsRes] = await Promise.all([
      api.selectAll(
        'visions?select=id,vision_key,title,description,target,status,metadata,created_at,updated_at&status=neq.archived&order=updated_at.desc'
      ),
      api.selectAll('vision_targets?select=id,vision_id,parent_target_id,target,label'),
      api.selectAll('vision_target_goals?select=vision_target_id,goal_id'),
      api.selectAll(
        'goals?select=id,goal_key,name,description,status,goal_type,target,user_priority,goal_loop_definition,goal_loop_iteration,system_id,deadline_at,metadata,created_at,updated_at&status=not.in.(archived,cancelled)&order=user_priority.desc.nullslast,updated_at.desc'
      ),
      api.selectAll(
        'tasks?select=id,task_key,goal_id,parent_task_id,task_name,description,task_type,status,verification_status,priority,execution_actor_type,human_workspace,claimed_by_agent_id,claimed_by_agent_name,claimed_by_human_subject,claimed_at,heartbeat_at,heartbeat_context,claim_expires_at,current_step,blocker,blocker_notoriety,input_contract,output_contract,required_tools,required_capabilities,acceptance_criteria,verification_plan,loop_definition,task_definition,checkpoints,started_at,due_at,metadata,updated_at&status=not.in.(cancelled,abandoned)&order=priority.asc,started_at.asc'
      ),
      api.selectAll('systems?select=id,system_key,name'),
    ]);

    if (linksRes.ok && targetsRes.ok) {
      const targetById = new Map(targetsRes.rows.map((t) => [String(t.id), t]));
      linksRes = {
        ok: true,
        rows: linksRes.rows.map((l) => {
          const target = targetById.get(String(l.vision_target_id));
          return {
            ...l,
            vision_id: target?.vision_id ?? null,
            target_label: target?.label ?? '',
          };
        }),
      };
    }

    const systemNameByKey = new Map<string, string>();
    const sysKeyById = new Map<string, string>();
    if (rawSystemsRes.ok) {
      for (const s of rawSystemsRes.rows) {
        if (s.system_key) {
          sysKeyById.set(String(s.id), String(s.system_key));
          systemNameByKey.set(String(s.system_key), String(s.name || s.system_key));
        }
      }
    }

    if (goalsRes.ok && rawSystemsRes.ok) {
      goalsRes = {
        ok: true,
        rows: goalsRes.rows.map((g) => ({
          ...g,
          system_key: g.system_id ? sysKeyById.get(String(g.system_id)) ?? null : null,
        })),
      };
    }

    if (goalsRes.ok && !tasksRes.ok) {
      tasksRes = await api.selectAll(
        'tasks?select=id,task_key,goal_id,parent_task_id,task_name,description,task_type,status,verification_status,priority,claimed_by_agent_id,claimed_by_agent_name,claimed_at,heartbeat_at,heartbeat_context,claim_expires_at,current_step,blocker,blocker_notoriety,input_contract,output_contract,required_tools,required_capabilities,acceptance_criteria,verification_plan,loop_definition,task_definition,checkpoints,started_at,due_at,metadata,updated_at&status=not.in.(cancelled,abandoned)&order=priority.asc,started_at.asc'
      );
    }

    if (goalsRes.ok && tasksRes.ok) {
      const [rawGoalDeps, rawTaskDeps, rawBudgets, rawAtomEdges, rawTaskEvents] = await Promise.all([
        api.selectAll('goal_dependencies?select=id,goal_id,depends_on_goal_id,dependency_type'),
        api.selectAll('task_dependencies?select=id,task_id,depends_on_task_id,dependency_type'),
        api.selectAll('socket_task_budgets?select=task_id,max_total,input_used,output_used'),
        api.selectAll(
          'socket_atomization_edges?select=source_task_id,target_task_id,dependency_type,source_output,target_input'
        ),
        api.selectAll(
          'task_events?select=id,task_id,event_type,agent_id,message,payload,occurred_at&order=occurred_at.desc&limit=2000'
        ),
      ]);
      taskEventsRes = rawTaskEvents.ok
        ? rawTaskEvents
        : await api.selectAll('task_events?select=*&order=occurred_at.desc&limit=2000');
      goalDepsRes = rawGoalDeps.ok
        ? {
            ok: true,
            rows: rawGoalDeps.rows.map((d) => ({
              ...d,
              target: d.goal_id,
              source: d.depends_on_goal_id,
            })),
          }
        : rawGoalDeps;
      taskDepsRes = rawTaskDeps.ok
        ? {
            ok: true,
            rows: rawTaskDeps.rows.map((d) => ({
              ...d,
              target: d.task_id,
              source: d.depends_on_task_id,
            })),
          }
        : rawTaskDeps;
      budgetsRes = rawBudgets;
      atomEdgesRes = rawAtomEdges.ok
        ? {
            ok: true,
            rows: rawAtomEdges.rows.map((ae) => ({
              ...ae,
              source: ae.source_task_id,
              target: ae.target_task_id,
            })),
          }
        : rawAtomEdges;
    } else {
      const rpc = await api.callRpc('goal_ledger_overview', { tags_in: null });
      overviewRpc = rpc.ok ? { ok: true, rows: [{ overview: rpc.rows[0]?.value }] } : rpc;
    }

    const extractTimestamp = (val: unknown): string | null =>
      typeof val === 'string' && val.trim() && !Number.isNaN(Date.parse(val)) ? val.trim() : null;

    const assignVisionsToAllGoals = (
      baseVisions: VisionGraphNodeData[],
      rawGoals: GoalGraphNodeData[]
    ): VisionGraphNodeData[] => {
      const resultVisions = baseVisions.map((v) => ({ ...v }));
      const goalsPerVision = new Map<string, GoalGraphNodeData[]>();
      for (const g of rawGoals) {
        if (!g.visionId) continue;
        const list = goalsPerVision.get(g.visionId) ?? [];
        list.push(g);
        goalsPerVision.set(g.visionId, list);
      }
      for (const v of resultVisions) {
        const list = goalsPerVision.get(v.id) ?? [];
        v.goalsCount = list.length;
        if (!v.createdAt) {
          const starts = list
            .map((g) => g.createdAt)
            .filter((d): d is string => Boolean(d))
            .sort((a, b) => Date.parse(a) - Date.parse(b));
          if (starts.length > 0) v.createdAt = starts[0];
        }
        if (!v.deadlineAt) {
          const deadlines = list
            .map((g) => g.deadlineAt)
            .filter((d): d is string => Boolean(d))
            .sort((a, b) => Date.parse(a) - Date.parse(b));
          if (deadlines.length > 0) v.deadlineAt = deadlines[0];
        }
        if (list.some((g) => g.status === 'blocked')) {
          v.status = 'blocked';
        } else if (list.some((g) => g.status === 'active' || g.status === 'in_progress')) {
          v.status = 'active';
        }
      }

      return resultVisions;
    };

    if (goalsRes.ok && tasksRes.ok) {
      const budgetByTask = new Map<string, TaskContextLimit>();
      if (budgetsRes.ok) {
        for (const b of budgetsRes.rows) {
          const maxTokens = Number(b.max_total || 0);
          const usedTokens = Number(b.input_used || 0) + Number(b.output_used || 0);
          if (maxTokens > 0) {
            budgetByTask.set(String(b.task_id), {
              usedTokens,
              maxTokens,
              windowLabel: `${Math.round(maxTokens / 1000)}k tok`,
            });
          }
        }
      }

      const goalToVision = new Map<string, { visionId: string; targetLabel: string }>();
      if (linksRes.ok) {
        for (const l of linksRes.rows) {
          if (l.vision_id) {
            goalToVision.set(String(l.goal_id), {
              visionId: String(l.vision_id),
              targetLabel: String(l.target_label || ''),
            });
          }
        }
      }

      const rawEventsByTask = new Map<string, Array<Record<string, unknown>>>();
      if (taskEventsRes.ok) {
        for (const ev of taskEventsRes.rows) {
          const tid = String(ev.task_id || '');
          if (!tid) continue;
          const list = rawEventsByTask.get(tid) ?? [];
          list.push(ev);
          rawEventsByTask.set(tid, list);
        }
      }

      const tasksByGoal = new Map<string, TaskGraphNodeData[]>();
      const tasks: TaskGraphNodeData[] = tasksRes.rows.map((r, idx) => {
        const taskId = String(r.id);
        const goalId = r.goal_id ? String(r.goal_id) : null;
        const meta = asRecord(r.metadata);
        const requiredTools = asArray(r.required_tools).map((t) =>
          typeof t === 'string' ? t : String(asRecord(t).slug || asRecord(t).name || t)
        );
        const requiredCaps = asArray(r.required_capabilities).map((c) => String(c));
        const toolsAvailable = Array.from(new Set([...requiredTools, ...requiredCaps])).filter(Boolean);
        const executionActorType: 'human' | 'agent' =
          r.execution_actor_type === 'human' ? 'human' : 'agent';
        const occupancy = deriveOccupancy(r, nowMs);
        const execution = projectTaskExecution({
          taskId,
          status: String(r.status || 'queued'),
          executionActorType,
          leaseState: occupancy.leaseState,
          claimedByAgentId: typeof r.claimed_by_agent_id === 'string' ? r.claimed_by_agent_id : null,
          claimedByHumanSubject:
            typeof r.claimed_by_human_subject === 'string' ? r.claimed_by_human_subject : null,
          blocker: occupancy.blocker,
          heartbeatAt: occupancy.heartbeatAt,
          currentStep: occupancy.currentStep,
          heartbeatContext: asRecord(r.heartbeat_context),
          toolsAvailable,
          events: rawEventsByTask.get(taskId) ?? [],
          nowMs,
        });

        const task: TaskGraphNodeData = {
          id: taskId,
          readableKey: String(r.task_key || taskId),
          goalId,
          parentTaskId: r.parent_task_id ? String(r.parent_task_id) : null,
          title: String(r.task_name || r.task_key || 'Untitled Task'),
          description: r.description ? String(r.description) : undefined,
          taskType: String(r.task_type || 'general'),
          status: String(r.status || 'queued'),
          verificationStatus: String(r.verification_status || 'not_started'),
          executionActorType,
          humanWorkspace: summarizeHumanWorkspace(r.human_workspace),
          evalScript: deriveEvalScript(r),
          inputs: formatContractKeys(r.input_contract),
          outputs: formatContractKeys(r.output_contract),
          toolsAvailable,
          contextLimit: budgetByTask.get(taskId) ?? null,
          checkpoints: parseCheckpoints(r.checkpoints),
          occupancy,
          execution,
          blockerNotoriety: Number(r.blocker_notoriety || 0),
          startedAt: extractTimestamp(r.started_at),
          dueAt: extractTimestamp(r.due_at) || extractTimestamp(meta.due_at) || extractTimestamp(meta.deadline_at),
          updatedAt: r.updated_at ? String(r.updated_at) : null,
          position: { x: 20 + idx * 360, y: 98 },
        };

        if (goalId) {
          const list = tasksByGoal.get(goalId) ?? [];
          list.push(task);
          tasksByGoal.set(goalId, list);
        }
        return task;
      });

      const goalTargetsById = new Map<string, { type: string; id: string }>();
      const goals: GoalGraphNodeData[] = goalsRes.rows.map((g, idx) => {
        const goalId = String(g.id);
        const visionLink = goalToVision.get(goalId);
        const visionId = visionLink?.visionId ?? null;
        const targetObj = asRecord(g.target);
        const meta = asRecord(g.metadata);
        goalTargetsById.set(goalId, {
          type: String(targetObj.type || 'system'),
          id: String(targetObj.id || ''),
        });

        const goalTasks = tasksByGoal.get(goalId) ?? [];
        const verifiedCount = goalTasks.filter(
          (t) =>
            t.status === 'completed' &&
            (t.verificationStatus === 'verified' || t.verificationStatus === 'not_required')
        ).length;
        const progress =
          g.status === 'completed'
            ? 100
            : goalTasks.length > 0
            ? Math.round((verifiedCount / goalTasks.length) * 100)
            : 0;
        const maxNotoriety = goalTasks.reduce((acc, t) => Math.max(acc, t.blockerNotoriety), 0);
        const loopDef = asRecord(g.goal_loop_definition);
        const maxIterations = Number(loopDef.max_iterations || 0);

        return {
          id: goalId,
          readableKey: String(g.goal_key || goalId),
          visionId,
          visionTargetLabel: visionLink?.targetLabel ?? null,
          systemKey: g.system_key ? String(g.system_key) : null,
          title: String(g.name || g.goal_key || 'Untitled Goal'),
          description: g.description ? String(g.description) : undefined,
          goalType: String(g.goal_type || 'general'),
          priority: Number(g.user_priority ?? 0.5),
          status: String(g.status || 'planning'),
          blockerNotoriety: maxNotoriety,
          progress,
          maxIterations,
          currentIteration: Number(g.goal_loop_iteration || 0),
          tasksCount: goalTasks.length,
          createdAt: extractTimestamp(g.created_at),
          deadlineAt: extractTimestamp(g.deadline_at) || extractTimestamp(meta.deadline_at),
          position: { x: 24 + idx * 356, y: 112 },
        };
      });

      const baseVisions: VisionGraphNodeData[] = visionsRes.ok
        ? visionsRes.rows.map((v, idx) => {
            const vid = String(v.id);
            const target = asRecord(v.target);
            const meta = asRecord(v.metadata);
            const rawTargetType = String(target.type || 'system');
            const rawTargetId = String(target.id || '');
            const displayTargetLabel =
              rawTargetType === 'system' && sysKeyById.has(rawTargetId)
                ? sysKeyById.get(rawTargetId)!
                : rawTargetId;
            return {
              id: vid,
              readableKey: String(v.vision_key || vid),
              title: String(v.title || v.vision_key || 'Untitled Vision'),
              description: String(v.description || ''),
              targetType: rawTargetType,
              targetLabel: displayTargetLabel,
              status: String(v.status || 'planning'),
              goalsCount: 0,
              createdAt: extractTimestamp(v.created_at),
              deadlineAt: extractTimestamp(meta.deadline_at) || extractTimestamp(meta.due_at),
              position: { x: 20 + idx * 450, y: 20 },
            };
          })
        : [];

      const visions = assignVisionsToAllGoals(baseVisions, goals);
      const propagated = propagateActivityStates(visions, goals, tasks);

      const edges: VisionGoalTaskEdge[] = [];
      if (goalDepsRes.ok) {
        for (const d of goalDepsRes.rows) {
          edges.push({
            id: `gd-${d.id}`,
            source: String(d.source),
            target: String(d.target),
            edgeKind: 'goal_dependency',
            dependencyType: d.dependency_type === 'advisory' ? 'advisory' : 'blocking',
            label: String(d.dependency_type || 'blocking'),
          });
        }
      }
      if (taskDepsRes.ok) {
        for (const d of taskDepsRes.rows) {
          edges.push({
            id: `td-${d.id}`,
            source: String(d.source),
            target: String(d.target),
            edgeKind: 'task_dependency',
            dependencyType: d.dependency_type === 'advisory' ? 'advisory' : 'blocking',
            label: String(d.dependency_type || 'blocking'),
          });
        }
      }
      if (atomEdgesRes.ok) {
        for (const ae of atomEdgesRes.rows) {
          edges.push({
            id: `ae-${ae.source}-${ae.target}-${ae.target_input}`,
            source: String(ae.source),
            target: String(ae.target),
            edgeKind: 'artifact_flow',
            dependencyType: ae.dependency_type === 'advisory' ? 'advisory' : 'blocking',
            label: `${String(ae.source_output)} -> ${String(ae.target_input)}`,
          });
        }
      }

      return {
        visions: propagated.visions,
        goals: propagated.goals,
        tasks: propagated.tasks,
        edges,
        fetchedAt,
      };
    }

    const rpcRes = overviewRpc ?? { ok: false as const, error: 'Unavailable' };
    if (rpcRes.ok && rpcRes.rows[0]?.overview) {
      const ov = asRecord(rpcRes.rows[0].overview);
      const rawGoals = asArray(ov.goals).map(asRecord);
      const goals: GoalGraphNodeData[] = [];
      const tasks: TaskGraphNodeData[] = [];
      const edges: VisionGoalTaskEdge[] = [];
      const taskKeyToId = new Map<string, string>();
      const goalTargetsById = new Map<string, { type: string; id: string }>();

      rawGoals.forEach((g, gi) => {
        const goalId = String(g.id || g.goal_key || gi);
        const rawTasks = asArray(g.tasks).map(asRecord);
        const taskCounts = asRecord(g.task_counts);
        const total = Number(taskCounts.total ?? rawTasks.length);
        const completed = Number(taskCounts.completed ?? 0);
        const awaiting = Number(taskCounts.awaiting_verification ?? 0);
        const verified = Math.max(0, completed - awaiting);
        const progress = total > 0 ? Math.round((verified / total) * 100) : 0;
        const loopDef = asRecord(g.goal_loop_definition);
        const targetObj = asRecord(g.target);
        goalTargetsById.set(goalId, {
          type: String(targetObj.type || 'system'),
          id: String(targetObj.id || ''),
        });

        let maxNotoriety = 0;
        rawTasks.forEach((t, ti) => {
          const tKey = String(t.task_key || `${goalId}-t-${ti}`);
          const tId = String(t.id || tKey);
          taskKeyToId.set(tKey, tId);
          const notoriety = Number(t.blocker_notoriety || 0);
          if (notoriety > maxNotoriety) maxNotoriety = notoriety;

          tasks.push({
            id: tId,
            readableKey: tKey,
            goalId,
            parentTaskId: t.parent_task_id ? String(t.parent_task_id) : null,
            title: String(t.name || tKey),
            taskType: String(t.task_type || 'general'),
            status: String(t.status || 'queued'),
            verificationStatus: String(t.verification_status || 'not_started'),
            executionActorType: t.execution_actor_type === 'human' ? 'human' : 'agent',
            humanWorkspace: summarizeHumanWorkspace(t.human_workspace),
            evalScript: deriveEvalScript(t),
            inputs: formatContractKeys(t.input_contract),
            outputs: formatContractKeys(t.output_contract),
            toolsAvailable: asArray(t.required_tools).map(String),
            contextLimit: null,
            checkpoints: parseCheckpoints(t.checkpoints),
            occupancy: deriveOccupancy(
              {
                ...t,
                claimed_by_agent_id: t.agent_id,
                claimed_by_agent_name: t.agent_name,
              },
              nowMs
            ),
            blockerNotoriety: notoriety,
            startedAt: extractTimestamp(t.started_at),
            dueAt: extractTimestamp(t.due_at),
            position: { x: 20 + ti * 360, y: 98 },
          });
        });

        rawTasks.forEach((t, ti) => {
          const targetId = String(t.id || t.task_key || `${goalId}-t-${ti}`);
          for (const dep of asArray(t.dependencies)) {
            const dr = asRecord(dep);
            const srcKey = String(dr.task_key || '');
            const srcId = taskKeyToId.get(srcKey);
            if (srcId && srcId !== targetId) {
              edges.push({
                id: `td-${srcId}-${targetId}`,
                source: srcId,
                target: targetId,
                edgeKind: 'task_dependency',
                dependencyType: dr.dependency_type === 'advisory' ? 'advisory' : 'blocking',
                label: String(dr.dependency_type || 'blocking'),
              });
            }
          }
        });

        goals.push({
          id: goalId,
          readableKey: String(g.goal_key || goalId),
          visionId: null,
          title: String(g.name || g.goal_key || 'Untitled Goal'),
          description: g.description ? String(g.description) : undefined,
          goalType: String(g.goal_type || 'general'),
          priority: Number(g.user_priority ?? 0.5),
          status: String(g.status || 'planning'),
          blockerNotoriety: maxNotoriety,
          progress,
          maxIterations: Number(loopDef.max_iterations || 0),
          currentIteration: Number(g.goal_loop_iteration || 0),
          tasksCount: rawTasks.length,
          createdAt: extractTimestamp(g.created_at),
          deadlineAt: extractTimestamp(g.deadline_at),
          position: { x: 24 + gi * 356, y: 112 },
        });
      });

      const visions = assignVisionsToAllGoals([], goals);
      return { visions, goals, tasks, edges, fetchedAt };
    }

    const errMsg = !goalsRes.ok
      ? goalsRes.error
      : !tasksRes.ok
      ? tasksRes.error
      : 'Unable to read visions & goals from Supabase.';
    throw new Error(errMsg);
  }

  async function getWorkSockets(): Promise<WorkSocketSubstrateResponse> {
    const api = resolveApi();
    const fetchedAt = new Date().toISOString();
    const nowMs = Date.now();
    const [
      tasksRes,
      goalsRes,
      systemsRes,
      budgetsRes,
      authorityRes,
      cursorsRes,
      childrenRes,
      predicatesRes,
      eventsRes,
      agentsRes,
      invocationsRes,
      profilesRes,
    ] = await Promise.all([
      api.selectAll(
        'tasks?select=id,task_key,goal_id,parent_task_id,task_name,description,status,verification_status,execution_actor_type,task_role,execution_model,loop_script_status,claimed_by_agent_id,claimed_by_agent_name,claimed_by_human_subject,claimed_session_id,claimed_at,heartbeat_at,claim_expires_at,current_step,blocker,required_capabilities,updated_at&status=not.in.(cancelled,abandoned)&order=updated_at.desc&limit=3000'
      ),
      api.selectAll('goals?select=id,goal_key,name,system_id'),
      api.selectAll('systems?select=id,system_key'),
      api.selectAll(
        'socket_task_budgets?select=task_id,max_input,max_output,max_total,input_used,output_used'
      ),
      api.selectAll(
        'socket_task_authority?select=task_id,parent_task_id,allowed_socket_capabilities,allowed_tool_scopes,repository_scope,resource_scope,authority_version'
      ),
      api.selectAll('socket_context_cursors?select=task_id,next_offset'),
      api.selectAll('socket_atomization_children?select=parent_task_id,child_task_id,ordinal'),
      api.selectAll(
        'predicate_executions?select=task_id,checkpoint_index,predicate_key,predicate_version,passed,evidence,created_at&order=created_at.desc&limit=3000'
      ),
      api.selectAll(
        'task_events?select=task_id,event_type,agent_id,message,occurred_at&order=occurred_at.desc&limit=2000'
      ),
      api.selectAll(
        'agent_registry?select=agent_id,agent_name,agent_type,capabilities,enabled,last_seen_at&order=last_seen_at.desc&limit=500'
      ),
      api.selectAll(
        'socket_invocations?select=id,agent_id,role,registered_at,expires_at,model_id&order=registered_at.desc&limit=500'
      ),
      api.selectAll(
        'agent_intelligence_profiles?select=agent_id,display_name,agent_type,declared_capabilities,domain_affinities,tool_familiarity,resource_capacity,model_families,updated_at&order=updated_at.desc&limit=500'
      ),
    ]);

    let resolvedTasksRes = tasksRes;
    if (!resolvedTasksRes.ok) {
      resolvedTasksRes = await api.selectAll(
        'tasks?select=id,task_key,goal_id,parent_task_id,task_name,description,status,verification_status,task_role,execution_model,loop_script_status,claimed_by_agent_id,claimed_by_agent_name,claimed_session_id,claimed_at,heartbeat_at,claim_expires_at,current_step,blocker,required_capabilities,updated_at&status=not.in.(cancelled,abandoned)&order=updated_at.desc&limit=3000'
      );
    }

    if (!resolvedTasksRes.ok) {
      throw new Error(resolvedTasksRes.error || 'Unable to read WorkSocket tasks from Supabase.');
    }

    const goalById = new Map<string, Record<string, unknown>>(
      (goalsRes.ok ? goalsRes.rows : []).map((row) => [String(row.id), row])
    );
    const systemKeyById = new Map<string, string>(
      (systemsRes.ok ? systemsRes.rows : []).map((row) => [String(row.id), String(row.system_key || '')])
    );
    const budgetByTask = new Map<string, Record<string, unknown>>(
      (budgetsRes.ok ? budgetsRes.rows : []).map((row) => [String(row.task_id), row])
    );
    const authorityByTask = new Map<string, Record<string, unknown>>(
      (authorityRes.ok ? authorityRes.rows : []).map((row) => [String(row.task_id), row])
    );
    const cursorByTask = new Map<string, number>(
      (cursorsRes.ok ? cursorsRes.rows : []).map((row) => [String(row.task_id), Number(row.next_offset || 0)])
    );
    const childCountByParent = new Map<string, number>();
    if (childrenRes.ok) {
      for (const child of childrenRes.rows) {
        const parentId = String(child.parent_task_id || '');
        if (parentId) childCountByParent.set(parentId, (childCountByParent.get(parentId) || 0) + 1);
      }
    }

    const predicatesByTask = new Map<string, WorkSocketPredicateReceipt[]>();
    if (predicatesRes.ok) {
      for (const row of predicatesRes.rows) {
        const taskId = String(row.task_id || '');
        if (!taskId) continue;
        const list = predicatesByTask.get(taskId) || [];
        list.push({
          checkpointIndex: Number(row.checkpoint_index || 0),
          predicateKey: String(row.predicate_key || ''),
          predicateVersion: Number(row.predicate_version || 1),
          passed: row.passed === true,
          evidenceCount: asArray(row.evidence).length,
          createdAt: typeof row.created_at === 'string' ? row.created_at : null,
        });
        predicatesByTask.set(taskId, list);
      }
    }

    const eventsByTask = new Map<string, WorkSocketAuditEvent[]>();
    if (eventsRes.ok) {
      for (const row of eventsRes.rows) {
        const taskId = String(row.task_id || '');
        if (!taskId) continue;
        const list = eventsByTask.get(taskId) || [];
        if (list.length < 6) {
          list.push({
            eventType: String(row.event_type || 'event'),
            message: String(row.message || ''),
            actorLabel: row.agent_id
              ? buildOpaqueAgentLabel(row.agent_id, null, null)
              : null,
            occurredAt: typeof row.occurred_at === 'string' ? row.occurred_at : null,
          });
        }
        eventsByTask.set(taskId, list);
      }
    }

    const tasks: WorkSocketTaskRecord[] = resolvedTasksRes.rows
      .filter((row) => {
        const id = String(row.id || '');
        return Boolean(
          budgetByTask.has(id) ||
          row.execution_model === 'bounded-v2' ||
          row.parent_task_id ||
          row.claimed_session_id ||
          row.status === 'running' ||
          row.task_role === 'loop_authoring' ||
          row.loop_script_status === 'ready'
        );
      })
      .map((row) => {
        const id = String(row.id || '');
        const goal = row.goal_id ? goalById.get(String(row.goal_id)) : undefined;
        const budget = budgetByTask.get(id);
        const requiredCapabilities = asArray(row.required_capabilities).map(String);
        const occupancy = deriveOccupancy(row, nowMs);
        const executionActorType: 'human' | 'agent' =
          row.execution_actor_type === 'human' ? 'human' : 'agent';
        const activityState = deriveTaskActivityState({
          status: String(row.status || 'queued'),
          blocker: occupancy.blocker,
          executionActorType,
          leaseState: occupancy.leaseState,
          claimedByHumanSubject:
            typeof row.claimed_by_human_subject === 'string' ? row.claimed_by_human_subject : null,
          claimedByAgentId:
            typeof row.claimed_by_agent_id === 'string' ? row.claimed_by_agent_id : null,
        });
        return {
          id,
          taskKey: String(row.task_key || id),
          goalId: row.goal_id ? String(row.goal_id) : null,
          goalKey: goal ? String(goal.goal_key || '') || null : null,
          goalName: goal ? String(goal.name || '') || null : null,
          systemKey: goal?.system_id
            ? systemKeyById.get(String(goal.system_id)) || null
            : null,
          parentTaskId: row.parent_task_id ? String(row.parent_task_id) : null,
          name: String(row.task_name || row.task_key || 'Untitled task'),
          description: String(row.description || ''),
          status: String(row.status || 'queued'),
          executionActorType,
          activityState,
          executionModel: String(row.execution_model || 'legacy'),
          taskRole: String(row.task_role || 'execution'),
          loopScriptStatus: String(row.loop_script_status || 'missing'),
          verificationStatus: String(row.verification_status || 'not_started'),
          requiredCapabilities,
          occupancy,
          budget: budget ? {
            maxInput: Number(budget.max_input || 0),
            maxOutput: Number(budget.max_output || 0),
            maxTotal: Number(budget.max_total || 0),
            inputUsed: Number(budget.input_used || 0),
            outputUsed: Number(budget.output_used || 0),
          } : null,
          authority: authorityByTask.has(id) ? (() => {
            const authority = authorityByTask.get(id)!;
            return {
              parentTaskId: authority.parent_task_id ? String(authority.parent_task_id) : null,
              allowedSocketCapabilities: asArray(authority.allowed_socket_capabilities).map(String),
              allowedToolScopes: asArray(authority.allowed_tool_scopes).map(String),
              repositoryScope: asArray(authority.repository_scope).map(String),
              resourceScope: asRecord(authority.resource_scope),
              authorityVersion: Number(authority.authority_version || 1),
            };
          })() : null,
          nextContextOffset: cursorByTask.get(id) || 0,
          childCount: childCountByParent.get(id) || 0,
          predicates: predicatesByTask.get(id) || [],
          events: eventsByTask.get(id) || [],
          updatedAt: typeof row.updated_at === 'string' ? row.updated_at : null,
        };
      })
      .sort((a, b) => {
        const priority = (s: string) => s === 'running' ? 0 : s === 'waiting' ? 1 : s === 'queued' ? 2 : 3;
        return priority(a.status) - priority(b.status) ||
          String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''));
      });

    const workers: WorkSocketWorkerRecord[] = [];
    if (agentsRes.ok) {
      for (const row of agentsRes.rows) {
        workers.push({
          label: buildOpaqueAgentLabel(row.agent_id, row.agent_name, row.last_seen_at) || 'Registered agent',
          name: String(row.agent_name || 'Agent'),
          role: String(row.agent_type || 'worker'),
          enabled: row.enabled !== false,
          capabilities: asArray(row.capabilities).map(String),
          lastSeenAt: typeof row.last_seen_at === 'string' ? row.last_seen_at : null,
          expiresAt: null,
          source: 'agent_registry',
        });
      }
    }
    if (invocationsRes.ok) {
      for (const row of invocationsRes.rows) {
        workers.push({
          label: buildOpaqueAgentLabel(row.agent_id, null, row.registered_at) || 'Socket caller',
          name: String(row.model_id || 'Authenticated invocation'),
          role: String(row.role || 'worker'),
          enabled: Boolean(row.expires_at && Date.parse(String(row.expires_at)) > nowMs),
          capabilities: [],
          lastSeenAt: typeof row.registered_at === 'string' ? row.registered_at : null,
          expiresAt: typeof row.expires_at === 'string' ? row.expires_at : null,
          source: 'socket_invocation',
        });
      }
    }
    if (profilesRes.ok) {
      for (const row of profilesRes.rows) {
        const affinities = asRecord(row.domain_affinities);
        workers.push({
          label: buildOpaqueAgentLabel(row.agent_id, null, row.updated_at) || 'Intelligence profile',
          name: String(row.display_name || row.agent_id || 'Worker profile'),
          role: String(row.agent_type || 'mcp-external'),
          enabled: true,
          capabilities: asArray(row.declared_capabilities).map(String),
          lastSeenAt: typeof row.updated_at === 'string' ? row.updated_at : null,
          expiresAt: null,
          source: 'intelligence_profile',
          domainAffinities: Object.fromEntries(
            Object.entries(affinities).map(([key,value]) => [key, Number(value)])
              .filter(([,value]) => Number.isFinite(value))
          ),
          toolFamiliarity: asArray(row.tool_familiarity).map(String),
          resourceCapacity: asRecord(row.resource_capacity),
          modelFamilies: asArray(row.model_families).map(String),
        });
      }
    }

    return { tasks, workers, fetchedAt };
  }

  async function getWorkSocketSuitability(taskId: string): Promise<Record<string, unknown>> {
    const normalizedTaskId = String(taskId || '').trim();
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(normalizedTaskId)) {
      throw new Error('A valid task UUID is required for suitability evaluation.');
    }
    const result = await resolveApi().callRpc('atax_worker_suitability_v1', {
      task_id_in: normalizedTaskId,
      requested_by_actor_in: 'service:atax-dashboard',
      limit_in: 10,
    });
    if (!result.ok) {
      throw new Error(result.error || 'Unable to evaluate worker suitability.');
    }
    const value = result.rows[0]?.value;
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      throw new Error('Suitability RPC returned an invalid response.');
    }
    return asRecord(value);
  }

  async function getSkillsCatalog(): Promise<SkillsSubstrateResponse> {
    const api = resolveApi();
    const fetchedAt = new Date().toISOString();

    let skillsRes: SafeQueryResult;
    let catalogRpc: SafeQueryResult | null = null;

    const [rawSkills, rawCats, rawVers, rawLinks, rawTools] = await Promise.all([
      api.selectAll(
        'skills?select=id,name,slug,description,status,metadata,category_id,current_version_id&status=in.(active,deprecated)&order=name.asc'
      ),
      api.selectAll('skill_categories?select=id,name'),
      api.selectAll('skill_versions?select=id,version'),
      api.selectAll('skill_tool_links?select=skill_id,tool_id,is_required'),
      api.selectAll('skill_tools?select=id,slug,name,tool_type'),
    ]);

    if (rawSkills.ok) {
      const catById = new Map((rawCats.ok ? rawCats.rows : []).map((c) => [String(c.id), String(c.name || '')]));
      const verById = new Map((rawVers.ok ? rawVers.rows : []).map((v) => [String(v.id), String(v.version || '')]));
      const toolById = new Map((rawTools.ok ? rawTools.rows : []).map((t) => [String(t.id), t]));
      const toolsBySkill = new Map<string, Array<Record<string, unknown>>>();

      if (rawLinks.ok) {
        for (const link of rawLinks.rows) {
          const tool = toolById.get(String(link.tool_id));
          if (!tool) continue;
          const skillId = String(link.skill_id);
          const list = toolsBySkill.get(skillId) ?? [];
          list.push({
            slug: tool.slug,
            name: tool.name,
            type: tool.tool_type,
            required: link.is_required !== false,
          });
          toolsBySkill.set(skillId, list);
        }
        for (const list of toolsBySkill.values()) {
          list.sort((a, b) => {
            const reqDiff = Number(b.required !== false) - Number(a.required !== false);
            if (reqDiff !== 0) return reqDiff;
            return String(a.slug || '').localeCompare(String(b.slug || ''));
          });
        }
      }

      skillsRes = {
        ok: true,
        rows: rawSkills.rows.map((k) => ({
          ...k,
          category_name: k.category_id ? catById.get(String(k.category_id)) || 'Uncategorized' : 'Uncategorized',
          version: k.current_version_id ? verById.get(String(k.current_version_id)) || '1.0.0' : '1.0.0',
          tools: toolsBySkill.get(String(k.id)) ?? [],
        })),
      };
    } else {
      skillsRes = rawSkills;
      const rpc = await api.callRpc('atax_mcp_skills_catalog_v1');
      catalogRpc = rpc.ok ? { ok: true, rows: [{ catalog: rpc.rows[0]?.value }] } : rpc;
    }

    if (skillsRes.ok) {
      const skills: SkillRecord[] = skillsRes.rows.map((r) => {
        const meta = asRecord(r.metadata);
        const slug = String(r.slug || '');
        const path = typeof meta.path === 'string' && meta.path
          ? meta.path
          : `skills/${slug}/SKILL.md`;
        const tools = asArray(r.tools).map((t) => {
          const tr = asRecord(t);
          return {
            slug: String(tr.slug || ''),
            name: tr.name ? String(tr.name) : undefined,
            type: String(tr.type || 'other'),
            required: tr.required !== false,
          };
        });

        return {
          id: Number(r.id),
          name: String(r.name || ''),
          slug,
          path,
          description: r.description ? String(r.description) : undefined,
          category: String(r.category_name || 'Uncategorized'),
          version: String(r.version || '1.0.0'),
          status: String(r.status || 'active'),
          tools,
        };
      });

      const categories = Array.from(new Set(skills.map((s) => s.category))).sort();
      return { skills, categories, fetchedAt };
    }

    const rpcRes = catalogRpc ?? { ok: false as const, error: 'Unavailable' };
    if (rpcRes.ok) {
      const raw = asArray(rpcRes.rows[0]?.catalog).map(asRecord);
      const skills: SkillRecord[] = raw.map((r) => {
        const slug = String(r.slug || '');
        return {
          id: Number(r.id || 0),
          name: String(r.name || ''),
          slug,
          path: `skills/${slug}/SKILL.md`,
          description: r.description ? String(r.description) : undefined,
          category: 'Canonical',
          version: 'published',
          status: String(r.status || 'active'),
          tools: [],
        };
      });
      const categories = Array.from(new Set(skills.map((s) => s.category))).sort();
      return { skills, categories, fetchedAt };
    }

    throw new Error(skillsRes.error || 'Unable to read skills catalog from Supabase.');
  }

  async function getCapabilitiesCatalog(): Promise<CapabilitiesSubstrateResponse> {
    const api = resolveApi();
    const fetchedAt = new Date().toISOString();

    const [
      capsRes,
      capSkillsRes,
      skillsRes,
      skillVersionsRes,
      skillAssetsRes,
      endpointsRes,
      serversRes,
      toolsRes,
      exportsRes,
      capServicesRes,
      serviceAccountLinksRes,
      capScriptsRes,
      capReposRes,
      repoOpsRes,
    ] = await Promise.all([
      api.selectAll('capabilities?select=id,slug,name,description,status,metadata&order=name.asc'),
      api.selectAll('capability_skills?select=capability_id,skill_id,role,priority&order=priority.desc'),
      api.selectAll('skills?select=id,slug,name,description,status,current_version_id,metadata&status=in.(active,deprecated)'),
      api.selectAll('skill_versions?select=id,skill_id,instructions,manifest'),
      api.selectAll('skill_assets?select=id,skill_id,path,asset_type,executable,mode,metadata'),
      api.selectAll(
        'capability_endpoints?select=id,capability_id,slug,name,description,method,url_template,input_schema,output_schema,auth_reference,side_effect,idempotent,mcp_exposed,confirmation_required&order=name.asc'
      ),
      api.selectAll(
        'capability_mcp_servers?select=id,capability_id,slug,name,description,server_uri,transport,auth_reference,status&order=name.asc'
      ),
      api.selectAll('capability_mcp_tools?select=mcp_server_id,tool_name,description,input_schema&order=tool_name.asc'),
      api.selectAll(
        'capability_mcp_exports?select=id,capability_id,slug,name,description,transport,enabled&order=name.asc'
      ),
      api.selectAll(
        'capability_services?select=id,capability_id,slug,name,service_type,description,provider,transport,base_uri,auth_reference,status,metadata&order=name.asc'
      ),
      api.selectAll('service_account_links?select=service_id,provider,alias,account_id,priority,enabled'),
      api.selectAll(
        'capability_scripts?select=id,capability_id,slug,name,description,language,runtime,runtime_version,dependencies,target_environments,entrypoint,input_schema,output_schema,status,metadata&order=name.asc'
      ),
      api.selectAll(
        'capability_repositories?select=id,capability_id,slug,name,origin_url,default_branch,source_asset_ref,source_asset_sha256,revision,sync_status,target_environments,status,metadata&order=name.asc'
      ),
      api.selectAll(
        'repository_operations?select=id,repository_id,slug,name,description,entrypoint,runtime,target_environments,side_effect,idempotent&order=name.asc'
      ),
    ]);

    let effectiveCapsRows = capsRes.ok ? capsRes.rows : [];
    let fallbackSkillRows: Array<Record<string, unknown>> = [];
    if (!capsRes.ok && !skillsRes.ok) {
      const rpc = await api.callRpc('atax_mcp_skills_catalog_v1');
      if (rpc.ok) {
        fallbackSkillRows = asArray(rpc.rows[0]?.catalog).map(asRecord);
      } else {
        throw new Error(capsRes.error || 'Unable to read capabilities registry from Supabase.');
      }
    }

    const versionById = new Map<string, { instructions?: string; manifest?: Record<string, unknown> }>();
    if (skillVersionsRes.ok) {
      for (const v of skillVersionsRes.rows) {
        versionById.set(String(v.id), {
          instructions: typeof v.instructions === 'string' ? v.instructions : undefined,
          manifest: asRecord(v.manifest),
        });
      }
    }

    const assetsBySkillId = new Map<number, CapabilityScriptRecord[]>();
    if (skillAssetsRes.ok) {
      for (const asset of skillAssetsRes.rows) {
        const skillId = Number(asset.skill_id);
        if (!Number.isFinite(skillId)) continue;
        const assetType = String(asset.asset_type || 'code');
        const path = String(asset.path || '');
        if (!path) continue;
        if (assetType === 'instruction' && asset.executable !== true) continue;
        const assetMeta = asRecord(asset.metadata);
        const inputs = formatContractKeys(assetMeta.inputs || assetMeta.input_schema || assetMeta.parameters);
        const outputs = formatContractKeys(assetMeta.outputs || assetMeta.output_schema);
        const targetEnvs = asArray(assetMeta.target_environments || assetMeta.targetEnvironments)
          .map((e) => String(e))
          .filter(Boolean);
        const deps = asArray(assetMeta.dependencies).map((d) => String(d)).filter(Boolean);
        const list = assetsBySkillId.get(skillId) ?? [];
        list.push({
          id: String(asset.id || `${skillId}:${path}`),
          skillId,
          name: path.split('/').pop() || path,
          path,
          assetType,
          executable: asset.executable === true,
          mode: typeof asset.mode === 'string' ? asset.mode : null,
          language: typeof assetMeta.language === 'string' ? assetMeta.language : null,
          runtime: typeof assetMeta.runtime === 'string' ? assetMeta.runtime : null,
          runtimeVersion: typeof assetMeta.runtime_version === 'string' ? assetMeta.runtime_version : null,
          dependencies: deps.length > 0 ? deps : undefined,
          targetEnvironments: targetEnvs.length > 0 ? targetEnvs : undefined,
          inputs: inputs.length > 0 ? inputs : ['input'],
          outputs: outputs.length > 0 ? outputs : ['output'],
          description: typeof assetMeta.description === 'string' ? assetMeta.description : undefined,
        });
        assetsBySkillId.set(skillId, list);
      }
    }

    const skillById = new Map<
      number,
      {
        id: number;
        slug: string;
        name: string;
        description: string;
        instructions?: string;
        status: string;
        repos: CapabilityRepoRecord[];
      }
    >();
    if (skillsRes.ok) {
      for (const s of skillsRes.rows) {
        const sid = Number(s.id);
        const ver = s.current_version_id ? versionById.get(String(s.current_version_id)) : undefined;
        const meta = asRecord(s.metadata);
        const manifestSrc = asRecord(ver?.manifest?.source);
        const repoSet = new Map<string, CapabilityRepoRecord>();
        const addRepo = (repoVal: unknown, role = 'source') => {
          if (typeof repoVal === 'string' && repoVal.trim()) {
            const key = repoVal.trim();
            if (!repoSet.has(key)) repoSet.set(key, { repository: key, role });
          } else if (repoVal && typeof repoVal === 'object') {
            const r = asRecord(repoVal);
            const repoName = typeof r.repository === 'string' ? r.repository.trim() : '';
            if (repoName && !repoSet.has(repoName)) {
              repoSet.set(repoName, {
                repository: repoName,
                branch: typeof r.branch === 'string' ? r.branch : undefined,
                path: typeof r.path === 'string' ? r.path : undefined,
                role: typeof r.role === 'string' ? r.role : role,
              });
            }
          }
        };
        addRepo(manifestSrc.repository, 'skill-source');
        addRepo(meta.repository, 'skill-source');
        for (const r of asArray(meta.repos)) addRepo(r, 'skill-source');

        skillById.set(sid, {
          id: sid,
          slug: String(s.slug || ''),
          name: String(s.name || s.slug || ''),
          description: String(s.description || ''),
          instructions: ver?.instructions,
          status: String(s.status || 'active'),
          repos: Array.from(repoSet.values()),
        });
      }
    } else if (fallbackSkillRows.length > 0) {
      for (const s of fallbackSkillRows) {
        const sid = Number(s.id || 0);
        const slug = String(s.slug || '');
        if (!slug) continue;
        skillById.set(sid || skillById.size + 1, {
          id: sid || skillById.size + 1,
          slug,
          name: String(s.name || slug),
          description: String(s.description || ''),
          instructions: typeof s.instructions === 'string' ? s.instructions : undefined,
          status: String(s.status || 'active'),
          repos: [],
        });
      }
    }

    const attachedSkillIds = new Set<number>();
    const skillsByCap = new Map<string, CapabilitySkillAttachment[]>();
    if (capSkillsRes.ok) {
      for (const cs of capSkillsRes.rows) {
        const capId = String(cs.capability_id || '');
        const skillId = Number(cs.skill_id);
        if (!capId || !Number.isFinite(skillId)) continue;
        attachedSkillIds.add(skillId);
        const skillMeta = skillById.get(skillId);
        const list = skillsByCap.get(capId) ?? [];
        list.push({
          skillId,
          slug: skillMeta?.slug || `skill-${skillId}`,
          name: skillMeta?.name || `Skill #${skillId}`,
          role: String(cs.role || 'supporting'),
          priority: Number(cs.priority ?? 0),
          description: skillMeta?.description || undefined,
          instructions: skillMeta?.instructions,
        });
        skillsByCap.set(capId, list);
      }
    }

    const endpointsByCap = new Map<string, CapabilityEndpointRecord[]>();
    if (endpointsRes.ok) {
      for (const ep of endpointsRes.rows) {
        const capId = String(ep.capability_id || '');
        if (!capId) continue;
        const list = endpointsByCap.get(capId) ?? [];
        list.push({
          id: String(ep.id || ''),
          slug: String(ep.slug || ''),
          name: String(ep.name || ep.slug || ''),
          description: String(ep.description || ''),
          method: String(ep.method || 'GET').toUpperCase(),
          urlTemplate: String(ep.url_template || ''),
          inputSchema: asRecord(ep.input_schema),
          outputSchema: asRecord(ep.output_schema),
          authReference: typeof ep.auth_reference === 'string' && ep.auth_reference.trim() ? ep.auth_reference.trim() : null,
          sideEffect: String(ep.side_effect || 'read'),
          idempotent: ep.idempotent === true,
          mcpExposed: ep.mcp_exposed === true,
          confirmationRequired: ep.confirmation_required === true,
        });
        endpointsByCap.set(capId, list);
      }
    }

    const toolsByServer = new Map<string, CapabilityMcpToolRecord[]>();
    if (toolsRes.ok) {
      for (const t of toolsRes.rows) {
        const sid = String(t.mcp_server_id || '');
        if (!sid) continue;
        const list = toolsByServer.get(sid) ?? [];
        list.push({
          toolName: String(t.tool_name || ''),
          description: String(t.description || ''),
          inputSchema: asRecord(t.input_schema),
        });
        toolsByServer.set(sid, list);
      }
    }

    const serversByCap = new Map<string, CapabilityMcpServerRecord[]>();
    if (serversRes.ok) {
      for (const srv of serversRes.rows) {
        const capId = String(srv.capability_id || '');
        const srvId = String(srv.id || '');
        if (!capId || !srvId) continue;
        const list = serversByCap.get(capId) ?? [];
        list.push({
          id: srvId,
          slug: String(srv.slug || ''),
          name: String(srv.name || srv.slug || ''),
          description: String(srv.description || ''),
          serverUri: String(srv.server_uri || ''),
          transport: String(srv.transport || 'streamable-http'),
          authReference: typeof srv.auth_reference === 'string' && srv.auth_reference.trim() ? srv.auth_reference.trim() : null,
          status: String(srv.status || 'active'),
          tools: toolsByServer.get(srvId) ?? [],
        });
        serversByCap.set(capId, list);
      }
    }

    const exportsByCap = new Map<string, CapabilityMcpExportRecord[]>();
    if (exportsRes.ok) {
      for (const ex of exportsRes.rows) {
        const capId = String(ex.capability_id || '');
        if (!capId) continue;
        const list = exportsByCap.get(capId) ?? [];
        list.push({
          id: String(ex.id || ''),
          slug: String(ex.slug || ''),
          name: String(ex.name || ex.slug || ''),
          description: String(ex.description || ''),
          transport: String(ex.transport || 'streamable-http'),
          enabled: ex.enabled !== false,
        });
        exportsByCap.set(capId, list);
      }
    }

    const accountLinksByService = new Map<string, CapabilityServiceAccountLink[]>();
    if (serviceAccountLinksRes.ok) {
      for (const link of serviceAccountLinksRes.rows) {
        const sid = String(link.service_id || '');
        if (!sid) continue;
        const list = accountLinksByService.get(sid) ?? [];
        list.push({
          provider: String(link.provider || ''),
          alias: String(link.alias || ''),
          accountId: typeof link.account_id === 'string' ? link.account_id : null,
          enabled: link.enabled !== false,
          priority: Number(link.priority ?? 100),
        });
        accountLinksByService.set(sid, list);
      }
    }

    const servicesByCap = new Map<string, CapabilityServiceRecord[]>();
    if (capServicesRes.ok) {
      for (const svc of capServicesRes.rows) {
        const capId = String(svc.capability_id || '');
        const svcId = String(svc.id || '');
        if (!capId || !svcId) continue;
        const serviceType = svc.service_type === 'mcp' ? 'mcp' : 'api';
        const list = servicesByCap.get(capId) ?? [];
        list.push({
          id: svcId,
          slug: String(svc.slug || ''),
          name: String(svc.name || svc.slug || ''),
          serviceType,
          description: String(svc.description || ''),
          provider: typeof svc.provider === 'string' ? svc.provider : null,
          transport: typeof svc.transport === 'string' ? svc.transport : null,
          baseUri: typeof svc.base_uri === 'string' ? svc.base_uri : null,
          authReference: typeof svc.auth_reference === 'string' && svc.auth_reference.trim()
            ? svc.auth_reference.trim()
            : null,
          status: String(svc.status || 'active'),
          sourceKind: 'capability_services',
          linkedAccounts: accountLinksByService.get(svcId) ?? [],
        });
        servicesByCap.set(capId, list);
      }
    }

    const scriptsByCap = new Map<string, CapabilityScriptRecord[]>();
    if (capScriptsRes.ok) {
      for (const sc of capScriptsRes.rows) {
        const capId = String(sc.capability_id || '');
        if (!capId) continue;
        const inputs = formatContractKeys(sc.input_schema);
        const outputs = formatContractKeys(sc.output_schema);
        const targetEnvs = asArray(sc.target_environments).map((e) => String(e)).filter(Boolean);
        const deps = asArray(sc.dependencies).map((d) => String(d)).filter(Boolean);
        const entrypoint = typeof sc.entrypoint === 'string' && sc.entrypoint ? sc.entrypoint : String(sc.slug || '');
        const list = scriptsByCap.get(capId) ?? [];
        list.push({
          id: String(sc.id || sc.slug || ''),
          name: String(sc.name || sc.slug || ''),
          path: entrypoint,
          assetType: 'script',
          executable: sc.status !== 'disabled',
          language: typeof sc.language === 'string' ? sc.language : null,
          runtime: typeof sc.runtime === 'string' ? sc.runtime : null,
          runtimeVersion: typeof sc.runtime_version === 'string' ? sc.runtime_version : null,
          dependencies: deps.length > 0 ? deps : undefined,
          targetEnvironments: targetEnvs.length > 0 ? targetEnvs : undefined,
          inputs: inputs.length > 0 ? inputs : ['input'],
          outputs: outputs.length > 0 ? outputs : ['output'],
          description: typeof sc.description === 'string' ? sc.description : undefined,
        });
        scriptsByCap.set(capId, list);
      }
    }

    const opsByRepoId = new Map<string, CapabilityRepoOperationRecord[]>();
    if (repoOpsRes.ok) {
      for (const op of repoOpsRes.rows) {
        const repoId = String(op.repository_id || '');
        if (!repoId) continue;
        const list = opsByRepoId.get(repoId) ?? [];
        list.push({
          id: String(op.id || op.slug || ''),
          slug: String(op.slug || ''),
          name: String(op.name || op.slug || ''),
          description: typeof op.description === 'string' ? op.description : undefined,
          entrypoint: typeof op.entrypoint === 'string' ? op.entrypoint : null,
          runtime: typeof op.runtime === 'string' ? op.runtime : null,
          targetEnvironments: asArray(op.target_environments).map((e) => String(e)).filter(Boolean),
          sideEffect: typeof op.side_effect === 'string' ? op.side_effect : undefined,
          idempotent: op.idempotent === true,
        });
        opsByRepoId.set(repoId, list);
      }
    }

    const reposByCap = new Map<string, CapabilityRepoRecord[]>();
    if (capReposRes.ok) {
      for (const repo of capReposRes.rows) {
        const capId = String(repo.capability_id || '');
        const repoId = String(repo.id || '');
        if (!capId || !repoId) continue;
        const originUrl = typeof repo.origin_url === 'string' ? repo.origin_url : null;
        const list = reposByCap.get(capId) ?? [];
        list.push({
          id: repoId,
          slug: typeof repo.slug === 'string' ? repo.slug : undefined,
          name: typeof repo.name === 'string' ? repo.name : undefined,
          repository: originUrl || String(repo.name || repo.slug || ''),
          originUrl,
          branch: typeof repo.default_branch === 'string' ? repo.default_branch : undefined,
          role: 'registered-repository',
          sourceAssetRef: typeof repo.source_asset_ref === 'string' ? repo.source_asset_ref : null,
          sourceAssetSha256: typeof repo.source_asset_sha256 === 'string' ? repo.source_asset_sha256 : null,
          revision: typeof repo.revision === 'string' ? repo.revision : null,
          syncStatus: typeof repo.sync_status === 'string' ? repo.sync_status : null,
          targetEnvironments: asArray(repo.target_environments).map((e) => String(e)).filter(Boolean),
          operations: opsByRepoId.get(repoId) ?? [],
        });
        reposByCap.set(capId, list);
      }
    }

    const capabilities: CapabilityRecord[] = effectiveCapsRows.map((cap) => {
      const id = String(cap.id || '');
      const slug = String(cap.slug || '');
      const name = String(cap.name || slug || '');
      const meta = asRecord(cap.metadata);
      const attachedSkills = skillsByCap.get(id) ?? [];
      const endpoints = endpointsByCap.get(id) ?? [];
      const mcpServers = serversByCap.get(id) ?? [];
      const mcpExports = exportsByCap.get(id) ?? [];

      const serviceMap = new Map<string, CapabilityServiceRecord>();
      for (const svc of servicesByCap.get(id) ?? []) {
        serviceMap.set(`${svc.serviceType}:${svc.slug}`, svc);
      }
      if (endpoints.length > 0 && !Array.from(serviceMap.values()).some((s) => s.serviceType === 'api')) {
        serviceMap.set(`api:${slug}-api`, {
          id: `${id}:api`,
          slug: `${slug}-api`,
          name: `${name} API`,
          serviceType: 'api',
          description: `${endpoints.length} HTTP endpoint(s)`,
          authReference: endpoints.find((e) => e.authReference)?.authReference ?? null,
          status: 'active',
          sourceKind: 'capability_endpoints',
          operationsCount: endpoints.length,
          linkedAccounts: [],
        });
      }
      for (const srv of mcpServers) {
        if (!serviceMap.has(`mcp:${srv.slug}`)) {
          serviceMap.set(`mcp:${srv.slug}`, {
            id: srv.id,
            slug: srv.slug,
            name: srv.name,
            serviceType: 'mcp',
            description: srv.description,
            transport: srv.transport,
            baseUri: srv.serverUri,
            authReference: srv.authReference,
            status: srv.status,
            sourceKind: 'capability_mcp_servers',
            operationsCount: srv.tools.length,
            linkedAccounts: [],
          });
        }
      }

      const scriptMap = new Map<string, CapabilityScriptRecord>();
      for (const sc of scriptsByCap.get(id) ?? []) {
        scriptMap.set(sc.id, sc);
      }
      for (const sk of attachedSkills) {
        for (const asset of assetsBySkillId.get(sk.skillId) ?? []) {
          scriptMap.set(`${sk.skillId}:${asset.path}`, { ...asset, skillSlug: sk.slug });
        }
      }
      for (const rawScript of asArray(meta.scripts)) {
        const sr = asRecord(rawScript);
        const path = String(sr.path || sr.name || '');
        if (!path) continue;
        const sid = String(sr.id || `meta:${path}`);
        if (!scriptMap.has(sid)) {
          scriptMap.set(sid, {
            id: sid,
            name: String(sr.name || path.split('/').pop() || path),
            path,
            assetType: String(sr.assetType || sr.asset_type || 'script'),
            executable: sr.executable !== false,
            mode: typeof sr.mode === 'string' ? sr.mode : null,
            language: typeof sr.language === 'string' ? sr.language : null,
            runtime: typeof sr.runtime === 'string' ? sr.runtime : null,
            runtimeVersion: typeof sr.runtime_version === 'string' ? sr.runtime_version : null,
            dependencies: asArray(sr.dependencies).map((d) => String(d)).filter(Boolean),
            targetEnvironments: asArray(sr.target_environments || sr.targetEnvironments).map((e) => String(e)).filter(Boolean),
            inputs: formatContractKeys(sr.inputs),
            outputs: formatContractKeys(sr.outputs),
            description: typeof sr.description === 'string' ? sr.description : undefined,
          });
        }
      }

      const repoMap = new Map<string, CapabilityRepoRecord>();
      for (const r of reposByCap.get(id) ?? []) {
        repoMap.set(r.repository, r);
      }
      const pushRepo = (entry: unknown, defaultRole = 'associated') => {
        if (typeof entry === 'string' && entry.trim()) {
          const k = entry.trim();
          if (!repoMap.has(k)) repoMap.set(k, { repository: k, role: defaultRole });
        } else if (entry && typeof entry === 'object') {
          const r = asRecord(entry);
          const repoName = String(r.repository || r.repo || '').trim();
          if (repoName && !repoMap.has(repoName)) {
            repoMap.set(repoName, {
              repository: repoName,
              branch: typeof r.branch === 'string' ? r.branch : undefined,
              path: typeof r.path === 'string' ? r.path : undefined,
              role: typeof r.role === 'string' ? r.role : defaultRole,
            });
          }
        }
      };
      pushRepo(meta.repository);
      pushRepo(meta.repo);
      for (const r of asArray(meta.repos)) pushRepo(r);
      for (const r of asArray(meta.repositories)) pushRepo(r);
      for (const sk of attachedSkills) {
        for (const r of skillById.get(sk.skillId)?.repos ?? []) {
          pushRepo(r, r.role || 'skill-source');
        }
      }

      return {
        id,
        slug,
        name,
        description: String(cap.description || ''),
        status: String(cap.status || 'active'),
        isSkillBacked: false,
        skills: attachedSkills,
        services: Array.from(serviceMap.values()),
        scripts: Array.from(scriptMap.values()),
        repos: Array.from(repoMap.values()),
        endpoints,
        mcpServers,
        mcpExports,
      };
    });

    // Unify standalone skills (not yet linked via capability_skills) so every skill/script/repo is a Capability
    for (const sk of skillById.values()) {
      if (attachedSkillIds.has(sk.id)) continue;
      const scripts = (assetsBySkillId.get(sk.id) ?? []).map((a) => ({
        ...a,
        skillSlug: sk.slug,
      }));
      capabilities.push({
        id: `skill-cap:${sk.id}`,
        slug: sk.slug,
        name: sk.name,
        description: sk.description,
        status: sk.status,
        isSkillBacked: true,
        skills: [
          {
            skillId: sk.id,
            slug: sk.slug,
            name: sk.name,
            role: 'primary',
            priority: 100,
            description: sk.description || undefined,
            instructions: sk.instructions,
          },
        ],
        services: [],
        scripts,
        repos: sk.repos,
        endpoints: [],
        mcpServers: [],
        mcpExports: [],
      });
    }

    capabilities.sort((a, b) => a.name.localeCompare(b.name));
    return { capabilities, fetchedAt };
  }

  async function getTaskWorkspace(taskId: string): Promise<TaskGraphNodeData> {
    const normalizedId = String(taskId || '').trim();
    if (!normalizedId) {
      throw new Error('Task ID is required.');
    }
    const graph = await getVisionsGoalsGraph();
    const found = graph.tasks.find((t) => t.id === normalizedId || t.readableKey === normalizedId);
    if (!found) {
      throw new Error(`Task not found: ${normalizedId}`);
    }

    const api = resolveApi();
    let perTaskEvents = await api.selectAll(
      `task_events?task_id=eq.${encodeURIComponent(found.id)}&select=*&order=occurred_at.desc&limit=5000`
    );
    if (!perTaskEvents.ok) {
      perTaskEvents = await api.selectAll(
        `task_events?task_id=eq.${encodeURIComponent(found.id)}&select=*&limit=5000`
      );
    }
    if (perTaskEvents.ok && perTaskEvents.rows.length > 0) {
      const taskRowRes = await api.selectAll(
        `tasks?id=eq.${encodeURIComponent(found.id)}&select=id,claimed_by_agent_id,claimed_by_human_subject,heartbeat_context&limit=1`
      );
      const taskRow = taskRowRes.ok ? taskRowRes.rows[0] : undefined;
      found.execution = projectTaskExecution({
        taskId: found.id,
        status: found.status,
        executionActorType: found.executionActorType,
        leaseState: found.occupancy.leaseState,
        claimedByAgentId:
          typeof taskRow?.claimed_by_agent_id === 'string'
            ? taskRow.claimed_by_agent_id
            : found.occupancy.agentDisplayLabel,
        claimedByHumanSubject:
          typeof taskRow?.claimed_by_human_subject === 'string'
            ? taskRow.claimed_by_human_subject
            : null,
        blocker: found.occupancy.blocker,
        heartbeatAt: found.occupancy.heartbeatAt,
        currentStep: found.occupancy.currentStep,
        heartbeatContext: taskRow ? asRecord(taskRow.heartbeat_context) : null,
        toolsAvailable: found.toolsAvailable,
        events: perTaskEvents.rows,
      });
    }

    return found;
  }

  async function getActiveWorkers(): Promise<ActiveWorkersSubstrateResponse> {
    const api = resolveApi();
    const fetchedAt = new Date().toISOString();
    const staleThresholdSeconds = 90;
    const nowMs = Date.now();

    const [workersRes, triggersRes] = await Promise.all([
      api.selectAll(
        'atax_workers?select=worker_id,app_url,status,registered_at,last_heartbeat_at,last_used_at,active_invocations,invocation_count,metadata&order=active_invocations.desc,last_heartbeat_at.desc'
      ),
      api.selectAll(
        'atax_work_triggers?select=trigger_id,trigger_type,status,priority,target_worker_id,claimed_worker_id,work_socket_type,work_socket_id,attempt_count,created_at,completed_at&order=created_at.desc&limit=50'
      ),
    ]);

    if (!workersRes.ok) {
      throw new Error(workersRes.error || 'Unable to read active workers from Supabase.');
    }

    const workers: ActiveWorkerFleetRecord[] = workersRes.rows.map((row) => {
      const lastHeartbeatAt = String(row.last_heartbeat_at || '');
      const hbMs = Date.parse(lastHeartbeatAt);
      const heartbeatAgeSeconds = Number.isFinite(hbMs)
        ? Math.max(0, Math.round((nowMs - hbMs) / 1000))
        : null;
      const rawStatus = String(row.status || 'stale');
      const isFresh = heartbeatAgeSeconds !== null && heartbeatAgeSeconds < staleThresholdSeconds;
      const status = rawStatus === 'active' && !isFresh ? 'stale' : rawStatus;
      return {
        workerId: String(row.worker_id || ''),
        appUrl: String(row.app_url || ''),
        status,
        eligible: status === 'active' && isFresh,
        registeredAt: String(row.registered_at || ''),
        lastHeartbeatAt,
        heartbeatAgeSeconds,
        lastUsedAt: typeof row.last_used_at === 'string' ? row.last_used_at : null,
        activeInvocations: Number(row.active_invocations || 0),
        invocationCount: Number(row.invocation_count || 0),
        metadata: asRecord(row.metadata),
      };
    });

    const recentTriggers: ActiveWorkTriggerSummary[] = triggersRes.ok
      ? triggersRes.rows.map((t) => ({
          triggerId: String(t.trigger_id || ''),
          triggerType: String(t.trigger_type || 'inference.execute'),
          status: String(t.status || 'queued'),
          priority: Number(t.priority || 0),
          targetWorkerId: t.target_worker_id ? String(t.target_worker_id) : null,
          claimedWorkerId: t.claimed_worker_id ? String(t.claimed_worker_id) : null,
          workSocketType: t.work_socket_type ? String(t.work_socket_type) : null,
          workSocketId: t.work_socket_id ? String(t.work_socket_id) : null,
          attemptCount: Number(t.attempt_count || 0),
          createdAt: String(t.created_at || ''),
          completedAt: typeof t.completed_at === 'string' ? t.completed_at : null,
        }))
      : [];

    return { workers, recentTriggers, staleThresholdSeconds, fetchedAt };
  }

  async function getIntelligenceRouterModels(): Promise<IntelligenceModelsSubstrateResponse> {
    const api = resolveApi();
    const fetchedAt = new Date().toISOString();

    const [modelsRes, capRes] = await Promise.all([
      api.selectAll(
        'atax_intelligence_models?select=model_id,provider_id,display_name,canonical_model_id,domain_tags,dimensions,intelligence_score,capabilities,confidence,score_version,enabled,updated_at&order=display_name.asc,model_id.asc'
      ),
      api.selectAll(
        'atax_inference_capacity?select=provider_id,account_alias,model_id,quota_total,reserved_calls,completed_calls,observed_remaining_calls,safety_fraction,enabled,reset_at'
      ),
    ]);

    if (!modelsRes.ok) {
      throw new Error(modelsRes.error || 'Unable to read intelligence models from Supabase.');
    }

    const capByModel = new Map<
      string,
      { accounts: Set<string>; safeQuota: number; remaining: number; completed: number; reserved: number }
    >();
    if (capRes.ok) {
      for (const c of capRes.rows) {
        if (c.enabled === false) continue;
        const modelId = String(c.model_id || '');
        if (!modelId) continue;
        const cur = capByModel.get(modelId) ?? {
          accounts: new Set<string>(),
          safeQuota: 0,
          remaining: 0,
          completed: 0,
          reserved: 0,
        };
        cur.accounts.add(`${String(c.provider_id || '')}:${String(c.account_alias || '')}`);
        const quotaTotal = Number(c.quota_total || 0);
        const safetyFraction = Number(c.safety_fraction ?? 0.7);
        const reserved = Number(c.reserved_calls || 0);
        const completed = Number(c.completed_calls || 0);
        const safeQuota = Math.floor(quotaTotal * safetyFraction);
        const remaining =
          c.observed_remaining_calls !== null && c.observed_remaining_calls !== undefined
            ? Math.max(
                0,
                Math.min(
                  Number(c.observed_remaining_calls) - reserved - Math.max(0, quotaTotal - safeQuota),
                  safeQuota - reserved - completed
                )
              )
            : Math.max(0, safeQuota - reserved - completed);
        cur.safeQuota += safeQuota;
        cur.remaining += remaining;
        cur.completed += completed;
        cur.reserved += reserved;
        capByModel.set(modelId, cur);
      }
    }

    const models: IntelligenceRouterModelRecord[] = modelsRes.rows.map((m) => {
      const modelId = String(m.model_id || '');
      const cap = capByModel.get(modelId);
      const rawDims = asRecord(m.dimensions);
      const dimensions: Record<string, number> = {};
      for (const [k, v] of Object.entries(rawDims)) {
        if (typeof v === 'number' && Number.isFinite(v)) dimensions[k] = v;
      }
      return {
        modelId,
        providerId: String(m.provider_id || ''),
        displayName: String(m.display_name || modelId),
        intelligenceScore: Number(m.intelligence_score ?? 0),
        dimensions,
        domainTags: asArray(m.domain_tags).map(String).map((v) => v.trim().toLowerCase()).filter(Boolean),
        canonicalModelId: typeof m.canonical_model_id === 'string' && m.canonical_model_id ? m.canonical_model_id : modelId,
        canonicalDisplayName: String(m.display_name || modelId).replace(/\\s+on\\s+(Groq|Cerebras|Google|Together|NVIDIA|OpenRouter|HuggingFace|Anthropic|OpenAI|xAI)$/i, ''),
        providerVariants: [String(m.provider_id || '')],
        scored: Object.values(dimensions).some((v) => v > 0),
        capabilities: asArray(m.capabilities).map(String),
        confidence: Number(m.confidence ?? 0.5),
        scoreVersion: String(m.score_version || 'v2-provider-calibration'),
        enabled: m.enabled !== false,
        updatedAt: typeof m.updated_at === 'string' ? m.updated_at : null,
        accountCount: cap ? cap.accounts.size : 0,
        totalSafeQuota: cap ? cap.safeQuota : 0,
        remainingSafeCalls: cap ? cap.remaining : 0,
        completedCalls: cap ? cap.completed : 0,
        reservedCalls: cap ? cap.reserved : 0,
      };
    });

    return { models, fetchedAt };
  }

  async function updateModelIntelligenceScore(
    modelId: string,
    intelligenceScore: number,
    enabled?: boolean
  ): Promise<Record<string, unknown>> {
    const normalizedId = String(modelId || '').trim();
    if (!normalizedId) throw new Error('modelId is required.');
    if (!Number.isFinite(intelligenceScore) || intelligenceScore < 0 || intelligenceScore > 100) {
      throw new Error('intelligenceScore must be a number between 0 and 100.');
    }
    const res = await resolveApi().callRpc('atax_intelligence_model_score_update_v1', {
      model_id_in: normalizedId,
      intelligence_score_in: Math.round(intelligenceScore * 100) / 100,
      enabled_in: typeof enabled === 'boolean' ? enabled : null,
    });
    if (!res.ok) {
      throw new Error(res.error || 'Unable to update model intelligence score.');
    }
    return asRecord(res.rows[0]?.value);
  }

  return {
    getSystemsGraph,
    getVisionsGoalsGraph,
    getTaskWorkspace,
    getWorkSockets,
    getWorkSocketSuitability,
    getSkillsCatalog,
    getCapabilitiesCatalog,
    getActiveWorkers,
    getIntelligenceRouterModels,
    updateModelIntelligenceScore,
    updateModelIntelligenceProfile,
    updateWorkIntelligence,
  };
}
