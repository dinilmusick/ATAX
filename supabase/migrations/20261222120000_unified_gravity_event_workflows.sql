-- =============================================================================
-- Migration: 20261222120000_unified_gravity_event_workflows.sql
--
-- Extends existing ATAX workflow durability and dispatch tables for PR #2050:
--   1. Durable workflow admission metadata on `capability_workflow_runs`
--      (correlation_id, idempotency_key, inputs_snapshot, budgets, admitted_at,
--       execution_mode, and 'admitted'/'cancelled' statuses).
--   2. Unified Gravity compute provenance on `workflow_node_dispatches`
--      (gravity_profile_id, selected_provider, selected_account,
--       selected_resource_id, execution_evidence) and expanded `target_class`
--      supporting remote_device, non_repo_ci, cloud_sandbox, cloudflare_worker,
--      atax_deployment, cloud_remote, and persistent_hosting.
--   3. Lightweight transactional wake-up outbox (`workflow_event_outbox`)
--      carrying ONLY small reference identifiers (never full workflow payloads).
--   4. Atomic SECURITY DEFINER RPCs for durable admission, outbox polling/ack,
--      and consumer-filtered atomic dispatch claims (`FOR UPDATE SKIP LOCKED`).
--
-- Supabase remains strictly the durable state and transactional outbox
-- substrate — no heavy workflow execution or provider calls run in Edge
-- Functions.
-- =============================================================================

-- ---------------------------------------------------------------------------
-- 1. Extend capability_workflow_runs for durable admission & correlation
-- ---------------------------------------------------------------------------
ALTER TABLE public.capability_workflow_runs
  ADD COLUMN IF NOT EXISTS correlation_id TEXT,
  ADD COLUMN IF NOT EXISTS idempotency_key TEXT,
  ADD COLUMN IF NOT EXISTS inputs_snapshot JSONB NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS budgets JSONB NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS admitted_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS execution_mode TEXT NOT NULL DEFAULT 'sync';

ALTER TABLE public.capability_workflow_runs
  DROP CONSTRAINT IF EXISTS capability_workflow_runs_status_check;

ALTER TABLE public.capability_workflow_runs
  ADD CONSTRAINT capability_workflow_runs_status_check
  CHECK (status IN ('queued', 'admitted', 'running', 'completed', 'failed', 'blocked', 'timed_out', 'cancelled'));

CREATE INDEX IF NOT EXISTS idx_capability_workflow_runs_correlation
  ON public.capability_workflow_runs (owner_subject, correlation_id)
  WHERE correlation_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_capability_workflow_runs_owner_wf_idempotency
  ON public.capability_workflow_runs (owner_subject, workflow_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

-- ---------------------------------------------------------------------------
-- 2. Extend workflow_node_dispatches for Gravity provenance & consumer classes
-- ---------------------------------------------------------------------------
ALTER TABLE public.workflow_node_dispatches
  ADD COLUMN IF NOT EXISTS gravity_profile_id TEXT,
  ADD COLUMN IF NOT EXISTS selected_provider TEXT,
  ADD COLUMN IF NOT EXISTS selected_account TEXT,
  ADD COLUMN IF NOT EXISTS selected_resource_id TEXT,
  ADD COLUMN IF NOT EXISTS execution_evidence JSONB NOT NULL DEFAULT '[]'::jsonb;

ALTER TABLE public.workflow_node_dispatches
  DROP CONSTRAINT IF EXISTS workflow_node_dispatches_target_class_check;

ALTER TABLE public.workflow_node_dispatches
  ADD CONSTRAINT workflow_node_dispatches_target_class_check
  CHECK (target_class IN (
    'remote_device',
    'atax_deployment',
    'cloud_remote',
    'non_repo_ci',
    'cloud_sandbox',
    'cloudflare_worker',
    'persistent_hosting'
  ));

CREATE INDEX IF NOT EXISTS idx_workflow_node_dispatches_consumer_poll
  ON public.workflow_node_dispatches (target_class, status, created_at ASC)
  WHERE status = 'pending';

CREATE INDEX IF NOT EXISTS idx_workflow_node_dispatches_gravity_provider
  ON public.workflow_node_dispatches (selected_provider, gravity_profile_id, created_at DESC)
  WHERE selected_provider IS NOT NULL;

-- ---------------------------------------------------------------------------
-- 3. Lightweight transactional wake-up outbox (references only, no payloads)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.workflow_event_outbox (
  event_id TEXT PRIMARY KEY,
  owner_subject TEXT NOT NULL,
  event_type TEXT NOT NULL CHECK (event_type IN (
    'workflow.admitted',
    'dispatch.ready',
    'dispatch.completed',
    'dispatch.failed',
    'dispatch.expired',
    'workflow.completed',
    'workflow.failed',
    'workflow.cancelled'
  )),
  workflow_id TEXT NOT NULL,
  run_id TEXT NOT NULL,
  dispatch_id TEXT,
  node_id TEXT,
  target_class TEXT,
  gravity_profile_id TEXT,
  correlation_id TEXT,
  idempotency_key TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'claimed', 'processed', 'dead_letter')),
  claimed_by TEXT,
  lease_expires_at TIMESTAMPTZ,
  delivery_attempts INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  processed_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_workflow_event_outbox_pending
  ON public.workflow_event_outbox (status, target_class, created_at ASC)
  WHERE status IN ('pending', 'claimed');

CREATE INDEX IF NOT EXISTS idx_workflow_event_outbox_run
  ON public.workflow_event_outbox (owner_subject, run_id, created_at DESC);

ALTER TABLE public.workflow_event_outbox ENABLE ROW LEVEL SECURITY;

-- ---------------------------------------------------------------------------
-- 4. Atomic Durable Admission RPC
--    Persists workflow run + initial ready dispatches + compact outbox events
--    in a single database transaction before the MCP Worker acknowledges.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.atax_mcp_workflow_admit_v1(
  owner_subject_in TEXT,
  payload JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_run_id TEXT;
  v_workflow_id TEXT;
  v_workflow_revision INTEGER;
  v_correlation_id TEXT;
  v_idempotency_key TEXT;
  v_existing_run public.capability_workflow_runs%ROWTYPE;
  v_dispatch JSONB;
  v_event JSONB;
  v_dispatch_count INTEGER := 0;
  v_event_count INTEGER := 0;
  v_now TIMESTAMPTZ := NOW();
BEGIN
  IF owner_subject_in IS NULL OR btrim(owner_subject_in) = '' THEN
    RAISE EXCEPTION 'owner authorization required';
  END IF;

  v_run_id := NULLIF(btrim(payload->>'runId'), '');
  v_workflow_id := NULLIF(btrim(payload->>'workflowId'), '');
  v_workflow_revision := GREATEST(1, COALESCE((payload->>'workflowRevision')::INTEGER, 1));
  v_correlation_id := NULLIF(btrim(payload->>'correlationId'), '');
  v_idempotency_key := NULLIF(btrim(payload->>'idempotencyKey'), '');

  IF v_run_id IS NULL OR v_workflow_id IS NULL THEN
    RAISE EXCEPTION 'runId and workflowId are required for durable admission';
  END IF;

  -- Idempotent admission check by (owner_subject, workflow_id, idempotency_key)
  IF v_idempotency_key IS NOT NULL THEN
    SELECT * INTO v_existing_run
    FROM public.capability_workflow_runs
    WHERE owner_subject = owner_subject_in
      AND workflow_id = v_workflow_id
      AND idempotency_key = v_idempotency_key
    LIMIT 1;

    IF FOUND THEN
      RETURN jsonb_build_object(
        'admitted', TRUE,
        'idempotentReplay', TRUE,
        'runId', v_existing_run.id,
        'workflowId', v_existing_run.workflow_id,
        'workflowRevision', v_existing_run.workflow_revision,
        'correlationId', v_existing_run.correlation_id,
        'idempotencyKey', v_existing_run.idempotency_key,
        'status', v_existing_run.status,
        'admittedAt', v_existing_run.admitted_at
      );
    END IF;
  END IF;

  -- 1. Persist immutable workflow run snapshot
  INSERT INTO public.capability_workflow_runs (
    id,
    workflow_id,
    workflow_revision,
    definition_snapshot,
    owner_subject,
    status,
    node_summaries,
    correlation_id,
    idempotency_key,
    inputs_snapshot,
    budgets,
    admitted_at,
    execution_mode,
    started_at,
    updated_at,
    expires_at
  )
  VALUES (
    v_run_id,
    v_workflow_id,
    v_workflow_revision,
    COALESCE(payload->'definitionSnapshot', '{}'::jsonb),
    owner_subject_in,
    COALESCE(NULLIF(payload->>'status', ''), 'admitted'),
    '[]'::jsonb,
    v_correlation_id,
    v_idempotency_key,
    COALESCE(payload->'inputsSnapshot', '{}'::jsonb),
    COALESCE(payload->'budgets', '{}'::jsonb),
    v_now,
    COALESCE(NULLIF(payload->>'executionMode', ''), 'event_driven'),
    v_now,
    v_now,
    CASE WHEN payload->>'expiresAt' IS NOT NULL THEN (payload->>'expiresAt')::TIMESTAMPTZ ELSE NULL END
  )
  ON CONFLICT (id) DO NOTHING;

  -- 2. Persist initial deterministically decomposed ready dispatches
  IF jsonb_typeof(payload->'dispatches') = 'array' THEN
    FOR v_dispatch IN SELECT * FROM jsonb_array_elements(payload->'dispatches')
    LOOP
      INSERT INTO public.workflow_node_dispatches (
        dispatch_id,
        workflow_id,
        run_id,
        node_id,
        owner_subject,
        attempt,
        idempotency_key,
        logical_key,
        target_class,
        target_worker_id,
        status,
        fencing_token,
        envelope,
        fmrl_correlation_id,
        fmrl_depth,
        gravity_profile_id,
        selected_provider,
        selected_account,
        selected_resource_id,
        execution_evidence,
        created_at,
        updated_at
      )
      VALUES (
        v_dispatch->>'dispatchId',
        v_workflow_id,
        v_run_id,
        v_dispatch->>'nodeId',
        owner_subject_in,
        GREATEST(1, COALESCE((v_dispatch->>'attempt')::INTEGER, 1)),
        v_dispatch->>'idempotencyKey',
        COALESCE(v_dispatch->>'logicalKey', v_run_id || ':' || (v_dispatch->>'nodeId')),
        COALESCE(v_dispatch->>'targetClass', 'remote_device'),
        NULLIF(v_dispatch->>'targetWorkerId', ''),
        'pending',
        GREATEST(1, COALESCE((v_dispatch->>'fencingToken')::BIGINT, 1)),
        COALESCE(v_dispatch->'envelope', '{}'::jsonb),
        NULLIF(v_dispatch->>'fmrlCorrelationId', ''),
        GREATEST(0, COALESCE((v_dispatch->>'fmrlDepth')::INTEGER, 0)),
        NULLIF(v_dispatch->>'gravityProfileId', ''),
        NULLIF(v_dispatch->>'selectedProvider', ''),
        NULLIF(v_dispatch->>'selectedAccount', ''),
        NULLIF(v_dispatch->>'selectedResourceId', ''),
        COALESCE(v_dispatch->'executionEvidence', '[]'::jsonb),
        v_now,
        v_now
      )
      ON CONFLICT (idempotency_key) DO NOTHING;

      v_dispatch_count := v_dispatch_count + 1;
    END LOOP;
  END IF;

  -- 3. Enqueue compact wake-up outbox events (references only)
  IF jsonb_typeof(payload->'outboxEvents') = 'array' THEN
    FOR v_event IN SELECT * FROM jsonb_array_elements(payload->'outboxEvents')
    LOOP
      INSERT INTO public.workflow_event_outbox (
        event_id,
        owner_subject,
        event_type,
        workflow_id,
        run_id,
        dispatch_id,
        node_id,
        target_class,
        gravity_profile_id,
        correlation_id,
        idempotency_key,
        status,
        created_at
      )
      VALUES (
        v_event->>'eventId',
        owner_subject_in,
        v_event->>'eventType',
        v_workflow_id,
        v_run_id,
        NULLIF(v_event->>'dispatchId', ''),
        NULLIF(v_event->>'nodeId', ''),
        NULLIF(v_event->>'targetClass', ''),
        NULLIF(v_event->>'gravityProfileId', ''),
        v_correlation_id,
        v_event->>'idempotencyKey',
        'pending',
        v_now
      )
      ON CONFLICT (idempotency_key) DO NOTHING;

      v_event_count := v_event_count + 1;
    END LOOP;
  END IF;

  RETURN jsonb_build_object(
    'admitted', TRUE,
    'idempotentReplay', FALSE,
    'runId', v_run_id,
    'workflowId', v_workflow_id,
    'workflowRevision', v_workflow_revision,
    'correlationId', v_correlation_id,
    'idempotencyKey', v_idempotency_key,
    'status', COALESCE(NULLIF(payload->>'status', ''), 'admitted'),
    'dispatchesCreated', v_dispatch_count,
    'outboxEventsCreated', v_event_count,
    'admittedAt', v_now
  );
END;
$$;

-- ---------------------------------------------------------------------------
-- 5. Consumer-Filtered Atomic Dispatch Claim RPC (`FOR UPDATE SKIP LOCKED`)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.atax_mcp_workflow_dispatch_claim_for_consumer_v1(
  consumer_id_in TEXT,
  target_classes_in TEXT[] DEFAULT NULL,
  dispatch_id_in TEXT DEFAULT NULL,
  lease_seconds_in INTEGER DEFAULT 60
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_row public.workflow_node_dispatches%ROWTYPE;
  v_clamped_lease INTEGER := LEAST(900, GREATEST(10, COALESCE(lease_seconds_in, 60)));
  v_now TIMESTAMPTZ := NOW();
BEGIN
  IF consumer_id_in IS NULL OR btrim(consumer_id_in) = '' THEN
    RAISE EXCEPTION 'consumer_id_in is required';
  END IF;

  IF dispatch_id_in IS NOT NULL AND btrim(dispatch_id_in) <> '' THEN
    SELECT * INTO v_row
    FROM public.workflow_node_dispatches
    WHERE dispatch_id = dispatch_id_in
      AND status = 'pending'
      AND cancel_requested = FALSE
      AND (target_worker_id IS NULL OR target_worker_id = consumer_id_in)
      AND (target_classes_in IS NULL OR target_class = ANY(target_classes_in))
    FOR UPDATE SKIP LOCKED
    LIMIT 1;
  ELSE
    SELECT * INTO v_row
    FROM public.workflow_node_dispatches
    WHERE status = 'pending'
      AND cancel_requested = FALSE
      AND (target_worker_id IS NULL OR target_worker_id = consumer_id_in)
      AND (target_classes_in IS NULL OR target_class = ANY(target_classes_in))
    ORDER BY created_at ASC
    FOR UPDATE SKIP LOCKED
    LIMIT 1;
  END IF;

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  UPDATE public.workflow_node_dispatches
  SET status = 'accepted',
      target_worker_id = consumer_id_in,
      fencing_token = fencing_token + 1,
      lease_expires_at = v_now + make_interval(secs => v_clamped_lease),
      accepted_at = COALESCE(accepted_at, v_now),
      heartbeat_at = v_now,
      updated_at = v_now,
      envelope = jsonb_set(COALESCE(envelope, '{}'::jsonb), '{fenceToken}', to_jsonb(fencing_token + 1), TRUE)
  WHERE dispatch_id = v_row.dispatch_id
  RETURNING * INTO v_row;

  RETURN to_jsonb(v_row);
END;
$$;

-- ---------------------------------------------------------------------------
-- 6. Transactional Outbox Poll & Ack RPCs (`FOR UPDATE SKIP LOCKED`)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.atax_mcp_workflow_outbox_poll_v1(
  consumer_id_in TEXT,
  target_classes_in TEXT[] DEFAULT NULL,
  limit_in INTEGER DEFAULT 10,
  lease_seconds_in INTEGER DEFAULT 30
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_limit INTEGER := LEAST(50, GREATEST(1, COALESCE(limit_in, 10)));
  v_lease INTEGER := LEAST(300, GREATEST(5, COALESCE(lease_seconds_in, 30)));
  v_now TIMESTAMPTZ := NOW();
  v_rows JSONB;
BEGIN
  IF consumer_id_in IS NULL OR btrim(consumer_id_in) = '' THEN
    RAISE EXCEPTION 'consumer_id_in is required';
  END IF;

  WITH picked AS (
    SELECT event_id
    FROM public.workflow_event_outbox
    WHERE (
      status = 'pending'
      OR (status = 'claimed' AND lease_expires_at IS NOT NULL AND lease_expires_at <= v_now)
    )
      AND (target_classes_in IS NULL OR target_class IS NULL OR target_class = ANY(target_classes_in))
    ORDER BY created_at ASC
    FOR UPDATE SKIP LOCKED
    LIMIT v_limit
  ),
  updated AS (
    UPDATE public.workflow_event_outbox o
    SET status = 'claimed',
        claimed_by = consumer_id_in,
        lease_expires_at = v_now + make_interval(secs => v_lease),
        delivery_attempts = o.delivery_attempts + 1
    FROM picked
    WHERE o.event_id = picked.event_id
    RETURNING o.*
  )
  SELECT COALESCE(jsonb_agg(to_jsonb(updated)), '[]'::jsonb)
  INTO v_rows
  FROM updated;

  RETURN v_rows;
END;
$$;

CREATE OR REPLACE FUNCTION public.atax_mcp_workflow_outbox_ack_v1(
  consumer_id_in TEXT,
  event_id_in TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_row public.workflow_event_outbox%ROWTYPE;
BEGIN
  UPDATE public.workflow_event_outbox
  SET status = 'processed',
      processed_at = NOW()
  WHERE event_id = event_id_in
    AND (claimed_by IS NULL OR claimed_by = consumer_id_in)
  RETURNING * INTO v_row;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('acked', FALSE, 'eventId', event_id_in);
  END IF;

  RETURN jsonb_build_object('acked', TRUE, 'eventId', v_row.event_id, 'status', v_row.status);
END;
$$;

REVOKE ALL ON FUNCTION public.atax_mcp_workflow_admit_v1(TEXT, JSONB) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.atax_mcp_workflow_dispatch_claim_for_consumer_v1(TEXT, TEXT[], TEXT, INTEGER) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.atax_mcp_workflow_outbox_poll_v1(TEXT, TEXT[], INTEGER, INTEGER) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.atax_mcp_workflow_outbox_ack_v1(TEXT, TEXT) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION public.atax_mcp_workflow_admit_v1(TEXT, JSONB) TO service_role;
GRANT EXECUTE ON FUNCTION public.atax_mcp_workflow_dispatch_claim_for_consumer_v1(TEXT, TEXT[], TEXT, INTEGER) TO service_role;
GRANT EXECUTE ON FUNCTION public.atax_mcp_workflow_outbox_poll_v1(TEXT, TEXT[], INTEGER, INTEGER) TO service_role;
GRANT EXECUTE ON FUNCTION public.atax_mcp_workflow_outbox_ack_v1(TEXT, TEXT) TO service_role;
