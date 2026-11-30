-- Independent regression checks for canonical self-improvement hydration.
begin;
DO $$
DECLARE
  ctx jsonb;
  cycle_count integer;
  obstacle jsonb;
BEGIN
  INSERT INTO public.systems (id, system_key, name, system_type, status)
  VALUES ('924961be-3da3-4cf7-9aa2-a3ca834fae68'::uuid, 'atax', 'ATAX', 'agent-substrate', 'active')
  ON CONFLICT (id) DO NOTHING;

  SELECT public.system_improvement_context('924961be-3da3-4cf7-9aa2-a3ca834fae68'::uuid)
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
