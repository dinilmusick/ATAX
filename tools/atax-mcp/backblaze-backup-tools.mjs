/**
 * Backblaze B2 Native API v3 + Multi-Account GitHub Repository Backup Tools.
 *
 * Stores each GitHub account's repositories in a dedicated top-level folder
 * inside the connected Backblaze B2 bucket:
 *   <GITHUB_ACCOUNT_ALIAS>/<repo_name>/<branch>-<sha12>.tar.gz
 *   <GITHUB_ACCOUNT_ALIAS>/manifest.json
 */
import { availableAccounts, resolveUnifiedCredential } from './provider-accounts.mjs';

const DEFAULT_BACKUP_BUCKET = 'atax-github-backups';
const FMRL_REPO_RE = /^FMRL(?:-|$)/i;
const TEMPLATE_REPO_RE = /^tpl/i;
const SAFE_SEGMENT_RE = /[^A-Za-z0-9._-]+/g;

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

function toBase64(str) {
  if (typeof btoa === 'function') return btoa(str);
  return Buffer.from(str, 'utf8').toString('base64');
}

function encodeB2FileName(path) {
  return String(path)
    .split('/')
    .filter(Boolean)
    .map((seg) => encodeURIComponent(seg))
    .join('/');
}

function sanitizeSegment(value, fallback = 'unknown') {
  const cleaned = String(value || '').trim().replace(SAFE_SEGMENT_RE, '_').replace(/^_+|_+$/g, '');
  return cleaned || fallback;
}

async function sha1Hex(bytes) {
  const buf = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const digest = await crypto.subtle.digest('SHA-1', buf);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function resolveB2Credential(env, principal, requestedAlias = null) {
  const entry = resolveUnifiedCredential(env, principal, 'backblaze_b2', requestedAlias || undefined);
  const meta = entry.metadata && typeof entry.metadata === 'object' ? entry.metadata : {};
  const keyId = String(entry.accountId || meta.key_id || '').trim();
  const appKey = String(entry.token || '').trim();
  if (!keyId || !appKey) {
    throw new Error(
      `Backblaze B2 account ${entry.alias} is missing Application Key ID or Application Key in ATAX Vault.`
    );
  }
  return {
    alias: entry.alias,
    keyId,
    appKey,
    metadata: meta,
  };
}

/** Authorize against Backblaze B2 Native API v3. */
export async function authorizeB2(b2Cred, fetcher = fetch) {
  const res = await fetcher('https://api.backblazeb2.com/b2api/v3/b2_authorize_account', {
    method: 'GET',
    headers: {
      Authorization: `Basic ${toBase64(`${b2Cred.keyId}:${b2Cred.appKey}`)}`,
      Accept: 'application/json',
    },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data?.authorizationToken) {
    const msg = data?.message || data?.code || `HTTP ${res.status}`;
    throw new Error(`Backblaze B2 authorization failed (${msg}).`);
  }
  const storageApi = data.apiInfo?.storageApi || {};
  const apiUrl = String(storageApi.apiUrl || data.apiUrl || '').replace(/\/+$/, '');
  const downloadUrl = String(storageApi.downloadUrl || data.downloadUrl || '').replace(/\/+$/, '');
  const s3ApiUrl = String(storageApi.s3ApiUrl || '').replace(/\/+$/, '') || null;
  const allowed = storageApi.allowed || data.allowed || {};
  const scopedBucketId = allowed.bucketId || storageApi.bucketId || null;
  const scopedBucketName = allowed.bucketName || storageApi.bucketName || null;
  const capabilities = Array.isArray(allowed.capabilities)
    ? allowed.capabilities
    : Array.isArray(storageApi.capabilities)
      ? storageApi.capabilities
      : [];

  return {
    accountId: data.accountId,
    authorizationToken: data.authorizationToken,
    apiUrl,
    downloadUrl,
    s3ApiUrl,
    scopedBucketId,
    scopedBucketName,
    capabilities,
  };
}

/** List accessible Backblaze B2 buckets (handles bucket-scoped keys cleanly). */
export async function listB2Buckets(auth, fetcher = fetch) {
  if (auth.scopedBucketId && auth.scopedBucketName) {
    return [
      {
        bucketId: auth.scopedBucketId,
        bucketName: auth.scopedBucketName,
        bucketType: 'scoped_key',
      },
    ];
  }
  const body = { accountId: auth.accountId };
  if (auth.scopedBucketId) body.bucketId = auth.scopedBucketId;
  const res = await fetcher(`${auth.apiUrl}/b2api/v3/b2_list_buckets`, {
    method: 'POST',
    headers: {
      Authorization: auth.authorizationToken,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = data?.message || data?.code || `HTTP ${res.status}`;
    throw new Error(`Backblaze B2 b2_list_buckets failed (${msg}).`);
  }
  return Array.isArray(data.buckets)
    ? data.buckets.map((b) => ({
        bucketId: b.bucketId,
        bucketName: b.bucketName,
        bucketType: b.bucketType || 'allPrivate',
      }))
    : [];
}

/** Resolve target bucket by name/metadata/scoped key, or create a private backup bucket if allowed. */
export async function resolveOrCreateB2Bucket(auth, requestedBucketName, b2Metadata = {}, fetcher = fetch) {
  const desiredName = String(
    requestedBucketName || auth.scopedBucketName || b2Metadata.bucket_name || DEFAULT_BACKUP_BUCKET
  ).trim();

  if (auth.scopedBucketId) {
    const scopedName = auth.scopedBucketName || desiredName;
    if (requestedBucketName && auth.scopedBucketName && requestedBucketName !== auth.scopedBucketName) {
      throw new Error(
        `Backblaze B2 key is restricted to bucket "${auth.scopedBucketName}" and cannot access "${requestedBucketName}".`
      );
    }
    return {
      bucketId: auth.scopedBucketId,
      bucketName: scopedName,
      bucketType: 'scoped_key',
      created: false,
    };
  }

  const buckets = await listB2Buckets(auth, fetcher);
  const existing = buckets.find((b) => b.bucketName === desiredName);
  if (existing) {
    return { ...existing, created: false };
  }

  // If no explicit bucket was requested and the account already has a single bucket, reuse it if writeBuckets isn't granted
  if (!requestedBucketName && !b2Metadata.bucket_name && buckets.length > 0 && !auth.capabilities.includes('writeBuckets')) {
    return { ...buckets[0], created: false };
  }

  // Create a private bucket
  const createRes = await fetcher(`${auth.apiUrl}/b2api/v3/b2_create_bucket`, {
    method: 'POST',
    headers: {
      Authorization: auth.authorizationToken,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({
      accountId: auth.accountId,
      bucketName: desiredName,
      bucketType: 'allPrivate',
    }),
  });
  const createdData = await createRes.json().catch(() => ({}));
  if (!createRes.ok || !createdData?.bucketId) {
    // Fallback: if bucket name is globally taken in B2, append accountId prefix
    if (!requestedBucketName && (createdData?.code === 'duplicate_bucket_name' || createRes.status === 400)) {
      const uniqueName = `${DEFAULT_BACKUP_BUCKET}-${String(auth.accountId || '').slice(0, 8).toLowerCase()}`;
      const existingUnique = buckets.find((b) => b.bucketName === uniqueName);
      if (existingUnique) return { ...existingUnique, created: false };
      const retryRes = await fetcher(`${auth.apiUrl}/b2api/v3/b2_create_bucket`, {
        method: 'POST',
        headers: {
          Authorization: auth.authorizationToken,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({
          accountId: auth.accountId,
          bucketName: uniqueName,
          bucketType: 'allPrivate',
        }),
      });
      const retryData = await retryRes.json().catch(() => ({}));
      if (retryRes.ok && retryData?.bucketId) {
        return {
          bucketId: retryData.bucketId,
          bucketName: retryData.bucketName,
          bucketType: retryData.bucketType || 'allPrivate',
          created: true,
        };
      }
    }
    const msg = createdData?.message || createdData?.code || `HTTP ${createRes.status}`;
    throw new Error(`Backblaze B2 b2_create_bucket("${desiredName}") failed (${msg}).`);
  }
  return {
    bucketId: createdData.bucketId,
    bucketName: createdData.bucketName,
    bucketType: createdData.bucketType || 'allPrivate',
    created: true,
  };
}

/** Upload bytes to Backblaze B2 with SHA-1 verification. */
export async function uploadB2Bytes(auth, bucketId, fileName, bytes, contentType, infoHeaders = {}, fetcher = fetch) {
  const urlRes = await fetcher(`${auth.apiUrl}/b2api/v3/b2_get_upload_url`, {
    method: 'POST',
    headers: {
      Authorization: auth.authorizationToken,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({ bucketId }),
  });
  const urlData = await urlRes.json().catch(() => ({}));
  if (!urlRes.ok || !urlData?.uploadUrl || !urlData?.authorizationToken) {
    const msg = urlData?.message || urlData?.code || `HTTP ${urlRes.status}`;
    throw new Error(`Backblaze B2 b2_get_upload_url failed (${msg}).`);
  }

  const bodyBytes = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const digest = await sha1Hex(bodyBytes);
  const headers = {
    Authorization: urlData.authorizationToken,
    'X-Bz-File-Name': encodeB2FileName(fileName),
    'Content-Type': contentType || 'application/octet-stream',
    'Content-Length': String(bodyBytes.byteLength),
    'X-Bz-Content-Sha1': digest,
  };
  for (const [k, v] of Object.entries(infoHeaders || {})) {
    if (v !== null && v !== undefined && String(v).trim() !== '') {
      headers[`X-Bz-Info-${k}`] = encodeURIComponent(String(v).slice(0, 256));
    }
  }

  const upRes = await fetcher(urlData.uploadUrl, {
    method: 'POST',
    headers,
    body: bodyBytes,
  });
  const upData = await upRes.json().catch(() => ({}));
  if (!upRes.ok || !upData?.fileId) {
    const msg = upData?.message || upData?.code || `HTTP ${upRes.status}`;
    throw new Error(`Backblaze B2 upload failed for "${fileName}" (${msg}).`);
  }
  return {
    fileId: upData.fileId,
    fileName: upData.fileName || fileName,
    contentLength: upData.contentLength ?? bodyBytes.byteLength,
    contentSha1: upData.contentSha1 || digest,
    uploadTimestamp: upData.uploadTimestamp || Date.now(),
  };
}

/** Download a JSON file by name from Backblaze B2 (returns null if 404). */
export async function downloadB2Json(auth, bucketName, fileName, fetcher = fetch) {
  if (!auth.downloadUrl || !bucketName) return null;
  const url = `${auth.downloadUrl}/file/${encodeURIComponent(bucketName)}/${encodeB2FileName(fileName)}`;
  const res = await fetcher(url, {
    method: 'GET',
    headers: {
      Authorization: auth.authorizationToken,
      Accept: 'application/json',
    },
  });
  if (res.status === 404) return null;
  if (!res.ok) return null;
  return res.json().catch(() => null);
}

/** List file names in a B2 bucket with optional prefix/delimiter. */
export async function listB2FileNames(auth, bucketId, { prefix = '', delimiter = null, maxFileCount = 100 } = {}, fetcher = fetch) {
  const body = {
    bucketId,
    maxFileCount: Math.min(Math.max(1, Number(maxFileCount) || 100), 1000),
  };
  if (prefix) body.prefix = prefix;
  if (delimiter) body.delimiter = delimiter;
  const res = await fetcher(`${auth.apiUrl}/b2api/v3/b2_list_file_names`, {
    method: 'POST',
    headers: {
      Authorization: auth.authorizationToken,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = data?.message || data?.code || `HTTP ${res.status}`;
    throw new Error(`Backblaze B2 b2_list_file_names failed (${msg}).`);
  }
  return {
    files: Array.isArray(data.files)
      ? data.files.map((f) => ({
          fileName: f.fileName,
          fileId: f.fileId || null,
          action: f.action || 'upload',
          size: f.contentLength ?? f.size ?? 0,
          contentType: f.contentType || null,
          uploadTimestamp: f.uploadTimestamp || null,
        }))
      : [],
    nextFileName: data.nextFileName || null,
  };
}

/** Fetch all accessible repositories for a GitHub account via REST API. */
async function listAllGithubAccountRepos(ghToken, { affiliation = 'owner', includeFmrl = false, includeTemplates = false } = {}, fetcher = fetch) {
  const repos = [];
  let page = 1;
  while (page <= 10) {
    const url =
      `https://api.github.com/user/repos?per_page=100&page=${page}` +
      `&affiliation=${encodeURIComponent(affiliation)}&sort=updated`;
    const res = await fetcher(url, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${ghToken}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'atax-b2-backup',
      },
    });
    if (res.status === 401 || res.status === 403) {
      const errData = await res.json().catch(() => ({}));
      return {
        ok: false,
        status: res.status,
        error: errData?.message || `GitHub API returned HTTP ${res.status}`,
        repos: [],
      };
    }
    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      throw new Error(`GitHub repo listing failed (HTTP ${res.status}: ${errData?.message || 'unknown'})`);
    }
    const batch = await res.json().catch(() => []);
    if (!Array.isArray(batch) || batch.length === 0) break;
    for (const r of batch) {
      if (!includeFmrl && FMRL_REPO_RE.test(String(r.name || ''))) continue;
      if (!includeTemplates && TEMPLATE_REPO_RE.test(String(r.name || ''))) continue;
      repos.push(r);
    }
    if (batch.length < 100) break;
    page += 1;
  }
  return { ok: true, status: 200, error: null, repos };
}

async function fetchGithubBranchHeadSha(ghToken, fullName, branch, fetcher = fetch) {
  const url = `https://api.github.com/repos/${fullName}/commits/${encodeURIComponent(branch)}`;
  const res = await fetcher(url, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${ghToken}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'atax-b2-backup',
    },
  });
  if (res.status === 409 || res.status === 404 || res.status === 422) {
    return { empty: true, sha: null, status: res.status };
  }
  if (!res.ok) {
    const errData = await res.json().catch(() => ({}));
    return { empty: false, sha: null, status: res.status, error: errData?.message || `HTTP ${res.status}` };
  }
  const data = await res.json().catch(() => ({}));
  return { empty: false, sha: typeof data?.sha === 'string' ? data.sha : null, status: 200 };
}

async function downloadGithubTarball(ghToken, fullName, ref, maxBytes, fetcher = fetch) {
  const url = `https://api.github.com/repos/${fullName}/tarball/${encodeURIComponent(ref)}`;
  const res = await fetcher(url, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${ghToken}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'atax-b2-backup',
    },
    redirect: 'follow',
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`Tarball download failed (HTTP ${res.status}${text ? `: ${text.slice(0, 140)}` : ''})`);
  }
  const declaredLen = Number(res.headers?.get?.('content-length') || 0);
  if (declaredLen > 0 && declaredLen > maxBytes) {
    return { oversized: true, bytes: null, size: declaredLen };
  }
  const buf = new Uint8Array(await res.arrayBuffer());
  if (buf.byteLength > maxBytes) {
    return { oversized: true, bytes: null, size: buf.byteLength };
  }
  return { oversized: false, bytes: buf, size: buf.byteLength };
}

/**
 * Back up repositories for one GitHub Vault account into its dedicated folder
 * `<GITHUB_ACCOUNT_ALIAS>/` inside the connected Backblaze B2 bucket.
 */
export async function backupGithubAccountToB2(args, env, principal, fetcher = fetch) {
  const ghCred = resolveUnifiedCredential(env, principal, 'github', args.github_account);
  const b2Cred = resolveB2Credential(env, principal, args.b2_account || null);

  const accountFolder = sanitizeSegment(ghCred.alias, 'GITHUB_ACCOUNT');
  const includeFmrl = args.include_fmrl === true;
  const includeTemplates = args.include_templates === true;
  const skipUnchanged = args.skip_unchanged !== false;
  const dryRun = args.dry_run === true;
  const affiliation = String(args.affiliation || 'owner').trim() || 'owner';
  const offset = Math.max(0, Number(args.offset) || 0);
  const limit = Math.min(Math.max(1, Number(args.limit) || 8), 25);
  const maxRepoMb = Math.min(Math.max(1, Number(args.max_repo_mb) || 25), 50);
  const maxBytes = maxRepoMb * 1024 * 1024;
  const filterSet = Array.isArray(args.repos) && args.repos.length > 0
    ? new Set(args.repos.map((r) => String(r).trim().toLowerCase()).filter(Boolean))
    : null;

  const listed = await listAllGithubAccountRepos(ghCred.token, { affiliation, includeFmrl, includeTemplates }, fetcher);
  if (!listed.ok) {
    return {
      ok: false,
      status: 'account_unavailable',
      github_account: ghCred.alias,
      b2_account: b2Cred.alias,
      folder: `${accountFolder}/`,
      http_status: listed.status,
      error: listed.error,
    };
  }

  let repos = listed.repos;
  if (filterSet) {
    repos = repos.filter(
      (r) =>
        filterSet.has(String(r.name || '').toLowerCase()) ||
        filterSet.has(String(r.full_name || '').toLowerCase())
    );
  }

  const totalMatching = repos.length;
  const batch = repos.slice(offset, offset + limit);
  const hasMore = offset + batch.length < totalMatching;

  const auth = await authorizeB2(b2Cred, fetcher);
  const bucket = await resolveOrCreateB2Bucket(auth, args.bucket_name || null, b2Cred.metadata, fetcher);
  const manifestPath = `${accountFolder}/manifest.json`;
  const prevManifest = (await downloadB2Json(auth, bucket.bucketName, manifestPath, fetcher)) || {
    schema: 'atax-github-b2-manifest-v1',
    github_account: ghCred.alias,
    folder: `${accountFolder}/`,
    bucket: bucket.bucketName,
    updated_at: null,
    repositories: {},
  };
  const repoManifestMap = { ...(prevManifest.repositories || {}) };

  const backedUp = [];
  const skippedUnchanged = [];
  const skippedEmpty = [];
  const skippedOversized = [];
  const failed = [];
  const nowIso = new Date().toISOString();

  for (const repo of batch) {
    const fullName = String(repo.full_name || '');
    const repoName = sanitizeSegment(repo.name || fullName.split('/').pop(), 'repo');
    const branch = String(repo.default_branch || 'main').trim() || 'main';
    const visibility = repo.private ? 'private' : 'public';

    try {
      const head = await fetchGithubBranchHeadSha(ghCred.token, fullName, branch, fetcher);
      if (head.empty || !head.sha) {
        skippedEmpty.push({ repository: fullName, branch, reason: head.error || 'empty_repository' });
        continue;
      }

      const existingEntry = repoManifestMap[fullName];
      if (skipUnchanged && existingEntry && existingEntry.commit_sha === head.sha && existingEntry.b2_path) {
        skippedUnchanged.push({
          repository: fullName,
          branch,
          commit_sha: head.sha,
          b2_path: existingEntry.b2_path,
        });
        continue;
      }

      const branchSeg = sanitizeSegment(branch, 'main');
      const archivePath = `${accountFolder}/${repoName}/${branchSeg}-${head.sha.slice(0, 12)}.tar.gz`;

      if (dryRun) {
        backedUp.push({
          repository: fullName,
          visibility,
          branch,
          commit_sha: head.sha,
          b2_path: archivePath,
          dry_run: true,
        });
        continue;
      }

      const dl = await downloadGithubTarball(ghCred.token, fullName, head.sha, maxBytes, fetcher);
      if (dl.oversized) {
        skippedOversized.push({
          repository: fullName,
          branch,
          commit_sha: head.sha,
          size_bytes: dl.size,
          max_bytes: maxBytes,
        });
        continue;
      }

      const uploaded = await uploadB2Bytes(
        auth,
        bucket.bucketId,
        archivePath,
        dl.bytes,
        'application/gzip',
        {
          'github-account': ghCred.alias,
          repository: fullName,
          branch,
          'commit-sha': head.sha,
          visibility,
        },
        fetcher
      );

      const record = {
        repository: fullName,
        owner: repo.owner?.login || fullName.split('/')[0] || null,
        name: repo.name,
        visibility,
        default_branch: branch,
        commit_sha: head.sha,
        b2_path: uploaded.fileName,
        b2_file_id: uploaded.fileId,
        size_bytes: uploaded.contentLength,
        sha1: uploaded.contentSha1,
        backed_up_at: nowIso,
      };
      repoManifestMap[fullName] = record;
      backedUp.push(record);
    } catch (err) {
      failed.push({
        repository: fullName,
        branch,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  let manifestUpload = null;
  if (!dryRun && (backedUp.length > 0 || !prevManifest.updated_at)) {
    const nextManifest = {
      schema: 'atax-github-b2-manifest-v1',
      github_account: ghCred.alias,
      folder: `${accountFolder}/`,
      bucket: bucket.bucketName,
      updated_at: nowIso,
      total_repositories_in_manifest: Object.keys(repoManifestMap).length,
      repositories: repoManifestMap,
    };
    const manifestBytes = new TextEncoder().encode(JSON.stringify(nextManifest, null, 2));
    manifestUpload = await uploadB2Bytes(
      auth,
      bucket.bucketId,
      manifestPath,
      manifestBytes,
      'application/json',
      { 'github-account': ghCred.alias, kind: 'backup-manifest' },
      fetcher
    );
  }

  return {
    ok: failed.length === 0,
    status: failed.length === 0 ? 'completed' : 'completed_with_errors',
    dry_run: dryRun,
    github_account: ghCred.alias,
    b2_account: b2Cred.alias,
    bucket: bucket.bucketName,
    bucket_created: bucket.created,
    folder: `${accountFolder}/`,
    manifest_path: manifestPath,
    manifest_updated: Boolean(manifestUpload),
    total_matching_repos: totalMatching,
    batch_offset: offset,
    batch_size: batch.length,
    next_offset: hasMore ? offset + batch.length : null,
    has_more: hasMore,
    counts: {
      backed_up: backedUp.length,
      skipped_unchanged: skippedUnchanged.length,
      skipped_empty: skippedEmpty.length,
      skipped_oversized: skippedOversized.length,
      failed: failed.length,
    },
    backed_up: backedUp,
    skipped_unchanged: skippedUnchanged,
    skipped_empty: skippedEmpty,
    skipped_oversized: skippedOversized,
    failed,
  };
}

/** Read backup manifest status across one or all connected GitHub accounts in Backblaze B2. */
export async function getGithubB2BackupStatus(args, env, principal, fetcher = fetch) {
  const b2Cred = resolveB2Credential(env, principal, args.b2_account || null);
  const auth = await authorizeB2(b2Cred, fetcher);
  const bucket = await resolveOrCreateB2Bucket(auth, args.bucket_name || null, b2Cred.metadata, fetcher);

  const aliases = args.github_account
    ? [String(args.github_account).trim().toUpperCase()]
    : availableAccounts(env, principal, 'github');

  const accounts = [];
  for (const alias of aliases) {
    const folder = sanitizeSegment(alias, 'GITHUB_ACCOUNT');
    const manifestPath = `${folder}/manifest.json`;
    const manifest = await downloadB2Json(auth, bucket.bucketName, manifestPath, fetcher);
    const reposObj = manifest?.repositories && typeof manifest.repositories === 'object' ? manifest.repositories : {};
    const repoCount = Object.keys(reposObj).length;
    accounts.push({
      github_account: alias,
      folder: `${folder}/`,
      manifest_path: manifestPath,
      has_backup: Boolean(manifest),
      repository_count: repoCount,
      updated_at: manifest?.updated_at || null,
      repositories: Object.values(reposObj).map((r) => ({
        repository: r.repository,
        branch: r.default_branch,
        commit_sha: r.commit_sha ? String(r.commit_sha).slice(0, 12) : null,
        size_bytes: r.size_bytes ?? null,
        b2_path: r.b2_path || null,
        backed_up_at: r.backed_up_at || null,
      })),
    });
  }

  return {
    ok: true,
    b2_account: b2Cred.alias,
    bucket: bucket.bucketName,
    account_count: accounts.length,
    accounts,
  };
}

function parseMultipartModules(bytes, contentType) {
  const m = String(contentType || '').match(/boundary=(?:"([^"]+)"|([^;\s]+))/i);
  if (!m) return [];
  const boundary = m[1] || m[2];
  const text = new TextDecoder('latin1').decode(bytes);
  const delim = `--${boundary}`;
  const rawParts = text.split(delim);
  const parts = [];
  for (let i = 1; i < rawParts.length; i += 1) {
    let chunk = rawParts[i];
    if (chunk.startsWith('--')) break;
    if (chunk.startsWith('\r\n')) chunk = chunk.slice(2);
    if (chunk.endsWith('\r\n')) chunk = chunk.slice(0, -2);
    const sepIdx = chunk.indexOf('\r\n\r\n');
    if (sepIdx < 0) continue;
    const headerBlock = chunk.slice(0, sepIdx);
    const bodyLatin1 = chunk.slice(sepIdx + 4);
    const nameMatch = headerBlock.match(/name="([^"]+)"/i);
    const fileMatch = headerBlock.match(/filename="([^"]+)"/i);
    const ctMatch = headerBlock.match(/content-type:\s*([^\r\n]+)/i);
    const fileName = (fileMatch && fileMatch[1]) || (nameMatch && nameMatch[1]) || `part_${i}`;
    const partBytes = new Uint8Array(bodyLatin1.length);
    for (let j = 0; j < bodyLatin1.length; j += 1) partBytes[j] = bodyLatin1.charCodeAt(j) & 0xff;
    parts.push({
      fileName,
      contentType: ctMatch ? ctMatch[1].trim() : 'application/octet-stream',
      bytes: partBytes,
    });
  }
  return parts;
}

function looksMinifiedJs(text) {
  const sample = String(text || '').slice(0, 16000);
  if (!sample.trim()) return false;
  const lines = sample.split('\n');
  const avgLen = sample.length / Math.max(1, lines.length);
  const maxLen = lines.reduce((m, l) => Math.max(m, l.length), 0);
  return avgLen > 400 || maxLen > 4000;
}

function extractSourcesFromMap(bytes) {
  try {
    const parsed = JSON.parse(new TextDecoder('utf-8').decode(bytes));
    if (!Array.isArray(parsed?.sources) || !Array.isArray(parsed?.sourcesContent)) return [];
    const out = [];
    for (let i = 0; i < parsed.sources.length; i += 1) {
      const srcPath = String(parsed.sources[i] || '').replace(/^(\.\.\/)+/, '').replace(/^\/+/, '');
      const content = parsed.sourcesContent[i];
      if (!srcPath || typeof content !== 'string') continue;
      if (srcPath.includes('node_modules/')) continue;
      out.push({ path: srcPath, content });
    }
    return out;
  } catch {
    return [];
  }
}

export async function backupCloudflareWorkerToB2(args, env, principal, fetcher = fetch) {
  const cfCred = resolveUnifiedCredential(env, principal, 'cloudflare', args.cloudflare_account || undefined);
  const cfAccountId = String(args.account_id || cfCred.accountId || '').trim();
  if (!cfAccountId) throw new Error(`Cloudflare account ${cfCred.alias} is missing account_id in ATAX Vault.`);
  const b2Cred = resolveB2Credential(env, principal, args.b2_account || null);
  const scriptId = String(args.script_id || '').trim();
  if (!scriptId) throw new Error('script_id is required.');

  const targetFolder = sanitizeSegment(args.target_folder || cfCred.alias, 'CLOUDFLARE');
  const repoName = sanitizeSegment(args.repo_name || scriptId, scriptId);
  const allowBuiltFallback = args.allow_built_fallback === true;
  const nowIso = new Date().toISOString();

  const cfHeaders = { Authorization: `Bearer ${cfCred.token}`, Accept: '*/*' };
  let scriptRes = await fetcher(
    `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(cfAccountId)}/workers/scripts/${encodeURIComponent(scriptId)}/content`,
    { method: 'GET', headers: cfHeaders }
  );
  if (!scriptRes.ok) {
    scriptRes = await fetcher(
      `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(cfAccountId)}/workers/scripts/${encodeURIComponent(scriptId)}`,
      { method: 'GET', headers: cfHeaders }
    );
  }
  if (!scriptRes.ok) {
    const errText = await scriptRes.text().catch(() => '');
    throw new Error(`Cloudflare Worker script download failed for "${scriptId}" (HTTP ${scriptRes.status}${errText ? `: ${errText.slice(0, 160)}` : ''}).`);
  }

  const scriptContentType = scriptRes.headers?.get?.('content-type') || 'application/octet-stream';
  const scriptBytes = new Uint8Array(await scriptRes.arrayBuffer());
  const isMultipart = /multipart\/form-data/i.test(scriptContentType);
  const rawParts = isMultipart
    ? parseMultipartModules(scriptBytes, scriptContentType)
    : [{ fileName: `${scriptId}.mjs`, contentType: scriptContentType, bytes: scriptBytes }];

  const sourcemapFiles = [];
  const codeParts = [];
  for (const part of rawParts) {
    if (part.fileName.endsWith('.map') || part.contentType.includes('sourcemap')) {
      sourcemapFiles.push(...extractSourcesFromMap(part.bytes));
    } else if (/\.(m?js|cjs|ts|tsx|jsx|json|txt|html|css|sql|toml)$/i.test(part.fileName) || /javascript|json|text/i.test(part.contentType)) {
      const text = new TextDecoder('utf-8').decode(part.bytes);
      codeParts.push({ ...part, minified: looksMinifiedJs(text), lineCount: text.split('\n').length });
    }
  }

  const hasSourcemapSources = sourcemapFiles.length > 0;
  const anyMinified = codeParts.some((p) => p.minified);
  const hasMultipleUnminified = codeParts.length > 1 && !anyMinified;
  const isSingleUnminified = codeParts.length === 1 && !anyMinified;

  let sourceAssessment = 'bundled_build_output';
  if (hasSourcemapSources) sourceAssessment = 'extracted_from_sourcemaps';
  else if (hasMultipleUnminified || isSingleUnminified) sourceAssessment = 'unbundled_source_modules';

  const moduleSummary = rawParts.map((p) => ({
    fileName: p.fileName,
    contentType: p.contentType,
    size_bytes: p.bytes.byteLength,
  }));

  if (sourceAssessment === 'bundled_build_output' && !allowBuiltFallback) {
    return {
      ok: false,
      status: 'built_code_only',
      source_assessment: sourceAssessment,
      cloudflare_account: cfCred.alias,
      script_id: scriptId,
      target_folder: `${targetFolder}/`,
      repo_name: repoName,
      uploaded: false,
      reason: 'Cloudflare only has a bundled/minified build artifact for this Worker and no source maps were uploaded. Skipped upload because allow_built_fallback is false.',
      modules_found: moduleSummary,
    };
  }

  const auth = await authorizeB2(b2Cred, fetcher);
  const bucket = await resolveOrCreateB2Bucket(auth, args.bucket_name || null, b2Cred.metadata, fetcher);
  const uploadedFiles = [];

  if (hasSourcemapSources) {
    for (const sf of sourcemapFiles) {
      const safePath = sf.path.split('/').filter(Boolean).map((s) => sanitizeSegment(s, 'file')).join('/');
      const b2Path = `${targetFolder}/${repoName}/src/${safePath}`;
      const up = await uploadB2Bytes(auth, bucket.bucketId, b2Path, new TextEncoder().encode(sf.content), 'text/plain; charset=utf-8', { source: 'cloudflare-sourcemap', 'script-id': scriptId }, fetcher);
      uploadedFiles.push({ path: sf.path, b2_path: up.fileName, size_bytes: up.contentLength, sha1: up.contentSha1 });
    }
  } else {
    for (const part of rawParts) {
      const safePath = part.fileName.split('/').filter(Boolean).map((s) => sanitizeSegment(s, 'file')).join('/');
      const b2Path = `${targetFolder}/${repoName}/${safePath}`;
      const up = await uploadB2Bytes(auth, bucket.bucketId, b2Path, part.bytes, part.contentType, { source: 'cloudflare-worker-module', 'script-id': scriptId }, fetcher);
      uploadedFiles.push({ path: part.fileName, b2_path: up.fileName, size_bytes: up.contentLength, sha1: up.contentSha1 });
    }
  }

  const manifestPath = `${targetFolder}/manifest.json`;
  const prevManifest = (await downloadB2Json(auth, bucket.bucketName, manifestPath, fetcher)) || {
    schema: 'atax-github-b2-manifest-v1',
    github_account: targetFolder,
    folder: `${targetFolder}/`,
    bucket: bucket.bucketName,
    updated_at: null,
    repositories: {},
  };
  const repoManifestMap = { ...(prevManifest.repositories || {}) };
  const manifestKey = `${targetFolder.toLowerCase()}/${repoName}`;
  const totalBytes = uploadedFiles.reduce((s, f) => s + (f.size_bytes || 0), 0);
  repoManifestMap[manifestKey] = {
    repository: manifestKey,
    source: `cloudflare_worker:${sourceAssessment}`,
    cloudflare_account: cfCred.alias,
    script_id: scriptId,
    name: repoName,
    default_branch: 'cloudflare-source',
    commit_sha: uploadedFiles[0]?.sha1 || null,
    b2_path: `${targetFolder}/${repoName}/`,
    size_bytes: totalBytes,
    files_count: uploadedFiles.length,
    backed_up_at: nowIso,
  };
  await uploadB2Bytes(
    auth,
    bucket.bucketId,
    manifestPath,
    new TextEncoder().encode(JSON.stringify({
      schema: 'atax-github-b2-manifest-v1',
      github_account: targetFolder,
      folder: `${targetFolder}/`,
      bucket: bucket.bucketName,
      updated_at: nowIso,
      total_repositories_in_manifest: Object.keys(repoManifestMap).length,
      repositories: repoManifestMap,
    }, null, 2)),
    'application/json',
    { 'github-account': targetFolder, kind: 'backup-manifest' },
    fetcher
  );

  return {
    ok: true,
    status: 'completed',
    source_assessment: sourceAssessment,
    cloudflare_account: cfCred.alias,
    script_id: scriptId,
    target_folder: `${targetFolder}/`,
    repo_name: repoName,
    bucket: bucket.bucketName,
    uploaded_count: uploadedFiles.length,
    total_size_bytes: totalBytes,
    uploaded_files: uploadedFiles.slice(0, 30),
    manifest_path: manifestPath,
  };
}

export const backblazeBackupTools = [
  tool(
    'atax_b2_buckets_list',
    'Authorize the connected Backblaze B2 Vault account and list accessible buckets (or key-scoped bucket).',
    'atax:read',
    schema({
      b2_account: { type: 'string', maxLength: 48, description: 'Optional Backblaze B2 Vault alias (e.g. TODADJP).' },
    }),
    async (a, _db, p, ctx) => {
      const b2Cred = resolveB2Credential(ctx.env, p, a.b2_account || null);
      const auth = await authorizeB2(b2Cred, ctx.fetcher);
      const buckets = await listB2Buckets(auth, ctx.fetcher);
      return {
        ok: true,
        b2_account: b2Cred.alias,
        b2_account_id: auth.accountId,
        s3_api_url: auth.s3ApiUrl || b2Cred.metadata.s3_endpoint || null,
        scoped_bucket: auth.scopedBucketName || null,
        capabilities: auth.capabilities,
        buckets,
      };
    }
  ),

  tool(
    'atax_b2_files_list',
    'List backed-up files or per-account folders inside a connected Backblaze B2 bucket.',
    'atax:read',
    schema({
      b2_account: { type: 'string', maxLength: 48, description: 'Optional Backblaze B2 Vault alias (e.g. TODADJP).' },
      bucket_name: { type: 'string', maxLength: 128, description: 'Optional B2 bucket name (defaults to key-scoped bucket or atax-github-backups).' },
      prefix: { type: 'string', maxLength: 256, description: 'Optional folder/key prefix (e.g. "DINILMUSICK/").' },
      delimiter: { type: 'string', maxLength: 8, description: 'Optional folder delimiter (e.g. "/").' },
      max_file_count: { type: 'integer', minimum: 1, maximum: 1000 },
    }),
    async (a, _db, p, ctx) => {
      const b2Cred = resolveB2Credential(ctx.env, p, a.b2_account || null);
      const auth = await authorizeB2(b2Cred, ctx.fetcher);
      const bucket = await resolveOrCreateB2Bucket(auth, a.bucket_name || null, b2Cred.metadata, ctx.fetcher);
      const listed = await listB2FileNames(
        auth,
        bucket.bucketId,
        {
          prefix: a.prefix || '',
          delimiter: a.delimiter || null,
          maxFileCount: a.max_file_count || 100,
        },
        ctx.fetcher
      );
      return {
        ok: true,
        b2_account: b2Cred.alias,
        bucket: bucket.bucketName,
        prefix: a.prefix || '',
        count: listed.files.length,
        files: listed.files,
        next_file_name: listed.nextFileName,
      };
    }
  ),

  tool(
    'atax_github_b2_backup_account',
    'Back up GitHub repositories for a connected GitHub Vault account into a dedicated <GITHUB_ACCOUNT_ALIAS>/ folder in the connected Backblaze B2 bucket with SHA-1 integrity verification and incremental manifest tracking.',
    'atax:write',
    schema(
      {
        github_account: { type: 'string', minLength: 1, maxLength: 48, description: 'Connected GitHub Vault alias (e.g. DINILMUSICK, SUNILGOVINDA).' },
        b2_account: { type: 'string', maxLength: 48, description: 'Optional Backblaze B2 Vault alias (defaults to sole configured B2 account, e.g. TODADJP).' },
        bucket_name: { type: 'string', maxLength: 128, description: 'Optional B2 bucket name (auto-uses key-scoped bucket or creates private atax-github-backups).' },
        affiliation: { type: 'string', maxLength: 120, description: 'GitHub repo affiliation filter (default "owner"; set "owner,organization_member" to include org repos).' },
        repos: { type: 'array', maxItems: 50, items: { type: 'string', minLength: 1, maxLength: 205 }, description: 'Optional explicit repo names or owner/repo list to back up.' },
        include_fmrl: { type: 'boolean', description: 'Whether to include disposable FMRL-* repos (default false).' },
        include_templates: { type: 'boolean', description: 'Whether to include tpl* template repos (default false).' },
        skip_unchanged: { type: 'boolean', description: 'Skip repos whose HEAD commit SHA is already recorded in <ACCOUNT>/manifest.json (default true).' },
        offset: { type: 'integer', minimum: 0, maximum: 10000, description: 'Pagination offset into matching repos (default 0).' },
        limit: { type: 'integer', minimum: 1, maximum: 25, description: 'Maximum repos to process in this batch (default 8, max 25).' },
        max_repo_mb: { type: 'integer', minimum: 1, maximum: 50, description: 'Maximum single archive size in MB (default 25).' },
        dry_run: { type: 'boolean', description: 'Preview target paths without uploading (default false).' },
      },
      ['github_account']
    ),
    async (a, _db, p, ctx) => backupGithubAccountToB2(a, ctx.env, p, ctx.fetcher)
  ),

  tool(
    'atax_cloudflare_worker_b2_backup',
    'Inspect a deployed Cloudflare Worker for original source code (unbundled modules or source maps) and back up source files into <target_folder>/<repo_name>/ in Backblaze B2. Refuses to upload minified/bundled build output unless allow_built_fallback is true.',
    'atax:write',
    schema(
      {
        script_id: { type: 'string', minLength: 1, maxLength: 128, description: 'Cloudflare Worker script ID (e.g. "kone").' },
        cloudflare_account: { type: 'string', maxLength: 48, description: 'Cloudflare Vault alias (e.g. TODADJP).' },
        account_id: { type: 'string', maxLength: 128, description: 'Optional Cloudflare account ID override.' },
        target_folder: { type: 'string', maxLength: 64, description: 'Top-level B2 folder (e.g. "DEXTRO1N1LAEVO").' },
        repo_name: { type: 'string', maxLength: 128, description: 'Subfolder/app name inside target_folder (e.g. "Kone").' },
        allow_built_fallback: { type: 'boolean', description: 'If false (default), refuses to upload bundled/minified build output when no source maps or unbundled source exist.' },
        b2_account: { type: 'string', maxLength: 48, description: 'Optional Backblaze B2 Vault alias (e.g. TODADJP).' },
        bucket_name: { type: 'string', maxLength: 128, description: 'Optional B2 bucket name (default atax-github-backups).' },
      },
      ['script_id']
    ),
    async (a, _db, p, ctx) => backupCloudflareWorkerToB2(a, ctx.env, p, ctx.fetcher)
  ),

  tool(
    'atax_github_b2_backup_status',
    'Inspect Backblaze B2 backup manifests across one or all connected GitHub accounts.',
    'atax:read',
    schema({
      github_account: { type: 'string', maxLength: 48, description: 'Optional single GitHub Vault alias; omit to inspect all connected GitHub accounts.' },
      b2_account: { type: 'string', maxLength: 48, description: 'Optional Backblaze B2 Vault alias (e.g. TODADJP).' },
      bucket_name: { type: 'string', maxLength: 128, description: 'Optional B2 bucket name.' },
    }),
    async (a, _db, p, ctx) => getGithubB2BackupStatus(a, ctx.env, p, ctx.fetcher)
  ),
];
