import {
  openControlPlaneLedger,
  LedgerError,
} from '../tools/atax-mcp/data-api-ledger.mjs';
import {
  SETTINGS_SESSION_COOKIE,
  parseCookies,
  sameOriginRequest,
} from './settingsControlPlane.ts';
import type { TaskCheckpointSummary } from '../src/types/substrate.ts';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SUBJECT_REGEX = /^[\w.@:-]{3,200}$/;
const MAX_RESOURCES = 20;
const MAX_RESULT_BYTES = 256 * 1024;

export interface HumanWorkspaceResource {
  label: string;
  url: string;
  description: string | null;
}

export interface HumanWorkspaceConfig {
  instructions: string;
  context: string | null;
  resources: HumanWorkspaceResource[];
  resultPrompt: string;
  resultPlaceholder: string | null;
  resultRequired: boolean;
}

export interface HumanWorkspaceClaimInfo {
  claimed: boolean;
  mine: boolean;
  subject: string | null;
  claimedAt: string | null;
  leaseExpiresAt: string | null;
  leaseExpired: boolean;
}

export interface HumanTaskWorkspaceView {
  task: {
    id: string;
    taskKey: string;
    goalId: string | null;
    title: string;
    description: string | null;
    status: string;
    inputs: string[];
    outputs: string[];
    checkpoints: TaskCheckpointSummary[];
  };
  workspace: HumanWorkspaceConfig;
  claim: HumanWorkspaceClaimInfo;
  result: { summary: string | null; submittedAt: string | null } | null;
}

export interface HumanTaskClaimResponse {
  claimToken: string;
  subject: string;
  leaseExpiresAt: string | null;
}

export interface HumanTaskSubmissionResponse {
  id: string;
  taskKey: string;
  status: string;
  verificationStatus: string;
  resultSummary: string | null;
  resultSubmittedAt: string | null;
  completedAt: string | null;
}

function asRecord(val: unknown): Record<string, unknown> {
  if (val && typeof val === 'object' && !Array.isArray(val)) {
    return val as Record<string, unknown>;
  }
  return {};
}

function asArray(val: unknown): unknown[] {
  return Array.isArray(val) ? val : [];
}

function trimmedString(val: unknown, max: number): string {
  if (typeof val !== 'string') return '';
  return val.trim().slice(0, max);
}

function normalizeTimestamp(val: unknown): string | null {
  return typeof val === 'string' && val.trim() ? val.trim() : null;
}

export class HumanTaskWorkspaceError extends Error {
  status: number;

  constructor(message: string, status = 400) {
    super(message);
    this.name = 'HumanTaskWorkspaceError';
    this.status = status;
  }
}

export function normalizeHumanWorkspaceConfig(raw: unknown): HumanWorkspaceConfig {
  const cfg = asRecord(raw);
  const resources: HumanWorkspaceResource[] = [];
  for (const entry of asArray(cfg.resources).slice(0, MAX_RESOURCES)) {
    const rec = asRecord(entry);
    const url = trimmedString(rec.url, 2048);
    if (!url) continue;
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      continue;
    }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') continue;
    resources.push({
      label: trimmedString(rec.label, 200) || parsed.hostname,
      url: parsed.toString(),
      description: trimmedString(rec.description, 500) || null,
    });
  }

  const resultCfg = asRecord(cfg.result);

  return {
    instructions: trimmedString(cfg.instructions, 20000),
    context: trimmedString(cfg.context, 20000) || null,
    resources,
    resultPrompt:
      trimmedString(resultCfg.prompt, 500) ||
      'Describe the completed result for this task.',
    resultPlaceholder: trimmedString(resultCfg.placeholder, 500) || null,
    resultRequired: resultCfg.required === undefined ? true : resultCfg.required !== false,
  };
}

export async function sessionHashFromRequest(request: Request): Promise<string | null> {
  const cookies = parseCookies(request.headers);
  const token = cookies[SETTINGS_SESSION_COOKIE];
  if (!token || !/^[0-9a-f]{64}$/.test(token)) return null;
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

type ControlPlaneLedger = Awaited<ReturnType<typeof openControlPlaneLedger>>;

export function createHumanTaskWorkspaceService(
  env: Record<string, string | undefined> = process.env,
  fetcher: typeof fetch = fetch,
  ledgerFactory: (
    bootstrapEnv: Record<string, string | undefined>,
    f: typeof fetch
  ) => Promise<ControlPlaneLedger> = openControlPlaneLedger
) {
  async function db(): Promise<ControlPlaneLedger> {
    return ledgerFactory(env, fetcher);
  }

  async function resolveHumanSubject(
    ledger: ControlPlaneLedger,
    request: Request
  ): Promise<string | null> {
    const hash = await sessionHashFromRequest(request);
    if (!hash) return null;
    try {
      const valid = await ledger.rpc('atax_mcp_validate_instance_session_v1', {
        session_hash_in: hash,
      });
      if (valid !== true) return null;
      const subject = await ledger.rpc('atax_mcp_instance_owner_subject_v1', {});
      if (typeof subject === 'string' && SUBJECT_REGEX.test(subject)) return subject;
      return null;
    } catch {
      return null;
    }
  }

  function requireSameOrigin(request: Request): void {
    if (!sameOriginRequest(request)) {
      throw new HumanTaskWorkspaceError('Cross-origin mutation rejected.', 403);
    }
  }

  async function requireHumanIdentity(
    request: Request,
    requestedSubject: unknown
  ): Promise<string> {
    const ledger = await db();
    const subject = await resolveHumanSubject(ledger, request);
    if (!subject) {
      throw new HumanTaskWorkspaceError(
        'Authenticated human session is required. Unlock ATAX settings first.',
        401
      );
    }
    if (requestedSubject !== undefined && requestedSubject !== null && requestedSubject !== '') {
      if (typeof requestedSubject !== 'string' || requestedSubject.trim() !== subject) {
        throw new HumanTaskWorkspaceError(
          'Human identity does not match the authenticated session.',
          403
        );
      }
    }
    return subject;
  }

  function assertTaskId(taskId: string): void {
    if (!UUID_REGEX.test(taskId)) {
      throw new HumanTaskWorkspaceError('A valid task UUID is required.', 400);
    }
  }

  async function selectHumanTaskRow(
    ledger: ControlPlaneLedger,
    taskId: string
  ): Promise<Record<string, unknown>> {
    let rows: unknown;
    try {
      rows = await ledger.request(
        `tasks?id=eq.${taskId}&select=id,task_key,goal_id,task_name,description,status,execution_actor_type,human_workspace,claimed_by_human_subject,human_claimed_at,claimed_at,claim_expires_at,input_contract,output_contract,checkpoints,result_summary,result_submitted_at,completed_at`,
        { method: 'GET' }
      );
    } catch (err) {
      if (err instanceof LedgerError) {
        throw new HumanTaskWorkspaceError(err.message, err.status);
      }
      throw new HumanTaskWorkspaceError('Unable to read the human task from the ledger.', 502);
    }
    if (!Array.isArray(rows) || rows.length === 0) {
      throw new HumanTaskWorkspaceError('Task not found.', 404);
    }
    const row = asRecord(rows[0]);
    if (String(row.execution_actor_type || 'agent') !== 'human') {
      throw new HumanTaskWorkspaceError(
        'This task is executed by agents and has no human workspace.',
        409
      );
    }
    return row;
  }

  function parseCheckpoints(raw: unknown): TaskCheckpointSummary[] {
    return asArray(raw)
      .map((cp) => {
        const r = asRecord(cp);
        return {
          parameterId: String(r.parameter_id || r.id || ''),
          objective: String(r.objective || r.description || ''),
          status: String(r.status || 'pending'),
          predicateKey: r.predicate_key ? String(r.predicate_key) : null,
        };
      })
      .filter((cp) => cp.parameterId || cp.objective);
  }

  function buildClaimInfo(row: Record<string, unknown>, subject: string): HumanWorkspaceClaimInfo {
    const claimSubject = normalizeTimestamp(row.claimed_by_human_subject);
    const expiresAt = normalizeTimestamp(row.claim_expires_at);
    const claimed = Boolean(claimSubject);
    const expired = Boolean(
      expiresAt && (Number.isNaN(Date.parse(expiresAt)) || Date.parse(expiresAt) <= Date.now())
    );
    return {
      claimed,
      mine: claimed === true && claimSubject === subject,
      subject: claimSubject,
      claimedAt: normalizeTimestamp(row.human_claimed_at),
      leaseExpiresAt: expiresAt,
      leaseExpired: expired,
    };
  }

  function stripClaimMaterial(row: Record<string, unknown>): Record<string, unknown> {
    const copy = { ...row };
    delete copy.claim_token;
    return copy;
  }

  async function getWorkspace(request: Request, taskId: string): Promise<HumanTaskWorkspaceView> {
    assertTaskId(taskId);
    const ledger = await db();
    const subject = await resolveHumanSubject(ledger, request);
    if (!subject) {
      throw new HumanTaskWorkspaceError(
        'Authenticated human session is required. Unlock ATAX settings first.',
        401
      );
    }
    const row = await selectHumanTaskRow(ledger, taskId);
    const cfg = normalizeHumanWorkspaceConfig(row.human_workspace);

    return {
      task: {
        id: String(row.id),
        taskKey: String(row.task_key || row.id),
        goalId: row.goal_id ? String(row.goal_id) : null,
        title: String(row.task_name || row.task_key || 'Human Task'),
        description: typeof row.description === 'string' ? row.description : null,
        status: String(row.status || 'queued'),
        inputs: Object.keys(asRecord(row.input_contract)),
        outputs: Object.keys(asRecord(row.output_contract)),
        checkpoints: parseCheckpoints(row.checkpoints),
      },
      workspace: cfg,
      claim: buildClaimInfo(row, subject),
      result:
        row.result_submitted_at || row.result_summary
          ? {
              summary: typeof row.result_summary === 'string' ? row.result_summary : null,
              submittedAt: normalizeTimestamp(row.result_submitted_at),
            }
          : null,
    };
  }

  async function claim(
    request: Request,
    taskId: string,
    body: Record<string, unknown>
  ): Promise<HumanTaskClaimResponse> {
    assertTaskId(taskId);
    requireSameOrigin(request);
    const subject = await requireHumanIdentity(request, body.subject);
    const leaseSeconds =
      typeof body.leaseSeconds === 'number' && Number.isFinite(body.leaseSeconds)
        ? Math.trunc(body.leaseSeconds)
        : undefined;

    let row: unknown;
    try {
      row = await (await db()).rpc('task_ledger_claim_human', {
        task_id_in: taskId,
        human_subject_in: subject,
        ...(leaseSeconds === undefined ? {} : { lease_seconds_in: leaseSeconds }),
      });
    } catch (err) {
      if (err instanceof LedgerError) {
        throw new HumanTaskWorkspaceError(err.message, err.status);
      }
      throw new HumanTaskWorkspaceError('Unable to claim the human task.', 502);
    }
    const record = asRecord(stripClaimMaterial(asRecord(row)));
    if (!record.id) {
      throw new HumanTaskWorkspaceError('Human task claim was rejected by the ledger.', 409);
    }

    return {
      claimToken: String(asRecord(row).claim_token || ''),
      subject,
      leaseExpiresAt: normalizeTimestamp(record.claim_expires_at),
    };
  }

  async function submit(
    request: Request,
    taskId: string,
    body: Record<string, unknown>
  ): Promise<HumanTaskSubmissionResponse> {
    assertTaskId(taskId);
    requireSameOrigin(request);
    const subject = await requireHumanIdentity(request, body.subject);
    const claimToken = typeof body.claimToken === 'string' ? body.claimToken.trim() : '';
    if (!UUID_REGEX.test(claimToken)) {
      throw new HumanTaskWorkspaceError('A valid claim token is required to submit.', 403);
    }
    if (body.result === undefined || body.result === null || typeof body.result !== 'object' || Array.isArray(body.result)) {
      throw new HumanTaskWorkspaceError('A final result object is required.', 400);
    }
    const resultText = JSON.stringify(body.result);
    if (resultText.length > MAX_RESULT_BYTES) {
      throw new HumanTaskWorkspaceError('The submitted result exceeds the size limit.', 413);
    }
    const summary = typeof body.summary === 'string' ? body.summary.trim().slice(0, 2000) : null;

    let row: unknown;
    try {
      row = await (await db()).rpc('task_ledger_submit_human_result', {
        task_id_in: taskId,
        human_subject_in: subject,
        claim_token_in: claimToken,
        result_in: body.result,
        result_summary_in: summary,
      });
    } catch (err) {
      if (err instanceof LedgerError) {
        throw new HumanTaskWorkspaceError(err.message, err.status);
      }
      throw new HumanTaskWorkspaceError('Unable to submit the human task result.', 502);
    }
    const record = asRecord(stripClaimMaterial(asRecord(row)));
    if (!record.id) {
      throw new HumanTaskWorkspaceError(
        'Human task result was rejected: the claim is not owned by you or has expired.',
        403
      );
    }

    return {
      id: String(record.id),
      taskKey: String(record.task_key || record.id),
      status: String(record.status || 'completed'),
      verificationStatus: String(record.verification_status || 'not_required'),
      resultSummary: typeof record.result_summary === 'string' ? record.result_summary : null,
      resultSubmittedAt: normalizeTimestamp(record.result_submitted_at),
      completedAt: normalizeTimestamp(record.completed_at),
    };
  }

  async function release(
    request: Request,
    taskId: string,
    body: Record<string, unknown>
  ): Promise<{ ok: true }> {
    assertTaskId(taskId);
    requireSameOrigin(request);
    const subject = await requireHumanIdentity(request, body.subject);
    const claimToken = typeof body.claimToken === 'string' ? body.claimToken.trim() : '';
    if (!UUID_REGEX.test(claimToken)) {
      throw new HumanTaskWorkspaceError('A valid claim token is required to release.', 403);
    }
    try {
      await (await db()).rpc('task_ledger_release_human', {
        task_id_in: taskId,
        human_subject_in: subject,
        claim_token_in: claimToken,
      });
    } catch (err) {
      if (err instanceof LedgerError) {
        throw new HumanTaskWorkspaceError(err.message, err.status);
      }
      throw new HumanTaskWorkspaceError('Unable to release the human task claim.', 502);
    }
    return { ok: true };
  }

  return { getWorkspace, claim, submit, release };
}

export interface HumanTaskDispatchResult {
  status: number;
  body: unknown;
}

export async function dispatchHumanTaskRequest(
  request: Request,
  service: ReturnType<typeof createHumanTaskWorkspaceService>
): Promise<HumanTaskDispatchResult | null> {
  const url = new URL(request.url);
  const match = url.pathname.match(
    /^\/api\/substrate\/human-tasks\/([0-9a-fA-F-]{36})\/(workspace|claim|submit|release)$/
  );
  if (!match) return null;
  const [, taskId, action] = match;

  const readJson = async (): Promise<Record<string, unknown>> => {
    if (request.method === 'GET') return {};
    const body = (await request.json().catch(() => null)) as unknown;
    if (body === undefined || body === null) return {};
    if (typeof body !== 'object' || Array.isArray(body)) {
      throw new HumanTaskWorkspaceError('Request body must be a JSON object.', 400);
    }
    return body as Record<string, unknown>;
  };

  try {
    if (request.method === 'GET' && action === 'workspace') {
      return { status: 200, body: await service.getWorkspace(request, taskId) };
    }
    if (request.method === 'POST' && action === 'claim') {
      return { status: 200, body: await service.claim(request, taskId, await readJson()) };
    }
    if (request.method === 'POST' && action === 'submit') {
      return { status: 200, body: await service.submit(request, taskId, await readJson()) };
    }
    if (request.method === 'POST' && action === 'release') {
      return { status: 200, body: await service.release(request, taskId, await readJson()) };
    }
    return { status: 405, body: { error: 'Method not allowed for human task workspace.' } };
  } catch (err) {
    if (err instanceof HumanTaskWorkspaceError) {
      return { status: err.status, body: { error: err.message } };
    }
    if (err instanceof LedgerError) {
      return { status: err.status, body: { error: err.message } };
    }
    return { status: 502, body: { error: 'Human task workspace request failed.' } };
  }
}
