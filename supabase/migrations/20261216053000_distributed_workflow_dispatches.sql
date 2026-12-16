-- Distributed Capability Workflow Delegation: durable dispatch records,
-- worker execution profile fields, monotonic fencing/leases, and atomic RPCs.
-- Also updates atax_mcp_workflow_run_record_v1 to upsert (ON CONFLICT DO UPDATE)
-- so runs can be persisted in 'running' state prior to node checkpoints/dispatches.

ALTER TABLE public.atax_local_workers
  ADD COLUMN IF NOT EXISTS target_class TEXT NOT NULL DEFAULT 'remote_device',
  ADD COLUMN IF NOT EXISTS protocol_versions TEXT[] NOT NULL DEFAULT ARRAY['atax-workflow-execution-v1']::TEXT[],
  ADD COLUMN IF NOT EXISTS availability_state TEXT NOT NULL DEFAULT 'available',
  ADD COLUMN IF NOT EXISTS background_restricted BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS max_concurrency INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS active_invocations INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS runtime TEXT NOT NULL DEFAULT 'node',
  ADD COLUMN IF NOT EXISTS runtime_version TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS max_payload_bytes INTEGER NOT NULL DEFAULT 32768,
  ADD COLUMN IF NOT EXISTS supports_sub_workflows BOOLEAN NOT NULL DEFAULT FALSE;

CREATE TABLE IF NOT EXISTS public.workflow_node_dispatches (
  dispatch_id TEXT PRIMARY KEY,
  workflow_id TEXT NOT NULL,
  run_id TEXT NOT NULL,
  node_id TEXT NOT NULL,
  owner_subject TEXT NOT NULL,
  attempt INTEGER NOT NULL DEFAULT 1 CHECK (attempt >= 1 AND attempt <= 10),
  idempotency_key TEXT NOT NULL UNIQUE,
  logical_key TEXT NOT NULL,
  target_class TEXT NOT NULL CHECK (target_class IN ('remote_device', 'atax_deployment', 'cloud_remote')),
  target_worker_id TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (
    status IN ('pending', 'accepted', 'running', 'succeeded', 'failed', 'timed_out', 'cancelled', 'rejected', 'expired')
  ),
  fencing_token BIGINT NOT NULL DEFAULT 1,
  lease_expires_at TIMESTAMPTZ,
  envelope JSONB NOT NULL DEFAULT '{}'::jsonb,
  receipt JSONB,
  fmrl_correlation_id TEXT,
  fmrl_depth INTEGER NOT NULL DEFAULT 0 CHECK (fmrl_depth >= 0 AND fmrl_depth <= 4),
  cancel_requested BOOLEAN NOT NULL DEFAULT FALSE,
  cancel_reason TEXT,
  error_code TEXT,
  error_message TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  accepted_at TIMESTAMPTZ,
  heartbeat_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_workflow_node_dispatches_run_node
  ON public.workflow_node_dispatches (run_id, node_id, attempt DESC);

CREATE INDEX IF NOT EXISTS idx_workflow_node_dispatches_owner_run
  ON public.workflow_node_dispatches (owner_subject, run_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_workflow_node_dispatches_worker_poll
  ON public.workflow_node_dispatches (target_worker_id, status, created_at ASC)
  WHERE status = 'pending';

CREATE INDEX IF NOT EXISTS idx_workflow_node_dispatches_lease_expiry
  ON public.workflow_node_dispatches (status, lease_expires_at)
  WHERE status IN ('accepted', 'running');

ALTER TABLE public.workflow_node_dispatches ENABLE ROW LEVEL SECURITY;

-- Fix run recording to upsert so coordinators can persist a run in 'running' status
-- before node checkpoints/dispatches and update it atomically on completion/failure.
CREATE OR REPLACE FUNCTION public.atax_mcp_workflow_run_record_v1(
  owner_subject_in TEXT,
  payload JSONB
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_id TEXT := payload->>'id';
  v_wf_id TEXT := payload->>'workflowId';
  v_owner TEXT;
  v_now TIMESTAMPTZ := NOW();
BEGIN
  IF v_id IS NULL OR v_wf_id IS NULL OR owner_subject_in IS NULL OR LENGTH(TRIM(owner_subject_in)) = 0 THEN
    RAISE EXCEPTION 'run id, workflowId, and owner_subject_in are required';
  END IF;

  SELECT owner_subject INTO v_owner
  FROM public.capability_workflows
  WHERE id = v_wf_id;

  IF v_owner IS NULL OR v_owner <> owner_subject_in THEN
    RAISE EXCEPTION 'Workflow owner authorization failed';
  END IF;

  INSERT INTO public.capability_workflow_runs (
    id, workflow_id, workflow_revision, owner_subject, status,
    definition_snapshot, node_summaries, final_output_summary, failure,
    duration_ms, started_at, completed_at, updated_at
  ) VALUES (
    v_id,
    v_wf_id,
    COALESCE((payload->>'workflowRevision')::INTEGER, 1),
    owner_subject_in,
    COALESCE(payload->>'status', 'completed'),
    COALESCE(payload->'definitionSnapshot', '{}'::jsonb),
    COALESCE(payload->'nodeSummaries', '[]'::jsonb),
    payload->'finalOutputSummary',
    payload->'failure',
    COALESCE((payload->>'durationMs')::INTEGER, 0),
    COALESCE((payload->>'startedAt')::TIMESTAMPTZ, v_now),
    NULLIF(payload->>'completedAt', '')::TIMESTAMPTZ,
    v_now
  )
  ON CONFLICT (id) DO UPDATE SET
    status = EXCLUDED.status,
    node_summaries = EXCLUDED.node_summaries,
    final_output_summary = EXCLUDED.final_output_summary,
    failure = EXCLUDED.failure,
    duration_ms = EXCLUDED.duration_ms,
    completed_at = EXCLUDED.completed_at,
    updated_at = v_now
  WHERE public.capability_workflow_runs.owner_subject = owner_subject_in;

  UPDATE public.capability_workflows
  SET status = COALESCE(payload->>'status', status),
      last_run_id = v_id,
      updated_at = v_now
  WHERE id = v_wf_id AND owner_subject = owner_subject_in;

  RETURN payload;
END;
$$;

-- 1. Idempotent dispatch intent creation
CREATE OR REPLACE FUNCTION public.atax_mcp_workflow_dispatch_create_v1(
  owner_subject_in TEXT,
  payload JSONB
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_dispatch_id TEXT := payload->>'dispatchId';
  v_idempotency_key TEXT := payload->>'idempotencyKey';
  v_row public.workflow_node_dispatches%ROWTYPE;
BEGIN
  IF owner_subject_in IS NULL OR LENGTH(TRIM(owner_subject_in)) = 0 THEN
    RAISE EXCEPTION 'owner_subject_in is required';
  END IF;
  IF v_dispatch_id IS NULL OR v_idempotency_key IS NULL THEN
    RAISE EXCEPTION 'dispatchId and idempotencyKey are required';
  END IF;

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
    lease_expires_at,
    envelope,
    fmrl_correlation_id,
    fmrl_depth
  ) VALUES (
    v_dispatch_id,
    payload->>'workflowId',
    payload->>'runId',
    payload->>'nodeId',
    owner_subject_in,
    COALESCE((payload->>'attempt')::INTEGER, 1),
    v_idempotency_key,
    COALESCE(payload->>'logicalKey', (payload->>'runId') || ':' || (payload->>'nodeId')),
    COALESCE(payload->>'targetClass', 'remote_device'),
    NULLIF(payload->>'targetWorkerId', ''),
    COALESCE(payload->>'status', 'pending'),
    COALESCE((payload->>'fencingToken')::BIGINT, 1),
    NULLIF(payload->>'leaseExpiresAt', '')::TIMESTAMPTZ,
    COALESCE(payload->'envelope', '{}'::jsonb),
    NULLIF(payload->>'fmrlCorrelationId', ''),
    COALESCE((payload->>'fmrlDepth')::INTEGER, 0)
  )
  ON CONFLICT (idempotency_key) DO NOTHING;

  SELECT * INTO v_row
  FROM public.workflow_node_dispatches
  WHERE idempotency_key = v_idempotency_key;

  IF v_row.owner_subject <> owner_subject_in THEN
    RAISE EXCEPTION 'Dispatch owner authorization failed';
  END IF;

  RETURN to_jsonb(v_row);
END;
$$;

-- 2. Atomic worker claim / accept (FOR UPDATE SKIP LOCKED)
CREATE OR REPLACE FUNCTION public.atax_mcp_workflow_dispatch_claim_v1(
  worker_id_in TEXT,
  dispatch_id_in TEXT DEFAULT NULL,
  lease_seconds_in INTEGER DEFAULT 60
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_lease_secs INTEGER := LEAST(GREATEST(COALESCE(lease_seconds_in, 60), 10), 900);
  v_row public.workflow_node_dispatches%ROWTYPE;
BEGIN
  IF worker_id_in IS NULL OR LENGTH(TRIM(worker_id_in)) = 0 THEN
    RAISE EXCEPTION 'worker_id_in is required';
  END IF;

  IF dispatch_id_in IS NOT NULL AND LENGTH(TRIM(dispatch_id_in)) > 0 THEN
    SELECT * INTO v_row
    FROM public.workflow_node_dispatches
    WHERE dispatch_id = dispatch_id_in
      AND status = 'pending'
      AND cancel_requested = FALSE
      AND (target_worker_id IS NULL OR target_worker_id = worker_id_in)
    FOR UPDATE SKIP LOCKED;
  ELSE
    SELECT * INTO v_row
    FROM public.workflow_node_dispatches
    WHERE status = 'pending'
      AND cancel_requested = FALSE
      AND (target_worker_id IS NULL OR target_worker_id = worker_id_in)
    ORDER BY created_at ASC
    LIMIT 1
    FOR UPDATE SKIP LOCKED;
  END IF;

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  UPDATE public.workflow_node_dispatches
  SET status = 'accepted',
      target_worker_id = worker_id_in,
      fencing_token = fencing_token + 1,
      lease_expires_at = NOW() + make_interval(secs => v_lease_secs),
      accepted_at = COALESCE(accepted_at, NOW()),
      heartbeat_at = NOW(),
      updated_at = NOW()
  WHERE dispatch_id = v_row.dispatch_id
  RETURNING * INTO v_row;

  RETURN to_jsonb(v_row);
END;
$$;

-- 3. Lease heartbeat / progress renewal
CREATE OR REPLACE FUNCTION public.atax_mcp_workflow_dispatch_heartbeat_v1(
  worker_id_in TEXT,
  dispatch_id_in TEXT,
  fencing_token_in BIGINT,
  lease_seconds_in INTEGER DEFAULT 60,
  status_in TEXT DEFAULT 'running'
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_lease_secs INTEGER := LEAST(GREATEST(COALESCE(lease_seconds_in, 60), 10), 900);
  v_next_status TEXT := CASE WHEN status_in IN ('accepted', 'running') THEN status_in ELSE 'running' END;
  v_row public.workflow_node_dispatches%ROWTYPE;
BEGIN
  SELECT * INTO v_row
  FROM public.workflow_node_dispatches
  WHERE dispatch_id = dispatch_id_in
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', FALSE, 'reason', 'not_found');
  END IF;

  IF v_row.target_worker_id IS DISTINCT FROM worker_id_in OR v_row.fencing_token <> fencing_token_in THEN
    RETURN jsonb_build_object(
      'ok', FALSE,
      'reason', 'fencing_mismatch',
      'currentFencingToken', v_row.fencing_token,
      'status', v_row.status
    );
  END IF;

  IF v_row.status NOT IN ('accepted', 'running') THEN
    RETURN jsonb_build_object(
      'ok', FALSE,
      'reason', 'already_terminal',
      'status', v_row.status,
      'cancelRequested', v_row.cancel_requested
    );
  END IF;

  UPDATE public.workflow_node_dispatches
  SET status = v_next_status,
      lease_expires_at = NOW() + make_interval(secs => v_lease_secs),
      heartbeat_at = NOW(),
      updated_at = NOW()
  WHERE dispatch_id = dispatch_id_in
  RETURNING * INTO v_row;

  RETURN jsonb_build_object(
    'ok', TRUE,
    'dispatch', to_jsonb(v_row),
    'cancelRequested', v_row.cancel_requested
  );
END;
$$;

-- 4. Fenced receipt submission / completion (idempotent on duplicate delivery, rejects stale fence)
CREATE OR REPLACE FUNCTION public.atax_mcp_workflow_dispatch_complete_v1(
  worker_id_in TEXT,
  dispatch_id_in TEXT,
  fencing_token_in BIGINT,
  status_in TEXT,
  receipt_in JSONB
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_row public.workflow_node_dispatches%ROWTYPE;
BEGIN
  IF status_in NOT IN ('succeeded', 'failed', 'timed_out', 'cancelled', 'rejected', 'expired') THEN
    RAISE EXCEPTION 'Invalid terminal dispatch status: %', status_in;
  END IF;

  SELECT * INTO v_row
  FROM public.workflow_node_dispatches
  WHERE dispatch_id = dispatch_id_in
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('accepted', FALSE, 'reason', 'not_found');
  END IF;

  IF v_row.target_worker_id IS DISTINCT FROM worker_id_in THEN
    RETURN jsonb_build_object('accepted', FALSE, 'reason', 'worker_mismatch');
  END IF;

  IF v_row.fencing_token <> fencing_token_in THEN
    RETURN jsonb_build_object(
      'accepted', FALSE,
      'reason', 'stale_fencing_token',
      'currentFencingToken', v_row.fencing_token,
      'status', v_row.status
    );
  END IF;

  -- Idempotent duplicate delivery of an already-recorded terminal receipt
  IF v_row.status IN ('succeeded', 'failed', 'timed_out', 'cancelled', 'rejected', 'expired') THEN
    RETURN jsonb_build_object(
      'accepted', TRUE,
      'duplicate', TRUE,
      'dispatch', to_jsonb(v_row)
    );
  END IF;

  UPDATE public.workflow_node_dispatches
  SET status = status_in,
      receipt = receipt_in,
      error_code = NULLIF(receipt_in->'error'->>'code', ''),
      error_message = NULLIF(receipt_in->'error'->>'message', ''),
      completed_at = NOW(),
      updated_at = NOW()
  WHERE dispatch_id = dispatch_id_in
  RETURNING * INTO v_row;

  RETURN jsonb_build_object(
    'accepted', TRUE,
    'duplicate', FALSE,
    'dispatch', to_jsonb(v_row)
  );
END;
$$;

-- 5. Cancel dispatch(es) for a run
CREATE OR REPLACE FUNCTION public.atax_mcp_workflow_dispatch_cancel_v1(
  owner_subject_in TEXT,
  run_id_in TEXT,
  dispatch_id_in TEXT DEFAULT NULL,
  reason_in TEXT DEFAULT 'cancelled_by_coordinator'
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_updated INTEGER := 0;
BEGIN
  IF owner_subject_in IS NULL OR run_id_in IS NULL THEN
    RAISE EXCEPTION 'owner_subject_in and run_id_in are required';
  END IF;

  UPDATE public.workflow_node_dispatches
  SET cancel_requested = TRUE,
      cancel_reason = COALESCE(NULLIF(reason_in, ''), 'cancelled_by_coordinator'),
      status = CASE WHEN status = 'pending' THEN 'cancelled' ELSE status END,
      completed_at = CASE WHEN status = 'pending' THEN NOW() ELSE completed_at END,
      updated_at = NOW()
  WHERE owner_subject = owner_subject_in
    AND run_id = run_id_in
    AND (dispatch_id_in IS NULL OR dispatch_id = dispatch_id_in)
    AND status IN ('pending', 'accepted', 'running');

  GET DIAGNOSTICS v_updated = ROW_COUNT;
  RETURN jsonb_build_object('cancelledCount', v_updated, 'runId', run_id_in);
END;
$$;

-- 6. List dispatches for a run (for reconciliation / coordinator restart)
CREATE OR REPLACE FUNCTION public.atax_mcp_workflow_dispatch_list_v1(
  owner_subject_in TEXT,
  run_id_in TEXT
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_result JSONB;
BEGIN
  SELECT COALESCE(jsonb_agg(to_jsonb(d) ORDER BY d.created_at ASC), '[]'::jsonb)
  INTO v_result
  FROM public.workflow_node_dispatches d
  WHERE d.owner_subject = owner_subject_in
    AND d.run_id = run_id_in;
  RETURN v_result;
END;
$$;

-- 7. Reconcile expired leases
CREATE OR REPLACE FUNCTION public.atax_mcp_workflow_dispatch_reconcile_expired_v1(
  run_id_in TEXT DEFAULT NULL
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_expired JSONB;
BEGIN
  WITH expired_rows AS (
    UPDATE public.workflow_node_dispatches
    SET status = 'expired',
        error_code = COALESCE(error_code, 'LEASE_EXPIRED'),
        error_message = COALESCE(error_message, 'Execution lease expired before receipt was received.'),
        completed_at = COALESCE(completed_at, NOW()),
        updated_at = NOW()
    WHERE status IN ('accepted', 'running')
      AND lease_expires_at IS NOT NULL
      AND lease_expires_at < NOW()
      AND (run_id_in IS NULL OR run_id = run_id_in)
    RETURNING *
  )
  SELECT COALESCE(jsonb_agg(to_jsonb(expired_rows)), '[]'::jsonb) INTO v_expired FROM expired_rows;

  RETURN v_expired;
END;
$$;
