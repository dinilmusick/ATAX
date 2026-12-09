import { resolveUnifiedCredential } from './provider-accounts.mjs';

const API = 'https://api.github.com';
const FULL_NAME = /^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/;
const OWNER_NAME = /^[A-Za-z0-9_.-]{1,100}$/;

export class GithubManagementError extends Error {
  constructor(code, message, { statusCode = null, details = null } = {}) {
    super(`[${code}] ${message}`);
    this.name = 'GithubManagementError';
    this.code = code;
    this.statusCode = statusCode;
    this.details = details;
  }
}

function githubHeaders(token) {
  return {
    accept: 'application/vnd.github+json',
    'x-github-api-version': '2022-11-28',
    'user-agent': 'atax-mcp-control-plane',
    authorization: `Bearer ${token}`,
  };
}

async function githubApi(fetcher, pathOrUrl, token, { method = 'GET', body } = {}) {
  const url = pathOrUrl.startsWith(`${API}/`) ? pathOrUrl : `${API}${pathOrUrl}`;
  if (!url.startsWith(`${API}/`)) {
    throw new GithubManagementError('INVALID_INPUT', 'Unsupported GitHub API URL');
  }
  const headers = githubHeaders(token);
  if (body !== undefined) headers['content-type'] = 'application/json';
  const signal =
    typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
      ? AbortSignal.timeout(10_000)
      : undefined;
  const res = await fetcher(url, {
    method,
    headers,
    redirect: 'manual',
    ...(signal ? { signal } : {}),
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  let data = null;
  if (res.status !== 204) {
    try {
      data = await res.json();
    } catch {
      data = null;
    }
  }
  const linkHeader = typeof res.headers?.get === 'function' ? res.headers.get('link') : null;
  const message = data && typeof data.message === 'string' ? data.message : '';
  return { ok: res.ok, status: res.status, data, message, linkHeader };
}

function parseNextLink(linkHeader) {
  if (!linkHeader || typeof linkHeader !== 'string') return null;
  for (const part of linkHeader.split(',')) {
    const match = part.match(/<([^>]+)>;\s*rel="next"/);
    if (match && match[1].startsWith(`${API}/`)) return match[1];
  }
  return null;
}

function classifyGithubError(res, context, { orgContext = false } = {}) {
  const msg = res.message ? `: ${res.message}` : '';
  const lower = String(res.message || '').toLowerCase();
  if (
    orgContext &&
    (res.status === 403 || res.status === 422) &&
    (lower.includes('organization') ||
      lower.includes('policy') ||
      lower.includes('saml') ||
      lower.includes('enterprise') ||
      lower.includes('cannot be transferred'))
  ) {
    return new GithubManagementError('ORG_POLICY_RESTRICTED', `${context} blocked by organization policy (HTTP ${res.status}${msg})`, {
      statusCode: res.status,
    });
  }
  if (res.status === 401 || res.status === 403) {
    return new GithubManagementError('PERMISSION_DENIED', `${context} failed due to insufficient permissions (HTTP ${res.status}${msg})`, {
      statusCode: res.status,
    });
  }
  if (res.status === 404) {
    return new GithubManagementError('NOT_FOUND', `${context} not found (HTTP 404${msg})`, {
      statusCode: 404,
    });
  }
  return new GithubManagementError('TRANSFER_FAILED', `${context} failed (HTTP ${res.status}${msg})`, {
    statusCode: res.status,
  });
}

export async function resolveGithubAccountIdentity(env, principal, accountAlias, fetcher = fetch) {
  if (typeof accountAlias !== 'string' || !accountAlias.trim()) {
    throw new GithubManagementError('INVALID_INPUT', 'Explicit GitHub account alias is required');
  }
  const entry = resolveUnifiedCredential(env, principal, 'github', accountAlias.trim());
  const res = await githubApi(fetcher, '/user', entry.token);
  if (!res.ok || typeof res.data?.login !== 'string' || !res.data.login.trim()) {
    throw classifyGithubError(res, `GitHub identity probe for account ${entry.alias}`);
  }
  return {
    alias: entry.alias,
    token: entry.token,
    identity: {
      login: res.data.login,
      id: res.data.id ?? null,
      type: res.data.type || 'User',
      verifiedIdentity: `@${res.data.login}`,
      html_url: res.data.html_url || null,
    },
  };
}

export function normalizeRepoDetails(data = {}, fallbackRepo = '') {
  const fullName = data.full_name || fallbackRepo || null;
  const parts = fullName ? String(fullName).split('/') : [];
  const ownerLogin = data.owner?.login ?? parts[0] ?? null;
  return {
    full_name: fullName,
    name: data.name ?? parts[1] ?? null,
    id: data.id ?? null,
    owner: ownerLogin,
    owner_id: data.owner?.id ?? null,
    owner_type: data.owner?.type ?? null,
    visibility: data.visibility || (data.private ? 'private' : 'public'),
    private: Boolean(data.private),
    default_branch: data.default_branch ?? null,
    archived: Boolean(data.archived),
    fork: Boolean(data.fork),
    permissions: data.permissions
      ? {
          admin: Boolean(data.permissions.admin),
          maintain: Boolean(data.permissions.maintain),
          push: Boolean(data.permissions.push),
          triage: Boolean(data.permissions.triage),
          pull: Boolean(data.permissions.pull),
        }
      : null,
    html_url: data.html_url ?? null,
    updated_at: data.updated_at ?? null,
    pushed_at: data.pushed_at ?? null,
  };
}

export async function listRepositories(a, _db, principal, ctx) {
  const selected = await resolveGithubAccountIdentity(ctx.env, principal, a.account, ctx.fetcher);
  const perPage = Math.min(Math.max(Number(a.per_page) || 30, 1), 100);
  const startPage = Math.max(Number(a.page) || 1, 1);
  const allPages = Boolean(a.all_pages);
  const affiliation = a.affiliation ? String(a.affiliation).trim() : 'owner,collaborator,organization_member';
  const visibility = a.visibility ? String(a.visibility).trim() : 'all';
  const sort = a.sort ? String(a.sort).trim() : 'updated';

  const baseParams = new URLSearchParams({
    per_page: String(perPage),
    page: String(startPage),
    affiliation,
    visibility,
    sort,
  });

  let nextUrl = `${API}/user/repos?${baseParams.toString()}`;
  const repositories = [];
  let pagesFetched = 0;
  let lastNextUrl = null;
  const maxPages = allPages ? 8 : 1;

  while (nextUrl && pagesFetched < maxPages) {
    const res = await githubApi(ctx.fetcher, nextUrl, selected.token);
    if (!res.ok) {
      throw classifyGithubError(res, 'GitHub repository inventory lookup');
    }
    const items = Array.isArray(res.data) ? res.data : [];
    if (items.length === 0 && pagesFetched > 0) {
      lastNextUrl = null;
      nextUrl = null;
      break;
    }
    for (const item of items) {
      repositories.push(normalizeRepoDetails(item));
    }
    pagesFetched += 1;
    const linkNext = parseNextLink(res.linkHeader);
    if (linkNext) {
      lastNextUrl = linkNext;
      nextUrl = allPages ? linkNext : null;
    } else if (items.length === perPage && allPages) {
      const nextPageNum = startPage + pagesFetched;
      const p = new URLSearchParams({
        per_page: String(perPage),
        page: String(nextPageNum),
        affiliation,
        visibility,
        sort,
      });
      nextUrl = `${API}/user/repos?${p.toString()}`;
      lastNextUrl = nextUrl;
    } else {
      lastNextUrl = null;
      nextUrl = null;
    }
  }

  return {
    operation: 'repositories_list',
    account: selected.alias,
    owner: selected.identity.login,
    owner_id: selected.identity.id,
    count: repositories.length,
    page: startPage,
    per_page: perPage,
    pages_fetched: pagesFetched,
    has_more: Boolean(lastNextUrl),
    next_page: lastNextUrl ? startPage + pagesFetched : null,
    repositories,
  };
}

async function fetchPaginated(fetcher, path, token, maxPages = 10) {
  let nextUrl = `${API}${path}`;
  const items = [];
  let pageCount = 0;
  while (nextUrl && pageCount < maxPages) {
    const res = await githubApi(fetcher, nextUrl, token);
    if (!res.ok) {
      return { ok: false, status: res.status, message: res.message, items };
    }
    if (Array.isArray(res.data)) {
      items.push(...res.data);
    }
    pageCount += 1;
    nextUrl = parseNextLink(res.linkHeader);
  }
  return { ok: true, status: 200, items };
}

export async function listRepositoryBranches(a, _db, principal, ctx) {
  const selected = await resolveGithubAccountIdentity(ctx.env, principal, a.account, ctx.fetcher);
  const repo = String(a.repository || '').trim();
  if (!FULL_NAME.test(repo)) {
    throw new GithubManagementError('INVALID_INPUT', 'Invalid GitHub repository owner/name');
  }
  const repoRes = await githubApi(ctx.fetcher, `/repos/${repo}`, selected.token);
  if (!repoRes.ok) {
    throw classifyGithubError(repoRes, `GitHub repository lookup for ${repo}`);
  }
  const branchesRes = await fetchPaginated(ctx.fetcher, `/repos/${repo}/branches?per_page=100`, selected.token);
  if (!branchesRes.ok) {
    throw classifyGithubError(branchesRes, `GitHub branches lookup for ${repo}`);
  }
  const d = repoRes.data || {};
  return {
    operation: 'repository_branches_list',
    account: selected.alias,
    repository: normalizeRepoDetails(d, repo),
    configuration: {
      allow_squash_merge: d.allow_squash_merge ?? null,
      allow_merge_commit: d.allow_merge_commit ?? null,
      allow_rebase_merge: d.allow_rebase_merge ?? null,
      delete_branch_on_merge: d.delete_branch_on_merge ?? null,
      has_issues: d.has_issues ?? null,
      has_wiki: d.has_wiki ?? null,
      has_projects: d.has_projects ?? null,
      has_discussions: d.has_discussions ?? null,
      has_pages: d.has_pages ?? null,
      topics: Array.isArray(d.topics) ? d.topics : [],
      security_and_analysis: d.security_and_analysis ?? null,
    },
    branch_count: branchesRes.items.length,
    branches: branchesRes.items.map((b) => ({
      name: b.name,
      protected: Boolean(b.protected),
      commit_sha: b.commit?.sha ?? null,
    })),
  };
}

function scanWorkflowContent(content, sourceOwner, path) {
  const findings = [];
  const lines = String(content || '').split(/\r?\n/);
  const ownerLower = String(sourceOwner || '').toLowerCase();
  const ownerEscaped = ownerLower.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const ownerPattern = ownerEscaped
    ? new RegExp(`(?:^|[^a-z0-9_-])${ownerEscaped}(?:\\/|['"\\s]|$)`, 'i')
    : null;
  const secrets = new Set();
  const vars = new Set();

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (ownerPattern && ownerPattern.test(line)) {
      findings.push({
        file: path,
        line: i + 1,
        kind: 'source_owner_reference',
        snippet: line.trim().slice(0, 200),
      });
    } else if (/github\.repository_owner\b/.test(line)) {
      findings.push({
        file: path,
        line: i + 1,
        kind: 'repository_owner_expression',
        snippet: line.trim().slice(0, 200),
      });
    }
    for (const m of line.matchAll(/\bsecrets\.([A-Za-z_][A-Za-z0-9_]*)/g)) {
      if (m[1] !== 'GITHUB_TOKEN') secrets.add(m[1]);
    }
    for (const m of line.matchAll(/\bvars\.([A-Za-z_][A-Za-z0-9_]*)/g)) {
      vars.add(m[1]);
    }
  }
  return { findings, referencedSecrets: [...secrets], referencedVars: [...vars] };
}

export async function generateMigrationReadinessReport(a, _db, principal, ctx) {
  const selected = await resolveGithubAccountIdentity(ctx.env, principal, a.account, ctx.fetcher);
  const repo = String(a.repository || '').trim();
  if (!FULL_NAME.test(repo)) {
    throw new GithubManagementError('INVALID_INPUT', 'Invalid GitHub repository owner/name');
  }
  const repoRes = await githubApi(ctx.fetcher, `/repos/${repo}`, selected.token);
  if (!repoRes.ok) {
    throw classifyGithubError(repoRes, `GitHub repository lookup for ${repo}`);
  }
  const repoData = repoRes.data || {};
  const details = normalizeRepoDetails(repoData, repo);
  const sourceOwner = details.owner || repo.split('/')[0];
  const defaultBranch = details.default_branch || 'main';
  const authorizationGaps = [];

  const recordGap = (area, res) => {
    authorizationGaps.push({
      area,
      status: res.status,
      reason: res.message || `HTTP ${res.status}`,
    });
  };

  const [
    branchesRes,
    protectionRes,
    rulesetsRes,
    collabRes,
    teamsRes,
    hooksRes,
    keysRes,
    envsRes,
    pagesRes,
    secretsRes,
    varsRes,
    workflowsRes,
  ] = await Promise.all([
    fetchPaginated(ctx.fetcher, `/repos/${repo}/branches?per_page=100`, selected.token),
    githubApi(ctx.fetcher, `/repos/${repo}/branches/${encodeURIComponent(defaultBranch)}/protection`, selected.token),
    githubApi(ctx.fetcher, `/repos/${repo}/rulesets?includes_parents=true`, selected.token),
    fetchPaginated(ctx.fetcher, `/repos/${repo}/collaborators?per_page=100`, selected.token),
    fetchPaginated(ctx.fetcher, `/repos/${repo}/teams?per_page=100`, selected.token),
    fetchPaginated(ctx.fetcher, `/repos/${repo}/hooks?per_page=100`, selected.token),
    fetchPaginated(ctx.fetcher, `/repos/${repo}/keys?per_page=100`, selected.token),
    githubApi(ctx.fetcher, `/repos/${repo}/environments`, selected.token),
    githubApi(ctx.fetcher, `/repos/${repo}/pages`, selected.token),
    githubApi(ctx.fetcher, `/repos/${repo}/actions/secrets?per_page=100`, selected.token),
    githubApi(ctx.fetcher, `/repos/${repo}/actions/variables?per_page=100`, selected.token),
    githubApi(ctx.fetcher, `/repos/${repo}/actions/workflows?per_page=100`, selected.token),
  ]);

  if (!branchesRes.ok) recordGap('branches', branchesRes);
  if (!protectionRes.ok && protectionRes.status !== 404) recordGap('branch_protection', protectionRes);
  if (!rulesetsRes.ok && rulesetsRes.status !== 404) recordGap('rulesets', rulesetsRes);
  if (!collabRes.ok && collabRes.status !== 404) recordGap('collaborators', collabRes);
  if (!teamsRes.ok && teamsRes.status !== 404) recordGap('teams', teamsRes);
  if (!hooksRes.ok && hooksRes.status !== 404) recordGap('webhooks', hooksRes);
  if (!keysRes.ok && keysRes.status !== 404) recordGap('deploy_keys', keysRes);
  if (!envsRes.ok && envsRes.status !== 404) recordGap('environments', envsRes);
  if (!pagesRes.ok && pagesRes.status !== 404) recordGap('pages', pagesRes);
  if (!secretsRes.ok && secretsRes.status !== 404) recordGap('actions_secrets', secretsRes);
  if (!varsRes.ok && varsRes.status !== 404) recordGap('actions_variables', varsRes);
  if (!workflowsRes.ok && workflowsRes.status !== 404) recordGap('actions_workflows', workflowsRes);

  const workflowsList = Array.isArray(workflowsRes.data?.workflows) ? workflowsRes.data.workflows : [];
  const workflowOwnerReferences = [];
  const referencedSecrets = new Set();
  const referencedVars = new Set();
  const inspectedWorkflows = [];

  for (const wf of workflowsList.slice(0, 25)) {
    const wfEntry = {
      id: wf.id,
      name: wf.name,
      path: wf.path,
      state: wf.state,
    };
    if (wf.path && wf.path.startsWith('.github/workflows/')) {
      const fileRes = await githubApi(
        ctx.fetcher,
        `/repos/${repo}/contents/${encodeURI(wf.path)}?ref=${encodeURIComponent(defaultBranch)}`,
        selected.token
      );
      if (fileRes.ok && fileRes.data?.content && fileRes.data?.encoding === 'base64') {
        const text = Buffer.from(fileRes.data.content, 'base64').toString('utf8');
        const scan = scanWorkflowContent(text, sourceOwner, wf.path);
        workflowOwnerReferences.push(...scan.findings);
        for (const s of scan.referencedSecrets) referencedSecrets.add(s);
        for (const v of scan.referencedVars) referencedVars.add(v);
        wfEntry.owner_reference_count = scan.findings.length;
      } else if (!fileRes.ok && fileRes.status !== 404) {
        recordGap(`workflow_file:${wf.path}`, fileRes);
      }
    }
    inspectedWorkflows.push(wfEntry);
  }

  const repoSecrets = Array.isArray(secretsRes.data?.secrets)
    ? secretsRes.data.secrets.map((x) => ({
        name: x.name,
        created_at: x.created_at ?? null,
        updated_at: x.updated_at ?? null,
      }))
    : [];
  const repoVariables = Array.isArray(varsRes.data?.variables)
    ? varsRes.data.variables.map((x) => ({
        name: x.name,
        created_at: x.created_at ?? null,
        updated_at: x.updated_at ?? null,
      }))
    : [];

  const blockers = [];
  if (details.permissions && details.permissions.admin === false) {
    blockers.push('Authenticated account does not have admin permission on this repository.');
  }
  if (details.owner_type === 'Organization') {
    blockers.push('Repository is owned by an Organization; explicit organization-transfer authorization is required and org policies may restrict transfer.');
  }

  const hooks = hooksRes.items.map((h) => ({
    id: h.id,
    name: h.name,
    active: Boolean(h.active),
    events: Array.isArray(h.events) ? h.events : [],
    url: h.config?.url ?? null,
    content_type: h.config?.content_type ?? null,
  }));

  const deployKeys = keysRes.items.map((k) => ({
    id: k.id,
    title: k.title,
    read_only: Boolean(k.read_only),
    verified: Boolean(k.verified),
    created_at: k.created_at ?? null,
  }));

  const collaborators = collabRes.items.map((c) => ({
    login: c.login,
    id: c.id ?? null,
    role_name: c.role_name ?? null,
    permissions: c.permissions ?? null,
  }));

  const teams = teamsRes.items.map((t) => ({
    id: t.id,
    name: t.name,
    slug: t.slug,
    permission: t.permission ?? null,
  }));

  const environments = Array.isArray(envsRes.data?.environments)
    ? envsRes.data.environments.map((e) => ({
        id: e.id,
        name: e.name,
        protection_rules_count: Array.isArray(e.protection_rules) ? e.protection_rules.length : 0,
      }))
    : [];

  const pages = pagesRes.ok && pagesRes.data
    ? {
        enabled: true,
        url: pagesRes.data.html_url ?? null,
        cname: pagesRes.data.cname ?? null,
        build_type: pagesRes.data.build_type ?? null,
        source: pagesRes.data.source ?? null,
      }
    : { enabled: false };

  return {
    operation: 'migration_readiness_report',
    account: selected.alias,
    repository: details,
    transfer_eligible: blockers.length === 0,
    blockers,
    inspection: {
      default_branch: defaultBranch,
      branches_count: branchesRes.items.length,
      protected_branches: branchesRes.items.filter((b) => b.protected).map((b) => b.name),
      default_branch_protection: protectionRes.ok
        ? {
            enabled: true,
            enforce_admins: Boolean(protectionRes.data?.enforce_admins?.enabled),
            required_status_checks: protectionRes.data?.required_status_checks?.contexts || [],
            required_pull_request_reviews: Boolean(protectionRes.data?.required_pull_request_reviews),
          }
        : { enabled: false, status: protectionRes.status },
      rulesets: Array.isArray(rulesetsRes.data)
        ? rulesetsRes.data.map((r) => ({ id: r.id, name: r.name, enforcement: r.enforcement, target: r.target }))
        : [],
      workflows: inspectedWorkflows,
      source_owner_references: workflowOwnerReferences,
      secrets_and_variables: {
        repository_secrets: repoSecrets,
        repository_variables: repoVariables,
        workflow_referenced_secrets: [...referencedSecrets],
        workflow_referenced_variables: [...referencedVars],
      },
      webhooks: hooks,
      deploy_keys: deployKeys,
      collaborators,
      teams,
      environments,
      github_pages: pages,
    },
    preserved_by_github: [
      'Git commit history, branches, tags, and repository ID',
      'Issues, Pull Requests, comments, labels, milestones, and releases',
      'Stars, watchers, forks, and repository visibility',
      'Outside collaborators (direct repository collaborators)',
      'Deploy keys and repository webhooks (payload URLs remain intact)',
      'Repository-level GitHub Actions workflow files in Git',
    ],
    must_recreate_or_verify: [
      ...(teams.length > 0 ? [`Organization team permissions (${teams.length} team(s)) are removed on transfer and must be recreated`] : []),
      ...(repoSecrets.length > 0 || referencedSecrets.size > 0
        ? ['Organization-level secrets do not transfer; verify all Actions secrets and environment secrets at destination']
        : []),
      ...(repoVariables.length > 0 || referencedVars.size > 0
        ? ['Organization-level variables do not transfer; verify all Actions variables at destination']
        : []),
      ...(workflowOwnerReferences.length > 0
        ? [`Update ${workflowOwnerReferences.length} hardcoded source-owner / repository_owner reference(s) in workflow files`]
        : []),
      ...(hooks.length > 0
        ? [`Verify ${hooks.length} webhook(s) and third-party GitHub App / CI / deploy integrations (e.g., Cloudflare, Vercel, CircleCI)`]
        : ['Verify any installed GitHub Apps and third-party CI/deployment integrations']),
      ...(pages.enabled
        ? ['Verify GitHub Pages custom domain (CNAME), DNS records, and Actions build permissions after transfer']
        : []),
      'Verify branch protection rules and rulesets if transferring between different GitHub plan tiers (e.g., Org/Pro to Free personal)',
      'Update local git remotes if needed (GitHub maintains redirects until source owner creates a repo with the same name)',
    ],
    authorization_gaps: authorizationGaps,
  };
}

export async function verifyRepositoryTransfer(a, _db, principal, ctx) {
  const source = await resolveGithubAccountIdentity(ctx.env, principal, a.source_account, ctx.fetcher);
  const destination = await resolveGithubAccountIdentity(ctx.env, principal, a.destination_account, ctx.fetcher);

  if (
    source.alias === destination.alias ||
    source.identity.login.toLowerCase() === destination.identity.login.toLowerCase() ||
    (source.identity.id !== null && destination.identity.id !== null && source.identity.id === destination.identity.id)
  ) {
    throw new GithubManagementError('IDENTICAL_ACCOUNTS', 'Source and destination GitHub accounts must be distinct');
  }

  const repoInput = String(a.repository || '').trim();
  const repoName = FULL_NAME.test(repoInput) ? repoInput.split('/')[1] : repoInput;
  if (!OWNER_NAME.test(repoName)) {
    throw new GithubManagementError('INVALID_INPUT', 'Invalid repository name');
  }

  let invitationAccepted = false;
  if (a.accept_invitation !== false) {
    const invRes = await githubApi(ctx.fetcher, '/user/repository_invitations', destination.token);
    if (invRes.ok && Array.isArray(invRes.data)) {
      const match = invRes.data.find((inv) => {
        const invRepoName = String(inv.repository?.name || '').toLowerCase();
        const inviterLogin = String(inv.inviter?.login || '').toLowerCase();
        return invRepoName === repoName.toLowerCase() && (!inviterLogin || inviterLogin === source.identity.login.toLowerCase());
      });
      if (match?.id) {
        const acceptRes = await githubApi(
          ctx.fetcher,
          `/user/repository_invitations/${encodeURIComponent(String(match.id))}`,
          destination.token,
          { method: 'PATCH' }
        );
        if (!acceptRes.ok) {
          throw classifyGithubError(acceptRes, 'Repository transfer invitation acceptance');
        }
        invitationAccepted = true;
      }
    }
  }

  const destRepoFull = `${destination.identity.login}/${repoName}`;
  const destRes = await githubApi(ctx.fetcher, `/repos/${destRepoFull}`, destination.token);
  if (destRes.status === 404) {
    return {
      operation: 'repository_transfer_verify',
      status: 'pending_acceptance',
      verified: false,
      invitation_accepted: invitationAccepted,
      source_account: source.alias,
      source_owner: source.identity.login,
      destination_account: destination.alias,
      destination_owner: destination.identity.login,
      destination_owner_id: destination.identity.id,
      expected_repository: destRepoFull,
      message: 'Repository is not yet accessible under the destination account; transfer acceptance may still be pending.',
    };
  }
  if (!destRes.ok) {
    throw classifyGithubError(destRes, `Destination repository verification for ${destRepoFull}`);
  }

  const details = normalizeRepoDetails(destRes.data, destRepoFull);
  if (String(details.owner || '').toLowerCase() !== destination.identity.login.toLowerCase()) {
    throw new GithubManagementError(
      'WRONG_DESTINATION',
      `Repository owner is ${details.owner || '<unknown>'}, expected destination ${destination.identity.login}`,
      { details: { actual_owner: details.owner, expected_owner: destination.identity.login } }
    );
  }
  if (a.expected_repo_id !== undefined && a.expected_repo_id !== null && details.id !== null && details.id !== a.expected_repo_id) {
    throw new GithubManagementError(
      'TRANSFER_VERIFICATION_FAILED',
      `Repository ID mismatch at destination: expected ${a.expected_repo_id}, got ${details.id}`
    );
  }
  if (a.expected_visibility && details.visibility !== a.expected_visibility) {
    throw new GithubManagementError(
      'VISIBILITY_MISMATCH',
      `Repository visibility changed during transfer: expected ${a.expected_visibility}, got ${details.visibility}`
    );
  }

  return {
    operation: 'repository_transfer_verify',
    status: 'verified',
    verified: true,
    invitation_accepted: invitationAccepted,
    source_account: source.alias,
    source_owner: source.identity.login,
    destination_account: destination.alias,
    destination_owner: destination.identity.login,
    destination_owner_id: destination.identity.id,
    repository: details,
  };
}

export async function transferRepository(a, db, principal, ctx) {
  const repo = String(a.repository || '').trim();
  if (!FULL_NAME.test(repo)) {
    throw new GithubManagementError('INVALID_INPUT', 'Invalid GitHub repository owner/name');
  }
  if (!Array.isArray(a.allowlist) || a.allowlist.length === 0) {
    throw new GithubManagementError('ALLOWLIST_VIOLATION', 'Explicit non-empty allowlist is required for repository transfer');
  }
  const allowlistNorm = new Set(a.allowlist.map((x) => String(x || '').trim().toLowerCase()).filter(Boolean));
  if (!allowlistNorm.has(repo.toLowerCase())) {
    throw new GithubManagementError('ALLOWLIST_VIOLATION', `Repository ${repo} is not in the caller's explicitly supplied allowlist`);
  }

  const source = await resolveGithubAccountIdentity(ctx.env, principal, a.source_account, ctx.fetcher);
  const destination = await resolveGithubAccountIdentity(ctx.env, principal, a.destination_account, ctx.fetcher);

  if (
    source.alias === destination.alias ||
    source.identity.login.toLowerCase() === destination.identity.login.toLowerCase() ||
    (source.identity.id !== null && destination.identity.id !== null && source.identity.id === destination.identity.id)
  ) {
    throw new GithubManagementError('IDENTICAL_ACCOUNTS', 'Source and destination GitHub accounts must be distinct');
  }

  const [, repoName] = repo.split('/');
  const targetName = a.new_name ? String(a.new_name).trim() : repoName;
  const auditId = crypto.randomUUID();
  const timestamp = new Date().toISOString();

  const srcRes = await githubApi(ctx.fetcher, `/repos/${repo}`, source.token);
  if (srcRes.status === 404) {
    const destCheck = await githubApi(ctx.fetcher, `/repos/${destination.identity.login}/${targetName}`, destination.token);
    if (
      destCheck.ok &&
      String(destCheck.data?.owner?.login || '').toLowerCase() === destination.identity.login.toLowerCase()
    ) {
      const destDetails = normalizeRepoDetails(destCheck.data);
      return {
        operation: 'repository_transfer',
        status: 'already_transferred',
        transferred: false,
        already_at_destination: true,
        verified: true,
        visibility_preserved: true,
        repository: destDetails,
        audit: {
          audit_id: auditId,
          timestamp,
          source_account: source.alias,
          source_owner: source.identity.login,
          destination_account: destination.alias,
          destination_owner: destination.identity.login,
          repository: repo,
          repository_id: destDetails.id,
        },
      };
    }
    throw classifyGithubError(srcRes, `Source repository lookup for ${repo}`);
  }
  if (!srcRes.ok) {
    throw classifyGithubError(srcRes, `Source repository lookup for ${repo}`);
  }

  const sourceDetails = normalizeRepoDetails(srcRes.data, repo);

  if (String(sourceDetails.owner || '').toLowerCase() === destination.identity.login.toLowerCase()) {
    const verification = await verifyRepositoryTransfer(
      {
        repository: repo,
        source_account: source.alias,
        destination_account: destination.alias,
        expected_repo_id: sourceDetails.id,
        expected_visibility: sourceDetails.visibility,
      },
      db,
      principal,
      ctx
    );
    return {
      operation: 'repository_transfer',
      status: 'already_transferred',
      transferred: false,
      already_at_destination: true,
      verified: verification.verified,
      visibility_preserved: true,
      repository: verification.repository,
      verification,
      audit: {
        audit_id: auditId,
        timestamp,
        source_account: source.alias,
        source_owner: source.identity.login,
        destination_account: destination.alias,
        destination_owner: destination.identity.login,
        repository: repo,
        repository_id: sourceDetails.id,
      },
    };
  }

  if (sourceDetails.permissions && sourceDetails.permissions.admin === false) {
    throw new GithubManagementError(
      'PERMISSION_DENIED',
      `Source account ${source.alias} lacks admin permission required to transfer ${repo}`,
      { statusCode: 403 }
    );
  }

  if (sourceDetails.owner_type === 'Organization' && a.allow_org_transfer !== true) {
    throw new GithubManagementError(
      'ORG_TRANSFER_UNAUTHORIZED',
      `Repository ${repo} is organization-controlled; explicit allow_org_transfer=true authorization is required`,
      { statusCode: 403 }
    );
  }

  const transferBody = {
    new_owner: destination.identity.login,
    ...(Array.isArray(a.team_ids) && a.team_ids.length > 0 ? { team_ids: a.team_ids } : {}),
    ...(a.new_name ? { new_name: targetName } : {}),
  };

  const transferRes = await githubApi(
    ctx.fetcher,
    `/repos/${sourceDetails.full_name || repo}/transfer`,
    source.token,
    { method: 'POST', body: transferBody }
  );

  if (!transferRes.ok) {
    const lowerMsg = String(transferRes.message || '').toLowerCase();
    if ((transferRes.status === 422 || transferRes.status === 409) && lowerMsg.includes('already') && lowerMsg.includes('transfer')) {
      return {
        operation: 'repository_transfer',
        status: 'pending_acceptance',
        transferred: false,
        already_at_destination: false,
        verified: false,
        repository: sourceDetails,
        audit: {
          audit_id: auditId,
          timestamp,
          source_account: source.alias,
          source_owner: source.identity.login,
          destination_account: destination.alias,
          destination_owner: destination.identity.login,
          repository: repo,
          repository_id: sourceDetails.id,
        },
        next_step: 'Transfer is already pending; call atax_github_repository_transfer_verify to confirm acceptance and ownership.',
      };
    }
    throw classifyGithubError(transferRes, `GitHub repository transfer for ${repo}`, { orgContext: true });
  }

  const transferData = transferRes.data || {};
  const returnedOwner = transferData.owner?.login ? String(transferData.owner.login).toLowerCase() : null;
  if (returnedOwner && returnedOwner !== destination.identity.login.toLowerCase() && returnedOwner !== String(sourceDetails.owner || '').toLowerCase()) {
    throw new GithubManagementError(
      'WRONG_DESTINATION',
      `GitHub transfer response returned unexpected owner ${transferData.owner.login}, expected ${destination.identity.login}`
    );
  }

  let verification = null;
  if (a.verify_immediately !== false) {
    verification = await verifyRepositoryTransfer(
      {
        repository: `${destination.identity.login}/${targetName}`,
        source_account: source.alias,
        destination_account: destination.alias,
        expected_repo_id: sourceDetails.id,
        expected_visibility: sourceDetails.visibility,
        accept_invitation: true,
      },
      db,
      principal,
      ctx
    );
  }

  const verified = Boolean(verification?.verified);
  const status = verified ? 'transferred' : 'pending_acceptance';

  return {
    operation: 'repository_transfer',
    status,
    transferred: verified,
    already_at_destination: false,
    verified,
    visibility_preserved: verified ? verification.repository?.visibility === sourceDetails.visibility : null,
    source_repository: sourceDetails,
    repository: verification?.repository || normalizeRepoDetails(transferData, repo),
    verification,
    audit: {
      audit_id: auditId,
      timestamp,
      source_account: source.alias,
      source_owner: source.identity.login,
      source_owner_id: source.identity.id,
      destination_account: destination.alias,
      destination_owner: destination.identity.login,
      destination_owner_id: destination.identity.id,
      repository: repo,
      repository_id: sourceDetails.id,
      allowlist_verified: true,
    },
  };
}


async function readForkPair(sourceRepo, selected, ctx) {
  const sourceRes = await githubApi(ctx.fetcher, `/repos/${sourceRepo}`, selected.token);
  if (!sourceRes.ok) throw classifyForkApiError(sourceRes, `GitHub source repository lookup for ${sourceRepo}`);

  const sourceData = sourceRes.data || {};
  const sourceFullName = String(sourceData.full_name || '').trim();
  if (!FULL_NAME.test(sourceFullName) || sourceFullName.toLowerCase() !== sourceRepo.toLowerCase()) {
    throw new GithubManagementError('SOURCE_IDENTITY_MISMATCH', 'GitHub returned a different source repository identity');
  }

  const sourceDetails = normalizeRepoDetails(sourceData, sourceFullName);
  const targetName = String(sourceData.name || sourceFullName.split('/')[1] || '').trim();
  if (!OWNER_NAME.test(targetName)) throw new GithubManagementError('INVALID_INPUT', 'GitHub source repository has an invalid repository name');

  const targetFullName = `${selected.identity.login}/${targetName}`;
  if (sourceFullName.toLowerCase() === targetFullName.toLowerCase()) {
    throw new GithubManagementError('FORK_NOT_REQUIRED', 'The authenticated account already owns the source repository; GitHub cannot fork a repository into its own owner');
  }

  const targetRes = await githubApi(ctx.fetcher, `/repos/${targetFullName}`, selected.token);
  if (targetRes.status === 404) return { ready: false, source: sourceDetails, sourceData, targetFullName };
  if (!targetRes.ok) throw classifyForkApiError(targetRes, `GitHub fork lookup for ${targetFullName}`);

  const targetData = targetRes.data || {};
  const targetFullNameReturned = String(targetData.full_name || '').trim();
  const targetOwner = String(targetData.owner?.login || '').trim();
  const parentFullName = String(targetData.parent?.full_name || targetData.source?.full_name || '').trim();
  if (
    targetFullNameReturned.toLowerCase() !== targetFullName.toLowerCase() ||
    targetOwner.toLowerCase() !== selected.identity.login.toLowerCase()
  ) {
    throw new GithubManagementError('FORK_WRONG_OWNER', 'The repository with the expected name is not owned by the authenticated GitHub account');
  }
  if (targetData.fork !== true || parentFullName.toLowerCase() !== sourceFullName.toLowerCase()) {
    throw new GithubManagementError('FORK_CONFLICT', `${targetFullName} already exists but is not a fork of ${sourceFullName}`);
  }
  if (sourceData.id && targetData.parent?.id && Number(sourceData.id) !== Number(targetData.parent.id)) {
    throw new GithubManagementError('FORK_PARENT_MISMATCH', 'GitHub fork parent repository ID does not match the requested source');
  }

  const targetDetails = normalizeRepoDetails(targetData, targetFullName);
  if (targetDetails.visibility !== sourceDetails.visibility) {
    throw new GithubManagementError('FORK_VISIBILITY_MISMATCH', 'Fork visibility does not match the source repository visibility');
  }
  const sourceBranch = String(sourceData.default_branch || '').trim();
  const forkBranch = String(targetData.default_branch || '').trim();
  if (!sourceBranch || !forkBranch || sourceBranch !== forkBranch) {
    throw new GithubManagementError('FORK_DEFAULT_BRANCH_MISMATCH', 'Fork default branch does not match the source repository default branch');
  }

  const [sourceBranchRes, forkBranchRes] = await Promise.all([
    githubApi(ctx.fetcher, `/repos/${sourceFullName}/branches/${encodeURIComponent(sourceBranch)}`, selected.token),
    githubApi(ctx.fetcher, `/repos/${targetFullName}/branches/${encodeURIComponent(forkBranch)}`, selected.token),
  ]);
  if (!sourceBranchRes.ok) throw classifyForkApiError(sourceBranchRes, 'GitHub source default-branch lookup');
  if (!forkBranchRes.ok) {
    if (forkBranchRes.status === 404 || forkBranchRes.status === 409) {
      return {
        ready: false,
        reason: 'fork_default_branch_propagating',
        source: sourceDetails,
        sourceData,
        repository: targetDetails,
        parent: { full_name: parentFullName, id: targetData.parent?.id ?? null },
        targetFullName,
      };
    }
    throw classifyForkApiError(forkBranchRes, 'GitHub fork default-branch lookup');
  }

  const sourceHeadSha = String(sourceBranchRes.data?.commit?.sha || '');
  const forkHeadSha = String(forkBranchRes.data?.commit?.sha || '');
  if (!/^[0-9a-f]{40}$/i.test(sourceHeadSha) || !/^[0-9a-f]{40}$/i.test(forkHeadSha)) {
    throw new GithubManagementError('FORK_HEAD_UNAVAILABLE', 'GitHub did not return a valid source and fork default-branch commit SHA');
  }

  return {
    ready: true,
    source: sourceDetails,
    repository: targetDetails,
    parent: { full_name: parentFullName, id: targetData.parent?.id ?? null },
    source_head_sha: sourceHeadSha,
    fork_head_sha: forkHeadSha,
    same_head_as_source: sourceHeadSha.toLowerCase() === forkHeadSha.toLowerCase(),
    account_owner: selected.identity.login,
  };
}

function classifyForkApiError(res, context) {
  const message = res.message ? `: ${res.message}` : '';
  if (res.status === 401 || res.status === 403) {
    return new GithubManagementError('PERMISSION_DENIED', `${context} failed due to insufficient permissions (HTTP ${res.status}${message})`, { statusCode: res.status });
  }
  if (res.status === 404) {
    return new GithubManagementError('NOT_FOUND', `${context} not found (HTTP 404${message})`, { statusCode: 404 });
  }
  return new GithubManagementError('FORK_FAILED', `${context} failed (HTTP ${res.status}${message})`, { statusCode: res.status });
}

function formatVerifiedFork(state, selected, status) {
  return {
    operation: 'repository_fork',
    status,
    verified: true,
    account: selected.alias,
    destination_owner: selected.identity.login,
    source_repository: state.source,
    repository: state.repository,
    parent: state.parent,
    source_head_sha: state.source_head_sha,
    fork_head_sha: state.fork_head_sha,
    same_head_as_source: state.same_head_as_source,
    fork_network_verified: true,
  };
}

export async function verifyRepositoryFork(a, _db, principal, ctx) {
  const sourceRepo = String(a.repository || '').trim();
  if (!FULL_NAME.test(sourceRepo)) throw new GithubManagementError('INVALID_INPUT', 'Invalid GitHub source repository owner/name');
  const selected = await resolveGithubAccountIdentity(ctx.env, principal, a.account, ctx.fetcher);
  if (selected.identity.type !== 'User') {
    throw new GithubManagementError('INVALID_DESTINATION', 'Repository forks from this operation must be created under the authenticated personal GitHub user account');
  }
  const state = await readForkPair(sourceRepo, selected, ctx);
  if (!state.ready) {
    return {
      operation: 'repository_fork_verify',
      status: 'pending',
      verified: false,
      account: selected.alias,
      destination_owner: selected.identity.login,
      source_repository: state.source,
      expected_repository: state.targetFullName,
      next_step: 'Retry atax_github_repository_fork_verify after GitHub finishes creating the fork.',
    };
  }
  return formatVerifiedFork(state, selected, 'verified');
}

export async function forkRepository(a, _db, principal, ctx) {
  const sourceRepo = String(a.repository || '').trim();
  if (!FULL_NAME.test(sourceRepo)) throw new GithubManagementError('INVALID_INPUT', 'Invalid GitHub source repository owner/name');
  const selected = await resolveGithubAccountIdentity(ctx.env, principal, a.account, ctx.fetcher);
  if (selected.identity.type !== 'User') {
    throw new GithubManagementError('INVALID_DESTINATION', 'Repository forks from this operation must be created under the authenticated personal GitHub user account');
  }

  const existing = await readForkPair(sourceRepo, selected, ctx);
  if (existing.ready) return formatVerifiedFork(existing, selected, 'already_forked');

  const forkRes = await githubApi(ctx.fetcher, `/repos/${sourceRepo}/forks`, selected.token, { method: 'POST', body: {} });
  if (!forkRes.ok) {
    if (forkRes.status === 409 || forkRes.status === 422) {
      const raced = await readForkPair(sourceRepo, selected, ctx);
      if (raced.ready) return formatVerifiedFork(raced, selected, 'already_forked');
      throw new GithubManagementError('FORK_CONFLICT', `GitHub rejected fork creation (HTTP ${forkRes.status}${forkRes.message ? `: ${forkRes.message}` : ''})`, {
        statusCode: forkRes.status,
      });
    }
    throw classifyForkApiError(forkRes, `GitHub fork creation for ${sourceRepo}`);
  }

  const waitSeconds = Math.min(Math.max(Number.isInteger(a.wait_seconds) ? a.wait_seconds : 30, 1), 60);
  const deadline = Date.now() + waitSeconds * 1000;
  let delayMs = 250;
  while (true) {
    const state = await readForkPair(sourceRepo, selected, ctx);
    if (state.ready) return formatVerifiedFork(state, selected, 'forked');
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      return {
        operation: 'repository_fork',
        status: 'pending',
        verified: false,
        account: selected.alias,
        destination_owner: selected.identity.login,
        source_repository: state.source,
        expected_repository: state.targetFullName,
        request_status: forkRes.status,
        next_tool: 'atax_github_repository_fork_verify',
        next_step: 'GitHub accepted the fork request but the repository is not visible yet. Poll the verification operation; do not treat this response as a completed fork.',
      };
    }
    await new Promise((resolve) => setTimeout(resolve, Math.min(delayMs, remaining)));
    delayMs = Math.min(delayMs * 2, 2000);
  }
}
