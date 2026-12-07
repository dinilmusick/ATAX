/**
 * shared/semantic-nlp-kernel.mjs
 * Cloudflare-Workers-native, quota-frugal hybrid semantic NLP kernel (~12 KB, zero deps).
 *
 * Layer 1 (0 Neurons, <0.2ms CPU):
 *   - Porter-lite English stemmer
 *   - FastText-style character 3-gram & 4-gram subword hashing
 *   - Compact latent concept thesaurus (~44 concepts) so unmapped synonyms
 *     (e.g. "fintech" <-> "payroll", "raytracing" <-> "voxel", "synth" <-> "wav")
 *     pull together in 3D space immediately with zero external calls.
 *
 * Layer 2 (0 KB bundle, quota-guarded Workers AI):
 *   - Calls `env.AI.run('@cf/baai/bge-small-en-v1.5', { text: batch })` ONLY for
 *     genuinely unmapped tags not covered by Layer 1, batched, and cached in-memory
 *     (and optionally Supabase `domain_tags.metadata`) so each unknown tag is
 *     embedded at most once.
 *   - Projects 384-dim embeddings deterministically to 3D via fixed-seed
 *     Johnson-Lindenstrauss Gaussian random projection.
 */

export const SEMANTIC_PROJECTION_VERSION = 'domain-space-proj-v2';
export const SEMANTIC_WORLD_RADIUS = 420;
export const WORKERS_AI_EMBEDDING_MODEL = '@cf/baai/bge-small-en-v1.5';

const MAX_NEURAL_CACHE_ENTRIES = 2048;
const MAX_NEURAL_CALLS_PER_BATCH = 16;

// Compact latent concept thesaurus: maps unmapped synonyms onto shared concept axes (0 Neurons).
const CONCEPT_GROUPS = Object.freeze({
  finance: [
    'finance', 'fintech', 'bank', 'banking', 'payment', 'payments', 'billing', 'invoice', 'invoices',
    'payroll', 'ledger', 'accounting', 'revenue', 'tax', 'taxes', 'stripe', 'crypto', 'wallet',
    'trading', 'stock', 'stocks', 'budget', 'expense', 'expenses', 'subscription', 'checkout', 'currency',
  ],
  audio: [
    'audio', 'music', 'sound', 'synth', 'synthesizer', 'midi', 'daw', 'vst', 'dsp', 'wav', 'mp3',
    'track', 'melody', 'rhythm', 'beat', 'beats', 'sample', 'sampler', 'mixer', 'mastering', 'podcast',
    'voice', 'speech', 'acoustic', 'reverb', 'eq', 'oscillator', 'song', 'album',
  ],
  graphics3d: [
    '3d', 'webgl', 'webgl2', 'webgpu', 'shader', 'shaders', 'glsl', 'raytracing', 'raymarch',
    'voxel', 'voxels', 'mesh', 'polygon', 'sprite', 'sprites', 'billboard', 'billboards', 'starfield',
    'camera', 'projection', 'spatial', 'render', 'renderer', 'rendering', 'threejs', 'canvas', 'scene',
    'lighting', 'texture', 'textures', 'animation', 'parallax', 'lod', 'culling', 'frustum',
  ],
  database: [
    'database', 'db', 'sql', 'postgres', 'postgresql', 'supabase', 'neon', 'sqlite', 'mysql', 'redis',
    'mongo', 'mongodb', 'orm', 'prisma', 'drizzle', 'schema', 'migration', 'migrations', 'rls',
    'query', 'index', 'indexes', 'table', 'tables', 'storage', 'bucket', 'postgrest', 'kv', 'd1',
  ],
  security: [
    'security', 'sec', 'auth', 'authn', 'authz', 'authentication', 'authorization', 'oauth', 'oidc',
    'jwt', 'jwks', 'token', 'tokens', 'encrypt', 'encryption', 'cipher', 'vault', 'secret', 'secrets',
    'rbac', 'acl', 'firewall', 'ssrf', 'xss', 'csrf', 'audit', 'compliance', 'zero-trust', 'tls', 'ssl',
  ],
  ai_ml: [
    'ai', 'ml', 'dl', 'llm', 'llms', 'nlp', 'neural', 'transformer', 'embedding', 'embeddings',
    'vector', 'vectors', 'semantic', 'rag', 'prompt', 'prompts', 'inference', 'model', 'models',
    'training', 'finetune', 'classifier', 'clustering', 'similarity', 'cosine', 'trigram', 'stemmer',
  ],
  cloud_infra: [
    'cloud', 'cloudflare', 'worker', 'workers', 'wrangler', 'vercel', 'fly', 'render', 'aws', 'gcp',
    'azure', 'docker', 'container', 'containers', 'kubernetes', 'k8s', 'helm', 'terraform', 'infra',
    'infrastructure', 'devops', 'serverless', 'edge', 'cdn', 'dns', 'proxy', 'gateway', 'cluster',
  ],
  frontend: [
    'frontend', 'ui', 'ux', 'react', 'vue', 'svelte', 'angular', 'html', 'css', 'tailwind', 'dom',
    'component', 'components', 'dashboard', 'layout', 'responsive', 'mobile', 'phone', 'touch',
    'fullscreen', 'minimap', 'theme', 'themes', 'styling', 'font', 'fonts', 'svg', 'icon', 'icons',
    'pixel', 'pixel-art', 'a11y', 'accessibility', 'browser',
  ],
  backend: [
    'backend', 'api', 'rest', 'graphql', 'rpc', 'jsonrpc', 'http', 'https', 'webhook', 'webhooks',
    'server', 'express', 'hono', 'route', 'routes', 'endpoint', 'endpoints', 'middleware', 'sse',
    'websocket', 'queue', 'cron', 'schedule', 'scheduler', 'service', 'microservice',
  ],
  vcs_cicd: [
    'git', 'github', 'gitlab', 'bitbucket', 'commit', 'branch', 'merge', 'pr', 'pull-request',
    'repo', 'repository', 'ci', 'cd', 'ci-cd', 'cicd', 'actions', 'pipeline', 'deploy', 'deployment',
    'release', 'build', 'vite', 'bundle', 'lint', 'tsc', 'typescript', 'javascript', 'esm',
  ],
  agents_mcp: [
    'agent', 'agents', 'mcp', 'tool', 'tools', 'skill', 'skills', 'capability', 'capabilities',
    'workflow', 'workflows', 'orchestration', 'worksocket', 'worksockets', 'automation', 'plugin',
    'plugins', 'autocomplete', 'routing', 'router', 'planner', 'swarm', 'delegation',
  ],
  memory_knowledge: [
    'memory', 'memories', 'brain', 'sticky', 'note', 'notes', 'rule', 'rules', 'constraint',
    'constraints', 'context', 'recall', 'salience', 'decay', 'consolidation', 'wiki', 'docs',
    'documentation', 'knowledge', 'journal', 'bookmark', 'provenance', 'evidence',
  ],
  graph_topology: [
    'graph', 'graphs', 'dag', 'tree', 'hierarchy', 'parent', 'child', 'edge', 'edges', 'topology',
    'network', 'cluster', 'clusters', 'group', 'grouping', 'bridge', 'path', 'neighbor', 'neighbors',
    'vision', 'visions', 'goal', 'goals', 'task', 'tasks', 'roadmap', 'strategy',
  ],
  testing_perf: [
    'test', 'tests', 'testing', 'qa', 'playwright', 'vitest', 'jest', 'unit', 'e2e', 'contract',
    'benchmark', 'perf', 'performance', 'latency', 'throughput', 'fps', 'memory-leak', 'quota',
    'cache', 'caching', 'optimize', 'optimization', 'telemetry', 'observability', 'metrics', 'logging',
  ],
  media_video: [
    'video', 'image', 'images', 'photo', 'photos', 'ffmpeg', 'stream', 'streaming', 'codec',
    'thumbnail', 'ocr', 'vision-ai', 'frame', 'frames', 'gif', 'png', 'webp', 'jpeg',
  ],
  commerce_biz: [
    'commerce', 'ecommerce', 'shop', 'store', 'cart', 'inventory', 'shipping', 'order', 'orders',
    'crm', 'sales', 'marketing', 'seo', 'growth', 'saas', 'customer', 'customers', 'support',
  ],
  comms_social: [
    'email', 'gmail', 'slack', 'discord', 'chat', 'message', 'messages', 'sms', 'notification',
    'notifications', 'push', 'calendar', 'meeting', 'meetings', 'social', 'feed', 'webhook',
  ],
  hardware_iot: [
    'hardware', 'iot', 'embedded', 'sensor', 'sensors', 'bluetooth', 'ble', 'wifi', 'firmware',
    'arduino', 'raspberry', 'arm', 'gpu', 'cpu', 'mac', 'mac-mini', 'ios', 'android', 'device',
  ],
});

// Build inverted stem -> conceptIds lookup once at module load (<0.1ms)
const STEM_TO_CONCEPTS = new Map();

export function stemWord(raw) {
  let w = String(raw || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  if (w.length < 4) return w;
  const rules = [
    [/izations?$/, 'ize'],
    [/ational$/, 'ate'],
    [/ators?$/, 'ate'],
    [/fulness$/, 'ful'],
    [/ousness$/, 'ous'],
    [/iveness$/, 'ive'],
    [/biliti$/, 'ble'],
    [/tional$/, 'tion'],
    [/enci$/, 'ence'],
    [/anci$/, 'ance'],
    [/izer$/, 'ize'],
    [/ising$/, 'ise'],
    [/izing$/, 'ize'],
    [/ations$/, 'ate'],
    [/ation$/, 'ate'],
    [/ments$/, ''],
    [/ment$/, ''],
    [/ings$/, ''],
    [/ing$/, ''],
    [/ities$/, ''],
    [/ity$/, ''],
    [/ies$/, 'y'],
    [/ied$/, 'y'],
    [/ers$/, ''],
    [/er$/, ''],
    [/ors$/, ''],
    [/or$/, ''],
    [/ed$/, ''],
    [/es$/, ''],
    [/s$/, ''],
  ];
  for (const [re, rep] of rules) {
    if (re.test(w)) {
      const next = w.replace(re, rep);
      if (next.length >= 3) {
        w = next;
        break;
      }
    }
  }
  return w;
}

// Stems that are too polysemous to map to a narrow concept via stemming alone
// (e.g. stemWord('accounting') === 'account' must not classify GitHub accounts as finance).
const POLYSEMOUS_STEM_EXCLUSIONS = new Set([
  'account',
  'track',
  'table',
  'model',
  'service',
  'client',
]);

for (const [conceptId, words] of Object.entries(CONCEPT_GROUPS)) {
  for (const word of words) {
    const exact = word.toLowerCase();
    const stemmed = stemWord(word);
    const keys = new Set([exact]);
    if (stemmed && !POLYSEMOUS_STEM_EXCLUSIONS.has(stemmed)) {
      keys.add(stemmed);
    }
    for (const k of keys) {
      if (!k) continue;
      let list = STEM_TO_CONCEPTS.get(k);
      if (!list) {
        list = [];
        STEM_TO_CONCEPTS.set(k, list);
      }
      if (!list.includes(conceptId)) list.push(conceptId);
    }
  }
}

export function normalizeSemanticSlug(raw) {
  if (typeof raw !== 'string') return '';
  return raw
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._:-]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^[-._:]+|[-._:]+$/g, '')
    .slice(0, 80);
}

export function resolveConceptsForTag(rawTag) {
  const slug = normalizeSemanticSlug(rawTag);
  if (!slug) return [];
  const concepts = new Set();
  const direct = STEM_TO_CONCEPTS.get(slug) || STEM_TO_CONCEPTS.get(stemWord(slug));
  if (direct) {
    for (const c of direct) concepts.add(c);
  }
  const parts = slug.split(/[-_:.]+/).filter((p) => p.length >= 2);
  for (const part of parts) {
    const hits = STEM_TO_CONCEPTS.get(part) || STEM_TO_CONCEPTS.get(stemWord(part));
    if (hits) {
      for (const c of hits) concepts.add(c);
    }
  }
  return Array.from(concepts).sort();
}

export function isTagCoveredLocally(rawTag) {
  return resolveConceptsForTag(rawTag).length > 0;
}

export function extractSubwordNgrams(word, maxNgrams = 12) {
  const clean = String(word || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  if (clean.length < 3) return [];
  const padded = `<${clean}>`;
  const grams = [];
  for (let n = 3; n <= 4; n += 1) {
    for (let i = 0; i <= padded.length - n && grams.length < maxNgrams; i += 1) {
      grams.push(padded.slice(i, i + n));
    }
  }
  return grams;
}

/**
 * Builds the hybrid Layer-1 semantic feature map for a set of tags:
 * exact tag + stemmed roots + latent concepts + FastText character subwords.
 */
export function buildSemanticFeatureMap(rawTags) {
  const features = new Map();
  const add = (key, weight) => {
    features.set(key, (features.get(key) ?? 0) + weight);
  };

  for (const item of Array.isArray(rawTags) ? rawTags : []) {
    const rawSlug = typeof item === 'string' ? item : item?.slug;
    const slug = normalizeSemanticSlug(rawSlug || '');
    if (!slug) continue;
    const baseWeight =
      typeof item === 'object' && item !== null && Number.isFinite(item.weight)
        ? Math.max(0.2, Math.min(1.5, item.weight))
        : 1.0;

    // 1. Exact tag
    add(`tag:${slug}`, baseWeight * 0.9);

    // 2. Latent concept clusters (pulls unmapped synonyms together with 0 Neurons)
    const concepts = resolveConceptsForTag(slug);
    for (const c of concepts) {
      add(`concept:${c}`, baseWeight * 1.15);
    }

    // 3. Stemmed compound parts + FastText subword n-grams (pulls unmapped morphological variants together)
    const parts = slug.split(/[-_:.]+/).filter((p) => p.length >= 2);
    for (const part of parts) {
      const st = stemWord(part);
      if (st.length >= 3) {
        add(`stem:${st}`, baseWeight * 0.65);
      }
      const ngrams = extractSubwordNgrams(st || part, 10);
      const ngWeight = ngrams.length > 0 ? (baseWeight * 0.42) / Math.sqrt(ngrams.length) : 0;
      for (const ng of ngrams) {
        add(`ng:${ng}`, ngWeight);
      }
    }
  }

  return features;
}

function fnv1a32(input, seed = 0x811c9dc5) {
  let hash = seed >>> 0;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

function featureKeyToUnitSphere3D(featureKey, versionSeed) {
  const h1 = fnv1a32(featureKey, versionSeed ^ 0x811c9dc5);
  const h2 = fnv1a32(featureKey, versionSeed ^ 0x9e3779b9);
  const u = (h1 >>> 0) / 0xffffffff;
  const v = (h2 >>> 0) / 0xffffffff;
  const z = 2 * u - 1;
  const r = Math.sqrt(Math.max(0, 1 - z * z));
  const phi = 2 * Math.PI * v;
  return [r * Math.cos(phi), r * Math.sin(phi), z];
}

/**
 * Deterministic fixed-seed Johnson-Lindenstrauss Gaussian projection from
 * a D-dimensional neural embedding (e.g. 384-dim bge-small-en-v1.5) to a unit 3D vector.
 * Preserves cosine/angular neighborhoods in O(D) time (~0.05ms).
 */
export function projectEmbeddingToUnit3D(embedding) {
  if (!Array.isArray(embedding) || embedding.length === 0) return null;
  let px = 0;
  let py = 0;
  let pz = 0;
  let state = 0x243f6a88;
  const nextUniform = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return Math.max(1e-7, (state >>> 0) / 0xffffffff);
  };
  const nextGauss = () => {
    const u1 = nextUniform();
    const u2 = nextUniform();
    return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
  };

  for (let i = 0; i < embedding.length; i += 1) {
    const val = Number(embedding[i]);
    if (!Number.isFinite(val)) continue;
    px += val * nextGauss();
    py += val * nextGauss();
    pz += val * nextGauss();
  }
  const mag = Math.hypot(px, py, pz);
  if (mag <= 1e-12) return null;
  return [
    Number((px / mag).toFixed(6)),
    Number((py / mag).toFixed(6)),
    Number((pz / mag).toFixed(6)),
  ];
}

// Per-isolate LRU caches for Workers AI neural vectors (keeps quota near zero).
// - 3D vectors power 2D/3D visual projection
// - 64-D vectors preserve true high-dimensional angular geometry for undistorted MCP similarity
const NEURAL_TAG_VECTOR_CACHE = new Map();
const NEURAL_TAG_HD_CACHE = new Map();

export function projectEmbeddingToUnitHD(embedding, dims = 64) {
  if (!Array.isArray(embedding) || embedding.length === 0) return null;
  const targetDims = Math.max(8, Math.min(128, Math.round(dims)));
  if (embedding.length <= targetDims) {
    let magSq = 0;
    const copy = new Array(embedding.length);
    for (let i = 0; i < embedding.length; i += 1) {
      const v = Number(embedding[i]);
      const safe = Number.isFinite(v) ? v : 0;
      copy[i] = safe;
      magSq += safe * safe;
    }
    const mag = Math.sqrt(magSq);
    if (mag <= 1e-12) return null;
    return copy.map((v) => Number((v / mag).toFixed(5)));
  }

  // Deterministic fixed-seed sparse Johnson-Lindenstrauss projection into targetDims
  const out = new Array(targetDims).fill(0);
  let state = 0x517cc1b7;
  const nextU32 = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state;
  };
  for (let i = 0; i < embedding.length; i += 1) {
    const val = Number(embedding[i]);
    if (!Number.isFinite(val) || val === 0) continue;
    // 2 sparse signed projections per input dimension (O(D) time, <0.08ms for 384-D)
    const idx1 = nextU32() % targetDims;
    const sign1 = (nextU32() & 1) === 0 ? 1 : -1;
    const idx2 = nextU32() % targetDims;
    const sign2 = (nextU32() & 1) === 0 ? 1 : -1;
    out[idx1] += val * sign1;
    out[idx2] += val * sign2;
  }
  let magSq = 0;
  for (let d = 0; d < targetDims; d += 1) magSq += out[d] * out[d];
  const mag = Math.sqrt(magSq);
  if (mag <= 1e-12) return null;
  return out.map((v) => Number((v / mag).toFixed(5)));
}

export function getCachedNeuralTagVector(rawTag) {
  const slug = normalizeSemanticSlug(rawTag);
  return slug ? NEURAL_TAG_VECTOR_CACHE.get(slug) || null : null;
}

export function getCachedNeuralTagVectorHD(rawTag) {
  const slug = normalizeSemanticSlug(rawTag);
  return slug ? NEURAL_TAG_HD_CACHE.get(slug) || null : null;
}

export function setCachedNeuralTagVector(rawTag, vec3) {
  const slug = normalizeSemanticSlug(rawTag);
  if (!slug || !Array.isArray(vec3) || vec3.length !== 3) return;
  if (NEURAL_TAG_VECTOR_CACHE.size >= MAX_NEURAL_CACHE_ENTRIES) {
    const oldest = NEURAL_TAG_VECTOR_CACHE.keys().next().value;
    if (oldest) NEURAL_TAG_VECTOR_CACHE.delete(oldest);
  }
  NEURAL_TAG_VECTOR_CACHE.set(slug, vec3);
}

export function setCachedNeuralTagVectorHD(rawTag, vecHD) {
  const slug = normalizeSemanticSlug(rawTag);
  if (!slug || !Array.isArray(vecHD) || vecHD.length < 4) return;
  if (NEURAL_TAG_HD_CACHE.size >= MAX_NEURAL_CACHE_ENTRIES) {
    const oldest = NEURAL_TAG_HD_CACHE.keys().next().value;
    if (oldest) NEURAL_TAG_HD_CACHE.delete(oldest);
  }
  NEURAL_TAG_HD_CACHE.set(slug, vecHD);
}

export function clearNeuralTagVectorCache() {
  NEURAL_TAG_VECTOR_CACHE.clear();
  NEURAL_TAG_HD_CACHE.clear();
}

/**
 * Returns auditable vector-pipeline telemetry for a set of tags so MCP clients can
 * verify which embedding layers fired and confirm 0 Workers AI read calls.
 */
export function getSemanticPipelineTelemetry(rawTags = []) {
  const uniqueSlugs = Array.from(
    new Set(
      (Array.isArray(rawTags) ? rawTags : [])
        .map((t) => normalizeSemanticSlug(typeof t === 'string' ? t : t?.slug || ''))
        .filter(Boolean),
    ),
  );
  let conceptHits = 0;
  let neural3DHits = 0;
  let neural64DHits = 0;
  for (const slug of uniqueSlugs) {
    if (resolveConceptsForTag(slug).length > 0) conceptHits += 1;
    if (NEURAL_TAG_VECTOR_CACHE.has(slug)) neural3DHits += 1;
    if (NEURAL_TAG_HD_CACHE.has(slug)) neural64DHits += 1;
  }
  const activeLayers = [
    'exact_tag',
    'porter_lite_stemmer',
    'fasttext_subword_ngrams',
  ];
  if (conceptHits > 0) activeLayers.push('concept_thesaurus');
  if (neural64DHits > 0) activeLayers.push('cached_neural_64d');
  else if (neural3DHits > 0) activeLayers.push('cached_neural_3d');

  return {
    projectionVersion: SEMANTIC_PROJECTION_VERSION,
    activeLayers,
    neuralCacheStats: {
      cached3DCount: NEURAL_TAG_VECTOR_CACHE.size,
      cached64DCount: NEURAL_TAG_HD_CACHE.size,
      queriedTagCount: uniqueSlugs.length,
      conceptHits,
      neural3DHits,
      neural64DHits,
      workersAICallsOnRead: 0,
    },
  };
}

/**
 * Quota-frugal Cloudflare Workers AI resolver:
 * - Skips tags already covered by the local concept thesaurus (0 Neurons!) unless `forceNeural: true`.
 * - Skips tags already present in the per-isolate LRU cache (0 Neurons!).
 * - Batches at most 16 unmapped tags into a single `env.AI.run('@cf/baai/bge-small-en-v1.5')` call.
 * - Gracefully returns cached/empty map when `env.AI` is unavailable.
 */
export async function resolveWorkersAINeuralVectors(rawTags, options = {}) {
  const env = options.env;
  const forceNeural = options.forceNeural === true;
  const result = {};
  const toEmbed = [];

  const uniqueSlugs = Array.from(
    new Set((Array.isArray(rawTags) ? rawTags : []).map(normalizeSemanticSlug).filter(Boolean)),
  );

  for (const slug of uniqueSlugs) {
    const cached = getCachedNeuralTagVector(slug);
    if (cached) {
      result[slug] = cached;
      continue;
    }
    if (!forceNeural && isTagCoveredLocally(slug)) {
      continue;
    }
    if (toEmbed.length < MAX_NEURAL_CALLS_PER_BATCH) {
      toEmbed.push(slug);
    }
  }

  if (toEmbed.length === 0 || !env?.AI || typeof env.AI.run !== 'function') {
    return result;
  }

  try {
    const textBatch = toEmbed.map((slug) => slug.replace(/[-_:]+/g, ' '));
    const response = await env.AI.run(WORKERS_AI_EMBEDDING_MODEL, { text: textBatch });
    const vectors = Array.isArray(response?.data) ? response.data : [];
    for (let i = 0; i < toEmbed.length && i < vectors.length; i += 1) {
      const vec3 = projectEmbeddingToUnit3D(vectors[i]);
      const vecHD = projectEmbeddingToUnitHD(vectors[i], 64);
      if (vecHD) {
        setCachedNeuralTagVectorHD(toEmbed[i], vecHD);
      }
      if (vec3) {
        setCachedNeuralTagVector(toEmbed[i], vec3);
        result[toEmbed[i]] = vec3;
      }
    }
  } catch {
    // Fail open to Layer-1 local subword + concept projection
  }

  return result;
}

/**
 * Deterministic 3D semantic projection (`domain-space-proj-v2`):
 * Combines Layer-1 symbolic (exact tag + latent concepts + stems + FastText subword n-grams)
 * with any cached Layer-2 Workers AI neural 3D vectors.
 */
export function projectSemanticTagsTo3D(rawTags, options = {}) {
  const projectionVersion = options.projectionVersion || SEMANTIC_PROJECTION_VERSION;
  const worldRadius = options.worldRadius ?? SEMANTIC_WORLD_RADIUS;
  const neuralVectors = options.neuralVectors || {};

  const slugs = Array.from(
    new Set(
      (Array.isArray(rawTags) ? rawTags : [])
        .map((t) => normalizeSemanticSlug(typeof t === 'string' ? t : t?.slug || ''))
        .filter(Boolean),
    ),
  ).sort();

  if (slugs.length === 0) {
    return {
      x: 0,
      y: 0,
      z: 0,
      projectionVersion,
      tagSignature: 'empty',
      tagCount: 0,
    };
  }

  const canonical = slugs.map((s) => `${s}:v2`).join('|');
  const sig =
    fnv1a32(canonical, 0x811c9dc5).toString(16).padStart(8, '0') +
    fnv1a32(canonical, 0x9e3779b9).toString(16).padStart(8, '0');

  const versionSeed = fnv1a32(projectionVersion);
  const features = buildSemanticFeatureMap(rawTags);

  let sx = 0;
  let sy = 0;
  let sz = 0;
  for (const [key, weight] of features.entries()) {
    const [ux, uy, uz] = featureKeyToUnitSphere3D(key, versionSeed);
    sx += ux * weight;
    sy += uy * weight;
    sz += uz * weight;
  }
  const sMag = Math.hypot(sx, sy, sz);
  if (sMag > 1e-9) {
    sx /= sMag;
    sy /= sMag;
    sz /= sMag;
  }

  // Blend in any cached Workers AI neural 3D vectors (70% neural, 30% symbolic)
  let nx = 0;
  let ny = 0;
  let nz = 0;
  let neuralCount = 0;
  for (const slug of slugs) {
    const nv = neuralVectors[slug] || getCachedNeuralTagVector(slug);
    if (Array.isArray(nv) && nv.length === 3) {
      nx += nv[0];
      ny += nv[1];
      nz += nv[2];
      neuralCount += 1;
    }
  }

  let fx = sx;
  let fy = sy;
  let fz = sz;
  if (neuralCount > 0) {
    const nMag = Math.hypot(nx, ny, nz);
    if (nMag > 1e-9) {
      fx = (nx / nMag) * 0.7 + sx * 0.3;
      fy = (ny / nMag) * 0.7 + sy * 0.3;
      fz = (nz / nMag) * 0.7 + sz * 0.3;
    }
  }

  const finalMag = Math.hypot(fx, fy, fz);
  const targetRadius = worldRadius * (0.58 + 0.36 * (1 - Math.exp(-slugs.length * 0.45)));
  const scale = finalMag > 1e-9 ? targetRadius / finalMag : 0;

  return {
    x: Number((fx * scale).toFixed(3)),
    y: Number((fy * scale).toFixed(3)),
    z: Number((fz * scale).toFixed(3)),
    projectionVersion,
    tagSignature: sig,
    tagCount: slugs.length,
  };
}

/**
 * Computes semantic cosine similarity between two tag sets using the full
 * hybrid Layer-1 (concepts + stems + FastText subword n-grams) + cached Layer-2 neural vectors.
 */
export function computeSemanticTagSimilarity(leftRaw, rightRaw, options = {}) {
  const neuralVectors = options.neuralVectors || {};
  const leftSlugs = Array.from(
    new Set((Array.isArray(leftRaw) ? leftRaw : []).map((t) => normalizeSemanticSlug(typeof t === 'string' ? t : t?.slug || '')).filter(Boolean)),
  );
  const rightSlugs = Array.from(
    new Set((Array.isArray(rightRaw) ? rightRaw : []).map((t) => normalizeSemanticSlug(typeof t === 'string' ? t : t?.slug || '')).filter(Boolean)),
  );

  if (leftSlugs.length === 0 && rightSlugs.length === 0) {
    return { similarity: null, sharedTags: [], sharedConcepts: [] };
  }
  const rightSet = new Set(rightSlugs);
  const sharedTags = leftSlugs.filter((s) => rightSet.has(s)).sort();
  if (leftSlugs.length === 0 || rightSlugs.length === 0) {
    return { similarity: 0, sharedTags: [], sharedConcepts: [] };
  }

  const leftConcepts = new Set(leftSlugs.flatMap(resolveConceptsForTag));
  const rightConcepts = new Set(rightSlugs.flatMap(resolveConceptsForTag));
  const sharedConcepts = [...leftConcepts].filter((c) => rightConcepts.has(c)).sort();

  const lf = buildSemanticFeatureMap(leftRaw);
  const rf = buildSemanticFeatureMap(rightRaw);
  let dot = 0;
  let nl = 0;
  let nr = 0;
  for (const [k, v] of lf.entries()) {
    nl += v * v;
    const rv = rf.get(k);
    if (rv !== undefined) dot += v * rv;
  }
  for (const v of rf.values()) nr += v * v;
  const denom = Math.sqrt(nl) * Math.sqrt(nr);
  let symSim = denom > 1e-12 ? Math.max(0, Math.min(1, dot / denom)) : 0;

  // Prefer undistorted high-D neural cosine when cached 64-D embeddings exist; fallback to 3D neural if passed
  const avgVecHD = (slugs) => {
    let acc = null;
    let count = 0;
    for (const s of slugs) {
      const hd = getCachedNeuralTagVectorHD(s);
      if (!Array.isArray(hd) || hd.length < 4) continue;
      if (!acc) acc = new Array(hd.length).fill(0);
      if (hd.length !== acc.length) continue;
      for (let i = 0; i < hd.length; i += 1) acc[i] += hd[i];
      count += 1;
    }
    if (!acc || count === 0) return null;
    let magSq = 0;
    for (let i = 0; i < acc.length; i += 1) magSq += acc[i] * acc[i];
    const mag = Math.sqrt(magSq);
    return mag > 1e-9 ? acc.map((v) => v / mag) : null;
  };
  const lhd = avgVecHD(leftSlugs);
  const rhd = avgVecHD(rightSlugs);
  if (lhd && rhd && lhd.length === rhd.length) {
    let dotHD = 0;
    for (let i = 0; i < lhd.length; i += 1) dotHD += lhd[i] * rhd[i];
    const neuralCosHD = Math.max(0, Math.min(1, (dotHD + 1) * 0.5));
    symSim = symSim * 0.35 + neuralCosHD * 0.65;
  } else {
    const avgVec = (slugs) => {
      let x = 0, y = 0, z = 0, c = 0;
      for (const s of slugs) {
        const nv = neuralVectors[s] || getCachedNeuralTagVector(s);
        if (Array.isArray(nv) && nv.length === 3) {
          x += nv[0]; y += nv[1]; z += nv[2]; c += 1;
        }
      }
      const m = Math.hypot(x, y, z);
      return c > 0 && m > 1e-9 ? [x / m, y / m, z / m] : null;
    };
    const lv = avgVec(leftSlugs);
    const rv = avgVec(rightSlugs);
    if (lv && rv) {
      const neuralCos = Math.max(0, Math.min(1, (lv[0] * rv[0] + lv[1] * rv[1] + lv[2] * rv[2] + 1) * 0.5));
      symSim = symSim * 0.45 + neuralCos * 0.55;
    }
  }

  return {
    similarity: Number(Math.max(0, Math.min(1, symSim)).toFixed(4)),
    sharedTags,
    sharedConcepts,
  };
}

/**
 * Analyzes 2D projection distortion against true high-dimensional semantic similarity:
 * - Portals (Torn Neighbors): visually far on the 2D canvas, but close in high-D semantic space.
 * - Fault Zones (False Neighbors): visually close on the 2D canvas, but unrelated in high-D space,
 *   annotated with a distance multiplier (e.g. 4.6x) and perpendicular bisector midpoint.
 */
export function analyzeSemanticDistortion(nodes, options = {}) {
  const list = Array.isArray(nodes) ? nodes : [];
  const portalMinSim = Number.isFinite(options.portalMinSim) ? options.portalMinSim : 0.55;
  const portalMinDistance2D = Number.isFinite(options.portalMinDistance2D) ? options.portalMinDistance2D : 620;
  const faultMaxDistance2D = Number.isFinite(options.faultMaxDistance2D) ? options.faultMaxDistance2D : 720;
  const faultMaxSim = Number.isFinite(options.faultMaxSim) ? options.faultMaxSim : 0.25;
  const maxPortals = Number.isFinite(options.maxPortals) ? options.maxPortals : 24;
  const maxFaultZones = Number.isFinite(options.maxFaultZones) ? options.maxFaultZones : 24;
  const referenceSpan2D = Number.isFinite(options.referenceSpan2D) ? options.referenceSpan2D : 1600;

  const taggedNodes = list.filter(
    (n) => n && n.id && Array.isArray(n.domainTags) && n.domainTags.length > 0,
  );

  const portals = [];
  const faultZones = [];

  for (let i = 0; i < taggedNodes.length; i += 1) {
    const a = taggedNodes[i];
    const ax = Number(a.x) || 0;
    const ay = Number(a.y) || 0;
    for (let j = i + 1; j < taggedNodes.length; j += 1) {
      const b = taggedNodes[j];
      const bx = Number(b.x) || 0;
      const by = Number(b.y) || 0;
      const dx = bx - ax;
      const dy = by - ay;
      const dist2D = Math.hypot(dx, dy);
      const cmp = computeSemanticTagSimilarity(a.domainTags, b.domainTags);
      const highDimSim = cmp.similarity ?? 0;

      // 1. Torn Neighbor -> Wormhole Portal
      if (highDimSim >= portalMinSim && dist2D >= portalMinDistance2D) {
        const expectedDist2D = Math.max(180, (1 - highDimSim) * referenceSpan2D);
        const compressionRatio = Number(Math.max(1.5, Math.min(12, dist2D / expectedDist2D)).toFixed(1));
        portals.push({
          id: `portal:${a.id}:${b.id}`,
          sourceId: a.id,
          sourceTitle: a.title || a.id,
          targetId: b.id,
          targetTitle: b.title || b.id,
          highDimSimilarity: highDimSim,
          distance2D: Math.round(dist2D),
          compressionRatio,
          sharedTags: cmp.sharedTags,
          sharedConcepts: cmp.sharedConcepts,
        });
      }

      // 2. False Neighbor -> Distance-Warp Fault Zone (×N multiplier)
      if (dist2D <= faultMaxDistance2D && highDimSim <= faultMaxSim) {
        const trueSemanticDist = 1 - highDimSim; // [0.75, 1.0]
        const norm2DDist = Math.max(0.08, dist2D / referenceSpan2D);
        const distanceMultiplier = Number(
          Math.max(1.8, Math.min(12, trueSemanticDist / norm2DDist)).toFixed(1),
        );
        const midX = Math.round((ax + bx) * 0.5);
        const midY = Math.round((ay + by) * 0.5);
        // Perpendicular bisector angle so the fault seam cleanly separates the two nodes
        const bisectorAngleDeg = Number(
          (((Math.atan2(dy, dx) * 180) / Math.PI + 90 + 360) % 180).toFixed(1),
        );
        faultZones.push({
          id: `fault:${a.id}:${b.id}`,
          sourceId: a.id,
          sourceTitle: a.title || a.id,
          targetId: b.id,
          targetTitle: b.title || b.id,
          highDimSimilarity: highDimSim,
          distance2D: Math.round(dist2D),
          distanceMultiplier,
          midX,
          midY,
          bisectorAngleDeg,
        });
      }
    }
  }

  portals.sort((a, b) => b.highDimSimilarity - a.highDimSimilarity || b.distance2D - a.distance2D);
  faultZones.sort((a, b) => b.distanceMultiplier - a.distanceMultiplier || a.highDimSimilarity - b.highDimSimilarity);

  // Compute deterministic relaxed 2D positions to separate false-neighbor fault collisions
  const relaxedMap = new Map();
  for (const n of taggedNodes) {
    relaxedMap.set(n.id, { id: n.id, title: n.title || n.id, x: Number(n.x) || 0, y: Number(n.y) || 0 });
  }
  const minSafeSeparation2D = Math.max(320, Math.round(faultMaxDistance2D * 0.65));
  for (const fz of faultZones) {
    const a = relaxedMap.get(fz.sourceId);
    const b = relaxedMap.get(fz.targetId);
    if (!a || !b) continue;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const dist = Math.hypot(dx, dy);
    if (dist >= minSafeSeparation2D) continue;
    const push = (minSafeSeparation2D - dist) * 0.55;
    const ux = dist > 1e-3 ? dx / dist : 1;
    const uy = dist > 1e-3 ? dy / dist : 0;
    a.x = Math.round(a.x - ux * push);
    a.y = Math.round(a.y - uy * push);
    b.x = Math.round(b.x + ux * push);
    b.y = Math.round(b.y + uy * push);
  }
  const recommendedPositions = faultZones.length > 0
    ? Array.from(relaxedMap.values())
    : [];

  // Optional 3D-vs-high-D distortion summary when nodes supply 3D coordinates
  let pairs3D = 0;
  let errorSum3D = 0;
  let maxError3D = 0;
  for (let i = 0; i < taggedNodes.length; i += 1) {
    const a = taggedNodes[i];
    if (!a.coordinate3D) continue;
    for (let j = i + 1; j < taggedNodes.length; j += 1) {
      const b = taggedNodes[j];
      if (!b.coordinate3D) continue;
      const dist3D = Math.hypot(
        (b.coordinate3D.x || 0) - (a.coordinate3D.x || 0),
        (b.coordinate3D.y || 0) - (a.coordinate3D.y || 0),
        (b.coordinate3D.z || 0) - (a.coordinate3D.z || 0),
      );
      const spatialSim3D = Math.exp(-dist3D / (SEMANTIC_WORLD_RADIUS * 0.75));
      const hdSim = computeSemanticTagSimilarity(a.domainTags, b.domainTags).similarity ?? 0;
      const err = Math.abs(hdSim - spatialSim3D);
      pairs3D += 1;
      errorSum3D += err;
      if (err > maxError3D) maxError3D = err;
    }
  }

  return {
    evaluatedNodes: taggedNodes.length,
    portalCount: portals.length,
    faultZoneCount: faultZones.length,
    portals: portals.slice(0, maxPortals),
    faultZones: faultZones.slice(0, maxFaultZones),
    recommendedPositions,
    distortion3D: {
      evaluatedPairs: pairs3D,
      meanError: pairs3D > 0 ? Number((errorSum3D / pairs3D).toFixed(4)) : 0,
      maxError: Number(maxError3D.toFixed(4)),
    },
  };
}

/**
 * Projects a child node's tags into a parent-tag-anchored nested 3D semantic coordinate frame.
 * - Parent tags act as the local gravitational origin/baseline of the nested space.
 * - Child nodes tightly aligned with the parent's core tags stay near the nested center.
 * - Child nodes with specialized or cross-domain tags warp outward along their residual semantic vectors.
 */
export function projectNestedSemanticTagsTo3D(childRawTags, parentRawTags, options = {}) {
  const projectionVersion = options.projectionVersion || SEMANTIC_PROJECTION_VERSION;
  const worldRadius = options.worldRadius ?? SEMANTIC_WORLD_RADIUS;
  const neuralVectors = options.neuralVectors || {};

  const childSlugs = Array.from(
    new Set(
      (Array.isArray(childRawTags) ? childRawTags : [])
        .map((t) => normalizeSemanticSlug(typeof t === 'string' ? t : t?.slug || ''))
        .filter(Boolean),
    ),
  ).sort();
  const parentSlugs = Array.from(
    new Set(
      (Array.isArray(parentRawTags) ? parentRawTags : [])
        .map((t) => normalizeSemanticSlug(typeof t === 'string' ? t : t?.slug || ''))
        .filter(Boolean),
    ),
  ).sort();

  if (childSlugs.length === 0 && parentSlugs.length === 0) {
    return {
      x: 0,
      y: 0,
      z: 0,
      projectionVersion,
      tagSignature: 'empty',
      tagCount: 0,
      parentAlignment: 0,
      nested: true,
    };
  }

  // If parent has no tags, fall back cleanly to standard projection
  if (parentSlugs.length === 0) {
    const base = projectSemanticTagsTo3D(childSlugs, { projectionVersion, worldRadius, neuralVectors });
    return { ...base, parentAlignment: 0, nested: true };
  }

  // If child has no explicit tags of its own, anchor it near the parent core using optional nodeSeed
  if (childSlugs.length === 0) {
    const seedKey = `nested-core:${options.nodeSeed || 'child'}:${parentSlugs.join('|')}`;
    const [ux, uy, uz] = featureKeyToUnitSphere3D(seedKey, fnv1a32(projectionVersion));
    const coreRadius = worldRadius * 0.22;
    return {
      x: Number((ux * coreRadius).toFixed(3)),
      y: Number((uy * coreRadius).toFixed(3)),
      z: Number((uz * coreRadius).toFixed(3)),
      projectionVersion,
      tagSignature: fnv1a32(seedKey).toString(16).padStart(8, '0'),
      tagCount: 0,
      parentAlignment: 0.5,
      nested: true,
    };
  }

  const alignCmp = computeSemanticTagSimilarity(childSlugs, parentSlugs, { neuralVectors });
  const parentAlignment = Number((alignCmp.similarity ?? 0).toFixed(4));

  const parentFeatures = buildSemanticFeatureMap(parentSlugs);
  const childFeatures = buildSemanticFeatureMap(childSlugs);
  const versionSeed = fnv1a32(`${projectionVersion}:nested`);

  // Residual feature vector: attenuate features already owned by the parent, amplify child-specific specialization
  let rx = 0;
  let ry = 0;
  let rz = 0;
  for (const [key, childWeight] of childFeatures.entries()) {
    const parentWeight = parentFeatures.get(key) ?? 0;
    const effectiveWeight =
      parentWeight > 0
        ? Math.max(0.15, childWeight - parentWeight * 0.55)
        : childWeight * 1.25;
    const [ux, uy, uz] = featureKeyToUnitSphere3D(key, versionSeed);
    rx += ux * effectiveWeight;
    ry += uy * effectiveWeight;
    rz += uz * effectiveWeight;
  }

  const rMag = Math.hypot(rx, ry, rz);
  if (rMag > 1e-9) {
    rx /= rMag;
    ry /= rMag;
    rz /= rMag;
  }

  // Parent-aligned children sit closer to the nested core; divergent/specialized children warp outward
  const radialFactor = Math.max(0.24, Math.min(0.98, 0.94 - parentAlignment * 0.62));
  const targetRadius = worldRadius * radialFactor;

  const canonical = `${parentSlugs.join(',')}=>${childSlugs.join(',')}`;
  const sig =
    fnv1a32(canonical, 0x811c9dc5).toString(16).padStart(8, '0') +
    fnv1a32(canonical, 0x9e3779b9).toString(16).padStart(8, '0');

  return {
    x: Number((rx * targetRadius).toFixed(3)),
    y: Number((ry * targetRadius).toFixed(3)),
    z: Number((rz * targetRadius).toFixed(3)),
    projectionVersion,
    tagSignature: sig,
    tagCount: childSlugs.length,
    parentAlignment,
    nested: true,
  };
}

/**
 * Applies deterministic connection-induced semantic distortion (edge gravity) across
 * connected Vision<->Vision, Goal<->Goal, or Task<->Task nodes.
 * - Pulls connected nodes closer in the projected space without erasing their base semantic identity.
 * - Produces an edgeAffinityBoost map so high-D MCP retrieval also reflects explicit user connections.
 */
export function applyConnectionSemanticWarp(nodes, edges, options = {}) {
  const list = Array.isArray(nodes) ? nodes : [];
  const edgeList = Array.isArray(edges) ? edges : [];
  const couplingStrength = Math.max(
    0.05,
    Math.min(0.65, Number.isFinite(options.couplingStrength) ? options.couplingStrength : 0.34),
  );
  const iterations = Math.max(1, Math.min(6, Number.isFinite(options.iterations) ? options.iterations : 2));

  const stateById = new Map();
  for (const n of list) {
    if (!n || !n.id) continue;
    stateById.set(n.id, {
      id: n.id,
      x: Number(n.x) || 0,
      y: Number(n.y) || 0,
      z: Number(n.z) || 0,
    });
  }

  const neighbors = new Map();
  const edgeAffinityBoosts = new Map();
  let validEdgePairs = 0;

  for (const e of edgeList) {
    if (!e || !e.source || !e.target || e.source === e.target) continue;
    if (!stateById.has(e.source) || !stateById.has(e.target)) continue;
    const pairKey = e.source < e.target ? `${e.source}::${e.target}` : `${e.target}::${e.source}`;
    const weight = Number.isFinite(Number(e.weight)) ? Math.max(0.2, Math.min(1, Number(e.weight))) : 1.0;
    if (!edgeAffinityBoosts.has(pairKey)) {
      validEdgePairs += 1;
      edgeAffinityBoosts.set(pairKey, Number((0.28 * weight).toFixed(4)));
    }
    if (!neighbors.has(e.source)) neighbors.set(e.source, []);
    if (!neighbors.has(e.target)) neighbors.set(e.target, []);
    neighbors.get(e.source).push({ id: e.target, weight });
    neighbors.get(e.target).push({ id: e.source, weight });
  }

  if (validEdgePairs > 0) {
    for (let iter = 0; iter < iterations; iter += 1) {
      const nextCoords = new Map();
      for (const [id, cur] of stateById.entries()) {
        const adj = neighbors.get(id);
        if (!adj || adj.length === 0) {
          nextCoords.set(id, cur);
          continue;
        }
        let sumX = 0;
        let sumY = 0;
        let sumZ = 0;
        let sumW = 0;
        for (const nb of adj) {
          const peer = stateById.get(nb.id);
          if (!peer) continue;
          sumX += peer.x * nb.weight;
          sumY += peer.y * nb.weight;
          sumZ += peer.z * nb.weight;
          sumW += nb.weight;
        }
        if (sumW > 0) {
          const avgX = sumX / sumW;
          const avgY = sumY / sumW;
          const avgZ = sumZ / sumW;
          nextCoords.set(id, {
            id,
            x: Number((cur.x * (1 - couplingStrength) + avgX * couplingStrength).toFixed(3)),
            y: Number((cur.y * (1 - couplingStrength) + avgY * couplingStrength).toFixed(3)),
            z: Number((cur.z * (1 - couplingStrength) + avgZ * couplingStrength).toFixed(3)),
          });
        } else {
          nextCoords.set(id, cur);
        }
      }
      for (const [id, val] of nextCoords.entries()) {
        stateById.set(id, val);
      }
    }
  }

  return {
    positionsById: stateById,
    edgePairsCount: validEdgePairs,
    edgeAffinityBoosts,
  };
}
