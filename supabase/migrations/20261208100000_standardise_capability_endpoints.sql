-- Standardise ATAX Capabilities into Uniform Capability Endpoints
-- 1. Moves all formerly hardcoded platform capabilities into public.capabilities (Supabase ledger).
-- 2. Reorganises capability surfaces (skills, scripts, repos, API, MCP) into uniform capability_endpoints:
--      - Default `definition` endpoint (endpoint_role = 'definition', slug = 'definition'):
--        mandatory SKILL.md (<= 150 words, compressed pseudo-code / caveman style),
--        optional RULES.md (<= 150 words), execution_kind = 'none'.
--      - Action endpoints (endpoint_role = 'action'):
--        mandatory SKILL.md (<= 150 words), optional RULES.md (<= 150 words),
--        optional & mutually exclusive single execution binding:
--          'none' | 'script' | 'repo' | 'api' | 'mcp'.
-- 3. Enforces word limits and strict mutual exclusivity at both table CHECK and RPC layers.

BEGIN;

-- ---------------------------------------------------------------------------
-- 1. Word-count helper (<= 150 words for SKILL.md and RULES.md)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.atax_markdown_word_count_v1(doc_in text)
RETURNS integer
LANGUAGE sql
IMMUTABLE
SET search_path = pg_catalog, public
AS $fn$
  SELECT CASE
    WHEN doc_in IS NULL OR btrim(doc_in) = '' THEN 0
    ELSE cardinality(regexp_split_to_array(btrim(doc_in), '\s+'))
  END;
$fn$;

CREATE OR REPLACE FUNCTION public.atax_capability_compress_skill_md_v1(title_in text, desc_in text)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
SET search_path = pg_catalog, public
AS $fn$
DECLARE
  raw_text text;
  words text[];
BEGIN
  raw_text := '# ' || coalesce(nullif(btrim(title_in), ''), 'capability')
    || E'\nUSE: ' || coalesce(nullif(btrim(regexp_replace(coalesce(desc_in, ''), '\s+', ' ', 'g')), ''), 'Execute capability.');
  words := regexp_split_to_array(btrim(raw_text), '\s+');
  IF cardinality(words) <= 150 THEN
    RETURN raw_text;
  END IF;
  RETURN array_to_string(words[1:150], ' ');
END;
$fn$;

-- ---------------------------------------------------------------------------
-- 2. Evolve public.capability_endpoints to standardized endpoint schema
-- ---------------------------------------------------------------------------
ALTER TABLE public.capability_endpoints
  ADD COLUMN IF NOT EXISTS endpoint_role text NOT NULL DEFAULT 'action',
  ADD COLUMN IF NOT EXISTS skill_md text,
  ADD COLUMN IF NOT EXISTS rules_md text,
  ADD COLUMN IF NOT EXISTS execution_kind text NOT NULL DEFAULT 'none',
  ADD COLUMN IF NOT EXISTS execution_target jsonb NOT NULL DEFAULT '{}'::jsonb;

-- Allow non-API endpoints (definition, skill-only, script, repo, mcp) to omit HTTP method/url_template
ALTER TABLE public.capability_endpoints
  ALTER COLUMN method DROP NOT NULL,
  ALTER COLUMN url_template DROP NOT NULL;

-- Backfill existing HTTP API endpoints cleanly before adding NOT NULL + CHECK constraints
UPDATE public.capability_endpoints
SET
  endpoint_role = coalesce(nullif(btrim(endpoint_role), ''), 'action'),
  execution_kind = CASE
    WHEN nullif(btrim(url_template), '') IS NOT NULL THEN 'api'
    ELSE coalesce(nullif(btrim(execution_kind), ''), 'none')
  END,
  skill_md = CASE
    WHEN skill_md IS NOT NULL AND btrim(skill_md) <> '' AND public.atax_markdown_word_count_v1(skill_md) <= 150
      THEN skill_md
    ELSE public.atax_capability_compress_skill_md_v1(
      name,
      coalesce(nullif(btrim(description), ''), coalesce(method, 'GET') || ' ' || coalesce(url_template, slug))
    )
  END,
  execution_target = CASE
    WHEN nullif(btrim(url_template), '') IS NOT NULL AND (execution_target IS NULL OR execution_target = '{}'::jsonb)
      THEN jsonb_strip_nulls(jsonb_build_object(
        'method', upper(coalesce(nullif(btrim(method), ''), 'GET')),
        'url_template', btrim(url_template),
        'auth_reference', auth_reference,
        'side_effect', side_effect,
        'idempotent', idempotent,
        'mcp_exposed', mcp_exposed,
        'confirmation_required', confirmation_required
      ))
    ELSE coalesce(execution_target, '{}'::jsonb)
  END
WHERE skill_md IS NULL OR btrim(skill_md) = '' OR (nullif(btrim(url_template), '') IS NOT NULL AND execution_kind = 'none');

ALTER TABLE public.capability_endpoints
  ALTER COLUMN skill_md SET NOT NULL;

-- Drop prior constraints if re-running idempotently
ALTER TABLE public.capability_endpoints
  DROP CONSTRAINT IF EXISTS chk_capability_endpoints_role,
  DROP CONSTRAINT IF EXISTS chk_capability_endpoints_skill_md_words,
  DROP CONSTRAINT IF EXISTS chk_capability_endpoints_rules_md_words,
  DROP CONSTRAINT IF EXISTS chk_capability_endpoints_execution_kind,
  DROP CONSTRAINT IF EXISTS chk_capability_endpoints_execution_exclusivity;

ALTER TABLE public.capability_endpoints
  ADD CONSTRAINT chk_capability_endpoints_role
    CHECK (endpoint_role IN ('definition', 'action')),
  ADD CONSTRAINT chk_capability_endpoints_skill_md_words
    CHECK (btrim(skill_md) <> '' AND public.atax_markdown_word_count_v1(skill_md) BETWEEN 1 AND 150),
  ADD CONSTRAINT chk_capability_endpoints_rules_md_words
    CHECK (rules_md IS NULL OR (btrim(rules_md) <> '' AND public.atax_markdown_word_count_v1(rules_md) BETWEEN 1 AND 150)),
  ADD CONSTRAINT chk_capability_endpoints_execution_kind
    CHECK (execution_kind IN ('none', 'script', 'repo', 'api', 'mcp')),
  ADD CONSTRAINT chk_capability_endpoints_execution_exclusivity
    CHECK (
      jsonb_typeof(execution_target) = 'object'
      AND NOT (execution_target ?| ARRAY['scripts','repos','repositories','endpoints','api_calls','mcp_calls','tools','mcp_tools'])
      AND (
        (endpoint_role = 'definition' AND execution_kind = 'none' AND execution_target = '{}'::jsonb)
        OR (
          endpoint_role = 'action'
          AND (
            (execution_kind = 'none' AND execution_target = '{}'::jsonb)
            OR (
              execution_kind = 'api'
              AND (nullif(btrim(url_template), '') IS NOT NULL OR nullif(btrim(execution_target->>'url_template'), '') IS NOT NULL)
              AND NOT (execution_target ?| ARRAY['script_id','repository_id','origin_url','server_uri','tool_name'])
            )
            OR (
              execution_kind = 'mcp'
              AND nullif(btrim(execution_target->>'server_uri'), '') IS NOT NULL
              AND nullif(btrim(execution_target->>'tool_name'), '') IS NOT NULL
              AND NOT (execution_target ?| ARRAY['url_template','method','script_id','repository_id','origin_url'])
            )
            OR (
              execution_kind = 'script'
              AND (nullif(btrim(execution_target->>'entrypoint'), '') IS NOT NULL OR nullif(btrim(execution_target->>'script_id'), '') IS NOT NULL)
              AND NOT (execution_target ?| ARRAY['url_template','method','server_uri','tool_name','repository_id','origin_url'])
            )
            OR (
              execution_kind = 'repo'
              AND (nullif(btrim(execution_target->>'origin_url'), '') IS NOT NULL OR nullif(btrim(execution_target->>'repository_id'), '') IS NOT NULL)
              AND NOT (execution_target ?| ARRAY['url_template','method','server_uri','tool_name','script_id','source_content'])
            )
          )
        )
      )
    );

-- At most one default definition endpoint per capability
CREATE UNIQUE INDEX IF NOT EXISTS idx_capability_endpoints_single_definition
  ON public.capability_endpoints (capability_id)
  WHERE endpoint_role = 'definition';

CREATE INDEX IF NOT EXISTS idx_capability_endpoints_role_kind
  ON public.capability_endpoints (capability_id, endpoint_role, execution_kind);

-- ---------------------------------------------------------------------------
-- 3. Move all formerly hardcoded capabilities into public.capabilities ledger
-- ---------------------------------------------------------------------------
INSERT INTO public.capabilities (slug, name, description, status, metadata)
VALUES
  ('repository', 'Repository', 'Git repo host, branch, file, PR ops across GitHub, GitLab, Azure DevOps, Bitbucket.', 'active', '{"routing_capability":"repository","providers":["github","gitlab","azure_devops","bitbucket"],"source":"supabase_ledger"}'::jsonb),
  ('backup-mirror', 'Backup / Mirror', '1->N repo backup mirror sync and SHA verify across VCS providers.', 'active', '{"routing_capability":"backup_mirror","providers":["github","gitlab","azure_devops","bitbucket"],"source":"supabase_ledger"}'::jsonb),
  ('ci-cd', 'CI / CD', 'Remote build, lint, test pipeline dispatch across CircleCI, GitLab, Azure, Bitbucket, GitHub, Cloud Build.', 'active', '{"routing_capability":"ci_cd","providers":["circleci","gitlab","azure_devops","bitbucket","github","google_cloud"],"source":"supabase_ledger"}'::jsonb),
  ('compute', 'Compute', 'Serverless/edge/job compute execution across Cloudflare, Vercel, Render, Fly.io, Northflank, Railway, GCP.', 'active', '{"routing_capability":"compute","providers":["cloudflare","vercel","render","fly","northflank","railway","google_cloud"],"source":"supabase_ledger"}'::jsonb),
  ('deploy', 'Deploy', 'App and worker preview/prod deploy across Cloudflare, Vercel, Render, Fly.io, Northflank, Railway, Koyeb, GCP.', 'active', '{"routing_capability":"deploy","providers":["cloudflare","vercel","render","fly","northflank","railway","koyeb","google_cloud","github"],"source":"supabase_ledger"}'::jsonb),
  ('functions', 'Functions', 'Edge and serverless function runtime across Cloudflare Workers, Vercel Functions, Supabase Edge, GCP.', 'active', '{"routing_capability":"functions","providers":["cloudflare","vercel","supabase","google_cloud"],"source":"supabase_ledger"}'::jsonb),
  ('containers', 'Containers', 'OCI container build/run across CircleCI, GitLab, Cloudflare, Render, Fly.io, Northflank, Railway, Koyeb, GCP.', 'active', '{"routing_capability":"containers","providers":["circleci","gitlab","cloudflare","render","fly","northflank","railway","koyeb","google_cloud"],"source":"supabase_ledger"}'::jsonb),
  ('vm', 'Virtual Machines', 'Ephemeral microVM execution across Fly.io Firecracker and Koyeb.', 'active', '{"routing_capability":"vm","providers":["fly","koyeb"],"source":"supabase_ledger"}'::jsonb),
  ('cloud-shell', 'Cloud Shell', 'Interactive remote Linux shell workspace via Google Cloud Shell (50h/wk).', 'active', '{"routing_capability":"cloud_shell","providers":["google_cloud"],"source":"supabase_ledger"}'::jsonb),
  ('storage', 'Storage', 'Database and object storage across Supabase, Neon, Cloudflare R2/KV/D1, GCP, GitHub, GitLab, Render, Fly.', 'active', '{"routing_capability":"storage","providers":["supabase","neon","cloudflare","google_cloud","github","gitlab","render","fly","northflank","railway","bitbucket"],"source":"supabase_ledger"}'::jsonb),
  ('artifacts-packages', 'Artifacts / Packages', 'Build artifacts and package registry across GitHub, GitLab, CircleCI, Azure DevOps, Bitbucket.', 'active', '{"routing_capability":"artifacts_packages","providers":["github","gitlab","circleci","azure_devops","bitbucket"],"source":"supabase_ledger"}'::jsonb),
  ('usage', 'Usage Telemetry', 'Live quota, credits, rate-limit, and usage telemetry across configured providers.', 'active', '{"routing_capability":"usage","providers":["cloudflare","supabase","neon","github","gitlab","circleci","render","fly","google","groq","cerebras","openrouter","huggingface"],"source":"supabase_ledger"}'::jsonb),
  ('inference', 'AI Inference', 'Quota-rotated LLM inference across Google AI Studio, Groq, Cerebras, OpenRouter, Hugging Face, Together, NVIDIA.', 'active', '{"routing_capability":"inference","providers":["google","groq","cerebras","together","nvidia","openrouter","huggingface","anthropic","openai"],"source":"supabase_ledger"}'::jsonb),
  ('email', 'Email / Messaging', 'Mailbox read, search, draft, send, label ops via connected Google Gmail accounts.', 'active', '{"routing_capability":"email","providers":["gmail"],"source":"supabase_ledger"}'::jsonb),
  ('fmrl-cloud-dev', 'FMRL Cloud Dev', 'Zero-local-machine multi-cloud dev: CI/Test, preview deploy, DB branch, cloud shell/browser debug, AI repair.', 'active', '{"routing_capability":"ci_cd","providers":["circleci","gitlab","azure_devops","bitbucket","github","cloudflare","vercel","google_cloud","fly","render"],"source":"supabase_ledger"}'::jsonb)
ON CONFLICT (slug) DO UPDATE
SET
  metadata = coalesce(public.capabilities.metadata, '{}'::jsonb) || EXCLUDED.metadata,
  updated_at = now();

-- ---------------------------------------------------------------------------
-- 4. Seed default `definition` endpoint for EVERY capability in ledger
-- ---------------------------------------------------------------------------
INSERT INTO public.capability_endpoints (
  capability_id,
  slug,
  name,
  description,
  endpoint_role,
  skill_md,
  rules_md,
  execution_kind,
  execution_target,
  side_effect,
  idempotent,
  mcp_exposed,
  confirmation_required,
  metadata
)
SELECT
  c.id,
  'definition',
  c.name || ' Definition',
  left(coalesce(nullif(btrim(c.description), ''), c.name), 240),
  'definition',
  public.atax_capability_compress_skill_md_v1(c.name, c.description),
  NULL,
  'none',
  '{}'::jsonb,
  'read',
  true,
  false,
  false,
  jsonb_build_object('standard', 'atax_capability_endpoint_v2', 'default_definition', true)
FROM public.capabilities c
WHERE NOT EXISTS (
  SELECT 1
  FROM public.capability_endpoints e
  WHERE e.capability_id = c.id AND e.endpoint_role = 'definition'
)
ON CONFLICT (capability_id, slug) DO NOTHING;

-- ---------------------------------------------------------------------------
-- 5. Reorganise existing scripts, repos, MCP servers/tools, and skills into
--    standardized capability_endpoints (idempotent; preserves existing rows)
-- ---------------------------------------------------------------------------
-- 5a. Scripts -> action endpoint with execution_kind = 'script'
INSERT INTO public.capability_endpoints (
  capability_id, slug, name, description, endpoint_role, skill_md, rules_md,
  execution_kind, execution_target, input_schema, output_schema,
  side_effect, idempotent, mcp_exposed, confirmation_required, metadata
)
SELECT
  s.capability_id,
  'script-' || s.slug,
  s.name,
  coalesce(s.description, ''),
  'action',
  public.atax_capability_compress_skill_md_v1(
    s.name,
    'RUN script ' || coalesce(s.entrypoint, s.slug) || ' (' || s.language || '). ' || coalesce(s.description, '')
  ),
  NULL,
  'script',
  jsonb_strip_nulls(jsonb_build_object(
    'script_id', s.id,
    'slug', s.slug,
    'language', s.language,
    'runtime', s.runtime,
    'entrypoint', coalesce(s.entrypoint, s.source_ref),
    'source_ref', s.source_ref,
    'target_environment_ids', s.target_environment_ids
  )),
  coalesce(s.input_schema, '{}'::jsonb),
  coalesce(s.output_schema, '{}'::jsonb),
  'write',
  false,
  false,
  false,
  jsonb_build_object('migrated_from', 'capability_scripts', 'script_id', s.id)
FROM public.capability_scripts s
ON CONFLICT (capability_id, slug) DO NOTHING;

-- 5b. Repositories -> action endpoint with execution_kind = 'repo'
INSERT INTO public.capability_endpoints (
  capability_id, slug, name, description, endpoint_role, skill_md, rules_md,
  execution_kind, execution_target,
  side_effect, idempotent, mcp_exposed, confirmation_required, metadata
)
SELECT
  r.capability_id,
  'repo-' || r.slug,
  r.name,
  'Repo ' || r.origin_url,
  'action',
  public.atax_capability_compress_skill_md_v1(
    r.name,
    'RUN repo ' || r.origin_url || ' branch=' || coalesce(r.branch, 'main')
  ),
  NULL,
  'repo',
  jsonb_strip_nulls(jsonb_build_object(
    'repository_id', r.id,
    'slug', r.slug,
    'origin_url', r.origin_url,
    'branch', coalesce(r.branch, 'main'),
    'revision', r.canonical_revision,
    'target_environment_ids', r.target_environment_ids
  )),
  'write',
  false,
  false,
  false,
  jsonb_build_object('migrated_from', 'capability_repositories', 'repository_id', r.id)
FROM public.capability_repositories r
ON CONFLICT (capability_id, slug) DO NOTHING;

-- 5c. External MCP server tools -> 1 action endpoint per single MCP tool call (execution_kind = 'mcp')
INSERT INTO public.capability_endpoints (
  capability_id, slug, name, description, endpoint_role, skill_md, rules_md,
  execution_kind, execution_target, input_schema, output_schema, auth_reference,
  side_effect, idempotent, mcp_exposed, confirmation_required, metadata
)
SELECT
  srv.capability_id,
  left('mcp-' || srv.slug || '-' || regexp_replace(lower(t.name), '[^a-z0-9]+', '-', 'g'), 120),
  srv.name || ': ' || t.name,
  coalesce(t.description, ''),
  'action',
  public.atax_capability_compress_skill_md_v1(
    t.name,
    'CALL MCP ' || srv.server_uri || ' tool=' || t.name || '. ' || coalesce(t.description, '')
  ),
  NULL,
  'mcp',
  jsonb_strip_nulls(jsonb_build_object(
    'server_id', srv.id,
    'server_slug', srv.slug,
    'server_uri', srv.server_uri,
    'transport', srv.transport,
    'tool_name', t.name,
    'auth_reference', srv.auth_reference
  )),
  coalesce(t.input_schema, '{}'::jsonb),
  coalesce(t.output_schema, '{}'::jsonb),
  srv.auth_reference,
  'write',
  false,
  false,
  false,
  jsonb_build_object('migrated_from', 'capability_mcp_tools', 'server_id', srv.id)
FROM public.capability_mcp_tools t
JOIN public.capability_mcp_servers srv ON srv.id = t.server_id
ON CONFLICT (capability_id, slug) DO NOTHING;

-- 5d. Attached skills -> action endpoint with execution_kind = 'none'
INSERT INTO public.capability_endpoints (
  capability_id, slug, name, description, endpoint_role, skill_md, rules_md,
  execution_kind, execution_target,
  side_effect, idempotent, mcp_exposed, confirmation_required, metadata
)
SELECT
  cs.capability_id,
  left('skill-' || sk.slug, 120),
  sk.name,
  coalesce(sk.description, ''),
  'action',
  public.atax_capability_compress_skill_md_v1(sk.name, coalesce(sk.description, sk.name)),
  NULL,
  'none',
  '{}'::jsonb,
  'read',
  true,
  false,
  false,
  jsonb_build_object('migrated_from', 'capability_skills', 'skill_id', sk.id, 'skill_slug', sk.slug)
FROM public.capability_skills cs
JOIN public.skills sk ON sk.id = cs.skill_id
ON CONFLICT (capability_id, slug) DO NOTHING;

-- ---------------------------------------------------------------------------
-- 6. Update Capability RPCs to enforce standardized endpoint contract
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.atax_mcp_capability_create_v1(payload jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $fn$
DECLARE
  cap_slug text := lower(btrim(coalesce(payload->>'slug', '')));
  cap_name text := btrim(coalesce(payload->>'name', ''));
  cap_desc text := coalesce(payload->>'description', '');
  cap_status text := coalesce(nullif(btrim(payload->>'status'), ''), 'active');
  cap_meta jsonb := coalesce(payload->'metadata', '{}'::jsonb);
  def_skill_md text := nullif(btrim(coalesce(payload->>'definition_skill_md', '')), '');
  def_rules_md text := nullif(btrim(coalesce(payload->>'definition_rules_md', '')), '');
  created_row public.capabilities%ROWTYPE;
  def_row public.capability_endpoints%ROWTYPE;
BEGIN
  IF cap_slug !~ '^[a-z0-9]+(?:-[a-z0-9]+)*$' OR length(cap_slug) > 120 THEN
    RAISE EXCEPTION 'Invalid capability slug';
  END IF;
  IF length(cap_name) NOT BETWEEN 1 AND 200 THEN
    RAISE EXCEPTION 'Invalid capability name';
  END IF;
  IF length(cap_desc) > 4000 THEN
    RAISE EXCEPTION 'Capability description too long';
  END IF;
  IF cap_status NOT IN ('active', 'disabled', 'deprecated') THEN
    RAISE EXCEPTION 'Invalid capability status';
  END IF;
  IF jsonb_typeof(cap_meta) <> 'object' THEN
    RAISE EXCEPTION 'Capability metadata must be an object';
  END IF;
  PERFORM public.atax_capability_assert_no_secrets_v1(cap_meta);

  IF def_skill_md IS NULL THEN
    def_skill_md := public.atax_capability_compress_skill_md_v1(cap_name, cap_desc);
  END IF;
  IF public.atax_markdown_word_count_v1(def_skill_md) NOT BETWEEN 1 AND 150 THEN
    RAISE EXCEPTION 'definition_skill_md must be 1..150 words';
  END IF;
  IF def_rules_md IS NOT NULL AND public.atax_markdown_word_count_v1(def_rules_md) NOT BETWEEN 1 AND 150 THEN
    RAISE EXCEPTION 'definition_rules_md must be 1..150 words';
  END IF;

  INSERT INTO public.capabilities (slug, name, description, status, metadata)
  VALUES (cap_slug, cap_name, cap_desc, cap_status, cap_meta)
  RETURNING * INTO created_row;

  INSERT INTO public.capability_endpoints (
    capability_id, slug, name, description, endpoint_role,
    skill_md, rules_md, execution_kind, execution_target,
    side_effect, idempotent, mcp_exposed, confirmation_required, metadata
  )
  VALUES (
    created_row.id, 'definition', cap_name || ' Definition', left(cap_desc, 240), 'definition',
    def_skill_md, def_rules_md, 'none', '{}'::jsonb,
    'read', true, false, false, jsonb_build_object('standard', 'atax_capability_endpoint_v2', 'default_definition', true)
  )
  RETURNING * INTO def_row;

  RETURN jsonb_build_object(
    'status', 'ok',
    'capability', to_jsonb(created_row),
    'definition_endpoint', to_jsonb(def_row)
  );
END;
$fn$;

CREATE OR REPLACE FUNCTION public.atax_mcp_capability_endpoint_upsert_v1(
  capability_in text,
  payload jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $fn$
DECLARE
  cap_id uuid := public.atax_capability_find_id_v1(capability_in);
  ep_role text := lower(btrim(coalesce(nullif(payload->>'endpoint_role', ''), 'action')));
  ep_slug text;
  ep_name text := btrim(coalesce(payload->>'name', ''));
  ep_desc text := coalesce(payload->>'description', '');
  ep_skill_md text := btrim(coalesce(payload->>'skill_md', ''));
  ep_rules_md text := nullif(btrim(coalesce(payload->>'rules_md', '')), '');
  ep_exec_kind text := lower(btrim(coalesce(
    nullif(payload->>'execution_kind', ''),
    CASE WHEN nullif(btrim(coalesce(payload->>'url_template', '')), '') IS NOT NULL THEN 'api' ELSE 'none' END
  )));
  ep_exec_target jsonb := coalesce(payload->'execution_target', '{}'::jsonb);
  ep_method text := nullif(upper(btrim(coalesce(payload->>'method', ep_exec_target->>'method', ''))), '');
  ep_url text := nullif(btrim(coalesce(payload->>'url_template', ep_exec_target->>'url_template', '')), '');
  ep_auth_ref text := nullif(btrim(coalesce(payload->>'auth_reference', ep_exec_target->>'auth_reference', '')), '');
  ep_side_effect text := lower(btrim(coalesce(nullif(payload->>'side_effect', ''), ep_exec_target->>'side_effect', 'read')));
  ep_idempotent boolean := coalesce((payload->>'idempotent')::boolean, false);
  ep_mcp_exposed boolean := coalesce((payload->>'mcp_exposed')::boolean, false);
  ep_confirm boolean := coalesce((payload->>'confirmation_required')::boolean, false);
  ep_input_schema jsonb := coalesce(payload->'input_schema', '{}'::jsonb);
  ep_output_schema jsonb := coalesce(payload->'output_schema', '{}'::jsonb);
  ep_meta jsonb := coalesce(payload->'metadata', '{}'::jsonb);
  saved_row public.capability_endpoints%ROWTYPE;
BEGIN
  IF cap_id IS NULL THEN
    RETURN jsonb_build_object('status', 'not_found', 'code', 'CAPABILITY_NOT_FOUND');
  END IF;

  IF ep_role NOT IN ('definition', 'action') THEN
    RAISE EXCEPTION 'Invalid endpoint_role: must be definition or action';
  END IF;

  ep_slug := CASE
    WHEN ep_role = 'definition' THEN 'definition'
    ELSE lower(btrim(coalesce(payload->>'slug', '')))
  END;

  IF ep_slug !~ '^[a-z0-9]+(?:-[a-z0-9]+)*$' OR length(ep_slug) > 120 THEN
    RAISE EXCEPTION 'Invalid endpoint slug';
  END IF;
  IF length(ep_name) NOT BETWEEN 1 AND 200 THEN
    RAISE EXCEPTION 'Invalid endpoint name';
  END IF;

  IF public.atax_markdown_word_count_v1(ep_skill_md) NOT BETWEEN 1 AND 150 THEN
    RAISE EXCEPTION 'skill_md is mandatory and must be 1..150 words';
  END IF;
  IF ep_rules_md IS NOT NULL AND public.atax_markdown_word_count_v1(ep_rules_md) NOT BETWEEN 1 AND 150 THEN
    RAISE EXCEPTION 'rules_md must be 1..150 words when provided';
  END IF;

  IF ep_exec_kind NOT IN ('none', 'script', 'repo', 'api', 'mcp') THEN
    RAISE EXCEPTION 'Invalid execution_kind: must be none, script, repo, api, or mcp';
  END IF;
  IF ep_role = 'definition' AND ep_exec_kind <> 'none' THEN
    RAISE EXCEPTION 'Definition endpoint cannot bind script, repo, api, or mcp execution';
  END IF;
  IF jsonb_typeof(ep_exec_target) <> 'object' THEN
    RAISE EXCEPTION 'execution_target must be a JSON object';
  END IF;

  PERFORM public.atax_capability_assert_no_secrets_v1(ep_exec_target);
  PERFORM public.atax_capability_assert_no_secrets_v1(ep_meta);
  PERFORM public.atax_capability_assert_safe_auth_ref_v1(ep_auth_ref);

  IF ep_exec_kind = 'api' THEN
    ep_method := coalesce(ep_method, 'GET');
    IF ep_method NOT IN ('GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS') THEN
      RAISE EXCEPTION 'Invalid HTTP method';
    END IF;
    PERFORM public.atax_capability_assert_safe_uri_v1(ep_url);
    IF ep_side_effect = 'read' AND ep_method NOT IN ('GET', 'HEAD', 'OPTIONS') THEN
      RAISE EXCEPTION 'Read API endpoints must use GET, HEAD, or OPTIONS';
    END IF;
    IF ep_side_effect = 'destructive' THEN
      ep_confirm := true;
    END IF;
    ep_exec_target := ep_exec_target || jsonb_strip_nulls(jsonb_build_object(
      'method', ep_method,
      'url_template', ep_url,
      'auth_reference', ep_auth_ref,
      'side_effect', ep_side_effect,
      'idempotent', ep_idempotent,
      'mcp_exposed', ep_mcp_exposed,
      'confirmation_required', ep_confirm
    ));
  ELSIF ep_exec_kind = 'mcp' THEN
    PERFORM public.atax_capability_assert_safe_uri_v1(ep_exec_target->>'server_uri');
    IF nullif(btrim(coalesce(ep_exec_target->>'tool_name', '')), '') IS NULL THEN
      RAISE EXCEPTION 'MCP endpoint execution_target requires tool_name';
    END IF;
    ep_method := NULL;
    ep_url := NULL;
  ELSIF ep_exec_kind = 'none' THEN
    ep_exec_target := '{}'::jsonb;
    ep_method := NULL;
    ep_url := NULL;
  ELSE
    ep_method := NULL;
    ep_url := NULL;
  END IF;

  INSERT INTO public.capability_endpoints (
    capability_id, slug, name, description, endpoint_role,
    skill_md, rules_md, execution_kind, execution_target,
    method, url_template, input_schema, output_schema, auth_reference,
    side_effect, idempotent, mcp_exposed, confirmation_required, metadata
  )
  VALUES (
    cap_id, ep_slug, ep_name, ep_desc, ep_role,
    ep_skill_md, ep_rules_md, ep_exec_kind, ep_exec_target,
    ep_method, ep_url, ep_input_schema, ep_output_schema, ep_auth_ref,
    ep_side_effect, ep_idempotent, ep_mcp_exposed, ep_confirm, ep_meta
  )
  ON CONFLICT (capability_id, slug) DO UPDATE
  SET
    name = EXCLUDED.name,
    description = EXCLUDED.description,
    endpoint_role = EXCLUDED.endpoint_role,
    skill_md = EXCLUDED.skill_md,
    rules_md = EXCLUDED.rules_md,
    execution_kind = EXCLUDED.execution_kind,
    execution_target = EXCLUDED.execution_target,
    method = EXCLUDED.method,
    url_template = EXCLUDED.url_template,
    input_schema = EXCLUDED.input_schema,
    output_schema = EXCLUDED.output_schema,
    auth_reference = EXCLUDED.auth_reference,
    side_effect = EXCLUDED.side_effect,
    idempotent = EXCLUDED.idempotent,
    mcp_exposed = EXCLUDED.mcp_exposed,
    confirmation_required = EXCLUDED.confirmation_required,
    metadata = EXCLUDED.metadata
  RETURNING * INTO saved_row;

  RETURN jsonb_build_object('status', 'ok', 'endpoint', to_jsonb(saved_row));
END;
$fn$;

CREATE OR REPLACE FUNCTION public.atax_mcp_capability_get_v1(slug_or_id_in text)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $fn$
DECLARE
  cap_id uuid := public.atax_capability_find_id_v1(slug_or_id_in);
  cap_row public.capabilities%ROWTYPE;
  def_row jsonb;
BEGIN
  IF cap_id IS NULL THEN
    RETURN jsonb_build_object('status', 'not_found', 'code', 'CAPABILITY_NOT_FOUND');
  END IF;
  SELECT * INTO cap_row FROM public.capabilities WHERE id = cap_id;
  SELECT to_jsonb(e) INTO def_row
  FROM public.capability_endpoints e
  WHERE e.capability_id = cap_id AND e.endpoint_role = 'definition'
  LIMIT 1;

  RETURN jsonb_build_object(
    'status', 'ok',
    'capability', to_jsonb(cap_row),
    'definition_endpoint', def_row,
    'counts', jsonb_build_object(
      'endpoints', (SELECT count(*) FROM public.capability_endpoints WHERE capability_id = cap_id),
      'definition', (SELECT count(*) FROM public.capability_endpoints WHERE capability_id = cap_id AND endpoint_role = 'definition'),
      'action', (SELECT count(*) FROM public.capability_endpoints WHERE capability_id = cap_id AND endpoint_role = 'action'),
      'none', (SELECT count(*) FROM public.capability_endpoints WHERE capability_id = cap_id AND execution_kind = 'none'),
      'script', (SELECT count(*) FROM public.capability_endpoints WHERE capability_id = cap_id AND execution_kind = 'script'),
      'repo', (SELECT count(*) FROM public.capability_endpoints WHERE capability_id = cap_id AND execution_kind = 'repo'),
      'api', (SELECT count(*) FROM public.capability_endpoints WHERE capability_id = cap_id AND execution_kind = 'api'),
      'mcp', (SELECT count(*) FROM public.capability_endpoints WHERE capability_id = cap_id AND execution_kind = 'mcp')
    )
  );
END;
$fn$;

REVOKE ALL ON FUNCTION public.atax_markdown_word_count_v1(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.atax_markdown_word_count_v1(text) TO service_role;

REVOKE ALL ON FUNCTION public.atax_capability_compress_skill_md_v1(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.atax_capability_compress_skill_md_v1(text, text) TO service_role;

REVOKE ALL ON FUNCTION public.atax_mcp_capability_create_v1(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.atax_mcp_capability_create_v1(jsonb) TO service_role;

REVOKE ALL ON FUNCTION public.atax_mcp_capability_endpoint_upsert_v1(text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.atax_mcp_capability_endpoint_upsert_v1(text, jsonb) TO service_role;

REVOKE ALL ON FUNCTION public.atax_mcp_capability_get_v1(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.atax_mcp_capability_get_v1(text) TO service_role;

COMMIT;
