-- Complete Capability Registry & MCP Adapter Layer (PR #1839)
-- Implements CRUD/resolution RPCs, skill/asset composition, endpoint validation,
-- external MCP server tool sync, endpoint->MCP export manifest generation,
-- and task/goal required_capabilities ledger hydration.
-- Secrets are NEVER stored in capability tables; auth_reference points to Vault/provider aliases.

BEGIN;

-- ---------------------------------------------------------------------------
-- 0. Table hardening & ledger capability columns
-- ---------------------------------------------------------------------------
REVOKE ALL ON public.capabilities FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.capability_skills FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.capability_endpoints FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.capability_mcp_servers FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.capability_mcp_tools FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.capability_mcp_exports FROM PUBLIC, anon, authenticated;

GRANT ALL ON public.capabilities TO service_role;
GRANT ALL ON public.capability_skills TO service_role;
GRANT ALL ON public.capability_endpoints TO service_role;
GRANT ALL ON public.capability_mcp_servers TO service_role;
GRANT ALL ON public.capability_mcp_tools TO service_role;
GRANT ALL ON public.capability_mcp_exports TO service_role;

ALTER TABLE public.goals
  ADD COLUMN IF NOT EXISTS required_capabilities text[] NOT NULL DEFAULT '{}'::text[];

ALTER TABLE public.tasks
  ADD COLUMN IF NOT EXISTS required_capabilities text[] NOT NULL DEFAULT '{}'::text[];

-- ---------------------------------------------------------------------------
-- 1. Security & Validation Helpers (no secrets, safe URIs, safe auth refs)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.atax_capability_assert_safe_uri_v1(uri_in text)
RETURNS void
LANGUAGE plpgsql
IMMUTABLE
SET search_path = pg_catalog, public
AS $fn$
BEGIN
  IF uri_in IS NULL OR length(btrim(uri_in)) NOT BETWEEN 10 AND 2048 THEN
    RAISE EXCEPTION 'Invalid capability URI';
  END IF;
  IF uri_in !~ '^https://[^\s/@]+(:[0-9]+)?(/[^\s]*)?$' THEN
    RAISE EXCEPTION 'Capability URI must be HTTPS without embedded credentials';
  END IF;
  IF uri_in ~* '([?&](token|api_key|apikey|secret|password|auth|access_token)=|@)' THEN
    RAISE EXCEPTION 'Capability URI must not contain embedded credentials or secret query parameters';
  END IF;
END;
$fn$;

CREATE OR REPLACE FUNCTION public.atax_capability_assert_safe_auth_ref_v1(auth_ref_in text)
RETURNS void
LANGUAGE plpgsql
IMMUTABLE
SET search_path = pg_catalog, public
AS $fn$
BEGIN
  IF auth_ref_in IS NULL THEN
    RETURN;
  END IF;
  IF btrim(auth_ref_in) = '' OR auth_ref_in !~ '^[a-zA-Z0-9._:/-]{1,160}$' THEN
    RAISE EXCEPTION 'Invalid auth_reference format';
  END IF;
  IF auth_ref_in ~* '^(ghp_|github_pat_|sk-[a-zA-Z0-9]{12,}|sb_secret_|bearer|eyJ[A-Za-z0-9_-]{8,}\.)' THEN
    RAISE EXCEPTION 'auth_reference must be a Vault/provider reference, never a raw secret';
  END IF;
END;
$fn$;

CREATE OR REPLACE FUNCTION public.atax_capability_assert_no_secrets_v1(payload_in jsonb)
RETURNS void
LANGUAGE plpgsql
IMMUTABLE
SET search_path = pg_catalog, public
AS $fn$
DECLARE
  rec record;
  elem jsonb;
  val_text text;
BEGIN
  IF payload_in IS NULL THEN
    RETURN;
  END IF;
  IF jsonb_typeof(payload_in) = 'object' THEN
    FOR rec IN SELECT key, value FROM jsonb_each(payload_in) LOOP
      IF lower(rec.key) IN (
        'secret','password','api_key','apikey','token','access_token',
        'refresh_token','private_key','client_secret','authorization',
        'credential','credentials','vault_secret','decrypted_secret'
      ) THEN
        RAISE EXCEPTION 'Secret-bearing key % is forbidden in capability records', rec.key;
      END IF;
      PERFORM public.atax_capability_assert_no_secrets_v1(rec.value);
    END LOOP;
  ELSIF jsonb_typeof(payload_in) = 'array' THEN
    FOR elem IN SELECT value FROM jsonb_array_elements(payload_in) LOOP
      PERFORM public.atax_capability_assert_no_secrets_v1(elem);
    END LOOP;
  ELSIF jsonb_typeof(payload_in) = 'string' THEN
    val_text := payload_in #>> '{}';
    IF val_text ~* '^(ghp_|github_pat_|sk-[a-zA-Z0-9]{16,}|sb_secret_|Bearer\s+[A-Za-z0-9._-]{12,}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.)' THEN
      RAISE EXCEPTION 'Secret-like value is forbidden in capability records';
    END IF;
  END IF;
END;
$fn$;

CREATE OR REPLACE FUNCTION public.atax_capability_find_id_v1(slug_or_id_in text)
RETURNS uuid
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $fn$
DECLARE
  found_id uuid;
  trimmed text := nullif(btrim(coalesce(slug_or_id_in, '')), '');
BEGIN
  IF trimmed IS NULL THEN
    RETURN NULL;
  END IF;
  IF trimmed ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    SELECT id INTO found_id FROM public.capabilities WHERE id = trimmed::uuid LIMIT 1;
    IF found_id IS NOT NULL THEN RETURN found_id; END IF;
  END IF;
  SELECT id INTO found_id FROM public.capabilities WHERE slug = lower(trimmed) LIMIT 1;
  RETURN found_id;
END;
$fn$;

-- ---------------------------------------------------------------------------
-- 2. Capability CRUD RPCs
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
  created_row public.capabilities%ROWTYPE;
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

  INSERT INTO public.capabilities (slug, name, description, status, metadata)
  VALUES (cap_slug, cap_name, cap_desc, cap_status, cap_meta)
  RETURNING * INTO created_row;

  RETURN jsonb_build_object('status', 'ok', 'capability', to_jsonb(created_row));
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
BEGIN
  IF cap_id IS NULL THEN
    RETURN jsonb_build_object('status', 'not_found', 'code', 'CAPABILITY_NOT_FOUND');
  END IF;
  SELECT * INTO cap_row FROM public.capabilities WHERE id = cap_id;
  RETURN jsonb_build_object(
    'status', 'ok',
    'capability', to_jsonb(cap_row),
    'counts', jsonb_build_object(
      'skills', (SELECT count(*) FROM public.capability_skills WHERE capability_id = cap_id),
      'endpoints', (SELECT count(*) FROM public.capability_endpoints WHERE capability_id = cap_id),
      'mcp_servers', (SELECT count(*) FROM public.capability_mcp_servers WHERE capability_id = cap_id),
      'mcp_exports', (SELECT count(*) FROM public.capability_mcp_exports WHERE capability_id = cap_id)
    )
  );
END;
$fn$;

CREATE OR REPLACE FUNCTION public.atax_mcp_capability_update_v1(slug_or_id_in text, payload jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $fn$
DECLARE
  cap_id uuid := public.atax_capability_find_id_v1(slug_or_id_in);
  cap_row public.capabilities%ROWTYPE;
  next_name text;
  next_desc text;
  next_status text;
  next_meta jsonb;
BEGIN
  IF cap_id IS NULL THEN
    RETURN jsonb_build_object('status', 'not_found', 'code', 'CAPABILITY_NOT_FOUND');
  END IF;
  SELECT * INTO cap_row FROM public.capabilities WHERE id = cap_id FOR UPDATE;

  next_name := coalesce(nullif(btrim(payload->>'name'), ''), cap_row.name);
  next_desc := coalesce(payload->>'description', cap_row.description);
  next_status := coalesce(nullif(btrim(payload->>'status'), ''), cap_row.status);
  IF payload ? 'metadata' THEN
    IF jsonb_typeof(payload->'metadata') <> 'object' THEN
      RAISE EXCEPTION 'Capability metadata must be an object';
    END IF;
    PERFORM public.atax_capability_assert_no_secrets_v1(payload->'metadata');
    next_meta := cap_row.metadata || (payload->'metadata');
  ELSE
    next_meta := cap_row.metadata;
  END IF;

  IF length(next_name) NOT BETWEEN 1 AND 200 THEN
    RAISE EXCEPTION 'Invalid capability name';
  END IF;
  IF length(next_desc) > 4000 THEN
    RAISE EXCEPTION 'Capability description too long';
  END IF;
  IF next_status NOT IN ('active', 'disabled', 'deprecated') THEN
    RAISE EXCEPTION 'Invalid capability status';
  END IF;

  UPDATE public.capabilities
     SET name = next_name,
         description = next_desc,
         status = next_status,
         metadata = next_meta,
         updated_at = now()
   WHERE id = cap_id
  RETURNING * INTO cap_row;

  RETURN jsonb_build_object('status', 'ok', 'capability', to_jsonb(cap_row));
END;
$fn$;

CREATE OR REPLACE FUNCTION public.atax_mcp_capability_delete_v1(slug_or_id_in text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $fn$
DECLARE
  cap_id uuid := public.atax_capability_find_id_v1(slug_or_id_in);
  deleted_row public.capabilities%ROWTYPE;
BEGIN
  IF cap_id IS NULL THEN
    RETURN jsonb_build_object('status', 'not_found', 'code', 'CAPABILITY_NOT_FOUND');
  END IF;
  DELETE FROM public.capabilities WHERE id = cap_id RETURNING * INTO deleted_row;
  RETURN jsonb_build_object('status', 'ok', 'deleted', true, 'id', deleted_row.id, 'slug', deleted_row.slug);
END;
$fn$;

-- ---------------------------------------------------------------------------
-- 3. Skill / Asset Integration RPCs
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.atax_mcp_capability_skill_attach_v1(
  capability_in text,
  skill_slug_in text,
  role_in text DEFAULT 'supporting',
  priority_in integer DEFAULT 0,
  metadata_in jsonb DEFAULT '{}'::jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $fn$
DECLARE
  cap_id uuid := public.atax_capability_find_id_v1(capability_in);
  v_skill_id bigint;
  clean_role text := coalesce(nullif(btrim(role_in), ''), 'supporting');
BEGIN
  IF cap_id IS NULL THEN
    RETURN jsonb_build_object('status', 'not_found', 'code', 'CAPABILITY_NOT_FOUND');
  END IF;
  IF jsonb_typeof(coalesce(metadata_in, '{}'::jsonb)) <> 'object' THEN
    RAISE EXCEPTION 'Skill link metadata must be an object';
  END IF;
  PERFORM public.atax_capability_assert_no_secrets_v1(metadata_in);

  SELECT id INTO v_skill_id
    FROM public.skills
   WHERE slug = lower(btrim(coalesce(skill_slug_in, ''))) AND status = 'active'
   LIMIT 1;
  IF v_skill_id IS NULL THEN
    RETURN jsonb_build_object('status', 'not_found', 'code', 'SKILL_NOT_FOUND');
  END IF;

  INSERT INTO public.capability_skills (capability_id, skill_id, role, priority, metadata)
  VALUES (cap_id, v_skill_id, clean_role, coalesce(priority_in, 0), coalesce(metadata_in, '{}'::jsonb))
  ON CONFLICT (capability_id, skill_id) DO UPDATE
    SET role = EXCLUDED.role,
        priority = EXCLUDED.priority,
        metadata = EXCLUDED.metadata;

  RETURN jsonb_build_object(
    'status', 'ok',
    'capability_id', cap_id,
    'skill_id', v_skill_id,
    'skill_slug', lower(btrim(skill_slug_in)),
    'role', clean_role,
    'priority', coalesce(priority_in, 0)
  );
END;
$fn$;

CREATE OR REPLACE FUNCTION public.atax_mcp_capability_skill_detach_v1(
  capability_in text,
  skill_slug_in text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $fn$
DECLARE
  cap_id uuid := public.atax_capability_find_id_v1(capability_in);
  v_skill_id bigint;
  deleted_count integer;
BEGIN
  IF cap_id IS NULL THEN
    RETURN jsonb_build_object('status', 'not_found', 'code', 'CAPABILITY_NOT_FOUND');
  END IF;
  SELECT id INTO v_skill_id FROM public.skills WHERE slug = lower(btrim(coalesce(skill_slug_in, ''))) LIMIT 1;
  IF v_skill_id IS NULL THEN
    RETURN jsonb_build_object('status', 'not_found', 'code', 'SKILL_NOT_FOUND');
  END IF;
  DELETE FROM public.capability_skills WHERE capability_id = cap_id AND skill_id = v_skill_id;
  GET DIAGNOSTICS deleted_count = ROW_COUNT;
  RETURN jsonb_build_object('status', 'ok', 'detached', deleted_count > 0);
END;
$fn$;

-- ---------------------------------------------------------------------------
-- 4. API Endpoint Layer RPCs
-- ---------------------------------------------------------------------------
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
  ep_slug text := lower(btrim(coalesce(payload->>'slug', '')));
  ep_name text := btrim(coalesce(payload->>'name', ''));
  ep_desc text := coalesce(payload->>'description', '');
  ep_method text := upper(btrim(coalesce(payload->>'method', 'GET')));
  ep_url text := btrim(coalesce(payload->>'url_template', ''));
  ep_in jsonb := coalesce(payload->'input_schema', '{}'::jsonb);
  ep_out jsonb := coalesce(payload->'output_schema', '{}'::jsonb);
  ep_auth text := nullif(btrim(coalesce(payload->>'auth_reference', '')), '');
  ep_side text := lower(coalesce(nullif(btrim(payload->>'side_effect'), ''), 'read'));
  ep_idem boolean := coalesce((payload->>'idempotent')::boolean, false);
  ep_exposed boolean := coalesce((payload->>'mcp_exposed')::boolean, false);
  ep_confirm boolean := coalesce((payload->>'confirmation_required')::boolean, false);
  ep_meta jsonb := coalesce(payload->'metadata', '{}'::jsonb);
  upserted public.capability_endpoints%ROWTYPE;
BEGIN
  IF cap_id IS NULL THEN
    RETURN jsonb_build_object('status', 'not_found', 'code', 'CAPABILITY_NOT_FOUND');
  END IF;
  IF ep_slug !~ '^[a-z0-9]+(?:-[a-z0-9]+)*$' OR length(ep_slug) > 120 THEN
    RAISE EXCEPTION 'Invalid endpoint slug';
  END IF;
  IF length(ep_name) NOT BETWEEN 1 AND 200 THEN
    RAISE EXCEPTION 'Invalid endpoint name';
  END IF;
  IF ep_method NOT IN ('GET','POST','PUT','PATCH','DELETE','HEAD','OPTIONS') THEN
    RAISE EXCEPTION 'Unsupported HTTP method';
  END IF;
  IF ep_side NOT IN ('read','write','destructive') THEN
    RAISE EXCEPTION 'Invalid side_effect classification';
  END IF;
  IF ep_side = 'read' AND ep_method NOT IN ('GET','HEAD','OPTIONS') THEN
    RAISE EXCEPTION 'Read endpoints must use GET, HEAD, or OPTIONS';
  END IF;
  IF ep_side = 'destructive' AND NOT ep_confirm THEN
    RAISE EXCEPTION 'Destructive endpoints must require confirmation';
  END IF;
  IF jsonb_typeof(ep_in) <> 'object' OR jsonb_typeof(ep_out) <> 'object' OR jsonb_typeof(ep_meta) <> 'object' THEN
    RAISE EXCEPTION 'Endpoint schemas and metadata must be JSON objects';
  END IF;

  PERFORM public.atax_capability_assert_safe_uri_v1(ep_url);
  PERFORM public.atax_capability_assert_safe_auth_ref_v1(ep_auth);
  PERFORM public.atax_capability_assert_no_secrets_v1(ep_in);
  PERFORM public.atax_capability_assert_no_secrets_v1(ep_out);
  PERFORM public.atax_capability_assert_no_secrets_v1(ep_meta);

  INSERT INTO public.capability_endpoints (
    capability_id, slug, name, description, method, url_template,
    input_schema, output_schema, auth_reference, side_effect,
    idempotent, mcp_exposed, confirmation_required, metadata
  )
  VALUES (
    cap_id, ep_slug, ep_name, ep_desc, ep_method, ep_url,
    ep_in, ep_out, ep_auth, ep_side,
    ep_idem, ep_exposed, ep_confirm, ep_meta
  )
  ON CONFLICT (capability_id, slug) DO UPDATE
    SET name = EXCLUDED.name,
        description = EXCLUDED.description,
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
  RETURNING * INTO upserted;

  RETURN jsonb_build_object('status', 'ok', 'endpoint', to_jsonb(upserted));
END;
$fn$;

CREATE OR REPLACE FUNCTION public.atax_mcp_capability_endpoint_get_v1(
  capability_in text,
  endpoint_slug_or_id_in text
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $fn$
DECLARE
  cap_id uuid := public.atax_capability_find_id_v1(capability_in);
  ep_row public.capability_endpoints%ROWTYPE;
  ep_key text := nullif(btrim(coalesce(endpoint_slug_or_id_in, '')), '');
BEGIN
  IF cap_id IS NULL THEN
    RETURN jsonb_build_object('status', 'not_found', 'code', 'CAPABILITY_NOT_FOUND');
  END IF;
  IF ep_key IS NULL THEN
    RETURN jsonb_build_object('status', 'not_found', 'code', 'ENDPOINT_NOT_FOUND');
  END IF;
  IF ep_key ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    SELECT * INTO ep_row FROM public.capability_endpoints WHERE capability_id = cap_id AND id = ep_key::uuid LIMIT 1;
  END IF;
  IF ep_row.id IS NULL THEN
    SELECT * INTO ep_row FROM public.capability_endpoints WHERE capability_id = cap_id AND slug = lower(ep_key) LIMIT 1;
  END IF;
  IF ep_row.id IS NULL THEN
    RETURN jsonb_build_object('status', 'not_found', 'code', 'ENDPOINT_NOT_FOUND');
  END IF;
  RETURN jsonb_build_object('status', 'ok', 'endpoint', to_jsonb(ep_row));
END;
$fn$;

CREATE OR REPLACE FUNCTION public.atax_mcp_capability_endpoint_delete_v1(
  capability_in text,
  endpoint_slug_or_id_in text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $fn$
DECLARE
  cap_id uuid := public.atax_capability_find_id_v1(capability_in);
  ep_key text := nullif(btrim(coalesce(endpoint_slug_or_id_in, '')), '');
  deleted_count integer := 0;
BEGIN
  IF cap_id IS NULL THEN
    RETURN jsonb_build_object('status', 'not_found', 'code', 'CAPABILITY_NOT_FOUND');
  END IF;
  DELETE FROM public.capability_endpoints
   WHERE capability_id = cap_id
     AND (slug = lower(coalesce(ep_key, ''))
          OR (ep_key ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' AND id = ep_key::uuid));
  GET DIAGNOSTICS deleted_count = ROW_COUNT;
  RETURN jsonb_build_object('status', 'ok', 'deleted', deleted_count > 0);
END;
$fn$;

-- ---------------------------------------------------------------------------
-- 5. External MCP Server & Tool Sync RPCs
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.atax_mcp_capability_server_upsert_v1(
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
  srv_slug text := lower(btrim(coalesce(payload->>'slug', '')));
  srv_name text := btrim(coalesce(payload->>'name', ''));
  srv_desc text := coalesce(payload->>'description', '');
  srv_uri text := btrim(coalesce(payload->>'server_uri', ''));
  srv_transport text := coalesce(nullif(btrim(payload->>'transport'), ''), 'streamable-http');
  srv_auth text := nullif(btrim(coalesce(payload->>'auth_reference', '')), '');
  srv_status text := coalesce(nullif(btrim(payload->>'status'), ''), 'active');
  srv_meta jsonb := coalesce(payload->'metadata', '{}'::jsonb);
  upserted public.capability_mcp_servers%ROWTYPE;
BEGIN
  IF cap_id IS NULL THEN
    RETURN jsonb_build_object('status', 'not_found', 'code', 'CAPABILITY_NOT_FOUND');
  END IF;
  IF srv_slug !~ '^[a-z0-9]+(?:-[a-z0-9]+)*$' OR length(srv_slug) > 120 THEN
    RAISE EXCEPTION 'Invalid MCP server slug';
  END IF;
  IF length(srv_name) NOT BETWEEN 1 AND 200 THEN
    RAISE EXCEPTION 'Invalid MCP server name';
  END IF;
  IF srv_transport NOT IN ('streamable-http', 'sse') THEN
    RAISE EXCEPTION 'Unsupported MCP server transport';
  END IF;
  IF srv_status NOT IN ('active', 'disabled', 'deprecated') THEN
    RAISE EXCEPTION 'Invalid MCP server status';
  END IF;
  IF jsonb_typeof(srv_meta) <> 'object' THEN
    RAISE EXCEPTION 'MCP server metadata must be an object';
  END IF;

  PERFORM public.atax_capability_assert_safe_uri_v1(srv_uri);
  PERFORM public.atax_capability_assert_safe_auth_ref_v1(srv_auth);
  PERFORM public.atax_capability_assert_no_secrets_v1(srv_meta);

  INSERT INTO public.capability_mcp_servers (
    capability_id, slug, name, description, server_uri, transport, auth_reference, status, metadata
  )
  VALUES (
    cap_id, srv_slug, srv_name, srv_desc, srv_uri, srv_transport, srv_auth, srv_status, srv_meta
  )
  ON CONFLICT (capability_id, slug) DO UPDATE
    SET name = EXCLUDED.name,
        description = EXCLUDED.description,
        server_uri = EXCLUDED.server_uri,
        transport = EXCLUDED.transport,
        auth_reference = EXCLUDED.auth_reference,
        status = EXCLUDED.status,
        metadata = EXCLUDED.metadata
  RETURNING * INTO upserted;

  RETURN jsonb_build_object('status', 'ok', 'server', to_jsonb(upserted));
END;
$fn$;

CREATE OR REPLACE FUNCTION public.atax_mcp_capability_server_sync_tools_v1(
  capability_in text,
  server_slug_or_id_in text,
  tools_in jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $fn$
DECLARE
  cap_id uuid := public.atax_capability_find_id_v1(capability_in);
  srv_key text := nullif(btrim(coalesce(server_slug_or_id_in, '')), '');
  v_server_id uuid;
  t jsonb;
  t_name text;
  t_desc text;
  t_in jsonb;
  t_out jsonb;
  t_meta jsonb;
  kept_names text[] := '{}'::text[];
  synced_count integer := 0;
BEGIN
  IF cap_id IS NULL THEN
    RETURN jsonb_build_object('status', 'not_found', 'code', 'CAPABILITY_NOT_FOUND');
  END IF;
  IF srv_key IS NULL THEN
    RETURN jsonb_build_object('status', 'not_found', 'code', 'MCP_SERVER_NOT_FOUND');
  END IF;

  IF srv_key ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    SELECT id INTO v_server_id FROM public.capability_mcp_servers WHERE capability_id = cap_id AND id = srv_key::uuid LIMIT 1;
  END IF;
  IF v_server_id IS NULL THEN
    SELECT id INTO v_server_id FROM public.capability_mcp_servers WHERE capability_id = cap_id AND slug = lower(srv_key) LIMIT 1;
  END IF;
  IF v_server_id IS NULL THEN
    RETURN jsonb_build_object('status', 'not_found', 'code', 'MCP_SERVER_NOT_FOUND');
  END IF;

  IF jsonb_typeof(coalesce(tools_in, '[]'::jsonb)) <> 'array' THEN
    RAISE EXCEPTION 'tools_in must be a JSON array';
  END IF;

  FOR t IN SELECT value FROM jsonb_array_elements(tools_in) LOOP
    IF jsonb_typeof(t) <> 'object' THEN
      RAISE EXCEPTION 'Each MCP tool must be a JSON object';
    END IF;
    t_name := btrim(coalesce(t->>'name', ''));
    IF length(t_name) NOT BETWEEN 1 AND 200 THEN
      RAISE EXCEPTION 'Invalid MCP tool name';
    END IF;
    t_desc := coalesce(t->>'description', '');
    t_in := coalesce(t->'inputSchema', t->'input_schema', '{}'::jsonb);
    t_out := coalesce(t->'outputSchema', t->'output_schema', '{}'::jsonb);
    t_meta := coalesce(t->'metadata', '{}'::jsonb);
    IF jsonb_typeof(t_in) <> 'object' OR jsonb_typeof(t_out) <> 'object' OR jsonb_typeof(t_meta) <> 'object' THEN
      RAISE EXCEPTION 'MCP tool schemas and metadata must be JSON objects';
    END IF;
    PERFORM public.atax_capability_assert_no_secrets_v1(t);

    INSERT INTO public.capability_mcp_tools (server_id, name, description, input_schema, output_schema, metadata)
    VALUES (v_server_id, t_name, t_desc, t_in, t_out, t_meta)
    ON CONFLICT (server_id, name) DO UPDATE
      SET description = EXCLUDED.description,
          input_schema = EXCLUDED.input_schema,
          output_schema = EXCLUDED.output_schema,
          metadata = EXCLUDED.metadata;

    kept_names := array_append(kept_names, t_name);
    synced_count := synced_count + 1;
  END LOOP;

  DELETE FROM public.capability_mcp_tools
   WHERE server_id = v_server_id
     AND NOT (name = ANY(kept_names));

  RETURN jsonb_build_object(
    'status', 'ok',
    'server_id', v_server_id,
    'synced_count', synced_count,
    'tools', coalesce((
      SELECT jsonb_agg(to_jsonb(mt) ORDER BY mt.name)
      FROM public.capability_mcp_tools mt
      WHERE mt.server_id = v_server_id
    ), '[]'::jsonb)
  );
END;
$fn$;

CREATE OR REPLACE FUNCTION public.atax_mcp_capability_server_list_v1(capability_in text DEFAULT NULL)
RETURNS SETOF jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $fn$
  SELECT jsonb_build_object(
    'id', s.id,
    'capability_id', s.capability_id,
    'capability_slug', c.slug,
    'slug', s.slug,
    'name', s.name,
    'description', s.description,
    'server_uri', s.server_uri,
    'transport', s.transport,
    'auth_reference', s.auth_reference,
    'status', s.status,
    'metadata', s.metadata,
    'tools', coalesce((
      SELECT jsonb_agg(to_jsonb(t) ORDER BY t.name)
      FROM public.capability_mcp_tools t
      WHERE t.server_id = s.id
    ), '[]'::jsonb)
  )
  FROM public.capability_mcp_servers s
  JOIN public.capabilities c ON c.id = s.capability_id
  WHERE nullif(btrim(capability_in), '') IS NULL
     OR s.capability_id = public.atax_capability_find_id_v1(capability_in)
  ORDER BY c.slug, s.slug;
$fn$;

-- ---------------------------------------------------------------------------
-- 6. Capability -> MCP Export Adapter RPCs
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.atax_mcp_capability_mcp_export_upsert_v1(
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
  exp_slug text := lower(btrim(coalesce(payload->>'slug', '')));
  exp_name text := btrim(coalesce(payload->>'name', ''));
  exp_desc text := coalesce(payload->>'description', '');
  exp_transport text := coalesce(nullif(btrim(payload->>'transport'), ''), 'streamable-http');
  exp_enabled boolean := coalesce((payload->>'enabled')::boolean, true);
  exp_meta jsonb := coalesce(payload->'metadata', '{}'::jsonb);
  resolved_ids uuid[] := '{}'::uuid[];
  ep_count integer;
  upserted public.capability_mcp_exports%ROWTYPE;
BEGIN
  IF cap_id IS NULL THEN
    RETURN jsonb_build_object('status', 'not_found', 'code', 'CAPABILITY_NOT_FOUND');
  END IF;
  IF exp_slug !~ '^[a-z0-9]+(?:-[a-z0-9]+)*$' OR length(exp_slug) > 120 THEN
    RAISE EXCEPTION 'Invalid MCP export slug';
  END IF;
  IF length(exp_name) NOT BETWEEN 1 AND 200 THEN
    RAISE EXCEPTION 'Invalid MCP export name';
  END IF;
  IF exp_transport NOT IN ('streamable-http', 'sse') THEN
    RAISE EXCEPTION 'Unsupported MCP export transport';
  END IF;
  IF jsonb_typeof(exp_meta) <> 'object' THEN
    RAISE EXCEPTION 'MCP export metadata must be an object';
  END IF;
  PERFORM public.atax_capability_assert_no_secrets_v1(exp_meta);

  IF payload ? 'endpoint_ids' AND jsonb_typeof(payload->'endpoint_ids') = 'array' THEN
    SELECT coalesce(array_agg(v::uuid), '{}'::uuid[])
      INTO resolved_ids
      FROM jsonb_array_elements_text(payload->'endpoint_ids') v;
  ELSIF payload ? 'endpoint_slugs' AND jsonb_typeof(payload->'endpoint_slugs') = 'array' THEN
    SELECT coalesce(array_agg(e.id ORDER BY e.slug), '{}'::uuid[])
      INTO resolved_ids
      FROM public.capability_endpoints e
     WHERE e.capability_id = cap_id
       AND e.slug = ANY(ARRAY(SELECT jsonb_array_elements_text(payload->'endpoint_slugs')));
  ELSE
    SELECT coalesce(array_agg(e.id ORDER BY e.slug), '{}'::uuid[])
      INTO resolved_ids
      FROM public.capability_endpoints e
     WHERE e.capability_id = cap_id AND e.mcp_exposed = true;
  END IF;

  IF coalesce(array_length(resolved_ids, 1), 0) > 0 THEN
    SELECT count(*) INTO ep_count
      FROM public.capability_endpoints e
     WHERE e.capability_id = cap_id
       AND e.id = ANY(resolved_ids)
       AND e.mcp_exposed = true;
    IF ep_count <> array_length(resolved_ids, 1) THEN
      RAISE EXCEPTION 'All exported endpoints must belong to the capability and have mcp_exposed=true';
    END IF;
  END IF;

  INSERT INTO public.capability_mcp_exports (
    capability_id, slug, name, description, transport, endpoint_ids, enabled, metadata
  )
  VALUES (
    cap_id, exp_slug, exp_name, exp_desc, exp_transport, resolved_ids, exp_enabled, exp_meta
  )
  ON CONFLICT (slug) DO UPDATE
    SET name = EXCLUDED.name,
        description = EXCLUDED.description,
        transport = EXCLUDED.transport,
        endpoint_ids = EXCLUDED.endpoint_ids,
        enabled = EXCLUDED.enabled,
        metadata = EXCLUDED.metadata,
        updated_at = now()
  WHERE public.capability_mcp_exports.capability_id = cap_id
  RETURNING * INTO upserted;

  IF upserted.id IS NULL THEN
    RAISE EXCEPTION 'MCP export slug belongs to another capability';
  END IF;

  RETURN public.atax_mcp_capability_mcp_export_get_v1(upserted.slug);
END;
$fn$;

CREATE OR REPLACE FUNCTION public.atax_mcp_capability_mcp_export_get_v1(export_slug_or_capability_in text)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $fn$
DECLARE
  key_in text := lower(btrim(coalesce(export_slug_or_capability_in, '')));
  exp_row public.capability_mcp_exports%ROWTYPE;
  cap_row public.capabilities%ROWTYPE;
  tools_json jsonb;
BEGIN
  IF key_in = '' THEN
    RETURN jsonb_build_object('status', 'not_found', 'code', 'MCP_EXPORT_NOT_FOUND');
  END IF;

  SELECT * INTO exp_row FROM public.capability_mcp_exports WHERE slug = key_in LIMIT 1;
  IF exp_row.id IS NULL THEN
    SELECT e.* INTO exp_row
      FROM public.capability_mcp_exports e
      JOIN public.capabilities c ON c.id = e.capability_id
     WHERE c.slug = key_in OR c.id::text = key_in
     ORDER BY e.enabled DESC, e.updated_at DESC
     LIMIT 1;
  END IF;

  IF exp_row.id IS NULL THEN
    RETURN jsonb_build_object('status', 'not_found', 'code', 'MCP_EXPORT_NOT_FOUND');
  END IF;

  SELECT * INTO cap_row FROM public.capabilities WHERE id = exp_row.capability_id;

  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'name', regexp_replace(cap_row.slug || '__' || e.slug, '[^a-zA-Z0-9_-]', '_', 'g'),
    'title', e.name,
    'description', CASE
      WHEN e.confirmation_required THEN e.description || ' [Requires confirmation; side_effect=' || e.side_effect || ']'
      ELSE e.description
    END,
    'inputSchema', CASE
      WHEN e.confirmation_required THEN
        jsonb_build_object(
          'type', 'object',
          'properties', coalesce(e.input_schema->'properties', '{}'::jsonb) || jsonb_build_object(
            'confirmed', jsonb_build_object('type', 'boolean', 'description', 'Explicit confirmation for write/destructive action')
          ),
          'required', coalesce(e.input_schema->'required', '[]'::jsonb)
        )
      WHEN e.input_schema = '{}'::jsonb THEN jsonb_build_object('type', 'object', 'properties', '{}'::jsonb)
      ELSE e.input_schema
    END,
    'outputSchema', e.output_schema,
    'annotations', jsonb_build_object(
      'readOnlyHint', e.side_effect = 'read',
      'destructiveHint', e.side_effect = 'destructive',
      'idempotentHint', e.idempotent,
      'openWorldHint', true
    ),
    'safety', jsonb_build_object(
      'endpoint_id', e.id,
      'endpoint_slug', e.slug,
      'method', e.method,
      'side_effect', e.side_effect,
      'idempotent', e.idempotent,
      'confirmation_required', e.confirmation_required,
      'auth_reference', e.auth_reference
    )
  ) ORDER BY e.slug), '[]'::jsonb)
  INTO tools_json
  FROM public.capability_endpoints e
  WHERE e.capability_id = exp_row.capability_id
    AND e.mcp_exposed = true
    AND (coalesce(array_length(exp_row.endpoint_ids, 1), 0) = 0 OR e.id = ANY(exp_row.endpoint_ids));

  RETURN jsonb_build_object(
    'status', 'ok',
    'capability', jsonb_build_object('id', cap_row.id, 'slug', cap_row.slug, 'name', cap_row.name),
    'export', to_jsonb(exp_row),
    'tools', tools_json
  );
END;
$fn$;

-- ---------------------------------------------------------------------------
-- 7. Full Capability Resolution & Ledger Hydration RPCs
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.atax_mcp_capability_resolve_v1(slug_or_id_in text)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $fn$
DECLARE
  cap_id uuid := public.atax_capability_find_id_v1(slug_or_id_in);
  cap_row public.capabilities%ROWTYPE;
  skills_json jsonb;
  endpoints_json jsonb;
  servers_json jsonb;
  exports_json jsonb;
BEGIN
  IF cap_id IS NULL THEN
    RETURN jsonb_build_object('status', 'not_found', 'code', 'CAPABILITY_NOT_FOUND');
  END IF;

  SELECT * INTO cap_row FROM public.capabilities WHERE id = cap_id;

  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'skill_id', s.id,
    'slug', s.slug,
    'name', s.name,
    'description', s.description,
    'role', cs.role,
    'priority', cs.priority,
    'version_id', v.id,
    'version', v.version,
    'instructions', v.instructions,
    'manifest', v.manifest,
    'executable', coalesce((v.manifest->'executable') IS NOT NULL, false),
    'assets', coalesce((
      SELECT jsonb_agg(to_jsonb(a) ORDER BY a.asset_path)
      FROM public.skill_assets a
      WHERE a.version_id = v.id
    ), '[]'::jsonb)
  ) ORDER BY cs.priority DESC, s.slug), '[]'::jsonb)
  INTO skills_json
  FROM public.capability_skills cs
  JOIN public.skills s ON s.id = cs.skill_id AND s.status = 'active'
  LEFT JOIN public.skill_versions v ON v.id = s.current_version_id AND v.is_published = true
  WHERE cs.capability_id = cap_id;

  SELECT coalesce(jsonb_agg(to_jsonb(e) ORDER BY e.slug), '[]'::jsonb)
  INTO endpoints_json
  FROM public.capability_endpoints e
  WHERE e.capability_id = cap_id;

  SELECT coalesce(jsonb_agg(srv ORDER BY srv->>'slug'), '[]'::jsonb)
  INTO servers_json
  FROM public.atax_mcp_capability_server_list_v1(cap_row.slug) srv
  WHERE srv->>'status' = 'active';

  SELECT coalesce(jsonb_agg(public.atax_mcp_capability_mcp_export_get_v1(ex.slug) ORDER BY ex.slug), '[]'::jsonb)
  INTO exports_json
  FROM public.capability_mcp_exports ex
  WHERE ex.capability_id = cap_id AND ex.enabled = true;

  RETURN jsonb_build_object(
    'status', 'ok',
    'capability', to_jsonb(cap_row),
    'skills', skills_json,
    'endpoints', endpoints_json,
    'mcp_servers', servers_json,
    'mcp_exports', exports_json
  );
END;
$fn$;

CREATE OR REPLACE FUNCTION public.atax_mcp_goal_set_capabilities_v1(
  goal_key_in text,
  capabilities_in text[]
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $fn$
DECLARE
  clean_caps text[] := coalesce(capabilities_in, '{}'::text[]);
  v_goal_id uuid;
BEGIN
  SELECT id INTO v_goal_id FROM public.goals WHERE goal_key = goal_key_in LIMIT 1;
  IF v_goal_id IS NULL THEN
    RETURN jsonb_build_object('status', 'not_found', 'code', 'GOAL_NOT_FOUND');
  END IF;
  UPDATE public.goals SET required_capabilities = clean_caps, updated_at = now() WHERE id = v_goal_id;
  RETURN jsonb_build_object('status', 'ok', 'goal_id', v_goal_id, 'goal_key', goal_key_in, 'required_capabilities', clean_caps);
END;
$fn$;

CREATE OR REPLACE FUNCTION public.atax_mcp_task_set_capabilities_v1(
  task_id_in uuid,
  capabilities_in text[]
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $fn$
DECLARE
  clean_caps text[] := coalesce(capabilities_in, '{}'::text[]);
  updated_id uuid;
BEGIN
  UPDATE public.tasks SET required_capabilities = clean_caps, updated_at = now() WHERE id = task_id_in RETURNING id INTO updated_id;
  IF updated_id IS NULL THEN
    RETURN jsonb_build_object('status', 'not_found', 'code', 'TASK_NOT_FOUND');
  END IF;
  RETURN jsonb_build_object('status', 'ok', 'task_id', updated_id, 'required_capabilities', clean_caps);
END;
$fn$;

CREATE OR REPLACE FUNCTION public.atax_mcp_hydrate_capabilities_v1(capability_slugs_in text[])
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $fn$
DECLARE
  slug_item text;
  resolved jsonb;
  caps jsonb := '[]'::jsonb;
  all_skills jsonb := '[]'::jsonb;
  all_endpoints jsonb := '[]'::jsonb;
  all_servers jsonb := '[]'::jsonb;
  all_exports jsonb := '[]'::jsonb;
  missing text[] := '{}'::text[];
BEGIN
  FOR slug_item IN
    SELECT DISTINCT lower(btrim(x))
    FROM unnest(coalesce(capability_slugs_in, '{}'::text[])) x
    WHERE nullif(btrim(x), '') IS NOT NULL
    ORDER BY 1
  LOOP
    resolved := public.atax_mcp_capability_resolve_v1(slug_item);
    IF resolved->>'status' = 'ok' THEN
      caps := caps || jsonb_build_array(resolved->'capability');
      all_skills := all_skills || coalesce(resolved->'skills', '[]'::jsonb);
      all_endpoints := all_endpoints || coalesce(resolved->'endpoints', '[]'::jsonb);
      all_servers := all_servers || coalesce(resolved->'mcp_servers', '[]'::jsonb);
      all_exports := all_exports || coalesce(resolved->'mcp_exports', '[]'::jsonb);
    ELSE
      missing := array_append(missing, slug_item);
    END IF;
  END LOOP;

  RETURN jsonb_build_object(
    'status', 'ok',
    'capabilities', caps,
    'skills', all_skills,
    'endpoints', all_endpoints,
    'mcp_servers', all_servers,
    'mcp_exports', all_exports,
    'missing_capabilities', to_jsonb(missing)
  );
END;
$fn$;

CREATE OR REPLACE FUNCTION public.atax_mcp_task_hydrate_v1(task_id_in uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $fn$
DECLARE
  t_caps text[];
  g_caps text[];
  g_id uuid;
  combined text[];
BEGIN
  SELECT t.required_capabilities, t.goal_id
    INTO t_caps, g_id
    FROM public.tasks t
   WHERE t.id = task_id_in;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('status', 'not_found', 'code', 'TASK_NOT_FOUND');
  END IF;

  IF g_id IS NOT NULL THEN
    SELECT g.required_capabilities INTO g_caps FROM public.goals g WHERE g.id = g_id;
  END IF;

  SELECT coalesce(array_agg(DISTINCT x ORDER BY x), '{}'::text[])
    INTO combined
    FROM unnest(coalesce(t_caps, '{}'::text[]) || coalesce(g_caps, '{}'::text[])) x
   WHERE nullif(btrim(x), '') IS NOT NULL;

  RETURN jsonb_build_object(
    'status', 'ok',
    'task_id', task_id_in,
    'goal_id', g_id,
    'required_capabilities', to_jsonb(combined),
    'hydrated', public.atax_mcp_hydrate_capabilities_v1(combined)
  );
END;
$fn$;

-- ---------------------------------------------------------------------------
-- 8. Function Grants (Strict Authorization Boundaries)
-- ---------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.atax_capability_assert_safe_uri_v1(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.atax_capability_assert_safe_auth_ref_v1(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.atax_capability_assert_no_secrets_v1(jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.atax_capability_find_id_v1(text) FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION public.atax_mcp_capability_create_v1(jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.atax_mcp_capability_update_v1(text, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.atax_mcp_capability_delete_v1(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.atax_mcp_capability_skill_attach_v1(text, text, text, integer, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.atax_mcp_capability_skill_detach_v1(text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.atax_mcp_capability_endpoint_upsert_v1(text, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.atax_mcp_capability_endpoint_delete_v1(text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.atax_mcp_capability_server_upsert_v1(text, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.atax_mcp_capability_server_sync_tools_v1(text, text, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.atax_mcp_capability_mcp_export_upsert_v1(text, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.atax_mcp_goal_set_capabilities_v1(text, text[]) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.atax_mcp_task_set_capabilities_v1(uuid, text[]) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.atax_mcp_capability_create_v1(jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.atax_mcp_capability_update_v1(text, jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.atax_mcp_capability_delete_v1(text) TO service_role;
GRANT EXECUTE ON FUNCTION public.atax_mcp_capability_skill_attach_v1(text, text, text, integer, jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.atax_mcp_capability_skill_detach_v1(text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.atax_mcp_capability_endpoint_upsert_v1(text, jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.atax_mcp_capability_endpoint_delete_v1(text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.atax_mcp_capability_server_upsert_v1(text, jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.atax_mcp_capability_server_sync_tools_v1(text, text, jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.atax_mcp_capability_mcp_export_upsert_v1(text, jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.atax_mcp_goal_set_capabilities_v1(text, text[]) TO service_role;
GRANT EXECUTE ON FUNCTION public.atax_mcp_task_set_capabilities_v1(uuid, text[]) TO service_role;

GRANT EXECUTE ON FUNCTION public.atax_mcp_capability_get_v1(text) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.atax_mcp_capability_endpoint_get_v1(text, text) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.atax_mcp_capability_server_list_v1(text) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.atax_mcp_capability_mcp_export_get_v1(text) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.atax_mcp_capability_resolve_v1(text) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.atax_mcp_hydrate_capabilities_v1(text[]) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.atax_mcp_task_hydrate_v1(uuid) TO anon, authenticated, service_role;

NOTIFY pgrst, 'reload schema';

COMMIT;
