-- Enable Supabase Realtime postgres_changes for local compute workers and jobs
-- so MCP Server Workers and local machine daemons stay synchronized via push events
-- with zero polling.

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'atax_local_workers'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.atax_local_workers;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'atax_local_worker_jobs'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.atax_local_worker_jobs;
  END IF;
END $$;
