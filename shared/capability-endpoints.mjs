/**
 * Standardized ATAX Capability Endpoint Contract.
 *
 * Every Capability is composed exclusively of Capability Endpoints:
 *   - 1 default `definition` endpoint: mandatory SKILL.md (<= 150 words, compressed
 *     pseudo-code / caveman style), optional RULES.md (<= 150 words), executionKind = 'none'.
 *   - 0..N `action` endpoints: mandatory SKILL.md (<= 150 words), optional RULES.md (<= 150 words),
 *     and an optional, mutually exclusive single execution binding:
 *       'none' | 'script' | 'repo' | 'api' | 'mcp'
 *
 * Pure ES module shared by MCP tools, server, and frontend UI.
 */

export const MAX_ENDPOINT_MARKDOWN_WORDS = 150;
export const DEFINITION_ENDPOINT_SLUG = 'definition';
export const ENDPOINT_ROLES = Object.freeze(['definition', 'action']);
export const EXECUTION_KINDS = Object.freeze(['none', 'script', 'repo', 'api', 'mcp']);

const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

const FORBIDDEN_KEYS_BY_KIND = Object.freeze({
  none: ['url_template', 'urlTemplate', 'method', 'server_uri', 'serverUri', 'tool_name', 'toolName', 'script_id', 'scriptId', 'entrypoint', 'repository_id', 'repositoryId', 'origin_url', 'originUrl'],
  script: ['url_template', 'urlTemplate', 'method', 'server_uri', 'serverUri', 'tool_name', 'toolName', 'repository_id', 'repositoryId', 'origin_url', 'originUrl'],
  repo: ['url_template', 'urlTemplate', 'method', 'server_uri', 'serverUri', 'tool_name', 'toolName', 'script_id', 'scriptId', 'source_content', 'sourceContent'],
  api: ['server_uri', 'serverUri', 'tool_name', 'toolName', 'script_id', 'scriptId', 'repository_id', 'repositoryId', 'origin_url', 'originUrl'],
  mcp: ['url_template', 'urlTemplate', 'method', 'script_id', 'scriptId', 'repository_id', 'repositoryId', 'origin_url', 'originUrl'],
});

export function slugifyEndpointText(input) {
  const cleaned = String(input || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return cleaned || 'endpoint';
}

export function countMarkdownWords(text) {
  if (typeof text !== 'string') return 0;
  const trimmed = text.trim();
  if (!trimmed) return 0;
  return trimmed.split(/\s+/).filter(Boolean).length;
}

export function compressToCavemanSkillMd(title, description = '', maxWords = MAX_ENDPOINT_MARKDOWN_WORDS) {
  const cleanTitle = String(title || 'capability').trim();
  const cleanDesc = String(description || '')
    .replace(/\s+/g, ' ')
    .trim();
  const base = cleanDesc
    ? `# ${cleanTitle}\nUSE: ${cleanDesc}`
    : `# ${cleanTitle}\nUSE: ${cleanTitle} capability.`;
  const words = base.split(/\s+/).filter(Boolean);
  if (words.length <= maxWords) return base;
  return words.slice(0, maxWords).join(' ');
}

function isNonEmptyString(val) {
  return typeof val === 'string' && val.trim().length > 0;
}

function asObject(val) {
  return val && typeof val === 'object' && !Array.isArray(val) ? val : {};
}

function hasAnyKey(obj, keys) {
  return keys.some((k) => {
    const v = obj[k];
    if (v === undefined || v === null) return false;
    if (typeof v === 'string') return v.trim().length > 0;
    if (Array.isArray(v)) return v.length > 0;
    if (typeof v === 'object') return Object.keys(v).length > 0;
    return true;
  });
}

/**
 * Detect explicit or implicit execution bindings supplied on an endpoint payload.
 * Throws if more than one mutually exclusive binding is present (e.g., script + api, or 2 mcp calls).
 */
export function resolveMutuallyExclusiveBinding(input = {}) {
  const raw = asObject(input);
  const explicitKind = typeof (raw.executionKind ?? raw.execution_kind) === 'string'
    ? String(raw.executionKind ?? raw.execution_kind).trim().toLowerCase()
    : null;

  if (explicitKind && !EXECUTION_KINDS.includes(explicitKind)) {
    throw new Error(`Invalid execution_kind "${explicitKind}". Allowed: ${EXECUTION_KINDS.join(', ')}.`);
  }

  const target = asObject(raw.executionTarget ?? raw.execution_target);

  // Reject multi-call arrays inside a single endpoint
  for (const pluralKey of ['scripts', 'repos', 'repositories', 'endpoints', 'api_calls', 'apiCalls', 'mcp_calls', 'mcpCalls', 'tools', 'mcp_tools', 'mcpTools']) {
    if (Array.isArray(raw[pluralKey]) && raw[pluralKey].length > 0) {
      throw new Error(`Capability endpoint supports at most one execution call; "${pluralKey}" array is not allowed.`);
    }
    if (Array.isArray(target[pluralKey]) && target[pluralKey].length > 0) {
      throw new Error(`Capability endpoint supports at most one execution call; execution_target.${pluralKey} array is not allowed.`);
    }
  }

  const detectedKinds = [];
  const hasScriptObj = raw.script !== undefined && raw.script !== null;
  const hasRepoObj = raw.repo !== undefined && raw.repo !== null;
  const hasApiObj = raw.api !== undefined && raw.api !== null;
  const hasMcpObj = raw.mcp !== undefined && raw.mcp !== null;

  if (hasScriptObj) detectedKinds.push('script');
  if (hasRepoObj) detectedKinds.push('repo');
  if (hasApiObj) detectedKinds.push('api');
  if (hasMcpObj) detectedKinds.push('mcp');

  // Also detect top-level legacy API fields if no nested object was passed
  const hasTopLevelApi = isNonEmptyString(raw.url_template ?? raw.urlTemplate);
  if (hasTopLevelApi && !hasApiObj) {
    detectedKinds.push('api');
  }

  // Also detect conflicting keys inside execution_target
  const targetSignals = [];
  if (hasAnyKey(target, ['script_id', 'scriptId', 'source_content', 'sourceContent'])) targetSignals.push('script');
  if (hasAnyKey(target, ['repository_id', 'repositoryId', 'origin_url', 'originUrl'])) targetSignals.push('repo');
  if (hasAnyKey(target, ['url_template', 'urlTemplate'])) targetSignals.push('api');
  if (hasAnyKey(target, ['server_uri', 'serverUri', 'tool_name', 'toolName'])) targetSignals.push('mcp');

  const uniqueDetected = Array.from(new Set([...detectedKinds, ...targetSignals]));
  if (uniqueDetected.length > 1) {
    throw new Error(
      `Capability endpoint execution bindings are mutually exclusive; found multiple bindings: ${uniqueDetected.join(', ')}.`
    );
  }

  const finalKind = explicitKind || uniqueDetected[0] || 'none';
  if (explicitKind && uniqueDetected.length === 1 && uniqueDetected[0] !== explicitKind) {
    throw new Error(
      `Execution kind "${explicitKind}" conflicts with provided "${uniqueDetected[0]}" binding.`
    );
  }

  let mergedTarget = { ...target };
  if (finalKind === 'script' && hasScriptObj) mergedTarget = { ...mergedTarget, ...asObject(raw.script) };
  if (finalKind === 'repo' && hasRepoObj) mergedTarget = { ...mergedTarget, ...asObject(raw.repo) };
  if (finalKind === 'api') {
    if (hasApiObj) mergedTarget = { ...mergedTarget, ...asObject(raw.api) };
    if (hasTopLevelApi) {
      mergedTarget = {
        ...mergedTarget,
        method: String(raw.method || mergedTarget.method || 'GET').toUpperCase(),
        url_template: String(raw.url_template ?? raw.urlTemplate).trim(),
        ...(raw.auth_reference !== undefined || raw.authReference !== undefined
          ? { auth_reference: raw.auth_reference ?? raw.authReference ?? null }
          : {}),
        ...(raw.input_schema !== undefined || raw.inputSchema !== undefined
          ? { input_schema: asObject(raw.input_schema ?? raw.inputSchema) }
          : {}),
        ...(raw.output_schema !== undefined || raw.outputSchema !== undefined
          ? { output_schema: asObject(raw.output_schema ?? raw.outputSchema) }
          : {}),
        ...(raw.side_effect !== undefined || raw.sideEffect !== undefined
          ? { side_effect: String(raw.side_effect ?? raw.sideEffect) }
          : {}),
        ...(raw.idempotent !== undefined ? { idempotent: Boolean(raw.idempotent) } : {}),
        ...(raw.mcp_exposed !== undefined || raw.mcpExposed !== undefined
          ? { mcp_exposed: Boolean(raw.mcp_exposed ?? raw.mcpExposed) }
          : {}),
        ...(raw.confirmation_required !== undefined || raw.confirmationRequired !== undefined
          ? { confirmation_required: Boolean(raw.confirmation_required ?? raw.confirmationRequired) }
          : {}),
      };
    }
  }
  if (finalKind === 'mcp' && hasMcpObj) mergedTarget = { ...mergedTarget, ...asObject(raw.mcp) };

  const forbidden = FORBIDDEN_KEYS_BY_KIND[finalKind] || [];
  for (const key of forbidden) {
    if (mergedTarget[key] !== undefined && mergedTarget[key] !== null && String(mergedTarget[key]).trim() !== '') {
      throw new Error(
        `Execution target key "${key}" is forbidden when execution_kind is "${finalKind}".`
      );
    }
  }

  if (finalKind === 'none') {
    if (Object.keys(mergedTarget).length > 0) {
      throw new Error('execution_target must be empty when execution_kind is "none".');
    }
    return { executionKind: 'none', executionTarget: {} };
  }

  if (finalKind === 'api') {
    const urlTemplate = String(mergedTarget.url_template ?? mergedTarget.urlTemplate ?? '').trim();
    if (!urlTemplate) {
      throw new Error('API execution binding requires url_template.');
    }
    mergedTarget.url_template = urlTemplate;
    mergedTarget.method = String(mergedTarget.method || 'GET').toUpperCase();
  } else if (finalKind === 'mcp') {
    const serverUri = String(mergedTarget.server_uri ?? mergedTarget.serverUri ?? '').trim();
    const toolName = String(mergedTarget.tool_name ?? mergedTarget.toolName ?? '').trim();
    if (!serverUri || !toolName) {
      throw new Error('MCP execution binding requires both server_uri and tool_name.');
    }
    mergedTarget.server_uri = serverUri;
    mergedTarget.tool_name = toolName;
    mergedTarget.transport = String(mergedTarget.transport || 'streamable-http');
  } else if (finalKind === 'script') {
    const entrypoint = String(mergedTarget.entrypoint ?? mergedTarget.path ?? '').trim();
    const scriptId = String(mergedTarget.script_id ?? mergedTarget.scriptId ?? '').trim();
    if (!entrypoint && !scriptId) {
      throw new Error('Script execution binding requires entrypoint or script_id.');
    }
    if (entrypoint) mergedTarget.entrypoint = entrypoint;
  } else if (finalKind === 'repo') {
    const originUrl = String(mergedTarget.origin_url ?? mergedTarget.originUrl ?? mergedTarget.repository ?? '').trim();
    const repoId = String(mergedTarget.repository_id ?? mergedTarget.repositoryId ?? '').trim();
    if (!originUrl && !repoId) {
      throw new Error('Repo execution binding requires origin_url (or repository) or repository_id.');
    }
    if (originUrl) mergedTarget.origin_url = originUrl;
  }

  return { executionKind: finalKind, executionTarget: mergedTarget };
}

/**
 * Validate and normalize a single standardized capability endpoint.
 */
export function validateCapabilityEndpoint(input) {
  const raw = asObject(input);
  const endpointRole = String(raw.endpointRole ?? raw.endpoint_role ?? 'action').trim().toLowerCase();
  if (!ENDPOINT_ROLES.includes(endpointRole)) {
    throw new Error(`Invalid endpoint_role "${endpointRole}". Allowed: definition, action.`);
  }

  const slug = endpointRole === 'definition'
    ? DEFINITION_ENDPOINT_SLUG
    : String(raw.slug || slugifyEndpointText(raw.name || 'endpoint')).trim().toLowerCase();
  if (!SLUG_RE.test(slug) || slug.length > 120) {
    throw new Error(`Invalid endpoint slug "${slug}".`);
  }

  const name = String(raw.name || (endpointRole === 'definition' ? 'Capability Definition' : slug)).trim();
  if (!name || name.length > 200) {
    throw new Error('Endpoint name is required (1..200 chars).');
  }

  const skillMd = String(raw.skillMd ?? raw.skill_md ?? '').trim();
  const skillWordCount = countMarkdownWords(skillMd);
  if (skillWordCount < 1) {
    throw new Error('SKILL.md (skill_md) is mandatory for every capability endpoint.');
  }
  if (skillWordCount > MAX_ENDPOINT_MARKDOWN_WORDS) {
    throw new Error(
      `SKILL.md exceeds maximum ${MAX_ENDPOINT_MARKDOWN_WORDS} words (got ${skillWordCount}). Compress to pseudo-code / caveman style.`
    );
  }

  const rawRules = raw.rulesMd ?? raw.rules_md;
  const rulesMd = typeof rawRules === 'string' && rawRules.trim().length > 0 ? rawRules.trim() : null;
  if (rulesMd !== null) {
    const rulesWordCount = countMarkdownWords(rulesMd);
    if (rulesWordCount > MAX_ENDPOINT_MARKDOWN_WORDS) {
      throw new Error(
        `RULES.md exceeds maximum ${MAX_ENDPOINT_MARKDOWN_WORDS} words (got ${rulesWordCount}).`
      );
    }
  }

  const { executionKind, executionTarget } = resolveMutuallyExclusiveBinding(raw);
  if (endpointRole === 'definition' && executionKind !== 'none') {
    throw new Error('Capability definition endpoint cannot bind a script, repo, api, or mcp call (execution_kind must be "none").');
  }

  return {
    id: String(raw.id || `ep-${slug}`).trim(),
    slug,
    name,
    endpointRole,
    skillMd,
    rulesMd,
    executionKind,
    executionTarget,
    description: typeof raw.description === 'string' && raw.description.trim()
      ? raw.description.trim()
      : skillMd.slice(0, 240),
    method: executionKind === 'api' ? String(executionTarget.method || 'GET').toUpperCase() : '',
    urlTemplate: executionKind === 'api' ? String(executionTarget.url_template || '') : '',
    inputSchema: asObject(executionTarget.input_schema ?? raw.inputSchema ?? raw.input_schema),
    outputSchema: asObject(executionTarget.output_schema ?? raw.outputSchema ?? raw.output_schema),
    authReference:
      typeof (executionTarget.auth_reference ?? raw.authReference ?? raw.auth_reference) === 'string' &&
      String(executionTarget.auth_reference ?? raw.authReference ?? raw.auth_reference).trim()
        ? String(executionTarget.auth_reference ?? raw.authReference ?? raw.auth_reference).trim()
        : null,
    sideEffect: String(executionTarget.side_effect ?? raw.sideEffect ?? raw.side_effect ?? 'read'),
    idempotent: Boolean(executionTarget.idempotent ?? raw.idempotent ?? false),
    mcpExposed: Boolean(executionTarget.mcp_exposed ?? raw.mcpExposed ?? raw.mcp_exposed ?? false),
    confirmationRequired: Boolean(
      executionTarget.confirmation_required ?? raw.confirmationRequired ?? raw.confirmation_required ?? false
    ),
  };
}

/**
 * Normalize a CapabilityRecord so it always exposes a default `definitionEndpoint`
 * and standardized `endpoints[]` (reorganizing any legacy skills/scripts/repos/mcpServers).
 */
export function normalizeCapabilityEndpoints(capability) {
  const cap = asObject(capability);
  const existing = Array.isArray(cap.endpoints) ? cap.endpoints : [];
  const bySlug = new Map();

  for (const ep of existing) {
    if (!ep || typeof ep !== 'object') continue;
    const role = ep.endpointRole === 'definition' || ep.endpoint_role === 'definition' || ep.slug === DEFINITION_ENDPOINT_SLUG
      ? 'definition'
      : 'action';
    const rawSkill = String(ep.skillMd ?? ep.skill_md ?? '').trim();
    const skillMd = rawSkill
      ? compressToCavemanSkillMd(ep.name || ep.slug || 'endpoint', rawSkill, MAX_ENDPOINT_MARKDOWN_WORDS).slice(0)
      : compressToCavemanSkillMd(
          ep.name || ep.slug || 'endpoint',
          ep.description || (ep.urlTemplate ? `${ep.method || 'GET'} ${ep.urlTemplate}` : ''),
          MAX_ENDPOINT_MARKDOWN_WORDS
        );
    // Preserve exact user-provided skillMd if already <= 150 words
    const effectiveSkillMd = rawSkill && countMarkdownWords(rawSkill) <= MAX_ENDPOINT_MARKDOWN_WORDS
      ? rawSkill
      : skillMd;
    const rawRules = ep.rulesMd ?? ep.rules_md;
    const rulesMd = typeof rawRules === 'string' && rawRules.trim()
      ? (countMarkdownWords(rawRules) <= MAX_ENDPOINT_MARKDOWN_WORDS
          ? rawRules.trim()
          : rawRules.trim().split(/\s+/).slice(0, MAX_ENDPOINT_MARKDOWN_WORDS).join(' '))
      : null;

    const inferredKind =
      role === 'definition'
        ? 'none'
        : ep.executionKind || ep.execution_kind || (isNonEmptyString(ep.urlTemplate ?? ep.url_template) ? 'api' : 'none');

    const normalized = validateCapabilityEndpoint({
      ...ep,
      endpointRole: role,
      skillMd: effectiveSkillMd,
      rulesMd,
      executionKind: inferredKind,
      executionTarget: role === 'definition' ? {} : (ep.executionTarget ?? ep.execution_target ?? {}),
    });
    bySlug.set(normalized.slug, normalized);
  }

  // Ensure default definition endpoint exists
  if (!bySlug.has(DEFINITION_ENDPOINT_SLUG)) {
    const defSource = asObject(cap.definitionEndpoint ?? cap.definition_endpoint);
    const defSkill = isNonEmptyString(defSource.skillMd ?? defSource.skill_md)
      ? String(defSource.skillMd ?? defSource.skill_md).trim()
      : compressToCavemanSkillMd(cap.name || cap.slug || 'capability', cap.description || '');
    const defRules = isNonEmptyString(defSource.rulesMd ?? defSource.rules_md)
      ? String(defSource.rulesMd ?? defSource.rules_md).trim()
      : null;
    bySlug.set(
      DEFINITION_ENDPOINT_SLUG,
      validateCapabilityEndpoint({
        id: defSource.id || `${cap.id || cap.slug || 'cap'}:definition`,
        slug: DEFINITION_ENDPOINT_SLUG,
        name: defSource.name || `${cap.name || cap.slug || 'Capability'} Definition`,
        endpointRole: 'definition',
        skillMd: countMarkdownWords(defSkill) <= MAX_ENDPOINT_MARKDOWN_WORDS
          ? defSkill
          : defSkill.split(/\s+/).slice(0, MAX_ENDPOINT_MARKDOWN_WORDS).join(' '),
        rulesMd: defRules && countMarkdownWords(defRules) <= MAX_ENDPOINT_MARKDOWN_WORDS ? defRules : null,
        executionKind: 'none',
        executionTarget: {},
      })
    );
  }

  const definitionEndpoint = bySlug.get(DEFINITION_ENDPOINT_SLUG);
  const actionEndpoints = Array.from(bySlug.values())
    .filter((e) => e.endpointRole !== 'definition')
    .sort((a, b) => a.name.localeCompare(b.name));

  return {
    definitionEndpoint,
    endpoints: [definitionEndpoint, ...actionEndpoints],
  };
}
