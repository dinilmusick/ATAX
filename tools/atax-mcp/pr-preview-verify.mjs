/**
 * PR Preview & Functional Verification helpers for ATAX MCP.
 * - Resolves PR head branch/SHA and existing Cloudflare/preview deployment URLs
 * - Executes direct HTTP API smoke checks against live PR preview URLs
 * - Records and verifies SHA-bound PR Functional Verification Receipts on GitHub PRs
 */

const GH_API = 'https://api.github.com';
const FULL_NAME_RE = /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/;

function ghHeaders(token) {
  return {
    accept: 'application/vnd.github+json',
    'x-github-api-version': '2022-11-28',
    'user-agent': 'atax-mcp-control-plane',
    authorization: `Bearer ${token}`,
    'content-type': 'application/json',
  };
}

export function assertGithubRepo(repo) {
  const s = String(repo || '').trim();
  if (!FULL_NAME_RE.test(s)) throw new Error('Invalid GitHub repository owner/name');
  return s;
}

export async function resolveGithubPullRequest(fetcher, token, repo, pullNumber) {
  const fullRepo = assertGithubRepo(repo);
  const num = Number(pullNumber);
  if (!Number.isInteger(num) || num < 1) throw new Error('Valid pull_number is required');
  const res = await fetcher(`${GH_API}/repos/${fullRepo}/pulls/${num}`, {
    method: 'GET',
    redirect: 'manual',
    headers: ghHeaders(token),
  });
  if (!res.ok) {
    throw new Error(`GitHub pull request #${num} lookup failed (HTTP ${res.status})`);
  }
  const pr = await res.json();
  return {
    number: pr.number,
    title: pr.title,
    state: pr.state,
    draft: Boolean(pr.draft),
    headBranch: pr.head?.ref || '',
    headSha: pr.head?.sha || '',
    baseBranch: pr.base?.ref || 'main',
    htmlUrl: pr.html_url || '',
  };
}

/**
 * Discovers a live HTTPS preview URL for a PR commit SHA from GitHub Deployments
 * (e.g., Cloudflare Workers Builds / Pages / Vercel preview deployments) or check runs.
 */
export async function findExistingPreviewUrl(fetcher, token, repo, headSha) {
  const fullRepo = assertGithubRepo(repo);
  if (!headSha) return null;

  // 1. Check GitHub Deployments for this exact SHA
  try {
    const depRes = await fetcher(
      `${GH_API}/repos/${fullRepo}/deployments?sha=${encodeURIComponent(headSha)}&per_page=10`,
      { method: 'GET', redirect: 'manual', headers: ghHeaders(token) }
    );
    if (depRes.ok) {
      const deployments = await depRes.json();
      if (Array.isArray(deployments)) {
        for (const dep of deployments) {
          const stRes = await fetcher(
            `${GH_API}/repos/${fullRepo}/deployments/${dep.id}/statuses?per_page=5`,
            { method: 'GET', redirect: 'manual', headers: ghHeaders(token) }
          );
          if (!stRes.ok) continue;
          const statuses = await stRes.json();
          const active = Array.isArray(statuses)
            ? statuses.find((s) => s.state === 'success' && typeof s.environment_url === 'string' && s.environment_url.startsWith('https://'))
            : null;
          if (active) {
            return {
              url: active.environment_url,
              source: 'github_deployment',
              environment: dep.environment || 'preview',
            };
          }
        }
      }
    }
  } catch {
    // Non-fatal; fall through to check runs
  }

  // 2. Check Check Runs output summaries for *.workers.dev / *.pages.dev / *.vercel.app / *.onrender.com / *.fly.dev preview URLs
  try {
    const crRes = await fetcher(
      `${GH_API}/repos/${fullRepo}/commits/${encodeURIComponent(headSha)}/check-runs?per_page=30`,
      { method: 'GET', redirect: 'manual', headers: ghHeaders(token) }
    );
    if (crRes.ok) {
      const payload = await crRes.json();
      const runs = Array.isArray(payload?.check_runs) ? payload.check_runs : [];
      const urlRe = /https:\/\/[a-z0-9.-]+\.(?:workers\.dev|pages\.dev|vercel\.app|onrender\.com|fly\.dev)(?:\/[^\s)"'\]]*)?/i;
      for (const run of runs) {
        if (run.conclusion !== 'success') continue;
        const text = `${run.output?.title || ''}\n${run.output?.summary || ''}\n${run.output?.text || ''}`;
        const match = urlRe.exec(text);
        if (match) {
          return {
            url: match[0],
            source: 'check_run',
            checkName: run.name || 'preview',
          };
        }
      }
    }
  } catch {
    // Non-fatal
  }

  return null;
}

/**
 * Executes bounded HTTP API smoke checks directly against a live preview URL.
 */
export async function runDirectHttpChecks(fetcher, previewUrl, httpChecks = []) {
  const base = String(previewUrl || '').trim();
  if (!base.startsWith('https://')) {
    throw new Error('preview_url must be a public HTTPS URL');
  }
  const results = [];
  for (let i = 0; i < Math.min(httpChecks.length, 15); i++) {
    const chk = httpChecks[i] || {};
    const method = String(chk.method || 'GET').toUpperCase();
    const url = new URL(String(chk.path || '/'), base).toString();
    const expectStatus = Number(chk.expectStatus || 200);
    const started = Date.now();
    try {
      const res = await fetcher(url, {
        method,
        redirect: 'manual',
        signal: AbortSignal.timeout(15000),
        headers: chk.body ? { 'content-type': 'application/json' } : undefined,
        body: chk.body ? JSON.stringify(chk.body) : undefined,
      });
      const text = await res.text();
      const statusOk = res.status === expectStatus;
      const includesOk = chk.expectIncludes ? text.includes(String(chk.expectIncludes)) : true;
      results.push({
        index: i,
        method,
        url,
        status: res.status,
        expectStatus,
        ok: statusOk && includesOk,
        durationMs: Date.now() - started,
        ...(statusOk && includesOk
          ? {}
          : {
              error: !statusOk
                ? `Expected HTTP ${expectStatus}, got ${res.status}`
                : `Response missing "${chk.expectIncludes}"`,
            }),
      });
    } catch (err) {
      results.push({
        index: i,
        method,
        url,
        ok: false,
        durationMs: Date.now() - started,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
  return results;
}

export function buildVerificationMarker({ headSha, status, previewUrl }) {
  return `<!-- ATAX_PR_VERIFIED: sha=${headSha} status=${status} preview=${previewUrl} -->`;
}

export async function postPrVerificationReceipt(fetcher, token, repo, pullNumber, receipt) {
  const fullRepo = assertGithubRepo(repo);
  const marker = buildVerificationMarker({
    headSha: receipt.headSha,
    status: receipt.passed ? 'passed' : 'failed',
    previewUrl: receipt.previewUrl || 'none',
  });
  const lines = [
    marker,
    `### ATAX PR Functional Verification — ${receipt.passed ? 'PASSED' : 'FAILED'}`,
    `- **Commit SHA**: \`${receipt.headSha}\``,
    `- **Preview URL**: ${receipt.previewUrl || 'N/A'}`,
    ...(receipt.summary ? [`- **Summary**: ${receipt.summary}`] : []),
    ...(typeof receipt.httpChecksTotal === 'number'
      ? [`- **HTTP Checks**: ${receipt.httpChecksPassed}/${receipt.httpChecksTotal} passed`]
      : []),
    ...(typeof receipt.browserStepsTotal === 'number'
      ? [`- **Browser Steps**: ${receipt.browserStepsPassed}/${receipt.browserStepsTotal} passed`]
      : []),
    ...(receipt.probeRunId ? [`- **Playwright Run ID**: \`${receipt.probeRunId}\``] : []),
    `- **Verified At**: ${new Date().toISOString()}`,
  ];
  const res = await fetcher(`${GH_API}/repos/${fullRepo}/issues/${pullNumber}/comments`, {
    method: 'POST',
    redirect: 'manual',
    headers: ghHeaders(token),
    body: JSON.stringify({ body: lines.join('\n') }),
  });
  if (!res.ok) {
    throw new Error(`Failed to post PR verification receipt (HTTP ${res.status})`);
  }
  const comment = await res.json();
  return {
    commentId: comment.id || null,
    commentUrl: comment.html_url || null,
    marker,
  };
}

/**
 * Checks whether a PR's exact current head SHA has a passing ATAX PR Functional Verification Receipt.
 */
export async function hasPrVerificationReceipt(fetcher, token, repo, pullNumber, headSha) {
  const fullRepo = assertGithubRepo(repo);
  if (!headSha) return { verified: false, reason: 'Missing PR head SHA' };
  const res = await fetcher(
    `${GH_API}/repos/${fullRepo}/issues/${pullNumber}/comments?per_page=100`,
    { method: 'GET', redirect: 'manual', headers: ghHeaders(token) }
  );
  if (!res.ok) {
    return { verified: false, reason: `Unable to read PR comments (HTTP ${res.status})` };
  }
  const comments = await res.json();
  if (!Array.isArray(comments)) return { verified: false, reason: 'No PR comments found' };
  const expectedToken = `<!-- ATAX_PR_VERIFIED: sha=${headSha} status=passed `;
  const matching = [...comments].reverse().find(
    (c) => typeof c?.body === 'string' && c.body.includes(expectedToken)
  );
  if (!matching) {
    return {
      verified: false,
      reason: `No passing ATAX PR Functional Verification receipt found for commit ${headSha.slice(0, 7)}. Run atax_compute_pr_preview_launch + atax_compute_pr_verify first.`,
    };
  }
  return {
    verified: true,
    commentId: matching.id || null,
    commentUrl: matching.html_url || null,
    verifiedAt: matching.created_at || null,
  };
}
