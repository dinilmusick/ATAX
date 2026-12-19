import type { TerraService } from './service.ts';

export interface AutoCapabilitySyncResult {
  synced: boolean;
  linked: boolean;
  capabilityId?: string;
  capabilitySlug?: string;
  capabilityName?: string;
  endpointSlug?: string;
  urlTemplate?: string;
  method?: string;
  reason?: string;
}

function getSupabaseRestConfig(env?: Record<string, string | undefined>) {
  const url = String(env?.SUPABASE_URL || env?.ATAX_SUPABASE_URL || '').trim().replace(/\/+$/, '');
  const key = String(
    env?.SUPABASE_SERVICE_ROLE_KEY || env?.ATAX_SUPABASE_SECRET_KEY || env?.SUPABASE_ANON_KEY || ''
  ).trim();
  return { url, key };
}

function normalizeSlug(raw: string, fallback = 'burrow-app'): string {
  const cleaned = String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  return cleaned || fallback;
}

function normalizeEndpointPath(raw: unknown): string {
  const s = String(raw ?? '').trim();
  if (!s) return '/api/run';
  return s.startsWith('/') ? s : `/${s}`;
}

function normalizeMethod(raw: unknown): string {
  const m = String(raw ?? 'POST').trim().toUpperCase();
  if (['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(m)) return m;
  return 'POST';
}

async function supabaseRestJson<T>(
  url: string,
  key: string,
  path: string,
  init: { method?: string; body?: unknown; prefer?: string } = {}
): Promise<T> {
  const headers: Record<string, string> = {
    apikey: key,
    Authorization: `Bearer ${key}`,
    Accept: 'application/json',
  };
  if (init.body !== undefined) headers['Content-Type'] = 'application/json';
  if (init.prefer) headers.Prefer = init.prefer;
  const resp = await fetch(`${url}/rest/v1/${path}`, {
    method: init.method || 'GET',
    headers,
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
  });
  const text = await resp.text();
  if (!resp.ok) {
    throw new Error(`Supabase REST ${init.method || 'GET'} ${path} failed (${resp.status}): ${text.slice(0, 240)}`);
  }
  return (text ? JSON.parse(text) : null) as T;
}

/**
 * Automatically registers (or updates) a deployed Terra Burrow as an active
 * Capability + runnable HTTP endpoint in the Techne ledger (`capabilities` +
 * `capability_endpoints`) and links it to the Burrow in `terra_burrow_capabilities`.
 *
 * This closes the Idea -> Hydra -> Ferna -> Terra -> Techne Capability loop so
 * any deployed Burrow is immediately usable in Techne Workflows.
 */
export async function syncBurrowToTechneCapability(
  env: Record<string, string | undefined> | undefined,
  service: TerraService,
  burrow: {
    id: string;
    slug?: string;
    name: string;
    description?: string | null;
    appUrl?: string | null;
    coreRepoUrl?: string | null;
    furnaceId?: string | null;
  },
  options: Record<string, unknown> = {}
): Promise<AutoCapabilitySyncResult> {
  if (options.autoRegisterCapability === false) {
    return { synced: false, linked: false, reason: 'autoRegisterCapability disabled by caller.' };
  }
  const appUrl = String(burrow.appUrl || '').trim().replace(/\/+$/, '');
  if (!appUrl || !/^https?:\/\//i.test(appUrl)) {
    return { synced: false, linked: false, reason: 'Burrow has no valid http(s) appUrl yet.' };
  }

  const { url, key } = getSupabaseRestConfig(env);
  if (!url || !key) {
    return { synced: false, linked: false, reason: 'Supabase ledger env unavailable; skipped Techne auto-registration.' };
  }

  const capSlug = normalizeSlug(String(options.capabilitySlug || burrow.slug || burrow.name));
  const capName = String(options.capabilityName || burrow.name || capSlug).trim();
  const endpointPath = normalizeEndpointPath(options.capabilityEndpointPath ?? options.endpointPath);
  const endpointSlug = normalizeSlug(String(options.capabilityEndpointSlug || 'invoke'), 'invoke');
  const method = normalizeMethod(options.capabilityEndpointMethod ?? options.endpointMethod ?? 'POST');
  const urlTemplate = `${appUrl}${endpointPath}`;
  const description = String(
    burrow.description || `Deployed Terra Burrow capability for ${capName} (${appUrl}).`
  ).trim();
  const inputSchema =
    options.capabilityInputSchema && typeof options.capabilityInputSchema === 'object'
      ? options.capabilityInputSchema
      : { type: 'object', additionalProperties: true };
  const now = new Date().toISOString();

  try {
    const existingCaps = await supabaseRestJson<Array<{ id: string; slug: string; name: string }>>(
      url,
      key,
      `capabilities?slug=eq.${encodeURIComponent(capSlug)}&select=id,slug,name&limit=1`
    );

    let capabilityId: string;
    const capMetadata = {
      source: 'terra_burrow',
      autoRegistered: true,
      burrowId: burrow.id,
      appUrl,
      coreRepoUrl: burrow.coreRepoUrl || null,
      furnaceId: burrow.furnaceId || null,
      endpointPath,
      updatedAt: now,
    };

    if (Array.isArray(existingCaps) && existingCaps.length > 0) {
      capabilityId = existingCaps[0].id;
      await supabaseRestJson(
        url,
        key,
        `capabilities?id=eq.${encodeURIComponent(capabilityId)}`,
        {
          method: 'PATCH',
          body: {
            name: capName,
            description,
            status: 'active',
            metadata: capMetadata,
            updated_at: now,
          },
        }
      );
    } else {
      const created = await supabaseRestJson<Array<{ id: string }>>(url, key, 'capabilities', {
        method: 'POST',
        prefer: 'return=representation',
        body: {
          slug: capSlug,
          name: capName,
          description,
          status: 'active',
          metadata: capMetadata,
          created_at: now,
          updated_at: now,
        },
      });
      if (!Array.isArray(created) || !created[0]?.id) {
        throw new Error('Failed to create Techne capability row for Terra Burrow.');
      }
      capabilityId = created[0].id;
    }

    const existingEps = await supabaseRestJson<Array<{ id: string }>>(
      url,
      key,
      `capability_endpoints?capability_id=eq.${encodeURIComponent(capabilityId)}&slug=eq.${encodeURIComponent(endpointSlug)}&select=id&limit=1`
    );

    const skillMd = `Invoke the deployed Terra Burrow "${capName}" at ${urlTemplate} (${method}). Pass JSON fields matching the app API.`;
    const endpointPayload = {
      capability_id: capabilityId,
      slug: endpointSlug,
      name: String(options.capabilityEndpointName || `${capName} API`).trim(),
      description: `HTTP ${method} endpoint for Terra Burrow ${capName} (${urlTemplate}).`,
      method,
      url_template: urlTemplate,
      input_schema: inputSchema,
      output_schema: { type: 'object', additionalProperties: true },
      auth_reference: null,
      side_effect: 'read',
      idempotent: true,
      mcp_exposed: true,
      confirmation_required: false,
      endpoint_role: 'primary',
      skill_md: skillMd,
      execution_kind: 'api',
      execution_target: {
        method,
        url_template: urlTemplate,
        idempotent: true,
        mcp_exposed: true,
        side_effect: 'read',
        confirmation_required: false,
        burrowId: burrow.id,
      },
      metadata: {
        source: 'terra_burrow',
        burrowId: burrow.id,
        appUrl,
        endpointPath,
      },
    };

    if (Array.isArray(existingEps) && existingEps.length > 0) {
      await supabaseRestJson(
        url,
        key,
        `capability_endpoints?id=eq.${encodeURIComponent(existingEps[0].id)}`,
        {
          method: 'PATCH',
          body: endpointPayload,
        }
      );
    } else {
      await supabaseRestJson(url, key, 'capability_endpoints', {
        method: 'POST',
        prefer: 'return=representation',
        body: endpointPayload,
      });
    }

    let linked = false;
    try {
      await service.linkCapability(burrow.id, {
        capabilityId,
        capabilitySlug: capSlug,
        capabilityName: capName,
        linkMode: 'endpoint',
        endpointPath,
      });
      linked = true;
    } catch {
      linked = false;
    }

    return {
      synced: true,
      linked,
      capabilityId,
      capabilitySlug: capSlug,
      capabilityName: capName,
      endpointSlug,
      urlTemplate,
      method,
    };
  } catch (err) {
    return {
      synced: false,
      linked: false,
      reason: err instanceof Error ? err.message : 'Failed to sync Burrow to Techne capability.',
    };
  }
}
