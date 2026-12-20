import {
  TECHNE_WORKFLOW_BURROW_SPEC,
  buildTechneBurrowSeedInput,
  isPersistentProtectedBurrow,
} from '../../../shared/elements/terra/contract.mjs';
import type { TerraService } from './service.ts';
import { TerraServiceError } from './service.ts';
import {
  syncBurrowToTechneCapability,
  type AutoCapabilitySyncResult,
} from './burrowCapabilitySync.ts';

export interface TechneBurrowEnsureResult {
  burrow: Record<string, unknown>;
  created: boolean;
  persistent: true;
  managedBy: 'terra';
  canonicalExecutor: 'techne';
  routingEngine: 'gravity';
  autoCapability: AutoCapabilitySyncResult | null;
}

function resolveDefaultTechneAppUrl(
  env?: Record<string, string | undefined>,
  explicitUrl?: string | null
): string | null {
  const candidates = [
    explicitUrl,
    env?.ATAX_DASHBOARD_ORIGIN,
    env?.ATAX_API_ORIGIN,
    env?.__appOrigin,
    env?.APP_URL,
  ];
  for (const candidate of candidates) {
    const clean = String(candidate || '').trim().replace(/\/+$/, '');
    if (clean && /^https?:\/\//i.test(clean)) return clean;
  }
  return null;
}

/**
 * Finds the persistent, Terra-managed Techne Burrow in the owner's Terra overview.
 */
export async function getPersistentTechneBurrow(
  service: TerraService,
  ownerKey = 'default'
): Promise<Record<string, unknown> | null> {
  const overview = (await service.getOverview(ownerKey)) as unknown as {
    burrows?: Array<Record<string, unknown>>;
  };
  const burrows = Array.isArray(overview?.burrows) ? overview.burrows : [];
  const match = burrows.find(
    (b) => String(b?.slug || '').trim().toLowerCase() === TECHNE_WORKFLOW_BURROW_SPEC.slug
  );
  return match || null;
}

/**
 * Idempotently ensures the persistent, Terra-managed Techne Burrow exists for the
 * Techne Workflow application/runtime, while preserving Techne as the canonical
 * Workflow executor and reusing PR #2025's syncBurrowToTechneCapability.
 */
export async function ensurePersistentTechneBurrow(
  service: TerraService,
  env?: Record<string, string | undefined>,
  options: {
    ownerKey?: string;
    appUrl?: string | null;
    coreRepoUrl?: string | null;
    furnaceId?: string | null;
    autoRegisterCapability?: boolean;
  } = {}
): Promise<TechneBurrowEnsureResult> {
  const ownerKey = options.ownerKey || 'default';
  const existing = await getPersistentTechneBurrow(service, ownerKey);
  if (existing) {
    return {
      burrow: existing,
      created: false,
      persistent: true,
      managedBy: 'terra',
      canonicalExecutor: 'techne',
      routingEngine: 'gravity',
      autoCapability: null,
    };
  }

  const resolvedAppUrl = resolveDefaultTechneAppUrl(env, options.appUrl);
  const seed = buildTechneBurrowSeedInput({
    appUrl: resolvedAppUrl,
    coreRepoUrl: options.coreRepoUrl ?? 'https://github.com/dinilmusick/ATAX',
    furnaceId: options.furnaceId ?? null,
  });

  const burrow = (await service.createBurrow(seed, ownerKey)) as unknown as {
    id: string;
    slug?: string;
    name: string;
    description?: string | null;
    appUrl?: string | null;
    coreRepoUrl?: string | null;
    furnaceId?: string | null;
    [k: string]: unknown;
  };

  const autoCapability = await syncBurrowToTechneCapability(env, service, burrow, {
    ...seed,
    autoRegisterCapability: options.autoRegisterCapability,
  });

  return {
    burrow,
    created: true,
    persistent: true,
    managedBy: 'terra',
    canonicalExecutor: 'techne',
    routingEngine: 'gravity',
    autoCapability,
  };
}

/**
 * Guards persistent, Terra-managed system Burrows (such as the Techne Workflow
 * Runtime Burrow) against accidental deletion or pausing while allowing health
 * checks, redeploys, restarts, and resumes.
 */
export async function guardProtectedBurrowMutation(
  service: TerraService,
  burrowId: string,
  mutationKind: 'delete' | 'pause',
  ownerKey = 'default'
): Promise<void> {
  const overview = (await service.getOverview(ownerKey)) as unknown as {
    burrows?: Array<Record<string, unknown>>;
  };
  const burrows = Array.isArray(overview?.burrows) ? overview.burrows : [];
  const target = burrows.find(
    (b) =>
      String(b?.id || '') === burrowId ||
      String(b?.slug || '').trim().toLowerCase() === burrowId.trim().toLowerCase()
  );
  if (!target) return;
  if (isPersistentProtectedBurrow(target)) {
    throw new TerraServiceError(
      `Cannot ${mutationKind} persistent Terra-managed Burrow "${String(target.name || target.slug || burrowId)}". Techne remains the canonical Workflow executor; use health_check, redeploy, or restart instead.`,
      409,
      'PERSISTENT_BURROW_PROTECTED'
    );
  }
}
