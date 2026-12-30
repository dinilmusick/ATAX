-- Reconcile workflow runs and dispatches that can never make progress.
--
-- Root causes addressed:
-- 1) Runs admitted into status 'admitted' whose dispatches were never consumed
--    (no adapter, no online remote daemon, or a dropped outbox event) stayed in
--    'admitted' forever because this function only reconciled 'running' runs.
-- 2) Dispatches stuck in 'pending' with no consumer were never transitioned, so
--    downstream nodes and the run level could never reach a terminal state.
-- 3) 'running' runs whose dispatches all reached a terminal failure state were
--    left in 'running' indefinitely.
--
-- All transitions are append-only reconciliations: historical rows are preserved
-- and every transition carries an explicit failure/reason payload.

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
  -- Remote-device dispatches may legitimately wait for an offline ATAX Remote
  -- daemon to come online; coordinator-dispatchable classes must be claimed
  -- within minutes by the cron/auto-drain consumers.
  v_remote_cutoff timestamptz := v_now - interval '1 hour';
  v_limit integer := greatest(1, least(coalesce(limit_in, 500), 5000));
  v_all_owners boolean := (owner_subject_in = '*');
  v_reconciled_runs integer := 0;
  v_reconciled_workflows integer := 0;
  v_expired_dispatches integer := 0;
  v_failed_admitted_runs integer := 0;
  v_failed_running_runs integer := 0;
  v_failed_workflows integer := 0;
  v_sample_ids text[] := ARRAY[]::text[];
BEGIN
  IF owner_subject_in IS NULL OR btrim(owner_subject_in) = '' THEN
    RAISE EXCEPTION 'owner_subject_in is required';
  END IF;

  -- 1) Expire dispatches that have been pending without ever being claimed.
  WITH expired_pending AS (
    UPDATE public.workflow_node_dispatches d
    SET status = 'expired',
        error_code = COALESCE(d.error_code, 'DISPATCH_NEVER_CLAIMED'),
        error_message = COALESCE(
          d.error_message,
          'Dispatch remained pending without being claimed by any consumer; expired by stale reconciliation.'
        ),
        completed_at = COALESCE(d.completed_at, v_now),
        updated_at = v_now
    WHERE d.status = 'pending'
      AND (v_all_owners OR d.owner_subject = owner_subject_in)
      AND (
        (d.target_class IN ('cloud_remote', 'non_repo_ci', 'cloud_sandbox', 'persistent_hosting') AND d.updated_at <= v_cutoff)
        OR (d.target_class = 'remote_device' AND d.updated_at <= v_remote_cutoff)
        OR (d.target_class NOT IN ('cloud_remote', 'non_repo_ci', 'cloud_sandbox', 'persistent_hosting', 'remote_device') AND d.updated_at <= v_cutoff)
      )
    RETURNING d.run_id, d.workflow_id
  ),
  -- 2) Runs stuck in 'admitted' with no active dispatch at all: the run was
  --    admitted but no dispatch is pending/accepted/running anymore (or none
  --    was ever created), so it can never progress. Fail it explicitly.
  stalled_admitted AS (
    UPDATE public.capability_workflow_runs r
    SET status = 'failed',
        completed_at = COALESCE(r.completed_at, v_now),
        updated_at = v_now,
        lease_expires_at = NULL,
        reconciled_at = v_now,
        reconciliation_reason = 'admitted_run_without_active_dispatch_reconciled',
        failure = COALESCE(
          r.failure,
          jsonb_build_object(
            'code', 'ADMITTED_RUN_STALLED',
            'message', 'Run was admitted but no dispatch is active; transitioned to failed by stale reconciliation instead of remaining admitted indefinitely.',
            'reconciled', true,
            'reconciledAt', v_now
          )
        )
    WHERE r.status = 'admitted'
      AND (v_all_owners OR r.owner_subject = owner_subject_in)
      AND r.updated_at <= v_cutoff
      AND NOT EXISTS (
        SELECT 1 FROM public.workflow_node_dispatches d
        WHERE d.run_id = r.id
          AND d.status IN ('pending', 'accepted', 'running')
      )
    RETURNING r.id, r.workflow_id
  ),
  -- 3) Runs stuck in 'running' whose dispatches are all terminal and at least
  --    one reached a failure state: fail the run instead of leaving it running.
  stalled_running AS (
    UPDATE public.capability_workflow_runs r
    SET status = 'failed',
        completed_at = COALESCE(r.completed_at, v_now),
        updated_at = v_now,
        lease_expires_at = NULL,
        reconciled_at = v_now,
        reconciliation_reason = 'running_run_terminal_dispatch_failure_reconciled',
        failure = COALESCE(
          r.failure,
          jsonb_build_object(
            'code', 'RUN_DISPATCH_FAILURE_RECONCILED',
            'message', 'Run had no active dispatches and at least one dispatch reached a terminal failure state; transitioned to failed by stale reconciliation.',
            'reconciled', true,
            'reconciledAt', v_now
          )
        )
    WHERE r.status = 'running'
      AND (v_all_owners OR r.owner_subject = owner_subject_in)
      AND r.updated_at <= v_cutoff
      AND (r.lease_expires_at IS NULL OR r.lease_expires_at > v_now)
      AND NOT EXISTS (
        SELECT 1 FROM public.workflow_node_dispatches d
        WHERE d.run_id = r.id
          AND d.status IN ('pending', 'accepted', 'running')
      )
      AND EXISTS (
        SELECT 1 FROM public.workflow_node_dispatches d
        WHERE d.run_id = r.id
          AND d.status IN ('failed', 'timed_out', 'cancelled', 'rejected', 'expired')
      )
    RETURNING r.id, r.workflow_id
  ),
  -- 4) Pre-existing behavior: running runs with an expired execution lease.
  candidates AS (
    SELECT id, workflow_id
    FROM public.capability_workflow_runs
    WHERE (v_all_owners OR owner_subject = owner_subject_in)
      AND status = 'running'
      AND (
        (lease_expires_at IS NOT NULL AND lease_expires_at <= v_now)
        OR (lease_expires_at IS NULL AND updated_at <= v_cutoff)
      )
      AND id NOT IN (SELECT id FROM stalled_running)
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
  all_failed_runs AS (
    SELECT id, workflow_id FROM stalled_admitted
    UNION ALL
    SELECT id, workflow_id FROM stalled_running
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
  ),
  failed_wfs AS (
    UPDATE public.atax_capability_workflows w
    SET status = 'failed',
        updated_at = v_now
    FROM all_failed_runs fr
    WHERE w.id = fr.workflow_id
      AND (v_all_owners OR w.owner_subject = owner_subject_in)
      AND w.status IN ('admitted', 'running', 'queued')
      AND (w.last_run_id = fr.id OR w.last_run_id IS NULL)
    RETURNING w.id
  )
  SELECT
    (SELECT count(*)::integer FROM updated_runs),
    (SELECT count(*)::integer FROM updated_wfs),
    (SELECT count(*)::integer FROM expired_pending),
    (SELECT count(*)::integer FROM stalled_admitted),
    (SELECT count(*)::integer FROM stalled_running),
    (SELECT count(*)::integer FROM failed_wfs),
    coalesce((SELECT array_agg(id) FROM (SELECT id FROM updated_runs LIMIT 20) s), ARRAY[]::text[])
  INTO v_reconciled_runs, v_reconciled_workflows, v_expired_dispatches, v_failed_admitted_runs, v_failed_running_runs, v_failed_workflows, v_sample_ids;

  RETURN jsonb_build_object(
    'ok', true,
    'reconciledRuns', v_reconciled_runs,
    'reconciledWorkflows', v_reconciled_workflows + v_failed_workflows,
    'expiredDispatches', v_expired_dispatches,
    'failedAdmittedRuns', v_failed_admitted_runs,
    'failedRunningRuns', v_failed_running_runs,
    'reconciledAt', v_now,
    'cutoff', v_cutoff,
    'preservedHistoricalRecords', true,
    'sampleRunIds', to_jsonb(v_sample_ids)
  );
END;
$fn$;

NOTIFY pgrst, 'reload schema';
