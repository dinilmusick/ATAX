-- Migration for MCP-to-ATAX WorkSocket Agent Handoff
-- Target feature branch: feat/mcp-agent-socket-handoff
--
-- Adds durable handoff tracking, subtree-scoping trigger metadata, and
-- service_role-scoped RPCs (`atax_work_socket_handoff_enqueue_v1` and
-- `atax_work_socket_handoff_status_v1`).

CREATE TABLE IF NOT EXISTS public.atax_work_socket_handoffs (
  handoff_id text PRIMARY KEY,
  root_socket_type text NOT NULL,
  root_socket_id text NOT NULL,
  target_socket_type text NOT NULL,
  target_socket_id text NOT NULL,
  execution_mode text NOT NULL DEFAULT 'immediate_background',
  selection_strategy text NOT NULL DEFAULT 'auto_best_fit',
  selected_provider_id text,
  selected_model_id text,
  selected_account_alias text,
  requested_by_principal text NOT NULL,
  reason text,
  status text NOT NULL DEFAULT 'queued',
  periodic_attendance jsonb NOT NULL DEFAULT '{}'::jsonb,
  trigger_id text,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz
);

ALTER TABLE public.atax_work_socket_handoffs ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.atax_work_socket_handoffs FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.atax_work_socket_handoffs TO service_role;

CREATE INDEX IF NOT EXISTS idx_atax_work_socket_handoffs_root
  ON public.atax_work_socket_handoffs (root_socket_type, root_socket_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_atax_work_socket_handoffs_target
  ON public.atax_work_socket_handoffs (target_socket_type, target_socket_id, status);

DO $$
BEGIN
  IF to_regclass('public.atax_work_triggers') IS NOT NULL THEN
    ALTER TABLE public.atax_work_triggers
      ADD COLUMN IF NOT EXISTS handoff_id text,
      ADD COLUMN IF NOT EXISTS root_socket_type text,
      ADD COLUMN IF NOT EXISTS root_socket_id text,
      ADD COLUMN IF NOT EXISTS requested_by_principal text,
      ADD COLUMN IF NOT EXISTS cycle_depth integer NOT NULL DEFAULT 0;

    CREATE INDEX IF NOT EXISTS idx_atax_work_triggers_handoff_id
      ON public.atax_work_triggers (handoff_id, status, created_at DESC)
      WHERE handoff_id IS NOT NULL;

    CREATE INDEX IF NOT EXISTS idx_atax_work_triggers_root_socket
      ON public.atax_work_triggers (root_socket_type, root_socket_id, status, priority)
      WHERE root_socket_id IS NOT NULL;
  END IF;
END
$$;

CREATE OR REPLACE FUNCTION public.atax_work_socket_handoff_enqueue_v1(
  p_handoff jsonb,
  p_trigger jsonb DEFAULT '{}'::jsonb
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_handoff_id text;
  v_root_socket_type text;
  v_root_socket_id text;
  v_target_socket_type text;
  v_target_socket_id text;
  v_execution_mode text;
  v_selection_strategy text;
  v_provider_id text;
  v_model_id text;
  v_account_alias text;
  v_principal text;
  v_reason text;
  v_status text;
  v_periodic jsonb;
  v_cycle_depth integer;
  v_priority numeric;
  v_expires_at timestamptz;
  v_trigger_payload jsonb;
  v_trigger_metadata jsonb;
  v_trigger_id text := NULL;
  v_trigger_row jsonb := NULL;
  v_handoff_row public.atax_work_socket_handoffs;
BEGIN
  IF p_handoff IS NULL OR jsonb_typeof(p_handoff) <> 'object' THEN
    RAISE EXCEPTION 'p_handoff must be a JSON object';
  END IF;

  v_handoff_id := COALESCE(NULLIF(trim(p_handoff->>'handoff_id'), ''), gen_random_uuid()::text);
  v_target_socket_type := lower(COALESCE(NULLIF(trim(p_handoff->>'target_socket_type'), ''), ''));
  v_target_socket_id := COALESCE(NULLIF(trim(p_handoff->>'target_socket_id'), ''), '');
  v_root_socket_type := lower(COALESCE(NULLIF(trim(p_handoff->>'root_socket_type'), ''), v_target_socket_type));
  v_root_socket_id := COALESCE(NULLIF(trim(p_handoff->>'root_socket_id'), ''), v_target_socket_id);
  v_execution_mode := COALESCE(NULLIF(trim(p_handoff->>'execution_mode'), ''), 'immediate_background');
  v_selection_strategy := COALESCE(NULLIF(trim(p_handoff->>'selection_strategy'), ''), 'auto_best_fit');
  v_provider_id := NULLIF(trim(COALESCE(p_handoff->>'selected_provider_id', '')), '');
  v_model_id := NULLIF(trim(COALESCE(p_handoff->>'selected_model_id', '')), '');
  v_account_alias := NULLIF(trim(COALESCE(p_handoff->>'selected_account_alias', '')), '');
  v_principal := COALESCE(NULLIF(trim(p_handoff->>'requested_by_principal'), ''), '');
  v_reason := NULLIF(trim(COALESCE(p_handoff->>'reason', '')), '');
  v_status := COALESCE(NULLIF(trim(p_handoff->>'status'), ''), CASE WHEN v_execution_mode = 'attach_only' THEN 'attached' ELSE 'queued' END);
  v_periodic := COALESCE(p_handoff->'periodic_attendance', '{}'::jsonb);
  v_cycle_depth := GREATEST(COALESCE((p_trigger->>'cycle_depth')::integer, (p_handoff->>'cycle_depth')::integer, 0), 0);

  IF v_target_socket_type = '' OR v_target_socket_id = '' THEN
    RAISE EXCEPTION 'target_socket_type and target_socket_id are required';
  END IF;
  IF v_principal = '' THEN
    RAISE EXCEPTION 'requested_by_principal is required';
  END IF;

  IF v_execution_mode <> 'attach_only' AND to_regclass('public.atax_work_triggers') IS NOT NULL THEN
    v_priority := GREATEST(COALESCE((p_trigger->>'priority')::numeric, 80), 0);
    v_expires_at := CASE
      WHEN NULLIF(trim(COALESCE(p_trigger->>'expires_at', '')), '') IS NOT NULL
        THEN (p_trigger->>'expires_at')::timestamptz
      ELSE now() + interval '4 hours'
    END;
    v_trigger_payload := COALESCE(p_trigger->'payload', '{}'::jsonb) || jsonb_build_object(
      'handoffId', v_handoff_id,
      'socketType', v_target_socket_type,
      'socketId', v_target_socket_id,
      'rootSocketType', v_root_socket_type,
      'rootSocketId', v_root_socket_id,
      'requestedByPrincipal', v_principal,
      'cycleDepth', v_cycle_depth
    );
    v_trigger_metadata := COALESCE(p_trigger->'metadata', '{}'::jsonb) || jsonb_build_object(
      'handoff_id', v_handoff_id,
      'root_socket_type', v_root_socket_type,
      'root_socket_id', v_root_socket_id,
      'requested_by_principal', v_principal,
      'cycle_depth', v_cycle_depth
    );

    EXECUTE $sql$
      INSERT INTO public.atax_work_triggers (
        trigger_type,
        payload,
        priority,
        expires_at,
        work_socket_type,
        work_socket_id,
        metadata,
        handoff_id,
        root_socket_type,
        root_socket_id,
        requested_by_principal,
        cycle_depth
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
      RETURNING trigger_id::text, to_jsonb(atax_work_triggers.*)
    $sql$
    INTO v_trigger_id, v_trigger_row
    USING
      'work_socket_handoff',
      v_trigger_payload,
      v_priority,
      v_expires_at,
      v_target_socket_type,
      v_target_socket_id,
      v_trigger_metadata,
      v_handoff_id,
      v_root_socket_type,
      v_root_socket_id,
      v_principal,
      v_cycle_depth;
  END IF;

  INSERT INTO public.atax_work_socket_handoffs (
    handoff_id,
    root_socket_type,
    root_socket_id,
    target_socket_type,
    target_socket_id,
    execution_mode,
    selection_strategy,
    selected_provider_id,
    selected_model_id,
    selected_account_alias,
    requested_by_principal,
    reason,
    status,
    periodic_attendance,
    trigger_id,
    updated_at
  ) VALUES (
    v_handoff_id,
    v_root_socket_type,
    v_root_socket_id,
    v_target_socket_type,
    v_target_socket_id,
    v_execution_mode,
    v_selection_strategy,
    v_provider_id,
    v_model_id,
    v_account_alias,
    v_principal,
    v_reason,
    v_status,
    v_periodic,
    v_trigger_id,
    now()
  )
  ON CONFLICT (handoff_id) DO UPDATE SET
    status = EXCLUDED.status,
    trigger_id = COALESCE(EXCLUDED.trigger_id, public.atax_work_socket_handoffs.trigger_id),
    selected_provider_id = COALESCE(EXCLUDED.selected_provider_id, public.atax_work_socket_handoffs.selected_provider_id),
    selected_model_id = COALESCE(EXCLUDED.selected_model_id, public.atax_work_socket_handoffs.selected_model_id),
    selected_account_alias = COALESCE(EXCLUDED.selected_account_alias, public.atax_work_socket_handoffs.selected_account_alias),
    periodic_attendance = EXCLUDED.periodic_attendance,
    updated_at = now()
  RETURNING * INTO v_handoff_row;

  RETURN jsonb_build_object(
    'handoff_id', v_handoff_row.handoff_id,
    'trigger_id', v_trigger_id,
    'handoff', to_jsonb(v_handoff_row),
    'trigger', v_trigger_row
  );
END;
$$;

REVOKE ALL ON FUNCTION public.atax_work_socket_handoff_enqueue_v1(jsonb, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.atax_work_socket_handoff_enqueue_v1(jsonb, jsonb) TO service_role;

CREATE OR REPLACE FUNCTION public.atax_work_socket_handoff_status_v1(
  p_handoff_id text DEFAULT NULL,
  p_root_socket_id text DEFAULT NULL,
  p_socket_id text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_handoff_id text := NULLIF(trim(COALESCE(p_handoff_id, '')), '');
  v_root_socket_id text := NULLIF(trim(COALESCE(p_root_socket_id, '')), '');
  v_socket_id text := NULLIF(trim(COALESCE(p_socket_id, '')), '');
  v_handoffs jsonb := '[]'::jsonb;
  v_primary_handoff jsonb := NULL;
  v_triggers jsonb := '[]'::jsonb;
  v_agents jsonb := '[]'::jsonb;
  v_trigger_counts jsonb := '{}'::jsonb;
  v_effective_root text;
  v_effective_socket text;
BEGIN
  IF v_handoff_id IS NULL AND v_root_socket_id IS NULL AND v_socket_id IS NULL THEN
    RAISE EXCEPTION 'At least one of p_handoff_id, p_root_socket_id, or p_socket_id is required';
  END IF;

  SELECT COALESCE(jsonb_agg(to_jsonb(h) ORDER BY h.created_at DESC), '[]'::jsonb)
  INTO v_handoffs
  FROM (
    SELECT *
    FROM public.atax_work_socket_handoffs
    WHERE (v_handoff_id IS NULL OR handoff_id = v_handoff_id)
      AND (v_root_socket_id IS NULL OR root_socket_id = v_root_socket_id)
      AND (v_socket_id IS NULL OR target_socket_id = v_socket_id)
    ORDER BY created_at DESC
    LIMIT 25
  ) h;

  IF jsonb_array_length(v_handoffs) > 0 THEN
    v_primary_handoff := v_handoffs->0;
  END IF;

  v_effective_root := COALESCE(v_root_socket_id, NULLIF(v_primary_handoff->>'root_socket_id', ''));
  v_effective_socket := COALESCE(v_socket_id, NULLIF(v_primary_handoff->>'target_socket_id', ''));

  IF to_regclass('public.atax_work_triggers') IS NOT NULL THEN
    EXECUTE $sql$
      SELECT COALESCE(jsonb_agg(to_jsonb(t) ORDER BY t.created_at DESC), '[]'::jsonb)
      FROM (
        SELECT *
        FROM public.atax_work_triggers
        WHERE ($1 IS NOT NULL AND handoff_id = $1)
           OR ($2 IS NOT NULL AND root_socket_id = $2)
           OR ($3 IS NOT NULL AND work_socket_id = $3)
        ORDER BY created_at DESC
        LIMIT 50
      ) t
    $sql$
    INTO v_triggers
    USING v_handoff_id, v_effective_root, v_effective_socket;

    SELECT COALESCE(jsonb_object_agg(status, cnt), '{}'::jsonb)
    INTO v_trigger_counts
    FROM (
      SELECT elem->>'status' AS status, count(*)::integer AS cnt
      FROM jsonb_array_elements(v_triggers) elem
      GROUP BY elem->>'status'
    ) counts;
  END IF;

  IF to_regclass('public.atax_agent_instances') IS NOT NULL THEN
    EXECUTE $sql$
      SELECT COALESCE(jsonb_agg(to_jsonb(a) ORDER BY a.updated_at DESC), '[]'::jsonb)
      FROM (
        SELECT agent_id, provider_id, model_id, account_alias, status, socket_type, socket_id, attached_at, completed_at, updated_at
        FROM public.atax_agent_instances
        WHERE ($1 IS NOT NULL AND socket_id = $1)
           OR ($2 IS NOT NULL AND socket_id = $2)
        ORDER BY updated_at DESC
        LIMIT 25
      ) a
    $sql$
    INTO v_agents
    USING v_effective_socket, v_effective_root;
  END IF;

  RETURN jsonb_build_object(
    'handoff', v_primary_handoff,
    'handoffs', v_handoffs,
    'triggers', v_triggers,
    'trigger_counts', v_trigger_counts,
    'attached_agents', v_agents
  );
END;
$$;

REVOKE ALL ON FUNCTION public.atax_work_socket_handoff_status_v1(text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.atax_work_socket_handoff_status_v1(text, text, text) TO service_role;
