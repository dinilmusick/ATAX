import type { AtaxWorkerRecord, AtaxWorkerRegistry } from './ataxWorkerRegistry';

export interface AtaxWorkerRuntime {
  getWorker(): AtaxWorkerRecord | null;
  register(metadata?: Record<string, unknown>): Promise<AtaxWorkerRecord>;
  heartbeat(activeInvocations?: number, metadata?: Record<string, unknown>): Promise<AtaxWorkerRecord>;
}

/**
 * Cloudflare Worker lifecycle boundary.
 *
 * APP_URL identifies a deployment. The caller owns when registration and
 * heartbeat execution occurs (for example boot/request/scheduled hooks).
 * This module deliberately does not create a resident scheduler.
 */
export function createAtaxWorkerRuntime(
  registry: AtaxWorkerRegistry,
  appUrl: string,
): AtaxWorkerRuntime {
  let worker: AtaxWorkerRecord | null = null;

  return {
    getWorker: () => worker,

    async register(metadata = {}) {
      worker = await registry.register(appUrl, metadata);
      return worker;
    },

    async heartbeat(activeInvocations, metadata) {
      if (!worker) {
        worker = await registry.register(appUrl, metadata ?? {});
        return worker;
      }
      worker = await registry.heartbeat(worker.worker_id, activeInvocations, metadata);
      return worker;
    },
  };
}
