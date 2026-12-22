export const CONNECTION_STATES: readonly string[];
export const EXECUTION_STATES: readonly string[];
export const DEFAULT_STALE_HEARTBEAT_SECONDS: number;

export interface LocalWorkerStore {
  listWorkers(opts?: { includeDuplicates?: boolean; staleAfterSeconds?: number | null }): Promise<Array<Record<string, any>>>;
  submitJob(input: Record<string, any>): Promise<Record<string, any>>;
  getJob(jobId: string, opts?: { reconcile?: boolean; nowMs?: number }): Promise<Record<string, any> | null>;
}

export function createLocalWorkerStore(
  env?: Record<string, any>,
  fetcher?: typeof fetch
): LocalWorkerStore;
