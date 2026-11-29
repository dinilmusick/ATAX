-- Human/agent task execution contract integration.
-- Covers: agent claim exclusion, human claim + lease ownership, duplicate-human
-- rejection, agent-lease protection, wrong-token/other-subject submission
-- rejection, human result submission and human claim release. All fixtures are
-- rolled back.
BEGIN;
DO $test$
DECLARE
  created jsonb;
  v_task_id uuid;
  claimed public.tasks;
  released public.tasks;
  denied boolean := false;
BEGIN
  created := public.goal_ledger_create_with_tasks(
    'Human Task Workspace ' || replace(gen_random_uuid()::text,'-',''),
    'Rollback-only human task execution contract integration fixture',
    jsonb_build_object('purpose','exercise human claim, lease and result submission'),
    'Complete the review in the human task workspace.',
    jsonb_build_array('A human completes the task through the workspace'),
    'integration-test-orchestrator',
    jsonb_build_object(
      'name','integration-test-human-task',
      'description','Review the submitted evidence manually',
      'actions',jsonb_build_array(
        jsonb_build_object('description','Open the workspace'),
        jsonb_build_object('description','Submit the final result')
      ),
      'general_pattern','human workspace claim -> manual work -> fenced result submission',
      'required_capabilities',jsonb_build_array('test-capability'),
      'acceptance_criteria',jsonb_build_array('Human submits the final result'),
      'loop',jsonb_build_object('enabled',true,'objective','Pass the manual review','max_iterations',2)
    ),
    null,'{}'::jsonb
  );
  v_task_id := (created->>'root_task_id')::uuid;
  IF v_task_id IS NULL THEN RAISE EXCEPTION 'Missing root task id'; END IF;

  UPDATE public.tasks
  SET execution_actor_type='human',
      human_workspace=jsonb_build_object(
        'instructions','Review the evidence and write the verdict',
        'context','Fixture workspace context',
        'resources',jsonb_build_array(jsonb_build_object(
          'label','Evidence board','url','https://example.test/evidence'
        )),
        'result',jsonb_build_object('prompt','Final verdict','required',true)
      )
  WHERE id=v_task_id;

  -- 1. Agent claim paths must never select human-execution tasks.
  claimed := public.task_ledger_claim_next(
    'integration-test-agent','Integration Agent','worker',
    array['test-capability']::text[],900
  );
  IF claimed.id IS NOT NULL THEN
    RAISE EXCEPTION 'Agent global claim selected a task while only human tasks exist';
  END IF;

  -- 2. Human claim succeeds with a lease and fencing token.
  claimed := public.task_ledger_claim_human(v_task_id,'owner-human',3600);
  IF claimed.execution_actor_type IS DISTINCT FROM 'human'
     OR claimed.claimed_by_human_subject IS DISTINCT FROM 'owner-human'
     OR claimed.claim_token IS NULL
     OR claimed.claim_expires_at IS NULL
     OR claimed.status IS DISTINCT FROM 'running' THEN
    RAISE EXCEPTION 'Human claim did not establish a fenced lease';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.task_events e
    WHERE e.task_id=v_task_id AND e.event_type='claimed'
      AND e.agent_id='owner-human'
      AND e.payload->>'actor_type'='human'
  ) THEN
    RAISE EXCEPTION 'Human claim event was not recorded';
  END IF;

  -- 3. Agents still cannot recover the actively human-leased task.
  claimed := public.task_ledger_claim_next(
    'integration-test-agent','Integration Agent','worker',
    array['test-capability']::text[],900
  );
  IF claimed.id IS NOT NULL THEN
    RAISE EXCEPTION 'Agent claim recovered an actively human-leased task';
  END IF;

  -- 4. A different human cannot claim while the lease is valid.
  denied := false;
  BEGIN
    PERFORM public.task_ledger_claim_human(v_task_id,'other-human',3600);
  EXCEPTION WHEN OTHERS THEN
    denied := true;
  END;
  IF NOT denied THEN
    RAISE EXCEPTION 'Second human claimed an actively leased human task';
  END IF;

  -- 5. Submission with a wrong claim token is rejected.
  denied := false;
  BEGIN
    PERFORM public.task_ledger_submit_human_result(
      v_task_id,'owner-human',gen_random_uuid(),
      jsonb_build_object('content','forged'),'forged result'
    );
  EXCEPTION WHEN OTHERS THEN
    denied := true;
  END;
  IF NOT denied THEN
    RAISE EXCEPTION 'Wrong claim token was accepted for human submission';
  END IF;

  -- 6. Submission from a non-owner subject is rejected.
  denied := false;
  BEGIN
    PERFORM public.task_ledger_submit_human_result(
      v_task_id,'other-human',(SELECT claim_token FROM public.tasks WHERE id=v_task_id),
      jsonb_build_object('content','stolen'),'stolen result'
    );
  EXCEPTION WHEN OTHERS THEN
    denied := true;
  END;
  IF NOT denied THEN
    RAISE EXCEPTION 'Human submission accepted from a non-owner subject';
  END IF;

  -- 7. The owner can release the claim back to the queue.
  SELECT * INTO claimed FROM public.tasks WHERE id=v_task_id;
  released := public.task_ledger_release_human(v_task_id,'owner-human',claimed.claim_token);
  IF released.status IS DISTINCT FROM 'queued'
     OR released.claimed_by_human_subject IS NOT NULL
     OR released.claim_token IS NOT NULL
     OR released.claim_expires_at IS NOT NULL THEN
    RAISE EXCEPTION 'Human release did not clear the claim state';
  END IF;

  -- 8. Release with a wrong token is rejected.
  claimed := public.task_ledger_claim_human(v_task_id,'owner-human',3600);
  denied := false;
  BEGIN
    PERFORM public.task_ledger_release_human(v_task_id,'owner-human',gen_random_uuid());
  EXCEPTION WHEN OTHERS THEN
    denied := true;
  END;
  IF NOT denied THEN
    RAISE EXCEPTION 'Human release accepted a wrong claim token';
  END IF;

  -- 9. Owned submission completes the task into the canonical ledger.
  claimed := public.task_ledger_submit_human_result(
    v_task_id,
    'owner-human',
    claimed.claim_token,
    jsonb_build_object('content','Reviewed the evidence; verdict recorded.'),
    'Manual review completed'
  );
  IF claimed.status IS DISTINCT FROM 'completed'
     OR claimed.verification_status IS DISTINCT FROM 'not_required'
     OR claimed.result->>'content' IS DISTINCT FROM 'Reviewed the evidence; verdict recorded.'
     OR claimed.result_summary IS DISTINCT FROM 'Manual review completed'
     OR claimed.completed_at IS NULL
     OR claimed.claim_expires_at IS NOT NULL THEN
    RAISE EXCEPTION 'Human result submission did not finalize the canonical task';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.task_events e
    WHERE e.task_id=v_task_id AND e.event_type='completed'
      AND e.agent_id='owner-human'
      AND e.payload->>'actor_type'='human'
  ) THEN
    RAISE EXCEPTION 'Human completion event was not recorded';
  END IF;

  -- 10. A completed human task cannot be claimed or resubmitted.
  denied := false;
  BEGIN
    PERFORM public.task_ledger_claim_human(v_task_id,'owner-human',3600);
  EXCEPTION WHEN OTHERS THEN
    denied := true;
  END;
  IF NOT denied THEN
    RAISE EXCEPTION 'Completed human task was claimable again';
  END IF;
  denied := false;
  BEGIN
    PERFORM public.task_ledger_submit_human_result(
      v_task_id,'owner-human',gen_random_uuid(),
      jsonb_build_object('content','late'),'late submission'
    );
  EXCEPTION WHEN OTHERS THEN
    denied := true;
  END;
  IF NOT denied THEN
    RAISE EXCEPTION 'Completed human task accepted a resubmission';
  END IF;

  -- 11. An active agent lease blocks a human claim.
  UPDATE public.tasks
  SET status='running',
      claimed_by_human_subject=NULL,
      human_claimed_at=NULL,
      claimed_by_agent_id='integration-test-agent',
      claimed_by_agent_name='Integration Agent',
      claim_token=gen_random_uuid(),
      claimed_at=now(),
      claim_expires_at=now()+interval '10 minutes',
      heartbeat_at=now()
  WHERE id=v_task_id;

  denied := false;
  BEGIN
    PERFORM public.task_ledger_claim_human(v_task_id,'owner-human',3600);
  EXCEPTION WHEN OTHERS THEN
    denied := true;
  END;
  IF NOT denied THEN
    RAISE EXCEPTION 'Human claim stomped an active agent lease';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.tasks
    WHERE id=v_task_id AND claimed_by_human_subject IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'Human claim overwrote the agent lease owner';
  END IF;

  RAISE NOTICE 'PASS: human/agent actor separation, fenced human claim, lease ownership rejection, human result submission and release';
END;
$test$;
ROLLBACK;
