/**
 * src/utils/domainSpace.ts
 * Pure, deterministic, zero-dependency semantic domain-space engine for ATAX.
 *
 * Implements:
 * - Canonical domain-tag normalization, alias resolution, provenance merge, and context extraction
 * - Versioned, deterministic, incremental 3D semantic projection (no hardcoded X/Y/Z categories)
 * - 3D spatial grid index (SpatialGrid3D) for sub-quadratic neighbor/culling/picking queries
 * - 3-dimension similarity engine reusing server/primitiveTypeVector.ts
 * - Idempotent hysteresis automatic grouping reusing GroupingBoxItem / GroupBoxNode
 * - Explainable domain-similarity capability autocomplete (never silently auto-attaches)
 * - Spatial search across visions and future entity classes
 */

import {
  comparePrimitiveTypeFields,
  type PrimitiveFieldDescriptor,
} from '../../server/primitiveTypeVector';
import {
  SEMANTIC_PROJECTION_VERSION,
  computeSemanticTagSimilarity,
  computeSemanticFabricDistortion,
  computeDistortedFabricSimilarity,
  computeProximityGhostWires,
  projectVector64To2D,
  computeSemanticFabricLayout2D,
  type SemanticFabricDistortion,
  type ProximityGhostWire,
  projectSemanticTagsTo3D,
} from '../../shared/semantic-nlp-kernel.mjs';
import type {
  AttachedCapabilityItem,
  CapabilityRecord,
  CapabilitySuggestionItem,
  CustomEdgeItem,
  DomainCoordinate3D,
  DomainEntityType,
  DomainSpaceSearchHit,
  DomainTagProvenance,
  EntityDomainTagEntry,
  FieldPieceSpec,
  GroupingBoxItem,
  PortDataType,
  VisionGraphNodeData,
  VisionSimilarityBreakdown,
  VisionSimilarityWeights,
} from '../types/substrate';

export const DOMAIN_SPACE_PROJECTION_VERSION = SEMANTIC_PROJECTION_VERSION;
export const DOMAIN_SPACE_AUTO_GROUP_VERSION = 'domain-auto-group-v1';
export const DOMAIN_SPACE_EXTRACTION_REVISION = 'ctx-lex-v1';
export const DOMAIN_SPACE_WORLD_RADIUS = 420;

export const DOMAIN_ENTITY_TYPES: readonly DomainEntityType[] = [
  'vision',
  'goal',
  'task',
  'capability',
  'capability_workflow',
  'context',
  'memory',
  'ai_model',
  'provider',
  'provider_account',
] as const;

export const DEFAULT_VISION_SIMILARITY_WEIGHTS: VisionSimilarityWeights = {
  input: 0.25,
  output: 0.25,
  domain: 0.5,
};

const PROVENANCE_RANK: Record<DomainTagProvenance, number> = {
  explicit: 4,
  context_derived: 3,
  migrated_model_tag: 2,
  system_inferred: 1,
};

const PROVENANCE_PROJECTION_WEIGHT: Record<DomainTagProvenance, number> = {
  explicit: 1.0,
  migrated_model_tag: 0.85,
  context_derived: 0.75,
  system_inferred: 0.6,
};

export const BUILTIN_DOMAIN_TAG_ALIASES: Readonly<Record<string, string>> = Object.freeze({
  ai: 'artificial-intelligence',
  ml: 'machine-learning',
  dl: 'deep-learning',
  llm: 'large-language-models',
  llms: 'large-language-models',
  nlp: 'natural-language-processing',
  ts: 'typescript',
  js: 'javascript',
  k8s: 'kubernetes',
  db: 'database',
  sql: 'database',
  postgres: 'database',
  postgresql: 'database',
  supabase: 'database',
  ui: 'frontend-ui',
  ux: 'frontend-ui',
  frontend: 'frontend-ui',
  api: 'backend-api',
  rest: 'backend-api',
  graphql: 'backend-api',
  devops: 'infrastructure',
  infra: 'infrastructure',
  sec: 'security',
  auth: 'authentication',
  authn: 'authentication',
  authz: 'authorization',
  viz: 'visualization',
  '3d': '3d-graphics',
  webgl: '3d-graphics',
  webgl2: '3d-graphics',
  ci: 'ci-cd',
  cd: 'ci-cd',
  qa: 'testing',
  test: 'testing',
  tests: 'testing',
  perf: 'performance',
  obs: 'observability',
  docs: 'documentation',
  doc: 'documentation',
  graph: 'graph-systems',
  graphs: 'graph-systems',
  agent: 'agent-orchestration',
  agents: 'agent-orchestration',
  mcp: 'mcp-tools',
  workflow: 'workflow-automation',
  workflows: 'workflow-automation',
});

const CONTEXT_STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'from', 'that', 'this', 'into', 'onto', 'over',
  'under', 'about', 'after', 'before', 'between', 'through', 'during', 'without',
  'within', 'across', 'using', 'used', 'make', 'build', 'create', 'update',
  'implement', 'system', 'feature', 'support', 'enable', 'ensure', 'provide',
  'allow', 'should', 'must', 'will', 'have', 'has', 'been', 'being', 'more',
  'less', 'most', 'some', 'such', 'only', 'also', 'than', 'then', 'when',
  'where', 'what', 'which', 'while', 'their', 'there', 'these', 'those', 'your',
  'ours', 'ourselves', 'each', 'every', 'other', 'first', 'second', 'third',
  'new', 'existing', 'current', 'future', 'data', 'item', 'items', 'node',
  'nodes', 'value', 'values', 'state', 'based', 'level', 'work', 'works',
]);

const DOMAIN_PHRASE_PATTERNS: ReadonlyArray<{ pattern: RegExp; slug: string; confidence: number }> = [
  { pattern: /\b(machine learning|ml model|training pipeline|neural net)\b/i, slug: 'machine-learning', confidence: 0.84 },
  { pattern: /\b(large language model|llm|prompt engineering|ai model|inference routing)\b/i, slug: 'large-language-models', confidence: 0.84 },
  { pattern: /\b(semantic|embedding|vector space|domain space|similarity)\b/i, slug: 'semantic-space', confidence: 0.82 },
  { pattern: /\b(3d|webgl|webgl2|webgpu|spatial projection|3d projection|shader|instancing)\b/i, slug: '3d-graphics', confidence: 0.82 },
  { pattern: /\b(graph|dag|hierarchy|parent-child|react flow|topology)\b/i, slug: 'graph-systems', confidence: 0.80 },
  { pattern: /\b(database|postgres|postgresql|supabase|db migration|schema migration|sql migration|rls|schema|sql)\b/i, slug: 'database', confidence: 0.82 },
  { pattern: /\b(github|pull request|branch|commit|repository|git)\b/i, slug: 'github-vcs', confidence: 0.80 },
  { pattern: /\b(ci\/cd|ci-cd|pipeline|github actions|deployment|cloudflare|worker)\b/i, slug: 'ci-cd', confidence: 0.80 },
  { pattern: /\b(security|authentication|authorization|oauth|jwt|encryption|audit)\b/i, slug: 'security', confidence: 0.82 },
  { pattern: /\b(benchmark|latency|throughput|performance|culling|lod|cache)\b/i, slug: 'performance', confidence: 0.80 },
  { pattern: /\b(frontend|react|theme|canvas|dashboard|ui|ux|component)\b/i, slug: 'frontend-ui', confidence: 0.78 },
  { pattern: /\b(backend|endpoint|rest api|http|server|service|rpc)\b/i, slug: 'backend-api', confidence: 0.78 },
  { pattern: /\b(workflow|automation|orchestration|agent|worksocket|scheduler)\b/i, slug: 'workflow-automation', confidence: 0.80 },
  { pattern: /\b(capability|skill|mcp|tool|autocomplete|plugin)\b/i, slug: 'mcp-tools', confidence: 0.78 },
  { pattern: /\b(test|testing|verification|unit test|integration test|playwright)\b/i, slug: 'testing', confidence: 0.78 },
  { pattern: /\b(finance|fintech|billing|payment|payments|invoice|revenue|accounting|trading)\b/i, slug: 'finance', confidence: 0.80 },
  { pattern: /\b(music|audio|midi|synthesizer|daw|sound|track)\b/i, slug: 'audio-music', confidence: 0.82 },
  { pattern: /\b(video|media|image|photo|animation)\b/i, slug: 'media-visual', confidence: 0.72 },
  { pattern: /\b(search|lookup|retrieval|indexing|query|ranking)\b/i, slug: 'search-retrieval', confidence: 0.80 },
  { pattern: /\b(analytics|metrics|telemetry|observability|logging|monitoring)\b/i, slug: 'observability', confidence: 0.80 },
];

const AUTO_GROUP_PALETTE = [
  '#06B6D4',
  '#8B5CF6',
  '#10B981',
  '#F59E0B',
  '#EC4899',
  '#3B82F6',
  '#14B8A6',
  '#F97316',
];

// ---------------- A. CANONICAL DOMAIN-TAG INFRASTRUCTURE ----------------

export function normalizeDomainTagSlug(raw: string): string {
  if (typeof raw !== 'string') return '';
  const slug = raw
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._:-]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^[-._:]+|[-._:]+$/g, '')
    .slice(0, 80);
  if (!slug || !/^[a-z0-9][a-z0-9._:-]{0,79}$/.test(slug)) {
    return '';
  }
  return slug;
}

export function formatDomainTagLabel(slug: string): string {
  return slug
    .split(/[-_:]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

export function canonicalizeDomainTag(
  raw: string,
  customAliases?: Record<string, string>,
): string {
  const normalized = normalizeDomainTagSlug(raw);
  if (!normalized) return '';
  if (customAliases && customAliases[normalized]) {
    return normalizeDomainTagSlug(customAliases[normalized]) || normalized;
  }
  if (BUILTIN_DOMAIN_TAG_ALIASES[normalized]) {
    return BUILTIN_DOMAIN_TAG_ALIASES[normalized];
  }
  return normalized;
}

export function normalizeTagEntries(
  input: ReadonlyArray<string | EntityDomainTagEntry> | undefined | null,
  defaultProvenance: DomainTagProvenance = 'explicit',
  customAliases?: Record<string, string>,
): EntityDomainTagEntry[] {
  if (!Array.isArray(input) || input.length === 0) return [];
  const map = new Map<string, EntityDomainTagEntry>();

  for (const item of input) {
    const rawSlug = typeof item === 'string' ? item : item?.slug;
    const slug = canonicalizeDomainTag(rawSlug || '', customAliases);
    if (!slug) continue;

    const provenance: DomainTagProvenance =
      typeof item === 'string' ? defaultProvenance : item.provenance || defaultProvenance;
    const confidence =
      typeof item === 'string'
        ? provenance === 'explicit'
          ? 1.0
          : 0.75
        : Math.max(0, Math.min(1, Number.isFinite(item.confidence) ? item.confidence : 1.0));
    const entry: EntityDomainTagEntry = {
      slug,
      label: typeof item === 'string' ? formatDomainTagLabel(slug) : item.label || formatDomainTagLabel(slug),
      provenance,
      confidence,
      contextSourceId: typeof item === 'string' ? null : item.contextSourceId ?? null,
      extractionRevision: typeof item === 'string' ? null : item.extractionRevision ?? null,
    };

    const existing = map.get(slug);
    if (!existing) {
      map.set(slug, entry);
    } else {
      map.set(slug, resolveTagEntryPrecedence(existing, entry));
    }
  }

  return Array.from(map.values()).sort((a, b) => a.slug.localeCompare(b.slug));
}

function resolveTagEntryPrecedence(
  existing: EntityDomainTagEntry,
  incoming: EntityDomainTagEntry,
): EntityDomainTagEntry {
  // Hard invariant: inferred/context-derived tags NEVER silently overwrite explicit tags.
  if (existing.provenance === 'explicit' && incoming.provenance !== 'explicit') {
    return existing;
  }
  if (incoming.provenance === 'explicit') {
    return incoming;
  }
  const existingRank = PROVENANCE_RANK[existing.provenance] || 0;
  const incomingRank = PROVENANCE_RANK[incoming.provenance] || 0;
  if (incomingRank > existingRank) {
    return incoming;
  }
  if (incomingRank === existingRank && incoming.confidence >= existing.confidence) {
    return incoming;
  }
  return existing;
}

export function mergeEntityDomainTags(
  existing: ReadonlyArray<string | EntityDomainTagEntry>,
  incoming: ReadonlyArray<string | EntityDomainTagEntry>,
  incomingDefaultProvenance: DomainTagProvenance = 'context_derived',
  customAliases?: Record<string, string>,
): EntityDomainTagEntry[] {
  const base = normalizeTagEntries(existing, 'explicit', customAliases);
  const next = normalizeTagEntries(incoming, incomingDefaultProvenance, customAliases);
  const bySlug = new Map<string, EntityDomainTagEntry>();
  for (const item of base) {
    bySlug.set(item.slug, item);
  }
  for (const item of next) {
    const prev = bySlug.get(item.slug);
    bySlug.set(item.slug, prev ? resolveTagEntryPrecedence(prev, item) : item);
  }
  return Array.from(bySlug.values()).sort((a, b) => a.slug.localeCompare(b.slug));
}

export function extractContextDomainTags(
  text: string,
  options?: {
    contextSourceId?: string | null;
    maxTags?: number;
    customAliases?: Record<string, string>;
  },
): EntityDomainTagEntry[] {
  const clean = typeof text === 'string' ? text.trim() : '';
  if (!clean) return [];
  const maxTags = Math.max(1, Math.min(24, options?.maxTags ?? 8));
  const scores = new Map<string, number>();

  for (const rule of DOMAIN_PHRASE_PATTERNS) {
    if (rule.pattern.test(clean)) {
      const slug = canonicalizeDomainTag(rule.slug, options?.customAliases);
      if (slug) {
        scores.set(slug, Math.max(scores.get(slug) ?? 0, rule.confidence));
      }
    }
  }

  const tokens = clean
    .toLowerCase()
    .replace(/[^a-z0-9._:-]+/g, ' ')
    .split(/\s+/)
    .filter((tok) => tok.length >= 3 && !CONTEXT_STOP_WORDS.has(tok) && !/^\d+$/.test(tok));

  const freq = new Map<string, number>();
  for (const token of tokens) {
    const slug = canonicalizeDomainTag(token, options?.customAliases);
    if (!slug || CONTEXT_STOP_WORDS.has(slug)) continue;
    freq.set(slug, (freq.get(slug) ?? 0) + 1);
  }

  for (const [slug, count] of freq.entries()) {
    const lexicalScore = Math.min(0.74, 0.54 + Math.min(4, count - 1) * 0.05);
    scores.set(slug, Math.max(scores.get(slug) ?? 0, lexicalScore));
  }

  return Array.from(scores.entries())
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, maxTags)
    .map(([slug, confidence]) => ({
      slug,
      label: formatDomainTagLabel(slug),
      provenance: 'context_derived' as const,
      confidence: Number(confidence.toFixed(3)),
      contextSourceId: options?.contextSourceId ?? null,
      extractionRevision: DOMAIN_SPACE_EXTRACTION_REVISION,
    }));
}

// ---------------- B. DETERMINISTIC VERSIONED 3D SEMANTIC PROJECTION ----------------

function fnv1a32(input: string, seed = 0x811c9dc5): number {
  let hash = seed >>> 0;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

/**
 * Deterministic uniform unit vector on S^2 for a semantic feature key.
 * No axis is assigned to any hardcoded semantic category; shared tags and
 * shared sub-tokens directly reinforce the same 3D vector components,
 * preserving neighborhood locality in O(|tags|) time without global recomputation.
 */
function featureKeyToUnitSphere3D(featureKey: string, versionSeed: number): [number, number, number] {
  const h1 = fnv1a32(featureKey, versionSeed ^ 0x811c9dc5);
  const h2 = fnv1a32(featureKey, versionSeed ^ 0x9e3779b9);
  const u = (h1 >>> 0) / 0xffffffff; // [0, 1]
  const v = (h2 >>> 0) / 0xffffffff; // [0, 1]
  const z = 2 * u - 1; // uniform in [-1, 1]
  const r = Math.sqrt(Math.max(0, 1 - z * z));
  const phi = 2 * Math.PI * v;
  return [r * Math.cos(phi), r * Math.sin(phi), z];
}

function buildTagSemanticFeatureMap(
  entries: ReadonlyArray<EntityDomainTagEntry>,
): Map<string, number> {
  const features = new Map<string, number>();
  for (const entry of entries) {
    const provWeight = PROVENANCE_PROJECTION_WEIGHT[entry.provenance] ?? 0.7;
    const baseWeight = provWeight * Math.max(0.2, Math.min(1, entry.confidence));
    features.set(`tag:${entry.slug}`, Math.max(features.get(`tag:${entry.slug}`) ?? 0, baseWeight));

    // Sub-token sharing for compound tags (e.g. machine-learning & deep-learning share "learning")
    const parts = entry.slug.split(/[-_:]+/).filter((p) => p.length >= 3);
    if (parts.length > 1) {
      for (const part of parts) {
        const key = `sub:${part}`;
        features.set(key, (features.get(key) ?? 0) + baseWeight * 0.35);
      }
    }
  }
  return features;
}

export function computeDomainTagSignature(
  tags: ReadonlyArray<string | EntityDomainTagEntry>,
): string {
  const normalized = normalizeTagEntries(tags);
  if (normalized.length === 0) return 'empty';
  const canonical = normalized
    .map((t) => `${t.slug}:${t.provenance}:${t.confidence.toFixed(2)}`)
    .join('|');
  const h1 = fnv1a32(canonical, 0x811c9dc5).toString(16).padStart(8, '0');
  const h2 = fnv1a32(canonical, 0x9e3779b9).toString(16).padStart(8, '0');
  return `${h1}${h2}`;
}

/**
 * Deterministic, versioned, incremental O(|tags|) projection of domain tags to 3D coordinates.
 * Updating one entity never requires recomputing other entities.
 */
export function projectDomainTagsTo3D(
  tags: ReadonlyArray<string | EntityDomainTagEntry>,
  options?: {
    worldRadius?: number;
    projectionVersion?: string;
  },
): DomainCoordinate3D {
  const normalized = normalizeTagEntries(tags);
  const projectionVersion = options?.projectionVersion || DOMAIN_SPACE_PROJECTION_VERSION;
  const tagSignature = computeDomainTagSignature(normalized);

  if (normalized.length === 0) {
    return {
      x: 0,
      y: 0,
      z: 0,
      projectionVersion,
      tagSignature,
      tagCount: 0,
    };
  }

  const weighted = normalized.map((entry) => ({
    slug: entry.slug,
    weight:
      (PROVENANCE_PROJECTION_WEIGHT[entry.provenance] ?? 0.7) *
      Math.max(0.2, Math.min(1, entry.confidence)),
  }));
  const projected = projectSemanticTagsTo3D(weighted, {
    worldRadius: options?.worldRadius ?? DOMAIN_SPACE_WORLD_RADIUS,
    projectionVersion,
  });

  return {
    x: projected.x,
    y: projected.y,
    z: projected.z,
    projectionVersion: projected.projectionVersion,
    tagSignature,
    tagCount: normalized.length,
  };
}

export function euclideanDistance3D(
  a: { x: number; y: number; z: number },
  b: { x: number; y: number; z: number },
): number {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  const dz = a.z - b.z;
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

// ---------------- D. 3D SPATIAL GRID INDEX ----------------

export interface SpatialGridEntry<T = unknown> {
  id: string;
  x: number;
  y: number;
  z: number;
  payload: T;
}

export class SpatialGrid3D<T = unknown> {
  private readonly cellSize: number;
  private readonly cells = new Map<string, Set<string>>();
  private readonly items = new Map<string, { entry: SpatialGridEntry<T>; cellKey: string }>();

  constructor(cellSize = 180) {
    this.cellSize = Math.max(10, cellSize);
  }

  private cellCoords(x: number, y: number, z: number): [number, number, number] {
    return [
      Math.floor(x / this.cellSize),
      Math.floor(y / this.cellSize),
      Math.floor(z / this.cellSize),
    ];
  }

  private keyFromCoords(cx: number, cy: number, cz: number): string {
    return `${cx},${cy},${cz}`;
  }

  upsert(entry: SpatialGridEntry<T>): void {
    const existing = this.items.get(entry.id);
    const [cx, cy, cz] = this.cellCoords(entry.x, entry.y, entry.z);
    const nextKey = this.keyFromCoords(cx, cy, cz);

    if (existing && existing.cellKey !== nextKey) {
      const oldBucket = this.cells.get(existing.cellKey);
      if (oldBucket) {
        oldBucket.delete(entry.id);
        if (oldBucket.size === 0) this.cells.delete(existing.cellKey);
      }
    }

    let bucket = this.cells.get(nextKey);
    if (!bucket) {
      bucket = new Set<string>();
      this.cells.set(nextKey, bucket);
    }
    bucket.add(entry.id);
    this.items.set(entry.id, { entry, cellKey: nextKey });
  }

  remove(id: string): boolean {
    const existing = this.items.get(id);
    if (!existing) return false;
    const bucket = this.cells.get(existing.cellKey);
    if (bucket) {
      bucket.delete(id);
      if (bucket.size === 0) this.cells.delete(existing.cellKey);
    }
    this.items.delete(id);
    return true;
  }

  get size(): number {
    return this.items.size;
  }

  queryRadius(
    point: { x: number; y: number; z: number },
    radius: number,
  ): Array<{ entry: SpatialGridEntry<T>; distance: number }> {
    const r = Math.max(0, radius);
    const rSq = r * r;
    const [cx, cy, cz] = this.cellCoords(point.x, point.y, point.z);
    const span = Math.ceil(r / this.cellSize);
    const hits: Array<{ entry: SpatialGridEntry<T>; distance: number }> = [];

    for (let dx = -span; dx <= span; dx += 1) {
      for (let dy = -span; dy <= span; dy += 1) {
        for (let dz = -span; dz <= span; dz += 1) {
          const bucket = this.cells.get(this.keyFromCoords(cx + dx, cy + dy, cz + dz));
          if (!bucket) continue;
          for (const id of bucket) {
            const record = this.items.get(id);
            if (!record) continue;
            const ddx = record.entry.x - point.x;
            const ddy = record.entry.y - point.y;
            const ddz = record.entry.z - point.z;
            const dSq = ddx * ddx + ddy * ddy + ddz * ddz;
            if (dSq <= rSq) {
              hits.push({ entry: record.entry, distance: Math.sqrt(dSq) });
            }
          }
        }
      }
    }

    return hits.sort((a, b) => a.distance - b.distance);
  }

  queryKNearest(
    point: { x: number; y: number; z: number },
    k: number,
    maxRadius = DOMAIN_SPACE_WORLD_RADIUS * 2.5,
  ): Array<{ entry: SpatialGridEntry<T>; distance: number }> {
    if (k <= 0 || this.items.size === 0) return [];
    let radius = this.cellSize;
    let hits = this.queryRadius(point, radius);
    while (hits.length < k && radius < maxRadius) {
      radius = Math.min(maxRadius, radius * 2);
      hits = this.queryRadius(point, radius);
    }
    if (hits.length < k && hits.length < this.items.size) {
      hits = Array.from(this.items.values())
        .map(({ entry }) => ({ entry, distance: euclideanDistance3D(entry, point) }))
        .sort((a, b) => a.distance - b.distance);
    }
    return hits.slice(0, k);
  }

  queryCandidatePairs(maxDistance: number): Array<[SpatialGridEntry<T>, SpatialGridEntry<T>]> {
    const pairs: Array<[SpatialGridEntry<T>, SpatialGridEntry<T>]> = [];
    const seen = new Set<string>();
    for (const { entry } of this.items.values()) {
      const neighbors = this.queryRadius(entry, maxDistance);
      for (const n of neighbors) {
        if (n.entry.id === entry.id) continue;
        const pairKey =
          entry.id < n.entry.id ? `${entry.id}::${n.entry.id}` : `${n.entry.id}::${entry.id}`;
        if (seen.has(pairKey)) continue;
        seen.add(pairKey);
        pairs.push(entry.id < n.entry.id ? [entry, n.entry] : [n.entry, entry]);
      }
    }
    return pairs;
  }
}

// ---------------- C. 3-DIMENSION SIMILARITY ENGINE ----------------

export function portFieldsToPrimitiveDescriptors(
  fields?: ReadonlyArray<FieldPieceSpec> | null,
  fallbackPortType?: PortDataType | null,
): PrimitiveFieldDescriptor[] {
  const descriptors: PrimitiveFieldDescriptor[] = [];

  if (Array.isArray(fields) && fields.length > 0) {
    for (const field of fields) {
      const vt = field?.valueType || 'string';
      if (vt === 'number') {
        descriptors.push({ type: 'number' });
      } else if (vt === 'boolean') {
        descriptors.push({ type: 'boolean' });
      } else if (vt === 'list') {
        descriptors.push({ type: 'string', arrayLength: 2 });
      } else {
        descriptors.push({ type: 'string' });
      }
    }
    return descriptors;
  }

  if (fallbackPortType) {
    if (fallbackPortType === 'number') return [{ type: 'number' }];
    if (fallbackPortType === 'boolean') return [{ type: 'boolean' }];
    if (fallbackPortType === 'list') return [{ type: 'string', arrayLength: 2 }];
    return [{ type: 'string' }];
  }

  return descriptors;
}

export function computeHandleSimilarity(
  leftFields?: ReadonlyArray<FieldPieceSpec> | null,
  rightFields?: ReadonlyArray<FieldPieceSpec> | null,
  leftFallbackType?: PortDataType | null,
  rightFallbackType?: PortDataType | null,
): { similarity: number | null; euclideanDistance: number | null; cosineSimilarity: number | null } {
  const leftDesc = portFieldsToPrimitiveDescriptors(leftFields, leftFallbackType);
  const rightDesc = portFieldsToPrimitiveDescriptors(rightFields, rightFallbackType);

  // Missing handles must NEVER silently score 1.0
  if (leftDesc.length === 0 || rightDesc.length === 0) {
    return { similarity: null, euclideanDistance: null, cosineSimilarity: null };
  }

  // Strictly reuse the dependency branch primitive-vector implementation
  const cmp = comparePrimitiveTypeFields(leftDesc, rightDesc);
  if (cmp.cosineSimilarity === null) {
    return {
      similarity: null,
      euclideanDistance: cmp.euclideanDistance,
      cosineSimilarity: null,
    };
  }

  const distanceScore = 1 / (1 + cmp.euclideanDistance);
  const similarity = Math.max(0, Math.min(1, 0.7 * cmp.cosineSimilarity + 0.3 * distanceScore));
  return {
    similarity: Number(similarity.toFixed(4)),
    euclideanDistance: Number(cmp.euclideanDistance.toFixed(4)),
    cosineSimilarity: Number(cmp.cosineSimilarity.toFixed(4)),
  };
}

export function computeDomainTagSimilarity(
  leftInput: ReadonlyArray<string | EntityDomainTagEntry> | undefined | null,
  rightInput: ReadonlyArray<string | EntityDomainTagEntry> | undefined | null,
): {
  similarity: number | null;
  sharedTags: string[];
  leftOnlyTags: string[];
  rightOnlyTags: string[];
} {
  const left = normalizeTagEntries(leftInput);
  const right = normalizeTagEntries(rightInput);

  if (left.length === 0 && right.length === 0) {
    return { similarity: null, sharedTags: [], leftOnlyTags: [], rightOnlyTags: [] };
  }

  const leftSlugs = new Set(left.map((t) => t.slug));
  const rightSlugs = new Set(right.map((t) => t.slug));
  const sharedTags = Array.from(leftSlugs).filter((s) => rightSlugs.has(s)).sort();
  const leftOnlyTags = Array.from(leftSlugs).filter((s) => !rightSlugs.has(s)).sort();
  const rightOnlyTags = Array.from(rightSlugs).filter((s) => !leftSlugs.has(s)).sort();

  if (left.length === 0 || right.length === 0) {
    return { similarity: 0, sharedTags, leftOnlyTags, rightOnlyTags };
  }

  const semanticCmp = computeSemanticTagSimilarity(
    left.map((t) => ({ slug: t.slug, weight: PROVENANCE_PROJECTION_WEIGHT[t.provenance] ?? 0.7 })),
    right.map((t) => ({ slug: t.slug, weight: PROVENANCE_PROJECTION_WEIGHT[t.provenance] ?? 0.7 })),
  );

  return {
    similarity: semanticCmp.similarity ?? 0,
    sharedTags,
    leftOnlyTags,
    rightOnlyTags,
  };
}

export interface VisionSimilarityTarget {
  id: string;
  inputType?: PortDataType | null;
  outputType?: PortDataType | null;
  inputFields?: ReadonlyArray<FieldPieceSpec> | null;
  outputFields?: ReadonlyArray<FieldPieceSpec> | null;
  domainTags?: ReadonlyArray<string> | null;
  domainTagEntries?: ReadonlyArray<EntityDomainTagEntry> | null;
  domainCoordinate?: DomainCoordinate3D | null;
}

export function resolveVisionTagEntries(vision: VisionSimilarityTarget): EntityDomainTagEntry[] {
  if (Array.isArray(vision.domainTagEntries) && vision.domainTagEntries.length > 0) {
    return mergeEntityDomainTags(vision.domainTagEntries, vision.domainTags || [], 'explicit');
  }
  return normalizeTagEntries(vision.domainTags || [], 'explicit');
}

export function computeVisionSimilarity(
  left: VisionSimilarityTarget,
  right: VisionSimilarityTarget,
  weightsInput?: Partial<VisionSimilarityWeights>,
): VisionSimilarityBreakdown {
  const weights: VisionSimilarityWeights = {
    input: Math.max(0, weightsInput?.input ?? DEFAULT_VISION_SIMILARITY_WEIGHTS.input),
    output: Math.max(0, weightsInput?.output ?? DEFAULT_VISION_SIMILARITY_WEIGHTS.output),
    domain: Math.max(0, weightsInput?.domain ?? DEFAULT_VISION_SIMILARITY_WEIGHTS.domain),
  };

  const inputRes = computeHandleSimilarity(
    left.inputFields,
    right.inputFields,
    left.inputType,
    right.inputType,
  );
  const outputRes = computeHandleSimilarity(
    left.outputFields,
    right.outputFields,
    left.outputType,
    right.outputType,
  );
  const leftTags = resolveVisionTagEntries(left);
  const rightTags = resolveVisionTagEntries(right);
  const domainRes = computeDomainTagSimilarity(leftTags, rightTags);

  const missingDimensions: Array<'input' | 'output' | 'domain'> = [];
  if (inputRes.similarity === null) missingDimensions.push('input');
  if (outputRes.similarity === null) missingDimensions.push('output');
  if (domainRes.similarity === null) missingDimensions.push('domain');

  const activeWeightSum =
    (inputRes.similarity !== null ? weights.input : 0) +
    (outputRes.similarity !== null ? weights.output : 0) +
    (domainRes.similarity !== null ? weights.domain : 0);

  const effectiveWeights: VisionSimilarityWeights =
    activeWeightSum > 1e-9
      ? {
          input: Number(((inputRes.similarity !== null ? weights.input : 0) / activeWeightSum).toFixed(4)),
          output: Number(((outputRes.similarity !== null ? weights.output : 0) / activeWeightSum).toFixed(4)),
          domain: Number(((domainRes.similarity !== null ? weights.domain : 0) / activeWeightSum).toFixed(4)),
        }
      : { input: 0, output: 0, domain: 0 };

  const aggregate =
    activeWeightSum > 1e-9
      ? (inputRes.similarity ?? 0) * effectiveWeights.input +
        (outputRes.similarity ?? 0) * effectiveWeights.output +
        (domainRes.similarity ?? 0) * effectiveWeights.domain
      : 0;

  const leftCoord = left.domainCoordinate || projectDomainTagsTo3D(leftTags);
  const rightCoord = right.domainCoordinate || projectDomainTagsTo3D(rightTags);
  const dist3D =
    leftCoord.tagCount > 0 && rightCoord.tagCount > 0
      ? Number(euclideanDistance3D(leftCoord, rightCoord).toFixed(3))
      : null;

  return {
    leftVisionId: left.id,
    rightVisionId: right.id,
    aggregate: Number(Math.max(0, Math.min(1, aggregate)).toFixed(4)),
    inputSimilarity: inputRes.similarity,
    outputSimilarity: outputRes.similarity,
    domainSimilarity: domainRes.similarity,
    weights,
    effectiveWeights,
    sharedTags: domainRes.sharedTags,
    missingDimensions,
    euclideanDistance3D: dist3D,
    inputDistance: inputRes.euclideanDistance,
    outputDistance: outputRes.euclideanDistance,
  };
}

// ---------------- E. IDEMPOTENT HYSTERESIS AUTO-GROUPING ----------------

export interface AutoGroupOptions {
  scopeKey?: string;
  enterThreshold?: number;
  exitThreshold?: number;
  minMembers?: number;
  maxGroupsPerVision?: number;
  weights?: Partial<VisionSimilarityWeights>;
  existingGroupBoxes?: ReadonlyArray<GroupingBoxItem>;
}

export interface AutoGroupResult {
  groupBoxes: GroupingBoxItem[];
  autoGroups: GroupingBoxItem[];
  preservedManualCount: number;
  createdCount: number;
  updatedCount: number;
  unchangedCount: number;
  removedCount: number;
}

export function computeAutoVisionGroups(
  visions: ReadonlyArray<VisionGraphNodeData>,
  options?: AutoGroupOptions,
): AutoGroupResult {
  const scopeKey = options?.scopeKey || 'visions:root';
  const enterThreshold = Math.max(0.1, Math.min(0.99, options?.enterThreshold ?? 0.62));
  const exitThreshold = Math.max(
    0.05,
    Math.min(enterThreshold, options?.exitThreshold ?? Math.max(0.45, enterThreshold - 0.12)),
  );
  const minMembers = Math.max(2, options?.minMembers ?? 2);
  const maxGroupsPerVision = Math.max(1, options?.maxGroupsPerVision ?? 2);

  const existingAll = Array.isArray(options?.existingGroupBoxes) ? options.existingGroupBoxes : [];
  const manualGroups = existingAll.filter((g) => !g.autoGenerated || g.scopeKey !== scopeKey);
  const existingAutoGroups = existingAll.filter((g) => g.autoGenerated && g.scopeKey === scopeKey);

  if (visions.length < minMembers) {
    return {
      groupBoxes: [...manualGroups],
      autoGroups: [],
      preservedManualCount: manualGroups.length,
      createdCount: 0,
      updatedCount: 0,
      unchangedCount: 0,
      removedCount: existingAutoGroups.length,
    };
  }

  // Build spatial grid to avoid unbounded O(N^2) pairwise checks on large graphs
  const visionById = new Map<string, VisionGraphNodeData>();
  const coordById = new Map<string, DomainCoordinate3D>();
  const grid = new SpatialGrid3D<VisionGraphNodeData>(220);

  for (const v of visions) {
    visionById.set(v.id, v);
    const coord = v.domainCoordinate || projectDomainTagsTo3D(resolveVisionTagEntries(v));
    coordById.set(v.id, coord);
    grid.upsert({ id: v.id, x: coord.x, y: coord.y, z: coord.z, payload: v });
  }

  // Track previous co-membership for hysteresis
  const prevPairCoMembers = new Set<string>();
  for (const grp of existingAutoGroups) {
    const members = Array.isArray(grp.memberVisionIds) ? grp.memberVisionIds : [];
    for (let i = 0; i < members.length; i += 1) {
      for (let j = i + 1; j < members.length; j += 1) {
        const key = members[i] < members[j] ? `${members[i]}::${members[j]}` : `${members[j]}::${members[i]}`;
        prevPairCoMembers.add(key);
      }
    }
  }

  // Gather candidate pairs: full pairs for <= 80 visions, bounded spatial k-NN for > 80
  const candidatePairs: Array<[VisionGraphNodeData, VisionGraphNodeData]> = [];
  if (visions.length <= 80) {
    for (let i = 0; i < visions.length; i += 1) {
      for (let j = i + 1; j < visions.length; j += 1) {
        candidatePairs.push([visions[i], visions[j]]);
      }
    }
  } else {
    const seenPairs = new Set<string>();
    const maxRadius = DOMAIN_SPACE_WORLD_RADIUS * 0.6;
    for (const v of visions) {
      const coord = coordById.get(v.id)!;
      const neighbors = grid.queryKNearest(coord, 24, maxRadius);
      for (const n of neighbors) {
        if (n.entry.id === v.id) continue;
        const pairKey = v.id < n.entry.id ? `${v.id}::${n.entry.id}` : `${n.entry.id}::${v.id}`;
        if (seenPairs.has(pairKey)) continue;
        seenPairs.add(pairKey);
        candidatePairs.push(v.id < n.entry.id ? [v, n.entry.payload] : [n.entry.payload, v]);
      }
    }
  }

  // Evaluate qualifying similarity edges with hysteresis
  const adjacency = new Map<string, Map<string, { score: number; sharedTags: string[] }>>();
  for (const [a, b] of candidatePairs) {
    const sim = computeVisionSimilarity(a, b, options?.weights);
    const pairKey = a.id < b.id ? `${a.id}::${b.id}` : `${b.id}::${a.id}`;
    const threshold = prevPairCoMembers.has(pairKey) ? exitThreshold : enterThreshold;
    if (sim.aggregate >= threshold) {
      if (!adjacency.has(a.id)) adjacency.set(a.id, new Map());
      if (!adjacency.has(b.id)) adjacency.set(b.id, new Map());
      adjacency.get(a.id)!.set(b.id, { score: sim.aggregate, sharedTags: sim.sharedTags });
      adjacency.get(b.id)!.set(a.id, { score: sim.aggregate, sharedTags: sim.sharedTags });
    }
  }

  // Build deterministic overlapping clusters anchored on highest-degree / deterministic IDs
  const sortedSeeds = Array.from(adjacency.keys()).sort((a, b) => {
    const degDiff = (adjacency.get(b)?.size ?? 0) - (adjacency.get(a)?.size ?? 0);
    return degDiff !== 0 ? degDiff : a.localeCompare(b);
  });

  const membershipCount = new Map<string, number>();
  const rawClusters: Array<{
    memberIds: string[];
    avgSimilarity: number;
    dominantTags: string[];
    autoGroupKey: string;
  }> = [];
  const seenClusterSignatures = new Set<string>();

  for (const seed of sortedSeeds) {
    if ((membershipCount.get(seed) ?? 0) >= maxGroupsPerVision) continue;
    const neighbors = Array.from(adjacency.get(seed)?.entries() ?? [])
      .sort((a, b) => b[1].score - a[1].score || a[0].localeCompare(b[0]));

    const members = [seed];
    for (const [neighborId] of neighbors) {
      if ((membershipCount.get(neighborId) ?? 0) >= maxGroupsPerVision) continue;
      // Check average similarity to current cluster members stays above exitThreshold
      let sum = 0;
      let links = 0;
      for (const m of members) {
        const edge = adjacency.get(m)?.get(neighborId);
        if (edge) {
          sum += edge.score;
          links += 1;
        }
      }
      if (links > 0 && sum / members.length >= exitThreshold * 0.85) {
        members.push(neighborId);
      }
    }

    if (members.length < minMembers) continue;
    members.sort();
    const sig = members.join('|');
    if (seenClusterSignatures.has(sig)) continue;
    seenClusterSignatures.add(sig);

    let pairSum = 0;
    let pairCount = 0;
    const tagFreq = new Map<string, number>();
    for (let i = 0; i < members.length; i += 1) {
      const v = visionById.get(members[i]);
      for (const t of v ? resolveVisionTagEntries(v) : []) {
        tagFreq.set(t.slug, (tagFreq.get(t.slug) ?? 0) + 1);
      }
      for (let j = i + 1; j < members.length; j += 1) {
        const edge = adjacency.get(members[i])?.get(members[j]);
        if (edge) {
          pairSum += edge.score;
          pairCount += 1;
        }
      }
    }

    const dominantTags = Array.from(tagFreq.entries())
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, 3)
      .map(([slug]) => slug);

    const keyHash = fnv1a32(dominantTags.length > 0 ? dominantTags.join('|') : sig)
      .toString(36)
      .slice(0, 8);
    const autoGroupKey = `auto-domain:${dominantTags[0] || 'cluster'}:${keyHash}`;

    for (const m of members) {
      membershipCount.set(m, (membershipCount.get(m) ?? 0) + 1);
    }

    rawClusters.push({
      memberIds: members,
      avgSimilarity: pairCount > 0 ? Number((pairSum / pairCount).toFixed(4)) : enterThreshold,
      dominantTags,
      autoGroupKey,
    });
  }

  // Idempotent reconciliation against existing auto-generated GroupBoxNodes
  const matchedExistingIds = new Set<string>();
  const nextAutoGroups: GroupingBoxItem[] = [];
  let createdCount = 0;
  let updatedCount = 0;
  let unchangedCount = 0;

  rawClusters.forEach((cluster, idx) => {
    const memberSet = new Set(cluster.memberIds);
    let matchedExisting: GroupingBoxItem | undefined = existingAutoGroups.find(
      (g) => !matchedExistingIds.has(g.id) && g.autoGroupKey === cluster.autoGroupKey,
    );

    if (!matchedExisting) {
      let bestJaccard = 0;
      for (const candidate of existingAutoGroups) {
        if (matchedExistingIds.has(candidate.id)) continue;
        const prevMembers = new Set(candidate.memberVisionIds || []);
        let inter = 0;
        for (const m of memberSet) {
          if (prevMembers.has(m)) inter += 1;
        }
        const union = memberSet.size + prevMembers.size - inter;
        const jaccard = union > 0 ? inter / union : 0;
        if (jaccard >= 0.5 && jaccard > bestJaccard) {
          bestJaccard = jaccard;
          matchedExisting = candidate;
        }
      }
    }

    if (matchedExisting) {
      matchedExistingIds.add(matchedExisting.id);
    }

    // Compute 2D bounding box around member visions' 2D positions
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const mId of cluster.memberIds) {
      const v = visionById.get(mId);
      const px = v?.position?.x ?? 120;
      const py = v?.position?.y ?? 120;
      if (px < minX) minX = px;
      if (py < minY) minY = py;
      if (px + 280 > maxX) maxX = px + 280;
      if (py + 160 > maxY) maxY = py + 160;
    }

    const padX = 48;
    const padY = 56;
    const boxX = Math.round((Number.isFinite(minX) ? minX : 100) - padX);
    const boxY = Math.round((Number.isFinite(minY) ? minY : 100) - padY);
    const boxW = Math.max(360, Math.round((Number.isFinite(maxX) ? maxX : 420) - boxX + padX));
    const boxH = Math.max(240, Math.round((Number.isFinite(maxY) ? maxY : 300) - boxY + padY));

    const defaultTitle =
      cluster.dominantTags.length > 0
        ? `Domain: ${cluster.dominantTags.slice(0, 2).map(formatDomainTagLabel).join(' / ')}`
        : `Domain Cluster ${idx + 1}`;
    const color =
      matchedExisting?.color ||
      AUTO_GROUP_PALETTE[fnv1a32(cluster.autoGroupKey) % AUTO_GROUP_PALETTE.length];

    const record: GroupingBoxItem = {
      id: matchedExisting?.id || `autogroup-${cluster.autoGroupKey.replace(/[^a-z0-9-]+/g, '-')}`,
      scopeKey,
      title: matchedExisting?.title || defaultTitle,
      color,
      x: boxX,
      y: boxY,
      width: boxW,
      height: boxH,
      autoGenerated: true,
      autoGroupKey: cluster.autoGroupKey,
      memberVisionIds: cluster.memberIds,
      similarityThreshold: enterThreshold,
      exitThreshold,
      averageSimilarity: cluster.avgSimilarity,
      domainTags: cluster.dominantTags,
      algorithmVersion: DOMAIN_SPACE_AUTO_GROUP_VERSION,
    };

    if (!matchedExisting) {
      createdCount += 1;
    } else {
      const sameMembers =
        JSON.stringify(matchedExisting.memberVisionIds || []) === JSON.stringify(record.memberVisionIds);
      const sameBounds =
        matchedExisting.x === record.x &&
        matchedExisting.y === record.y &&
        matchedExisting.width === record.width &&
        matchedExisting.height === record.height;
      if (sameMembers && sameBounds) {
        unchangedCount += 1;
      } else {
        updatedCount += 1;
      }
    }

    nextAutoGroups.push(record);
  });

  const removedCount = existingAutoGroups.filter((g) => !matchedExistingIds.has(g.id)).length;

  return {
    groupBoxes: [...manualGroups, ...nextAutoGroups],
    autoGroups: nextAutoGroups,
    preservedManualCount: manualGroups.length,
    createdCount,
    updatedCount,
    unchangedCount,
    removedCount,
  };
}

// ---------------- F. CAPABILITY AUTOCOMPLETE ----------------

export function deriveCapabilityDomainTags(
  capability: CapabilityRecord,
  explicitTags?: ReadonlyArray<string | EntityDomainTagEntry>,
): EntityDomainTagEntry[] {
  const corpusParts = [
    capability.name,
    capability.slug,
    capability.description,
    ...(capability.skills || []).map((s) => `${s.name} ${s.slug} ${s.description || ''}`),
    ...(capability.endpoints || []).map((e) => `${e.name} ${e.slug} ${e.description}`),
    ...(capability.mcpServers || []).map((m) => `${m.name} ${m.slug} ${m.description}`),
  ];
  const derived = extractContextDomainTags(corpusParts.join(' '), {
    contextSourceId: `capability:${capability.id}`,
    maxTags: 10,
  });
  return mergeEntityDomainTags(explicitTags || [], derived, 'context_derived');
}

export function suggestCapabilitiesForVision(
  vision: Pick<VisionGraphNodeData, 'id' | 'title' | 'description' | 'domainTags' | 'domainTagEntries'>,
  capabilities: ReadonlyArray<CapabilityRecord>,
  options?: {
    attachedCapabilityIds?: ReadonlyArray<string>;
    capabilityDomainTagsById?: Readonly<Record<string, ReadonlyArray<string | EntityDomainTagEntry>>>;
    limit?: number;
    minScore?: number;
  },
): CapabilitySuggestionItem[] {
  const limit = Math.max(1, Math.min(20, options?.limit ?? 5));
  const minScore = Math.max(0, Math.min(1, options?.minScore ?? 0.12));
  const attachedSet = new Set(options?.attachedCapabilityIds || []);

  const explicitVisionTags = resolveVisionTagEntries(vision);
  const contextVisionTags = extractContextDomainTags(
    `${vision.title || ''} ${vision.description || ''}`,
    { contextSourceId: `vision:${vision.id}`, maxTags: 8 },
  );
  const visionTags = mergeEntityDomainTags(explicitVisionTags, contextVisionTags, 'context_derived');
  const visionTextTokens = new Set(
    `${vision.title || ''} ${vision.description || ''}`
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, ' ')
      .split(/\s+/)
      .filter((t) => t.length >= 3 && !CONTEXT_STOP_WORDS.has(t)),
  );

  const suggestions: CapabilitySuggestionItem[] = [];

  for (const cap of capabilities) {
    if (!cap || attachedSet.has(cap.id) || attachedSet.has(cap.slug)) continue;
    const capExplicit =
      options?.capabilityDomainTagsById?.[cap.id] ||
      options?.capabilityDomainTagsById?.[cap.slug] ||
      [];
    const capTags = deriveCapabilityDomainTags(cap, capExplicit);
    const domainCmp = computeDomainTagSimilarity(visionTags, capTags);
    const domainSim = domainCmp.similarity ?? 0;

    const capTokens = new Set(
      `${cap.name} ${cap.slug} ${cap.description || ''}`
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, ' ')
        .split(/\s+/)
        .filter((t) => t.length >= 3 && !CONTEXT_STOP_WORDS.has(t)),
    );
    const matchedTerms = Array.from(visionTextTokens).filter((t) => capTokens.has(t)).sort();
    const lexicalBonus = Math.min(0.25, matchedTerms.length * 0.08);
    const score = Number(Math.min(1, domainSim * 0.82 + lexicalBonus).toFixed(4));

    if (score < minScore) continue;

    const explanationParts: string[] = [];
    if (domainCmp.sharedTags.length > 0) {
      explanationParts.push(`Matches domain tags: ${domainCmp.sharedTags.slice(0, 4).join(', ')}`);
    }
    if (matchedTerms.length > 0) {
      explanationParts.push(`Shared terms: ${matchedTerms.slice(0, 4).join(', ')}`);
    }
    if (explanationParts.length === 0) {
      explanationParts.push(`Semantic domain similarity ${(domainSim * 100).toFixed(0)}%`);
    }

    suggestions.push({
      capabilityId: cap.id,
      capabilitySlug: cap.slug,
      capabilityName: cap.name,
      description: cap.description || '',
      score,
      domainSimilarity: domainSim,
      sharedTags: domainCmp.sharedTags,
      matchedTerms,
      capabilityTags: capTags.map((t) => t.slug),
      explanation: explanationParts.join(' · '),
      autoAttach: false,
    });
  }

  return suggestions
    .sort((a, b) => b.score - a.score || a.capabilityName.localeCompare(b.capabilityName))
    .slice(0, limit);
}

// ---------------- G. SPATIAL SEARCH ----------------

export interface SearchableDomainEntity {
  entityType: DomainEntityType;
  entityId: string;
  readableKey?: string;
  title: string;
  description?: string;
  tags: ReadonlyArray<string | EntityDomainTagEntry>;
  coordinate?: DomainCoordinate3D | null;
}

export interface DomainSpaceSearchQuery {
  query?: string;
  tags?: ReadonlyArray<string>;
  entityTypes?: ReadonlyArray<DomainEntityType>;
  limit?: number;
  minScore?: number;
}

export interface DomainSpaceSearchResult {
  queryCoordinate: DomainCoordinate3D;
  queryTags: EntityDomainTagEntry[];
  projectionVersion: string;
  totalCandidates: number;
  hits: DomainSpaceSearchHit[];
}

export function searchDomainSpace(
  entities: ReadonlyArray<SearchableDomainEntity>,
  params: DomainSpaceSearchQuery,
): DomainSpaceSearchResult {
  const limit = Math.max(1, Math.min(100, params.limit ?? 20));
  const minScore = Math.max(0, Math.min(1, params.minScore ?? 0.08));
  const allowedTypes =
    Array.isArray(params.entityTypes) && params.entityTypes.length > 0
      ? new Set(params.entityTypes)
      : null;

  const explicitQueryTags = normalizeTagEntries(params.tags || [], 'explicit');
  const derivedQueryTags = params.query
    ? extractContextDomainTags(params.query, { contextSourceId: 'search_query', maxTags: 8 })
    : [];
  const queryTags = mergeEntityDomainTags(explicitQueryTags, derivedQueryTags, 'context_derived');
  const queryCoordinate = projectDomainTagsTo3D(queryTags);

  const queryTokens = (params.query || '')
    .toLowerCase()
    .replace(/[^a-z0-9._:-]+/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length >= 2 && !CONTEXT_STOP_WORDS.has(t));

  const filtered = allowedTypes
    ? entities.filter((e) => allowedTypes.has(e.entityType))
    : entities;

  const hits: DomainSpaceSearchHit[] = [];

  for (const entity of filtered) {
    const entityTags = normalizeTagEntries(entity.tags, 'explicit');
    const coord = entity.coordinate || projectDomainTagsTo3D(entityTags);
    const domainCmp = computeDomainTagSimilarity(queryTags, entityTags);
    const domainSimilarity = domainCmp.similarity ?? 0;

    const dist =
      queryCoordinate.tagCount > 0 && coord.tagCount > 0
        ? euclideanDistance3D(queryCoordinate, coord)
        : DOMAIN_SPACE_WORLD_RADIUS * 2;
    const spatialProximity = Number(
      Math.max(0, Math.min(1, Math.exp(-dist / (DOMAIN_SPACE_WORLD_RADIUS * 0.65)))).toFixed(4),
    );

    let textRelevance = 0;
    if (queryTokens.length > 0) {
      const haystack = `${entity.title || ''} ${entity.description || ''} ${entity.readableKey || ''} ${entityTags.map((t) => t.slug).join(' ')}`.toLowerCase();
      let matched = 0;
      for (const tok of queryTokens) {
        if (haystack.includes(tok)) matched += 1;
      }
      textRelevance = Number((matched / queryTokens.length).toFixed(4));
    }

    const score =
      queryTokens.length > 0 && queryTags.length > 0
        ? Number((domainSimilarity * 0.5 + spatialProximity * 0.2 + textRelevance * 0.3).toFixed(4))
        : queryTokens.length > 0
          ? Number((textRelevance * 0.75 + spatialProximity * 0.25).toFixed(4))
          : Number((domainSimilarity * 0.75 + spatialProximity * 0.25).toFixed(4));

    if (score < minScore) continue;

    hits.push({
      entityType: entity.entityType,
      entityId: entity.entityId,
      readableKey: entity.readableKey,
      title: entity.title,
      description: entity.description,
      score,
      domainSimilarity,
      spatialProximity,
      textRelevance,
      euclideanDistance3D: Number(dist.toFixed(3)),
      coordinate: coord,
      matchedTags: domainCmp.sharedTags,
      tags: entityTags,
    });
  }

  hits.sort((a, b) => b.score - a.score || a.euclideanDistance3D - b.euclideanDistance3D);

  return {
    queryCoordinate,
    queryTags,
    projectionVersion: DOMAIN_SPACE_PROJECTION_VERSION,
    totalCandidates: filtered.length,
    hits: hits.slice(0, limit),
  };
}

// ---------------- H. LIGHTWEIGHT ZERO-DEPENDENCY FUZZY + SEMANTIC AUTOCOMPLETE ----------------
// Designed for tiny bundle footprint (< 3 KB) and Cloudflare Workers compatibility (no Wink NLP).

function buildTrigramCounts(text: string): Map<string, number> {
  const clean = `  ${text.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()}  `;
  const counts = new Map<string, number>();
  for (let i = 0; i <= clean.length - 3; i += 1) {
    const tri = clean.slice(i, i + 3);
    counts.set(tri, (counts.get(tri) ?? 0) + 1);
  }
  return counts;
}

export function trigramSimilarity(a: string, b: string): number {
  const cleanA = (a || '').trim().toLowerCase();
  const cleanB = (b || '').trim().toLowerCase();
  if (!cleanA || !cleanB) return 0;
  if (cleanA === cleanB) return 1;
  const mapA = buildTrigramCounts(cleanA);
  const mapB = buildTrigramCounts(cleanB);
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (const [k, v] of mapA.entries()) {
    normA += v * v;
    const bv = mapB.get(k);
    if (bv !== undefined) dot += v * bv;
  }
  for (const v of mapB.values()) {
    normB += v * v;
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom > 1e-9 ? Number((dot / denom).toFixed(4)) : 0;
}

function liteStem(token: string): string {
  return token
    .toLowerCase()
    .replace(/(?:ings|ing|tions|tion|ments|ment|ities|ity|ies|ied|ed|es|s)$/, (m) =>
      token.length - m.length >= 3 ? '' : m,
    );
}

export function computeTextSimilarity(query: string, candidate: string): number {
  const q = (query || '').trim().toLowerCase();
  const c = (candidate || '').trim().toLowerCase();
  if (!q || !c) return 0;
  if (c === q) return 1;
  if (c.startsWith(q)) return 0.94;
  if (c.includes(q)) return 0.84;

  const qTokens = q
    .replace(/[^a-z0-9._:-]+/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length >= 2)
    .map(liteStem);
  const cTokens = c
    .replace(/[^a-z0-9._:-]+/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length >= 2)
    .map(liteStem);

  let tokenScore = 0;
  if (qTokens.length > 0 && cTokens.length > 0) {
    let matched = 0;
    for (const qt of qTokens) {
      if (cTokens.some((ct) => ct === qt || ct.startsWith(qt) || qt.startsWith(ct))) {
        matched += 1;
      }
    }
    tokenScore = matched / qTokens.length;
  }

  const tri = trigramSimilarity(q, c);
  return Number(Math.max(tri, tokenScore * 0.72 + tri * 0.28).toFixed(4));
}

export interface AutocompleteNodeCandidate {
  id: string;
  level: 'vision' | 'goal' | 'task';
  readableKey: string;
  title: string;
  description?: string;
  status: string;
  domainTags: string[];
  coordinate: DomainCoordinate3D;
}

export interface AutocompleteTagSuggestion {
  kind: 'domain_tag';
  slug: string;
  label: string;
  coordinate: DomainCoordinate3D;
  score: number;
  matchingNodeCount: number;
}

export interface AutocompleteNodeSuggestion {
  kind: 'node';
  id: string;
  level: 'vision' | 'goal' | 'task';
  readableKey: string;
  title: string;
  status: string;
  coordinate: DomainCoordinate3D;
  score: number;
  matchedTags: string[];
}

export interface DomainSpaceAutocompleteResult {
  tags: AutocompleteTagSuggestion[];
  nodes: AutocompleteNodeSuggestion[];
}

export function autocompleteDomainSpace(
  rawQuery: string,
  candidates: ReadonlyArray<AutocompleteNodeCandidate>,
  extraDomainTags: ReadonlyArray<string> = [],
  options?: { maxTags?: number; maxNodes?: number },
): DomainSpaceAutocompleteResult {
  const query = (rawQuery || '').trim();
  const maxTags = options?.maxTags ?? 5;
  const maxNodes = options?.maxNodes ?? 6;

  // Gather all known domain tags across current-level nodes + catalog + built-in aliases
  const tagNodeCounts = new Map<string, number>();
  for (const node of candidates) {
    for (const rawTag of node.domainTags || []) {
      const slug = canonicalizeDomainTag(rawTag);
      if (!slug) continue;
      tagNodeCounts.set(slug, (tagNodeCounts.get(slug) ?? 0) + 1);
    }
  }
  for (const rawTag of extraDomainTags) {
    const slug = canonicalizeDomainTag(rawTag);
    if (slug && !tagNodeCounts.has(slug)) {
      tagNodeCounts.set(slug, 0);
    }
  }
  for (const canonical of Object.values(BUILTIN_DOMAIN_TAG_ALIASES)) {
    if (!tagNodeCounts.has(canonical)) {
      tagNodeCounts.set(canonical, 0);
    }
  }

  // Empty query -> show top active tags & top current-level nodes
  if (!query) {
    const tags: AutocompleteTagSuggestion[] = Array.from(tagNodeCounts.entries())
      .filter(([, count]) => count > 0)
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, maxTags)
      .map(([slug, matchingNodeCount]) => ({
        kind: 'domain_tag' as const,
        slug,
        label: formatDomainTagLabel(slug),
        coordinate: projectDomainTagsTo3D([slug]),
        score: 1,
        matchingNodeCount,
      }));
    const nodes: AutocompleteNodeSuggestion[] = candidates.slice(0, maxNodes).map((n) => ({
      kind: 'node' as const,
      id: n.id,
      level: n.level,
      readableKey: n.readableKey,
      title: n.title,
      status: n.status,
      coordinate: n.coordinate,
      score: 1,
      matchedTags: (n.domainTags || []).slice(0, 3),
    }));
    return { tags, nodes };
  }

  const normalizedQueryTag = canonicalizeDomainTag(query.replace(/^#/, ''));
  const derivedQueryTags = extractContextDomainTags(query, { maxTags: 6 });

  // 1. Rank domain tags
  const tagSuggestions: AutocompleteTagSuggestion[] = [];
  for (const [slug, matchingNodeCount] of tagNodeCounts.entries()) {
    const label = formatDomainTagLabel(slug);
    const directAliasBoost = normalizedQueryTag && slug === normalizedQueryTag ? 1.0 : 0;
    const textSim = Math.max(
      computeTextSimilarity(query.replace(/^#/, ''), slug),
      computeTextSimilarity(query.replace(/^#/, ''), label),
    );
    const derivedMatch = derivedQueryTags.some((dt) => dt.slug === slug) ? 0.78 : 0;
    const score = Number(Math.max(directAliasBoost, textSim, derivedMatch).toFixed(4));
    if (score < 0.22) continue;
    tagSuggestions.push({
      kind: 'domain_tag',
      slug,
      label,
      coordinate: projectDomainTagsTo3D([slug]),
      score,
      matchingNodeCount,
    });
  }
  tagSuggestions.sort(
    (a, b) => b.score - a.score || b.matchingNodeCount - a.matchingNodeCount || a.slug.localeCompare(b.slug),
  );

  // 2. Rank current-level nodes using combined fuzzy text + semantic domain similarity
  const queryTags = mergeEntityDomainTags(
    normalizedQueryTag ? [normalizedQueryTag] : [],
    derivedQueryTags,
    'context_derived',
  );
  const nodeSuggestions: AutocompleteNodeSuggestion[] = [];
  for (const node of candidates) {
    const titleSim = computeTextSimilarity(query, node.title);
    const keySim = computeTextSimilarity(query, node.readableKey);
    const descSim = node.description ? computeTextSimilarity(query, node.description) * 0.75 : 0;
    const tagTextSim = (node.domainTags || []).reduce(
      (best, tag) => Math.max(best, computeTextSimilarity(query, tag)),
      0,
    );
    const domainCmp = computeDomainTagSimilarity(queryTags, node.domainTags || []);
    const domainSim = domainCmp.similarity ?? 0;
    const score = Number(
      Math.max(
        titleSim,
        keySim,
        descSim,
        tagTextSim * 0.9,
        domainSim * 0.92,
        titleSim * 0.55 + domainSim * 0.45,
      ).toFixed(4),
    );
    if (score < 0.18) continue;
    nodeSuggestions.push({
      kind: 'node',
      id: node.id,
      level: node.level,
      readableKey: node.readableKey,
      title: node.title,
      status: node.status,
      coordinate: node.coordinate,
      score,
      matchedTags: domainCmp.sharedTags.length > 0 ? domainCmp.sharedTags : (node.domainTags || []).slice(0, 3),
    });
  }
  nodeSuggestions.sort((a, b) => b.score - a.score || a.title.localeCompare(b.title));

  return {
    tags: tagSuggestions.slice(0, maxTags),
    nodes: nodeSuggestions.slice(0, maxNodes),
  };
}

/**
 * Computes a compact, screen-proportional minimap edge length (in CSS px)
 * based on the rendered 3D viewport dimensions and phone/touch form factor.
 */
export function computeResponsiveMinimapSize(
  viewportWidth: number,
  viewportHeight: number,
  isPhoneOrTouch = false,
): number {
  const safeW = Number.isFinite(viewportWidth) && viewportWidth > 0 ? viewportWidth : 360;
  const safeH = Number.isFinite(viewportHeight) && viewportHeight > 0 ? viewportHeight : 360;
  const minEdge = Math.min(safeW, safeH);
  const ratio = isPhoneOrTouch ? 0.18 : 0.15;
  const minPx = isPhoneOrTouch ? 72 : 84;
  const maxPx = isPhoneOrTouch ? 104 : 124;
  return Math.round(Math.max(minPx, Math.min(maxPx, minEdge * ratio)));
}

export {
  computeSemanticFabricDistortion,
  computeDistortedFabricSimilarity,
  computeProximityGhostWires,
  projectVector64To2D,
  computeSemanticFabricLayout2D,
  type SemanticFabricDistortion,
  type ProximityGhostWire,
};

export interface WorkflowSuggestionTarget {
  id: string;
  name: string;
  description?: string;
  tags?: string[];
  capabilitySlugs?: string[];
}

export function deriveWorkflowDomainTags(
  workflow: WorkflowSuggestionTarget,
  capabilityTagsBySlug?: Readonly<Record<string, ReadonlyArray<string>>>,
): EntityDomainTagEntry[] {
  const corpusParts = [
    workflow.name || '',
    workflow.description || '',
    ...(workflow.tags || []),
    ...(workflow.capabilitySlugs || []),
  ];
  const explicit: string[] = [...(workflow.tags || [])];
  for (const slug of workflow.capabilitySlugs || []) {
    const capTags = capabilityTagsBySlug?.[slug];
    if (Array.isArray(capTags)) explicit.push(...capTags);
  }
  const derived = extractContextDomainTags(corpusParts.join(' '), {
    contextSourceId: `workflow:${workflow.id}`,
    maxTags: 10,
  });
  return mergeEntityDomainTags(explicit, derived, 'context_derived');
}

export interface FabricSuggestionItem {
  id: string;
  kind: 'capability' | 'workflow';
  targetId: string;
  slug: string;
  name: string;
  description: string;
  score: number;
  baseScore: number;
  fabricBoost: number;
  matchedTags: string[];
  fabricMatchedTags: string[];
  candidateTags: string[];
  reason: string;
}

export function suggestCapabilitiesAndWorkflowsInFabric(
  targetNode: { id: string; title?: string; description?: string; domainTags?: ReadonlyArray<string> },
  capabilities: ReadonlyArray<CapabilityRecord>,
  workflows: ReadonlyArray<WorkflowSuggestionTarget>,
  fabric?: SemanticFabricDistortion | null,
  options?: { attachedIds?: ReadonlyArray<string>; limit?: number; minScore?: number; includeWorkflows?: boolean },
): FabricSuggestionItem[] {
  const limit = Math.max(1, Math.min(24, options?.limit ?? 8));
  const minScore = Math.max(0, Math.min(1, options?.minScore ?? 0.08));
  const includeWorkflows = options?.includeWorkflows !== false;
  const attachedSet = new Set(options?.attachedIds || []);

  const baseTags =
    Array.isArray(targetNode.domainTags) && targetNode.domainTags.length > 0
      ? targetNode.domainTags
      : extractContextDomainTags(`${targetNode.title || ''} ${targetNode.description || ''}`, {
          contextSourceId: `node:${targetNode.id}`,
          maxTags: 8,
        }).map((t) => t.slug);

  const targetPayload = { nodeId: targetNode.id, domainTags: baseTags };
  const results: FabricSuggestionItem[] = [];
  const capTagsBySlug: Record<string, string[]> = {};

  for (const cap of capabilities) {
    if (!cap) continue;
    const capTags = deriveCapabilityDomainTags(cap).map((t) => t.slug);
    capTagsBySlug[cap.slug] = capTags;
    capTagsBySlug[cap.id] = capTags;
    if (attachedSet.has(cap.id) || attachedSet.has(cap.slug)) continue;

    const cmp = computeDistortedFabricSimilarity(targetPayload, capTags, fabric);
    if (cmp.similarity < minScore) continue;
    const parts: string[] = [];
    if (cmp.fabricMatchedTags.length > 0) parts.push(`Fabric-warped tags: ${cmp.fabricMatchedTags.slice(0, 3).join(', ')}`);
    if (cmp.matchedTags.length > 0) parts.push(`Matched: ${cmp.matchedTags.slice(0, 3).join(', ')}`);
    if (parts.length === 0) parts.push(`64D fabric resonance ${(cmp.similarity * 100).toFixed(0)}%`);

    results.push({
      id: `suggest:capability:${cap.id}`,
      kind: 'capability',
      targetId: cap.id,
      slug: cap.slug,
      name: cap.name,
      description: cap.description || '',
      score: cmp.similarity,
      baseScore: cmp.baseSimilarity,
      fabricBoost: cmp.fabricBoost,
      matchedTags: cmp.matchedTags,
      fabricMatchedTags: cmp.fabricMatchedTags,
      candidateTags: capTags,
      reason: parts.join(' · '),
    });
  }

  if (includeWorkflows) {
    for (const wf of workflows) {
      if (!wf || attachedSet.has(wf.id)) continue;
      const wfTags = deriveWorkflowDomainTags(wf, capTagsBySlug).map((t) => t.slug);
      const cmp = computeDistortedFabricSimilarity(targetPayload, wfTags, fabric);
      if (cmp.similarity < minScore) continue;
      const parts: string[] = [];
      if (cmp.fabricMatchedTags.length > 0) parts.push(`Fabric-warped tags: ${cmp.fabricMatchedTags.slice(0, 3).join(', ')}`);
      if (cmp.matchedTags.length > 0) parts.push(`Matched: ${cmp.matchedTags.slice(0, 3).join(', ')}`);
      if (parts.length === 0) parts.push(`64D workflow resonance ${(cmp.similarity * 100).toFixed(0)}%`);

      results.push({
        id: `suggest:workflow:${wf.id}`,
        kind: 'workflow',
        targetId: wf.id,
        slug: wf.id,
        name: wf.name,
        description: wf.description || '',
        score: cmp.similarity,
        baseScore: cmp.baseSimilarity,
        fabricBoost: cmp.fabricBoost,
        matchedTags: cmp.matchedTags,
        fabricMatchedTags: cmp.fabricMatchedTags,
        candidateTags: wfTags,
        reason: parts.join(' · '),
      });
    }
  }

  return results
    .sort((a, b) => b.score - a.score || b.fabricBoost - a.fabricBoost || a.name.localeCompare(b.name))
    .slice(0, limit);
}

export const SEMANTIC_CAPABILITY_NODE_PREFIX = 'semantic-cap:';

export function makeSemanticCapabilityNodeId(
  cap: Pick<CapabilityRecord, 'id' | 'slug'> | string,
): string {
  const raw = typeof cap === 'string' ? cap : cap.slug || cap.id;
  return `${SEMANTIC_CAPABILITY_NODE_PREFIX}${String(raw || '').trim()}`;
}

export interface AmbientSemanticCapabilityNode {
  id: string;
  kind: 'capability';
  capabilityId: string;
  slug: string;
  title: string;
  description: string;
  domainTags: string[];
  width: number;
  height: number;
}

/**
 * Materializes all active app Capabilities as ambient nodes that inherently exist
 * inside semantic spaces (no manual spawning required), positioned strictly by their
 * 64D semantic tags.
 */
export function buildAmbientSemanticCapabilityNodes(
  capabilities: ReadonlyArray<CapabilityRecord>,
  options?: { width?: number; height?: number },
): AmbientSemanticCapabilityNode[] {
  if (!Array.isArray(capabilities) || capabilities.length === 0) return [];
  const width = Number.isFinite(options?.width) ? Number(options?.width) : 210;
  const height = Number.isFinite(options?.height) ? Number(options?.height) : 108;
  const seen = new Set<string>();
  const out: AmbientSemanticCapabilityNode[] = [];

  for (const cap of capabilities) {
    if (!cap || cap.status === 'disabled' || cap.status === 'deprecated') continue;
    const id = makeSemanticCapabilityNodeId(cap);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const derivedTags = deriveCapabilityDomainTags(cap).map((t) => t.slug);
    out.push({
      id,
      kind: 'capability',
      capabilityId: cap.id || cap.slug,
      slug: cap.slug || cap.id,
      title: cap.name || cap.slug || cap.id,
      description: cap.description || '',
      domainTags: derivedTags,
      width,
      height,
    });
  }
  return out;
}

export interface ProximityAutoEdgeNodeInput {
  id: string;
  kind: 'vision' | 'goal' | 'task' | 'sticky_note' | 'capability' | string;
  noteType?: string;
  isHeartbeat?: boolean;
  isProxy?: boolean;
  allowProximity?: boolean;
  domainTags?: ReadonlyArray<string>;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface BrokenProximityRef {
  id?: string;
  scopeKey?: string;
  source?: string;
  target?: string;
}

/**
 * Computes deterministic proximity-driven connections exclusively for:
 * - Sticky Notes (`auto-prox:<noteId>-><targetId>`) -> Vision / Goal
 * - Ambient Capabilities (`auto-prox-cap:<capNodeId>-><targetId>`) -> Vision / Goal
 *
 * Making AND breaking are handled purely by proximity: pairs within proximity connect,
 * pairs that drift out of proximity drop out (break automatically), and pairs explicitly
 * broken by the user (UI) or MCP client (`brokenEdges` / `dismissedEdgeIds`) stay suppressed.
 *
 * Vision-to-Vision, Goal-to-Goal, and Flow Control nodes are strictly voluntary and NEVER
 * auto-connected here.
 */
export function computeProximityAutoEdges(
  nodes: ReadonlyArray<ProximityAutoEdgeNodeInput>,
  existingEdges: ReadonlyArray<Pick<CustomEdgeItem, 'id' | 'source' | 'target'>>,
  dismissedEdgeIds: ReadonlyArray<string>,
  options?: {
    scopeKey?: string;
    maxEdgeGap?: number;
    maxCenterDistance?: number;
    maxTargetsPerNote?: number;
    maxTargetsPerCapability?: number;
    brokenEdges?: ReadonlyArray<BrokenProximityRef>;
    fabric?: SemanticFabricDistortion | null;
    minFabricSimilarity?: number;
    emergentFabricSimilarity?: number;
    emergentFabricBoost?: number;
  },
): CustomEdgeItem[] {
  const scopeKey = options?.scopeKey || 'visions:root';
  const maxEdgeGap = Number.isFinite(options?.maxEdgeGap) ? Number(options?.maxEdgeGap) : 200;
  const maxCenterDistance = Number.isFinite(options?.maxCenterDistance) ? Number(options?.maxCenterDistance) : 420;
  const maxTargetsPerNote = Math.max(1, Math.min(8, Number(options?.maxTargetsPerNote) || 4));
  const maxTargetsPerCapability = Math.max(1, Math.min(8, Number(options?.maxTargetsPerCapability) || 4));
  const minFabricSimilarity = Number.isFinite(options?.minFabricSimilarity) ? Number(options?.minFabricSimilarity) : 0.44;
  const emergentFabricSimilarity = Number.isFinite(options?.emergentFabricSimilarity) ? Number(options?.emergentFabricSimilarity) : 0.30;
  const emergentFabricBoost = Number.isFinite(options?.emergentFabricBoost) ? Number(options?.emergentFabricBoost) : 0.12;

  const dismissedSet = new Set(dismissedEdgeIds);
  const brokenPairSet = new Set<string>();
  for (const br of options?.brokenEdges || []) {
    if (!br) continue;
    if (br.scopeKey && br.scopeKey !== scopeKey) continue;
    if (br.id) dismissedSet.add(br.id);
    if (br.source && br.target) {
      brokenPairSet.add(`${br.source}->${br.target}`);
    }
  }

  const manualPairSet = new Set<string>();
  for (const e of existingEdges) {
    if (!e || !e.source || !e.target) continue;
    const eid = String(e.id || '');
    if (eid.startsWith('auto-prox:') || eid.startsWith('auto-prox-cap:')) continue;
    manualPairSet.add(`${e.source}->${e.target}`);
    manualPairSet.add(`${e.target}->${e.source}`);
  }

  const notes = nodes.filter(
    (n) =>
      n &&
      n.id &&
      n.kind === 'sticky_note' &&
      !n.isHeartbeat &&
      (!n.isProxy || n.allowProximity === true)
  );
  const capabilityNodes = nodes.filter(
    (n) => n && n.id && n.kind === 'capability'
  );
  const targets = nodes.filter(
    (n) => n && n.id && (n.kind === 'vision' || n.kind === 'goal')
  );

  const desired: CustomEdgeItem[] = [];

  // 1. Sticky Notes -> Visions / Goals by proximity
  for (const note of notes) {
    const nW = Number.isFinite(note.width) ? note.width : 220;
    const nH = Number.isFinite(note.height) ? note.height : 164;
    const nCx = note.x + nW * 0.5;
    const nCy = note.y + nH * 0.5;

    const candidates: Array<{ target: ProximityAutoEdgeNodeInput; dist: number }> = [];
    for (const target of targets) {
      const edgeId = `auto-prox:${note.id}->${target.id}`;
      if (dismissedSet.has(edgeId) || brokenPairSet.has(`${note.id}->${target.id}`)) continue;
      if (manualPairSet.has(`${note.id}->${target.id}`)) continue;

      const tW = Number.isFinite(target.width) ? target.width : 300;
      const tH = Number.isFinite(target.height) ? target.height : 140;
      const tCx = target.x + tW * 0.5;
      const tCy = target.y + tH * 0.5;

      const centerDist = Math.hypot(nCx - tCx, nCy - tCy);
      const gapX = Math.max(0, Math.abs(nCx - tCx) - (nW + tW) * 0.5);
      const gapY = Math.max(0, Math.abs(nCy - tCy) - (nH + tH) * 0.5);
      const edgeGap = Math.hypot(gapX, gapY);

      if (edgeGap <= maxEdgeGap || centerDist <= maxCenterDistance) {
        candidates.push({ target, dist: centerDist });
      }
    }

    candidates.sort((a, b) => a.dist - b.dist || a.target.id.localeCompare(b.target.id));
    for (const { target } of candidates.slice(0, maxTargetsPerNote)) {
      desired.push({
        id: `auto-prox:${note.id}->${target.id}`,
        scopeKey,
        source: note.id,
        target: target.id,
        sourceHandle: 'out-ctx:context',
        targetHandle: 'in-ctx:context',
        label: note.noteType === 'rule_set' ? 'rule_set' : 'context',
      });
    }
  }

  // 2. Ambient Capabilities -> Visions / Goals by proximity (2D fabric proximity OR distorted 64D proximity)
  for (const cap of capabilityNodes) {
    const cW = Number.isFinite(cap.width) ? cap.width : 210;
    const cH = Number.isFinite(cap.height) ? cap.height : 108;
    const cCx = cap.x + cW * 0.5;
    const cCy = cap.y + cH * 0.5;
    const capTags = Array.isArray(cap.domainTags) ? cap.domainTags.filter(Boolean) : [];

    const candidates: Array<{ target: ProximityAutoEdgeNodeInput; dist: number; score: number }> = [];
    for (const target of targets) {
      const edgeId = `auto-prox-cap:${cap.id}->${target.id}`;
      if (dismissedSet.has(edgeId) || brokenPairSet.has(`${cap.id}->${target.id}`)) continue;
      if (manualPairSet.has(`${cap.id}->${target.id}`)) continue;

      const tW = Number.isFinite(target.width) ? target.width : 300;
      const tH = Number.isFinite(target.height) ? target.height : 140;
      const tCx = target.x + tW * 0.5;
      const tCy = target.y + tH * 0.5;

      const centerDist = Math.hypot(cCx - tCx, cCy - tCy);
      const gapX = Math.max(0, Math.abs(cCx - tCx) - (cW + tW) * 0.5);
      const gapY = Math.max(0, Math.abs(cCy - tCy) - (cH + tH) * 0.5);
      const edgeGap = Math.hypot(gapX, gapY);

      const spatialClose = edgeGap <= maxEdgeGap || centerDist <= maxCenterDistance;

      let fabricSim = 0;
      let fabricClose = false;
      const targetTags = Array.isArray(target.domainTags) ? target.domainTags.filter(Boolean) : [];
      if (options?.fabric && capTags.length > 0 && targetTags.length > 0) {
        const cmp = computeDistortedFabricSimilarity(
          { nodeId: target.id, domainTags: targetTags },
          capTags,
          options.fabric,
        );
        fabricSim = cmp.similarity;
        fabricClose =
          cmp.similarity >= minFabricSimilarity ||
          (cmp.fabricBoost >= emergentFabricBoost && cmp.similarity >= emergentFabricSimilarity);
      }

      const hasSemanticMismatch =
        Boolean(options?.fabric) && capTags.length > 0 && targetTags.length > 0 && fabricSim < 0.18;
      if (fabricClose || (spatialClose && !hasSemanticMismatch)) {
        candidates.push({ target, dist: centerDist, score: fabricSim });
      }
    }

    candidates.sort(
      (a, b) => a.dist - b.dist || b.score - a.score || a.target.id.localeCompare(b.target.id),
    );
    for (const { target } of candidates.slice(0, maxTargetsPerCapability)) {
      desired.push({
        id: `auto-prox-cap:${cap.id}->${target.id}`,
        scopeKey,
        source: cap.id,
        target: target.id,
        sourceHandle: 'out-cap:capabilities',
        targetHandle: 'in-cap:capabilities',
        label: 'proximity',
      });
    }
  }

  return desired;
}

export interface DefaultCapabilityTargetInput {
  id: string;
  title?: string;
  description?: string;
  domainTags?: ReadonlyArray<string>;
  position: { x: number; y: number };
}

/**
 * Computes default capability attachments + wires (`auto-cap:...` / `auto-cap-edge:...`)
 * on the active canvas for tagged Vision & Goal nodes ranked by distorted 64D semantic
 * fabric similarity (capturing both explicit and emergent distortion-matched tags).
 */
export function computeDefaultFabricCapabilityConnections(
  targetNodes: ReadonlyArray<DefaultCapabilityTargetInput>,
  capabilities: ReadonlyArray<CapabilityRecord>,
  fabric: SemanticFabricDistortion | null | undefined,
  existingAttached: ReadonlyArray<AttachedCapabilityItem>,
  existingEdges: ReadonlyArray<CustomEdgeItem>,
  dismissedKeys: ReadonlyArray<string>,
  scopeKey: string,
  options?: { maxPerNode?: number; minScore?: number; emergentScore?: number; emergentBoost?: number },
): {
  attachments: AttachedCapabilityItem[];
  edges: CustomEdgeItem[];
} {
  if (!Array.isArray(capabilities) || capabilities.length === 0) {
    return { attachments: [], edges: [] };
  }

  const maxPerNode = Math.max(1, Math.min(4, Number(options?.maxPerNode) || 2));
  const minScore = Number.isFinite(options?.minScore) ? Number(options?.minScore) : 0.42;
  const emergentScore = Number.isFinite(options?.emergentScore) ? Number(options?.emergentScore) : 0.30;
  const emergentBoost = Number.isFinite(options?.emergentBoost) ? Number(options?.emergentBoost) : 0.12;

  const dismissedSet = new Set(dismissedKeys);
  const existingCapMap = new Map<string, AttachedCapabilityItem>();
  for (const ac of existingAttached) {
    if (ac.scopeKey === scopeKey) {
      existingCapMap.set(ac.id, ac);
    }
  }

  const connectedTargetSlugs = new Map<string, Set<string>>();
  for (const e of existingEdges) {
    if (e.scopeKey !== scopeKey) continue;
    const cap = existingCapMap.get(e.source);
    if (!cap) continue;
    const slug = cap.targetSlug || cap.targetId;
    if (!slug) continue;
    let set = connectedTargetSlugs.get(e.target);
    if (!set) {
      set = new Set<string>();
      connectedTargetSlugs.set(e.target, set);
    }
    set.add(slug);
    set.add(cap.targetId);
  }

  const attachments: AttachedCapabilityItem[] = [];
  const edges: CustomEdgeItem[] = [];

  for (const node of targetNodes) {
    const tags = Array.isArray(node.domainTags) ? node.domainTags.filter(Boolean) : [];
    if (tags.length === 0) continue;

    const alreadySlugs = connectedTargetSlugs.get(node.id);
    const ranked = suggestCapabilitiesAndWorkflowsInFabric(
      {
        id: node.id,
        title: node.title,
        description: node.description,
        domainTags: tags,
      },
      capabilities,
      [],
      fabric,
      { includeWorkflows: false, minScore: 0.25, limit: 8 },
    );

    const qualified = ranked.filter(
      (item) =>
        item.score >= minScore ||
        (item.fabricBoost >= emergentBoost && item.score >= emergentScore)
    );

    let slot = 0;
    for (const match of qualified) {
      if (slot >= maxPerNode) break;
      const dismissKey = `${node.id}::${match.slug}`;
      if (dismissedSet.has(dismissKey) || dismissedSet.has(`${node.id}::${match.targetId}`)) {
        continue;
      }
      if (alreadySlugs?.has(match.slug) || alreadySlugs?.has(match.targetId)) {
        slot += 1;
        continue;
      }

      const attachId = `auto-cap:${node.id}:${match.slug}`;
      const edgeId = `auto-cap-edge:${node.id}:${match.slug}`;
      if (dismissedSet.has(edgeId)) continue;

      attachments.push({
        id: attachId,
        scopeKey,
        kind: 'capability',
        targetId: match.targetId,
        targetSlug: match.slug,
        title: match.name,
        description: match.description || match.reason || '',
        x: Math.round(node.position.x - 250),
        y: Math.round(node.position.y + slot * 112),
      });

      edges.push({
        id: edgeId,
        scopeKey,
        source: attachId,
        target: node.id,
        sourceHandle: 'out-cap:capabilities',
        targetHandle: 'in-cap:capabilities',
        label: 'semantic',
      });

      slot += 1;
    }
  }

  return { attachments, edges };
}

