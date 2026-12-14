/**
 * Reusable Working Brain scope validation and explicit resolution layer.
 *
 * Architectural invariants:
 * - Working Brains are independent peers (like Persistent Brains).
 * - NO global active Working Brain.
 * - NO authoritative default Working Brain.
 * - NO implicit Working Brain fallback.
 * - NO semantic router for Working Brain selection.
 *
 * Every brain-scoped MCP tool and API must resolve an explicit Working Brain ID
 * supplied by the caller (or bound to the caller's own isolated client session),
 * returning a structured WORKING_BRAIN_SELECTION_REQUIRED error when absent and
 * failing closed with WORKING_BRAIN_NOT_FOUND when unknown or inaccessible.
 */

export const WORKING_BRAIN_SELECTION_REQUIRED = 'WORKING_BRAIN_SELECTION_REQUIRED';
export const WORKING_BRAIN_NOT_FOUND = 'WORKING_BRAIN_NOT_FOUND';
export const WORKING_BRAIN_SCOPE_MISMATCH = 'WORKING_BRAIN_SCOPE_MISMATCH';

export const WORKING_BRAIN_SELECTION_PROTOCOL = Object.freeze([
  '1. Establish a stable MCP client session identity with Mcp-Session-Id or X-Atax-Client-Id.',
  '2. Inspect the Working Brain catalogue for this session via atax_module_visions operation atax_session_brain_options (or atax_visual_brain_working_list where exposed).',
  '3. Prefer reusing the most relevant existing Working Brain from the catalogue.',
  '4. Bind the chosen Working Brain to this session via atax_module_visions operation atax_session_brain_select; if none is suitable, use its create input to create and bind one atomically.',
  '5. The server durably binds and propagates the selected Working Brain ID to brain-scoped operations. Do not pass a conflicting ID; any explicit ID must match the session binding.',
  '6. Selection does not hydrate Brain contents. Retrieve additional context only through the returned action reference and atax_context_get.',
]);

export class WorkingBrainScopeError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'WorkingBrainScopeError';
    this.code = code;
    this.status = code === WORKING_BRAIN_NOT_FOUND ? 404 : code === WORKING_BRAIN_SCOPE_MISMATCH ? 409 : 400;
    this.details = details;
  }

  toStructuredError() {
    return {
      error: {
        code: this.code,
        message: this.message,
        ...this.details,
      },
    };
  }
}

export function normalizeWorkingBrainId(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (trimmed.length > 160) {
    throw new WorkingBrainScopeError(
      WORKING_BRAIN_SELECTION_REQUIRED,
      'Working Brain identifier exceeds maximum length of 160 characters.',
    );
  }
  return trimmed;
}

/**
 * Extract an explicit Working Brain identifier from tool arguments or API payloads.
 * Checks canonical keys: workingBrainId, working_brain_id, working_brain.
 */
export function extractExplicitWorkingBrainId(args = {}) {
  if (!args || typeof args !== 'object') return null;
  const candidates = [
    args.workingBrainId,
    args.working_brain_id,
    args.working_brain,
  ];
  const present = [];
  for (const raw of candidates) {
    const normalized = normalizeWorkingBrainId(raw);
    if (normalized) present.push(normalized);
  }
  if (present.length === 0) return null;
  const first = present[0];
  for (let i = 1; i < present.length; i += 1) {
    if (present[i] !== first) {
      throw new WorkingBrainScopeError(
        WORKING_BRAIN_SCOPE_MISMATCH,
        `Conflicting Working Brain identifiers provided: "${first}" vs "${present[i]}".`,
        { providedIds: present },
      );
    }
  }
  return first;
}

export function formatWorkingBrainCatalogueSummary(workingBrains = []) {
  return (Array.isArray(workingBrains) ? workingBrains : []).map((wb) => ({
    id: wb.id,
    name: wb.name,
    description: wb.description || '',
    scopeKey: wb.scopeKey || null,
    tags: Array.isArray(wb.tags) ? wb.tags : [],
    mountedBrainsCount: Array.isArray(wb.mounts) ? wb.mounts.length : 0,
    updatedAt: wb.updatedAt || null,
  }));
}

function matchWorkingBrainInCatalogue(ref, catalogue) {
  const clean = String(ref || '').trim();
  if (!clean) return null;
  const lower = clean.toLowerCase();
  return (
    catalogue.find((w) => w.id === clean || w.scopeKey === clean) ||
    catalogue.find((w) => String(w.name || '').trim().toLowerCase() === lower) ||
    null
  );
}

/**
 * Resolve and validate an explicit Working Brain against the live catalogue.
 *
 * Never falls back to a global active Working Brain or the first catalogue entry.
 *
 * @param {object} args - Tool arguments or API payload containing workingBrainId / working_brain_id / working_brain
 * @param {object} options
 * @param {() => Array<object>} options.listWorkingBrains - Returns all persisted Working Brains
 * @param {(id: string) => object|null} [options.getWorkingBrainById] - Optional full record resolver by ID
 * @param {string|null} [options.sessionWorkingBrainId] - Optional client-isolated session binding ID (never global)
 * @param {string} [options.operation] - Tool or API name for clearer diagnostics
 */
export function resolveExplicitWorkingBrain(args = {}, options = {}) {
  const {
    listWorkingBrains,
    getWorkingBrainById = null,
    sessionWorkingBrainId = null,
    operation = 'brain-scoped operation',
  } = options;

  if (typeof listWorkingBrains !== 'function') {
    throw new Error('resolveExplicitWorkingBrain requires a listWorkingBrains function.');
  }

  const explicitRef = extractExplicitWorkingBrainId(args);
  const sessionRef = normalizeWorkingBrainId(sessionWorkingBrainId);
  const catalogue = listWorkingBrains() || [];

  if (!explicitRef && !sessionRef) {
    throw new WorkingBrainScopeError(
      WORKING_BRAIN_SELECTION_REQUIRED,
      `Explicit workingBrainId is required for ${operation}. Working Brains are independent peers with no global active fallback. Retrieve the Working Brain catalogue, select or create a Working Brain, and supply its workingBrainId.`,
      {
        operation,
        availableWorkingBrains: formatWorkingBrainCatalogueSummary(catalogue),
        protocol: WORKING_BRAIN_SELECTION_PROTOCOL,
      },
    );
  }

  const resolvedFromExplicit = explicitRef ? matchWorkingBrainInCatalogue(explicitRef, catalogue) : null;
  if (explicitRef && !resolvedFromExplicit) {
    throw new WorkingBrainScopeError(
      WORKING_BRAIN_NOT_FOUND,
      `Working Brain "${explicitRef}" was not found or is inaccessible for ${operation}. Fail closed without fallback.`,
      {
        operation,
        requestedWorkingBrainId: explicitRef,
        availableWorkingBrains: formatWorkingBrainCatalogueSummary(catalogue),
      },
    );
  }

  const resolvedFromSession = sessionRef ? matchWorkingBrainInCatalogue(sessionRef, catalogue) : null;
  if (sessionRef && !resolvedFromSession) {
    throw new WorkingBrainScopeError(
      WORKING_BRAIN_NOT_FOUND,
      `Session-bound Working Brain "${sessionRef}" was not found or is inaccessible for ${operation}. Re-select a valid Working Brain.`,
      {
        operation,
        requestedWorkingBrainId: sessionRef,
        availableWorkingBrains: formatWorkingBrainCatalogueSummary(catalogue),
      },
    );
  }

  if (resolvedFromExplicit && resolvedFromSession && resolvedFromExplicit.id !== resolvedFromSession.id) {
    throw new WorkingBrainScopeError(
      WORKING_BRAIN_SCOPE_MISMATCH,
      `Requested Working Brain "${resolvedFromExplicit.id}" conflicts with client session binding "${resolvedFromSession.id}".`,
      {
        operation,
        requestedWorkingBrainId: resolvedFromExplicit.id,
        sessionWorkingBrainId: resolvedFromSession.id,
      },
    );
  }

  const matched = resolvedFromExplicit || resolvedFromSession;
  const fullRecord = typeof getWorkingBrainById === 'function' ? getWorkingBrainById(matched.id) : matched;
  if (!fullRecord) {
    throw new WorkingBrainScopeError(
      WORKING_BRAIN_NOT_FOUND,
      `Working Brain "${matched.id}" could not be loaded for ${operation}.`,
      { operation, requestedWorkingBrainId: matched.id },
    );
  }

  return {
    workingBrainId: fullRecord.id,
    workingBrain: fullRecord,
    scopeKey: fullRecord.scopeKey,
    source: resolvedFromExplicit ? 'explicit_argument' : 'client_session_binding',
  };
}
