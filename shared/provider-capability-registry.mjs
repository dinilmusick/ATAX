/**
 * Canonical ATAX Provider Capability Registry.
 *
 * Shared by the MCP server, ExecutionRouter, Cloudflare Worker, Express server,
 * and the MCP client DirectExecutionClient library.
 *
 * Every capability explicitly declares its provider, operation, schemas,
 * required permissions, supported execution modes, resource scope constraints,
 * and honest provider-side security boundaries.
 */

export const EXECUTION_MODES = Object.freeze({
  DIRECT_DELEGATED: 'direct_delegated',
  DIRECT_SIGNED_OPERATION: 'direct_signed_operation',
  MEDIATED: 'mediated',
});

export const PROVIDER_CAPABILITY_REGISTRY = Object.freeze([
  // ── Supabase ─────────────────────────────────────────────────────────────
  {
    id: 'supabase.table.read',
    provider: 'supabase',
    operation: 'table.read',
    description: 'Read rows from a specific Supabase table directly via PostgREST with authenticated-user JWT and Row Level Security.',
    supportedModes: ['direct_delegated', 'mediated'],
    defaultMode: 'direct_delegated',
    directExecutionAvailable: true,
    mediationMandatory: false,
    allowedMethods: ['GET'],
    resourcePattern: '^table:[a-zA-Z_][a-zA-Z0-9_]{0,62}$',
    requiredPermissions: ['supabase:rls:read'],
    requiredAccountIdentity: 'user_jwt_and_project',
    grantRequirements: {
      grantModes: ['single_use', 'limited_use', 'reusable_window'],
      defaultGrantMode: 'reusable_window',
      defaultTtlSeconds: 120,
      maxTtlSeconds: 300,
      renewable: true,
      providerEnforcesUseLimit: false,
      revocationSupported: false,
      securityBoundary: 'Supabase PostgREST enforces authenticated-user JWT signature, expiration, and PostgreSQL Row Level Security. Service-role keys are never delegated.',
    },
    corsBrowserCompatible: true,
    inputSchema: {
      type: 'object',
      properties: {
        table: { type: 'string', minLength: 1, maxLength: 63 },
        select: { type: 'string', maxLength: 512 },
        filters: { type: 'object' },
        limit: { type: 'integer', minimum: 1, maximum: 1000 },
      },
      required: ['table'],
    },
    outputSchema: {
      type: 'object',
      properties: {
        rows: { type: 'array' },
        status: { type: 'integer' },
      },
    },
  },
  {
    id: 'supabase.table.write',
    provider: 'supabase',
    operation: 'table.write',
    description: 'Insert, update, or delete rows in a specific Supabase table directly via PostgREST under authenticated-user RLS.',
    supportedModes: ['direct_delegated', 'mediated'],
    defaultMode: 'direct_delegated',
    directExecutionAvailable: true,
    mediationMandatory: false,
    allowedMethods: ['POST', 'PATCH', 'DELETE'],
    resourcePattern: '^table:[a-zA-Z_][a-zA-Z0-9_]{0,62}$',
    requiredPermissions: ['supabase:rls:write'],
    requiredAccountIdentity: 'user_jwt_and_project',
    grantRequirements: {
      grantModes: ['single_use', 'limited_use', 'reusable_window'],
      defaultGrantMode: 'reusable_window',
      defaultTtlSeconds: 120,
      maxTtlSeconds: 300,
      renewable: true,
      providerEnforcesUseLimit: false,
      revocationSupported: false,
      securityBoundary: 'Supabase PostgREST enforces authenticated-user JWT and PostgreSQL RLS INSERT/UPDATE/DELETE policies.',
    },
    corsBrowserCompatible: true,
    inputSchema: {
      type: 'object',
      properties: {
        table: { type: 'string', minLength: 1, maxLength: 63 },
        method: { type: 'string', enum: ['POST', 'PATCH', 'DELETE'] },
        body: { type: 'object' },
        filters: { type: 'object' },
      },
      required: ['table', 'method'],
    },
    outputSchema: {
      type: 'object',
      properties: {
        rows: { type: 'array' },
        status: { type: 'integer' },
      },
    },
  },
  {
    id: 'supabase.management.sql',
    provider: 'supabase',
    operation: 'management.sql',
    description: 'Execute DDL/DML migrations via Supabase Management API (requires owner Management PAT; always mediated).',
    supportedModes: ['mediated'],
    defaultMode: 'mediated',
    directExecutionAvailable: false,
    mediationMandatory: true,
    allowedMethods: ['POST'],
    resourcePattern: '^project:[a-z0-9]{20}$',
    requiredPermissions: ['atax:supabase:write'],
    requiredAccountIdentity: 'supabase_management_account',
    grantRequirements: {
      grantModes: ['single_use'],
      defaultGrantMode: 'single_use',
      defaultTtlSeconds: 60,
      maxTtlSeconds: 60,
      renewable: false,
      providerEnforcesUseLimit: false,
      revocationSupported: false,
      securityBoundary: 'Management API PAT cannot be scoped to a single query; execution is strictly mediated by ATAX.',
    },
    corsBrowserCompatible: false,
    inputSchema: {
      type: 'object',
      properties: {
        project_ref: { type: 'string', minLength: 20, maxLength: 20 },
        query: { type: 'string', minLength: 1, maxLength: 65536 },
      },
      required: ['project_ref', 'query'],
    },
    outputSchema: { type: 'object' },
  },

  // ── GitHub ───────────────────────────────────────────────────────────────
  {
    id: 'github.contents.read',
    provider: 'github',
    operation: 'contents.read',
    description: 'Read repository files directly from api.github.com using a repository-scoped GitHub App installation token.',
    supportedModes: ['direct_delegated', 'mediated'],
    defaultMode: 'direct_delegated',
    directExecutionAvailable: true,
    mediationMandatory: false,
    allowedMethods: ['GET'],
    resourcePattern: '^repo:[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+(?::path:[^\\*{}\\n\\r]+)?$',
    requiredPermissions: ['contents:read'],
    requiredAccountIdentity: 'github_installation_or_account',
    grantRequirements: {
      grantModes: ['single_use', 'limited_use', 'reusable_window'],
      defaultGrantMode: 'reusable_window',
      defaultTtlSeconds: 180,
      maxTtlSeconds: 300,
      renewable: true,
      providerEnforcesUseLimit: false,
      revocationSupported: true,
      securityBoundary: 'GitHub enforces repository allowlist and fine-grained permissions on minted installation tokens (DELETE /installation/token revokes immediately). Broad PATs are never delegated.',
    },
    corsBrowserCompatible: true,
    inputSchema: {
      type: 'object',
      properties: {
        repository: { type: 'string' },
        path: { type: 'string' },
        ref: { type: 'string' },
      },
      required: ['repository', 'path'],
    },
    outputSchema: { type: 'object' },
  },
  {
    id: 'github.contents.write',
    provider: 'github',
    operation: 'contents.write',
    description: 'Create or update files in a single repository directly via api.github.com with a repo-scoped installation token.',
    supportedModes: ['direct_delegated', 'mediated'],
    defaultMode: 'direct_delegated',
    directExecutionAvailable: true,
    mediationMandatory: false,
    allowedMethods: ['PUT', 'POST', 'PATCH'],
    resourcePattern: '^repo:[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+(?::path:[^\\*{}\\n\\r]+)?$',
    requiredPermissions: ['contents:write'],
    requiredAccountIdentity: 'github_installation_or_account',
    grantRequirements: {
      grantModes: ['single_use', 'limited_use', 'reusable_window'],
      defaultGrantMode: 'limited_use',
      defaultTtlSeconds: 120,
      maxTtlSeconds: 300,
      renewable: false,
      providerEnforcesUseLimit: false,
      revocationSupported: true,
      securityBoundary: 'GitHub installation token restricted to single repository + contents:write; falls back to mediated execution when only a PAT is configured.',
    },
    corsBrowserCompatible: true,
    inputSchema: {
      type: 'object',
      properties: {
        repository: { type: 'string' },
        path: { type: 'string' },
        branch: { type: 'string' },
        message: { type: 'string' },
        content: { type: 'string' },
      },
      required: ['repository', 'path', 'message', 'content'],
    },
    outputSchema: { type: 'object' },
  },

  // ── Backblaze B2 ─────────────────────────────────────────────────────────
  {
    id: 'backblaze_b2.object.download',
    provider: 'backblaze_b2',
    operation: 'object.download',
    description: 'Download an object directly from Backblaze B2 using a prefix-scoped, time-bounded download authorization URL.',
    supportedModes: ['direct_signed_operation', 'mediated'],
    defaultMode: 'direct_signed_operation',
    directExecutionAvailable: true,
    mediationMandatory: false,
    allowedMethods: ['GET'],
    resourcePattern: '^bucket:[a-zA-Z0-9-]+:key:[^\\*{}\\n\\r]+$',
    requiredPermissions: ['readFiles'],
    requiredAccountIdentity: 'backblaze_b2_account',
    grantRequirements: {
      grantModes: ['single_use', 'reusable_window'],
      defaultGrantMode: 'reusable_window',
      defaultTtlSeconds: 120,
      maxTtlSeconds: 300,
      renewable: true,
      providerEnforcesUseLimit: false,
      revocationSupported: false,
      securityBoundary: 'Backblaze B2 b2_get_download_authorization enforces bucket, fileNamePrefix, and validDurationInSeconds directly on B2 download servers.',
    },
    corsBrowserCompatible: true,
    inputSchema: {
      type: 'object',
      properties: {
        bucket: { type: 'string' },
        key: { type: 'string' },
      },
      required: ['bucket', 'key'],
    },
    outputSchema: { type: 'object' },
  },
  {
    id: 'backblaze_b2.object.upload',
    provider: 'backblaze_b2',
    operation: 'object.upload',
    description: 'Upload an object directly to Backblaze B2 using a bucket-scoped upload URL and authorization token from b2_get_upload_url.',
    supportedModes: ['direct_signed_operation', 'mediated'],
    defaultMode: 'direct_signed_operation',
    directExecutionAvailable: true,
    mediationMandatory: false,
    allowedMethods: ['POST'],
    resourcePattern: '^bucket:[a-zA-Z0-9-]+:key:[^\\*{}\\n\\r]+$',
    requiredPermissions: ['writeFiles'],
    requiredAccountIdentity: 'backblaze_b2_account',
    grantRequirements: {
      grantModes: ['single_use', 'limited_use'],
      defaultGrantMode: 'single_use',
      defaultTtlSeconds: 180,
      maxTtlSeconds: 300,
      renewable: false,
      providerEnforcesUseLimit: false,
      revocationSupported: false,
      securityBoundary: 'Backblaze B2 upload URL + auth token is scoped to a single bucket and target storage pod; master application key is never exposed.',
    },
    corsBrowserCompatible: true,
    inputSchema: {
      type: 'object',
      properties: {
        bucket: { type: 'string' },
        key: { type: 'string' },
        contentType: { type: 'string' },
      },
      required: ['bucket', 'key'],
    },
    outputSchema: { type: 'object' },
  },

  // ── Google APIs & Google Cloud ───────────────────────────────────────────
  {
    id: 'google.gmail.read',
    provider: 'google',
    operation: 'gmail.read',
    description: 'Read Gmail messages/threads directly from gmail.googleapis.com using a narrowly scoped OAuth access token.',
    supportedModes: ['direct_delegated', 'mediated'],
    defaultMode: 'direct_delegated',
    directExecutionAvailable: true,
    mediationMandatory: false,
    allowedMethods: ['GET'],
    resourcePattern: '^mailbox:[a-zA-Z0-9_.+-]+@[a-zA-Z0-9.-]+(?::(?:messages|threads)/[a-zA-Z0-9_-]+)?$',
    requiredPermissions: ['https://www.googleapis.com/auth/gmail.readonly'],
    requiredAccountIdentity: 'google_oauth_account',
    grantRequirements: {
      grantModes: ['single_use', 'reusable_window'],
      defaultGrantMode: 'reusable_window',
      defaultTtlSeconds: 180,
      maxTtlSeconds: 300,
      renewable: true,
      providerEnforcesUseLimit: false,
      revocationSupported: true,
      securityBoundary: 'Google OAuth enforces token scopes and expiration; refresh tokens remain exclusively inside the ATAX Vault. Revocable via oauth2.googleapis.com/revoke.',
    },
    corsBrowserCompatible: true,
    inputSchema: {
      type: 'object',
      properties: {
        q: { type: 'string' },
        messageId: { type: 'string' },
      },
    },
    outputSchema: { type: 'object' },
  },
  {
    id: 'google.drive.read',
    provider: 'google',
    operation: 'drive.read',
    description: 'Read Google Drive files directly from www.googleapis.com using a narrowly scoped OAuth access token.',
    supportedModes: ['direct_delegated', 'mediated'],
    defaultMode: 'direct_delegated',
    directExecutionAvailable: true,
    mediationMandatory: false,
    allowedMethods: ['GET'],
    resourcePattern: '^drive:file:[a-zA-Z0-9_-]+$',
    requiredPermissions: ['https://www.googleapis.com/auth/drive.readonly'],
    requiredAccountIdentity: 'google_oauth_account',
    grantRequirements: {
      grantModes: ['single_use', 'reusable_window'],
      defaultGrantMode: 'reusable_window',
      defaultTtlSeconds: 180,
      maxTtlSeconds: 300,
      renewable: true,
      providerEnforcesUseLimit: false,
      revocationSupported: true,
      securityBoundary: 'Google OAuth enforces drive.readonly scope and token expiry; revocable via oauth2.googleapis.com/revoke.',
    },
    corsBrowserCompatible: true,
    inputSchema: {
      type: 'object',
      properties: { fileId: { type: 'string' } },
      required: ['fileId'],
    },
    outputSchema: { type: 'object' },
  },

  // ── Cloudflare ───────────────────────────────────────────────────────────
  {
    id: 'cloudflare.workers.inspect',
    provider: 'cloudflare',
    operation: 'workers.inspect',
    description: 'Inspect Cloudflare Worker deployments. Delegates only if a narrowly scoped short-lived token is configured; otherwise mediates.',
    supportedModes: ['direct_delegated', 'mediated'],
    defaultMode: 'mediated',
    directExecutionAvailable: true,
    mediationMandatory: false,
    allowedMethods: ['GET'],
    resourcePattern: '^account:[a-f0-9]{32}:worker:[a-z0-9-]+$',
    requiredPermissions: ['workers_scripts:read'],
    requiredAccountIdentity: 'cloudflare_account',
    grantRequirements: {
      grantModes: ['single_use', 'reusable_window'],
      defaultGrantMode: 'single_use',
      defaultTtlSeconds: 120,
      maxTtlSeconds: 300,
      renewable: false,
      providerEnforcesUseLimit: false,
      revocationSupported: false,
      securityBoundary: 'Account-wide Cloudflare API tokens are never delegated; direct mode requires a dedicated read-only scoped token.',
    },
    corsBrowserCompatible: false,
    inputSchema: {
      type: 'object',
      properties: {
        accountId: { type: 'string' },
        scriptId: { type: 'string' },
      },
      required: ['accountId', 'scriptId'],
    },
    outputSchema: { type: 'object' },
  },

  // ── Meta / Instagram ─────────────────────────────────────────────────────
  {
    id: 'meta.graph.read',
    provider: 'meta',
    operation: 'graph.read',
    description: 'Read Meta/Instagram Graph API objects. Direct only when user-scoped token suffices without appsecret_proof; otherwise mediated.',
    supportedModes: ['direct_delegated', 'mediated'],
    defaultMode: 'mediated',
    directExecutionAvailable: true,
    mediationMandatory: false,
    allowedMethods: ['GET'],
    resourcePattern: '^(?:ig|fb|meta):[a-zA-Z0-9_.:-]+$',
    requiredPermissions: ['instagram_basic'],
    requiredAccountIdentity: 'meta_oauth_account',
    grantRequirements: {
      grantModes: ['single_use', 'reusable_window'],
      defaultGrantMode: 'reusable_window',
      defaultTtlSeconds: 120,
      maxTtlSeconds: 300,
      renewable: false,
      providerEnforcesUseLimit: false,
      revocationSupported: false,
      securityBoundary: 'App secrets (for appsecret_proof) are never exposed to clients; operations requiring appsecret_proof are strictly mediated.',
    },
    corsBrowserCompatible: true,
    inputSchema: {
      type: 'object',
      properties: {
        nodeId: { type: 'string' },
        fields: { type: 'string' },
      },
      required: ['nodeId'],
    },
    outputSchema: { type: 'object' },
  },
]);

export function listProviderCapabilities(filter = {}) {
  const provider = filter?.provider ? String(filter.provider).trim().toLowerCase() : null;
  const mode = filter?.mode ? String(filter.mode).trim() : null;
  const directOnly = filter?.directOnly === true;
  return PROVIDER_CAPABILITY_REGISTRY.filter((cap) => {
    if (provider && cap.provider !== provider) return false;
    if (mode && !cap.supportedModes.includes(mode)) return false;
    if (directOnly && !cap.directExecutionAvailable) return false;
    return true;
  });
}

export function findProviderCapability(providerOrId, operation = null) {
  if (!providerOrId) return null;
  const key = String(providerOrId).trim().toLowerCase();
  if (!operation) {
    return PROVIDER_CAPABILITY_REGISTRY.find((cap) => cap.id === key) || null;
  }
  const op = String(operation).trim().toLowerCase();
  return PROVIDER_CAPABILITY_REGISTRY.find((cap) => cap.provider === key && cap.operation === op) || null;
}

export function validateCapabilityResource(capability, resource) {
  if (!capability || typeof resource !== 'string' || !resource.trim()) return false;
  if (/[\*{}\n\r]/.test(resource) || resource.length > 512) return false;
  try {
    return new RegExp(capability.resourcePattern).test(resource);
  } catch {
    return false;
  }
}

export function summarizeProviderCapabilities() {
  const byProvider = {};
  for (const cap of PROVIDER_CAPABILITY_REGISTRY) {
    if (!byProvider[cap.provider]) {
      byProvider[cap.provider] = {
        provider: cap.provider,
        total: 0,
        directDelegated: 0,
        directSigned: 0,
        mediatedOnly: 0,
        capabilities: [],
      };
    }
    const bucket = byProvider[cap.provider];
    bucket.total += 1;
    if (cap.defaultMode === EXECUTION_MODES.DIRECT_DELEGATED) bucket.directDelegated += 1;
    else if (cap.defaultMode === EXECUTION_MODES.DIRECT_SIGNED_OPERATION) bucket.directSigned += 1;
    else bucket.mediatedOnly += 1;
    bucket.capabilities.push({
      id: cap.id,
      operation: cap.operation,
      defaultMode: cap.defaultMode,
      maxTtlSeconds: cap.grantRequirements?.maxTtlSeconds ?? 0,
      providerEnforcesUseLimit: Boolean(cap.grantRequirements?.providerEnforcesUseLimit),
      revocationSupported: Boolean(cap.grantRequirements?.revocationSupported),
    });
  }
  return byProvider;
}
