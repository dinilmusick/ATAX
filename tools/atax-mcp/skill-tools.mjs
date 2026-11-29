/** Executable skill registry MCP tools: spec reads, canonical registration, immutable GitHub imports. */
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const REPO_FULL = /^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/;
const SHA40 = /^[0-9a-f]{40}$/;
const ASSET_PATH_MAX = 1000;
const ASSET_BYTES_MAX = 5000000;
const tool = (name,description,scope,inputSchema,invoke)=>({name,description,scope,inputSchema,invoke});
const schema = (properties={},required=[])=>({type:'object',properties,required,additionalProperties:false});
const text = (description,maxLength)=>({type:'string',maxLength,description});

function assertSlug(slug) {
  if (typeof slug !== 'string' || !SLUG.test(slug) || slug.length > 120) throw new Error('Invalid skill slug.');
}
function assertRepository(repository) {
  if (typeof repository !== 'string' || !REPO_FULL.test(repository)) throw new Error('Invalid GitHub repository.');
}
function assertRevision(revision) {
  if (typeof revision !== 'string' || !SHA40.test(revision)) throw new Error('GitHub imports require an immutable 40-character commit SHA.');
}
async function sha256Hex(content) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(content));
  return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('');
}
async function normalizeAsset(asset) {
  if (!asset || typeof asset !== 'object' || Array.isArray(asset)) throw new Error('Invalid skill asset entry.');
  const path = typeof asset.path === 'string' ? asset.path : '';
  if (!path || path.length > ASSET_PATH_MAX || path.startsWith('/') || path.includes('..')) throw new Error('Invalid skill asset path.');
  const content = typeof asset.content === 'string' ? asset.content : '';
  if (content.length > ASSET_BYTES_MAX) throw new Error('Skill asset exceeds 5 MB.');
  return {
    ...asset,
    path,
    content,
    source_sha256: typeof asset.source_sha256 === 'string' && asset.source_sha256 ? asset.source_sha256 : await sha256Hex(content),
  };
}
async function registerPayload(a) {
  const name = typeof a.name === 'string' ? a.name.trim() : '';
  const instructions = typeof a.instructions === 'string' ? a.instructions : '';
  if (!name || !instructions) throw new Error('Skill name and instructions are required.');
  assertSlug(a.slug);
  const assets = [];
  for (const item of Array.isArray(a.assets) ? a.assets : []) assets.push(await normalizeAsset(item));
  const payload = { name, slug: a.slug, instructions, assets };
  for (const key of ['description', 'version', 'source', 'manifest', 'changelog', 'metadata']) {
    if (a[key] !== undefined) payload[key] = a[key];
  }
  return payload;
}
async function skillExecutableSpec(a, db) {
  return db.rpc('atax_mcp_skill_executable_spec_v2', { slug_in: String(a.slug ?? '').slice(0, 120) });
}
async function skillRegister(a, db) {
  return db.rpc('atax_mcp_skill_register_v1', { payload: await registerPayload(a) });
}
async function githubFile(ctx, repository, revision, path) {
  const url = `https://raw.githubusercontent.com/${repository}/${revision}/${path}`;
  const response = await ctx.fetcher(url, { signal: AbortSignal.timeout(15000) });
  if (!response.ok) throw new Error('Unable to fetch GitHub skill asset: ' + path);
  const content = await response.text();
  if (content.length > ASSET_BYTES_MAX) throw new Error('Skill asset exceeds 5 MB: ' + path);
  return { content, source_uri: url };
}
async function skillImportGithub(a, db, _p, ctx) {
  assertRepository(a.repository);
  assertRevision(a.revision);
  assertSlug(a.slug);
  const name = typeof a.name === 'string' ? a.name.trim() : '';
  if (!name) throw new Error('Skill name and instructions are required.');
  const skillPath = typeof a.skill_path === 'string' && a.skill_path ? a.skill_path : 'SKILL.md';
  const skill = await githubFile(ctx, a.repository, a.revision, skillPath);
  const assets = [await normalizeAsset({ path: skillPath, asset_type: 'instruction', content: skill.content, source_uri: skill.source_uri })];
  for (const spec of Array.isArray(a.asset_paths) ? a.asset_paths : []) {
    const fetched = await githubFile(ctx, a.repository, a.revision, spec?.path);
    assets.push(await normalizeAsset({
      path: spec.path,
      asset_type: typeof spec.asset_type === 'string' ? spec.asset_type : 'code',
      executable: spec.executable === true,
      mode: typeof spec.mode === 'string' ? spec.mode : undefined,
      content: fetched.content,
      source_uri: fetched.source_uri,
    }));
  }
  return db.rpc('atax_mcp_skill_register_v1', {
    payload: {
      name,
      slug: a.slug,
      description: typeof a.description === 'string' ? a.description : undefined,
      version: typeof a.version === 'string' && a.version ? a.version : '1.0.0',
      instructions: skill.content,
      source: {
        source_type: 'github',
        name,
        repository: a.repository,
        owner: a.repository.split('/')[0],
        uri: `https://github.com/${a.repository}/tree/${a.revision}/${skillPath}`,
        license: typeof a.license === 'string' && a.license ? a.license : 'unknown',
        metadata: { immutable_revision: a.revision },
      },
      manifest: {
        ...(a.manifest && typeof a.manifest === 'object' && !Array.isArray(a.manifest) ? a.manifest : {}),
        source: { repository: a.repository, revision: a.revision, skill_path: skillPath },
      },
      assets,
      metadata: { imported_from_github: true, immutable_revision: a.revision },
    },
  });
}
export const skillTools = [
  tool('atax_skill_executable_spec', 'Read the executable spec of a published canonical skill by slug.', 'atax:read', schema({ slug: text('Skill slug', 120) }, ['slug']), skillExecutableSpec),
  tool('atax_skill_register', 'Register or update a canonical skill with instructions and optional executable assets.', 'atax:write', schema({
    name: text('Skill display name', 200),
    slug: text('Skill slug (lowercase kebab)', 120),
    instructions: text('Full skill instructions', ASSET_BYTES_MAX),
    description: text('Short description', 500),
    version: text('Semantic version', 40),
    source: { type: 'object', description: 'Optional source provenance object' },
    manifest: { type: 'object', description: 'Optional manifest object' },
    assets: { type: 'array', maxItems: 50, items: { type: 'object' }, description: 'Executable/code assets: path, content, asset_type, executable, mode' },
    changelog: text('Changelog entry', 2000),
    metadata: { type: 'object', description: 'Optional metadata object' },
  }, ['name', 'slug', 'instructions']), skillRegister),
  tool('atax_skill_import_github', 'Import a canonical skill from a GitHub repository at an immutable 40-character commit SHA, fetching SKILL.md plus optional asset paths.', 'atax:write', schema({
    repository: text('GitHub owner/name repository', 205),
    revision: text('Immutable 40-character commit SHA', 40),
    name: text('Skill display name', 200),
    slug: text('Skill slug (lowercase kebab)', 120),
    description: text('Short description', 500),
    version: text('Semantic version', 40),
    skill_path: text('Path to the skill instructions file (default SKILL.md)', 500),
    asset_paths: { type: 'array', maxItems: 50, items: { type: 'object' }, description: 'Additional asset specs: path, asset_type, executable, mode' },
    license: text('License identifier', 120),
    manifest: { type: 'object', description: 'Optional manifest object' },
  }, ['repository', 'revision', 'name', 'slug']), skillImportGithub),
];
