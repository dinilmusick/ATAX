/**
 * Singular modular BrainDefinition schema, Semantic Zone Masking, and 64D Brain Distortion Algebra.
 *
 * Every Brain (long-term, working, or 30-day episodic archive) shares the same
 * canonical 64D base semantic vector space (`buildTagVector64`) and is stored as
 * a portable module containing:
 *   1. Identity, mount lineage (`kind`, `mounts` with op + weight), and `masks` (semantic zone masks)
 *   2. Lossless 2D graph layout & topology (`graph`) — the source of truth
 *   3. Sparse 64D distortion delta (`distortion.tagDeltas64`, `warpPairs`) — derived
 *
 * Because distortions are sparse deltas on top of the shared base space, Brains
 * can be combined (`add`), subtracted (`subtract`), weighted (0.1x–2.0x), and
 * spatially/semantically masked (`intensity` 0.0x–2.5x across `anchorTags` zones)
 * without duplicating a vector database.
 */

import {
  SEMANTIC_FABRIC_DIMS,
  buildTagVector64,
  normalizeSemanticSlug,
} from './semantic-nlp-kernel.mjs';

export const BRAIN_DEFINITION_VERSION = 1;
export const EPISODIC_RETENTION_DAYS = 30;
export const EPISODIC_RETENTION_MS = EPISODIC_RETENTION_DAYS * 24 * 60 * 60 * 1000;
export const WORKING_BRAIN_SCOPE_PREFIX = 'visions:working:';

function round5(n) {
  return Math.round(n * 1e5) / 1e5;
}

function dotVec64(a, b) {
  let sum = 0;
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i += 1) sum += (Number(a[i]) || 0) * (Number(b[i]) || 0);
  return sum;
}

function normalizeVec64(vec) {
  let normSq = 0;
  for (let i = 0; i < vec.length; i += 1) normSq += vec[i] * vec[i];
  const norm = Math.sqrt(normSq);
  if (norm <= 1e-12) return vec.map(() => 0);
  return vec.map((v) => v / norm);
}

function hashStringFNV1a(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

export function normalizeBrainMount(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const brainId = String(raw.brainId || raw.id || '').trim();
  if (!brainId) return null;
  const op = raw.op === 'subtract' ? 'subtract' : 'add';
  const weightNum = Number(raw.weight);
  const weight = Number.isFinite(weightNum) ? Math.max(0.1, Math.min(2.0, Math.round(weightNum * 100) / 100)) : 1.0;
  return {
    brainId,
    name: typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim().slice(0, 120) : brainId,
    color: typeof raw.color === 'string' && raw.color.trim() ? raw.color.trim().slice(0, 32) : '#E04819',
    op,
    weight,
    source: raw.source === 'auto' ? 'auto' : 'manual',
    ...(Number.isFinite(Number(raw.resonanceScore)) ? { resonanceScore: Math.max(0, Math.min(1, Math.round(Number(raw.resonanceScore) * 1000) / 1000)) } : {}),
    ...(Number.isFinite(Number(raw.missedTurns)) && Number(raw.missedTurns) >= 0 ? { missedTurns: Math.floor(Number(raw.missedTurns)) } : {}),
    ...(typeof raw.lastMatchedAt === 'string' && raw.lastMatchedAt ? { lastMatchedAt: raw.lastMatchedAt } : {}),
    mountedAt: typeof raw.mountedAt === 'string' && raw.mountedAt ? raw.mountedAt : new Date().toISOString(),
  };
}

export function normalizeBrainMask(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const id = String(raw.id || '').trim() || `mask-${hashStringFNV1a(JSON.stringify(raw) + Date.now()).slice(0, 8)}`;
  const anchorTags = Array.from(
    new Set(
      (Array.isArray(raw.anchorTags) ? raw.anchorTags : Array.isArray(raw.anchor_tags) ? raw.anchor_tags : [])
        .map((t) => normalizeSemanticSlug(String(t || '')))
        .filter(Boolean),
    ),
  ).slice(0, 16);
  const intensityNum = Number(raw.intensity);
  const intensity = Number.isFinite(intensityNum)
    ? Math.max(0, Math.min(2.5, Math.round(intensityNum * 100) / 100))
    : 1.5;
  const radiusNum = Number(raw.radius);
  const radius = Number.isFinite(radiusNum)
    ? Math.max(0.1, Math.min(1.0, Math.round(radiusNum * 100) / 100))
    : 0.45;
  const targetBrainIdRaw = raw.targetBrainId ?? raw.target_brain_id;
  const targetBrainId = typeof targetBrainIdRaw === 'string' && targetBrainIdRaw.trim() ? targetBrainIdRaw.trim() : null;
  const now = new Date().toISOString();

  return {
    id,
    name: typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim().slice(0, 120) : `Zone Mask (${anchorTags.slice(0, 2).join(', ') || 'global'})`,
    anchorTags,
    intensity,
    radius,
    invert: Boolean(raw.invert),
    targetBrainId,
    enabled: raw.enabled !== false,
    createdAt: typeof raw.createdAt === 'string' && raw.createdAt ? raw.createdAt : now,
    updatedAt: now,
  };
}

/**
 * Computes the multiplicative intensity gain for a tag in 64D semantic space
 * under a list of enabled `BrainDistortionMask` rules.
 *
 * - Exact anchor tag match -> membership m = 1.0
 * - Nearby semantic tag -> smooth cosine falloff within `radius`
 * - `invert: true` -> flips membership to `1 - m`
 * - Per-mask gain = `1 + m * (intensity - 1)` (0.0 mutes, <1 attenuates, >1 amplifies)
 */
export function evaluateMaskGainForTag(tagSlug, baseVec, masks = []) {
  const clean = normalizeSemanticSlug(tagSlug);
  if (!clean || !Array.isArray(masks) || masks.length === 0) return 1.0;

  let totalGain = 1.0;
  for (const mask of masks) {
    if (!mask || mask.enabled === false) continue;
    const anchors = Array.isArray(mask.anchorTags) ? mask.anchorTags : [];
    if (anchors.length === 0) continue;

    let membership = 0;
    if (anchors.includes(clean)) {
      membership = 1.0;
    } else if (Array.isArray(baseVec) && baseVec.length === SEMANTIC_FABRIC_DIMS) {
      let centroid = mask._centroid64;
      if (!centroid) {
        const acc = new Array(SEMANTIC_FABRIC_DIMS).fill(0);
        let count = 0;
        for (const a of anchors) {
          const av = buildTagVector64(a);
          if (!av) continue;
          for (let d = 0; d < SEMANTIC_FABRIC_DIMS; d += 1) acc[d] += av[d];
          count += 1;
        }
        centroid = count > 0 ? normalizeVec64(acc) : null;
        mask._centroid64 = centroid;
      }
      if (centroid) {
        const sim = Math.max(0, dotVec64(baseVec, centroid));
        const radius = Math.max(0.1, Math.min(1.0, Number(mask.radius) || 0.45));
        const threshold = 1 - radius;
        if (sim >= threshold) {
          membership = Math.max(0, Math.min(1, (sim - threshold) / radius));
        }
      }
    }

    if (mask.invert) {
      membership = 1 - membership;
    }

    const intensity = Number.isFinite(Number(mask.intensity)) ? Math.max(0, Math.min(2.5, Number(mask.intensity))) : 1.0;
    const maskGain = 1 + membership * (intensity - 1);
    totalGain *= Math.max(0, maskGain);
  }
  return Math.max(0, Math.min(4.0, totalGain));
}

/**
 * Extracts a sparse, compact 64D distortion delta from a `computeSemanticFabricDistortion`
 * result. Only tags whose warped vector shifted away from the canonical base vector are stored.
 */
export function extractSparseDistortionDelta(fabric) {
  const tagDeltas64 = {};
  const tagVectors = fabric?.tagVectors64 && typeof fabric.tagVectors64 === 'object' ? fabric.tagVectors64 : {};
  const warpPairs = Array.isArray(fabric?.warpPairs)
    ? fabric.warpPairs
        .filter((p) => p && p.tagA && p.tagB && Number(p.strength) > 0.01)
        .map((p) => ({
          tagA: normalizeSemanticSlug(p.tagA),
          tagB: normalizeSemanticSlug(p.tagB),
          strength: round5(Number(p.strength)),
          source: p.source === 'edge' ? 'edge' : 'proximity',
        }))
        .filter((p) => p.tagA && p.tagB && p.tagA !== p.tagB)
    : [];

  for (const [rawSlug, warpedVec] of Object.entries(tagVectors)) {
    const slug = normalizeSemanticSlug(rawSlug);
    if (!slug || !Array.isArray(warpedVec) || warpedVec.length !== SEMANTIC_FABRIC_DIMS) continue;
    const baseVec = buildTagVector64(slug);
    if (!baseVec || baseVec.length !== SEMANTIC_FABRIC_DIMS) continue;
    const delta = new Array(SEMANTIC_FABRIC_DIMS);
    let maxAbs = 0;
    for (let d = 0; d < SEMANTIC_FABRIC_DIMS; d += 1) {
      const diff = (Number(warpedVec[d]) || 0) - (Number(baseVec[d]) || 0);
      const abs = Math.abs(diff);
      if (abs > maxAbs) maxAbs = abs;
      delta[d] = round5(diff);
    }
    if (maxAbs > 1e-5) {
      tagDeltas64[slug] = delta;
    }
  }

  const pinnedTags = Object.keys(tagDeltas64).sort();
  const signature = JSON.stringify({ pinnedTags, warpPairs });
  return {
    dims: SEMANTIC_FABRIC_DIMS,
    pinnedTagCount: pinnedTags.length,
    pinnedTags,
    tagDeltas64,
    warpPairs,
    versionHash: hashStringFNV1a(signature),
  };
}

/**
 * Builds the singular modular BrainDefinition object combining identity,
 * lossless graph layout, mount lineage, semantic zone masks, and sparse 64D distortion delta.
 */
export function buildBrainDefinition(meta = {}, graphSlice = {}, fabric = null) {
  const now = new Date().toISOString();
  const kind = meta.kind === 'working' || meta.kind === 'episodic' ? meta.kind : 'long_term';
  const mounts = Array.isArray(meta.mounts)
    ? meta.mounts.map(normalizeBrainMount).filter(Boolean)
    : [];
  const masks = Array.isArray(meta.masks)
    ? meta.masks.map(normalizeBrainMask).filter(Boolean)
    : [];
  const distortion = meta.distortion && meta.distortion.tagDeltas64
    ? meta.distortion
    : extractSparseDistortionDelta(fabric);

  return {
    schemaVersion: BRAIN_DEFINITION_VERSION,
    id: String(meta.id || 'brain-default'),
    name: String(meta.name || 'Primary Brain'),
    description: String(meta.description || ''),
    kind,
    scopeKey: String(meta.scopeKey || 'visions:root'),
    color: String(meta.color || '#E04819'),
    tags: Array.isArray(meta.tags) ? meta.tags.map((t) => String(t).trim().toLowerCase()).filter(Boolean) : [],
    isDefault: Boolean(meta.isDefault),
    mounts,
    masks,
    graph: {
      viewport: graphSlice.viewport || null,
      nodeLayouts: graphSlice.nodeLayouts && typeof graphSlice.nodeLayouts === 'object' ? graphSlice.nodeLayouts : {},
      customNodes: Array.isArray(graphSlice.customNodes) ? graphSlice.customNodes : [],
      stickyNotes: Array.isArray(graphSlice.stickyNotes) ? graphSlice.stickyNotes : [],
      edges: Array.isArray(graphSlice.edges) ? graphSlice.edges : [],
      attachedCapabilities: Array.isArray(graphSlice.attachedCapabilities) ? graphSlice.attachedCapabilities : [],
      groupBoxes: Array.isArray(graphSlice.groupBoxes) ? graphSlice.groupBoxes : [],
      branchingNodes: Array.isArray(graphSlice.branchingNodes) ? graphSlice.branchingNodes : [],
    },
    distortion,
    createdAt: meta.createdAt || now,
    updatedAt: meta.updatedAt || now,
    ...(meta.archivedAt ? { archivedAt: meta.archivedAt } : {}),
    ...(meta.expiresAt ? { expiresAt: meta.expiresAt } : {}),
  };
}

/**
 * Brain Algebra: composes a local fabric distortion with any number of mounted
 * Brain distortions using `add` (+weight) and `subtract` (-weight) operations
 * and optional Semantic Zone Masks (`masks`) over the shared canonical 64D base space.
 *
 * Returns a `SemanticFabricDistortion`-compatible object ready for
 * `computeDistortedFabricSimilarity()` and `suggestCapabilitiesAndWorkflowsInFabric()`.
 */
export function composeBrainDistortions(localFabric = null, mountedItems = [], masks = []) {
  const localDelta = extractSparseDistortionDelta(localFabric);
  const mounts = Array.isArray(mountedItems) ? mountedItems : [];
  const activeMasks = (Array.isArray(masks) ? masks : [])
    .map((m) => (m && typeof m === 'object' ? { ...m } : null))
    .filter((m) => m && m.enabled !== false && Array.isArray(m.anchorTags) && m.anchorTags.length > 0);
  const globalMasks = activeMasks.filter((m) => !m.targetBrainId);

  // Collect all tags touched by local fabric or any mounted brain
  const touchedTags = new Set(Object.keys(localDelta.tagDeltas64));
  if (localFabric?.tagVectors64) {
    for (const slug of Object.keys(localFabric.tagVectors64)) {
      const clean = normalizeSemanticSlug(slug);
      if (clean) touchedTags.add(clean);
    }
  }
  for (const m of mounts) {
    const deltas = m?.distortion?.tagDeltas64;
    if (deltas && typeof deltas === 'object') {
      for (const slug of Object.keys(deltas)) {
        const clean = normalizeSemanticSlug(slug);
        if (clean) touchedTags.add(clean);
      }
    }
  }

  // Combine sparse 64D deltas onto the canonical shared base vectors with weight + mask gains
  const composedTagVectors64 = {};
  const composedTagDeltas64 = {};
  const tagGlobalGain = {};

  for (const slug of touchedTags) {
    const baseVec = buildTagVector64(slug);
    if (!baseVec || baseVec.length !== SEMANTIC_FABRIC_DIMS) continue;

    const accDelta = new Array(SEMANTIC_FABRIC_DIMS).fill(0);
    const localD = localDelta.tagDeltas64[slug];
    if (Array.isArray(localD) && localD.length === SEMANTIC_FABRIC_DIMS) {
      for (let d = 0; d < SEMANTIC_FABRIC_DIMS; d += 1) accDelta[d] += Number(localD[d]) || 0;
    }

    for (const m of mounts) {
      const mDelta = m?.distortion?.tagDeltas64?.[slug];
      if (!Array.isArray(mDelta) || mDelta.length !== SEMANTIC_FABRIC_DIMS) continue;
      const sign = m.op === 'subtract' ? -1 : 1;
      const weightNum = Number(m.weight);
      const weight = Number.isFinite(weightNum) ? Math.max(0.1, Math.min(2.0, weightNum)) : 1.0;
      const mountMasks = activeMasks.filter((mask) => mask.targetBrainId === m.brainId);
      const mountGain = mountMasks.length > 0 ? evaluateMaskGainForTag(slug, baseVec, mountMasks) : 1.0;
      const factor = sign * weight * mountGain;
      for (let d = 0; d < SEMANTIC_FABRIC_DIMS; d += 1) {
        accDelta[d] += factor * (Number(mDelta[d]) || 0);
      }
    }

    const gGain = globalMasks.length > 0 ? evaluateMaskGainForTag(slug, baseVec, globalMasks) : 1.0;
    tagGlobalGain[slug] = gGain;

    const combinedRaw = new Array(SEMANTIC_FABRIC_DIMS);
    for (let d = 0; d < SEMANTIC_FABRIC_DIMS; d += 1) {
      combinedRaw[d] = baseVec[d] + accDelta[d] * gGain;
    }
    const effectiveVec = normalizeVec64(combinedRaw);
    composedTagVectors64[slug] = effectiveVec;

    const netDelta = new Array(SEMANTIC_FABRIC_DIMS);
    let maxAbs = 0;
    for (let d = 0; d < SEMANTIC_FABRIC_DIMS; d += 1) {
      const diff = effectiveVec[d] - baseVec[d];
      if (Math.abs(diff) > maxAbs) maxAbs = absOrZero(diff);
      netDelta[d] = round5(diff);
    }
    if (maxAbs > 1e-5) {
      composedTagDeltas64[slug] = netDelta;
    }
  }

  // Merge warp pairs with add / subtract algebra and mask gains
  const pairMap = new Map();
  const applyPairs = (pairs, factor, targetedMasks = []) => {
    for (const p of Array.isArray(pairs) ? pairs : []) {
      const a = normalizeSemanticSlug(p?.tagA || '');
      const b = normalizeSemanticSlug(p?.tagB || '');
      if (!a || !b || a === b) continue;
      const [lo, hi] = a < b ? [a, b] : [b, a];
      let pairMaskGain = 1.0;
      if (targetedMasks.length > 0) {
        const gA = evaluateMaskGainForTag(lo, buildTagVector64(lo), targetedMasks);
        const gB = evaluateMaskGainForTag(hi, buildTagVector64(hi), targetedMasks);
        pairMaskGain = (gA + gB) * 0.5;
      }
      const key = `${lo}::${hi}`;
      const prev = pairMap.get(key) || { tagA: lo, tagB: hi, strength: 0, source: p.source || 'proximity' };
      prev.strength += factor * pairMaskGain * (Number(p.strength) || 0);
      if (p.source === 'edge') prev.source = 'edge';
      pairMap.set(key, prev);
    }
  };

  applyPairs(localDelta.warpPairs, 1);
  for (const m of mounts) {
    const sign = m?.op === 'subtract' ? -1 : 1;
    const weightNum = Number(m?.weight);
    const weight = Number.isFinite(weightNum) ? Math.max(0.1, Math.min(2.0, weightNum)) : 1.0;
    const mountMasks = activeMasks.filter((mask) => mask.targetBrainId === m.brainId);
    applyPairs(m?.distortion?.warpPairs, sign * weight, mountMasks);
  }

  const composedWarpPairs = Array.from(pairMap.values())
    .map((p) => {
      if (globalMasks.length === 0) return p;
      const gA = tagGlobalGain[p.tagA] ?? evaluateMaskGainForTag(p.tagA, buildTagVector64(p.tagA), globalMasks);
      const gB = tagGlobalGain[p.tagB] ?? evaluateMaskGainForTag(p.tagB, buildTagVector64(p.tagB), globalMasks);
      return { ...p, strength: p.strength * ((gA + gB) * 0.5) };
    })
    .filter((p) => p.strength > 0.02)
    .map((p) => ({ ...p, strength: round5(Math.min(1, p.strength)) }))
    .sort((a, b) => b.strength - a.strength);

  // Re-evaluate node distorted vectors using the composed tag vectors
  const nodeVectors64 = {};
  if (localFabric?.nodeVectors64 && typeof localFabric.nodeVectors64 === 'object') {
    for (const [nodeId, entry] of Object.entries(localFabric.nodeVectors64)) {
      const tags = Array.isArray(entry?.tags) ? entry.tags : [];
      const acc = new Array(SEMANTIC_FABRIC_DIMS).fill(0);
      let count = 0;
      for (const slug of tags) {
        const vec = composedTagVectors64[slug] || buildTagVector64(slug);
        if (!vec) continue;
        for (let d = 0; d < SEMANTIC_FABRIC_DIMS; d += 1) acc[d] += vec[d];
        count += 1;
      }
      nodeVectors64[nodeId] = {
        ...entry,
        distortedVector64: count > 0 ? normalizeVec64(acc) : entry?.distortedVector64 || null,
      };
    }
  }

  const pinnedTags = Object.keys(composedTagDeltas64).sort();
  return {
    ...(localFabric || {}),
    dims: SEMANTIC_FABRIC_DIMS,
    tagVectors64: composedTagVectors64,
    tagDeltas64: composedTagDeltas64,
    pinnedTags,
    pinnedTagCount: pinnedTags.length,
    warpPairs: composedWarpPairs,
    nodeVectors64,
    composedFromCount: mounts.length,
    activeMaskCount: activeMasks.length,
    mountsSummary: mounts.map((m) => ({
      brainId: m.brainId,
      name: m.name || m.brainId,
      op: m.op === 'subtract' ? 'subtract' : 'add',
      weight: Number.isFinite(Number(m.weight)) ? Number(m.weight) : 1.0,
    })),
  };
}

function absOrZero(n) {
  return Number.isFinite(n) ? Math.abs(n) : 0;
}

/**
 * Filters episodic Working Brain history to entries within the rolling 30-day
 * retention window, sorted newest-first.
 */
export function pruneEpisodicHistory(history = [], nowMs = Date.now(), retentionDays = EPISODIC_RETENTION_DAYS) {
  const cutoff = nowMs - Math.max(1, retentionDays) * 24 * 60 * 60 * 1000;
  return (Array.isArray(history) ? history : [])
    .filter((entry) => {
      if (!entry || !entry.id) return false;
      const ts = Date.parse(entry.archivedAt || entry.updatedAt || entry.createdAt || '');
      if (!Number.isFinite(ts)) return true;
      return ts >= cutoff;
    })
    .sort((a, b) => {
      const ta = Date.parse(a.archivedAt || a.updatedAt || a.createdAt || '') || 0;
      const tb = Date.parse(b.archivedAt || b.updatedAt || b.createdAt || '') || 0;
      return tb - ta;
    });
}
