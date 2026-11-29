-- Human/agent task execution contract.
-- Human tasks remain canonical ledger tasks; the UI provides a task-scoped workspace.
ALTER TABLE public.tasks
  ADD COLUMN IF NOT EXISTS execution_actor_type text NOT NULL DEFAULT 'agent',
  ADD COLUMN IF NOT EXISTS human_workspace jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS claimed_by_human_subject text,
  ADD COLUMN IF NOT EXISTS human_claimed_at timestamptz;

ALTER TABLE public.tasks
  DROP CONSTRAINT IF EXISTS tasks_execution_actor_type_check,
  ADD CONSTRAINT tasks_execution_actor_type_check
    CHECK (execution_actor_type IN ('agent','human'));

CREATE INDEX IF NOT EXISTS tasks_execution_actor_type_status_idx
  ON public.tasks(execution_actor_type,status,priority,started_at);

CREATE OR REPLACE FUNCTION public.task_ledger_claim_human(
  task_id_in uuid,
  human_subject_in text,
  lease_seconds_in integer DEFAULT 86400
) RETURNS public.tasks
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  task_out public.tasks;
  lease_value integer := greatest(300,least(coalesce(lease_seconds_in,86400),604800));
BEGIN
  IF nullif(btrim(human_subject_in),'') IS NULL THEN
    RAISE EXCEPTION 'Human subject is required';
  END IF;

  UPDATE public.tasks
  SET status='running',
      claimed_by_human_subject=human_subject_in,
      human_claimed_at=now(),
      claim_token=gen_random_uuid(),
      claimed_at=now(),
      claim_expires_at=now()+make_interval(secs=>lease_value),
      heartbeat_at=now(),
      updated_at=now(),
      current_step='Human task workspace opened'
  WHERE id=task_id_in
    AND execution_actor_type='human'
    AND status IN ('queued','running')
    AND (
      claimed_by_human_subject IS NULL
      OR claimed_by_human_subject=human_subject_in
      OR claim_expires_at IS NULL
      OR claim_expires_at < now()
    )
  RETURNING * INTO task_out;

  IF task_out.id IS NULL THEN
    RAISE EXCEPTION 'Human task is unavailable or claimed by another human';
  END IF;

  INSERT INTO public.task_events(task_id,event_type,agent_id,message,payload)
  VALUES(
    task_out.id,'claimed',human_subject_in,'Human task workspace opened',
    jsonb_build_object('actor_type','human','claim_expires_at',task_out.claim_expires_at)
  );
  RETURN task_out;
END;
$$;

CREATE OR REPLACE FUNCTION public.task_ledger_submit_human_result(
  task_id_in uuid,
  human_subject_in text,
  claim_token_in uuid,
  result_in jsonb,
  result_summary_in text DEFAULT NULL
) RETURNS public.tasks
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  task_out public.tasks;
BEGIN
  IF nullif(btrim(human_subject_in),'') IS NULL OR claim_token_in IS NULL THEN
    RAISE EXCEPTION 'Human task claim is required';
  END IF;

  UPDATE public.tasks
  SET result=coalesce(result_in,'{}'::jsonb),
      result_summary=result_summary_in,
      result_submitted_at=now(),
      status='completed',
      verification_status='not_required',
      verification_report=jsonb_build_object(
        'mode','human_completion',
        'subject',human_subject_in,
        'completed_at',now()
      ),
      outcome=result_summary_in,
      completed_at=now(),
      heartbeat_at=now(),
      updated_at=now(),
      claim_expires_at=NULL
  WHERE id=task_id_in
    AND execution_actor_type='human'
    AND status='running'
    AND claimed_by_human_subject=human_subject_in
    AND claim_token=claim_token_in
  RETURNING * INTO task_out;

  IF task_out.id IS NULL THEN
    RAISE EXCEPTION 'Human task claim not found, expired, or not owned by this human';
  END IF;

  INSERT INTO public.task_events(task_id,event_type,agent_id,message,payload)
  VALUES(
    task_id_in,'completed',human_subject_in,
    coalesce(result_summary_in,'Human task completed'),
    jsonb_build_object('actor_type','human','result',coalesce(result_in,'{}'::jsonb))
  );
  RETURN task_out;
END;
$$;

REVOKE ALL ON FUNCTION public.task_ledger_claim_human(uuid,text,integer) FROM public,anon,authenticated;
REVOKE ALL ON FUNCTION public.task_ledger_submit_human_result(uuid,text,uuid,jsonb,text) FROM public,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.task_ledger_claim_human(uuid,text,integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.task_ledger_submit_human_result(uuid,text,uuid,jsonb,text) TO service_role;
