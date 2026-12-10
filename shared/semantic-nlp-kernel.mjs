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
    'infrastructure', 'devops', 'serverless', 'edge', 'cdn', 'dns', 'proxy', 'gateway', 'cluster', 'fmrl', 'codespaces', 'workspace', 'workspaces', 'provisioning', 'runtime', 'ephemeral', 'pool',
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

// ============================================================================
// 64D Spatial Semantic Fabric Distortion & Proximity Ghost-Wire Engine
// ============================================================================

export const SEMANTIC_FABRIC_DIMS = 64;
export const SEMANTIC_FABRIC_2D_SCALE = 2600;

function normalizeVecHD(vec) {
  let magSq = 0;
  for (let i = 0; i < vec.length; i += 1) magSq += vec[i] * vec[i];
  const mag = Math.sqrt(magSq);
  if (mag <= 1e-9) return null;
  const out = new Array(vec.length);
  for (let i = 0; i < vec.length; i += 1) out[i] = vec[i] / mag;
  return out;
}

function dotVecHD(a, b) {
  const len = Math.min(a.length, b.length);
  let sum = 0;
  for (let i = 0; i < len; i += 1) sum += a[i] * b[i];
  return sum;
}

const FABRIC_BASIS_2D = (() => {
  const bxRaw = new Array(SEMANTIC_FABRIC_DIMS).fill(0);
  const byRaw = new Array(SEMANTIC_FABRIC_DIMS).fill(0);
  for (let d = 0; d < SEMANTIC_FABRIC_DIMS; d += 1) {
    const theta = ((d + 0.5) / SEMANTIC_FABRIC_DIMS) * Math.PI * 2;
    bxRaw[d] = Math.cos(theta) + 0.35 * Math.cos(3 * theta + 0.4);
    byRaw[d] = Math.sin(theta) + 0.35 * Math.sin(3 * theta - 0.3);
  }
  const bx = normalizeVecHD(bxRaw);
  // Gram-Schmidt orthogonalize by against bx
  const proj = dotVecHD(byRaw, bx);
  const byOrth = byRaw.map((v, idx) => v - proj * bx[idx]);
  const by = normalizeVecHD(byOrth);
  return { bx, by };
})();

export function projectVector64To2D(vec64, options = {}) {
  const scale = Number.isFinite(Number(options.scale)) ? Number(options.scale) : SEMANTIC_FABRIC_2D_SCALE;
  if (!Array.isArray(vec64) || vec64.length === 0) {
    return { x: 0, y: 0 };
  }
  const px = dotVecHD(vec64, FABRIC_BASIS_2D.bx) * scale;
  const py = dotVecHD(vec64, FABRIC_BASIS_2D.by) * scale;
  return {
    x: Math.round(px),
    y: Math.round(py),
  };
}

export function buildTagVector64(rawTag) {
  const slug = normalizeSemanticSlug(typeof rawTag === 'string' ? rawTag : rawTag?.slug || '');
  if (!slug) return null;
  const cached = getCachedNeuralTagVectorHD(slug);
  if (Array.isArray(cached) && cached.length === SEMANTIC_FABRIC_DIMS) {
    return cached.slice();
  }
  const features = buildSemanticFeatureMap([slug]);
  if (features.size === 0) return null;
  const acc = new Array(SEMANTIC_FABRIC_DIMS).fill(0);
  for (const [feat, weight] of features.entries()) {
    const h1 = fnv1a32(`fabric64:a:${feat}`);
    const h2 = fnv1a32(`fabric64:b:${feat}`);
    for (let k = 0; k < 6; k += 1) {
      const idx = (h1 + Math.imul(k + 1, h2 | 1)) >>> 0;
      const dim = idx % SEMANTIC_FABRIC_DIMS;
      const sign = ((h2 >>> k) & 1) === 0 ? 1 : -1;
      acc[dim] += sign * weight;
    }
  }
  return normalizeVecHD(acc);
}

export function computeSemanticFabricDistortion(nodes, edges = [], options = {}) {
  const list = Array.isArray(nodes) ? nodes : [];
  const edgeList = Array.isArray(edges) ? edges : [];
  const proximityRadius = Math.max(80, Math.min(2000, Number.isFinite(options.proximityRadius) ? options.proximityRadius : 440));
  const edgeBoost = Math.max(0, Math.min(1, Number.isFinite(options.edgeBoost) ? options.edgeBoost : 0.78));
  const coOccurrenceBoost = Math.max(0, Math.min(1, Number.isFinite(options.coOccurrenceBoost) ? options.coOccurrenceBoost : 0.72));
  const maxWarpAlpha = Math.max(0.05, Math.min(0.85, Number.isFinite(options.maxWarpAlpha) ? options.maxWarpAlpha : 0.62));
  const extraCandidateTags = Array.isArray(options.extraCandidateTags) ? options.extraCandidateTags : [];
  const parentContextTags = Array.from(
    new Set(
      (Array.isArray(options.parentContextTags) ? options.parentContextTags : [])
        .map((t) => normalizeSemanticSlug(typeof t === 'string' ? t : t?.slug || ''))
        .filter(Boolean)
    )
  );

  const normalizedNodes = [];
  const baseTagVectors64 = {};
  const ensureTagVec = (slug) => {
    if (!baseTagVectors64[slug]) {
      const vec = buildTagVector64(slug);
      if (vec) baseTagVectors64[slug] = vec;
    }
    return baseTagVectors64[slug] || null;
  };

  for (const raw of list) {
    if (!raw || !raw.id) continue;
    const rawTags = Array.isArray(raw.domainTags) ? raw.domainTags : [];
    const slugs = Array.from(new Set(rawTags.map((t) => normalizeSemanticSlug(typeof t === 'string' ? t : t?.slug || '')).filter(Boolean)));
    for (const s of slugs) ensureTagVec(s);
    normalizedNodes.push({
      id: String(raw.id),
      kind: String(raw.kind || 'vision'),
      title: String(raw.title || raw.name || raw.id),
      x: Number.isFinite(Number(raw.x)) ? Number(raw.x) : 0,
      y: Number.isFinite(Number(raw.y)) ? Number(raw.y) : 0,
      tags: slugs,
    });
  }
  for (const extra of extraCandidateTags) {
    const slug = normalizeSemanticSlug(typeof extra === 'string' ? extra : extra?.slug || '');
    if (slug) ensureTagVec(slug);
  }
  for (const slug of parentContextTags) {
    ensureTagVec(slug);
  }

  const edgeWeights = new Map();
  for (const e of edgeList) {
    if (!e || !e.source || !e.target || e.source === e.target) continue;
    if (typeof e.id === 'string' && (e.id.startsWith('auto-prox:') || e.id.startsWith('auto-prox-cap:'))) continue;
    const key = e.source < e.target ? `${e.source}::${e.target}` : `${e.target}::${e.source}`;
    const w = Number.isFinite(Number(e.weight)) ? Math.max(0.2, Math.min(1, Number(e.weight))) : 1;
    edgeWeights.set(key, Math.max(edgeWeights.get(key) || 0, w * edgeBoost));
  }

  const tagPullAcc = new Map();
  const nodePulledBy = new Map();
  const warpedTagPairs = [];
  const warpPairAgg = new Map();
  let pairPullCount = 0;
  let coOccurrencePullCount = 0;

  const addTagPull = (targetSlug, sourceSlug, weight) => {
    if (targetSlug === sourceSlug || weight <= 0) return;
    const srcVec = baseTagVectors64[sourceSlug];
    if (!srcVec) return;
    let entry = tagPullAcc.get(targetSlug);
    if (!entry) {
      entry = { sumVec: new Array(SEMANTIC_FABRIC_DIMS).fill(0), weightSum: 0 };
      tagPullAcc.set(targetSlug, entry);
    }
    for (let i = 0; i < SEMANTIC_FABRIC_DIMS; i += 1) entry.sumVec[i] += srcVec[i] * weight;
    entry.weightSum += weight;
  };

  const recordWarpPair = (ta, tb, strength, source) => {
    const [lo, hi] = ta < tb ? [ta, tb] : [tb, ta];
    const key = `${lo}::${hi}`;
    const prev = warpPairAgg.get(key) || { tagA: lo, tagB: hi, strength: 0, source };
    prev.strength = Math.max(prev.strength, Math.min(1, strength));
    if (source === 'edge') prev.source = 'edge';
    warpPairAgg.set(key, prev);
  };

  // 1. Intra-node co-occurrence pull: tags placed on the same node (and parent Vision tags for inner Goal spaces) pull closer in 64D space
  if (coOccurrenceBoost > 0) {
    if (parentContextTags.length >= 2) {
      for (let i = 0; i < parentContextTags.length; i += 1) {
        const ta = parentContextTags[i];
        for (let j = i + 1; j < parentContextTags.length; j += 1) {
          const tb = parentContextTags[j];
          if (ta === tb) continue;
          addTagPull(ta, tb, coOccurrenceBoost);
          addTagPull(tb, ta, coOccurrenceBoost);
          coOccurrencePullCount += 1;
          recordWarpPair(ta, tb, coOccurrenceBoost, 'proximity');
          if (warpedTagPairs.length < 64) {
            warpedTagPairs.push({
              tagA: ta,
              tagB: tb,
              pullWeight: Number(coOccurrenceBoost.toFixed(4)),
              distance: 0,
              viaEdge: false,
              viaCoOccurrence: true,
              viaParentVision: true,
            });
          }
        }
      }
    }
    for (const node of normalizedNodes) {
      if (node.kind === 'capability') continue;
      if (node.tags.length < 2) continue;
      for (let i = 0; i < node.tags.length; i += 1) {
        const ta = node.tags[i];
        for (let j = i + 1; j < node.tags.length; j += 1) {
          const tb = node.tags[j];
          if (ta === tb) continue;
          addTagPull(ta, tb, coOccurrenceBoost);
          addTagPull(tb, ta, coOccurrenceBoost);
          coOccurrencePullCount += 1;
          recordWarpPair(ta, tb, coOccurrenceBoost, 'proximity');
          if (warpedTagPairs.length < 64) {
            warpedTagPairs.push({
              tagA: ta,
              tagB: tb,
              pullWeight: Number(coOccurrenceBoost.toFixed(4)),
              distance: 0,
              viaEdge: false,
              viaCoOccurrence: true,
            });
          }
        }
      }
    }
  }

  // 2. Inter-node spatial proximity & connected-wire distortion
  for (let i = 0; i < normalizedNodes.length; i += 1) {
    const a = normalizedNodes[i];
    if (a.tags.length === 0) continue;
    for (let j = i + 1; j < normalizedNodes.length; j += 1) {
      const b = normalizedNodes[j];
      if (b.tags.length === 0) continue;
      const isPassiveCapabilityPair = a.kind === 'capability' || b.kind === 'capability';
      const dist = Math.hypot(a.x - b.x, a.y - b.y);
      const spatialWeight = !isPassiveCapabilityPair && dist < proximityRadius ? Math.pow(Math.max(0, 1 - dist / proximityRadius), 1.5) : 0;
      const pairKey = a.id < b.id ? `${a.id}::${b.id}` : `${b.id}::${a.id}`;
      const eWeight = edgeWeights.get(pairKey) || 0;
      const totalPull = Math.min(1, spatialWeight + eWeight);
      if (totalPull < 0.03) continue;

      pairPullCount += 1;
      for (const ta of a.tags) {
        for (const tb of b.tags) {
          if (ta === tb) continue;
          addTagPull(ta, tb, totalPull);
          addTagPull(tb, ta, totalPull);
          recordWarpPair(ta, tb, totalPull, eWeight > 0 ? 'edge' : 'proximity');
          if (warpedTagPairs.length < 64) {
            warpedTagPairs.push({
              tagA: ta,
              tagB: tb,
              pullWeight: Number(totalPull.toFixed(4)),
              distance: Math.round(dist),
              viaEdge: eWeight > 0,
              viaCoOccurrence: false,
            });
          }
        }
      }

      if (!nodePulledBy.has(a.id)) nodePulledBy.set(a.id, []);
      if (!nodePulledBy.has(b.id)) nodePulledBy.set(b.id, []);
      nodePulledBy.get(a.id).push({ nodeId: b.id, kind: b.kind, title: b.title, distance: Math.round(dist), pullWeight: Number(totalPull.toFixed(4)), viaEdge: eWeight > 0, tags: b.tags });
      nodePulledBy.get(b.id).push({ nodeId: a.id, kind: a.kind, title: a.title, distance: Math.round(dist), pullWeight: Number(totalPull.toFixed(4)), viaEdge: eWeight > 0, tags: a.tags });
    }
  }

  const tagVectors64 = {};
  const tagPositions2D = {};
  const baseTagPositions2D = {};
  let distortedTagCount = 0;

  for (const [slug, baseVec] of Object.entries(baseTagVectors64)) {
    baseTagPositions2D[slug] = projectVector64To2D(baseVec);
    const pull = tagPullAcc.get(slug);
    if (!pull || pull.weightSum <= 1e-6) {
      tagVectors64[slug] = baseVec.slice();
      tagPositions2D[slug] = baseTagPositions2D[slug];
      continue;
    }
    const meanPull = normalizeVecHD(pull.sumVec);
    if (!meanPull) {
      tagVectors64[slug] = baseVec.slice();
      tagPositions2D[slug] = baseTagPositions2D[slug];
      continue;
    }
    const alpha = Math.min(maxWarpAlpha, 0.18 + (maxWarpAlpha - 0.18) * Math.tanh(pull.weightSum / 1.8));
    const blended = new Array(SEMANTIC_FABRIC_DIMS);
    for (let d = 0; d < SEMANTIC_FABRIC_DIMS; d += 1) blended[d] = baseVec[d] * (1 - alpha) + meanPull[d] * alpha;
    tagVectors64[slug] = normalizeVecHD(blended) || baseVec.slice();
    tagPositions2D[slug] = projectVector64To2D(tagVectors64[slug]);
    distortedTagCount += 1;
  }

  const allKnownTagSlugs = Object.keys(tagVectors64);
  const nodeStatesById = {};
  for (const node of normalizedNodes) {
    const baseAcc = new Array(SEMANTIC_FABRIC_DIMS).fill(0);
    const warpedAcc = new Array(SEMANTIC_FABRIC_DIMS).fill(0);
    let count = 0;
    const effectiveTagWeights = new Map();

    for (const slug of node.tags) {
      effectiveTagWeights.set(slug, Math.max(effectiveTagWeights.get(slug) || 0, 1.0));
      const bv = baseTagVectors64[slug];
      const wv = tagVectors64[slug];
      if (bv && wv) {
        for (let d = 0; d < SEMANTIC_FABRIC_DIMS; d += 1) {
          baseAcc[d] += bv[d];
          warpedAcc[d] += wv[d];
        }
        count += 1;
      }
    }

    const pulls = (nodePulledBy.get(node.id) || []).sort((a, b) => b.pullWeight - a.pullWeight);
    for (const peer of pulls) {
      const peerTagWeight = Number((peer.pullWeight * 0.72).toFixed(4));
      for (const pTag of peer.tags) {
        effectiveTagWeights.set(pTag, Math.max(effectiveTagWeights.get(pTag) || 0, peerTagWeight));
        const wv = tagVectors64[pTag];
        if (wv) {
          for (let d = 0; d < SEMANTIC_FABRIC_DIMS; d += 1) warpedAcc[d] += wv[d] * (peer.pullWeight * 0.45);
        }
      }
    }

    const baseVector64 = count > 0 ? normalizeVecHD(baseAcc) : null;
    const distortedVector64 = count > 0 ? normalizeVecHD(warpedAcc) : null;
    const distortionMagnitude = baseVector64 && distortedVector64 ? Number(Math.max(0, Math.min(1, 1 - dotVecHD(baseVector64, distortedVector64))).toFixed(4)) : 0;

    // Discover emergent tags: tags pulled close to this node in distorted 64D space that were not explicitly tagged on it
    const nodeBaseSet = new Set(node.tags);
    const emergentTags = [];
    if (distortedVector64 && baseVector64) {
      for (const candSlug of allKnownTagSlugs) {
        if (nodeBaseSet.has(candSlug)) continue;
        const candVec = tagVectors64[candSlug];
        if (!candVec) continue;
        const distSim = dotVecHD(distortedVector64, candVec);
        const baseSim = dotVecHD(baseVector64, candVec);
        if (distSim >= 0.24 && distSim > baseSim + 0.04) {
          effectiveTagWeights.set(candSlug, Math.max(effectiveTagWeights.get(candSlug) || 0, Number((distSim * 0.85).toFixed(4))));
          emergentTags.push({ slug: candSlug, similarity: Number(distSim.toFixed(4)) });
        }
      }
      emergentTags.sort((a, b) => b.similarity - a.similarity || a.slug.localeCompare(b.slug));
    }

    const effectiveTags = Array.from(effectiveTagWeights.entries())
      .map(([slug, weight]) => ({ slug, weight: Number(weight.toFixed(4)) }))
      .sort((a, b) => b.weight - a.weight || a.slug.localeCompare(b.slug));

    let semanticPosition2D = null;
    if (node.tags.length > 0) {
      let sx = 0;
      let sy = 0;
      let sCount = 0;
      for (const slug of node.tags) {
        const tp = tagPositions2D[slug];
        if (tp) {
          sx += tp.x;
          sy += tp.y;
          sCount += 1;
        }
      }
      if (sCount > 0) {
        semanticPosition2D = { x: Math.round(sx / sCount), y: Math.round(sy / sCount) };
      }
    }

    nodeStatesById[node.id] = {
      id: node.id,
      kind: node.kind,
      baseTags: node.tags,
      effectiveTags,
      emergentTags: emergentTags.slice(0, 8),
      pulledBy: pulls.slice(0, 8),
      distortionMagnitude,
      distortedVector64,
      semanticPosition2D,
    };
  }

  const warpPairs = Array.from(warpPairAgg.values())
    .sort((a, b) => b.strength - a.strength || a.tagA.localeCompare(b.tagA))
    .slice(0, 64);

  return {
    dims: SEMANTIC_FABRIC_DIMS,
    proximityRadius,
    distortedTagCount,
    pairPullCount,
    coOccurrencePullCount,
    tagVectors64,
    baseTagVectors64,
    tagPositions2D,
    baseTagPositions2D,
    nodeStatesById,
    warpedTagPairs,
    warpPairs,
  };
}

export function computeDistortedFabricSimilarity(target, candidateRawTags, fabric = null) {
  const candidateSlugs = Array.from(new Set((Array.isArray(candidateRawTags) ? candidateRawTags : []).map((t) => normalizeSemanticSlug(typeof t === 'string' ? t : t?.slug || '')).filter(Boolean)));
  if (candidateSlugs.length === 0) {
    return { similarity: 0, baseSimilarity: 0, fabricBoost: 0, matchedTags: [], fabricMatchedTags: [] };
  }

  const nodeState = fabric && target && typeof target === 'object' && target.nodeId ? fabric.nodeStatesById?.[target.nodeId] || null : null;
  const baseTags = Array.isArray(target?.domainTags) ? target.domainTags : Array.isArray(target) ? target : nodeState?.baseTags || [];
  const effectiveTags = nodeState?.effectiveTags?.length ? nodeState.effectiveTags : baseTags;

  const baseRes = computeSemanticTagSimilarity(baseTags, candidateSlugs);
  const effectiveRes = computeSemanticTagSimilarity(effectiveTags, candidateSlugs);
  const baseSim = baseRes.similarity ?? 0;
  const effSim = effectiveRes.similarity ?? 0;

  let hdSim = effSim;
  const newlyCloseBy64D = [];
  if (nodeState?.distortedVector64) {
    const baseAcc = new Array(SEMANTIC_FABRIC_DIMS).fill(0);
    let baseVecCount = 0;
    for (const rawB of baseTags) {
      const slug = normalizeSemanticSlug(typeof rawB === 'string' ? rawB : rawB?.slug || '');
      const bv = slug ? (fabric?.baseTagVectors64?.[slug] || buildTagVector64(slug)) : null;
      if (bv) {
        for (let d = 0; d < SEMANTIC_FABRIC_DIMS; d += 1) baseAcc[d] += bv[d];
        baseVecCount += 1;
      }
    }
    const baseVec = baseVecCount > 0 ? normalizeVecHD(baseAcc) : null;

    const candAcc = new Array(SEMANTIC_FABRIC_DIMS).fill(0);
    let candCount = 0;
    for (const slug of candidateSlugs) {
      const vec = fabric?.tagVectors64?.[slug] || buildTagVector64(slug);
      if (!vec) continue;
      for (let d = 0; d < SEMANTIC_FABRIC_DIMS; d += 1) candAcc[d] += vec[d];
      candCount += 1;
      const distTagCos = dotVecHD(nodeState.distortedVector64, vec);
      const baseTagCos = baseVec ? dotVecHD(baseVec, vec) : 0;
      if (distTagCos >= 0.24 && distTagCos > baseTagCos + 0.04) {
        newlyCloseBy64D.push(slug);
      }
    }
    const candVec = candCount > 0 ? normalizeVecHD(candAcc) : null;
    if (candVec) {
      const cos = Math.max(0, dotVecHD(nodeState.distortedVector64, candVec));
      hdSim = Math.max(0, Math.min(1, Math.pow(cos, 0.78)));
    }
  }

  const combined = Math.max(baseSim, effSim * 0.72 + hdSim * 0.28, hdSim * 0.85);
  const fabricBoost = Math.max(0, Number((combined - baseSim).toFixed(4)));
  const baseTagSet = new Set(baseRes.sharedTags);
  const allMatched = Array.from(new Set([...effectiveRes.sharedTags, ...newlyCloseBy64D]));
  const fabricMatchedTags = allMatched.filter((t) => !baseTagSet.has(t));

  return {
    similarity: Number(Math.max(0, Math.min(1, combined)).toFixed(4)),
    baseSimilarity: Number(baseSim.toFixed(4)),
    fabricBoost,
    matchedTags: allMatched,
    fabricMatchedTags,
  };
}

/**
 * Pure semantic 2D placement engine driven strictly by node tags & 64D semantic fabric distortion.
 * Users cannot arbitrarily drag semantic nodes; positions are derived from distorted 64D tag vectors
 * (projected to 2D), so a node with tags ['dog', 'cat'] sits equidistant from dog & cat fabric pins,
 * while co-occurring tags and wired nodes warp tag vectors closer and draw nodes together organically.
 */
export function computeSemanticFabricLayout2D(nodes, edges = [], options = {}) {
  const list = Array.isArray(nodes) ? nodes : [];
  const edgeList = Array.isArray(edges) ? edges : [];
  const proximityRadius = Number.isFinite(options.proximityRadius) ? options.proximityRadius : 440;
  const edgeBoost = Number.isFinite(options.edgeBoost) ? options.edgeBoost : 0.78;
  const coOccurrenceBoost = Number.isFinite(options.coOccurrenceBoost) ? options.coOccurrenceBoost : 0.72;
  const maxWarpAlpha = Number.isFinite(options.maxWarpAlpha) ? options.maxWarpAlpha : 0.62;
  const composeFabricFn = typeof options.composeFabric === 'function' ? options.composeFabric : null;
  const resolveCollisions = options.resolveCollisions !== false;
  const minGap = Number.isFinite(options.minGap) ? options.minGap : 48;

  const normalized = list
    .filter((n) => n && n.id)
    .map((n) => {
      const rawTags = Array.isArray(n.domainTags) ? n.domainTags : [];
      const tags = Array.from(
        new Set(rawTags.map((t) => normalizeSemanticSlug(typeof t === 'string' ? t : t?.slug || '')).filter(Boolean)),
      );
      const w = Number.isFinite(Number(n.width)) ? Number(n.width) : 300;
      const h = Number.isFinite(Number(n.height)) ? Number(n.height) : 150;
      return {
        id: String(n.id),
        kind: String(n.kind || 'vision'),
        title: String(n.title || n.name || n.id),
        tags,
        width: w,
        height: h,
      };
    });

  // Pass 1: seed strictly from undistorted base 64D -> 2D centroids (no manual coordinates used)
  const baseTagPos2D = {};
  for (const n of normalized) {
    for (const slug of n.tags) {
      if (!baseTagPos2D[slug]) {
        const vec = buildTagVector64(slug);
        baseTagPos2D[slug] = vec ? projectVector64To2D(vec) : { x: 0, y: 0 };
      }
    }
  }

  const pass1Nodes = normalized.map((n) => {
    if (n.tags.length === 0) {
      return { id: n.id, kind: n.kind, title: n.title, domainTags: n.tags, x: 0, y: 0 };
    }
    let sx = 0;
    let sy = 0;
    for (const slug of n.tags) {
      sx += baseTagPos2D[slug].x;
      sy += baseTagPos2D[slug].y;
    }
    return {
      id: n.id,
      kind: n.kind,
      title: n.title,
      domainTags: n.tags,
      x: Math.round(sx / n.tags.length),
      y: Math.round(sy / n.tags.length),
    };
  });

  // Pass 2: compute 64D fabric distortion from base positions, co-occurring tags, parent Vision tags, and wired edges
  const localFabric = computeSemanticFabricDistortion(pass1Nodes, edgeList, {
    proximityRadius,
    edgeBoost,
    coOccurrenceBoost,
    maxWarpAlpha,
    extraCandidateTags: options.extraCandidateTags,
    parentContextTags: options.parentContextTags,
  });
  const activeFabric = composeFabricFn ? composeFabricFn(localFabric) || localFabric : localFabric;

  // Ensure tagPositions2D reflects composed tagVectors64 (in case Working Brain mounts/masks shifted vectors)
  const tagPositions2D = {};
  const vectors64 = activeFabric.tagVectors64 || localFabric.tagVectors64 || {};
  for (const [slug, vec] of Object.entries(vectors64)) {
    tagPositions2D[slug] = projectVector64To2D(vec);
  }

  // Place each tagged node's center at the exact centroid of its distorted fabric tag pins
  const placedCenters = [];
  const untagged = [];
  for (const n of normalized) {
    if (n.tags.length > 0) {
      let sx = 0;
      let sy = 0;
      let cnt = 0;
      for (const slug of n.tags) {
        const p = tagPositions2D[slug];
        if (p) {
          sx += p.x;
          sy += p.y;
          cnt += 1;
        }
      }
      const cx = cnt > 0 ? Math.round(sx / cnt) : 0;
      const cy = cnt > 0 ? Math.round(sy / cnt) : 0;
      placedCenters.push({ id: n.id, cx, cy, semanticCx: cx, semanticCy: cy, width: n.width, height: n.height, tags: n.tags });
    } else {
      untagged.push(n);
    }
  }

  // Save semantic centers before minimal overlap separation
  const semanticCentersById = {};
  for (const item of placedCenters) {
    semanticCentersById[item.id] = { x: item.semanticCx, y: item.semanticCy };
  }

  // Resolve ONLY actual bounding-box overlaps so co-located nodes don't hide each other
  if (resolveCollisions && placedCenters.length > 1) {
    for (let iter = 0; iter < 56; iter += 1) {
      let moved = false;
      for (let i = 0; i < placedCenters.length; i += 1) {
        for (let j = i + 1; j < placedCenters.length; j += 1) {
          const a = placedCenters[i];
          const b = placedCenters[j];
          const minDx = (a.width + b.width) * 0.5 + minGap;
          const minDy = (a.height + b.height) * 0.5 + minGap;
          const dx = b.cx - a.cx;
          const dy = b.cy - a.cy;
          const overlapX = minDx - Math.abs(dx);
          const overlapY = minDy - Math.abs(dy);
          if (overlapX > 0 && overlapY > 0) {
            moved = true;
            if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) {
              const angle = (((i * 7 + j * 13) % 360) * Math.PI) / 180;
              a.cx -= Math.cos(angle) * minDx * 0.52;
              a.cy -= Math.sin(angle) * minDy * 0.52;
              b.cx += Math.cos(angle) * minDx * 0.52;
              b.cy += Math.sin(angle) * minDy * 0.52;
            } else if (overlapX < overlapY) {
              const push = (overlapX * 0.5 + 2) * (dx >= 0 ? 1 : -1);
              a.cx -= push;
              b.cx += push;
            } else {
              const push = (overlapY * 0.5 + 2) * (dy >= 0 ? 1 : -1);
              a.cy -= push;
              b.cy += push;
            }
          }
        }
      }
      if (!moved) break;
    }
  }

  const positionsById = {};
  let maxBottomY = 40;
  let minLeftX = -320;
  for (const item of placedCenters) {
    const x = Math.round(item.cx - item.width * 0.5);
    const y = Math.round(item.cy - item.height * 0.5);
    positionsById[item.id] = { x, y, cx: Math.round(item.cx), cy: Math.round(item.cy) };
    maxBottomY = Math.max(maxBottomY, y + item.height);
    minLeftX = Math.min(minLeftX, x);
  }

  // Deterministic clean staging row/grid for untagged semantic nodes
  if (untagged.length > 0) {
    const cols = Math.min(4, Math.max(1, Math.ceil(Math.sqrt(untagged.length * 1.4))));
    const startY = placedCenters.length > 0 ? maxBottomY + 96 : 40;
    const startX = placedCenters.length > 0 ? minLeftX : 40;
    const cellW = 396;
    const cellH = 210;
    for (let idx = 0; idx < untagged.length; idx += 1) {
      const n = untagged[idx];
      const col = idx % cols;
      const row = Math.floor(idx / cols);
      const x = Math.round(startX + col * cellW);
      const y = Math.round(startY + row * cellH);
      positionsById[n.id] = { x, y, cx: Math.round(x + n.width * 0.5), cy: Math.round(y + n.height * 0.5) };
    }
  }

  // Compute finalized distortion state at settled 2D positions
  const finalDistortionNodes = normalized.map((n) => ({
    id: n.id,
    kind: n.kind,
    title: n.title,
    domainTags: n.tags,
    x: positionsById[n.id]?.cx ?? 0,
    y: positionsById[n.id]?.cy ?? 0,
  }));
  const finalLocalFabric = computeSemanticFabricDistortion(finalDistortionNodes, edgeList, {
    proximityRadius,
    edgeBoost,
    coOccurrenceBoost,
    maxWarpAlpha,
    extraCandidateTags: options.extraCandidateTags,
    parentContextTags: options.parentContextTags,
  });
  const finalFabric = composeFabricFn ? composeFabricFn(finalLocalFabric) || finalLocalFabric : finalLocalFabric;
  const finalTagPositions2D = {};
  for (const [slug, vec] of Object.entries(finalFabric.tagVectors64 || {})) {
    finalTagPositions2D[slug] = projectVector64To2D(vec);
  }
  finalFabric.tagPositions2D = finalTagPositions2D;

  return {
    positionsById,
    semanticCentersById,
    tagPositions2D: finalTagPositions2D,
    fabric: finalFabric,
  };
}

export function computeProximityGhostWires(nodes, existingEdges = [], options = {}) {
  const list = Array.isArray(nodes) ? nodes : [];
  const edgeList = Array.isArray(existingEdges) ? existingEdges : [];
  const magneticRadius = Math.max(120, Math.min(900, Number.isFinite(options.magneticRadius) ? options.magneticRadius : 340));
  const maxWires = Math.max(1, Math.min(32, Number.isFinite(options.maxWires) ? options.maxWires : 12));
  const focusNodeId = typeof options.focusNodeId === 'string' && options.focusNodeId.trim() ? options.focusNodeId.trim() : null;

  const connectedPairs = new Set();
  for (const e of edgeList) {
    if (!e || !e.source || !e.target) continue;
    connectedPairs.add(`${e.source}::${e.target}`);
    connectedPairs.add(`${e.target}::${e.source}`);
  }

  const normalized = list.filter((n) => n && n.id).map((n) => ({
    id: String(n.id),
    kind: String(n.kind || 'vision'),
    noteType: typeof n.noteType === 'string' ? n.noteType : undefined,
    title: String(n.title || n.name || n.id),
    x: Number.isFinite(Number(n.x)) ? Number(n.x) : 0,
    y: Number.isFinite(Number(n.y)) ? Number(n.y) : 0,
    width: Number.isFinite(Number(n.width)) ? Number(n.width) : 220,
    height: Number.isFinite(Number(n.height)) ? Number(n.height) : 130,
  }));

  const resolvePair = (a, b) => {
    const isStickyA = a.kind === 'sticky_note' || a.kind === 'stickyNote';
    const isStickyB = b.kind === 'sticky_note' || b.kind === 'stickyNote';
    const domainKinds = new Set(['vision', 'goal', 'task']);
    if (isStickyA && domainKinds.has(b.kind)) {
      return { source: a, target: b, sourceHandle: 'out', targetHandle: 'in-ctx', label: a.noteType === 'rule_set' ? 'rule_set' : 'context', kind: 'sticky_context', reason: `Attach ${a.noteType === 'rule_set' ? 'rule set' : 'sticky note'} context to ${b.kind}` };
    }
    if (isStickyB && domainKinds.has(a.kind)) {
      return { source: b, target: a, sourceHandle: 'out', targetHandle: 'in-ctx', label: b.noteType === 'rule_set' ? 'rule_set' : 'context', kind: 'sticky_context', reason: `Attach ${b.noteType === 'rule_set' ? 'rule set' : 'sticky note'} context to ${a.kind}` };
    }
    if ((a.kind === 'vision' && b.kind === 'vision') || (a.kind === 'goal' && b.kind === 'goal')) {
      const [left, right] = a.x <= b.x ? [a, b] : [b, a];
      return { source: left, target: right, sourceHandle: 'out', targetHandle: 'in', label: 'flow', kind: 'domain_flow', reason: `Connect nearby ${a.kind} nodes` };
    }
    return null;
  };

  const candidates = [];
  for (let i = 0; i < normalized.length; i += 1) {
    const a = normalized[i];
    for (let j = i + 1; j < normalized.length; j += 1) {
      const b = normalized[j];
      if (focusNodeId && a.id !== focusNodeId && b.id !== focusNodeId) continue;
      if (connectedPairs.has(`${a.id}::${b.id}`)) continue;
      const spec = resolvePair(a, b);
      if (!spec) continue;
      const dist = Math.hypot(a.x + a.width / 2 - (b.x + b.width / 2), a.y + a.height / 2 - (b.y + b.height / 2));
      if (dist > magneticRadius) continue;
      const sx = spec.source.x + spec.source.width / 2;
      const sy = spec.source.y + spec.source.height / 2;
      const tx = spec.target.x + spec.target.width / 2;
      const ty = spec.target.y + spec.target.height / 2;
      candidates.push({
        id: `ghost:${spec.source.id}:${spec.target.id}`,
        source: spec.source.id,
        target: spec.target.id,
        sourceHandle: spec.sourceHandle,
        targetHandle: spec.targetHandle,
        sourceKind: spec.source.kind,
        targetKind: spec.target.kind,
        sourceTitle: spec.source.title,
        targetTitle: spec.target.title,
        distance: Math.round(dist),
        midpoint: { x: Math.round((sx + tx) / 2), y: Math.round((sy + ty) / 2) },
        label: spec.label,
        kind: spec.kind,
        reason: spec.reason,
      });
    }
  }
  candidates.sort((x, y) => x.distance - y.distance || x.id.localeCompare(y.id));
  return candidates.slice(0, maxWires);
}


/**
 * Shared 64D + 2D proximity auto-connection engine for Sticky Notes / Memories and Ambient Capabilities.
 * - Sticky Notes & Memories auto-connect to nearby Visions/Goals (`auto-prox:<noteId>-><targetId>`)
 * - Ambient Capabilities auto-connect to nearby Visions/Goals (`auto-prox-cap:<capId>-><targetId>`)
 * - Vision<->Vision, Goal<->Goal, Capability<->Capability, and Flow Control remain strictly voluntary.
 * - Honors `brokenEdgeIds` so explicitly broken proximity edges stay suppressed until restored.
 */
export function computeProximityAutoEdgesInFabric(nodes, options = {}) {
  const list = Array.isArray(nodes) ? nodes : [];
  const scopeKey = String(options.scopeKey || 'visions:root');
  const fabric = options.fabric || null;
  const maxEdgeGap = Number.isFinite(options.maxEdgeGap) ? Number(options.maxEdgeGap) : 180;
  const maxCenterDistance = Number.isFinite(options.maxCenterDistance) ? Number(options.maxCenterDistance) : 460;
  const maxTargetsPerNote = Number.isFinite(options.maxTargetsPerNote) ? Math.max(1, Number(options.maxTargetsPerNote)) : 2;
  const maxTargetsPerCapability = Number.isFinite(options.maxTargetsPerCapability) ? Math.max(1, Number(options.maxTargetsPerCapability)) : 2;
  const minFabricSimilarity = Number.isFinite(options.minFabricSimilarity) ? Number(options.minFabricSimilarity) : 0.45;
  const emergentFabricSimilarity = Number.isFinite(options.emergentFabricSimilarity) ? Number(options.emergentFabricSimilarity) : 0.30;
  const emergentFabricBoost = Number.isFinite(options.emergentFabricBoost) ? Number(options.emergentFabricBoost) : 0.10;
  const brokenSet = new Set(
    Array.isArray(options.brokenEdgeIds)
      ? options.brokenEdgeIds
      : options.brokenEdgeIds instanceof Set
        ? Array.from(options.brokenEdgeIds)
        : [],
  );

  const stickies = [];
  const capabilities = [];
  const targets = [];

  for (const n of list) {
    if (!n || !n.id) continue;
    const kind = String(n.kind || '').toLowerCase();
    if (kind === 'sticky_note' || kind === 'stickynote') {
      stickies.push(n);
    } else if (kind === 'capability') {
      capabilities.push(n);
    } else if (kind === 'vision' || kind === 'goal') {
      targets.push(n);
    }
  }

  const desired = [];

  for (const sticky of stickies) {
    const sW = Number.isFinite(Number(sticky.width)) ? Number(sticky.width) : 220;
    const sH = Number.isFinite(Number(sticky.height)) ? Number(sticky.height) : 160;
    const sCx = (Number(sticky.x) || 0) + sW * 0.5;
    const sCy = (Number(sticky.y) || 0) + sH * 0.5;
    const stickyTags = Array.isArray(sticky.domainTags) ? sticky.domainTags.filter(Boolean) : [];
    const candidates = [];

    for (const target of targets) {
      const edgeId = `auto-prox:${sticky.id}->${target.id}`;
      if (brokenSet.has(edgeId)) continue;
      const tW = Number.isFinite(Number(target.width)) ? Number(target.width) : 260;
      const tH = Number.isFinite(Number(target.height)) ? Number(target.height) : 140;
      const tCx = (Number(target.x) || 0) + tW * 0.5;
      const tCy = (Number(target.y) || 0) + tH * 0.5;

      const centerDist = Math.hypot(sCx - tCx, sCy - tCy);
      const gapX = Math.max(0, Math.abs(sCx - tCx) - (sW + tW) * 0.5);
      const gapY = Math.max(0, Math.abs(sCy - tCy) - (sH + tH) * 0.5);
      const edgeGap = Math.hypot(gapX, gapY);
      const spatialClose = edgeGap <= maxEdgeGap || centerDist <= maxCenterDistance;

      let fabricSim = 0;
      let fabricClose = false;
      const targetTags = Array.isArray(target.domainTags) ? target.domainTags.filter(Boolean) : [];
      if (fabric && stickyTags.length > 0 && targetTags.length > 0) {
        const cmp = computeDistortedFabricSimilarity(
          { nodeId: target.id, domainTags: targetTags },
          stickyTags,
          fabric,
        );
        fabricSim = cmp.similarity;
        fabricClose =
          cmp.similarity >= minFabricSimilarity ||
          (cmp.fabricBoost >= emergentFabricBoost && cmp.similarity >= emergentFabricSimilarity);
      }

      const hasSemanticMismatch =
        Boolean(fabric) && stickyTags.length > 0 && targetTags.length > 0 && fabricSim < 0.18;
      if (fabricClose || (spatialClose && !hasSemanticMismatch)) {
        candidates.push({ target, dist: centerDist, score: fabricSim });
      }
    }

    candidates.sort((a, b) => a.dist - b.dist || b.score - a.score || a.target.id.localeCompare(b.target.id));
    for (const { target } of candidates.slice(0, maxTargetsPerNote)) {
      desired.push({
        id: `auto-prox:${sticky.id}->${target.id}`,
        scopeKey,
        source: sticky.id,
        target: target.id,
        sourceHandle: 'out',
        targetHandle: 'in-ctx',
        label: sticky.noteType === 'rule_set' || sticky.noteType === 'guardrail' ? sticky.noteType : 'proximity',
      });
    }
  }

  for (const cap of capabilities) {
    const cW = Number.isFinite(Number(cap.width)) ? Number(cap.width) : 210;
    const cH = Number.isFinite(Number(cap.height)) ? Number(cap.height) : 108;
    const cCx = (Number(cap.x) || 0) + cW * 0.5;
    const cCy = (Number(cap.y) || 0) + cH * 0.5;
    const capTags = Array.isArray(cap.domainTags) ? cap.domainTags.filter(Boolean) : [];
    const candidates = [];

    for (const target of targets) {
      const edgeId = `auto-prox-cap:${cap.id}->${target.id}`;
      if (brokenSet.has(edgeId)) continue;
      const tW = Number.isFinite(Number(target.width)) ? Number(target.width) : 260;
      const tH = Number.isFinite(Number(target.height)) ? Number(target.height) : 140;
      const tCx = (Number(target.x) || 0) + tW * 0.5;
      const tCy = (Number(target.y) || 0) + tH * 0.5;

      const centerDist = Math.hypot(cCx - tCx, cCy - tCy);
      const gapX = Math.max(0, Math.abs(cCx - tCx) - (cW + tW) * 0.5);
      const gapY = Math.max(0, Math.abs(cCy - tCy) - (cH + tH) * 0.5);
      const edgeGap = Math.hypot(gapX, gapY);
      const spatialClose = edgeGap <= maxEdgeGap || centerDist <= maxCenterDistance;

      let fabricSim = 0;
      let fabricClose = false;
      const targetTags = Array.isArray(target.domainTags) ? target.domainTags.filter(Boolean) : [];
      if (fabric && capTags.length > 0 && targetTags.length > 0) {
        const cmp = computeDistortedFabricSimilarity(
          { nodeId: target.id, domainTags: targetTags },
          capTags,
          fabric,
        );
        fabricSim = cmp.similarity;
        fabricClose =
          cmp.similarity >= minFabricSimilarity ||
          (cmp.fabricBoost >= emergentFabricBoost && cmp.similarity >= emergentFabricSimilarity);
      }

      const hasSemanticMismatch =
        Boolean(fabric) && capTags.length > 0 && targetTags.length > 0 && fabricSim < 0.18;
      if (fabricClose || (spatialClose && !hasSemanticMismatch)) {
        candidates.push({ target, dist: centerDist, score: fabricSim });
      }
    }

    candidates.sort((a, b) => a.dist - b.dist || b.score - a.score || a.target.id.localeCompare(b.target.id));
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

/**
 * 64D Spatial Brain Resonance Router:
 * Scores how strongly an active set of semantic signal tags (from active Visions, Goals,
 * incoming MCP task/prompt signals, or emergent distorted tags) resonates with a Long-Term
 * Brain's 64D warped distortion signature (pinnedTags + tagDeltas64 + memoryTags).
 */
export function computeBrainResonance64(signalTags, brainProfile, options = {}) {
  const defaultThreshold = Number.isFinite(options.defaultThreshold) ? Number(options.defaultThreshold) : 0.48;
  const guardrailThreshold = Number.isFinite(options.guardrailThreshold) ? Number(options.guardrailThreshold) : 0.32;
  const minWeight = Number.isFinite(options.minWeight) ? Number(options.minWeight) : 0.40;
  const maxWeight = Number.isFinite(options.maxWeight) ? Number(options.maxWeight) : 1.00;

  const brain = brainProfile && typeof brainProfile === 'object' ? brainProfile : {};
  const isGuardrail = Boolean(brain.isGuardrail);
  const threshold = Number.isFinite(Number(brain.triggerThreshold))
    ? Math.max(0.15, Math.min(0.95, Number(brain.triggerThreshold)))
    : isGuardrail
      ? guardrailThreshold
      : defaultThreshold;

  const normSignals = Array.from(
    new Set(
      (Array.isArray(signalTags) ? signalTags : [])
        .map((t) => normalizeSemanticSlug(typeof t === 'string' ? t : t?.slug || ''))
        .filter(Boolean)
    )
  );

  const deltas = brain.tagDeltas64 && typeof brain.tagDeltas64 === 'object'
    ? brain.tagDeltas64
    : brain.distortion?.tagDeltas64 && typeof brain.distortion.tagDeltas64 === 'object'
      ? brain.distortion.tagDeltas64
      : {};

  const rawTagWeights =
    (brain.tagWeights && typeof brain.tagWeights === 'object' && !Array.isArray(brain.tagWeights) ? brain.tagWeights : null) ||
    (brain.tagImportance && typeof brain.tagImportance === 'object' && !Array.isArray(brain.tagImportance) ? brain.tagImportance : null) ||
    (options.tagWeights && typeof options.tagWeights === 'object' && !Array.isArray(options.tagWeights) ? options.tagWeights : null) ||
    {};
  const tagWeightMap = new Map();
  for (const [rawKey, rawVal] of Object.entries(rawTagWeights)) {
    const slug = normalizeSemanticSlug(rawKey);
    const num = Number(rawVal);
    if (slug && Number.isFinite(num) && num > 0) {
      tagWeightMap.set(slug, Math.max(0.1, Math.min(3.0, num)));
    }
  }
  const hasTagWeights = tagWeightMap.size > 0;

  const brainTagCandidates = [
    ...(Array.isArray(brain.tags) ? brain.tags : []),
    ...(Array.isArray(brain.topTags) ? brain.topTags : []),
    ...(Array.isArray(brain.pinnedTags) ? brain.pinnedTags : []),
    ...(Array.isArray(brain.distortion?.pinnedTags) ? brain.distortion.pinnedTags : []),
    ...(Array.isArray(brain.memoryTags) ? brain.memoryTags : []),
    ...Object.keys(deltas),
    ...tagWeightMap.keys(),
  ];
  const brainTags = Array.from(
    new Set(
      brainTagCandidates
        .map((t) => normalizeSemanticSlug(typeof t === 'string' ? t : t?.slug || ''))
        .filter(Boolean)
    )
  );

  if (normSignals.length === 0 || brainTags.length === 0) {
    return {
      brainId: String(brain.id || ''),
      name: String(brain.name || brain.id || ''),
      score: 0,
      threshold,
      meetsThreshold: false,
      recommendedWeight: 0,
      isGuardrail,
      centroidSimilarity: 0,
      matchedTags: [],
      emergentMatches: [],
    };
  }

  const normVec = (vec) => {
    let magSq = 0;
    for (let i = 0; i < vec.length; i += 1) magSq += vec[i] * vec[i];
    if (magSq <= 1e-12) return vec;
    const inv = 1 / Math.sqrt(magSq);
    return vec.map((v) => v * inv);
  };
  const dot64 = (a, b) => {
    let d = 0;
    const len = Math.min(a.length, b.length);
    for (let i = 0; i < len; i += 1) d += a[i] * b[i];
    return d;
  };

  // Build signal 64D vectors & centroid
  const signalVecs = [];
  const signalSum = new Array(SEMANTIC_FABRIC_DIMS).fill(0);
  for (const s of normSignals) {
    const v = buildTagVector64(s);
    if (!v) continue;
    signalVecs.push({ slug: s, vec: v });
    for (let i = 0; i < SEMANTIC_FABRIC_DIMS; i += 1) signalSum[i] += v[i];
  }
  const signalCentroid = normVec(signalSum);

  // Build Brain 64D vectors (incorporating warped tagDeltas64!) & centroid
  const brainVecs = [];
  const brainSum = new Array(SEMANTIC_FABRIC_DIMS).fill(0);
  const brainTagSet = new Set(brainTags);
  for (const bt of brainTags) {
    const base = buildTagVector64(bt);
    if (!base) continue;
    const delta = Array.isArray(deltas[bt]) ? deltas[bt] : null;
    const warped = delta
      ? normVec(base.map((v, i) => v + (Number(delta[i]) || 0)))
      : base;
    const importance = hasTagWeights ? (tagWeightMap.get(bt) ?? 1.0) : 1.0;
    brainVecs.push({ slug: bt, vec: warped, importance });
    for (let i = 0; i < SEMANTIC_FABRIC_DIMS; i += 1) brainSum[i] += warped[i] * importance;
  }
  const brainCentroid = normVec(brainSum);

  if (signalVecs.length === 0 || brainVecs.length === 0) {
    return {
      brainId: String(brain.id || ''),
      name: String(brain.name || brain.id || ''),
      score: 0,
      threshold,
      meetsThreshold: false,
      recommendedWeight: 0,
      isGuardrail,
      centroidSimilarity: 0,
      matchedTags: [],
      emergentMatches: [],
    };
  }

  const matchedTags = [];
  const emergentMatches = [];
  const weightedTagMatches = [];
  const bestPerSignal = [];
  let weightedOverlapSum = 0;

  for (const sv of signalVecs) {
    let bestSim = -1;
    let bestEffectiveSim = -1;
    let bestBrainSlug = '';
    let bestImportance = 1.0;
    for (const bv of brainVecs) {
      const rawSim = sv.slug === bv.slug ? 1.0 : dot64(sv.vec, bv.vec);
      const clampedRaw = Math.max(0, Math.min(1, rawSim));
      // Apply Brain-specific tag importance as a bounded modifier within 64D resonance
      // (1.0 is neutral; >1.0 amplifies affinity; <1.0 attenuates affinity).
      const importanceModifier = hasTagWeights ? (0.55 + 0.45 * bv.importance) : 1.0;
      const effectiveSim = Math.max(0, Math.min(1, clampedRaw * importanceModifier));
      if (effectiveSim > bestEffectiveSim) {
        bestEffectiveSim = effectiveSim;
        bestSim = clampedRaw;
        bestBrainSlug = bv.slug;
        bestImportance = bv.importance;
      }
    }
    const clamped = Math.max(0, Math.min(1, bestEffectiveSim));
    bestPerSignal.push(clamped);
    if (brainTagSet.has(sv.slug)) {
      const exactImportance = hasTagWeights ? (tagWeightMap.get(sv.slug) ?? 1.0) : 1.0;
      matchedTags.push(sv.slug);
      weightedOverlapSum += exactImportance;
      if (hasTagWeights) {
        weightedTagMatches.push({ tag: sv.slug, importance: Number(exactImportance.toFixed(3)), effectiveScore: Number(clamped.toFixed(3)) });
      }
    } else if (bestSim >= 0.45 && bestBrainSlug) {
      emergentMatches.push({
        signalTag: sv.slug,
        brainTag: bestBrainSlug,
        similarity: Number(bestSim.toFixed(3)),
        ...(hasTagWeights ? { importance: Number(bestImportance.toFixed(3)) } : {}),
      });
    }
  }

  bestPerSignal.sort((a, b) => b - a);
  const topK = bestPerSignal.slice(0, Math.min(3, bestPerSignal.length));
  const meanTopMatch = topK.reduce((acc, v) => acc + v, 0) / topK.length;
  const centroidSimilarity = Math.max(0, Math.min(1, dot64(signalCentroid, brainCentroid)));
  const overlapDenom = Math.max(1, Math.min(signalVecs.length, brainVecs.length));
  const overlapRatio = (hasTagWeights ? weightedOverlapSum : matchedTags.length) / overlapDenom;
  const overlapBonus = Math.min(0.22, overlapRatio * 0.18);

  const score = Number(
    Math.min(1, Math.max(0, meanTopMatch * 0.62 + centroidSimilarity * 0.28 + overlapBonus)).toFixed(4)
  );
  const meetsThreshold = score >= threshold;
  const normalizedSpan = Math.max(0.05, 0.90 - threshold);
  const weightProgress = Math.max(0, Math.min(1, (score - threshold) / normalizedSpan));
  const recommendedWeight = meetsThreshold
    ? Number((minWeight + weightProgress * (maxWeight - minWeight)).toFixed(2))
    : 0;

  return {
    brainId: String(brain.id || ''),
    name: String(brain.name || brain.id || ''),
    score,
    threshold,
    meetsThreshold,
    recommendedWeight,
    isGuardrail,
    centroidSimilarity: Number(centroidSimilarity.toFixed(4)),
    matchedTags: matchedTags.slice(0, 8),
    emergentMatches: emergentMatches.slice(0, 6),
    tagImportanceApplied: hasTagWeights,
    ...(hasTagWeights ? { weightedTagMatches: weightedTagMatches.slice(0, 8) } : {}),
  };
}

export const DOMAIN_EXPANSION_MAP = Object.freeze({
  codespaces: ['github', 'workspace', 'runtime', 'dev-environment', 'repository', 'oauth', 'provisioning'],
  fmrl: ['workspace', 'runtime', 'workspace-pool', 'provisioning', 'ephemeral', 'compute', 'github'],
  'workspace-pool': ['fmrl', 'runtime', 'lease', 'cleanup', 'provisioning'],
  workspace: ['runtime', 'provisioning', 'dev-environment', 'fmrl', 'codespaces'],
  runtime: ['execution', 'infrastructure', 'provisioning', 'compute', 'workspace'],
  oauth: ['identity', 'authentication', 'authorization', 'delegated-auth', 'token', 'jwks', 'security'],
  jwks: ['oauth', 'jwt', 'token', 'authentication', 'security'],
  deployment: ['build', 'release', 'ci-cd', 'runtime', 'pipeline', 'cloudflare', 'verification'],
  deploy: ['build', 'release', 'ci-cd', 'pipeline', 'cloudflare', 'verification'],
  pipeline: ['ci-cd', 'build', 'release', 'deploy', 'workflow', 'verification'],
  worksocket: ['worksockets', 'rpc', 'graph', 'claim', 'mcp', 'task'],
  worksockets: ['worksocket', 'rpc', 'graph', 'claim', 'mcp', 'task'],
  rls: ['supabase', 'postgres', 'security', 'migration', 'rpc', 'database'],
  supabase: ['postgres', 'database', 'rls', 'migration', 'rpc', 'storage'],
  theme: ['sprites', 'ui', 'dashboard', 'storage', 'dark-mode', 'assets'],
  sprites: ['theme', 'ui', 'assets', 'storage'],
  brain: ['memory', 'consolidation', 'rule-set', 'salience', 'governance', 'semantic'],
  memory: ['brain', 'consolidation', 'salience', 'rule-set', 'sticky'],
  consolidation: ['memory', 'brain', 'salience', 'rule-set', 'governance'],
});

const KNOWN_SYSTEMS = new Set(['atax', 'fmrl', 'github', 'supabase', 'cloudflare', 'vercel', 'neon', 'fly', 'render', 'frnes']);
const ACTION_VERBS = Object.freeze({
  implement: 'implement', build: 'implement', create: 'create', add: 'implement',
  repair: 'repair', fix: 'repair', debug: 'diagnose', diagnose: 'diagnose',
  audit: 'audit', verify: 'verify', test: 'verify', configure: 'configure',
  deploy: 'deploy', release: 'deploy', consolidate: 'consolidate', onboard: 'onboard',
  discover: 'discover', inspect: 'inspect', update: 'update', migrate: 'migrate',
});
const QUERY_STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'from', 'into', 'onto', 'that', 'this', 'what', 'when', 'where',
  'how', 'why', 'are', 'was', 'were', 'will', 'can', 'could', 'should', 'would', 'about', 'using',
  'across', 'inside', 'within', 'support', 'make', 'ensure', 'check', 'all', 'any', 'our', 'your',
]);

export function analyzeSemanticQuery(query = '', explicitTags = []) {
  const originalQuery = String(query || '').trim();
  const rawTokens = originalQuery.toLowerCase().replace(/[^a-z0-9_-]+/g, ' ').split(/\s+/).filter(Boolean);
  let intendedAction = 'explore';
  const systems = new Set();
  const domains = new Set();
  const technicalConcepts = new Set();
  const dependencies = new Set();
  const constraints = [];
  const impliedContextRequirements = new Set(['applicableRules']);

  for (const tok of rawTokens) {
    if (ACTION_VERBS[tok] && intendedAction === 'explore') intendedAction = ACTION_VERBS[tok];
    if (KNOWN_SYSTEMS.has(tok)) systems.add(tok);
    if (!QUERY_STOPWORDS.has(tok) && tok.length >= 2) technicalConcepts.add(tok);
    const stem = stemWord(tok);
    for (const [conceptName, words] of Object.entries(CONCEPT_GROUPS)) {
      if (words.includes(tok) || (stem && words.some((w) => stemWord(w) === stem))) {
        domains.add(conceptName);
      }
    }
  }
  for (const tag of (Array.isArray(explicitTags) ? explicitTags : [])) {
    const clean = String(tag || '').trim().toLowerCase();
    if (!clean) continue;
    technicalConcepts.add(clean);
    if (KNOWN_SYSTEMS.has(clean)) systems.add(clean);
  }
  const namedEntities = [];
  for (const match of originalQuery.matchAll(/\b([A-Z]{2,}[A-Za-z0-9_-]*|[A-Z][a-z]+[A-Z][A-Za-z0-9]*|[a-z]+_[a-z0-9_]+)\b/g)) {
    if (!namedEntities.includes(match[1])) namedEntities.push(match[1]);
  }
  if (technicalConcepts.has('codespaces') || systems.has('fmrl')) {
    dependencies.add('github-oauth');
    dependencies.add('workspace-provisioning');
    impliedContextRequirements.add('capabilities');
    impliedContextRequirements.add('architectureAndConstraints');
  }
  if (intendedAction === 'repair' || intendedAction === 'diagnose') {
    impliedContextRequirements.add('recentExecutionAndFailures');
    impliedContextRequirements.add('dependenciesAndBlockers');
  }
  if (intendedAction === 'deploy' || technicalConcepts.has('pipeline') || technicalConcepts.has('release')) {
    impliedContextRequirements.add('workflows');
    impliedContextRequirements.add('verification');
  }
  if (intendedAction === 'onboard') {
    impliedContextRequirements.add('systems');
    impliedContextRequirements.add('brains');
    impliedContextRequirements.add('architectureAndConstraints');
    impliedContextRequirements.add('openQuestionsAndGaps');
  }
  const timeSensitivity = /\b(urgent|immediate|immediately|today|now|p0|critical|deadline|latest|recent)\b/i.test(originalQuery) ? 'high' : 'normal';
  if (/\b(never|must not|without|fail-closed|enforce|preserve|strict)\b/i.test(originalQuery)) constraints.push(originalQuery);
  const subjectTerms = [...technicalConcepts].filter((t) => !ACTION_VERBS[t]).slice(0, 6);
  return {
    originalQuery,
    mainSubject: subjectTerms.join(' ') || originalQuery.slice(0, 80),
    intendedAction,
    systems: [...systems],
    domains: [...domains],
    namedEntities,
    technicalConcepts: [...technicalConcepts],
    dependencies: [...dependencies],
    timeSensitivity,
    constraints,
    impliedContextRequirements: [...impliedContextRequirements],
  };
}

export function expandSemanticQuery(queryAnalysis, maxExpanded = 12) {
  const originalTerms = new Set([
    ...(queryAnalysis?.systems || []),
    ...(queryAnalysis?.technicalConcepts || []),
  ].map((t) => String(t).toLowerCase()).filter(Boolean));
  const expanded = [];
  const seen = new Set(originalTerms);
  const addTerm = (term) => {
    const clean = String(term || '').trim().toLowerCase();
    if (!clean || seen.has(clean) || expanded.length >= maxExpanded) return;
    seen.add(clean);
    expanded.push(clean);
  };
  for (const term of originalTerms) {
    const mapped = DOMAIN_EXPANSION_MAP[term];
    if (Array.isArray(mapped)) for (const rel of mapped) addTerm(rel);
  }
  for (const domain of (queryAnalysis?.domains || [])) {
    const group = CONCEPT_GROUPS[domain];
    if (!Array.isArray(group)) continue;
    let added = 0;
    for (const candidate of group) {
      if (added >= 2 || expanded.length >= maxExpanded) break;
      if (!seen.has(candidate)) { addTerm(candidate); added += 1; }
    }
  }
  return { originalTerms: [...originalTerms], expandedTerms: expanded, combinedTerms: [...originalTerms, ...expanded], boundedLimit: maxExpanded };
}
