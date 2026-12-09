export const SEMANTIC_PROJECTION_VERSION: string;
export const SEMANTIC_WORLD_RADIUS: number;
export const WORKERS_AI_EMBEDDING_MODEL: string;

export interface SemanticCoordinate3D {
  x: number;
  y: number;
  z: number;
  projectionVersion: string;
  tagSignature: string;
  tagCount: number;
}

export function stemWord(raw: string): string;
export function normalizeSemanticSlug(raw: string): string;
export function resolveConceptsForTag(rawTag: string): string[];
export function isTagCoveredLocally(rawTag: string): boolean;
export function extractSubwordNgrams(word: string, maxNgrams?: number): string[];
export function buildSemanticFeatureMap(
  rawTags: ReadonlyArray<string | { slug?: string; weight?: number }>,
): Map<string, number>;
export function projectEmbeddingToUnit3D(embedding: ReadonlyArray<number>): [number, number, number] | null;
export function projectEmbeddingToUnitHD(embedding: ReadonlyArray<number>, dims?: number): number[] | null;
export function getCachedNeuralTagVector(rawTag: string): [number, number, number] | null;
export function getCachedNeuralTagVectorHD(rawTag: string): number[] | null;
export function setCachedNeuralTagVector(rawTag: string, vec3: [number, number, number]): void;
export function setCachedNeuralTagVectorHD(rawTag: string, vecHD: ReadonlyArray<number>): void;
export function clearNeuralTagVectorCache(): void;
export function resolveWorkersAINeuralVectors(
  rawTags: ReadonlyArray<string>,
  options?: {
    env?: { AI?: { run: (model: string, input: { text: string[] }) => Promise<{ data?: number[][] }> } };
    forceNeural?: boolean;
  },
): Promise<Record<string, [number, number, number]>>;
export function projectSemanticTagsTo3D(
  rawTags: ReadonlyArray<string | { slug?: string; weight?: number }>,
  options?: {
    worldRadius?: number;
    projectionVersion?: string;
    neuralVectors?: Record<string, [number, number, number]>;
  },
): SemanticCoordinate3D;
export function computeSemanticTagSimilarity(
  leftRaw: ReadonlyArray<string | { slug?: string; weight?: number }>,
  rightRaw: ReadonlyArray<string | { slug?: string; weight?: number }>,
  options?: {
    neuralVectors?: Record<string, [number, number, number]>;
  },
): {
  similarity: number | null;
  sharedTags: string[];
  sharedConcepts: string[];
};

export interface SemanticPortalLink {
  id: string;
  sourceId: string;
  sourceTitle: string;
  targetId: string;
  targetTitle: string;
  highDimSimilarity: number;
  distance2D: number;
  compressionRatio: number;
  sharedTags: string[];
  sharedConcepts: string[];
}

export interface SemanticFaultZone {
  id: string;
  sourceId: string;
  sourceTitle: string;
  targetId: string;
  targetTitle: string;
  highDimSimilarity: number;
  distance2D: number;
  distanceMultiplier: number;
  midX: number;
  midY: number;
  bisectorAngleDeg: number;
}

export interface SemanticDistortionAnalysis {
  evaluatedNodes: number;
  portalCount: number;
  faultZoneCount: number;
  portals: SemanticPortalLink[];
  faultZones: SemanticFaultZone[];
}

export function analyzeSemanticDistortion(
  nodes: ReadonlyArray<{
    id: string;
    title?: string;
    x: number;
    y: number;
    domainTags?: ReadonlyArray<string>;
  }>,
  options?: {
    portalMinSim?: number;
    portalMinDistance2D?: number;
    faultMaxDistance2D?: number;
    faultMaxSim?: number;
    maxPortals?: number;
    maxFaultZones?: number;
    referenceSpan2D?: number;
  },
): SemanticDistortionAnalysis;

export interface NestedSemanticCoordinate3D extends SemanticCoordinate3D {
  parentAlignment: number;
  nested: true;
}

export function projectNestedSemanticTagsTo3D(
  childRawTags: ReadonlyArray<string | { slug?: string; weight?: number }>,
  parentRawTags: ReadonlyArray<string | { slug?: string; weight?: number }>,
  options?: {
    worldRadius?: number;
    projectionVersion?: string;
    neuralVectors?: Record<string, [number, number, number]>;
    nodeSeed?: string;
  },
): NestedSemanticCoordinate3D;

export function applyConnectionSemanticWarp(
  nodes: ReadonlyArray<{ id: string; x: number; y: number; z?: number }>,
  edges: ReadonlyArray<{ source: string; target: string; weight?: number }>,
  options?: {
    couplingStrength?: number;
    iterations?: number;
  },
): {
  positionsById: Map<string, { id: string; x: number; y: number; z: number }>;
  edgePairsCount: number;
  edgeAffinityBoosts: Map<string, number>;
};

export const SEMANTIC_FABRIC_DIMS: number;
export const SEMANTIC_FABRIC_2D_SCALE: number;

export interface SemanticFabricNodePull {
  nodeId: string;
  kind: string;
  title: string;
  distance: number;
  pullWeight: number;
  viaEdge: boolean;
  tags: string[];
}

export interface SemanticFabricNodeState {
  id: string;
  kind: string;
  baseTags: string[];
  effectiveTags: Array<{ slug: string; weight: number }>;
  emergentTags?: Array<{ slug: string; similarity: number }>;
  pulledBy: SemanticFabricNodePull[];
  distortionMagnitude: number;
  distortedVector64: number[] | null;
  semanticPosition2D?: { x: number; y: number } | null;
}

export interface SemanticFabricDistortion {
  dims: number;
  proximityRadius: number;
  distortedTagCount: number;
  pairPullCount: number;
  coOccurrencePullCount?: number;
  tagVectors64: Record<string, number[]>;
  baseTagVectors64: Record<string, number[]>;
  tagPositions2D?: Record<string, { x: number; y: number }>;
  baseTagPositions2D?: Record<string, { x: number; y: number }>;
  nodeStatesById: Record<string, SemanticFabricNodeState>;
  warpedTagPairs: Array<{
    tagA: string;
    tagB: string;
    pullWeight: number;
    distance: number;
    viaEdge: boolean;
    viaCoOccurrence?: boolean;
  }>;
  warpPairs?: Array<{
    tagA: string;
    tagB: string;
    strength: number;
    source: string;
  }>;
}

export interface ProximityGhostWire {
  id: string;
  source: string;
  target: string;
  sourceHandle: string;
  targetHandle: string;
  sourceKind: string;
  targetKind: string;
  sourceTitle: string;
  targetTitle: string;
  distance: number;
  midpoint: { x: number; y: number };
  label: string;
  kind: 'sticky_context' | 'domain_flow' | string;
  reason: string;
}

export function projectVector64To2D(
  vec64: ReadonlyArray<number> | null | undefined,
  options?: { scale?: number },
): { x: number; y: number };
export function buildTagVector64(rawTag: string | { slug?: string }): number[] | null;
export function computeSemanticFabricDistortion(
  nodes: ReadonlyArray<{
    id: string;
    kind?: string;
    title?: string;
    name?: string;
    x?: number;
    y?: number;
    domainTags?: ReadonlyArray<string | { slug?: string }>;
  }>,
  edges?: ReadonlyArray<{ source: string; target: string; weight?: number }>,
  options?: {
    proximityRadius?: number;
    edgeBoost?: number;
    coOccurrenceBoost?: number;
    maxWarpAlpha?: number;
    extraCandidateTags?: ReadonlyArray<string | { slug?: string }>;
    parentContextTags?: ReadonlyArray<string | { slug?: string }>;
  },
): SemanticFabricDistortion;
export function computeSemanticFabricLayout2D(
  nodes: ReadonlyArray<{
    id: string;
    kind?: string;
    title?: string;
    name?: string;
    width?: number;
    height?: number;
    domainTags?: ReadonlyArray<string | { slug?: string }>;
  }>,
  edges?: ReadonlyArray<{ source: string; target: string; weight?: number }>,
  options?: {
    proximityRadius?: number;
    edgeBoost?: number;
    coOccurrenceBoost?: number;
    maxWarpAlpha?: number;
    composeFabric?: (localFabric: SemanticFabricDistortion) => SemanticFabricDistortion | null | undefined;
    resolveCollisions?: boolean;
    minGap?: number;
    extraCandidateTags?: ReadonlyArray<string | { slug?: string }>;
    parentContextTags?: ReadonlyArray<string | { slug?: string }>;
  },
): {
  positionsById: Record<string, { x: number; y: number; cx: number; cy: number }>;
  semanticCentersById: Record<string, { x: number; y: number }>;
  tagPositions2D: Record<string, { x: number; y: number }>;
  fabric: SemanticFabricDistortion;
};
export function computeDistortedFabricSimilarity(
  target:
    | ReadonlyArray<string | { slug?: string }>
    | { nodeId?: string; domainTags?: ReadonlyArray<string | { slug?: string }> },
  candidateRawTags: ReadonlyArray<string | { slug?: string }>,
  fabric?: SemanticFabricDistortion | null,
): {
  similarity: number;
  baseSimilarity: number;
  fabricBoost: number;
  matchedTags: string[];
  fabricMatchedTags: string[];
};
export function computeProximityGhostWires(
  nodes: ReadonlyArray<{
    id: string;
    kind?: string;
    noteType?: string;
    title?: string;
    name?: string;
    x?: number;
    y?: number;
    width?: number;
    height?: number;
  }>,
  existingEdges?: ReadonlyArray<{ source: string; target: string }>,
  options?: {
    magneticRadius?: number;
    maxWires?: number;
    focusNodeId?: string | null;
  },
): ProximityGhostWire[];

export interface BrainResonanceResult {
  brainId: string;
  name: string;
  score: number;
  threshold: number;
  meetsThreshold: boolean;
  recommendedWeight: number;
  isGuardrail: boolean;
  centroidSimilarity: number;
  matchedTags: string[];
  emergentMatches: Array<{ signalTag: string; brainTag: string; similarity: number }>;
}

export function computeBrainResonance64(
  signalTags: ReadonlyArray<string | { slug?: string }>,
  brainProfile: Record<string, unknown>,
  options?: {
    defaultThreshold?: number;
    guardrailThreshold?: number;
    minWeight?: number;
    maxWeight?: number;
  },
): BrainResonanceResult;
