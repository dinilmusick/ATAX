import {resolveProviderAccount} from './provider-accounts.mjs';

const SUPABASE_API = 'https://api.supabase.com/v1';
const SLUG_OR_ID = /^[A-Za-z0-9_-]{1,128}$/;
const PROJECT_REF = /^[a-z]{20}$/;
const VERSION = /^[A-Za-z0-9_.-]{1,64}$/;
const SECRET_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
const FUNCTION_SLUG = /^[a-z0-9][a-z0-9_-]{0,127}$/;
const BUCKET_ID = /^[A-Za-z0-9._-]{1,128}$/;

const tool = (name, description, scope, inputSchema, invoke) => ({name, description, scope, inputSchema, invoke});
const schema = (properties = {}, required = []) => ({type: 'object', properties, required, additionalProperties: false});
const accountArg = {
  type: 'string',
  maxLength: 48,
  description: 'Optional named Supabase account alias (SUPABASE_KEY_<ALIAS>); required when multiple accounts are configured',
};
const supaSchema = (other = {}, required = []) => schema({account: accountArg, ...other}, required);

function assertProjectRef(val) {
  const ref = String(val || '').trim();
  if (!PROJECT_REF.test(ref)) throw new Error('Valid 20-character lowercase Supabase project_ref is required');
  return ref;
}

function assertSlugOrId(val, label) {
  const s = String(val || '').trim();
  if (!s || !SLUG_OR_ID.test(s)) throw new Error(`Valid ${label} is required`);
  return s;
}

function resolveOrgSlug(ctx, selected, requestedOrgSlug) {
  const configured = ctx.env['SUPABASE_ORG_SLUG_' + selected.alias];
  const slug = requestedOrgSlug ? String(requestedOrgSlug).trim() : configured;
  if (!slug) return null;
  if (!SLUG_OR_ID.test(slug)) throw new Error('Invalid Supabase organization slug');
  if (configured && requestedOrgSlug && slug !== configured) {
    throw new Error('Supabase organization slug differs from configured account binding');
  }
  return slug;
}

async function supabaseRequest(fetcher, path, token, {method = 'GET', body} = {}) {
  const res = await fetcher(`${SUPABASE_API}${path}`, {
    method,
    redirect: 'manual',
    headers: {
      authorization: `Bearer ${token}`,
      accept: 'application/json',
      'user-agent': 'atax-mcp-control-plane',
      ...(body === undefined ? {} : {'content-type': 'application/json'}),
    },
    ...(body === undefined ? {} : {body: JSON.stringify(body)}),
  });
  let parsed = null;
  if (res.status !== 204) {
    const rawText = await res.text();
    if (rawText && rawText.trim().length > 0) {
      try {
        parsed = JSON.parse(rawText);
      } catch {
        if (res.ok) throw new Error('Supabase API returned invalid JSON');
      }
    }
  }
  if (!res.ok) {
    const msg = parsed?.message || parsed?.error || `HTTP ${res.status}`;
    throw new Error(`Supabase API request failed (HTTP ${res.status}: ${String(msg).slice(0, 200)})`);
  }
  return parsed;
}

async function safeSupabaseGet(fetcher, path, token) {
  try {
    return {ok: true, data: await supabaseRequest(fetcher, path, token)};
  } catch (err) {
    return {ok: false, error: err instanceof Error ? err.message : String(err), data: null};
  }
}

async function supabaseAccountGet(a, _db, p, ctx) {
  const selected = resolveProviderAccount(ctx.env, p, 'supabase', a.account);
  const orgs = await supabaseRequest(ctx.fetcher, '/organizations', selected.token);
  return {
    operation: 'supabase_account_get',
    account: selected.alias,
    configured_org_slug: ctx.env['SUPABASE_ORG_SLUG_' + selected.alias] || null,
    organizations: Array.isArray(orgs)
      ? orgs.slice(0, 50).map(o => ({id: o.id ?? null, slug: o.slug ?? null, name: o.name ?? null}))
      : [],
  };
}

async function supabaseUsageGet(a, _db, p, ctx) {
  const selected = resolveProviderAccount(ctx.env, p, 'supabase', a.account);
  const requestedOrg = resolveOrgSlug(ctx, selected, a.org_slug);
  const orgsRaw = await supabaseRequest(ctx.fetcher, '/organizations', selected.token);
  const orgs = Array.isArray(orgsRaw) ? orgsRaw : [];
  const targetOrgSlug = requestedOrg || orgs[0]?.slug || orgs[0]?.id || null;

  const [orgRes, entRes, projectsRaw] = await Promise.all([
    targetOrgSlug ? safeSupabaseGet(ctx.fetcher, `/organizations/${encodeURIComponent(targetOrgSlug)}`, selected.token) : Promise.resolve({ok: false, data: null}),
    targetOrgSlug ? safeSupabaseGet(ctx.fetcher, `/organizations/${encodeURIComponent(targetOrgSlug)}/entitlements`, selected.token) : Promise.resolve({ok: false, data: null}),
    supabaseRequest(ctx.fetcher, '/projects', selected.token),
  ]);

  const allProjects = Array.isArray(projectsRaw) ? projectsRaw : [];
  const projects = targetOrgSlug
    ? allProjects.filter(pr => pr.organization_slug === targetOrgSlug || pr.organization_id === targetOrgSlug)
    : allProjects;

  const activeProjects = projects.filter(pr => pr.status && !['INACTIVE', 'PAUSING', 'REMOVED'].includes(pr.status));
  const targetRef = a.project_ref
    ? assertProjectRef(a.project_ref)
    : activeProjects[0]?.id || activeProjects[0]?.ref || projects[0]?.id || projects[0]?.ref || null;

  let apiCounts = null;
  let apiRequestsCount = null;
  let diskUtil = null;
  if (targetRef) {
    const qs = a.interval ? `?interval=${encodeURIComponent(a.interval)}` : '';
    const [countsRes, reqCountRes, diskRes] = await Promise.all([
      safeSupabaseGet(ctx.fetcher, `/projects/${encodeURIComponent(targetRef)}/analytics/endpoints/usage.api-counts${qs}`, selected.token),
      safeSupabaseGet(ctx.fetcher, `/projects/${encodeURIComponent(targetRef)}/analytics/endpoints/usage.api-requests-count`, selected.token),
      safeSupabaseGet(ctx.fetcher, `/projects/${encodeURIComponent(targetRef)}/config/disk/util`, selected.token),
    ]);
    if (countsRes.ok) apiCounts = countsRes.data;
    if (reqCountRes.ok) apiRequestsCount = reqCountRes.data;
    if (diskRes.ok) diskUtil = diskRes.data;
  }

  const countRows = Array.isArray(apiCounts?.result) ? apiCounts.result : Array.isArray(apiCounts) ? apiCounts : [];
  const totalObservedApiRequests = countRows.reduce((sum, r) => (
    sum +
    Number(r?.total_rest_requests || 0) +
    Number(r?.total_auth_requests || 0) +
    Number(r?.total_storage_requests || 0) +
    Number(r?.total_realtime_requests || 0) +
    Number(r?.count || 0)
  ), 0);

  const plan = orgRes.data?.plan ?? null;
  const freeActiveLimit = plan === 'free' || !plan ? 2 : null;

  return {
    operation: 'supabase_usage_get',
    account: selected.alias,
    organization: {
      slug: targetOrgSlug,
      name: orgRes.data?.name ?? orgs.find(o => o.slug === targetOrgSlug || o.id === targetOrgSlug)?.name ?? null,
      plan,
      opt_in_tags: orgRes.data?.opt_in_tags ?? null,
    },
    entitlements: entRes.data ?? null,
    projects_quota: {
      total_projects: projects.length,
      active_projects: activeProjects.length,
      paused_or_inactive_projects: projects.length - activeProjects.length,
      free_active_project_limit: freeActiveLimit,
      free_active_projects_remaining: freeActiveLimit !== null ? Math.max(0, freeActiveLimit - activeProjects.length) : null,
    },
    project_usage: targetRef
      ? {
          project_ref: targetRef,
          observed_api_requests: totalObservedApiRequests,
          api_counts_buckets: countRows.slice(0, 50),
          api_requests_count: apiRequestsCount?.result ?? apiRequestsCount ?? null,
          disk_utilization: diskUtil,
        }
      : null,
  };
}

async function supabaseRegionsList(a, _db, p, ctx) {
  const selected = resolveProviderAccount(ctx.env, p, 'supabase', a.account);
  const orgSlug = resolveOrgSlug(ctx, selected, a.org_slug);
  const qs = orgSlug ? `?organization_slug=${encodeURIComponent(orgSlug)}` : '';
  const data = await supabaseRequest(ctx.fetcher, `/projects/available-regions${qs}`, selected.token);
  return {
    operation: 'supabase_regions_list',
    account: selected.alias,
    org_slug: orgSlug,
    regions: data,
  };
}

async function supabaseProjectsList(a, _db, p, ctx) {
  const selected = resolveProviderAccount(ctx.env, p, 'supabase', a.account);
  const orgSlug = resolveOrgSlug(ctx, selected, a.org_slug);
  const projects = await supabaseRequest(ctx.fetcher, '/projects', selected.token);
  const list = Array.isArray(projects) ? projects : [];
  const filtered = orgSlug ? list.filter(pr => pr.organization_slug === orgSlug || pr.organization_id === orgSlug) : list;
  return {
    operation: 'supabase_projects_list',
    account: selected.alias,
    org_slug: orgSlug,
    projects: filtered.slice(0, a.limit ?? 50).map(pr => ({
      ref: pr.id ?? pr.ref ?? null,
      name: pr.name ?? null,
      organization_slug: pr.organization_slug ?? null,
      organization_id: pr.organization_id ?? null,
      region: pr.region ?? null,
      status: pr.status ?? null,
      created_at: pr.created_at ?? null,
    })),
  };
}

async function supabaseProjectGet(a, _db, p, ctx) {
  const selected = resolveProviderAccount(ctx.env, p, 'supabase', a.account);
  const ref = assertProjectRef(a.project_ref);
  const pr = await supabaseRequest(ctx.fetcher, `/projects/${encodeURIComponent(ref)}`, selected.token);
  return {
    operation: 'supabase_project_get',
    account: selected.alias,
    project: {
      ref: pr?.id ?? ref,
      name: pr?.name ?? null,
      organization_slug: pr?.organization_slug ?? null,
      organization_id: pr?.organization_id ?? null,
      region: pr?.region ?? null,
      status: pr?.status ?? null,
      database: pr?.database ? {host: pr.database.host ?? null, version: pr.database.version ?? null} : null,
      created_at: pr?.created_at ?? null,
    },
  };
}

async function supabaseProjectCreate(a, _db, p, ctx) {
  const selected = resolveProviderAccount(ctx.env, p, 'supabase', a.account);
  const orgSlug = resolveOrgSlug(ctx, selected, a.org_slug);
  if (!orgSlug) throw new Error('org_slug (or SUPABASE_ORG_SLUG_<ALIAS>) is required');
  const name = String(a.name || '').trim();
  const region = String(a.region || '').trim();
  const dbPass = String(a.db_pass || '');
  if (!name || !region || !dbPass) throw new Error('name, region, and db_pass are required');
  const pr = await supabaseRequest(ctx.fetcher, '/projects', selected.token, {
    method: 'POST',
    body: {name, organization_id: orgSlug, region, db_pass: dbPass},
  });
  return {
    operation: 'supabase_project_create',
    account: selected.alias,
    project: {
      ref: pr?.id ?? null,
      name: pr?.name ?? name,
      organization_slug: pr?.organization_slug ?? orgSlug,
      region: pr?.region ?? region,
      status: pr?.status ?? null,
      created_at: pr?.created_at ?? null,
    },
  };
}

async function supabaseProjectUpdate(a, _db, p, ctx) {
  const selected = resolveProviderAccount(ctx.env, p, 'supabase', a.account);
  const ref = assertProjectRef(a.project_ref);
  const name = String(a.name || '').trim();
  if (!name) throw new Error('name is required');
  const pr = await supabaseRequest(ctx.fetcher, `/projects/${encodeURIComponent(ref)}`, selected.token, {
    method: 'PATCH',
    body: {name},
  });
  return {
    operation: 'supabase_project_update',
    account: selected.alias,
    project: {
      ref: pr?.id ?? pr?.ref ?? ref,
      name: pr?.name ?? name,
      status: pr?.status ?? null,
    },
  };
}

async function supabaseProjectDelete(a, _db, p, ctx) {
  const selected = resolveProviderAccount(ctx.env, p, 'supabase', a.account);
  const ref = assertProjectRef(a.project_ref);
  const res = await supabaseRequest(ctx.fetcher, `/projects/${encodeURIComponent(ref)}`, selected.token, {
    method: 'DELETE',
  });
  return {
    operation: 'supabase_project_delete',
    account: selected.alias,
    project_ref: ref,
    deleted: true,
    result: res,
  };
}

async function supabaseProjectLifecycle(a, _db, p, ctx) {
  const selected = resolveProviderAccount(ctx.env, p, 'supabase', a.account);
  const ref = assertProjectRef(a.project_ref);
  const action = String(a.action || '').trim();
  const pathSuffix = action === 'cancel_restore' ? 'restore/cancel' : action;
  if (!['pause', 'restore', 'restart', 'restore/cancel'].includes(pathSuffix)) {
    throw new Error('Unsupported project lifecycle action (use pause, restore, restart, or cancel_restore)');
  }
  const res = await supabaseRequest(ctx.fetcher, `/projects/${encodeURIComponent(ref)}/${pathSuffix}`, selected.token, {
    method: 'POST',
  });
  return {
    operation: `supabase_project_${action}`,
    account: selected.alias,
    project_ref: ref,
    result: res,
  };
}

async function supabaseApiKeysList(a, _db, p, ctx) {
  const selected = resolveProviderAccount(ctx.env, p, 'supabase', a.account);
  const ref = assertProjectRef(a.project_ref);
  const keys = await supabaseRequest(ctx.fetcher, `/projects/${encodeURIComponent(ref)}/api-keys`, selected.token);
  return {
    operation: 'supabase_api_keys_list',
    account: selected.alias,
    project_ref: ref,
    keys: Array.isArray(keys)
      ? keys.slice(0, 50).map(k => ({
          id: k.id ?? null,
          name: k.name ?? null,
          type: k.type ?? null,
          prefix: k.prefix ?? null,
          disabled: Boolean(k.disabled),
        }))
      : [],
  };
}

async function supabaseQuerySql(a, _db, p, ctx) {
  const selected = resolveProviderAccount(ctx.env, p, 'supabase', a.account);
  const ref = assertProjectRef(a.project_ref);
  const query = String(a.query || '').trim();
  if (!query) throw new Error('query is required');
  const endpoint = a.read_only ? 'database/query/read-only' : 'database/query';
  const rows = await supabaseRequest(ctx.fetcher, `/projects/${encodeURIComponent(ref)}/${endpoint}`, selected.token, {
    method: 'POST',
    body: {query},
  });
  return {
    operation: a.read_only ? 'supabase_sql_read_only' : 'supabase_sql_query',
    account: selected.alias,
    project_ref: ref,
    rows: Array.isArray(rows) ? rows.slice(0, a.max_rows ?? 200) : rows,
  };
}

async function supabaseMigrationsList(a, _db, p, ctx) {
  const selected = resolveProviderAccount(ctx.env, p, 'supabase', a.account);
  const ref = assertProjectRef(a.project_ref);
  const migrations = await supabaseRequest(ctx.fetcher, `/projects/${encodeURIComponent(ref)}/database/migrations`, selected.token);
  return {
    operation: 'supabase_migrations_list',
    account: selected.alias,
    project_ref: ref,
    migrations: Array.isArray(migrations) ? migrations.slice(0, 100) : migrations,
  };
}

async function supabaseMigrationApply(a, _db, p, ctx) {
  const selected = resolveProviderAccount(ctx.env, p, 'supabase', a.account);
  const ref = assertProjectRef(a.project_ref);
  const query = String(a.query || '').trim();
  if (!query) throw new Error('query is required');
  const body = {query};
  if (a.name) body.name = String(a.name).trim();
  if (a.rollback) body.rollback = String(a.rollback);
  const result = await supabaseRequest(ctx.fetcher, `/projects/${encodeURIComponent(ref)}/database/migrations`, selected.token, {
    method: 'POST',
    body,
  });
  return {
    operation: 'supabase_migration_apply',
    account: selected.alias,
    project_ref: ref,
    result,
  };
}

async function supabaseMigrationRollback(a, _db, p, ctx) {
  const selected = resolveProviderAccount(ctx.env, p, 'supabase', a.account);
  const ref = assertProjectRef(a.project_ref);
  const gte = String(a.gte || '').trim();
  if (!VERSION.test(gte)) throw new Error('Valid migration version (gte) is required');
  const result = await supabaseRequest(
    ctx.fetcher,
    `/projects/${encodeURIComponent(ref)}/database/migrations?gte=${encodeURIComponent(gte)}`,
    selected.token,
    {method: 'DELETE'}
  );
  return {
    operation: 'supabase_migration_rollback',
    account: selected.alias,
    project_ref: ref,
    gte,
    result,
  };
}

async function supabaseBranchesList(a, _db, p, ctx) {
  const selected = resolveProviderAccount(ctx.env, p, 'supabase', a.account);
  const ref = assertProjectRef(a.project_ref);
  const branches = await supabaseRequest(ctx.fetcher, `/projects/${encodeURIComponent(ref)}/branches`, selected.token);
  return {
    operation: 'supabase_branches_list',
    account: selected.alias,
    project_ref: ref,
    branches: Array.isArray(branches) ? branches.slice(0, 50) : branches,
  };
}

async function supabaseBranchCreate(a, _db, p, ctx) {
  const selected = resolveProviderAccount(ctx.env, p, 'supabase', a.account);
  const ref = assertProjectRef(a.project_ref);
  const branchName = String(a.branch_name || '').trim();
  if (!branchName) throw new Error('branch_name is required');
  const body = {branch_name: branchName};
  if (a.git_branch !== undefined) body.git_branch = String(a.git_branch).trim();
  if (a.persistent !== undefined) body.persistent = Boolean(a.persistent);
  if (a.with_data !== undefined) body.with_data = Boolean(a.with_data);
  if (a.region !== undefined) body.region = String(a.region).trim();
  const branch = await supabaseRequest(ctx.fetcher, `/projects/${encodeURIComponent(ref)}/branches`, selected.token, {
    method: 'POST',
    body,
  });
  return {
    operation: 'supabase_branch_create',
    account: selected.alias,
    project_ref: ref,
    branch,
  };
}

async function supabaseBranchUpdate(a, _db, p, ctx) {
  const selected = resolveProviderAccount(ctx.env, p, 'supabase', a.account);
  const branchId = assertSlugOrId(a.branch_id_or_ref, 'branch_id_or_ref');
  const body = {};
  if (a.branch_name !== undefined) body.branch_name = String(a.branch_name).trim();
  if (a.git_branch !== undefined) body.git_branch = String(a.git_branch).trim();
  if (a.persistent !== undefined) body.persistent = Boolean(a.persistent);
  if (a.status !== undefined) body.status = String(a.status).trim();
  if (Object.keys(body).length === 0) throw new Error('At least one branch field to update is required');
  const branch = await supabaseRequest(ctx.fetcher, `/branches/${encodeURIComponent(branchId)}`, selected.token, {
    method: 'PATCH',
    body,
  });
  return {
    operation: 'supabase_branch_update',
    account: selected.alias,
    branch_id_or_ref: branchId,
    branch,
  };
}

async function supabaseBranchDelete(a, _db, p, ctx) {
  const selected = resolveProviderAccount(ctx.env, p, 'supabase', a.account);
  const branchId = assertSlugOrId(a.branch_id_or_ref, 'branch_id_or_ref');
  await supabaseRequest(ctx.fetcher, `/branches/${encodeURIComponent(branchId)}`, selected.token, {
    method: 'DELETE',
  });
  return {
    operation: 'supabase_branch_delete',
    account: selected.alias,
    branch_id_or_ref: branchId,
    deleted: true,
  };
}

async function supabaseBranchAction(a, _db, p, ctx) {
  const selected = resolveProviderAccount(ctx.env, p, 'supabase', a.account);
  const branchId = assertSlugOrId(a.branch_id_or_ref, 'branch_id_or_ref');
  const action = String(a.action || '').trim();
  if (!['merge', 'push', 'reset', 'restore'].includes(action)) {
    throw new Error('Unsupported branch action (use merge, push, reset, or restore)');
  }
  const result = await supabaseRequest(ctx.fetcher, `/branches/${encodeURIComponent(branchId)}/${action}`, selected.token, {
    method: 'POST',
  });
  return {
    operation: `supabase_branch_${action}`,
    account: selected.alias,
    branch_id_or_ref: branchId,
    result,
  };
}

async function supabaseDatabasePasswordUpdate(a, _db, p, ctx) {
  const selected = resolveProviderAccount(ctx.env, p, 'supabase', a.account);
  const ref = assertProjectRef(a.project_ref);
  const password = String(a.password || '');
  if (password.length < 8) throw new Error('password must be at least 8 characters');
  await supabaseRequest(ctx.fetcher, `/projects/${encodeURIComponent(ref)}/database/password`, selected.token, {
    method: 'PATCH',
    body: {password},
  });
  return {
    operation: 'supabase_database_password_update',
    account: selected.alias,
    project_ref: ref,
    updated: true,
  };
}

async function supabaseDatabaseConfigGet(a, _db, p, ctx) {
  const selected = resolveProviderAccount(ctx.env, p, 'supabase', a.account);
  const ref = assertProjectRef(a.project_ref);
  const [pgRes, poolerRes, backupsRes] = await Promise.all([
    safeSupabaseGet(ctx.fetcher, `/projects/${encodeURIComponent(ref)}/config/database/postgres`, selected.token),
    safeSupabaseGet(ctx.fetcher, `/projects/${encodeURIComponent(ref)}/config/database/pooler`, selected.token),
    safeSupabaseGet(ctx.fetcher, `/projects/${encodeURIComponent(ref)}/database/backups`, selected.token),
  ]);
  if (!pgRes.ok && !poolerRes.ok && !backupsRes.ok) {
    throw new Error(pgRes.error || 'Failed to read Supabase database configuration');
  }
  return {
    operation: 'supabase_database_config_get',
    account: selected.alias,
    project_ref: ref,
    postgres: pgRes.data,
    pooler: poolerRes.data,
    backups: backupsRes.data,
  };
}

async function supabaseDatabaseConfigUpdate(a, _db, p, ctx) {
  const selected = resolveProviderAccount(ctx.env, p, 'supabase', a.account);
  const ref = assertProjectRef(a.project_ref);
  const target = a.target === 'pooler' ? 'pooler' : 'postgres';
  if (!a.config || typeof a.config !== 'object' || Object.keys(a.config).length === 0) {
    throw new Error('config object is required');
  }
  const method = target === 'pooler' ? 'PATCH' : 'PUT';
  const updated = await supabaseRequest(
    ctx.fetcher,
    `/projects/${encodeURIComponent(ref)}/config/database/${target}`,
    selected.token,
    {method, body: a.config}
  );
  return {
    operation: `supabase_database_config_update_${target}`,
    account: selected.alias,
    project_ref: ref,
    config: updated,
  };
}

async function supabaseSecretsList(a, _db, p, ctx) {
  const selected = resolveProviderAccount(ctx.env, p, 'supabase', a.account);
  const ref = assertProjectRef(a.project_ref);
  const secrets = await supabaseRequest(ctx.fetcher, `/projects/${encodeURIComponent(ref)}/secrets`, selected.token);
  return {
    operation: 'supabase_secrets_list',
    account: selected.alias,
    project_ref: ref,
    secrets: Array.isArray(secrets)
      ? secrets.slice(0, 100).map(s => ({name: s.name ?? null, updated_at: s.updated_at ?? null}))
      : [],
  };
}

async function supabaseSecretsUpsert(a, _db, p, ctx) {
  const selected = resolveProviderAccount(ctx.env, p, 'supabase', a.account);
  const ref = assertProjectRef(a.project_ref);
  const entries = Array.isArray(a.secrets) ? a.secrets : [];
  if (entries.length === 0) throw new Error('secrets array is required');
  for (const item of entries) {
    if (!item || !SECRET_NAME.test(String(item.name || '')) || typeof item.value !== 'string') {
      throw new Error('Each secret must include a valid name and string value');
    }
  }
  await supabaseRequest(ctx.fetcher, `/projects/${encodeURIComponent(ref)}/secrets`, selected.token, {
    method: 'POST',
    body: entries.map(s => ({name: s.name, value: s.value})),
  });
  return {
    operation: 'supabase_secrets_upsert',
    account: selected.alias,
    project_ref: ref,
    count: entries.length,
    names: entries.map(s => s.name),
  };
}

async function supabaseSecretsDelete(a, _db, p, ctx) {
  const selected = resolveProviderAccount(ctx.env, p, 'supabase', a.account);
  const ref = assertProjectRef(a.project_ref);
  const names = Array.isArray(a.names) ? a.names : [];
  if (names.length === 0 || names.some(n => !SECRET_NAME.test(String(n || '')))) {
    throw new Error('Valid secret names array is required');
  }
  await supabaseRequest(ctx.fetcher, `/projects/${encodeURIComponent(ref)}/secrets`, selected.token, {
    method: 'DELETE',
    body: names,
  });
  return {
    operation: 'supabase_secrets_delete',
    account: selected.alias,
    project_ref: ref,
    deleted: names,
  };
}

async function supabaseTextRequest(fetcher, path, token) {
  const res = await fetcher(`${SUPABASE_API}${path}`, {
    method: 'GET',
    redirect: 'manual',
    headers: {
      authorization: `Bearer ${token}`,
      accept: 'text/plain, application/typescript, application/javascript, application/json',
      'user-agent': 'atax-mcp-control-plane',
    },
  });
  const rawText = await res.text();
  if (!res.ok) {
    let msg = `HTTP ${res.status}`;
    try {
      const parsed = JSON.parse(rawText);
      msg = parsed?.message || parsed?.error || msg;
    } catch {}
    throw new Error(`Supabase API request failed (HTTP ${res.status}: ${String(msg).slice(0, 200)})`);
  }
  return rawText;
}

async function supabaseFunctionsList(a, _db, p, ctx) {
  const selected = resolveProviderAccount(ctx.env, p, 'supabase', a.account);
  const ref = assertProjectRef(a.project_ref);
  const fns = await supabaseRequest(ctx.fetcher, `/projects/${encodeURIComponent(ref)}/functions`, selected.token);
  return {
    operation: 'supabase_functions_list',
    account: selected.alias,
    project_ref: ref,
    functions: Array.isArray(fns)
      ? fns.slice(0, 100).map(fn => ({
          id: fn.id ?? null,
          slug: fn.slug ?? null,
          name: fn.name ?? null,
          status: fn.status ?? null,
          version: fn.version ?? null,
          verify_jwt: fn.verify_jwt ?? null,
        }))
      : [],
  };
}

function assertFunctionSlug(val) {
  const slug = String(val || '').trim();
  if (!FUNCTION_SLUG.test(slug)) throw new Error('Valid Edge Function slug is required');
  return slug;
}

function assertBucketId(val) {
  const id = String(val || '').trim();
  if (!BUCKET_ID.test(id)) throw new Error('Valid Storage bucket_id is required');
  return id;
}

async function supabaseFunctionGet(a, _db, p, ctx) {
  const selected = resolveProviderAccount(ctx.env, p, 'supabase', a.account);
  const ref = assertProjectRef(a.project_ref);
  const slug = assertFunctionSlug(a.slug);
  const fn = await supabaseRequest(ctx.fetcher, `/projects/${encodeURIComponent(ref)}/functions/${encodeURIComponent(slug)}`, selected.token);
  return {
    operation: 'supabase_function_get',
    account: selected.alias,
    project_ref: ref,
    function: fn,
  };
}

async function supabaseFunctionBodyGet(a, _db, p, ctx) {
  const selected = resolveProviderAccount(ctx.env, p, 'supabase', a.account);
  const ref = assertProjectRef(a.project_ref);
  const slug = assertFunctionSlug(a.slug);
  const body = await supabaseTextRequest(ctx.fetcher, `/projects/${encodeURIComponent(ref)}/functions/${encodeURIComponent(slug)}/body`, selected.token);
  return {
    operation: 'supabase_function_body_get',
    account: selected.alias,
    project_ref: ref,
    slug,
    body: body.slice(0, 65536),
    truncated: body.length > 65536,
  };
}

async function supabaseFunctionCreate(a, _db, p, ctx) {
  const selected = resolveProviderAccount(ctx.env, p, 'supabase', a.account);
  const ref = assertProjectRef(a.project_ref);
  const slug = assertFunctionSlug(a.slug);
  const body = {
    slug,
    name: String(a.name || slug).trim(),
    body: String(a.body || ''),
  };
  if (!body.body.trim()) throw new Error('Edge Function body is required');
  if (a.verify_jwt !== undefined) body.verify_jwt = Boolean(a.verify_jwt);
  if (a.import_map !== undefined) body.import_map = Boolean(a.import_map);
  if (a.entrypoint_path !== undefined) body.entrypoint_path = String(a.entrypoint_path).trim();
  if (a.import_map_path !== undefined) body.import_map_path = String(a.import_map_path).trim();
  const fn = await supabaseRequest(ctx.fetcher, `/projects/${encodeURIComponent(ref)}/functions`, selected.token, {
    method: 'POST',
    body,
  });
  return {
    operation: 'supabase_function_create',
    account: selected.alias,
    project_ref: ref,
    function: fn,
  };
}

async function supabaseFunctionUpdate(a, _db, p, ctx) {
  const selected = resolveProviderAccount(ctx.env, p, 'supabase', a.account);
  const ref = assertProjectRef(a.project_ref);
  const slug = assertFunctionSlug(a.slug);
  const body = {};
  if (a.name !== undefined) body.name = String(a.name).trim();
  if (a.body !== undefined) body.body = String(a.body);
  if (a.verify_jwt !== undefined) body.verify_jwt = Boolean(a.verify_jwt);
  if (a.import_map !== undefined) body.import_map = Boolean(a.import_map);
  if (a.entrypoint_path !== undefined) body.entrypoint_path = String(a.entrypoint_path).trim();
  if (a.import_map_path !== undefined) body.import_map_path = String(a.import_map_path).trim();
  if (Object.keys(body).length === 0) throw new Error('At least one Edge Function field to update is required');
  const fn = await supabaseRequest(ctx.fetcher, `/projects/${encodeURIComponent(ref)}/functions/${encodeURIComponent(slug)}`, selected.token, {
    method: 'PATCH',
    body,
  });
  return {
    operation: 'supabase_function_update',
    account: selected.alias,
    project_ref: ref,
    slug,
    function: fn,
  };
}

async function supabaseFunctionDelete(a, _db, p, ctx) {
  const selected = resolveProviderAccount(ctx.env, p, 'supabase', a.account);
  const ref = assertProjectRef(a.project_ref);
  const slug = assertFunctionSlug(a.slug);
  await supabaseRequest(ctx.fetcher, `/projects/${encodeURIComponent(ref)}/functions/${encodeURIComponent(slug)}`, selected.token, {
    method: 'DELETE',
  });
  return {
    operation: 'supabase_function_delete',
    account: selected.alias,
    project_ref: ref,
    slug,
    deleted: true,
  };
}

async function supabaseStorageBucketsList(a, _db, p, ctx) {
  const selected = resolveProviderAccount(ctx.env, p, 'supabase', a.account);
  const ref = assertProjectRef(a.project_ref);
  const buckets = await supabaseRequest(ctx.fetcher, `/projects/${encodeURIComponent(ref)}/storage/buckets`, selected.token);
  return {
    operation: 'supabase_storage_buckets_list',
    account: selected.alias,
    project_ref: ref,
    buckets: Array.isArray(buckets) ? buckets.slice(0, 100) : buckets,
  };
}

async function supabaseStorageBucketGet(a, _db, p, ctx) {
  const selected = resolveProviderAccount(ctx.env, p, 'supabase', a.account);
  const ref = assertProjectRef(a.project_ref);
  const bucketId = assertBucketId(a.bucket_id);
  const bucket = await supabaseRequest(ctx.fetcher, `/projects/${encodeURIComponent(ref)}/storage/buckets/${encodeURIComponent(bucketId)}`, selected.token);
  return {
    operation: 'supabase_storage_bucket_get',
    account: selected.alias,
    project_ref: ref,
    bucket,
  };
}

async function supabaseStorageBucketCreate(a, _db, p, ctx) {
  const selected = resolveProviderAccount(ctx.env, p, 'supabase', a.account);
  const ref = assertProjectRef(a.project_ref);
  const name = assertBucketId(a.name);
  const body = {name, id: a.id ? assertBucketId(a.id) : name, public: Boolean(a.public)};
  if (a.file_size_limit !== undefined) body.file_size_limit = a.file_size_limit;
  if (a.allowed_mime_types !== undefined) body.allowed_mime_types = a.allowed_mime_types;
  const bucket = await supabaseRequest(ctx.fetcher, `/projects/${encodeURIComponent(ref)}/storage/buckets`, selected.token, {
    method: 'POST',
    body,
  });
  return {
    operation: 'supabase_storage_bucket_create',
    account: selected.alias,
    project_ref: ref,
    bucket,
  };
}

async function supabaseStorageBucketUpdate(a, _db, p, ctx) {
  const selected = resolveProviderAccount(ctx.env, p, 'supabase', a.account);
  const ref = assertProjectRef(a.project_ref);
  const bucketId = assertBucketId(a.bucket_id);
  const body = {};
  if (a.public !== undefined) body.public = Boolean(a.public);
  if (a.file_size_limit !== undefined) body.file_size_limit = a.file_size_limit;
  if (a.allowed_mime_types !== undefined) body.allowed_mime_types = a.allowed_mime_types;
  if (Object.keys(body).length === 0) throw new Error('At least one storage bucket field to update is required');
  const bucket = await supabaseRequest(ctx.fetcher, `/projects/${encodeURIComponent(ref)}/storage/buckets/${encodeURIComponent(bucketId)}`, selected.token, {
    method: 'PATCH',
    body,
  });
  return {
    operation: 'supabase_storage_bucket_update',
    account: selected.alias,
    project_ref: ref,
    bucket_id: bucketId,
    bucket,
  };
}

async function supabaseStorageBucketDelete(a, _db, p, ctx) {
  const selected = resolveProviderAccount(ctx.env, p, 'supabase', a.account);
  const ref = assertProjectRef(a.project_ref);
  const bucketId = assertBucketId(a.bucket_id);
  await supabaseRequest(ctx.fetcher, `/projects/${encodeURIComponent(ref)}/storage/buckets/${encodeURIComponent(bucketId)}`, selected.token, {
    method: 'DELETE',
  });
  return {
    operation: 'supabase_storage_bucket_delete',
    account: selected.alias,
    project_ref: ref,
    bucket_id: bucketId,
    deleted: true,
  };
}

async function supabaseAuthConfigGet(a, _db, p, ctx) {
  const selected = resolveProviderAccount(ctx.env, p, 'supabase', a.account);
  const ref = assertProjectRef(a.project_ref);
  const config = await supabaseRequest(ctx.fetcher, `/projects/${encodeURIComponent(ref)}/config/auth`, selected.token);
  return {
    operation: 'supabase_auth_config_get',
    account: selected.alias,
    project_ref: ref,
    config,
  };
}

async function supabaseAuthConfigUpdate(a, _db, p, ctx) {
  const selected = resolveProviderAccount(ctx.env, p, 'supabase', a.account);
  const ref = assertProjectRef(a.project_ref);
  if (!a.config || typeof a.config !== 'object' || Object.keys(a.config).length === 0) {
    throw new Error('config object is required');
  }
  const config = await supabaseRequest(ctx.fetcher, `/projects/${encodeURIComponent(ref)}/config/auth`, selected.token, {
    method: 'PATCH',
    body: a.config,
  });
  return {
    operation: 'supabase_auth_config_update',
    account: selected.alias,
    project_ref: ref,
    config,
  };
}

async function supabasePostgrestConfigGet(a, _db, p, ctx) {
  const selected = resolveProviderAccount(ctx.env, p, 'supabase', a.account);
  const ref = assertProjectRef(a.project_ref);
  const config = await supabaseRequest(ctx.fetcher, `/projects/${encodeURIComponent(ref)}/postgrest`, selected.token);
  return {
    operation: 'supabase_postgrest_config_get',
    account: selected.alias,
    project_ref: ref,
    config,
  };
}

async function supabasePostgrestConfigUpdate(a, _db, p, ctx) {
  const selected = resolveProviderAccount(ctx.env, p, 'supabase', a.account);
  const ref = assertProjectRef(a.project_ref);
  if (!a.config || typeof a.config !== 'object' || Object.keys(a.config).length === 0) {
    throw new Error('config object is required');
  }
  const config = await supabaseRequest(ctx.fetcher, `/projects/${encodeURIComponent(ref)}/postgrest`, selected.token, {
    method: 'PATCH',
    body: a.config,
  });
  return {
    operation: 'supabase_postgrest_config_update',
    account: selected.alias,
    project_ref: ref,
    config,
  };
}

async function supabaseTypescriptTypesGet(a, _db, p, ctx) {
  const selected = resolveProviderAccount(ctx.env, p, 'supabase', a.account);
  const ref = assertProjectRef(a.project_ref);
  const qs = a.included_schemas ? `?included_schemas=${encodeURIComponent(String(a.included_schemas).trim())}` : '';
  const result = await supabaseRequest(ctx.fetcher, `/projects/${encodeURIComponent(ref)}/types/typescript${qs}`, selected.token);
  return {
    operation: 'supabase_typescript_types_get',
    account: selected.alias,
    project_ref: ref,
    types: typeof result?.types === 'string' ? result.types : result,
  };
}

async function supabaseAdvisorsGet(a, _db, p, ctx) {
  const selected = resolveProviderAccount(ctx.env, p, 'supabase', a.account);
  const ref = assertProjectRef(a.project_ref);
  const kind = a.kind === 'performance' ? 'performance' : 'security';
  const items = await supabaseRequest(ctx.fetcher, `/projects/${encodeURIComponent(ref)}/advisors/${kind}`, selected.token);
  return {
    operation: `supabase_advisors_${kind}`,
    account: selected.alias,
    project_ref: ref,
    advisors: Array.isArray(items) ? items.slice(0, 100) : items,
  };
}

export const supabaseTools = [
  tool('atax_supabase_account_get', 'Inspect accessible Supabase organizations for a selected owner token.', 'atax:supabase:read', supaSchema(), supabaseAccountGet),
  tool('atax_supabase_usage_get', 'Check Supabase account organization plan, entitlements, active project quota, API request counts, and disk utilization.', 'atax:supabase:read', supaSchema({org_slug: {type: 'string', maxLength: 128}, project_ref: {type: 'string', minLength: 20, maxLength: 20}, interval: {type: 'string', enum: ['15min', '1hr', '1day', '7day']}}), supabaseUsageGet),
  tool('atax_supabase_regions_list', 'List available Supabase regions for creating new projects.', 'atax:supabase:read', supaSchema({org_slug: {type: 'string', maxLength: 128}}), supabaseRegionsList),
  tool('atax_supabase_projects_list', 'List Supabase projects accessible to a selected owner token.', 'atax:supabase:read', supaSchema({org_slug: {type: 'string', maxLength: 128}, limit: {type: 'integer', minimum: 1, maximum: 100}}), supabaseProjectsList),
  tool('atax_supabase_project_get', 'Inspect a Supabase project by 20-character project_ref.', 'atax:supabase:read', supaSchema({project_ref: {type: 'string', minLength: 20, maxLength: 20}}, ['project_ref']), supabaseProjectGet),
  tool('atax_supabase_project_create', 'Create a new Supabase project under an organization.', 'atax:supabase:write', supaSchema({name: {type: 'string', maxLength: 128}, org_slug: {type: 'string', maxLength: 128}, region: {type: 'string', maxLength: 64}, db_pass: {type: 'string', minLength: 8, maxLength: 128}}, ['name', 'region', 'db_pass']), supabaseProjectCreate),
  tool('atax_supabase_project_update', 'Edit a Supabase project (rename display name).', 'atax:supabase:write', supaSchema({project_ref: {type: 'string', minLength: 20, maxLength: 20}, name: {type: 'string', minLength: 1, maxLength: 128}}, ['project_ref', 'name']), supabaseProjectUpdate),
  tool('atax_supabase_project_delete', 'Permanently delete a Supabase project and its database.', 'atax:supabase:write', supaSchema({project_ref: {type: 'string', minLength: 20, maxLength: 20}}, ['project_ref']), supabaseProjectDelete),
  tool('atax_supabase_project_lifecycle', 'Pause, restore, restart, or cancel restoration of a Supabase project.', 'atax:supabase:write', supaSchema({project_ref: {type: 'string', minLength: 20, maxLength: 20}, action: {type: 'string', enum: ['pause', 'restore', 'restart', 'cancel_restore']}}, ['project_ref', 'action']), supabaseProjectLifecycle),
  tool('atax_supabase_api_keys_list', 'List API key metadata for a Supabase project.', 'atax:supabase:read', supaSchema({project_ref: {type: 'string', minLength: 20, maxLength: 20}}, ['project_ref']), supabaseApiKeysList),
  tool('atax_supabase_sql_query', 'Execute SQL against a Supabase project via the Management API (supports read_only mode for queries and full DDL/DML for database creations, edits, and deletions).', 'atax:supabase:write', supaSchema({project_ref: {type: 'string', minLength: 20, maxLength: 20}, query: {type: 'string', minLength: 1, maxLength: 65536}, read_only: {type: 'boolean'}, max_rows: {type: 'integer', minimum: 1, maximum: 500}}, ['project_ref', 'query']), supabaseQuerySql),
  tool('atax_supabase_migrations_list', 'List database migration history for a Supabase project.', 'atax:supabase:read', supaSchema({project_ref: {type: 'string', minLength: 20, maxLength: 20}}, ['project_ref']), supabaseMigrationsList),
  tool('atax_supabase_migration_apply', 'Apply and record a database migration on a Supabase project.', 'atax:supabase:write', supaSchema({project_ref: {type: 'string', minLength: 20, maxLength: 20}, query: {type: 'string', minLength: 1, maxLength: 65536}, name: {type: 'string', maxLength: 128}, rollback: {type: 'string', maxLength: 65536}}, ['project_ref', 'query']), supabaseMigrationApply),
  tool('atax_supabase_migration_rollback', 'Rollback database migrations at or after a version on a Supabase project.', 'atax:supabase:write', supaSchema({project_ref: {type: 'string', minLength: 20, maxLength: 20}, gte: {type: 'string', minLength: 1, maxLength: 64}}, ['project_ref', 'gte']), supabaseMigrationRollback),
  tool('atax_supabase_branches_list', 'List database preview branches for a Supabase project.', 'atax:supabase:read', supaSchema({project_ref: {type: 'string', minLength: 20, maxLength: 20}}, ['project_ref']), supabaseBranchesList),
  tool('atax_supabase_branch_create', 'Create a database preview branch on a Supabase project.', 'atax:supabase:write', supaSchema({project_ref: {type: 'string', minLength: 20, maxLength: 20}, branch_name: {type: 'string', minLength: 1, maxLength: 128}, git_branch: {type: 'string', maxLength: 128}, persistent: {type: 'boolean'}, with_data: {type: 'boolean'}, region: {type: 'string', maxLength: 64}}, ['project_ref', 'branch_name']), supabaseBranchCreate),
  tool('atax_supabase_branch_update', 'Edit a Supabase database preview branch configuration.', 'atax:supabase:write', supaSchema({branch_id_or_ref: {type: 'string', minLength: 1, maxLength: 128}, branch_name: {type: 'string', minLength: 1, maxLength: 128}, git_branch: {type: 'string', maxLength: 128}, persistent: {type: 'boolean'}, status: {type: 'string', maxLength: 64}}, ['branch_id_or_ref']), supabaseBranchUpdate),
  tool('atax_supabase_branch_delete', 'Delete a Supabase database preview branch.', 'atax:supabase:write', supaSchema({branch_id_or_ref: {type: 'string', minLength: 1, maxLength: 128}}, ['branch_id_or_ref']), supabaseBranchDelete),
  tool('atax_supabase_branch_action', 'Merge, push, reset, or restore a Supabase database preview branch.', 'atax:supabase:write', supaSchema({branch_id_or_ref: {type: 'string', minLength: 1, maxLength: 128}, action: {type: 'string', enum: ['merge', 'push', 'reset', 'restore']}}, ['branch_id_or_ref', 'action']), supabaseBranchAction),
  tool('atax_supabase_database_password_update', 'Update the Postgres database password for a Supabase project.', 'atax:supabase:write', supaSchema({project_ref: {type: 'string', minLength: 20, maxLength: 20}, password: {type: 'string', minLength: 8, maxLength: 128}}, ['project_ref', 'password']), supabaseDatabasePasswordUpdate),
  tool('atax_supabase_database_config_get', 'Inspect Postgres config, Supavisor pooler config, and database backups for a Supabase project.', 'atax:supabase:read', supaSchema({project_ref: {type: 'string', minLength: 20, maxLength: 20}}, ['project_ref']), supabaseDatabaseConfigGet),
  tool('atax_supabase_database_config_update', 'Update Postgres or Supavisor pooler database configuration for a Supabase project.', 'atax:supabase:write', supaSchema({project_ref: {type: 'string', minLength: 20, maxLength: 20}, target: {type: 'string', enum: ['postgres', 'pooler']}, config: {type: 'object'}}, ['project_ref', 'config']), supabaseDatabaseConfigUpdate),
  tool('atax_supabase_secrets_list', 'List Edge Function secret names (never values) for a Supabase project.', 'atax:supabase:read', supaSchema({project_ref: {type: 'string', minLength: 20, maxLength: 20}}, ['project_ref']), supabaseSecretsList),
  tool('atax_supabase_secrets_upsert', 'Create or update Edge Function secrets on a Supabase project.', 'atax:supabase:write', supaSchema({project_ref: {type: 'string', minLength: 20, maxLength: 20}, secrets: {type: 'array', minItems: 1, maxItems: 50, items: {type: 'object'}}}, ['project_ref', 'secrets']), supabaseSecretsUpsert),
  tool('atax_supabase_secrets_delete', 'Delete Edge Function secrets by name on a Supabase project.', 'atax:supabase:write', supaSchema({project_ref: {type: 'string', minLength: 20, maxLength: 20}, names: {type: 'array', minItems: 1, maxItems: 50, items: {type: 'string', minLength: 1, maxLength: 128}}}, ['project_ref', 'names']), supabaseSecretsDelete),
  tool('atax_supabase_functions_list', 'List Edge Functions deployed to a Supabase project.', 'atax:supabase:read', supaSchema({project_ref: {type: 'string', minLength: 20, maxLength: 20}}, ['project_ref']), supabaseFunctionsList),
  tool('atax_supabase_function_get', 'Inspect metadata for a specific Edge Function on a Supabase project.', 'atax:supabase:read', supaSchema({project_ref: {type: 'string', minLength: 20, maxLength: 20}, slug: {type: 'string', minLength: 1, maxLength: 128}}, ['project_ref', 'slug']), supabaseFunctionGet),
  tool('atax_supabase_function_body_get', 'Read source/bundle body for a specific Edge Function on a Supabase project.', 'atax:supabase:read', supaSchema({project_ref: {type: 'string', minLength: 20, maxLength: 20}, slug: {type: 'string', minLength: 1, maxLength: 128}}, ['project_ref', 'slug']), supabaseFunctionBodyGet),
  tool('atax_supabase_function_create', 'Create and deploy a new Edge Function on a Supabase project.', 'atax:supabase:write', supaSchema({project_ref: {type: 'string', minLength: 20, maxLength: 20}, slug: {type: 'string', minLength: 1, maxLength: 128}, name: {type: 'string', minLength: 1, maxLength: 128}, body: {type: 'string', minLength: 1, maxLength: 65536}, verify_jwt: {type: 'boolean'}, import_map: {type: 'boolean'}, entrypoint_path: {type: 'string', maxLength: 256}, import_map_path: {type: 'string', maxLength: 256}}, ['project_ref', 'slug', 'body']), supabaseFunctionCreate),
  tool('atax_supabase_function_update', 'Update an existing Edge Function configuration or body on a Supabase project.', 'atax:supabase:write', supaSchema({project_ref: {type: 'string', minLength: 20, maxLength: 20}, slug: {type: 'string', minLength: 1, maxLength: 128}, name: {type: 'string', minLength: 1, maxLength: 128}, body: {type: 'string', minLength: 1, maxLength: 65536}, verify_jwt: {type: 'boolean'}, import_map: {type: 'boolean'}, entrypoint_path: {type: 'string', maxLength: 256}, import_map_path: {type: 'string', maxLength: 256}}, ['project_ref', 'slug']), supabaseFunctionUpdate),
  tool('atax_supabase_function_delete', 'Delete an Edge Function from a Supabase project.', 'atax:supabase:write', supaSchema({project_ref: {type: 'string', minLength: 20, maxLength: 20}, slug: {type: 'string', minLength: 1, maxLength: 128}}, ['project_ref', 'slug']), supabaseFunctionDelete),
  tool('atax_supabase_storage_buckets_list', 'List Storage buckets on a Supabase project.', 'atax:supabase:read', supaSchema({project_ref: {type: 'string', minLength: 20, maxLength: 20}}, ['project_ref']), supabaseStorageBucketsList),
  tool('atax_supabase_storage_bucket_get', 'Inspect a specific Storage bucket on a Supabase project.', 'atax:supabase:read', supaSchema({project_ref: {type: 'string', minLength: 20, maxLength: 20}, bucket_id: {type: 'string', minLength: 1, maxLength: 128}}, ['project_ref', 'bucket_id']), supabaseStorageBucketGet),
  tool('atax_supabase_storage_bucket_create', 'Create a Storage bucket on a Supabase project.', 'atax:supabase:write', supaSchema({project_ref: {type: 'string', minLength: 20, maxLength: 20}, name: {type: 'string', minLength: 1, maxLength: 128}, id: {type: 'string', minLength: 1, maxLength: 128}, public: {type: 'boolean'}, file_size_limit: {type: 'integer', minimum: 1, maximum: 53687091200}, allowed_mime_types: {type: 'array', maxItems: 50, items: {type: 'string', minLength: 1, maxLength: 128}}}, ['project_ref', 'name']), supabaseStorageBucketCreate),
  tool('atax_supabase_storage_bucket_update', 'Update a Storage bucket configuration on a Supabase project.', 'atax:supabase:write', supaSchema({project_ref: {type: 'string', minLength: 20, maxLength: 20}, bucket_id: {type: 'string', minLength: 1, maxLength: 128}, public: {type: 'boolean'}, file_size_limit: {type: 'integer', minimum: 1, maximum: 53687091200}, allowed_mime_types: {type: 'array', maxItems: 50, items: {type: 'string', minLength: 1, maxLength: 128}}}, ['project_ref', 'bucket_id']), supabaseStorageBucketUpdate),
  tool('atax_supabase_storage_bucket_delete', 'Delete a Storage bucket from a Supabase project.', 'atax:supabase:write', supaSchema({project_ref: {type: 'string', minLength: 20, maxLength: 20}, bucket_id: {type: 'string', minLength: 1, maxLength: 128}}, ['project_ref', 'bucket_id']), supabaseStorageBucketDelete),
  tool('atax_supabase_auth_config_get', 'Inspect Supabase Auth (GoTrue) configuration for a project.', 'atax:supabase:read', supaSchema({project_ref: {type: 'string', minLength: 20, maxLength: 20}}, ['project_ref']), supabaseAuthConfigGet),
  tool('atax_supabase_auth_config_update', 'Update Supabase Auth (GoTrue) configuration for a project.', 'atax:supabase:write', supaSchema({project_ref: {type: 'string', minLength: 20, maxLength: 20}, config: {type: 'object'}}, ['project_ref', 'config']), supabaseAuthConfigUpdate),
  tool('atax_supabase_postgrest_config_get', 'Inspect PostgREST Data API configuration for a Supabase project.', 'atax:supabase:read', supaSchema({project_ref: {type: 'string', minLength: 20, maxLength: 20}}, ['project_ref']), supabasePostgrestConfigGet),
  tool('atax_supabase_postgrest_config_update', 'Update PostgREST Data API configuration (db_schema, max_rows, etc.) for a Supabase project.', 'atax:supabase:write', supaSchema({project_ref: {type: 'string', minLength: 20, maxLength: 20}, config: {type: 'object'}}, ['project_ref', 'config']), supabasePostgrestConfigUpdate),
  tool('atax_supabase_typescript_types_get', 'Generate TypeScript database types for a Supabase project.', 'atax:supabase:read', supaSchema({project_ref: {type: 'string', minLength: 20, maxLength: 20}, included_schemas: {type: 'string', maxLength: 256}}, ['project_ref']), supabaseTypescriptTypesGet),
  tool('atax_supabase_advisors_get', 'Fetch security or performance advisors for a Supabase project.', 'atax:supabase:read', supaSchema({project_ref: {type: 'string', minLength: 20, maxLength: 20}, kind: {type: 'string', enum: ['security', 'performance']}}, ['project_ref']), supabaseAdvisorsGet),
];
