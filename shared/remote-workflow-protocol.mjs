/**
 * Canonical ATAX Remote Workflow & Capability Protocol.
 *
 * Shared contract between:
 *   - Central ATAX / Cloudflare MCP (thin authenticated orchestration layer)
 *   - Techne Workflow Engine (`remote_workflow` first-class node)
 *   - Remote Workers (macOS, Linux, Android, iOS local workflow runtimes)
 *   - Techne Workflow Editor UI (dynamic discovery; zero hardcoded machines/workflows)
 *
 * Transport invariant:
 *   Uses the EXISTING ATAX Remote worker registration/heartbeat metadata and
 *   `/api/local-workers/dispatches/*` transport — zero competing RPC endpoints.
 *
 * Security invariants:
 *   - ATAX Vault (`atax-vault-sole-provider-v1`) remains the sole provider of
 *     external cloud-provider credentials.
 *   - Remote-local Vault stores only machine-specific local app sessions.
 *   - No plaintext secrets may appear in workflow inputs, outputs, logs, or history.
 *   - Pinned `workerId` execution NEVER silently falls back to another machine.
 */

export const REMOTE_WORKFLOW_PROTOCOL_VERSION = 'atax-remote-workflow-v1';
export const REMOTE_WORKFLOW_NODE_KIND = 'remote_workflow';

export const REMOTE_WORKFLOW_OPERATIONS = Object.freeze([
  'discover_remotes',
  'discover_capabilities',
  'discover_workflows',
  'get_workflow_schema',
  'execute_workflow',
  'execute_global_workflow',
  'automation_execute',
  'prepare_session',
  'launch_application',
  'inspect_run',
  'cancel_run',
  'admin_snapshot',
]);

/**
 * Canonical dispatch operation strings carried inside `envelope.inputs.value.operation`
 * over the existing `/api/local-workers/dispatches/*` transport.
 */
export const REMOTE_DISPATCH_OPS = Object.freeze({
  CAPABILITIES_LIST: 'remote.capabilities.list',
  WORKFLOWS_LIST: 'remote.workflows.list',
  WORKFLOWS_GET: 'remote.workflows.get',
  WORKFLOWS_SAVE: 'remote.workflows.save',
  WORKFLOWS_EXECUTE: 'remote.workflows.execute',
  WORKFLOWS_GLOBAL_SYNC_AND_EXECUTE: 'remote.workflows.global.sync_and_execute',
  WORKFLOWS_HISTORY: 'remote.workflows.history',
  AUTOMATION_EXECUTE: 'remote.automation.execute',
  SESSION_STATE: 'remote.session.state',
  SESSION_PREPARE: 'remote.session.prepare',
  LAUNCH_APPLICATION: 'remote.app.launch_application',
  ADMIN_SNAPSHOT: 'remote.admin.snapshot',
});

export const REMOTE_WORKFLOW_ERROR_CODES = Object.freeze([
  'REMOTE_UNAVAILABLE',
  'REMOTE_DISCONNECTED',
  'REMOTE_UNAUTHORIZED',
  'REMOTE_WORKFLOW_NOT_FOUND',
  'REMOTE_EXECUTION_TIMEOUT',
  'REMOTE_CANCELLED',
  'REMOTE_INVALID_INPUT',
  'REMOTE_DRIVER_UNAVAILABLE',
  'REMOTE_SESSION_LOCKED',
  'REMOTE_UNLOCK_UNAUTHORIZED',
  'STALE_WORKFLOW_REVISION',
  'PERMISSION_DENIED',
  'RECURSION_BLOCKED',
  'REMOTE_EXECUTION_FAILED',
]);

const SENSITIVE_KEY_RE = /(password|passwd|secret|token|api[_-]?key|cookie|session[_-]?key|credential|authorization|private[_-]?key)/i;
const SENSITIVE_VALUE_RE = /\b(gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9_-]{20,}|AKIA[0-9A-Z]{16}|xox[baprs]-[A-Za-z0-9-]{10,})\b/g;

function isPlainObject(v) {
  return Boolean(v && typeof v === 'object' && !Array.isArray(v));
}

/**
 * Recursively redact secret keys and known cloud-provider credential shapes
 * from workflow inputs, outputs, error messages, and provenance summaries.
 */
export function redactRemoteSecrets(value, extraSecrets = []) {
  const needles = extraSecrets
    .map((s) => String(s || ''))
    .filter((s) => s.length >= 4)
    .sort((a, b) => b.length - a.length);

  const scrubString = (str) => {
    let out = str.replace(SENSITIVE_VALUE_RE, '[REDACTED]');
    for (const needle of needles) {
      if (out.includes(needle)) out = out.split(needle).join('[REDACTED]');
    }
    return out;
  };

  const walk = (node, keyHint = '') => {
    if (node == null) return node;
    if (typeof node === 'string') {
      if (SENSITIVE_KEY_RE.test(keyHint) && node.length > 0) return '[REDACTED]';
      return scrubString(node);
    }
    if (Array.isArray(node)) return node.map((item) => walk(item, keyHint));
    if (isPlainObject(node)) {
      const out = {};
      for (const [k, v] of Object.entries(node)) {
        if (SENSITIVE_KEY_RE.test(k) && v != null && String(v).length > 0) {
          out[k] = '[REDACTED]';
        } else {
          out[k] = walk(v, k);
        }
      }
      return out;
    }
    return node;
  };

  return walk(value);
}

/**
 * Normalize a registered remote worker row into the canonical Techne descriptor
 * exposed to MCP `discover` and the Techne Workflow Editor UI.
 * Never exposes tokens, secrets, or vault contents.
 */
export function normalizeRemoteWorkerDescriptor(worker) {
  if (!worker || typeof worker !== 'object') return null;
  const workerId = String(worker.workerId || worker.worker_id || worker.id || '').trim();
  if (!workerId) return null;

  const meta = isPlainObject(worker.metadata) ? worker.metadata : {};
  const lr = isPlainObject(meta.localRuntime) ? meta.localRuntime : {};

  const osRaw = String(worker.platform || meta.platform || lr.platform || 'unknown').toLowerCase();
  const os = osRaw === 'darwin' ? 'macos' : osRaw;
  const arch = String(worker.arch || meta.arch || lr.arch || 'unknown');

  const rawStatus = String(worker.status || 'offline').toLowerCase();
  const online = Boolean(
    worker.online === true ||
    rawStatus === 'idle' ||
    rawStatus === 'busy' ||
    rawStatus === 'online' ||
    rawStatus === 'available'
  );
  const availability = String(
    worker.availabilityState ||
    worker.availability_state ||
    (online ? (rawStatus === 'busy' ? 'busy' : 'available') : 'offline')
  );

  const rawCaps = Array.isArray(lr.capabilities)
    ? lr.capabilities
    : Array.isArray(worker.capabilities)
      ? worker.capabilities.map((c) => (typeof c === 'string' ? { id: c, name: c, enabled: true } : c))
      : [];

  const capabilities = rawCaps
    .filter((c) => c && (typeof c === 'string' || typeof c === 'object'))
    .map((c) => {
      if (typeof c === 'string') {
        return { id: c, name: c, version: '1.0.0', enabled: true, healthy: true };
      }
      return {
        id: String(c.id || c.name || ''),
        name: String(c.name || c.id || ''),
        description: c.description ? String(c.description) : '',
        version: String(c.version || '1.0.0'),
        enabled: c.enabled !== false,
        healthy: c.health?.status ? c.health.status !== 'unhealthy' : c.healthy !== false,
        tags: Array.isArray(c.tags) ? c.tags.map(String) : [],
        permissions: Array.isArray(c.permissions) ? c.permissions.map(String) : [],
        inputSchema: isPlainObject(c.inputSchema) ? c.inputSchema : null,
        outputSchema: isPlainObject(c.outputSchema) ? c.outputSchema : null,
      };
    })
    .filter((c) => c.id);

  const rawWorkflows = Array.isArray(lr.workflows) ? lr.workflows : [];
  const localWorkflows = rawWorkflows
    .filter((wf) => wf && typeof wf === 'object' && (wf.id || wf.name))
    .map((wf) => ({
      id: String(wf.id || wf.name),
      name: String(wf.name || wf.id),
      description: wf.description ? String(wf.description) : '',
      sourceType: wf.sourceType === 'global' ? 'global' : 'local',
      revision: Number(wf.revision ?? wf.sourceRevision ?? 1),
      sourceId: wf.sourceId ? String(wf.sourceId) : null,
      sourceRevision: wf.sourceRevision != null ? Number(wf.sourceRevision) : null,
      tags: Array.isArray(wf.tags) ? wf.tags.map(String) : [],
      inputSchema: isPlainObject(wf.inputSchema) ? wf.inputSchema : null,
      outputSchema: isPlainObject(wf.outputSchema) ? wf.outputSchema : null,
      nodeCount: Number(wf.nodeCount ?? 0),
      readOnly: Boolean(wf.readOnly),
    }));

  const automationDriver = isPlainObject(lr.automationDriver)
    ? {
        engine: 'appium',
        driver: lr.automationDriver.driver || null,
        platform: os,
        maturity: lr.automationDriver.maturity || 'unknown',
        installed: Boolean(lr.automationDriver.installed),
        ready: Boolean(lr.automationDriver.ready),
        appiumVersion: lr.automationDriver.appiumVersion || null,
        driverVersion: lr.automationDriver.driverVersion || null,
        permissionModel: lr.automationDriver.permissionModel || null,
        reason: lr.automationDriver.reason || null,
      }
    : {
        engine: 'appium',
        driver: os === 'macos' ? 'mac2' : os === 'linux' ? 'linux' : os === 'android' ? 'uiautomator2' : os === 'ios' ? 'xcuitest' : null,
        platform: os,
        maturity: 'unreported',
        installed: false,
        ready: false,
        appiumVersion: null,
        driverVersion: null,
        permissionModel: null,
        reason: 'Remote worker has not reported localRuntime.automationDriver metadata yet.',
      };

  return {
    workerId,
    hostname: worker.hostname || meta.hostname || workerId,
    os,
    platform: osRaw,
    arch,
    status: rawStatus,
    online,
    availability,
    protocolVersion: lr.protocolVersion || REMOTE_WORKFLOW_PROTOCOL_VERSION,
    localRuntimeActive: Boolean(lr.active || lr.capabilities || lr.workflows),
    automationDriver,
    capabilities,
    localWorkflows,
    lastHeartbeatAt: worker.lastHeartbeatAt || worker.last_heartbeat_at || null,
    workspaceRoot: worker.workspaceRoot || meta.workspaceRoot || null,
  };
}

/**
 * Validate a `remote_workflow` node inside a Techne Workflow graph.
 * Enforces explicit worker selection for execution ops (no silent machine fallback).
 */
export function validateRemoteWorkflowNode(node) {
  const errors = [];
  if (!isPlainObject(node)) {
    return { valid: false, errors: ['remote_workflow node must be an object.'] };
  }
  const op = String(node.operation || node.input?.operation || '').trim().toLowerCase();
  if (!op || !REMOTE_WORKFLOW_OPERATIONS.includes(op)) {
    errors.push(
      `remote_workflow node "${node.id || '?'}" requires a valid operation (${REMOTE_WORKFLOW_OPERATIONS.join(', ')}).`
    );
    return { valid: false, errors };
  }

  const workerId = String(node.workerId || node.targetWorkerId || node.input?.workerId || '').trim();
  const needsWorker = op !== 'discover_remotes';
  if (needsWorker && !workerId) {
    errors.push(
      `remote_workflow node "${node.id || '?'}" operation "${op}" requires explicit workerId (silent cross-machine fallback is disabled).`
    );
  }

  if (op === 'execute_workflow' || op === 'get_workflow_schema') {
    const wfName = String(
      node.workflowName || node.remoteWorkflowName || node.input?.workflowName || node.input?.name || node.input?.workflowId || ''
    ).trim();
    if (!wfName) {
      errors.push(`remote_workflow node "${node.id || '?'}" operation "${op}" requires workflowName or workflowId.`);
    }
  }

  if (op === 'execute_global_workflow') {
    const srcId = String(node.sourceWorkflowId || node.workflowId || node.input?.sourceWorkflowId || node.input?.workflowId || '').trim();
    if (!srcId) {
      errors.push(`remote_workflow node "${node.id || '?'}" operation "execute_global_workflow" requires sourceWorkflowId or workflowId.`);
    }
  }

  if (op === 'automation_execute') {
    const autoReq = node.input?.request || node.input;
    if (!isPlainObject(autoReq) || !autoReq.operation) {
      errors.push(`remote_workflow node "${node.id || '?'}" operation "automation_execute" requires input.operation (or input.request.operation).`);
    }
  }

  if (op === 'launch_application') {
    const launchReq = node.input?.request || node.input || {};
    const targetApp = String(launchReq.appName || launchReq.appId || launchReq.bundleId || launchReq.url || '').trim();
    if (!targetApp) {
      errors.push(`remote_workflow node "${node.id || '?'}" operation "launch_application" requires input.appName (or appId, bundleId, or url).`);
    }
  }

  if (op === 'cancel_run') {
    const runId = String(node.input?.runId || node.input?.dispatchId || '').trim();
    if (!runId) {
      errors.push(`remote_workflow node "${node.id || '?'}" operation "cancel_run" requires input.runId or input.dispatchId.`);
    }
  }

  return { valid: errors.length === 0, errors, operation: op, workerId: workerId || null };
}

/**
 * Validate a plain inputs object against a subset of JSON Schema (used both
 * centrally before dispatch and locally on the remote worker).
 */
export function validateInputsAgainstJsonSchema(value, schema, label = 'inputs') {
  if (!isPlainObject(schema)) return { valid: true, errors: [] };
  const errors = [];
  if (schema.type === 'object' && !isPlainObject(value)) {
    return { valid: false, errors: [`${label} must be an object.`] };
  }
  if (isPlainObject(value)) {
    if (Array.isArray(schema.required)) {
      for (const reqKey of schema.required) {
        if (value[reqKey] === undefined || value[reqKey] === null || value[reqKey] === '') {
          errors.push(`${label}.${reqKey} is required.`);
        }
      }
    }
    if (isPlainObject(schema.properties)) {
      for (const [key, propSchema] of Object.entries(schema.properties)) {
        if (value[key] === undefined || !isPlainObject(propSchema)) continue;
        const v = value[key];
        const allowedTypes = Array.isArray(propSchema.type) ? propSchema.type : (propSchema.type ? [propSchema.type] : []);
        if (allowedTypes.length > 0) {
          const actual = v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v;
          const matches = allowedTypes.some((t) => t === actual || (t === 'integer' && typeof v === 'number' && Number.isInteger(v)));
          if (!matches) errors.push(`${label}.${key} must be of type ${allowedTypes.join('|')}.`);
        }
        if (typeof v === 'string' && typeof propSchema.minLength === 'number' && v.length < propSchema.minLength) {
          errors.push(`${label}.${key} must be at least ${propSchema.minLength} characters.`);
        }
      }
    }
  }
  return { valid: errors.length === 0, errors };
}
