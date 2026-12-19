/**
 * MCP Capability tools for Agora-confirmed destructive actions (e.g. whole-repository deletion).
 *
 * Security invariant:
 *   MCP clients NEVER execute destructive repository deletion directly.
 *   `atax_github_repository_delete_request` creates a `pending` approval card
 *   on the Agora tab of the ATAX app. Only after the user explicitly clicks
 *   Confirm on the Agora tab does the ATAX backend execute the deletion via
 *   the Vault-brokered GitHub token and record a 404 verification receipt.
 */

const REPO_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const ALIAS_PATTERN = /^[A-Z][A-Z0-9_]{0,47}$/;

const tool = (name, description, scope, inputSchema, invoke) => ({
  name,
  description,
  scope,
  inputSchema,
  invoke,
});

const schema = (properties = {}, required = []) => ({
  type: 'object',
  properties,
  required,
  additionalProperties: false,
});

function resolveRuntimeCtx(db, principal, ctx) {
  let base;
  if (ctx && typeof ctx === 'object') {
    base = principal && !ctx.principal ? { ...ctx, principal } : { ...ctx };
  } else if (db && typeof db === 'object' && ('env' in db || 'fetcher' in db || 'principal' in db)) {
    base = principal && !db.principal ? { ...db, principal } : { ...db };
  } else {
    base = principal ? { principal } : {};
  }
  if (db && typeof db.request === 'function' && !base.db) {
    base.db = db;
  }
  return base;
}

function getSupabaseConfig(ctx) {
  const env = ctx?.env || {};
  const url = String(env.SUPABASE_URL || env.ATAX_SUPABASE_URL || '').trim().replace(/\/+$/, '');
  const key = String(
    env.SUPABASE_SERVICE_ROLE_KEY || env.ATAX_SUPABASE_SECRET_KEY || env.SUPABASE_ANON_KEY || ''
  ).trim();
  return { url, key };
}

async function supabaseRest(ctx, path, { method = 'GET', body = undefined, prefer = null } = {}) {
  if (ctx?.db && typeof ctx.db.request === 'function') {
    const headers = {};
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (prefer) headers.Prefer = prefer;
    return ctx.db.request(path, {
      method,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      headers: Object.keys(headers).length > 0 ? headers : undefined,
    });
  }
  const { url, key } = getSupabaseConfig(ctx);
  if (!url || !key) {
    throw new Error('Agora approvals Supabase ledger is not configured (missing SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY).');
  }
  const doFetch = typeof ctx?.fetcher === 'function' ? ctx.fetcher : fetch;
  const headers = {
    apikey: key,
    Authorization: `Bearer ${key}`,
    Accept: 'application/json',
  };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (prefer) headers.Prefer = prefer;
  const resp = await doFetch(`${url}/rest/v1/${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await resp.text();
  if (!resp.ok) {
    throw new Error(`Agora approvals Supabase REST ${method} ${path} failed (${resp.status}): ${text.slice(0, 240)}`);
  }
  return text ? JSON.parse(text) : null;
}

export const agoraApprovalTools = [
  tool(
    'atax_github_repository_delete_request',
    'Request permanent deletion of a GitHub repository via the Agora confirmation workflow. NEVER deletes immediately: queues a pending confirmation card on the Agora tab of the ATAX app. Deletion executes only after the user explicitly confirms it in Agora.',
    'atax:write',
    schema(
      {
        repository: {
          type: 'string',
          minLength: 3,
          maxLength: 200,
          description: 'Target GitHub repository in owner/repo format (e.g. "dinilmusick/my-old-app").',
        },
        account: {
          type: 'string',
          maxLength: 48,
          description: 'Optional GitHub Vault account alias (e.g. "DINILMUSICK"). Recommended when multiple GitHub accounts are configured.',
        },
        reason: {
          type: 'string',
          maxLength: 500,
          description: 'Human-readable reason explaining why this repository should be deleted (shown to the user on the Agora confirmation card).',
        },
        requested_by: {
          type: 'string',
          maxLength: 128,
          description: 'Optional label identifying the requesting MCP client or workflow.',
        },
      },
      ['repository']
    ),
    async (args, db, principal, rawCtx) => {
      const ctx = resolveRuntimeCtx(db, principal, rawCtx);
      const repository = String(args?.repository || '').trim();
      if (!REPO_PATTERN.test(repository)) {
        throw new Error(`Invalid repository "${repository}". Expected owner/repo format.`);
      }
      const accountAlias = String(args?.account || '').trim().toUpperCase();
      if (accountAlias && !ALIAS_PATTERN.test(accountAlias)) {
        throw new Error(`Invalid GitHub account alias "${args.account}".`);
      }
      const reason = String(args?.reason || '').trim() || 'Requested via ATAX MCP workflow.';
      const requestedBy = String(args?.requested_by || ctx?.principal?.id || 'mcp-client').trim();
      const now = new Date().toISOString();
      const id = `agap_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;

      const record = {
        id,
        owner_subject: 'atax-operator',
        action_type: 'github_repository_delete',
        title: `Delete GitHub repository ${repository}`,
        description: `Permanent deletion of repository ${repository}. Confirming in Agora will delete this repository via ATAX Vault credentials and verify HTTP 404.`,
        target_resource: repository,
        account_alias: accountAlias || null,
        payload: { repository, account: accountAlias || null },
        status: 'pending',
        requested_by: requestedBy,
        reason,
        created_at: now,
        updated_at: now,
      };

      const created = await supabaseRest(ctx, 'agora_approval_requests', {
        method: 'POST',
        prefer: 'return=representation',
        body: record,
      });
      const row = Array.isArray(created) && created[0] ? created[0] : record;

      return {
        ok: true,
        operation: 'github_repository_delete_request',
        approvalId: row.id,
        status: row.status,
        actionType: row.action_type,
        repository: row.target_resource,
        account: row.account_alias,
        reason: row.reason,
        createdAt: row.created_at,
        requiresUserConfirmationInAgora: true,
        nextStep:
          'Open the Agora tab in the ATAX app and click "Confirm & Delete" (or "Reject") on this request. Poll atax_agora_approval_status with approval_id to verify completion.',
      };
    }
  ),

  tool(
    'atax_agora_approval_status',
    'Inspect the status and execution receipt of an Agora destructive-action confirmation request (pending, executed, rejected, or failed).',
    'atax:read',
    schema(
      {
        approval_id: {
          type: 'string',
          minLength: 4,
          maxLength: 128,
          description: 'Agora approval request ID (e.g. agap_...).',
        },
      },
      ['approval_id']
    ),
    async (args, db, principal, rawCtx) => {
      const ctx = resolveRuntimeCtx(db, principal, rawCtx);
      const approvalId = String(args?.approval_id || '').trim();
      const rows = await supabaseRest(
        ctx,
        `agora_approval_requests?id=eq.${encodeURIComponent(approvalId)}&limit=1`
      );
      const row = Array.isArray(rows) && rows[0] ? rows[0] : null;
      if (!row) {
        return { ok: false, error: `Agora approval request "${approvalId}" not found.` };
      }
      return {
        ok: true,
        operation: 'agora_approval_status',
        approvalId: row.id,
        status: row.status,
        actionType: row.action_type,
        title: row.title,
        targetResource: row.target_resource,
        account: row.account_alias,
        reason: row.reason,
        decisionBy: row.decision_by,
        decisionAt: row.decision_at,
        decisionNote: row.decision_note,
        executionResult: row.execution_result,
        errorMessage: row.error_message,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      };
    }
  ),

  tool(
    'atax_agora_approvals_list',
    'List pending and recent Agora destructive-action confirmation requests.',
    'atax:read',
    schema({
      status: {
        type: 'string',
        enum: ['pending', 'executed', 'rejected', 'failed'],
        description: 'Optional status filter.',
      },
      limit: {
        type: 'integer',
        minimum: 1,
        maximum: 100,
      },
    }),
    async (args, db, principal, rawCtx) => {
      const ctx = resolveRuntimeCtx(db, principal, rawCtx);
      const limit = Number(args?.limit || 25);
      const filter = args?.status ? `status=eq.${encodeURIComponent(args.status)}&` : '';
      const rows = await supabaseRest(
        ctx,
        `agora_approval_requests?${filter}order=created_at.desc&limit=${limit}`
      );
      const list = Array.isArray(rows) ? rows : [];
      return {
        ok: true,
        operation: 'agora_approvals_list',
        pendingCount: list.filter((r) => r.status === 'pending').length,
        count: list.length,
        approvals: list,
      };
    }
  ),
];
