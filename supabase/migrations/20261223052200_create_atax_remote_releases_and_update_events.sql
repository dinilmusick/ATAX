-- Live Supabase migration for ATAX Remote self-updater release feed & update telemetry
CREATE TABLE IF NOT EXISTS public.atax_remote_releases (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  version text NOT NULL,
  platform text NOT NULL DEFAULT 'all' CHECK (platform IN ('all', 'darwin', 'linux', 'win32')),
  channel text NOT NULL DEFAULT 'stable',
  git_ref text NOT NULL DEFAULT 'main',
  commit_sha text NOT NULL,
  repo_url text NOT NULL,
  min_node_major integer NOT NULL DEFAULT 18,
  release_notes text,
  is_active boolean NOT NULL DEFAULT true,
  published_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_atax_remote_releases_lookup
  ON public.atax_remote_releases (channel, is_active, platform, published_at DESC);

CREATE TABLE IF NOT EXISTS public.atax_remote_update_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  worker_id text NOT NULL,
  platform text NOT NULL,
  from_sha text,
  to_sha text NOT NULL,
  status text NOT NULL,
  error_message text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_atax_remote_update_events_worker
  ON public.atax_remote_update_events (worker_id, created_at DESC);

ALTER TABLE public.atax_remote_releases ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.atax_remote_update_events ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "atax_remote_releases_public_read" ON public.atax_remote_releases;
CREATE POLICY "atax_remote_releases_public_read"
  ON public.atax_remote_releases
  FOR SELECT
  TO anon, authenticated
  USING (is_active = true);

DROP POLICY IF EXISTS "atax_remote_update_events_daemon_insert" ON public.atax_remote_update_events;
CREATE POLICY "atax_remote_update_events_daemon_insert"
  ON public.atax_remote_update_events
  FOR INSERT
  TO anon, authenticated
  WITH CHECK (true);

GRANT SELECT ON public.atax_remote_releases TO anon, authenticated;
GRANT INSERT ON public.atax_remote_update_events TO anon, authenticated;
