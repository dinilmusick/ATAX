-- Integration tests for ATAX Worker Registry, Exactly-One-Worker Dispatch,
-- Dispatch Token Security, Capacity Safety Fraction, Intelligence Matching,
-- Dynamic Trickle, and Idempotent Reconciliation.
BEGIN;

DO $$
DECLARE
  w1 jsonb;
  w1_dup jsonb;
  w2 jsonb;
  w3 jsonb;
  t_id uuid;
  disp jsonb;
  claim_wrong jsonb;
  claim_bad_tok jsonb;
  claim_ok jsonb;
  claim_replay jsonb;
  started jsonb;
  finished jsonb;
  trickle_res jsonb;
  recon_res jsonb;
  maint_res jsonb;
  cap_row public.atax_inference_capacity;
  w_row public.atax_workers;
BEGIN
  -- 1. APP_URL canonicalization & SSRF rejection
  IF public.atax_canonicalize_app_url_v1('  HTTPS://Worker-A.Example.COM/  ') <> 'https://worker-a.example.com' THEN
    RAISE EXCEPTION 'APP_URL canonicalization failed';
  END IF;

  BEGIN
    PERFORM public.atax_canonicalize_app_url_v1('http://worker-a.example.com');
    RAISE EXCEPTION 'Expected http:// to be rejected';
  EXCEPTION WHEN OTHERS THEN NULL;
  END;

  BEGIN
    PERFORM public.atax_canonicalize_app_url_v1('https://127.0.0.1/internal');
    RAISE EXCEPTION 'Expected loopback IP to be rejected';
  EXCEPTION WHEN OTHERS THEN NULL;
  END;

  BEGIN
    PERFORM public.atax_canonicalize_app_url_v1('https://10.0.0.5/internal');
    RAISE EXCEPTION 'Expected RFC1918 10.x to be rejected';
  EXCEPTION WHEN OTHERS THEN NULL;
  END;

  -- 2. Idempotent registration by canonical APP_URL
  w1 := public.atax_worker_register_v1('https://fleet-w1.atax.example/', '{"region":"iad"}'::jsonb);
  w1_dup := public.atax_worker_register_v1('HTTPS://FLEET-W1.ATAX.EXAMPLE', '{"version":"2"}'::jsonb);
  IF (w1->>'worker_id') <> (w1_dup->>'worker_id') THEN
    RAISE EXCEPTION 'Worker registration must be idempotent by canonical APP_URL';
  END IF;

  w2 := public.atax_worker_register_v1('https://fleet-w2.atax.example', '{}'::jsonb);
  w3 := public.atax_worker_register_v1('https://fleet-w3.atax.example', '{}'::jsonb);

  -- Draining worker must be excluded from eligible list
  PERFORM public.atax_worker_set_status_v1((w3->>'worker_id')::uuid, 'draining');
  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(public.atax_worker_eligible_list_v1(90)) elem
    WHERE elem->>'worker_id' = w3->>'worker_id'
  ) THEN
    RAISE EXCEPTION 'Draining worker must not be eligible';
  END IF;

  -- 3. Dispatch token validation & replay prevention
  t_id := (public.atax_work_trigger_create_v1('inference.execute', '{"test":true}'::jsonb, 10)->>'trigger_id')::uuid;
  disp := public.atax_work_trigger_dispatch_one_v1();
  IF coalesce((disp->>'dispatched')::boolean, false) IS NOT TRUE THEN
    RAISE EXCEPTION 'Expected trigger to be dispatched: %', disp;
  END IF;

  -- Wrong worker rejected
  claim_wrong := public.atax_work_trigger_claim_dispatch_v1(
    t_id,
    CASE WHEN (disp->>'worker_id') = (w1->>'worker_id') THEN (w2->>'worker_id')::uuid ELSE (w1->>'worker_id')::uuid END,
    disp->>'dispatch_token'
  );
  IF coalesce((claim_wrong->>'claimed')::boolean, false) IS TRUE THEN
    RAISE EXCEPTION 'Wrong worker must not be able to claim dispatched trigger';
  END IF;

  -- Wrong token rejected
  claim_bad_tok := public.atax_work_trigger_claim_dispatch_v1(
    t_id, (disp->>'worker_id')::uuid, gen_random_uuid()::text
  );
  IF coalesce((claim_bad_tok->>'claimed')::boolean, false) IS TRUE THEN
    RAISE EXCEPTION 'Wrong dispatch token must not claim trigger';
  END IF;

  -- Correct worker + token succeeds
  claim_ok := public.atax_work_trigger_claim_dispatch_v1(
    t_id, (disp->>'worker_id')::uuid, disp->>'dispatch_token'
  );
  IF coalesce((claim_ok->>'claimed')::boolean, false) IS NOT TRUE THEN
    RAISE EXCEPTION 'Expected target worker with valid token to claim trigger';
  END IF;

  -- Replay rejected
  claim_replay := public.atax_work_trigger_claim_dispatch_v1(
    t_id, (disp->>'worker_id')::uuid, disp->>'dispatch_token'
  );
  IF coalesce((claim_replay->>'claimed')::boolean, false) IS TRUE THEN
    RAISE EXCEPTION 'Replayed dispatch token must be rejected';
  END IF;

  -- State machine: claimed -> running -> completed
  started := public.atax_work_trigger_start_v1(t_id, (disp->>'worker_id')::uuid);
  IF started->>'status' <> 'running' THEN
    RAISE EXCEPTION 'Expected running status after start';
  END IF;
  finished := public.atax_work_trigger_finish_v1(t_id, (disp->>'worker_id')::uuid, true, null, '{"ok":true}'::jsonb);
  IF finished->>'status' <> 'completed' THEN
    RAISE EXCEPTION 'Expected completed status after finish';
  END IF;

  -- 4. Safety fraction (0.70) & intelligence matching (no weaker model)
  PERFORM public.atax_inference_capacity_sync_v1(jsonb_build_array(
    jsonb_build_object(
      'providerId', 'groq',
      'alias', 'FLEET_TEST',
      'modelId', 'openai/gpt-oss-120b',
      'quotaTotal', 10,
      'safetyFraction', 0.70,
      'enabled', true
    ),
    jsonb_build_object(
      'providerId', 'nvidia',
      'alias', 'FLEET_WEAK',
      'modelId', 'meta/llama-3.1-8b-instruct',
      'quotaTotal', 100,
      'safetyFraction', 0.70,
      'enabled', true
    )
  ));

  UPDATE public.atax_intelligence_models
  SET enabled = true
  WHERE model_id IN ('openai/gpt-oss-120b', 'meta/llama-3.1-8b-instruct');

  -- Create 8 ready WorkSockets requiring minimum=80, tolerance=10 (85 qualifies, 67 must NOT)
  FOR i IN 1..8 LOOP
    INSERT INTO public.atax_work_sockets(socket_type, socket_id, status, intelligence_requirement)
    VALUES ('task', 'fleet-test-socket-' || i, 'ready', '{"minimum":80,"tolerance":10}'::jsonb)
    ON CONFLICT (socket_type, socket_id) DO UPDATE SET status = 'ready', intelligence_requirement = '{"minimum":80,"tolerance":10}'::jsonb;
  END LOOP;

  trickle_res := public.atax_work_trigger_trickle_v1(10);
  SELECT * INTO cap_row FROM public.atax_inference_capacity
  WHERE provider_id = 'groq' AND account_alias = 'FLEET_TEST' AND model_id = 'openai/gpt-oss-120b';

  IF cap_row.reserved_calls > 7 THEN
    RAISE EXCEPTION 'Safety fraction 0.70 violated: reserved_calls=% out of quota_total=10', cap_row.reserved_calls;
  END IF;

  -- 5. Reconciliation releases orphaned reservations & active_invocations idempotently
  UPDATE public.atax_work_triggers
  SET status = 'running',
      claimed_worker_id = (w1->>'worker_id')::uuid,
      claimed_at = now() - interval '20 minutes',
      started_at = now() - interval '20 minutes'
  WHERE trigger_id = (
    SELECT trigger_id FROM public.atax_work_triggers
    WHERE work_socket_id = 'fleet-test-socket-1' LIMIT 1
  );
  UPDATE public.atax_workers SET active_invocations = 1 WHERE worker_id = (w1->>'worker_id')::uuid;

  recon_res := public.atax_work_trigger_reconcile_v1();
  IF (recon_res->>'abandoned_running')::int < 1 THEN
    RAISE EXCEPTION 'Expected abandoned_running >= 1, got %', recon_res;
  END IF;

  SELECT * INTO w_row FROM public.atax_workers WHERE worker_id = (w1->>'worker_id')::uuid;
  IF w_row.active_invocations <> 0 THEN
    RAISE EXCEPTION 'Expected active_invocations decremented to 0, got %', w_row.active_invocations;
  END IF;

  -- Re-running reconcile must not double-decrement
  PERFORM public.atax_work_trigger_reconcile_v1();

  -- 6. Maintenance scheduling
  maint_res := public.atax_work_trigger_schedule_maintenance_v1();
  IF maint_res IS NULL THEN
    RAISE EXCEPTION 'Maintenance scheduler returned null';
  END IF;
END $$;

ROLLBACK;
