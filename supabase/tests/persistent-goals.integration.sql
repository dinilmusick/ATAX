-- Rollback-only integration test of the current flat bounded-v2 goal lifecycle.
-- Preserve exclusive claiming, loop evidence, evidence verification, finalization and resume.
begin;
do $test$
declare
  goal_name text := 'Goal Smoke ' || replace(gen_random_uuid()::text,'-','');
  created jsonb;
  goal_id_value uuid;
  direct_task_id uuid;
  claimed public.tasks;
  second_claim public.tasks;
  verifier public.tasks;
  final_goal public.goals;
  resumed jsonb;
  checkpoint_index integer;
begin
  created := public.goal_ledger_create_with_tasks(
    goal_name,'Rollback-only end-to-end direct-task goal test',
    jsonb_build_object('purpose','validate resumable bounded-v2 goal flow'),
    'Execute only the persisted direct-task contract.',
    jsonb_build_array('One direct task is evidence verified'),
    'smoke-orchestrator',
    jsonb_build_object(
      'name','Smoke direct task',
      'description','One evidence-basedly claimable bounded-v2 task',
      'actions',jsonb_build_array(
        jsonb_build_object('description','Run the smoke check'),
        jsonb_build_object('description','Capture reproducible test evidence')
      ),
      'general_pattern','claim → run → observe → submit → evidence-basedly verify',
      'acceptance_criteria',jsonb_build_array('Smoke check passes'),
      'verification',jsonb_build_object('required',true,'method','evidence-based'),
      'loop',jsonb_build_object(
        'enabled',true,
        'objective','Pass the smoke check',
        'max_iterations',3,
        'initial_input',jsonb_build_object('task_name','Smoke direct task')
      )
    ),
    null,
    jsonb_build_object('integration_test',true)
  );
  goal_id_value := (created->'goal'->>'id')::uuid;
  direct_task_id := (created->>'root_task_id')::uuid;
  if goal_id_value is null or direct_task_id is null then
    raise exception 'Goal/direct task creation returned incomplete IDs';
  end if;
  if (select execution_model from public.tasks where id=direct_task_id)<>'bounded-v2' then
    raise exception 'Direct task did not use bounded-v2';
  end if;

  -- The goal creator/orchestrator is also allowed to claim work. The obsolete
  -- orchestrator/worker identity split must not block a valid fenced claim.
  select * into claimed from public.goal_ledger_claim_task(
    goal_name,'smoke-orchestrator','Smoke Orchestrator','worker',array[]::text[],
    'session-smoke',900
  );
  if claimed.id is distinct from direct_task_id
     or claimed.claimed_by_agent_id<>'smoke-orchestrator'
     or claimed.claimed_session_id<>'session-smoke' then
    raise exception 'Goal creator/orchestrator could not claim the expected direct task';
  end if;

  select * into second_claim from public.goal_ledger_claim_task(
    goal_name,'smoke-worker-2','Smoke Worker 2','worker',array[]::text[],
    'session-smoke-2',900
  );
  if second_claim.id is not null then
    raise exception 'Second worker duplicated an active claim';
  end if;

  perform public.task_ledger_record_loop_iteration(
    claimed.id,'smoke-orchestrator',claimed.claim_token,1,
    jsonb_build_object('task_name','Smoke direct task'),
    jsonb_build_object('ok',true),
    jsonb_build_object('observed','pass'),
    jsonb_build_array(jsonb_build_object('criterion','Smoke check passes','status','satisfied')),
    jsonb_build_object('iteration',1),
    '[]'::jsonb,
    jsonb_build_array(jsonb_build_object('type','test','result','passed')),
    'pass','Smoke check passed'
  );
  -- Bounded-v2 completion additionally requires every registered checkpoint
  -- to pass its own predicate with evidence-basedly traceable evidence.
  for checkpoint_index in 0..jsonb_array_length(claimed.checkpoints)-1 loop
    perform public.record_checkpoint_predicate_result(
      claimed.id,
      checkpoint_index::smallint,
      'builtin.evidence_present',1,
      jsonb_build_object('task_id',claimed.id,'checkpoint',checkpoint_index,'evidence',jsonb_build_array('checkpoint passed')),
      jsonb_build_object('ok',true,'checkpoint',checkpoint_index),
      true,
      jsonb_build_array(jsonb_build_object(
        'type','test',
        'checkpoint',checkpoint_index,
        'result','passed'
      )),
      'smoke-orchestrator',claimed.claim_token::text
    );
  end loop;

  perform public.task_ledger_submit_result(
    claimed.id,'smoke-orchestrator',claimed.claim_token,
    jsonb_build_object('ok',true),'Smoke direct task completed',
    '[]'::jsonb,
    jsonb_build_array(jsonb_build_object('type','test','result','passed')),
    'completed'
  );

  select * into verifier from public.task_ledger_claim_verification('smoke-worker',900);
  if verifier.id is distinct from claimed.id then
    raise exception 'Independent verifier did not claim submitted direct task';
  end if;
  perform public.task_ledger_verify_result_claimed(
    verifier.id,'smoke-worker',verifier.verification_claim_token,
    true,jsonb_build_object('method','SQL integration assertion','evidence',jsonb_build_array('passing loop iteration','all checkpoint predicate receipts'))
  );
  if not exists(select 1 from public.tasks where id=direct_task_id
                and status='completed' and verification_status='verified') then
    raise exception 'Independent verification did not persist';
  end if;

  insert into public.agent_registry(user_id,agent_id,agent_name,agent_type,enabled)
  values(
    coalesce(
      (select owner_user_id from public.goals where id=goal_id_value),
      (select user_id from public.agent_registry limit 1),
      (select id from auth.users limit 1)
    ),
    'smoke-verifier','Smoke Verifier','verifier',true
  )
  on conflict (agent_id) do update set enabled=true, agent_type='verifier';

  final_goal := public.goal_ledger_finalize(
    goal_name,'smoke-verifier',jsonb_build_object('verified',true)
  );
  if final_goal.status<>'completed' then raise exception 'Goal did not finalize'; end if;
  resumed := public.goal_ledger_resume(goal_name);
  if resumed->'summary'->'tasks'->>'completed'<>'1' then
    raise exception 'Resume summary incorrect: %',resumed;
  end if;
  raise notice 'PASS: bounded-v2 goal, creator/orchestrator self-claim, exclusive claim, passing loop, submission, independent verifier and finalization';
end;
$test$;
rollback;
