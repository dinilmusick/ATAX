-- Fix 503 root causes:
-- 1) Enforce 3-hour last_completed_at cooldown in atax_inference_sync_lease_claim_v1
-- 2) Allow cron-wide stale workflow run reconciliation via owner_subject_in = '*'

CREATE OR REPLACE FUNCTION public.atax_inference_sync_lease_claim_v1(
  worker_id_in uuid,
  lease_seconds_in integer DEFAULT 120
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  r public.atax_inference_sync_lease;
BEGIN
  UPDATE public.atax_inference_sync_lease
  SET owner_worker_id = worker_id_in,
      claimed_at = now(),
      expires_at = now() + make_interval(secs => greatest(30, least(coalesce(lease_seconds_in, 120), 600))),
      updated_at = now()
  WHERE lease_key = 'global'
    AND (expires_at IS NULL OR expires_at <= now() OR owner_worker_id = worker_id_in)
    AND (last_completed_at IS NULL OR last_completed_at < now() - interval '3 hours')
  RETURNING * INTO r;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('claimed', false);
  END IF;

  RETURN jsonb_build_object('claimed', true, 'expires_at', r.expires_at);
END;
$$;

CREATE OR REPLACE FUNCTION public.atax_mcp_workflow_runs_reconcile_stale_v1(
  owner_subject_in text,
  stale_before_in timestamptz DEFAULT NULL,
  limit_in integer DEFAULT 500
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $fn$
DECLARE
  v_now timestamptz := now();
  v_cutoff timestamptz := coalesce(stale_before_in, v_now - interval '5 minutes');
  v_limit integer := greatest(1, least(coalesce(limit_in, 500), 5000));
  v_reconciled_runs integer := 0;
  v_reconciled_workflows integer := 0;
  v_sample_ids text[] := ARRAY[]::text[];
  v_all_owners boolean := (owner_subject_in = '*');
BEGIN
  IF owner_subject_in IS NULL OR btrim(owner_subject_in) = '' THEN
    RAISE EXCEPTION 'owner_subject_in is required';
  END IF;

  WITH candidates AS (
    SELECT id, workflow_id
    FROM public.capability_workflow_runs
    WHERE (v_all_owners OR owner_subject = owner_subject_in)
      AND status = 'running'
      AND (
        (lease_expires_at IS NOT NULL AND lease_expires_at <= v_now)
        OR (lease_expires_at IS NULL AND updated_at <= v_cutoff)
      )
    ORDER BY updated_at ASC
    LIMIT v_limit
  ),
  updated_runs AS (
    UPDATE public.capability_workflow_runs r
    SET status = 'timed_out',
        completed_at = COALESCE(r.completed_at, v_now),
        updated_at = v_now,
        lease_expires_at = NULL,
        reconciled_at = v_now,
        reconciliation_reason = 'expired_execution_lease_reconciled',
        failure = COALESCE(
          r.failure,
          jsonb_build_object(
            'code', 'EXECUTION_LEASE_EXPIRED',
            'message', 'Execution lease expired without a persisted terminal transition; reconciled to timed_out while preserving historical record.',
            'reconciled', true,
            'reconciledAt', v_now
          )
        )
    FROM candidates c
    WHERE r.id = c.id
    RETURNING r.id, r.workflow_id
  ),
  updated_wfs AS (
    UPDATE public.atax_capability_workflows w
    SET status = 'timed_out',
        updated_at = v_now
    FROM updated_runs ur
    WHERE w.id = ur.workflow_id
      AND (v_all_owners OR w.owner_subject = owner_subject_in)
      AND w.status = 'running'
      AND (w.last_run_id = ur.id OR w.last_run_id IS NULL)
    RETURNING w.id
  )
  SELECT
    (SELECT count(*)::integer FROM updated_runs),
    (SELECT count(*)::integer FROM updated_wfs),
    coalesce((SELECT array_agg(id) FROM (SELECT id FROM updated_runs LIMIT 20) s), ARRAY[]::text[])
  INTO v_reconciled_runs, v_reconciled_workflows, v_sample_ids;

  RETURN jsonb_build_object(
    'ok', true,
    'reconciledRuns', v_reconciled_runs,
    'reconciledWorkflows', v_reconciled_workflows,
    'reconciledAt', v_now,
    'cutoff', v_cutoff,
    'preservedHistoricalRecords', true,
    'sampleRunIds', to_jsonb(v_sample_ids)
  );
END;
$fn$;
