import type { ActiveTab, AtaxModuleId } from '../types/substrate';

export interface AtaxModuleSubView {
  tab: ActiveTab;
  label: string;
  description: string;
}

export interface AtaxModuleDefinition {
  id: AtaxModuleId;
  name: string;
  tagline: string;
  accentColor: string;
  defaultTab: ActiveTab;
  subViews: readonly AtaxModuleSubView[];
}

/**
 * Canonical ATAX 3.0 frontend module organization.
 *
 * Groups existing substrate views under the six canonical ATAX 3.0 modules
 * (Techne, Neura, Hydra, Terra, Ferna, Agora) without altering backend APIs
 * or breaking legacy `?tab=` deep links.
 */
export const ATAX_FRONTEND_MODULES: readonly AtaxModuleDefinition[] = Object.freeze([
  {
    id: 'techne',
    name: 'Techne',
    tagline: 'Workflows, Capabilities & Execution',
    accentColor: '#38BDF8',
    defaultTab: 'workflows',
    subViews: [
      {
        tab: 'workflows',
        label: 'Workflows',
        description: 'Reusable Workflow definitions, Goal-scoped Workflow instances, and heterogeneous module graphs.',
      },
      {
        tab: 'skills',
        label: 'Capabilities',
        description: 'Registered stock and custom capabilities, endpoints, scripts, and skills.',
      },
    ],
  },
  {
    id: 'neura',
    name: 'Neura',
    tagline: 'Brains, Context & Intelligence',
    accentColor: '#A855F7',
    defaultTab: 'brains',
    subViews: [
      {
        tab: 'brains',
        label: 'Brains',
        description: 'Working Brains, Vision/Goal graphs, semantic fabric, and context viewports.',
      },
      {
        tab: 'intelligence',
        label: 'Intelligence Router',
        description: 'Model scoring, provider capacity, and inference routing.',
      },
    ],
  },
  {
    id: 'hydra',
    name: 'Hydra',
    tagline: 'Hydrive Storage, Repos & Artifacts',
    accentColor: '#F59E0B',
    defaultTab: 'hydra',
    subViews: [
      {
        tab: 'hydra',
        label: 'Hydrives',
        description: 'Primary and mirrored storage shards across Git, buckets, databases, and physical volumes.',
      },
    ],
  },
  {
    id: 'terra',
    name: 'Terra',
    tagline: 'Burrow Runtime & Deployments',
    accentColor: '#10B981',
    defaultTab: 'terra',
    subViews: [
      {
        tab: 'terra',
        label: 'Burrows',
        description: 'Deployed application Burrows, runtime controls, and capability links.',
      },
      {
        tab: 'deployments',
        label: 'Deployments',
        description: 'Active ATAX control-plane deployments and worker telemetry.',
      },
    ],
  },
  {
    id: 'ferna',
    name: 'Ferna',
    tagline: 'Furnace Build, Compute & Scripts',
    accentColor: '#FB923C',
    defaultTab: 'ferna',
    subViews: [
      {
        tab: 'ferna',
        label: 'Furnaces',
        description: 'Build, compile, and compute Furnaces backed by CI, container, and worker shards.',
      },
    ],
  },
  {
    id: 'agora',
    name: 'Agora',
    tagline: 'Messaging & Collaboration',
    accentColor: '#EC4899',
    defaultTab: 'messages',
    subViews: [
      {
        tab: 'messages',
        label: 'Messages',
        description: 'Remote worker messaging, group chats, polls, and operator collaboration.',
      },
    ],
  },
]);

export const ATAX_MODULE_BY_ID: Record<AtaxModuleId, AtaxModuleDefinition> =
  ATAX_FRONTEND_MODULES.reduce(
    (acc, mod) => {
      acc[mod.id] = mod;
      return acc;
    },
    {} as Record<AtaxModuleId, AtaxModuleDefinition>
  );

export function getAtaxModuleForTab(tab: ActiveTab | 'local'): AtaxModuleDefinition | null {
  if (tab === 'master' || tab === 'settings' || tab === 'local') return null;
  return (
    ATAX_FRONTEND_MODULES.find((mod) => mod.subViews.some((sv) => sv.tab === tab)) ?? null
  );
}

export function resolveModuleTabParam(rawParam: string | null): ActiveTab | 'local' | null {
  if (!rawParam) return null;
  const normalized = rawParam.trim().toLowerCase();
  if (normalized === 'master' || normalized === 'home' || normalized === 'screensaver') return 'master';
  if (normalized === 'techne') return 'workflows';
  if (normalized === 'neura' || normalized === 'visions') return 'brains';
  if (normalized === 'agora' || normalized === 'browser') return 'messages';
  if (normalized === 'worksockets') return 'ferna';
  return normalized as ActiveTab | 'local';
}

/**
 * Replaces legacy "Capability Workflow(s)" user-facing phrases with canonical
 * Techne "Workflow(s)" terminology while preserving surrounding casing/text.
 */
export function normalizeWorkflowTerminology(text: string): string {
  return text
    .replace(/\bCapability Workflows\b/g, 'Workflows')
    .replace(/\bCapability Workflow\b/g, 'Workflow')
    .replace(/\bcapability workflows\b/gi, (match) =>
      match[0] === 'C' ? 'Workflows' : 'workflows'
    )
    .replace(/\bcapability workflow\b/gi, (match) =>
      match[0] === 'C' ? 'Workflow' : 'workflow'
    );
}
