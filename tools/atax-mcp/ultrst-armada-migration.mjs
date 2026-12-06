/**
 * ULTRST Armada Repository Migration Orchestration
 *
 * Prepares, validates, and orchestrates repository ownership transfers across
 * verified GitHub accounts exclusively through ATAX M-series capabilities.
 *
 * Verified account mappings:
 * - Source / core: @dinilmusick (alias: DINILMUSICK)
 * - Consumer destination: @dextro1n1laevo (alias: DEXTRO1N1LAEVO)
 * - Meditation destination: @dinilmeditates (alias: AUDIOSAMPLES_DINILMUSICK)
 */

export const VERIFIED_ACCOUNTS = Object.freeze({
  DINILMUSICK: Object.freeze({
    alias: 'DINILMUSICK',
    verifiedLogin: 'dinilmusick',
    role: 'source_core',
  }),
  DEXTRO1N1LAEVO: Object.freeze({
    alias: 'DEXTRO1N1LAEVO',
    verifiedLogin: 'dextro1n1laevo',
    role: 'consumer_destination',
  }),
  AUDIOSAMPLES_DINILMUSICK: Object.freeze({
    alias: 'AUDIOSAMPLES_DINILMUSICK',
    verifiedLogin: 'dinilmeditates',
    role: 'meditation_destination',
  }),
});

// Exact-spelling core libraries & frameworks that MUST remain in @dinilmusick.
// Note: KRNL and FRNL use exact spellings (never Kernel or Fernal).
const CORE_LIBRARY_NAMES = new Set([
  'gut',
  'gutts',
  'gutcpp',
  'gutrs',
  'gutc',
  'gutwp',
  'krnl',
  'krnlts',
  'krnlcpp',
  'krnlrs',
  'krnlc',
  'krnlwp',
  'frnl',
  'frnlts',
  'frnlcpp',
  'frnlrs',
  'frnlc',
  'frnlwp',
  'klks',
  'kloks',
  'klokscpp',
  'kloksrs',
  'kloksc',
  'klokswp',
  'flks',
  'floks',
  'flokscpp',
  'floksrs',
  'floksc',
  'flokswp',
  'skippo',
  'skipo',
  'skipocpp',
  'skipors',
  'skipoc',
  'skipowp',
  'skiplet',
]);

// Control-plane / ecosystem-root repositories that MUST remain in @dinilmusick.
const CONTROL_PLANE_NAMES = new Set([
  'atax',
  'ultrst-armada',
]);

// Explicitly approved downstream private consumer applications & engines -> @dextro1n1laevo.
export const DEFAULT_CONSUMER_ALLOWLIST = Object.freeze([
  'Aiko',
  'Srkl-Engine',
  'Brwlr',
]);

// Explicitly approved meditation-series repositories -> @dinilmeditates.
export const DEFAULT_MEDITATION_ALLOWLIST = Object.freeze([
  'MDT-Compression-is-Intelligence',
]);

const REQUIRED_MANIFEST_FIELDS = Object.freeze([
  'source_repository',
  'repository_id',
  'visibility',
  'default_branch',
  'intended_destination',
  'classification_reason',
  'migration_readiness',
  'known_blockers',
]);

function normalizeLogin(value) {
  return String(value || '').trim().replace(/^@/, '').toLowerCase();
}

/**
 * Resolve a target GitHub login or ATAX credential alias against verified account probes.
 * Never assumes credential alias equals GitHub username.
 */
export function resolveAccountIdentity(accounts, identifier) {
  const raw = String(identifier || '').trim();
  if (!raw) {
    throw new Error('Account identifier is required');
  }

  const normalizedLogin = normalizeLogin(raw);
  const upperAlias = raw.toUpperCase();
  const list = Array.isArray(accounts) ? accounts : Object.values(accounts || {});

  const verifiedMatches = list.filter((acc) => {
    if (!acc || typeof acc !== 'object') return false;
    const login = normalizeLogin(acc.verifiedLogin || acc.verifiedIdentity);
    const alias = String(acc.alias || '').toUpperCase();
    if (!login) return false;
    return login === normalizedLogin || alias === upperAlias;
  });

  if (verifiedMatches.length === 0) {
    const unverifiedAliasMatch = list.find(
      (acc) => acc && String(acc.alias || '').toUpperCase() === upperAlias,
    );
    if (unverifiedAliasMatch) {
      throw new Error(
        `Account alias ${unverifiedAliasMatch.alias} has no verified GitHub identity`,
      );
    }
    throw new Error(`No verified GitHub account matches "${raw}"`);
  }

  const distinctLogins = new Set(
    verifiedMatches.map((m) => normalizeLogin(m.verifiedLogin || m.verifiedIdentity)),
  );
  if (distinctLogins.size > 1) {
    throw new Error(`Ambiguous account identifier "${raw}" matched multiple identities`);
  }

  const match = verifiedMatches[0];
  return {
    alias: String(match.alias).toUpperCase(),
    verifiedLogin: normalizeLogin(match.verifiedLogin || match.verifiedIdentity),
    role: match.role || 'unknown',
  };
}

/**
 * Classify a single repository according to ULTRST Armada migration rules.
 */
export function classifyRepository(repo, options = {}) {
  const fullName = String(repo?.source_repository || repo?.repository || '').trim();
  const parts = fullName.split('/');
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    throw new Error(`Invalid repository identifier: "${fullName}"`);
  }
  const [owner, name] = parts;
  const lowerName = name.toLowerCase();
  const visibility = repo?.visibility || 'unknown';
  const consumerAllowlist = new Set(
    (options.consumerAllowlist || DEFAULT_CONSUMER_ALLOWLIST).map((x) => x.toLowerCase()),
  );
  const meditationAllowlist = new Set(
    (options.meditationAllowlist || DEFAULT_MEDITATION_ALLOWLIST).map((x) => x.toLowerCase()),
  );
  const hasTransferCapability = Boolean(options.hasTransferCapability);
  const hasRepoId = Number.isInteger(repo?.repository_id) && repo.repository_id > 0;

  if (owner.toLowerCase() !== 'dinilmusick') {
    return {
      intended_destination: owner.toLowerCase(),
      action: 'exclude',
      classification_category: 'non_source_owner',
      classification_reason: `Owned by @${owner}, not source account @dinilmusick.`,
      migration_readiness: 'excluded',
      known_blockers: ['not_owned_by_source'],
    };
  }

  // Exact spelling check: Kernel/Fernal are NOT valid core library spellings (must be KRNL/FRNL)
  if (/^(?:kernel|fernal)(?:ts|cpp|rs|c|wp)?$/i.test(lowerName)) {
    return {
      intended_destination: 'hold_ambiguous',
      action: 'hold',
      classification_category: 'ambiguous',
      classification_reason:
        `Name "${name}" uses non-canonical spelling (core libraries require exact KRNL/FRNL spelling).`,
      migration_readiness: 'ambiguous',
      known_blockers: ['ambiguous_classification_non_canonical_spelling'],
    };
  }

  // Core libraries, Skippo, Skiplet framework -> Keep in @dinilmusick
  if (CORE_LIBRARY_NAMES.has(lowerName) || /^skiplet(?:[-_].*)?$/i.test(lowerName)) {
    const category = lowerName.startsWith('skiplet')
      ? 'skiplet'
      : lowerName.startsWith('skip')
        ? 'skippo'
        : 'core_library';
    return {
      intended_destination: 'dinilmusick',
      action: 'keep',
      classification_category: category,
      classification_reason: `Core ULTRST library/framework (${name}) must remain in @dinilmusick.`,
      migration_readiness: 'excluded',
      known_blockers: [],
    };
  }

  // TMPO commercial/template repositories -> Keep in @dinilmusick
  if (/^tmpo(?:[-_].*)?$/i.test(lowerName)) {
    return {
      intended_destination: 'dinilmusick',
      action: 'keep',
      classification_category: 'tmpo_template',
      classification_reason: `TMPO commercial/template repository (${name}) is explicitly excluded and kept in @dinilmusick.`,
      migration_readiness: 'excluded',
      known_blockers: [],
    };
  }

  // Control plane / ecosystem workspace -> Keep in @dinilmusick
  if (CONTROL_PLANE_NAMES.has(lowerName)) {
    return {
      intended_destination: 'dinilmusick',
      action: 'keep',
      classification_category: 'control_plane',
      classification_reason: `ATAX control plane / Armada workspace (${name}) remains in @dinilmusick.`,
      migration_readiness: 'excluded',
      known_blockers: [],
    };
  }

  // Meditation-series repositories (MDT-*) -> Move to @dinilmeditates
  if (/^mdt[-_]/i.test(lowerName)) {
    const blockers = [];
    if (!meditationAllowlist.has(lowerName)) {
      blockers.push('unverified_in_live_owner_inventory');
    }
    if (!hasRepoId) blockers.push('missing_repository_id_pending_list_owner_repositories');
    if (!hasTransferCapability) blockers.push('missing_agent5_atax_transfer_capability');
    return {
      intended_destination: 'dinilmeditates',
      action: 'transfer',
      classification_category: 'meditation_series',
      classification_reason: `MDT meditation-series repository (${name}) approved for @dinilmeditates.`,
      migration_readiness: blockers.length === 0 ? 'ready' : 'blocked_dependency',
      known_blockers: blockers,
    };
  }

  // Approved downstream private consumer applications and engines -> Move to @dextro1n1laevo
  if (consumerAllowlist.has(lowerName)) {
    const blockers = [];
    if (visibility !== 'private') {
      blockers.push(`expected_private_visibility_got_${visibility}`);
      return {
        intended_destination: 'hold_ambiguous',
        action: 'hold',
        classification_category: 'ambiguous',
        classification_reason: `${name} is in consumer allowlist but visibility is "${visibility}" instead of "private".`,
        migration_readiness: 'ambiguous',
        known_blockers: blockers,
      };
    }
    if (!hasRepoId) blockers.push('missing_repository_id_pending_list_owner_repositories');
    if (!hasTransferCapability) blockers.push('missing_agent5_atax_transfer_capability');
    return {
      intended_destination: 'dextro1n1laevo',
      action: 'transfer',
      classification_category: 'consumer_application',
      classification_reason: `Approved private downstream consumer application/engine (${name}) for @dextro1n1laevo.`,
      migration_readiness: blockers.length === 0 ? 'ready' : 'blocked_dependency',
      known_blockers: blockers,
    };
  }

  // Anything else is ambiguous and must NOT be guessed or transferred
  return {
    intended_destination: 'hold_ambiguous',
    action: 'hold',
    classification_category: 'ambiguous',
    classification_reason: `${name} is not in the approved consumer or meditation transfer allowlists and is not a named core exclusion; hold for owner confirmation.`,
    migration_readiness: 'ambiguous',
    known_blockers: ['ambiguous_classification_requires_owner_confirmation'],
  };
}

/**
 * Enforce strict allowlist and safety rules before any transfer is attempted.
 */
export function enforceTransferAllowlist(entry, options = {}) {
  if (!entry || typeof entry !== 'object') {
    throw new Error('Manifest entry is required');
  }
  const forbiddenCategories = new Set([
    'core_library',
    'tmpo_template',
    'skippo',
    'skiplet',
    'control_plane',
    'ambiguous',
    'non_source_owner',
  ]);
  if (forbiddenCategories.has(entry.classification_category)) {
    throw new Error(
      `Transfer blocked for ${entry.source_repository}: category "${entry.classification_category}" is excluded from transfer`,
    );
  }
  if (entry.action !== 'transfer') {
    throw new Error(
      `Transfer blocked for ${entry.source_repository}: action must be "transfer", got "${entry.action}"`,
    );
  }
  if (
    entry.intended_destination !== 'dextro1n1laevo' &&
    entry.intended_destination !== 'dinilmeditates'
  ) {
    throw new Error(
      `Transfer blocked for ${entry.source_repository}: invalid destination "${entry.intended_destination}"`,
    );
  }
  if (
    entry.intended_destination === 'dextro1n1laevo' &&
    entry.visibility !== 'private'
  ) {
    throw new Error(
      `Transfer blocked for ${entry.source_repository}: consumer destination requires private visibility`,
    );
  }

  const allowedRepos = new Set(
    [
      ...(options.consumerAllowlist || DEFAULT_CONSUMER_ALLOWLIST),
      ...(options.meditationAllowlist || DEFAULT_MEDITATION_ALLOWLIST),
    ].map((x) => x.toLowerCase()),
  );
  const repoName = String(entry.source_repository || '').split('/')[1] || '';
  if (!allowedRepos.has(repoName.toLowerCase())) {
    throw new Error(
      `Transfer blocked for ${entry.source_repository}: not in approved transfer allowlist`,
    );
  }
  return true;
}

/**
 * Validate a migration manifest object and every entry in it.
 */
export function validateManifest(manifest) {
  const errors = [];
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    return { valid: false, errors: ['Manifest must be a JSON object'] };
  }
  if (!Array.isArray(manifest.repositories) || manifest.repositories.length === 0) {
    return { valid: false, errors: ['Manifest must contain a non-empty repositories array'] };
  }

  const seen = new Set();
  manifest.repositories.forEach((entry, idx) => {
    for (const field of REQUIRED_MANIFEST_FIELDS) {
      if (entry[field] === undefined) {
        errors.push(`repositories[${idx}] missing required field "${field}"`);
      }
    }
    const repo = String(entry.source_repository || '');
    if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) {
      errors.push(`repositories[${idx}] invalid source_repository "${repo}"`);
    } else if (seen.has(repo.toLowerCase())) {
      errors.push(`Duplicate source_repository "${repo}"`);
    } else {
      seen.add(repo.toLowerCase());
    }
    if (!['public', 'private'].includes(entry.visibility)) {
      errors.push(`repositories[${idx}] invalid visibility "${entry.visibility}"`);
    }
    if (!Array.isArray(entry.known_blockers)) {
      errors.push(`repositories[${idx}] known_blockers must be an array`);
    }
    if (entry.action === 'transfer') {
      try {
        enforceTransferAllowlist(entry);
      } catch (err) {
        errors.push(err instanceof Error ? err.message : String(err));
      }
    }
  });

  return { valid: errors.length === 0, errors };
}

/**
 * Inspect package.json and workflow files for owner references and dependencies
 * that could break or require updates after repository transfer.
 */
export function inspectDependenciesAndOwnerRefs({
  repository,
  packageJson = null,
  workflows = [],
} = {}) {
  const warnings = [];
  if (packageJson && typeof packageJson === 'object') {
    const depSections = [
      'dependencies',
      'devDependencies',
      'peerDependencies',
      'optionalDependencies',
    ];
    for (const section of depSections) {
      const deps = packageJson[section];
      if (!deps || typeof deps !== 'object') continue;
      for (const [pkg, spec] of Object.entries(deps)) {
        const specStr = String(spec || '');
        if (/github\.com\/dinilmusick\//i.test(specStr)) {
          warnings.push({
            type: 'git_owner_dependency',
            location: `package.json:${section}.${pkg}`,
            reference: specStr,
            impact: 'Points to @dinilmusick GitHub URL; remains valid only if target repo stays public or destination has read access.',
          });
        }
        if (pkg.startsWith('@dinilmusick/') || pkg.startsWith('@ultrst-armada/')) {
          warnings.push({
            type: 'scoped_npm_dependency',
            location: `package.json:${section}.${pkg}`,
            reference: `${pkg}@${specStr}`,
            impact: 'Scoped npm package; verify npm registry token/org access in destination CI.',
          });
        }
      }
    }
  }

  for (const wf of Array.isArray(workflows) ? workflows : []) {
    const content = String(wf?.content || '');
    const path = String(wf?.path || 'workflow');
    const workerMatches = content.match(/https:\/\/[a-z0-9-]+\.[a-z0-9-]+\.workers\.dev/gi) || [];
    for (const url of workerMatches) {
      warnings.push({
        type: 'cloudflare_worker_endpoint',
        location: path,
        reference: url,
        impact: 'Hardcoded Cloudflare Worker URL; verify Cloudflare account/GitHub integration after transfer.',
      });
    }
    if (/dinilmusick\//i.test(content)) {
      warnings.push({
        type: 'workflow_owner_reference',
        location: path,
        reference: 'dinilmusick/',
        impact: 'Workflow references @dinilmusick owner path.',
      });
    }
  }

  return {
    repository,
    warning_count: warnings.length,
    warnings,
  };
}

function isTransientTransferError(err) {
  const status = Number(err?.statusCode || err?.status || 0);
  if ([429, 500, 502, 503, 504].includes(status)) return true;
  const msg = String(err?.message || '').toLowerCase();
  return /http (429|500|502|503|504)|timeout|econnreset|temporarily unavailable/.test(msg);
}

/**
 * Execute a single repository transfer through the ATAX M-series client,
 * with allowlist enforcement, transient retries, independent destination
 * verification, post-transfer validation, and structured receipt generation.
 */
export async function transferRepositoryWithReceipt({
  entry,
  accounts = VERIFIED_ACCOUNTS,
  ataxClient,
  allowlistOptions = {},
  maxRetries = 2,
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  retryDelayMs = 50,
} = {}) {
  enforceTransferAllowlist(entry, allowlistOptions);

  const sourceAcc = resolveAccountIdentity(accounts, 'dinilmusick');
  const destAcc = resolveAccountIdentity(accounts, entry.intended_destination);
  const [sourceOwner, repoName] = entry.source_repository.split('/');
  if (sourceOwner.toLowerCase() !== sourceAcc.verifiedLogin) {
    throw new Error(`Source repository owner mismatch: expected @${sourceAcc.verifiedLogin}`);
  }

  if (!ataxClient || typeof ataxClient.transferRepository !== 'function') {
    return {
      source_repository: entry.source_repository,
      destination_repository: `${destAcc.verifiedLogin}/${repoName}`,
      source_account_alias: sourceAcc.alias,
      destination_account_alias: destAcc.alias,
      status: 'blocked',
      error_code: 'AGENT5_CAPABILITY_UNAVAILABLE',
      reason: 'ATAX M-series repository-transfer capability (Agent 5) is not yet available.',
      attempts: 0,
      verified_at: null,
    };
  }

  let attempts = 0;
  let transferResult = null;
  let lastError = null;
  while (attempts <= maxRetries) {
    attempts += 1;
    try {
      transferResult = await ataxClient.transferRepository({
        account: sourceAcc.alias,
        repository: entry.source_repository,
        new_owner: destAcc.verifiedLogin,
        preserve_visibility: true,
        preserve_history: true,
      });
      lastError = null;
      break;
    } catch (err) {
      lastError = err;
      if (attempts <= maxRetries && isTransientTransferError(err)) {
        await sleep(retryDelayMs * attempts);
        continue;
      }
      break;
    }
  }

  if (lastError) {
    return {
      source_repository: entry.source_repository,
      destination_repository: `${destAcc.verifiedLogin}/${repoName}`,
      source_account_alias: sourceAcc.alias,
      destination_account_alias: destAcc.alias,
      status: 'failed',
      error_code: 'TRANSFER_FAILED',
      reason: lastError instanceof Error ? lastError.message : String(lastError),
      attempts,
      verified_at: null,
    };
  }

  // Independent destination ownership & post-transfer verification
  const destRepo = `${destAcc.verifiedLogin}/${repoName}`;
  const inspected = await ataxClient.inspectRepository({
    account: destAcc.alias,
    repository: destRepo,
  });

  const inspectedOwner = normalizeLogin(String(inspected?.repository || '').split('/')[0]);
  const ownerVerified = inspectedOwner === destAcc.verifiedLogin;
  const visibilityPreserved = inspected?.visibility === entry.visibility;
  const defaultBranchPreserved = inspected?.default_branch === entry.default_branch;

  const branches = typeof ataxClient.listBranches === 'function'
    ? await ataxClient.listBranches({ account: destAcc.alias, repository: destRepo })
    : null;
  const workflows = typeof ataxClient.listWorkflows === 'function'
    ? await ataxClient.listWorkflows({ account: destAcc.alias, repository: destRepo })
    : null;

  const verified = ownerVerified && visibilityPreserved && defaultBranchPreserved;
  return {
    source_repository: entry.source_repository,
    destination_repository: inspected?.repository || destRepo,
    source_account_alias: sourceAcc.alias,
    destination_account_alias: destAcc.alias,
    verified_destination_owner: inspectedOwner,
    owner_verified: ownerVerified,
    visibility_preserved: visibilityPreserved,
    default_branch_preserved: defaultBranchPreserved,
    branches_validated: branches ? Array.isArray(branches) && branches.includes(entry.default_branch) : null,
    workflows_count: Array.isArray(workflows) ? workflows.length : null,
    transfer_id: transferResult?.transfer_id || null,
    attempts,
    status: verified ? 'verified' : 'verification_failed',
    verified_at: new Date().toISOString(),
  };
}

/**
 * Orchestrate migration across a validated manifest.
 */
export async function runMigrationOrchestration({
  manifest,
  ataxClient,
  accounts = VERIFIED_ACCOUNTS,
  allowlistOptions = {},
  dryRun = false,
} = {}) {
  const validation = validateManifest(manifest);
  if (!validation.valid) {
    throw new Error(`Invalid migration manifest: ${validation.errors.join('; ')}`);
  }

  const receipts = [];
  const skipped = [];

  for (const entry of manifest.repositories) {
    if (entry.action !== 'transfer') {
      skipped.push({
        source_repository: entry.source_repository,
        intended_destination: entry.intended_destination,
        reason: entry.classification_reason,
        status: entry.migration_readiness,
      });
      continue;
    }

    if (dryRun) {
      enforceTransferAllowlist(entry, allowlistOptions);
      receipts.push({
        source_repository: entry.source_repository,
        destination_repository: `${entry.intended_destination}/${entry.source_repository.split('/')[1]}`,
        status: 'dry_run_ready',
      });
      continue;
    }

    const receipt = await transferRepositoryWithReceipt({
      entry,
      accounts,
      ataxClient,
      allowlistOptions,
    });
    receipts.push(receipt);
  }

  return {
    total_repositories: manifest.repositories.length,
    transfer_attempted: receipts.length,
    skipped_count: skipped.length,
    receipts,
    skipped,
  };
}

/**
 * Build an ataxClient adapter backed by Agent 5's ATAX M-series MCP tools
 * (defined in PR #1887: feat/github-repository-management).
 * @param {(toolName: string, args: Record<string, unknown>) => Promise<any>} callTool
 */
export function createAtaxMcpClient(callTool) {
  if (typeof callTool !== 'function') {
    throw new Error('callTool(toolName, args) function is required');
  }
  return {
    listRepositories: (args) => callTool('atax_github_repositories_list', args),
    inspectRepository: (args) => callTool('atax_github_repository_inspect', args),
    listBranches: async ({ account, repository }) => {
      const res = await callTool('atax_github_repository_branches_list', { account, repository });
      return Array.isArray(res?.branches)
        ? res.branches.map((b) => (typeof b === 'string' ? b : b?.name)).filter(Boolean)
        : [];
    },
    listWorkflows: async ({ account, repository }) => {
      const res = await callTool('atax_github_migration_readiness_report', { account, repository });
      return Array.isArray(res?.workflows) ? res.workflows : [];
    },
    transferRepository: ({
      account,
      repository,
      new_owner,
      allowlist,
      destination_account,
    }) =>
      callTool('atax_github_repository_transfer', {
        repository,
        source_account: account,
        destination_account:
          destination_account ||
          resolveAccountIdentity(VERIFIED_ACCOUNTS, new_owner).alias,
        allowlist: allowlist || [repository],
        verify_immediately: true,
      }),
    verifyTransfer: ({
      repository,
      source_account,
      destination_account,
      expected_repo_id,
      expected_visibility,
    }) =>
      callTool('atax_github_repository_transfer_verify', {
        repository,
        source_account,
        destination_account,
        ...(expected_repo_id ? { expected_repo_id } : {}),
        ...(expected_visibility ? { expected_visibility } : {}),
        accept_invitation: true,
      }),
  };
}
