/**
 * Generic Capability -> MCP Adapter and Endpoint Invoker.
 * Turns any explicitly registered capability_endpoints record into a standard MCP tool
 * definition and executes it safely using server-side auth_reference resolution.
 * Never stores or leaks credentials.
 */

const FORBIDDEN_HOST_PATTERNS = [
  /^localhost$/i,
  /^127\./,
  /^10\./,
  /^192\.168\./,
  /^169\.254\./,
  /^172\.(1[6-9]|2\d|3[0-1])\./,
  /^0\.0\.0\.0$/,
  /^\[?::1\]?$/,
  /\.local$/i,
  /\.internal$/i,
];

export function assertSafePublicHttpsUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl));
  } catch {
    throw new Error('Invalid endpoint URL');
  }
  if (parsed.protocol !== 'https:') {
    throw new Error('Capability endpoint URL must use HTTPS');
  }
  if (parsed.username || parsed.password) {
    throw new Error('Capability endpoint URL must not contain embedded credentials');
  }
  const host = parsed.hostname;
  if (!host || FORBIDDEN_HOST_PATTERNS.some((re) => re.test(host))) {
    throw new Error('Capability endpoint host is not permitted');
  }
  return parsed;
}

export function endpointToMcpTool(capabilitySlug, endpoint) {
  if (!endpoint || typeof endpoint !== 'object') {
    throw new Error('Endpoint record is required');
  }
  if (!endpoint.mcp_exposed) {
    throw new Error(`Endpoint ${endpoint.slug || 'unknown'} is not marked mcp_exposed=true`);
  }
  const toolName = `${capabilitySlug}__${endpoint.slug}`.replace(/[^a-zA-Z0-9_-]/g, '_');
  const baseSchema =
    endpoint.input_schema && typeof endpoint.input_schema === 'object' && Object.keys(endpoint.input_schema).length > 0
      ? endpoint.input_schema
      : { type: 'object', properties: {} };

  const inputSchema = endpoint.confirmation_required
    ? {
        ...baseSchema,
        type: 'object',
        properties: {
          ...(baseSchema.properties || {}),
          confirmed: {
            type: 'boolean',
            description: 'Explicit confirmation required for write/destructive action',
          },
        },
        required: Array.isArray(baseSchema.required) ? [...baseSchema.required] : [],
      }
    : baseSchema;

  const sideEffect = endpoint.side_effect || 'read';
  const description = endpoint.confirmation_required
    ? `${endpoint.description || endpoint.name} [Requires confirmation; side_effect=${sideEffect}]`
    : endpoint.description || endpoint.name;

  return {
    name: toolName,
    title: endpoint.name,
    description,
    inputSchema,
    outputSchema:
      endpoint.output_schema && typeof endpoint.output_schema === 'object' ? endpoint.output_schema : {},
    annotations: {
      readOnlyHint: sideEffect === 'read',
      destructiveHint: sideEffect === 'destructive',
      idempotentHint: Boolean(endpoint.idempotent),
      openWorldHint: true,
    },
    safety: {
      endpoint_id: endpoint.id ?? null,
      endpoint_slug: endpoint.slug,
      method: endpoint.method,
      side_effect: sideEffect,
      idempotent: Boolean(endpoint.idempotent),
      confirmation_required: Boolean(endpoint.confirmation_required),
      auth_reference: endpoint.auth_reference ?? null,
    },
  };
}

export function buildMcpExportManifest(capability, exportRecord, endpoints = []) {
  const allowedIds = Array.isArray(exportRecord?.endpoint_ids) ? exportRecord.endpoint_ids : [];
  const selected = (Array.isArray(endpoints) ? endpoints : []).filter(
    (ep) => ep && ep.mcp_exposed === true && (allowedIds.length === 0 || allowedIds.includes(ep.id))
  );
  return {
    status: 'ok',
    capability: {
      id: capability.id,
      slug: capability.slug,
      name: capability.name,
    },
    export: exportRecord,
    tools: selected.map((ep) => endpointToMcpTool(capability.slug, ep)),
  };
}

export function resolveAuthHeader(authReference, env = {}) {
  if (!authReference) return { headers: {}, secretValue: null };
  const ref = String(authReference).trim();
  if (!ref) return { headers: {}, secretValue: null };

  const envKey = 'CAPABILITY_AUTH_' + ref.toUpperCase().replace(/[^A-Z0-9]+/g, '_');
  if (typeof env[envKey] === 'string' && env[envKey].trim()) {
    return { headers: { authorization: `Bearer ${env[envKey].trim()}` }, secretValue: env[envKey].trim() };
  }

  const parts = ref.split(':');
  const provider = parts.length >= 2 ? parts[parts.length - 2].toLowerCase() : '';
  const alias = parts.length >= 2 ? parts[parts.length - 1].toUpperCase() : '';

  const providerEnvPrefixes = {
    github: ['GH_KEY_', 'GH_TOKEN_'],
    cloudflare: ['CF_KEY_', 'CLOUDFLARE_TOKEN_'],
    neon: ['NEON_KEY_', 'NEON_TOKEN_'],
    vercel: ['VERCEL_KEY_', 'VERCEL_TOKEN_'],
    supabase: ['SUPABASE_KEY_', 'SUPABASE_ACCESS_TOKEN_'],
  };

  if (providerEnvPrefixes[provider] && /^[A-Z][A-Z0-9_]{0,47}$/.test(alias)) {
    for (const prefix of providerEnvPrefixes[provider]) {
      const val = env[prefix + alias];
      if (typeof val === 'string' && val.trim()) {
        return { headers: { authorization: `Bearer ${val.trim()}` }, secretValue: val.trim() };
      }
    }
  }

  const aliasOriginal = parts.length >= 2 ? parts[parts.length - 1] : '';
  const aiProvider = (
    parts.length >= 3 && parts[0].toLowerCase() === 'ai' ? parts[parts.length - 2] : provider
  )
    .toLowerCase()
    .replace(/-/g, '_');
  if (aiProvider && /^[A-Za-z][A-Za-z0-9_]{0,47}$/.test(aliasOriginal)) {
    for (const key of [
      `AI_KEY_${aiProvider}__${aliasOriginal}`,
      `AI_KEY_${aiProvider}__${alias}`,
      `AI_KEY_${aiProvider.toUpperCase()}__${alias}`,
    ]) {
      const val = env[key];
      if (typeof val === 'string' && val.trim()) {
        return { headers: { authorization: `Bearer ${val.trim()}` }, secretValue: val.trim() };
      }
    }
  }

  throw new Error(`Credential unavailable for auth_reference: ${ref}`);
}

function scrubToken(text, secretValue) {
  let out = String(text ?? '');
  if (secretValue && secretValue.length >= 6) {
    out = out.split(secretValue).join('[REDACTED]');
  }
  return out;
}

export async function invokeCapabilityEndpoint({ endpoint, args = {}, env = {}, fetcher = fetch, confirmed = false }) {
  if (!endpoint || typeof endpoint !== 'object') {
    throw new Error('Endpoint definition is required');
  }
  if (args !== null && (typeof args !== 'object' || Array.isArray(args))) {
    throw new Error('Endpoint arguments must be an object');
  }
  const inputArgs = { ...(args || {}) };
  const isConfirmed = confirmed === true || inputArgs.confirmed === true;
  delete inputArgs.confirmed;

  if ((endpoint.confirmation_required || endpoint.side_effect === 'destructive') && !isConfirmed) {
    return {
      status: 'confirmation_required',
      code: 'CONFIRMATION_REQUIRED',
      endpoint: endpoint.slug,
      method: endpoint.method,
      side_effect: endpoint.side_effect || 'write',
      message: 'Explicit confirmation (confirmed: true) is required to invoke this endpoint.',
    };
  }

  const requiredFields = Array.isArray(endpoint.input_schema?.required) ? endpoint.input_schema.required : [];
  for (const field of requiredFields) {
    if (field === 'confirmed') continue;
    if (inputArgs[field] === undefined) {
      throw new Error(`Missing required endpoint argument: ${field}`);
    }
  }

  const consumedKeys = new Set();
  const interpolatedUrl = String(endpoint.url_template || '').replace(/\{([A-Za-z0-9_]+)\}/g, (_m, key) => {
    if (inputArgs[key] === undefined || inputArgs[key] === null) {
      throw new Error(`Missing required URL path parameter: ${key}`);
    }
    consumedKeys.add(key);
    return encodeURIComponent(String(inputArgs[key]));
  });

  const parsedUrl = assertSafePublicHttpsUrl(interpolatedUrl);
  const method = String(endpoint.method || 'GET').toUpperCase();
  const remainingArgs = {};
  for (const [k, v] of Object.entries(inputArgs)) {
    if (!consumedKeys.has(k) && v !== undefined) {
      remainingArgs[k] = v;
    }
  }

  let fetchBody;
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
    for (const [k, v] of Object.entries(remainingArgs)) {
      if (v !== null) parsedUrl.searchParams.set(k, typeof v === 'object' ? JSON.stringify(v) : String(v));
    }
  } else if (Object.keys(remainingArgs).length > 0) {
    fetchBody = JSON.stringify(remainingArgs);
  }

  const { headers: authHeaders, secretValue } = resolveAuthHeader(endpoint.auth_reference, env);
  const headers = {
    accept: 'application/json, text/plain;q=0.9',
    'user-agent': 'atax-capability-adapter',
    ...(fetchBody !== undefined ? { 'content-type': 'application/json' } : {}),
    ...authHeaders,
  };

  let res;
  try {
    res = await fetcher(parsedUrl.toString(), {
      method,
      headers,
      ...(fetchBody !== undefined ? { body: fetchBody } : {}),
      redirect: 'manual',
      signal: AbortSignal.timeout(15000),
    });
  } catch (err) {
    const msg = scrubToken(err instanceof Error ? err.message : String(err), secretValue);
    throw new Error(`Capability endpoint request failed: ${msg}`);
  }

  const rawText = scrubToken(await res.text(), secretValue);
  let parsedData = rawText;
  try {
    parsedData = rawText ? JSON.parse(rawText) : null;
  } catch {
    // keep sanitized text
  }

  return {
    status: res.ok ? 'ok' : 'upstream_error',
    http_status: res.status,
    ok: res.ok,
    endpoint: endpoint.slug,
    method,
    side_effect: endpoint.side_effect || 'read',
    data: parsedData,
  };
}
