-- Request-Scoped Context Orchestration: Durable Action References & Context Retrieval Cache
-- Keeps four-hour action-context TTL strictly separate from 30-day Working Brain episodic history.

CREATE TABLE IF NOT EXISTS public.atax_action_context_records (
  action_id text PRIMARY KEY CHECK (char_length(trim(action_id)) >= 4 AND char_length(action_id) <= 160),
  principal_id text NOT NULL CHECK (char_length(trim(principal_id)) >= 1 AND char_length(principal_id) <= 160),
  client_id text NOT NULL DEFAULT '' CHECK (char_length(client_id) <= 160),
  action_name text NOT NULL CHECK (char_length(trim(action_name)) >= 1 AND char_length(action_name) <= 160),
  working_brain_id text CHECK (working_brain_id IS NULL OR char_length(working_brain_id) <= 160),
  semantic_tags jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(semantic_tags) = 'array'),
  action_metadata jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(action_metadata) = 'object'),
  action_result_summary jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(action_result_summary) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT (now() + interval '4 hours'),
  last_accessed_at timestamptz
);

CREATE TABLE IF NOT EXISTS public.atax_context_retrieval_cache (
  cache_key text PRIMARY KEY CHECK (char_length(trim(cache_key)) >= 8 AND char_length(cache_key) <= 160),
  principal_id text NOT NULL CHECK (char_length(trim(principal_id)) >= 1 AND char_length(principal_id) <= 160),
  client_id text NOT NULL DEFAULT '' CHECK (char_length(client_id) <= 160),
  lookup_mode text NOT NULL CHECK (lookup_mode IN ('action', 'query')),
  action_id text CHECK (action_id IS NULL OR char_length(action_id) <= 160),
  working_brain_id text CHECK (working_brain_id IS NULL OR char_length(working_brain_id) <= 160),
  input_fingerprint text NOT NULL CHECK (char_length(trim(input_fingerprint)) >= 8 AND char_length(input_fingerprint) <= 160),
  source_revisions jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(source_revisions) = 'object'),
  retrieval_spec jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(retrieval_spec) = 'object'),
  context_payload jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(context_payload) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT (now() + interval '4 hours'),
  hit_count integer NOT NULL DEFAULT 0 CHECK (hit_count >= 0),
  last_hit_at timestamptz
);

CREATE INDEX IF NOT EXISTS idx_atax_action_context_records_principal_expires
  ON public.atax_action_context_records (principal_id, client_id, expires_at DESC);

CREATE INDEX IF NOT EXISTS idx_atax_action_context_records_expires_at
  ON public.atax_action_context_records (expires_at);

CREATE INDEX IF NOT EXISTS idx_atax_context_retrieval_cache_principal_expires
  ON public.atax_context_retrieval_cache (principal_id, client_id, expires_at DESC);

CREATE INDEX IF NOT EXISTS idx_atax_context_retrieval_cache_expires_at
  ON public.atax_context_retrieval_cache (expires_at);

CREATE INDEX IF NOT EXISTS idx_atax_context_retrieval_cache_action_id
  ON public.atax_context_retrieval_cache (action_id)
  WHERE action_id IS NOT NULL;

ALTER TABLE public.atax_action_context_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.atax_context_retrieval_cache ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.atax_action_context_records FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.atax_context_retrieval_cache FROM PUBLIC, anon, authenticated;

-- Atomic registration of a request-scoped action context record.
-- Refuses to overwrite an existing action_id owned by another principal/client.
CREATE OR REPLACE FUNCTION public.atax_context_action_register_v1(
  action_id_in text,
  principal_id_in text,
  action_name_in text,
  client_id_in text DEFAULT '',
  working_brain_id_in text DEFAULT NULL,
  semantic_tags_in jsonb DEFAULT '[]'::jsonb,
  action_metadata_in jsonb DEFAULT '{}'::jsonb,
  action_result_summary_in jsonb DEFAULT '{}'::jsonb,
  ttl_seconds_in integer DEFAULT 14400
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_action_id text := trim(coalesce(action_id_in, ''));
  v_principal_id text := trim(coalesce(principal_id_in, ''));
  v_client_id text := trim(coalesce(client_id_in, ''));
  v_action_name text := trim(coalesce(action_name_in, ''));
  v_ttl_seconds integer := greatest(60, least(coalesce(ttl_seconds_in, 14400), 86400));
  v_now timestamptz := now();
  v_expires_at timestamptz := v_now + make_interval(secs => v_ttl_seconds);
  v_existing public.atax_action_context_records%ROWTYPE;
  v_row public.atax_action_context_records%ROWTYPE;
BEGIN
  IF char_length(v_action_id) < 4 OR char_length(v_action_id) > 160 THEN
    RAISE EXCEPTION 'Invalid action_id';
  END IF;
  IF char_length(v_principal_id) < 1 OR char_length(v_principal_id) > 160 THEN
    RAISE EXCEPTION 'Invalid principal_id';
  END IF;
  IF char_length(v_action_name) < 1 OR char_length(v_action_name) > 160 THEN
    RAISE EXCEPTION 'Invalid action_name';
  END IF;

  -- Bounded opportunistic cleanup of expired records.
  DELETE FROM public.atax_action_context_records
  WHERE action_id IN (
    SELECT action_id
    FROM public.atax_action_context_records
    WHERE expires_at <= v_now
    LIMIT 100
  );

  INSERT INTO public.atax_action_context_records (
    action_id,
    principal_id,
    client_id,
    action_name,
    working_brain_id,
    semantic_tags,
    action_metadata,
    action_result_summary,
    created_at,
    expires_at
  )
  VALUES (
    v_action_id,
    v_principal_id,
    v_client_id,
    v_action_name,
    NULLIF(trim(coalesce(working_brain_id_in, '')), ''),
    CASE WHEN jsonb_typeof(semantic_tags_in) = 'array' THEN semantic_tags_in ELSE '[]'::jsonb END,
    CASE WHEN jsonb_typeof(action_metadata_in) = 'object' THEN action_metadata_in ELSE '{}'::jsonb END,
    CASE WHEN jsonb_typeof(action_result_summary_in) = 'object' THEN action_result_summary_in ELSE '{}'::jsonb END,
    v_now,
    v_expires_at
  )
  ON CONFLICT (action_id) DO NOTHING
  RETURNING * INTO v_row;

  IF v_row.action_id IS NULL THEN
    SELECT * INTO v_existing
    FROM public.atax_action_context_records
    WHERE action_id = v_action_id
    FOR UPDATE;

    IF v_existing.action_id IS NOT NULL AND (
      v_existing.principal_id <> v_principal_id OR v_existing.client_id <> v_client_id
    ) THEN
      RETURN jsonb_build_object(
        'ok', false,
        'status', 'conflict',
        'error', 'action_id already bound to another principal or client'
      );
    END IF;

    RETURN jsonb_build_object(
      'ok', false,
      'status', 'duplicate',
      'error', 'action_id already registered'
    );
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'status', 'registered',
    'action_id', v_row.action_id,
    'principal_id', v_row.principal_id,
    'client_id', v_row.client_id,
    'action_name', v_row.action_name,
    'working_brain_id', v_row.working_brain_id,
    'semantic_tags', v_row.semantic_tags,
    'created_at', v_row.created_at,
    'expires_at', v_row.expires_at
  );
END;
$$;

-- Principal-scoped lookup of a request-scoped action context record.
-- Enforces ownership and four-hour expiration without leaking cross-client records.
CREATE OR REPLACE FUNCTION public.atax_context_action_get_v1(
  action_id_in text,
  principal_id_in text,
  client_id_in text DEFAULT ''
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_action_id text := trim(coalesce(action_id_in, ''));
  v_principal_id text := trim(coalesce(principal_id_in, ''));
  v_client_id text := trim(coalesce(client_id_in, ''));
  v_now timestamptz := now();
  v_row public.atax_action_context_records%ROWTYPE;
BEGIN
  IF v_action_id = '' OR v_principal_id = '' THEN
    RETURN jsonb_build_object('found', false, 'status', 'not_found');
  END IF;

  SELECT * INTO v_row
  FROM public.atax_action_context_records
  WHERE action_id = v_action_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('found', false, 'status', 'not_found');
  END IF;

  IF v_row.principal_id <> v_principal_id OR v_row.client_id <> v_client_id THEN
    RETURN jsonb_build_object('found', false, 'status', 'forbidden');
  END IF;

  IF v_row.expires_at <= v_now THEN
    DELETE FROM public.atax_action_context_records WHERE action_id = v_row.action_id;
    RETURN jsonb_build_object(
      'found', false,
      'status', 'expired',
      'expired_at', v_row.expires_at
    );
  END IF;

  UPDATE public.atax_action_context_records
  SET last_accessed_at = v_now
  WHERE action_id = v_row.action_id;

  RETURN jsonb_build_object(
    'found', true,
    'status', 'ok',
    'record', jsonb_build_object(
      'action_id', v_row.action_id,
      'principal_id', v_row.principal_id,
      'client_id', v_row.client_id,
      'action_name', v_row.action_name,
      'working_brain_id', v_row.working_brain_id,
      'semantic_tags', v_row.semantic_tags,
      'action_metadata', v_row.action_metadata,
      'action_result_summary', v_row.action_result_summary,
      'created_at', v_row.created_at,
      'expires_at', v_row.expires_at,
      'last_accessed_at', v_now
    )
  );
END;
$$;

-- Principal-scoped cache lookup for context retrieval decisions.
CREATE OR REPLACE FUNCTION public.atax_context_cache_get_v1(
  cache_key_in text,
  principal_id_in text,
  client_id_in text DEFAULT ''
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_cache_key text := trim(coalesce(cache_key_in, ''));
  v_principal_id text := trim(coalesce(principal_id_in, ''));
  v_client_id text := trim(coalesce(client_id_in, ''));
  v_now timestamptz := now();
  v_row public.atax_context_retrieval_cache%ROWTYPE;
BEGIN
  IF v_cache_key = '' OR v_principal_id = '' THEN
    RETURN jsonb_build_object('hit', false);
  END IF;

  SELECT * INTO v_row
  FROM public.atax_context_retrieval_cache
  WHERE cache_key = v_cache_key
    AND principal_id = v_principal_id
    AND client_id = v_client_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('hit', false);
  END IF;

  IF v_row.expires_at <= v_now THEN
    DELETE FROM public.atax_context_retrieval_cache WHERE cache_key = v_row.cache_key;
    RETURN jsonb_build_object('hit', false, 'expired', true);
  END IF;

  UPDATE public.atax_context_retrieval_cache
  SET hit_count = hit_count + 1,
      last_hit_at = v_now
  WHERE cache_key = v_row.cache_key;

  RETURN jsonb_build_object(
    'hit', true,
    'record', jsonb_build_object(
      'cache_key', v_row.cache_key,
      'lookup_mode', v_row.lookup_mode,
      'action_id', v_row.action_id,
      'working_brain_id', v_row.working_brain_id,
      'input_fingerprint', v_row.input_fingerprint,
      'source_revisions', v_row.source_revisions,
      'retrieval_spec', v_row.retrieval_spec,
      'context_payload', v_row.context_payload,
      'created_at', v_row.created_at,
      'expires_at', v_row.expires_at,
      'hit_count', v_row.hit_count + 1
    )
  );
END;
$$;

-- Atomic principal-scoped cache write for context retrieval decisions.
CREATE OR REPLACE FUNCTION public.atax_context_cache_put_v1(
  cache_key_in text,
  principal_id_in text,
  lookup_mode_in text,
  input_fingerprint_in text,
  source_revisions_in jsonb,
  retrieval_spec_in jsonb,
  context_payload_in jsonb,
  client_id_in text DEFAULT '',
  action_id_in text DEFAULT NULL,
  working_brain_id_in text DEFAULT NULL,
  ttl_seconds_in integer DEFAULT 14400
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_cache_key text := trim(coalesce(cache_key_in, ''));
  v_principal_id text := trim(coalesce(principal_id_in, ''));
  v_client_id text := trim(coalesce(client_id_in, ''));
  v_lookup_mode text := trim(coalesce(lookup_mode_in, ''));
  v_ttl_seconds integer := greatest(60, least(coalesce(ttl_seconds_in, 14400), 86400));
  v_now timestamptz := now();
  v_expires_at timestamptz := v_now + make_interval(secs => v_ttl_seconds);
  v_written_key text;
BEGIN
  IF char_length(v_cache_key) < 8 OR char_length(v_cache_key) > 160 THEN
    RAISE EXCEPTION 'Invalid cache_key';
  END IF;
  IF v_principal_id = '' THEN
    RAISE EXCEPTION 'Invalid principal_id';
  END IF;
  IF v_lookup_mode NOT IN ('action', 'query') THEN
    RAISE EXCEPTION 'Invalid lookup_mode';
  END IF;

  DELETE FROM public.atax_context_retrieval_cache
  WHERE cache_key IN (
    SELECT cache_key
    FROM public.atax_context_retrieval_cache
    WHERE expires_at <= v_now
    LIMIT 100
  );

  INSERT INTO public.atax_context_retrieval_cache (
    cache_key,
    principal_id,
    client_id,
    lookup_mode,
    action_id,
    working_brain_id,
    input_fingerprint,
    source_revisions,
    retrieval_spec,
    context_payload,
    created_at,
    expires_at,
    hit_count
  )
  VALUES (
    v_cache_key,
    v_principal_id,
    v_client_id,
    v_lookup_mode,
    NULLIF(trim(coalesce(action_id_in, '')), ''),
    NULLIF(trim(coalesce(working_brain_id_in, '')), ''),
    trim(coalesce(input_fingerprint_in, '')),
    CASE WHEN jsonb_typeof(source_revisions_in) = 'object' THEN source_revisions_in ELSE '{}'::jsonb END,
    CASE WHEN jsonb_typeof(retrieval_spec_in) = 'object' THEN retrieval_spec_in ELSE '{}'::jsonb END,
    CASE WHEN jsonb_typeof(context_payload_in) = 'object' THEN context_payload_in ELSE '{}'::jsonb END,
    v_now,
    v_expires_at,
    0
  )
  ON CONFLICT (cache_key) DO UPDATE
  SET source_revisions = EXCLUDED.source_revisions,
      retrieval_spec = EXCLUDED.retrieval_spec,
      context_payload = EXCLUDED.context_payload,
      expires_at = EXCLUDED.expires_at,
      created_at = v_now
  WHERE public.atax_context_retrieval_cache.principal_id = EXCLUDED.principal_id
    AND public.atax_context_retrieval_cache.client_id = EXCLUDED.client_id
  RETURNING cache_key INTO v_written_key;

  IF v_written_key IS NULL THEN
    RETURN jsonb_build_object(
      'ok', false,
      'status', 'conflict',
      'error', 'cache_key belongs to another principal or client'
    );
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'cache_key', v_written_key,
    'expires_at', v_expires_at
  );
END;
$$;

-- Explicit expiry cleanup RPC for action-context records and retrieval cache.
CREATE OR REPLACE FUNCTION public.atax_context_expired_cleanup_v1(
  limit_in integer DEFAULT 500
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_limit integer := greatest(1, least(coalesce(limit_in, 500), 5000));
  v_now timestamptz := now();
  v_deleted_actions integer := 0;
  v_deleted_cache integer := 0;
BEGIN
  WITH doomed_actions AS (
    SELECT action_id
    FROM public.atax_action_context_records
    WHERE expires_at <= v_now
    LIMIT v_limit
  )
  DELETE FROM public.atax_action_context_records a
  USING doomed_actions d
  WHERE a.action_id = d.action_id;
  GET DIAGNOSTICS v_deleted_actions = ROW_COUNT;

  WITH doomed_cache AS (
    SELECT cache_key
    FROM public.atax_context_retrieval_cache
    WHERE expires_at <= v_now
    LIMIT v_limit
  )
  DELETE FROM public.atax_context_retrieval_cache c
  USING doomed_cache d
  WHERE c.cache_key = d.cache_key;
  GET DIAGNOSTICS v_deleted_cache = ROW_COUNT;

  RETURN jsonb_build_object(
    'ok', true,
    'deleted_action_records', v_deleted_actions,
    'deleted_cache_records', v_deleted_cache,
    'cleaned_at', v_now
  );
END;
$$;

REVOKE ALL ON FUNCTION public.atax_context_action_register_v1(text, text, text, text, text, jsonb, jsonb, jsonb, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.atax_context_action_get_v1(text, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.atax_context_cache_get_v1(text, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.atax_context_cache_put_v1(text, text, text, text, jsonb, jsonb, jsonb, text, text, text, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.atax_context_expired_cleanup_v1(integer) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.atax_context_action_register_v1(text, text, text, text, text, jsonb, jsonb, jsonb, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.atax_context_action_get_v1(text, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.atax_context_cache_get_v1(text, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.atax_context_cache_put_v1(text, text, text, text, jsonb, jsonb, jsonb, text, text, text, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.atax_context_expired_cleanup_v1(integer) TO service_role;
