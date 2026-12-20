/**
 * Independent Repository Backup / Mirroring Engine (Section 6).
 * Strictly separated from CI/CD execution routing:
 *   1 canonical source repository -> 0..N destination repository accounts/repos.
 *   Backup destinations MUST NEVER become accidental canonical execution sources.
 */
import { getProviderManifest } from './provider-manifests.mjs';

export const CONFLICT_POLICIES = Object.freeze(['source_wins', 'fail_on_conflict', 'manual_review']);
export const SYNC_MODES = Object.freeze(['manual', 'scheduled_poll', 'webhook_verified']);
export const VISIBILITY_POLICIES = Object.freeze(['match_source', 'private_only', 'allow_public']);

const REPO_NAME_FORBIDDEN = /^(?:FMRL(?:-|$)|ATAX$|Agent-Workspace-1$)/i;

function isReservedRepoPath(repoPath = '') {
  const leaf = String(repoPath).split('/').pop() || '';
  return REPO_NAME_FORBIDDEN.test(leaf);
}

function normalizeEndpoint(endpoint = {}, role = 'source') {
  const provider = String(endpoint.provider || '').trim().toLowerCase();
  const alias = String(endpoint.alias || '').trim().toUpperCase();
  const repository = String(endpoint.repository || '').trim();
  const branch = String(endpoint.branch || 'main').trim().replace(/^refs\/heads\//, '');
  const visibility = endpoint.visibility === 'public' ? 'public' : 'private';
  return {
    provider,
    alias,
    repository,
    branch: branch || 'main',
    visibility,
    mirrorId: endpoint.mirrorId ?? null,
    executionSourceAllowed: role === 'source',
  };
}

/** Validate 1 -> 0..N backup policy against repository capability contracts and security rules. */
export function validateBackupPolicy(policyInput = {}) {
  const errors = [];
  const name = String(policyInput.name || '').trim() || 'Repository Backup Policy';
  const source = normalizeEndpoint(policyInput.source || {}, 'source');

  const srcManifest = getProviderManifest(source.provider);
  if (!srcManifest) {
    errors.push(`Unknown source provider: ${source.provider || '<empty>'}`);
  } else if (!srcManifest.capability_contracts?.repository?.supported) {
    errors.push(`Source provider ${source.provider} does not provide canonical repository storage.`);
  }
  if (!source.alias || !/^[A-Z][A-Z0-9_]{0,47}$/.test(source.alias)) {
    errors.push('Valid source account alias is required.');
  }
  if (!source.repository) {
    errors.push('Source repository identifier is required.');
  } else if (isReservedRepoPath(source.repository)) {
    errors.push('FMRL-* and ATAX repositories cannot be enrolled in backup policies.');
  }

  const rawDests = Array.isArray(policyInput.destinations) ? policyInput.destinations : [];
  const destinations = rawDests.map((d) => normalizeEndpoint(d, 'destination'));
  const seenDest = new Set();

  for (let i = 0; i < destinations.length; i += 1) {
    const dest = destinations[i];
    const destManifest = getProviderManifest(dest.provider);
    if (!destManifest) {
      errors.push(`Destination #${i + 1}: unknown provider "${dest.provider}".`);
      continue;
    }
    if (
      !destManifest.capability_contracts?.repository?.supported &&
      !destManifest.capability_contracts?.backup_mirror?.supported
    ) {
      errors.push(
        `Destination #${i + 1}: ${dest.provider} does not support repository/backup storage (e.g. CircleCI/Cloud Shell/Cloudflare are NOT repo hosts).`
      );
    }
    if (!dest.alias || !/^[A-Z][A-Z0-9_]{0,47}$/.test(dest.alias)) {
      errors.push(`Destination #${i + 1}: valid destination account alias is required.`);
    }
    if (!dest.repository) {
      errors.push(`Destination #${i + 1}: destination repository identifier is required.`);
    } else if (isReservedRepoPath(dest.repository)) {
      errors.push(`Destination #${i + 1}: FMRL-* and ATAX repositories cannot be backup targets.`);
    }
    if (
      dest.provider === source.provider &&
      dest.alias === source.alias &&
      dest.repository.toLowerCase() === source.repository.toLowerCase()
    ) {
      errors.push(`Destination #${i + 1}: cannot mirror a repository onto itself.`);
    }
    const sig = `${dest.provider}:${dest.alias}:${dest.repository.toLowerCase()}`;
    if (seenDest.has(sig)) {
      errors.push(`Destination #${i + 1}: duplicate destination (${sig}).`);
    }
    seenDest.add(sig);

    const visibilityPolicy = VISIBILITY_POLICIES.includes(policyInput.visibilityPolicy)
      ? policyInput.visibilityPolicy
      : 'private_only';
    if (visibilityPolicy === 'private_only' && dest.visibility === 'public') {
      errors.push(`Destination #${i + 1}: public destination violates private_only visibility policy.`);
    }
    if (visibilityPolicy === 'match_source' && source.visibility === 'private' && dest.visibility === 'public') {
      errors.push(`Destination #${i + 1}: cannot backup a private canonical repo to a public destination.`);
    }
  }

  const syncMode = SYNC_MODES.includes(policyInput.syncMode) ? policyInput.syncMode : 'manual';
  const conflictPolicy = CONFLICT_POLICIES.includes(policyInput.conflictPolicy)
    ? policyInput.conflictPolicy
    : 'fail_on_conflict';
  const visibilityPolicy = VISIBILITY_POLICIES.includes(policyInput.visibilityPolicy)
    ? policyInput.visibilityPolicy
    : 'private_only';

  return {
    valid: errors.length === 0,
    errors,
    policy: {
      id: policyInput.id ? String(policyInput.id) : null,
      name,
      enabled: policyInput.enabled !== false,
      canonicalSourceLocked: true,
      independentFromCiRouting: true,
      source,
      destinations,
      syncMode,
      scheduleCron: policyInput.scheduleCron ? String(policyInput.scheduleCron).trim() : null,
      branchPolicy: String(policyInput.branchPolicy || 'default_and_protected').trim(),
      refs: Array.isArray(policyInput.refs) && policyInput.refs.length > 0
        ? policyInput.refs.map((r) => String(r).trim()).filter(Boolean)
        : [source.branch || 'main'],
      visibilityPolicy,
      lfsPolicy: String(policyInput.lfsPolicy || 'include_lfs_if_supported').trim(),
      artifactPolicy: String(policyInput.artifactPolicy || 'metadata_only').trim(),
      conflictPolicy,
    },
  };
}

function buildAuthHeader(provider, credential, metadata = {}) {
  if (provider === 'azure_devops') {
    if (/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(credential)) {
      return `Bearer ${credential}`;
    }
    return `Basic ${btoa(`:${credential}`)}`;
  }
  if (provider === 'bitbucket' && typeof metadata.username === 'string' && metadata.username.trim()) {
    return `Basic ${btoa(`${metadata.username.trim()}:${credential}`)}`;
  }
  if (provider === 'gitea') {
    return `token ${credential}`;
  }
  return `Bearer ${credential}`;
}

/**
 * Inspect exact HEAD commit SHA & visibility of a repository ref via real provider APIs.
 */
export async function inspectRepositoryRef(endpoint, credentialEntry, fetcher = fetch) {
  const { provider, repository, branch = 'main' } = endpoint;
  if (!credentialEntry?.token) {
    return {
      ok: false,
      exists: false,
      status: 404,
      sha: null,
      visibility: null,
      error: `No enabled Vault credential found for ${provider}:${endpoint.alias}.`,
    };
  }
  const meta = credentialEntry.metadata || {};
  const headers = {
    Accept: 'application/json',
    Authorization: buildAuthHeader(provider, credentialEntry.token, meta),
    'User-Agent': 'atax-backup-verifier',
  };

  if (provider === 'github') {
    headers['X-GitHub-Api-Version'] = '2022-11-28';
    const repoRes = await fetcher(`https://api.github.com/repos/${repository}`, { method: 'GET', headers, redirect: 'manual' });
    if (!repoRes.ok) {
      return { ok: false, exists: repoRes.status !== 404, status: repoRes.status, sha: null, visibility: null, error: `GitHub repo lookup failed (HTTP ${repoRes.status}).` };
    }
    const repoData = await repoRes.json().catch(() => ({}));
    const refRes = await fetcher(`https://api.github.com/repos/${repository}/git/ref/heads/${encodeURIComponent(branch)}`, { method: 'GET', headers, redirect: 'manual' });
    const refData = await refRes.json().catch(() => ({}));
    return {
      ok: refRes.ok,
      exists: true,
      status: refRes.status,
      sha: refData?.object?.sha || null,
      visibility: repoData?.private ? 'private' : 'public',
      defaultBranch: repoData?.default_branch || branch,
      error: refRes.ok ? null : `GitHub ref heads/${branch} lookup failed (HTTP ${refRes.status}).`,
    };
  }

  if (provider === 'gitlab') {
    const baseUrl = String(meta.base_url || 'https://gitlab.com').replace(/\/+$/, '');
    const projEnc = encodeURIComponent(repository);
    const projRes = await fetcher(`${baseUrl}/api/v4/projects/${projEnc}`, { method: 'GET', headers, redirect: 'manual' });
    if (!projRes.ok) {
      return { ok: false, exists: projRes.status !== 404, status: projRes.status, sha: null, visibility: null, error: `GitLab project lookup failed (HTTP ${projRes.status}).` };
    }
    const projData = await projRes.json().catch(() => ({}));
    const branchRes = await fetcher(`${baseUrl}/api/v4/projects/${projEnc}/repository/branches/${encodeURIComponent(branch)}`, { method: 'GET', headers, redirect: 'manual' });
    const branchData = await branchRes.json().catch(() => ({}));
    return {
      ok: branchRes.ok,
      exists: true,
      status: branchRes.status,
      sha: branchData?.commit?.id || null,
      visibility: projData?.visibility || 'private',
      defaultBranch: projData?.default_branch || branch,
      error: branchRes.ok ? null : `GitLab branch ${branch} lookup failed (HTTP ${branchRes.status}).`,
    };
  }

  if (provider === 'azure_devops') {
    // repository format: "org/project/repo" or "project/repo" when metadata.org set, or "repo" when org+project set
    const parts = repository.split('/').filter(Boolean);
    const org = parts.length >= 3 ? parts[0] : String(meta.org || credentialEntry.accountId || '').trim();
    const project = parts.length >= 3 ? parts[1] : parts.length === 2 ? parts[0] : String(meta.project || '').trim();
    const repoName = parts[parts.length - 1] || repository;
    if (!org || !project || !repoName) {
      return { ok: false, exists: false, status: 400, sha: null, visibility: null, error: 'Azure Repos requires org/project/repo or org+project metadata.' };
    }
    const repoRes = await fetcher(
      `https://dev.azure.com/${encodeURIComponent(org)}/${encodeURIComponent(project)}/_apis/git/repositories/${encodeURIComponent(repoName)}?api-version=7.1`,
      { method: 'GET', headers, redirect: 'manual' }
    );
    if (!repoRes.ok) {
      return { ok: false, exists: repoRes.status !== 404, status: repoRes.status, sha: null, visibility: null, error: `Azure Repos lookup failed (HTTP ${repoRes.status}).` };
    }
    const repoData = await repoRes.json().catch(() => ({}));
    const refsRes = await fetcher(
      `https://dev.azure.com/${encodeURIComponent(org)}/${encodeURIComponent(project)}/_apis/git/repositories/${encodeURIComponent(repoName)}/refs?filter=${encodeURIComponent(`heads/${branch}`)}&api-version=7.1`,
      { method: 'GET', headers, redirect: 'manual' }
    );
    const refsData = await refsRes.json().catch(() => ({}));
    const refHit = Array.isArray(refsData?.value) ? refsData.value[0] : null;
    return {
      ok: refsRes.ok && Boolean(refHit?.objectId),
      exists: true,
      status: refsRes.status,
      sha: refHit?.objectId || null,
      visibility: repoData?.project?.visibility || 'private',
      defaultBranch: repoData?.defaultBranch?.replace(/^refs\/heads\//, '') || branch,
      error: refHit?.objectId ? null : `Azure Repos ref heads/${branch} not found.`,
    };
  }

  if (provider === 'bitbucket') {
    const parts = repository.split('/').filter(Boolean);
    const ws = parts.length >= 2 ? parts[0] : String(meta.workspace || credentialEntry.accountId || '').trim();
    const slug = parts[parts.length - 1] || repository;
    if (!ws || !slug) {
      return { ok: false, exists: false, status: 400, sha: null, visibility: null, error: 'Bitbucket requires workspace/repo.' };
    }
    const repoRes = await fetcher(`https://api.bitbucket.org/2.0/repositories/${encodeURIComponent(ws)}/${encodeURIComponent(slug)}`, { method: 'GET', headers, redirect: 'manual' });
    if (!repoRes.ok) {
      return { ok: false, exists: repoRes.status !== 404, status: repoRes.status, sha: null, visibility: null, error: `Bitbucket repo lookup failed (HTTP ${repoRes.status}).` };
    }
    const repoData = await repoRes.json().catch(() => ({}));
    const brRes = await fetcher(`https://api.bitbucket.org/2.0/repositories/${encodeURIComponent(ws)}/${encodeURIComponent(slug)}/refs/branches/${encodeURIComponent(branch)}`, { method: 'GET', headers, redirect: 'manual' });
    const brData = await brRes.json().catch(() => ({}));
    return {
      ok: brRes.ok,
      exists: true,
      status: brRes.status,
      sha: brData?.target?.hash || null,
      visibility: repoData?.is_private === false ? 'public' : 'private',
      defaultBranch: repoData?.mainbranch?.name || branch,
      error: brRes.ok ? null : `Bitbucket branch ${branch} lookup failed (HTTP ${brRes.status}).`,
    };
  }

  if (provider === 'gitea') {
    const baseUrl = String(meta.base_url || 'https://gitea.com').replace(/\/+$/, '');
    const parts = repository.split('/').filter(Boolean);
    const owner = parts.length >= 2 ? parts[0] : String(meta.owner || credentialEntry.accountId || '').trim();
    const repoName = parts[parts.length - 1] || repository;
    if (!owner || !repoName) {
      return { ok: false, exists: false, status: 400, sha: null, visibility: null, error: 'Gitea requires owner/repo.' };
    }
    const repoRes = await fetcher(`${baseUrl}/api/v1/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repoName)}`, { method: 'GET', headers, redirect: 'manual' });
    if (!repoRes.ok) {
      return { ok: false, exists: repoRes.status !== 404, status: repoRes.status, sha: null, visibility: null, error: `Gitea repo lookup failed (HTTP ${repoRes.status}).` };
    }
    const repoData = await repoRes.json().catch(() => ({}));
    const brRes = await fetcher(`${baseUrl}/api/v1/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repoName)}/branches/${encodeURIComponent(branch)}`, { method: 'GET', headers, redirect: 'manual' });
    const brData = await brRes.json().catch(() => ({}));
    return {
      ok: brRes.ok,
      exists: true,
      status: brRes.status,
      sha: brData?.commit?.id || null,
      visibility: repoData?.private === false ? 'public' : 'private',
      defaultBranch: repoData?.default_branch || branch,
      error: brRes.ok ? null : `Gitea branch ${branch} lookup failed (HTTP ${brRes.status}).`,
    };
  }

  return { ok: false, exists: false, status: 400, sha: null, visibility: null, error: `Unsupported repository provider: ${provider}` };
}

/**
 * Evaluate conflict status between canonical source HEAD and a backup destination.
 */
export function evaluateBackupSyncState(policy, sourceState, destState) {
  if (!sourceState?.ok) {
    return { status: 'source_unavailable', conflict: false, verified: false, action: 'none', reason: sourceState?.error || 'Source ref unavailable' };
  }
  if (!destState?.exists) {
    return { status: 'destination_missing', conflict: false, verified: false, action: 'provision_or_create_mirror', reason: destState?.error || 'Destination repository not found' };
  }

  const visibilityViolation =
    (policy.visibilityPolicy === 'private_only' && destState.visibility === 'public') ||
    (policy.visibilityPolicy === 'match_source' && sourceState.visibility === 'private' && destState.visibility === 'public');

  if (visibilityViolation) {
    return {
      status: 'visibility_policy_violation',
      conflict: true,
      verified: false,
      action: 'blocked_visibility',
      reason: `Destination is ${destState.visibility}, violating ${policy.visibilityPolicy} policy.`,
    };
  }

  if (sourceState.sha && destState.sha && sourceState.sha === destState.sha) {
    return {
      status: 'in_sync_verified',
      conflict: false,
      verified: true,
      action: 'verified',
      reason: `Destination HEAD matches canonical source (${sourceState.sha.slice(0, 12)}).`,
    };
  }

  // Diverged or behind
  if (policy.conflictPolicy === 'fail_on_conflict' && destState.sha) {
    return {
      status: 'conflict_blocked',
      conflict: true,
      verified: false,
      action: 'blocked_by_fail_on_conflict',
      reason: `Destination ref (${destState.sha.slice(0, 12)}) differs from canonical source (${String(sourceState.sha || '').slice(0, 12)}); policy is fail_on_conflict.`,
    };
  }
  if (policy.conflictPolicy === 'manual_review' && destState.sha) {
    return {
      status: 'needs_manual_review',
      conflict: true,
      verified: false,
      action: 'awaiting_manual_review',
      reason: `Destination ref (${destState.sha.slice(0, 12)}) differs from canonical source (${String(sourceState.sha || '').slice(0, 12)}); manual review required.`,
    };
  }
  return {
    status: 'sync_required',
    conflict: Boolean(destState.sha),
    verified: false,
    action: 'push_source_wins',
    reason: `Canonical source (${String(sourceState.sha || 'unknown').slice(0, 12)}) is ahead or differs; source_wins policy permits push mirror sync.`,
  };
}

/**
 * Trigger native push mirror where supported (e.g. GitLab remote_mirrors sync)
 * and independently verify 1 -> N destination states without ever elevating destinations
 * to canonical execution sources.
 */
export async function executeBackupSync(policyInput, credentialsByKey = new Map(), fetcher = fetch) {
  const checkedAt = new Date().toISOString();
  const validation = validateBackupPolicy(policyInput);
  if (!validation.valid) {
    return {
      ok: false,
      checkedAt,
      policy: validation.policy,
      errors: validation.errors,
      sourceState: null,
      destinations: [],
    };
  }

  const policy = validation.policy;
  const srcKey = `${policy.source.provider}:${policy.source.alias}`;
  const srcCred = credentialsByKey.get(srcKey) || null;
  const sourceState = await inspectRepositoryRef(policy.source, srcCred, fetcher);

  const destinationResults = [];
  for (const dest of policy.destinations) {
    const destKey = `${dest.provider}:${dest.alias}`;
    const destCred = credentialsByKey.get(destKey) || null;

    // If source is GitLab and mirrorId exists, trigger native push mirror sync when source_wins
    let mirrorSyncTriggered = false;
    let mirrorSyncMessage = null;
    if (
      sourceState.ok &&
      policy.source.provider === 'gitlab' &&
      dest.mirrorId &&
      srcCred?.token &&
      policy.conflictPolicy === 'source_wins'
    ) {
      const baseUrl = String(srcCred.metadata?.base_url || 'https://gitlab.com').replace(/\/+$/, '');
      const syncRes = await fetcher(
        `${baseUrl}/api/v4/projects/${encodeURIComponent(policy.source.repository)}/remote_mirrors/${encodeURIComponent(String(dest.mirrorId))}/sync`,
        {
          method: 'POST',
          headers: {
            Accept: 'application/json',
            Authorization: buildAuthHeader('gitlab', srcCred.token, srcCred.metadata),
          },
          redirect: 'manual',
        }
      ).catch(() => null);
      if (syncRes?.ok) {
        mirrorSyncTriggered = true;
        mirrorSyncMessage = 'GitLab push mirror sync triggered.';
      }
    }

    const destState = await inspectRepositoryRef(dest, destCred, fetcher);
    const evaluation = evaluateBackupSyncState(policy, sourceState, destState);

    destinationResults.push({
      provider: dest.provider,
      alias: dest.alias,
      repository: dest.repository,
      branch: dest.branch,
      executionSourceAllowed: false,
      mirrorSyncTriggered,
      mirrorSyncMessage,
      remoteState: destState,
      ...evaluation,
    });
  }

  const allVerified =
    sourceState.ok &&
    destinationResults.length > 0 &&
    destinationResults.every((d) => d.verified);

  return {
    ok: sourceState.ok && destinationResults.every((d) => !d.conflict && d.status !== 'visibility_policy_violation'),
    allVerified,
    canonicalSource: `${policy.source.provider}:${policy.source.alias}/${policy.source.repository}@${policy.source.branch}`,
    independentFromCiRouting: true,
    checkedAt,
    policy,
    sourceState,
    destinations: destinationResults,
  };
}
