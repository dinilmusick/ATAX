-- Ensure public.system_improvement_cycles exists in tracked migrations for fresh DB replay.
CREATE TABLE IF NOT EXISTS public.system_improvement_cycles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  system_id uuid NOT NULL REFERENCES public.systems(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'completed',
  summary text,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_system_improvement_cycles_system_created
  ON public.system_improvement_cycles(system_id, created_at DESC);

ALTER TABLE public.system_improvement_cycles ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.system_improvement_cycles FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.system_improvement_cycles TO service_role;
