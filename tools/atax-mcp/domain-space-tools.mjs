/**
 * tools/atax-mcp/domain-space-tools.mjs
 * MCP Virtual Brain operations for the ATAX 3D Semantic Domain Space.
 *
 * All operations are registered under `atax_domain_space_*` and automatically
 * routed inside `atax_module_visions` (preserving the permanent 8-endpoint MCP surface).
 *
 * Zero external dependencies; Cloudflare Workers & Node.js compatible;
 * bit-for-bit identical deterministic 3D projection (`domain-space-proj-v1`) as src/utils/domainSpace.ts.
 */

import {
  addStickyNote,
  collectGlobalPromotions,
  getAgentAttention,
  getCoRecallEdges,
  computeScopeFabricAndGhostWires,
  getVisualState,
  listBrains,
  listWorkflows,
  resolveBrainScopeKey,
  mergeCapabilitiesWithStore,
  parseRuleSetText,
  promoteStickyNoteGlobalHighlight,
  promoteStickyNoteGlobalRule,
  recordCoRecall,
  setAgentAttention,
  unpromoteStickyNoteGlobalHighlight,
  unpromoteStickyNoteGlobalRule,
  updateCustomDomainNode,
  updateStickyNote,
} from './visual-store.mjs';
import {
  SEMANTIC_PROJECTION_VERSION,
  SEMANTIC_WORLD_RADIUS,
  analyzeSemanticQuery,
  expandSemanticQuery,
  analyzeSemanticDistortion,
  applyConnectionSemanticWarp,
  computeDistortedFabricSimilarity,
  computeSemanticTagSimilarity,
  getSemanticPipelineTelemetry,
  projectNestedSemanticTagsTo3D,
  projectSemanticTagsTo3D,
  resolveWorkersAINeuralVectors,
} from '../../shared/semantic-nlp-kernel.mjs';

export const DOMAIN_SPACE_PROJECTION_VERSION = SEMANTIC_PROJECTION_VERSION;
export const DOMAIN_SPACE_WORLD_RADIUS = SEMANTIC_WORLD_RADIUS;

const BUILTIN_ALIASES = Object.freeze({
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

const STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'from', 'that', 'this', 'into', 'onto', 'over',
  'under', 'about', 'after', 'before', 'between', 'through', 'during', 'without',
  'within', 'across', 'using', 'used', 'make', 'build', 'create', 'update',
  'implement', 'system', 'feature', 'support', 'enable', 'ensure', 'provide',
  'allow', 'should', 'must', 'will', 'have', 'has', 'been', 'being', 'more',
  'less', 'most', 'some', 'such', 'only', 'also', 'than', 'then', 'when',
  'where', 'what', 'which', 'while', 'their', 'there', 'these', 'those', 'your',
  'new', 'existing', 'current', 'future', 'data', 'item', 'node', 'nodes',
  'value', 'state', 'based', 'level', 'work', 'works', 'always', 'never',
]);

const PHRASE_RULES = [
  { pattern: /\b(machine learning|ml model|training pipeline|neural net)\b/i, slug: 'machine-learning' },
  { pattern: /\b(large language model|llm|prompt engineering|ai model|inference routing)\b/i, slug: 'large-language-models' },
  { pattern: /\b(semantic|embedding|vector space|domain space|similarity)\b/i, slug: 'semantic-space' },
  { pattern: /\b(3d|webgl|webgl2|webgpu|spatial projection|3d projection|shader|instancing|billboard|starfield)\b/i, slug: '3d-graphics' },
  { pattern: /\b(graph|dag|hierarchy|parent-child|react flow|topology)\b/i, slug: 'graph-systems' },
  { pattern: /\b(database|postgres|postgresql|supabase|db migration|schema migration|sql migration|rls|schema|sql)\b/i, slug: 'database' },
  { pattern: /\b(github|pull request|branch|commit|repository|git)\b/i, slug: 'github-vcs' },
  { pattern: /\b(ci\/cd|ci-cd|pipeline|github actions|deployment|cloudflare|worker)\b/i, slug: 'ci-cd' },
  { pattern: /\b(security|authentication|authorization|oauth|jwt|encryption|audit)\b/i, slug: 'security' },
  { pattern: /\b(benchmark|latency|throughput|performance|culling|lod|cache|mac mini)\b/i, slug: 'performance' },
  { pattern: /\b(frontend|react|theme|canvas|dashboard|ui|ux|component|mobile|phone)\b/i, slug: 'frontend-ui' },
  { pattern: /\b(backend|endpoint|rest api|http|server|service|rpc)\b/i, slug: 'backend-api' },
  { pattern: /\b(workflow|automation|orchestration|agent|worksocket|scheduler)\b/i, slug: 'workflow-automation' },
  { pattern: /\b(capability|skill|mcp|tool|autocomplete|plugin)\b/i, slug: 'mcp-tools' },
  { pattern: /\b(test|testing|verification|unit test|integration test|playwright)\b/i, slug: 'testing' },
  { pattern: /\b(finance|fintech|billing|payment|payments|invoice|revenue|accounting|trading)\b/i, slug: 'finance' },
  { pattern: /\b(music|audio|midi|synthesizer|daw|sound|track)\b/i, slug: 'audio-music' },
  { pattern: /\b(search|lookup|retrieval|indexing|query|ranking)\b/i, slug: 'search-retrieval' },
  { pattern: /\b(analytics|metrics|telemetry|observability|logging|monitoring)\b/i, slug: 'observability' },
  { pattern: /\b(memory|sticky note|remember|salience|recall|consolidation)\b/i, slug: 'memory-systems' },
];

export function normalizeSlug(raw) {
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
  if (!slug || !/^[a-z0-9][a-z0-9._:-]{0,79}$/.test(slug)) return '';
  return BUILTIN_ALIASES[slug] || slug;
}

function isEmptyPlaceholderNote(note) {
  const hasText = String(note?.text || '').trim().length > 0;
  const hasRules = Array.isArray(note?.rules) && note.rules.length > 0;
  const hasTags = Array.isArray(note?.domainTags) && note.domainTags.length > 0;
  return !hasText && !hasRules && !hasTags;
}

function isSubstantiveActiveMemory(note) {
  if (!note || note.archived || note.supersededBy) return false;
  const nt = note.noteType || 'context';
  if (nt !== 'memory' && nt !== 'context') return false;
  return !isEmptyPlaceholderNote(note);
}

function isSubstantiveActiveRuleSet(note) {
  if (!note || note.archived || note.supersededBy) return false;
  if (note.noteType !== 'rule_set' && note.noteType !== 'guardrail') return false;
  return !isEmptyPlaceholderNote(note);
}

export function extractTagsFromText(text, maxTags = 8) {
  const clean = typeof text === 'string' ? text.trim() : '';
  if (!clean) return [];
  const scores = new Map();
  for (const rule of PHRASE_RULES) {
    if (rule.pattern.test(clean)) {
      const slug = normalizeSlug(rule.slug);
      if (slug) scores.set(slug, Math.max(scores.get(slug) ?? 0, 0.85));
    }
  }
  const tokens = clean
    .toLowerCase()
    .replace(/[^a-z0-9._:-]+/g, ' ')
    .split(/\s+/)
    .filter((tok) => tok.length >= 3 && !STOP_WORDS.has(tok) && !/^\d+$/.test(tok));
  const freq = new Map();
  for (const tok of tokens) {
    const slug = normalizeSlug(tok);
    if (!slug || STOP_WORDS.has(slug)) continue;
    freq.set(slug, (freq.get(slug) ?? 0) + 1);
  }
  for (const [slug, count] of freq.entries()) {
    const score = Math.min(0.74, 0.54 + Math.min(4, count - 1) * 0.05);
    scores.set(slug, Math.max(scores.get(slug) ?? 0, score));
  }
  return [...scores.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, maxTags)
    .map(([slug]) => slug);
}

export function projectTagsTo3D(rawTags, projectionVersion = DOMAIN_SPACE_PROJECTION_VERSION, neuralVectors = {}) {
  const tags = Array.from(new Set((Array.isArray(rawTags) ? rawTags : []).map(normalizeSlug).filter(Boolean))).sort();
  return projectSemanticTagsTo3D(tags, { projectionVersion, neuralVectors });
}

export function distance3D(a, b) {
  return Math.hypot((a.x || 0) - (b.x || 0), (a.y || 0) - (b.y || 0), (a.z || 0) - (b.z || 0));
}

export function tagSimilarity(leftTags, rightTags, neuralVectors = {}) {
  const left = Array.from(new Set((leftTags || []).map(normalizeSlug).filter(Boolean)));
  const right = Array.from(new Set((rightTags || []).map(normalizeSlug).filter(Boolean)));
  const cmp = computeSemanticTagSimilarity(left, right, { neuralVectors });
  return {
    similarity: cmp.similarity ?? 0,
    sharedTags: cmp.sharedTags,
    sharedConcepts: cmp.sharedConcepts,
  };
}

export function computeEffectiveSalience(note, nowMs = Date.now()) {
  const base = Number.isFinite(Number(note?.salience)) ? Number(note.salience) : 1.0;
  const recalls = Number.isFinite(Number(note?.recallCount)) ? Number(note.recallCount) : 0;
  const refIso = note?.lastRecalledAt || note?.createdAt;
  const refMs = refIso ? Date.parse(refIso) : nowMs;
  const ageDays = Number.isFinite(refMs) ? Math.max(0, (nowMs - refMs) / (1000 * 60 * 60 * 24)) : 0;
  // Gentle half-life (~30 days), reinforced by recallCount
  const decay = Math.exp(-ageDays / 43);
  const recallBoost = 1 + Math.min(1.5, Math.log1p(recalls) * 0.35);
  return Number(Math.max(0.05, Math.min(5, base * decay * recallBoost)).toFixed(3));
}

async function loadBrainSubstrate(db) {
  const visual = getVisualState();
  let nodes = [];
  let capabilities = [];

  if (db && typeof db.rpc === 'function') {
    try {
      const graph = await db.rpc('atax_work_node_query_graph_v1', {
        root_id_in: null,
        level_in: null,
        include_sockets_in: false,
      });
      if (Array.isArray(graph?.nodes)) {
        nodes = graph.nodes;
      }
    } catch {
      // Fallback for legacy mocks if canonical RPC is absent
      try {
        const legacy = await db.rpc('atax_worknode_query_v1', {
          root_id_in: null,
          level_in: null,
          include_sockets_in: false,
        });
        if (Array.isArray(legacy?.nodes)) {
          nodes = legacy.nodes;
        }
      } catch {
        nodes = [];
      }
    }
  }

  // Load explicit domain tags stored in canonical entity_domain_tags table when available
  const dbTagsByEntity = new Map();
  if (db && typeof db.request === 'function') {
    try {
      const [capRows, tagRows] = await Promise.all([
        db.request('capabilities?select=id,slug,name,description,status,metadata&limit=200').catch(() => []),
        db.request('entity_domain_tags?select=entity_type,entity_id,domain_tags(slug)&limit=1000').catch(() => []),
      ]);
      if (Array.isArray(capRows)) {
        capabilities = capRows;
      }
      if (Array.isArray(tagRows)) {
        for (const row of tagRows) {
          const eid = row?.entity_id ? String(row.entity_id) : '';
          const rawSlug = row?.domain_tags?.slug || row?.tag_slug || '';
          const slug = normalizeSlug(rawSlug);
          if (!eid || !slug) continue;
          let set = dbTagsByEntity.get(eid);
          if (!set) {
            set = new Set();
            dbTagsByEntity.set(eid, set);
          }
          set.add(slug);
        }
      }
    } catch {
      capabilities = [];
    }
  }

  const mergedCaps = mergeCapabilitiesWithStore(capabilities);

  // Normalize WorkNodes (Visions, Goals, Tasks)
  const entities = [];
  const seenEntityIds = new Set();
  for (const n of nodes) {
    if (!n || !n.id) continue;
    const idStr = String(n.id);
    seenEntityIds.add(idStr);
    const level = n.level || 'vision';
    const metaTags = (Array.isArray(n.metadata?.domainTags)
      ? n.metadata.domainTags
      : Array.isArray(n.domain_tags)
        ? n.domain_tags
        : []
    ).map(normalizeSlug).filter(Boolean);
    const tableTags = dbTagsByEntity.has(idStr)
      ? Array.from(dbTagsByEntity.get(idStr))
      : [];
    const combinedExplicit = Array.from(new Set([...tableTags, ...metaTags]));
    const domainTags =
      combinedExplicit.length > 0
        ? combinedExplicit
        : extractTagsFromText(`${n.title || ''} ${n.description || ''}`, 6);
    const coordinate = projectTagsTo3D(domainTags);
    entities.push({
      entityType: level,
      id: idStr,
      readableKey: String(n.node_key || n.nodeKey || n.id),
      title: String(n.title || n.node_key || n.id),
      description: String(n.description || ''),
      status: String(n.status || 'active'),
      parentId: n.parent_id || n.parentId || null,
      domainTags,
      coordinate,
    });
  }

  // Unify customDomainNodes from the 2D/3D canvas so custom Visions/Goals/Tasks & their edges participate in semantic space
  const customDomainNodes = Array.isArray(visual.customDomainNodes) ? visual.customDomainNodes : [];
  for (const cn of customDomainNodes) {
    if (!cn || !cn.id) continue;
    const idStr = String(cn.id);
    if (seenEntityIds.has(idStr)) continue;
    const kind = String(cn.domainKind || '').toLowerCase();
    if (kind !== 'vision' && kind !== 'goal' && kind !== 'task') continue;
    seenEntityIds.add(idStr);
    const explicitTags = (Array.isArray(cn.domainTags) ? cn.domainTags : [])
      .map(normalizeSlug)
      .filter(Boolean);
    const tableTags = dbTagsByEntity.has(idStr) ? Array.from(dbTagsByEntity.get(idStr)) : [];
    const combinedExplicit = Array.from(new Set([...tableTags, ...explicitTags]));
    const domainTags =
      combinedExplicit.length > 0
        ? combinedExplicit
        : extractTagsFromText(`${cn.title || ''} ${cn.description || ''}`, 6);
    const coordinate = projectTagsTo3D(domainTags);
    entities.push({
      entityType: kind,
      id: idStr,
      readableKey: String(cn.readableKey || idStr),
      title: String(cn.title || cn.readableKey || idStr),
      description: String(cn.description || ''),
      status: String(cn.status || 'active'),
      parentId: cn.parentId || null,
      isCustomNode: true,
      canvasPosition: typeof cn.x === 'number' && typeof cn.y === 'number' ? { x: cn.x, y: cn.y } : null,
      domainTags,
      coordinate,
    });
  }

  // Normalize Capabilities (DB + store + canvas-attached capabilities deduplicated by id/slug)
  const capEntities = [];
  const seenCapKeys = new Set();
  for (const cap of mergedCaps) {
    const idStr = String(cap.id || cap.slug);
    const slugStr = String(cap.slug || cap.id);
    seenCapKeys.add(idStr);
    seenCapKeys.add(slugStr);
    const explicit = (Array.isArray(cap.metadata?.domainTags) ? cap.metadata.domainTags : [])
      .map(normalizeSlug)
      .filter(Boolean);
    const domainTags =
      explicit.length > 0
        ? Array.from(new Set(explicit))
        : extractTagsFromText(`${cap.name || ''} ${cap.slug || ''} ${cap.description || ''}`, 8);
    capEntities.push({
      entityType: 'capability',
      id: idStr,
      readableKey: slugStr,
      title: String(cap.name || cap.slug),
      description: String(cap.description || ''),
      status: String(cap.status || 'active'),
      domainTags,
      coordinate: projectTagsTo3D(domainTags),
    });
  }
  const attachedCaps = Array.isArray(visual.attachedCapabilities) ? visual.attachedCapabilities : [];
  for (const ac of attachedCaps) {
    if (!ac || ac.kind !== 'capability') continue;
    const idStr = String(ac.targetId || ac.id || '');
    const slugStr = String(ac.targetSlug || idStr);
    if (!idStr || seenCapKeys.has(idStr) || seenCapKeys.has(slugStr)) continue;
    seenCapKeys.add(idStr);
    seenCapKeys.add(slugStr);
    const domainTags = extractTagsFromText(`${ac.title || ''} ${slugStr} ${ac.description || ''}`, 8);
    capEntities.push({
      entityType: 'capability',
      id: idStr,
      readableKey: slugStr,
      title: String(ac.title || slugStr),
      description: String(ac.description || ''),
      status: 'active',
      source: 'attached_capability',
      domainTags,
      coordinate: projectTagsTo3D(domainTags),
    });
  }

  // Normalize Memory / Context / Rule Sticky Notes
  const stickyNotes = Array.isArray(visual.stickyNotes) ? visual.stickyNotes : [];
  const noteEntities = stickyNotes.map((note) => {
    const explicit = Array.isArray(note.domainTags) ? note.domainTags : [];
    const derived = explicit.length > 0 ? [] : extractTagsFromText(`${note.name || ''} ${note.text || ''}`, 6);
    const domainTags = Array.from(new Set([...explicit.map(normalizeSlug), ...derived].filter(Boolean)));
    const coordinate =
      note.domainCoordinate && typeof note.domainCoordinate.x === 'number'
        ? note.domainCoordinate
        : projectTagsTo3D(domainTags);
    const isRuleLike = note.noteType === 'rule_set' || note.noteType === 'guardrail';
    return {
      entityType: isRuleLike ? 'rule_set' : 'memory',
      noteType: note.noteType || 'context',
      isGuardrail: note.noteType === 'guardrail',
      isDiagnostic: Boolean(note.sourceRef && String(note.sourceRef).startsWith('failure:')),
      id: String(note.id),
      scopeKey: String(note.scopeKey || 'visions:root'),
      title: String(note.name || (note.noteType === 'guardrail' ? 'Guardrail' : note.noteType === 'rule_set' ? 'Rule Set' : 'Memory Note')),
      text: String(note.text || ''),
      rules: Array.isArray(note.rules) ? note.rules : isRuleLike ? parseRuleSetText(note.text || '') : [],
      domainTags,
      coordinate,
      sourceRef: note.sourceRef || null,
      salience: computeEffectiveSalience(note),
      recallCount: Number(note.recallCount || 0),
      lastRecalledAt: note.lastRecalledAt || null,
      createdAt: note.createdAt || null,
      supersededBy: note.supersededBy || null,
      archived: Boolean(note.archived),
    };
  });

  const customEdges = Array.isArray(visual.customEdges) ? visual.customEdges : [];
  const coRecallEdges = Array.isArray(visual.coRecallEdges) ? visual.coRecallEdges : [];

  return { entities, capEntities, noteEntities, customEdges, coRecallEdges };
}

const NEGATIVE_DIRECTIVE_RE =
  /\b(?:never|do\s+not|don't|must\s+not|mustn't|should\s+not|shouldn't|cannot|can't|forbid|forbidden|prohibit|prohibited|ban|banned|avoid|disallow|disallowed|block|blocked|disable|disabled|without|no\s+longer|stop\s+using|refuse)\b/i;
const POSITIVE_DIRECTIVE_RE =
  /\b(?:always|must|require|required|enforce|enforced|ensure|prefer|allow|allowed|enable|enabled|use|keep|maintain|retain|include|verify|mandate|mandatory)\b/i;
const DIRECTIVE_TOKENS = new Set([
  'always', 'never', 'must', 'should', 'cannot', 'cant', 'dont', 'not',
  'forbid', 'forbidden', 'prohibit', 'prohibited', 'ban', 'banned', 'avoid',
  'disallow', 'disallowed', 'block', 'blocked', 'disable', 'disabled',
  'require', 'required', 'enforce', 'enforced', 'ensure', 'prefer', 'allow',
  'allowed', 'enable', 'enabled', 'use', 'using', 'keep', 'maintain', 'retain',
  'include', 'verify', 'mandate', 'mandatory', 'refuse', 'stop', 'without',
]);
const MUTUALLY_EXCLUSIVE_PAIRS = [
  ['public', 'private'],
  ['local', 'remote'],
  ['enable', 'disable'],
  ['enabled', 'disabled'],
  ['allow', 'deny'],
  ['allow', 'block'],
  ['allow', 'forbid'],
  ['strict', 'permissive'],
  ['sync', 'async'],
  ['auto', 'manual'],
  ['automatic', 'manual'],
  ['single', 'multi'],
  ['read-only', 'write'],
];

function extractSubjectTokens(text) {
  const tokens = String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length >= 3 && !STOP_WORDS.has(t) && !DIRECTIVE_TOKENS.has(t) && !/^\d+$/.test(t));
  return new Set(tokens);
}

function classifyDirectivePolarity(text) {
  const s = String(text || '');
  const hasNeg = NEGATIVE_DIRECTIVE_RE.test(s);
  const hasPos = POSITIVE_DIRECTIVE_RE.test(s);
  if (hasNeg && !hasPos) return 'negative';
  if (hasNeg && hasPos) {
    // Clauses like "must never" / "always avoid" / "must not" are negative constraints
    if (/\b(?:must\s+not|must\s+never|always\s+avoid|should\s+not|do\s+not|never)\b/i.test(s)) {
      return 'negative';
    }
    return 'mixed';
  }
  if (hasPos) return 'positive';
  return 'neutral';
}

function jaccardSet(a, b) {
  if (!a || !b || a.size === 0 || b.size === 0) return { score: 0, shared: [] };
  const shared = [];
  for (const tok of a) {
    if (b.has(tok)) shared.push(tok);
  }
  const unionSize = a.size + b.size - shared.length;
  return {
    score: unionSize > 0 ? Number((shared.length / unionSize).toFixed(4)) : 0,
    shared: shared.sort(),
  };
}

function findMutuallyExclusiveTerms(textA, textB) {
  const lowA = String(textA || '').toLowerCase();
  const lowB = String(textB || '').toLowerCase();
  const hits = [];
  for (const [left, right] of MUTUALLY_EXCLUSIVE_PAIRS) {
    const reLeft = new RegExp(`\\b${left}\\b`, 'i');
    const reRight = new RegExp(`\\b${right}\\b`, 'i');
    const aHasLeft = reLeft.test(lowA);
    const aHasRight = reRight.test(lowA);
    const bHasLeft = reLeft.test(lowB);
    const bHasRight = reRight.test(lowB);
    if ((aHasLeft && !aHasRight && bHasRight && !bHasLeft) || (aHasRight && !aHasLeft && bHasLeft && !bHasRight)) {
      hits.push([left, right]);
    }
  }
  return hits;
}

export function auditGlobalPromotions(globalContext = [], globalRules = [], options = {}) {
  const maxGlobalChars = Number.isFinite(Number(options.maxGlobalChars)) ? Number(options.maxGlobalChars) : 2500;
  const maxGlobalRules = Number.isFinite(Number(options.maxGlobalRules)) ? Number(options.maxGlobalRules) : 15;

  const entries = [
    ...(Array.isArray(globalRules) ? globalRules : []).map((r) => ({
      kind: 'global_rule',
      id: r.id,
      sourceNoteId: r.sourceNoteId,
      sourceNoteName: r.sourceNoteName,
      text: r.ruleText,
      tokens: extractSubjectTokens(r.ruleText),
      polarity: classifyDirectivePolarity(r.ruleText),
    })),
    ...(Array.isArray(globalContext) ? globalContext : []).map((c) => ({
      kind: 'global_context',
      id: c.id,
      sourceNoteId: c.sourceNoteId,
      sourceNoteName: c.sourceNoteName,
      text: c.excerpt,
      tokens: extractSubjectTokens(c.excerpt),
      polarity: classifyDirectivePolarity(c.excerpt),
    })),
  ];

  const conflicts = [];
  const redundancies = [];

  for (let i = 0; i < entries.length; i += 1) {
    for (let j = i + 1; j < entries.length; j += 1) {
      const a = entries[i];
      const b = entries[j];
      const overlap = jaccardSet(a.tokens, b.tokens);
      const exclusivePairs = findMutuallyExclusiveTerms(a.text, b.text);
      const hasTopicOverlap = overlap.shared.length >= 2 || overlap.score >= 0.25;
      const oppositePolarity =
        (a.polarity === 'positive' && b.polarity === 'negative') ||
        (a.polarity === 'negative' && b.polarity === 'positive');

      if (hasTopicOverlap && oppositePolarity) {
        conflicts.push({
          severity: 'high',
          reason: 'opposite_directive_polarity',
          sharedTerms: overlap.shared.slice(0, 8),
          topicOverlap: overlap.score,
          itemA: { id: a.id, kind: a.kind, sourceNoteId: a.sourceNoteId, sourceNoteName: a.sourceNoteName, polarity: a.polarity, text: a.text },
          itemB: { id: b.id, kind: b.kind, sourceNoteId: b.sourceNoteId, sourceNoteName: b.sourceNoteName, polarity: b.polarity, text: b.text },
          recommendation: 'Review both promoted items and unpromote or refine one so global directives do not contradict.',
        });
        continue;
      }

      if (exclusivePairs.length > 0 && (overlap.shared.length >= 1 || overlap.score >= 0.15)) {
        conflicts.push({
          severity: 'high',
          reason: 'mutually_exclusive_terms',
          exclusiveTerms: exclusivePairs,
          sharedTerms: overlap.shared.slice(0, 8),
          topicOverlap: overlap.score,
          itemA: { id: a.id, kind: a.kind, sourceNoteId: a.sourceNoteId, sourceNoteName: a.sourceNoteName, polarity: a.polarity, text: a.text },
          itemB: { id: b.id, kind: b.kind, sourceNoteId: b.sourceNoteId, sourceNoteName: b.sourceNoteName, polarity: b.polarity, text: b.text },
          recommendation: 'Clarify scope or unpromote one of the conflicting global items.',
        });
        continue;
      }

      if (a.kind === b.kind && overlap.score >= 0.65 && overlap.shared.length >= 2) {
        redundancies.push({
          severity: 'medium',
          reason: 'near_duplicate_global_promotion',
          sharedTerms: overlap.shared.slice(0, 8),
          topicOverlap: overlap.score,
          itemA: { id: a.id, kind: a.kind, sourceNoteId: a.sourceNoteId, sourceNoteName: a.sourceNoteName, text: a.text },
          itemB: { id: b.id, kind: b.kind, sourceNoteId: b.sourceNoteId, sourceNoteName: b.sourceNoteName, text: b.text },
          recommendation: 'Consider unpromoting one duplicate to keep global context minimal.',
        });
      }
    }
  }

  const totalGlobalContextChars = (Array.isArray(globalContext) ? globalContext : []).reduce(
    (sum, item) => sum + String(item?.excerpt || '').length,
    0,
  );
  const totalGlobalRules = Array.isArray(globalRules) ? globalRules.length : 0;
  const totalGlobalContextItems = Array.isArray(globalContext) ? globalContext.length : 0;
  const uniqueSourceNotes = new Set([
    ...(Array.isArray(globalContext) ? globalContext.map((c) => c.sourceNoteId) : []),
    ...(Array.isArray(globalRules) ? globalRules.map((r) => r.sourceNoteId) : []),
  ]).size;

  const bloatWarnings = [];
  if (totalGlobalContextChars > maxGlobalChars) {
    bloatWarnings.push({
      severity: 'medium',
      reason: 'global_context_char_budget_exceeded',
      current: totalGlobalContextChars,
      threshold: maxGlobalChars,
      recommendation: `Trim or unpromote low-priority global context highlights to stay under ${maxGlobalChars} chars.`,
    });
  }
  if (totalGlobalRules > maxGlobalRules) {
    bloatWarnings.push({
      severity: 'medium',
      reason: 'global_rules_count_budget_exceeded',
      current: totalGlobalRules,
      threshold: maxGlobalRules,
      recommendation: `Keep only non-negotiable rules promoted globally (<= ${maxGlobalRules} rules).`,
    });
  }

  const status =
    conflicts.length > 0
      ? 'conflicts_detected'
      : redundancies.length > 0 || bloatWarnings.length > 0
        ? 'warnings'
        : 'clean';

  return {
    status,
    conflictCount: conflicts.length,
    redundancyCount: redundancies.length,
    bloatWarningCount: bloatWarnings.length,
    conflicts,
    redundancies,
    bloatWarnings,
    metrics: {
      totalGlobalContextItems,
      totalGlobalContextChars,
      totalGlobalRules,
      uniqueSourceNotes,
      maxGlobalChars,
      maxGlobalRules,
    },
  };
}

function getDirectConnectionBoost(anchorId, candidateId, edges, coRecallEdges = null) {
  if (!anchorId || !candidateId || anchorId === candidateId) return 0;
  if (Array.isArray(edges)) {
    for (const e of edges) {
      if (!e) continue;
      if (
        (e.source === anchorId && e.target === candidateId) ||
        (e.source === candidateId && e.target === anchorId)
      ) {
        return 0.28;
      }
    }
  }
  const hebbian = Array.isArray(coRecallEdges) ? coRecallEdges : getCoRecallEdges();
  for (const ce of hebbian) {
    if (!ce) continue;
    if (
      (ce.source === anchorId && ce.target === candidateId) ||
      (ce.source === candidateId && ce.target === anchorId)
    ) {
      return Number(Math.min(0.18, (Number(ce.weight) || 0.25) * 0.18).toFixed(4));
    }
  }
  return 0;
}

const tool = (name, description, scope, inputSchema, invoke) => ({ name, description, scope, inputSchema, invoke });
const schema = (properties = {}, required = []) => ({
  type: 'object',
  properties,
  required,
  additionalProperties: false,
});

export const domainSpaceTools = [
  tool(
    'atax_domain_space_roam',
    'Roam or query the 3D semantic domain space by domain_tags, free-text query, entity_id, or (x, y, z) + radius. Returns bounded top-k Visions, Goals, Tasks, Capabilities, salience-ranked Memory Sticky Notes, and applicable regional rule_set constraints; reinforces recalled memories and broadcasts live agent attention.',
    'atax:read',
    schema({
      query: { type: 'string', maxLength: 500, description: 'Natural-language topic or prompt to jump to' },
      domain_tags: { type: 'array', maxItems: 20, items: { type: 'string', maxLength: 80 }, description: 'Domain tags defining the target semantic region' },
      entity_id: { type: 'string', maxLength: 120, description: 'Optional Vision/Goal/Task/Memory ID to center roam around (applies edge-connection warp)' },
      parent_id: { type: 'string', maxLength: 120, description: 'Optional parent Vision or Goal ID to roam inside its nested parent-tag-anchored semantic space' },
      x: { type: 'number', description: 'Optional explicit 3D X coordinate' },
      y: { type: 'number', description: 'Optional explicit 3D Y coordinate' },
      z: { type: 'number', description: 'Optional explicit 3D Z coordinate' },
      radius: { type: 'number', minimum: 20, maximum: 1500, description: 'Spatial neighborhood radius (default 420)' },
      entity_types: {
        type: 'array',
        maxItems: 8,
        items: { type: 'string', enum: ['vision', 'goal', 'task', 'capability', 'memory', 'rule_set'] },
        description: 'Optional filter for returned entity types',
      },
      limit: { type: 'integer', minimum: 1, maximum: 50, description: 'Max items per category (default 10)' },
      include_archived: { type: 'boolean', description: 'Include archived or superseded memories (default false)' },
      reinforce: { type: 'boolean', description: 'Reinforce salience & recall_count on recalled memories (default true)' },
      label: { type: 'string', maxLength: 120, description: 'Optional label for live agent attention cursor' },
    }),
    async (args, db, principal) => {
      const { entities, capEntities, noteEntities, customEdges } = await loadBrainSubstrate(db);
      const allKnown = [...entities, ...capEntities, ...noteEntities];
      const parentAnchor = args.parent_id
        ? entities.find((e) => e.id === args.parent_id || e.readableKey === args.parent_id) || null
        : null;
      const parentTags = parentAnchor ? parentAnchor.domainTags : [];

      const explicitTags = (args.domain_tags || []).map(normalizeSlug).filter(Boolean);
      const queryTags = args.query ? extractTagsFromText(args.query, 8) : [];
      let centerTags = Array.from(new Set([...explicitTags, ...queryTags, ...parentTags]));
      let centerCoord = null;
      let anchorEntityId = null;

      if (args.entity_id) {
        const anchor = allKnown.find((e) => e.id === args.entity_id || e.readableKey === args.entity_id);
        if (anchor) {
          anchorEntityId = anchor.id;
          centerCoord = anchor.coordinate;
          centerTags = Array.from(new Set([...centerTags, ...anchor.domainTags]));
        }
      }
      if (!centerCoord && typeof args.x === 'number' && typeof args.y === 'number' && typeof args.z === 'number') {
        centerCoord = {
          x: args.x,
          y: args.y,
          z: args.z,
          projectionVersion: DOMAIN_SPACE_PROJECTION_VERSION,
          tagSignature: 'explicit-coord',
          tagCount: centerTags.length,
        };
      }
      if (!centerCoord) {
        centerCoord = projectTagsTo3D(centerTags);
      }

      const radius = Number.isFinite(Number(args.radius)) ? Number(args.radius) : 420;
      const limit = Number.isFinite(Number(args.limit)) ? Number(args.limit) : 10;
      const includeArchived = args.include_archived === true;
      const reinforce = args.reinforce !== false;
      const allowedTypes = Array.isArray(args.entity_types) && args.entity_types.length > 0 ? new Set(args.entity_types) : null;
      const queryLower = (args.query || '').trim().toLowerCase();

      const isPureCoordRoam =
        centerTags.length === 0 &&
        !queryLower &&
        typeof args.x === 'number' &&
        typeof args.y === 'number' &&
        typeof args.z === 'number';

      const scoreItem = (item) => {
        const dist = distance3D(centerCoord, item.coordinate);
        const spatial = Math.exp(-dist / Math.max(120, radius * 0.75));
        const tagCmp = tagSimilarity(centerTags, item.domainTags);
        let lexical = 0;
        if (queryLower) {
          const hay = `${item.title || ''} ${item.description || ''} ${item.text || ''} ${(item.domainTags || []).join(' ')}`.toLowerCase();
          const toks = queryLower.split(/\s+/).filter((t) => t.length >= 2);
          if (toks.length > 0) {
            lexical = toks.filter((t) => hay.includes(t)).length / toks.length;
          }
        }
        const salienceFactor = item.salience ? Math.min(1.25, 0.85 + item.salience * 0.15) : 1.0;
        const connectionBoost = getDirectConnectionBoost(anchorEntityId, item.id, customEdges);
        const warpedHighDimSim = Number(Math.min(1, tagCmp.similarity + connectionBoost).toFixed(4));
        const nestedCoord =
          parentAnchor && item.parentId === parentAnchor.id
            ? projectNestedSemanticTagsTo3D(item.domainTags, parentTags, { nodeSeed: item.id })
            : null;
        // Functional MCP retrieval uses UNDISTORTED high-D semantic similarity + edge-connection warp
        const baseScore = isPureCoordRoam
          ? spatial
          : queryLower
            ? warpedHighDimSim * 0.72 + lexical * 0.28
            : warpedHighDimSim;
        const score = Number(Math.min(1, baseScore * salienceFactor).toFixed(4));
        const projectionDistortion = Number(Math.abs(warpedHighDimSim - spatial).toFixed(4));
        return {
          ...item,
          score,
          highDimSimilarity: warpedHighDimSim,
          connectionBoost,
          ...(nestedCoord ? { nestedCoordinate: nestedCoord, parentAlignment: nestedCoord.parentAlignment } : {}),
          projectionDistortion,
          euclideanDistance3D: Number(dist.toFixed(2)),
          sharedTags: tagCmp.sharedTags,
          sharedConcepts: tagCmp.sharedConcepts,
        };
      };

      const filterAndRank = (list) =>
        list
          .filter((item) => !allowedTypes || allowedTypes.has(item.entityType))
          .filter((item) => includeArchived || (!item.archived && !item.supersededBy))
          .map(scoreItem)
          .filter((item) =>
            isPureCoordRoam
              ? item.euclideanDistance3D <= radius
              : item.highDimSimilarity >= 0.18 || item.score >= 0.22,
          )
          .sort((a, b) => b.score - a.score || b.highDimSimilarity - a.highDimSimilarity)
          .slice(0, limit);

      const visions = filterAndRank(entities.filter((e) => e.entityType === 'vision'));
      const goals = filterAndRank(entities.filter((e) => e.entityType === 'goal'));
      const tasks = filterAndRank(entities.filter((e) => e.entityType === 'task'));
      const capabilities = filterAndRank(capEntities);
      const memories = filterAndRank(noteEntities.filter((n) => n.entityType === 'memory'));
      const applicableRules = filterAndRank(noteEntities.filter((n) => n.entityType === 'rule_set'));

      // Reinforce recalled memories (salience & recallCount)
      if (reinforce && memories.length > 0) {
        const nowIso = new Date().toISOString();
        for (const mem of memories.slice(0, 5)) {
          try {
            updateStickyNote(mem.id, {
              recallCount: (mem.recallCount || 0) + 1,
              lastRecalledAt: nowIso,
              salience: Math.min(5, Number(((mem.salience || 1) + 0.12).toFixed(3))),
            });
          } catch {
            // ignore if note removed concurrently
          }
        }
      }

      // Update live agent attention beacon for 3D UI
      const attention = setAgentAttention({
        actorId: principal?.id || 'mcp-agent',
        label: args.label || (centerTags.length > 0 ? `Roaming #${centerTags.slice(0, 2).join(' #')}` : args.query || 'Roaming 3D Space'),
        x: centerCoord.x,
        y: centerCoord.y,
        z: centerCoord.z,
        radius,
        domainTags: centerTags,
        query: args.query || '',
      });

      return {
        operation: 'atax_domain_space_roam',
        focus: { coordinate: centerCoord, domainTags: centerTags, radius },
        pipelineTelemetry: getSemanticPipelineTelemetry(centerTags),
        attention,
        visions,
        goals,
        tasks,
        capabilities,
        memories,
        applicableRules,
      };
    },
  ),

  tool(
    'atax_domain_space_memory_store',
    'Store a memory, context note, or rule_set as a sticky note positioned automatically in 3D space via its domain_tags (or auto-extracted tags from text). Checks for overlapping/conflicting memories in the same 3D neighborhood and supports provenance (source_ref) and superseding older notes.',
    'atax:write',
    schema(
      {
        text: { type: 'string', minLength: 1, maxLength: 4000, description: 'Memory content or numbered rules' },
        name: { type: 'string', maxLength: 120, description: 'Short title for the memory sticky note' },
        note_type: { type: 'string', enum: ['memory', 'context', 'rule_set', 'guardrail'], description: 'Note type (default memory; use guardrail for high-priority pre-flight constraints)' },
        domain_tags: { type: 'array', maxItems: 20, items: { type: 'string', maxLength: 80 }, description: 'Explicit domain tags; auto-extracted from text if omitted' },
        rules: { type: 'array', maxItems: 50, items: { type: 'string', maxLength: 500 }, description: 'Structured rules when note_type is rule_set' },
        scope_key: { type: 'string', maxLength: 120, description: 'Scope key (default visions:root)' },
        source_ref: { type: 'string', maxLength: 512, description: 'Provenance reference (commit SHA, PR URL, WorkNode ID)' },
        confidence: { type: 'number', minimum: 0, maximum: 1, description: 'Confidence score 0..1 (default 0.9)' },
        salience: { type: 'number', minimum: 0.1, maximum: 5, description: 'Initial salience weight (default 1.0)' },
        supersedes_id: { type: 'string', maxLength: 120, description: 'Optional existing sticky note ID superseded by this memory' },
        color: { type: 'string', maxLength: 32, description: 'Optional sticky note hex color' },
      },
      ['text'],
    ),
    async (args, _db, _principal, ctx) => {
      const explicitTags = (args.domain_tags || []).map(normalizeSlug).filter(Boolean);
      const domainTags =
        explicitTags.length > 0
          ? Array.from(new Set(explicitTags)).slice(0, 12)
          : extractTagsFromText(`${args.name || ''} ${args.text}`, 6);
      // Quota-frugal Workers AI: only embeds truly unmapped tags not covered locally, cached per isolate
      const neuralVectors = await resolveWorkersAINeuralVectors(domainTags, { env: ctx?.env });
      const coord = projectTagsTo3D(domainTags, DOMAIN_SPACE_PROJECTION_VERSION, neuralVectors);

      // Scan existing memories in the same 3D neighborhood for overlap / potential contradiction
      const existingNotes = (getVisualState().stickyNotes || []).filter(
        (n) => !n.archived && !n.supersededBy && n.id !== args.supersedes_id,
      );
      const nearbyRelatedMemories = existingNotes
        .map((n) => {
          const nTags = Array.isArray(n.domainTags) && n.domainTags.length > 0
            ? n.domainTags
            : extractTagsFromText(`${n.name || ''} ${n.text || ''}`, 6);
          const cmp = tagSimilarity(domainTags, nTags);
          const nCoord = n.domainCoordinate || projectTagsTo3D(nTags);
          return {
            id: n.id,
            name: n.name || 'Memory Note',
            noteType: n.noteType || 'context',
            textPreview: String(n.text || '').slice(0, 180),
            domainTags: nTags,
            similarity: cmp.similarity,
            sharedTags: cmp.sharedTags,
            euclideanDistance3D: Number(distance3D(coord, nCoord).toFixed(2)),
          };
        })
        .filter((item) => item.similarity >= 0.45 || item.euclideanDistance3D <= 180)
        .sort((a, b) => b.similarity - a.similarity)
        .slice(0, 5);

      const noteType = args.note_type || 'memory';
      const created = addStickyNote({
        scopeKey: args.scope_key || 'visions:root',
        noteType,
        name: args.name || (noteType === 'rule_set' ? 'Semantic Rule Set' : 'Semantic Memory'),
        text: args.text,
        ...(Array.isArray(args.rules) ? { rules: args.rules } : {}),
        ...(args.color ? { color: args.color } : {}),
        x: Math.round(coord.x),
        y: Math.round(coord.z),
        domainTags,
        domainCoordinate: coord,
        sourceRef: args.source_ref || null,
        confidence: args.confidence ?? 0.9,
        salience: args.salience ?? 1.0,
        recallCount: 0,
      });

      let supersededNote = null;
      if (args.supersedes_id) {
        try {
          supersededNote = updateStickyNote(args.supersedes_id, {
            supersededBy: created.id,
            archived: true,
          });
        } catch {
          supersededNote = null;
        }
      }

      return {
        operation: 'atax_domain_space_memory_store',
        memory: created,
        coordinate: coord,
        domainTags,
        superseded: supersededNote ? { id: supersededNote.id, supersededBy: created.id } : null,
        nearbyRelatedMemories,
        conflictCheckNotice:
          nearbyRelatedMemories.length > 0
            ? `Found ${nearbyRelatedMemories.length} overlapping memory/rule note(s) in this 3D neighborhood. Review for contradictions or pass supersedes_id to replace an outdated note.`
            : 'No conflicting notes detected in this 3D semantic neighborhood.',
      };
    },
  ),

  tool(
    'atax_domain_space_suggest_capabilities',
    'Find and rank ATAX Capabilities AND Capability Workflows that semantically fit a Vision, Goal, Task, domain_tags, or prompt using the node position inside the distorted 64D semantic space (including nearby Visions, Goals, and Sticky Notes) and proximity ghost-wire candidates.',
    'atax:read',
    schema({
      vision_id: { type: 'string', maxLength: 120, description: 'Optional Vision UUID or readable key' },
      goal_id: { type: 'string', maxLength: 120, description: 'Optional Goal UUID or readable key' },
      task_id: { type: 'string', maxLength: 120, description: 'Optional Task UUID or readable key' },
      entity_id: { type: 'string', maxLength: 120, description: 'Optional Vision, Goal, or Task UUID or readable key' },
      brain_id: { type: 'string', maxLength: 120, description: 'Optional Brain ID for scoped 64D semantic fabric distortion' },
      scope_key: { type: 'string', maxLength: 120, description: 'Optional canvas scope key (e.g. visions:root, visions:brain:<id>, visions:vision:<id>)' },
      include_workflows: { type: 'boolean', description: 'Include matching Capability Workflows alongside Capabilities (default true)' },
      query: { type: 'string', maxLength: 500, description: 'Optional prompt or goal description' },
      domain_tags: { type: 'array', maxItems: 20, items: { type: 'string', maxLength: 80 }, description: 'Optional domain tags to match capabilities against' },
      limit: { type: 'integer', minimum: 1, maximum: 25, description: 'Maximum suggestions per category (default 6)' },
      min_score: { type: 'number', minimum: 0, maximum: 1, description: 'Minimum match score (default 0.1)' },
    }),
    async (args, db) => {
      const { entities, capEntities } = await loadBrainSubstrate(db);
      let targetTags = (args.domain_tags || []).map(normalizeSlug).filter(Boolean);
      let corpusText = args.query || '';
      const lookupId = args.entity_id || args.task_id || args.goal_id || args.vision_id || null;
      let matchedEntity = null;

      if (lookupId) {
        matchedEntity = entities.find((e) => e.id === lookupId || e.readableKey === lookupId);
        if (matchedEntity) {
          targetTags = Array.from(new Set([...targetTags, ...matchedEntity.domainTags]));
          corpusText = `${matchedEntity.title} ${matchedEntity.description} ${corpusText}`.trim();
        }
      }
      if (corpusText) {
        targetTags = Array.from(new Set([...targetTags, ...extractTagsFromText(corpusText, 8)]));
      }

      const scopeKey =
        typeof args.scope_key === 'string' && args.scope_key.trim()
          ? args.scope_key.trim()
          : matchedEntity?.entityType === 'goal' && matchedEntity?.parentId
            ? `visions:vision:${matchedEntity.parentId}`
            : resolveBrainScopeKey(args.brain_id);
      const externalNodes = entities
        .filter((e) => e.entityType === 'vision' || e.entityType === 'goal')
        .map((e) => ({
          id: e.id,
          kind: e.entityType,
          title: e.title,
          x: e.coordinate?.x ?? 0,
          y: e.coordinate?.y ?? 0,
          domainTags: e.domainTags || [],
        }));
      const fabricSummary = computeScopeFabricAndGhostWires(scopeKey, externalNodes, {
        focusNodeId: matchedEntity?.id || lookupId || null,
      });
      const targetPayload = {
        nodeId: matchedEntity?.id || lookupId || undefined,
        domainTags: targetTags,
      };
      const nodeFabricState =
        fabricSummary.fabric && (matchedEntity?.id || lookupId)
          ? fabricSummary.fabric.nodeStatesById?.[matchedEntity?.id || lookupId] || null
          : null;

      const limit = Number.isFinite(Number(args.limit)) ? Number(args.limit) : 6;
      const minScore = Number.isFinite(Number(args.min_score)) ? Number(args.min_score) : 0.1;
      const includeWorkflows = args.include_workflows !== false;
      const queryTokens = new Set(
        corpusText
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, ' ')
          .split(/\s+/)
          .filter((t) => t.length >= 3 && !STOP_WORDS.has(t)),
      );

      const capTagsBySlug = new Map();
      const suggestions = capEntities
        .map((cap) => {
          capTagsBySlug.set(cap.readableKey, cap.domainTags || []);
          capTagsBySlug.set(cap.id, cap.domainTags || []);
          const baseCmp = tagSimilarity(targetTags, cap.domainTags);
          const fabricCmp = computeDistortedFabricSimilarity(targetPayload, cap.domainTags, fabricSummary.fabric);
          const effectiveSim = Math.max(baseCmp.similarity, fabricCmp.similarity);
          const capTokens = new Set(
            `${cap.title} ${cap.readableKey} ${cap.description}`
              .toLowerCase()
              .replace(/[^a-z0-9]+/g, ' ')
              .split(/\s+/)
              .filter((t) => t.length >= 3 && !STOP_WORDS.has(t)),
          );
          const matchedTerms = [...queryTokens].filter((t) => capTokens.has(t)).sort();
          const score = Number(Math.min(1, effectiveSim * 0.82 + Math.min(0.25, matchedTerms.length * 0.08)).toFixed(4));
          const sharedTags = Array.from(new Set([...baseCmp.sharedTags, ...fabricCmp.matchedTags])).sort();
          return {
            kind: 'capability',
            capabilityId: cap.id,
            capabilitySlug: cap.readableKey,
            capabilityName: cap.title,
            description: cap.description,
            score,
            domainSimilarity: effectiveSim,
            fabricBoost: fabricCmp.fabricBoost,
            sharedTags,
            fabricMatchedTags: fabricCmp.fabricMatchedTags,
            matchedTerms,
            capabilityTags: cap.domainTags,
            coordinate: cap.coordinate,
            explanation:
              fabricCmp.fabricMatchedTags.length > 0
                ? `Fabric-warped tags: ${fabricCmp.fabricMatchedTags.slice(0, 3).join(', ')}`
                : sharedTags.length > 0
                  ? `Matches domain tags: ${sharedTags.slice(0, 4).join(', ')}`
                  : matchedTerms.length > 0
                    ? `Shared terms: ${matchedTerms.slice(0, 4).join(', ')}`
                    : `Semantic similarity ${Math.round(effectiveSim * 100)}%`,
          };
        })
        .filter((s) => s.score >= minScore)
        .sort((a, b) => b.score - a.score || b.fabricBoost - a.fabricBoost || a.capabilityName.localeCompare(b.capabilityName))
        .slice(0, limit);

      const visualState = getVisualState();
      const wfCapNodes = Array.isArray(visualState.workflowCapabilityNodes) ? visualState.workflowCapabilityNodes : [];
      const workflowSuggestions = includeWorkflows
        ? listWorkflows()
            .map((wf) => {
              const memberSlugs = wfCapNodes
                .filter((n) => n.workflowId === wf.id)
                .map((n) => String(n.capabilitySlug || n.capabilityId || ''))
                .filter(Boolean);
              const inheritedTags = memberSlugs.flatMap((slug) => capTagsBySlug.get(slug) || []);
              const wfTags = Array.from(
                new Set([
                  ...inheritedTags,
                  ...extractTagsFromText(`${wf.name || ''} ${wf.description || ''} ${memberSlugs.join(' ')}`, 10),
                ]),
              );
              const fabricCmp = computeDistortedFabricSimilarity(targetPayload, wfTags, fabricSummary.fabric);
              const wfTokens = new Set(
                `${wf.name || ''} ${wf.description || ''}`
                  .toLowerCase()
                  .replace(/[^a-z0-9]+/g, ' ')
                  .split(/\s+/)
                  .filter((t) => t.length >= 3 && !STOP_WORDS.has(t)),
              );
              const matchedTerms = [...queryTokens].filter((t) => wfTokens.has(t)).sort();
              const score = Number(Math.min(1, fabricCmp.similarity * 0.85 + Math.min(0.2, matchedTerms.length * 0.08)).toFixed(4));
              return {
                kind: 'workflow',
                workflowId: wf.id,
                workflowName: wf.name,
                description: wf.description || '',
                status: wf.status || 'draft',
                score,
                domainSimilarity: fabricCmp.similarity,
                fabricBoost: fabricCmp.fabricBoost,
                sharedTags: fabricCmp.matchedTags,
                fabricMatchedTags: fabricCmp.fabricMatchedTags,
                workflowTags: wfTags,
                explanation:
                  fabricCmp.fabricMatchedTags.length > 0
                    ? `Fabric-warped tags: ${fabricCmp.fabricMatchedTags.slice(0, 3).join(', ')}`
                    : fabricCmp.matchedTags.length > 0
                      ? `Matches workflow tags: ${fabricCmp.matchedTags.slice(0, 4).join(', ')}`
                      : `64D workflow resonance ${Math.round(fabricCmp.similarity * 100)}%`,
              };
            })
            .filter((s) => s.score >= minScore)
            .sort((a, b) => b.score - a.score || b.fabricBoost - a.fabricBoost || a.workflowName.localeCompare(b.workflowName))
            .slice(0, limit)
        : [];

      const combinedSuggestions = [
        ...suggestions.map((s) => ({
          kind: 'capability',
          id: s.capabilityId,
          slug: s.capabilitySlug,
          name: s.capabilityName,
          score: s.score,
          fabricBoost: s.fabricBoost,
          matchedTags: s.sharedTags,
          fabricMatchedTags: s.fabricMatchedTags,
          explanation: s.explanation,
        })),
        ...workflowSuggestions.map((w) => ({
          kind: 'workflow',
          id: w.workflowId,
          slug: w.workflowId,
          name: w.workflowName,
          score: w.score,
          fabricBoost: w.fabricBoost,
          matchedTags: w.sharedTags,
          fabricMatchedTags: w.fabricMatchedTags,
          explanation: w.explanation,
        })),
      ]
        .sort((a, b) => b.score - a.score || b.fabricBoost - a.fabricBoost || a.name.localeCompare(b.name))
        .slice(0, limit);

      return {
        operation: 'atax_domain_space_suggest_capabilities',
        visionId: matchedEntity?.entityType === 'vision' ? matchedEntity.id : args.vision_id || null,
        entityId: matchedEntity?.id || lookupId,
        entityType: matchedEntity?.entityType || null,
        scopeKey,
        targetTags,
        fabricDistortion: {
          enabled: fabricSummary.fabricEnabled,
          dims: 64,
          distortedTagCount: fabricSummary.fabric?.distortedTagCount ?? 0,
          pairPullCount: fabricSummary.fabric?.pairPullCount ?? 0,
          nodeDistortionMagnitude: nodeFabricState?.distortionMagnitude ?? 0,
          effectiveTags: nodeFabricState?.effectiveTags ?? [],
          pulledBy: nodeFabricState?.pulledBy ?? [],
        },
        suggestions,
        workflowSuggestions,
        combinedSuggestions,
        ghostWireCandidates: fabricSummary.ghostWires,
      };
    },
  ),

  tool(
    'atax_domain_space_tags_set',
    'Set explicit domain_tags on a Memory sticky note, Vision, Goal, or Task and immediately recompute its deterministic 3D semantic coordinate.',
    'atax:write',
    schema(
      {
        entity_type: { type: 'string', enum: ['memory', 'rule_set', 'vision', 'goal', 'task'], description: 'Target entity type' },
        entity_id: { type: 'string', minLength: 1, maxLength: 120, description: 'Target entity ID' },
        domain_tags: { type: 'array', minItems: 1, maxItems: 24, items: { type: 'string', maxLength: 80 }, description: 'Canonical domain tags' },
      },
      ['entity_type', 'entity_id', 'domain_tags'],
    ),
    async (args, db, _principal, ctx) => {
      const domainTags = Array.from(new Set((args.domain_tags || []).map(normalizeSlug).filter(Boolean)));
      const neuralVectors = await resolveWorkersAINeuralVectors(domainTags, { env: ctx?.env });
      const coordinate = projectTagsTo3D(domainTags, DOMAIN_SPACE_PROJECTION_VERSION, neuralVectors);

      if (args.entity_type === 'memory' || args.entity_type === 'rule_set') {
        const updated = updateStickyNote(args.entity_id, {
          domainTags,
          domainCoordinate: coordinate,
          x: Math.round(coordinate.x),
          y: Math.round(coordinate.z),
        });
        return {
          operation: 'atax_domain_space_tags_set',
          entityType: args.entity_type,
          entityId: args.entity_id,
          domainTags,
          coordinate,
          persisted: true,
          updated,
        };
      }

      // If targeting a customDomainNode on the visual canvas, persist tags directly into visual-store
      const visualCustom = (getVisualState().customDomainNodes || []).find((n) => n.id === args.entity_id);
      if (visualCustom) {
        const updated = updateCustomDomainNode(args.entity_id, {
          domainTags,
          domainCoordinate: coordinate,
        });
        return {
          operation: 'atax_domain_space_tags_set',
          entityType: args.entity_type,
          entityId: args.entity_id,
          domainTags,
          coordinate,
          persisted: true,
          storage: 'visual_store',
          updated,
        };
      }

      // Persist explicit domain tags for WorkNodes via canonical Supabase RPC when available
      const receipts = [];
      const rpcErrors = [];
      if (db && typeof db.rpc === 'function') {
        for (const slug of domainTags) {
          try {
            const r = await db.rpc('atax_upsert_entity_domain_tag_v1', {
              entity_type_in: args.entity_type,
              entity_id_in: args.entity_id,
              tag_slug_in: slug,
              tag_label_in: slug,
              provenance_in: 'explicit',
              confidence_in: 1.0,
              context_source_id_in: null,
              extraction_revision_in: null,
              metadata_in: {},
            });
            receipts.push(r);
          } catch (err) {
            rpcErrors.push({ slug, error: err instanceof Error ? err.message : String(err) });
          }
        }
      } else {
        rpcErrors.push({ slug: '*', error: 'Database RPC client unavailable in current execution context.' });
      }

      return {
        operation: 'atax_domain_space_tags_set',
        entityType: args.entity_type,
        entityId: args.entity_id,
        domainTags,
        coordinate,
        persisted: receipts.length > 0 && rpcErrors.length === 0,
        receiptsCount: receipts.length,
        ...(rpcErrors.length > 0 ? { rpcErrors } : {}),
      };
    },
  ),

  tool(
    'atax_domain_space_bridge',
    'Discover cross-domain bridge nodes (Visions, Goals, Tasks, Capabilities, Memories) positioned semantically between two distant domains or entities.',
    'atax:read',
    schema(
      {
        from_tags: { type: 'array', maxItems: 12, items: { type: 'string', maxLength: 80 }, description: 'Source domain tags' },
        to_tags: { type: 'array', maxItems: 12, items: { type: 'string', maxLength: 80 }, description: 'Target domain tags' },
        from_query: { type: 'string', maxLength: 240, description: 'Optional source text query' },
        to_query: { type: 'string', maxLength: 240, description: 'Optional target text query' },
        entity_types: {
          type: 'array',
          maxItems: 8,
          items: { type: 'string', enum: ['vision', 'goal', 'task', 'capability', 'memory', 'rule_set'] },
          description: 'Optional filter for returned bridge entity types',
        },
        min_side_similarity: { type: 'number', minimum: 0.05, maximum: 0.8, description: 'Minimum similarity required on BOTH from and to sides to prevent one-sided bridges (default 0.18)' },
        limit: { type: 'integer', minimum: 1, maximum: 20, description: 'Maximum bridge nodes to return (default 8)' },
      },
      [],
    ),
    async (args, db) => {
      const fromTags = Array.from(
        new Set([...(args.from_tags || []).map(normalizeSlug), ...extractTagsFromText(args.from_query || '', 6)].filter(Boolean)),
      );
      const toTags = Array.from(
        new Set([...(args.to_tags || []).map(normalizeSlug), ...extractTagsFromText(args.to_query || '', 6)].filter(Boolean)),
      );
      if (fromTags.length === 0 || toTags.length === 0) {
        throw new Error('Provide non-empty from_tags/from_query and to_tags/to_query to compute semantic bridges.');
      }
      const fromCoord = projectTagsTo3D(fromTags);
      const toCoord = projectTagsTo3D(toTags);
      const midpoint = {
        x: Number(((fromCoord.x + toCoord.x) * 0.5).toFixed(3)),
        y: Number(((fromCoord.y + toCoord.y) * 0.5).toFixed(3)),
        z: Number(((fromCoord.z + toCoord.z) * 0.5).toFixed(3)),
      };
      const spanDist = Math.max(1, distance3D(fromCoord, toCoord));
      const { entities, capEntities, noteEntities } = await loadBrainSubstrate(db);
      const allowedTypes =
        Array.isArray(args.entity_types) && args.entity_types.length > 0
          ? new Set(args.entity_types)
          : null;
      const minSideSim = Number.isFinite(Number(args.min_side_similarity))
        ? Number(args.min_side_similarity)
        : 0.18;
      const pool = [...entities, ...capEntities, ...noteEntities.filter((n) => !n.archived && !n.supersededBy)]
        .filter((item) => !allowedTypes || allowedTypes.has(item.entityType));
      const limit = Number.isFinite(Number(args.limit)) ? Number(args.limit) : 8;

      const bridges = pool
        .map((item) => {
          const simFrom = tagSimilarity(fromTags, item.domainTags);
          const simTo = tagSimilarity(toTags, item.domainTags);
          const distMid = distance3D(midpoint, item.coordinate);
          // Undistorted high-D dual affinity rewards nodes connecting BOTH domains
          const dualAffinity = Math.sqrt(simFrom.similarity * simTo.similarity);
          const bridgeScore = Number(
            Math.min(1, dualAffinity * 0.8 + (simFrom.similarity + simTo.similarity) * 0.1).toFixed(4),
          );
          return {
            entityType: item.entityType,
            id: item.id,
            title: item.title,
            domainTags: item.domainTags,
            coordinate: item.coordinate,
            bridgeScore,
            fromSimilarity: simFrom.similarity,
            toSimilarity: simTo.similarity,
            sharedFromTags: simFrom.sharedTags,
            sharedToTags: simTo.sharedTags,
            distanceToMidpoint: Number(distMid.toFixed(2)),
          };
        })
        .filter((b) => b.bridgeScore >= 0.15 && b.fromSimilarity >= minSideSim && b.toSimilarity >= minSideSim)
        .sort((a, b) => b.bridgeScore - a.bridgeScore)
        .slice(0, limit);

      return {
        operation: 'atax_domain_space_bridge',
        from: { domainTags: fromTags, coordinate: fromCoord },
        to: { domainTags: toTags, coordinate: toCoord },
        midpoint,
        minSideSimilarity: minSideSim,
        spanDistance3D: Number(spanDist.toFixed(2)),
        bridges,
      };
    },
  ),

  tool(
    'atax_domain_space_capability_gaps',
    'Capability Gap Radar: scan Visions, Goals (and optionally Tasks) in 3D space against registered Capabilities and flag semantic regions with weak capability coverage or blocked execution dependencies.',
    'atax:read',
    schema({
      min_coverage_score: { type: 'number', minimum: 0.05, maximum: 0.95, description: 'Coverage threshold below which a Vision is flagged as a gap (default 0.35)' },
      include_tasks: { type: 'boolean', description: 'Also evaluate Task nodes for capability gaps (default false)' },
      limit: { type: 'integer', minimum: 1, maximum: 50, description: 'Maximum gaps to return (default 15)' },
    }),
    async (args, db) => {
      const { entities, capEntities } = await loadBrainSubstrate(db);
      const minCoverage = Number.isFinite(Number(args.min_coverage_score)) ? Number(args.min_coverage_score) : 0.35;
      const includeTasks = args.include_tasks === true;
      const limit = Number.isFinite(Number(args.limit)) ? Number(args.limit) : 15;
      const targets = entities.filter(
        (e) => e.entityType === 'vision' || e.entityType === 'goal' || (includeTasks && e.entityType === 'task'),
      );

      // Count blocked descendant tasks per Vision/Goal to surface real execution gaps
      const goalsByVision = new Map();
      const blockedTasksByParent = new Map();
      for (const e of entities) {
        if (e.entityType === 'goal' && e.parentId) {
          if (!goalsByVision.has(e.parentId)) goalsByVision.set(e.parentId, []);
          goalsByVision.get(e.parentId).push(e.id);
        }
        if (e.entityType === 'task' && e.status === 'blocked' && e.parentId) {
          blockedTasksByParent.set(e.parentId, (blockedTasksByParent.get(e.parentId) || 0) + 1);
        }
      }
      const getBlockedTaskCount = (node) => {
        if (node.entityType === 'task') return node.status === 'blocked' ? 1 : 0;
        if (node.entityType === 'goal') return blockedTasksByParent.get(node.id) || 0;
        let total = blockedTasksByParent.get(node.id) || 0;
        for (const gid of goalsByVision.get(node.id) || []) {
          total += blockedTasksByParent.get(gid) || 0;
        }
        return total;
      };

      const gaps = [];
      for (const node of targets) {
        let bestCap = null;
        let bestScore = 0;
        for (const cap of capEntities) {
          const cmp = tagSimilarity(node.domainTags, cap.domainTags);
          if (cmp.similarity > bestScore) {
            bestScore = cmp.similarity;
            bestCap = { id: cap.id, slug: cap.readableKey, name: cap.title, sharedTags: cmp.sharedTags };
          }
        }
        const blockedTaskCount = getBlockedTaskCount(node);
        const semanticGap = bestScore < minCoverage;
        if (semanticGap || blockedTaskCount > 0) {
          gaps.push({
            entityType: node.entityType,
            id: node.id,
            readableKey: node.readableKey,
            title: node.title,
            domainTags: node.domainTags,
            coordinate: node.coordinate,
            bestCapabilityScore: Number(bestScore.toFixed(4)),
            bestCapability: bestCap,
            missingCoverageDelta: semanticGap ? Number((minCoverage - bestScore).toFixed(4)) : 0,
            blockedTaskCount,
            gapKind: semanticGap && blockedTaskCount > 0
              ? 'semantic_and_execution_blocker'
              : semanticGap
                ? 'weak_semantic_coverage'
                : 'blocked_execution_tasks',
          });
        }
      }

      gaps.sort((a, b) => a.bestCapabilityScore - b.bestCapabilityScore || b.blockedTaskCount - a.blockedTaskCount || a.title.localeCompare(b.title));
      return {
        operation: 'atax_domain_space_capability_gaps',
        minCoverageScore: minCoverage,
        includeTasks,
        totalEvaluated: targets.length,
        capabilitiesEvaluated: capEntities.length,
        gapCount: gaps.length,
        gaps: gaps.slice(0, limit),
      };
    },
  ),

  tool(
    'atax_domain_space_consolidate',
    'Sleep-cycle memory consolidation: distill a cluster of raw memory sticky notes in a 3D semantic region into a single canonical rule_set sticky note at the cluster centroid and archive the raw source notes.',
    'atax:write',
    schema({
      memory_ids: { type: 'array', minItems: 2, maxItems: 30, items: { type: 'string', maxLength: 120 }, description: 'Specific memory sticky note IDs to consolidate; omit to auto-detect densest cluster' },
      synthesized_title: { type: 'string', maxLength: 120, description: 'Title for the consolidated canonical rule_set' },
      synthesized_rules: { type: 'array', minItems: 1, maxItems: 30, items: { type: 'string', maxLength: 500 }, description: 'Distilled rule statements; auto-synthesized from source memories if omitted' },
      min_cluster_size: { type: 'integer', minimum: 2, maximum: 20, description: 'Minimum memories to auto-cluster when memory_ids omitted (default 3)' },
      dry_run: { type: 'boolean', description: 'Preview cluster without mutating sticky notes (default false)' },
    }),
    async (args) => {
      const allNotes = getVisualState().stickyNotes || [];
      const activeMemories = allNotes.filter(isSubstantiveActiveMemory);
      const activeRuleSetCount = allNotes.filter(isSubstantiveActiveRuleSet).length;
      const emptyPlaceholderCount = allNotes.filter((n) => !n.archived && !n.supersededBy && isEmptyPlaceholderNote(n)).length;

      let chosen = [];
      if (Array.isArray(args.memory_ids) && args.memory_ids.length >= 2) {
        const wanted = new Set(args.memory_ids);
        chosen = activeMemories.filter((n) => wanted.has(n.id));
      } else {
        const minSize = Number.isFinite(Number(args.min_cluster_size)) ? Number(args.min_cluster_size) : 3;
        // Find densest semantic cluster within radius 220
        let bestCluster = [];
        for (const seed of activeMemories) {
          const seedTags = Array.isArray(seed.domainTags) && seed.domainTags.length > 0
            ? seed.domainTags
            : extractTagsFromText(`${seed.name || ''} ${seed.text || ''}`, 6);
          const seedCoord = seed.domainCoordinate || projectTagsTo3D(seedTags);
          const members = activeMemories.filter((cand) => {
            const cTags = Array.isArray(cand.domainTags) && cand.domainTags.length > 0
              ? cand.domainTags
              : extractTagsFromText(`${cand.name || ''} ${cand.text || ''}`, 6);
            const cCoord = cand.domainCoordinate || projectTagsTo3D(cTags);
            return distance3D(seedCoord, cCoord) <= 220 || tagSimilarity(seedTags, cTags).similarity >= 0.5;
          });
          if (members.length >= minSize && members.length > bestCluster.length) {
            bestCluster = members;
          }
        }
        chosen = bestCluster;
      }

      if (chosen.length < 2) {
        return {
          operation: 'atax_domain_space_consolidate',
          consolidated: false,
          reason: 'No qualifying memory cluster found to consolidate.',
          activeMemoryCount: activeMemories.length,
          activeRuleSetCount,
          emptyPlaceholderCount,
        };
      }

      const tagCounts = new Map();
      for (const m of chosen) {
        const tags = Array.isArray(m.domainTags) && m.domainTags.length > 0
          ? m.domainTags
          : extractTagsFromText(`${m.name || ''} ${m.text || ''}`, 6);
        for (const t of tags) tagCounts.set(t, (tagCounts.get(t) ?? 0) + 1);
      }
      const mergedTags = [...tagCounts.entries()]
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
        .slice(0, 8)
        .map(([slug]) => slug);
      const centroid = projectTagsTo3D(mergedTags);
      const rules =
        Array.isArray(args.synthesized_rules) && args.synthesized_rules.length > 0
          ? args.synthesized_rules
          : chosen.map((m) => String(m.text || m.name || '').trim().slice(0, 240)).filter(Boolean);
      const title =
        args.synthesized_title ||
        `Consolidated Rules: ${mergedTags.slice(0, 2).join(' / ') || 'Semantic Cluster'}`;

      if (args.dry_run === true) {
        return {
          operation: 'atax_domain_space_consolidate',
          dryRun: true,
          candidateCount: chosen.length,
          sourceMemoryIds: chosen.map((m) => m.id),
          mergedTags,
          centroid,
          previewTitle: title,
          previewRules: rules,
        };
      }

      const createdRuleSet = addStickyNote({
        scopeKey: chosen[0]?.scopeKey || 'visions:root',
        noteType: 'rule_set',
        name: title,
        text: rules.map((r, i) => `${i + 1}. ${r}`).join('\n'),
        rules,
        x: Math.round(centroid.x),
        y: Math.round(centroid.z),
        domainTags: mergedTags,
        domainCoordinate: centroid,
        sourceRef: `consolidated:${chosen.map((m) => m.id).join(',')}`,
        salience: 1.5,
        confidence: 0.95,
      });

      const archivedIds = [];
      for (const m of chosen) {
        updateStickyNote(m.id, { archived: true, supersededBy: createdRuleSet.id });
        archivedIds.push(m.id);
      }

      return {
        operation: 'atax_domain_space_consolidate',
        consolidated: true,
        ruleSet: createdRuleSet,
        archivedMemoryIds: archivedIds,
        mergedTags,
        centroid,
      };
    },
  ),

  tool(
    'atax_domain_space_attention_get',
    'Inspect the live 3D agent attention beacon and memory salience/decay telemetry across the semantic space.',
    'atax:read',
    schema({
      stale_salience_threshold: { type: 'number', minimum: 0.05, maximum: 2, description: 'Threshold below which memories are flagged stale (default 0.35)' },
    }),
    async (args) => {
      const attention = getAgentAttention();
      const staleThreshold = Number.isFinite(Number(args.stale_salience_threshold))
        ? Number(args.stale_salience_threshold)
        : 0.35;
      const notes = getVisualState().stickyNotes || [];
      const activeMemories = notes.filter(isSubstantiveActiveMemory);
      const activeRuleSets = notes.filter(isSubstantiveActiveRuleSet);
      const emptyPlaceholderCount = notes.filter((n) => !n.archived && !n.supersededBy && isEmptyPlaceholderNote(n)).length;
      const archivedCount = notes.filter((n) => n.archived || n.supersededBy).length;
      const scored = [...activeMemories, ...activeRuleSets].map((n) => ({
        id: n.id,
        name: n.name || 'Note',
        noteType: n.noteType || 'context',
        domainTags: n.domainTags || [],
        effectiveSalience: computeEffectiveSalience(n),
        recallCount: Number(n.recallCount || 0),
        lastRecalledAt: n.lastRecalledAt || null,
      }));
      scored.sort((a, b) => b.effectiveSalience - a.effectiveSalience);
      return {
        operation: 'atax_domain_space_attention_get',
        attention,
        totalStickyNotes: notes.length,
        activeMemoryCount: activeMemories.length,
        activeRuleSetCount: activeRuleSets.length,
        emptyPlaceholderCount,
        archivedMemoryCount: archivedCount,
        topSalientMemories: scored.slice(0, 8),
        staleMemories: scored.filter((m) => m.effectiveSalience < staleThreshold),
      };
    },
  ),

  tool(
    'atax_domain_space_context_pack',
    'One-shot undistorted high-D working-memory & progressive hydration bundle: performs structured query understanding, bounded query expansion, weighted hybrid retrieval, relationship-aware graph traversal, Brain selection, 14-category context completeness with provenance, and optional budget compression.',
    'atax:read',
    schema({
      query: { type: 'string', maxLength: 500, description: 'Natural-language task or topic' },
      domain_tags: { type: 'array', maxItems: 20, items: { type: 'string', maxLength: 80 }, description: 'Explicit domain tags' },
      entity_id: { type: 'string', maxLength: 120, description: 'Optional Vision/Goal/Task/Memory anchor ID (applies edge-connection warp)' },
      parent_id: { type: 'string', maxLength: 120, description: 'Optional parent Vision or Goal ID for nested parent-tag-anchored context' },
      hydration_stage: { type: 'string', enum: ['orientation', 'task_hydration', 'execution_hydration', 'refresh'], description: 'Progressive hydration stage (default task_hydration)' },
      max_budget_chars: { type: 'integer', minimum: 1000, maximum: 60000, description: 'Optional character budget for context compression (preserves rules, blockers, and exact matches first)' },
      include_archived: { type: 'boolean', description: 'Include archived or superseded memories (default false)' },
      limit_per_type: { type: 'integer', minimum: 1, maximum: 20, description: 'Max items per category (default 6)' },
      min_similarity: { type: 'number', minimum: 0.05, maximum: 0.95, description: 'Minimum hybrid score threshold (default 0.16)' },
    }),
    async (args, db) => {
      const { entities, capEntities, noteEntities, customEdges } = await loadBrainSubstrate(db);
      const allKnown = [...entities, ...capEntities, ...noteEntities];
      const entitiesById = new Map(entities.map((e) => [e.id, e]));
      const parentAnchor = args.parent_id
        ? entities.find((e) => e.id === args.parent_id || e.readableKey === args.parent_id) || null
        : null;
      const parentTags = parentAnchor ? parentAnchor.domainTags : [];

      const hydrationStage = args.hydration_stage || 'task_hydration';
      const queryAnalysis = analyzeSemanticQuery(args.query || '', args.domain_tags || []);
      const expansion = expandSemanticQuery(queryAnalysis, 12);

      let anchorEntityId = null;
      let targetTags = Array.from(
        new Set([
          ...(args.domain_tags || []).map(normalizeSlug),
          ...(args.query ? extractTagsFromText(args.query, 8) : []),
          ...queryAnalysis.systems.map(normalizeSlug),
          ...parentTags,
        ].filter(Boolean)),
      );
      if (args.entity_id) {
        const anchor = allKnown.find((e) => e.id === args.entity_id || e.readableKey === args.entity_id);
        if (anchor) {
          anchorEntityId = anchor.id;
          targetTags = Array.from(new Set([...targetTags, ...anchor.domainTags]));
        }
      }
      const expandedTags = expansion.expandedTerms.map(normalizeSlug).filter((t) => t && !targetTags.includes(t));
      const allQueryTags = Array.from(new Set([...targetTags, ...expandedTags]));

      const limit = Number.isFinite(Number(args.limit_per_type))
        ? Number(args.limit_per_type)
        : hydrationStage === 'orientation' ? 4 : 6;
      const minSim = Number.isFinite(Number(args.min_similarity)) ? Number(args.min_similarity) : 0.16;
      const queryLower = (args.query || '').trim().toLowerCase();
      const origTokens = queryAnalysis.technicalConcepts.filter((t) => t.length >= 2);
      const querySystems = new Set(queryAnalysis.systems.map((s) => s.toLowerCase()));
      const includeArchived = args.include_archived === true;

      // Precompute full subtree membership when parent_id is provided so nested context never leaks unrelated descendants
      const childGoalIds =
        parentAnchor && parentAnchor.entityType === 'vision'
          ? new Set(entities.filter((e) => e.entityType === 'goal' && e.parentId === parentAnchor.id).map((e) => e.id))
          : null;
      const isDescendantOfParent = (item) => {
        if (!parentAnchor) return false;
        if (item.parentId === parentAnchor.id) return true;
        if (childGoalIds && item.entityType === 'task' && item.parentId && childGoalIds.has(item.parentId)) {
          return true;
        }
        return false;
      };

      const scoreCandidate = (item, relationBoost = 0, relationReason = null) => {
        const itemTags = Array.isArray(item.domainTags) ? item.domainTags : [];
        const cmpExact = tagSimilarity(targetTags, itemTags);
        const cmpExpanded = expandedTags.length > 0 ? tagSimilarity(allQueryTags, itemTags) : cmpExact;
        const connectionBoost = getDirectConnectionBoost(anchorEntityId, item.id, customEdges);
        const hay = `${item.title || ''} ${item.description || ''} ${item.text || ''} ${item.readableKey || ''} ${item.systemKey || ''} ${itemTags.join(' ')}`.toLowerCase();

        // Exact system / identifier match bonus (prevents fuzzy displacement)
        let exactSystemBoost = 0;
        const itemSys = String(item.systemKey || item.metadata?.systemKey || '').toLowerCase();
        if (querySystems.size > 0 && itemSys && querySystems.has(itemSys)) {
          exactSystemBoost = 0.24;
        } else if (querySystems.size > 0 && [...querySystems].some((s) => itemTags.includes(s))) {
          exactSystemBoost = 0.18;
        }

        // Exact keyword match on original technical concepts
        let exactLexical = 0;
        if (origTokens.length > 0) {
          exactLexical = origTokens.filter((t) => hay.includes(t)).length / origTokens.length;
        }
        let expandedLexical = 0;
        if (expandedTags.length > 0) {
          expandedLexical = expandedTags.filter((t) => hay.includes(t)).length / expandedTags.length;
        }

        const highDimSim = Math.max(cmpExact.similarity, cmpExpanded.similarity * 0.88);
        const warpedSim = Number(Math.min(1, highDimSim + connectionBoost).toFixed(4));

        // Weighted hybrid score
        const rawScore = queryLower
          ? (cmpExact.similarity * 0.38)
            + (cmpExpanded.similarity * 0.16)
            + (exactLexical * 0.24)
            + (expandedLexical * 0.08)
            + exactSystemBoost
            + connectionBoost
            + relationBoost
          : warpedSim + exactSystemBoost + relationBoost;

        const score = Number(Math.min(1, rawScore).toFixed(4));
        const nestedCoord = isDescendantOfParent(item)
          ? projectNestedSemanticTagsTo3D(itemTags, parentTags, { nodeSeed: item.id })
          : null;

        const matchSignals = [];
        if (exactSystemBoost > 0) matchSignals.push('exact_system');
        if (cmpExact.sharedTags.length > 0) matchSignals.push('exact_tag');
        if (exactLexical > 0) matchSignals.push('keyword');
        if (cmpExpanded.sharedTags.length > cmpExact.sharedTags.length || expandedLexical > 0) matchSignals.push('query_expansion');
        if (connectionBoost > 0 || relationBoost > 0) matchSignals.push(relationReason || 'graph_relationship');

        const provenanceStatus = item.archived || item.supersededBy
          ? 'historical'
          : item.provenance?.status
            || (item.entityType === 'rule_set' || item.source === 'work_nodes' || item.scopeKey ? 'verified' : 'found');

        return {
          id: item.id,
          entityType: item.entityType,
          readableKey: item.readableKey || item.id,
          title: item.title,
          systemKey: item.systemKey || item.metadata?.systemKey || null,
          status: item.status || null,
          parentId: item.parentId || null,
          domainTags: itemTags,
          highDimSimilarity: warpedSim,
          connectionBoost,
          ...(nestedCoord ? { parentAlignment: nestedCoord.parentAlignment, nestedCoordinate: nestedCoord } : {}),
          score,
          sharedTags: cmpExpanded.sharedTags,
          sharedConcepts: cmpExpanded.sharedConcepts,
          provenance: {
            status: provenanceStatus,
            source: item.provenance?.source || item.scopeKey || item.entityType || 'atax_substrate',
            matchSignals,
            ...(relationReason ? { relationReason } : {}),
          },
          ...(item.text ? { textPreview: String(item.text).slice(0, 260) } : {}),
          ...(Array.isArray(item.rules) && item.rules.length > 0 ? { rules: item.rules } : {}),
        };
      };

      const rankHD = (list, customBoostFn = null) =>
        list
          .filter((item) => includeArchived || (!item.archived && !item.supersededBy))
          .map((item) => {
            const extra = customBoostFn ? customBoostFn(item) : { boost: 0, reason: null };
            return scoreCandidate(item, extra.boost, extra.reason);
          })
          .filter((item) => item.score >= minSim)
          .sort((a, b) => b.score - a.score || b.highDimSimilarity - a.highDimSimilarity)
          .slice(0, limit);

      const visionCandidates = entities.filter((e) => {
        if (e.entityType !== 'vision') return false;
        if (!parentAnchor) return true;
        if (parentAnchor.entityType === 'vision') return e.id === parentAnchor.id;
        if (parentAnchor.entityType === 'goal') return !parentAnchor.parentId || e.id === parentAnchor.parentId;
        return true;
      });
      const goalCandidates = entities.filter((e) => {
        if (e.entityType !== 'goal') return false;
        if (!parentAnchor) return true;
        if (parentAnchor.entityType === 'vision') return e.parentId === parentAnchor.id;
        if (parentAnchor.entityType === 'goal') return e.id === parentAnchor.id;
        return true;
      });
      const taskCandidates = entities.filter((e) => {
        if (e.entityType !== 'task') return false;
        if (!parentAnchor) return true;
        if (parentAnchor.entityType === 'vision') return e.parentId === parentAnchor.id || Boolean(childGoalIds?.has(e.parentId));
        if (parentAnchor.entityType === 'goal') return e.parentId === parentAnchor.id;
        return true;
      });

      let visions = rankHD(visionCandidates);
      let goals = rankHD(goalCandidates);
      let tasks = rankHD(taskCandidates);

      // Relationship-aware graph traversal: pull connected parent Vision/Goal, child Tasks, and edge-linked entities
      const relationships = [];
      const matchedNodeIds = new Set([...visions, ...goals, ...tasks].map((x) => x.id));
      const matchedScopeKeys = new Set(['visions:root', 'root']);
      const ensureEntityInList = (entity, list, relationBoost, relationReason) => {
        if (!entity || list.some((x) => x.id === entity.id)) return;
        const scored = scoreCandidate(entity, relationBoost, relationReason);
        list.push(scored);
        list.sort((a, b) => b.score - a.score);
        if (list.length > limit) list.length = limit;
        matchedNodeIds.add(entity.id);
      };

      // Upward traversal: Task -> Goal -> Vision
      for (const t of [...tasks]) {
        if (t.parentId && entitiesById.has(t.parentId)) {
          const g = entitiesById.get(t.parentId);
          relationships.push({ from: g.id, to: t.id, relation: 'goal_to_task' });
          if (g.entityType === 'goal' && (!parentAnchor || goalCandidates.some((c) => c.id === g.id))) {
            ensureEntityInList(g, goals, 0.22, 'parent_of_matched_task');
          }
          if (g.parentId && entitiesById.has(g.parentId)) {
            const v = entitiesById.get(g.parentId);
            relationships.push({ from: v.id, to: g.id, relation: 'vision_to_goal' });
            if (v.entityType === 'vision' && (!parentAnchor || visionCandidates.some((c) => c.id === v.id))) {
              ensureEntityInList(v, visions, 0.2, 'ancestor_vision_of_matched_task');
            }
          }
        }
      }
      for (const g of [...goals]) {
        if (g.parentId && entitiesById.has(g.parentId)) {
          const v = entitiesById.get(g.parentId);
          relationships.push({ from: v.id, to: g.id, relation: 'vision_to_goal' });
          if (v.entityType === 'vision' && (!parentAnchor || visionCandidates.some((c) => c.id === v.id))) {
            ensureEntityInList(v, visions, 0.2, 'parent_vision_of_matched_goal');
          }
        }
      }

      // Collect active scopes for rule_set & memory inheritance
      for (const v of visions) {
        matchedScopeKeys.add(`visions:vision:${v.id}`);
        matchedScopeKeys.add(`vision:${v.id}`);
      }
      for (const g of goals) {
        matchedScopeKeys.add(`visions:goal:${g.id}`);
        matchedScopeKeys.add(`goal:${g.id}`);
      }
      for (const t of tasks) {
        matchedScopeKeys.add(`visions:task:${t.id}`);
        matchedScopeKeys.add(`task:${t.id}`);
      }

      // Edge-linked neighbors (Capabilities & Memories connected to matched Visions/Goals/Tasks)
      const edgeConnectedIds = new Set();
      for (const edge of customEdges) {
        const srcId = edge?.source || edge?.from;
        const tgtId = edge?.target || edge?.to;
        if (srcId && tgtId) {
          if (matchedNodeIds.has(srcId)) {
            edgeConnectedIds.add(tgtId);
            relationships.push({ from: srcId, to: tgtId, relation: edge.label || 'connected_to' });
          } else if (matchedNodeIds.has(tgtId)) {
            edgeConnectedIds.add(srcId);
            relationships.push({ from: srcId, to: tgtId, relation: edge.label || 'connected_to' });
          }
        }
      }

      const capabilities = rankHD(capEntities, (item) =>
        edgeConnectedIds.has(item.id)
          ? { boost: 0.24, reason: 'graph_edge_capability' }
          : { boost: 0, reason: null },
      );

      const memories = rankHD(
        noteEntities.filter((n) => n.entityType === 'memory'),
        (item) => {
          if (edgeConnectedIds.has(item.id)) return { boost: 0.28, reason: 'graph_edge_memory' };
          if (item.scopeKey && matchedScopeKeys.has(item.scopeKey) && item.scopeKey !== 'visions:root' && item.scopeKey !== 'root') {
            return { boost: 0.22, reason: 'scope_inherited_memory' };
          }
          return { boost: 0, reason: null };
        },
      );

      // Applicable Rules: ALWAYS include scope-inherited rule_sets (root global invariants + ancestor Vision/Goal rule_sets)
      const ruleNotes = noteEntities.filter((n) => n.entityType === 'rule_set' && (includeArchived || (!n.archived && !n.supersededBy)));
      const applicableRules = ruleNotes
        .map((item) => {
          const isGlobal = Boolean(item.globalRule || item.scopeKey === 'visions:root' || item.scopeKey === 'root');
          const isScopeInherited = Boolean(item.scopeKey && matchedScopeKeys.has(item.scopeKey));
          const boost = isScopeInherited ? (isGlobal ? 0.35 : 0.4) : 0;
          const reason = isGlobal ? 'global_root_rule_set' : isScopeInherited ? 'scope_inherited_rule_set' : null;
          return scoreCandidate(item, boost, reason);
        })
        .filter((item) => item.score >= minSim || item.provenance?.relationReason === 'global_root_rule_set' || item.provenance?.relationReason === 'scope_inherited_rule_set')
        .sort((a, b) => b.score - a.score)
        .slice(0, limit);

      // Workflows & Skills (lightweight read from visual store + optional skills catalog)
      const allWorkflows = typeof listWorkflows === 'function' ? listWorkflows() : [];
      const matchedWorkflows = allWorkflows
        .map((wf) => {
          const hay = `${wf.name || ''} ${wf.description || ''} ${(wf.tags || []).join(' ')}`.toLowerCase();
          const hits = allQueryTags.filter((t) => hay.includes(t));
          const score = allQueryTags.length > 0 ? Number(Math.min(1, (hits.length / Math.max(1, targetTags.length)) * 0.8 + (wf.status === 'active' ? 0.1 : 0)).toFixed(4)) : 0;
          return {
            id: wf.id,
            name: wf.name,
            status: wf.status || 'draft',
            score,
            matchedTerms: hits,
            provenance: { status: wf.status === 'active' ? 'verified' : 'unverified', source: 'visual_workflows' },
          };
        })
        .filter((wf) => wf.score >= minSim || allWorkflows.length <= 3)
        .sort((a, b) => b.score - a.score)
        .slice(0, limit);

      // Brain-aware retrieval (NO subject-matter quality judgments — strictly domain/concept/graph overlap)
      const registeredBrains = typeof listBrains === 'function' ? listBrains() : [];
      const brains = registeredBrains
        .map((b) => {
          const bTags = Array.isArray(b.domainTags) ? b.domainTags.map(normalizeSlug) : [];
          const hay = `${b.name || b.title || ''} ${b.description || ''} ${b.scopeKey || ''} ${bTags.join(' ')}`.toLowerCase();
          const matchedConcepts = allQueryTags.filter((t) => bTags.includes(t) || hay.includes(t));
          const cmp = tagSimilarity(allQueryTags, bTags);
          const relevanceScore = Number(Math.min(1, Math.max(cmp.similarity, matchedConcepts.length > 0 ? 0.35 + matchedConcepts.length * 0.12 : 0.15)).toFixed(4));
          return {
            brainId: b.id,
            title: b.name || b.title || b.id,
            scopeKey: b.scopeKey || null,
            relevanceScore,
            matchedConcepts,
            selectionRationale: matchedConcepts.length > 0
              ? `Domain/concept overlap on: ${matchedConcepts.slice(0, 5).join(', ')}`
              : 'Default root/workspace Brain scope fallback',
            provenance: { status: 'found', source: 'brain_registry' },
          };
        })
        .sort((a, b) => b.relevanceScore - a.relevanceScore)
        .slice(0, 4);

      // Systems summary derived from matched entities + querySystems
      const systemsSet = new Set([
        ...querySystems,
        ...[...visions, ...goals, ...tasks].map((e) => e.systemKey).filter(Boolean),
      ]);
      const systems = [...systemsSet].map((sysKey) => ({
        systemKey: sysKey,
        matchedEntityCount: [...visions, ...goals, ...tasks].filter((e) => String(e.systemKey || '').toLowerCase() === String(sysKey).toLowerCase()).length,
        provenance: { status: 'found', source: 'work_nodes' },
      }));

      // Dependencies & blockers from matched tasks
      const dependenciesAndBlockers = [];
      for (const t of tasks) {
        const rawEntity = entitiesById.get(t.id);
        const deps = Array.isArray(rawEntity?.metadata?.dependencies) ? rawEntity.metadata.dependencies : [];
        const isBlocked = t.status === 'blocked' || deps.length > 0;
        if (isBlocked) {
          dependenciesAndBlockers.push({
            taskId: t.id,
            title: t.title,
            status: t.status,
            dependencies: deps,
            provenance: { status: 'verified', source: 'work_nodes' },
          });
        }
      }

      // Recent execution & diagnostic failures
      const recentExecutionAndFailures = memories.filter((m) =>
        /fail|error|diagnostic|incident|bug|invalid|reject/i.test(`${m.title || ''} ${m.textPreview || ''} ${(m.domainTags || []).join(' ')}`),
      );

      // Architecture & constraints synthesis
      const architectureAndConstraints = [
        ...applicableRules.flatMap((r) => (Array.isArray(r.rules) ? r.rules : [r.textPreview]).filter(Boolean).map((statement) => ({
          kind: 'constraint',
          sourceId: r.id,
          title: r.title,
          statement,
          provenance: r.provenance,
        }))),
        ...memories.filter((m) => /arch|decision|adr|spec|design|provider|lifecycle/i.test(`${m.title || ''} ${m.textPreview || ''}`)).map((m) => ({
          kind: 'architecture_note',
          sourceId: m.id,
          title: m.title,
          statement: m.textPreview || m.title,
          provenance: m.provenance,
        })),
      ].slice(0, 12);

      // Open questions & knowledge gaps (explicitly surface what was NOT found)
      const openQuestionsAndGaps = [];
      if (memories.length === 0) {
        openQuestionsAndGaps.push({ gap: 'No persisted memories matched this query; record findings after execution.', status: 'not_found' });
      }
      if (matchedWorkflows.length === 0) {
        openQuestionsAndGaps.push({ gap: 'No active workflow definition matched this query.', status: 'not_found' });
      } else if (matchedWorkflows.every((wf) => wf.status === 'draft')) {
        openQuestionsAndGaps.push({ gap: 'Matched workflows are currently in draft status; verify steps before executing.', status: 'unverified' });
      }
      if (capabilities.length === 0) {
        openQuestionsAndGaps.push({ gap: 'No registered Capability matched this query; check atax_capabilities_search.', status: 'not_found' });
      }

      // 14-Category Context Completeness Matrix
      const catStatus = (arr, verifiedWhenPresent = false) => ({
        status: arr.length > 0 ? (verifiedWhenPresent ? 'verified' : 'found') : 'not_found',
        count: arr.length,
      });
      const contextCompleteness = {
        visions: catStatus(visions),
        goals: catStatus(goals),
        tasks: catStatus(tasks),
        systems: catStatus(systems),
        brains: catStatus(brains),
        capabilities: catStatus(capabilities),
        skills: { status: 'not_found', count: 0, note: 'Call atax_skills_search for live skill instructions when needed.' },
        workflows: catStatus(matchedWorkflows),
        memories: catStatus(memories),
        applicableRules: catStatus(applicableRules, true),
        dependenciesAndBlockers: catStatus(dependenciesAndBlockers, true),
        recentExecutionAndFailures: catStatus(recentExecutionAndFailures),
        architectureAndConstraints: catStatus(architectureAndConstraints, true),
        openQuestionsAndGaps: { status: openQuestionsAndGaps.length > 0 ? 'inferred' : 'verified', count: openQuestionsAndGaps.length },
      };

      const payload = {
        operation: 'atax_domain_space_context_pack',
        hydrationStage,
        spaceMode: parentAnchor ? 'nested_parent_anchored_high_d' : 'high_dimensional_undistorted',
        parentContext: parentAnchor ? { id: parentAnchor.id, title: parentAnchor.title, domainTags: parentTags } : null,
        projectionVersion: DOMAIN_SPACE_PROJECTION_VERSION,
        pipelineTelemetry: getSemanticPipelineTelemetry(allQueryTags),
        queryAnalysis,
        targetTags,
        expandedTags,
        visions,
        goals,
        tasks,
        systems,
        brains,
        capabilities,
        skills: [],
        workflows: matchedWorkflows,
        memories,
        applicableRules,
        dependenciesAndBlockers,
        recentExecutionAndFailures,
        architectureAndConstraints,
        openQuestionsAndGaps,
        relationships: relationships.slice(0, 30),
        contextCompleteness,
      };

      // Optional character-budget context compression (never drops applicableRules or dependenciesAndBlockers)
      const budget = Number.isFinite(Number(args.max_budget_chars)) ? Number(args.max_budget_chars) : null;
      if (budget && JSON.stringify(payload).length > budget) {
        for (const listKey of ['memories', 'visions', 'goals', 'tasks', 'capabilities']) {
          for (const item of payload[listKey]) {
            if (item.textPreview && item.textPreview.length > 100) {
              item.textPreview = `${item.textPreview.slice(0, 97)}...`;
            }
          }
        }
        payload.compressed = true;
        payload.budgetChars = budget;
      }

      return payload;
    },
  ),

  tool(
    'atax_domain_space_distortion_audit',
    'Audit 2D visual projection distortion against true high-dimensional semantic similarity. Surfaces Wormhole Portals (torn neighbors: far in 2D, close in high-D) and Distance-Warp Fault Zones (false neighbors: close in 2D, far in high-D with exact distanceMultiplier).',
    'atax:read',
    schema({
      scope_level: { type: 'string', enum: ['root', 'vision', 'goal'], description: 'Scope to audit (default root Visions; pass vision or goal with parent_id for nested spaces)' },
      parent_id: { type: 'string', maxLength: 120, description: 'Parent Vision or Goal ID when auditing a nested semantic space' },
      include_memories: { type: 'boolean', description: 'Include memory sticky notes alongside Visions (default false)' },
      portal_min_similarity: { type: 'number', minimum: 0.2, maximum: 0.95, description: 'Min high-D similarity for torn-neighbor portals (default 0.55)' },
      portal_min_distance_2d: { type: 'number', minimum: 150, maximum: 3000, description: 'Min 2D pixel distance for portals (default 620)' },
      fault_max_distance_2d: { type: 'number', minimum: 100, maximum: 2000, description: 'Max 2D pixel distance for false-neighbor fault zones (default 720)' },
      fault_max_similarity: { type: 'number', minimum: 0.05, maximum: 0.6, description: 'Max high-D similarity for false neighbors (default 0.25)' },
    }),
    async (args, db) => {
      const { entities, noteEntities, customEdges } = await loadBrainSubstrate(db);
      const scale2D = 3.2;
      const scopeLevel = args.scope_level || (args.parent_id ? 'vision' : 'root');
      const parentAnchor = args.parent_id
        ? entities.find((e) => e.id === args.parent_id || e.readableKey === args.parent_id) || null
        : null;
      const parentTags = parentAnchor ? parentAnchor.domainTags : [];

      let targetEntities = [];
      if (scopeLevel === 'vision' && parentAnchor) {
        targetEntities = entities.filter((e) => e.entityType === 'goal' && e.parentId === parentAnchor.id);
      } else if (scopeLevel === 'goal' && parentAnchor) {
        targetEntities = entities.filter((e) => e.entityType === 'task' && e.parentId === parentAnchor.id);
      } else {
        targetEntities = entities.filter((e) => e.entityType === 'vision');
      }

      const rawNodes = targetEntities.map((item) => {
        const coord =
          scopeLevel !== 'root' && parentAnchor
            ? projectNestedSemanticTagsTo3D(item.domainTags, parentTags, { nodeSeed: item.id })
            : item.coordinate;
        return {
          id: item.id,
          title: item.title,
          x: Math.round((coord?.x || 0) * scale2D),
          y: Math.round((coord?.z || 0) * scale2D),
          coordinate3D: coord,
          domainTags: item.domainTags,
        };
      });

      // Apply connection-induced semantic warp from customEdges
      const warped = applyConnectionSemanticWarp(rawNodes, customEdges, {
        couplingStrength: 0.34,
        iterations: 2,
      });
      const positionedNodes = rawNodes.map((n) => {
        const w = warped.positionsById.get(n.id);
        return w ? { ...n, x: Math.round(w.x), y: Math.round(w.y) } : n;
      });

      const memoryNodes =
        scopeLevel === 'root' && args.include_memories === true
          ? noteEntities
              .filter((n) => !n.archived && !n.supersededBy)
              .map((n) => ({
                id: n.id,
                title: n.title,
                x: Math.round((n.coordinate?.x || 0) * scale2D),
                y: Math.round((n.coordinate?.z || 0) * scale2D),
                domainTags: n.domainTags,
              }))
          : [];

      const analysis = analyzeSemanticDistortion([...positionedNodes, ...memoryNodes], {
        portalMinSim: args.portal_min_similarity,
        portalMinDistance2D: args.portal_min_distance_2d,
        faultMaxDistance2D: args.fault_max_distance_2d,
        faultMaxSim: args.fault_max_similarity,
      });

      return {
        operation: 'atax_domain_space_distortion_audit',
        scopeLevel,
        parentId: parentAnchor?.id || null,
        edgeWarpedPairsCount: warped.edgePairsCount,
        projectionVersion: DOMAIN_SPACE_PROJECTION_VERSION,
        ...analysis,
      };
    },
  ),

  tool(
    'atax_domain_space_wake',
    'Second-Brain Pre-Flight Cortex: given a topic, query, domain_tags, or entity_id, returns non-negotiable guardrails & rule_sets, recent diagnostic failure memories, open/blocked tasks, top-similarity Visions/Goals/Memories, and matching Capabilities in one undistorted high-D call; reinforces recalled memories and updates Hebbian co-recall edges.',
    'atax:read',
    schema({
      query: { type: 'string', maxLength: 500, description: 'Current user prompt or task intent' },
      domain_tags: { type: 'array', maxItems: 20, items: { type: 'string', maxLength: 80 }, description: 'Explicit domain tags' },
      entity_id: { type: 'string', maxLength: 120, description: 'Optional Vision/Goal/Task anchor ID' },
      parent_id: { type: 'string', maxLength: 120, description: 'Optional parent Vision or Goal ID for subtree focus' },
      limit_per_type: { type: 'integer', minimum: 1, maximum: 15, description: 'Max items per category (default 5)' },
      record_hebbian_edges: { type: 'boolean', description: 'Strengthen Hebbian co-recall edges among retrieved items (default true)' },
    }),
    async (args, db) => {
      const { entities, capEntities, noteEntities, customEdges, coRecallEdges } = await loadBrainSubstrate(db);
      const allKnown = [...entities, ...capEntities, ...noteEntities];
      const parentAnchor = args.parent_id
        ? entities.find((e) => e.id === args.parent_id || e.readableKey === args.parent_id) || null
        : null;
      const parentTags = parentAnchor ? parentAnchor.domainTags : [];
      let anchorEntityId = null;
      let targetTags = Array.from(
        new Set([
          ...(args.domain_tags || []).map(normalizeSlug),
          ...(args.query ? extractTagsFromText(args.query, 8) : []),
          ...parentTags,
        ].filter(Boolean)),
      );
      if (args.entity_id) {
        const anchor = allKnown.find((e) => e.id === args.entity_id || e.readableKey === args.entity_id);
        if (anchor) {
          anchorEntityId = anchor.id;
          targetTags = Array.from(new Set([...targetTags, ...anchor.domainTags]));
        }
      }
      const limit = Number.isFinite(Number(args.limit_per_type)) ? Number(args.limit_per_type) : 5;
      const queryLower = (args.query || '').trim().toLowerCase();

      const rank = (list, floor = 0.14) =>
        list
          .filter((item) => !item.archived && !item.supersededBy)
          .map((item) => {
            const cmp = tagSimilarity(targetTags, item.domainTags);
            const connectionBoost = getDirectConnectionBoost(anchorEntityId, item.id, customEdges, coRecallEdges);
            const warpedSim = Number(Math.min(1, cmp.similarity + connectionBoost).toFixed(4));
            let lexical = 0;
            if (queryLower) {
              const hay = `${item.title || ''} ${item.description || ''} ${item.text || ''} ${(item.domainTags || []).join(' ')}`.toLowerCase();
              const toks = queryLower.split(/\s+/).filter((t) => t.length >= 2);
              if (toks.length > 0) lexical = toks.filter((t) => hay.includes(t)).length / toks.length;
            }
            const score = Number(Math.min(1, queryLower ? warpedSim * 0.78 + lexical * 0.22 : warpedSim).toFixed(4));
            return {
              id: item.id,
              entityType: item.entityType,
              noteType: item.noteType || null,
              isGuardrail: Boolean(item.isGuardrail),
              isDiagnostic: Boolean(item.isDiagnostic),
              status: item.status || null,
              readableKey: item.readableKey || item.id,
              title: item.title,
              domainTags: item.domainTags,
              highDimSimilarity: warpedSim,
              connectionBoost,
              score,
              sharedTags: cmp.sharedTags,
              ...(item.text ? { textPreview: String(item.text).slice(0, 260) } : {}),
              ...(Array.isArray(item.rules) && item.rules.length > 0 ? { rules: item.rules } : {}),
              ...(item.sourceRef ? { sourceRef: item.sourceRef } : {}),
            };
          })
          .filter((item) => item.score >= floor)
          .sort((a, b) => (b.isGuardrail ? 1 : 0) - (a.isGuardrail ? 1 : 0) || b.score - a.score)
          .slice(0, limit);

      const guardrails = rank(noteEntities.filter((n) => n.entityType === 'rule_set'), 0.12);
      const diagnostics = rank(noteEntities.filter((n) => n.isDiagnostic), 0.12);
      const memories = rank(noteEntities.filter((n) => n.entityType === 'memory' && !n.isDiagnostic), 0.14);
      const visions = rank(entities.filter((e) => e.entityType === 'vision'), 0.14);
      const goals = rank(entities.filter((e) => e.entityType === 'goal'), 0.14);
      const openOrBlockedTasks = rank(
        entities.filter((e) => e.entityType === 'task' && e.status !== 'completed'),
        0.14,
      );
      const suggestedCapabilities = rank(capEntities, 0.14);

      // Reinforce recalled memories
      const nowIso = new Date().toISOString();
      for (const mem of [...memories, ...diagnostics].slice(0, 5)) {
        try {
          updateStickyNote(mem.id, {
            recallCount: (mem.recallCount || 0) + 1,
            lastRecalledAt: nowIso,
          });
        } catch {}
      }

      // Hebbian co-recall learning across retrieved top items
      let hebbianEdgesUpdated = 0;
      if (args.record_hebbian_edges !== false) {
        const coIds = [
          ...(anchorEntityId ? [anchorEntityId] : []),
          ...visions.slice(0, 2).map((v) => v.id),
          ...goals.slice(0, 2).map((g) => g.id),
          ...suggestedCapabilities.slice(0, 2).map((c) => c.id),
          ...guardrails.slice(0, 1).map((r) => r.id),
        ];
        hebbianEdgesUpdated = recordCoRecall(coIds, nowIso).length;
      }

      const { globalContext, globalRules } = collectGlobalPromotions();
      const globalAudit = auditGlobalPromotions(globalContext, globalRules);

      return {
        operation: 'atax_domain_space_wake',
        projectionVersion: DOMAIN_SPACE_PROJECTION_VERSION,
        pipelineTelemetry: getSemanticPipelineTelemetry(targetTags),
        targetTags,
        globalContext,
        globalRules,
        globalAuditSummary: {
          status: globalAudit.status,
          conflictCount: globalAudit.conflictCount,
          redundancyCount: globalAudit.redundancyCount,
          bloatWarningCount: globalAudit.bloatWarningCount,
          totalGlobalContextChars: globalAudit.metrics.totalGlobalContextChars,
          totalGlobalRules: globalAudit.metrics.totalGlobalRules,
        },
        guardrails,
        diagnostics,
        workingContext: {
          visions,
          goals,
          openOrBlockedTasks,
          memories,
        },
        suggestedCapabilities,
        hebbianEdgesUpdated,
      };
    },
  ),

  tool(
    'atax_domain_space_global_promote',
    'Promote or unpromote an inline highlighted text section from any context/memory sticky note into Global Context, or individual rule(s) from any rule_set/guardrail sticky note into Global Rules — single source of truth with zero duplication and automatic conflict/redundancy check.',
    'atax:write',
    schema(
      {
        note_id: { type: 'string', minLength: 1, maxLength: 120, description: 'Source sticky note ID in semantic space' },
        action: { type: 'string', enum: ['promote', 'unpromote'], description: 'Promote to global or remove global promotion (default promote)' },
        kind: { type: 'string', enum: ['context', 'rule'], description: 'Optional explicit kind; auto-inferred from noteType when omitted' },
        excerpt: { type: 'string', minLength: 1, maxLength: 1000, description: 'Exact text section inside a context/memory note to promote or unpromote' },
        start: { type: 'integer', minimum: 0, maximum: 4000, description: 'Optional start character offset inside note.text' },
        end: { type: 'integer', minimum: 1, maximum: 4000, description: 'Optional end character offset inside note.text' },
        rule_number: { type: 'integer', minimum: 1, maximum: 100, description: '1-based rule number inside a rule_set/guardrail note' },
        rule_numbers: { type: 'array', minItems: 1, maxItems: 30, items: { type: 'integer', minimum: 1, maximum: 100 }, description: 'Multiple 1-based rule numbers to promote or unpromote in one call' },
        rule_index: { type: 'integer', minimum: 0, maximum: 99, description: '0-based rule index inside a rule_set/guardrail note' },
        rule_text: { type: 'string', minLength: 1, maxLength: 500, description: 'Exact or substring match of a rule inside a rule_set/guardrail note' },
        highlight_id: { type: 'string', minLength: 1, maxLength: 120, description: 'Existing global highlight ID (ghl-* or grl-*) when unpromoting' },
        all: { type: 'boolean', description: 'When action=unpromote, clear all global promotions on this note' },
        label: { type: 'string', maxLength: 120, description: 'Optional short label for the global promotion' },
      },
      ['note_id'],
    ),
    async (args) => {
      const action = args.action === 'unpromote' ? 'unpromote' : 'promote';
      const note = (getVisualState().stickyNotes || []).find((n) => n.id === args.note_id);
      if (!note) throw new Error(`Sticky note not found: ${args.note_id}`);
      const isRuleLike = note.noteType === 'rule_set' || note.noteType === 'guardrail';
      const kind = args.kind || (isRuleLike ? 'rule' : 'context');

      let mutation;
      if (kind === 'rule') {
        if (action === 'promote') {
          if (Array.isArray(args.rule_numbers) && args.rule_numbers.length > 0) {
            const promoted = [];
            let latestNote = note;
            for (const num of args.rule_numbers) {
              const res = promoteStickyNoteGlobalRule(args.note_id, { ruleNumber: num, label: args.label });
              latestNote = res.note;
              promoted.push({ ...res.ruleHighlight, alreadyPromoted: res.alreadyPromoted });
            }
            mutation = { promotedRules: promoted, note: latestNote };
          } else {
            const res = promoteStickyNoteGlobalRule(args.note_id, {
              ruleIndex: args.rule_index,
              ruleNumber: args.rule_number,
              ruleText: args.rule_text,
              label: args.label,
            });
            mutation = { ruleHighlight: res.ruleHighlight, alreadyPromoted: res.alreadyPromoted, note: res.note };
          }
        } else {
          if (Array.isArray(args.rule_numbers) && args.rule_numbers.length > 0) {
            let totalRemoved = 0;
            let latestNote = note;
            for (const num of args.rule_numbers) {
              const res = unpromoteStickyNoteGlobalRule(args.note_id, { ruleNumber: num });
              totalRemoved += res.removedCount;
              latestNote = res.note;
            }
            mutation = { removedCount: totalRemoved, note: latestNote };
          } else {
            const res = unpromoteStickyNoteGlobalRule(args.note_id, {
              highlightId: args.highlight_id,
              ruleIndex: args.rule_index,
              ruleNumber: args.rule_number,
              ruleText: args.rule_text,
              all: args.all,
            });
            mutation = { removedCount: res.removedCount, note: res.note };
          }
        }
      } else if (action === 'promote') {
        const res = promoteStickyNoteGlobalHighlight(args.note_id, {
          excerpt: args.excerpt,
          start: args.start,
          end: args.end,
          label: args.label,
        });
        mutation = { highlight: res.highlight, alreadyPromoted: res.alreadyPromoted, note: res.note };
      } else {
        const res = unpromoteStickyNoteGlobalHighlight(args.note_id, {
          highlightId: args.highlight_id,
          excerpt: args.excerpt,
          all: args.all,
        });
        mutation = { removedCount: res.removedCount, note: res.note };
      }

      const { globalContext, globalRules } = collectGlobalPromotions();
      const audit = auditGlobalPromotions(globalContext, globalRules);

      return {
        operation: 'atax_domain_space_global_promote',
        action,
        kind,
        noteId: args.note_id,
        ...mutation,
        globalAudit: audit,
      };
    },
  ),

  tool(
    'atax_domain_space_global_inspect',
    'Inspect all active promoted Global Context highlights and Global Rules (derived live from their source notes with zero duplication) and run a conflict, redundancy, and bloat audit to keep global state minimal and contradiction-free.',
    'atax:read',
    schema({
      include_context: { type: 'boolean', description: 'Include promoted global context highlights (default true)' },
      include_rules: { type: 'boolean', description: 'Include promoted global rules (default true)' },
      max_global_chars: { type: 'integer', minimum: 200, maximum: 20000, description: 'Optional char budget threshold for global context bloat check (default 2500)' },
      max_global_rules: { type: 'integer', minimum: 1, maximum: 100, description: 'Optional rule count threshold for global rules bloat check (default 15)' },
    }),
    async (args) => {
      const { globalContext, globalRules } = collectGlobalPromotions();
      const audit = auditGlobalPromotions(globalContext, globalRules, {
        maxGlobalChars: args.max_global_chars,
        maxGlobalRules: args.max_global_rules,
      });
      return {
        operation: 'atax_domain_space_global_inspect',
        globalContext: args.include_context === false ? [] : globalContext,
        globalRules: args.include_rules === false ? [] : globalRules,
        audit,
      };
    },
  ),

  tool(
    'atax_domain_space_record_failure',
    'Record an error-triggered episodic diagnostic memory (e.g. HTTP 401/403/429, missing scope, or broken RPC) positioned in 3D semantic space and automatically superseding prior failures for the same provider + operation + account so future sessions avoid repeating known dead ends.',
    'atax:write',
    schema(
      {
        provider: { type: 'string', minLength: 1, maxLength: 64, description: 'Provider ID (e.g. cloudflare, github, supabase)' },
        operation: { type: 'string', minLength: 1, maxLength: 120, description: 'Failed operation name' },
        error_summary: { type: 'string', minLength: 1, maxLength: 1000, description: 'Concise diagnostic summary (never include secrets)' },
        account_alias: { type: 'string', maxLength: 64, description: 'Optional account alias that failed' },
        status_code: { type: 'integer', minimum: 100, maximum: 599, description: 'Optional HTTP status code' },
        domain_tags: { type: 'array', maxItems: 16, items: { type: 'string', maxLength: 80 }, description: 'Optional extra domain tags' },
      },
      ['provider', 'operation', 'error_summary'],
    ),
    async (args) => {
      const prov = normalizeSlug(args.provider) || String(args.provider).toLowerCase();
      const op = normalizeSlug(args.operation) || String(args.operation).toLowerCase();
      const alias = args.account_alias ? String(args.account_alias).trim().toUpperCase() : 'ANY';
      const sourceRef = `failure:${prov}:${op}:${alias}`;
      const tags = Array.from(
        new Set([
          prov,
          'diagnostics',
          ...(args.status_code ? [`http-${args.status_code}`] : []),
          ...(args.domain_tags || []).map(normalizeSlug),
          ...extractTagsFromText(`${args.provider} ${args.operation} ${args.error_summary}`, 5),
        ].filter(Boolean)),
      ).slice(0, 12);
      const coord = projectTagsTo3D(tags);

      const prior = (getVisualState().stickyNotes || []).find(
        (n) => !n.archived && !n.supersededBy && n.sourceRef === sourceRef,
      );
      const created = addStickyNote({
        scopeKey: 'visions:root',
        noteType: 'memory',
        name: `Diagnostic: ${prov}/${args.operation}${args.status_code ? ` (${args.status_code})` : ''}`,
        text: `[${new Date().toISOString()}] provider=${prov} account=${alias} op=${args.operation}${args.status_code ? ` status=${args.status_code}` : ''}: ${args.error_summary}`,
        color: '#FECDD3',
        x: Math.round(coord.x),
        y: Math.round(coord.z),
        domainTags: tags,
        domainCoordinate: coord,
        sourceRef,
        salience: 1.4,
        confidence: 0.95,
        recallCount: 0,
      });

      let supersededId = null;
      if (prior) {
        updateStickyNote(prior.id, { archived: true, supersededBy: created.id });
        supersededId = prior.id;
      }

      return {
        operation: 'atax_domain_space_record_failure',
        diagnostic: created,
        sourceRef,
        domainTags: tags,
        coordinate: coord,
        supersededId,
      };
    },
  ),
];
