-- Independent regression checks for canonical self-improvement hydration.
begin;
DO $$
DECLARE
  ctx jsonb;
  cycle_count integer;
  obstacle jsonb;
  target_system_id uuid;
  test_universe_id uuid;
BEGIN
  SELECT id INTO target_system_id
  FROM public.systems
  WHERE id = '924961be-3da3-4cf7-9aa2-a3ca834fae68'::uuid OR system_key = 'atax'
  LIMIT 1;

  IF target_system_id IS NULL THEN
    SELECT id INTO test_universe_id FROM public.universes WHERE status = 'active' LIMIT 1;
    IF test_universe_id IS NULL THEN
      INSERT INTO public.universes (universe_key, name, status, description)
      VALUES (
        'atax-integration-' || replace(gen_random_uuid()::text, '-', ''),
        'ATAX rollback-only fixture Universe',
        'active',
        'Do not persist outside this test transaction'
      )
      RETURNING id INTO test_universe_id;
    END IF;

    INSERT INTO public.systems (id, system_key, name, system_type, status, description, universe_id)
    VALUES (
      '924961be-3da3-4cf7-9aa2-a3ca834fae68'::uuid,
      'atax',
      'ATAX',
      'agent-substrate',
      'active',
      'Rollback-only System improvement context fixture',
      test_universe_id
    )
    RETURNING id INTO target_system_id;
  END IF;

  SELECT public.system_improvement_context(target_system_id)
  INTO ctx;

  IF ctx->'system' IS NULL THEN
    RAISE EXCEPTION 'system_improvement_context did not return system';
  END IF;

  cycle_count := jsonb_array_length(coalesce(ctx->'recent_improvement_cycles','[]'::jsonb));
  IF cycle_count > 5 THEN
    RAISE EXCEPTION 'recent_improvement_cycles exceeded five: %', cycle_count;
  END IF;

  FOR obstacle IN
    SELECT value FROM jsonb_array_elements(coalesce(ctx->'obstacles','[]'::jsonb))
  LOOP
    IF obstacle ? 'notoriety' THEN
      RAISE EXCEPTION 'hydration returned obsolete obstacle notoriety field';
    END IF;
  END LOOP;
END $$;
rollback;
