-- Restore the capability-usage persistence contract consumed by the live ATAX MCP
-- provider-account, routing, and capability-overview implementations.
-- Secrets are never stored here; only normalized provider quota snapshots are persisted.

CREATE TABLE IF NOT EXISTS public.capability_usage_snapshots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_subject text NOT NULL,
  provider text NOT NULL,
  alias text NOT NULL,
  capability text NOT NULL,
  snapshot jsonb NOT NULL DEFAULT '{}'::jsonb,
  observed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (owner_subject, provider, alias, capability)
);

CREATE INDEX IF NOT EXISTS idx_capability_usage_snapshots_owner
  ON public.capability_usage_snapshots(owner_subject, provider, alias, capability);

CREATE INDEX IF NOT EXISTS idx_capability_usage_snapshots_observed
  ON public.capability_usage_snapshots(observed_at DESC);

ALTER TABLE public.capability_usage_snapshots ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.capability_usage_snapshots FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.capability_usage_snapshots TO service_role;

DROP FUNCTION IF EXISTS public.atax_mcp_upsert_capability_usage_v1(text, text, text, text, jsonb);
DROP FUNCTION IF EXISTS public.atax_mcp_capability_usage_list_v1(text);

CREATE OR REPLACE FUNCTION public.atax_mcp_upsert_capability_usage_v1(
  owner_subject_in text,
  provider_in text,
  alias_in text,
  capability_in text,
  snapshot_in jsonb
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_row public.capability_usage_snapshots%ROWTYPE;
  v_provider text := lower(btrim(coalesce(provider_in, '')));
  v_alias text := upper(btrim(coalesce(alias_in, '')));
  v_capability text := lower(btrim(coalesce(capability_in, '')));
  v_snapshot jsonb := CASE
    WHEN jsonb_typeof(coalesce(snapshot_in, '{}'::jsonb)) = 'object'
      THEN coalesce(snapshot_in, '{}'::jsonb)
    ELSE '{}'::jsonb
  END;
  v_observed_at timestamptz;
BEGIN
  IF nullif(btrim(coalesce(owner_subject_in, '')), '') IS NULL THEN
    RAISE EXCEPTION 'owner_subject is required';
  END IF;
  IF v_provider = '' OR v_provider !~ '^[a-z0-9][a-z0-9._-]{0,63}$' THEN
    RAISE EXCEPTION 'Invalid provider';
  END IF;
  IF v_alias = '' OR v_alias !~ '^[A-Z0-9][A-Z0-9._-]{0,47}$' THEN
    RAISE EXCEPTION 'Invalid account alias';
  END IF;
  IF v_capability = '' OR v_capability !~ '^[a-z0-9][a-z0-9._-]{0,63}$' THEN
    RAISE EXCEPTION 'Invalid capability';
  END IF;

  BEGIN
    v_observed_at := nullif(v_snapshot->>'observed_at', '')::timestamptz;
  EXCEPTION WHEN others THEN
    v_observed_at := NULL;
  END;

  INSERT INTO public.capability_usage_snapshots (
    owner_subject, provider, alias, capability, snapshot, observed_at, updated_at
  )
  VALUES (
    btrim(owner_subject_in), v_provider, v_alias, v_capability, v_snapshot, v_observed_at, now()
  )
  ON CONFLICT (owner_subject, provider, alias, capability) DO UPDATE
    SET snapshot = EXCLUDED.snapshot,
        observed_at = EXCLUDED.observed_at,
        updated_at = now()
  RETURNING * INTO v_row;

  RETURN jsonb_build_object(
    'id', v_row.id,
    'owner_subject', v_row.owner_subject,
    'provider', v_row.provider,
    'alias', v_row.alias,
    'capability', v_row.capability,
    'snapshot', v_row.snapshot,
    'observed_at', v_row.observed_at,
    'created_at', v_row.created_at,
    'updated_at', v_row.updated_at
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.atax_mcp_capability_usage_list_v1(
  owner_subject_in text
) RETURNS SETOF jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT
    s.snapshot
    || jsonb_build_object(
      'provider', s.provider,
      'alias', s.alias,
      'capability', s.capability,
      'observed_at', s.observed_at,
      'updated_at', s.updated_at
    )
  FROM public.capability_usage_snapshots s
  WHERE s.owner_subject = btrim(owner_subject_in)
  ORDER BY s.provider, s.alias, s.capability;
$$;

REVOKE ALL ON FUNCTION public.atax_mcp_upsert_capability_usage_v1(text, text, text, text, jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.atax_mcp_capability_usage_list_v1(text) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION public.atax_mcp_upsert_capability_usage_v1(text, text, text, text, jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.atax_mcp_capability_usage_list_v1(text) TO service_role;

NOTIFY pgrst, 'reload schema';
