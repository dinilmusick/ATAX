-- Reconcile workflow_node_dispatches schema drift between 20261220050000 and 20261216053000/20261222120000
-- Keeps all legacy columns intact and adds every canonical column expected by the dispatch RPCs.
ALTER TABLE public.workflow_node_dispatches
  ADD COLUMN IF NOT EXISTS dispatch_id TEXT,
  ADD COLUMN IF NOT EXISTS logical_key TEXT,
  ADD COLUMN IF NOT EXISTS target_worker_id TEXT,
  ADD COLUMN IF NOT EXISTS fencing_token BIGINT NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS envelope JSONB NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS fmrl_correlation_id TEXT,
  ADD COLUMN IF NOT EXISTS fmrl_depth INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS cancel_requested BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS cancel_reason TEXT,
  ADD COLUMN IF NOT EXISTS error_code TEXT,
  ADD COLUMN IF NOT EXISTS error_message TEXT,
  ADD COLUMN IF NOT EXISTS accepted_at TIMESTAMPTZ;

CREATE UNIQUE INDEX IF NOT EXISTS idx_workflow_node_dispatches_dispatch_id
  ON public.workflow_node_dispatches (dispatch_id);

CREATE INDEX IF NOT EXISTS idx_workflow_node_dispatches_worker_poll
  ON public.workflow_node_dispatches (target_worker_id, status, created_at ASC)
  WHERE status = 'pending';

CREATE INDEX IF NOT EXISTS idx_workflow_node_dispatches_run_node
  ON public.workflow_node_dispatches (run_id, node_id, attempt DESC);

-- Ensure legacy NOT NULL columns (id, target_id, dispatch_envelope) stay synchronized automatically.
CREATE OR REPLACE FUNCTION public.workflow_node_dispatches_sync_legacy_cols()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.dispatch_id IS NULL AND NEW.id IS NOT NULL THEN
    NEW.dispatch_id := NEW.id;
  END IF;
  IF NEW.id IS NULL AND NEW.dispatch_id IS NOT NULL THEN
    NEW.id := NEW.dispatch_id;
  END IF;
  IF NEW.logical_key IS NULL THEN
    NEW.logical_key := COALESCE(NEW.run_id, '') || ':' || COALESCE(NEW.node_id, '');
  END IF;
  IF NEW.target_worker_id IS NULL AND NEW.target_id IS NOT NULL THEN
    NEW.target_worker_id := NEW.target_id;
  END IF;
  IF NEW.target_id IS NULL AND NEW.target_worker_id IS NOT NULL THEN
    NEW.target_id := NEW.target_worker_id;
  END IF;
  IF (NEW.envelope IS NULL OR NEW.envelope = '{}'::jsonb) AND NEW.dispatch_envelope IS NOT NULL AND NEW.dispatch_envelope <> '{}'::jsonb THEN
    NEW.envelope := NEW.dispatch_envelope;
  END IF;
  IF (NEW.dispatch_envelope IS NULL OR NEW.dispatch_envelope = '{}'::jsonb) AND NEW.envelope IS NOT NULL THEN
    NEW.dispatch_envelope := NEW.envelope;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_workflow_node_dispatches_sync_legacy ON public.workflow_node_dispatches;
CREATE TRIGGER trg_workflow_node_dispatches_sync_legacy
  BEFORE INSERT OR UPDATE ON public.workflow_node_dispatches
  FOR EACH ROW EXECUTE FUNCTION public.workflow_node_dispatches_sync_legacy_cols();

-- Canonical dispatch RPCs from 20261216053000_distributed_workflow_dispatches.sql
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
    id,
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
    fmrl_depth,
    gravity_profile_id,
    selected_provider,
    selected_account,
    selected_resource_id,
    execution_evidence
  ) VALUES (
    v_dispatch_id,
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
    COALESCE((payload->>'fmrlDepth')::INTEGER, 0),
    NULLIF(payload->>'gravityProfileId', ''),
    NULLIF(payload->>'selectedProvider', ''),
    NULLIF(payload->>'selectedAccount', ''),
    NULLIF(payload->>'selectedResourceId', ''),
    COALESCE(payload->'executionEvidence', '[]'::jsonb)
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
      updated_at = NOW(),
      envelope = jsonb_set(COALESCE(envelope, '{}'::jsonb), '{fenceToken}', to_jsonb(fencing_token + 1), TRUE)
  WHERE dispatch_id = v_row.dispatch_id
  RETURNING * INTO v_row;

  RETURN to_jsonb(v_row);
END;
$$;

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
    RETURN jsonb_build_object('ok', FALSE, 'reason', 'fencing_mismatch', 'currentFencingToken', v_row.fencing_token, 'status', v_row.status);
  END IF;

  IF v_row.status NOT IN ('accepted', 'running') THEN
    RETURN jsonb_build_object('ok', FALSE, 'reason', 'already_terminal', 'status', v_row.status, 'cancelRequested', v_row.cancel_requested);
  END IF;

  UPDATE public.workflow_node_dispatches
  SET status = v_next_status,
      lease_expires_at = NOW() + make_interval(secs => v_lease_secs),
      heartbeat_at = NOW(),
      updated_at = NOW()
  WHERE dispatch_id = dispatch_id_in
  RETURNING * INTO v_row;

  RETURN jsonb_build_object('ok', TRUE, 'dispatch', to_jsonb(v_row), 'cancelRequested', v_row.cancel_requested);
END;
$$;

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
    RETURN jsonb_build_object('accepted', FALSE, 'reason', 'stale_fencing_token', 'currentFencingToken', v_row.fencing_token, 'status', v_row.status);
  END IF;

  IF v_row.status IN ('succeeded', 'failed', 'timed_out', 'cancelled', 'rejected', 'expired') THEN
    RETURN jsonb_build_object('accepted', TRUE, 'duplicate', TRUE, 'dispatch', to_jsonb(v_row));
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

  RETURN jsonb_build_object('accepted', TRUE, 'duplicate', FALSE, 'dispatch', to_jsonb(v_row));
END;
$$;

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

REVOKE ALL ON FUNCTION public.atax_mcp_workflow_dispatch_create_v1(TEXT, JSONB) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.atax_mcp_workflow_dispatch_claim_v1(TEXT, TEXT, INTEGER) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.atax_mcp_workflow_dispatch_heartbeat_v1(TEXT, TEXT, BIGINT, INTEGER, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.atax_mcp_workflow_dispatch_complete_v1(TEXT, TEXT, BIGINT, TEXT, JSONB) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.atax_mcp_workflow_dispatch_cancel_v1(TEXT, TEXT, TEXT, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.atax_mcp_workflow_dispatch_list_v1(TEXT, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.atax_mcp_workflow_dispatch_reconcile_expired_v1(TEXT) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION public.atax_mcp_workflow_dispatch_create_v1(TEXT, JSONB) TO service_role;
GRANT EXECUTE ON FUNCTION public.atax_mcp_workflow_dispatch_claim_v1(TEXT, TEXT, INTEGER) TO service_role;
GRANT EXECUTE ON FUNCTION public.atax_mcp_workflow_dispatch_heartbeat_v1(TEXT, TEXT, BIGINT, INTEGER, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.atax_mcp_workflow_dispatch_complete_v1(TEXT, TEXT, BIGINT, TEXT, JSONB) TO service_role;
GRANT EXECUTE ON FUNCTION public.atax_mcp_workflow_dispatch_cancel_v1(TEXT, TEXT, TEXT, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.atax_mcp_workflow_dispatch_list_v1(TEXT, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.atax_mcp_workflow_dispatch_reconcile_expired_v1(TEXT) TO service_role;

NOTIFY pgrst, 'reload schema';
