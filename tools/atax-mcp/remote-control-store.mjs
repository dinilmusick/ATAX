/**
 * tools/atax-mcp/remote-control-store.mjs
 *
 * Durable control-plane store for ATAX Remote:
 * - Central desired Remote configuration & immutable revision history
 * - Effective Remote state, capability & permission reports
 * - Persistent application instance registry & lifecycle state
 * - Verified endpoint registry & health-aware routing selection
 * - Audit log records
 * - In-memory outbound gateway relay queue (HTTP traffic NEVER passes through Supabase)
 *
 * Zero external npm dependencies; runs identically on Cloudflare Workers and Node.js.
 */
import {
  APP_DESIRED_STATES,
  APP_INSTANCE_STATES,
  CONFIG_APPLY_STATES,
  ENDPOINT_HEALTH_STATES,
  checkEndpointPolicyAllowance,
  defaultDesiredRemoteConfig,
  isValidAppStateTransition,
  isValidWorkerId,
  selectHealthyEndpointInstance,
  validateAppDeploySpec,
  validateDesiredRemoteConfig,
  VAULT_BINDINGS_ENV_KEY,
  extractVaultBindingsFromAppRow,
  stripInternalAppEnvKeys,
  validateEndpointDeclaration,
  isAndroidAccessibilityAction,
  isAndroidCommandTerminalStatus,
  isValidAndroidCommandStatus,
  normalizeMessageContentFormat,
  validateMessageContentFormat,
  validateAndroidAutomationCommand,
} from '../../shared/atax-remote-contracts.mjs';

const MAX_APP_LOG_ENTRIES = 200;
const MAX_APP_LOG_CHARS = 4096;
export const REMOTE_MESSAGE_TTL_DAYS = 30;
export const GROUP_CHANNEL_PREFIX = 'grp_';
const REMOTE_MESSAGE_TTL_MS = REMOTE_MESSAGE_TTL_DAYS * 24 * 60 * 60 * 1000;
const MAX_REMOTE_MESSAGE_BODY_CHARS = 8000;
const ALLOWED_MESSAGE_SENDERS = new Set(['mcp_agent', 'device_user', 'owner']);

export function isGroupChannelId(channelId) {
  return typeof channelId === 'string' && channelId.startsWith(GROUP_CHANNEL_PREFIX) && isValidWorkerId(channelId);
}

const fallbackControlMemory = {
  configs: new Map(),
  revisions: new Map(), // key: `${workerId}:${revision}`
  effectiveStates: new Map(),
  appInstances: new Map(),
  endpoints: new Map(),
  auditLogs: [],
  nativeLaunchQueue: new Map(), // workerId -> array of pending launches
  androidInstallQueue: new Map(), // workerId -> array of pending APK install prompts
  selfUpdateQueue: new Map(), // workerId -> array of pending remote self-update triggers
  androidCommands: new Map(), // commandId -> row
  androidCapabilities: new Map(), // workerId -> capability row
  messages: new Map(), // workerId or grp_* -> array of 30-day rolling messages
  chatGroups: new Map(), // groupId -> chat group row
  gatewayPending: new Map(), // requestId -> { resolve, reject, timer, workerId, appId }
  lbCursors: new Map(), // appId -> integer
  listeners: new Set(),
};

function getControlMemory(env) {
  if (env && typeof env === 'object' && env.__localWorkerMemoryStore) {
    const root = env.__localWorkerMemoryStore;
    if (!root.remoteControl) {
      root.remoteControl = {
        configs: new Map(),
        revisions: new Map(),
        effectiveStates: new Map(),
        appInstances: new Map(),
        endpoints: new Map(),
        auditLogs: [],
        nativeLaunchQueue: new Map(),
        androidInstallQueue: new Map(),
        selfUpdateQueue: new Map(),
        androidCommands: new Map(),
        androidCapabilities: new Map(),
        messages: new Map(),
        chatGroups: new Map(),
        gatewayPending: new Map(),
        lbCursors: new Map(),
      };
    }
    if (!root.listeners) root.listeners = new Set();
    return { ...root.remoteControl, listeners: root.listeners };
  }
  return fallbackControlMemory;
}

function emitEvent(mem, evt) {
  if (!mem?.listeners) return;
  for (const listener of Array.from(mem.listeners)) {
    try {
      listener(evt);
    } catch {
      // ignore listener errors
    }
  }
}

function getSupabaseConfig(env) {
  if (env?.__localWorkerMemoryStore) return null;
  if (env?.__ledgerDb && typeof env.__ledgerDb.request === 'function') {
    return { db: env.__ledgerDb };
  }
  const url = String(env?.ATAX_SUPABASE_URL || env?.SUPABASE_URL || '').trim().replace(/\/+$/, '');
  const key = String(env?.ATAX_SUPABASE_SECRET_KEY || env?.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  if (!url.startsWith('https://') || key.length < 20) return null;
  return { url, key };
}

async function sbRequest(cfg, fetcher, path, options = {}) {
  if (cfg.db) {
    return cfg.db.request(path, {
      method: options.method || 'GET',
      ...(options.prefer ? { headers: { prefer: options.prefer } } : {}),
      ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
    });
  }
  const res = await fetcher(`${cfg.url}/rest/v1/${path}`, {
    method: options.method || 'GET',
    headers: {
      apikey: cfg.key,
      authorization: `Bearer ${cfg.key}`,
      'content-type': 'application/json',
      accept: 'application/json',
      ...(options.prefer ? { prefer: options.prefer } : {}),
    },
    ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
    signal: AbortSignal.timeout(15_000),
  });
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  if (!res.ok) {
    throw Object.assign(new Error(`Remote control store request failed (HTTP ${res.status})`), {
      status: res.status,
      detail: typeof data === 'object' ? data?.message : String(data || '').slice(0, 200),
    });
  }
  return data;
}

function nowIso() {
  return new Date().toISOString();
}

function randomId(prefix) {
  const bytes = new Uint8Array(6);
  if (globalThis.crypto?.getRandomValues) {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  }
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${prefix}_${hex}`;
}

const MESSAGE_DELIVERY_ORDER = Object.freeze(['queued', 'dispatched', 'received', 'displayed', 'read']);

function normalizeDeliveryStatus(raw, fallback = 'queued') {
  const val = String(raw || '').trim().toLowerCase();
  if (val === 'delivered') return 'received';
  return MESSAGE_DELIVERY_ORDER.includes(val) ? val : fallback;
}

function normalizeRemoteMessageRow(row) {
  if (!row) return null;
  const metadata = row.metadata && typeof row.metadata === 'object' ? row.metadata : {};
  const contentFormat = normalizeMessageContentFormat(row.content_format || row.contentFormat, metadata);
  const channelId = row.worker_id || row.workerId;
  const deliveryStatus = normalizeDeliveryStatus(
    row.delivery_status || row.deliveryStatus || metadata.deliveryStatus,
    'queued'
  );
  const deliveredAt = row.delivered_at || row.deliveredAt || metadata.deliveredAt || null;
  const ackAt = row.ack_at || row.ackAt || metadata.ackAt || null;
  const workerSessionId = row.worker_session_id || row.workerSessionId || metadata.workerSessionId || null;
  const attempt = Math.max(1, Math.floor(Number(row.delivery_attempt ?? row.attempt ?? metadata.attempt ?? 1) || 1));
  return {
    id: row.id,
    messageId: row.id,
    workerId: channelId,
    channelId,
    workerSessionId,
    isGroup: isGroupChannelId(channelId),
    senderType: row.sender_type || row.senderType || 'mcp_agent',
    senderLabel: row.sender_label || row.senderLabel || '',
    body: row.body || '',
    contentFormat,
    deliveryStatus,
    deliveredAt,
    ackAt,
    attempt,
    metadata: { ...metadata, contentFormat, deliveryStatus, ...(deliveredAt ? { deliveredAt } : {}), ...(ackAt ? { ackAt } : {}), ...(workerSessionId ? { workerSessionId } : {}), attempt },
    createdAt: row.created_at || row.createdAt || null,
    expiresAt: row.expires_at || row.expiresAt || null,
  };
}

function normalizeMemberWorkerIds(input) {
  if (!Array.isArray(input)) return [];
  const out = [];
  const seen = new Set();
  for (const raw of input) {
    const clean = String(raw || '').trim();
    if (!clean || seen.has(clean) || !isValidWorkerId(clean) || isGroupChannelId(clean)) continue;
    seen.add(clean);
    out.push(clean);
    if (out.length >= 100) break;
  }
  return out;
}

function normalizeChatGroupRow(row) {
  if (!row) return null;
  return {
    groupId: row.group_id || row.groupId,
    name: String(row.name || '').trim(),
    description: String(row.description || ''),
    topic: String(row.topic || ''),
    memberWorkerIds: normalizeMemberWorkerIds(row.member_worker_ids || row.memberWorkerIds || []),
    createdBy: String(row.created_by || row.createdBy || 'owner'),
    metadata: row.metadata && typeof row.metadata === 'object' && !Array.isArray(row.metadata) ? row.metadata : {},
    createdAt: row.created_at || row.createdAt || null,
    updatedAt: row.updated_at || row.updatedAt || null,
  };
}

function normalizeAndroidCommandRow(row) {
  if (!row) return null;
  return {
    commandId: row.command_id || row.commandId,
    workerId: row.worker_id || row.workerId,
    action: row.action,
    args: row.args && typeof row.args === 'object' ? row.args : {},
    status: row.status || 'queued',
    requestedBy: row.requested_by || row.requestedBy || 'atax',
    idempotencyKey: row.idempotency_key ?? row.idempotencyKey ?? null,
    timeoutMs: Number(row.timeout_ms ?? row.timeoutMs ?? 15000),
    requiresConfirmation: Boolean(row.requires_confirmation ?? row.requiresConfirmation),
    result: row.result ?? null,
    errorCode: row.error_code ?? row.errorCode ?? null,
    errorMessage: row.error_message ?? row.errorMessage ?? null,
    createdAt: row.created_at || row.createdAt || null,
    expiresAt: row.expires_at || row.expiresAt || null,
    dispatchedAt: row.dispatched_at ?? row.dispatchedAt ?? null,
    startedAt: row.started_at ?? row.startedAt ?? null,
    completedAt: row.completed_at ?? row.completedAt ?? null,
    retentionExpiresAt: row.retention_expires_at ?? row.retentionExpiresAt ?? null,
  };
}

function normalizeAndroidCapabilitiesRow(row, fallbackWorkerId = null) {
  if (!row) {
    return {
      workerId: fallbackWorkerId,
      accessibilityEnabled: false,
      accessibilityServiceRunning: false,
      foregroundActive: false,
      activeCommandId: null,
      activeAction: null,
      installedAppCount: 0,
      supportedActions: [],
      messageFormats: ['plain_text', 'markdown', 'html'],
      androidSdk: null,
      deviceModel: null,
      revokedAt: null,
      reportedAt: null,
      updatedAt: null,
    };
  }
  return {
    workerId: row.worker_id || row.workerId || fallbackWorkerId,
    accessibilityEnabled: Boolean(row.accessibility_enabled ?? row.accessibilityEnabled),
    accessibilityServiceRunning: Boolean(row.accessibility_service_running ?? row.accessibilityServiceRunning),
    foregroundActive: Boolean(row.foreground_active ?? row.foregroundActive),
    activeCommandId: row.active_command_id ?? row.activeCommandId ?? null,
    activeAction: row.active_action ?? row.activeAction ?? null,
    installedAppCount: Math.max(0, Number(row.installed_app_count ?? row.installedAppCount ?? 0) || 0),
    supportedActions: Array.isArray(row.supported_actions ?? row.supportedActions)
      ? (row.supported_actions ?? row.supportedActions)
      : [],
    messageFormats: Array.isArray(row.message_formats ?? row.messageFormats)
      ? (row.message_formats ?? row.messageFormats)
      : ['plain_text', 'markdown', 'html'],
    androidSdk: row.android_sdk ?? row.androidSdk ?? null,
    deviceModel: row.device_model ?? row.deviceModel ?? null,
    revokedAt: row.revoked_at ?? row.revokedAt ?? null,
    reportedAt: row.reported_at ?? row.reportedAt ?? null,
    updatedAt: row.updated_at ?? row.updatedAt ?? null,
  };
}

function validateHttpsApkUrl(rawUrl) {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed || trimmed.length > 2048) {
    throw Object.assign(new Error('apkUrl must be a valid HTTPS URL (max 2048 chars)'), { status: 400 });
  }
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw Object.assign(new Error('apkUrl is not a valid URL'), { status: 400 });
  }
  if (parsed.protocol !== 'https:') {
    throw Object.assign(new Error('apkUrl must use HTTPS'), { status: 400 });
  }
  const host = parsed.hostname.toLowerCase();
  if (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '::1' ||
    host.endsWith('.local') ||
    /^10\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
    /^169\.254\./.test(host)
  ) {
    throw Object.assign(new Error('apkUrl cannot target loopback or private network addresses'), { status: 400 });
  }
  return parsed.toString();
}

export function createRemoteControlStore(env = {}, fetcher = fetch) {
  const cfg = getSupabaseConfig(env);
  const mem = getControlMemory(env);

  async function recordAudit({ workerId = null, actor = 'atax', action, targetType = 'remote', targetId = null, revision = null, outcome = 'ok', details = {} }) {
    const entry = {
      audit_id: randomId('raud'),
      worker_id: workerId ? String(workerId).slice(0, 80) : null,
      actor: String(actor || 'atax').slice(0, 120),
      action: String(action || 'unknown').slice(0, 80),
      target_type: String(targetType || 'remote').slice(0, 40),
      target_id: targetId ? String(targetId).slice(0, 120) : null,
      revision: Number.isInteger(revision) ? revision : null,
      outcome: String(outcome || 'ok').slice(0, 40),
      details: details && typeof details === 'object' ? details : {},
      created_at: nowIso(),
    };
    if (!cfg) {
      mem.auditLogs.push(entry);
      if (mem.auditLogs.length > 500) mem.auditLogs.splice(0, mem.auditLogs.length - 500);
      return entry;
    }
    await sbRequest(cfg, fetcher, 'atax_remote_audit_logs', {
      method: 'POST',
      body: entry,
    }).catch(() => {});
    return entry;
  }

  return {
    backend: cfg ? 'supabase' : 'memory',

    recordAudit,

    async listAuditLogs({ workerId = null, limit = 50 } = {}) {
      const cap = Math.max(1, Math.min(200, Number(limit) || 50));
      if (!cfg) {
        return mem.auditLogs
          .filter((a) => !workerId || a.worker_id === workerId)
          .slice(-cap)
          .reverse();
      }
      const filter = workerId ? `worker_id=eq.${encodeURIComponent(workerId)}&` : '';
      const rows = await sbRequest(cfg, fetcher, `atax_remote_audit_logs?${filter}order=created_at.desc&limit=${cap}`);
      return Array.isArray(rows) ? rows : [];
    },

    // -------------------------------------------------------------------------
    // Desired & Effective Remote Configuration
    // -------------------------------------------------------------------------

    async getDesiredConfig(workerId) {
      if (!isValidWorkerId(workerId)) {
        throw Object.assign(new Error('Invalid workerId'), { status: 400 });
      }
      if (!cfg) {
        const existing = mem.configs.get(workerId);
        if (!existing) {
          return {
            worker_id: workerId,
            revision: 0,
            schema_version: 1,
            access_mode: 'restricted_application',
            desired_config: defaultDesiredRemoteConfig(workerId, { revision: 1 }),
            is_default: true,
          };
        }
        return { ...existing, is_default: false };
      }
      const rows = await sbRequest(
        cfg,
        fetcher,
        `atax_remote_configs?worker_id=eq.${encodeURIComponent(workerId)}&limit=1`
      );
      if (!Array.isArray(rows) || rows.length === 0) {
        return {
          worker_id: workerId,
          revision: 0,
          schema_version: 1,
          access_mode: 'restricted_application',
          desired_config: defaultDesiredRemoteConfig(workerId, { revision: 1 }),
          is_default: true,
        };
      }
      return { ...rows[0], is_default: false };
    },

    async updateDesiredConfig(workerId, patch, { actor = 'atax', idempotencyKey = null, rollbackOfRevision = null } = {}) {
      if (!isValidWorkerId(workerId)) {
        throw Object.assign(new Error('Invalid workerId'), { status: 400 });
      }
      const cleanIdem = idempotencyKey ? String(idempotencyKey).trim().slice(0, 120) : null;

      // Idempotency check: if same workerId + idempotencyKey already committed, return it
      if (cleanIdem) {
        if (!cfg) {
          for (const rev of mem.revisions.values()) {
            if (rev.worker_id === workerId && rev.idempotency_key === cleanIdem) {
              const current = mem.configs.get(workerId);
              return { config: current, revisionRecord: rev, idempotentReplay: true };
            }
          }
        } else {
          const existing = await sbRequest(
            cfg,
            fetcher,
            `atax_remote_config_revisions?worker_id=eq.${encodeURIComponent(workerId)}&idempotency_key=eq.${encodeURIComponent(cleanIdem)}&limit=1`
          ).catch(() => []);
          if (Array.isArray(existing) && existing.length > 0) {
            const current = await this.getDesiredConfig(workerId);
            return { config: current, revisionRecord: existing[0], idempotentReplay: true };
          }
        }
      }

      const current = await this.getDesiredConfig(workerId);
      const nextRevision = (Number(current.revision) || 0) + 1;
      const base = current.desired_config || defaultDesiredRemoteConfig(workerId);
      const mergedInput = {
        ...base,
        ...patch,
        appHostingPolicy: {
          ...(base.appHostingPolicy || {}),
          ...(patch?.appHostingPolicy && typeof patch.appHostingPolicy === 'object' ? patch.appHostingPolicy : {}),
        },
        nativeAppPolicy: {
          ...(base.nativeAppPolicy || {}),
          ...(patch?.nativeAppPolicy && typeof patch.nativeAppPolicy === 'object' ? patch.nativeAppPolicy : {}),
        },
        endpointExposurePolicy: {
          ...(base.endpointExposurePolicy || {}),
          ...(patch?.endpointExposurePolicy && typeof patch.endpointExposurePolicy === 'object' ? patch.endpointExposurePolicy : {}),
        },
        privilegedHelperPolicy: {
          ...(base.privilegedHelperPolicy || {}),
          ...(patch?.privilegedHelperPolicy && typeof patch.privilegedHelperPolicy === 'object' ? patch.privilegedHelperPolicy : {}),
        },
        computeJobsPolicy: {
          ...(base.computeJobsPolicy || {}),
          ...(patch?.computeJobsPolicy && typeof patch.computeJobsPolicy === 'object' ? patch.computeJobsPolicy : {}),
        },
        localMcpPolicy: {
          ...(base.localMcpPolicy || {}),
          ...(patch?.localMcpPolicy && typeof patch.localMcpPolicy === 'object' ? patch.localMcpPolicy : {}),
        },
        workerId,
        revision: nextRevision,
        rollbackOfRevision: rollbackOfRevision ?? null,
      };

      const validated = validateDesiredRemoteConfig(mergedInput, workerId);
      if (!validated.valid) {
        throw Object.assign(new Error(`Invalid remote configuration: ${validated.errors.join('; ')}`), {
          status: 400,
          validationErrors: validated.errors,
        });
      }

      const ts = nowIso();
      const configRow = {
        worker_id: workerId,
        schema_version: validated.config.schemaVersion,
        revision: nextRevision,
        access_mode: validated.config.accessMode,
        desired_config: validated.config,
        idempotency_key: cleanIdem,
        updated_by: String(actor || 'atax').slice(0, 120),
        created_at: current.created_at || ts,
        updated_at: ts,
      };
      const revisionRow = {
        id: randomId('rcfg'),
        worker_id: workerId,
        revision: nextRevision,
        schema_version: validated.config.schemaVersion,
        access_mode: validated.config.accessMode,
        config_snapshot: validated.config,
        status: 'pending',
        apply_error: null,
        rollback_of_revision: rollbackOfRevision ?? null,
        idempotency_key: cleanIdem,
        created_by: String(actor || 'atax').slice(0, 120),
        created_at: ts,
        applied_at: null,
      };

      if (!cfg) {
        mem.configs.set(workerId, configRow);
        mem.revisions.set(`${workerId}:${nextRevision}`, revisionRow);
        emitEvent(mem, {
          table: 'atax_remote_configs',
          eventType: 'UPSERT',
          record: configRow,
          commitTimestamp: ts,
        });
      } else {
        await sbRequest(cfg, fetcher, 'atax_remote_configs?on_conflict=worker_id', {
          method: 'POST',
          prefer: 'resolution=merge-duplicates,return=representation',
          body: configRow,
        });
        await sbRequest(cfg, fetcher, 'atax_remote_config_revisions', {
          method: 'POST',
          prefer: 'return=representation',
          body: revisionRow,
        });
      }

      await recordAudit({
        workerId,
        actor,
        action: rollbackOfRevision ? 'remote_config_rollback' : 'remote_config_update',
        targetType: 'remote_config',
        targetId: workerId,
        revision: nextRevision,
        outcome: 'pending_apply',
        details: {
          accessMode: validated.config.accessMode,
          rollbackOfRevision: rollbackOfRevision ?? null,
        },
      });

      return { config: configRow, revisionRecord: revisionRow, idempotentReplay: false };
    },

    async listConfigRevisions(workerId, limit = 25) {
      if (!isValidWorkerId(workerId)) {
        throw Object.assign(new Error('Invalid workerId'), { status: 400 });
      }
      const cap = Math.max(1, Math.min(100, Number(limit) || 25));
      if (!cfg) {
        return Array.from(mem.revisions.values())
          .filter((r) => r.worker_id === workerId)
          .sort((a, b) => b.revision - a.revision)
          .slice(0, cap);
      }
      const rows = await sbRequest(
        cfg,
        fetcher,
        `atax_remote_config_revisions?worker_id=eq.${encodeURIComponent(workerId)}&order=revision.desc&limit=${cap}`
      );
      return Array.isArray(rows) ? rows : [];
    },

    async rollbackDesiredConfig(workerId, targetRevision, { actor = 'atax', idempotencyKey = null } = {}) {
      const revNum = Number(targetRevision);
      if (!Number.isInteger(revNum) || revNum < 1) {
        throw Object.assign(new Error('targetRevision must be a positive integer'), { status: 400 });
      }
      let target = null;
      if (!cfg) {
        target = mem.revisions.get(`${workerId}:${revNum}`) || null;
      } else {
        const rows = await sbRequest(
          cfg,
          fetcher,
          `atax_remote_config_revisions?worker_id=eq.${encodeURIComponent(workerId)}&revision=eq.${revNum}&limit=1`
        );
        target = Array.isArray(rows) && rows.length > 0 ? rows[0] : null;
      }
      if (!target || !target.config_snapshot) {
        throw Object.assign(new Error(`Revision ${revNum} not found for remote "${workerId}"`), { status: 404 });
      }
      return this.updateDesiredConfig(workerId, target.config_snapshot, {
        actor,
        idempotencyKey,
        rollbackOfRevision: revNum,
      });
    },

    async reportEffectiveState(workerId, report) {
      if (!isValidWorkerId(workerId)) {
        throw Object.assign(new Error('Invalid workerId'), { status: 400 });
      }
      const applyStatus = CONFIG_APPLY_STATES.includes(report?.applyStatus) ? report.applyStatus : 'applied';
      const ts = nowIso();
      const desiredRevision = Math.max(0, Number(report?.desiredRevision || 0) || 0);
      const appliedRevision = Math.max(0, Number(report?.appliedRevision || 0) || 0);
      const lastKnownGoodRevision = Math.max(0, Number(report?.lastKnownGoodRevision || appliedRevision || 0) || 0);
      const applyError = report?.applyError ? String(report.applyError).slice(0, 1000) : null;

      const row = {
        worker_id: workerId,
        desired_revision: desiredRevision,
        applied_revision: appliedRevision,
        last_known_good_revision: lastKnownGoodRevision,
        apply_status: applyStatus,
        apply_error: applyError,
        effective_config: report?.effectiveConfig && typeof report.effectiveConfig === 'object' ? report.effectiveConfig : {},
        machine_capabilities: report?.machineCapabilities && typeof report.machineCapabilities === 'object' ? report.machineCapabilities : {},
        permission_report: report?.permissionReport && typeof report.permissionReport === 'object' ? report.permissionReport : {},
        helper_status: report?.helperStatus && typeof report.helperStatus === 'object' ? report.helperStatus : {},
        reported_at: ts,
        updated_at: ts,
      };

      if (!cfg) {
        mem.effectiveStates.set(workerId, row);
        if (desiredRevision > 0) {
          const revRec = mem.revisions.get(`${workerId}:${desiredRevision}`);
          if (revRec) {
            revRec.status = applyStatus;
            revRec.apply_error = applyError;
            if (applyStatus === 'applied') revRec.applied_at = ts;
            mem.revisions.set(`${workerId}:${desiredRevision}`, revRec);
          }
        }
      } else {
        await sbRequest(cfg, fetcher, 'atax_remote_effective_states?on_conflict=worker_id', {
          method: 'POST',
          prefer: 'resolution=merge-duplicates,return=representation',
          body: row,
        });
        if (desiredRevision > 0) {
          await sbRequest(
            cfg,
            fetcher,
            `atax_remote_config_revisions?worker_id=eq.${encodeURIComponent(workerId)}&revision=eq.${desiredRevision}`,
            {
              method: 'PATCH',
              body: {
                status: applyStatus,
                apply_error: applyError,
                ...(applyStatus === 'applied' ? { applied_at: ts } : {}),
              },
            }
          ).catch(() => {});
        }
      }

      await recordAudit({
        workerId,
        actor: `remote:${workerId}`,
        action: 'remote_effective_state_report',
        targetType: 'remote_config',
        targetId: workerId,
        revision: desiredRevision || appliedRevision || null,
        outcome: applyStatus,
        details: { appliedRevision, lastKnownGoodRevision, applyError },
      });

      return row;
    },

    async getEffectiveState(workerId) {
      if (!isValidWorkerId(workerId)) {
        throw Object.assign(new Error('Invalid workerId'), { status: 400 });
      }
      if (!cfg) {
        return mem.effectiveStates.get(workerId) || null;
      }
      const rows = await sbRequest(
        cfg,
        fetcher,
        `atax_remote_effective_states?worker_id=eq.${encodeURIComponent(workerId)}&limit=1`
      );
      return Array.isArray(rows) && rows.length > 0 ? rows[0] : null;
    },

    // -------------------------------------------------------------------------
    // Persistent Application Instances
    // -------------------------------------------------------------------------

    async deployAppInstance(input, { actor = 'atax' } = {}) {
      const validated = validateAppDeploySpec(input);
      if (!validated.valid) {
        throw Object.assign(new Error(`Invalid app deploy spec: ${validated.errors.join('; ')}`), {
          status: 400,
          validationErrors: validated.errors,
        });
      }
      const spec = validated.spec;

      // Check existing instance for (appId, workerId) if instanceId provided or reuse matching
      let existing = null;
      if (input.instanceId) {
        existing = await this.getAppInstance(String(input.instanceId));
        if (existing && existing.worker_id !== spec.workerId) {
          throw Object.assign(new Error('Cannot redeploy an app instance onto a different workerId'), { status: 403 });
        }
      }

      const ts = nowIso();
      const instanceId = existing ? existing.instance_id : randomId('rapp');
      const deployRevision = existing ? (Number(existing.deploy_revision) || 1) + 1 : 1;

      const row = {
        instance_id: instanceId,
        app_id: spec.appId,
        worker_id: spec.workerId,
        repo_url: spec.repoUrl,
        repo_name: spec.repoName,
        ref: spec.ref,
        install_cmd: spec.installCmd,
        build_cmd: spec.buildCmd,
        start_cmd: spec.startCmd,
        working_subdir: spec.workingSubdir,
        port: spec.port,
        health_path: spec.healthPath,
        env: spec.vaultBindings && spec.vaultBindings.length > 0
          ? { ...spec.env, [VAULT_BINDINGS_ENV_KEY]: spec.vaultBindings }
          : spec.env,
        declared_endpoints: spec.declaredEndpoints,
        desired_state: spec.desiredState,
        state: existing ? existing.state : 'provisioning',
        pid: existing ? existing.pid : null,
        restart_count: existing ? existing.restart_count : 0,
        last_exit_code: existing ? existing.last_exit_code : null,
        last_error: null,
        health_status: existing ? existing.health_status : 'unknown',
        last_health_check_at: existing ? existing.last_health_check_at : null,
        recent_logs: existing ? existing.recent_logs : [],
        deploy_revision: deployRevision,
        created_by: existing ? existing.created_by : String(actor || 'atax').slice(0, 120),
        created_at: existing ? existing.created_at : ts,
        updated_at: ts,
      };

      if (!cfg) {
        mem.appInstances.set(instanceId, row);
        emitEvent(mem, {
          table: 'atax_remote_app_instances',
          eventType: existing ? 'UPDATE' : 'INSERT',
          record: row,
          commitTimestamp: ts,
        });
      } else {
        await sbRequest(cfg, fetcher, 'atax_remote_app_instances?on_conflict=instance_id', {
          method: 'POST',
          prefer: 'resolution=merge-duplicates,return=representation',
          body: row,
        });
      }

      await recordAudit({
        workerId: spec.workerId,
        actor,
        action: existing ? 'remote_app_redeploy' : 'remote_app_deploy',
        targetType: 'app_instance',
        targetId: instanceId,
        revision: deployRevision,
        outcome: 'queued',
        details: {
          appId: spec.appId,
          ref: spec.ref,
          port: spec.port,
          vaultBindingCount: Array.isArray(spec.vaultBindings) ? spec.vaultBindings.length : 0,
        },
      });

      return {
        ...row,
        env: stripInternalAppEnvKeys(row.env),
        vault_bindings: extractVaultBindingsFromAppRow(row),
      };
    },

    async getAppInstance(instanceId) {
      if (!instanceId) return null;
      let raw = null;
      if (!cfg) {
        raw = mem.appInstances.get(instanceId) || null;
      } else {
        const rows = await sbRequest(
          cfg,
          fetcher,
          `atax_remote_app_instances?instance_id=eq.${encodeURIComponent(instanceId)}&limit=1`
        );
        raw = Array.isArray(rows) && rows.length > 0 ? rows[0] : null;
      }
      if (!raw) return null;
      return {
        ...raw,
        env: stripInternalAppEnvKeys(raw.env),
        vault_bindings: extractVaultBindingsFromAppRow(raw),
      };
    },

    async listAppInstances({ workerId = null, appId = null, includeRemoved = false } = {}) {
      let list = [];
      if (!cfg) {
        list = Array.from(mem.appInstances.values()).filter((inst) => {
          if (workerId && inst.worker_id !== workerId) return false;
          if (appId && inst.app_id !== appId) return false;
          if (!includeRemoved && inst.desired_state === 'removed' && inst.state === 'stopped') return false;
          return true;
        });
      } else {
        const filters = [];
        if (workerId) filters.push(`worker_id=eq.${encodeURIComponent(workerId)}`);
        if (appId) filters.push(`app_id=eq.${encodeURIComponent(appId)}`);
        const q = filters.length > 0 ? `${filters.join('&')}&` : '';
        const rows = await sbRequest(cfg, fetcher, `atax_remote_app_instances?${q}order=updated_at.desc&limit=200`);
        list = Array.isArray(rows) ? rows : [];
        if (!includeRemoved) {
          list = list.filter((i) => !(i.desired_state === 'removed' && i.state === 'stopped'));
        }
      }
      return list.map((raw) => ({
        ...raw,
        env: stripInternalAppEnvKeys(raw.env),
        vault_bindings: extractVaultBindingsFromAppRow(raw),
      }));
    },

    async setAppLifecycleAction(instanceId, action, { actor = 'atax' } = {}) {
      const existing = await this.getAppInstance(instanceId);
      if (!existing) throw Object.assign(new Error('App instance not found'), { status: 404 });

      const ts = nowIso();
      let desiredState = existing.desired_state;
      let deployRevision = Number(existing.deploy_revision) || 1;

      if (action === 'start') {
        desiredState = 'running';
      } else if (action === 'stop') {
        desiredState = 'stopped';
      } else if (action === 'restart' || action === 'redeploy') {
        desiredState = 'running';
        deployRevision += 1;
      } else if (action === 'remove') {
        desiredState = 'removed';
      } else {
        throw Object.assign(new Error(`Unsupported lifecycle action "${action}"`), { status: 400 });
      }

      if (!APP_DESIRED_STATES.includes(desiredState)) {
        throw Object.assign(new Error('Invalid desired state'), { status: 400 });
      }

      const patch = { desired_state: desiredState, deploy_revision: deployRevision, updated_at: ts };
      let updated = { ...existing, ...patch };

      if (!cfg) {
        mem.appInstances.set(instanceId, updated);
        emitEvent(mem, {
          table: 'atax_remote_app_instances',
          eventType: 'UPDATE',
          record: updated,
          commitTimestamp: ts,
        });
      } else {
        const rows = await sbRequest(
          cfg,
          fetcher,
          `atax_remote_app_instances?instance_id=eq.${encodeURIComponent(instanceId)}`,
          { method: 'PATCH', prefer: 'return=representation', body: patch }
        );
        if (Array.isArray(rows) && rows[0]) updated = rows[0];
      }

      // Immediately mark endpoints stopped when stopping or removing an instance
      if (desiredState === 'stopped' || desiredState === 'removed') {
        await this.markInstanceEndpointsStopped(existing.worker_id, instanceId).catch(() => {});
      }

      await recordAudit({
        workerId: existing.worker_id,
        actor,
        action: `remote_app_${action}`,
        targetType: 'app_instance',
        targetId: instanceId,
        revision: deployRevision,
        outcome: 'requested',
        details: { desiredState },
      });

      return updated;
    },

    async reportAppInstanceState(workerId, instanceId, report) {
      const existing = await this.getAppInstance(instanceId);
      if (!existing) throw Object.assign(new Error('App instance not found'), { status: 404 });
      if (existing.worker_id !== workerId) {
        throw Object.assign(new Error('Cross-worker app state mutation denied'), { status: 403 });
      }

      const nextState = report?.state && APP_INSTANCE_STATES.includes(report.state)
        ? report.state
        : existing.state;
      if (!isValidAppStateTransition(existing.state, nextState)) {
        throw Object.assign(
          new Error(`Invalid app state transition from "${existing.state}" to "${nextState}"`),
          { status: 409 }
        );
      }

      const ts = nowIso();
      let logs = Array.isArray(existing.recent_logs) ? [...existing.recent_logs] : [];
      if (Array.isArray(report?.appendLogs)) {
        for (const entry of report.appendLogs) {
          logs.push({
            ts: entry?.ts || ts,
            stream: entry?.stream === 'stderr' ? 'stderr' : 'stdout',
            text: String(entry?.text || '').slice(0, MAX_APP_LOG_CHARS),
          });
        }
        if (logs.length > MAX_APP_LOG_ENTRIES) {
          logs = logs.slice(-MAX_APP_LOG_ENTRIES);
        }
      }

      const healthStatus = report?.healthStatus && ENDPOINT_HEALTH_STATES.includes(report.healthStatus)
        ? report.healthStatus
        : nextState === 'stopped'
          ? 'stopped'
          : nextState === 'failed'
            ? 'unhealthy'
            : existing.health_status;

      const patch = {
        state: nextState,
        pid: report?.pid !== undefined ? (report.pid === null ? null : Number(report.pid)) : existing.pid,
        restart_count: report?.restartCount !== undefined ? Math.max(0, Number(report.restartCount) || 0) : existing.restart_count,
        last_exit_code: report?.lastExitCode !== undefined ? report.lastExitCode : existing.last_exit_code,
        last_error: report?.lastError !== undefined ? (report.lastError ? String(report.lastError).slice(0, 1000) : null) : existing.last_error,
        health_status: healthStatus,
        last_health_check_at: report?.healthChecked ? ts : existing.last_health_check_at,
        recent_logs: logs,
        updated_at: ts,
      };

      const updated = { ...existing, ...patch };
      if (!cfg) {
        mem.appInstances.set(instanceId, updated);
      } else {
        await sbRequest(
          cfg,
          fetcher,
          `atax_remote_app_instances?instance_id=eq.${encodeURIComponent(instanceId)}`,
          { method: 'PATCH', body: patch }
        );
      }

      // If instance stopped or failed, immediately remove its endpoints from healthy routing
      if (nextState === 'stopped' || nextState === 'failed') {
        await this.markInstanceEndpointsStopped(workerId, instanceId, nextState === 'failed' ? 'unhealthy' : 'stopped').catch(() => {});
      }

      return updated;
    },

    // -------------------------------------------------------------------------
    // Endpoint Registry & Health-Aware Routing
    // -------------------------------------------------------------------------

    async registerEndpoint(workerId, payload) {
      if (!isValidWorkerId(workerId)) {
        throw Object.assign(new Error('Invalid workerId'), { status: 400 });
      }
      const instanceId = String(payload?.instanceId || payload?.instance_id || '').trim();
      const instance = await this.getAppInstance(instanceId);
      if (!instance) {
        throw Object.assign(new Error('Endpoint registration requires an existing app instance'), { status: 404 });
      }
      // Anti-spoofing: bind endpoint strictly to the owning workerId and appId
      if (instance.worker_id !== workerId) {
        throw Object.assign(new Error('Endpoint spoofing rejected: workerId does not own instanceId'), { status: 403 });
      }
      if (payload?.appId && payload.appId !== instance.app_id) {
        throw Object.assign(new Error('Endpoint spoofing rejected: appId mismatch for instanceId'), { status: 403 });
      }

      const checked = validateEndpointDeclaration(payload, instance.port);
      if (!checked.valid) {
        throw Object.assign(new Error(`Invalid endpoint declaration: ${checked.errors.join('; ')}`), { status: 400 });
      }

      // Enforce effective endpoint exposure policy
      const desired = await this.getDesiredConfig(workerId);
      const effectiveState = await this.getEffectiveState(workerId);
      const policy = effectiveState?.effective_config?.endpointExposurePolicy ||
        desired?.desired_config?.endpointExposurePolicy;
      const allowance = checkEndpointPolicyAllowance(checked.endpoint, policy);
      if (!allowance.allowed) {
        throw Object.assign(new Error(allowance.reason), { status: 403 });
      }

      const verified = Boolean(payload.verified);
      const healthStatus = verified && ENDPOINT_HEALTH_STATES.includes(payload.healthStatus)
        ? payload.healthStatus
        : verified
          ? 'healthy'
          : 'unhealthy';
      const ts = nowIso();
      const endpointId = `rep_${instanceId}_${checked.endpoint.name}`.slice(0, 120);

      const row = {
        endpoint_id: endpointId,
        app_id: instance.app_id,
        instance_id: instanceId,
        worker_id: workerId,
        name: checked.endpoint.name,
        protocol: checked.endpoint.protocol,
        local_host: checked.endpoint.localHost,
        local_port: checked.endpoint.localPort,
        base_path: checked.endpoint.basePath,
        health_path: checked.endpoint.healthPath,
        discovery_method: checked.endpoint.discoveryMethod,
        exposure_mode: policy?.authMode || 'atax_authenticated',
        verified,
        health_status: healthStatus,
        last_verified_at: verified ? ts : null,
        last_error: payload.lastError ? String(payload.lastError).slice(0, 500) : null,
        metadata: (() => {
          const baseMeta = payload.metadata && typeof payload.metadata === 'object' ? { ...payload.metadata } : {};
          const declaredMatch = Array.isArray(instance.declared_endpoints)
            ? instance.declared_endpoints.find(
                (d) => d && ((d.name && d.name === checked.endpoint.name) || (d.basePath && d.basePath === checked.endpoint.basePath))
              )
            : null;
          const declaredPrefixes = Array.isArray(declaredMatch?.publicPathPrefixes)
            ? declaredMatch.publicPathPrefixes
            : Array.isArray(declaredMatch?.public_path_prefixes)
              ? declaredMatch.public_path_prefixes
              : [];
          const resolvedPrefixes =
            checked.endpoint.publicPathPrefixes.length > 0
              ? checked.endpoint.publicPathPrefixes
              : declaredPrefixes;
          if (resolvedPrefixes.length > 0) {
            baseMeta.publicPathPrefixes = resolvedPrefixes;
          }
          return baseMeta;
        })(),
        created_at: ts,
        updated_at: ts,
      };

      if (!cfg) {
        mem.endpoints.set(endpointId, row);
        emitEvent(mem, { table: 'atax_remote_endpoints', eventType: 'UPSERT', record: row, commitTimestamp: ts });
      } else {
        await sbRequest(cfg, fetcher, 'atax_remote_endpoints?on_conflict=endpoint_id', {
          method: 'POST',
          prefer: 'resolution=merge-duplicates,return=representation',
          body: row,
        });
      }

      await recordAudit({
        workerId,
        actor: `remote:${workerId}`,
        action: 'remote_endpoint_register',
        targetType: 'endpoint',
        targetId: endpointId,
        outcome: verified ? 'verified' : 'unverified',
        details: { appId: instance.app_id, localPort: row.local_port, basePath: row.base_path },
      });

      return row;
    },

    async updateEndpointHealth(workerId, endpointId, patch) {
      let existing = null;
      if (!cfg) {
        existing = mem.endpoints.get(endpointId) || null;
      } else {
        const rows = await sbRequest(cfg, fetcher, `atax_remote_endpoints?endpoint_id=eq.${encodeURIComponent(endpointId)}&limit=1`);
        existing = Array.isArray(rows) && rows.length > 0 ? rows[0] : null;
      }
      if (!existing) throw Object.assign(new Error('Endpoint not found'), { status: 404 });
      if (existing.worker_id !== workerId) {
        throw Object.assign(new Error('Cross-worker endpoint health update denied'), { status: 403 });
      }

      const ts = nowIso();
      const healthStatus = ENDPOINT_HEALTH_STATES.includes(patch?.healthStatus)
        ? patch.healthStatus
        : existing.health_status;
      const update = {
        health_status: healthStatus,
        verified: patch?.verified !== undefined ? Boolean(patch.verified) : existing.verified,
        last_verified_at: healthStatus === 'healthy' ? ts : existing.last_verified_at,
        last_error: patch?.lastError !== undefined ? (patch.lastError ? String(patch.lastError).slice(0, 500) : null) : existing.last_error,
        updated_at: ts,
      };
      const updated = { ...existing, ...update };
      if (!cfg) {
        mem.endpoints.set(endpointId, updated);
      } else {
        await sbRequest(cfg, fetcher, `atax_remote_endpoints?endpoint_id=eq.${encodeURIComponent(endpointId)}`, {
          method: 'PATCH',
          body: update,
        });
      }
      return updated;
    },

    async markInstanceEndpointsStopped(workerId, instanceId, status = 'stopped') {
      const ts = nowIso();
      if (!cfg) {
        for (const [id, ep] of mem.endpoints.entries()) {
          if (ep.instance_id === instanceId && ep.worker_id === workerId) {
            mem.endpoints.set(id, { ...ep, health_status: status, updated_at: ts });
          }
        }
        return { ok: true };
      }
      await sbRequest(
        cfg,
        fetcher,
        `atax_remote_endpoints?instance_id=eq.${encodeURIComponent(instanceId)}&worker_id=eq.${encodeURIComponent(workerId)}`,
        { method: 'PATCH', body: { health_status: status, updated_at: ts } }
      );
      return { ok: true };
    },

    async listEndpoints({ workerId = null, appId = null, instanceId = null, healthyOnly = false } = {}) {
      let list = [];
      if (!cfg) {
        list = Array.from(mem.endpoints.values());
      } else {
        const filters = [];
        if (workerId) filters.push(`worker_id=eq.${encodeURIComponent(workerId)}`);
        if (appId) filters.push(`app_id=eq.${encodeURIComponent(appId)}`);
        if (instanceId) filters.push(`instance_id=eq.${encodeURIComponent(instanceId)}`);
        const q = filters.length > 0 ? `${filters.join('&')}&` : '';
        const rows = await sbRequest(cfg, fetcher, `atax_remote_endpoints?${q}order=updated_at.desc&limit=200`);
        list = Array.isArray(rows) ? rows : [];
      }
      return list.filter((ep) => {
        if (workerId && ep.worker_id !== workerId) return false;
        if (appId && ep.app_id !== appId) return false;
        if (instanceId && ep.instance_id !== instanceId) return false;
        if (healthyOnly && (!ep.verified || ep.health_status !== 'healthy')) return false;
        return true;
      });
    },

    async selectRoutableEndpoint(appId, onlineWorkerIds) {
      const endpoints = await this.listEndpoints({ appId, healthyOnly: true });
      const cursor = mem.lbCursors.get(appId) || 0;
      const result = selectHealthyEndpointInstance(endpoints, onlineWorkerIds, cursor);
      mem.lbCursors.set(appId, result.nextCursor);
      return result;
    },

    // -------------------------------------------------------------------------
    // Native macOS Application Launch Dispatch
    // -------------------------------------------------------------------------

    async queueNativeAppLaunch(workerId, launchReq, { actor = 'atax' } = {}) {
      if (!isValidWorkerId(workerId)) {
        throw Object.assign(new Error('Invalid workerId'), { status: 400 });
      }
      const effectiveState = await this.getEffectiveState(workerId);
      const nativePolicy = effectiveState?.effective_config?.nativeAppPolicy;
      if (!nativePolicy?.enabled) {
        throw Object.assign(
          new Error('Native macOS application launching is not enabled in this Remote effective policy'),
          { status: 403 }
        );
      }
      const allowlist = Array.isArray(nativePolicy.allowlist) ? nativePolicy.allowlist : [];
      const matched = allowlist.find(
        (item) =>
          (launchReq.appId && item.appId === launchReq.appId) ||
          (launchReq.bundleId && item.bundleId === launchReq.bundleId)
      );
      if (!matched) {
        throw Object.assign(
          new Error(`Native app "${launchReq.appId || launchReq.bundleId}" is not in the Remote effective allowlist`),
          { status: 403 }
        );
      }

      const command = {
        launchId: randomId('napp'),
        workerId,
        appId: matched.appId,
        name: matched.name,
        bundleId: matched.bundleId,
        path: matched.path,
        requireCodeSign: matched.requireCodeSign,
        teamId: matched.teamId,
        args: Array.isArray(launchReq.args) ? launchReq.args.slice(0, 16).map(String) : [],
        requestedBy: actor,
        createdAt: nowIso(),
      };

      const queue = mem.nativeLaunchQueue.get(workerId) || [];
      queue.push(command);
      mem.nativeLaunchQueue.set(workerId, queue.slice(-20));

      emitEvent(mem, {
        table: 'atax_remote_native_launch',
        eventType: 'INSERT',
        record: command,
        commitTimestamp: command.createdAt,
      });

      if (cfg && env?.__ledgerDb && typeof env.__ledgerDb.broadcastRealtime === 'function') {
        await env.__ledgerDb.broadcastRealtime('public', 'atax_remote_native_launch', command).catch(() => {});
      }

      await recordAudit({
        workerId,
        actor,
        action: 'remote_native_app_launch',
        targetType: 'native_app',
        targetId: matched.appId,
        outcome: 'dispatched',
        details: { bundleId: matched.bundleId, launchId: command.launchId },
      });

      return command;
    },

    async recordNativeAppLaunchResult(workerId, launchId, result = {}, { actor = 'worker' } = {}) {
      if (!isValidWorkerId(workerId)) {
        throw Object.assign(new Error('Invalid workerId'), { status: 400 });
      }
      const cleanLaunchId = String(launchId || '').trim().slice(0, 120);
      if (!cleanLaunchId) {
        throw Object.assign(new Error('launchId is required'), { status: 400 });
      }
      if (!mem.nativeLaunchResults) {
        mem.nativeLaunchResults = new Map();
      }
      const statusRaw = result?.status ? String(result.status).trim().slice(0, 40) : '';
      const ok =
        result?.ok !== undefined
          ? Boolean(result.ok)
          : !['failed', 'error', 'rejected', 'denied'].includes(statusRaw.toLowerCase());
      const entry = {
        launchId: cleanLaunchId,
        workerId,
        appId: result?.appId ? String(result.appId).trim().slice(0, 120) : null,
        bundleId: result?.bundleId ? String(result.bundleId).trim().slice(0, 160) : null,
        name: result?.name ? String(result.name).trim().slice(0, 160) : null,
        status: statusRaw || (ok ? 'launched' : 'failed'),
        ok,
        pid: typeof result?.pid === 'number' && Number.isFinite(result.pid) ? result.pid : null,
        exitCode: typeof result?.exitCode === 'number' && Number.isFinite(result.exitCode) ? result.exitCode : null,
        error: result?.error ? String(result.error).slice(0, 500) : null,
        reportedAt: result?.reportedAt ? String(result.reportedAt).slice(0, 64) : nowIso(),
      };
      const existing = (mem.nativeLaunchResults.get(workerId) || []).filter((r) => r?.launchId !== cleanLaunchId);
      existing.push(entry);
      mem.nativeLaunchResults.set(workerId, existing.slice(-30));

      emitEvent(mem, {
        table: 'atax_remote_native_launch_result',
        eventType: 'INSERT',
        record: entry,
        commitTimestamp: entry.reportedAt,
      });

      await recordAudit({
        workerId,
        actor,
        action: 'remote_native_app_launch_result',
        targetType: 'native_app',
        targetId: entry.appId || cleanLaunchId,
        outcome: entry.ok ? 'succeeded' : 'failed',
        details: {
          launchId: cleanLaunchId,
          bundleId: entry.bundleId,
          status: entry.status,
          error: entry.error,
        },
      });

      return entry;
    },

    async listNativeAppLaunchResults(workerId, { limit = 20 } = {}) {
      if (!isValidWorkerId(workerId)) {
        throw Object.assign(new Error('Invalid workerId'), { status: 400 });
      }
      const cap = Math.max(1, Math.min(50, Number(limit) || 20));
      const list = mem.nativeLaunchResults?.get(workerId) || [];
      return list.slice(-cap);
    },

    // -------------------------------------------------------------------------
    // Android APK App Installation Dispatch (user confirms via Android OS prompt)
    // -------------------------------------------------------------------------

    async queueAndroidAppInstall(workerId, installReq, { actor = 'atax' } = {}) {
      if (!isValidWorkerId(workerId)) {
        throw Object.assign(new Error('Invalid workerId'), { status: 400 });
      }
      const apkUrl = validateHttpsApkUrl(installReq?.apkUrl);
      const appName = String(installReq?.appName || '').trim().slice(0, 120);
      if (!appName) {
        throw Object.assign(new Error('appName is required'), { status: 400 });
      }
      const packageName = installReq?.packageName ? String(installReq.packageName).trim().slice(0, 160) : null;
      const versionName = installReq?.versionName ? String(installReq.versionName).trim().slice(0, 64) : null;
      const notes = installReq?.notes ? String(installReq.notes).trim().slice(0, 500) : null;
      let sha256 = null;
      if (installReq?.sha256 !== undefined && installReq?.sha256 !== null && String(installReq.sha256).trim() !== '') {
        const cleanHash = String(installReq.sha256).trim().toLowerCase();
        if (!/^[a-f0-9]{64}$/.test(cleanHash)) {
          throw Object.assign(new Error('sha256 must be a 64-character lowercase hex digest'), { status: 400 });
        }
        sha256 = cleanHash;
      }

      const command = {
        installId: randomId('apk'),
        workerId,
        appName,
        apkUrl,
        packageName,
        versionName,
        sha256,
        notes,
        requestedBy: actor,
        createdAt: nowIso(),
      };

      const queue = mem.androidInstallQueue.get(workerId) || [];
      queue.push(command);
      mem.androidInstallQueue.set(workerId, queue.slice(-20));

      emitEvent(mem, {
        table: 'atax_remote_android_app_install',
        eventType: 'INSERT',
        record: command,
        commitTimestamp: command.createdAt,
      });

      if (cfg && env?.__ledgerDb && typeof env.__ledgerDb.broadcastRealtime === 'function') {
        await env.__ledgerDb.broadcastRealtime('public', 'atax_remote_android_app_install', command).catch(() => {});
      }

      await recordAudit({
        workerId,
        actor,
        action: 'remote_android_app_install',
        targetType: 'android_apk',
        targetId: packageName || appName,
        outcome: 'dispatched',
        details: { installId: command.installId, apkUrl, versionName, hasSha256: Boolean(sha256) },
      });

      return command;
    },

    // -------------------------------------------------------------------------
    // Remote Worker Self-Update Dispatch (Linux, macOS, Android, iOS)
    // -------------------------------------------------------------------------

    async queueSelfUpdate(workerId, updateReq = {}, { actor = 'atax' } = {}) {
      if (!isValidWorkerId(workerId)) {
        throw Object.assign(new Error('Invalid workerId'), { status: 400 });
      }
      const force = Boolean(updateReq?.force);
      let manifestUrl = null;
      if (updateReq?.manifestUrl !== undefined && updateReq?.manifestUrl !== null && String(updateReq.manifestUrl).trim() !== '') {
        const rawUrl = String(updateReq.manifestUrl).trim().slice(0, 2048);
        if (!rawUrl.startsWith('https://')) {
          throw Object.assign(new Error('manifestUrl must be an HTTPS URL'), { status: 400 });
        }
        manifestUrl = rawUrl;
      }
      const targetVersion = updateReq?.targetVersion ? String(updateReq.targetVersion).trim().slice(0, 64) : null;
      const reason = updateReq?.reason ? String(updateReq.reason).trim().slice(0, 300) : null;

      const command = {
        triggerId: randomId('upd'),
        workerId,
        force,
        manifestUrl,
        targetVersion,
        reason,
        requestedBy: actor,
        createdAt: nowIso(),
      };

      const queue = mem.selfUpdateQueue.get(workerId) || [];
      queue.push(command);
      mem.selfUpdateQueue.set(workerId, queue.slice(-10));

      emitEvent(mem, {
        table: 'atax_remote_self_update',
        eventType: 'INSERT',
        record: command,
        commitTimestamp: command.createdAt,
      });

      if (cfg && env?.__ledgerDb && typeof env.__ledgerDb.broadcastRealtime === 'function') {
        await env.__ledgerDb.broadcastRealtime('public', 'atax_remote_self_update', command).catch(() => {});
      }

      await recordAudit({
        workerId,
        actor,
        action: 'remote_self_update',
        targetType: 'worker_runtime',
        targetId: workerId,
        outcome: 'dispatched',
        details: { triggerId: command.triggerId, force, manifestUrl, targetVersion, reason },
      });

      return command;
    },

    async consumePendingSelfUpdates(workerId) {
      if (!isValidWorkerId(workerId)) return [];
      const queue = mem.selfUpdateQueue.get(workerId) || [];
      if (queue.length > 0) {
        mem.selfUpdateQueue.delete(workerId);
      }
      return queue;
    },

    // -------------------------------------------------------------------------
    // Unified 30-Day Two-Way Message Board (macOS + Android + ATAX MCP)
    // -------------------------------------------------------------------------

    async postMessage(workerId, { senderType = 'mcp_agent', senderLabel = '', body = '', contentFormat = undefined, metadata = {}, nowMs = Date.now() } = {}) {
      if (!isValidWorkerId(workerId)) {
        throw Object.assign(new Error('Invalid workerId'), { status: 400 });
      }
      const cleanSenderType = String(senderType || 'mcp_agent').trim();
      if (!ALLOWED_MESSAGE_SENDERS.has(cleanSenderType)) {
        throw Object.assign(new Error('senderType must be mcp_agent, device_user, or owner'), { status: 400 });
      }
      const cleanBody = String(body || '').trim();
      if (!cleanBody || cleanBody.length > MAX_REMOTE_MESSAGE_BODY_CHARS) {
        throw Object.assign(
          new Error(`Message body must be between 1 and ${MAX_REMOTE_MESSAGE_BODY_CHARS} characters`),
          { status: 400 }
        );
      }
      const cleanLabel = String(senderLabel || (cleanSenderType === 'device_user' ? workerId : 'ATAX')).trim().slice(0, 120);
      const rawMetadata = metadata && typeof metadata === 'object' && !Array.isArray(metadata) ? { ...metadata } : {};
      const formatCheck = validateMessageContentFormat(contentFormat ?? rawMetadata.contentFormat ?? rawMetadata.content_format);
      if (!formatCheck.valid) {
        throw Object.assign(new Error(formatCheck.error), { status: 400 });
      }
      const safeMetadata = { ...rawMetadata, contentFormat: formatCheck.contentFormat };
      const createdAt = new Date(nowMs).toISOString();
      const expiresAt = new Date(nowMs + REMOTE_MESSAGE_TTL_MS).toISOString();

      const initialDeliveryStatus = cleanSenderType === 'device_user' ? 'received' : 'queued';
      const row = {
        id: randomId('msg'),
        worker_id: workerId,
        worker_session_id: safeMetadata.workerSessionId ? String(safeMetadata.workerSessionId).slice(0, 128) : null,
        sender_type: cleanSenderType,
        sender_label: cleanLabel,
        body: cleanBody,
        delivery_status: initialDeliveryStatus,
        delivered_at: cleanSenderType === 'device_user' ? createdAt : null,
        ack_at: cleanSenderType === 'device_user' ? createdAt : null,
        delivery_attempt: 1,
        metadata: {
          ...safeMetadata,
          deliveryStatus: initialDeliveryStatus,
          attempt: 1,
        },
        created_at: createdAt,
        expires_at: expiresAt,
      };

      if (!cfg) {
        const existing = (mem.messages.get(workerId) || []).filter(
          (m) => !m.expires_at || Date.parse(m.expires_at) > nowMs
        );
        existing.push(row);
        mem.messages.set(workerId, existing.slice(-500));
        emitEvent(mem, {
          table: 'atax_remote_messages',
          eventType: 'INSERT',
          record: row,
          commitTimestamp: createdAt,
        });
        return normalizeRemoteMessageRow(row);
      }

      // Opportunistically prune expired messages (>30 days) for this worker
      await sbRequest(
        cfg,
        fetcher,
        `atax_remote_messages?worker_id=eq.${encodeURIComponent(workerId)}&expires_at=lte.${encodeURIComponent(createdAt)}`,
        { method: 'DELETE' }
      ).catch(() => {});

      const inserted = await sbRequest(cfg, fetcher, 'atax_remote_messages', {
        method: 'POST',
        prefer: 'return=representation',
        body: row,
      });
      const saved = Array.isArray(inserted) ? inserted[0] || row : inserted || row;
      return normalizeRemoteMessageRow(saved);
    },

    async listMessages(workerId, { limit = 100, since = null, nowMs = Date.now() } = {}) {
      if (!isValidWorkerId(workerId)) {
        throw Object.assign(new Error('Invalid workerId'), { status: 400 });
      }
      const cap = Math.max(1, Math.min(200, Number(limit) || 100));
      const nowIsoStr = new Date(nowMs).toISOString();
      const sinceMs = since ? Date.parse(String(since)) : NaN;

      if (!cfg) {
        const active = (mem.messages.get(workerId) || []).filter(
          (m) => !m.expires_at || Date.parse(m.expires_at) > nowMs
        );
        mem.messages.set(workerId, active);
        const filtered = Number.isFinite(sinceMs)
          ? active.filter((m) => Date.parse(m.created_at) > sinceMs)
          : active;
        return filtered
          .slice(-cap)
          .map(normalizeRemoteMessageRow);
      }

      // Prune expired rows (>30 days) non-blockingly
      await sbRequest(
        cfg,
        fetcher,
        `atax_remote_messages?worker_id=eq.${encodeURIComponent(workerId)}&expires_at=lte.${encodeURIComponent(nowIsoStr)}`,
        { method: 'DELETE' }
      ).catch(() => {});

      let query = `atax_remote_messages?worker_id=eq.${encodeURIComponent(workerId)}&expires_at=gt.${encodeURIComponent(nowIsoStr)}&order=created_at.desc&limit=${cap}`;
      if (Number.isFinite(sinceMs)) {
        query += `&created_at=gt.${encodeURIComponent(new Date(sinceMs).toISOString())}`;
      }
      const rows = await sbRequest(cfg, fetcher, query);
      const list = Array.isArray(rows) ? rows : [];
      // Return in chronological order (oldest -> newest) for natural chat display
      return list.reverse().map(normalizeRemoteMessageRow);
    },

    async ackMessageDelivery(workerId, messageId, { status = 'received', workerSessionId = null, attempt = 1, nowMs = Date.now() } = {}) {
      if (!isValidWorkerId(workerId)) {
        throw Object.assign(new Error('Invalid workerId'), { status: 400 });
      }
      const cleanMsgId = String(messageId || '').trim();
      if (!cleanMsgId) {
        throw Object.assign(new Error('messageId is required'), { status: 400 });
      }
      const nextStatus = normalizeDeliveryStatus(status, 'received');
      const ts = new Date(nowMs).toISOString();
      const nextAttempt = Math.max(1, Math.floor(Number(attempt) || 1));
      const cleanSession = workerSessionId ? String(workerSessionId).trim().slice(0, 128) : null;

      const advanceStatus = (currentStatus) => {
        const curIdx = MESSAGE_DELIVERY_ORDER.indexOf(normalizeDeliveryStatus(currentStatus, 'queued'));
        const nextIdx = MESSAGE_DELIVERY_ORDER.indexOf(nextStatus);
        return nextIdx >= curIdx ? nextStatus : MESSAGE_DELIVERY_ORDER[curIdx];
      };

      if (!cfg) {
        const list = mem.messages.get(workerId) || [];
        const hit = list.find((m) => m.id === cleanMsgId);
        if (!hit) throw Object.assign(new Error('Message not found'), { status: 404 });
        const finalStatus = advanceStatus(hit.delivery_status || hit.metadata?.deliveryStatus);
        hit.delivery_status = finalStatus;
        if (cleanSession) hit.worker_session_id = cleanSession;
        hit.delivery_attempt = Math.max(Number(hit.delivery_attempt || 1), nextAttempt);
        if (['received', 'displayed', 'read'].includes(finalStatus)) {
          hit.delivered_at = hit.delivered_at || ts;
          hit.ack_at = ts;
        }
        hit.metadata = {
          ...(hit.metadata && typeof hit.metadata === 'object' ? hit.metadata : {}),
          deliveryStatus: finalStatus,
          ...(hit.delivered_at ? { deliveredAt: hit.delivered_at } : {}),
          ...(hit.ack_at ? { ackAt: hit.ack_at } : {}),
          ...(hit.worker_session_id ? { workerSessionId: hit.worker_session_id } : {}),
          attempt: hit.delivery_attempt,
        };
        emitEvent(mem, {
          table: 'atax_remote_messages',
          eventType: 'UPDATE',
          record: hit,
          commitTimestamp: ts,
        });
        return normalizeRemoteMessageRow(hit);
      }

      const rows = await sbRequest(
        cfg,
        fetcher,
        `atax_remote_messages?id=eq.${encodeURIComponent(cleanMsgId)}&worker_id=eq.${encodeURIComponent(workerId)}&limit=1`
      );
      const hit = Array.isArray(rows) && rows.length > 0 ? rows[0] : null;
      if (!hit) throw Object.assign(new Error('Message not found'), { status: 404 });
      const finalStatus = advanceStatus(hit.delivery_status || hit.metadata?.deliveryStatus);
      const deliveredAt = ['received', 'displayed', 'read'].includes(finalStatus) ? (hit.delivered_at || ts) : hit.delivered_at;
      const ackAt = ['received', 'displayed', 'read'].includes(finalStatus) ? ts : hit.ack_at;
      const finalAttempt = Math.max(Number(hit.delivery_attempt || 1), nextAttempt);
      const finalSession = cleanSession || hit.worker_session_id || null;
      const nextMeta = {
        ...(hit.metadata && typeof hit.metadata === 'object' ? hit.metadata : {}),
        deliveryStatus: finalStatus,
        ...(deliveredAt ? { deliveredAt } : {}),
        ...(ackAt ? { ackAt } : {}),
        ...(finalSession ? { workerSessionId: finalSession } : {}),
        attempt: finalAttempt,
      };
      const updated = await sbRequest(
        cfg,
        fetcher,
        `atax_remote_messages?id=eq.${encodeURIComponent(cleanMsgId)}&worker_id=eq.${encodeURIComponent(workerId)}`,
        {
          method: 'PATCH',
          prefer: 'return=representation',
          body: {
            delivery_status: finalStatus,
            delivered_at: deliveredAt,
            ack_at: ackAt,
            worker_session_id: finalSession,
            delivery_attempt: finalAttempt,
            metadata: nextMeta,
          },
        }
      );
      const saved = Array.isArray(updated) && updated.length > 0 ? updated[0] : { ...hit, delivery_status: finalStatus, delivered_at: deliveredAt, ack_at: ackAt, worker_session_id: finalSession, delivery_attempt: finalAttempt, metadata: nextMeta };
      return normalizeRemoteMessageRow(saved);
    },

    async voteOnMessagePoll(
      workerId,
      messageId,
      { pollId, optionId, voterId, voterLabel = '', nowMs = Date.now() } = {}
    ) {
      if (!isValidWorkerId(workerId)) {
        throw Object.assign(new Error('Invalid workerId'), { status: 400 });
      }
      const cleanMessageId = String(messageId || '').trim();
      const cleanPollId = String(pollId || '').trim();
      const cleanOptionId = String(optionId || '').trim();
      const cleanVoterId = String(voterId || '').trim().slice(0, 120);
      const cleanVoterLabel = String(voterLabel || cleanVoterId).trim().slice(0, 120);
      if (!cleanMessageId || !cleanPollId || !cleanOptionId || !cleanVoterId) {
        throw Object.assign(
          new Error('messageId, pollId, optionId, and voterId are required'),
          { status: 400 }
        );
      }

      const applyVoteToMetadata = (rawMetadata) => {
        const meta =
          rawMetadata && typeof rawMetadata === 'object' && !Array.isArray(rawMetadata)
            ? JSON.parse(JSON.stringify(rawMetadata))
            : {};
        const polls = Array.isArray(meta.polls) ? meta.polls : [];
        const poll = polls.find((p) => p && String(p.id) === cleanPollId);
        if (!poll || !Array.isArray(poll.options)) {
          throw Object.assign(new Error(`Poll "${cleanPollId}" not found on message`), { status: 404 });
        }
        const targetOption = poll.options.find((opt) => opt && String(opt.id) === cleanOptionId);
        if (!targetOption) {
          throw Object.assign(new Error(`Option "${cleanOptionId}" not found in poll`), { status: 404 });
        }

        const allowMultiple = Boolean(poll.allowMultiple);
        const alreadyVoted = Array.isArray(targetOption.votes)
          ? targetOption.votes.some((v) => String(v?.voterId || v) === cleanVoterId)
          : false;

        for (const opt of poll.options) {
          const votes = Array.isArray(opt.votes) ? opt.votes : [];
          if (String(opt.id) === cleanOptionId) {
            if (alreadyVoted) {
              opt.votes = votes.filter((v) => String(v?.voterId || v) !== cleanVoterId);
            } else {
              opt.votes = [
                ...votes.filter((v) => String(v?.voterId || v) !== cleanVoterId),
                { voterId: cleanVoterId, voterLabel: cleanVoterLabel, votedAt: new Date(nowMs).toISOString() },
              ];
            }
          } else if (!allowMultiple && !alreadyVoted) {
            opt.votes = votes.filter((v) => String(v?.voterId || v) !== cleanVoterId);
          } else {
            opt.votes = votes;
          }
        }
        meta.polls = polls;
        return meta;
      };

      if (!cfg) {
        const list = mem.messages.get(workerId) || [];
        const idx = list.findIndex((m) => m.id === cleanMessageId);
        if (idx === -1) {
          throw Object.assign(new Error('Message not found'), { status: 404 });
        }
        const updatedRow = {
          ...list[idx],
          metadata: applyVoteToMetadata(list[idx].metadata),
        };
        list[idx] = updatedRow;
        mem.messages.set(workerId, list);
        emitEvent(mem, {
          table: 'atax_remote_messages',
          eventType: 'UPDATE',
          record: updatedRow,
          commitTimestamp: new Date(nowMs).toISOString(),
        });
        return normalizeRemoteMessageRow(updatedRow);
      }

      const existingRows = await sbRequest(
        cfg,
        fetcher,
        `atax_remote_messages?worker_id=eq.${encodeURIComponent(workerId)}&id=eq.${encodeURIComponent(cleanMessageId)}&limit=1`
      );
      const current = Array.isArray(existingRows) ? existingRows[0] : existingRows;
      if (!current) {
        throw Object.assign(new Error('Message not found'), { status: 404 });
      }
      const nextMetadata = applyVoteToMetadata(current.metadata);
      const patched = await sbRequest(
        cfg,
        fetcher,
        `atax_remote_messages?worker_id=eq.${encodeURIComponent(workerId)}&id=eq.${encodeURIComponent(cleanMessageId)}`,
        {
          method: 'PATCH',
          prefer: 'return=representation',
          body: { metadata: nextMetadata },
        }
      );
      const saved = Array.isArray(patched) ? patched[0] || { ...current, metadata: nextMetadata } : patched || { ...current, metadata: nextMetadata };
      return normalizeRemoteMessageRow(saved);
    },

    async submitMessageQuestionnaire(
      workerId,
      messageId,
      { questionnaireId, answers = {}, respondentId, respondentLabel = '', nowMs = Date.now() } = {}
    ) {
      if (!isValidWorkerId(workerId)) {
        throw Object.assign(new Error('Invalid workerId'), { status: 400 });
      }
      const cleanMessageId = String(messageId || '').trim();
      const cleanQuestionnaireId = String(questionnaireId || '').trim();
      const cleanRespondentId = String(respondentId || '').trim().slice(0, 120);
      const cleanRespondentLabel = String(respondentLabel || cleanRespondentId).trim().slice(0, 120);
      if (!cleanMessageId || !cleanQuestionnaireId || !cleanRespondentId) {
        throw Object.assign(
          new Error('messageId, questionnaireId, and respondentId are required'),
          { status: 400 }
        );
      }
      if (!answers || typeof answers !== 'object' || Array.isArray(answers)) {
        throw Object.assign(new Error('answers must be a key/value object'), { status: 400 });
      }

      const applySubmissionToMetadata = (rawMetadata) => {
        const meta =
          rawMetadata && typeof rawMetadata === 'object' && !Array.isArray(rawMetadata)
            ? JSON.parse(JSON.stringify(rawMetadata))
            : {};
        const questionnaires = Array.isArray(meta.questionnaires) ? meta.questionnaires : [];
        const qnr = questionnaires.find((q) => q && String(q.id) === cleanQuestionnaireId);
        if (!qnr || !Array.isArray(qnr.questions)) {
          throw Object.assign(
            new Error(`Questionnaire "${cleanQuestionnaireId}" not found on message`),
            { status: 404 }
          );
        }
        if (qnr.status === 'closed') {
          throw Object.assign(new Error('This questionnaire is closed'), { status: 409 });
        }

        const sanitizedAnswers = {};
        for (const q of qnr.questions) {
          const qid = String(q?.id || '');
          if (!qid) continue;
          const rawVal = answers[qid];
          if (rawVal === undefined || rawVal === null || rawVal === '') {
            if (q.required) {
              throw Object.assign(new Error(`Answer required for "${q.prompt}"`), { status: 400 });
            }
            continue;
          }
          if (q.type === 'multi_choice') {
            const arr = Array.isArray(rawVal) ? rawVal.map((v) => String(v).trim()).filter(Boolean) : [String(rawVal).trim()].filter(Boolean);
            const allowed = Array.isArray(q.options) ? new Set(q.options) : null;
            const filtered = allowed ? arr.filter((v) => allowed.has(v)) : arr;
            if (q.required && filtered.length === 0) {
              throw Object.assign(new Error(`Select at least one option for "${q.prompt}"`), { status: 400 });
            }
            sanitizedAnswers[qid] = Array.from(new Set(filtered)).slice(0, 10);
          } else if (q.type === 'single_choice') {
            const val = String(rawVal).trim();
            if (Array.isArray(q.options) && !q.options.includes(val)) {
              throw Object.assign(new Error(`Invalid option for "${q.prompt}"`), { status: 400 });
            }
            sanitizedAnswers[qid] = val;
          } else if (q.type === 'rating') {
            const num = Number(rawVal);
            const min = Number(q.scaleMin ?? 1);
            const max = Number(q.scaleMax ?? 5);
            if (!Number.isFinite(num) || num < min || num > max) {
              throw Object.assign(new Error(`Rating for "${q.prompt}" must be between ${min} and ${max}`), { status: 400 });
            }
            sanitizedAnswers[qid] = num;
          } else if (q.type === 'boolean') {
            sanitizedAnswers[qid] = rawVal === true || String(rawVal).toLowerCase() === 'true' || String(rawVal).toLowerCase() === 'yes';
          } else {
            sanitizedAnswers[qid] = String(rawVal).trim().slice(0, 1000);
          }
        }

        const existingSubs = Array.isArray(qnr.submissions) ? qnr.submissions : [];
        const nextSub = {
          respondentId: cleanRespondentId,
          respondentLabel: cleanRespondentLabel,
          submittedAt: new Date(nowMs).toISOString(),
          answers: sanitizedAnswers,
        };
        const subIdx = existingSubs.findIndex((s) => String(s?.respondentId || '') === cleanRespondentId);
        if (subIdx >= 0) {
          existingSubs[subIdx] = nextSub;
        } else {
          existingSubs.push(nextSub);
        }
        qnr.submissions = existingSubs.slice(-200);
        meta.questionnaires = questionnaires;
        return meta;
      };

      if (!cfg) {
        const list = mem.messages.get(workerId) || [];
        const idx = list.findIndex((m) => m.id === cleanMessageId);
        if (idx === -1) {
          throw Object.assign(new Error('Message not found'), { status: 404 });
        }
        const updatedRow = {
          ...list[idx],
          metadata: applySubmissionToMetadata(list[idx].metadata),
        };
        list[idx] = updatedRow;
        mem.messages.set(workerId, list);
        emitEvent(mem, {
          table: 'atax_remote_messages',
          eventType: 'UPDATE',
          record: updatedRow,
          commitTimestamp: new Date(nowMs).toISOString(),
        });
        return normalizeRemoteMessageRow(updatedRow);
      }

      const existingRows = await sbRequest(
        cfg,
        fetcher,
        `atax_remote_messages?worker_id=eq.${encodeURIComponent(workerId)}&id=eq.${encodeURIComponent(cleanMessageId)}&limit=1`
      );
      const current = Array.isArray(existingRows) ? existingRows[0] : existingRows;
      if (!current) {
        throw Object.assign(new Error('Message not found'), { status: 404 });
      }
      const nextMetadata = applySubmissionToMetadata(current.metadata);
      const patched = await sbRequest(
        cfg,
        fetcher,
        `atax_remote_messages?worker_id=eq.${encodeURIComponent(workerId)}&id=eq.${encodeURIComponent(cleanMessageId)}`,
        {
          method: 'PATCH',
          prefer: 'return=representation',
          body: { metadata: nextMetadata },
        }
      );
      const saved = Array.isArray(patched) ? patched[0] || { ...current, metadata: nextMetadata } : patched || { ...current, metadata: nextMetadata };
      return normalizeRemoteMessageRow(saved);
    },

    // -------------------------------------------------------------------------
    // Group Chats / Channels (Slack-like Multi-Remote + Multi-Model Channels)
    // -------------------------------------------------------------------------

    async createChatGroup({
      groupId = null,
      name = '',
      description = '',
      topic = '',
      memberWorkerIds = [],
      createdBy = 'owner',
      metadata = {},
    } = {}) {
      const cleanName = String(name || '').trim().slice(0, 120);
      if (!cleanName) {
        throw Object.assign(new Error('Group chat name is required'), { status: 400 });
      }
      let resolvedId = groupId ? String(groupId).trim() : randomId('grp');
      if (!resolvedId.startsWith(GROUP_CHANNEL_PREFIX)) {
        resolvedId = `${GROUP_CHANNEL_PREFIX}${resolvedId}`;
      }
      if (!isValidWorkerId(resolvedId)) {
        throw Object.assign(new Error('Invalid groupId format'), { status: 400 });
      }
      const members = normalizeMemberWorkerIds(memberWorkerIds);
      const ts = nowIso();
      const row = {
        group_id: resolvedId,
        name: cleanName,
        description: String(description || '').trim().slice(0, 500),
        topic: String(topic || '').trim().slice(0, 240),
        member_worker_ids: members,
        created_by: String(createdBy || 'owner').trim().slice(0, 120),
        metadata: metadata && typeof metadata === 'object' && !Array.isArray(metadata) ? metadata : {},
        created_at: ts,
        updated_at: ts,
      };
      if (!cfg) {
        if (!mem.chatGroups) mem.chatGroups = new Map();
        mem.chatGroups.set(resolvedId, row);
        emitEvent(mem, {
          table: 'atax_remote_chat_groups',
          eventType: 'INSERT',
          record: row,
          commitTimestamp: ts,
        });
        return normalizeChatGroupRow(row);
      }
      const inserted = await sbRequest(cfg, fetcher, 'atax_remote_chat_groups', {
        method: 'POST',
        prefer: 'return=representation',
        body: row,
      });
      const saved = Array.isArray(inserted) ? inserted[0] || row : inserted || row;
      return normalizeChatGroupRow(saved);
    },

    async listChatGroups({ memberWorkerId = null, limit = 100 } = {}) {
      const cap = Math.max(1, Math.min(200, Number(limit) || 100));
      const cleanMember = memberWorkerId ? String(memberWorkerId).trim() : null;
      if (!cfg) {
        const all = Array.from((mem.chatGroups || new Map()).values());
        const filtered = cleanMember
          ? all.filter((g) => Array.isArray(g.member_worker_ids) && g.member_worker_ids.includes(cleanMember))
          : all;
        filtered.sort((a, b) => Date.parse(b.updated_at || 0) - Date.parse(a.updated_at || 0));
        return filtered.slice(0, cap).map(normalizeChatGroupRow);
      }
      let query = `atax_remote_chat_groups?order=updated_at.desc&limit=${cap}`;
      if (cleanMember) {
        query = `atax_remote_chat_groups?member_worker_ids=cs.${encodeURIComponent(`{${cleanMember}}`)}&order=updated_at.desc&limit=${cap}`;
      }
      try {
        const rows = await sbRequest(cfg, fetcher, query);
        return (Array.isArray(rows) ? rows : []).map(normalizeChatGroupRow);
      } catch (err) {
        if (err?.status === 404) return [];
        throw err;
      }
    },

    async getChatGroup(groupId) {
      const cleanId = String(groupId || '').trim();
      if (!isGroupChannelId(cleanId)) {
        throw Object.assign(new Error('Invalid groupId (must start with grp_)'), { status: 400 });
      }
      if (!cfg) {
        const row = mem.chatGroups?.get(cleanId) || null;
        return normalizeChatGroupRow(row);
      }
      const rows = await sbRequest(
        cfg,
        fetcher,
        `atax_remote_chat_groups?group_id=eq.${encodeURIComponent(cleanId)}&limit=1`
      );
      const row = Array.isArray(rows) ? rows[0] || null : null;
      return normalizeChatGroupRow(row);
    },

    async updateChatGroup(
      groupId,
      { name, description, topic, memberWorkerIds, addWorkerIds, removeWorkerIds, metadata } = {}
    ) {
      const existing = await this.getChatGroup(groupId);
      if (!existing) {
        throw Object.assign(new Error(`Chat group "${groupId}" not found`), { status: 404 });
      }
      let nextMembers = [...existing.memberWorkerIds];
      if (Array.isArray(memberWorkerIds)) {
        nextMembers = normalizeMemberWorkerIds(memberWorkerIds);
      }
      if (Array.isArray(addWorkerIds) && addWorkerIds.length > 0) {
        nextMembers = normalizeMemberWorkerIds([...nextMembers, ...addWorkerIds]);
      }
      if (Array.isArray(removeWorkerIds) && removeWorkerIds.length > 0) {
        const dropSet = new Set(removeWorkerIds.map((w) => String(w || '').trim()));
        nextMembers = nextMembers.filter((w) => !dropSet.has(w));
      }
      const ts = nowIso();
      const nextName =
        name !== undefined ? String(name || '').trim().slice(0, 120) : existing.name;
      if (!nextName) {
        throw Object.assign(new Error('Group chat name cannot be empty'), { status: 400 });
      }
      const patch = {
        name: nextName,
        description: description !== undefined ? String(description || '').trim().slice(0, 500) : existing.description,
        topic: topic !== undefined ? String(topic || '').trim().slice(0, 240) : existing.topic,
        member_worker_ids: nextMembers,
        metadata:
          metadata && typeof metadata === 'object' && !Array.isArray(metadata)
            ? { ...existing.metadata, ...metadata }
            : existing.metadata,
        updated_at: ts,
      };
      if (!cfg) {
        const updatedRow = {
          group_id: existing.groupId,
          created_by: existing.createdBy,
          created_at: existing.createdAt,
          ...patch,
        };
        mem.chatGroups.set(existing.groupId, updatedRow);
        emitEvent(mem, {
          table: 'atax_remote_chat_groups',
          eventType: 'UPDATE',
          record: updatedRow,
          commitTimestamp: ts,
        });
        return normalizeChatGroupRow(updatedRow);
      }
      const rows = await sbRequest(
        cfg,
        fetcher,
        `atax_remote_chat_groups?group_id=eq.${encodeURIComponent(existing.groupId)}`,
        {
          method: 'PATCH',
          prefer: 'return=representation',
          body: patch,
        }
      );
      const saved = Array.isArray(rows) && rows[0] ? rows[0] : { group_id: existing.groupId, ...patch };
      return normalizeChatGroupRow(saved);
    },

    async deleteChatGroup(groupId) {
      const cleanId = String(groupId || '').trim();
      if (!isGroupChannelId(cleanId)) {
        throw Object.assign(new Error('Invalid groupId (must start with grp_)'), { status: 400 });
      }
      if (!cfg) {
        const existed = Boolean(mem.chatGroups?.delete(cleanId));
        mem.messages.delete(cleanId);
        return { ok: true, deleted: existed, groupId: cleanId };
      }
      await sbRequest(
        cfg,
        fetcher,
        `atax_remote_chat_groups?group_id=eq.${encodeURIComponent(cleanId)}`,
        { method: 'DELETE' }
      );
      return { ok: true, deleted: true, groupId: cleanId };
    },

    // -------------------------------------------------------------------------
    // Durable Android Phone Automation Commands & Capabilities
    // -------------------------------------------------------------------------

    async submitAndroidAutomationCommand(workerId, payload, { actor = 'atax', nowMs = Date.now() } = {}) {
      const checked = validateAndroidAutomationCommand({
        ...(payload && typeof payload === 'object' ? payload : {}),
        workerId,
      });
      if (!checked.valid) {
        throw Object.assign(new Error(checked.errors.join('; ')), { status: 400, errors: checked.errors });
      }
      const cmd = checked.command;
      const createdAt = new Date(nowMs).toISOString();
      const expiresAt = new Date(nowMs + cmd.expiresInMs).toISOString();
      // Bounded retention: 1 hour for accessibility UI snapshots, 24 hours for app/URL commands
      const retentionMs = isAndroidAccessibilityAction(cmd.action)
        ? 60 * 60 * 1000
        : 24 * 60 * 60 * 1000;
      const retentionExpiresAt = new Date(nowMs + retentionMs).toISOString();

      // Idempotency deduplication by (workerId, idempotencyKey)
      if (cmd.idempotencyKey) {
        if (!cfg) {
          for (const existing of mem.androidCommands.values()) {
            if (existing.worker_id === workerId && existing.idempotency_key === cmd.idempotencyKey) {
              return { command: normalizeAndroidCommandRow(existing), deduplicated: true };
            }
          }
        } else {
          const existingRows = await sbRequest(
            cfg,
            fetcher,
            `atax_remote_android_commands?worker_id=eq.${encodeURIComponent(workerId)}&idempotency_key=eq.${encodeURIComponent(cmd.idempotencyKey)}&limit=1`
          ).catch(() => []);
          if (Array.isArray(existingRows) && existingRows.length > 0) {
            return { command: normalizeAndroidCommandRow(existingRows[0]), deduplicated: true };
          }
        }
      }

      const row = {
        command_id: randomId('acmd'),
        worker_id: workerId,
        action: cmd.action,
        args: cmd.args,
        status: 'queued',
        requested_by: String(actor || 'atax').slice(0, 120),
        idempotency_key: cmd.idempotencyKey,
        timeout_ms: cmd.timeoutMs,
        requires_confirmation: cmd.requiresConfirmation,
        result: null,
        error_code: null,
        error_message: null,
        created_at: createdAt,
        expires_at: expiresAt,
        dispatched_at: null,
        started_at: null,
        completed_at: null,
        retention_expires_at: retentionExpiresAt,
      };

      let saved = row;
      if (!cfg) {
        mem.androidCommands.set(row.command_id, row);
        // Bound memory map size
        if (mem.androidCommands.size > 1000) {
          const oldestKey = mem.androidCommands.keys().next().value;
          if (oldestKey) mem.androidCommands.delete(oldestKey);
        }
        emitEvent(mem, {
          table: 'atax_remote_android_commands',
          eventType: 'INSERT',
          record: row,
          commitTimestamp: createdAt,
        });
      } else {
        const inserted = await sbRequest(cfg, fetcher, 'atax_remote_android_commands', {
          method: 'POST',
          prefer: 'return=representation',
          body: row,
        });
        saved = Array.isArray(inserted) ? inserted[0] || row : inserted || row;
        if (env?.__ledgerDb && typeof env.__ledgerDb.broadcastRealtime === 'function') {
          await env.__ledgerDb.broadcastRealtime('public', 'atax_remote_android_command', saved).catch(() => {});
        }
      }

      await recordAudit({
        workerId,
        actor,
        action: `android_automation_${cmd.action}`,
        targetType: 'android_command',
        targetId: saved.command_id,
        outcome: 'queued',
        details: {
          action: cmd.action,
          timeoutMs: cmd.timeoutMs,
          requiresConfirmation: cmd.requiresConfirmation,
          hasIdempotencyKey: Boolean(cmd.idempotencyKey),
        },
      });

      return { command: normalizeAndroidCommandRow(saved), deduplicated: false };
    },

    async getAndroidAutomationCommand(commandId, { nowMs = Date.now() } = {}) {
      const id = String(commandId || '').trim();
      if (!id) throw Object.assign(new Error('commandId is required'), { status: 400 });

      let row = null;
      if (!cfg) {
        row = mem.androidCommands.get(id) || null;
      } else {
        const rows = await sbRequest(
          cfg,
          fetcher,
          `atax_remote_android_commands?command_id=eq.${encodeURIComponent(id)}&limit=1`
        );
        row = Array.isArray(rows) ? rows[0] || null : null;
      }
      if (!row) return null;

      // Auto-expire stale in-flight commands
      if (
        !isAndroidCommandTerminalStatus(row.status) &&
        row.expires_at &&
        Date.parse(row.expires_at) <= nowMs
      ) {
        const expiredAt = new Date(nowMs).toISOString();
        const patch = {
          status: 'expired',
          error_code: row.error_code || 'COMMAND_EXPIRED',
          error_message: row.error_message || 'Command expired before completion',
          completed_at: row.completed_at || expiredAt,
        };
        if (!cfg) {
          Object.assign(row, patch);
        } else {
          await sbRequest(
            cfg,
            fetcher,
            `atax_remote_android_commands?command_id=eq.${encodeURIComponent(id)}`,
            { method: 'PATCH', body: patch }
          ).catch(() => {});
          row = { ...row, ...patch };
        }
      }

      return normalizeAndroidCommandRow(row);
    },

    async listAndroidAutomationCommands(workerId, { status = null, pendingOnly = false, limit = 50, nowMs = Date.now() } = {}) {
      if (!isValidWorkerId(workerId)) {
        throw Object.assign(new Error('Invalid workerId'), { status: 400 });
      }
      const cap = Math.max(1, Math.min(100, Number(limit) || 50));
      const nowIsoStr = new Date(nowMs).toISOString();

      if (!cfg) {
        const out = [];
        for (const row of mem.androidCommands.values()) {
          if (row.worker_id !== workerId) continue;
          if (!isAndroidCommandTerminalStatus(row.status) && row.expires_at && Date.parse(row.expires_at) <= nowMs) {
            row.status = 'expired';
            row.error_code = row.error_code || 'COMMAND_EXPIRED';
            row.error_message = row.error_message || 'Command expired before completion';
            row.completed_at = row.completed_at || nowIsoStr;
          }
          if (pendingOnly && !['queued', 'dispatched'].includes(row.status)) continue;
          if (status && row.status !== status) continue;
          out.push(row);
        }
        out.sort((a, b) => Date.parse(b.created_at || 0) - Date.parse(a.created_at || 0));
        return out.slice(0, cap).map(normalizeAndroidCommandRow);
      }

      let query = `atax_remote_android_commands?worker_id=eq.${encodeURIComponent(workerId)}&order=created_at.desc&limit=${cap}`;
      if (pendingOnly) {
        query += `&status=in.(queued,dispatched)&expires_at=gt.${encodeURIComponent(nowIsoStr)}`;
      } else if (status && isValidAndroidCommandStatus(status)) {
        query += `&status=eq.${encodeURIComponent(status)}`;
      }
      const rows = await sbRequest(cfg, fetcher, query);
      return (Array.isArray(rows) ? rows : []).map(normalizeAndroidCommandRow);
    },

    async reportAndroidAutomationResult(workerId, commandId, payload = {}, { nowMs = Date.now() } = {}) {
      if (!isValidWorkerId(workerId)) {
        throw Object.assign(new Error('Invalid workerId'), { status: 400 });
      }
      const id = String(commandId || '').trim();
      if (!id) throw Object.assign(new Error('commandId is required'), { status: 400 });

      const nextStatus = String(payload?.status || '').trim();
      if (!isValidAndroidCommandStatus(nextStatus)) {
        throw Object.assign(new Error(`Invalid command status "${nextStatus}"`), { status: 400 });
      }

      let existing = null;
      if (!cfg) {
        existing = mem.androidCommands.get(id) || null;
      } else {
        const rows = await sbRequest(
          cfg,
          fetcher,
          `atax_remote_android_commands?command_id=eq.${encodeURIComponent(id)}&limit=1`
        );
        existing = Array.isArray(rows) ? rows[0] || null : null;
      }
      if (!existing) {
        throw Object.assign(new Error(`Android automation command "${id}" not found`), { status: 404 });
      }
      if (existing.worker_id !== workerId) {
        throw Object.assign(new Error('Cross-worker Android command result spoofing denied'), { status: 403 });
      }
      if (isAndroidCommandTerminalStatus(existing.status)) {
        if (existing.status === nextStatus) {
          return normalizeAndroidCommandRow(existing);
        }
        throw Object.assign(
          new Error(`Command "${id}" is already in terminal state "${existing.status}"`),
          { status: 409 }
        );
      }

      const ts = new Date(nowMs).toISOString();
      const patch = {
        status: nextStatus,
        ...(payload.result !== undefined ? { result: payload.result } : {}),
        ...(payload.errorCode !== undefined ? { error_code: payload.errorCode ? String(payload.errorCode).slice(0, 80) : null } : {}),
        ...(payload.errorMessage !== undefined ? { error_message: payload.errorMessage ? String(payload.errorMessage).slice(0, 500) : null } : {}),
      };
      if (nextStatus === 'dispatched' && !existing.dispatched_at) patch.dispatched_at = ts;
      if ((nextStatus === 'accepted' || nextStatus === 'running') && !existing.started_at) patch.started_at = ts;
      if (isAndroidCommandTerminalStatus(nextStatus) && !existing.completed_at) patch.completed_at = ts;

      let updated = { ...existing, ...patch };
      if (!cfg) {
        Object.assign(existing, patch);
        updated = existing;
        emitEvent(mem, {
          table: 'atax_remote_android_commands',
          eventType: 'UPDATE',
          record: updated,
          commitTimestamp: ts,
        });
      } else {
        const saved = await sbRequest(
          cfg,
          fetcher,
          `atax_remote_android_commands?command_id=eq.${encodeURIComponent(id)}`,
          { method: 'PATCH', prefer: 'return=representation', body: patch }
        );
        updated = Array.isArray(saved) ? saved[0] || updated : saved || updated;
      }

      if (isAndroidCommandTerminalStatus(nextStatus)) {
        await recordAudit({
          workerId,
          actor: 'android_worker',
          action: `android_automation_${existing.action}_result`,
          targetType: 'android_command',
          targetId: id,
          outcome: nextStatus,
          details: {
            errorCode: updated.error_code || null,
          },
        });
      }

      return normalizeAndroidCommandRow(updated);
    },

    async reportAndroidCapabilities(workerId, payload = {}, { nowMs = Date.now() } = {}) {
      if (!isValidWorkerId(workerId)) {
        throw Object.assign(new Error('Invalid workerId'), { status: 400 });
      }
      const ts = new Date(nowMs).toISOString();
      const row = {
        worker_id: workerId,
        accessibility_enabled: Boolean(payload.accessibilityEnabled ?? payload.accessibility_enabled),
        accessibility_service_running: Boolean(payload.accessibilityServiceRunning ?? payload.accessibility_service_running),
        foreground_active: Boolean(payload.foregroundActive ?? payload.foreground_active),
        active_command_id: payload.activeCommandId ? String(payload.activeCommandId).slice(0, 80) : null,
        active_action: payload.activeAction ? String(payload.activeAction).slice(0, 60) : null,
        installed_app_count: Math.max(0, Math.min(5000, Number(payload.installedAppCount ?? payload.installed_app_count ?? 0) || 0)),
        supported_actions: Array.isArray(payload.supportedActions)
          ? payload.supportedActions.slice(0, 32).map((a) => String(a).trim()).filter(Boolean)
          : [],
        message_formats: Array.isArray(payload.messageFormats) && payload.messageFormats.length > 0
          ? payload.messageFormats.slice(0, 8).map((f) => String(f).trim()).filter(Boolean)
          : ['plain_text', 'markdown', 'html'],
        android_sdk: Number.isInteger(Number(payload.androidSdk)) ? Number(payload.androidSdk) : null,
        device_model: payload.deviceModel ? String(payload.deviceModel).slice(0, 120) : null,
        revoked_at: payload.revokedAt ? String(payload.revokedAt).slice(0, 64) : null,
        reported_at: ts,
        updated_at: ts,
      };

      if (!cfg) {
        mem.androidCapabilities.set(workerId, row);
        return normalizeAndroidCapabilitiesRow(row, workerId);
      }

      const saved = await sbRequest(cfg, fetcher, 'atax_remote_android_capabilities', {
        method: 'POST',
        prefer: 'resolution=merge-duplicates,return=representation',
        body: row,
      });
      const rec = Array.isArray(saved) ? saved[0] || row : saved || row;
      return normalizeAndroidCapabilitiesRow(rec, workerId);
    },

    async getAndroidCapabilities(workerId) {
      if (!isValidWorkerId(workerId)) {
        throw Object.assign(new Error('Invalid workerId'), { status: 400 });
      }
      if (!cfg) {
        return normalizeAndroidCapabilitiesRow(mem.androidCapabilities.get(workerId) || null, workerId);
      }
      const rows = await sbRequest(
        cfg,
        fetcher,
        `atax_remote_android_capabilities?worker_id=eq.${encodeURIComponent(workerId)}&limit=1`
      );
      const row = Array.isArray(rows) ? rows[0] || null : null;
      return normalizeAndroidCapabilitiesRow(row, workerId);
    },

    // -------------------------------------------------------------------------
    // Outbound Gateway Relay (Ephemeral Only — In-Memory + Realtime Broadcast, ZERO DB rows!)
    // -------------------------------------------------------------------------

    dispatchGatewayRequest(endpoint, reqPayload, timeoutMs = 15_000) {
      const requestId = randomId('gw');
      const record = {
        requestId,
        workerId: endpoint.worker_id,
        appId: endpoint.app_id,
        instanceId: endpoint.instance_id,
        endpointId: endpoint.endpoint_id,
        protocol: endpoint.protocol,
        localHost: endpoint.local_host,
        localPort: endpoint.local_port,
        basePath: endpoint.base_path,
        method: reqPayload.method,
        path: reqPayload.path,
        headers: reqPayload.headers,
        bodyBase64: reqPayload.bodyBase64 || null,
      };
      const ledgerDb = env?.__ledgerDb || null;
      const useBroadcast = Boolean(cfg && ledgerDb && typeof ledgerDb.broadcastRealtime === 'function' && typeof ledgerDb.openRealtimeChannel === 'function');

      return new Promise((resolve, reject) => {
        let settled = false;
        let responseSub = null;
        const finish = (err, value) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          mem.gatewayPending.delete(requestId);
          try { responseSub?.close?.(); } catch {}
          if (err) reject(err);
          else resolve(value);
        };

        const timer = setTimeout(() => {
          finish(Object.assign(new Error('Gateway upstream timed out waiting for Remote response'), { status: 504 }));
        }, timeoutMs);
        timer.unref?.();

        mem.gatewayPending.set(requestId, {
          resolve: (val) => finish(null, val),
          reject: (err) => finish(err),
          timer,
          workerId: endpoint.worker_id,
          appId: endpoint.app_id,
          instanceId: endpoint.instance_id,
        });

        emitEvent(mem, {
          table: 'atax_remote_gateway_request',
          eventType: 'REQUEST',
          record,
          commitTimestamp: nowIso(),
        });

        if (useBroadcast) {
          let broadcasted = false;
          const sendRequestBroadcast = () => {
            if (broadcasted || settled) return;
            broadcasted = true;
            ledgerDb.broadcastRealtime('public', 'atax_remote_gateway_request', record).catch((err) => {
              finish(Object.assign(new Error(err instanceof Error ? err.message : 'Gateway broadcast failed'), { status: 502 }));
            });
          };
          const fallbackJoinTimer = setTimeout(sendRequestBroadcast, 600);
          fallbackJoinTimer.unref?.();

          Promise.resolve(ledgerDb.openRealtimeChannel({
            topic: `realtime:atax-gw-${requestId}`,
            tables: [],
            onJoined: () => {
              clearTimeout(fallbackJoinTimer);
              sendRequestBroadcast();
            },
            onBroadcast: ({ event, payload }) => {
              if (event !== 'atax_remote_gateway_response' || !payload || payload.requestId !== requestId) return;
              if (payload.workerId !== endpoint.worker_id) return;
              finish(null, {
                status: Math.max(100, Math.min(599, Number(payload?.status || 502))),
                headers: payload?.headers && typeof payload.headers === 'object' ? payload.headers : {},
                bodyBase64: typeof payload?.bodyBase64 === 'string' ? payload.bodyBase64 : '',
              });
            },
          })).then((sub) => {
            if (settled) {
              try { sub?.close?.(); } catch {}
              return;
            }
            responseSub = sub;
          }).catch((err) => {
            clearTimeout(fallbackJoinTimer);
            finish(Object.assign(new Error(err instanceof Error ? err.message : 'Gateway response channel failed'), { status: 502 }));
          });
        }
      });
    },

    completeGatewayResponse(workerId, requestId, responsePayload) {
      const normalized = {
        status: Math.max(100, Math.min(599, Number(responsePayload?.status || 502))),
        headers: responsePayload?.headers && typeof responsePayload.headers === 'object' ? responsePayload.headers : {},
        bodyBase64: typeof responsePayload?.bodyBase64 === 'string' ? responsePayload.bodyBase64 : '',
      };
      const pending = mem.gatewayPending.get(requestId);
      if (pending) {
        if (pending.workerId !== workerId) {
          throw Object.assign(new Error('Cross-worker gateway response spoofing denied'), { status: 403 });
        }
        clearTimeout(pending.timer);
        mem.gatewayPending.delete(requestId);
        pending.resolve(normalized);
        return { ok: true, requestId };
      }
      const ledgerDb = env?.__ledgerDb || null;
      if (cfg && ledgerDb && typeof ledgerDb.broadcastRealtime === 'function') {
        return ledgerDb.broadcastRealtime(`atax-gw-${requestId}`, 'atax_remote_gateway_response', {
          requestId,
          workerId,
          ...normalized,
        }).then(() => ({ ok: true, requestId, relayed: 'realtime_broadcast' }));
      }
      throw Object.assign(new Error('Unknown or expired gateway requestId'), { status: 404 });
    },
  };
}
