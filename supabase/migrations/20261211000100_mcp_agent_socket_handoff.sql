-- Foundation migration for MCP-to-ATAX WorkSocket Agent Handoff
-- Target feature branch: feat/mcp-agent-socket-handoff
--
-- Adds durable handoff tracking and subtree-scoping metadata without altering
-- existing RPC privileges until the implementing PR enables and verifies the
-- SQL RPC blueprints below.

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

-- TODO(handoff): Implement and grant (service_role only) the scoped RPC pair below:
--
-- 1. `public.atax_work_socket_handoff_enqueue_v1(p_handoff jsonb, p_trigger jsonb) RETURNS jsonb`
--    - Atomically inserts into `public.atax_work_socket_handoffs` and enqueues the
--      corresponding `public.atax_work_triggers` row (`trigger_type = 'work_socket_handoff'`)
--      using balanced worker affinity when available.
--    - `REVOKE ALL ON FUNCTION ... FROM PUBLIC, anon, authenticated;`
--    - `GRANT EXECUTE ON FUNCTION ... TO service_role;`
--
-- 2. `public.atax_work_socket_handoff_status_v1(p_handoff_id text DEFAULT NULL, p_root_socket_id text DEFAULT NULL, p_socket_id text DEFAULT NULL) RETURNS jsonb`
--    - Aggregates the handoff record, associated `atax_work_triggers`, and active
--      `atax_agent_instances` without overflowing Cloudflare subrequest budgets.
--    - `REVOKE ALL ON FUNCTION ... FROM PUBLIC, anon, authenticated;`
--    - `GRANT EXECUTE ON FUNCTION ... TO service_role;`
