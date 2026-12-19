-- Agora destructive-action confirmation requests (e.g. whole-repository deletion)
CREATE TABLE IF NOT EXISTS public.agora_approval_requests (
  id text PRIMARY KEY,
  owner_subject text NOT NULL DEFAULT 'atax-operator',
  action_type text NOT NULL,
  title text NOT NULL,
  description text NOT NULL DEFAULT '',
  target_resource text NOT NULL,
  account_alias text,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  status text NOT NULL DEFAULT 'pending',
  requested_by text NOT NULL DEFAULT 'mcp-client',
  reason text NOT NULL DEFAULT '',
  decision_by text,
  decision_at timestamptz,
  decision_note text,
  execution_result jsonb,
  error_message text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_agora_approval_requests_status_created
  ON public.agora_approval_requests (status, created_at DESC);
