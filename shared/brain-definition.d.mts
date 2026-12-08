export const BRAIN_DEFINITION_VERSION: number;
export const EPISODIC_RETENTION_DAYS: number;
export const EPISODIC_RETENTION_MS: number;
export const WORKING_BRAIN_SCOPE_PREFIX: string;

export type BrainKind = 'long_term' | 'working' | 'episodic';
export type BrainMountOp = 'add' | 'subtract';

export interface BrainMountRecord {
  brainId: string;
  name: string;
  color?: string;
  op: BrainMountOp;
  weight: number;
  mountedAt: string;
}

export interface BrainDistortionMask {
  id: string;
  name: string;
  anchorTags: string[];
  intensity: number;
  radius: number;
  invert: boolean;
  targetBrainId: string | null;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface BrainWarpPair {
  tagA: string;
  tagB: string;
  strength: number;
  source: 'proximity' | 'edge';
}

export interface BrainDistortionDelta {
  dims: number;
  pinnedTagCount: number;
  pinnedTags: string[];
  tagDeltas64: Record<string, number[]>;
  warpPairs: BrainWarpPair[];
  versionHash: string;
}

export interface BrainGraphSlice {
  viewport: { x: number; y: number; zoom: number } | null;
  nodeLayouts: Record<string, { x: number; y: number; seed?: number }>;
  customNodes: Record<string, unknown>[];
  stickyNotes: Record<string, unknown>[];
  edges: Record<string, unknown>[];
  attachedCapabilities: Record<string, unknown>[];
  groupBoxes: Record<string, unknown>[];
  branchingNodes: Record<string, unknown>[];
}

export interface BrainDefinition {
  schemaVersion: number;
  id: string;
  name: string;
  description: string;
  kind: BrainKind;
  scopeKey: string;
  color: string;
  tags: string[];
  isDefault: boolean;
  mounts: BrainMountRecord[];
  masks: BrainDistortionMask[];
  graph: BrainGraphSlice;
  distortion: BrainDistortionDelta;
  createdAt: string;
  updatedAt: string;
  archivedAt?: string;
  expiresAt?: string;
}

export function normalizeBrainMount(raw: unknown): BrainMountRecord | null;
export function normalizeBrainMask(raw: unknown): BrainDistortionMask | null;
export function evaluateMaskGainForTag(
  tagSlug: string,
  baseVec: number[] | null | undefined,
  masks?: BrainDistortionMask[],
): number;
export function extractSparseDistortionDelta(fabric: object | null | undefined): BrainDistortionDelta;
export function buildBrainDefinition(
  meta?: Record<string, unknown>,
  graphSlice?: Partial<BrainGraphSlice>,
  fabric?: object | null,
): BrainDefinition;
export function composeBrainDistortions(
  localFabric?: object | null,
  mountedItems?: Array<{
    brainId: string;
    name?: string;
    op?: BrainMountOp;
    weight?: number;
    distortion?: BrainDistortionDelta | null;
  }>,
  masks?: BrainDistortionMask[],
): Record<string, unknown>;
export function pruneEpisodicHistory<T extends { id?: string; archivedAt?: string; updatedAt?: string; createdAt?: string }>(
  history?: T[],
  nowMs?: number,
  retentionDays?: number,
): T[];
