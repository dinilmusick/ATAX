-- Reconciled migration: Hybrid Browser Automation & Unified Credential / Account Groups
-- NOTE: Extending existing atax_private.provider_accounts, vault.secrets, and public.atax_local_workers.
-- Do not apply directly to production without operator review and schema reconciliation.

BEGIN;

-- ============================================================================
-- 1. Account Groups & Unified Credential Vault Extensions
-- ============================================================================

CREATE TABLE IF NOT EXISTS atax_private.account_groups (
  group_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_subject text NOT NULL,
  display_name text NOT NULL CHECK (char_length(display_name) BETWEEN 1 AND 120),
  primary_provider text NOT NULL DEFAULT 'custom'
    CHECK (primary_provider IN ('google', 'meta', 'github', 'custom')),
  canonical_subject text,
  email_hint text,
  avatar_url text,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Verified provider identity uniqueness per owner (never merge solely by email_hint)
CREATE UNIQUE INDEX IF NOT EXISTS idx_atax_account_groups_verified_subject
  ON atax_private.account_groups (owner_subject, primary_provider, canonical_subject)
  WHERE canonical_subject IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_atax_account_groups_owner
  ON atax_private.account_groups (owner_subject, updated_at DESC);

ALTER TABLE atax_private.account_groups ENABLE ROW LEVEL SECURITY;

-- Extend existing atax_private.provider_accounts without breaking GitHub or existing rows
ALTER TABLE atax_private.provider_accounts
  ADD COLUMN IF NOT EXISTS account_group_id uuid REFERENCES atax_private.account_groups(group_id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS identity_provider text,
  ADD COLUMN IF NOT EXISTS identity_subject text,
  ADD COLUMN IF NOT EXISTS credential_type text NOT NULL DEFAULT 'api_key',
  ADD COLUMN IF NOT EXISTS credential_version integer NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS revoked_at timestamptz;

CREATE TABLE IF NOT EXISTS atax_private.provider_credentials (
  credential_ref text PRIMARY KEY,
  owner_subject text NOT NULL,
  group_id uuid REFERENCES atax_private.account_groups(group_id) ON DELETE SET NULL,
  provider text NOT NULL,
  alias text NOT NULL,
  credential_type text NOT NULL
    CHECK (credential_type IN ('password', 'oauth', 'api_key', 'service_account', 'provider_custom')),
  vault_secret_id uuid NOT NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  status text NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'rotated', 'revoked', 'deleted')),
  allowed_scopes text[] NOT NULL DEFAULT ARRAY[]::text[],
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  rotated_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_atax_provider_credentials_owner
  ON atax_private.provider_credentials (owner_subject, provider, status);

ALTER TABLE atax_private.provider_credentials ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS atax_private.provider_service_connections (
  connection_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_subject text NOT NULL,
  group_id uuid REFERENCES atax_private.account_groups(group_id) ON DELETE SET NULL,
  provider_account_id uuid REFERENCES atax_private.provider_accounts(id) ON DELETE SET NULL,
  provider text NOT NULL,
  service_key text NOT NULL,
  display_label text NOT NULL,
  auth_mode text NOT NULL DEFAULT 'oauth'
    CHECK (auth_mode IN ('oauth', 'api_key', 'service_account', 'password', 'custom')),
  granted_scopes text[] NOT NULL DEFAULT ARRAY[]::text[],
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('connected', 'pending', 'expired', 'revoked', 'error')),
  credential_ref text REFERENCES atax_private.provider_credentials(credential_ref) ON DELETE SET NULL,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  last_verified_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_atax_service_connections_owner_group
  ON atax_private.provider_service_connections (owner_subject, group_id, service_key);

ALTER TABLE atax_private.provider_service_connections ENABLE ROW LEVEL SECURITY;

-- ============================================================================
-- 2. Hybrid Browser Sessions, Fenced Leases & Human Interventions
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.browser_sessions (
  session_id text PRIMARY KEY,
  owner_subject text NOT NULL,
  request_id text,
  work_socket_id uuid,
  provider text NOT NULL CHECK (provider IN ('atax_remote', 'cloudflare_browser_run')),
  worker_id text,
  provider_session_id text,
  status text NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued', 'starting', 'active', 'paused_for_user', 'recovering', 'closing', 'closed', 'failed')),
  lease_epoch integer NOT NULL DEFAULT 0 CHECK (lease_epoch >= 0),
  lease_worker_id text,
  lease_acquired_at timestamptz,
  lease_expires_at timestamptz,
  checkpoint jsonb,
  workflow_step text,
  recovery_metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  credential_refs text[] NOT NULL DEFAULT ARRAY[]::text[],
  intervention_metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT (now() + interval '2 hours')
);

CREATE INDEX IF NOT EXISTS idx_browser_sessions_owner_status
  ON public.browser_sessions (owner_subject, status, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_browser_sessions_worker
  ON public.browser_sessions (worker_id, status)
  WHERE worker_id IS NOT NULL;

ALTER TABLE public.browser_sessions ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS public.browser_interventions (
  intervention_id text PRIMARY KEY,
  session_id text NOT NULL REFERENCES public.browser_sessions(session_id) ON DELETE CASCADE,
  owner_subject text NOT NULL,
  reason text NOT NULL
    CHECK (reason IN ('authentication', 'mfa', 'captcha', 'passkey', 'consent', 'unexpected_state', 'sensitive_confirmation', 'unsupported_interaction')),
  instructions text NOT NULL,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'in_progress', 'completed', 'failed', 'expired')),
  viewer_capability_ref text NOT NULL,
  resolution_note text,
  verified_checkpoint jsonb,
  requested_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz,
  expires_at timestamptz NOT NULL DEFAULT (now() + interval '15 minutes')
);

CREATE INDEX IF NOT EXISTS idx_browser_interventions_session
  ON public.browser_interventions (session_id, status, requested_at DESC);

ALTER TABLE public.browser_interventions ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS public.browser_session_events (
  event_id bigserial PRIMARY KEY,
  session_id text NOT NULL REFERENCES public.browser_sessions(session_id) ON DELETE CASCADE,
  lease_epoch integer NOT NULL DEFAULT 0,
  event_type text NOT NULL,
  actor_type text NOT NULL CHECK (actor_type IN ('worker', 'user', 'coordinator', 'provider')),
  actor_id text NOT NULL,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_browser_session_events_session
  ON public.browser_session_events (session_id, event_id DESC);

ALTER TABLE public.browser_session_events ENABLE ROW LEVEL SECURITY;

-- ============================================================================
-- 3. Atomic Fenced Lease RPCs for Browser Session Continuity & Failover
-- ============================================================================

CREATE OR REPLACE FUNCTION public.atax_browser_claim_lease_v1(
  session_id_in text,
  worker_id_in text,
  provider_in text,
  lease_seconds_in integer DEFAULT 60,
  expected_epoch_in integer DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_row public.browser_sessions%ROWTYPE;
  v_now timestamptz := now();
  v_lease_secs integer := GREATEST(10, LEAST(COALESCE(lease_seconds_in, 60), 600));
BEGIN
  SELECT * INTO v_row
  FROM public.browser_sessions
  WHERE session_id = session_id_in
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('claimed', false, 'reason', 'session_not_found');
  END IF;

  IF v_row.status IN ('closed', 'failed') THEN
    RETURN jsonb_build_object('claimed', false, 'reason', 'session_terminal', 'status', v_row.status);
  END IF;

  IF expected_epoch_in IS NOT NULL AND v_row.lease_epoch <> expected_epoch_in THEN
    RETURN jsonb_build_object(
      'claimed', false,
      'reason', 'epoch_mismatch',
      'currentEpoch', v_row.lease_epoch
    );
  END IF;

  IF v_row.lease_worker_id IS NOT NULL
     AND v_row.lease_worker_id <> worker_id_in
     AND v_row.lease_expires_at IS NOT NULL
     AND v_row.lease_expires_at > v_now THEN
    RETURN jsonb_build_object(
      'claimed', false,
      'reason', 'lease_active',
      'currentWorkerId', v_row.lease_worker_id,
      'leaseExpiresAt', v_row.lease_expires_at,
      'currentEpoch', v_row.lease_epoch
    );
  END IF;

  UPDATE public.browser_sessions
  SET provider = provider_in,
      worker_id = worker_id_in,
      lease_epoch = v_row.lease_epoch + 1,
      lease_worker_id = worker_id_in,
      lease_acquired_at = v_now,
      lease_expires_at = v_now + make_interval(secs => v_lease_secs),
      updated_at = v_now
  WHERE session_id = session_id_in
  RETURNING * INTO v_row;

  RETURN jsonb_build_object(
    'claimed', true,
    'sessionId', v_row.session_id,
    'workerId', v_row.lease_worker_id,
    'epoch', v_row.lease_epoch,
    'acquiredAt', v_row.lease_acquired_at,
    'expiresAt', v_row.lease_expires_at
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.atax_browser_heartbeat_lease_v1(
  session_id_in text,
  worker_id_in text,
  lease_epoch_in integer,
  lease_seconds_in integer DEFAULT 60,
  checkpoint_in jsonb DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_row public.browser_sessions%ROWTYPE;
  v_now timestamptz := now();
  v_lease_secs integer := GREATEST(10, LEAST(COALESCE(lease_seconds_in, 60), 600));
BEGIN
  SELECT * INTO v_row
  FROM public.browser_sessions
  WHERE session_id = session_id_in
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'session_not_found');
  END IF;

  IF v_row.lease_epoch <> lease_epoch_in OR v_row.lease_worker_id IS DISTINCT FROM worker_id_in THEN
    RETURN jsonb_build_object(
      'ok', false,
      'reason', 'stale_lease_fenced',
      'currentEpoch', v_row.lease_epoch,
      'currentWorkerId', v_row.lease_worker_id
    );
  END IF;

  UPDATE public.browser_sessions
  SET lease_expires_at = v_now + make_interval(secs => v_lease_secs),
      checkpoint = COALESCE(checkpoint_in, checkpoint),
      updated_at = v_now
  WHERE session_id = session_id_in
  RETURNING * INTO v_row;

  RETURN jsonb_build_object(
    'ok', true,
    'sessionId', v_row.session_id,
    'epoch', v_row.lease_epoch,
    'expiresAt', v_row.lease_expires_at
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.atax_browser_release_lease_v1(
  session_id_in text,
  worker_id_in text,
  lease_epoch_in integer,
  next_status_in text DEFAULT 'recovering'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_row public.browser_sessions%ROWTYPE;
  v_now timestamptz := now();
BEGIN
  SELECT * INTO v_row
  FROM public.browser_sessions
  WHERE session_id = session_id_in
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('released', false, 'reason', 'session_not_found');
  END IF;

  IF v_row.lease_epoch <> lease_epoch_in OR v_row.lease_worker_id IS DISTINCT FROM worker_id_in THEN
    RETURN jsonb_build_object(
      'released', false,
      'reason', 'stale_lease_fenced',
      'currentEpoch', v_row.lease_epoch
    );
  END IF;

  UPDATE public.browser_sessions
  SET lease_worker_id = NULL,
      lease_expires_at = v_now,
      status = CASE
        WHEN next_status_in IN ('queued', 'recovering', 'closing', 'closed', 'failed') THEN next_status_in
        ELSE 'recovering'
      END,
      updated_at = v_now
  WHERE session_id = session_id_in
  RETURNING * INTO v_row;

  RETURN jsonb_build_object(
    'released', true,
    'sessionId', v_row.session_id,
    'status', v_row.status,
    'epoch', v_row.lease_epoch
  );
END;
$$;

COMMIT;
