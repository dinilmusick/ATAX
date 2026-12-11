export const WORKING_BRAIN_SESSION_CONTRACT_VERSION: 'working-brain-session-v1';
export const WORKING_BRAIN_MAX_MOUNTS: 8;
export const WORKING_BRAIN_DEFAULT_CONTEXT_BUDGET_CHARS: 8000;
export const WORKING_BRAIN_HARD_CONTEXT_BUDGET_CHARS: 12000;
export const WORKING_BRAIN_HISTORY_RETENTION_DAYS: 30;
export const WORKING_BRAIN_COMPLETION_GRACE_MS: number;

export class WorkingBrainSessionError extends Error {
  code: string;
  details: Record<string, unknown>;
  constructor(code: string, message: string, details?: Record<string, unknown>);
}

export function buildWorkingBrainSelectionMenu(workingBrains?: Array<Record<string, unknown>>): Record<string, unknown>;
export function assertWorkingBrainSelected(sessionBinding: Record<string, unknown>): string;
export function assertWorkingBrainSessionMatch(sessionBinding: Record<string, unknown>, requestedBrainId?: string | null): string;
export function assertWorkingBrainMountLimit(mounts?: unknown[], requestedMax?: number): { mounted_count: number; max_mounted_brains: number };
export function boundWorkingBrainContextBudget(requestedChars?: number): { requested_chars: number; max_chars: number; hard_max_chars: number; clamped: boolean };
export function computeWorkingBrainCriticalPathDeadline(input?: { visions?: Array<Record<string, unknown>>; startedAt: string }): {
  deadline_at: string | null;
  critical_path_duration_ms: number;
  path_vision_ids: string[];
  unknown_duration_vision_ids: string[];
};
export function evaluateWorkingBrainLifecycle(input?: {
  deadlineAt?: string | null;
  allWorkComplete?: boolean;
  nowMs?: number;
  completedAt?: string | null;
  graceMs?: number;
}): Record<string, unknown>;
