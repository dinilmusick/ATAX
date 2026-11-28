-- Repair canonical self-improvement context hydration.
-- The deployed function referenced removed obstacles.notoriety and applied LIMIT 5
-- to an aggregate, so transient agents could not hydrate canonical context.
CREATE OR REPLACE FUNCTION public.system_improvement_context(system_id_in uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path='public'
AS $function$
DECLARE
  r jsonb;
BEGIN
  SELECT jsonb_build_object(
    'system', to_jsonb(s),
    'active_goals', coalesce((
      SELECT jsonb_agg(to_jsonb(g) ORDER BY g.user_priority DESC NULLS LAST, g.created_at DESC)
      FROM public.goals g
      WHERE g.system_id=s.id
        AND g.status NOT IN ('completed','cancelled')
    ), '[]'::jsonb),
    'obstacles', coalesce((
      SELECT jsonb_agg(to_jsonb(o) ORDER BY o.severity DESC NULLS LAST, o.last_encountered_at DESC NULLS LAST, o.id)
      FROM public.obstacles o
      WHERE o.system_id=s.id
        AND o.status NOT IN ('resolved','closed')
    ), '[]'::jsonb),
    'recent_improvement_cycles', coalesce((
      SELECT jsonb_agg(to_jsonb(c) ORDER BY c.created_at DESC)
      FROM (
        SELECT *
        FROM public.system_improvement_cycles
        WHERE system_id=s.id
        ORDER BY created_at DESC
        LIMIT 5
      ) c
    ), '[]'::jsonb)
  ) INTO r
  FROM public.systems s
  WHERE s.id=system_id_in;

  IF r IS NULL THEN
    RAISE EXCEPTION 'system_not_found';
  END IF;

  RETURN r;
END;
$function$;

REVOKE ALL ON FUNCTION public.system_improvement_context(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.system_improvement_context(uuid) TO service_role;
