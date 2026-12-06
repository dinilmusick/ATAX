/**
 * server/domainSpaceService.ts
 * Server & Cloudflare Worker service for ATAX Unified Domain Space & 3D Graph.
 *
 * Exposes a single Web-standard dispatcher `dispatchDomainSpaceRequest(request, env, fetcher)`
 * shared by Express (server.ts) and Cloudflare Workers (worker-dashboard.ts):
 * - GET  /api/domain-space/tags
 * - POST /api/domain-space/entity-tags
 * - POST /api/domain-space/search
 * - POST /api/domain-space/similarity
 * - POST /api/domain-space/visions/autocomplete-capabilities
 * - POST /api/domain-space/visions/auto-groups
 */

import { inspectSupabaseConnection, sanitizeVaultMessage } from './supabaseVault.ts';
import { createSubstrateService } from './supabaseSubstrate.ts';
import {
  hydrateVisualStateFromSupabase,
  persistVisualStateToSupabase,
} from './visualStateSync.ts';
import {
  getVisualState,
  mergeCapabilitiesWithStore,
  setVisualState,
} from '../tools/atax-mcp/visual-store.mjs';
import {
  DOMAIN_ENTITY_TYPES,
  DOMAIN_SPACE_PROJECTION_VERSION,
  canonicalizeDomainTag,
  computeAutoVisionGroups,
  computeVisionSimilarity,
  deriveCapabilityDomainTags,
  formatDomainTagLabel,
  mergeEntityDomainTags,
  normalizeTagEntries,
  projectDomainTagsTo3D,
  resolveVisionTagEntries,
  searchDomainSpace,
  suggestCapabilitiesForVision,
  type SearchableDomainEntity,
} from '../src/utils/domainSpace';
import type {
  CapabilityRecord,
  DomainEntityType,
  DomainTagProvenance,
  EntityDomainTagEntry,
  GroupingBoxItem,
  VisionGraphNodeData,
  VisionSimilarityWeights,
} from '../src/types/substrate';

export interface DomainSpaceRouteResult {
  status: number;
  body: unknown;
}

const VALID_ENTITY_TYPES = new Set<string>(DOMAIN_ENTITY_TYPES);
const VALID_PROVENANCE = new Set<string>([
  'explicit',
  'context_derived',
  'system_inferred',
  'migrated_model_tag',
]);

function asRecord(val: unknown): Record<string, unknown> {
  return val && typeof val === 'object' && !Array.isArray(val)
    ? (val as Record<string, unknown>)
    : {};
}

function createRestClient(env: Record<string, string | undefined>, fetcher: typeof fetch) {
  const conn = inspectSupabaseConnection({
    ATAX_SUPABASE_URL: env.ATAX_SUPABASE_URL || env.SUPABASE_URL,
    ATAX_SUPABASE_SECRET_KEY:
      env.ATAX_SUPABASE_SECRET_KEY || env.SUPABASE_SERVICE_ROLE_KEY || env.SUPABASE_SECRET_KEY,
  });
  if (!conn.configured || !conn.baseUrl || !conn.apiKey) {
    return null;
  }
  const baseUrl = conn.baseUrl;
  const apiKey = conn.apiKey;
  const headers = {
    apikey: apiKey,
    Authorization: `Bearer ${apiKey}`,
    Accept: 'application/json',
    'Content-Type': 'application/json',
  };

  async function select(path: string): Promise<Array<Record<string, unknown>>> {
    const res = await fetcher(`${baseUrl}/rest/v1/${path}`, {
      method: 'GET',
      headers,
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) {
      throw new Error(`Supabase query failed (HTTP ${res.status})`);
    }
    const data = await res.json();
    return Array.isArray(data) ? data.map(asRecord) : [];
  }

  async function rpc(name: string, body: Record<string, unknown>): Promise<unknown> {
    const res = await fetcher(`${baseUrl}/rest/v1/rpc/${encodeURIComponent(name)}`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      throw new Error(
        sanitizeVaultMessage(txt || `Supabase RPC ${name} failed (HTTP ${res.status})`, apiKey, baseUrl),
      );
    }
    const text = await res.text();
    return text.trim() ? JSON.parse(text) : null;
  }

  async function upsert(table: string, rows: Array<Record<string, unknown>>, onConflict: string) {
    const res = await fetcher(
      `${baseUrl}/rest/v1/${encodeURIComponent(table)}?on_conflict=${encodeURIComponent(onConflict)}`,
      {
        method: 'POST',
        headers: { ...headers, Prefer: 'resolution=merge-duplicates,return=representation' },
        body: JSON.stringify(rows),
        signal: AbortSignal.timeout(15000),
      },
    );
    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      throw new Error(
        sanitizeVaultMessage(txt || `Supabase upsert ${table} failed (HTTP ${res.status})`, apiKey, baseUrl),
      );
    }
    const text = await res.text();
    return text.trim() ? JSON.parse(text) : [];
  }

  return { select, rpc, upsert };
}

export async function dispatchDomainSpaceRequest(
  request: Request,
  env: Record<string, string | undefined>,
  fetcher: typeof fetch = fetch,
): Promise<DomainSpaceRouteResult | null> {
  const url = new URL(request.url);
  if (!url.pathname.startsWith('/api/domain-space/')) {
    return null;
  }

  const method = request.method.toUpperCase();

  // 1. GET /api/domain-space/tags
  if (url.pathname === '/api/domain-space/tags' && method === 'GET') {
    const q = (url.searchParams.get('q') || '').trim().toLowerCase();
    const rest = createRestClient(env, fetcher);
    if (!rest) {
      return { status: 200, body: { tags: [], count: 0, projectionVersion: DOMAIN_SPACE_PROJECTION_VERSION } };
    }
    try {
      const rows = await rest.select(
        'domain_tags?select=id,slug,label,description,aliases,parent_tag_id,related_slugs&order=slug.asc&limit=500',
      );
      const filtered = q
        ? rows.filter((r) => {
            const slug = String(r.slug || '').toLowerCase();
            const label = String(r.label || '').toLowerCase();
            const aliases = Array.isArray(r.aliases) ? r.aliases.map(String).join(' ').toLowerCase() : '';
            return slug.includes(q) || label.includes(q) || aliases.includes(q);
          })
        : rows;
      return {
        status: 200,
        body: {
          tags: filtered.map((r) => ({
            id: String(r.id || ''),
            slug: String(r.slug || ''),
            label: String(r.label || ''),
            description: String(r.description || ''),
            aliases: Array.isArray(r.aliases) ? r.aliases.map(String) : [],
            parentTagId: r.parent_tag_id ? String(r.parent_tag_id) : null,
            relatedSlugs: Array.isArray(r.related_slugs) ? r.related_slugs.map(String) : [],
          })),
          count: filtered.length,
          projectionVersion: DOMAIN_SPACE_PROJECTION_VERSION,
        },
      };
    } catch (err) {
      return {
        status: 502,
        body: { error: err instanceof Error ? err.message : 'Unable to query domain tags.' },
      };
    }
  }

  // Parse JSON body for POST routes
  let body: Record<string, unknown> = {};
  if (method === 'POST') {
    try {
      const parsed = await request.json();
      body = asRecord(parsed);
    } catch {
      return { status: 400, body: { error: 'Invalid JSON request body.' } };
    }
  }

  // 2. POST /api/domain-space/entity-tags
  if (url.pathname === '/api/domain-space/entity-tags' && method === 'POST') {
    const entityType = String(body.entityType || '').trim().toLowerCase() as DomainEntityType;
    const entityId = String(body.entityId || '').trim();
    const rawProvenance = String(body.provenance || 'explicit').trim().toLowerCase();
    const provenance = (VALID_PROVENANCE.has(rawProvenance)
      ? rawProvenance
      : 'explicit') as DomainTagProvenance;
    const confidence = Number.isFinite(Number(body.confidence))
      ? Math.max(0, Math.min(1, Number(body.confidence)))
      : provenance === 'explicit'
        ? 1.0
        : 0.75;
    const rawTags = Array.isArray(body.tags) ? body.tags : [];

    if (!VALID_ENTITY_TYPES.has(entityType) || !entityId) {
      return {
        status: 400,
        body: {
          error: `Valid entityType (${DOMAIN_ENTITY_TYPES.join(', ')}) and entityId are required.`,
        },
      };
    }

    const normalizedEntries = normalizeTagEntries(
      rawTags.map((t) =>
        typeof t === 'string'
          ? { slug: t, provenance, confidence }
          : {
              slug: String(asRecord(t).slug || ''),
              label: typeof asRecord(t).label === 'string' ? String(asRecord(t).label) : undefined,
              provenance: VALID_PROVENANCE.has(String(asRecord(t).provenance || ''))
                ? (String(asRecord(t).provenance) as DomainTagProvenance)
                : provenance,
              confidence: Number.isFinite(Number(asRecord(t).confidence))
                ? Number(asRecord(t).confidence)
                : confidence,
              contextSourceId:
                typeof asRecord(t).contextSourceId === 'string'
                  ? String(asRecord(t).contextSourceId)
                  : null,
              extractionRevision:
                typeof asRecord(t).extractionRevision === 'string'
                  ? String(asRecord(t).extractionRevision)
                  : null,
            },
      ),
      provenance,
    );

    const coordinate = projectDomainTagsTo3D(normalizedEntries);
    const rest = createRestClient(env, fetcher);
    const rpcReceipts: unknown[] = [];

    if (rest) {
      try {
        for (const entry of normalizedEntries) {
          const receipt = await rest.rpc('atax_upsert_entity_domain_tag_v1', {
            entity_type_in: entityType,
            entity_id_in: entityId,
            tag_slug_in: entry.slug,
            tag_label_in: entry.label || formatDomainTagLabel(entry.slug),
            provenance_in: entry.provenance,
            confidence_in: entry.confidence,
            context_source_id_in: entry.contextSourceId ?? null,
            extraction_revision_in: entry.extractionRevision ?? null,
            metadata_in: {},
          });
          rpcReceipts.push(receipt);
        }

        await rest.upsert(
          'entity_domain_coordinates',
          [
            {
              entity_type: entityType,
              entity_id: entityId,
              projection_version: coordinate.projectionVersion,
              x: coordinate.x,
              y: coordinate.y,
              z: coordinate.z,
              tag_signature: coordinate.tagSignature,
              tag_count: coordinate.tagCount,
              computed_at: new Date().toISOString(),
            },
          ],
          'entity_type,entity_id,projection_version',
        );

        // Keep WorkSocket domainTags in sync for vision/goal/task explicit updates
        if (
          (entityType === 'vision' || entityType === 'goal' || entityType === 'task') &&
          provenance === 'explicit'
        ) {
          const substrate = createSubstrateService(env, fetcher);
          await substrate
            .updateWorkSocketDomainTags(
              entityType,
              entityId,
              normalizedEntries.map((t) => t.slug),
            )
            .catch(() => undefined);
        }
      } catch (err) {
        return {
          status: 502,
          body: { error: err instanceof Error ? err.message : 'Unable to persist entity domain tags.' },
        };
      }
    }

    return {
      status: 200,
      body: {
        entityType,
        entityId,
        tags: normalizedEntries,
        coordinate,
        persisted: Boolean(rest),
        receipts: rpcReceipts,
      },
    };
  }

  // 3. POST /api/domain-space/search
  if (url.pathname === '/api/domain-space/search' && method === 'POST') {
    const query = typeof body.query === 'string' ? body.query.trim() : '';
    const tags = Array.isArray(body.tags)
      ? body.tags.map((t) => canonicalizeDomainTag(String(t))).filter(Boolean)
      : [];
    const requestedTypes = Array.isArray(body.entityTypes)
      ? body.entityTypes
          .map((t) => String(t).trim().toLowerCase())
          .filter((t): t is DomainEntityType => VALID_ENTITY_TYPES.has(t))
      : (['vision'] as DomainEntityType[]);
    const limit = Number.isFinite(Number(body.limit)) ? Number(body.limit) : 20;
    const minScore = Number.isFinite(Number(body.minScore)) ? Number(body.minScore) : 0.08;

    const entities: SearchableDomainEntity[] = [];

    if (Array.isArray(body.visions) && body.visions.length > 0) {
      for (const raw of body.visions) {
        const v = asRecord(raw) as unknown as VisionGraphNodeData;
        if (!v?.id) continue;
        const resolved = resolveVisionTagEntries(v);
        entities.push({
          entityType: 'vision',
          entityId: v.id,
          readableKey: v.readableKey,
          title: v.title || v.readableKey || v.id,
          description: v.description || '',
          tags: resolved,
          coordinate: v.domainCoordinate || projectDomainTagsTo3D(resolved),
        });
      }
    } else {
      const conn = inspectSupabaseConnection({
        ATAX_SUPABASE_URL: env.ATAX_SUPABASE_URL || env.SUPABASE_URL,
        ATAX_SUPABASE_SECRET_KEY:
          env.ATAX_SUPABASE_SECRET_KEY || env.SUPABASE_SERVICE_ROLE_KEY || env.SUPABASE_SECRET_KEY,
      });
      if (!conn.configured) {
        return {
          status: 503,
          body: { error: conn.error || 'Supabase backend is not connected.' },
        };
      }
      try {
        const substrate = createSubstrateService(env, fetcher);
        const needGraph = requestedTypes.some((t) => t === 'vision' || t === 'goal' || t === 'task');
        const needCaps = requestedTypes.includes('capability');

        const [graph, capsRes] = await Promise.all([
          needGraph ? substrate.getVisionsGoalsGraph() : Promise.resolve(null),
          needCaps ? substrate.getCapabilitiesCatalog() : Promise.resolve(null),
        ]);

        if (graph) {
          if (requestedTypes.includes('vision')) {
            for (const v of graph.visions) {
              const resolved = resolveVisionTagEntries(v);
              entities.push({
                entityType: 'vision',
                entityId: v.id,
                readableKey: v.readableKey,
                title: v.title,
                description: v.description,
                tags: resolved,
                coordinate: v.domainCoordinate || projectDomainTagsTo3D(resolved),
              });
            }
          }
          if (requestedTypes.includes('goal')) {
            for (const g of graph.goals) {
              const resolved = normalizeTagEntries(g.domainTags || [], 'explicit');
              entities.push({
                entityType: 'goal',
                entityId: g.id,
                readableKey: g.readableKey,
                title: g.title,
                description: g.description,
                tags: resolved,
                coordinate: projectDomainTagsTo3D(resolved),
              });
            }
          }
          if (requestedTypes.includes('task')) {
            for (const t of graph.tasks) {
              const resolved = normalizeTagEntries(t.domainTags || [], 'explicit');
              entities.push({
                entityType: 'task',
                entityId: t.id,
                readableKey: t.readableKey,
                title: t.title,
                description: t.description,
                tags: resolved,
                coordinate: projectDomainTagsTo3D(resolved),
              });
            }
          }
        }

        if (capsRes) {
          const mergedCaps = mergeCapabilitiesWithStore(capsRes.capabilities || []) as CapabilityRecord[];
          for (const cap of mergedCaps) {
            const derivedTags = deriveCapabilityDomainTags(cap);
            entities.push({
              entityType: 'capability',
              entityId: cap.id,
              readableKey: cap.slug,
              title: cap.name,
              description: cap.description,
              tags: derivedTags,
              coordinate: projectDomainTagsTo3D(derivedTags),
            });
          }
        }
      } catch (err) {
        return {
          status: 502,
          body: { error: err instanceof Error ? err.message : 'Unable to execute spatial search.' },
        };
      }
    }

    const result = searchDomainSpace(entities, {
      query,
      tags,
      entityTypes: requestedTypes,
      limit,
      minScore,
    });
    return { status: 200, body: result };
  }

  // 4. POST /api/domain-space/similarity
  if (url.pathname === '/api/domain-space/similarity' && method === 'POST') {
    const leftVisionId = String(body.leftVisionId || '').trim();
    const rightVisionId = typeof body.rightVisionId === 'string' ? body.rightVisionId.trim() : '';
    const weights = asRecord(body.weights) as Partial<VisionSimilarityWeights>;
    const limit = Number.isFinite(Number(body.limit)) ? Math.max(1, Math.min(50, Number(body.limit))) : 10;

    let visions: VisionGraphNodeData[] = [];
    if (Array.isArray(body.visions) && body.visions.length > 0) {
      visions = body.visions as VisionGraphNodeData[];
    } else {
      try {
        const substrate = createSubstrateService(env, fetcher);
        const graph = await substrate.getVisionsGoalsGraph();
        visions = graph.visions;
      } catch (err) {
        return {
          status: 502,
          body: { error: err instanceof Error ? err.message : 'Unable to load visions for similarity.' },
        };
      }
    }

    const left = visions.find((v) => v.id === leftVisionId || v.readableKey === leftVisionId);
    if (!left) {
      return { status: 404, body: { error: `Vision not found: ${leftVisionId || '(empty)'}` } };
    }

    if (rightVisionId) {
      const right = visions.find((v) => v.id === rightVisionId || v.readableKey === rightVisionId);
      if (!right) {
        return { status: 404, body: { error: `Comparison vision not found: ${rightVisionId}` } };
      }
      return {
        status: 200,
        body: {
          comparison: computeVisionSimilarity(left, right, weights),
        },
      };
    }

    const comparisons = visions
      .filter((v) => v.id !== left.id)
      .map((other) => computeVisionSimilarity(left, other, weights))
      .sort((a, b) => b.aggregate - a.aggregate)
      .slice(0, limit);

    return {
      status: 200,
      body: {
        visionId: left.id,
        comparisons,
      },
    };
  }

  // 5. POST /api/domain-space/visions/autocomplete-capabilities
  if (url.pathname === '/api/domain-space/visions/autocomplete-capabilities' && method === 'POST') {
    const visionId = String(body.visionId || '').trim();
    const limit = Number.isFinite(Number(body.limit)) ? Number(body.limit) : 5;
    const minScore = Number.isFinite(Number(body.minScore)) ? Number(body.minScore) : 0.1;
    const attachedCapabilityIds = Array.isArray(body.attachedCapabilityIds)
      ? body.attachedCapabilityIds.map(String)
      : [];

    let targetVision: VisionGraphNodeData | undefined =
      body.vision && typeof body.vision === 'object'
        ? (body.vision as VisionGraphNodeData)
        : undefined;
    let capabilities: CapabilityRecord[] = Array.isArray(body.capabilities)
      ? (body.capabilities as CapabilityRecord[])
      : [];

    if (!targetVision || capabilities.length === 0) {
      try {
        await hydrateVisualStateFromSupabase(env);
        const substrate = createSubstrateService(env, fetcher);
        const [graph, capsRes] = await Promise.all([
          targetVision ? Promise.resolve(null) : substrate.getVisionsGoalsGraph(),
          capabilities.length > 0 ? Promise.resolve(null) : substrate.getCapabilitiesCatalog(),
        ]);
        if (!targetVision && graph) {
          targetVision = graph.visions.find((v) => v.id === visionId || v.readableKey === visionId);
        }
        if (capabilities.length === 0 && capsRes) {
          capabilities = mergeCapabilitiesWithStore(capsRes.capabilities || []) as CapabilityRecord[];
        }
      } catch (err) {
        return {
          status: 502,
          body: {
            error: err instanceof Error ? err.message : 'Unable to load capabilities for autocomplete.',
          },
        };
      }
    }

    if (!targetVision) {
      return { status: 404, body: { error: `Vision not found: ${visionId || '(empty)'}` } };
    }

    const suggestions = suggestCapabilitiesForVision(targetVision, capabilities, {
      attachedCapabilityIds,
      limit,
      minScore,
    });

    return {
      status: 200,
      body: {
        visionId: targetVision.id,
        emptyCapabilitiesHandle: attachedCapabilityIds.length === 0,
        suggestions,
        autoAttach: false,
      },
    };
  }

  // 6. POST /api/domain-space/visions/auto-groups
  if (url.pathname === '/api/domain-space/visions/auto-groups' && method === 'POST') {
    const scopeKey = typeof body.scopeKey === 'string' && body.scopeKey.trim()
      ? body.scopeKey.trim()
      : 'visions:root';
    const enterThreshold = Number.isFinite(Number(body.enterThreshold))
      ? Number(body.enterThreshold)
      : 0.62;
    const exitThreshold = Number.isFinite(Number(body.exitThreshold))
      ? Number(body.exitThreshold)
      : Math.max(0.45, enterThreshold - 0.12);
    const minMembers = Number.isFinite(Number(body.minMembers)) ? Number(body.minMembers) : 2;
    const maxGroupsPerVision = Number.isFinite(Number(body.maxGroupsPerVision))
      ? Number(body.maxGroupsPerVision)
      : 2;
    const persist = body.persist === true;
    const weights = asRecord(body.weights) as Partial<VisionSimilarityWeights>;

    let visions: VisionGraphNodeData[] = Array.isArray(body.visions)
      ? (body.visions as VisionGraphNodeData[])
      : [];
    let existingGroupBoxes: GroupingBoxItem[] = Array.isArray(body.existingGroupBoxes)
      ? (body.existingGroupBoxes as GroupingBoxItem[])
      : [];

    if (visions.length === 0 || persist) {
      await hydrateVisualStateFromSupabase(env).catch(() => undefined);
    }

    if (existingGroupBoxes.length === 0) {
      const state = getVisualState();
      existingGroupBoxes = Array.isArray(state.groupBoxes) ? state.groupBoxes : [];
    }

    if (visions.length === 0) {
      try {
        const substrate = createSubstrateService(env, fetcher);
        const graph = await substrate.getVisionsGoalsGraph();
        visions = graph.visions;
      } catch (err) {
        return {
          status: 502,
          body: { error: err instanceof Error ? err.message : 'Unable to load visions for auto-grouping.' },
        };
      }
    }

    const result = computeAutoVisionGroups(visions, {
      scopeKey,
      enterThreshold,
      exitThreshold,
      minMembers,
      maxGroupsPerVision,
      weights,
      existingGroupBoxes,
    });

    if (persist) {
      const state = getVisualState();
      setVisualState({
        ...state,
        groupBoxes: result.groupBoxes,
      });
      await persistVisualStateToSupabase(env).catch(() => undefined);
    }

    return {
      status: 200,
      body: {
        ...result,
        persisted: persist,
      },
    };
  }

  return { status: 404, body: { error: 'Domain space route not found.' } };
}
