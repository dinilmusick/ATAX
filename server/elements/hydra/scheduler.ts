/**
 * Hydra Durable Bounded Scheduler.
 *
 * Replaces request-bound or unreferenced schedule configs with a durable,
 * resumable, checkpointed execution path wired directly to Cloudflare Worker
 * `scheduled()` cron ticks and `/api/hydra/sync/scheduled-tick`.
 *
 * Stages per cycle (each bounded and checkpointed to `hydra_scheduler_checkpoints`):
 *   1. `inventory`   — Incremental account-wide provider discovery & content scan
 *   2. `reconcile`   — Logical asset hierarchy & policy reconciliation
 *   3. `inter_drive` — Inter-drive primary -> backup drive replication & verification
 *   4. `intra_drive` — Cross-class intra-drive backup & independent checksum verification
 *   5. `verify`      — Two-plane coverage & honest health audit, advance `next_due_at`
 */

import type {
  HydraInventoryStore,
  HydraSchedulerCheckpointRecord,
  HydraSchedulerStage,
} from './inventory.ts';

export interface HydraScheduledStageCallbacks {
  runInventoryStage: (params: {
    ownerSubject: string;
    driveId: string;
    dryRun: boolean;
    maxBatchSize: number;
    checkpoint: Record<string, unknown>;
  }) => Promise<{ completed: boolean; summary: Record<string, unknown>; nextCheckpoint?: Record<string, unknown> }>;

  runReconcileStage: (params: {
    ownerSubject: string;
    driveId: string;
    dryRun: boolean;
    checkpoint: Record<string, unknown>;
  }) => Promise<{ completed: boolean; summary: Record<string, unknown>; nextCheckpoint?: Record<string, unknown> }>;

  runInterDriveStage: (params: {
    ownerSubject: string;
    driveId: string;
    dryRun: boolean;
    maxBatchSize: number;
    checkpoint: Record<string, unknown>;
  }) => Promise<{ completed: boolean; summary: Record<string, unknown>; nextCheckpoint?: Record<string, unknown> }>;

  runIntraDriveStage: (params: {
    ownerSubject: string;
    driveId: string;
    dryRun: boolean;
    maxBatchSize: number;
    checkpoint: Record<string, unknown>;
  }) => Promise<{ completed: boolean; summary: Record<string, unknown>; nextCheckpoint?: Record<string, unknown> }>;

  runVerifyStage: (params: {
    ownerSubject: string;
    driveId: string;
    dryRun: boolean;
  }) => Promise<{ completed: boolean; summary: Record<string, unknown> }>;
}

export interface HydraSchedulerCycleOptions {
  driveId: string;
  ownerSubject: string;
  scheduleMode?: HydraSchedulerCheckpointRecord['scheduleMode'];
  intervalMinutes?: number;
  force?: boolean;
  dryRun?: boolean;
  maxBatchSize?: number;
  /** Optional stage limit for bounded execution / restart-resume testing. */
  maxStagesThisTick?: number;
}

export interface HydraSchedulerCycleResult {
  triggered: boolean;
  resumed: boolean;
  cycleCompleted: boolean;
  runId: string | null;
  stagesExecuted: HydraSchedulerStage[];
  nextStage: HydraSchedulerStage;
  cycleCount: number;
  lastRunCompletedAt: string | null;
  nextDueAt: string | null;
  reason?: string;
  stageSummaries: Record<string, unknown>;
  checkpoint: HydraSchedulerCheckpointRecord;
}

const ORDERED_STAGES: readonly HydraSchedulerStage[] = [
  'inventory',
  'reconcile',
  'inter_drive',
  'intra_drive',
  'verify',
];

export class HydraDurableScheduler {
  private readonly store: HydraInventoryStore;
  private readonly callbacks: HydraScheduledStageCallbacks;
  private readonly nowFn: () => Date;

  constructor(options: {
    store: HydraInventoryStore;
    callbacks: HydraScheduledStageCallbacks;
    nowFn?: () => Date;
  }) {
    this.store = options.store;
    this.callbacks = options.callbacks;
    this.nowFn = options.nowFn || (() => new Date());
  }

  async getCheckpoint(
    driveId: string,
    ownerSubject: string,
    defaults?: { scheduleMode?: HydraSchedulerCheckpointRecord['scheduleMode']; intervalMinutes?: number }
  ): Promise<HydraSchedulerCheckpointRecord> {
    const existing = await this.store.getSchedulerCheckpoint(driveId);
    if (existing) return existing;
    const nowIso = this.nowFn().toISOString();
    const initial: HydraSchedulerCheckpointRecord = {
      driveId,
      ownerSubject,
      scheduleMode: defaults?.scheduleMode || 'daily',
      intervalMinutes: Math.max(5, defaults?.intervalMinutes ?? 1440),
      lastRunId: null,
      lastRunStartedAt: null,
      lastRunCompletedAt: null,
      nextDueAt: nowIso,
      cycleCount: 0,
      activeStage: 'idle',
      stageCheckpoint: {},
      leaseId: null,
      leaseExpiresAt: null,
      consecutiveFailures: 0,
      lastErrorCode: null,
      lastErrorMessage: null,
      updatedAt: nowIso,
    };
    return this.store.upsertSchedulerCheckpoint(initial);
  }

  /**
   * Execute a bounded, checkpointed scheduler tick if the drive is due OR has an
   * in-progress interrupted stage to resume.
   */
  async runTickIfDue(options: HydraSchedulerCycleOptions): Promise<HydraSchedulerCycleResult> {
    const now = this.nowFn();
    const nowIso = now.toISOString();
    const nowMs = now.getTime();
    let checkpoint = await this.getCheckpoint(options.driveId, options.ownerSubject, {
      scheduleMode: options.scheduleMode,
      intervalMinutes: options.intervalMinutes,
    });

    if (options.scheduleMode && options.scheduleMode !== checkpoint.scheduleMode) {
      checkpoint = await this.store.upsertSchedulerCheckpoint({
        ...checkpoint,
        scheduleMode: options.scheduleMode,
        intervalMinutes: Math.max(5, options.intervalMinutes ?? checkpoint.intervalMinutes),
        updatedAt: nowIso,
      });
    }

    const isResuming = checkpoint.activeStage !== 'idle';
    if (!options.force && !isResuming) {
      if (checkpoint.scheduleMode === 'manual') {
        return {
          triggered: false,
          resumed: false,
          cycleCompleted: false,
          runId: null,
          stagesExecuted: [],
          nextStage: 'idle',
          cycleCount: checkpoint.cycleCount,
          lastRunCompletedAt: checkpoint.lastRunCompletedAt,
          nextDueAt: checkpoint.nextDueAt,
          reason: 'Schedule mode is manual.',
          stageSummaries: {},
          checkpoint,
        };
      }
      if (checkpoint.nextDueAt && Date.parse(checkpoint.nextDueAt) > nowMs) {
        return {
          triggered: false,
          resumed: false,
          cycleCompleted: false,
          runId: null,
          stagesExecuted: [],
          nextStage: 'idle',
          cycleCount: checkpoint.cycleCount,
          lastRunCompletedAt: checkpoint.lastRunCompletedAt,
          nextDueAt: checkpoint.nextDueAt,
          reason: `Next scheduled cycle is due at ${checkpoint.nextDueAt}.`,
          stageSummaries: {},
          checkpoint,
        };
      }
    }

    const runId = isResuming && checkpoint.lastRunId
      ? checkpoint.lastRunId
      : `hsched_${nowMs.toString(36)}_${checkpoint.cycleCount + 1}`;
    const startIdx = isResuming ? Math.max(0, ORDERED_STAGES.indexOf(checkpoint.activeStage)) : 0;
    const maxStages = Math.max(1, options.maxStagesThisTick ?? ORDERED_STAGES.length);
    const maxBatchSize = Math.max(1, Math.min(200, options.maxBatchSize ?? 50));
    const dryRun = Boolean(options.dryRun);

    const leaseId = `lease_${nowMs.toString(36)}`;
    const leaseExpiresAt = new Date(nowMs + 10 * 60_000).toISOString();

    if (!dryRun) {
      checkpoint = await this.store.upsertSchedulerCheckpoint({
        ...checkpoint,
        lastRunId: runId,
        lastRunStartedAt: isResuming ? checkpoint.lastRunStartedAt || nowIso : nowIso,
        activeStage: ORDERED_STAGES[startIdx],
        leaseId,
        leaseExpiresAt,
        updatedAt: nowIso,
      });
    }

    const stagesExecuted: HydraSchedulerStage[] = [];
    const stageSummaries: Record<string, unknown> = {};
    let currentIdx = startIdx;
    let stageCheckpoint = { ...(checkpoint.stageCheckpoint || {}) };

    try {
      while (currentIdx < ORDERED_STAGES.length && stagesExecuted.length < maxStages) {
        const stage = ORDERED_STAGES[currentIdx];
        let outcome: { completed: boolean; summary: Record<string, unknown>; nextCheckpoint?: Record<string, unknown> };

        if (stage === 'inventory') {
          outcome = await this.callbacks.runInventoryStage({
            ownerSubject: options.ownerSubject,
            driveId: options.driveId,
            dryRun,
            maxBatchSize,
            checkpoint: stageCheckpoint,
          });
        } else if (stage === 'reconcile') {
          outcome = await this.callbacks.runReconcileStage({
            ownerSubject: options.ownerSubject,
            driveId: options.driveId,
            dryRun,
            checkpoint: stageCheckpoint,
          });
        } else if (stage === 'inter_drive') {
          outcome = await this.callbacks.runInterDriveStage({
            ownerSubject: options.ownerSubject,
            driveId: options.driveId,
            dryRun,
            maxBatchSize,
            checkpoint: stageCheckpoint,
          });
        } else if (stage === 'intra_drive') {
          outcome = await this.callbacks.runIntraDriveStage({
            ownerSubject: options.ownerSubject,
            driveId: options.driveId,
            dryRun,
            maxBatchSize,
            checkpoint: stageCheckpoint,
          });
        } else {
          outcome = await this.callbacks.runVerifyStage({
            ownerSubject: options.ownerSubject,
            driveId: options.driveId,
            dryRun,
          });
        }

        stagesExecuted.push(stage);
        stageSummaries[stage] = outcome.summary;
        stageCheckpoint = outcome.nextCheckpoint ? { ...stageCheckpoint, ...outcome.nextCheckpoint } : stageCheckpoint;

        if (!outcome.completed) {
          // Bounded stage needs another tick to continue from its durable cursor
          if (!dryRun) {
            checkpoint = await this.store.upsertSchedulerCheckpoint({
              ...checkpoint,
              activeStage: stage,
              stageCheckpoint,
              leaseId: null,
              leaseExpiresAt: null,
              updatedAt: this.nowFn().toISOString(),
            });
          }
          return {
            triggered: true,
            resumed: isResuming,
            cycleCompleted: false,
            runId,
            stagesExecuted,
            nextStage: stage,
            cycleCount: checkpoint.cycleCount,
            lastRunCompletedAt: checkpoint.lastRunCompletedAt,
            nextDueAt: checkpoint.nextDueAt,
            stageSummaries,
            checkpoint,
          };
        }

        currentIdx += 1;
        const nextStage: HydraSchedulerStage =
          currentIdx < ORDERED_STAGES.length ? ORDERED_STAGES[currentIdx] : 'idle';

        if (!dryRun && nextStage !== 'idle') {
          checkpoint = await this.store.upsertSchedulerCheckpoint({
            ...checkpoint,
            activeStage: nextStage,
            stageCheckpoint,
            updatedAt: this.nowFn().toISOString(),
          });
        }
      }

      const cycleCompleted = currentIdx >= ORDERED_STAGES.length;
      const finishedAt = this.nowFn();
      const finishedIso = finishedAt.toISOString();
      const nextDueAt = cycleCompleted
        ? new Date(finishedAt.getTime() + checkpoint.intervalMinutes * 60_000).toISOString()
        : checkpoint.nextDueAt;
      const nextStage: HydraSchedulerStage = cycleCompleted ? 'idle' : ORDERED_STAGES[currentIdx];

      if (!dryRun) {
        checkpoint = await this.store.upsertSchedulerCheckpoint({
          ...checkpoint,
          activeStage: nextStage,
          stageCheckpoint: cycleCompleted ? {} : stageCheckpoint,
          lastRunCompletedAt: cycleCompleted ? finishedIso : checkpoint.lastRunCompletedAt,
          nextDueAt,
          cycleCount: cycleCompleted ? checkpoint.cycleCount + 1 : checkpoint.cycleCount,
          leaseId: null,
          leaseExpiresAt: null,
          consecutiveFailures: 0,
          lastErrorCode: null,
          lastErrorMessage: null,
          updatedAt: finishedIso,
        });
      }

      return {
        triggered: true,
        resumed: isResuming,
        cycleCompleted,
        runId,
        stagesExecuted,
        nextStage,
        cycleCount: checkpoint.cycleCount,
        lastRunCompletedAt: checkpoint.lastRunCompletedAt,
        nextDueAt: checkpoint.nextDueAt,
        stageSummaries,
        checkpoint,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Hydra scheduled stage failed.';
      const code = (err as { code?: string })?.code || 'SCHEDULER_STAGE_ERROR';
      if (!dryRun) {
        checkpoint = await this.store.upsertSchedulerCheckpoint({
          ...checkpoint,
          activeStage: ORDERED_STAGES[currentIdx] || 'inventory',
          stageCheckpoint,
          leaseId: null,
          leaseExpiresAt: null,
          consecutiveFailures: checkpoint.consecutiveFailures + 1,
          lastErrorCode: code,
          lastErrorMessage: msg.slice(0, 300),
          updatedAt: this.nowFn().toISOString(),
        });
      }
      throw err;
    }
  }
}
