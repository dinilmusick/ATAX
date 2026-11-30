-- Additive Supabase schema for ATAX Capability -> Service -> Account & Code -> TargetEnvironment ontology.
-- Preserves all existing tables, account IDs, aliases, credentials, ownership, and security contracts.

CREATE TABLE IF NOT EXISTS public.capability_services (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  capability_id uuid REFERENCES public.capabilities(id) ON DELETE CASCADE,
  slug text NOT NULL,
  name text NOT NULL,
  description text NOT NULL DEFAULT '',
  service_type text NOT NULL CHECK (service_type IN ('api', 'mcp')),
  provider_id text,
  transport text,
  base_url text,
  supported_features jsonb NOT NULL DEFAULT '[]'::jsonb,
  operations jsonb NOT NULL DEFAULT '[]'::jsonb,
  environment_ids jsonb NOT NULL DEFAULT '[]'::jsonb,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled', 'deprecated')),
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (capability_id, slug)
);

CREATE TABLE IF NOT EXISTS public.service_account_links (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  service_id uuid NOT NULL REFERENCES public.capability_services(id) ON DELETE CASCADE,
  owner_subject text NOT NULL,
  provider_id text NOT NULL,
  account_alias text NOT NULL,
  account_id text,
  auth_reference text,
  priority integer NOT NULL DEFAULT 0,
  enabled boolean NOT NULL DEFAULT true,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (service_id, owner_subject, provider_id, account_alias)
);

CREATE TABLE IF NOT EXISTS public.target_environments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug text NOT NULL UNIQUE,
  name text NOT NULL,
  runtime text,
  runtime_version text,
  operating_system text,
  architecture text,
  cpu numeric,
  memory_mb integer,
  disk_mb integer,
  network text DEFAULT 'outbound',
  persistence_required boolean NOT NULL DEFAULT false,
  timeout_seconds integer,
  requirements jsonb NOT NULL DEFAULT '[]'::jsonb,
  service_ids jsonb NOT NULL DEFAULT '[]'::jsonb,
  provider_id text,
  environment_kind text NOT NULL DEFAULT 'compute',
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.capability_scripts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  capability_id uuid NOT NULL REFERENCES public.capabilities(id) ON DELETE CASCADE,
  slug text NOT NULL,
  name text NOT NULL,
  description text NOT NULL DEFAULT '',
  language text NOT NULL,
  runtime text,
  runtime_version text,
  entrypoint text,
  source_ref text NOT NULL,
  source_content text,
  source_sha256 text,
  dependencies jsonb NOT NULL DEFAULT '[]'::jsonb,
  environment_requirements jsonb NOT NULL DEFAULT '{}'::jsonb,
  target_environment_ids jsonb NOT NULL DEFAULT '[]'::jsonb,
  execution_constraints jsonb NOT NULL DEFAULT '{}'::jsonb,
  input_schema jsonb NOT NULL DEFAULT '{}'::jsonb,
  output_schema jsonb NOT NULL DEFAULT '{}'::jsonb,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (capability_id, slug)
);

CREATE TABLE IF NOT EXISTS public.capability_repositories (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  capability_id uuid NOT NULL REFERENCES public.capabilities(id) ON DELETE CASCADE,
  slug text NOT NULL,
  name text NOT NULL,
  origin_url text NOT NULL,
  provider_id text,
  account_alias text,
  account_id text,
  branch text DEFAULT 'main',
  canonical_revision text,
  branch_policy text DEFAULT 'default',
  source_asset_ref text NOT NULL,
  source_asset_sha256 text,
  source_asset_bytes bigint NOT NULL DEFAULT 0,
  sync_status text NOT NULL DEFAULT 'pending',
  last_synced_at timestamptz,
  sync_metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  target_environment_ids jsonb NOT NULL DEFAULT '[]'::jsonb,
  execution_requirements jsonb NOT NULL DEFAULT '{}'::jsonb,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (capability_id, slug)
);

CREATE TABLE IF NOT EXISTS public.repository_source_assets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  repository_id uuid NOT NULL REFERENCES public.capability_repositories(id) ON DELETE CASCADE,
  asset_ref text NOT NULL UNIQUE,
  revision text,
  storage_backend text NOT NULL DEFAULT 'supabase_inline',
  content_sha256 text NOT NULL,
  size_bytes bigint NOT NULL DEFAULT 0,
  files_manifest jsonb NOT NULL DEFAULT '[]'::jsonb,
  archive_payload text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.repository_operations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  repository_id uuid NOT NULL REFERENCES public.capability_repositories(id) ON DELETE CASCADE,
  slug text NOT NULL,
  name text NOT NULL,
  description text NOT NULL DEFAULT '',
  entrypoint text NOT NULL,
  language text,
  runtime text,
  input_schema jsonb NOT NULL DEFAULT '{}'::jsonb,
  output_schema jsonb NOT NULL DEFAULT '{}'::jsonb,
  target_environment_ids jsonb NOT NULL DEFAULT '[]'::jsonb,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (repository_id, slug)
);

CREATE TABLE IF NOT EXISTS public.capability_workflows (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug text NOT NULL UNIQUE,
  name text NOT NULL,
  description text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'active', 'archived')),
  steps jsonb NOT NULL DEFAULT '[]'::jsonb,
  edges jsonb NOT NULL DEFAULT '[]'::jsonb,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.code_execution_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_subject text NOT NULL,
  capability_id uuid REFERENCES public.capabilities(id) ON DELETE SET NULL,
  code_kind text NOT NULL CHECK (code_kind IN ('script', 'repository')),
  code_id text NOT NULL,
  operation_slug text,
  target_environment_id text,
  service_id text,
  provider_id text,
  account_alias text,
  fallback_used boolean NOT NULL DEFAULT false,
  fallback_chain jsonb NOT NULL DEFAULT '[]'::jsonb,
  status text NOT NULL DEFAULT 'planned',
  weight numeric,
  estimated_usage jsonb NOT NULL DEFAULT '{}'::jsonb,
  actual_usage jsonb NOT NULL DEFAULT '{}'::jsonb,
  evidence jsonb NOT NULL DEFAULT '{}'::jsonb,
  error_message text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_capability_services_cap ON public.capability_services(capability_id);
CREATE INDEX IF NOT EXISTS idx_capability_services_type ON public.capability_services(service_type);
CREATE INDEX IF NOT EXISTS idx_service_account_links_service ON public.service_account_links(service_id);
CREATE INDEX IF NOT EXISTS idx_service_account_links_owner ON public.service_account_links(owner_subject, provider_id, account_alias);
CREATE INDEX IF NOT EXISTS idx_capability_scripts_cap ON public.capability_scripts(capability_id);
CREATE INDEX IF NOT EXISTS idx_capability_repositories_cap ON public.capability_repositories(capability_id);
CREATE INDEX IF NOT EXISTS idx_repository_operations_repo ON public.repository_operations(repository_id);
CREATE INDEX IF NOT EXISTS idx_code_execution_records_owner ON public.code_execution_records(owner_subject, created_at DESC);

ALTER TABLE public.capability_services ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.service_account_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.target_environments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.capability_scripts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.capability_repositories ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.repository_source_assets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.repository_operations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.capability_workflows ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.code_execution_records ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION public.atax_mcp_capability_service_upsert_v1(
  capability_in text,
  payload jsonb
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_cap_id uuid;
  v_row public.capability_services%ROWTYPE;
BEGIN
  SELECT id INTO v_cap_id
  FROM public.capabilities
  WHERE slug = capability_in OR id::text = capability_in
  LIMIT 1;

  IF v_cap_id IS NULL THEN
    RAISE EXCEPTION 'Capability not found: %', capability_in;
  END IF;

  INSERT INTO public.capability_services (
    capability_id, slug, name, description, service_type, provider_id, transport,
    base_url, supported_features, operations, environment_ids, status, metadata
  ) VALUES (
    v_cap_id,
    payload->>'slug',
    COALESCE(NULLIF(payload->>'name', ''), payload->>'slug'),
    COALESCE(payload->>'description', ''),
    COALESCE(NULLIF(payload->>'service_type', ''), 'api'),
    payload->>'provider_id',
    payload->>'transport',
    payload->>'base_url',
    COALESCE(payload->'supported_features', '[]'::jsonb),
    COALESCE(payload->'operations', '[]'::jsonb),
    COALESCE(payload->'environment_ids', '[]'::jsonb),
    COALESCE(NULLIF(payload->>'status', ''), 'active'),
    COALESCE(payload->'metadata', '{}'::jsonb)
  )
  ON CONFLICT (capability_id, slug) DO UPDATE SET
    name = EXCLUDED.name,
    description = EXCLUDED.description,
    service_type = EXCLUDED.service_type,
    provider_id = EXCLUDED.provider_id,
    transport = EXCLUDED.transport,
    base_url = EXCLUDED.base_url,
    supported_features = EXCLUDED.supported_features,
    operations = EXCLUDED.operations,
    environment_ids = EXCLUDED.environment_ids,
    status = EXCLUDED.status,
    metadata = EXCLUDED.metadata,
    updated_at = now()
  RETURNING * INTO v_row;

  RETURN to_jsonb(v_row);
END;
$$;

CREATE OR REPLACE FUNCTION public.atax_mcp_capability_services_list_v1(
  capability_in text DEFAULT NULL
) RETURNS jsonb
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE(jsonb_agg(to_jsonb(s) ORDER BY s.name ASC), '[]'::jsonb)
  FROM public.capability_services s
  LEFT JOIN public.capabilities c ON c.id = s.capability_id
  WHERE capability_in IS NULL OR c.slug = capability_in OR c.id::text = capability_in;
$$;

CREATE OR REPLACE FUNCTION public.atax_mcp_service_account_link_v1(
  owner_subject_in text,
  service_id_in uuid,
  provider_id_in text,
  account_alias_in text,
  account_id_in text DEFAULT NULL,
  auth_reference_in text DEFAULT NULL,
  priority_in integer DEFAULT 0,
  enabled_in boolean DEFAULT true,
  metadata_in jsonb DEFAULT '{}'::jsonb
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_row public.service_account_links%ROWTYPE;
BEGIN
  INSERT INTO public.service_account_links (
    service_id, owner_subject, provider_id, account_alias, account_id, auth_reference, priority, enabled, metadata
  ) VALUES (
    service_id_in, owner_subject_in, provider_id_in, upper(account_alias_in), account_id_in, auth_reference_in,
    COALESCE(priority_in, 0), COALESCE(enabled_in, true), COALESCE(metadata_in, '{}'::jsonb)
  )
  ON CONFLICT (service_id, owner_subject, provider_id, account_alias) DO UPDATE SET
    account_id = EXCLUDED.account_id,
    auth_reference = EXCLUDED.auth_reference,
    priority = EXCLUDED.priority,
    enabled = EXCLUDED.enabled,
    metadata = EXCLUDED.metadata,
    updated_at = now()
  RETURNING * INTO v_row;

  RETURN to_jsonb(v_row);
END;
$$;

CREATE OR REPLACE FUNCTION public.atax_mcp_capability_script_upsert_v1(
  capability_in text,
  payload jsonb
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_cap_id uuid;
  v_row public.capability_scripts%ROWTYPE;
BEGIN
  SELECT id INTO v_cap_id
  FROM public.capabilities
  WHERE slug = capability_in OR id::text = capability_in
  LIMIT 1;

  IF v_cap_id IS NULL THEN
    RAISE EXCEPTION 'Capability not found: %', capability_in;
  END IF;

  INSERT INTO public.capability_scripts (
    capability_id, slug, name, description, language, runtime, runtime_version,
    entrypoint, source_ref, source_content, source_sha256, dependencies,
    environment_requirements, target_environment_ids, execution_constraints,
    input_schema, output_schema, metadata
  ) VALUES (
    v_cap_id,
    payload->>'slug',
    COALESCE(NULLIF(payload->>'name', ''), payload->>'slug'),
    COALESCE(payload->>'description', ''),
    COALESCE(NULLIF(payload->>'language', ''), 'typescript'),
    payload->>'runtime',
    payload->>'runtime_version',
    payload->>'entrypoint',
    COALESCE(NULLIF(payload->>'source_ref', ''), 'inline://' || (payload->>'slug')),
    payload->>'source_content',
    payload->>'source_sha256',
    COALESCE(payload->'dependencies', '[]'::jsonb),
    COALESCE(payload->'environment_requirements', '{}'::jsonb),
    COALESCE(payload->'target_environment_ids', '[]'::jsonb),
    COALESCE(payload->'execution_constraints', '{}'::jsonb),
    COALESCE(payload->'input_schema', '{}'::jsonb),
    COALESCE(payload->'output_schema', '{}'::jsonb),
    COALESCE(payload->'metadata', '{}'::jsonb)
  )
  ON CONFLICT (capability_id, slug) DO UPDATE SET
    name = EXCLUDED.name,
    description = EXCLUDED.description,
    language = EXCLUDED.language,
    runtime = EXCLUDED.runtime,
    runtime_version = EXCLUDED.runtime_version,
    entrypoint = EXCLUDED.entrypoint,
    source_ref = EXCLUDED.source_ref,
    source_content = EXCLUDED.source_content,
    source_sha256 = EXCLUDED.source_sha256,
    dependencies = EXCLUDED.dependencies,
    environment_requirements = EXCLUDED.environment_requirements,
    target_environment_ids = EXCLUDED.target_environment_ids,
    execution_constraints = EXCLUDED.execution_constraints,
    input_schema = EXCLUDED.input_schema,
    output_schema = EXCLUDED.output_schema,
    metadata = EXCLUDED.metadata,
    updated_at = now()
  RETURNING * INTO v_row;

  RETURN to_jsonb(v_row);
END;
$$;

CREATE OR REPLACE FUNCTION public.atax_mcp_capability_repository_upsert_v1(
  capability_in text,
  payload jsonb
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_cap_id uuid;
  v_row public.capability_repositories%ROWTYPE;
BEGIN
  SELECT id INTO v_cap_id
  FROM public.capabilities
  WHERE slug = capability_in OR id::text = capability_in
  LIMIT 1;

  IF v_cap_id IS NULL THEN
    RAISE EXCEPTION 'Capability not found: %', capability_in;
  END IF;

  INSERT INTO public.capability_repositories (
    capability_id, slug, name, origin_url, provider_id, account_alias, account_id,
    branch, canonical_revision, branch_policy, source_asset_ref, source_asset_sha256,
    source_asset_bytes, sync_status, last_synced_at, sync_metadata,
    target_environment_ids, execution_requirements, metadata
  ) VALUES (
    v_cap_id,
    payload->>'slug',
    COALESCE(NULLIF(payload->>'name', ''), payload->>'slug'),
    COALESCE(NULLIF(payload->>'origin_url', ''), ''),
    payload->>'provider_id',
    payload->>'account_alias',
    payload->>'account_id',
    COALESCE(NULLIF(payload->>'branch', ''), 'main'),
    payload->>'canonical_revision',
    COALESCE(NULLIF(payload->>'branch_policy', ''), 'default'),
    COALESCE(NULLIF(payload->>'source_asset_ref', ''), 'asset://repo/' || (payload->>'slug')),
    payload->>'source_asset_sha256',
    COALESCE((payload->>'source_asset_bytes')::bigint, 0),
    COALESCE(NULLIF(payload->>'sync_status', ''), 'synced'),
    CASE WHEN payload ? 'last_synced_at' THEN (payload->>'last_synced_at')::timestamptz ELSE now() END,
    COALESCE(payload->'sync_metadata', '{}'::jsonb),
    COALESCE(payload->'target_environment_ids', '[]'::jsonb),
    COALESCE(payload->'execution_requirements', '{}'::jsonb),
    COALESCE(payload->'metadata', '{}'::jsonb)
  )
  ON CONFLICT (capability_id, slug) DO UPDATE SET
    name = EXCLUDED.name,
    origin_url = EXCLUDED.origin_url,
    provider_id = EXCLUDED.provider_id,
    account_alias = EXCLUDED.account_alias,
    account_id = EXCLUDED.account_id,
    branch = EXCLUDED.branch,
    canonical_revision = EXCLUDED.canonical_revision,
    branch_policy = EXCLUDED.branch_policy,
    source_asset_ref = EXCLUDED.source_asset_ref,
    source_asset_sha256 = EXCLUDED.source_asset_sha256,
    source_asset_bytes = EXCLUDED.source_asset_bytes,
    sync_status = EXCLUDED.sync_status,
    last_synced_at = EXCLUDED.last_synced_at,
    sync_metadata = EXCLUDED.sync_metadata,
    target_environment_ids = EXCLUDED.target_environment_ids,
    execution_requirements = EXCLUDED.execution_requirements,
    metadata = EXCLUDED.metadata,
    updated_at = now()
  RETURNING * INTO v_row;

  RETURN to_jsonb(v_row);
END;
$$;

CREATE OR REPLACE FUNCTION public.atax_mcp_repository_asset_store_v1(
  repository_id_in uuid,
  asset_ref_in text,
  revision_in text,
  storage_backend_in text,
  content_sha256_in text,
  size_bytes_in bigint,
  files_manifest_in jsonb,
  archive_payload_in text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_row public.repository_source_assets%ROWTYPE;
BEGIN
  INSERT INTO public.repository_source_assets (
    repository_id, asset_ref, revision, storage_backend, content_sha256,
    size_bytes, files_manifest, archive_payload
  ) VALUES (
    repository_id_in, asset_ref_in, revision_in, COALESCE(NULLIF(storage_backend_in, ''), 'supabase_inline'),
    content_sha256_in, COALESCE(size_bytes_in, 0), COALESCE(files_manifest_in, '[]'::jsonb), archive_payload_in
  )
  ON CONFLICT (asset_ref) DO UPDATE SET
    revision = EXCLUDED.revision,
    storage_backend = EXCLUDED.storage_backend,
    content_sha256 = EXCLUDED.content_sha256,
    size_bytes = EXCLUDED.size_bytes,
    files_manifest = EXCLUDED.files_manifest,
    archive_payload = EXCLUDED.archive_payload
  RETURNING * INTO v_row;

  UPDATE public.capability_repositories
  SET source_asset_ref = v_row.asset_ref,
      source_asset_sha256 = v_row.content_sha256,
      source_asset_bytes = v_row.size_bytes,
      canonical_revision = COALESCE(v_row.revision, canonical_revision),
      sync_status = 'synced',
      last_synced_at = now(),
      updated_at = now()
  WHERE id = repository_id_in;

  RETURN to_jsonb(v_row);
END;
$$;

CREATE OR REPLACE FUNCTION public.atax_mcp_repository_operation_upsert_v1(
  repository_id_in uuid,
  payload jsonb
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_row public.repository_operations%ROWTYPE;
BEGIN
  INSERT INTO public.repository_operations (
    repository_id, slug, name, description, entrypoint, language, runtime,
    input_schema, output_schema, target_environment_ids, metadata
  ) VALUES (
    repository_id_in,
    payload->>'slug',
    COALESCE(NULLIF(payload->>'name', ''), payload->>'slug'),
    COALESCE(payload->>'description', ''),
    payload->>'entrypoint',
    payload->>'language',
    payload->>'runtime',
    COALESCE(payload->'input_schema', '{}'::jsonb),
    COALESCE(payload->'output_schema', '{}'::jsonb),
    COALESCE(payload->'target_environment_ids', '[]'::jsonb),
    COALESCE(payload->'metadata', '{}'::jsonb)
  )
  ON CONFLICT (repository_id, slug) DO UPDATE SET
    name = EXCLUDED.name,
    description = EXCLUDED.description,
    entrypoint = EXCLUDED.entrypoint,
    language = EXCLUDED.language,
    runtime = EXCLUDED.runtime,
    input_schema = EXCLUDED.input_schema,
    output_schema = EXCLUDED.output_schema,
    target_environment_ids = EXCLUDED.target_environment_ids,
    metadata = EXCLUDED.metadata,
    updated_at = now()
  RETURNING * INTO v_row;

  RETURN to_jsonb(v_row);
END;
$$;

CREATE OR REPLACE FUNCTION public.atax_mcp_code_execution_record_v1(
  owner_subject_in text,
  execution_in jsonb
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_row public.code_execution_records%ROWTYPE;
BEGIN
  INSERT INTO public.code_execution_records (
    owner_subject, capability_id, code_kind, code_id, operation_slug,
    target_environment_id, service_id, provider_id, account_alias,
    fallback_used, fallback_chain, status, weight, estimated_usage,
    actual_usage, evidence, error_message
  ) VALUES (
    owner_subject_in,
    NULLIF(execution_in->>'capability_id', '')::uuid,
    COALESCE(NULLIF(execution_in->>'code_kind', ''), 'script'),
    COALESCE(execution_in->>'code_id', ''),
    execution_in->>'operation_slug',
    execution_in->>'target_environment_id',
    execution_in->>'service_id',
    execution_in->>'provider_id',
    execution_in->>'account_alias',
    COALESCE((execution_in->>'fallback_used')::boolean, false),
    COALESCE(execution_in->'fallback_chain', '[]'::jsonb),
    COALESCE(NULLIF(execution_in->>'status', ''), 'planned'),
    (execution_in->>'weight')::numeric,
    COALESCE(execution_in->'estimated_usage', '{}'::jsonb),
    COALESCE(execution_in->'actual_usage', '{}'::jsonb),
    COALESCE(execution_in->'evidence', '{}'::jsonb),
    execution_in->>'error_message'
  )
  RETURNING * INTO v_row;

  RETURN to_jsonb(v_row);
END;
$$;

CREATE OR REPLACE FUNCTION public.atax_mcp_workflow_upsert_v1(
  payload jsonb
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_row public.capability_workflows%ROWTYPE;
BEGIN
  INSERT INTO public.capability_workflows (
    slug, name, description, status, steps, edges, metadata
  ) VALUES (
    payload->>'slug',
    COALESCE(NULLIF(payload->>'name', ''), payload->>'slug'),
    COALESCE(payload->>'description', ''),
    COALESCE(NULLIF(payload->>'status', ''), 'draft'),
    COALESCE(payload->'steps', '[]'::jsonb),
    COALESCE(payload->'edges', '[]'::jsonb),
    COALESCE(payload->'metadata', '{}'::jsonb)
  )
  ON CONFLICT (slug) DO UPDATE SET
    name = EXCLUDED.name,
    description = EXCLUDED.description,
    status = EXCLUDED.status,
    steps = EXCLUDED.steps,
    edges = EXCLUDED.edges,
    metadata = EXCLUDED.metadata,
    updated_at = now()
  RETURNING * INTO v_row;

  RETURN to_jsonb(v_row);
END;
$$;

CREATE OR REPLACE FUNCTION public.atax_mcp_workflows_list_v1()
RETURNS jsonb
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE(jsonb_agg(to_jsonb(w) ORDER BY w.updated_at DESC), '[]'::jsonb)
  FROM public.capability_workflows w;
$$;

REVOKE ALL ON FUNCTION public.atax_mcp_capability_service_upsert_v1(text, jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.atax_mcp_capability_services_list_v1(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.atax_mcp_service_account_link_v1(text, uuid, text, text, text, text, integer, boolean, jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.atax_mcp_capability_script_upsert_v1(text, jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.atax_mcp_capability_repository_upsert_v1(text, jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.atax_mcp_repository_asset_store_v1(uuid, text, text, text, text, bigint, jsonb, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.atax_mcp_repository_operation_upsert_v1(uuid, jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.atax_mcp_code_execution_record_v1(text, jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.atax_mcp_workflow_upsert_v1(jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.atax_mcp_workflows_list_v1() FROM PUBLIC;

GRANT EXECUTE ON FUNCTION public.atax_mcp_capability_service_upsert_v1(text, jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.atax_mcp_capability_services_list_v1(text) TO service_role;
GRANT EXECUTE ON FUNCTION public.atax_mcp_service_account_link_v1(text, uuid, text, text, text, text, integer, boolean, jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.atax_mcp_capability_script_upsert_v1(text, jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.atax_mcp_capability_repository_upsert_v1(text, jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.atax_mcp_repository_asset_store_v1(uuid, text, text, text, text, bigint, jsonb, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.atax_mcp_repository_operation_upsert_v1(uuid, jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.atax_mcp_code_execution_record_v1(text, jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.atax_mcp_workflow_upsert_v1(jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.atax_mcp_workflows_list_v1() TO service_role;
