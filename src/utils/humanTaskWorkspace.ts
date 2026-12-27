import type { TaskGraphNodeData } from '../types/substrate';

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
    checkpoints: Array<{
      parameterId: string;
      objective: string;
      status: string;
      predicateKey?: string | null;
    }>;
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

export function isHumanTask(
  task: Pick<TaskGraphNodeData, 'executionActorType'> | { executionActorType?: string } | null
): boolean {
  return task?.executionActorType === 'human';
}

export function claimStorageKey(taskId: string): string {
  return `atax_human_task_claim:${taskId}`;
}

export function loadStoredClaimToken(taskId: string): string | null {
  try {
    const token = window.sessionStorage.getItem(claimStorageKey(taskId));
    return token && /^[0-9a-f-]{36}$/i.test(token) ? token : null;
  } catch {
    return null;
  }
}

export function storeClaimToken(taskId: string, claimToken: string): void {
  try {
    window.sessionStorage.setItem(claimStorageKey(taskId), claimToken);
  } catch {
    // Session storage is unavailable; the claim token stays in component state.
  }
}

export function clearStoredClaimToken(taskId: string): void {
  try {
    window.sessionStorage.removeItem(claimStorageKey(taskId));
  } catch {
    // Nothing to clear.
  }
}

export function validateFinalResult(value: string, required: boolean): string | null {
  const trimmed = value.trim();
  if (!trimmed) {
    return required ? 'A final result is required before completing this task.' : null;
  }
  if (trimmed.length > 100000) {
    return 'The final result exceeds the maximum length of 100000 characters.';
  }
  return null;
}

function extractError(body: unknown, fallback: string): string {
  if (body && typeof body === 'object' && !Array.isArray(body)) {
    const message = (body as Record<string, unknown>).error;
    if (typeof message === 'string' && message.trim()) return message;
  }
  return fallback;
}

export async function fetchHumanTaskWorkspace(
  taskId: string,
  fetcher: typeof fetch = fetch
): Promise<HumanTaskWorkspaceView> {
  const res = await fetcher(`/api/substrate/human-tasks/${encodeURIComponent(taskId)}/workspace`);
  const body: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    throw new Error(extractError(body, 'Unable to load the human task workspace.'));
  }
  return body as HumanTaskWorkspaceView;
}

export async function claimHumanTask(
  taskId: string,
  options: { leaseSeconds?: number } = {},
  fetcher: typeof fetch = fetch
): Promise<HumanTaskClaimResponse> {
  const res = await fetcher(`/api/substrate/human-tasks/${encodeURIComponent(taskId)}/claim`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(options.leaseSeconds ? { leaseSeconds: options.leaseSeconds } : {}),
  });
  const body: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    throw new Error(extractError(body, 'Unable to claim this human task.'));
  }
  return body as HumanTaskClaimResponse;
}

export async function submitHumanTaskResult(
  taskId: string,
  payload: { claimToken: string; result: { content: string }; summary?: string },
  fetcher: typeof fetch = fetch
): Promise<HumanTaskSubmissionResponse> {
  const res = await fetcher(`/api/substrate/human-tasks/${encodeURIComponent(taskId)}/submit`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const body: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    throw new Error(extractError(body, 'Unable to submit the human task result.'));
  }
  return body as HumanTaskSubmissionResponse;
}

export async function releaseHumanTaskClaim(
  taskId: string,
  claimToken: string,
  fetcher: typeof fetch = fetch
): Promise<void> {
  const res = await fetcher(`/api/substrate/human-tasks/${encodeURIComponent(taskId)}/release`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ claimToken }),
  });
  const body: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    throw new Error(extractError(body, 'Unable to release the human task claim.'));
  }
}
