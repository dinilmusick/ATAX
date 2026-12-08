import type {
  ActivityState,
  EvalStatus,
  NodeIconPreferences,
  NodeTypeKey,
  TaskOccupancyInfo,
  WorkSocketTaskRecord,
  WorkSocketWorkerRecord,
} from '../types/substrate';

export type IconSemanticState = 'idle' | 'active' | 'finished' | 'blocked';

export type SpriteIconPackId =
  | 'agent-bot'
  | 'human-engineer'
  | 'explorer-bot'
  | 'wing-drone'
  | 'cyber-crawler'
  | 'vision-beacon'
  | 'goal-flag'
  | 'system-core'
  | 'gear-engine'
  | 'eval-shield'
  | 'magic-orb'
  | 'star-coin'
  | 'flame-forge'
  | 'starship-craft';

export type SpriteIconCategory = 'character' | 'objective' | 'system' | 'effect';

export type SpriteRoleKey =
  | NodeTypeKey
  | 'worksocket_task'
  | 'worksocket_agent_task'
  | 'worksocket_human_task'
  | 'worksocket_coord_task'
  | 'worksocket_worker'
  | 'capability_tile'
  | 'unbound_agent'
  | 'bound_agent';

export interface SpriteIconPackSpec {
  id: SpriteIconPackId;
  label: string;
  category: SpriteIconCategory;
  sheetUrl: string;
  cols: number;
  rows: 4;
  frameSize: 64;
  fps: number;
  pixelated: boolean;
  rowsByState: Record<IconSemanticState, number>;
}

const STANDARD_ROWS: Record<IconSemanticState, number> = {
  idle: 0,
  active: 1,
  finished: 2,
  blocked: 3,
};

export const SPRITE_ICON_PACKS: readonly SpriteIconPackSpec[] = [
  {
    id: 'agent-bot',
    label: 'Agent Bot',
    category: 'character',
    sheetUrl: '/assets/sprites/agent-bot.png',
    cols: 4,
    rows: 4,
    frameSize: 64,
    fps: 7,
    pixelated: true,
    rowsByState: STANDARD_ROWS,
  },
  {
    id: 'human-engineer',
    label: 'Human Engineer',
    category: 'character',
    sheetUrl: '/assets/sprites/human-engineer.png',
    cols: 4,
    rows: 4,
    frameSize: 64,
    fps: 8,
    pixelated: true,
    rowsByState: STANDARD_ROWS,
  },
  {
    id: 'explorer-bot',
    label: 'Explorer Bot',
    category: 'character',
    sheetUrl: '/assets/sprites/explorer-bot.png',
    cols: 4,
    rows: 4,
    frameSize: 64,
    fps: 7,
    pixelated: true,
    rowsByState: STANDARD_ROWS,
  },
  {
    id: 'wing-drone',
    label: 'Wing Drone',
    category: 'character',
    sheetUrl: '/assets/sprites/wing-drone.png',
    cols: 4,
    rows: 4,
    frameSize: 64,
    fps: 8,
    pixelated: true,
    rowsByState: STANDARD_ROWS,
  },
  {
    id: 'cyber-crawler',
    label: 'Cyber Crawler',
    category: 'character',
    sheetUrl: '/assets/sprites/cyber-crawler.png',
    cols: 4,
    rows: 4,
    frameSize: 64,
    fps: 7,
    pixelated: true,
    rowsByState: STANDARD_ROWS,
  },
  {
    id: 'vision-beacon',
    label: 'Vision Beacon',
    category: 'objective',
    sheetUrl: '/assets/sprites/vision-beacon.png',
    cols: 4,
    rows: 4,
    frameSize: 64,
    fps: 6,
    pixelated: true,
    rowsByState: STANDARD_ROWS,
  },
  {
    id: 'goal-flag',
    label: 'Goal Flag',
    category: 'objective',
    sheetUrl: '/assets/sprites/goal-flag.png',
    cols: 4,
    rows: 4,
    frameSize: 64,
    fps: 6,
    pixelated: true,
    rowsByState: STANDARD_ROWS,
  },
  {
    id: 'system-core',
    label: 'System Core',
    category: 'system',
    sheetUrl: '/assets/sprites/system-core.png',
    cols: 4,
    rows: 4,
    frameSize: 64,
    fps: 7,
    pixelated: true,
    rowsByState: STANDARD_ROWS,
  },
  {
    id: 'gear-engine',
    label: 'Gear Engine',
    category: 'system',
    sheetUrl: '/assets/sprites/gear-engine.png',
    cols: 6,
    rows: 4,
    frameSize: 64,
    fps: 10,
    pixelated: false,
    rowsByState: STANDARD_ROWS,
  },
  {
    id: 'eval-shield',
    label: 'Eval Shield',
    category: 'system',
    sheetUrl: '/assets/sprites/eval-shield.png',
    cols: 6,
    rows: 4,
    frameSize: 64,
    fps: 9,
    pixelated: true,
    rowsByState: STANDARD_ROWS,
  },
  {
    id: 'magic-orb',
    label: 'Magic Orb',
    category: 'effect',
    sheetUrl: '/assets/sprites/magic-orb.png',
    cols: 6,
    rows: 4,
    frameSize: 64,
    fps: 8,
    pixelated: true,
    rowsByState: STANDARD_ROWS,
  },
  {
    id: 'star-coin',
    label: 'Star Coin',
    category: 'objective',
    sheetUrl: '/assets/sprites/star-coin.png',
    cols: 8,
    rows: 4,
    frameSize: 64,
    fps: 10,
    pixelated: false,
    rowsByState: STANDARD_ROWS,
  },
  {
    id: 'flame-forge',
    label: 'Flame Forge',
    category: 'effect',
    sheetUrl: '/assets/sprites/flame-forge.png',
    cols: 6,
    rows: 4,
    frameSize: 64,
    fps: 10,
    pixelated: false,
    rowsByState: STANDARD_ROWS,
  },
  {
    id: 'starship-craft',
    label: 'Starship Craft',
    category: 'character',
    sheetUrl: '/assets/sprites/starship-craft.png',
    cols: 4,
    rows: 4,
    frameSize: 64,
    fps: 9,
    pixelated: true,
    rowsByState: STANDARD_ROWS,
  },
] as const;

const PACK_MAP = new Map<string, SpriteIconPackSpec>(
  SPRITE_ICON_PACKS.map((pack) => [pack.id, pack])
);

export const DEFAULT_NODE_SPRITE_ICONS: Record<SpriteRoleKey, SpriteIconPackId> = {
  vision: 'vision-beacon',
  goal: 'goal-flag',
  task: 'agent-bot',
  agent_task: 'agent-bot',
  human_task: 'human-engineer',
  system: 'system-core',
  subsystem: 'gear-engine',
  capability: 'magic-orb',
  capability_aspect: 'gear-engine',
  sub_workflow: 'starship-craft',
  object_variable: 'star-coin',
  field_break: 'gear-engine',
  eval_node: 'eval-shield',
  attached_capability: 'magic-orb',
  script_node: 'flame-forge',
  task_checklist: 'goal-flag',
  multi_in_single_out: 'cyber-crawler',
  single_in_multi_out: 'wing-drone',
  fan_out: 'starship-craft',
  worksocket_task: 'explorer-bot',
  worksocket_agent_task: 'agent-bot',
  worksocket_human_task: 'human-engineer',
  worksocket_coord_task: 'wing-drone',
  worksocket_worker: 'cyber-crawler',
  capability_tile: 'magic-orb',
  unbound_agent: 'explorer-bot',
  bound_agent: 'agent-bot',
};

export function isValidSpriteIconPackId(value: unknown): value is SpriteIconPackId {
  return typeof value === 'string' && PACK_MAP.has(value);
}

export function getSpriteIconPack(
  packId?: string | null,
  fallbackRole: SpriteRoleKey = 'agent_task'
): SpriteIconPackSpec {
  if (packId && PACK_MAP.has(packId)) {
    return PACK_MAP.get(packId)!;
  }
  const fallbackId = DEFAULT_NODE_SPRITE_ICONS[fallbackRole] || 'agent-bot';
  return PACK_MAP.get(fallbackId) || SPRITE_ICON_PACKS[0];
}

export function isSpriteStateAnimated(state: IconSemanticState): boolean {
  return state === 'active';
}

const FINISHED_STATUSES = new Set([
  'completed',
  'complete',
  'done',
  'finalized',
  'verified',
  'pass',
  'passed',
]);

const BLOCKED_STATUSES = new Set([
  'blocked',
  'failed',
  'fail',
  'error',
  'abandoned',
  'cancelled',
  'canceled',
  'overdue',
  'disabled',
  'unhealthy',
  'archived',
  'deprecated',
]);

const RUNNING_STATUSES = new Set([
  'running',
  'in_progress',
  'active',
  'executing',
  'working',
]);

export interface ResolveNodeSpriteStateInput {
  status?: string | null;
  activityState?: ActivityState | null;
  leaseState?: TaskOccupancyInfo['leaseState'] | string | null;
  blocker?: string | null;
  isActive?: boolean;
  evalStatus?: EvalStatus | null;
  lastError?: string | null;
  hasError?: boolean;
  enabled?: boolean;
}

/**
 * Resolves the 4 semantic sprite states (`idle` | `active` | `finished` | `blocked`)
 * across graph nodes and WorkSocket tiles.
 * Only `active` animates frame-by-frame; `idle`, `finished`, and `blocked` stay static.
 */
export function resolveNodeSpriteState(input: ResolveNodeSpriteStateInput): IconSemanticState {
  const normalizedStatus = String(input.status || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '_');
  const normalizedLease = String(input.leaseState || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '_');
  const hasExplicitActivity = input.activityState !== undefined && input.activityState !== null;

  if (input.evalStatus === 'pass') {
    return input.isActive ? 'active' : 'finished';
  }
  if (input.evalStatus === 'fail') {
    return 'blocked';
  }

  const isLiveAgentActivity =
    input.activityState === 'agent_active' ||
    input.activityState === 'human_active' ||
    input.activityState === 'both_active';

  // Active running agents or live execution always animate unless blocked/disabled
  if (input.isActive === true || isLiveAgentActivity) {
    return 'active';
  }

  // Completed / verified nodes take finished state (even if a legacy lease expired)
  if (FINISHED_STATUSES.has(normalizedStatus)) {
    return 'finished';
  }

  // Explicitly blocked / errored / disabled / expired lease states
  if (
    input.enabled === false ||
    input.hasError === true ||
    Boolean(input.lastError && input.lastError.trim()) ||
    Boolean(input.blocker && input.blocker.trim()) ||
    input.activityState === 'blocked_error' ||
    BLOCKED_STATUSES.has(normalizedStatus) ||
    normalizedLease === 'lease_expired'
  ) {
    return 'blocked';
  }

  // When an entity has no explicit activityState summary (e.g. Systems, Subsystems,
  // or local custom nodes), active/running statuses with valid/unspecified leases are active.
  if (!hasExplicitActivity && RUNNING_STATUSES.has(normalizedStatus)) {
    if (normalizedLease === 'no_claim') {
      return 'idle';
    }
    return 'active';
  }

  return 'idle';
}

export function resolveWorkSocketTaskRole(task: Pick<WorkSocketTaskRecord, 'socketType' | 'taskRole' | 'executionActorType' | 'childCount'>): SpriteRoleKey {
  if (task.socketType === 'vision') return 'vision';
  if (task.socketType === 'goal') return 'goal';
  if (task.socketType === 'system') return 'system';
  if (task.socketType === 'subsystem') return 'subsystem';
  const roleLower = (task.taskRole || '').toLowerCase();
  if (task.executionActorType === 'human' || roleLower.includes('human')) {
    return 'worksocket_human_task';
  }
  if (roleLower.includes('coord') || roleLower.includes('parent') || task.childCount > 0) {
    return 'worksocket_coord_task';
  }
  return 'worksocket_agent_task';
}

export function resolveWorkSocketTileSpriteState(task: WorkSocketTaskRecord): IconSemanticState {
  return resolveNodeSpriteState({
    status: task.status,
    activityState: task.activityState,
    leaseState: task.occupancy?.leaseState,
    blocker: task.occupancy?.blocker,
  });
}

export function resolveWorkerTileSpriteState(worker: WorkSocketWorkerRecord): IconSemanticState {
  if (!worker.enabled) {
    return 'blocked';
  }
  if (worker.source === 'socket_invocation') {
    const expired =
      Boolean(worker.expiresAt) && Number.isFinite(Date.parse(worker.expiresAt!))
        ? Date.parse(worker.expiresAt!) <= Date.now()
        : false;
    return expired ? 'blocked' : 'active';
  }
  return 'idle';
}

export function getWorkSocketTileKey(taskId: string): string {
  return `worksocket_task:${taskId}`;
}

export function getWorkerTileKey(workerKey: string): string {
  return `worksocket_worker:${workerKey}`;
}

export function resolveNodeSpriteIconId(
  prefs: Partial<NodeIconPreferences> | null | undefined,
  roleOrType: SpriteRoleKey,
  entityId?: string | null
): SpriteIconPackId {
  const customById = entityId ? prefs?.byNodeId?.[entityId] : undefined;
  if (isValidSpriteIconPackId(customById)) {
    return customById;
  }
  const customByType = prefs?.byType?.[roleOrType];
  if (isValidSpriteIconPackId(customByType)) {
    return customByType;
  }
  return DEFAULT_NODE_SPRITE_ICONS[roleOrType] || 'agent-bot';
}

export interface SpriteRenderSpec {
  pack: SpriteIconPackSpec;
  state: IconSemanticState;
  row: number;
  cols: number;
  rows: number;
  animated: boolean;
  durationMs: number;
  sizePx: number;
  backgroundPositionStatic: string;
  backgroundSize: string;
}

export function getSpriteRenderSpec(
  packOrId: SpriteIconPackSpec | string | null | undefined,
  state: IconSemanticState,
  sizePx = 44
): SpriteRenderSpec {
  const pack =
    typeof packOrId === 'object' && packOrId !== null
      ? packOrId
      : getSpriteIconPack(packOrId);
  const clampedSize = Math.max(12, Math.round(sizePx));
  const row = pack.rowsByState[state] ?? 0;
  const animated = isSpriteStateAnimated(state);
  const durationMs = Math.max(240, Math.round((pack.cols / Math.max(1, pack.fps)) * 1000));

  return {
    pack,
    state,
    row,
    cols: pack.cols,
    rows: pack.rows,
    animated,
    durationMs,
    sizePx: clampedSize,
    backgroundPositionStatic: `0px ${row === 0 ? '0px' : `-${row * clampedSize}px`}`,
    backgroundSize: `${pack.cols * clampedSize}px ${pack.rows * clampedSize}px`,
  };
}
