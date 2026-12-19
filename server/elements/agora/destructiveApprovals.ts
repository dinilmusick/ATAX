import { sameOriginRequest } from '../../settingsControlPlane.ts';
import { loadMcpRuntimeConfig } from '../../../tools/atax-mcp/ledger-config.mjs';

export interface AgoraApprovalRouteResult {
  status: number;
  body: Record<string, unknown>;
}

export interface AgoraApprovalRouteRuntime {
  env: Record<string, string | undefined>;
  authenticate: (request: Request) => Promise<{ authenticated: boolean; ownerSubject?: string }>;
  fetcher?: typeof fetch;
}

const REPO_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const ALIAS_PATTERN = /^[A-Z][A-Z0-9_]{0,47}$/;

function getSupabaseConfig(env: Record<string, string | undefined>) {
  const url = String(env.SUPABASE_URL || env.ATAX_SUPABASE_URL || '').trim().replace(/\/+$/, '');
  const key = String(
    env.SUPABASE_SERVICE_ROLE_KEY || env.ATAX_SUPABASE_SECRET_KEY || env.SUPABASE_ANON_KEY || ''
  ).trim();
  return { url, key };
}

async function supabaseRest<T>(
  env: Record<string, string | undefined>,
  path: string,
  init: { method?: string; body?: unknown; prefer?: string } = {},
  fetcher: typeof fetch = fetch
): Promise<T> {
  const { url, key } = getSupabaseConfig(env);
  if (!url || !key) {
    throw new Error('Supabase substrate is not configured for Agora approvals.');
  }
  const headers: Record<string, string> = {
    apikey: key,
    Authorization: `Bearer ${key}`,
    Accept: 'application/json',
  };
  if (init.body !== undefined) headers['Content-Type'] = 'application/json';
  if (init.prefer) headers.Prefer = init.prefer;
  const res = await fetcher(`${url}/rest/v1/${path}`, {
    method: init.method || 'GET',
    headers,
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
  });
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`Agora approvals DB ${init.method || 'GET'} ${path} failed (${res.status}): ${text.slice(0, 240)}`);
  }
  return (text ? JSON.parse(text) : null) as T;
}

function resolveGithubTokenFromRuntime(
  runtimeEnv: Record<string, unknown>,
  requestedAlias?: string | null,
  repoOwner?: string
): { alias: string; token: string } {
  const entries = Object.entries(runtimeEnv)
    .filter(([k, v]) => k.startsWith('GH_KEY_') && typeof v === 'string' && v.length >= 16)
    .map(([k, v]) => ({ alias: k.slice('GH_KEY_'.length), token: v as string }));

  if (entries.length === 0) {
    throw new Error('No GitHub account credentials are available in ATAX Vault.');
  }

  const normalizedAlias = String(requestedAlias || '').trim().toUpperCase();
  if (normalizedAlias) {
    const exact = entries.find((e) => e.alias === normalizedAlias);
    if (!exact) {
      throw new Error(`Requested GitHub Vault account "${normalizedAlias}" was not found.`);
    }
    return exact;
  }

  if (repoOwner) {
    const ownerUpper = repoOwner.trim().toUpperCase().replace(/[^A-Z0-9_]/g, '_');
    const byOwner = entries.find((e) => e.alias === ownerUpper);
    if (byOwner) return byOwner;
  }

  if (entries.length === 1) return entries[0];
  throw new Error(
    `Multiple GitHub accounts configured (${entries.map((e) => e.alias).join(', ')}); specify account_alias.`
  );
}

async function executeGithubRepositoryDelete(
  env: Record<string, string | undefined>,
  repository: string,
  accountAlias: string | null,
  fetcher: typeof fetch = fetch
): Promise<Record<string, unknown>> {
  if (!REPO_PATTERN.test(repository)) {
    throw new Error(`Invalid repository identifier "${repository}". Expected owner/repo.`);
  }
  const [owner, repo] = repository.split('/');
  const runtimeEnv = (await loadMcpRuntimeConfig(env)) as Record<string, unknown>;
  const { alias, token } = resolveGithubTokenFromRuntime(runtimeEnv, accountAlias, owner);

  const ghHeaders = {
    Authorization: `Bearer ${token}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'atax-agora-approvals',
  };

  const delRes = await fetcher(
    `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`,
    { method: 'DELETE', headers: ghHeaders }
  );
  if (delRes.status !== 204 && delRes.status !== 200 && delRes.status !== 404) {
    const errText = await delRes.text().catch(() => '');
    throw new Error(
      `GitHub DELETE /repos/${owner}/${repo} failed (HTTP ${delRes.status}): ${errText.slice(0, 240)}`
    );
  }

  const verifyRes = await fetcher(
    `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`,
    { method: 'GET', headers: ghHeaders }
  );
  const verified404 = verifyRes.status === 404;

  return {
    deleted: verified404,
    repository,
    account: alias,
    deleteHttpStatus: delRes.status,
    verifyHttpStatus: verifyRes.status,
    verified404,
    verifiedAt: new Date().toISOString(),
  };
}

export async function dispatchAgoraApprovalRequest(
  request: Request,
  runtime: AgoraApprovalRouteRuntime
): Promise<AgoraApprovalRouteResult | null> {
  const url = new URL(request.url);
  const path = url.pathname;
  if (!path.startsWith('/api/agora/approvals')) return null;

  const method = request.method.toUpperCase();
  const fetcher = runtime.fetcher || fetch;

  if (method !== 'GET' && method !== 'HEAD') {
    if (!sameOriginRequest(request)) {
      return { status: 403, body: { ok: false, error: 'Cross-origin Agora approval mutation rejected.' } };
    }
    const auth = await runtime.authenticate(request);
    if (!auth.authenticated) {
      return {
        status: 401,
        body: { ok: false, error: 'Operator authentication required to confirm or reject Agora approvals.' },
      };
    }
  }

  try {
    // GET /api/agora/approvals
    if (path === '/api/agora/approvals' && method === 'GET') {
      const statusFilter = url.searchParams.get('status')?.trim();
      const limit = Math.min(100, Math.max(1, Number(url.searchParams.get('limit') || 30)));
      const query = statusFilter
        ? `agora_approval_requests?status=eq.${encodeURIComponent(statusFilter)}&order=created_at.desc&limit=${limit}`
        : `agora_approval_requests?order=created_at.desc&limit=${limit}`;
      const rows = await supabaseRest<Array<Record<string, unknown>>>(runtime.env, query, {}, fetcher);
      const list = Array.isArray(rows) ? rows : [];
      const pendingCount = list.filter((r) => r.status === 'pending').length;
      return { status: 200, body: { ok: true, pendingCount, approvals: list } };
    }

    // POST /api/agora/approvals
    if (path === '/api/agora/approvals' && method === 'POST') {
      const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
      const actionType = String(body.actionType || body.action_type || 'github_repository_delete').trim();
      const targetResource = String(body.targetResource || body.target_resource || body.repository || '').trim();
      if (!targetResource) {
        return { status: 400, body: { ok: false, error: 'targetResource (or repository) is required.' } };
      }
      if (actionType === 'github_repository_delete' && !REPO_PATTERN.test(targetResource)) {
        return { status: 400, body: { ok: false, error: 'Repository must be in owner/repo format.' } };
      }
      const accountAliasRaw = String(body.accountAlias || body.account_alias || body.account || '').trim().toUpperCase();
      if (accountAliasRaw && !ALIAS_PATTERN.test(accountAliasRaw)) {
        return { status: 400, body: { ok: false, error: 'Invalid account_alias format.' } };
      }
      const now = new Date().toISOString();
      const id = `agap_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
      const record = {
        id,
        owner_subject: 'atax-operator',
        action_type: actionType,
        title: String(body.title || `Delete GitHub repository ${targetResource}`).trim(),
        description: String(
          body.description ||
            `Permanent deletion of repository ${targetResource}. This action cannot be undone once confirmed.`
        ).trim(),
        target_resource: targetResource,
        account_alias: accountAliasRaw || null,
        payload: typeof body.payload === 'object' && body.payload !== null ? body.payload : { repository: targetResource, account: accountAliasRaw || null },
        status: 'pending',
        requested_by: String(body.requestedBy || body.requested_by || 'mcp-client').trim(),
        reason: String(body.reason || '').trim(),
        created_at: now,
        updated_at: now,
      };
      const created = await supabaseRest<Array<Record<string, unknown>>>(
        runtime.env,
        'agora_approval_requests',
        { method: 'POST', prefer: 'return=representation', body: record },
        fetcher
      );
      return {
        status: 201,
        body: { ok: true, approval: Array.isArray(created) && created[0] ? created[0] : record },
      };
    }

    // POST /api/agora/approvals/:id/confirm
    const confirmMatch = path.match(/^\/api\/agora\/approvals\/([^/]+)\/confirm$/);
    if (confirmMatch && method === 'POST') {
      const approvalId = decodeURIComponent(confirmMatch[1]);
      const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
      const rows = await supabaseRest<Array<Record<string, unknown>>>(
        runtime.env,
        `agora_approval_requests?id=eq.${encodeURIComponent(approvalId)}&limit=1`,
        {},
        fetcher
      );
      const approval = Array.isArray(rows) && rows[0] ? rows[0] : null;
      if (!approval) {
        return { status: 404, body: { ok: false, error: `Approval request "${approvalId}" not found.` } };
      }
      if (approval.status !== 'pending') {
        return {
          status: 409,
          body: { ok: false, error: `Approval request "${approvalId}" is already ${approval.status}.`, approval },
        };
      }

      const auth = await runtime.authenticate(request);
      const decisionBy = auth.ownerSubject || 'atax-operator';
      const decisionNote = String(body.note || '').trim() || null;
      const now = new Date().toISOString();

      try {
        let executionResult: Record<string, unknown>;
        if (approval.action_type === 'github_repository_delete') {
          executionResult = await executeGithubRepositoryDelete(
            runtime.env,
            String(approval.target_resource || ''),
            approval.account_alias ? String(approval.account_alias) : null,
            fetcher
          );
        } else {
          throw new Error(`Unsupported Agora approval action_type "${String(approval.action_type)}".`);
        }

        const updated = await supabaseRest<Array<Record<string, unknown>>>(
          runtime.env,
          `agora_approval_requests?id=eq.${encodeURIComponent(approvalId)}`,
          {
            method: 'PATCH',
            prefer: 'return=representation',
            body: {
              status: 'executed',
              decision_by: decisionBy,
              decision_at: now,
              decision_note: decisionNote,
              execution_result: executionResult,
              error_message: null,
              updated_at: now,
            },
          },
          fetcher
        );
        return {
          status: 200,
          body: {
            ok: true,
            approval: Array.isArray(updated) && updated[0] ? updated[0] : { ...approval, status: 'executed', execution_result: executionResult },
            executionResult,
          },
        };
      } catch (execErr) {
        const message = execErr instanceof Error ? execErr.message : 'Execution failed.';
        await supabaseRest(
          runtime.env,
          `agora_approval_requests?id=eq.${encodeURIComponent(approvalId)}`,
          {
            method: 'PATCH',
            body: {
              status: 'failed',
              decision_by: decisionBy,
              decision_at: now,
              decision_note: decisionNote,
              error_message: message,
              updated_at: new Date().toISOString(),
            },
          },
          fetcher
        ).catch(() => {});
        return { status: 500, body: { ok: false, error: message } };
      }
    }

    // POST /api/agora/approvals/:id/reject
    const rejectMatch = path.match(/^\/api\/agora\/approvals\/([^/]+)\/reject$/);
    if (rejectMatch && method === 'POST') {
      const approvalId = decodeURIComponent(rejectMatch[1]);
      const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
      const rows = await supabaseRest<Array<Record<string, unknown>>>(
        runtime.env,
        `agora_approval_requests?id=eq.${encodeURIComponent(approvalId)}&limit=1`,
        {},
        fetcher
      );
      const approval = Array.isArray(rows) && rows[0] ? rows[0] : null;
      if (!approval) {
        return { status: 404, body: { ok: false, error: `Approval request "${approvalId}" not found.` } };
      }
      if (approval.status !== 'pending') {
        return {
          status: 409,
          body: { ok: false, error: `Approval request "${approvalId}" is already ${approval.status}.`, approval },
        };
      }
      const auth = await runtime.authenticate(request);
      const now = new Date().toISOString();
      const updated = await supabaseRest<Array<Record<string, unknown>>>(
        runtime.env,
        `agora_approval_requests?id=eq.${encodeURIComponent(approvalId)}`,
        {
          method: 'PATCH',
          prefer: 'return=representation',
          body: {
            status: 'rejected',
            decision_by: auth.ownerSubject || 'atax-operator',
            decision_at: now,
            decision_note: String(body.note || '').trim() || 'Rejected by operator in Agora.',
            updated_at: now,
          },
        },
        fetcher
      );
      return {
        status: 200,
        body: { ok: true, approval: Array.isArray(updated) && updated[0] ? updated[0] : { ...approval, status: 'rejected' } },
      };
    }

    return { status: 404, body: { ok: false, error: `Unknown Agora approval endpoint: ${method} ${path}` } };
  } catch (err) {
    return {
      status: 500,
      body: { ok: false, error: err instanceof Error ? err.message : 'Agora approval request failed.' },
    };
  }
}
